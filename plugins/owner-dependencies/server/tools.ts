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
        "Register or update a ticket of a cross-repository batch. The calling agent becomes the batch coordinator and receives one message when a dependency is merged. " +
        "Give the PR address (GitHub or Azure DevOps, no query string or credentials) so a merge into the default branch is detected automatically. " +
        "A release is never detected automatically: record the expected release if you like, and confirm it with deps_mark once it is out (automatic release detection is a later ticket). " +
        "Changing the PR or the expected release voids everything recorded for the old source. The result and deps_status show `source=<token>`, which deps_mark needs. " +
        "To block work on a ticket, create its agents with the labels ticket=<id> (and batch=<name> when ticket ids repeat across batches), or in a workspace whose metadata.ticket is <id>.",
      input: z.object({
        batch,
        ticket,
        repo: z.string().describe("Repository the ticket is delivered in."),
        title: z.string().optional(),
        pr: z.string().optional().describe("https://github.com/<owner>/<repo>/pull/<n> or https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>"),
        release: z
          .discriminatedUnion("type", [
            z.object({ type: z.literal("git-tag"), tag: z.string() }),
            z.object({ type: z.literal("npm"), package: z.string(), version: z.string().describe("Exact version") }),
          ])
          .optional()
          .describe("The expected release, recorded as text only; tickets that wait for it show that you have to confirm it."),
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
        "Set how far a ticket got: none, interface, merge or release. Releases and the interface level are always confirmed this way. " +
        "`source` is the source=<token> value from deps_status or deps_register: the mark is refused when the ticket was registered with another source since you read it. " +
        "Setting a level counts as the notification for the dependencies it satisfies; no message is sent for it.",
      input: z.object({ batch, ticket, level: z.enum(["none", "interface", "merge", "release"]), source: z.string().describe("The source=<token> you read for this ticket.") }),
      execute: (input) => operations.mark(input),
    }),
    defineAgentTool({
      name: "deps_status",
      title: "Show who waits for whom",
      description: "List tickets with their level and source token, what each still waits for, what waits for it, the last PR check result and errors. Filter by batch and ticket.",
      input: z.object({ batch: z.string().optional(), ticket: z.string().optional() }),
      execute: (input) => operations.status(input),
    }),
    defineAgentTool({
      name: "deps_check",
      title: "Check upstream sources now",
      description: "Run the PR checks immediately instead of waiting for the next poll, and send any pending merge message.",
      input: z.object({}),
      execute: () => operations.checkNow(),
    }),
  ];
}
