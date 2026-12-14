import { execCommand, type PluginHookContext, type PluginServerContext } from "@getpaseo/plugin/server";
import { refusal } from "./server/gate.ts";
import { waitingEntries } from "./server/graph.ts";
import { createOperations } from "./server/operations.ts";
import { createPoller } from "./server/poller.ts";
import { childEnv } from "./server/sources.ts";
import { createStore, graphFile } from "./server/store.ts";
import { createTools } from "./server/tools.ts";
import { workspaceMetadata } from "./server/workspace.ts";
import { waitingRpc } from "./shared/contracts.ts";

const DEFAULT_POLL_SECONDS = 60;

function pollSeconds(): number {
  const value = Number(process.env.OWNER_DEPS_POLL_SECONDS);
  return Number.isFinite(value) && value >= 1 ? value : DEFAULT_POLL_SECONDS;
}

const log = (message: string) => console.log(`[owner-dependencies] ${message}`);

export default function contribute(server: PluginServerContext) {
  const home = process.env.PASEO_HOME;
  if (!home) throw new Error("PASEO_HOME is not set for the plugin process; cannot locate the dependency graph.");
  const store = createStore(graphFile(home));

  let paseo: PluginHookContext["paseo"] | undefined;
  const gateState = new Map<string, number>();

  async function deliver(agentId: string, message: string): Promise<void> {
    if (paseo) {
      try {
        await paseo.agents.ref(agentId).send(message, { activeTurnBehavior: "queue" });
        log(`delivered to ${agentId} through the SDK`);
        return;
      } catch (error) {
        log(`SDK send to ${agentId} failed, using the CLI: ${(error as Error).message}`);
      }
    }
    await execCommand("paseo", ["--home", home!, "send", agentId, message, "--no-wait"], {
      env: childEnv("paseo", process.env, { PASEO_HOME: home! }),
      timeout: 30_000,
    });
    log(`delivered to ${agentId} through the CLI`);
  }

  const poller = createPoller({
    store,
    sources: { exec: execCommand, env: process.env },
    now: () => new Date().toISOString(),
    deliver,
    notifyUser: async (title, body, key) => {
      await server.notifications.send({ title, body, key });
    },
    log,
    backoffBaseMs: pollSeconds() * 1_000,
  });
  const operations = createOperations(store, () => poller.runOnce(), () => new Date().toISOString());
  const tools = createTools(operations);

  server.addHook("agent.open.before", async ({ request }, context) => {
    paseo = context.paseo;
    const refused = await refusal(request, () => store.read(), workspaceMetadata(context.paseo), log, { state: gateState });
    if (refused) {
      log(`refused agent ${request.agentId}: ${refused}`);
      throw new Error(refused);
    }
    if (!request.capabilities.tools || request.purpose !== "interactive" || request.background) return undefined;
    return { ...request, tools: [...request.tools, ...tools] };
  });

  server.handle(waitingRpc, async () => ({ entries: waitingEntries(store.read()) }));

  const run = () => {
    poller.runOnce().catch((error: unknown) => log(`poll failed: ${(error as Error).message}`));
  };
  const first = setTimeout(run, 5_000);
  const timer = setInterval(run, pollSeconds() * 1_000);
  log(`ready; graph at ${graphFile(home)}, polling every ${pollSeconds()}s`);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
