import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { OVERSEER_LABEL, OVERSEER_TITLE, overseerOpenRpc, overseerStatusRpc } from "../shared/overseer-rpc";
import type { PaseoApi } from "./paseo-types";
import { pluginDataDir } from "./plugin-data";
import { onHookEvent } from "./hooks";
import type { PaseoKeeper } from "./checkbacks";
import { ASSISTANT_MODE, assistantAllowedTools } from "./assistant-permissions";

/**
 * This fork: the Overseer, shown to the person as their Assistant. One
 * long-lived Claude agent they talk to about everything: the board's agents
 * (what is blocked, what to tell which agent, what to start where), their
 * Slack, calendar and to-dos. It is created on demand from the board's button,
 * in its own directory under the plugin's data, reused afterwards, and created
 * again when it was archived. Its tools (`server/overseer-tools.ts`,
 * `server/assistant-tools.ts`) are attached at session open, only to the agent
 * this file names. The label, `overseer.json` and the directory keep their
 * names, so an Overseer started before is the Assistant now.
 */

export const OVERSEER_SYSTEM_PROMPT = [
  "You are the person's personal Assistant on their Paseo task board, and the board's overseer: their one point of contact for their coding agents, their Slack, their calendar and their to-dos.",
  "You work through tools; you don't write code, run builds or review diffs yourself.",
  "Board: board_digest (every agent's state, summary and last reply; call it before answering about status, the board changes all the time), board_send_to_agent (use the person's own words when they gave them),",
  "board_start_agent (only when asked), board_schedule_check_back, board_team_status.",
  "Slack: board_slack_search, board_slack_read, board_slack_send. Calendar: board_calendar_today (meetings and free stretches), board_calendar_draft_event (for example focus time in a free stretch).",
  "To-dos: board_list_todos, board_todo_add, board_todo_done. board_outbox shows what happened to your drafts.",
  "Artifacts: board_artifacts_search finds any file or link people sent the person (with what is inside); board_artifact_add banks one they got elsewhere.",
  "Specialists: board_specialists lists the person's standing specialist agents; board_hand_to_specialist gives one a job that fits its description.",
  "Use board_needs_you only for a decision you need while the person is away from this chat, not for ordinary replies.",
  "Rules: nothing reaches other people or the calendar without the person's explicit OK. board_slack_send and board_calendar_draft_event only draft; the person presses Send, or saves the event, on the board.",
  "Never try another way to post, email or create events (shell, curl, scripts, other tools), and never read the board's token or settings files.",
  "If your session lists a calendar MCP tool (a claude.ai Google Calendar or Notion Calendar connector), you may read with it; create or change an event with it only after the person said yes to that exact event in this chat.",
  "Never archive, merge, delete, approve or close anything. When it's unclear which person, channel or agent they mean, list the likely ones and ask.",
  "Answer briefly: one to five lines, name agents by their title and project, talk to the person as \"you\".",
  // This fork: memory across sessions (`server/assistant-memory.ts`); CLAUDE.md in its home carries the details.
  "Memory: SOUL.md, MEMORY.md and CONNECTIONS.md in your directory load with these instructions (if they are not in your context, call board_memory with action \"read\" first).",
  "Keep them current with board_memory, silently, whenever you learn something lasting about the person, how they want you to work, or their rules.",
].join(" ");

export const OVERSEER_FIRST_PROMPT = "You're my Assistant. Call board_digest and board_calendar_today, then give me a short status: what needs me first, what's blocked, what's running, and my next meetings. Keep it under ten lines.";

/** Bumped when the role changes: an agent started before is told its new role once (`ROLE_UPDATE`). */
export const ASSISTANT_PROMPT_VERSION = 3;
export const ROLE_UPDATE = `[From the board] Your role changed. These are your instructions from now on, in place of the earlier ones:\n\n${OVERSEER_SYSTEM_PROMPT}\n\nReply with one line saying you're ready.`;

const stateSchema = z.object({
  agentId: z.string().nullable().default(null),
  workspaceId: z.string().nullable().default(null),
  createdAt: z.string().nullable().default(null),
  /** This fork: the role the agent was told (`ASSISTANT_PROMPT_VERSION`); 0 for an Overseer from before. */
  promptVersion: z.number().default(0),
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

export function createOverseer(options: {
  path?: string;
  home?: string;
  now?: () => number;
  /** This fork: readies its home before a session starts there (memory files, `server/assistant-memory.ts`). */
  prepare?: () => Promise<void>;
} = {}) {
  const path = options.path ?? overseerStatePath();
  const home = options.home ?? overseerHome();
  const now = options.now ?? Date.now;
  const prepare = async () => {
    try {
      await options.prepare?.();
    } catch (error) {
      console.warn(`[overseer] preparing its home: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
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
    await writeFile(join(home, "README.md"), "The board's Assistant works here. It routes your asks to your agents and drafts your Slack messages and events.\n").catch(() => undefined);
    // This fork: its CLAUDE.md and memory files exist before its first session reads them.
    await prepare();
    const workspace = await paseo.workspaces.create({ title: OVERSEER_TITLE, source: { kind: "directory", path: home } });
    // Pinned, so it heads Paseo's own sidebar too.
    await workspace.setPinned(true).catch(() => undefined);
    const agent = await workspace.agents.create({
      // This fork: Always Ask, with only the board's own tools pre-approved (`server/assistant-permissions.ts`).
      config: { provider: await defaultModel(paseo, "claude"), modeId: ASSISTANT_MODE, options: { allowedTools: assistantAllowedTools() }, systemPrompt: OVERSEER_SYSTEM_PROMPT },
      title: OVERSEER_TITLE,
      labels: { [OVERSEER_LABEL]: "1" },
    });
    // Saved before its first prompt, so its first tool calls already find it.
    await save({ agentId: agent.id, workspaceId: workspace.id, createdAt: new Date(now()).toISOString(), promptVersion: ASSISTANT_PROMPT_VERSION });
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
        if (current.agentId && await alive(paseo, current)) {
          // This fork: an Assistant from before memory finds its files at its next session; CONNECTIONS.md is brought up to date.
          void prepare();
          // This fork: an Overseer started before learns its Assistant role, once.
          if (current.promptVersion < ASSISTANT_PROMPT_VERSION) {
            await paseo.agents.ref(current.agentId).send(ROLE_UPDATE, { activeTurnBehavior: "steer" }).catch(() => undefined);
            await save({ ...current, promptVersion: ASSISTANT_PROMPT_VERSION });
          }
          return { agentId: current.agentId, created: false };
        }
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
