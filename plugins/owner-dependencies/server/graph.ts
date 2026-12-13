export const LEVELS = ["none", "interface", "merge", "release"] as const;
export type Level = (typeof LEVELS)[number];
export type Condition = Exclude<Level, "none">;

export const CONDITIONS: readonly Condition[] = ["interface", "merge", "release"];

export type PrSource =
  | { kind: "github"; url: string; repo: string; number: number }
  | { kind: "ado"; url: string; org: string; project: string; repo: string; id: number };

export type ReleaseSource =
  | { kind: "git-tag"; remote: string; tag: string }
  | { kind: "npm"; package: string; version: string; registry?: string };

export type PrState = "open" | "merged" | "closed";

export interface Ticket {
  id: string;
  repo: string;
  title?: string;
  pr?: PrSource;
  release?: ReleaseSource;
  level: Level;
  prState?: PrState;
  checkedAt?: string;
  error?: string;
}

export interface Dependency {
  ticket: string;
  on: string;
  condition: Condition;
  notifiedAt?: string;
}

export interface Batch {
  coordinator?: string;
  tickets: Record<string, Ticket>;
  deps: Dependency[];
}

export interface Graph {
  version: 1;
  batches: Record<string, Batch>;
}

export class GraphError extends Error {}

export function emptyGraph(): Graph {
  return { version: 1, batches: {} };
}

export function rank(level: Level): number {
  return LEVELS.indexOf(level);
}

export function isLevel(value: unknown): value is Level {
  return typeof value === "string" && (LEVELS as readonly string[]).includes(value);
}

export function isCondition(value: unknown): value is Condition {
  return typeof value === "string" && (CONDITIONS as readonly string[]).includes(value);
}

function clone(graph: Graph): Graph {
  return structuredClone(graph);
}

function requireBatch(graph: Graph, batch: string): Batch {
  const found = graph.batches[batch];
  if (!found) throw new GraphError(`Unknown batch "${batch}". Known batches: ${Object.keys(graph.batches).join(", ") || "none"}.`);
  return found;
}

function requireTicket(batch: Batch, name: string, id: string): Ticket {
  const found = batch.tickets[id];
  if (!found) {
    throw new GraphError(`Unknown ticket "${id}" in batch "${name}". Registered tickets: ${Object.keys(batch.tickets).join(", ") || "none"}.`);
  }
  return found;
}

export interface TicketInput {
  id: string;
  repo: string;
  title?: string;
  pr?: PrSource;
  release?: ReleaseSource;
}

export function registerTicket(graph: Graph, batchName: string, input: TicketInput, coordinator?: string): Graph {
  const next = clone(graph);
  const batch = (next.batches[batchName] ??= { tickets: {}, deps: [] });
  if (coordinator && !batch.coordinator) batch.coordinator = coordinator;
  const existing = batch.tickets[input.id];
  const ticket: Ticket = {
    id: input.id,
    repo: input.repo,
    level: existing?.level ?? "none",
    ...(input.title ? { title: input.title } : {}),
    ...(input.pr ? { pr: input.pr } : {}),
    ...(input.release ? { release: input.release } : {}),
  };
  const sourcesChanged =
    JSON.stringify([existing?.pr, existing?.release]) !== JSON.stringify([ticket.pr, ticket.release]);
  if (existing && !sourcesChanged) {
    if (existing.prState) ticket.prState = existing.prState;
    if (existing.checkedAt) ticket.checkedAt = existing.checkedAt;
    if (existing.error) ticket.error = existing.error;
  }
  batch.tickets[input.id] = ticket;
  return next;
}

export function setCoordinator(graph: Graph, batchName: string, coordinator: string): Graph {
  const next = clone(graph);
  requireBatch(next, batchName).coordinator = coordinator;
  return next;
}

