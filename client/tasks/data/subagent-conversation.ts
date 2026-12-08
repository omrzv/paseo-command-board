import { useMemo } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { z } from "zod";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { tasksSubagentConversationRpc } from "../../../shared/conversation-rpc";
import { createConversationFeed, keptConversationFeed, type ConversationFeed, type ConversationSource } from "./conversation";

/**
 * This fork: a provider subagent's conversation. It has no live events a
 * plugin can observe, so the plugin server reads its pages
 * (`tasks.subagent-conversation`) and the feed reads the tail again on a
 * timer while the subagent runs (`SUBAGENT_POLL_MS`).
 */

type Input = z.input<typeof tasksSubagentConversationRpc.input>;
type Output = z.output<typeof tasksSubagentConversationRpc.output>;
type Load = (input: Input) => Promise<Output>;

/** How often a running subagent's tail is read again while its conversation shows. */
export const SUBAGENT_POLL_MS = 5_000;

/** The RPC caller the feeds use: the latest one a details panel handed over. */
let load: Load | null = null;

const owner = {};

export function subagentConversationSource(parentAgentId: string, subagentId: string, read: () => Load | null): ConversationSource {
  return {
    page(request) {
      const call = read();
      if (!call) return Promise.reject(new Error("No subagent timeline reader."));
      return call({ parentAgentId, subagentId, direction: request.direction, limit: request.limit, ...(request.cursor ? { cursor: request.cursor } : {}) }).then((page) => ({
        epoch: page.epoch,
        entries: page.rows.map((row) => ({ item: row.item as unknown as AgentTimelineItem, timestamp: row.timestamp, seqStart: row.seqStart, seqEnd: row.seqEnd })),
        startCursor: page.startCursor,
        endCursor: page.endCursor,
        hasOlder: page.hasOlder,
        error: page.error,
      }));
    },
  };
}

/** The conversation feed of a provider subagent; null without one. */
export function useSubagentConversationFeed(subagentId: string | undefined, parentAgentId: string | undefined): ConversationFeed | null {
  const call = useRpc(tasksSubagentConversationRpc);
  load = call;
  return useMemo(() => (subagentId && parentAgentId
    ? keptConversationFeed(owner, `${parentAgentId}/${subagentId}`, () => createConversationFeed(subagentConversationSource(parentAgentId, subagentId, () => load)))
    : null), [subagentId, parentAgentId]);
}
