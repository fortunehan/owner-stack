import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const waitingRpc = defineRpc({
  name: "owner-dependencies.waiting",
  input: z.object({}),
  output: z.object({
    entries: z.array(
      z.object({
        batch: z.string(),
        ticket: z.string(),
        waiting: z.array(z.object({ on: z.string(), condition: z.string(), level: z.string() })),
      }),
    ),
  }),
});
