import assert from "node:assert/strict";
import { test } from "node:test";
import { refusal, type OpenRequest } from "../server/gate.ts";
import { addDependency, emptyGraph, registerTicket, setLevel, type Graph } from "../server/graph.ts";

const AT = "2026-12-13T00:00:00.000Z";

function graph(): Graph {
  let next = emptyGraph();
  for (const id of ["KIT-1", "APP-1", "FREE-1"]) next = registerTicket(next, "b", { id, repo: id }, "captain");
  return addDependency(next, "b", "APP-1", "KIT-1", "release", AT);
}

const noLookup = async (): Promise<null> => {
  throw new Error("workspace lookup must not run");
};
const quiet = () => {};

function open(overrides: Partial<OpenRequest>): OpenRequest {
  return { reason: "create", labels: {}, workspaceId: null, ...overrides };
}

test("creating an agent labelled with a waiting ticket is refused with what it waits for", async () => {
  const text = await refusal(open({ labels: { ticket: "APP-1" } }), graph(), noLookup, quiet);
  assert.equal(text, "APP-1 is not released: waiting for KIT-1 (needs release, now none).");
});

test("agents without a ticket, with a free ticket or an unknown ticket open normally", async () => {
  assert.equal(await refusal(open({}), graph(), noLookup, quiet), undefined);
  assert.equal(await refusal(open({ labels: { ticket: "FREE-1" } }), graph(), noLookup, quiet), undefined);
  assert.equal(await refusal(open({ labels: { ticket: "UNREGISTERED-7" } }), graph(), noLookup, quiet), undefined);
});

test("resume, refresh and import are never refused", async () => {
  for (const reason of ["resume", "refresh", "import"]) {
    assert.equal(await refusal(open({ reason, labels: { ticket: "APP-1" } }), graph(), noLookup, quiet), undefined, reason);
  }
});

test("the workspace metadata ticket applies when the agent has no label", async () => {
  const lookup = async (id: string) => (id === "wks_1" ? { ticket: "APP-1" } : { ticket: "FREE-1" });
  assert.match((await refusal(open({ workspaceId: "wks_1" }), graph(), lookup, quiet)) ?? "", /APP-1 is not released/);
  assert.equal(await refusal(open({ workspaceId: "wks_2" }), graph(), lookup, quiet), undefined);
  assert.equal(await refusal(open({ workspaceId: "wks_3" }), graph(), async () => null, quiet), undefined);
});

test("the agent label wins over the workspace metadata", async () => {
  const lookup = async () => ({ ticket: "APP-1" });
  assert.equal(await refusal(open({ labels: { ticket: "FREE-1" }, workspaceId: "wks_1" }), graph(), lookup, quiet), undefined);
});

test("a batch label narrows the check to that batch", async () => {
  let next = graph();
  next = registerTicket(next, "other", { id: "APP-1", repo: "app" }, "c2");
  assert.equal(await refusal(open({ labels: { ticket: "APP-1", batch: "other" } }), next, noLookup, quiet), undefined);
  assert.match((await refusal(open({ labels: { ticket: "APP-1", batch: "b" } }), next, noLookup, quiet)) ?? "", /KIT-1/);
});

test("the gate lifts once the upstream reaches the condition", async () => {
  const released = setLevel(graph(), "b", "KIT-1", "release", AT);
  assert.equal(await refusal(open({ labels: { ticket: "APP-1" } }), released, noLookup, quiet), undefined);
});

test("a failed workspace lookup lets the agent open and logs why", async () => {
  const logged: string[] = [];
  const text = await refusal(open({ workspaceId: "wks_1" }), graph(), async () => { throw new Error("daemon busy"); }, (message) => logged.push(message));
  assert.equal(text, undefined);
  assert.match(logged[0] ?? "", /wks_1.*daemon busy/);
});

test("no workspace lookup happens while nothing waits", async () => {
  const released = setLevel(graph(), "b", "KIT-1", "release", AT);
  assert.equal(await refusal(open({ workspaceId: "wks_1" }), released, noLookup, quiet), undefined);
});
