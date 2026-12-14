import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: each agent's fixed board name, the card's title, beside the
 * agent's own (AI-written, changing) title, which the card shows under it.
 * `by` says who chose it: the person, or the summary model once.
 */
export const agentNameSchema = z.object({ name: z.string().min(1).max(60), by: z.enum(["you", "auto"]), at: z.number() });
export type AgentName = z.output<typeof agentNameSchema>;

export const agentNamesListRpc = defineRpc({
  name: "names.list",
  input: z.object({}),
  output: z.object({ names: z.record(z.string(), agentNameSchema) }),
});

export const agentNamesSetRpc = defineRpc({
  name: "names.set",
  /** null clears the name: the card shows the agent's title again. */
  input: z.object({ agentId: z.string().min(1), name: z.string().max(200).nullable() }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

/** A name as the board keeps it: one line, no quotes or end punctuation, at most 60 characters. */
export function cleanAgentName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").replace(/^["'`*\s]+|["'`*.\s:;,!]+$/gu, "").trim().slice(0, 60).trim();
  return name ? name : null;
}
