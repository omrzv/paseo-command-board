import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Slack channel → agent links (`server/channel-links.ts`): new messages in a
 * linked channel go to the agent (or standing specialist) on their own; its
 * replies are drafts the person sends from the board. Links are made only by
 * the person, on the board.
 */

export const channelLinkTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent"), agentId: z.string().min(1).max(200), title: z.string().max(200) }),
  z.object({ kind: z.literal("specialist"), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/), title: z.string().max(200) }),
]);
export type ChannelLinkTarget = z.output<typeof channelLinkTargetSchema>;

export const channelLinkSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  channelName: z.string(),
  target: channelLinkTargetSchema,
  /** What the agent should do with the channel's messages (the person's words). */
  note: z.string().max(2_000).default(""),
  /** Also forward thread replies (not only new top-level messages). */
  threads: z.boolean().default(true),
  enabled: z.boolean().default(true),
  createdAt: z.number(),
  /** Slack ts of the newest message read. */
  cursor: z.string().nullable().default(null),
  forwarded: z.number().default(0),
  lastForwardedAt: z.number().nullable().default(null),
  /** Messages read but not delivered yet (the agent was mid-turn). */
  pending: z.number().default(0),
  error: z.string().nullable().default(null),
});
export type ChannelLink = z.output<typeof channelLinkSchema>;

export const slackChannelSchema = z.object({ id: z.string(), name: z.string(), private: z.boolean() });
export type SlackChannel = z.output<typeof slackChannelSchema>;

export const channelLinksListRpc = defineRpc({
  name: "channel-links.list",
  input: z.object({}),
  output: z.object({ links: z.array(channelLinkSchema) }),
});

/** The channels the person is in, for the picker. */
export const slackChannelsRpc = defineRpc({
  name: "channel-links.channels",
  input: z.object({ query: z.string().max(80).default("") }),
  output: z.object({ channels: z.array(slackChannelSchema), error: z.string().nullable() }),
});

export const channelLinksAddRpc = defineRpc({
  name: "channel-links.add",
  input: z.object({ channelId: z.string().min(1).max(40), channelName: z.string().max(200), target: channelLinkTargetSchema, note: z.string().max(2_000).default(""), threads: z.boolean().default(true) }),
  output: z.object({ ok: z.boolean(), link: channelLinkSchema.nullable(), error: z.string().nullable() }),
});

export const channelLinksChangeRpc = defineRpc({
  name: "channel-links.change",
  input: z.object({ id: z.string().max(40), action: z.enum(["pause", "resume", "remove"]) }),
  output: z.object({ ok: z.boolean() }),
});
