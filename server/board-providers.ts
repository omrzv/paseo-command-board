import type { PluginServerContext } from "@getpaseo/plugin/server";
import { boardProvidersRpc } from "../shared/providers-rpc";

type Entry = Record<string, unknown> & { provider: string; status: string; enabled?: boolean; models?: unknown[] };

/** Serves `board.providers`: discovery waited for, and a ready provider with no models asked for them. */
export function registerBoardProviders(server: PluginServerContext): void {
  server.handle(boardProvidersRpc, async (_input, context) => {
    const api = context.paseo.providers;
    const result = typeof api.waitForReady === "function"
      ? await api.waitForReady({ timeoutMs: 15_000 }).catch(() => api.snapshot())
      : await api.snapshot();
    const entries = await Promise.all((result.entries as unknown as Entry[]).map(async (entry) => {
      if (entry.enabled === false || entry.status !== "ready" || (entry.models?.length ?? 0) > 0) return entry;
      const listed = await api.listModels(entry.provider as never).catch(() => null);
      return listed?.models?.length ? { ...entry, models: listed.models as unknown[] } : entry;
    }));
    const pick = (value: unknown) => value as Record<string, unknown>;
    return {
      entries: entries.map((entry) => ({
        provider: entry.provider,
        label: typeof entry.label === "string" ? entry.label : undefined,
        enabled: entry.enabled,
        status: entry.status,
        models: (entry.models ?? []).map(pick).map((model) => ({
          id: String(model.id),
          label: String(model.label ?? model.id),
          isDefault: model.isDefault === true,
          isSelectable: model.isSelectable !== false,
          thinkingOptions: Array.isArray(model.thinkingOptions) ? (model.thinkingOptions as unknown[]).map(pick).map((o) => ({ id: String(o.id), label: String(o.label ?? o.id), isDefault: o.isDefault === true })) : [],
          defaultThinkingOptionId: typeof model.defaultThinkingOptionId === "string" ? model.defaultThinkingOptionId : null,
        })),
        modes: Array.isArray(entry.modes) ? (entry.modes as unknown[]).map(pick).map((mode) => ({ id: String(mode.id), label: String(mode.label ?? mode.id) })) : [],
        defaultModeId: typeof entry.defaultModeId === "string" ? entry.defaultModeId : null,
      })),
    };
  });
}
