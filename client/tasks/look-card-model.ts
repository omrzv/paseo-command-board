import { settledAt, turnRunning, type TaskCard } from "./model";
import { shortState } from "./short-state";

/**
 * This fork's look: how strongly a card is drawn, and its few words. Kept
 * apart from the drawing (no React Native here), so node tests can use it.
 */

/** `solid`: it waits for an answer. `wash`: finished, for the person to look at. `line`: nothing needed. */
export type CardStrength = "solid" | "wash" | "line";

/** The ask has one question with options, so a press on the card answers it. */
export function answerableDecision(card: Pick<TaskCard, "lane" | "ask">, dismissed: boolean): boolean {
  return card.lane === "review" && !dismissed && card.ask?.kind === "decision";
}

export function cardStrength(card: Pick<TaskCard, "lane" | "ask">, dismissed = false): CardStrength {
  if (card.lane === "needs_input" || answerableDecision(card, dismissed)) return "solid";
  return card.lane === "review" ? "wash" : "line";
}

const capital = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export interface StateWords {
  text: string;
  /** Set apart after `text`: the command a request wants to run. */
  strong?: string;
}

/** Where the card stands, in one line. */
export function stateWords(card: TaskCard, options: { dismissed?: boolean; todo?: { completed: number; total: number; source?: string } | null } = {}): StateWords {
  const permission = card.permission;
  if (card.lane === "needs_input" && permission) {
    const more = permission.remaining > 0 ? ` (+${permission.remaining})` : "";
    const what = oneLine(permission.summary || permission.title);
    if (permission.kind === "question") return { text: `${what}${more}` };
    if (permission.kind === "plan") return { text: `Plan ready${permission.summary ? `: ${oneLine(permission.summary)}` : ""}${more}` };
    if (permission.kind === "tool") return { text: "Wants to run", strong: `${what}${more}` };
    return { text: `${oneLine(permission.title)}${more}` };
  }
  if (card.status === "failed") return { text: card.error ? oneLine(card.error) : "Failed" };
  const ask = options.dismissed ? null : card.ask;
  if (card.lane === "review" && ask && (ask.kind === "decision" || (ask.kind === "action" && !card.insight?.state?.trim()))) return { text: oneLine(ask.ask) };
  const working = card.children.filter((child) => child.status === "running" || child.status === "needs_input").length;
  if (card.waitingOnSubtasks && working > 0) return { text: `Waiting on ${working} agent${working === 1 ? "" : "s"}` };
  if (card.lane === "running" && options.todo && options.todo.total > 0 && options.todo.source !== "plan") return { text: `${options.todo.completed} of ${options.todo.total} steps done` };
  return { text: capital(shortState(card)) };
}

/** The first sentence of a summary (older ones hold two). A dot inside a name such as INDEX.md does not end it. */
export function firstSentence(text: string): string {
  const line = oneLine(text);
  return /^.*?[.!?](?=\s+\S)/.exec(line)?.[0] ?? line;
}

/** A card to review: what the agent did, and what it asks of the person when it asks something. Whole sentences. */
export function reviewSentence(card: TaskCard, dismissed = false): { summary: string; ask: string } {
  const asked = !dismissed && card.ask && card.ask.kind !== "done" && card.ask.kind !== "working" ? oneLine(card.ask.ask) : "";
  const summary = card.status === "failed" ? (card.error ? oneLine(card.error) : "Failed") : card.insight?.summary ? firstSentence(card.insight.summary) : "";
  if (!summary && !asked) return { summary: capital(shortState(card)), ask: "" };
  return { summary: summary === asked ? "" : summary, ask: asked };
}

/** "5m", "2h", "3d": how long it waits, runs, or has been finished; empty when not known. */
export function cardAge(card: Pick<TaskCard, "lane" | "timing" | "waitingOnSubtasks" | "permission">, now: number): string {
  const { timing } = card;
  const iso = card.lane === "needs_input" ? timing.attentionAt ?? timing.turnStartedAt ?? timing.updatedAt ?? timing.lastUserMessageAt : turnRunning(card as TaskCard) ? timing.turnStartedAt : settledAt(timing);
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
