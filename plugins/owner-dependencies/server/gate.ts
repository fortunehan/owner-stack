import { describeWaiting, gate, waitingEntries, type Graph } from "./graph.ts";

export interface OpenRequest {
  reason: string;
  labels: Readonly<Record<string, string>>;
  workspaceId: string | null;
}

export type WorkspaceMetadata = (workspaceId: string) => Promise<Record<string, unknown> | null>;

export interface GateOptions {
  /** How long the workspace metadata read may take before the agent opens unchecked. */
  timeoutMs?: number;
  /** After a failed or timed-out read of one workspace, reads of that workspace are skipped for this long. */
  cooldownMs?: number;
  /** Per workspace id, until when its metadata is not read; shared across calls so the cooldown outlives one request. */
  state?: Map<string, number>;
  clock?: () => number;
}

const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_COOLDOWN_MS = 30_000;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Returns the refusal text when a new agent belongs to a ticket whose dependencies are not released. A function as
 * `graphSource` is called again after the metadata was read, so a change made meanwhile is not missed.
 * Only creation is checked: resuming or refreshing an existing agent is never refused, and the workspace is
 * read only when the agent has no ticket label and something is waiting at all. A slow or failed read lets the
 * agent open, because refusing would stop every new agent, and pauses further reads of that workspace for a while.
 */
export async function refusal(
  request: OpenRequest,
  graphSource: Graph | (() => Graph),
  workspaceMetadata: WorkspaceMetadata,
  log: (message: string) => void,
  options: GateOptions = {},
): Promise<string | undefined> {
  if (request.reason !== "create") return undefined;
  const current = () => (typeof graphSource === "function" ? graphSource() : graphSource);
  if (waitingEntries(current()).length === 0) return undefined;

  let ticket = text(request.labels.ticket);
  let batch = text(request.labels.batch);
  if (!ticket && request.workspaceId) {
    const clock = options.clock ?? Date.now;
    const until = options.state?.get(request.workspaceId);
    if (until !== undefined && clock() < until) return undefined;
    try {
      const metadata = await withTimeout(workspaceMetadata(request.workspaceId), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      ticket = text(metadata?.ticket);
      batch = text(metadata?.batch);
    } catch (error) {
      if (options.state) {
        for (const [id, expires] of options.state) if (clock() >= expires) options.state.delete(id);
        options.state.set(request.workspaceId, clock() + (options.cooldownMs ?? DEFAULT_COOLDOWN_MS));
      }
      log(`could not read metadata of workspace ${request.workspaceId}; the agent opens unchecked: ${(error as Error).message}`);
      return undefined;
    }
  }
  if (!ticket) return undefined;
  // The graph is read again here: registrations made while the metadata was being read count.
  const waiting = gate(current(), ticket, batch);
  return waiting.length > 0 ? describeWaiting(ticket, waiting) : undefined;
}
