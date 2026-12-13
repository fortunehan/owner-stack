import { useRpc, useWorkspace, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { waitingRpc } from "../shared/contracts.ts";
import { badgeText } from "../shared/waiting.ts";

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function WaitingBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const ticket = useWorkspace(workspaceId, (workspace) => text(workspace.metadata.ticket));
  const batch = useWorkspace(workspaceId, (workspace) => text(workspace.metadata.batch));
  const list = useRpc(waitingRpc);
  const { data } = useQuery({
    queryKey: ["owner-dependencies", "waiting"],
    queryFn: () => list({}),
    refetchInterval: 5000,
  });
  const label = ticket && data ? badgeText(data.entries, ticket, batch ?? undefined) : undefined;
  if (!label) return null;
  return <WorkspaceRowBadge icon="Hourglass" label={`Waiting: ${label}`} tone="warning" />;
}
