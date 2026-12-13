import { useRpc, useWorkspace, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { waitingRpc } from "../shared/contracts.ts";

export function WaitingBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const ticket = useWorkspace(workspaceId, (workspace) => {
    const value = workspace.metadata.ticket;
    return typeof value === "string" ? value : null;
  });
  const list = useRpc(waitingRpc);
  const { data } = useQuery({
    queryKey: ["owner-dependencies", "waiting"],
    queryFn: () => list({}),
    refetchInterval: 5000,
  });
  const text = ticket ? data?.byTicket[ticket] : undefined;
  if (!text) return null;
  return <WorkspaceRowBadge icon="Hourglass" label={`Waiting: ${text}`} tone="warning" />;
}
