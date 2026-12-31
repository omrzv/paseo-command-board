import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { newLook } from "./look";
import { readDevicePreference, writeDevicePreference } from "../web";

/**
 * This fork: how much a board card shows, kept on this device. `detailed` is
 * the full card; `short` is the card's name and a few words on where it
 * stands, so a lane fits many more.
 */
export type CardView = "detailed" | "short";

const KEY = "control-room.cardView";
const listeners = new Set<() => void>();
let view: CardView | null = null;

function read(): CardView {
  if (view) return view;
  try {
    const kept = Platform.OS === "web" ? readDevicePreference(KEY) : null;
    view = (kept ?? (newLook() ? "short" : "detailed")) === "short" ? "short" : "detailed";
  } catch {
    view = "detailed";
  }
  return view;
}

export function setCardView(next: CardView): void {
  view = next;
  try {
    if (Platform.OS === "web") writeDevicePreference(KEY, next);
  } catch {
    // Kept for this session.
  }
  for (const listener of listeners) listener();
}

export function toggleCardView(): void {
  setCardView(read() === "short" ? "detailed" : "short");
}

export function useCardView(): CardView {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    () => "detailed",
  );
}

/** For tests. */
export function resetCardViewForTest(next: CardView | null = null): void {
  view = next;
}

export { shortState } from "./short-state";
