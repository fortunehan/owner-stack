import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GraphError,
  addDependency,
  describeWaiting,
  emptyGraph,
  formatNotification,
  gate,
  markNotified,
  observe,
  observed,
  fingerprint,
  pendingNotifications,
  registerTicket,
  removeTicket,
  setLevel,
  status,
  waitingFor,
  waitingSummaries,
  watchTargets,
  type Graph,
  type Observation,
} from "../server/graph.ts";

const AT = "2026-12-13T00:00:00.000Z";

/** An observation made against the ticket's current source. */
function seen(graph: Graph, id: string, extra: Omit<Observation, "at" | "fingerprint">): Observation {
  return { at: AT, fingerprint: fingerprint(graph.batches.b!.tickets[id]!), ...extra };
}

function build(...ids: string[]): Graph {
  return ids.reduce((graph, id) => registerTicket(graph, "b", { id, repo: `repo-${id}` }, "captain"), emptyGraph());
}

// KIT-1 (release) -> APP-1, API-1 (interface) -> APP-1
function triple(): Graph {
  let graph = build("KIT-1", "API-1", "APP-1");
  graph = addDependency(graph, "b", "APP-1", "KIT-1", "release", AT);
  return addDependency(graph, "b", "APP-1", "API-1", "interface", AT);
}

test("a dependency on a ticket that is not registered is refused and names it", () => {
  const graph = build("APP-1");
  assert.throws(() => addDependency(graph, "b", "APP-1", "GHOST-9", "merge", AT), (error: unknown) => {
    assert.ok(error instanceof GraphError);
    assert.match(error.message, /"GHOST-9" is not registered in batch "b"/);
    return true;
  });
  assert.throws(() => addDependency(graph, "b", "NOPE-1", "APP-1", "merge", AT), /"NOPE-1" is not registered/);
  assert.throws(() => addDependency(graph, "other", "APP-1", "APP-1", "merge", AT), /Unknown batch "other"/);
});

test("self dependencies and cycles are refused with the path", () => {
  assert.throws(() => addDependency(build("A"), "b", "A", "A", "merge", AT), /cannot depend on itself/);
  let graph = build("A", "B", "C");
  graph = addDependency(graph, "b", "A", "B", "merge", AT);
  graph = addDependency(graph, "b", "B", "C", "merge", AT);
  assert.throws(() => addDependency(graph, "b", "C", "A", "merge", AT), /cycle: C -> A -> B -> C/i);
  assert.equal(graph.batches.b!.deps.length, 2);
});

test("re-adding an edge replaces its condition instead of duplicating it", () => {
  let graph = build("A", "B");
  graph = addDependency(graph, "b", "A", "B", "merge", AT);
  graph = addDependency(graph, "b", "A", "B", "release", AT);
  assert.deepEqual(graph.batches.b!.deps.map((dep) => dep.condition), ["release"]);
});

test("the same ticket id in two batches keeps separate graphs", () => {
  let graph = registerTicket(emptyGraph(), "one", { id: "APP-1", repo: "app" }, "c1");
  graph = registerTicket(graph, "one", { id: "KIT-1", repo: "kit" }, "c1");
  graph = addDependency(graph, "one", "APP-1", "KIT-1", "release", AT);
  graph = registerTicket(graph, "two", { id: "APP-1", repo: "app" }, "c2");
  assert.equal(gate(graph, "APP-1", "one").length, 1);
  assert.equal(gate(graph, "APP-1", "two").length, 0);
  assert.equal(gate(graph, "APP-1").length, 1);
});

test("what a ticket waits for lists every unsatisfied dependency with its condition", () => {
  const graph = triple();
  assert.deepEqual(
    waitingFor(graph, "b", "APP-1").map((item) => [item.on, item.condition, item.level]),
    [["KIT-1", "release", "none"], ["API-1", "interface", "none"]],
  );
  assert.equal(describeWaiting("APP-1", waitingFor(graph, "b", "APP-1")), "APP-1 is not released: waiting for KIT-1 (needs release, now none), API-1 (needs interface, now none).");
  assert.deepEqual(waitingFor(graph, "b", "KIT-1"), []);
});

test("levels are ordered: merge satisfies interface but not release", () => {
  let graph = triple();
  graph = setLevel(graph, "b", "API-1", "merge", AT);
  graph = setLevel(graph, "b", "KIT-1", "merge", AT);
  assert.deepEqual(waitingFor(graph, "b", "APP-1").map((item) => item.on), ["KIT-1"]);
  graph = setLevel(graph, "b", "KIT-1", "release", AT);
  assert.deepEqual(waitingFor(graph, "b", "APP-1"), []);
});

