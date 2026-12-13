import { selectWaiting, type WaitingEntry } from "../shared/waiting.ts";

export const LEVELS = ["none", "interface", "merge", "release"] as const;
export type Level = (typeof LEVELS)[number];
export type Condition = Exclude<Level, "none">;

export const CONDITIONS: readonly Condition[] = ["interface", "merge", "release"];

export type PrSource =
  | { kind: "github"; url: string; repo: string; number: number }
  | { kind: "ado"; url: string; org: string; project: string; repo: string; id: number };

export type ReleaseSource =
  | { kind: "git-tag"; tag: string; remote?: string }
  | { kind: "npm"; package: string; version: string; registry?: string };

/** `merged` means merged into the repository's default branch; `merged-elsewhere` is any other branch. */
export type PrState = "open" | "merged" | "merged-elsewhere" | "closed";

export interface Unproven {
  key: string;
  text: string;
  notifiedAt?: string;
}

export interface Ticket {
  id: string;
  repo: string;
  title?: string;
  pr?: PrSource;
  release?: ReleaseSource;
  /** Local clone of the upstream repository, used to prove that a release contains the delivery commit. */
  clone?: string;
  /** Delivery commit declared at registration; wins over the one recorded from the merged PR. */
  commit?: string;
  level: Level;
  /** Whether the current level came from an automatic check or from `deps_mark`. */
  levelSource: "auto" | "manual";
  prState?: PrState;
  mergeNote?: string;
  /** Merge commit of the PR on the default branch. */
  deliveryCommit?: string;
  releaseNote?: string;
  unproven?: Unproven;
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

/** Looks a key up as an own property only, so ids such as "constructor" are not found on the prototype. */
function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function checkKey(kind: string, key: string): void {
  if (key === "__proto__") throw new GraphError(`${kind} "${key}" is reserved.`);
}

function requireBatch(graph: Graph, batch: string): Batch {
  const found = own(graph.batches, batch);
  if (!found) throw new GraphError(`Unknown batch "${batch}". Known batches: ${Object.keys(graph.batches).join(", ") || "none"}.`);
  return found;
}

function requireTicket(batch: Batch, name: string, id: string): Ticket {
  const found = own(batch.tickets, id);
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
  clone?: string;
  commit?: string;
}

/** What the automatic checks of a ticket depend on; a change makes everything observed so far stale. */
export function sourceKey(ticket: Pick<Ticket, "pr" | "release" | "clone" | "commit">): string {
  return JSON.stringify([ticket.pr ?? null, ticket.release ?? null, ticket.clone ?? null, ticket.commit ?? null]);
}

type WasSatisfied = (dep: Dependency) => boolean;

/**
 * Brings the notified marks of the edges that wait on `id` in line with its level. An edge that just became
 * satisfied counts as reported when `reported` is true; one that is no longer satisfied is re-armed; one that
 * was and still is satisfied keeps whatever state it had, so an undelivered message stays pending.
 */
function syncEdges(batch: Batch, id: string, was: WasSatisfied, reported: boolean, at: string): void {
  for (const dep of batch.deps) {
    if (dep.on !== id) continue;
    if (!isSatisfied(batch, dep)) delete dep.notifiedAt;
    else if (reported && !was(dep)) dep.notifiedAt ??= at;
  }
}

export function registerTicket(graph: Graph, batchName: string, input: TicketInput, coordinator?: string): Graph {
  checkKey("Batch", batchName);
  checkKey("Ticket", input.id);
  const next = clone(graph);
  const batch = own(next.batches, batchName) ?? (next.batches[batchName] = { tickets: {}, deps: [] });
  if (coordinator && !batch.coordinator) batch.coordinator = coordinator;
  const existing = own(batch.tickets, input.id);
  const ticket: Ticket = {
    id: input.id,
    repo: input.repo,
    level: existing?.level ?? "none",
    levelSource: existing?.levelSource ?? "auto",
    ...(input.title ? { title: input.title } : {}),
    ...(input.pr ? { pr: input.pr } : {}),
    ...(input.release ? { release: input.release } : {}),
    ...(input.clone ? { clone: input.clone } : {}),
    ...(input.commit ? { commit: input.commit } : {}),
  };
  if (existing) {
    const observed = ["prState", "mergeNote", "deliveryCommit", "releaseNote", "unproven", "checkedAt", "error"] as const;
    if (sourceKey(existing) === sourceKey(ticket)) {
      for (const field of observed) if (existing[field] !== undefined) Object.assign(ticket, { [field]: existing[field] });
    } else if (existing.levelSource === "auto") {
      ticket.level = "none";
    }
  }
  const wasSatisfied = new Map(batch.deps.filter((dep) => dep.on === input.id).map((dep) => [dep, isSatisfied(batch, dep)]));
  batch.tickets[input.id] = ticket;
  syncEdges(batch, input.id, (dep) => wasSatisfied.get(dep) ?? false, false, "");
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
  const missing = [ticket, on].filter((id) => !own(batch.tickets, id));
  if (missing.length > 0) {
    throw new GraphError(
      `Cannot add dependency ${ticket} -> ${on}: ${missing.map((id) => `"${id}"`).join(" and ")} ${missing.length > 1 ? "are" : "is"} not registered in batch "${batchName}". Register the ticket first.`,
    );
  }
  if (ticket === on) throw new GraphError(`Ticket "${ticket}" cannot depend on itself.`);
  const previous = batch.deps.find((dep) => dep.ticket === ticket && dep.on === on);
  const without = batch.deps.filter((dep) => dep !== previous);
  const path = dependencyPath({ ...batch, deps: without }, on, ticket);
  if (path) {
    throw new GraphError(`Dependency cycle: ${ticket} -> ${path.join(" -> ")} (each arrow means "waits for"); adding ${ticket} -> ${on} would close it.`);
  }
  const edge: Dependency = { ticket, on, condition };
  if (previous && previous.condition === condition) {
    if (previous.notifiedAt) edge.notifiedAt = previous.notifiedAt;
  } else if (isSatisfied(batch, edge)) {
    edge.notifiedAt = at;
  }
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
  const upstream = own(batch.tickets, dep.on);
  return upstream !== undefined && rank(upstream.level) >= rank(dep.condition);
}

export interface Waiting {
  batch: string;
  on: string;
  condition: Condition;
  level: Level;
}

export function waitingFor(graph: Graph, batchName: string, ticket: string): Waiting[] {
  const batch = own(graph.batches, batchName);
  if (!batch) return [];
  return batch.deps
    .filter((dep) => dep.ticket === ticket && !isSatisfied(batch, dep))
    .map((dep) => ({ batch: batchName, on: dep.on, condition: dep.condition, level: own(batch.tickets, dep.on)?.level ?? "none" }));
}

/** Every ticket that still waits, per batch. */
export function waitingEntries(graph: Graph): WaitingEntry[] {
  return Object.entries(graph.batches).flatMap(([batch, content]) =>
    Object.keys(content.tickets).flatMap((ticket) => {
      const waiting = waitingFor(graph, batch, ticket);
      return waiting.length > 0 ? [{ batch, ticket, waiting: waiting.map(({ on, condition, level }) => ({ on, condition, level })) }] : [];
    }),
  );
}

/** Everything a ticket id still waits for, across the batches that register it. */
export function gate(graph: Graph, ticket: string, batchHint?: string): Waiting[] {
  return selectWaiting(waitingEntries(graph), ticket, batchHint).flatMap((entry) => waitingFor(graph, entry.batch, ticket));
}

export function describeWaiting(ticket: string, waiting: Waiting[]): string {
  const parts = waiting.map((item) => `${item.on} (needs ${item.condition}, now ${item.level})`);
  return `${ticket} is not released: waiting for ${parts.join(", ")}.`;
}

export function setLevel(graph: Graph, batchName: string, id: string, level: Level, at: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  const was = new Map(batch.deps.filter((dep) => dep.on === id).map((dep) => [dep, isSatisfied(batch, dep)]));
  ticket.level = level;
  ticket.levelSource = "manual";
  syncEdges(batch, id, (dep) => was.get(dep) ?? false, true, at);
  return next;
}

export interface Observation {
  at: string;
  /** The `sourceKey` the check ran against; a result for another source is dropped. */
  sourceKey?: string;
  prState?: PrState;
  /** The version exists and contains the delivery commit. */
  released?: boolean;
  error?: string;
  deliveryCommit?: string;
  mergeNote?: string | null;
  releaseNote?: string | null;
  /** A version exists that cannot be shown to contain the delivery commit; null clears it. */
  unproven?: { key: string; text: string } | null;
}

/** Automatic checks only raise the level; a failed check changes nothing but the error text. */
export function observe(graph: Graph, batchName: string, id: string, seen: Observation): Graph {
  const current = own(own(graph.batches, batchName)?.tickets ?? {}, id);
  if (seen.sourceKey !== undefined && current && sourceKey(current) !== seen.sourceKey) return graph;
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  ticket.checkedAt = seen.at;
  if (seen.error) ticket.error = seen.error;
  else delete ticket.error;
  if (seen.prState) ticket.prState = seen.prState;
  if (seen.deliveryCommit) ticket.deliveryCommit = seen.deliveryCommit;
  if (seen.mergeNote === null) delete ticket.mergeNote;
  else if (seen.mergeNote) ticket.mergeNote = seen.mergeNote;
  if (seen.releaseNote === null) delete ticket.releaseNote;
  else if (seen.releaseNote) ticket.releaseNote = seen.releaseNote;
  if (seen.unproven === null) delete ticket.unproven;
  else if (seen.unproven && ticket.unproven?.key !== seen.unproven.key) ticket.unproven = { ...seen.unproven };
  const raise = (level: Level) => {
    if (rank(level) > rank(ticket.level)) {
      ticket.level = level;
      ticket.levelSource = "auto";
    }
  };
  if (seen.prState === "merged") raise("merge");
  if (seen.released) {
    raise("release");
    delete ticket.unproven;
  }
  return next;
}

export interface Confirmation {
  ticket: string;
  key: string;
  text: string;
}

export interface Notification {
  batch: string;
  coordinator?: string;
  edges: Dependency[];
  startable: string[];
  confirmations: Confirmation[];
}

/** Dependencies that became satisfied and versions that need a human check, not reported yet, per batch. */
export function pendingNotifications(graph: Graph): Notification[] {
  const result: Notification[] = [];
  for (const [name, batch] of Object.entries(graph.batches)) {
    const edges = batch.deps.filter((dep) => !dep.notifiedAt && isSatisfied(batch, dep));
    const confirmations = Object.values(batch.tickets).flatMap((ticket) =>
      ticket.unproven && !ticket.unproven.notifiedAt && batch.deps.some((dep) => dep.on === ticket.id && !isSatisfied(batch, dep))
        ? [{ ticket: ticket.id, key: ticket.unproven.key, text: ticket.unproven.text }]
        : [],
    );
    if (edges.length === 0 && confirmations.length === 0) continue;
    const startable = [...new Set(edges.map((edge) => edge.ticket))].filter(
      (ticket) => !batch.deps.some((dep) => dep.ticket === ticket && !isSatisfied(batch, dep)),
    );
    result.push({ batch: name, coordinator: batch.coordinator, edges, startable, confirmations });
  }
  return result;
}

export function markNotified(graph: Graph, batchName: string, edges: Dependency[], at: string, confirmations: Confirmation[] = []): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  for (const edge of edges) {
    const found = batch.deps.find((dep) => dep.ticket === edge.ticket && dep.on === edge.on && dep.condition === edge.condition);
    if (found) found.notifiedAt = at;
  }
  for (const item of confirmations) {
    const unproven = own(batch.tickets, item.ticket)?.unproven;
    if (unproven && unproven.key === item.key) unproven.notifiedAt = at;
  }
  return next;
}

