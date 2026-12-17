import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo-types";
import { pluginDataDir } from "./plugin-data";
import { onHookEvent } from "./hooks";
import { spawnedListRpc, type SpawnedEntry } from "../shared/spawned-rpc";

/**
 * This fork: agents another agent started outside its own workspace. Paseo
 * links a child to its parent (`paseo.parent-agent-id`) only when the parent
 * creates it in its own workspace; a child started any other way (a new
 * workspace, the CLI from a shell) keeps only `paseo.parent-server-id`. The
 * board hides these from the lanes: they report to the agent that made them.
 *
 * The parent is guessed once, when the child is created: the running agent in
 * the same folder, else the only running agent. Children the Assistant makes
 * are the person's own tasks and are never recorded. Agents made before this
 * file existed are recorded with no parent.
 */

export const PARENT_SERVER_LABEL = "paseo.parent-server-id";
export const PARENT_AGENT_LABEL = "paseo.parent-agent-id";
const KEPT = 2_000;

export function spawnedPath(): string {
  return join(pluginDataDir(), "spawned.json");
}

/** Started by an agent, not linked to it by Paseo. */
export function isUnlinkedSpawn(labels: Readonly<Record<string, string>> | null | undefined): boolean {
  return Boolean(labels?.[PARENT_SERVER_LABEL]) && !labels?.[PARENT_AGENT_LABEL];
}

type Running = { id: string; cwd: string | null; startedAt: number };

/** The agent that most likely made `child`: a running one in its folder, else the only running one. */
export function guessParent(child: { id: string; cwd: string | null }, running: readonly Running[]): string | null {
  const others = running.filter((agent) => agent.id !== child.id);
  const here = others.filter((agent) => agent.cwd && child.cwd && agent.cwd === child.cwd);
  const pool = here.length ? here : others;
  if (pool.length === 1) return pool[0]!.id;
  if (here.length > 1) return [...here].sort((a, b) => b.startedAt - a.startedAt)[0]!.id;
  return null;
}

const entrySchema = z.object({ parentId: z.string().nullable(), at: z.number() });
const fileSchema = z.object({ agents: z.record(z.string(), z.unknown()).default({}) });

export function createSpawned(path: string = spawnedPath(), now: () => number = Date.now) {
  let agents: Record<string, SpawnedEntry> | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const load = async () => {
    if (agents) return agents;
    try {
      const raw = fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
      agents = Object.fromEntries(Object.entries(raw.agents).flatMap(([id, value]) => {
        const one = entrySchema.safeParse(value);
        return one.success ? [[id, one.data]] : [];
      }));
    } catch {
      agents = {};
    }
    return agents;
  };
  const persist = () => {
    const all = agents ?? {};
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - KEPT))) delete all[id];
    const snapshot = JSON.stringify({ agents: all }, null, 1);
    writes = writes.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, path);
    }).catch(() => undefined);
    return writes;
  };
  return {
    async list(): Promise<Record<string, SpawnedEntry>> {
      return { ...(await load()) };
    },
    /** Records a child once; returns whether it was new. */
    async record(agentId: string, parentId: string | null): Promise<boolean> {
      const all = await load();
      if (all[agentId]) return false;
      all[agentId] = { parentId, at: now() };
      await persist();
      return true;
    },
  };
}

export type Spawned = ReturnType<typeof createSpawned>;

async function runningAgents(paseo: PaseoApi): Promise<Running[]> {
  const page = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 200 } });
  return page.entries.flatMap(({ agent }) => {
    const snapshot = agent as { id: string; cwd?: string | null; status?: string; activeTurn?: { startedAt?: string } | null };
    if (snapshot.status !== "running" && !snapshot.activeTurn) return [];
    return [{ id: snapshot.id, cwd: snapshot.cwd ?? null, startedAt: Date.parse(snapshot.activeTurn?.startedAt ?? "") || 0 }];
  });
}

export function registerSpawned(server: PluginServerContext, spawned: Spawned, assistantId: () => Promise<string | null>): void {
  onHookEvent(server, "agent.create.after", async ({ agent }, context) => {
    if (!context?.paseo) return;
    const snapshot = await context.paseo.agents.ref(agent.id).refresh().catch(() => null);
    if (!snapshot || !isUnlinkedSpawn(snapshot.agent.labels)) return;
    const parentId = guessParent({ id: agent.id, cwd: snapshot.agent.cwd ?? null }, await runningAgents(context.paseo).catch(() => []));
    const assistant = await assistantId().catch(() => null);
    // The Assistant starts the person's own tasks: those stay on the board.
    if (parentId && parentId === assistant) return;
    await spawned.record(agent.id, parentId);
  });

  let backfilled = false;
  server.handle(spawnedListRpc, async (_input, { paseo }) => {
    if (!backfilled && paseo) {
      backfilled = true;
      try {
        let cursor: string | null | undefined;
        do {
          const page = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
          for (const { agent } of page.entries) {
            const snapshot = agent as { id: string; labels?: Record<string, string> };
            if (isUnlinkedSpawn(snapshot.labels)) await spawned.record(snapshot.id, null);
          }
          cursor = page.pageInfo?.nextCursor;
        } while (cursor);
      } catch {
        backfilled = false;
      }
    }
    return { spawned: await spawned.list() };
  });
}
