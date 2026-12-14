#!/usr/bin/env node
import { existsSync } from "node:fs";
// The keys saved in the board's Keys panel, for agents and scripts, by NAME only.
//
//   node bin/keys.mjs list                                  names, env vars and notes (no values)
//   node bin/keys.mjs run NEWSAPI -- python script.py       runs the command with $NEWSAPI set
//   node bin/keys.mjs run NEWSAPI,OPENAI -- node job.mjs    several keys
//   node bin/keys.mjs get NEWSAPI                           prints the value: only to a terminal (a person)
//
// An agent never needs a value: `run` reads it from the Keychain and hands it to the command's
// environment, and anything the command prints has each value replaced by ‹NAME›, so the value
// does not reach the model's context. `get` refuses when its output goes to a pipe or a file
// (how an agent would read it); set KEYS_ALLOW_PIPE=1 in your own scripts if you need that.
//
// Values live in the macOS login Keychain (service "paseo-keys", account = key id, label = env var);
// keys.json beside the board's data holds only the names and notes.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PLUGIN_DATA = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data");
// The plugin's data: plugin-data/control-room, or plugin-data/better-paseo for installs from before the rename.
const DATA = join(PLUGIN_DATA, process.env.BOARD_PLUGIN_ID || (existsSync(join(PLUGIN_DATA, "better-paseo")) ? "better-paseo" : "control-room"));

function keys() {
  try { return JSON.parse(readFileSync(join(DATA, "keys.json"), "utf8")).keys ?? []; } catch { return []; }
}

/** The value in `security … -g` output (stderr): `password: "text"`, or `password: 0xHEX …` when not plain ASCII. */
export function parse(output) {
  const line = output.split("\n").find((entry) => entry.startsWith("password: "));
  if (!line) return null;
  const rest = line.slice("password: ".length);
  const hex = /^0x([0-9A-Fa-f]+)/.exec(rest);
  if (hex) return Buffer.from(hex[1], "hex").toString("utf8");
  if (rest.startsWith('"') && rest.endsWith('"')) return rest.slice(1, -1);
  return rest;
}

/** Replaces every value in `text` with ‹NAME› (longest first, so one value inside another is caught too). */
export function redact(text, secrets) {
  let out = text;
  for (const { envVar, value } of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (value.length >= 4) out = out.split(value).join(`‹${envVar}›`);
  }
  return out;
}

/**
 * A stream filter that redacts across chunk boundaries: it holds back the last
 * (longest value − 1) characters until more arrives or the stream ends.
 */
export function redactor(secrets, write) {
  const keep = Math.max(0, ...secrets.map((secret) => secret.value.length)) - 1;
  let pending = "";
  return {
    push(chunk) {
      // Redact what has arrived, then hold back a tail that could still be the start of a value.
      pending = redact(pending + chunk, secrets);
      const cut = Math.max(0, pending.length - keep);
      if (cut) write(pending.slice(0, cut));
      pending = pending.slice(cut);
    },
    end() { if (pending) write(redact(pending, secrets)); pending = ""; },
  };
}

function find(all, wanted) {
  const lower = wanted.toLowerCase();
  return all.find((entry) => entry.envVar.toLowerCase() === lower) ?? all.find((entry) => entry.name.toLowerCase() === lower);
}

function read(key) {
  const result = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "paseo-keys", "-a", key.id, "-g"], { encoding: "utf8" });
  return result.status === 0 ? parse(result.stderr ?? "") : null;
}

function main(argv) {
  const [command, ...rest] = argv;
  const all = keys();
  if (!command || command === "list") {
    if (!all.length) console.log("No keys saved yet. Add them in the board's Keys panel.");
    for (const key of all) console.log(`${key.envVar}\t${key.name}${key.note ? `\t${key.note}` : ""}`);
    return;
  }
  if (command === "get") {
    if (!process.stdout.isTTY && process.env.KEYS_ALLOW_PIPE !== "1") {
      console.error(`keys get prints a value only to a terminal. Agents and scripts: node bin/keys.mjs run ${rest[0] || "NAME"} -- <command>  (the command gets $${rest[0] || "NAME"}; its output is redacted).`);
      process.exit(3);
    }
    const key = find(all, rest[0] ?? "");
    if (!key) { console.error(`No key "${rest[0] ?? ""}". Saved: ${all.map((entry) => entry.envVar).join(", ") || "none"}`); process.exit(1); }
    const value = read(key);
    if (value === null) { console.error(`Could not read ${key.envVar} from the Keychain`); process.exit(1); }
    process.stdout.write(value);
    if (process.stdout.isTTY) process.stdout.write("\n");
    return;
  }
  if (command === "run") {
    const dash = rest.indexOf("--");
    const names = (dash === -1 ? [] : rest.slice(0, dash)).join(",").split(",").map((name) => name.trim()).filter(Boolean);
    const cmd = dash === -1 ? [] : rest.slice(dash + 1);
    if (!names.length || !cmd.length) { console.error("Usage: keys.mjs run NAME[,NAME…] -- <command> [args…]"); process.exit(2); }
    const secrets = [];
    for (const name of names) {
      const key = find(all, name);
      if (!key) { console.error(`No key "${name}". Saved: ${all.map((entry) => entry.envVar).join(", ") || "none"}`); process.exit(1); }
      const value = read(key);
      if (value === null) { console.error(`Could not read ${key.envVar} from the Keychain`); process.exit(1); }
      secrets.push({ envVar: key.envVar, value });
    }
    const env = { ...process.env };
    for (const { envVar, value } of secrets) env[envVar] = value;
    const child = spawn(cmd[0], cmd.slice(1), { env, stdio: ["inherit", "pipe", "pipe"] });
    const out = redactor(secrets, (text) => process.stdout.write(text));
    const err = redactor(secrets, (text) => process.stderr.write(text));
    child.stdout.setEncoding("utf8").on("data", (chunk) => out.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => { console.error(`Could not run ${cmd[0]}: ${error.message}`); process.exit(127); });
    child.on("close", (code, signal) => { out.end(); err.end(); process.exit(signal ? 1 : code ?? 0); });
    return;
  }
  console.error("Usage: keys.mjs list | run NAME[,NAME…] -- <command> | get NAME (terminal only)");
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
