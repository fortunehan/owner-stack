import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { createOperations } from "./operations.ts";

type Operations = ReturnType<typeof createOperations>;

const batch = z.string().describe("Batch name: the key of one cross-repository batch, for example the batch directory name.");
const ticket = z.string().describe("Ticket id, unique inside the batch, for example KIT-1.");
const condition = z.enum(["interface", "merge", "release"]).describe("interface: the agreed interface is written down. merge: the upstream delivery commit is merged. release: an immutable version containing it is published.");

export function createTools(operations: Operations): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "deps_register",
      title: "Register a ticket",
      description:
        "Register or update a ticket of a cross-repository batch. The calling agent becomes the batch coordinator and receives one message when a dependency is released. " +
        "Give the PR address (GitHub or Azure DevOps) so merging is detected, and a release source (git tag on a remote, or an exact npm version) so publishing is detected. " +
        "To block work on a ticket, create its agents with the labels ticket=<id> (and batch=<name> when ticket ids repeat across batches), or in a workspace whose metadata.ticket is <id>.",
      input: z.object({
        batch,
        ticket,
        repo: z.string().describe("Repository the ticket is delivered in."),
        title: z.string().optional(),
        pr: z.string().optional().describe("https://github.com/<owner>/<repo>/pull/<n> or https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>"),
        release: z
          .discriminatedUnion("type", [
            z.object({ type: z.literal("git-tag"), remote: z.string().describe("Remote URL or path"), tag: z.string() }),
            z.object({ type: z.literal("npm"), package: z.string(), version: z.string().describe("Exact version"), registry: z.string().optional() }),
          ])
          .optional(),
        coordinator: z.string().optional().describe("Agent id that receives the messages instead of the caller."),
      }),
      execute: (input, { agent }) => operations.register(input, agent.id),
    }),
    defineAgentTool({
      name: "deps_add",
      title: "Add a dependency",
      description: "Declare that `ticket` waits for `on` until `condition` holds. Both tickets must be registered and the graph must stay free of cycles; otherwise the call is refused with the reason.",
      input: z.object({ batch, ticket, on: ticket.describe("The upstream ticket id."), condition }),
      execute: (input) => operations.addDependency(input),
    }),
    defineAgentTool({
      name: "deps_remove",
      title: "Remove a dependency or ticket",
      description: "With `on`, remove the dependency ticket -> on. Without it, remove the ticket, which is refused while other tickets wait for it.",
      input: z.object({ batch, ticket, on: z.string().optional() }),
      execute: (input) => operations.remove(input),
    }),
    defineAgentTool({
      name: "deps_mark",
      title: "Set the released level of a ticket",
      description:
        "Set how far a ticket got: none, interface, merge or release. Use it for what no automatic source covers, mainly the interface level. " +
        "Setting a level counts as the notification for the dependencies it satisfies; no message is sent for it.",
      input: z.object({ batch, ticket, level: z.enum(["none", "interface", "merge", "release"]) }),
      execute: (input) => operations.mark(input),
    }),
    defineAgentTool({
      name: "deps_status",
      title: "Show who waits for whom",
      description: "List tickets with their level, what each still waits for, what waits for it, the last automatic check result and errors. Filter by batch and ticket.",
      input: z.object({ batch: z.string().optional(), ticket: z.string().optional() }),
      execute: (input) => operations.status(input),
    }),
    defineAgentTool({
      name: "deps_check",
      title: "Check upstream sources now",
      description: "Run the PR and release checks immediately instead of waiting for the next poll, and send any pending release message.",
      input: z.object({}),
      execute: () => operations.checkNow(),
    }),
  ];
}
