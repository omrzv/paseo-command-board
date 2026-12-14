import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The plugin's id, and its id before the rename (installs from then keep their data where it is). */
export const PLUGIN_ID = "control-room";
export const LEGACY_PLUGIN_ID = "better-paseo";

/**
 * Where this plugin keeps its files: under the daemon's home, apart from every
 * other plugin. `plugin-data/control-room`, or `plugin-data/better-paseo` when
 * that one already exists (an install from before the rename).
 */
export function pluginDataDir(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const legacy = join(home, "plugin-data", LEGACY_PLUGIN_ID);
  return existsSync(legacy) ? legacy : join(home, "plugin-data", PLUGIN_ID);
}
