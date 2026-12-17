import type { TaskCard } from "./model";

/**
 * Where a card stands in a few words: the summary model's own words when it
 * wrote some, else what the card's ask and lane say.
 */
export function shortState(card: Pick<TaskCard, "lane" | "status" | "insight" | "ask" | "stoppedManually">): string {
  const written = card.insight?.state?.trim();
  if (card.status === "failed") return "failed";
  if (card.stoppedManually) return "stopped";
  // The model writes at a turn's end, so while a turn runs its words are about the last one.
  if (card.status === "running" || card.lane === "running") return "working";
  // A request waiting now (a permission, a question) outranks the last summary.
  if (card.status === "needs_input" || card.lane === "needs_input") return "needs your answer";
  if (written) return written;
  switch (card.ask?.kind) {
    case "decision": return "needs a decision";
    case "action": return "needs you to act";
    case "review": return "ready for review";
    case "working": return "working";
    case "done": return "done";
    default: break;
  }
  if (card.lane === "review") return "ready for review";
  if (card.lane === "done") return "done";
  if (card.lane === "archived") return "archived";
  return "idle";
}
