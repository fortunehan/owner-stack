import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { refusal } from "../server/gate.ts";
import {
  fingerprint,
  gate,
  markNotified,
  observe,
  observed,
  pendingNotifications,
  registerTicket,
  setLevel,
  sourceToken,
  status,
  watchTargets,
  waitingEntries,
  type Graph,
  type TicketInput,
} from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { createStore } from "../server/store.ts";
import { AT, harness, known, merged, pair, upstream } from "./support.ts";

const PR = (number: number, repo = "acme/kit") => ({ kind: "github", url: `https://github.com/${repo}/pull/${number}`, repo, number }) as const;
const V1: TicketInput = { id: "KIT-1", repo: "kit", pr: PR(1), release: { kind: "git-tag", tag: "v1.0.0" } };

const CHANGES: [string, TicketInput][] = [
  ["another PR", { ...V1, pr: PR(2) }],
  ["a PR of another repository", { ...V1, pr: PR(1, "acme/other") }],
  ["no PR", { id: "KIT-1", repo: "kit", release: V1.release }],
  ["another tag", { ...V1, release: { kind: "git-tag", tag: "v2.0.0" } }],
  ["an npm version instead", { ...V1, release: { kind: "npm", package: "kit", version: "1.0.0" } }],
  ["no expected release", { id: "KIT-1", repo: "kit", pr: V1.pr }],
  ["another repository", { ...V1, repo: "kit-fork" }],
];

function ticketOf(graph: Graph, id = "KIT-1") {
  return graph.batches.b!.tickets[id]!;
}

function seenUnder(graph: Graph, extra: Partial<Parameters<typeof observe>[3]>) {
  return { at: AT, fingerprint: fingerprint(ticketOf(graph)), ...extra };
}

const mergedByCheck = (told: boolean) => (): Graph => {
  const base = pair(V1);
  let graph = observe(base, "b", "KIT-1", seenUnder(base, { prState: "merged", mergeNote: "n", error: "old error", deliveryCommit: "abc1234" }));
  if (told) graph = markNotified(graph, "b", pendingNotifications(graph)[0]!.edges, AT, "captain-agent");
  return graph;
};

const STATES: [string, () => Graph, (graph: Graph) => void][] = [
  ["merged by a check, coordinator told", mergedByCheck(true), (graph) => assert.deepEqual(observed(ticketOf(graph)).reported, ["APP-1 merge"])],
  ["merged by a check, message pending", mergedByCheck(false), (graph) => assert.equal(pendingNotifications(graph).length, 1)],
  ["confirmed by hand", () => setLevel(pair(V1), "b", "KIT-1", "release", AT), (graph) => assert.equal(waitingEntries(graph).length, 0)],
];

// State x operation. Everything recorded for a source is addressed through `observed` and `bind`, so one table covers it.

for (const [state, build, holds] of STATES) {
  test(`[${state}] registering the same source again keeps every record`, () => {
    const graph = build();
    const again = registerTicket(graph, "b", { ...V1, title: "renamed" }, "someone");
    assert.deepEqual(observed(ticketOf(again)), observed(ticketOf(graph)));
    holds(again);
  });

  for (const [change, input] of CHANGES) {
    test(`[${state}] re-registering with ${change} voids all of it`, () => {
      const graph = build();
      const changed = registerTicket(graph, "b", input, "captain-agent");
      const now = observed(ticketOf(changed));
      assert.equal(now.fingerprint, fingerprint(ticketOf(changed)));
      assert.notEqual(now.fingerprint, observed(ticketOf(graph)).fingerprint);
      assert.deepEqual(
        { level: now.level, reported: now.reported, prState: now.prState, mergeNote: now.mergeNote, error: now.error, deliveryCommit: now.deliveryCommit },
        { level: "none", reported: [], prState: undefined, mergeNote: undefined, error: undefined, deliveryCommit: undefined },
      );
      assert.equal(gate(changed, "APP-1").length, 1, "the dependant waits again");
      assert.equal(waitingEntries(changed).length, 1);
      assert.equal(pendingNotifications(changed).length, 0, "nothing is announced for the new source");
      assert.equal(status(changed, "b", "KIT-1")[0]!.level, "none");
      assert.equal(watchTargets(changed).length, 1);

      // a check that started under the old source is dropped, whatever it found
      const late = observe(changed, "b", "KIT-1", { at: AT, fingerprint: fingerprint(ticketOf(graph)), prState: "merged" });
      assert.equal(late, changed, "the late result is not written back");
      assert.equal(known(late).level, "none");

      // a receipt that was issued for the old source is dropped, even after the new one reached the same level
      const receipt = pendingNotifications(graph).flatMap((note) => note.edges);
      const reached = observe(changed, "b", "KIT-1", seenUnder(changed, { prState: "merged" }));
      const stale = markNotified(reached, "b", receipt, AT, "captain-agent");
      assert.equal(pendingNotifications(stale).length, 1, "the new source's merge is still announced");
      const fresh = markNotified(reached, "b", pendingNotifications(reached)[0]!.edges, AT, "captain-agent");
      assert.equal(pendingNotifications(fresh).length, 0);
    });
  }

  test(`[${state}] a check for the current source is applied`, () => {
    const graph = build();
    const checked = observe(graph, "b", "KIT-1", seenUnder(graph, { error: "later error" }));
    assert.equal(known(checked).error, "later error");
    assert.equal(known(checked).level, known(graph).level);
  });

  test(`[${state}] a manual mark is bound to the current source and the next change voids it`, () => {
    const graph = build();
    const marked = setLevel(graph, "b", "KIT-1", "release", AT, sourceToken(ticketOf(graph)));
    assert.equal(known(marked).fingerprint, fingerprint(ticketOf(marked)));
    for (const [, input] of CHANGES) {
      assert.equal(known(registerTicket(marked, "b", input, "c")).level, "none");
    }
    const there = registerTicket(marked, "b", CHANGES[0]![1], "c");
    const back = registerTicket(there, "b", V1, "c");
    assert.equal(known(back).level, "none", "going back to the first source does not bring the old confirmation back");
  });

  test(`[${state}] a stored graph keeps what belongs to its source and drops the rest on load`, async () => {
    const h = await harness(build());
    const kept = createStore(h.file).read();
    assert.deepEqual(observed(ticketOf(kept)), observed(ticketOf(h.store.read())));

    const text = JSON.parse(readFileSync(h.file, "utf8")) as Graph;
    ticketOf(text).release = { kind: "git-tag", tag: "edited-by-hand" };
    writeFileSync(h.file, JSON.stringify(text));
    const dropped = createStore(h.file).read();
    assert.equal(known(dropped).level, "none");
    assert.deepEqual(known(dropped).reported, []);
  });
}

