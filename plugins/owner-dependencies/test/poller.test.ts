import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getTicket, registerTicket, sourceToken } from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { createPoller } from "../server/poller.ts";
import type { Exec } from "../server/sources.ts";
import { createStore, graphFile } from "../server/store.ts";
import { AT, directory, harness, known, merged, pair, scripted } from "./support.ts";

test("nothing is sent while the PR is open", async () => {
  const h = await harness(pair());
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(h.delivered.length, 0);
});

test("a merge is delivered to the coordinator exactly once across rounds", async () => {
  const h = await harness(pair());
  await h.poller.runOnce();
  merged(h.upstream);
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(h.delivered.length, 1);
  assert.equal(h.delivered[0]!.agent, "captain-agent");
  assert.match(h.delivered[0]!.message, /KIT-1 reached merge: APP-1's "merge" dependency is released\./);
  assert.match(h.delivered[0]!.message, /Now startable: APP-1\. Nothing was started automatically\./);
  assert.equal(h.users.length, 1);
  for (let round = 0; round < 3; round += 1) await h.poller.runOnce();
  assert.equal(h.delivered.length, 1, "later rounds do not repeat the message");
});

test("the notified state survives a restart of the store", async () => {
  const h = await harness(pair());
  merged(h.upstream);
  await h.poller.runOnce();
  const reopened = createStore(h.file);
  const again = createPoller({
    store: reopened,
    sources: { exec: scripted(h.upstream), env: {} },
    now: () => AT,
    deliver: async () => assert.fail("must not deliver again"),
    notifyUser: async () => assert.fail("must not notify again"),
    log: () => {},
  });
  assert.deepEqual(await again.runOnce(), { checked: 0, notified: 0 });
});

test("a failed delivery is retried after the backoff and counted once when it works", async () => {
  const h = await harness(pair());
  merged(h.upstream);
  h.failDelivery.value = true;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.match(h.logs.join("\n"), /could not deliver to captain-agent.*agent not reachable/);
  assert.equal(h.users.length, 1, "one user notification says the coordinator cannot be reached");
  h.failDelivery.value = false;
  h.time.now += 61_000;
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 1);
});

test("concurrent rounds share one run", async () => {
  const h = await harness(pair());
  const [first, second] = [h.poller.runOnce(), h.poller.runOnce()];
  assert.equal(first, second);
  await first;
});

test("a failing source records a redacted error and keeps the level", async () => {
  const home = directory();
  const store = createStore(graphFile(home));
  await store.update(() => pair());
  const poller = createPoller({
    store,
    sources: { exec: (async () => { throw new Error("remote said token hunter2 is bad"); }) as Exec, env: { AZURE_DEVOPS_PAT: "hunter2" } },
    now: () => AT,
    deliver: async () => assert.fail("no delivery"),
    notifyUser: async () => {},
    log: () => {},
  });
  await poller.runOnce();
  const state = known(store.read());
  assert.equal(state.level, "none");
  assert.match(state.error ?? "", /PR check failed: remote said token \*\*\* is bad/);
});

test("only a PR is ever queried: a ticket without one, or whose PR merged already, runs no command", async () => {
  const noPr = await harness(pair({ id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" } }, "release"));
  assert.deepEqual(await noPr.poller.runOnce(), { checked: 0, notified: 0 });
  assert.deepEqual(noPr.upstream.calls, []);
  const done = await harness(pair());
  merged(done.upstream);
  await done.poller.runOnce();
  const calls = done.upstream.calls.length;
  await done.poller.runOnce();
  assert.equal(done.upstream.calls.length, calls, "a merged PR is not asked about again");
});

test("a release is never detected: a merged PR with a release source leaves the release dependency waiting", async () => {
  const h = await harness(pair(undefined, "release"));
  merged(h.upstream);
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(known(h.store.read()).level, "merge");
  assert.equal(h.delivered.length, 0);
  assert.deepEqual(h.upstream.calls.map((call) => call.command), ["gh", "gh"], "only gh pr view and gh repo view ran");
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 }, "a merged PR is not asked about again while the release is still unconfirmed");
  assert.equal(h.upstream.calls.length, 2);
});

test("manual marks through the operations mirror what the poller sees", async () => {
  const h = await harness(pair(undefined, "release"));
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  const source = sourceToken(getTicket(h.store.read(), "b", "KIT-1")!);
  const result = await operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source });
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
  assert.match(status.text, /b\/APP-1 \[app\] level=none; source=[0-9a-f]{12}; waiting for KIT-1 \(merge, now none\)/);
});
