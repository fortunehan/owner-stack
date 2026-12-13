import assert from "node:assert/strict";
import { test } from "node:test";
import { refusal } from "../server/gate.ts";
import {
  GraphError,
  addDependency,
  emptyGraph,
  fingerprint,
  gate,
  observe,
  observed,
  pendingNotifications,
  registerTicket,
  setLevel,
  waitingEntries,
  type Graph,
  type TicketInput,
} from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { badgeText } from "../shared/waiting.ts";
import { AT, COMMIT, harness, merged, pair, upstream } from "./support.ts";

const PR_ONLY: TicketInput = { id: "KIT-1", repo: "kit", pr: { kind: "github", url: "https://github.com/acme/kit/pull/1", repo: "acme/kit", number: 1 } };
const OTHER_PR: TicketInput = { ...PR_ONLY, pr: { kind: "github", url: "https://github.com/acme/kit/pull/2", repo: "acme/kit", number: 2 } };

function ticket(h: Awaited<ReturnType<typeof harness>>, id = "KIT-1") {
  return observed(h.store.read().batches.b!.tickets[id]!);
}

// 1. Only a merge into the default branch counts

test("a PR merged into a branch other than the default branch does not count as merged", async () => {
  const h = await harness(pair(PR_ONLY), upstream({ pr: { state: "MERGED", base: "release/1.0", defaultBranch: "main", commit: COMMIT } }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(ticket(h).level, "none");
  assert.equal(ticket(h).prState, "merged-elsewhere");
  assert.match(ticket(h).mergeNote ?? "", /merged into release\/1\.0, not the default branch main/);
  assert.equal(h.delivered.length, 0);
});

test("a PR merged into the default branch raises the level and records the merge commit", async () => {
  const h = await harness(pair(PR_ONLY), upstream({ pr: { state: "MERGED", base: "main", defaultBranch: "main", commit: COMMIT } }));
  await h.poller.runOnce();
  assert.equal(ticket(h).level, "merge");
  assert.equal(ticket(h).deliveryCommit, COMMIT);
  assert.equal(ticket(h).prState, "merged");
});

// 2. Changing a source clears what was observed from the old one

test("changing the PR voids the reached level and the notified mark, and the new PR is checked on its own", async () => {
  const h = await harness(pair(PR_ONLY), upstream());
  merged(h.upstream);
  await h.poller.runOnce();
  assert.equal(ticket(h).level, "merge");
  assert.equal(h.delivered.length, 1);
  await h.store.update((graph) => registerTicket(graph, "b", OTHER_PR, "captain-agent"));
  assert.equal(ticket(h).level, "none", "the first PR's level does not carry over");
  assert.deepEqual(ticket(h).reported, [], "the notified record is void");
  h.upstream.pr.state = "OPEN";
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(h.delivered.length, 1, "no message claims the second PR merged");
  merged(h.upstream);
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(h.delivered.length, 2);
});

test("a check that was running while the source changed does not write its result back", async () => {
  const h = await harness(pair(PR_ONLY), upstream());
  merged(h.upstream);
  const store = h.store;
  let changed = false;
  const original = h.upstream.calls.push.bind(h.upstream.calls);
  h.upstream.calls.push = (...items) => {
    if (!changed) {
      changed = true;
      void store.update((graph) => registerTicket(graph, "b", OTHER_PR, "captain-agent"));
    }
    return original(...items);
  };
  await h.poller.runOnce();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(changed, true);
  assert.equal(ticket(h).level, "none", "the first PR's result was dropped");
  assert.equal(h.delivered.length, 0);
});

test("an unchanged source keeps everything, a changed one voids even a manual level", async () => {
  const h = await harness(pair(PR_ONLY), upstream());
  merged(h.upstream);
  await h.poller.runOnce();
  const unchanged = registerTicket(h.store.read(), "b", { ...PR_ONLY, title: "renamed" }, "captain-agent");
  assert.equal(observed(unchanged.batches.b!.tickets["KIT-1"]!).level, "merge");
  assert.deepEqual(observed(unchanged.batches.b!.tickets["KIT-1"]!).reported, ["APP-1 merge"]);
  const manual = registerTicket(setLevel(h.store.read(), "b", "KIT-1", "release", AT), "b", OTHER_PR, "c");
  assert.equal(observed(manual.batches.b!.tickets["KIT-1"]!).level, "none", "a manual confirmation for one PR does not carry over to another");
  assert.equal(waitingEntries(manual).length, 1);
});

// 3. A message that was not delivered is not lost

test("registering the same dependency again keeps an undelivered message pending", async () => {
  const h = await harness(pair(PR_ONLY), upstream());
  merged(h.upstream);
  h.failDelivery.value = true;
  await h.poller.runOnce();
  assert.equal(pendingNotifications(h.store.read()).length, 1);
  await h.store.update((graph) => addDependency(graph, "b", "APP-1", "KIT-1", "merge", AT));
  assert.equal(pendingNotifications(h.store.read()).length, 1, "the pending count is not cleared by deps_add");
  h.failDelivery.value = false;
  h.time.now += 61_000;
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  assert.equal(h.delivered.length, 1);
});

test("a manual mark that does not change what an edge needs leaves its pending message alone", () => {
  let graph = pair(PR_ONLY);
  graph = setLevel(graph, "b", "KIT-1", "merge", AT);
  assert.equal(pendingNotifications(graph).length, 0, "marking merge is itself the report for a newly satisfied edge");
  const base = pair(PR_ONLY);
  const pending = observe(base, "b", "KIT-1", { at: AT, fingerprint: fingerprint(base.batches.b!.tickets["KIT-1"]!), prState: "merged" });
  assert.equal(pendingNotifications(pending).length, 1);
  assert.equal(pendingNotifications(setLevel(pending, "b", "KIT-1", "merge", AT)).length, 1);
  assert.equal(pendingNotifications(setLevel(pending, "b", "KIT-1", "interface", AT)).length, 0, "lowering below the condition re-arms instead");
});

test("an unreachable coordinator is retried with backoff, reported once, and a new coordinator receives the message", async () => {
  const h = await harness(pair(PR_ONLY), upstream());
  merged(h.upstream);
  let attempts = 0;
  h.failDelivery.value = true;
  const seen = h.delivered;
  const failing = async () => {
    attempts = h.logs.filter((line) => line.includes("could not deliver")).length;
  };
  await h.poller.runOnce();
  await failing();
  assert.equal(attempts, 1);
  for (const step of [1_000, 10_000, 30_000]) {
    h.time.now += step;
    await h.poller.runOnce();
  }
  await failing();
  assert.equal(attempts, 1, "nothing is logged inside the first backoff window");
  assert.equal(h.attempts.value, 1, "nothing is retried inside the first 60 second backoff window");
  assert.equal(h.users.filter((note) => note.title === "Dependency messages cannot be delivered").length, 1);
  h.time.now += 25_000;
  await h.poller.runOnce();
  assert.equal(h.attempts.value, 2, "retried once the backoff has passed");
  h.time.now += 60_000;
  await h.poller.runOnce();
  assert.equal(h.attempts.value, 2, "the second window is longer (120 s), so 60 s later nothing is retried");
  assert.equal(h.users.filter((note) => note.title === "Dependency messages cannot be delivered").length, 1, "still reported once");
  assert.equal(pendingNotifications(h.store.read()).length, 1, "the message is still pending");

  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.addDependency({ batch: "b", ticket: "APP-1", on: "KIT-1", condition: "merge" });
  assert.equal(pendingNotifications(h.store.read()).length, 1, "deps_add does not drop it");
  h.failDelivery.value = false;
  h.time.now += 10 * 60_000;
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  assert.equal(seen.length, 1);
});

// 4. The workspace metadata read has its own timeout

test("a metadata read that never answers lets the agent open within the timeout and pauses further reads", async () => {
  let reads = 0;
  const hang = () => {
    reads += 1;
    return new Promise<never>(() => {});
  };
  const graph = pair(PR_ONLY, "release");
  const state = new Map<string, number>();
  const logs: string[] = [];
  const started = Date.now();
  const text = await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, graph, hang, (line) => logs.push(line), { timeoutMs: 40, state, clock: Date.now });
  assert.equal(text, undefined);
  assert.ok(Date.now() - started < 500, "returns shortly after the timeout, nowhere near the 30 second hook limit");
  assert.match(logs[0] ?? "", /wks_1.*no answer within 40 ms/);
  const again = Date.now();
  await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, graph, hang, () => {}, { timeoutMs: 40, state, clock: Date.now });
  assert.ok(Date.now() - again < 20, "the cooldown skips the read of the same workspace");
  assert.equal(reads, 1);
});

