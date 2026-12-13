import assert from "node:assert/strict";
import { test } from "node:test";
import { refusal } from "../server/gate.ts";
import { GraphError, addDependency, emptyGraph, markNotified, observe, pendingNotifications, registerTicket, removeDependency, sourceToken, fingerprint, type Graph, type TicketInput } from "../server/graph.ts";
import { createOperations } from "../server/operations.ts";
import { AT, harness, known, merged, pair, upstream } from "./support.ts";

const PR = (number: number) => ({ kind: "github", url: `https://github.com/acme/kit/pull/${number}`, repo: "acme/kit", number }) as const;
const V1: TicketInput = { id: "KIT-1", repo: "kit", pr: PR(1), release: { kind: "git-tag", tag: "v1.0.0" } };
const V2: TicketInput = { ...V1, release: { kind: "git-tag", tag: "v2.0.0" } };

function ops(h: Awaited<ReturnType<typeof harness>>) {
  return createOperations(h.store, () => h.poller.runOnce(), () => AT);
}

// Manual confirmation carries the source it was read for

test("a confirmation read for v1 is refused once the ticket was re-registered as v2, and v2 stays unreleased", async () => {
  const h = await harness(pair(V1, "release"));
  const operations = ops(h);
  const v1 = sourceToken(h.store.read().batches.b!.tickets["KIT-1"]!);
  await h.store.update((graph) => registerTicket(graph, "b", V2, "captain-agent"));
  await assert.rejects(operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: v1 }), (error: unknown) => {
    assert.ok(error instanceof GraphError);
    assert.match(error.message, /source changed since you read it.*Read deps_status again/);
    return true;
  });
  assert.equal(known(h.store.read()).level, "none");
  assert.equal(await refusal({ reason: "create", labels: { ticket: "APP-1" }, workspaceId: null }, h.store.read(), async () => null, () => {}) !== undefined, true, "APP-1 still waits");

  const v2 = sourceToken(h.store.read().batches.b!.tickets["KIT-1"]!);
  assert.notEqual(v1, v2);
  await operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: v2 });
  assert.equal(known(h.store.read()).level, "release");
});

test("the source token is what deps_status and deps_register print, ignores a title change and rejects a made-up value", async () => {
  const h = await harness(pair(V1, "release"));
  const operations = ops(h);
  const token = sourceToken(h.store.read().batches.b!.tickets["KIT-1"]!);
  assert.match(operations.status({ batch: "b", ticket: "KIT-1" }).text, new RegExp(`source=${token}`));
  const registered = await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", title: "renamed", pr: "https://github.com/acme/kit/pull/1", release: { type: "git-tag", tag: "v1.0.0" } }, "captain-agent");
  assert.match(registered.text, new RegExp(`source=${token}`), "a title change keeps the source");
  await assert.rejects(operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: "000000000000" }), /source changed/);
  await assert.rejects(operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: "" }), /source changed/);
  assert.equal(known(h.store.read()).level, "none");
  await operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: token });
  assert.equal(known(h.store.read()).level, "release");
});

test("tickets with identical sources get different tokens, so a token read for one is no use for another", async () => {
  const h = await harness(pair({ id: "KIT-1", repo: "kit" }, "release"));
  await h.store.update((graph) => registerTicket(graph, "b", { id: "KIT-2", repo: "kit" }, "captain-agent"));
  const tickets = h.store.read().batches.b!.tickets;
  assert.notEqual(sourceToken(tickets["KIT-1"]!), sourceToken(tickets["KIT-2"]!));
  await assert.rejects(ops(h).mark({ batch: "b", ticket: "KIT-2", level: "release", source: sourceToken(tickets["KIT-1"]!) }), /source changed/);
});

test("a confirmation also loses the race against a change that lands while it is being stored", async () => {
  const h = await harness(pair(V1, "release"));
  const operations = ops(h);
  const v1 = sourceToken(h.store.read().batches.b!.tickets["KIT-1"]!);
  const changing = h.store.update((graph) => registerTicket(graph, "b", V2, "captain-agent"));
  const marking = operations.mark({ batch: "b", ticket: "KIT-1", level: "release", source: v1 });
  await changing;
  await assert.rejects(marking, /source changed/);
  assert.equal(known(h.store.read()).level, "none");
});

// The gate decides on the graph as it is after the metadata was read

