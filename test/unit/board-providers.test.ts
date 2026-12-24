import { describe, expect, it } from "vitest";
import { registerBoardProviders } from "../../server/board-providers";

describe("board.providers", () => {
  it("waits for discovery, fills a ready provider's missing models, and keeps the rest", async () => {
    let handler: ((input: object, context: unknown) => Promise<{ entries: Array<{ provider: string; models?: Array<{ id: string }> }> }>) | undefined;
    registerBoardProviders({ handle: (_rpc: unknown, fn: typeof handler) => { handler = fn; } } as never);
    const paseo = { providers: {
      snapshot: async () => ({ entries: [] }),
      waitForReady: async () => ({ entries: [
        { provider: "claude", label: "Claude", enabled: true, status: "ready", models: [] },
        { provider: "codex", label: "Codex", enabled: true, status: "ready", models: [{ id: "gpt", label: "GPT", isDefault: true }] },
        { provider: "pi", enabled: true, status: "unavailable" },
      ] }),
      listModels: async () => ({ models: [{ id: "opus", label: "Opus", thinkingOptions: [{ id: "high", label: "High" }] }] }),
    } };
    const result = await handler!({}, { paseo });
    expect(result.entries.map((entry) => [entry.provider, entry.models?.map((model) => model.id)])).toEqual([["claude", ["opus"]], ["codex", ["gpt"]], ["pi", []]]);
  });
});
