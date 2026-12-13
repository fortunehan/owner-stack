import assert from "node:assert/strict";
import { test } from "node:test";
import { refusal } from "../server/gate.ts";
import {
  GraphError,
  addDependency,
  emptyGraph,
  gate,
  pendingNotifications,
  registerTicket,
  setLevel,
  waitingEntries,
  type Graph,
} from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { badgeText } from "../shared/waiting.ts";
import { AT, CLONE, COMMIT, harness, pair, upstream } from "./support.ts";

const TAG = "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222";
const TAG_ONLY = { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" }, clone: CLONE, commit: COMMIT } as const;
const WITH_PR = {
  id: "KIT-1",
  repo: "kit",
  pr: { kind: "github", url: "https://github.com/acme/kit/pull/1", repo: "acme/kit", number: 1 },
  release: { kind: "git-tag", tag: "v1.0.0" },
  clone: CLONE,
} as const;

function ticket(h: Awaited<ReturnType<typeof harness>>, id = "KIT-1") {
  return h.store.read().batches.b!.tickets[id]!;
}

// 1. The release has to match the delivery commit

test("a PR merged into a branch other than the default branch does not count as merged", async () => {
  const h = await harness(pair(WITH_PR), upstream({ pr: { state: "MERGED", base: "release/1.0", defaultBranch: "main", commit: COMMIT }, tagCommit: TAG }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(ticket(h).level, "none");
  assert.equal(ticket(h).prState, "merged-elsewhere");
  assert.match(ticket(h).mergeNote ?? "", /merged into release\/1\.0, not the default branch main/);
  assert.equal(h.upstream.calls.some((call) => call.command === "git"), false, "no release check before the PR is delivered");
  assert.equal(h.delivered.length, 0);
});

test("a PR merged into the default branch raises the level and records the merge commit", async () => {
  const h = await harness(pair(WITH_PR), upstream({ pr: { state: "MERGED", base: "main", defaultBranch: "main", commit: COMMIT } }));
  await h.poller.runOnce();
  assert.equal(ticket(h).level, "merge");
  assert.equal(ticket(h).deliveryCommit, COMMIT);
  assert.equal(ticket(h).prState, "merged");
});

test("a tag that does not contain the delivery commit is not a release; one that does is", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG, contains: false }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(ticket(h).level, "none");
  assert.match(ticket(h).releaseNote ?? "", new RegExp(`tag v1\\.0\\.0 exists but does not contain the delivery commit ${COMMIT}`));
  assert.equal(h.delivered.length, 0);
  h.upstream.contains = true;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(ticket(h).level, "release");
  assert.equal(ticket(h).releaseNote, undefined);
  assert.match(h.delivered[0]!.message, /KIT-1 reached release via tag v1\.0\.0/);
});

test("the delivery commit comes from the merged PR and is what the tag is checked against", async () => {
  const h = await harness(pair(WITH_PR), upstream({ pr: { state: "MERGED", base: "main", defaultBranch: "main", commit: COMMIT }, tagCommit: TAG }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(ticket(h).level, "release");
  const ancestry = h.upstream.calls.find((call) => call.args.includes("merge-base"))!;
  assert.deepEqual(ancestry.args.slice(-2), [COMMIT, TAG]);
});

test("a version that appears without proof asks the coordinator once and never releases by itself", async () => {
  const noCommit = { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" }, clone: CLONE } as const;
  const h = await harness(pair(noCommit), upstream({ tagCommit: TAG }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(ticket(h).level, "none");
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0]!.message, /KIT-1: tag v1\.0\.0 appeared, but it cannot be shown to contain the delivery commit/);
  assert.match(h.delivered[0]!.message, /confirm with deps_mark \(ticket KIT-1, level release\)/);
  assert.match(h.delivered[0]!.message, /Nothing was released automatically\./);
  for (let round = 0; round < 3; round += 1) await h.poller.runOnce();
  assert.equal(h.delivered.length, 1, "the same version is mentioned once");
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.mark({ batch: "b", ticket: "KIT-1", level: "release" });
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
});

test("an npm version without gitHead needs confirmation, one whose gitHead contains the commit is released", async () => {
  const npm = { id: "KIT-1", repo: "kit", release: { kind: "npm", package: "kit", version: "1.0.0" }, clone: CLONE, commit: COMMIT } as const;
  const h = await harness(pair(npm), upstream({ npm: { version: "1.0.0" } }));
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(ticket(h).level, "none");
  assert.match(h.delivered[0]!.message, /npm kit@1\.0\.0 appeared.*no gitHead/);
  const g = await harness(pair(npm), upstream({ npm: { version: "1.0.0", gitHead: TAG } }));
  assert.deepEqual(await g.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(g.store.read().batches.b!.tickets["KIT-1"]!.level, "release");
});

// 2. Changing a source clears what was observed from the old one

test("changing the release source voids the reached level and the notified mark, and v2 is checked on its own", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG }));
  await h.poller.runOnce();
  assert.equal(ticket(h).level, "release");
  assert.equal(h.delivered.length, 1);
  const v2 = { ...TAG_ONLY, release: { kind: "git-tag", tag: "v2.0.0" } } as const;
  await h.store.update((graph) => registerTicket(graph, "b", v2, "captain-agent"));
  assert.equal(ticket(h).level, "none", "v1's level does not carry over to v2");
  assert.equal(h.store.read().batches.b!.deps[0]!.notifiedAt, undefined, "the notified record is void");
  h.upstream.tagCommit = null;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.equal(h.delivered.length, 1, "no message claims v2 was published");
  h.upstream.tagCommit = TAG;
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(h.delivered.length, 2);
});

test("a check that was running while the source changed does not write its result back", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG }));
  const v2 = { ...TAG_ONLY, release: { kind: "git-tag", tag: "v2.0.0" } } as const;
  const inner = h.upstream.calls;
  let changed = false;
  const store = h.store;
  const original = inner.push.bind(inner);
  inner.push = (...items) => {
    if (!changed && items.some((item) => item.args.includes("merge-base"))) {
      changed = true;
      void store.update((graph) => registerTicket(graph, "b", v2, "captain-agent"));
    }
    return original(...items);
  };
  await h.poller.runOnce();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(changed, true);
  assert.equal(ticket(h).level, "none", "the v1 result was dropped");
  assert.equal(h.delivered.length, 0);
});

