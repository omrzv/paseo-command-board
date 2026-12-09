import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { readDeviceValue, writeDeviceValue } from "../device-value";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { assistantOutboxActRpc, assistantOutboxRpc, type OutboxDraft } from "../../../shared/assistant-rpc";

/**
 * This fork: the Assistant's outbox on the board (`server/assistant-outbox.ts`):
 * its drafts, read every `every` ms while `active`, and the person's decision
 * on one (send, opened, discard), which carries the draft's nonce. The plugin
 * server is reached through the client `chunk/entry.ts` hands over
 * (`startAssistantOutbox`), as the check-backs' is.
 */

let client: Pick<PluginClientContext, "rpc"> | null = null;

/** Sent or opened drafts the person cleared with ×, kept on this device. */
const CLEARED_KEY = "bc-outbox-cleared";
const CLEARED_KEPT = 200;
let cleared: string[] | null = null;

const clearedListeners = new Set<() => void>();
let clearedVersion = 0;

function clearedChanged(): void {
  clearedVersion++;
  for (const listener of [...clearedListeners]) listener();
}

/** Starts empty and fills from the device's storage (on a phone it answers later). */
function readCleared(): string[] {
  if (cleared) return cleared;
  cleared = [];
  void readDeviceValue(CLEARED_KEY).then((raw) => {
    let saved: unknown = [];
    try { saved = raw ? JSON.parse(raw) : []; } catch { /* unreadable: start over */ }
    if (!Array.isArray(saved) || !saved.length) return;
    cleared = [...new Set([...(saved as string[]), ...(cleared ?? [])])].slice(-CLEARED_KEPT);
    clearedChanged();
  });
  return cleared;
}

export function clearDraft(id: string): void {
  const next = [...readCleared().filter((entry) => entry !== id), id].slice(-CLEARED_KEPT);
  cleared = next;
  writeDeviceValue(CLEARED_KEY, JSON.stringify(next));
  clearedChanged();
}

function useClearedVersion(): number {
  return useSyncExternalStore((listener) => { clearedListeners.add(listener); return () => { clearedListeners.delete(listener); }; }, () => clearedVersion, () => 0);
}

export function resetClearedDraftsForTests(): void {
  cleared = [];
}

/** Points the outbox at this host's plugin server; returns the cleanup. */
export function startAssistantOutbox(next: Pick<PluginClientContext, "rpc">): () => void {
  client = next;
  return () => {
    if (client === next) client = null;
  };
}

export async function readOutbox(): Promise<OutboxDraft[] | null> {
  if (!client) return null;
  return (await client.rpc(assistantOutboxRpc, {})).drafts;
}

export function useOutbox(active: boolean, every: number) {
  const [drafts, setDrafts] = useState<readonly OutboxDraft[]>([]);

  const refresh = useCallback(async () => {
    try {
      const next = await readOutbox();
      if (next) setDrafts(next);
    } catch {
      // Kept as last read; the next read tries again.
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = setInterval(() => void refresh(), every);
    return () => clearInterval(timer);
  }, [active, every, refresh]);

  const act = useCallback(async (draft: OutboxDraft, action: "send" | "opened" | "discard", text?: string) => {
    if (!client) throw new Error("The board is not connected to its plugin server.");
    const result = await client.rpc(assistantOutboxActRpc, { id: draft.id, nonce: draft.nonce, action, ...(text !== undefined ? { text } : {}) });
    const next = result.draft;
    if (next) setDrafts((was) => was.map((entry) => (entry.id === next.id ? next : entry)));
    if (!result.ok) throw new Error(result.error ?? "It did not go through.");
    return next;
  }, []);

  useClearedVersion();
  const clear = useCallback((draft: OutboxDraft) => clearDraft(draft.id), []);

  return { drafts, refresh, act, clear };
}

/** What the panel lists: every pending or failed draft, then the three latest sent or opened ones not cleared with ×. */
export function shownDrafts(drafts: readonly OutboxDraft[], hidden: readonly string[] = readCleared()): OutboxDraft[] {
  const open = drafts.filter((draft) => draft.state === "pending" || draft.state === "failed");
  const settled = drafts.filter((draft) => (draft.state === "sent" || draft.state === "opened") && !hidden.includes(draft.id)).slice(0, 3);
  return [...open, ...settled];
}

export function pendingCount(drafts: readonly OutboxDraft[]): number {
  return drafts.filter((draft) => draft.state === "pending" || draft.state === "failed").length;
}
