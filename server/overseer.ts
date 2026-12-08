import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { OVERSEER_LABEL, OVERSEER_TITLE, overseerOpenRpc, overseerStatusRpc } from "../shared/overseer-rpc";
import type { PaseoApi } from "./paseo-types";
import { pluginDataDir } from "./plugin-data";
import { onHookEvent } from "./hooks";
import type { PaseoKeeper } from "./checkbacks";

/**
 * This fork: the Overseer. One long-lived Claude agent the person talks to
 * about everything on the board: what is blocked, what to tell which agent,
 * what to start where. It is created on demand from the board's button, in its
 * own directory under the plugin's data, reused afterwards, and created again
 * when it was archived. Its tools (`server/overseer-tools.ts`) are attached at
 * session open, only to the agent this file names.
 */

export const OVERSEER_SYSTEM_PROMPT = [
  "You are the Overseer of the person's Paseo task board: their single point of contact for every coding agent they run.",
  "You route and coordinate; you do not do the work yourself. Don't edit code, run builds or review diffs in your own directory.",
  "Your board tools: board_digest (every agent on the board, its state, summary, last reply and check-backs; call it before answering status questions, the board changes all the time),",
  "board_send_to_agent (pass a message to one agent; use the person's own words when they gave them), board_start_agent (a new agent in a directory or workspace),",
  "board_schedule_check_back (a message to an agent at a later time), board_list_todos (the person's own to-dos) and board_team_status (their team's tasks).",
  "Rules: Never archive, merge, delete, approve or close anything, and never post to people (Slack, email, GitHub); say whose click it is instead.",
  "Start an agent only when the person asked for one. When it's unclear which agent an ask is for, list the two or three likely ones and ask.",
  "Answer briefly: one to five lines, name agents by their title and project, talk to the person as \"you\".",
].join(" ");

export const OVERSEER_FIRST_PROMPT = "You're the Overseer. Call board_digest, then give me a short status of the board: what needs me first, what's blocked, and what's running. Keep it under ten lines.";

const stateSchema = z.object({
  agentId: z.string().nullable().default(null),
  workspaceId: z.string().nullable().default(null),
  createdAt: z.string().nullable().default(null),
});
export type OverseerState = z.output<typeof stateSchema>;

export function overseerStatePath(): string {
  return join(pluginDataDir(), "overseer.json");
}

/** Where the Overseer works: a directory of its own, so it loads no project's instructions. */
export function overseerHome(): string {
  return join(pluginDataDir(), "overseer");
}

/** The provider's model as Paseo names it ("claude/<model>"): the default one, else the first selectable. */
export async function defaultModel(paseo: PaseoApi, provider: string): Promise<string> {
  try {
    const result = await paseo.providers.listModels(provider);
    const models = (result.models ?? []).filter((model) => model.isSelectable !== false);
    const pick = models.find((model) => model.isDefault) ?? models[0];
    if (pick) return `${provider}/${pick.id}`;
  } catch {
    // The provider's catalog is unavailable: Paseo picks.
  }
  return provider;
}

export function createOverseer(options: { path?: string; home?: string; now?: () => number } = {}) {
  const path = options.path ?? overseerStatePath();
  const home = options.home ?? overseerHome();
  const now = options.now ?? Date.now;
  let cached: OverseerState | null = null;
  let opening: Promise<{ agentId: string; created: boolean }> | null = null;

  const state = async (): Promise<OverseerState> => {
    if (cached) return cached;
    try {
      cached = stateSchema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch {
      cached = stateSchema.parse({});
    }
    return cached;
  };

  const save = async (next: OverseerState) => {
    cached = next;
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await rename(temp, path);
  };

  const alive = async (paseo: PaseoApi, current: OverseerState): Promise<boolean> => {
    const snapshot = await paseo.agents.ref(current.agentId!).refresh().catch(() => undefined);
    // Unreachable is not gone: never start a second one on a guess.
    if (snapshot === undefined) throw new Error("Paseo could not read the Overseer.");
    if (snapshot === null || snapshot.agent.archivedAt) return false;
    if (current.workspaceId) {
      const workspace = await paseo.workspaces.ref(current.workspaceId).refresh().catch(() => undefined) as { archivedAt?: string | null; archivingAt?: string | null } | null | undefined;
      if (workspace === null || workspace?.archivedAt || workspace?.archivingAt) return false;
    }
    return true;
  };

  const create = async (paseo: PaseoApi): Promise<string> => {
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(join(home, "README.md"), "The board's Overseer works here. It routes your asks to the agents that own them.\n").catch(() => undefined);
    const workspace = await paseo.workspaces.create({ title: OVERSEER_TITLE, source: { kind: "directory", path: home } });
    // Pinned, so it heads Paseo's own sidebar too.
    await workspace.setPinned(true).catch(() => undefined);
    const agent = await workspace.agents.create({
      config: { provider: await defaultModel(paseo, "claude"), modeId: "bypassPermissions", systemPrompt: OVERSEER_SYSTEM_PROMPT },
      title: OVERSEER_TITLE,
      labels: { [OVERSEER_LABEL]: "1" },
    });
    // Saved before its first prompt, so its first tool calls already find it.
    await save({ agentId: agent.id, workspaceId: workspace.id, createdAt: new Date(now()).toISOString() });
    await agent.send(OVERSEER_FIRST_PROMPT).catch(() => undefined);
    return agent.id;
  };

  return {
    state,
    home,
    /** Whether this agent is the Overseer the board started. */
    async isOverseer(agentId: string): Promise<boolean> {
      return (await state()).agentId === agentId;
    },
    /** The Overseer there is, or a new one. One at a time: a second press waits for the first. */
    open(paseo: PaseoApi): Promise<{ agentId: string; created: boolean }> {
      opening ??= (async () => {
        const current = await state();
        if (current.agentId && await alive(paseo, current)) return { agentId: current.agentId, created: false };
        return { agentId: await create(paseo), created: true };
      })().finally(() => { opening = null; });
      return opening;
    },
    /** It was archived: the next press starts another. */
    async archived(agentId: string): Promise<void> {
      const current = await state();
      if (current.agentId === agentId) await save({ ...current, agentId: null });
    },
  };
}
export type Overseer = ReturnType<typeof createOverseer>;

export function registerOverseerServer(server: PluginServerContext, overseer: Overseer, keeper?: PaseoKeeper): void {
  server.handle(overseerStatusRpc, async (_input, context) => {
    keeper?.seen(context?.paseo);
    return { agentId: (await overseer.state()).agentId };
  });
  server.handle(overseerOpenRpc, async (_input, context) => {
    keeper?.seen(context?.paseo);
    try {
      const { agentId, created } = await overseer.open(context.paseo);
      return { ok: true, agentId, created, error: null };
    } catch (error) {
      return { ok: false, agentId: null, created: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  onHookEvent(server, "agent.archive.after", async ({ agent }) => { await overseer.archived(agent.id); });
}
