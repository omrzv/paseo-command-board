import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Checkback } from "../shared/checkbacks-rpc";
import { CHECKBACK_MESSAGE_MAX } from "../shared/checkbacks-rpc";
import { TITLE_HELPER_LABEL } from "../shared/title-generation";
import { OVERSEER_LABEL } from "../shared/overseer-rpc";
import type { PaseoApi } from "./paseo-types";
import { insightsPath } from "./insights";
import { createTodoStore } from "./todos";
import { createTeamStore } from "./team";
import { scheduleCheckbackTool, type CheckbackStore, type ReviewMarks } from "./checkbacks";
import { defaultModel, type Overseer } from "./overseer";

/**
 * This fork: the Overseer's tools (`server/overseer.ts`). Attached at session
 * open to the agent carrying the Overseer's label; every call checks again
 * that the caller is the Overseer the board started. None of them archives,
 * merges or deletes anything.
 */

const PARENT_LABEL = "paseo.parent-agent-id";
const LIST_PAGES = 10;
const EXCERPTS = 25;
const EXCERPT_CHARS = 400;
const EXCERPT_TIMEOUT_MS = 5_000;

type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
type Insight = { agentId: string; title: string; summary: string };

export type DigestState = "needs_input" | "running" | "error" | "to_review" | "snoozed" | "idle";

export interface DigestRow {
  agent_id: string;
  title: string;
  summary: string | null;
  state: DigestState;
  status: string;
  project: string | null;
  workspace: string | null;
  workspace_id: string | null;
  cwd: string;
  provider: string;
  updated_at: string;
  review_pending: boolean;
  /** The agent's question or permission request, when it waits on one. */
  waiting_on: string | null;
  last_error: string | null;
  last_reply?: string | null;
  check_backs: Array<{ id: string; kind: string; due_at: string; message: string; by: string }>;
}

const STATE_ORDER: Record<DigestState, number> = { needs_input: 0, error: 1, to_review: 2, running: 3, snoozed: 4, idle: 5 };

const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);

/** Whether a listed agent belongs on the digest: a person's own top-level, live agent. */
export function digestAgent(entry: AgentEntry, overseerId: string | null): boolean {
  const { agent } = entry;
  const labels = agent.labels ?? {};
  if (agent.archivedAt || agent.background || agent.internal) return false;
  // Title and translation helpers both carry `better-paseo.purpose`.
  if (labels[PARENT_LABEL] || labels[TITLE_HELPER_LABEL]) return false;
  if (agent.id === overseerId || labels[OVERSEER_LABEL]) return false;
  return true;
}

