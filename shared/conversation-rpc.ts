import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const cursorSchema = z.object({ epoch: z.string(), seq: z.number() });

/**
 * This fork: a provider subagent's conversation for the details panel, with
 * whole timeline items and cursors so earlier pages can be read (upstream's
 * `tasks.subagent-timeline` keeps only each row's type and text). `PaseoApi`
 * cannot read a subagent's timeline, so the plugin server reads it off the
 * daemon (`agent.provider_subagents.timeline.get`); `error` says why it could not.
 */
export const tasksSubagentConversationRpc = defineRpc({
  name: "tasks.subagent-conversation",
  input: z.object({
    parentAgentId: z.string().min(1),
    subagentId: z.string().min(1),
    direction: z.enum(["tail", "before"]),
    cursor: cursorSchema.optional(),
    limit: z.number().int().positive().max(100),
  }),
  output: z.object({
    epoch: z.string(),
    rows: z.array(z.object({
      /** The daemon's `AgentTimelineItem`, passed through as it is. */
      item: z.record(z.string(), z.unknown()),
      timestamp: z.string().optional(),
      seqStart: z.number(),
      seqEnd: z.number(),
    })),
    startCursor: cursorSchema.nullable(),
    endCursor: cursorSchema.nullable(),
    hasOlder: z.boolean(),
    error: z.string().nullable(),
  }),
});
