import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineAgentTool, type AgentToolDefinition, type PluginServerContext, type PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { z } from "zod";
import { ASK_KINDS, askDecisionSchema, askLinkSchema, askSchema, type Ask } from "../shared/asks";
import { onHookEvent } from "./hooks";
import { asksDismissRpc } from "../shared/asks-rpc";
import { pluginDataDir } from "./plugin-data";

/**
 * Asks: what each agent needs from the person, in the agent's own words. The
 * `board_needs_you` tool is attached to every interactive agent when its
 * session opens; the call is kept until the agent's next turn starts (the
 * person answered, or wrote to it). The insight model's reading of the last
 * reply stands in when the agent did not call it (`effectiveAsks`).
 */

export const NEEDS_YOU_TOOL = "board_needs_you";
const KEPT = 1_000;

export function asksPath(): string {
  return join(pluginDataDir(), "asks.json");
}

const fileSchema = z.object({
  asks: z.array(askSchema).default([]),
  /** Epoch ms each agent's latest turn started: a model ask written before it is stale. */
  turns: z.record(z.string(), z.number()).default({}),
});

export function createAskStore(path = asksPath(), now: () => number = Date.now) {
  const asks = new Map<string, Ask>();
  const turns = new Map<string, number>();
  let loaded: Promise<void> | null = null;
  let writes: Promise<unknown> = Promise.resolve();

  const load = () => {
    loaded ??= (async () => {
      try {
        const parsed = fileSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
        if (!parsed.success) return;
        for (const ask of parsed.data.asks) asks.set(ask.agentId, ask);
        for (const [id, at] of Object.entries(parsed.data.turns)) turns.set(id, at);
      } catch {
        // No file yet.
      }
    })();
    return loaded;
  };

  const persist = () => {
    while (asks.size > KEPT) asks.delete(asks.keys().next().value as string);
    while (turns.size > KEPT) turns.delete(turns.keys().next().value as string);
    const snapshot = JSON.stringify({ asks: [...asks.values()], turns: Object.fromEntries(turns) });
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

  return {
    async set(ask: Omit<Ask, "at" | "source">): Promise<Ask> {
      await load();
      const stored: Ask = { ...ask, source: "agent", at: now() };
      asks.delete(ask.agentId);
      asks.set(ask.agentId, stored);
      await persist();
      return stored;
    },
    /** A new turn: the person answered or wrote, so what the agent asked is settled. */
    async turnStarted(agentId: string) {
      await load();
      asks.delete(agentId);
      turns.delete(agentId);
      turns.set(agentId, now());
      await persist();
    },
    /** The person waved the ask away: hidden, the agent's own and the model's reading, until something newer. */
    async dismiss(agentId: string) {
      await load();
      asks.delete(agentId);
      turns.delete(agentId);
      turns.set(agentId, now());
      await persist();
    },
    async forget(agentId: string) {
      await load();
      const had = asks.delete(agentId) || turns.delete(agentId);
      turns.delete(agentId);
      if (had) await persist();
    },
    async get(agentId: string): Promise<Ask | undefined> {
      await load();
      return asks.get(agentId);
    },
    /**
     * The ask shown for each agent: its own, else the model's reading of a
     * reply written since its latest turn started.
     */
    async effective(agentIds: readonly string[], modelAsk: (agentId: string) => { ask: Ask; writtenAt: number } | undefined): Promise<Ask[]> {
      await load();
      const out: Ask[] = [];
      for (const id of agentIds) {
        const own = asks.get(id);
        if (own) {
          out.push(own);
          continue;
        }
        const model = modelAsk(id);
        if (model && model.writtenAt > (turns.get(id) ?? 0)) out.push(model.ask);
      }
      return out;
    },
  };
}
export type AskStore = ReturnType<typeof createAskStore>;

const toolInput = z.object({
  kind: z.enum(ASK_KINDS).describe("decision: they choose between options; action: only they can do it (approve, log in, merge, test by hand, send); review: they should read or check something you made; working: nothing yet, you wait for subagents or background work you started and will continue when it finishes; done: nothing needed, you finished."),
  ask: z.string().trim().min(1).max(200).describe("One line, at most 200 characters: what they have to do or decide. For done: \"Nothing needed. <what you finished>.\""),
  context: z.string().trim().max(600).optional().describe("Only what they need to decide or act, briefly."),
  decisions: z.array(askDecisionSchema).max(3).optional().describe("For kind decision: up to 3 questions, each with 2-5 short options (label, optional consequence) and the index you recommend."),
  links: z.array(askLinkSchema).max(4).optional().describe("Things to open: a PR, a doc, a preview URL."),
});

const DESCRIPTION = [
  "Tell the person what you need from them, on their task board. Call this as the LAST thing in every turn where you stop,",
  "before your final message: when you need a decision (give the options, recommend one), an action only they can take,",
  "a review of what you made, or with kind \"done\" when nothing is needed. They answer from the board without opening",
  "this chat, and their answer comes back to you as a message. Keep ask to one line; put options in decisions, not in prose.",
].join(" ");

export function needsYouTool(store: AskStore): AgentToolDefinition {
  return defineAgentTool({
    name: NEEDS_YOU_TOOL,
    title: "Needs you",
    description: DESCRIPTION,
    input: toolInput,
    async execute(input, context) {
      if (input.kind === "decision" && !input.decisions?.length) {
        return { isError: true, text: "kind decision needs decisions: each a question with 2-5 options. For a single yes/no, give the two options." };
      }
      const ask = await store.set({
        agentId: context.agent.id,
        kind: input.kind,
        ask: input.ask,
        context: input.context ?? null,
        decisions: input.kind === "decision" ? input.decisions ?? [] : [],
        links: input.links ?? [],
      });
      return {
        text: ask.kind === "done"
          ? "Recorded: the board shows this as finished. End your turn."
          : "Recorded: the person sees this on their board and answers there; the answer comes back as a message. End your turn now.",
      };
    },
  });
}

/** Whether this session gets the board's tools: a person's interactive agent, not a helper. */
export function wantsBoardTools(request: Pick<PluginSessionOpenRequest, "purpose" | "background" | "cwd"> & { tools?: unknown }): boolean {
  if (!Array.isArray(request.tools) || request.purpose !== "interactive" || request.background) return false;
  // The board's own model helpers (insights, titles) run in the plugin data directory.
  return !request.cwd.startsWith(pluginDataDir());
}

type ToolHooks = Pick<PluginServerContext, "before"> & Partial<Pick<PluginServerContext, "addHook">>;

/** Adds tools to each interactive agent's session as it opens (Paseo 0.15+; older hosts have no `tools`). */
export function attachSessionTools(server: ToolHooks, tools: (request: PluginSessionOpenRequest) => AgentToolDefinition[]): () => void {
  const extend = (request: PluginSessionOpenRequest) => {
    if (!wantsBoardTools(request)) return undefined;
    const extra = tools(request).filter((tool) => !request.tools.some((existing) => existing.name === tool.name));
    return extra.length ? { ...request, tools: [...request.tools, ...extra] } : undefined;
  };
  if (typeof server.addHook === "function") {
    return server.addHook("agent.open.before", async ({ request }) => extend(request));
  }
  return server.before("agent.session_open", ({ request }) => extend(request as PluginSessionOpenRequest) as never);
}

export function registerAsksServer(server: PluginServerContext, store: AskStore): void {
  attachSessionTools(server, () => [needsYouTool(store)]);
  server.handle(asksDismissRpc, async ({ agentId }) => { await store.dismiss(agentId); return { ok: true }; });
  onHookEvent(server, "agent.turn.before", async ({ agent }) => { await store.turnStarted(agent.id); });
  onHookEvent(server, "agent.archive.after", async ({ agent }) => { await store.forget(agent.id); });
}
