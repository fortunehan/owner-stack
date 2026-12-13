import type { PluginClientContext } from "@getpaseo/plugin/client";
import { WaitingBadge } from "./client/badge.tsx";

export default function contribute(client: PluginClientContext) {
  if (!client.addWorkspaceRowBadgeItem) return () => {};
  return client.addWorkspaceRowBadgeItem({
    id: "waiting",
    title: "Waiting on dependencies",
    icon: "Hourglass",
    Component: WaitingBadge,
  });
}
