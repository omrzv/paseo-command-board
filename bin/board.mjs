#!/usr/bin/env node
// The board's standing work from a terminal: specialists, routines (timer or webhook) and skills.
// It edits the same files the daemon reads (plugin-data/<plugin>/{specialists,routines}.json, skills/),
// so changes apply on the daemon's next read; no restart.
//
//   node bin/board.mjs specialists list
//   node bin/board.mjs specialists add <slug> --name "Security alerts" [--description "..."] [--instructions-file path] [--model claude/opus] [--allow-tool WebSearch]...
//   node bin/board.mjs specialists pause|resume <slug>
//   node bin/board.mjs routines list
//   node bin/board.mjs routines add <id> --name "..." --target specialist:<slug>|schedule:<id> (--every <min> | --cron "<5 fields>" | --webhook [--debounce <s>]) [--prompt "..."]
//   node bin/board.mjs routines url|rotate|enable|disable|remove|test <id>
//   node bin/board.mjs skills list | show <slug> | approve|reject|retire <slug>
//
// Agents have no tool for any of this; it is yours.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PLUGIN_DATA = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data");
// plugin-data/control-room, or plugin-data/better-paseo for installs from before the rename.
const PLUGIN_ID = process.env.BOARD_PLUGIN_ID || (existsSync(join(PLUGIN_DATA, "better-paseo")) ? "better-paseo" : "control-room");
const DATA = join(PLUGIN_DATA, PLUGIN_ID);
const PORT = Number(process.env.BOARD_WEBHOOK_PORT) || 47391;
const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;

const die = (message) => { console.error(message); process.exit(1); };
const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } };
const writeJson = (path, value) => {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
};
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function flags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) { out._.push(arg); continue; }
    const key = arg.slice(2);
    const next = args[i + 1];
    const value = next === undefined || next.startsWith("--") ? true : (i++, next);
    if (key === "allow-tool") (out[key] ??= []).push(value);
    else out[key] = value;
  }
  return out;
}

const [area, action, ...rest] = process.argv.slice(2);
const opts = flags(rest);
const id = opts._[0];
const needId = () => { if (!id || !SLUG.test(id)) die("Give a slug: lowercase letters, digits and dashes."); return id; };

