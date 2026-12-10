import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { CALENDAR_ENV } from "./calendar";
import { slackPath } from "./slack";

/**
 * This fork: the Assistant's CONNECTIONS.md (`server/assistant-memory.ts`
 * keeps it in the Assistant's home). What it can reach: the board's Slack and
 * whether its token may post (chat:write), the calendar, the Keys panel's key
 * names, its board tools and the MCP servers Claude Code gives it. Written by
 * the server, never by the model. Names only: no key value, value hint, token,
 * server URL, command or header ever reaches the file.
 */

export interface ConnectionsInput {
  slack: { connected: boolean; team: string | null; user: string | null; chatWrite: boolean | null; filesWrite?: boolean | null };
  calendar: { connected: boolean };
  keys: Array<{ name: string; envVar: string; service: string; note: string; works: boolean | null }>;
  tools: Array<{ name: string; description: string }>;
  mcpServers: Array<{ name: string; type: string; scope: string }>;
}

/** Text that looks like a secret value: a known token shape, a key=value secret, or a long random-looking run. */
export function looksSecret(text: string): boolean {
  const shapes = [
    /\bsk-[A-Za-z0-9_-]{16,}/,
    /\bxox[abposre]-[A-Za-z0-9-]{8,}/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/,
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    /\bAIza[0-9A-Za-z_-]{30,}/,
    /\bglpat-[A-Za-z0-9_-]{16,}|\bnpm_[A-Za-z0-9]{30,}|\bhf_[A-Za-z0-9]{30,}|\blin_(?:api|oauth)_[A-Za-z0-9]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY/,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{6,}@/i,
    /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
    /\/calendar\/ical\/[^\s]*\/private-/i,
  ];
  if (shapes.some((shape) => shape.test(text))) return true;
  // "password: hunter2", "the token is 9f8e…": a value after a secret's name.
  for (const match of text.matchAll(/(?:password|passwd|passcode|secret|token|api[_ -]?key|private[_ -]?key)\s*(?:is|=|:)\s*["'`]?([^\s"'`]+)/gi)) {
    const value = match[1]!;
    if ((value.length >= 6 && /[0-9]/.test(value)) || value.length >= 20) return true;
  }
  // A long run of letters and digits mixed, like a key or a private link's id; NAME_LIKE_THIS_2026 is a name.
  for (const run of text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? []) {
    const parts = run.split(/[-_]/);
    if (parts.length >= 3 && parts.every((part) => part.length <= 12)) continue;
    if (/[0-9]/.test(run) && /[A-Za-z]/.test(run)) return true;
  }
  return false;
}

const oneLine = (text: string, size: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > size ? `${flat.slice(0, size - 1)}…` : flat;
};
const firstSentence = (text: string) => oneLine(text.split(/(?<=[.:])\s/)[0] ?? text, 140);

/** The file's text. Every free-text field is dropped when it looks like a secret. */
export function renderConnections(input: ConnectionsInput, today: string): string {
  const safe = (text: string, size = 120) => (looksSecret(text) ? "" : oneLine(text, size));
  const lines = [
    "# Connections",
    "",
    `What you can reach, as the board last saw it (${today}). The board rewrites this file; don't edit it.`,
    "",
    "## Slack",
  ];
  if (!input.slack.connected) {
    lines.push("- Not connected. The person connects it from the board's Slack column (a user token).");
  } else {
    const who = [safe(input.slack.user ?? "", 60), safe(input.slack.team ?? "", 60)].filter(Boolean);
    lines.push(`- Connected${who.length === 2 ? ` as ${who[0]} in ${who[1]}` : who.length ? ` (${who[0]})` : ""}: board_slack_search and board_slack_read work.`);
    lines.push(input.slack.chatWrite === true
      ? "- chat:write: yes. Drafts from board_slack_send can be sent once the person presses Send."
      : input.slack.chatWrite === false
        ? "- chat:write: missing. Drafts can't be sent until the person adds the chat:write user scope and reconnects."
        : "- chat:write: unknown (Slack didn't say). Drafts still wait for the person's Send.");
    if (input.slack.filesWrite === true) lines.push("- files:write: yes. Drafts can carry files (board_slack_send `files`), uploaded on Send.");
    else if (input.slack.filesWrite === false) lines.push("- files:write: missing. A draft with files fails on Send until the person adds the files:write user scope and reconnects.");
  }
  lines.push("", "## Calendar");
  lines.push(input.calendar.connected
    ? "- Google Calendar (secret iCal address) connected: board_calendar_today reads today and tomorrow; events are drafts the person saves."
    : "- Not connected. The person adds the calendar's secret iCal address from the Today strip.");
  lines.push("", "## Keys panel");
  const keys = input.keys.filter((key) => key.envVar !== CALENDAR_ENV);
  if (!keys.length) {
    lines.push("- No keys saved.");
  } else {
    lines.push("Names only; values stay in the macOS Keychain. Never print, copy or store a value.");
    for (const key of [...keys].sort((left, right) => left.envVar.localeCompare(right.envVar))) {
      const note = safe(key.note, 100);
      const state = key.works === true ? "works" : key.works === false ? "last test failed" : null;
      const extra = [key.service !== "other" ? safe(key.service, 30) : "", state ?? "", note].filter(Boolean).join("; ");
      lines.push(`- ${safe(key.envVar, 60) || "(unnamed)"}${key.name && key.name !== key.envVar ? ` (${safe(key.name, 60)})` : ""}${extra ? `: ${extra}` : ""}`);
    }
  }
  lines.push("", "## Board tools", "Yours on the board's own MCP server, pre-approved:");
  for (const tool of input.tools) lines.push(`- ${tool.name}: ${safe(firstSentence(tool.description), 140)}`);
  lines.push("", "## MCP servers");
  if (!input.mcpServers.length) {
    lines.push("- None configured for you besides the board's (paseo).");
  } else {
    for (const server of input.mcpServers) lines.push(`- ${safe(server.name, 60)} (${safe(server.type, 20) || "stdio"}, ${server.scope})`);
    lines.push("Using a tool from these asks the person first.");
  }
  lines.push("- claude.ai connectors on the person's account show up as mcp__claude_ai_* tools; they ask first too.");
  return `${lines.join("\n")}\n`;
}

type ScopeFetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

/** The MCP servers Claude Code gives a session in `home`: user scope, its local scope and its `.mcp.json`. Names and types only. */
export async function mcpServersFor(home: string, userHome: string = homedir()): Promise<ConnectionsInput["mcpServers"]> {
  const out: ConnectionsInput["mcpServers"] = [];
  const add = (servers: unknown, scope: string) => {
    if (!servers || typeof servers !== "object") return;
    for (const [name, config] of Object.entries(servers as Record<string, unknown>)) {
      if (out.some((server) => server.name === name)) continue;
      const type = config && typeof config === "object" && typeof (config as { type?: unknown }).type === "string" ? (config as { type: string }).type : "stdio";
      out.push({ name, type, scope });
    }
  };
  const json = async (path: string) => { try { return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>; } catch { return null; } };
  const [user, project] = await Promise.all([json(join(userHome, ".claude.json")), json(join(home, ".mcp.json"))]);
  add((user?.projects as Record<string, { mcpServers?: unknown }> | undefined)?.[home]?.mcpServers, "local");
  add(project?.mcpServers, "project");
  add(user?.mcpServers, "user");
  return out;
}

/**
 * Gathers the input from the board's own files. `chatWrite` comes from
 * Slack's auth.test scope header, asked at most every few hours per token.
 */
export function createConnectionsGatherer(options: {
  home: string;
  keys: { list(): Promise<Array<{ name: string; envVar: string; service: string; note: string; test: { ok: boolean } | null }>> };
  tools: () => Array<{ name: string; description: string }>;
  slackFile?: string;
  userHome?: string;
  fetcher?: ScopeFetch;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? (fetch as unknown as ScopeFetch);
  let scopes: { token: string; at: number; granted: string[] | null } | null = null;
  const SCOPES_MS = 6 * 60 * 60_000;

  const granted = async (token: string): Promise<string[] | null> => {
    const id = createHash("sha256").update(token).digest("hex");
    if (scopes?.token === id && now() - scopes.at < SCOPES_MS) return scopes.granted;
    let result: string[] | null = null;
    try {
      const response = await fetcher("https://slack.com/api/auth.test", { method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
      const header = response.headers.get("x-oauth-scopes");
      const body = (await response.json().catch(() => null)) as { ok?: boolean } | null;
      if (header !== null && body?.ok === true) result = header.split(",").map((scope) => scope.trim());
    } catch {
      result = null;
    }
    scopes = { token: id, at: now(), granted: result };
    return result;
  };

  return async (): Promise<ConnectionsInput> => {
    type SlackFile = { token?: unknown; team?: unknown; user?: unknown };
    const slackFile = await readFile(options.slackFile ?? slackPath(), "utf8").then((text) => JSON.parse(text) as SlackFile | null, () => null);
    const token = typeof slackFile?.token === "string" && slackFile.token ? slackFile.token : null;
    const keys = await options.keys.list().catch(() => []);
    return {
      slack: {
        connected: token !== null,
        team: typeof slackFile?.team === "string" ? slackFile.team : null,
        user: typeof slackFile?.user === "string" ? slackFile.user : null,
        ...(await (async () => {
          const list = token ? await granted(token) : null;
          return { chatWrite: list ? list.includes("chat:write") : null, filesWrite: list ? list.includes("files:write") : null };
        })()),
      },
      calendar: { connected: keys.some((key) => key.envVar === CALENDAR_ENV) },
      keys: keys.map((key) => ({ name: key.name, envVar: key.envVar, service: key.service, note: key.note, works: key.test ? key.test.ok : null })),
      tools: options.tools(),
      mcpServers: await mcpServersFor(options.home, options.userHome),
    };
  };
}