/** The digest's rows from the listed agents and the board's own records, most urgent first. */
export function digestRows(entries: readonly AgentEntry[], records: {
  overseerId: string | null;
  insights: ReadonlyMap<string, Insight>;
  reviews: ReadonlyMap<string, number>;
  reads: ReadonlyMap<string, number>;
  snoozed: ReadonlySet<string>;
  checkbacks: readonly Checkback[];
}): DigestRow[] {
  const rows: DigestRow[] = [];
  for (const entry of entries) {
    if (!digestAgent(entry, records.overseerId)) continue;
    const { agent, project } = entry;
    const readAt = records.reads.get(agent.id) ?? Number.NEGATIVE_INFINITY;
    const reviewAt = records.reviews.get(agent.id);
    const snoozed = records.snoozed.has(agent.id);
    const attentionAt = Date.parse(agent.attentionTimestamp ?? "") || Number.POSITIVE_INFINITY;
    const reviewPending = !snoozed && ((reviewAt !== undefined && reviewAt > readAt) || (agent.requiresAttention === true && attentionAt > readAt));
    const permission = agent.pendingPermissions?.[0] as { title?: string; name?: string; description?: string } | undefined;
    const state: DigestState = (agent.pendingPermissions?.length ?? 0) > 0 ? "needs_input"
      : agent.status === "running" || agent.status === "initializing" ? "running"
      : agent.status === "error" ? "error"
      : reviewPending ? "to_review"
      : snoozed ? "snoozed"
      : "idle";
    const insight = records.insights.get(agent.id);
    rows.push({
      agent_id: agent.id,
      title: insight?.title || agent.title || "Untitled",
      summary: insight?.summary ?? null,
      state,
      status: agent.status,
      project: project?.projectName ?? null,
      workspace: project?.workspaceName ?? null,
      workspace_id: agent.workspaceId ?? null,
      cwd: agent.cwd,
      provider: agent.provider,
      updated_at: agent.updatedAt,
      review_pending: reviewPending,
      waiting_on: permission ? clip(String(permission.title ?? permission.description ?? permission.name ?? "a request"), 200) : null,
      last_error: agent.lastError ? clip(agent.lastError, 200) : null,
      check_backs: records.checkbacks.filter((item) => item.agentId === agent.id).map((item) => ({
        id: item.id, kind: item.kind, due_at: item.dueAt, message: clip(item.message, 200), by: item.by,
      })),
    });
  }
  return rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

async function readInsights(): Promise<Map<string, Insight>> {
  try {
    const parsed = JSON.parse(await readFile(insightsPath(), "utf8")) as { insights?: Insight[] };
    return new Map((parsed.insights ?? []).filter((entry) => typeof entry?.agentId === "string").map((entry) => [entry.agentId, entry]));
  } catch {
    return new Map();
  }
}

async function listAgents(paseo: PaseoApi): Promise<AgentEntry[]> {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGES; page++) {
    const result = await paseo.agents.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    entries.push(...result.entries);
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return entries;
}

/** The agent's latest reply, from a loaded session only: reading a closed one's timeline would load it. */
async function lastReply(paseo: PaseoApi, agentId: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), EXCERPT_TIMEOUT_MS); });
    const read = paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 12, projection: "projected" }).then((page) => {
      for (const entry of [...page.entries].reverse()) {
        const item = entry.item as { type: string; text?: string };
        if (item.type === "assistant_message" && item.text?.trim()) return clip(item.text.trim(), EXCERPT_CHARS);
      }
      return null;
    });
    return await Promise.race([read, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface OverseerToolDeps {
  overseer: Pick<Overseer, "isOverseer" | "state">;
  checkbacks: CheckbackStore;
  reviews: Pick<ReviewMarks, "list">;
  reads: Pick<ReviewMarks, "list">;
}

/** Every live top-level agent on the board, most urgent first. */
export async function buildDigest(paseo: PaseoApi, deps: OverseerToolDeps, options: { query?: string; limit?: number; excerpts?: boolean } = {}): Promise<{ total: number; rows: DigestRow[] }> {
  const marks = async (store: Pick<ReviewMarks, "list">) => new Map((await store.list().catch(() => [])).map(({ agentId, stoppedAt }) => [agentId, Date.parse(stoppedAt)] as const));
  const [entries, insights, reviews, reads, snoozed, checkbacks, state] = await Promise.all([
    listAgents(paseo), readInsights(), marks(deps.reviews), marks(deps.reads), deps.checkbacks.snoozed(), deps.checkbacks.pending(), deps.overseer.state(),
  ]);
  let rows = digestRows(entries, { overseerId: state.agentId, insights, reviews, reads, snoozed, checkbacks });
  const words = (options.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    rows = rows.filter((row) => {
      const text = [row.title, row.summary, row.project, row.workspace, row.cwd, row.agent_id].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }
  const total = rows.length;
  rows = rows.slice(0, options.limit ?? 60);
  if (options.excerpts !== false) {
    const loaded = new Set(entries.filter((entry) => entry.agent.status !== "closed").map((entry) => entry.agent.id));
    const picked = rows.filter((row) => loaded.has(row.agent_id)).slice(0, EXCERPTS);
    await Promise.all(picked.map(async (row) => { row.last_reply = await lastReply(paseo, row.agent_id); }));
  }
  return { total, rows };
}

const ok = (value: unknown): AgentToolResult => ({ text: typeof value === "string" ? value : JSON.stringify(value) });
const fail = (message: string): AgentToolResult => ({ isError: true, text: message });

function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

const agentId = z.string().trim().min(1).max(256);

/** The Overseer's tool list. Each call checks the caller is the Overseer before doing anything. */
export function overseerTools(deps: OverseerToolDeps): AgentToolDefinition[] {
  const guarded = <Input extends z.ZodType>(tool: { name: string; description: string; input: Input; run(input: z.output<Input>, context: AgentToolContext): Promise<AgentToolResult> }): AgentToolDefinition => ({
    name: tool.name,
    description: tool.description,
    input: tool.input,
    async execute(input: unknown, context: AgentToolContext) {
      try {
        if (!(await deps.overseer.isOverseer(context.agent.id))) return fail("Only the board's Overseer can use this tool.");
        return await tool.run(tool.input.parse(input ?? {}), context);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });

  return [
    guarded({
      name: "board_digest",
      description: "Every live top-level agent on the person's board, most urgent first: id, title, AI summary, state (needs_input, error, to_review, running, snoozed, idle), project/workspace, pending review, last reply excerpt and scheduled check-backs.",
      input: z.object({
        query: z.string().trim().max(200).optional().describe("Only agents whose title, summary, project, workspace or path contain these words."),
        limit: z.number().int().min(1).max(200).optional().describe("At most this many rows (default 60)."),
      }),
      async run(input, context) {
        const digest = await buildDigest(context.paseo, deps, input);
        return ok({ at: new Date().toISOString(), total: digest.total, shown: digest.rows.length, agents: digest.rows });
      },
    }),
    guarded({
      name: "board_send_to_agent",
      description: "Send a message to one agent on the board, as the person typing in its chat would. A running agent gets it at its next step. Use the person's own words when they gave them.",
      input: z.object({ agent_id: agentId, message: z.string().trim().min(1).max(20_000) }),
      async run(input, context) {
        if (input.agent_id === context.agent.id) return fail("That is you.");
        const snapshot = await context.paseo.agents.ref(input.agent_id).refresh().catch(() => undefined);
        if (snapshot === undefined) return fail("Paseo could not read that agent; try again.");
        if (snapshot === null) return fail(`No agent ${input.agent_id}. Call board_digest for the ids.`);
        if (snapshot.agent.archivedAt) return fail("That agent is archived; the person can unarchive it from the board.");
        await context.paseo.agents.ref(input.agent_id).send(input.message, { activeTurnBehavior: "steer", sourceAgentId: context.agent.id });
        return ok({ sent: true, agent_id: input.agent_id, title: snapshot.agent.title, was: snapshot.agent.status });
      },
    }),
    guarded({
      name: "board_start_agent",
      description: "Start a new agent with a prompt, in an existing workspace (workspace_id from board_digest) or in a directory (cwd). Only when the person asked for one.",
      input: z.object({
        prompt: z.string().trim().min(1).max(20_000),
        workspace_id: z.string().trim().min(1).max(256).optional(),
        cwd: z.string().trim().min(1).max(4096).optional().describe("An absolute path or ~/path on the daemon's machine."),
        title: z.string().trim().min(1).max(80).optional(),
        provider: z.string().trim().regex(/^[a-z][a-z0-9_-]{0,40}$/).optional().describe("Default: claude."),
      }),
      async run(input, context) {
        if (!input.workspace_id === !input.cwd) return fail("Give exactly one of workspace_id or cwd.");
        const provider = await defaultModel(context.paseo, input.provider ?? "claude");
        let workspace: { id: string; agents: { create(options: Record<string, unknown>): Promise<{ id: string }> } };
        if (input.workspace_id) {
          const handle = context.paseo.workspaces.ref(input.workspace_id);
          const found = await handle.refresh().catch(() => undefined) as { archivingAt?: string | null } | null | undefined;
          if (found === undefined) return fail("Paseo could not read that workspace; try again.");
          if (found === null || found.archivingAt) return fail(`No live workspace ${input.workspace_id}.`);
          workspace = handle as unknown as typeof workspace;
        } else {
          const cwd = expandHome(input.cwd!);
          if (!isAbsolute(cwd)) return fail("cwd must be an absolute path (or start with ~/).");
          const entry = await stat(cwd).catch(() => null);
          if (!entry?.isDirectory()) return fail(`${input.cwd} is not a directory on this machine.`);
          workspace = await context.paseo.workspaces.open(cwd) as unknown as typeof workspace;
        }
        const title = input.title ?? clip(input.prompt.split("\n")[0]!.trim(), 60);
        const agent = await workspace.agents.create({ config: { provider }, prompt: input.prompt, title });
        return ok({ started: true, agent_id: agent.id, workspace_id: workspace.id, title, provider, where: input.cwd ? basename(expandHome(input.cwd)) : input.workspace_id });
      },
    }),
    guarded({
      name: "board_schedule_check_back",
      description: "Send an agent (agent_id, or you when left out) a message later: at an ISO time, or after some minutes. It goes once the agent is not running.",
      input: z.object({
        agent_id: agentId.optional(),
        message: z.string().trim().min(1).max(CHECKBACK_MESSAGE_MAX),
        at: z.string().trim().max(64).optional(),
        after_minutes: z.number().min(1).max(43_200).optional(),
      }),
      async run(input, context) {
        const target = input.agent_id ?? context.agent.id;
        if (target !== context.agent.id) {
          const snapshot = await context.paseo.agents.ref(target).refresh().catch(() => undefined);
          if (snapshot === null || snapshot?.agent.archivedAt) return fail(`No live agent ${target}.`);
        }
        return scheduleCheckbackTool(deps.checkbacks, { ...input, agentId: target, by: target === context.agent.id ? "agent" : "overseer" });
      },
    }),
    guarded({
      name: "board_list_todos",
      description: "The person's own open to-dos from the board's My tasks column: title, due day, notes, the agent started from it.",
      input: z.object({}),
      async run() {
        const todos = (await createTodoStore().list()).filter((todo) => !todo.done);
        return ok({ todos: todos.map((todo) => ({ id: todo.id, title: todo.title, due: todo.due, notes: clip(todo.notes, 300), agent_id: todo.agentId, from: todo.source ? `${todo.source.from} on Slack` : null })) });
      },
    }),
    guarded({
      name: "board_team_status",
      description: "The person's team from the board's Team column: each member's open tasks with status, due day and latest update, and the agenda for their manager.",
      input: z.object({}),
      async run() {
        const team = await createTeamStore().list();
        const name = (id: string | null) => team.members.find((member) => member.id === id)?.name ?? "unassigned";
        return ok({
          members: team.members.map((member) => ({ name: member.name, role: member.role })),
          tasks: team.tasks.filter((task) => task.status !== "done").map((task) => ({
            title: task.title, assignee: name(task.assigneeId), status: task.status, due: task.due, topic: task.topic,
            latest: task.updates.length ? clip(task.updates[task.updates.length - 1]!.text, 200) : null,
          })),
          manager: team.manager?.name ?? null,
          agenda: team.agenda.filter((item) => !item.done).map((item) => item.text),
        });
      },
    }),
  ];
}
