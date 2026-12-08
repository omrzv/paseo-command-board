import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCheckbackStore } from "../../server/checkbacks";
import { ASSISTANT_PROMPT_VERSION, createOverseer, OVERSEER_FIRST_PROMPT, ROLE_UPDATE } from "../../server/overseer";
import { digestRows, overseerTools } from "../../server/overseer-tools";
import { registerBoardTools, toolsFor, withTools } from "../../server/board-tools";
import { createStopMarks } from "../../server/tasks/stop-marks";
import { OVERSEER_LABEL } from "../../shared/overseer-rpc";
import type { PaseoApi } from "../../server/paseo-types";

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "overseer-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A fake Paseo that creates agents and remembers what it was asked. */
function fakePaseo() {
  const agents = new Map<string, { id: string; status: string; archivedAt: string | null; title: string | null; labels: Record<string, string> }>();
  const sent: Array<{ id: string; text: string; options?: unknown }> = [];
  const created: Array<Record<string, unknown>> = [];
  const workspaces: Array<Record<string, unknown>> = [];
  let next = 0;
  const paseo = {
    providers: { listModels: async () => ({ models: [{ id: "opus", isDefault: true }, { id: "haiku" }] }) },
    workspaces: {
      create: async (options: Record<string, unknown>) => {
        workspaces.push(options);
        const id = `ws-${workspaces.length}`;
        return {
          id,
          setPinned: vi.fn(async () => ({ pinnedAt: "x" })),
          agents: {
            create: async (config: Record<string, unknown>) => {
              created.push(config);
              const agent = { id: `agent-${++next}`, status: "idle", archivedAt: null, title: String(config.title), labels: (config.labels ?? {}) as Record<string, string> };
              agents.set(agent.id, agent);
              return { id: agent.id, send: async (text: string) => { sent.push({ id: agent.id, text }); } };
            },
          },
        };
      },
      ref: () => ({ refresh: async () => ({ id: "ws", archivingAt: null }) }),
    },
    agents: {
      ref: (id: string) => ({
        refresh: async () => (agents.has(id) ? { agent: agents.get(id)! } : null),
        send: async (text: string, options?: unknown) => { sent.push({ id, text, options }); },
      }),
    },
  } as unknown as PaseoApi;
  return { paseo, agents, sent, created, workspaces };
}

describe("the Overseer's lifecycle", () => {
  it("is created once with its label and prompt, reused while alive, and created again once archived", async () => {
    const fake = fakePaseo();
    const overseer = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    const [first, again] = await Promise.all([overseer.open(fake.paseo), overseer.open(fake.paseo)]);
    expect(first).toEqual({ agentId: "agent-1", created: true });
    expect(again).toEqual(first);
    // This fork: the Overseer is the Assistant, in Always Ask with only its board tools pre-approved.
    expect(fake.workspaces).toEqual([{ title: "Assistant", source: { kind: "directory", path: join(dir, "home") } }]);
    expect(fake.created[0]).toMatchObject({ title: "Assistant", labels: { [OVERSEER_LABEL]: "1" }, config: { provider: "claude/opus", modeId: "default", systemPrompt: expect.stringContaining("personal Assistant") } });
    const allowed = (fake.created[0]!.config as { options: { allowedTools: string[] } }).options.allowedTools;
    expect(allowed).toContain("mcp__paseo__board_slack_send");
    expect(allowed.every((name) => name.startsWith("mcp__paseo__board_"))).toBe(true);
    expect(fake.sent).toEqual([{ id: "agent-1", text: OVERSEER_FIRST_PROMPT }]);
    expect(await overseer.isOverseer("agent-1")).toBe(true);
    // A restarted server reads it back.
    const restarted = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    expect(await restarted.open(fake.paseo)).toEqual({ agentId: "agent-1", created: false });
    fake.agents.get("agent-1")!.archivedAt = "2026-12-08T10:00:00Z";
    expect(await restarted.open(fake.paseo)).toEqual({ agentId: "agent-2", created: true });
    await restarted.archived("agent-2");
    expect((await restarted.state()).agentId).toBeNull();
  });

  it("tells an Overseer started before its Assistant role once, and keeps it", async () => {
    const fake = fakePaseo();
    const overseer = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    await overseer.open(fake.paseo);
    // An overseer.json from before the Assistant: no promptVersion.
    await writeFile(join(dir, "overseer.json"), JSON.stringify({ agentId: "agent-1", workspaceId: "ws-1", createdAt: "2026-12-01T00:00:00Z" }));
    fake.sent.length = 0;
    const upgraded = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    expect(await upgraded.open(fake.paseo)).toEqual({ agentId: "agent-1", created: false });
    expect(await upgraded.open(fake.paseo)).toEqual({ agentId: "agent-1", created: false });
    expect(fake.sent).toEqual([{ id: "agent-1", text: ROLE_UPDATE, options: { activeTurnBehavior: "steer" } }]);
    expect((await upgraded.state()).promptVersion).toBe(ASSISTANT_PROMPT_VERSION);
    expect(fake.created).toHaveLength(1);
  });

  it("does not start a second one when Paseo cannot read the first", async () => {
    const fake = fakePaseo();
    const overseer = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    await overseer.open(fake.paseo);
    const broken = { ...fake.paseo, agents: { ref: () => ({ refresh: async () => { throw new Error("down"); } }) } } as unknown as PaseoApi;
    await expect(overseer.open(broken)).rejects.toThrow(/could not read/);
    expect(fake.created).toHaveLength(1);
  });
});

