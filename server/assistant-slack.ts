import { readFile, stat } from "node:fs/promises";
import type { OutboxFile } from "../shared/assistant-rpc";
import { plainSlackText, slackApi, slackPath, type SlackCall } from "./slack";

/**
 * This fork: the Assistant's Slack, with the board's own user token
 * (`slack.json`, written by the Slack inbox). It finds people and channels,
 * reads and searches; sending happens only from the board's outbox
 * (`server/assistant-outbox.ts`), after the person pressed Send.
 */

const DIRECTORY_MS = 10 * 60_000;
const PAGES = 10;
const TEXT_CHARS = 1_500;

/** The user scope each Slack method needs, for a clear message when the token lacks it. */
const SCOPES: Record<string, string> = {
  "chat.postMessage": "chat:write",
  "files.getUploadURLExternal": "files:write",
  "files.completeUploadExternal": "files:write",
  "users.list": "users:read",
  "users.info": "users:read",
  "conversations.list": "channels:read (and groups:read, im:read, mpim:read)",
  "conversations.open": "im:write",
  "conversations.history": "channels:history (and groups:history, im:history, mpim:history)",
  "conversations.replies": "channels:history (and groups:history, im:history, mpim:history)",
  "search.messages": "search:read",
};

/** Slack's error as the person can act on it: a missing scope names the scope to add. */
export function slackErrorText(method: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/missing_scope|not_allowed_token_type/.test(message)) {
    const scope = SCOPES[method] ?? "the needed";
    return `Slack refused ${method}: the board's Slack token lacks the ${scope} user scope. Add ${scope} under User Token Scopes in your Slack app (api.slack.com/apps), reinstall the app, and connect Slack on the board again with the new token.`;
  }
  if (/invalid_auth|token_revoked|account_inactive|not_authed/.test(message)) return "Slack no longer accepts the board's token: connect Slack again from the board's Slack column.";
  return message;
}

interface SlackUser {
  id: string;
  name: string;
  realName: string;
  displayName: string;
}

interface SlackChannel {
  id: string;
  name: string;
  /** A DM's other person. */
  user: string | null;
  kind: "channel" | "dm" | "group";
}

export interface SlackTarget {
  channel: string;
  label: string;
}

type RawUser = { id: string; name?: string; deleted?: boolean; is_bot?: boolean; real_name?: string; profile?: { display_name?: string; real_name?: string } };
type RawChannel = { id: string; name?: string; user?: string; is_im?: boolean; is_mpim?: boolean };

const lower = (text: string) => text.trim().toLowerCase();

export function personName(user: Pick<SlackUser, "realName" | "displayName" | "name">): string {
  return user.realName || user.displayName || user.name;
}

/**
 * The people a name points at: a handle, display or real name that is the
 * name, or has it as a whole word ("dana" is both Dana and Dana Levi, so it
 * is ambiguous); else names that start with it, else names that contain it.
 */
export function matchPeople(users: readonly SlackUser[], query: string): SlackUser[] {
  const wanted = lower(query.replace(/^@/, ""));
  if (!wanted) return [];
  // "@handle" is that handle when someone has it.
  const handle = query.trim().startsWith("@") ? users.filter((user) => lower(user.name) === wanted) : [];
  if (handle.length === 1) return handle;
  const names = (user: SlackUser) => [user.name, user.displayName, user.realName].map(lower).filter(Boolean);
  const strong = users.filter((user) => names(user).some((name) => name === wanted || name.split(/[\s._-]+/).includes(wanted)));
  if (strong.length) return strong;
  const starts = users.filter((user) => names(user).some((name) => name.startsWith(wanted)));
  if (starts.length) return starts;
  return users.filter((user) => names(user).some((name) => name.includes(wanted)));
}

