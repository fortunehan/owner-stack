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
  status,
  watchTargets,
  waitingEntries,
  type Graph,
  type TicketInput,
} from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { createStore } from "../server/store.ts";
import { AT, CLONE, COMMIT, harness, known, pair, upstream } from "./support.ts";

const TAG = "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222";
const V1: TicketInput = { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" }, clone: CLONE, commit: COMMIT };

const CHANGES: [string, TicketInput][] = [
  ["another tag", { ...V1, release: { kind: "git-tag", tag: "v2.0.0" } }],
  ["another remote for the same tag", { ...V1, release: { kind: "git-tag", tag: "v1.0.0", remote: "upstream" } }],
  ["another clone", { ...V1, clone: "/work/elsewhere" }],
  ["another delivery commit", { ...V1, commit: "cccc3333cccc3333cccc3333cccc3333cccc3333" }],
  ["another repository", { ...V1, repo: "kit-fork" }],
  ["a PR added", { ...V1, pr: { kind: "github", url: "https://github.com/acme/kit/pull/9", repo: "acme/kit", number: 9 } }],
  ["an npm version instead", { id: "KIT-1", repo: "kit", release: { kind: "npm", package: "kit", version: "1.0.0" } }],
];

function ticketOf(graph: Graph, id = "KIT-1") {
  return graph.batches.b!.tickets[id]!;
}

function seenUnder(graph: Graph, extra: Partial<Parameters<typeof observe>[3]>) {
  return { at: AT, fingerprint: fingerprint(ticketOf(graph)), ...extra };
}

/** KIT-1 at "release" for V1, found by a check; whether the coordinator was told is the variable. */
const RELEASED = (told: boolean) => (): Graph => {
  let graph = observe(pair(V1), "b", "KIT-1", seenUnder(pair(V1), { released: true, prState: "merged", releaseNote: "n", error: "old error", deliveryCommit: COMMIT }));
  if (told) graph = markNotified(graph, "b", pendingNotifications(graph)[0]!.edges, AT);
  return graph;
};

const STATES: [string, () => Graph, (graph: Graph) => void][] = [
  ["released by a check, coordinator told", RELEASED(true), (graph) => assert.deepEqual(observed(ticketOf(graph)).reported, ["APP-1 release"])],
  ["released by a check, message pending", RELEASED(false), (graph) => assert.equal(pendingNotifications(graph).length, 1)],
  ["confirmed by hand", () => setLevel(pair(V1), "b", "KIT-1", "release", AT), (graph) => assert.equal(waitingEntries(graph).length, 0)],
  [
    "unproven version, coordinator asked",
    () => {
      const base = pair(V1);
      const graph = observe(base, "b", "KIT-1", seenUnder(base, { unproven: "tag v1.0.0 appeared, unproven" }));
      return markNotified(graph, "b", [], AT, pendingNotifications(graph)[0]!.confirmations);
    },
    (graph) => assert.ok(observed(ticketOf(graph)).prompted),
  ],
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
        { level: now.level, reported: now.reported, unproven: now.unproven, prompted: now.prompted, prState: now.prState, releaseNote: now.releaseNote, error: now.error, deliveryCommit: now.deliveryCommit },
        { level: "none", reported: [], unproven: undefined, prompted: undefined, prState: undefined, releaseNote: undefined, error: undefined, deliveryCommit: undefined },
      );
      assert.equal(gate(changed, "APP-1").length, 1, "the dependant waits again");
      assert.equal(waitingEntries(changed).length, 1);
      assert.equal(pendingNotifications(changed).length, 0, "nothing is announced for the new source");
      assert.equal(status(changed, "b", "KIT-1")[0]!.level, "none");
      assert.equal(watchTargets(changed).length, 1, "the new source is checked");

      // a check that started under the old source is dropped, whatever it found
      const late = observe(changed, "b", "KIT-1", { at: AT, fingerprint: fingerprint(ticketOf(graph)), released: true, prState: "merged" });
      assert.equal(late, changed, "the late result is not written back");
      assert.equal(known(late).level, "none");

      // a receipt that was issued for the old source is dropped, even after the new one reached the same level
      const receipt = pendingNotifications(graph).flatMap((note) => note.edges);
      const reached = setLevel(changed, "b", "KIT-1", "none", AT);
      const released = observe(reached, "b", "KIT-1", seenUnder(reached, { released: true }));
      const stale = markNotified(released, "b", receipt, AT);
      assert.equal(pendingNotifications(stale).length, 1, "the v2 release is still announced");
      const fresh = markNotified(released, "b", pendingNotifications(released)[0]!.edges, AT);
      assert.equal(pendingNotifications(fresh).length, 0);
    });
  }

  test(`[${state}] a check or receipt for the current source is applied`, () => {
    const graph = build();
    const checked = observe(graph, "b", "KIT-1", seenUnder(graph, { error: "later error" }));
    assert.equal(known(checked).error, "later error");
    assert.equal(known(checked).level, known(graph).level);
  });

  test(`[${state}] a manual mark is bound to the current source and the next change voids it`, () => {
    const graph = build();
    const marked = setLevel(graph, "b", "KIT-1", "release", AT);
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
  Object.assign(batch.tickets["KIT-1"], { level: "release", levelSource: "manual", prState: "merged", releaseNote: "x", unproven: { key: "k", text: "t", notifiedAt: AT } });
  delete batch.tickets["KIT-1"].state;
  batch.deps[0].notifiedAt = AT;
  writeFileSync(h.file, JSON.stringify(legacy));

  const reopened = createStore(h.file);
  const ticket = reopened.read().batches.b!.tickets["KIT-1"]! as unknown as Record<string, unknown>;
  for (const field of ["level", "levelSource", "prState", "releaseNote", "unproven"]) assert.equal(ticket[field], undefined, field);
  assert.equal((reopened.read().batches.b!.deps[0] as unknown as Record<string, unknown>).notifiedAt, undefined);
  assert.equal(status(reopened.read(), "b", "KIT-1")[0]!.level, "none");
  assert.equal(gate(reopened.read(), "APP-1").length, 1);
  assert.equal(pendingNotifications(reopened.read()).length, 0, "nothing is announced for a record that cannot be trusted");
  assert.equal(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, reopened.read(), async () => null, () => {}), "APP-1 is not released: waiting for KIT-1 (needs release, now none).");
});

