import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { openWaitingOnLoad } from "./auto-open-flag";
import type { LaneModel, TaskCard } from "../model";

/**
 * This fork: a card that starts waiting on you (Needs input) opens in the details by itself, so you see it without
 * looking for it; on opening the board, the first card already waiting opens. It never takes the details while you
 * type, and skips the Assistant, whose requests show in its own panel.
 */
export function newlyWaiting(known: ReadonlySet<string>, cards: readonly TaskCard[], skip: (card: TaskCard) => boolean): TaskCard | undefined {
  return cards.find((card) => !known.has(card.id) && !card.subagent && !skip(card));
}

/** Typing: a focused box with something in it (an empty focused box, like the Assistant's, is not typing). */
function typing(): boolean {
  if (Platform.OS !== "web" || typeof document === "undefined") return false;
  const active = document.activeElement as (HTMLElement & { value?: string }) | null;
  if (!active) return false;
  if (active.isContentEditable) return (active.textContent ?? "").trim() !== "";
  return (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && (active.value ?? "").trim() !== "";
}

/** `lane` is the board's unfiltered Waiting lane: a filter that shows a card again does not make it new. */
export function useAutoOpenWaiting(lane: LaneModel | undefined, ready: boolean, cardById: (id: string) => TaskCard | undefined, showCard: (card: TaskCard) => void, assistantId: string | null): void {
  const known = useRef<Set<string> | null>(null);
  const latest = useRef({ showCard, assistantId, cardById });
  latest.current = { showCard, assistantId, cardById };
  useEffect(() => {
    if (!lane || !ready) return;
    const ids = new Set(lane.cards.map((card) => card.id));
    // On opening the board, the newest card already waiting opens too.
    const first = known.current === null;
    if (first && !openWaitingOnLoad()) {
      known.current = ids;
      return;
    }
    const fresh = newlyWaiting(known.current ?? new Set(), lane.cards, (card) => card.id === latest.current.assistantId);
    known.current = ids;
    // Only a card the board shows (its filters keep it).
    const shown = fresh ? latest.current.cardById(fresh.id) : undefined;
    if (shown && (first || !typing())) latest.current.showCard(shown);
  }, [lane, ready]);
}
