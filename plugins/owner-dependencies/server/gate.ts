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
  /** After a failed or timed-out read, reads are skipped for this long. */
  cooldownMs?: number;
  /** Shared across calls so the cooldown outlives one request. */
  state?: { skipUntil: number };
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
 * Returns the refusal text when a new agent belongs to a ticket whose dependencies are not released.
 * Only creation is checked: resuming or refreshing an existing agent is never refused, and the workspace is
 * read only when the agent has no ticket label and something is waiting at all. A slow or failed read lets the
 * agent open, because refusing would stop every new agent, and pauses further reads for a while.
 */
export async function refusal(
  request: OpenRequest,
  graph: Graph,
  workspaceMetadata: WorkspaceMetadata,
  log: (message: string) => void,
  options: GateOptions = {},
): Promise<string | undefined> {
  if (request.reason !== "create") return undefined;
  if (waitingEntries(graph).length === 0) return undefined;

  let ticket = text(request.labels.ticket);
  let batch = text(request.labels.batch);
  if (!ticket && request.workspaceId) {
    const clock = options.clock ?? Date.now;
    if (options.state && clock() < options.state.skipUntil) return undefined;
    try {
      const metadata = await withTimeout(workspaceMetadata(request.workspaceId), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      ticket = text(metadata?.ticket);
      batch = text(metadata?.batch);
    } catch (error) {
      if (options.state) options.state.skipUntil = clock() + (options.cooldownMs ?? DEFAULT_COOLDOWN_MS);
      log(`could not read metadata of workspace ${request.workspaceId}; the agent opens unchecked: ${(error as Error).message}`);
      return undefined;
    }
  }
  if (!ticket) return undefined;
  const waiting = gate(graph, ticket, batch);
  return waiting.length > 0 ? describeWaiting(ticket, waiting) : undefined;
}
