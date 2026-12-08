import { useSyncExternalStore } from "react";

/**
 * This fork: asks the person waved away (× on the ask, or Done on its card). Hidden here at once, by the ask's time,
 * and on the server (`asks.dismiss`) so every board and the next load agree; a newer ask from the agent shows again.
 */
const hidden = new Map<string, number>();
const listeners = new Set<() => void>();
let remote: ((agentId: string) => Promise<unknown>) | null = null;
let markDone: ((agentId: string) => void) | null = null;
const notify = () => { for (const listener of [...listeners]) listener(); };

export function setAskDismisser(next: ((agentId: string) => Promise<unknown>) | null): void {
  remote = next;
}

/** The board's Done for an agent, set while a board is open: the ask's × settles the whole card (you answered in its chat). */
export function setAskDone(next: ((agentId: string) => void) | null): void {
  markDone = next;
}

/** × on an ask: it is handled, so the card is Done as well. */
export function closeAsk(agentId: string, at: number): void {
  dismissAsk(agentId, at);
  markDone?.(agentId);
}

export function dismissAsk(agentId: string, at: number): void {
  hidden.set(agentId, Math.max(at, hidden.get(agentId) ?? 0));
  notify();
  void remote?.(agentId)?.catch((error: unknown) => console.error("Could not dismiss the ask", error));
}

export function isAskDismissed(agentId: string, at: number): boolean {
  const until = hidden.get(agentId);
  return until !== undefined && at <= until;
}

export function useAskDismissed(agentId: string, at: number): boolean {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => isAskDismissed(agentId, at),
    () => false,
  );
}

export function resetAskDismissalsForTests(): void {
  hidden.clear();
  remote = null;
  markDone = null;
  notify();
}
