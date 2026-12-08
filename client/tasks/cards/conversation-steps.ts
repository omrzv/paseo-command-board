import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { isUndrawnCall } from "../../tools/undrawn-call";
import type { TasksLanguage } from "../i18n";
import type { ConversationRow } from "../data/conversation";

/**
 * This fork: what the details panel's conversation draws, in Chat Polish's
 * look. Each tool call is one quiet row (an icon, a verb in its state, the
 * command or file, a short detail, and the diff or output behind a press),
 * and the thoughts and tool calls between two replies fold into one row
 * ("Edited 1 file and ran 1 command") that opens to each step.
 *
 * Adapted from Chat Polish by Hieu Le (MIT, github.com/lthieu96/paseo-chat-polish):
 * `client/model.ts` (`toolData`, `describe`, `todoData`, `noticeData`),
 * `shared/diff.ts` (`diffLines`) and `client/steps.ts` (`stepRuns`,
 * `stepSummary`). Chat Polish reads the runs from each agent's followed
 * timeline inside the host's chat; here they come from the rows the feed
 * already holds.
 */

type Item<T extends AgentTimelineItem["type"]> = Extract<AgentTimelineItem, { type: T }>;
export type Tone = "muted" | "success" | "danger" | "warning" | "accent";

export type ToolRowDetail =
  | { kind: "output"; command?: string; cwd?: string; text: string }
  | { kind: "diff"; lines: DiffLine[] }
  | { kind: "list"; items: Array<{ icon?: string; text: string; tone?: Tone }> }
  | { kind: "text"; text: string }
  | { kind: "io"; input: string; output: string };

export interface ToolRowData {
  status: "running" | "completed" | "failed" | "canceled";
  icon: string;
  verb: string;
  target?: string;
  /** The target is a command or a path: drawn in the code face. */
  mono: boolean;
  meta?: string;
  metaTone?: Tone;
  error?: string;
  detail?: ToolRowDetail;
}

const MAX_LINES = 200;
const MAX_CHARS = 8000;

const EN = {
  running: "Running", ran: "Ran", reading: "Reading", read: "Read", editing: "Editing", edited: "Edited",
  writing: "Writing", wrote: "Wrote", searching: "Searching", searched: "Searched", searchingWeb: "Searching the web", searchedWeb: "Searched the web",
  fetching: "Fetching", fetched: "Fetched", calling: "Calling", called: "Called", canceled: "Canceled", failed: "failed",
  settingUp: "Setting up worktree", setUp: "Set up worktree", subAgent: "Agent", asking: "Asking", asked: "Asked",
  usingSkill: "Using skill", usedSkill: "Used skill", startingAgent: "Starting agent", startedAgent: "Started agent",
  findingTools: "Finding tools", foundTools: "Found tools", backgroundTask: "Background task", plan: "Plan",
  thinking: "Thinking", thought: "Thought", tasks: "Tasks", compacting: "Compacting the conversation", compacted: "Conversation compacted",
  input: "INPUT", output: "OUTPUT",
} as const;
const ZH: Record<keyof typeof EN, string> = {
  running: "正在运行", ran: "已运行", reading: "正在读取", read: "已读取", editing: "正在编辑", edited: "已编辑",
  writing: "正在写入", wrote: "已写入", searching: "正在搜索", searched: "已搜索", searchingWeb: "正在搜索网页", searchedWeb: "已搜索网页",
  fetching: "正在获取", fetched: "已获取", calling: "正在调用", called: "已调用", canceled: "已取消", failed: "失败",
  settingUp: "正在设置工作树", setUp: "已设置工作树", subAgent: "代理", asking: "正在提问", asked: "已提问",
  usingSkill: "正在使用技能", usedSkill: "已使用技能", startingAgent: "正在启动代理", startedAgent: "已启动代理",
  findingTools: "正在查找工具", foundTools: "已查找工具", backgroundTask: "后台任务", plan: "计划",
  thinking: "思考中", thought: "已思考", tasks: "任务", compacting: "正在压缩对话", compacted: "对话已压缩",
  input: "输入", output: "输出",
};
export type StepWord = keyof typeof EN;
export const stepWord = (lang: TasksLanguage, key: StepWord): string => (lang === "zh" ? ZH : EN)[key];

