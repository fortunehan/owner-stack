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
        "Give the PR address (GitHub or Azure DevOps) so a merge into the default branch is detected, and for a release a git tag (one exact name that exists on the remote) together with a local clone, so a tag that contains the delivery commit is detected. An npm version is only recorded: the coordinator confirms it with deps_mark. Changing the PR, release source, clone or commit voids everything recorded for the old source. Credentials inside URLs are refused. " +
        "To block work on a ticket, create its agents with the labels ticket=<id> (and batch=<name> when ticket ids repeat across batches), or in a workspace whose metadata.ticket is <id>.",
      input: z.object({
        batch,
        ticket,
        repo: z.string().describe("Repository the ticket is delivered in."),
        title: z.string().optional(),
        pr: z.string().optional().describe("https://github.com/<owner>/<repo>/pull/<n> or https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>"),
        release: z
          .discriminatedUnion("type", [
            z.object({ type: z.literal("git-tag"), tag: z.string().describe("One exact tag name; no ~ ^ : .. or wildcards."), remote: z.string().optional().describe("Remote name, URL or path to fetch tags from; defaults to origin.") }),
            z.object({ type: z.literal("npm"), package: z.string(), version: z.string().describe("Exact version"), registry: z.string().optional().describe("Recorded only; nothing queries it.") }),
          ])
          .optional()
          .describe("A git tag counts as released only when it exists on the remote and contains the delivery commit. Without a clone and a delivery commit the coordinator is asked to confirm it with deps_mark. An npm version is always confirmed by hand."),
        clone: z.string().optional().describe("Absolute path of a local clone of the upstream repository, used to prove that a git tag contains the delivery commit."),
        commit: z.string().optional().describe("Delivery commit id for a ticket without a PR; with a PR, its merge commit on the default branch is recorded."),
        coordinator: z.string().optional().describe('Hand the batch to another agent: an agent id, or "self" for the calling agent. Use it when the current coordinator is gone.'),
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
        "Set how far a ticket got: none, interface, merge or release. Use it for what no automatic source covers: the interface level and npm versions. The mark belongs to the ticket's current source and is void once that source changes. " +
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