test("a graph stored before fingerprints counts as not released: no level, no notified mark", async () => {
  const h = await harness(pair(V1));
  const legacy = JSON.parse(readFileSync(h.file, "utf8")) as Record<string, any>;
  const batch = legacy.batches.b;
  Object.assign(batch.tickets["KIT-1"], { level: "release", levelSource: "manual", prState: "merged", releaseNote: "x", clone: "/work/kit", commit: "abc1234", unproven: { key: "k", text: "t", notifiedAt: AT } });
  delete batch.tickets["KIT-1"].state;
  batch.deps[0].notifiedAt = AT;
  writeFileSync(h.file, JSON.stringify(legacy));

  const reopened = createStore(h.file);
  const ticket = reopened.read().batches.b!.tickets["KIT-1"]! as unknown as Record<string, unknown>;
  for (const field of ["level", "levelSource", "prState", "releaseNote", "unproven", "clone", "commit"]) assert.equal(ticket[field], undefined, field);
  assert.equal((reopened.read().batches.b!.deps[0] as unknown as Record<string, unknown>).notifiedAt, undefined);
  assert.equal(status(reopened.read(), "b", "KIT-1")[0]!.level, "none");
  assert.equal(gate(reopened.read(), "APP-1").length, 1);
  assert.equal(pendingNotifications(reopened.read()).length, 0, "nothing is announced for a record that cannot be trusted");
  assert.equal(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, reopened.read(), async () => null, () => {}), "APP-1 is not released: waiting for KIT-1 (needs merge, now none).");
});

test("a graph written by the previous version, whose fingerprint included clone and commit, loses its levels", async () => {
  const h = await harness(pair(V1));
  const graph = JSON.parse(readFileSync(h.file, "utf8")) as Record<string, any>;
  graph.batches.b.tickets["KIT-1"].state = { fingerprint: JSON.stringify(["kit", ["github", "acme/kit", 1], ["git-tag", "origin", "v1.0.0"], "/work/kit", "abc"]), level: "release", reported: ["APP-1 merge"] };
  writeFileSync(h.file, JSON.stringify(graph));
  const reopened = createStore(h.file).read();
  assert.equal(known(reopened).level, "none");
  assert.equal(gate(reopened, "APP-1").length, 1);
});

// A delivery that is in flight when the source changes

test("a message delivered for the first PR does not mark the second as announced, which is announced when it merges", async () => {
  const h = await harness(pair(V1), upstream());
  merged(h.upstream);
  h.duringDelivery.run = async () => {
    h.duringDelivery.run = undefined;
    await h.store.update((graph) => registerTicket(graph, "b", { ...V1, pr: PR(2) }, "captain-agent"));
  };
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.equal(known(h.store.read()).level, "none", "the second PR is not merged by the first one's message");
  assert.deepEqual(known(h.store.read()).reported, []);
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 }, "the second PR is checked and announced once it merged");
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
});

// Releases are confirmed by hand

