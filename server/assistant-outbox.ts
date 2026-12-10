import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { assistantOutboxActRpc, assistantOutboxRpc, outboxDraftSchema, type OutboxDraft } from "../shared/assistant-rpc";
import { pluginDataDir } from "./plugin-data";
import type { AssistantSlack } from "./assistant-slack";

/**
 * This fork: the Assistant's outbox. What the Assistant wants to send to
 * people (Slack) or put on the calendar waits here as a draft. Only the
 * board's `assistant.outbox.act` RPC, with the draft's nonce, sends it: the
 * person pressed Send. The agent's tools add drafts and read their states,
 * and never see a nonce, so the agent alone cannot release anything.
 */

const SHOWN_MS = 24 * 60 * 60_000;
const KEPT_MS = 7 * 24 * 60 * 60_000;
const KEPT = 200;

export function outboxPath(): string {
  return join(pluginDataDir(), "assistant-outbox.json");
}

type SlackDraft = NonNullable<OutboxDraft["slack"]>;
type NewDraft = Pick<OutboxDraft, "agentId"> & ({ kind: "slack"; slack: Omit<SlackDraft, "files"> & Partial<Pick<SlackDraft, "files">> } | { kind: "event"; event: NonNullable<OutboxDraft["event"]> });

/** A draft as the agent sees it: everything but the nonce. */
export type AgentDraft = Omit<OutboxDraft, "nonce">;

export function forAgent(draft: OutboxDraft): AgentDraft {
  const { nonce: _nonce, ...rest } = draft;
  return rest;
}

export function createOutbox(options: { path?: string; now?: () => number; slack?: Pick<AssistantSlack, "post"> } = {}) {
  const path = options.path ?? outboxPath();
  const now = options.now ?? Date.now;
  let drafts: OutboxDraft[] | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const busy = new Set<string>();

  const load = async (): Promise<OutboxDraft[]> => {
    if (drafts) return drafts;
    try {
      const parsed = z.object({ drafts: z.array(outboxDraftSchema) }).safeParse(JSON.parse(await readFile(path, "utf8")));
      drafts = parsed.success ? parsed.data.drafts : [];
    } catch {
      drafts = [];
    }
    return drafts;
  };

  const persist = () => {
    const cutoff = now() - KEPT_MS;
    drafts = (drafts ?? []).filter((draft) => draft.createdAt >= cutoff).slice(-KEPT);
    const snapshot = JSON.stringify({ drafts });
    const next = writes.then(async () => {
      try {
        await mkdir(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        await writeFile(temp, snapshot, { mode: 0o600 });
        await rename(temp, path);
      } catch {
        // Kept in memory.
      }
    });
    writes = next;
    return next;
  };

  const settle = async (draft: OutboxDraft, state: OutboxDraft["state"], extra: Partial<Pick<OutboxDraft, "error" | "permalink" | "slack">> = {}) => {
    Object.assign(draft, { state, doneAt: now(), error: null }, extra);
    await persist();
    return draft;
  };

  return {
    async add(input: NewDraft): Promise<OutboxDraft> {
      const list = await load();
      const draft: OutboxDraft = {
        id: randomUUID().slice(0, 8),
        nonce: randomBytes(16).toString("hex"),
        agentId: input.agentId,
        kind: input.kind,
        state: "pending",
        createdAt: now(),
        slack: input.kind === "slack" ? { ...input.slack, files: input.slack.files ?? [] } : null,
        event: input.kind === "event" ? input.event : null,
        doneAt: null,
        error: null,
        permalink: null,
      };
      list.push(draft);
      await persist();
      return draft;
    },
    /** Pending drafts and those settled in the last day, newest first. */
    async list(): Promise<OutboxDraft[]> {
      const cutoff = now() - SHOWN_MS;
      return (await load()).filter((draft) => draft.state === "pending" || (draft.doneAt ?? draft.createdAt) >= cutoff).sort((left, right) => right.createdAt - left.createdAt);
    },
    async get(id: string): Promise<OutboxDraft | undefined> {
      return (await load()).find((draft) => draft.id === id);
    },
    /**
     * The person's decision. `send` posts a Slack draft (with their edit),
     * `opened` notes they opened an event's page, `discard` drops either.
     * A wrong nonce, a settled draft or one already being sent does nothing.
     */
    async act(input: { id: string; nonce: string; action: "send" | "opened" | "discard"; text?: string }): Promise<{ ok: boolean; error: string | null; draft: OutboxDraft | null }> {
      const draft = (await load()).find((entry) => entry.id === input.id);
      if (!draft || draft.nonce !== input.nonce) return { ok: false, error: "No such draft.", draft: null };
      if (busy.has(draft.id)) return { ok: false, error: "It is being sent.", draft };
      if (input.action === "discard") {
        if (draft.state !== "pending" && draft.state !== "failed") return { ok: false, error: `It was already ${draft.state}.`, draft };
        return { ok: true, error: null, draft: await settle(draft, "discarded") };
      }
      if (input.action === "opened") {
        if (draft.kind !== "event") return { ok: false, error: "Only an event is opened.", draft };
        if (draft.state !== "pending") return { ok: true, error: null, draft };
        return { ok: true, error: null, draft: await settle(draft, "opened") };
      }
      if (draft.kind !== "slack" || !draft.slack) return { ok: false, error: "Only a Slack message is sent from here.", draft };
      if (draft.state !== "pending" && draft.state !== "failed") return { ok: false, error: `It was already ${draft.state}.`, draft };
      if (!options.slack) return { ok: false, error: "Slack is not available.", draft };
      const text = input.text?.trim() ? input.text.trim() : draft.slack.text;
      busy.add(draft.id);
      try {
        const posted = await options.slack.post(draft.slack.channel, text, draft.slack.threadTs, draft.slack.files);
        return { ok: true, error: null, draft: await settle(draft, "sent", { permalink: posted.permalink, slack: { ...draft.slack, text } }) };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        Object.assign(draft, { state: "failed", error: message, doneAt: now() });
        await persist();
        return { ok: false, error: message, draft };
      } finally {
        busy.delete(draft.id);
      }
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;

export function registerOutboxServer(server: Pick<PluginServerContext, "handle">, outbox: Outbox): void {
  server.handle(assistantOutboxRpc, async () => ({ drafts: await outbox.list() }));
  server.handle(assistantOutboxActRpc, (input) => outbox.act(input));
}
