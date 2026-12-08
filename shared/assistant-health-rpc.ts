import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: whether the Assistant can reach the board. Its board_* tools ride on the Paseo tools Paseo injects into
 * agents (Settings → Inject Paseo tools, `daemon.mcp.injectIntoAgents`); with that off it sees none of them.
 */
export const assistantHealthRpc = defineRpc({
  name: "assistant.health",
  input: z.object({}),
  output: z.object({ paseoTools: z.boolean().nullable(), needsRestart: z.boolean() }),
});

/** Archives the Assistant's agent and starts a new one, which opens with the tools Paseo gives agents now. */
export const assistantRestartRpc = defineRpc({
  name: "assistant.restart",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), error: z.string().nullable() }),
});
