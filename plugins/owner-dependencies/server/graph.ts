import { selectWaiting, type WaitingEntry } from "../shared/waiting.ts";

export const LEVELS = ["none", "interface", "merge", "release"] as const;
export type Level = (typeof LEVELS)[number];
export type Condition = Exclude<Level, "none">;

export const CONDITIONS: readonly Condition[] = ["interface", "merge", "release"];

export type PrSource =
  | { kind: "github"; url: string; repo: string; number: number }
  | { kind: "ado"; url: string; org: string; project: string; repo: string; id: number };

/** A git tag is checked automatically; an npm version is only text that the coordinator confirms with `deps_mark`. */
export type ReleaseSource =
  | { kind: "git-tag"; tag: string; remote?: string }
  | { kind: "npm"; package: string; version: string; registry?: string };

/** `merged` means merged into the repository's default branch; `merged-elsewhere` is any other branch. */
export type PrState = "open" | "merged" | "merged-elsewhere" | "closed";

/**
 * Everything that was observed from, or decided about, one source: the released level, the check results,
 * the confirmation prompt and which waiting edges were told about it. It is valid only for the `fingerprint`
 * it was made under and is reachable only through `observed` (read) and `bind` (write).
 */
export interface Observed {
  fingerprint: string;
  level: Level;
  prState?: PrState;
  mergeNote?: string;
  /** Merge commit of the PR on the default branch. */
  deliveryCommit?: string;
  releaseNote?: string;
  /** A version appeared that cannot be shown to contain the delivery commit. */
  unproven?: string;
  /** When the coordinator was asked to confirm `unproven`; once per fingerprint, even if the version vanishes and returns. */
  prompted?: string;
  /** `<ticket> <condition>` of the edges on this ticket whose release was reported. */
  reported: string[];
  checkedAt?: string;
  error?: string;
}

export interface Ticket {
  id: string;
  repo: string;
  title?: string;
  pr?: PrSource;
  release?: ReleaseSource;
  /** Local clone of the upstream repository, used to prove that a tag contains the delivery commit. */
  clone?: string;
  /** Delivery commit declared at registration; wins over the one recorded from the merged PR. */
  commit?: string;
  state?: Observed;
}

export interface Dependency {
  ticket: string;
  on: string;
  condition: Condition;
}

export interface Batch {
  coordinator?: string;
  tickets: Record<string, Ticket>;
  deps: Dependency[];
}

/** Delivery trouble with one coordinator, kept in the file so a new poller or a restart does not forget it. */
export interface DeliveryFailure {
  coordinator: string;
  failures: number;
  /** Epoch milliseconds before which no new attempt is made. */
  retryAt: number;
}