test("a manual level survives a source change, an automatic one does not; an unchanged source keeps everything", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG }));
  await h.poller.runOnce();
  const unchanged = registerTicket(h.store.read(), "b", { ...TAG_ONLY, title: "renamed" }, "captain-agent");
  assert.equal(unchanged.batches.b!.tickets["KIT-1"]!.level, "release");
  assert.notEqual(unchanged.batches.b!.deps[0]!.notifiedAt, undefined);
  const moved = { ...TAG_ONLY, release: { kind: "git-tag", tag: "v9" } } as const;
  const manual = registerTicket(setLevel(h.store.read(), "b", "KIT-1", "release", AT), "b", moved, "c");
  assert.equal(manual.batches.b!.tickets["KIT-1"]!.level, "release");
  const auto = registerTicket(h.store.read(), "b", moved, "c");
  assert.equal(auto.batches.b!.tickets["KIT-1"]!.level, "none");
});

// 3. A release message that was not delivered is not lost

test("registering the same dependency again keeps an undelivered message pending", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG }));
  h.failDelivery.value = true;
  await h.poller.runOnce();
  assert.equal(pendingNotifications(h.store.read()).length, 1);
  await h.store.update((graph) => addDependency(graph, "b", "APP-1", "KIT-1", "release", AT));
  assert.equal(pendingNotifications(h.store.read()).length, 1, "the pending count is not cleared by deps_add");
  h.failDelivery.value = false;
  h.time.now += 61_000;
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  assert.equal(h.delivered.length, 1);
});

test("a manual mark that does not change what an edge needs leaves its pending message alone", () => {
  let graph = pair(TAG_ONLY);
  graph = setLevel(graph, "b", "KIT-1", "release", AT);
  assert.equal(pendingNotifications(graph).length, 0, "marking release is itself the report for a newly satisfied edge");
  let pending = pair(TAG_ONLY);
  pending = { ...pending, batches: { b: { ...pending.batches.b!, tickets: { ...pending.batches.b!.tickets, "KIT-1": { ...pending.batches.b!.tickets["KIT-1"]!, level: "release" } } } } };
  assert.equal(pendingNotifications(pending).length, 1);
  assert.equal(pendingNotifications(setLevel(pending, "b", "KIT-1", "release", AT)).length, 1);
  assert.equal(pendingNotifications(setLevel(pending, "b", "KIT-1", "merge", AT)).length, 0, "lowering below the condition re-arms instead");
});

test("an unreachable coordinator is retried with backoff, reported once, and a new coordinator receives the message", async () => {
  const h = await harness(pair(TAG_ONLY), upstream({ tagCommit: TAG }));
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
  await operations.addDependency({ batch: "b", ticket: "APP-1", on: "KIT-1", condition: "release" });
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
  const graph = pair(TAG_ONLY);
  const state = { skipUntil: 0 };
  const logs: string[] = [];
  const started = Date.now();
  const text = await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, graph, hang, (line) => logs.push(line), { timeoutMs: 40, state, clock: Date.now });
  assert.equal(text, undefined);
  assert.ok(Date.now() - started < 500, "returns shortly after the timeout, nowhere near the 30 second hook limit");
  assert.match(logs[0] ?? "", /wks_1.*no answer within 40 ms/);
  const again = Date.now();
  await refusal({ reason: "create", labels: {}, workspaceId: "wks_2" }, graph, hang, () => {}, { timeoutMs: 40, state, clock: Date.now });
  assert.ok(Date.now() - again < 20, "the cooldown skips the read");
  assert.equal(reads, 1);
});

test("resume, ticket labels and idle graphs never read the workspace", async () => {
  let reads = 0;
  const lookup = async () => {
    reads += 1;
    return null;
  };
  const graph = pair(TAG_ONLY);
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
  const h = await harness(pair(TAG_ONLY));
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", release: { type: "git-tag", tag: "v1.0.0" }, clone: CLONE, commit: COMMIT, coordinator: "self" }, "agent-2");
  assert.equal(h.store.read().batches.b!.coordinator, "agent-2");
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", release: { type: "git-tag", tag: "v1.0.0" }, clone: CLONE, commit: COMMIT, coordinator: "agent-3" }, "agent-2");
  assert.equal(h.store.read().batches.b!.coordinator, "agent-3");
});

// 5. Credentials and child environment (the rest is in sources.test.ts)

test("registering refuses credentials in URLs before anything is stored", async () => {
  const h = await harness(emptyGraph());
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", pr: "https://user:pw@github.com/a/b/pull/1" }, "c"), /must not contain credentials/);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", release: { type: "npm", package: "kit", version: "1.0.0", registry: "https://u:p@r.example/" } }, "c"), /must not contain credentials/);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", release: { type: "git-tag", tag: "v1", remote: "https://u:p@g.example/k.git" } }, "c"), /must not contain credentials/);
  await assert.rejects(operations.register({ batch: "b", ticket: "K-1", repo: "k", release: { type: "git-tag", tag: "v1" } }, "c"), /needs a local clone/);
  assert.deepEqual(h.store.read().batches, {});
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