test("automatic observations only raise the level", () => {
  let graph = build("KIT-1");
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "merged" }));
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).level, "merge");
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "open" }));
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).level, "merge");
  graph = setLevel(graph, "b", "KIT-1", "release", AT);
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).level, "release");
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "merged", error: "boom" }));
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).level, "release");
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).error, "boom");
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", {}));
  assert.equal(observed(graph.batches.b!.tickets["KIT-1"]!).error, undefined);
});

test("a merge is reported once: pending until marked, never again after", () => {
  let graph = addDependency(triple(), "b", "APP-1", "KIT-1", "merge", AT);
  assert.deepEqual(pendingNotifications(graph), []);
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "merged" }));
  let pending = pendingNotifications(graph);
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0]!.edges.map((edge) => edge.on), ["KIT-1"]);
  assert.deepEqual(pending[0]!.startable, [], "APP-1 still waits for API-1");
  graph = markNotified(graph, "b", pending[0]!.edges, AT, "captain");
  assert.deepEqual(pendingNotifications(graph), []);

  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "merged" }));
  assert.deepEqual(pendingNotifications(graph), [], "observing the same state again is not a new change");

  graph = observe(graph, "b", "API-1", seen(graph, "API-1", { prState: "merged" }));
  pending = pendingNotifications(graph);
  assert.deepEqual(pending[0]!.edges.map((edge) => edge.on), ["API-1"]);
  assert.deepEqual(pending[0]!.startable, ["APP-1"]);
  assert.match(formatNotification(pending[0]!, graph), /Now startable: APP-1\. Nothing was started automatically\./);
});

test("an edge that is already satisfied when added is never announced", () => {
  let graph = build("UP", "DOWN");
  graph = setLevel(graph, "b", "UP", "release", AT);
  graph = addDependency(graph, "b", "DOWN", "UP", "release", AT);
  assert.deepEqual(pendingNotifications(graph), []);
  assert.deepEqual(waitingFor(graph, "b", "DOWN"), []);
});

test("a manual mark counts as the notification and lowering it re-arms the edge", () => {
  let graph = triple();
  graph = setLevel(graph, "b", "API-1", "interface", AT);
  assert.deepEqual(pendingNotifications(graph), []);
  graph = setLevel(graph, "b", "API-1", "none", AT);
  assert.deepEqual(waitingFor(graph, "b", "APP-1").map((item) => item.on), ["KIT-1", "API-1"]);
  graph = observe(graph, "b", "API-1", seen(graph, "API-1", { prState: "merged" }));
  assert.equal(pendingNotifications(graph).length, 1);
});

test("a ticket still waited on cannot be removed; removing a ticket drops its own edges", () => {
  const graph = triple();
  assert.throws(() => removeTicket(graph, "b", "KIT-1"), /APP-1 still waits for it/);
  const next = removeTicket(graph, "b", "APP-1");
  assert.deepEqual(next.batches.b!.deps, []);
});

test("only tickets with an unsatisfied waiter are watched, at the strictest condition needed", () => {
  let graph = triple();
  assert.deepEqual(watchTargets(graph).map((target) => [target.ticket.id, target.needs]), [["KIT-1", "release"], ["API-1", "interface"]]);
  graph = setLevel(graph, "b", "API-1", "merge", AT);
  assert.deepEqual(watchTargets(graph).map((target) => target.ticket.id), ["KIT-1"]);
});

test("badge summaries and status rows say who waits for whom", () => {
  const graph = triple();
  assert.deepEqual(waitingSummaries(graph), { "APP-1": "KIT-1 (release), API-1 (interface)" });
  const [row] = status(graph, "b", "KIT-1");
  assert.deepEqual(row!.waitedOnBy, ["APP-1"]);
  assert.throws(() => status(graph, "b", "NOPE"), /Unknown ticket "NOPE"/);
});

test("re-registering keeps the level but forgets observations when the source changes", () => {
  let graph = registerTicket(emptyGraph(), "b", { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1" } }, "c");
  graph = observe(graph, "b", "KIT-1", seen(graph, "KIT-1", { prState: "open" }));
  const same = registerTicket(graph, "b", { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v1" } }, "other");
  assert.equal(observed(same.batches.b!.tickets["KIT-1"]!).prState, "open");
  assert.equal(same.batches.b!.coordinator, "c", "the first coordinator stays");
  const moved = registerTicket(graph, "b", { id: "KIT-1", repo: "kit", release: { kind: "git-tag", tag: "v2" } }, "c");
  assert.equal(observed(moved.batches.b!.tickets["KIT-1"]!).prState, undefined);
});
