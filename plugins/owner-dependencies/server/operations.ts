import {
  GraphError,
  addDependency,
  describeWaiting,
  fingerprint,
  getBatch,
  getTicket,
  registerTicket,
  removeDependency,
  removeTicket,
  setCoordinator,
  setLevel,
  sourceToken,
  status,
  waitingFor,
  type Condition,
  type Level,
  type TicketStatus,
} from "./graph.ts";
import type { RunSummary } from "./poller.ts";
import { parsePrUrl, parseRelease, type ReleaseInput } from "./sources.ts";
import type { Store } from "./store.ts";

export interface Result {
  text: string;
  structuredContent?: unknown;
}

const NAME = /^[^\s\u0000-\u001f]{1,100}$/u;

function name(kind: string, value: string): string {
  const trimmed = value.trim();
  if (!NAME.test(trimmed)) throw new GraphError(`${kind} "${value}" must be 1-100 characters without spaces.`);
  return trimmed;
}

function line(row: TicketStatus): string {
  const waiting = row.waitingFor.length > 0 ? `waiting for ${row.waitingFor.map((item) => `${item.on} (${item.condition}, now ${item.level})`).join(", ")}` : "not waiting";
  const extra = [
    row.prState ? `PR ${row.prState}` : "",
    ...row.notes,
    row.waitedOnBy.length > 0 ? `needed by ${row.waitedOnBy.join(", ")}` : "",
    row.pendingNotification ? "merge message pending" : "",
    row.error ? `last check failed: ${row.error}` : "",
  ].filter(Boolean);
  return `${row.batch}/${row.ticket} [${row.repo}] level=${row.level}; source=${row.source}; ${waiting}${extra.length > 0 ? `; ${extra.join("; ")}` : ""}`;
}

export interface RegisterInput {
  batch: string;
  ticket: string;
  repo: string;
  title?: string;
  pr?: string;
  release?: ReleaseInput;
  coordinator?: string;
}

export function createOperations(store: Store, poll: () => Promise<RunSummary>, now: () => string) {
  return {
    async register(input: RegisterInput, caller: string): Promise<Result> {
      const batch = name("Batch", input.batch);
      const id = name("Ticket", input.ticket);
      const repo = input.repo.trim();
      if (!repo) throw new GraphError("Ticket needs the repository it is delivered in.");
      const pr = input.pr ? parsePrUrl(input.pr.trim()) : undefined;
      const release = input.release ? parseRelease(input.release) : undefined;
      const before = getTicket(store.read(), batch, id);
      await store.update((graph) => {
        const next = registerTicket(graph, batch, { id, repo, title: input.title?.trim() || undefined, pr, release }, caller);
        return input.coordinator ? setCoordinator(next, batch, input.coordinator === "self" ? caller : input.coordinator) : next;
      });
      const after = getTicket(store.read(), batch, id)!;
      const coordinator = getBatch(store.read(), batch)?.coordinator;
      const sources = [pr ? "a PR" : "", release ? "an expected release" : ""].filter(Boolean).join(" and ") || "no source";
      const changed = before !== undefined && fingerprint(before) !== fingerprint(after) ? " The source changed: everything recorded for the old source is void and it is checked again." : "";
      const manual = release ? " The release is not checked automatically: confirm it with deps_mark when it is out." : "";
      return {
        text: `Registered ${batch}/${id} in ${repo} with ${sources}; source=${sourceToken(after)}. Messages for batch "${batch}" go to agent ${coordinator}.${changed}${manual}`,
      };
    },

    async addDependency(input: { batch: string; ticket: string; on: string; condition: Condition }): Promise<Result> {
      const batch = name("Batch", input.batch);
      const ticket = name("Ticket", input.ticket);
      const on = name("Ticket", input.on);
      const graph = await store.update((current) => addDependency(current, batch, ticket, on, input.condition, now()));
      const waiting = waitingFor(graph, batch, ticket);
      return {
        text: waiting.length > 0 ? `${ticket} now waits for ${on} (${input.condition}). ${describeWaiting(ticket, waiting)}` : `${ticket} depends on ${on} (${input.condition}); already satisfied, nothing is blocking ${ticket}.`,
      };
    },

    async remove(input: { batch: string; ticket: string; on?: string }): Promise<Result> {
      const batch = name("Batch", input.batch);
      const ticket = name("Ticket", input.ticket);
      if (input.on) {
        const on = name("Ticket", input.on);
        await store.update((graph) => removeDependency(graph, batch, ticket, on));
        return { text: `Removed dependency ${ticket} -> ${on} in batch "${batch}".` };
      }
      await store.update((graph) => removeTicket(graph, batch, ticket));
      return { text: `Removed ticket ${batch}/${ticket}.` };
    },

    /** `source` is the `source=` value read from deps_status or deps_register; a ticket whose source changed since is not marked. */
    async mark(input: { batch: string; ticket: string; level: Level; source: string }): Promise<Result> {
      const batch = name("Batch", input.batch);
      const ticket = name("Ticket", input.ticket);
      const graph = await store.update((current) => setLevel(current, batch, ticket, input.level, now(), input.source.trim()));
      const downstream = new Set((getBatch(graph, batch)?.deps ?? []).filter((dep) => dep.on === ticket).map((dep) => dep.ticket));
      const released = [...downstream].filter((id) => waitingFor(graph, batch, id).length === 0);
      return {
        text: `${batch}/${ticket} is now at level ${input.level}. Tickets waiting on it with no other blocker: ${released.join(", ") || "none"}. No message is sent for manual marks; nothing was started.`,
      };
    },

    status(input: { batch?: string; ticket?: string }): Result {
      const rows = status(store.read(), input.batch?.trim() || undefined, input.ticket?.trim() || undefined);
      return { text: rows.length > 0 ? rows.map(line).join("\n") : "No tickets are registered." };
    },

    async checkNow(): Promise<Result> {
      const summary = await poll();
      return { text: `Checked ${summary.checked} upstream ticket(s); sent ${summary.notified} merge message(s).`, structuredContent: summary };
    },
  };
}
