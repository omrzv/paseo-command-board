import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import type { LaneModel, LaneId, TaskCard } from "../model";

/**
 * This fork: a card that starts waiting on you (Needs input) opens in the details by itself, so you see it without
 * looking for it. Only cards that arrive while the board is open: the ones waiting when it loads stay put. It never
 * takes the details while you type, and skips the Assistant, whose requests show in its own panel.
 */
export function newlyWaiting(known: ReadonlySet<string>, cards: readonly TaskCard[], skip: (card: TaskCard) => boolean): TaskCard | undefined {
  return cards.find((card) => !known.has(card.id) && !card.subagent && !skip(card));
}

function typing(): boolean {
  if (Platform.OS !== "web" || typeof document === "undefined") return false;
  const active = document.activeElement as HTMLElement | null;
  return !!active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
}

/** `lanes` are the board's unfiltered lanes: a filter that shows a card again does not make it new. */
export function useAutoOpenWaiting(lanes: Partial<Record<LaneId, LaneModel>>, ready: boolean, cardById: (id: string) => TaskCard | undefined, showCard: (card: TaskCard) => void, assistantId: string | null): void {
  const known = useRef<Set<string> | null>(null);
  const latest = useRef({ showCard, assistantId, cardById });
  latest.current = { showCard, assistantId, cardById };
  const lane = lanes.needs_input;
  useEffect(() => {
    if (!lane || !ready) return;
    const ids = new Set(lane.cards.map((card) => card.id));
    if (known.current === null) {
      known.current = ids;
      return;
    }
    const fresh = newlyWaiting(known.current, lane.cards, (card) => card.id === latest.current.assistantId);
    known.current = ids;
    // Only a card the board shows (its filters keep it).
    const shown = fresh ? latest.current.cardById(fresh.id) : undefined;
    if (shown && !typing()) latest.current.showCard(shown);
  }, [lane, ready]);
}
