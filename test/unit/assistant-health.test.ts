import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolsWatch, paseoToolsInjected } from "../../server/assistant-health";

describe("the Assistant's board tools (this fork)", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "assistant-health-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("reads Paseo's Inject Paseo tools switch", async () => {
    const config = join(dir, "config.json");
    await writeFile(config, JSON.stringify({ daemon: { mcp: { injectIntoAgents: false } } }));
    expect(await paseoToolsInjected(config)).toBe(false);
    await writeFile(config, JSON.stringify({ daemon: { mcp: { injectIntoAgents: true } } }));
    expect(await paseoToolsInjected(config)).toBe(true);
    expect(await paseoToolsInjected(join(dir, "missing.json"))).toBeNull();
  });

  it("asks for a restart of an Assistant seen while the tools were off, after they are turned on", async () => {
    let on = false;
    const watch = createToolsWatch(join(dir, "health.json"), async () => on);
    expect(await watch("a")).toEqual({ paseoTools: false, needsRestart: true });
    on = true;
    expect(await watch("a")).toEqual({ paseoTools: true, needsRestart: true });
    // The new Assistant opened with them.
    expect(await watch("b")).toEqual({ paseoTools: true, needsRestart: false });
    expect(await watch(null)).toEqual({ paseoTools: true, needsRestart: false });
  });
});
