import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginDataDir } from "../../server/plugin-data";

describe("pluginDataDir", () => {
  const saved = process.env.PASEO_HOME;
  let home = "";
  afterEach(() => { process.env.PASEO_HOME = saved; if (home) rmSync(home, { recursive: true, force: true }); });

  it("uses plugin-data/control-room on a new install", () => {
    home = mkdtempSync(join(tmpdir(), "cr-"));
    process.env.PASEO_HOME = home;
    expect(pluginDataDir()).toBe(join(home, "plugin-data", "control-room"));
  });

  it("keeps plugin-data/better-paseo for installs from before the rename", () => {
    home = mkdtempSync(join(tmpdir(), "cr-"));
    process.env.PASEO_HOME = home;
    mkdirSync(join(home, "plugin-data", "better-paseo"), { recursive: true });
    expect(pluginDataDir()).toBe(join(home, "plugin-data", "better-paseo"));
  });
});
