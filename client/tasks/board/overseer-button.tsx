import { useEffect, useRef, useState } from "react";
import type { TaskCard } from "../model";

/**
 * This fork: showing the Assistant's (the Overseer agent's) card in the
 * details panel, only when asked (the Assistant panel's eye button, Catch up).
 * The Assistant's own panel (`assistant-panel.tsx`) replaced the toolbar's
 * Overseer button. The board learns which card to show through
 * `onOverseerShown`, as the to-dos' and team's events do.
 */

const listeners = new Set<(agentId: string) => void>();

export function onOverseerShown(listener: (agentId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function showOverseer(agentId: string): void {
  for (const listener of listeners) listener(agentId);
}

/** A new Overseer's card reaches the board a moment after it starts: wait this long for it. */
export const OVERSEER_CARD_WAIT_MS = 60_000;

/**
 * Selects the Overseer's card once the board has it. `showCard` is the
 * board's own card press, so the panel opens as for a click.
 */
export function useOverseerSelect(cardById: (id: string) => TaskCard | undefined, showCard: (card: TaskCard) => void): void {
  const [wanted, setWanted] = useState<{ id: string; until: number } | null>(null);
  const latest = useRef({ cardById, showCard });
  latest.current = { cardById, showCard };
  useEffect(() => onOverseerShown((id) => setWanted({ id, until: Date.now() + OVERSEER_CARD_WAIT_MS })), []);
  const card = wanted ? cardById(wanted.id) : undefined;
  useEffect(() => {
    if (!wanted) return;
    if (card) {
      setWanted(null);
      latest.current.showCard(card);
      return;
    }
    // Not on the board yet: look again shortly, until the wait runs out.
    const timer = setTimeout(() => setWanted((was) => (was && Date.now() < was.until ? { ...was } : null)), 1_000);
    return () => clearTimeout(timer);
  }, [wanted, card]);
}