test("a confirmation receipt issued for v1 is not applied to a v2 that is also unproven", () => {
  const v1 = observe(pair(V1), "b", "KIT-1", seenUnder(pair(V1), { unproven: "tag v1.0.0 appeared, unproven" }));
  const receipt = pendingNotifications(v1)[0]!.confirmations;
  const v2Input = { ...V1, release: { kind: "git-tag", tag: "v2.0.0" } } as const;
  const v2 = registerTicket(v1, "b", v2Input, "captain-agent");
  const unproven = observe(v2, "b", "KIT-1", seenUnder(v2, { unproven: "tag v2.0.0 appeared, unproven" }));
  const stale = markNotified(unproven, "b", [], AT, receipt);
  assert.equal(known(stale).prompted, undefined);
  assert.equal(pendingNotifications(stale)[0]!.confirmations.length, 1, "v2 is still to be asked about");
  const fresh = markNotified(stale, "b", [], AT, pendingNotifications(stale)[0]!.confirmations);
  assert.ok(known(fresh).prompted);
  assert.equal(pendingNotifications(fresh).length, 0);
});

// A delivery that is in flight when the source changes

test("a message delivered for v1 does not mark v2 as announced, and v2 is announced when it is released", async () => {
  const h = await harness(pair(V1), upstream({ tagCommit: TAG }));
  const v2: TicketInput = { ...V1, release: { kind: "git-tag", tag: "v2.0.0" } };
  h.duringDelivery.run = async () => {
    h.duringDelivery.run = undefined;
    await h.store.update((graph) => registerTicket(graph, "b", v2, "captain-agent"));
  };
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.match(h.delivered[0]!.message, /tag v1\.0\.0/);
  assert.equal(known(h.store.read()).level, "none", "v2 is not released by v1's message");
  assert.deepEqual(known(h.store.read()).reported, []);
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 }, "v2 is checked and announced once it is out");
  assert.match(h.delivered[1]!.message, /tag v2\.0\.0/);
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
});

