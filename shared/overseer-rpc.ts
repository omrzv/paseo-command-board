import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: the Overseer, one long-lived agent the person talks to about
 * everything on the board (`server/overseer.ts`). It carries this label, and
 * only an agent with it gets the Overseer's tools.
 */
export const OVERSEER_LABEL = "board.overseer";
/** This fork: the user-facing name; the label above keeps its name, so the agent started before is reused. */
export const OVERSEER_TITLE = "Assistant";

/** The Overseer's agent, if one was started and is not archived as far as the server knows. */
export const overseerStatusRpc = defineRpc({
  name: "overseer.status",
  input: z.object({}),
  output: z.object({ agentId: z.string().nullable() }),
});

/** Starts the Overseer, or finds the one there is; a new one replaces an archived one. */
export const overseerOpenRpc = defineRpc({
  name: "overseer.open",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), created: z.boolean(), error: z.string().nullable() }),
});
