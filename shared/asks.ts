import { z } from "zod";

/**
 * What an agent needs from the person when it stops: stated by the agent
 * itself with the `board_needs_you` tool, or read from its last reply by the
 * insight model when it did not say. The board shows it as a card the person
 * answers in place (an option, or their own words), and orders the To review
 * lane by it: decisions and actions first, finished work ("done") last, as news.
 */
/** This fork: "working": nothing needed yet, the agent waits on work it started (subagents, background commands) and goes on by itself. */
export const ASK_KINDS = ["decision", "action", "review", "done", "working"] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export const askOptionSchema = z.object({
  label: z.string().trim().min(1).max(80),
  /** What choosing it leads to, in a few words. */
  consequence: z.string().trim().max(200).optional(),
});

export const askDecisionSchema = z.object({
  question: z.string().trim().min(1).max(240),
  options: z.array(askOptionSchema).min(2).max(5),
  /** The option the agent recommends, by index. */
  recommend: z.number().int().min(0).max(4).nullable().optional(),
});
export type AskDecision = z.output<typeof askDecisionSchema>;

export const askLinkSchema = z.object({
  label: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(600),
});

export const askSchema = z.object({
  agentId: z.string(),
  kind: z.enum(ASK_KINDS),
  /** One line: what the person has to do or decide. */
  ask: z.string().trim().min(1).max(200),
  /** Only what they need to decide. */
  context: z.string().trim().max(600).nullable().optional(),
  decisions: z.array(askDecisionSchema).max(3).default([]),
  links: z.array(askLinkSchema).max(4).default([]),
  /** The agent said it, or the insight model read it from the reply. */
  source: z.enum(["agent", "model"]),
  /** Epoch ms. */
  at: z.number(),
});
export type Ask = z.output<typeof askSchema>;

/** A picked option per decision (index), or the person's own words for it. */
export type AskPick = { option: number | null; words: string };

/**
 * The message an answer sends: each decision's question with the choice, so
 * the agent reads which question each answer belongs to. A single decision the
 * model inferred sends the plain choice, as the person would type it.
 */
export function askAnswerText(ask: Pick<Ask, "decisions" | "source">, picks: readonly AskPick[], note = ""): string {
  const answers = ask.decisions.map((decision, index) => {
    const pick = picks[index];
    if (!pick) return null;
    const words = pick.words.trim();
    const label = pick.option !== null ? decision.options[pick.option]?.label : undefined;
    const choice = label && words ? `${label}: ${words}` : label ?? words;
    return choice ? { question: decision.question, choice } : null;
  }).filter((answer): answer is { question: string; choice: string } => answer !== null);
  const extra = note.trim();
  if (answers.length === 0) return extra;
  const body = ask.decisions.length === 1 && ask.source === "model"
    ? answers[0]!.choice
    : answers.map((answer) => `${answer.question}\n→ ${answer.choice}`).join("\n\n");
  return extra ? `${body}\n\n${extra}` : body;
}

/** Every decision has an option or words. */
export function askComplete(ask: Pick<Ask, "decisions">, picks: readonly AskPick[]): boolean {
  return ask.decisions.every((_, index) => {
    const pick = picks[index];
    return pick !== undefined && (pick.option !== null || pick.words.trim().length > 0);
  });
}

/** The To review lane's order by what an ask needs: lower first. */
export const ASK_RANK: Record<AskKind, number> = { decision: 0, action: 1, review: 2, done: 4, working: 5 };