export interface Graph {
  version: 1;
  batches: Record<string, Batch>;
  delivery?: DeliveryFailure[];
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

// Source fingerprint: the one invariant behind every state that depends on where a ticket is delivered from.

type Sourced = Pick<Ticket, "repo" | "pr" | "release" | "clone" | "commit">;

/**
 * Identifies what a ticket is delivered from: the repository and PR, or the repository, remote and exact tag, or
 * (for sources that are confirmed by hand) the version text. A level, a check result, a confirmation prompt and a
 * reported edge are all recorded under it and mean nothing under another one.
 */
export function fingerprint(ticket: Sourced): string {
  const pr = ticket.pr
    ? ticket.pr.kind === "github"
      ? ["github", ticket.pr.repo, ticket.pr.number]
      : ["ado", ticket.pr.org, ticket.pr.project, ticket.pr.repo, ticket.pr.id]
    : null;
  const release = ticket.release
    ? ticket.release.kind === "git-tag"
      ? ["git-tag", ticket.release.remote ?? "origin", ticket.release.tag]
      : ["manual", `${ticket.release.package}@${ticket.release.version}`, ticket.release.registry ?? ""]
    : null;
  return JSON.stringify([ticket.repo, pr, release, ticket.clone ?? null, ticket.commit ?? null]);
}

function blank(forFingerprint: string): Observed {
  return { fingerprint: forFingerprint, level: "none", reported: [] };
}

/** Read door: what is known about the ticket's current source; a record made under another one does not exist. */
export function observed(ticket: Ticket): Observed {
  const current = fingerprint(ticket);
  return ticket.state?.fingerprint === current ? ticket.state : blank(current);
}

/**
 * Write door, for a graph copy that is about to be stored. With `claimed` (the fingerprint a check ran against,
 * or a receipt was issued for) a change that arrives for another source is refused by returning undefined; a
 * record left over from another source is replaced by a blank one.
 */
function bind(ticket: Ticket, claimed?: string): Observed | undefined {
  const current = fingerprint(ticket);
  if (claimed !== undefined && claimed !== current) return undefined;
  if (ticket.state?.fingerprint !== current) ticket.state = blank(current);
  return ticket.state;
}

export function levelOf(ticket: Ticket): Level {
  return observed(ticket).level;
}

const edgeKey = (dep: Pick<Dependency, "ticket" | "condition">) => `${dep.ticket} ${dep.condition}`;

function isReported(batch: Batch, dep: Dependency): boolean {
  const upstream = own(batch.tickets, dep.on);
  return upstream !== undefined && observed(upstream).reported.includes(edgeKey(dep));
}

function setReported(upstream: Ticket, dep: Pick<Dependency, "ticket" | "condition">, on: boolean): void {
  const state = bind(upstream)!;
  const key = edgeKey(dep);
  state.reported = state.reported.filter((item) => item !== key);
  if (on) state.reported.push(key);
}

/** Forgets that any condition of the edge `ticket` -> `upstream` was reported. */
function forgetEdge(upstream: Ticket | undefined, ticket: string): void {
  if (!upstream) return;
  const state = bind(upstream)!;
  state.reported = state.reported.filter((item) => !item.startsWith(`${ticket} `));
}

type WasSatisfied = (dep: Dependency) => boolean;

/**
 * Brings the reported marks of the edges that wait on `upstream` in line with its level. An edge that just
 * became satisfied counts as reported when `report` is true; one that is no longer satisfied is re-armed; one
 * that was and still is satisfied keeps whatever state it had, so an undelivered message stays pending.
 */
function syncEdges(batch: Batch, upstream: Ticket, was: WasSatisfied, report: boolean): void {
  for (const dep of batch.deps) {
    if (dep.on !== upstream.id) continue;
    if (!isSatisfied(batch, dep)) setReported(upstream, dep, false);
    else if (report && !was(dep)) setReported(upstream, dep, true);
  }
}

function satisfiedNow(batch: Batch, id: string): WasSatisfied {
  const was = new Map(batch.deps.filter((dep) => dep.on === id).map((dep) => [dep, isSatisfied(batch, dep)]));
  return (dep) => was.get(dep) ?? false;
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
    ...(input.title ? { title: input.title } : {}),
    ...(input.pr ? { pr: input.pr } : {}),
    ...(input.release ? { release: input.release } : {}),
    ...(input.clone ? { clone: input.clone } : {}),
    ...(input.commit ? { commit: input.commit } : {}),
  };
  // Only a record made for this very source survives; anything else, a manual confirmation included, is void.
  if (existing?.state && existing.state.fingerprint === fingerprint(ticket)) ticket.state = existing.state;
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

export function addDependency(graph: Graph, batchName: string, ticket: string, on: string, condition: Condition, _at?: string): Graph {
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
  const upstream = own(batch.tickets, on)!;
  const sameCondition = previous?.condition === condition;
  const keep = sameCondition && isReported(batch, edge);
  forgetEdge(upstream, ticket);
  // An edge that is already satisfied when it is added is never announced; one that was reported stays reported.
  if (keep || (!sameCondition && isSatisfied(batch, edge))) setReported(upstream, edge, true);
  batch.deps = [...without, edge];
  return next;
}

export function removeDependency(graph: Graph, batchName: string, ticket: string, on: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const before = batch.deps.length;
  batch.deps = batch.deps.filter((dep) => !(dep.ticket === ticket && dep.on === on));
  if (batch.deps.length === before) throw new GraphError(`No dependency ${ticket} -> ${on} in batch "${batchName}".`);
  forgetEdge(own(batch.tickets, on), ticket);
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
  for (const dep of batch.deps.filter((item) => item.ticket === id)) forgetEdge(own(batch.tickets, dep.on), id);
  delete batch.tickets[id];
  batch.deps = batch.deps.filter((dep) => dep.ticket !== id);
  if (Object.keys(batch.tickets).length === 0) delete next.batches[batchName];
  return next;
}

export function isSatisfied(batch: Batch, dep: Dependency): boolean {
  const upstream = own(batch.tickets, dep.on);
  return upstream !== undefined && rank(levelOf(upstream)) >= rank(dep.condition);
}

export interface Waiting {
  batch: string;
  on: string;
  condition: Condition;
  level: Level;
  /** Why no check will lift this wait by itself. */
  note?: string;
}

function confirmationNote(upstream: Ticket | undefined, condition: Condition): string | undefined {
  if (condition !== "release" || upstream?.release?.kind !== "npm") return undefined;
  return `npm ${upstream.release.package}@${upstream.release.version} is not checked automatically; the coordinator confirms it with deps_mark`;
}

export function waitingFor(graph: Graph, batchName: string, ticket: string): Waiting[] {
  const batch = own(graph.batches, batchName);
  if (!batch) return [];
  return batch.deps
    .filter((dep) => dep.ticket === ticket && !isSatisfied(batch, dep))
    .map((dep) => {
      const upstream = own(batch.tickets, dep.on);
      const note = confirmationNote(upstream, dep.condition);
      return { batch: batchName, on: dep.on, condition: dep.condition, level: upstream ? levelOf(upstream) : "none", ...(note ? { note } : {}) };
    });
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
  const parts = waiting.map((item) => `${item.on} (needs ${item.condition}, now ${item.level}${item.note ? `; ${item.note}` : ""})`);
  return `${ticket} is not released: waiting for ${parts.join(", ")}.`;
}

/** The coordinator's own decision about the ticket's current source; a later change of source voids it. */
export function setLevel(graph: Graph, batchName: string, id: string, level: Level, _at?: string): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  const was = satisfiedNow(batch, id);
  bind(ticket)!.level = level;
  syncEdges(batch, ticket, was, true);
  return next;
}

