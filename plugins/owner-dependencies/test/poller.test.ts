import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addDependency, emptyGraph, registerTicket, type Graph } from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { createPoller } from "../server/poller.ts";
import type { Exec } from "../server/sources.ts";
import { createStore, graphFile } from "../server/store.ts";

const AT = "2026-12-13T00:00:00.000Z";

function directory(): string {
  return mkdtempSync(join(tmpdir(), "owner-deps-test-"));
}

function seed(file: string, release = { kind: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" } as const): void {
  let graph: Graph = emptyGraph();
  graph = registerTicket(graph, "b", { id: "KIT-1", repo: "kit", release }, "captain-agent");
  graph = registerTicket(graph, "b", { id: "APP-1", repo: "app" }, "captain-agent");
  graph = addDependency(graph, "b", "APP-1", "KIT-1", "release", AT);
  writeFileSync(file, JSON.stringify(graph));
}

async function seeded(options: { tags?: { value: boolean }; failDelivery?: { value: boolean } } = {}) {
  const home = directory();
  const file = graphFile(home);
  createStore(file);
  seed(file);
  const store = createStore(file);
  const tags = options.tags ?? { value: false };
  const failDelivery = options.failDelivery ?? { value: false };
  const delivered: { agent: string; message: string }[] = [];
  const users: string[] = [];
  const logs: string[] = [];
  const poller = createPoller({
    store,
    sources: { exec: (async () => ({ stdout: tags.value ? "abc\trefs/tags/v1.0.0\n" : "", stderr: "" })) as Exec, env: {} },
    now: () => AT,
    deliver: async (agent, message) => {
      if (failDelivery.value) throw new Error("agent not reachable");
      delivered.push({ agent, message });
    },
    notifyUser: async (_title, body) => {
      users.push(body);
    },
    log: (message) => logs.push(message),
  });
  return { home, file, store, poller, delivered, users, logs, tags, failDelivery };
}

test("nothing is sent while the upstream is unreleased", async () => {
  const h = await seeded();
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(h.delivered.length, 0);
});

test("a release is delivered to the coordinator exactly once across rounds", async () => {
  const h = await seeded();
  await h.poller.runOnce();
  h.tags.value = true;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(h.delivered.length, 1);
  assert.equal(h.delivered[0]!.agent, "captain-agent");
  assert.match(h.delivered[0]!.message, /KIT-1 reached release via tag v1\.0\.0: APP-1's "release" dependency is released\./);
  assert.match(h.delivered[0]!.message, /Now startable: APP-1\. Nothing was started automatically\./);
  assert.equal(h.users.length, 1);
  for (let round = 0; round < 3; round += 1) await h.poller.runOnce();
  assert.equal(h.delivered.length, 1, "later rounds do not repeat the message");
});

test("the notified state survives a restart of the store", async () => {
  const h = await seeded();
  h.tags.value = true;
  await h.poller.runOnce();
  const reopened = createStore(h.file);
  const again = createPoller({
    store: reopened,
    sources: { exec: (async () => ({ stdout: "abc\trefs/tags/v1.0.0\n", stderr: "" })) as Exec, env: {} },
    now: () => AT,
    deliver: async () => assert.fail("must not deliver again"),
    notifyUser: async () => assert.fail("must not notify again"),
    log: () => {},
  });
  assert.deepEqual(await again.runOnce(), { checked: 0, notified: 0 });
});

test("a failed delivery is retried next round and counted once when it works", async () => {
  const h = await seeded();
  h.tags.value = true;
  h.failDelivery.value = true;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.match(h.logs.join("\n"), /could not deliver to captain-agent.*agent not reachable/);
  assert.equal(h.users.length, 0);
  h.failDelivery.value = false;
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 1);
});

test("concurrent rounds share one run", async () => {
  const h = await seeded();
  const [first, second] = [h.poller.runOnce(), h.poller.runOnce()];
  assert.equal(first, second);
  await first;
});

test("a failing source records a redacted error and keeps the level", async () => {
  const home = directory();
  const file = graphFile(home);
  createStore(file);
  seed(file);
  const store = createStore(file);
  const poller = createPoller({
    store,
    sources: { exec: (async () => { throw new Error("remote said token hunter2 is bad"); }) as Exec, env: { AZURE_DEVOPS_PAT: "hunter2" } },
    now: () => AT,
    deliver: async () => assert.fail("no delivery"),
    notifyUser: async () => {},
    log: () => {},
  });
  await poller.runOnce();
  const ticket = store.read().batches.b!.tickets["KIT-1"]!;
  assert.equal(ticket.level, "none");
  assert.match(ticket.error ?? "", /Release check failed: remote said token \*\*\* is bad/);
});

test("a ticket with a PR is not checked for release before its PR merged", async () => {
  const home = directory();
  const file = graphFile(home);
  const store = createStore(file);
  let graph: Graph = emptyGraph();
  graph = registerTicket(graph, "b", { id: "KIT-1", repo: "kit", pr: { kind: "github", url: "u", repo: "a/b", number: 1 }, release: { kind: "git-tag", remote: "r", tag: "v1" } }, "c");
  graph = registerTicket(graph, "b", { id: "APP-1", repo: "app" }, "c");
  graph = addDependency(graph, "b", "APP-1", "KIT-1", "release", AT);
  await store.update(() => graph);
  const commands: string[] = [];
  const poller = createPoller({
    store,
    sources: { exec: (async (command: string) => { commands.push(command); return { stdout: command === "gh" ? '{"state":"OPEN"}' : "", stderr: "" }; }) as Exec, env: {} },
    now: () => AT,
    deliver: async () => {},
    notifyUser: async () => {},
    log: () => {},
  });
  await poller.runOnce();
  assert.deepEqual(commands, ["gh"]);
});

test("manual marks through the operations mirror what the poller sees", async () => {
  const h = await seeded();
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  const result = await operations.mark({ batch: "b", ticket: "KIT-1", level: "release" });
  assert.match(result.text, /Tickets waiting on it with no other blocker: APP-1/);
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
  assert.equal(h.delivered.length, 0);
});

test("the store writes atomically, keeps no temporary files and refuses to overwrite a corrupt graph", async () => {
  const home = directory();
  const file = graphFile(home);
  const store = createStore(file);
  await Promise.all([1, 2, 3].map((n) => store.update((graph) => registerTicket(graph, "b", { id: `T-${n}`, repo: "r" }, "c"))));
  assert.deepEqual(Object.keys(createStore(file).read().batches.b!.tickets).sort(), ["T-1", "T-2", "T-3"]);
  assert.deepEqual(readdirSync(join(home, "plugin-data", "owner-dependencies")), ["graph.json"]);
  await assert.rejects(store.update(() => { throw new Error("rejected change"); }), /rejected change/);
  assert.equal(Object.keys(store.read().batches.b!.tickets).length, 3);

  writeFileSync(file, "{not json");
  assert.throws(() => createStore(file), /not valid JSON.*was not overwritten/);
  assert.equal(readFileSync(file, "utf8"), "{not json");
});

test("operations register the caller as coordinator and refuse bad input with the reason", async () => {
  const home = directory();
  const store = createStore(graphFile(home));
  const operations = createOperations(store, async () => ({ checked: 0, notified: 0 }), () => AT);
  const registered = await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", pr: "https://github.com/a/b/pull/3" }, "agent-7");
  assert.match(registered.text, /go to agent agent-7/);
  await operations.register({ batch: "b", ticket: "APP-1", repo: "app" }, "someone-else");
  assert.equal(store.read().batches.b!.coordinator, "agent-7");
  await assert.rejects(operations.addDependency({ batch: "b", ticket: "APP-1", on: "GHOST", condition: "merge" }), /"GHOST" is not registered/);
  await operations.addDependency({ batch: "b", ticket: "APP-1", on: "KIT-1", condition: "merge" });
  await assert.rejects(operations.addDependency({ batch: "b", ticket: "KIT-1", on: "APP-1", condition: "merge" }), /cycle/i);
  await assert.rejects(operations.register({ batch: "b", ticket: "X 1", repo: "r" }, "a"), /without spaces/);
  await assert.rejects(operations.register({ batch: "b", ticket: "X-1", repo: "r", pr: "https://example.com/pr/1" }, "a"), /not supported/);
  const status = operations.status({});
  assert.match(status.text, /b\/APP-1 \[app\] level=none; waiting for KIT-1 \(merge, now none\)/);
});