function tool(tools: AgentToolDefinition[], name: string) {
  const found = tools.find((entry) => entry.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

describe("the Overseer's tools", () => {
  async function setup() {
    const fake = fakePaseo();
    const overseer = createOverseer({ path: join(dir, "overseer.json"), home: join(dir, "home") });
    const { agentId } = await overseer.open(fake.paseo);
    const checkbacks = createCheckbackStore(join(dir, "c.json"));
    const tools = overseerTools({ overseer, checkbacks, reviews: createStopMarks(join(dir, "v.json")), reads: createStopMarks(join(dir, "r.json")) });
    const context = (id: string) => ({ agent: { id }, paseo: fake.paseo, signal: new AbortController().signal }) as never;
    return { fake, agentId, tools, checkbacks, context };
  }

  it("answer only the Overseer, and never include archive, merge or delete", async () => {
    const { tools, context } = await setup();
    expect(tools.map((entry) => entry.name)).toEqual(["board_digest", "board_send_to_agent", "board_start_agent", "board_schedule_check_back", "board_list_todos", "board_team_status"]);
    expect(tools.every((entry) => entry.name.startsWith("board_") && !/archive|merge|delete/.test(entry.name))).toBe(true);
    expect(await tool(tools, "board_list_todos").execute({}, context("someone-else"))).toEqual({ isError: true, text: "Only the board's Overseer can use this tool." });
  });

  it("sends to a live agent, not to itself or an archived one", async () => {
    const { fake, agentId, tools, context } = await setup();
    fake.agents.set("worker", { id: "worker", status: "running", archivedAt: null, title: "Auth refactor", labels: {} });
    fake.agents.set("old", { id: "old", status: "idle", archivedAt: "2026-12-01T00:00:00Z", title: "Old", labels: {} });
    const send = tool(tools, "board_send_to_agent");
    const result = await send.execute({ agent_id: "worker", message: "Please rebase on main." }, context(agentId));
    expect(JSON.parse(result.text!)).toMatchObject({ sent: true, title: "Auth refactor", was: "running" });
    expect(fake.sent.at(-1)).toEqual({ id: "worker", text: "Please rebase on main.", options: { activeTurnBehavior: "steer", sourceAgentId: agentId } });
    expect(await send.execute({ agent_id: agentId, message: "x" }, context(agentId))).toMatchObject({ isError: true });
    expect(await send.execute({ agent_id: "old", message: "x" }, context(agentId))).toMatchObject({ isError: true, text: expect.stringContaining("archived") });
    expect(await send.execute({ agent_id: "missing", message: "x" }, context(agentId))).toMatchObject({ isError: true });
    expect(await send.execute({ agent_id: "worker" }, context(agentId))).toMatchObject({ isError: true });
  });

  it("starts an agent in a directory or workspace, and schedules check-backs for others", async () => {
    const { fake, agentId, tools, checkbacks, context } = await setup();
    const start = tool(tools, "board_start_agent");
    expect(await start.execute({ prompt: "x" }, context(agentId))).toMatchObject({ isError: true });
    expect(await start.execute({ prompt: "x", cwd: join(dir, "nope") }, context(agentId))).toMatchObject({ isError: true, text: expect.stringContaining("not a directory") });
    const opened: string[] = [];
    (fake.paseo.workspaces as unknown as { open: (cwd: string) => Promise<unknown> }).open = async (cwd: string) => {
      opened.push(cwd);
      return { id: "ws-open", agents: { create: async (options: Record<string, unknown>) => { fake.created.push(options); return { id: "agent-new" }; } } };
    };
    const started = await start.execute({ prompt: "Fix the flaky login test\nmore", cwd: dir }, context(agentId));
    expect(JSON.parse(started.text!)).toMatchObject({ started: true, agent_id: "agent-new", workspace_id: "ws-open", title: "Fix the flaky login test" });
    expect(opened).toEqual([dir]);
    expect(fake.created.at(-1)).toMatchObject({ config: { provider: "claude/opus" }, prompt: "Fix the flaky login test\nmore" });
    fake.agents.set("worker", { id: "worker", status: "idle", archivedAt: null, title: "W", labels: {} });
    const schedule = tool(tools, "board_schedule_check_back");
    const receipt = await schedule.execute({ agent_id: "worker", message: "How is it going?", after_minutes: 30 }, context(agentId));
    expect(receipt.isError).toBeUndefined();
    expect((await checkbacks.pending())[0]).toMatchObject({ agentId: "worker", by: "overseer" });
    expect(await schedule.execute({ agent_id: "ghost", message: "x", after_minutes: 5 }, context(agentId))).toMatchObject({ isError: true });
  });
});

describe("the digest's rows", () => {
  const entry = (id: string, fields: Record<string, unknown> = {}, labels: Record<string, string> = {}) => ({
    agent: { id, title: `Agent ${id}`, status: "idle", cwd: `/work/${id}`, provider: "claude", updatedAt: "2026-12-08T09:00:00Z", labels, pendingPermissions: [], archivedAt: null, workspaceId: `ws-${id}`, ...fields },
    project: { projectName: "Proj", workspaceName: `ws ${id}` },
  }) as never;

  it("keeps live top-level agents, most urgent first, with the board's own records", () => {
    const rows = digestRows([
      entry("idle"),
      entry("running", { status: "running" }),
      entry("asking", { pendingPermissions: [{ title: "Run npm test?" }] }),
      entry("review"),
      entry("snoozed"),
      entry("child", {}, { "paseo.parent-agent-id": "running" }),
      entry("helper", {}, { "better-paseo.purpose": "title" }),
      entry("bg", { background: true }),
      entry("gone", { archivedAt: "x" }),
      entry("me", {}, { [OVERSEER_LABEL]: "1" }),
    ], {
      overseerId: "me",
      insights: new Map([["review", { agentId: "review", title: "Fix login", summary: "Fixes the login. Done; needs a look." }]]),
      reviews: new Map([["review", 2_000], ["snoozed", 2_000]]),
      reads: new Map([["review", 1_000]]),
      snoozed: new Set(["snoozed"]),
      checkbacks: [{ id: "c1", agentId: "idle", kind: "message", message: "ping", dueAt: "2026-12-08T11:00:00Z", createdAt: "", by: "person", status: "pending", settledAt: null, note: null, attempts: 0 }],
    });
    expect(rows.map((row) => [row.agent_id, row.state])).toEqual([["asking", "needs_input"], ["review", "to_review"], ["running", "running"], ["snoozed", "snoozed"], ["idle", "idle"]]);
    expect(rows.find((row) => row.agent_id === "review")).toMatchObject({ title: "Fix login", summary: expect.stringContaining("login"), review_pending: true, project: "Proj" });
    expect(rows.find((row) => row.agent_id === "asking")!.waiting_on).toBe("Run npm test?");
    expect(rows.find((row) => row.agent_id === "idle")!.check_backs).toEqual([{ id: "c1", kind: "message", due_at: "2026-12-08T11:00:00Z", message: "ping", by: "person" }]);
  });
});

describe("tools at session open", () => {
  const sets = { agent: [{ name: "board_check_back_later" }] as AgentToolDefinition[], overseer: [{ name: "board_digest" }] as AgentToolDefinition[] };
  const request = (fields: Record<string, unknown> = {}) => ({ purpose: "interactive" as const, labels: {}, background: false, ...fields });

  it("gives the check-back tool to interactive top-level agents and the Overseer its own", () => {
    expect(toolsFor(request(), sets)).toBe(sets.agent);
    expect(toolsFor(request({ labels: { [OVERSEER_LABEL]: "1" } }), sets)).toBe(sets.overseer);
    expect(toolsFor(request({ purpose: "history" }), sets)).toEqual([]);
    expect(toolsFor(request({ background: true }), sets)).toEqual([]);
    expect(toolsFor(request({ labels: { "paseo.parent-agent-id": "p" } }), sets)).toEqual([]);
    expect(toolsFor(request({ labels: { "better-paseo.purpose": "timeline-translation" } }), sets)).toEqual([]);
  });

  it("appends to the tools other plugins added, once, and leaves a host without tools alone", () => {
    const other = { name: "board_needs_you" } as AgentToolDefinition;
    const mine = { name: "board_check_back_later" } as AgentToolDefinition;
    expect(withTools({ tools: [other] }, [mine])).toEqual({ tools: [other, mine] });
    expect(withTools({ tools: [other, mine] }, [mine])).toBeUndefined();
    expect(withTools({} as { tools?: AgentToolDefinition[] }, [mine])).toBeUndefined();
  });

  it("hooks agent.open.before, or the legacy session_open on an older host", async () => {
    const store = createCheckbackStore(join(dir, "c.json"));
    const added = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>();
    const modern = { addHook: vi.fn((name: string, handler: (payload: unknown, context: unknown) => Promise<unknown>) => { added.set(name, handler); return () => {}; }), before: vi.fn() } as unknown as PluginServerContext;
    registerBoardTools(modern, { checkbacks: store, overseerTools: [] });
    const open = { agentId: "a", purpose: "interactive", labels: {}, background: false, tools: [] as AgentToolDefinition[] };
    const result = await added.get("agent.open.before")!({ request: open }, { paseo: {} }) as typeof open;
    expect(result.tools.map((entry) => entry.name)).toEqual(["board_check_back_later"]);
    // The agent's own id comes from the daemon, not from the input.
    const receipt = await result.tools[0]!.execute({ message: "check CI", after_minutes: 10 }, { agent: { id: "a" } } as never);
    expect(receipt.isError).toBeUndefined();
    expect((await store.pending())[0]).toMatchObject({ agentId: "a", by: "agent" });
    expect(await result.tools[0]!.execute({ message: "" , after_minutes: 10 }, { agent: { id: "a" } } as never)).toMatchObject({ isError: true });

    const legacy = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
    const old = { before: vi.fn((name: string, handler: (input: unknown, context: unknown) => Promise<unknown>) => { legacy.set(name, handler); return () => {}; }) } as unknown as PluginServerContext;
    registerBoardTools(old, { checkbacks: store, overseerTools: [] });
    expect([...legacy.keys()]).toEqual(["agent.session_open"]);
    expect(await legacy.get("agent.session_open")!({ request: { ...open, tools: undefined } }, {})).toBeUndefined();
  });
});