export interface Observation {
  at: string;
  /** The fingerprint the check ran against; a result for another source is dropped. */
  fingerprint: string;
  prState?: PrState;
  /** The version exists and contains the delivery commit. */
  released?: boolean;
  error?: string;
  deliveryCommit?: string;
  mergeNote?: string | null;
  releaseNote?: string | null;
  /** A version exists that cannot be shown to contain the delivery commit; null clears it. */
  unproven?: string | null;
}

/** Automatic checks only raise the level; a failed check changes nothing but the error text. */
export function observe(graph: Graph, batchName: string, id: string, seen: Observation): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  const ticket = requireTicket(batch, batchName, id);
  const state = bind(ticket, seen.fingerprint);
  if (!state) return graph;
  state.checkedAt = seen.at;
  if (seen.error) state.error = seen.error;
  else delete state.error;
  if (seen.prState) state.prState = seen.prState;
  if (seen.deliveryCommit) state.deliveryCommit = seen.deliveryCommit;
  if (seen.mergeNote === null) delete state.mergeNote;
  else if (seen.mergeNote) state.mergeNote = seen.mergeNote;
  if (seen.releaseNote === null) delete state.releaseNote;
  else if (seen.releaseNote) state.releaseNote = seen.releaseNote;
  if (seen.unproven === null) delete state.unproven;
  else if (seen.unproven) state.unproven = seen.unproven;
  const raise = (level: Level) => {
    if (rank(level) > rank(state.level)) state.level = level;
  };
  if (seen.prState === "merged") raise("merge");
  if (seen.released) {
    raise("release");
    delete state.unproven;
  }
  return next;
}

