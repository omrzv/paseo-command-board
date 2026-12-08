import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The fork's servers (keys, Slack, team, to-dos, insights) read and write
// $PASEO_HOME/plugin-data/better-paseo on registration; the keys store also
// relabels Keychain items. Run inside Paseo, PASEO_HOME is the person's own,
// so every test gets an empty one of its own instead.
process.env.PASEO_HOME = mkdtempSync(join(tmpdir(), "paseo-home-"));
