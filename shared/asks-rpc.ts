import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** This fork: the person waves an ask away (×, or Done on its card): it stays hidden until the agent asks again. */
export const asksDismissRpc = defineRpc({
  name: "asks.dismiss",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.boolean() }),
});