test("waiting on a release says who confirms it, and deps_mark with the current source lifts it for that source only", async () => {
  for (const release of [{ kind: "npm", package: "kit", version: "1.0.0" }, { kind: "git-tag", tag: "v1.0.0" }] as const) {
    const input: TicketInput = { id: "KIT-1", repo: "kit", release };
    const h = await harness(pair(input, "release"), upstream());
    assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
    assert.deepEqual(h.upstream.calls, [], "no command runs for a release source");
    assert.equal(h.delivered.length, 0);
    assert.equal(h.users.length, 0);

    const why = await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {});
    assert.match(why ?? "", /APP-1 is not released: waiting for KIT-1 \(needs release, now none; release of (tag v1\.0\.0|npm kit@1\.0\.0) needs the coordinator's confirmation with deps_mark\)\./);
    assert.match(status(h.store.read(), "b", "KIT-1")[0]!.notes.join("\n"), /needs the coordinator's confirmation with deps_mark/);

    const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
    await operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: sourceToken(ticketOf(h.store.read())) });
    assert.equal(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {}), undefined);
    assert.equal(status(h.store.read(), "b", "KIT-1")[0]!.notes.length, 0, "after the confirmation nothing says it needs one");

    const registered = await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", release: release.kind === "npm" ? { type: "npm", package: "kit", version: "1.0.1" } : { type: "git-tag", tag: "v1.0.1" } }, "captain-agent");
    assert.match(registered.text, /source changed.*void/);
    assert.match(registered.text, /not checked automatically/);
    assert.ok(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {}), "the next release is not confirmed");
  }
});

// Per-workspace metadata cooldown

test("a workspace whose metadata read hangs does not stop the gate for another workspace", async () => {
  const graph = pair(V1);
  const state = new Map<string, number>();
  let clock = 1_000;
  const reads: string[] = [];
  const lookup = (id: string) => {
    reads.push(id);
    return id === "wks_hang" ? new Promise<never>(() => {}) : Promise.resolve({ ticket: "APP-1" });
  };
  const options = { timeoutMs: 20, state, clock: () => clock };
  const log: string[] = [];
  assert.equal(await refusal({ reason: "create", labels: {}, workspaceId: "wks_hang" }, graph, lookup, (line) => log.push(line), options), undefined);
  assert.match(await refusal({ reason: "create", labels: {}, workspaceId: "wks_other" }, graph, lookup, () => {}, options) ?? "", /APP-1 is not released/, "the other workspace is still checked and refused");
  assert.equal(await refusal({ reason: "create", labels: {}, workspaceId: "wks_hang" }, graph, lookup, () => {}, options), undefined);
  assert.deepEqual(reads, ["wks_hang", "wks_other"], "the cooling workspace is not read again");
  clock += 31_000;
  await refusal({ reason: "create", labels: {}, workspaceId: "wks_hang" }, graph, lookup, () => {}, options);
  assert.deepEqual(reads, ["wks_hang", "wks_other", "wks_hang"], "after the cooldown it is read again");
  assert.equal(state.size, 1, "expired cooldowns are dropped");
});

// Backoff and the one-time alert survive a new poller and a restart

test("a rebuilt poller or a restart keeps the retry backoff and does not raise the alarm again", async () => {
  const h = await harness(pair(V1), upstream());
  merged(h.upstream);
  h.failDelivery.value = true;
  await h.poller.runOnce();
  assert.equal(h.attempts.value, 1);
  const alerts = () => h.users.filter((note) => note.title === "Dependency messages cannot be delivered").length;
  assert.equal(alerts(), 1);

  const rebuilt = h.rebuild();
  h.time.now += 10_000;
  await rebuilt.runOnce();
  assert.equal(h.attempts.value, 1, "the new poller does not retry inside the backoff window");

  const restarted = h.rebuild(createStore(h.file));
  await restarted.runOnce();
  assert.equal(h.attempts.value, 1, "nor does one on a store reloaded from the file");

  h.time.now += 60_000;
  await restarted.runOnce();
  assert.equal(h.attempts.value, 2, "it retries once the window has passed");
  assert.equal(alerts(), 1, "and does not alert a second time");
  assert.equal(createStore(h.file).read().delivery?.[0]?.failures, 2);

  h.failDelivery.value = false;
  h.time.now += 10 * 60_000;
  assert.deepEqual(await h.rebuild(createStore(h.file)).runOnce(), { checked: 0, notified: 1 });
  assert.equal(createStore(h.file).read().delivery, undefined, "a coordinator that was reached has no trouble record");
});

test("a coordinator that no batch uses any more leaves no trouble record behind", async () => {
  const h = await harness(pair(V1), upstream());
  merged(h.upstream);
  h.failDelivery.value = true;
  await h.poller.runOnce();
  assert.equal(h.store.read().delivery?.length, 1);
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", pr: "https://github.com/acme/kit/pull/1", coordinator: "new-agent" }, "new-agent");
  h.failDelivery.value = false;
  h.time.now += 10 * 60_000;
  await h.poller.runOnce();
  assert.equal(h.store.read().delivery, undefined);
  assert.equal(h.delivered[0]!.agent, "new-agent");
});
