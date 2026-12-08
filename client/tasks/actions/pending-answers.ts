import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * Answers to agents' asks wait a few seconds before they go, so a wrong press
 * can be taken back. The wait lives here, not in the card that started it: the
 * answer still goes when the person moves to another card or closes the panel.
 */
export const ANSWER_DELAY_MS = 6_000;

type Pending = { agentId: string; text: string; due: number; timer: ReturnType<typeof setTimeout> };

const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
const errors = new Map<string, string>();

function emit() {
  for (const listener of listeners) listener();
}

/** Sends `text` to the agent after the delay, unless undone; a second answer replaces the first. */
export function queueAnswer(agentId: string, text: string, send: (agentId: string, text: string) => Promise<void>, delay = ANSWER_DELAY_MS): void {
  const was = pending.get(agentId);
  if (was) clearTimeout(was.timer);
  errors.delete(agentId);
  const timer = setTimeout(() => {
    pending.delete(agentId);
    emit();
    void send(agentId, text).catch((error: unknown) => {
      errors.set(agentId, error instanceof Error ? error.message : String(error));
      emit();
    });
  }, delay);
  pending.set(agentId, { agentId, text, due: Date.now() + delay, timer });
  emit();
}

export function undoAnswer(agentId: string): void {
  const was = pending.get(agentId);
  if (!was) return;
  clearTimeout(was.timer);
  pending.delete(agentId);
  emit();
}

/** Sends a waiting answer now (Send now). */
export function flushAnswer(agentId: string, send: (agentId: string, text: string) => Promise<void>): void {
  const was = pending.get(agentId);
  if (!was) return;
  undoAnswer(agentId);
  queueAnswer(agentId, was.text, send, 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The answer waiting to go to this agent, and the error of the last one that failed. */
export function usePendingAnswer(agentId: string): { pending: { text: string; due: number } | null; error: string | null } {
  const text = useSyncExternalStore(subscribe, () => pending.get(agentId)?.text ?? null, () => null);
  const due = useSyncExternalStore(subscribe, () => pending.get(agentId)?.due ?? 0, () => 0);
  const error = useSyncExternalStore(subscribe, () => errors.get(agentId) ?? null, () => null);
  return { pending: text === null ? null : { text, due }, error };
}

/** Tests: nothing waits. */
export function resetPendingAnswersForTests(): void {
  for (const was of pending.values()) clearTimeout(was.timer);
  pending.clear();
  errors.clear();
  emit();
}

/** How the board sends a message to an agent (`paseo.agents.ref(id).send`); null where it cannot. */
export const AgentSendContext = createContext<((agentId: string, text: string) => Promise<void>) | null>(null);

export function useAgentSend(): ((agentId: string, text: string) => Promise<void>) | null {
  return useContext(AgentSendContext);
}
