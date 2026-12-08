import { useCallback, useEffect, useState } from "react";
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

  return { drafts, refresh, act };
}

/** What the panel lists: every pending or failed draft, then the three latest sent or opened ones. */
export function shownDrafts(drafts: readonly OutboxDraft[]): OutboxDraft[] {
  const open = drafts.filter((draft) => draft.state === "pending" || draft.state === "failed");
  const settled = drafts.filter((draft) => draft.state === "sent" || draft.state === "opened").slice(0, 3);
  return [...open, ...settled];
}

export function pendingCount(drafts: readonly OutboxDraft[]): number {
  return drafts.filter((draft) => draft.state === "pending" || draft.state === "failed").length;
}