const clipLines = (text: string) => {
  const lines = text.replace(/\s+$/, "").split("\n");
  const kept = lines.length > MAX_LINES ? [`… ${lines.length - MAX_LINES} earlier lines`, ...lines.slice(-MAX_LINES)] : lines;
  const joined = kept.join("\n");
  return joined.length > MAX_CHARS ? "…" + joined.slice(-MAX_CHARS) : joined;
};

export function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 3 ? "…/" + parts.slice(-3).join("/") : path;
}

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";
const stringify = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "");

/** "AskUserQuestion", "create_agent" → "Ask user question", "Create agent". */
export const readable = (name: string): string => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[._\s-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The text inside a provider error: `message`, a tool result's `content`, else compact JSON. */
function errorBody(error: unknown): string | undefined {
  if (error == null) return undefined;
  if (typeof error === "string") return error;
  const e = error as { message?: unknown; content?: unknown; error?: unknown };
  if (typeof e.message === "string") return e.message;
  if (typeof e.content === "string") return e.content;
  if (Array.isArray(e.content)) {
    const text = e.content.map((block) => (block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : "")).join("\n");
    if (text.trim()) return text;
  }
  if (typeof e.error === "string") return e.error;
  return JSON.stringify(error);
}

function errorText(error: unknown): string | undefined {
  const line = errorBody(error)?.trim().split("\n").find((part) => part.trim())?.trim() ?? "";
  return line.length > 300 ? line.slice(0, 299) + "…" : line || undefined;
}

/** An MCP tool, "mcp__github__create_issue" (Claude) or "github.create_issue" (Codex). Paseo's own server goes unnamed. */
function mcpTool(name: string): { server?: string; tool: string } | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name) ?? /^([\w-]+)\.([\w.-]+)$/.exec(name);
  if (!match) return undefined;
  return { server: /^paseo/i.test(match[1]!) ? undefined : match[1]!, tool: readable(match[2]!) };
}

/** Built-in tools that come without a typed detail: icon, verb while running, verb once done. Keyed by name without separators. */
const NAMED: Record<string, [string, StepWord, StepWord]> = {
  askuserquestion: ["MessageCircleQuestion", "asking", "asked"],
  question: ["MessageCircleQuestion", "asking", "asked"],
  requestuserinput: ["MessageCircleQuestion", "asking", "asked"],
  toolsearch: ["Search", "findingTools", "foundTools"],
  notebookedit: ["Pencil", "editing", "edited"],
  webfetch: ["Globe", "fetching", "fetched"],
  applypatch: ["Pencil", "editing", "edited"],
  skill: ["Sparkles", "usingSkill", "usedSkill"],
  task: ["Bot", "startingAgent", "startedAgent"],
  agent: ["Bot", "startingAgent", "startedAgent"],
  terminal: ["SquareTerminal", "running", "ran"],
};
const named = (name: string) => NAMED[name.toLowerCase().replace(/[._\s-]+/g, "")];

/** A short target from a tool's input: the string itself, or its description, query, command, URL or path. */
function inputTarget(input: unknown): string | undefined {
  if (typeof input === "string") return firstLine(input) || undefined;
  if (!input || typeof input !== "object") return undefined;
  const fields = input as Record<string, unknown>;
  const value = [fields.description, fields.query, fields.command, fields.url, fields.file_path, fields.path, fields.pattern, fields.prompt, fields.skill].find((field) => typeof field === "string" && field.trim());
  return typeof value === "string" ? firstLine(value) : undefined;
}

export type DiffLine = { sign: " " | "+" | "-"; text: string; n?: number };

