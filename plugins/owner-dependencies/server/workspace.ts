import type { PluginHookContext } from "@getpaseo/plugin/server";
import type { WorkspaceMetadata } from "./gate.ts";

export function workspaceMetadata(paseo: PluginHookContext["paseo"]): WorkspaceMetadata {
  return async (workspaceId) => (await paseo.workspaces.ref(workspaceId).refresh())?.metadata ?? null;
}
