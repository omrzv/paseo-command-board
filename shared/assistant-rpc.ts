import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: the Assistant's outbox (`server/assistant-outbox.ts`). The
 * Assistant (the board's Overseer agent, `server/overseer.ts`) can only draft
 * what goes out to people: a Slack message, a calendar event. Each draft waits
 * here until the person acts on it from the board; the agent has no tool that
 * sends or creates anything.
 *
 * `nonce` is the draft's confirmation code. Only these RPCs (the board) see
 * it, never the agent's tool results, and `assistant.outbox.act` needs it.
 */

export const OUTBOX_STATES = ["pending", "sent", "opened", "discarded", "failed"] as const;
export type OutboxState = (typeof OUTBOX_STATES)[number];

/** A file to attach: where it is, its name, and its size (bytes) when drafted. */
function outboxFileSchema() {
  return z.object({ path: z.string(), name: z.string(), size: z.number() });
}
export type OutboxFile = z.output<ReturnType<typeof outboxFileSchema>>;

export const outboxSlackSchema = z.object({
  /** The conversation id the message goes to. */
  channel: z.string(),
  /** Where, as the person reads it: "DM with Dana Cohen", "#eng". */
  label: z.string(),
  text: z.string(),
  threadTs: z.string().nullable(),
  /** Files on the person's computer, uploaded with the message only when they press Send. */
  files: z.array(outboxFileSchema()).default([]),
});

export const outboxEventSchema = z.object({
  title: z.string(),
  /** ISO times. */
  start: z.string(),
  end: z.string(),
  description: z.string(),
  location: z.string(),
  /** Google Calendar's prefilled "create event" page. */
  url: z.string(),
});

export const outboxDraftSchema = z.object({
  id: z.string(),
  nonce: z.string(),
  /** The agent that drafted it. */
  agentId: z.string(),
  kind: z.enum(["slack", "event"]),
  state: z.enum(OUTBOX_STATES),
  /** Epoch ms. */
  createdAt: z.number(),
  slack: outboxSlackSchema.nullable().default(null),
  event: outboxEventSchema.nullable().default(null),
  /** When it was sent, opened or dropped, the error, and the sent message's link. */
  doneAt: z.number().nullable().default(null),
  error: z.string().nullable().default(null),
  permalink: z.string().nullable().default(null),
});
export type OutboxDraft = z.output<typeof outboxDraftSchema>;

/** Pending drafts and the ones settled in the last day, newest first. */
export const assistantOutboxRpc = defineRpc({
  name: "assistant.outbox",
  input: z.object({}),
  output: z.object({ drafts: z.array(outboxDraftSchema) }),
});

/**
 * The person's own decision on a draft: send it (a Slack message, with their
 * edited text when they changed it), note that they opened the event's page,
 * or drop it.
 */
export const assistantOutboxActRpc = defineRpc({
  name: "assistant.outbox.act",
  input: z.object({
    id: z.string().min(1).max(100),
    nonce: z.string().min(1).max(100),
    action: z.enum(["send", "opened", "discard"]),
    text: z.string().max(40_000).optional(),
  }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable(), draft: outboxDraftSchema.nullable() }),
});