test("a confirmation prompt delivered for v1 does not stand for v2", async () => {
  const noCommit: TicketInput = { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" }, clone: CLONE };
  const h = await harness(pair(noCommit), upstream({ tagCommit: TAG }));
  h.duringDelivery.run = async () => {
    h.duringDelivery.run = undefined;
    await h.store.update((graph) => registerTicket(graph, "b", { ...noCommit, release: { kind: "git-tag", tag: "v2.0.0" } }, "captain-agent"));
  };
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 1);
  assert.equal(known(h.store.read()).prompted, undefined);
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 2, "v2 is asked about on its own");
  assert.match(h.delivered[1]!.message, /tag v2\.0\.0/);
});

// The confirmation prompt is sent once per source fingerprint

test("a version that vanishes and returns is not asked about again; another source is", async () => {
  const noCommit: TicketInput = { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1.0.0" }, clone: CLONE };
  const h = await harness(pair(noCommit), upstream({ tagCommit: TAG }));
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0]!.message, /confirm with deps_mark/);

  h.upstream.tagCommit = null;
  await h.poller.runOnce();
  assert.equal(known(h.store.read()).unproven, undefined, "the version is gone");
  assert.ok(known(h.store.read()).prompted, "but the coordinator was asked for this source");
  h.upstream.tagCommit = TAG;
  for (let round = 0; round < 3; round += 1) await h.poller.runOnce();
  assert.equal(h.delivered.length, 1, "no second prompt for the same source");
  assert.ok(known(h.store.read()).unproven, "the version is still shown as needing confirmation");

  const reopened = h.rebuild(createStore(h.file));
  await reopened.runOnce();
  assert.equal(h.delivered.length, 1, "a new poller on the reloaded file does not ask again");

  await h.store.update((graph) => registerTicket(graph, "b", { ...noCommit, release: { kind: "git-tag", tag: "v1.0.1" } }, "captain-agent"));
  await h.poller.runOnce();
  assert.equal(h.delivered.length, 2, "another source is asked about once");
  assert.match(h.delivered[1]!.message, /tag v1\.0\.1/);
});

// npm sources are confirmed by hand

test("an npm version is never checked; waiting on it says who confirms, and deps_mark lifts it for that version only", async () => {
  const npm: TicketInput = { id: "KIT-1", repo: "kit", release: { kind: "npm", package: "kit", version: "1.0.0" } };
  const h = await harness(pair(npm), upstream());
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 0 });
  assert.deepEqual(h.upstream.calls, [], "no command runs for an npm source");
  assert.equal(known(h.store.read()).error, undefined, "and nothing fails either");
  assert.equal(h.delivered.length, 0);
  assert.equal(h.users.length, 0);

  const why = await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {});
  assert.match(why ?? "", /APP-1 is not released: waiting for KIT-1 \(needs release, now none; npm kit@1\.0\.0 is not checked automatically; the coordinator confirms it with deps_mark\)\./);
  assert.match(status(h.store.read(), "b", "KIT-1")[0]!.notes.join("\n"), /npm kit@1\.0\.0 is not checked automatically/);

  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.mark({ batch: "b", ticket: "KIT-1", level: "release" });
  assert.equal(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {}), undefined);
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });

  const registered = await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", release: { type: "npm", package: "kit", version: "1.0.1" } }, "captain-agent");
  assert.match(registered.text, /source changed.*void/);
  assert.match(registered.text, /npm version is not checked automatically/);
  assert.ok(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {}), "1.0.1 is not confirmed");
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
  const h = await harness(pair(V1), upstream({ tagCommit: TAG }));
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
  const h = await harness(pair(V1), upstream({ tagCommit: TAG }));
  h.failDelivery.value = true;
  await h.poller.runOnce();
  assert.equal(h.store.read().delivery?.length, 1);
  const operations = createOperations(h.store, () => h.poller.runOnce(), () => AT);
  await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", release: { type: "git-tag", tag: "v1.0.0" }, clone: CLONE, commit: COMMIT, coordinator: "new-agent" }, "new-agent");
  h.failDelivery.value = false;
  h.time.now += 10 * 60_000;
  await h.poller.runOnce();
  assert.equal(h.store.read().delivery, undefined);
  assert.equal(h.delivered[0]!.agent, "new-agent");
});