/** Diff rows with the new file's line number (the old file's for deletions) read from `@@` hunk headers. */
export function diffLines(detail: Extract<ToolCallDetail, { type: "edit" }>): DiffLine[] {
  if (!detail.unifiedDiff) {
    const lines = (text: string | undefined, sign: "+" | "-") => (text ? text.split("\n").map((line) => ({ sign, text: line })) : []);
    return [...lines(detail.oldString, "-"), ...lines(detail.newString, "+")];
  }
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of detail.unifiedDiff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("\\")) continue;
    const sign = line[0] === "+" || line[0] === "-" ? line[0] : " ";
    const n = sign === "-" ? oldNo++ : sign === "+" ? newNo++ : (oldNo++, newNo++);
    out.push({ sign, text: line.slice(1), n: n || undefined });
  }
  return out;
}

function describe(detail: ToolCallDetail, name: string, running: boolean, lang: TasksLanguage): Omit<ToolRowData, "status" | "error"> {
  const word = (now: StepWord, past: StepWord) => stepWord(lang, running ? now : past);
  switch (detail.type) {
    case "shell":
      return {
        icon: "SquareTerminal",
        verb: word("running", "ran"),
        target: firstLine(detail.command),
        mono: true,
        meta: detail.exitCode ? `exit ${detail.exitCode}` : undefined,
        metaTone: detail.exitCode ? "danger" : undefined,
        detail: { kind: "output", command: detail.command, cwd: detail.cwd, text: clipLines(detail.output ?? "") },
      };
    case "read":
      return {
        icon: "Eye",
        verb: word("reading", "read"),
        target: shortPath(detail.filePath),
        mono: true,
        meta: detail.offset != null && detail.limit != null ? `L${detail.offset}–${detail.offset + detail.limit}` : undefined,
      };
    case "edit": {
      const lines = diffLines(detail);
      const added = lines.filter((line) => line.sign === "+").length;
      const removed = lines.filter((line) => line.sign === "-").length;
      return {
        icon: "Pencil",
        verb: word("editing", "edited"),
        target: shortPath(detail.filePath),
        mono: true,
        meta: lines.length ? `+${added} −${removed}` : undefined,
        detail: lines.length ? { kind: "diff", lines: lines.slice(0, MAX_LINES) } : undefined,
      };
    }
    case "write":
      return {
        icon: "FilePlus",
        verb: word("writing", "wrote"),
        target: shortPath(detail.filePath),
        mono: true,
        meta: detail.content ? `+${detail.content.split("\n").length}` : undefined,
        metaTone: "success",
        detail: detail.content ? { kind: "diff", lines: detail.content.split("\n").slice(0, MAX_LINES).map((text, index) => ({ sign: "+" as const, text, n: index + 1 })) } : undefined,
      };
    case "search": {
      const web = detail.toolName === "web_search";
      const items = web
        ? (detail.webResults ?? []).map((result) => ({ text: `${result.title} — ${result.url.replace(/^https?:\/\//, "")}` }))
        : (detail.filePaths ?? []).map((path) => ({ text: shortPath(path) }));
      const meta = web
        ? detail.webResults && `${detail.webResults.length} results`
        : [detail.numMatches != null && `${detail.numMatches} matches`, detail.numFiles != null && `${detail.numFiles} files`].filter(Boolean).join(" · ");
      return {
        icon: web ? "Globe" : "Search",
        verb: word(web ? "searchingWeb" : "searching", web ? "searchedWeb" : "searched"),
        target: detail.query,
        mono: !web,
        meta: meta || undefined,
        detail: items.length
          ? { kind: "list", items: items.slice(0, 50) }
          : detail.content || detail.annotations?.length
            ? { kind: "text", text: clipLines(detail.content ?? detail.annotations!.join("\n")) }
            : undefined,
      };
    }
    case "fetch":
      return {
        icon: "Globe",
        verb: word("fetching", "fetched"),
        target: detail.url.replace(/^https?:\/\//, ""),
        mono: true,
        meta: [detail.code, detail.bytes != null && `${Math.max(1, Math.round(detail.bytes / 1024))} KB`].filter(Boolean).join(" · ") || undefined,
        detail: detail.result ? { kind: "text", text: clipLines(detail.result) } : undefined,
      };
    case "worktree_setup": {
      const done = detail.commands.filter((command) => command.status === "completed").length;
      return {
        icon: "GitBranch",
        verb: word("settingUp", "setUp"),
        target: detail.branchName,
        mono: true,
        meta: `${done} / ${detail.commands.length}`,
        detail: {
          kind: "list",
          items: detail.commands.map((command) => ({
            icon: command.status === "completed" ? "Check" : command.status === "failed" ? "X" : "LoaderCircle",
            tone: command.status === "completed" ? "success" : command.status === "failed" ? "danger" : "accent",
            text: command.command,
          })),
        },
      };
    }
    case "sub_agent": {
      const kind = detail.subAgentType ? detail.subAgentType[0]!.toUpperCase() + detail.subAgentType.slice(1) : undefined;
      const actions = detail.actions ?? [];
      return {
        icon: "Bot",
        verb: kind ? `${kind} ${stepWord(lang, "subAgent").toLowerCase()}` : stepWord(lang, "subAgent"),
        target: detail.description,
        mono: false,
        meta: actions.length ? `${actions.length} actions` : undefined,
        detail: actions.length
          ? { kind: "list", items: actions.slice(-20).map((action) => ({ text: action.summary ? `${action.toolName} ${action.summary}` : action.toolName })) }
          : detail.log
            ? { kind: "text", text: clipLines(detail.log) }
            : undefined,
      };
    }
    case "plain_text": {
      const text = detail.text ? { kind: "text" as const, text: clipLines(detail.text) } : undefined;
      const known = named(name);
      // The label is the subject (a skill's name, a command), never the verb.
      const target = detail.label && detail.label !== name ? firstLine(detail.label) : known && detail.text ? firstLine(detail.text) : undefined;
      if (known) return { icon: known[0], verb: word(known[1], known[2]), target, mono: known[0] === "SquareTerminal", detail: text };
      return { icon: "Wrench", verb: readable(name), target, mono: false, detail: text };
    }
    case "plan":
      return { icon: "Map", verb: stepWord(lang, "plan"), mono: false, detail: detail.text ? { kind: "text", text: clipLines(detail.text) } : undefined };
    case "unknown": {
      const io = detail.input != null || detail.output != null
        ? { kind: "io" as const, input: clipLines(stringify(detail.input)), output: clipLines(stringify(detail.output)) }
        : undefined;
      const known = named(name);
      if (known) return { icon: known[0], verb: word(known[1], known[2]), target: inputTarget(detail.input), mono: false, detail: io };
      const mcp = mcpTool(name);
      if (mcp) return { icon: "Blocks", verb: word("calling", "called"), target: mcp.server ? `${mcp.server} › ${mcp.tool}` : mcp.tool, mono: false, detail: io };
      return { icon: "Wrench", verb: word("calling", "called"), target: readable(name), mono: false, detail: io };
    }
  }
}

/** A tool call as one quiet row: icon, verb in its state, target, meta, and what opens under it. */
export function toolRowData(item: Item<"tool_call">, lang: TasksLanguage = "en"): ToolRowData {
  const base = item.name === "task_notification" && item.detail.type === "plain_text"
    ? { icon: "Bell", verb: stepWord(lang, "backgroundTask"), target: item.detail.label, mono: false, detail: item.detail.text ? { kind: "text" as const, text: clipLines(item.detail.text) } : undefined }
    : describe(item.detail, item.name, item.status === "running", lang);
  if (item.status === "canceled") return { ...base, status: "canceled", icon: "CircleSlash", verb: stepWord(lang, "canceled"), meta: undefined };
  if (item.status === "failed") {
    const body = errorBody(item.error) ?? "";
    // Claude reports a failed command as "Exit code N" and its output: shown as exit N and the output.
    const exit = item.detail.type === "shell" ? /^Exit code (\d+)\s*([\s\S]*)$/.exec(body.trim()) : null;
    if (exit && base.detail?.kind === "output") {
      const detail = base.detail.text ? base.detail : { ...base.detail, text: clipLines(exit[2] ?? "") };
      return { ...base, status: "failed", meta: `exit ${exit[1]}`, metaTone: "danger", detail };
    }
    return { ...base, status: "failed", meta: base.meta ?? stepWord(lang, "failed"), metaTone: "danger", error: errorText(item.error) };
  }
  return { ...base, status: item.status };
}

export type TodoStatus = "pending" | "in_progress" | "completed";

/** A todo update: each task's status (the active form of the one in progress) and that task. */
export function todoRowData(item: Item<"todo">): { items: Array<{ text: string; status: TodoStatus }>; active?: string } {
  const items = item.items.map((task) => {
    const status: TodoStatus = task.status ?? (task.completed ? "completed" : "pending");
    return { status, text: status === "in_progress" && task.activeForm ? task.activeForm : task.text };
  });
  return { items, active: items.find((task) => task.status === "in_progress")?.text };
}

/** A compaction as a divider's words. */
export function compactionText(item: Item<"compaction">, lang: TasksLanguage = "en"): { text: string; pulsing: boolean } {
  if (item.status === "loading") return { text: stepWord(lang, "compacting"), pulsing: true };
  const tokens = item.preTokens ? ` (${Math.round(item.preTokens / 1000)}k tokens)` : "";
  return { text: `${stepWord(lang, "compacted")}${tokens}`, pulsing: false };
}

const toolName = (item: Item<"tool_call">) => item.name.trim().replace(/[.\s-]+/g, "_").toLowerCase();
/** Todo-list calls: the host turns them into its todo items, so they are not steps of their own. */
const TODO_TOOLS = new Set(["todowrite", "todo_write", "update_plan"]);
/** Claude's task tools: the host drops them from its chat. */
const DROPPED_TOOLS = new Set(["taskcreate", "taskupdate", "tasklist"]);

/** A message from another agent, a heartbeat or a watched PR's update: it starts a turn, so it is never a step. */
export const isTurnTrigger = (item: AgentTimelineItem): boolean =>
  item.type === "tool_call" && (item.agentMessage !== undefined || ["agent_message", "heartbeat", "change_request_update"].includes(toolName(item)));

/** Rows the conversation does not draw at all, so they neither end a run nor stand on their own. */
export function isUndrawnRow(item: AgentTimelineItem): boolean {
  if (item.type === "plugin") return true;
  if (item.type === "reasoning") return !item.text.trim();
  if (item.type !== "tool_call") return false;
  return DROPPED_TOOLS.has(toolName(item)) || TODO_TOOLS.has(toolName(item)) || isSilentTool(toolName(item)) || isUndrawnCall(item);
}

/** This fork: the Assistant keeps its memory in the background (`server/assistant-memory.ts`); its chat never shows it. */
const isSilentTool = (name: string) => name === "board_memory" || name.endsWith("_board_memory");

/** A thought or a tool call: what folds into a run. Plans and turn triggers stand on their own. */
function isStep(item: AgentTimelineItem): boolean {
  if (item.type === "reasoning") return true;
  return item.type === "tool_call" && item.detail.type !== "plan" && !isTurnTrigger(item);
}

const todoKey = (item: Item<"todo">) => item.items.map((task) => `${task.status ?? (task.completed ? "completed" : "pending")} ${task.text}`).join("\n");

export type ConversationBlock =
  | { type: "row"; key: string; row: ConversationRow }
  /** Thoughts and tool calls between two replies; `ms` from its first step to what came after it, once something has. */
  | { type: "steps"; key: string; rows: ConversationRow[]; ms?: number };

const at = (row: ConversationRow | undefined) => {
  const time = row?.timestamp ? Date.parse(row.timestamp) : NaN;
  return Number.isFinite(time) ? time : undefined;
};

/**
 * The rows as the conversation draws them: each run of consecutive thoughts
 * and tool calls (todo updates join one but never make one) is one block of
 * steps, keyed by its first row so it keeps its place as it grows; a run of
 * one is drawn as that step. Anything else ends a run and stands on its own.
 */
export function conversationBlocks(rows: readonly ConversationRow[]): ConversationBlock[] {
  const blocks: ConversationBlock[] = [];
  let run: ConversationRow[] = [];
  let lastTodo: string | undefined;
  const close = (next: ConversationRow | undefined) => {
    const steps = run.filter((row) => row.item.type !== "todo");
    if (run.length >= 2 && steps.length > 0) {
      const start = at(run[0]);
      const end = at(next);
      blocks.push({ type: "steps", key: run[0]!.key, rows: run, ms: start !== undefined && end !== undefined && end >= start ? end - start : undefined });
    } else {
      for (const row of run) blocks.push({ type: "row", key: row.key, row });
    }
    run = [];
  };
  for (const row of rows) {
    const item = row.item;
    if (isUndrawnRow(item)) continue;
    if (item.type === "todo") {
      // The same list again changes nothing.
      const key = todoKey(item);
      if (key === lastTodo) continue;
      lastTodo = key;
      run.push(row);
      continue;
    }
    if (isStep(item)) {
      run.push(row);
      continue;
    }
    close(row);
    blocks.push({ type: "row", key: row.key, row });
  }
  close(undefined);
  return blocks;
}

const PASEO_TOOL = /^(mcp__paseo(_[a-z0-9_]*)?__.|paseo(_[a-z0-9_]*)?\.|paseo_)/;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Thought 2 times, edited 1 file and ran 3 commands": what a run did, in the words and order of Paseo's own groups. */
export function stepSummary(items: readonly AgentTimelineItem[], lang: TasksLanguage = "en"): string {
  const edited = new Set<string>();
  const read = new Set<string>();
  let thoughts = 0;
  let commands = 0;
  let searches = 0;
  let other = 0;
  let paseo = 0;
  let completed = 0;
  let tasksBefore: Map<string, TodoStatus> | undefined;
  for (const item of items) {
    if (item.type === "reasoning") thoughts++;
    if (item.type === "todo") {
      // Tasks this update completed, against the update before it in the run.
      const now = new Map(todoRowData(item).items.map((task, index) => [item.items[index]?.id ?? item.items[index]!.text, task.status] as const));
      if (tasksBefore) for (const [key, status] of now) if (status === "completed" && tasksBefore.get(key) !== "completed") completed++;
      tasksBefore = now;
    }
    if (item.type !== "tool_call") continue;
    const detail = item.detail;
    if (PASEO_TOOL.test(item.name.trim().toLowerCase())) paseo++;
    else if (detail.type === "edit" || detail.type === "write") edited.add(detail.filePath);
    else if (detail.type === "shell") commands++;
    else if (detail.type === "read") read.add(detail.filePath);
    else if (detail.type === "search") searches++;
    else other++;
  }
  const zh = lang === "zh";
  const parts = (zh
    ? [
        thoughts && `思考 ${thoughts} 次`,
        edited.size && `编辑 ${edited.size} 个文件`,
        commands && `运行 ${commands} 条命令`,
        read.size && `读取 ${read.size} 个文件`,
        searches && `搜索 ${searches} 次`,
        other && `使用 ${other} 个其他工具`,
        completed && `完成 ${completed} 个任务`,
        paseo && `调用 Paseo ${paseo} 次`,
      ]
    : [
        thoughts && `thought ${plural(thoughts, "time", "times")}`,
        edited.size && `edited ${plural(edited.size, "file", "files")}`,
        commands && `ran ${plural(commands, "command", "commands")}`,
        read.size && `read ${plural(read.size, "file", "files")}`,
        searches && `searched ${plural(searches, "time", "times")}`,
        other && `used ${plural(other, "other tool", "other tools")}`,
        completed && `completed ${plural(completed, "task", "tasks")}`,
        paseo && `called Paseo ${plural(paseo, "time", "times")}`,
      ]).filter((part): part is string => !!part);
  if (zh) return parts.length > 1 ? `${parts.slice(0, -1).join("，")}，并${parts.at(-1)}` : parts.join("");
  const text = parts.length > 2 ? `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}` : parts.join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "41s", "2m 14s". */
export function stepDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