/** An edge that became satisfied, stamped with the source it became satisfied under. */
export interface ReleasedEdge extends Dependency {
  fingerprint: string;
}

export interface Confirmation {
  ticket: string;
  fingerprint: string;
  text: string;
}

export interface Notification {
  batch: string;
  coordinator?: string;
  edges: ReleasedEdge[];
  startable: string[];
  confirmations: Confirmation[];
}

/** Dependencies that became satisfied and versions that need a human check, not reported yet, per batch. */
export function pendingNotifications(graph: Graph): Notification[] {
  const result: Notification[] = [];
  for (const [name, batch] of Object.entries(graph.batches)) {
    const edges = batch.deps
      .filter((dep) => isSatisfied(batch, dep) && !isReported(batch, dep))
      .map((dep) => ({ ...dep, fingerprint: fingerprint(own(batch.tickets, dep.on)!) }));
    const confirmations = Object.values(batch.tickets).flatMap((ticket) => {
      const state = observed(ticket);
      return state.unproven && !state.prompted && batch.deps.some((dep) => dep.on === ticket.id && !isSatisfied(batch, dep))
        ? [{ ticket: ticket.id, fingerprint: state.fingerprint, text: state.unproven }]
        : [];
    });
    if (edges.length === 0 && confirmations.length === 0) continue;
    const startable = [...new Set(edges.map((edge) => edge.ticket))].filter(
      (ticket) => !batch.deps.some((dep) => dep.ticket === ticket && !isSatisfied(batch, dep)),
    );
    result.push({ batch: name, coordinator: batch.coordinator, edges, startable, confirmations });
  }
  return result;
}

/** Records a delivery receipt; whatever was issued for a source that is no longer the ticket's is ignored. */
export function markNotified(graph: Graph, batchName: string, edges: ReleasedEdge[], at: string, confirmations: Confirmation[] = []): Graph {
  const next = clone(graph);
  const batch = requireBatch(next, batchName);
  for (const edge of edges) {
    const upstream = own(batch.tickets, edge.on);
    const dep = batch.deps.find((item) => item.ticket === edge.ticket && item.on === edge.on && item.condition === edge.condition);
    if (!upstream || !dep || !isSatisfied(batch, dep)) continue;
    const state = bind(upstream, edge.fingerprint);
    if (state && !state.reported.includes(edgeKey(dep))) state.reported.push(edgeKey(dep));
  }
  for (const item of confirmations) {
    const ticket = own(batch.tickets, item.ticket);
    const state = ticket && bind(ticket, item.fingerprint);
    if (state?.unproven) state.prompted = at;
  }
  return next;
}

export function formatNotification(note: Notification, graph: Graph): string {
  const batch = own(graph.batches, note.batch);
  const lines = note.edges.map((edge) => {
    const upstream = batch ? own(batch.tickets, edge.on) : undefined;
    const level = upstream ? levelOf(upstream) : edge.condition;
    const via = level === "release" && upstream?.release ? ` via ${describeRelease(upstream.release)}` : "";
    return `- ${edge.on} reached ${level}${via}: ${edge.ticket}'s "${edge.condition}" dependency is released.`;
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
      const state = observed(item);
      rows.push({
        batch: name,
        ticket: item.id,
        repo: item.repo,
        ...(item.title ? { title: item.title } : {}),
        level: state.level,
        ...(state.prState ? { prState: state.prState } : {}),
        notes: [
          state.mergeNote,
          state.releaseNote,
          state.unproven ? `needs confirmation: ${state.unproven}` : undefined,
          state.level === "release" ? undefined : confirmationNote(item, "release"),
        ].filter((note): note is string => Boolean(note)),
        ...(state.checkedAt ? { checkedAt: state.checkedAt } : {}),
        ...(state.error ? { error: state.error } : {}),
        waitingFor: waitingFor(graph, name, item.id),
        waitedOnBy: batch.deps.filter((dep) => dep.on === item.id).map((dep) => dep.ticket),
        pendingNotification: batch.deps.some((dep) => dep.on === item.id && isSatisfied(batch, dep) && !isReported(batch, dep)),
      });
    }
  }
  if (ticket && rows.length === 0) throw new GraphError(`Unknown ticket "${ticket}"${batchName ? ` in batch "${batchName}"` : ""}.`);
  return rows;
}

