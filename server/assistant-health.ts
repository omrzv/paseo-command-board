import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pluginDataDir } from "./plugin-data";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { assistantHealthRpc, assistantRestartRpc } from "../shared/assistant-health-rpc";
import type { Overseer } from "./overseer";

/** This fork: Paseo's "Inject Paseo tools" switch, read from the daemon's config; null when it cannot be read. */
export async function paseoToolsInjected(configPath = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "config.json")): Promise<boolean | null> {
  try {
    const config = JSON.parse(await readFile(configPath, "utf8")) as { daemon?: { mcp?: { injectIntoAgents?: unknown } } };
    const value = config.daemon?.mcp?.injectIntoAgents;
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

/**
 * An Assistant seen while the tools were off opened without them, and keeps lacking them after they are turned on,
 * until it restarts. Kept in a file so a daemon restart remembers it.
 */
export function createToolsWatch(file: string, read: () => Promise<boolean | null> = paseoToolsInjected) {
  const load = async (): Promise<string[]> => {
    try { return (JSON.parse(await readFile(file, "utf8")) as { withoutTools?: string[] }).withoutTools ?? []; } catch { return []; }
  };
  return async (agentId: string | null): Promise<{ paseoTools: boolean | null; needsRestart: boolean }> => {
    const paseoTools = await read();
    if (!agentId) return { paseoTools, needsRestart: false };
    const without = await load();
    if (paseoTools === false && !without.includes(agentId)) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ withoutTools: [...without.slice(-9), agentId] }));
      return { paseoTools, needsRestart: true };
    }
    return { paseoTools, needsRestart: without.includes(agentId) };
  };
}

export function registerAssistantHealth(server: PluginServerContext, overseer: Overseer): void {
  const watch = createToolsWatch(join(pluginDataDir(), "assistant-health.json"));
  server.handle(assistantHealthRpc, async () => watch((await overseer.state()).agentId));
  server.handle(assistantRestartRpc, async (_input, context) => {
    try {
      const current = (await overseer.state()).agentId;
      if (current) {
        await context.paseo.agents.ref(current).archive().catch(() => undefined);
        await overseer.archived(current);
      }
      const { agentId } = await overseer.open(context.paseo);
      return { ok: true, agentId, error: null };
    } catch (error) {
      return { ok: false, agentId: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
