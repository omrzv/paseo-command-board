import type { PluginServerContext } from "@getpaseo/plugin/server";
import { tasksSubagentConversationRpc } from "../shared/conversation-rpc";
import { connectHostDaemon } from "./tasks/provider-subagents";

/**
 * This fork: a provider subagent's conversation, page by page, for the
 * details panel (`client/tasks/data/subagent-conversation.ts`).
 */

const TIMEOUT_MS = 10_000;

type Cursor = { epoch: string; seq: number };

/** The part of the daemon's subagent timeline call this reads; an older daemon lacks it. */
interface SubagentTimelineDaemon {
  fetchProviderSubagentTimeline?(
    parentAgentId: string,
    subagentId: string,
    options: { direction: "tail" | "before"; limit: number; cursor?: Cursor },
  ): Promise<{
    epoch?: string;
    rows: Array<{ item: Record<string, unknown>; timestamp?: string; seq: number; seqStart?: number; seqEnd?: number }>;
    startCursor?: Cursor | null;
    endCursor?: Cursor | null;
    hasOlder?: boolean;
    error?: string | null;
  }>;
  close(): Promise<void>;
}

type Input = { parentAgentId: string; subagentId: string; direction: "tail" | "before"; cursor?: Cursor; limit: number };
type Output = {
  epoch: string;
  rows: Array<{ item: Record<string, unknown>; timestamp?: string; seqStart: number; seqEnd: number }>;
  startCursor: Cursor | null;
  endCursor: Cursor | null;
  hasOlder: boolean;
  error: string | null;
};

function failed(error: string): Output {
  return { epoch: "", rows: [], startCursor: null, endCursor: null, hasOlder: false, error };
}

export async function readSubagentConversation(connect: () => Promise<SubagentTimelineDaemon | null>, input: Input): Promise<Output> {
  const daemon = await connect();
  if (!daemon) return failed("Could not reach the Paseo daemon.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fetchTimeline = daemon.fetchProviderSubagentTimeline?.bind(daemon);
    if (!fetchTimeline) return failed("This Paseo cannot read subagent timelines.");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The Paseo daemon did not answer.")), TIMEOUT_MS);
    });
    const page = await Promise.race([
      fetchTimeline(input.parentAgentId, input.subagentId, { direction: input.direction, limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}) }),
      timeout,
    ]);
    if (page.error) return failed(page.error);
    return {
      epoch: page.epoch ?? page.startCursor?.epoch ?? page.endCursor?.epoch ?? "",
      rows: page.rows.map((row) => ({
        item: row.item,
        ...(row.timestamp ? { timestamp: row.timestamp } : {}),
        seqStart: row.seqStart ?? row.seq,
        seqEnd: row.seqEnd ?? row.seq,
      })),
      startCursor: page.startCursor ?? null,
      endCursor: page.endCursor ?? null,
      hasOlder: page.hasOlder === true,
      error: null,
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    await daemon.close().catch(() => {});
  }
}

export function registerSubagentConversationServer(server: PluginServerContext): void {
  server.handle(tasksSubagentConversationRpc, (input) => readSubagentConversation(() => connectHostDaemon() as Promise<SubagentTimelineDaemon | null>, input));
}