export function formatNotification(note: Notification, graph: Graph): string {
  const batch = own(graph.batches, note.batch);
  const lines = note.edges.map((edge) => {
    const upstream = batch ? own(batch.tickets, edge.on) : undefined;
    const via = upstream?.level === "release" && upstream.release ? ` via ${describeRelease(upstream.release)}` : "";
    return `- ${edge.on} reached ${upstream?.level ?? edge.condition}${via}: ${edge.ticket}'s "${edge.condition}" dependency is released.`;
  });
  const confirm = note.confirmations.map(
    (item) => `- ${item.ticket}: ${item.text} If it does, confirm with deps_mark (ticket ${item.ticket}, level release).`,
  );
  const tail =
    note.edges.length === 0
      ? "Nothing was released automatically."
      : `${note.startable.length > 0 ? `Now startable: ${note.startable.join(", ")}.` : "No ticket has all of its dependencies released yet."} Nothing was started automatically.`;
  return `[owner-dependencies] Batch "${note.batch}":\n${[...lines, ...confirm].join("\n")}\n${tail}`;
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
  notes: string[];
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
    const batch = own(graph.batches, name);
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
        notes: [item.mergeNote, item.releaseNote, item.unproven ? `needs confirmation: ${item.unproven.text}` : undefined].filter((note): note is string => Boolean(note)),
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
  const summaries = new Map<string, string>();
  for (const entry of waitingEntries(graph)) {
    const text = entry.waiting.map((item) => `${item.on} (${item.condition})`).join(", ");
    summaries.set(entry.ticket, summaries.has(entry.ticket) ? `${summaries.get(entry.ticket)}; ${text}` : text);
  }
  return Object.fromEntries(summaries);
}