test("resume, ticket labels and idle graphs never read the workspace", async () => {
  let reads = 0;
  const lookup = async () => {
    reads += 1;
    return null;
  };
  const graph = pair(PR_ONLY, "release");
  const quiet = () => {};
  await refusal({ reason: "resume", labels: {}, workspaceId: "w" }, graph, lookup, quiet);
  await refusal({ reason: "refresh", labels: {}, workspaceId: "w" }, graph, lookup, quiet);
  await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: "w" }, graph, lookup, quiet);
  await refusal({ reason: "create", labels: {}, workspaceId: "w" }, setLevel(graph, "b", "KIT-1", "release", AT), lookup, quiet);
  assert.equal(reads, 0);
  await refusal({ reason: "create", labels: {}, workspaceId: "w" }, graph, lookup, quiet);
  assert.equal(reads, 1);
});

test('the coordinator can be handed to the calling agent with "self" or to a named agent', async () => {
  const h = await harness(pair(PR_ONLY));
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", coordinator: "self" }, "agent-2");
  assert.equal(h.store.read().batches.b!.coordinator, "agent-2");
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", coordinator: "agent-3" }, "agent-2");
  assert.equal(h.store.read().batches.b!.coordinator, "agent-3");
});

// 5. Credentials in addresses (the rest is in sources.test.ts)