/** The chain of tickets from `start` to `target` following "depends on" edges, or null. */
function dependencyPath(batch: Batch, start: string, target: string): string[] | null {
  const seen = new Set<string>();
  const walk = (node: string, path: string[]): string[] | null => {
    if (node === target) return path;
    if (seen.has(node)) return null;
    seen.add(node);
    for (const dep of batch.deps) {
      if (dep.ticket !== node) continue;
      const found = walk(dep.on, [...path, dep.on]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

export function addDependency(graph: Graph, batchName: string, ticket: string, on: string, condition: Condition, at: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const missing = [ticket, on].filter((id) => !batch.tickets[id]);
  if (missing.length > 0) {
    throw new GraphError(
      `Cannot add dependency ${ticket} -> ${on}: ${missing.map((id) => `"${id}"`).join(" and ")} ${missing.length > 1 ? "are" : "is"} not registered in batch "${batchName}". Register the ticket first.`,
    );
  }
  if (ticket === on) throw new GraphError(`Ticket "${ticket}" cannot depend on itself.`);
  const without = batch.deps.filter((dep) => !(dep.ticket === ticket && dep.on === on));
  const path = dependencyPath({ ...batch, deps: without }, on, ticket);
  if (path) {
    throw new GraphError(`Dependency cycle: ${ticket} -> ${path.join(" -> ")} (each arrow means "waits for"); adding ${ticket} -> ${on} would close it.`);
  }
  const edge: Dependency = { ticket, on, condition };
  if (isSatisfied(batch, edge)) edge.notifiedAt = at;
  batch.deps = [...without, edge];
  return next;
}

export function removeDependency(graph: Graph, batchName: string, ticket: string, on: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const before = batch.deps.length;
  batch.deps = batch.deps.filter((dep) => !(dep.ticket === ticket && dep.on === on));
  if (batch.deps.length === before) throw new GraphError(`No dependency ${ticket} -> ${on} in batch "${batchName}".`);
  return next;
}

export function removeTicket(graph: Graph, batchName: string, id: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  requireTicket(batch, batchName, id);
  const dependents = batch.deps.filter((dep) => dep.on === id).map((dep) => dep.ticket);
  if (dependents.length > 0) {
    throw new GraphError(`Cannot remove "${id}": ${dependents.join(", ")} still wait${dependents.length === 1 ? "s" : ""} for it. Remove those dependencies first.`);
  }
  delete batch.tickets[id];
  batch.deps = batch.deps.filter((dep) => dep.ticket !== id);
  if (Object.keys(batch.tickets).length === 0) delete next.batches[batchName];
  return next;
}

export function isSatisfied(batch: Batch, dep: Dependency): boolean {
  const upstream = batch.tickets[dep.on];
  return upstream !== undefined && rank(upstream.level) >= rank(dep.condition);
}

export interface Waiting {
  batch: string;
  on: string;
  condition: Condition;
  level: Level;
}

export function waitingFor(graph: Graph, batchName: string, ticket: string): Waiting[] {
  const batch = graph.batches[batchName];
  if (!batch) return [];
  return batch.deps
    .filter((dep) => dep.ticket === ticket && !isSatisfied(batch, dep))
    .map((dep) => ({ batch: batchName, on: dep.on, condition: dep.condition, level: batch.tickets[dep.on]?.level ?? "none" }));
}

/** Everything a ticket id still waits for, across the batches that register it. */
export function gate(graph: Graph, ticket: string, batchHint?: string): Waiting[] {
  const names = batchHint ? [batchHint] : Object.keys(graph.batches);
  return names.flatMap((name) => (graph.batches[name]?.tickets[ticket] ? waitingFor(graph, name, ticket) : []));
}

export function describeWaiting(ticket: string, waiting: Waiting[]): string {
  const parts = waiting.map((item) => `${item.on} (needs ${item.condition}, now ${item.level})`);
  return `${ticket} is not released: waiting for ${parts.join(", ")}.`;
}

export function setLevel(graph: Graph, batchName: string, id: string, level: Level, at: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  ticket.level = level;
  for (const dep of batch.deps) {
    if (dep.on !== id) continue;
    if (isSatisfied(batch, dep)) dep.notifiedAt ??= at;
    else delete dep.notifiedAt;
  }
  return next;
}

export interface Observation {
  prState?: PrState;
  released?: boolean;
  error?: string;
  at: string;
}

/** Automatic checks only raise the level; a failed check changes nothing but the error text. */
export function observe(graph: Graph, batchName: string, id: string, seen: Observation): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  ticket.checkedAt = seen.at;
  if (seen.error) ticket.error = seen.error;
  else delete ticket.error;
  if (seen.prState) ticket.prState = seen.prState;
  let level = ticket.level;
  if (seen.prState === "merged" && rank(level) < rank("merge")) level = "merge";
  if (seen.released && rank(level) < rank("release")) level = "release";
  ticket.level = level;
  return next;
}

export interface Notification {
  batch: string;
  coordinator?: string;
  edges: Dependency[];
  startable: string[];
}

/** Dependencies that became satisfied and were not reported yet, grouped by batch. */
export function pendingNotifications(graph: Graph): Notification[] {
  const result: Notification[] = [];
  for (const [name, batch] of Object.entries(graph.batches)) {
    const edges = batch.deps.filter((dep) => !dep.notifiedAt && isSatisfied(batch, dep));
    if (edges.length === 0) continue;
    const startable = [...new Set(edges.map((edge) => edge.ticket))].filter(
      (ticket) => !batch.deps.some((dep) => dep.ticket === ticket && !isSatisfied(batch, dep)),
    );
    result.push({ batch: name, coordinator: batch.coordinator, edges, startable });
  }
  return result;
}

export function markNotified(graph: Graph, batchName: string, edges: Dependency[], at: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  for (const edge of edges) {
    const found = batch.deps.find((dep) => dep.ticket === edge.ticket && dep.on === edge.on && dep.condition === edge.condition);
    if (found) found.notifiedAt = at;
  }
  return next;
}

export function formatNotification(note: Notification, graph: Graph): string {
  const batch = graph.batches[note.batch];
  const lines = note.edges.map((edge) => {
    const upstream = batch?.tickets[edge.on];
    const via = upstream?.level === "release" && upstream.release ? ` via ${describeRelease(upstream.release)}` : "";
    return `- ${edge.on} reached ${upstream?.level ?? edge.condition}${via}: ${edge.ticket}'s "${edge.condition}" dependency is released.`;
  });
  const startable = note.startable.length > 0 ? `Now startable: ${note.startable.join(", ")}.` : "No ticket has all of its dependencies released yet.";
  return `[owner-dependencies] Batch "${note.batch}":\n${lines.join("\n")}\n${startable} Nothing was started automatically.`;
}

function describeRelease(release: ReleaseSource): string {
  return release.kind === "git-tag" ? `tag ${release.tag}` : `${release.package}@${release.version}`;
}

export interface TicketStatus {
  batch: string;
  ticket: string;
  repo: string;
  title?: string;
  level: Level;
  prState?: PrState;
  checkedAt?: string;
  error?: string;
  waitingFor: Waiting[];
  waitedOnBy: string[];
  pendingNotification: boolean;
}

export function status(graph: Graph, batchName?: string, ticket?: string): TicketStatus[] {
  const names = batchName ? [batchName] : Object.keys(graph.batches);
  const rows: TicketStatus[] = [];
  for (const name of names) {
    const batch = graph.batches[name];
    if (!batch) {
      if (batchName) throw new GraphError(`Unknown batch "${name}". Known batches: ${Object.keys(graph.batches).join(", ") || "none"}.`);
      continue;
    }
    for (const item of Object.values(batch.tickets)) {
      if (ticket && item.id !== ticket) continue;
      rows.push({
        batch: name,
        ticket: item.id,
        repo: item.repo,
        ...(item.title ? { title: item.title } : {}),
        level: item.level,
        ...(item.prState ? { prState: item.prState } : {}),
        ...(item.checkedAt ? { checkedAt: item.checkedAt } : {}),
        ...(item.error ? { error: item.error } : {}),
        waitingFor: waitingFor(graph, name, item.id),
        waitedOnBy: batch.deps.filter((dep) => dep.on === item.id).map((dep) => dep.ticket),
        pendingNotification: batch.deps.some((dep) => dep.on === item.id && !dep.notifiedAt && isSatisfied(batch, dep)),
      });
    }
  }
  if (ticket && rows.length === 0) throw new GraphError(`Unknown ticket "${ticket}"${batchName ? ` in batch "${batchName}"` : ""}.`);
  return rows;
}

/** Tickets someone still waits on whose level is below what the strictest waiter needs. */
export function watchTargets(graph: Graph): { batch: string; ticket: Ticket; needs: Condition }[] {
  const targets: { batch: string; ticket: Ticket; needs: Condition }[] = [];
  for (const [name, batch] of Object.entries(graph.batches)) {
    for (const ticket of Object.values(batch.tickets)) {
      const open = batch.deps.filter((dep) => dep.on === ticket.id && !isSatisfied(batch, dep));
      if (open.length === 0) continue;
      const needs = open.reduce<Condition>((best, dep) => (rank(dep.condition) > rank(best) ? dep.condition : best), "interface");
      targets.push({ batch: name, ticket, needs });
    }
  }
  return targets;
}

/** Short badge text per ticket id for tickets that still wait, e.g. "KIT-1 (release)". */
export function waitingSummaries(graph: Graph): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, batch] of Object.entries(graph.batches)) {
    for (const ticket of Object.keys(batch.tickets)) {
      const waiting = waitingFor(graph, name, ticket);
      if (waiting.length === 0) continue;
      const text = waiting.map((item) => `${item.on} (${item.condition})`).join(", ");
      result[ticket] = result[ticket] ? `${result[ticket]}; ${text}` : text;
    }
  }
  return result;
}