export async function readSlackToken(path = slackPath()): Promise<{ token: string | null; teamUrl: string | null; userId: string | null }> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as { token?: unknown; teamUrl?: unknown; userId?: unknown };
    return {
      token: typeof parsed.token === "string" && parsed.token ? parsed.token : null,
      teamUrl: typeof parsed.teamUrl === "string" && parsed.teamUrl ? parsed.teamUrl : null,
      userId: typeof parsed.userId === "string" && parsed.userId ? parsed.userId : null,
    };
  } catch {
    return { token: null, teamUrl: null, userId: null };
  }
}

/** Uploads are read into memory: kept to a sane size. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

type Upload = (url: string, bytes: Uint8Array) => Promise<{ ok: boolean; status: number }>;
const uploadBytes: Upload = (url, bytes) => fetch(url, { method: "POST", body: new Blob([bytes as Uint8Array<ArrayBuffer>]), signal: AbortSignal.timeout(5 * 60_000) });

export function createAssistantSlack(options: { call?: SlackCall; credentials?: () => ReturnType<typeof readSlackToken>; now?: () => number; upload?: Upload } = {}) {
  const call = options.call ?? slackApi;
  const upload = options.upload ?? uploadBytes;
  const credentials = options.credentials ?? (() => readSlackToken());
  const now = options.now ?? Date.now;
  let users: { at: number; list: SlackUser[] } | null = null;
  let channels: { at: number; list: SlackChannel[] } | null = null;

  const token = async (): Promise<string> => {
    const found = (await credentials()).token;
    if (!found) throw new Error("Slack is not connected on the board: the person connects it from the board's Slack column.");
    return found;
  };

  const api = async (method: string, params: Record<string, string | number | boolean>): Promise<Record<string, unknown>> => {
    try {
      return await call(method, await token(), params);
    } catch (error) {
      throw new Error(slackErrorText(method, error));
    }
  };

  /** Every page of a list method, up to `PAGES`. */
  async function pages<Item>(method: string, params: Record<string, string | number | boolean>, key: string): Promise<Item[]> {
    const out: Item[] = [];
    let cursor = "";
    for (let page = 0; page < PAGES; page++) {
      const result = await api(method, { ...params, limit: 200, ...(cursor ? { cursor } : {}) });
      out.push(...((result[key] as Item[] | undefined) ?? []));
      cursor = String((result.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
      if (!cursor) break;
    }
    return out;
  }

  async function directory(): Promise<SlackUser[]> {
    if (users && now() - users.at < DIRECTORY_MS) return users.list;
    const raw = await pages<RawUser>("users.list", {}, "members");
    const list = raw.filter((user) => !user.deleted && !user.is_bot && user.id !== "USLACKBOT").map((user) => ({
      id: user.id,
      name: user.name ?? "",
      realName: user.profile?.real_name || user.real_name || "",
      displayName: user.profile?.display_name ?? "",
    }));
    users = { at: now(), list };
    return list;
  }

  async function conversations(): Promise<SlackChannel[]> {
    if (channels && now() - channels.at < DIRECTORY_MS) return channels.list;
    let raw: RawChannel[];
    try {
      raw = await pages<RawChannel>("conversations.list", { types: "public_channel,private_channel,mpim,im", exclude_archived: true }, "channels");
    } catch {
      // A token without im:read or groups:read still lists public channels.
      raw = await pages<RawChannel>("conversations.list", { types: "public_channel", exclude_archived: true }, "channels").catch(() => []);
    }
    const list = raw.map((channel): SlackChannel => ({
      id: channel.id,
      name: channel.name ?? "",
      user: channel.user ?? null,
      kind: channel.is_im ? "dm" : channel.is_mpim ? "group" : "channel",
    }));
    channels = { at: now(), list };
    return list;
  }

  async function nameOf(id: string): Promise<string> {
    const user = (await directory().catch(() => [])).find((entry) => entry.id === id);
    return user ? personName(user) : id;
  }

  /** The DM with a person: the listed one, else Slack opens it, else the user id (Slack posts to the DM). */
  async function directMessage(user: SlackUser): Promise<SlackTarget> {
    const label = `DM with ${personName(user)}${user.name ? ` (@${user.name})` : ""}`;
    const listed = (await conversations().catch(() => [])).find((channel) => channel.kind === "dm" && channel.user === user.id);
    if (listed) return { channel: listed.id, label };
    try {
      const opened = await api("conversations.open", { users: user.id });
      const id = (opened.channel as { id?: string } | undefined)?.id;
      if (id) return { channel: id, label };
    } catch {
      // No im:write: chat.postMessage takes the user id as the DM.
    }
    return { channel: user.id, label };
  }

  /**
   * Where `to` points: a conversation id, a user id, "#channel", "@handle" or a
   * person's name. Several people with that name is an error naming them.
   */
  async function resolve(to: string): Promise<SlackTarget> {
    const text = to.trim();
    if (!text) throw new Error("Say who or where: a person's name, @handle, #channel, or an id.");
    if (/^[CDG][A-Z0-9]{6,}$/.test(text)) {
      const channel = (await conversations().catch(() => [])).find((entry) => entry.id === text);
      if (channel?.kind === "dm" && channel.user) return { channel: text, label: `DM with ${await nameOf(channel.user)}` };
      return { channel: text, label: channel?.name ? `#${channel.name}` : text };
    }
    if (/^[UW][A-Z0-9]{6,}$/.test(text)) {
      const user = (await directory()).find((entry) => entry.id === text);
      if (!user) throw new Error(`No Slack user ${text}.`);
      return directMessage(user);
    }
    const channelNamed = async (name: string) => (await conversations()).find((entry) => entry.kind === "channel" && lower(entry.name) === lower(name));
    if (text.startsWith("#")) {
      const channel = await channelNamed(text.slice(1));
      if (!channel) throw new Error(`No channel ${text} that the board's Slack account can see.`);
      return { channel: channel.id, label: `#${channel.name}` };
    }
    const people = matchPeople(await directory(), text);
    if (people.length === 1) return directMessage(people[0]!);
    if (people.length > 1) {
      const names = people.slice(0, 6).map((user) => `${personName(user)} (@${user.name})`).join(", ");
      throw new Error(`Several people match "${text}": ${names}. Use their @handle.`);
    }
    if (!text.startsWith("@")) {
      const channel = await channelNamed(text);
      if (channel) return { channel: channel.id, label: `#${channel.name}` };
    }
    throw new Error(`No Slack person or channel matches "${text}".`);
  }

  /** A DM given as a person's id: uploads need the conversation id. */
  async function conversationId(channel: string): Promise<string> {
    if (!/^[UW][A-Z0-9]{6,}$/.test(channel)) return channel;
    const opened = await api("conversations.open", { users: channel });
    const id = (opened.channel as { id?: string } | undefined)?.id;
    if (!id) throw new Error("Slack didn't open the DM for the upload.");
    return id;
  }

  async function postFiles(channel: string, text: string, threadTs: string | null, files: readonly OutboxFile[]) {
    const target = await conversationId(channel);
    const uploaded: Array<{ id: string; title: string }> = [];
    for (const file of files) {
      const info = await stat(file.path).catch(() => null);
      if (!info?.isFile()) throw new Error(`The attachment ${file.name} is gone: ${file.path}`);
      if (info.size > MAX_FILE_BYTES) throw new Error(`The attachment ${file.name} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
      const bytes = await readFile(file.path);
      const ticket = await api("files.getUploadURLExternal", { filename: file.name, length: bytes.length });
      const url = String(ticket.upload_url ?? "");
      const id = String(ticket.file_id ?? "");
      if (!url || !id) throw new Error("Slack gave no upload address.");
      const response = await upload(url, bytes);
      if (!response.ok) throw new Error(`Slack refused the upload of ${file.name} (${response.status}).`);
      uploaded.push({ id, title: file.name });
    }
    await api("files.completeUploadExternal", { files: JSON.stringify(uploaded), channel_id: target, ...(text ? { initial_comment: text } : {}), ...(threadTs ? { thread_ts: threadTs } : {}) });
    const base = (await credentials()).teamUrl;
    const permalink = base ? `${base.replace(/\/?$/, "/")}archives/${target}${threadTs ? `/p${threadTs.replace(".", "")}` : ""}` : null;
    return { ts: "", channel: target, permalink };
  }

  type Message = { user?: string; username?: string; bot_id?: string; text?: string; ts: string; thread_ts?: string; reply_count?: number };

  return {
    resolve,
    async search(query: string, limit = 20) {
      const result = await api("search.messages", { query, sort: "timestamp", sort_dir: "desc", count: Math.min(100, Math.max(1, limit)) });
      const matches = ((result.messages as { matches?: Array<Message & { permalink?: string; channel?: { id: string; name?: string; is_im?: boolean; is_mpim?: boolean } }> } | undefined)?.matches ?? []);
      const known = new Map((await directory().catch(() => [])).map((user) => [user.id, personName(user)]));
      return matches.slice(0, limit).map((match) => ({
        where: match.channel?.is_im ? "DM" : match.channel?.is_mpim ? "group DM" : `#${match.channel?.name ?? match.channel?.id ?? "?"}`,
        channel_id: match.channel?.id ?? null,
        from: (match.user && known.get(match.user)) || match.username || match.user || "someone",
        text: plainSlackText(match.text ?? "", known).slice(0, TEXT_CHARS),
        ts: match.ts,
        at: new Date(Number(match.ts) * 1000).toISOString(),
        permalink: match.permalink ?? null,
      }));
    },
    async read(conversation: string, limit = 20, threadTs?: string) {
      const target = await resolve(conversation);
      const result = threadTs
        ? await api("conversations.replies", { channel: target.channel, ts: threadTs, limit: Math.min(200, Math.max(1, limit)) })
        : await api("conversations.history", { channel: target.channel, limit: Math.min(200, Math.max(1, limit)) });
      const messages = ((result.messages as Message[] | undefined) ?? []).slice(0, limit);
      const known = new Map((await directory().catch(() => [])).map((user) => [user.id, personName(user)]));
      // Slack lists history newest first and a thread oldest first: both read oldest first here.
      const ordered = threadTs ? messages : [...messages].reverse();
      return {
        where: target.label,
        channel_id: target.channel,
        messages: ordered.map((message) => ({
          from: (message.user && known.get(message.user)) || message.username || message.user || (message.bot_id ? "a bot" : "someone"),
          text: plainSlackText(message.text ?? "", known).slice(0, TEXT_CHARS),
          ts: message.ts,
          at: new Date(Number(message.ts) * 1000).toISOString(),
          ...(message.thread_ts && message.thread_ts !== message.ts ? { thread_ts: message.thread_ts } : {}),
          ...(message.reply_count ? { replies: message.reply_count } : {}),
        })),
      };
    },
    /**
     * Posts as the person. Only the outbox calls this, after they pressed Send.
     * With files, each is uploaded (Slack's external upload) and shared in one
     * message whose text is `text`; until that last step nothing shows in Slack.
     */
    async post(channel: string, text: string, threadTs: string | null, files: readonly OutboxFile[] = []): Promise<{ ts: string; channel: string; permalink: string | null }> {
      if (files.length) return postFiles(channel, text, threadTs, files);
      const result = await api("chat.postMessage", { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
      const ts = String(result.ts ?? "");
      const posted = String(result.channel ?? channel);
      const base = (await credentials()).teamUrl;
      const permalink = base && ts ? `${base.replace(/\/?$/, "/")}archives/${posted}/p${ts.replace(".", "")}${threadTs ? `?thread_ts=${threadTs}&cid=${posted}` : ""}` : null;
      return { ts, channel: posted, permalink };
    },
  };
}
export type AssistantSlack = ReturnType<typeof createAssistantSlack>;
