import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { pluginDataDir } from "./plugin-data";
import { agentNameSchema, agentNamesListRpc, agentNamesSetRpc, cleanAgentName, type AgentName } from "../shared/names-rpc";

/**
 * This fork: the board's fixed agent names (`agent-names.json`). The person
 * names an agent from the card's Rename; an agent with no name gets one once,
 * from the summary model (`server/insights.ts`), and keeps it.
 */
export function agentNamesPath(): string {
  return join(pluginDataDir(), "agent-names.json");
}

const fileSchema = z.object({ names: z.record(z.string(), z.unknown()).default({}) });

export function createAgentNames(path: string = agentNamesPath(), now: () => number = Date.now) {
  let names: Record<string, AgentName> | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const load = async () => {
    if (names) return names;
    try {
      const raw = fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
      names = Object.fromEntries(Object.entries(raw.names).flatMap(([id, value]) => {
        const one = agentNameSchema.safeParse(value);
        return one.success ? [[id, one.data]] : [];
      }));
    } catch {
      names = {};
    }
    return names;
  };
  const persist = () => {
    const snapshot = JSON.stringify({ names }, null, 1);
    writes = writes.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, path);
    });
    return writes;
  };
  return {
    async list(): Promise<Record<string, AgentName>> {
      return { ...(await load()) };
    },
    /** The person's name for the agent; null clears it. */
    async set(agentId: string, raw: string | null, by: AgentName["by"] = "you"): Promise<void> {
      const all = await load();
      const name = raw === null ? null : cleanAgentName(raw);
      if (name === null) delete all[agentId];
      else all[agentId] = { name, by, at: now() };
      await persist();
    },
    /** The model's name, only when the agent has none yet: a name never changes by itself. */
    async setIfMissing(agentId: string, raw: string): Promise<boolean> {
      const all = await load();
      const name = cleanAgentName(raw);
      if (all[agentId] || !name) return false;
      all[agentId] = { name, by: "auto", at: now() };
      await persist();
      return true;
    },
    async forget(agentId: string): Promise<void> {
      const all = await load();
      if (!all[agentId]) return;
      delete all[agentId];
      await persist();
    },
  };
}

export type AgentNames = ReturnType<typeof createAgentNames>;

export function registerAgentNames(server: PluginServerContext, names: AgentNames): void {
  server.handle(agentNamesListRpc, async () => ({ names: await names.list() }));
  server.handle(agentNamesSetRpc, async ({ agentId, name }) => {
    try {
      await names.set(agentId, name, "you");
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // Archived agents keep their name: unarchiving brings the card back as it was.
}
