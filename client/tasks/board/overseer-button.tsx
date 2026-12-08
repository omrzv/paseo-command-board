import React, { useEffect, useRef, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { openOverseer } from "../data/checkbacks";
import type { TaskCard } from "../model";
import { RoundButton } from "./board-parts";

/**
 * This fork: the board's Overseer button. A press starts the Overseer (or
 * finds the one there is) and shows its card in the details panel, where its
 * conversation and reply box are. The board learns which card to show through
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

export function OverseerButton(props: { theme: PluginTheme; size?: number; iconSize?: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const press = () => {
    if (busy) return;
    setBusy(true);
    void openOverseer()
      .then(({ agentId, created }) => {
        if (created) toast.show("Starting the Overseer…");
        showOverseer(agentId);
      })
      .catch((error: unknown) => toast.error(`Could not open the Overseer: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setBusy(false));
  };
  return (
    <RoundButton icon="Eye" label="Overseer" tip="Ask the Overseer about anything on the board" theme={props.theme} onPress={press} busy={busy}
      size={props.size} iconSize={props.iconSize} testID="board-overseer-button" />
  );
}