test("registering refuses credentials, query strings and fragments in the PR address before anything is stored", async () => {
  const h = await harness(emptyGraph());
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", pr: "https://user:pw@github.com/a/b/pull/1" }, "c"), /must not contain credentials/);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", pr: "https://github.com/a/b/pull/1?token=DEMO" }, "c"), (error: unknown) => {
    assert.match((error as Error).message, /query string or a fragment/);
    assert.ok(!(error as Error).message.includes("DEMO"));
    return true;
  });
  assert.deepEqual(h.store.read().batches, {});
  assert.ok(!JSON.stringify(h.store.read()).includes("DEMO"), "nothing of it reached the graph file");
});

// 6. Own properties and per-batch badges

test("ids that exist on Object.prototype are not found by accident and __proto__ is refused", async () => {
  let graph: Graph = registerTicket(emptyGraph(), "b", { id: "APP-1", repo: "app" }, "c");
  assert.throws(() => addDependency(graph, "b", "APP-1", "constructor", "merge", AT), /"constructor" is not registered/);
  assert.throws(() => addDependency(graph, "b", "toString", "APP-1", "merge", AT), /"toString" is not registered/);
  assert.throws(() => addDependency(graph, "hasOwnProperty", "APP-1", "APP-1", "merge", AT), GraphError);
  assert.throws(() => registerTicket(graph, "b", { id: "__proto__", repo: "r" }, "c"), /reserved/);
  assert.throws(() => registerTicket(graph, "__proto__", { id: "T-1", repo: "r" }, "c"), /reserved/);
  graph = registerTicket(graph, "constructor", { id: "constructor", repo: "r" }, "c");
  assert.deepEqual(Object.keys(graph.batches).sort(), ["b", "constructor"]);
  assert.deepEqual(gate(graph, "constructor"), []);
});

test("the badge follows the same batch rules as the gate", () => {
  let graph = emptyGraph();
  for (const batch of ["one", "two"]) {
    graph = registerTicket(graph, batch, { id: "KIT-1", repo: "kit" }, "c");
    graph = registerTicket(graph, batch, { id: "APP-1", repo: "app" }, "c");
  }
  graph = addDependency(graph, "one", "APP-1", "KIT-1", "release", AT);
  const entries = waitingEntries(graph);
  for (const hint of [undefined, "one", "two", "three"]) {
    const waiting = gate(graph, "APP-1", hint).length > 0;
    assert.equal(badgeText(entries, "APP-1", hint) !== undefined, waiting, `hint ${hint}`);
  }
  assert.equal(badgeText(entries, "APP-1", "two"), undefined, "the same ticket id in another batch shows no badge");
  assert.equal(badgeText(entries, "APP-1", "one"), "KIT-1 (release)");
  assert.equal(badgeText(entries, "constructor"), undefined);
});