// ── specialists ─────────────────────────────────────────────────────────────
if (area === "specialists") {
  const path = join(DATA, "specialists.json");
  const file = readJson(path, { specialists: [] });
  const list = file.specialists;
  if (action === "list") {
    if (!list.length) console.log("No specialists yet.");
    for (const s of list) console.log(`${s.slug}\t${s.name}${s.paused ? " (paused)" : ""}\t${s.agentId ? `agent ${s.agentId.slice(0, 8)}` : "not started"}\t${s.description ?? ""}`);
  } else if (action === "add") {
    const slug = needId();
    if (typeof opts.name !== "string") die("--name is required.");
    const before = list.find((s) => s.slug === slug);
    const instructions = typeof opts["instructions-file"] === "string" ? readFileSync(opts["instructions-file"], "utf8") : typeof opts.instructions === "string" ? opts.instructions : before?.instructions ?? "";
    const next = {
      slug, name: opts.name,
      description: typeof opts.description === "string" ? opts.description : before?.description ?? "",
      instructions,
      provider: before?.provider ?? "claude",
      model: typeof opts.model === "string" ? opts.model : before?.model ?? null,
      skills: before?.skills ?? [],
      allowedTools: opts["allow-tool"] ?? before?.allowedTools ?? [],
      paused: before?.paused ?? false,
      agentId: before?.agentId ?? null, workspaceId: before?.workspaceId ?? null, createdAt: before?.createdAt ?? null,
    };
    writeJson(path, { specialists: before ? list.map((s) => (s.slug === slug ? next : s)) : [...list, next] });
    console.log(`${before ? "Updated" : "Added"} ${slug}. It starts on its first job (the Assistant, a routine, or Open on the board).${before?.agentId ? " A running agent keeps its old instructions and permissions until you archive it." : ""}`);
  } else if (action === "pause" || action === "resume") {
    const slug = needId();
    if (!list.some((s) => s.slug === slug)) die(`No specialist ${slug}.`);
    writeJson(path, { specialists: list.map((s) => (s.slug === slug ? { ...s, paused: action === "pause" } : s)) });
    console.log(`${slug} ${action === "pause" ? "paused" : "resumed"}.`);
  } else die("specialists list | add | pause | resume");

// ── routines ────────────────────────────────────────────────────────────────
} else if (area === "routines") {
  const path = join(DATA, "routines.json");
  const list = readJson(path, { routines: [] }).routines;
  const find = () => list.find((r) => r.id === needId()) ?? die(`No routine ${id}.`);
  const url = (r) => (r.trigger.kind === "webhook" && r.secret ? `http://127.0.0.1:${PORT}/hooks/${r.id}/${r.secret}` : null);
  const save = (next) => writeJson(path, { routines: next });
  if (action === "list") {
    if (!list.length) console.log("No routines yet.");
    for (const r of list) {
      const when = r.trigger.kind === "every" ? `every ${r.trigger.minutes} min` : r.trigger.kind === "cron" ? `cron ${r.trigger.expression}` : `webhook (debounce ${r.trigger.debounceSeconds}s)`;
      const target = r.target.kind === "specialist" ? `specialist ${r.target.slug}` : `schedule ${r.target.scheduleId}`;
      const last = r.runs?.[0];
      console.log(`${r.id}\t${r.enabled ? "on" : "off"}\t${when} → ${target}\t${last ? `last ${last.at} ${last.ok ? "ok" : "FAILED"}: ${last.note}` : "never ran"}`);
    }
  } else if (action === "add") {
    const rid = needId();
    if (typeof opts.name !== "string") die("--name is required.");
    const [kind, ref] = String(opts.target ?? "").split(":");
    const target = kind === "specialist" && SLUG.test(ref ?? "") ? { kind: "specialist", slug: ref } : kind === "schedule" && /^[A-Za-z0-9_-]{1,64}$/.test(ref ?? "") ? { kind: "paseo-schedule", scheduleId: ref } : die("--target specialist:<slug> or schedule:<id>");
    const trigger = opts.every ? { kind: "every", minutes: Math.max(5, Number(opts.every)) }
      : typeof opts.cron === "string" ? { kind: "cron", expression: opts.cron }
      : opts.webhook ? { kind: "webhook", debounceSeconds: opts.debounce === undefined ? 30 : Number(opts.debounce) }
      : die("--every <min>, --cron \"<expr>\" or --webhook");
    const before = list.find((r) => r.id === rid);
    const next = {
      id: rid, name: opts.name, trigger, target,
      prompt: typeof opts.prompt === "string" ? opts.prompt : before?.prompt ?? "",
      enabled: before?.enabled ?? true,
      secret: trigger.kind === "webhook" ? before?.secret ?? randomBytes(24).toString("hex") : null,
      lastRunAt: before?.lastRunAt ?? null, runs: before?.runs ?? [],
    };
    save(before ? list.map((r) => (r.id === rid ? next : r)) : [...list, next]);
    console.log(`${before ? "Updated" : "Added"} ${rid}.${url(next) ? `\nWebhook (this computer only): POST ${url(next)}` : ""}`);
  } else if (action === "url") {
    console.log(url(find()) ?? "Not a webhook routine.");
  } else if (action === "rotate") {
    const r = find();
    if (r.trigger.kind !== "webhook") die("Not a webhook routine.");
    const next = { ...r, secret: randomBytes(24).toString("hex") };
    save(list.map((x) => (x.id === r.id ? next : x)));
    console.log(`New URL: ${url(next)}`);
  } else if (action === "enable" || action === "disable") {
    const r = find();
    save(list.map((x) => (x.id === r.id ? { ...x, enabled: action === "enable" } : x)));
    console.log(`${r.id} ${action}d.`);
  } else if (action === "remove") {
    const r = find();
    save(list.filter((x) => x.id !== r.id));
    console.log(`Removed ${r.id}.`);
  } else if (action === "test") {
    const r = find();
    const target = url(r) ?? die("Not a webhook routine.");
    const res = await fetch(target, { method: "POST", headers: { "content-type": "application/json", "x-board-event": "test" }, body: JSON.stringify({ test: true, at: new Date().toISOString() }) }).catch((error) => die(`The daemon's listener did not answer (${error.cause?.code ?? error.message}). Is the board loaded?`));
    console.log(`${res.status} ${await res.text()}`);
  } else die("routines list | add | url | rotate | enable | disable | remove | test");

// ── skills ──────────────────────────────────────────────────────────────────
} else if (area === "skills") {
  const dir = join(DATA, "skills");
  const indexPath = join(dir, "index.json");
  const skills = readJson(indexPath, { skills: [] }).skills;
  const file = (slug, which) => join(dir, slug, which === "proposed" ? "SKILL.proposed.md" : "SKILL.md");
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const find = () => skills.find((s) => s.slug === needId()) ?? die(`No skill ${id}.`);
  const save = (next) => writeJson(indexPath, { skills: skills.map((s) => (s.slug === next.slug ? { ...next, updatedAt: new Date().toISOString() } : s)) });
  if (action === "list") {
    if (!skills.length) console.log("No skills yet. Agents propose them with /learn (board_learn).");
    for (const s of skills) {
      const current = read(file(s.slug, "approved"));
      const active = s.status === "approved" && current !== null && sha256(current) === s.approvedSha;
      console.log(`${s.slug}\t${active ? "active" : s.status === "approved" ? "changed since approval (off)" : s.status}${s.pending ? " · proposal waiting" : ""}\t${s.description}`);
    }
  } else if (action === "show") {
    const s = find();
    console.log(read(file(s.slug, "proposed")) ?? read(file(s.slug, "approved")) ?? "(no file)");
  } else if (action === "approve") {
    const s = find();
    const proposed = read(file(s.slug, "proposed"));
    if (proposed !== null) {
      renameSync(file(s.slug, "proposed"), file(s.slug, "approved"));
      save({ ...s, status: "approved", approvedSha: sha256(proposed), pending: false });
    } else {
      const current = read(file(s.slug, "approved")) ?? die("Nothing to approve.");
      save({ ...s, status: "approved", approvedSha: sha256(current) });
    }
    console.log(`Approved ${s.slug}: agents get it from their next session.`);
  } else if (action === "reject") {
    const s = find();
    rmSync(file(s.slug, "proposed"), { force: true });
    save({ ...s, pending: false, status: s.approvedSha ? s.status : "rejected" });
    console.log(`Rejected the proposal for ${s.slug}.`);
  } else if (action === "retire") {
    const s = find();
    save({ ...s, status: "rejected", approvedSha: null });
    console.log(`Retired ${s.slug}: no agent gets it.`);
  } else die("skills list | show | approve | reject | retire");
} else {
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("//")).map((line) => line.slice(3)).join("\n"));
}