test("a dependency registered while the workspace metadata is read still blocks the new agent", async () => {
  let graph: Graph = pair(V1, "release");
  graph = registerTicket(graph, "b", { id: "APP-2", repo: "app" }, "captain-agent");
  const lookup = async () => {
    graph = addDependency(graph, "b", "APP-2", "KIT-1", "release", AT);
    return { ticket: "APP-2" };
  };
  const text = await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, () => graph, lookup, () => {});
  assert.match(text ?? "", /APP-2 is not released: waiting for KIT-1/);
  const stale = await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, pair(V1, "release"), async () => ({ ticket: "APP-1" }), () => {});
  assert.match(stale ?? "", /APP-1 is not released/, "a fixed graph still works as before");
});

test("a dependency lifted while the workspace metadata is read no longer blocks the new agent", async () => {
  let graph: Graph = pair(V1, "release");
  const lookup = async () => {
    graph = removeDependency(graph, "b", "APP-1", "KIT-1");
    return { ticket: "APP-1" };
  };
  assert.equal(await refusal({ reason: "create", labels: {}, workspaceId: "wks_1" }, () => graph, lookup, () => {}), undefined);
});

// A receipt counts only for the agent the message went to

test("a message delivered to the old coordinator is not recorded for the new one, which receives it in turn", async () => {
  const h = await harness(pair(V1), upstream());
  merged(h.upstream);
  const operations = ops(h);
  h.duringDelivery.run = async () => {
    h.duringDelivery.run = undefined;
    await operations.register({ batch: "b", ticket: "KIT-1", repo: "kit", pr: "https://github.com/acme/kit/pull/1", release: { type: "git-tag", tag: "v1.0.0" }, coordinator: "new-captain" }, "new-captain");
  };
  assert.deepEqual(await h.poller.runOnce(), { checked: 1, notified: 1 });
  assert.deepEqual(h.delivered.map((item) => item.agent), ["captain-agent"]);
  assert.equal(pendingNotifications(h.store.read()).length, 1, "the new coordinator has not been told yet");
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 1 });
  assert.deepEqual(h.delivered.map((item) => item.agent), ["captain-agent", "new-captain"]);
  assert.equal(pendingNotifications(h.store.read()).length, 0);
  assert.deepEqual(await h.poller.runOnce(), { checked: 0, notified: 0 });
});

test("a receipt is recorded only while its recipient is the batch's coordinator", () => {
  const base = pair(V1);
  const graph = observe(base, "b", "KIT-1", { at: AT, fingerprint: fingerprint(base.batches.b!.tickets["KIT-1"]!), prState: "merged" });
  const edges = pendingNotifications(graph)[0]!.edges;
  assert.equal(markNotified(graph, "b", edges, AT, "someone-else"), graph);
  assert.equal(markNotified(graph, "b", edges, AT, undefined), graph, "a message that went nowhere does not count when a coordinator exists");
  assert.equal(pendingNotifications(markNotified(graph, "b", edges, AT, "captain-agent")).length, 0);
  let orphan = registerTicket(emptyGraph(), "o", V1);
  orphan = registerTicket(orphan, "o", { id: "APP-1", repo: "app" });
  orphan = addDependency(orphan, "o", "APP-1", "KIT-1", "merge", AT);
  orphan = observe(orphan, "o", "KIT-1", { at: AT, fingerprint: fingerprint(orphan.batches.o!.tickets["KIT-1"]!), prState: "merged" });
  assert.equal(pendingNotifications(markNotified(orphan, "o", pendingNotifications(orphan)[0]!.edges, AT, undefined)).length, 0, "a batch without a coordinator is marked directly");
});

// Small fixes

test("a batch named after an Object.prototype key can be registered, marked, shown and refused like any other", async () => {
  const h = await harness(emptyGraph());
  const operations = ops(h);
  for (const batch of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
    const result = await operations.register({ batch, ticket: "T-1", repo: "r", pr: "https://github.com/acme/kit/pull/1" }, "agent");
    assert.match(result.text, /Registered/);
    await operations.register({ batch, ticket: "T-2", repo: "r" }, "agent");
    await operations.addDependency({ batch, ticket: "T-2", on: "T-1", condition: "merge" });
    assert.match(operations.status({ batch }).text, new RegExp(`${batch}/T-2`));
    const token = sourceToken(h.store.read().batches[batch]!.tickets["T-1"]!);
    await operations.mark({ batch, ticket: "T-1", level: "merge", source: token });
  }
  await assert.rejects(operations.mark({ batch: "prototype", ticket: "T-1", level: "merge", source: "x" }), /Unknown batch/);
  assert.throws(() => operations.status({ batch: "__proto__" }), GraphError);
});
