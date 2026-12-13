import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDependency, emptyGraph, observed, registerTicket, type Graph, type Ticket, type TicketInput } from "../server/graph.ts";
import { createPoller } from "../server/poller.ts";
import type { Exec } from "../server/sources.ts";
import { createStore, graphFile } from "../server/store.ts";

export const AT = "2026-12-13T00:00:00.000Z";
export const COMMIT = "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111";
export const CLONE = "/work/kit";

export interface Call {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/** A scripted upstream: what gh and git would answer right now. */
export interface Upstream {
  pr: { state: "OPEN" | "CLOSED" | "MERGED"; base: string; defaultBranch: string; commit: string | null };
  /** The commit the remote's tag points at, or null when the remote has no such tag. */
  tagCommit: string | null;
  /** Whether the delivery commit is an ancestor of the tag. */
  contains: boolean;
  /** Extra raw lines the remote lists besides the exact tag, e.g. refs that merely end with the same text. */
  decoys: string[];
  calls: Call[];
}

export function upstream(overrides: Partial<Upstream> = {}): Upstream {
  return {
    pr: { state: "OPEN", base: "main", defaultBranch: "main", commit: COMMIT },
    tagCommit: null,
    contains: true,
    decoys: [],
    calls: [],
    ...overrides,
  };
}

function exit(code: number, stderr = ""): Error {
  return Object.assign(new Error(`Command failed with exit code ${code}`), { code, stderr });
}

export function scripted(state: Upstream): Exec {
  return async (command, args, options) => {
    state.calls.push({ command, args, env: options?.env });
    const out = (stdout: string) => ({ stdout, stderr: "" });
    if (command === "gh" && args[0] === "pr") {
      return out(JSON.stringify({ state: state.pr.state, baseRefName: state.pr.base, mergeCommit: state.pr.commit ? { oid: state.pr.commit } : null }));
    }
    if (command === "gh" && args[0] === "repo") return out(JSON.stringify({ defaultBranchRef: { name: state.pr.defaultBranch } }));
    if (command === "git") {
      const sub = args.find((arg) => ["fetch", "cat-file", "merge-base", "ls-remote"].includes(arg));
      if (sub === "fetch") return out("");
      if (sub === "cat-file") return out("");
      if (sub === "ls-remote") {
        const ref = args.find((arg) => arg.startsWith("refs/tags/") && !arg.endsWith("^{}"))!;
        const listed = state.tagCommit ? [`${state.tagCommit}\t${ref}`] : [];
        return out([...state.decoys, ...listed].join("\n"));
      }
      if (sub === "merge-base") {
        if (!state.contains) throw exit(1);
        return out("");
      }
    }
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  };
}

export function directory(): string {
  return mkdtempSync(join(tmpdir(), "owner-deps-test-"));
}

export const KIT: TicketInput = {
  id: "KIT-1",
  repo: "kit",
  pr: { kind: "github", url: "https://github.com/acme/kit/pull/1", repo: "acme/kit", number: 1 },
  release: { kind: "git-tag", tag: "v1.0.0" },
  clone: CLONE,
};

/** What is known about a ticket under its current source. */
export function known(graph: Graph, id = "KIT-1", batch = "b") {
  return observed(graph.batches[batch]!.tickets[id] as Ticket);
}

/** KIT-1 (release) -> APP-1, in batch "b" with coordinator "captain-agent". */
export function pair(kit: TicketInput = KIT): Graph {
  let graph = registerTicket(emptyGraph(), "b", kit, "captain-agent");
  graph = registerTicket(graph, "b", { id: "APP-1", repo: "app" }, "captain-agent");
  return addDependency(graph, "b", "APP-1", "KIT-1", "release", AT);
}

export interface Harness {
  store: ReturnType<typeof createStore>;
  file: string;
  upstream: Upstream;
  delivered: { agent: string; message: string }[];
  users: { title: string; body: string }[];
  logs: string[];
  time: { now: number };
  failDelivery: { value: boolean };
  /** How many times the poller tried to deliver, failed attempts included. */
  attempts: { value: number };
  /** Runs while a message is being delivered, before the delivery counts as done. */
  duringDelivery: { run?: () => Promise<void> };
  poller: ReturnType<typeof createPoller>;
  /** A new poller on a store (the same one by default, or one reopened from the file) with the same fakes. */
  rebuild: (store?: ReturnType<typeof createStore>) => ReturnType<typeof createPoller>;
}

export async function harness(graph: Graph, state: Upstream = upstream(), env: NodeJS.ProcessEnv = {}): Promise<Harness> {
  const file = graphFile(directory());
  const store = createStore(file);
  await store.update(() => graph);
  const delivered: Harness["delivered"] = [];
  const users: Harness["users"] = [];
  const logs: string[] = [];
  const time = { now: 1_000_000 };
  const failDelivery = { value: false };
  const attempts = { value: 0 };
  const duringDelivery: Harness["duringDelivery"] = {};
  const build = (target: ReturnType<typeof createStore>) =>
    createPoller({
      store: target,
      sources: { exec: scripted(state), env },
      now: () => AT,
      deliver: async (agent, message) => {
        attempts.value += 1;
        await duringDelivery.run?.();
        if (failDelivery.value) throw new Error("agent not reachable");
        delivered.push({ agent, message });
      },
      notifyUser: async (title, body) => {
        users.push({ title, body });
      },
      log: (message) => logs.push(message),
      clock: () => time.now,
      backoffBaseMs: 60_000,
    });
  return { store, file, upstream: state, delivered, users, logs, time, failDelivery, attempts, duringDelivery, poller: build(store), rebuild: (target = store) => build(target) };
}
