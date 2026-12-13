import { describeWaiting, gate, waitingSummaries, type Graph } from "./graph.ts";

export interface OpenRequest {
  reason: string;
  labels: Readonly<Record<string, string>>;
  workspaceId: string | null;
}

export type WorkspaceMetadata = (workspaceId: string) => Promise<Record<string, unknown> | null>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Returns the refusal text when a new agent belongs to a ticket whose dependencies are not released.
 * Only creation is checked: resuming or refreshing an existing agent is never refused.
 * A failed workspace lookup lets the agent open, because refusing would stop every new agent.
 */
export async function refusal(
  request: OpenRequest,
  graph: Graph,
  workspaceMetadata: WorkspaceMetadata,
  log: (message: string) => void,
): Promise<string | undefined> {
  if (request.reason !== "create") return undefined;
  if (Object.keys(waitingSummaries(graph)).length === 0) return undefined;

  let ticket = text(request.labels.ticket);
  let batch = text(request.labels.batch);
  if (!ticket && request.workspaceId) {
    try {
      const metadata = await workspaceMetadata(request.workspaceId);
      ticket = text(metadata?.ticket);
      batch = text(metadata?.batch);
    } catch (error) {
      log(`could not read metadata of workspace ${request.workspaceId}; the agent opens unchecked: ${(error as Error).message}`);
      return undefined;
    }
  }
  if (!ticket) return undefined;
  const waiting = gate(graph, ticket, batch);
  return waiting.length > 0 ? describeWaiting(ticket, waiting) : undefined;
}