export interface WatchTarget {
  batch: string;
  ticket: Ticket;
  /** What is known under the ticket's current source. */
  state: Observed;
  needs: Condition;
}

/** Tickets someone still waits on whose level is below what the strictest waiter needs. */
export function watchTargets(graph: Graph): WatchTarget[] {
  const targets: WatchTarget[] = [];
  for (const [name, batch] of Object.entries(graph.batches)) {
    for (const ticket of Object.values(batch.tickets)) {
      const open = batch.deps.filter((dep) => dep.on === ticket.id && !isSatisfied(batch, dep));
      if (open.length === 0) continue;
      const needs = open.reduce<Condition>((best, dep) => (rank(dep.condition) > rank(best) ? dep.condition : best), "interface");
      targets.push({ batch: name, ticket, state: observed(ticket), needs });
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

// Delivery trouble per coordinator

export function deliveryFailure(graph: Graph, coordinator: string): DeliveryFailure | undefined {
  return graph.delivery?.find((item) => item.coordinator === coordinator);
}

export function recordDeliveryFailure(graph: Graph, coordinator: string, retryAt: number): Graph {
  const next = clone(graph);
  const previous = deliveryFailure(next, coordinator);
  const rest = (next.delivery ?? []).filter((item) => item !== previous);
  next.delivery = [...rest, { coordinator, failures: (previous?.failures ?? 0) + 1, retryAt }];
  return next;
}

/** Drops the trouble record of a coordinator that was reached, and of coordinators no batch uses any more. */
export function clearDeliveryFailure(graph: Graph, coordinator?: string): Graph {
  const used = new Set(Object.values(graph.batches).map((batch) => batch.coordinator));
  const all = graph.delivery ?? [];
  const keep = all.filter((item) => item.coordinator !== coordinator && used.has(item.coordinator));
  if (keep.length === all.length) return graph;
  const next = clone(graph);
  if (keep.length > 0) next.delivery = keep;
  else delete next.delivery;
  return next;
}

// Loading a stored graph

const LEGACY_TICKET_FIELDS = ["level", "levelSource", "prState", "mergeNote", "deliveryCommit", "releaseNote", "unproven", "checkedAt", "error"] as const;

function validState(value: unknown): value is Observed {
  const state = value as Partial<Observed> | null;
  return typeof state === "object" && state !== null && typeof state.fingerprint === "string" && isLevel(state.level) && Array.isArray(state.reported);
}

/**
 * Graphs written before source fingerprints kept the level and the notified marks without saying which source they
 * were for. Such records cannot be trusted, so they are dropped: the ticket counts as not released until a check or
 * a manual mark under the current source says otherwise.
 */
export function adoptStored(graph: Graph): Graph {
  const next = clone(graph);
  for (const batch of Object.values(next.batches)) {
    for (const ticket of Object.values(batch.tickets)) {
      const record = ticket as unknown as Record<string, unknown>;
      for (const field of LEGACY_TICKET_FIELDS) delete record[field];
      if (ticket.state !== undefined && (!validState(ticket.state) || ticket.state.fingerprint !== fingerprint(ticket))) delete ticket.state;
    }
    for (const dep of batch.deps) delete (dep as unknown as Record<string, unknown>).notifiedAt;
  }
  return next;
}
