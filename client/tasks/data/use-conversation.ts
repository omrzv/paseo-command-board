import { useMemo } from "react";
import type { PaseoApi } from "@getpaseo/client";
import type { TaskCard } from "../model";
import { agentConversationFeed, type ConversationFeed } from "./conversation";
import { useSubagentConversationFeed } from "./subagent-conversation";

/**
 * This fork: the conversation feed the details show for a card: an agent's
 * own timeline, or a provider subagent's through the plugin server. The
 * same object for the same card, so the details do not draw again for it.
 */
export function useConversationFeed(api: PaseoApi, card: TaskCard | undefined): ConversationFeed | null {
  const id = card?.id;
  const subagent = Boolean(card?.subagent);
  const parentId = card?.parent?.id;
  const subagentFeed = useSubagentConversationFeed(subagent ? id : undefined, subagent ? parentId : undefined);
  const agentFeed = useMemo(() => (id && !subagent ? agentConversationFeed(api, id) : null), [api, id, subagent]);
  return subagent ? subagentFeed : agentFeed;
}
