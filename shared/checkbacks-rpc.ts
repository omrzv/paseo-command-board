import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: check-backs. A "message" check-back sends the agent a message at
 * its time (once the agent is not running); a "remind" one takes the card out
 * of To review now and brings it back at its time (`server/checkbacks.ts`).
 * The person schedules them from the details panel; an agent schedules its own
 * with the `board_check_back_later` tool, the Overseer anyone's.
 */
export const CHECKBACK_KINDS = ["message", "remind"] as const;
export type CheckbackKind = (typeof CHECKBACK_KINDS)[number];

export const DEFAULT_CHECKBACK_MESSAGE = "Checking in: where does this stand, and do you need anything from me?";

/** The furthest ahead a check-back may be set. */
export const CHECKBACK_MAX_AHEAD_MS = 30 * 24 * 60 * 60_000;
export const CHECKBACK_MESSAGE_MAX = 4_000;

export const checkbackSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  kind: z.enum(CHECKBACK_KINDS),
  /** The text sent to the agent; empty for a reminder. */
  message: z.string(),
  /** ISO time it is due. */
  dueAt: z.string(),
  createdAt: z.string(),
  /** Who set it: the person on the board, the agent for itself, or the Overseer. */
  by: z.enum(["person", "agent", "overseer"]),
  status: z.enum(["pending", "sent", "dropped", "cancelled"]),
  /** When it was sent, dropped or cancelled. */
  settledAt: z.string().nullable().default(null),
  /** Why it was dropped (the agent was archived, ...). */
  note: z.string().nullable().default(null),
  /** Sends that failed so far. */
  attempts: z.number().int().min(0).default(0),
});
export type Checkback = z.output<typeof checkbackSchema>;

/** The pending check-backs, soonest first; of these agents only when `agentIds` is given. */
export const checkbacksListRpc = defineRpc({
  name: "checkbacks.list",
  input: z.object({ agentIds: z.array(z.string().min(1)).max(500).optional() }),
  output: z.object({ checkbacks: z.array(checkbackSchema) }),
});

export const checkbacksAddRpc = defineRpc({
  name: "checkbacks.add",
  input: z.object({
    agentId: z.string().min(1).max(256),
    kind: z.enum(CHECKBACK_KINDS),
    dueAt: z.string().min(1).max(64),
    message: z.string().max(CHECKBACK_MESSAGE_MAX).optional(),
  }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable(), checkback: checkbackSchema.nullable() }),
});

export const checkbacksCancelRpc = defineRpc({
  name: "checkbacks.cancel",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});
