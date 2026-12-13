import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const waitingRpc = defineRpc({
  name: "owner-dependencies.waiting",
  input: z.object({}),
  output: z.object({ byTicket: z.record(z.string(), z.string()) }),
});
