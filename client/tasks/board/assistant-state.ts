import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";

/**
 * This fork: whether the Assistant's chat panel is open on a computer, kept
 * across reloads on web as the people rail's state is (`people-rail.tsx`),
 * and the key that opens and closes it: "`" (Backquote), free among the
 * board's keys (J/K/H/L, /, ., E, G, ], the card-menu letters, ⇧S, ⇧A).
 */

const STORAGE_KEY = "bc-assistant-open";
export const ASSISTANT_KEY = "`";

let open: boolean | null = null;
const listeners = new Set<() => void>();

function webStorage(): Storage | null {
  if (Platform.OS !== "web") return null;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readAssistantOpen(): boolean {
  if (open !== null) return open;
  try {
    open = webStorage()?.getItem(STORAGE_KEY) === "1";
  } catch {
    open = false;
  }
  return open;
}

export function setAssistantOpen(next: boolean): void {
  if (readAssistantOpen() === next) return;
  open = next;
  try {
    webStorage()?.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Storage blocked: the session still remembers.
  }
  for (const listener of listeners) listener();
}

export function toggleAssistant(): void {
  setAssistantOpen(!readAssistantOpen());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAssistantOpen(): boolean {
  return useSyncExternalStore(subscribe, readAssistantOpen, () => false);
}

/** This fork's look: the open chat as a docked column instead of the corner, for this session. */
let wide = false;

export function setAssistantWide(next: boolean): void {
  if (wide === next) return;
  wide = next;
  for (const listener of listeners) listener();
}

export function useAssistantWide(): boolean {
  return useSyncExternalStore(subscribe, () => wide, () => false);
}

/** The phone's chat, opened from its bottom bar, for this session. */
let phoneOpen = false;

export function setPhoneAssistantOpen(next: boolean): void {
  if (phoneOpen === next) return;
  phoneOpen = next;
  for (const listener of listeners) listener();
}

export function usePhoneAssistantOpen(): boolean {
  return useSyncExternalStore(subscribe, () => phoneOpen, () => false);
}

/** Tests: forget the remembered state. */
export function resetAssistantOpenForTest(): void {
  phoneOpen = false;
  wide = false;
  open = null;
}

function isTyping(element: Element | null): boolean {
  if (!element) return false;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (element as HTMLElement).isContentEditable === true;
}

/** Whether a key event is the Assistant's key: "`" with no modifier, outside a text field. */
export function isAssistantKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing" | "defaultPrevented">, active: Element | null): boolean {
  if (event.key !== ASSISTANT_KEY || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return false;
  return !isTyping(active);
}

/** "`" toggles the panel while the board is on screen (web only). */
export function useAssistantKey(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || Platform.OS !== "web" || typeof document === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (!isAssistantKey(event, document.activeElement)) return;
      event.preventDefault();
      if (!event.repeat) toggleAssistant();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [enabled]);
}
