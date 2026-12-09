import { useSyncExternalStore } from "react";
import type { TaskCard } from "../model";
import { readDeviceValue, writeDeviceValue } from "../device-value";

/**
 * This fork: To review cards the person took out of view with × (not Done: the card keeps its state). Each is hidden
 * until it has something newer; kept on this device.
 */
const KEY = "bc-review-hidden";
const KEPT = 300;
let hidden: Record<string, number> | null = null;
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version++;
  for (const listener of [...listeners]) listener();
}

/** Starts empty and fills from the device's storage (on a phone it answers later); what was hidden meanwhile stays. */
function read(): Record<string, number> {
  if (hidden) return hidden;
  hidden = {};
  void readDeviceValue(KEY).then((raw) => {
    let saved: Record<string, number> = {};
    try { saved = raw ? (JSON.parse(raw) as Record<string, number>) : {}; } catch { /* unreadable: start over */ }
    if (!saved || typeof saved !== "object" || !Object.keys(saved).length) return;
    hidden = { ...saved, ...hidden };
    changed();
  });
  return hidden;
}

/** The card's latest activity: what makes a hidden card show again. */
export function cardActivity(card: TaskCard): number {
  return Math.max(...[card.timing.updatedAt, card.timing.lastTurnEndedAt, card.timing.lastUserMessageAt].map((time) => (time ? Date.parse(time) || 0 : 0)));
}

export function hideFromReview(card: TaskCard): void {
  const next = { ...read(), [card.id]: cardActivity(card) };
  const ids = Object.keys(next);
  for (const id of ids.slice(0, Math.max(0, ids.length - KEPT))) delete next[id];
  hidden = next;
  writeDeviceValue(KEY, JSON.stringify(next));
  changed();
}

export function isHiddenFromReview(card: TaskCard, map: Record<string, number> = read()): boolean {
  const at = map[card.id];
  return at !== undefined && cardActivity(card) <= at;
}

/** Changes when a card is hidden, for the lanes to filter again. */
export function useReviewHiddenVersion(): number {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => version, () => 0);
}

export function resetReviewHiddenForTests(): void {
  hidden = {};
  version++;
}
