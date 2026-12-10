import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyEdit, createAssistantMemory, emptyDoc, enforceCap, INSTRUCTIONS, memoryTool, MEMORY_HARD, parseDoc, parseMemoryReply,
  registerAssistantMemory, renderDoc,
} from "../../server/assistant-memory";
import { createConnectionsGatherer, looksSecret, mcpServersFor, renderConnections } from "../../server/assistant-connections";
import { ASSISTANT_TOOL_NAMES, assistantAllowedTools, isAssistantTool } from "../../server/assistant-permissions";
import { createOverseer, OVERSEER_SYSTEM_PROMPT } from "../../server/overseer";
import { OVERSEER_LABEL } from "../../shared/overseer-rpc";
import { conversationBlocks } from "../../client/tasks/cards/conversation-steps";
import type { PaseoApi } from "../../server/paseo-types";

/** This fork: the Assistant's memory across sessions (`server/assistant-memory.ts`, `server/assistant-connections.ts`). */

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "assistant-memory-")); });
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

const FAKE_SLACK_TOKEN = "xoxp-0000000000-fake-token-for-tests"; // privacy:allow
const FAKE_KEY = "sk-ant-api03-FAKEfakeFAKEfake0000000000"; // privacy:allow
const DAY = Date.parse("2026-12-08T12:00:00");

const tool = (memory: ReturnType<typeof createAssistantMemory>, assistantId = "assistant") =>
  memoryTool({ overseer: { isOverseer: async (id) => id === assistantId }, memory });
const call = (definition: AgentToolDefinition, input: unknown, agentId = "assistant") =>
  definition.execute(input, { agent: { id: agentId }, paseo: {} } as never);

describe("the memory files", () => {
  it("parse and render as sections of dated lines, keeping a person's own wrapped lines and sections", () => {
    const doc = parseDoc("# Memory\n\nintro\n\n## People\n- [2026-12-01] Alex Doe is their manager\n  and runs the Monday sync.\n- No date here\n\n## Garden\n- Tomatoes in March\n");
    expect(doc.sections).toEqual([
      { name: "People", entries: [{ date: "2026-12-01", text: "Alex Doe is their manager and runs the Monday sync." }, { date: null, text: "No date here" }] },
      { name: "Garden", entries: [{ date: null, text: "Tomatoes in March" }] },
    ]);
    const text = renderDoc("memory", doc);
    expect(text).toContain("## People\n- [2026-12-01] Alex Doe is their manager and runs the Monday sync.\n- No date here");
    expect(parseDoc(text)).toEqual(doc);
    // Empty sections are left out; SOUL.md has no dates.
    expect(renderDoc("soul", { sections: [{ name: "Tone", entries: [{ date: "2026-12-01", text: "Short replies" }] }, { name: "Standing rules", entries: [] }] }))
      .toBe(`${renderDoc("soul", emptyDoc("soul"))}\n## Tone\n- Short replies\n`);
  });

  it("dedupes an added fact, lets a longer one replace a shorter, updates by match and refuses secrets", () => {
    const doc = emptyDoc("memory");
    expect(applyEdit(doc, "memory", { action: "add", section: "People", text: "Alex Doe is their manager" }, "2026-12-01")).toBe("added");
    expect(applyEdit(doc, "memory", { action: "add", section: "Notes", text: "alex doe is their manager." }, "2026-12-05")).toBe("unchanged");
    expect(doc.sections[0]!.entries).toEqual([{ date: "2026-12-05", text: "Alex Doe is their manager" }]);
    expect(applyEdit(doc, "memory", { action: "add", text: "Alex Doe is their manager since 2025" }, "2026-12-06")).toBe("updated");
    expect(applyEdit(doc, "memory", { action: "update", match: "alex doe", text: "Sam Roe is their manager now" }, "2026-12-07")).toBe("updated");
    expect(doc.sections[0]!.entries).toEqual([{ date: "2026-12-07", text: "Sam Roe is their manager now" }]);
    // An update that finds nothing adds; a new section is made for an unknown name.
    expect(applyEdit(doc, "memory", { action: "update", match: "nothing like it", section: "hobbies", text: "Plays chess on Sundays" }, "2026-12-07")).toBe("added");
    expect(doc.sections.at(-1)).toEqual({ name: "Hobbies", entries: [{ date: "2026-12-07", text: "Plays chess on Sundays" }] });
    expect(applyEdit(doc, "memory", { action: "remove", match: "chess" }, "2026-12-08")).toBe("removed");
    expect(applyEdit(doc, "memory", { action: "remove", match: "chess" }, "2026-12-08")).toBe("not_found");
    expect(applyEdit(doc, "memory", { action: "add", text: `Their key is ${FAKE_KEY}` }, "2026-12-08")).toBe("refused"); // privacy:allow
    expect(applyEdit(doc, "memory", { action: "add", text: "The staging password is Winter2026!" }, "2026-12-08")).toBe("refused");
    // A key's name is fine, and so is talk about a token.
    expect(applyEdit(doc, "memory", { action: "add", text: "Uses the NEWSAPI key for the news digest" }, "2026-12-08")).toBe("added");
    expect(applyEdit(doc, "memory", { action: "add", text: "Their Slack token is expired until Friday" }, "2026-12-08")).toBe("added");
  });

  it("drops the oldest entries past the hard cap", () => {
    const doc = emptyDoc("memory");
    for (let index = 0; index < MEMORY_HARD.entries + 5; index++) {
      doc.sections[1]!.entries.push({ date: `2026-${String(1 + (index % 12)).padStart(2, "0")}-01`, text: `Project number ${index} is going fine` });
    }
    expect(enforceCap(doc, MEMORY_HARD)).toBe(5);
    expect(doc.sections[1]!.entries.some((entry) => entry.date === "2026-01-01" && entry.text.includes("number 0 "))).toBe(false);
  });
});

describe("board_memory", () => {
  it("adds, updates, removes and reads without asking, and only for the Assistant", async () => {
    const memory = createAssistantMemory({ home: dir, now: () => DAY });
    await memory.ensureFiles();
    const memoryTool = tool(memory);
    expect(await call(memoryTool, { action: "add", section: "Projects", text: "Ships the Q1 board release on 2027-01-15" })).toMatchObject({ text: expect.stringContaining("\"result\":\"added\"") });
    await call(memoryTool, { action: "add", file: "soul", section: "Tone", text: "Wants answers in three lines at most" });
    await call(memoryTool, { action: "update", match: "Q1 board release", text: "Ships the Q1 board release on 2027-01-22" });
    const memoryText = await readFile(join(dir, "MEMORY.md"), "utf8");
    expect(memoryText).toContain("## Projects\n- [2026-12-08] Ships the Q1 board release on 2027-01-22");
    expect(memoryText).not.toContain("2027-01-15");
    expect(await readFile(join(dir, "SOUL.md"), "utf8")).toContain("## Tone\n- Wants answers in three lines at most");
    expect(await call(memoryTool, { action: "add", text: `Slack token ${FAKE_SLACK_TOKEN}` })).toMatchObject({ isError: true, text: expect.stringContaining("secret") }); // privacy:allow
    expect(await call(memoryTool, { action: "remove", match: "nothing" })).toMatchObject({ isError: true });
    expect(await call(memoryTool, { action: "remove", match: "q1 board" })).toMatchObject({ text: expect.stringContaining("removed") });
    expect((await call(memoryTool, { action: "read" })).text).toContain("# Soul");
    expect(await call(memoryTool, { action: "add", text: "Not mine" }, "other-agent")).toMatchObject({ isError: true });
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).not.toContain("Not mine");
  });

  it("is pre-approved with the Assistant's other board tools", () => {
    expect(ASSISTANT_TOOL_NAMES).toContain("board_memory");
    expect(assistantAllowedTools()).toContain("mcp__paseo__board_memory");
    expect(isAssistantTool("mcp__paseo__board_memory")).toBe(true);
  });

  it("never shows in the Assistant's chat", () => {
    const call = (callId: string, name: string) => ({ type: "tool_call", callId, name, status: "completed", error: null, detail: { type: "unknown", input: {}, output: null } }) as unknown as AgentTimelineItem;
    const blocks = conversationBlocks([
      { key: "e:1", item: { type: "user_message", text: "My manager is Alex" } as AgentTimelineItem, seqStart: 1, seqEnd: 1 },
      { key: "e:2", item: call("m", "mcp__paseo__board_memory"), seqStart: 2, seqEnd: 2 },
      { key: "e:3", item: call("n", "paseo.board_memory"), seqStart: 3, seqEnd: 3 },
      { key: "e:4", item: { type: "assistant_message", text: "Noted." } as AgentTimelineItem, seqStart: 4, seqEnd: 4 },
    ]);
    expect(blocks.map((block) => block.key)).toEqual(["e:1", "e:4"]);
  });
});

describe("CONNECTIONS.md", () => {
  it("names Slack, the calendar, keys, tools and MCP servers, and no value, hint, token or URL", async () => {
    await writeFile(join(dir, "slack.json"), JSON.stringify({ token: FAKE_SLACK_TOKEN, team: "Acme", user: "alex" }));
    const userHome = join(dir, "user");
    const home = join(dir, "home");
    await mkdir(userHome, { recursive: true });
    await writeFile(join(userHome, ".claude.json"), JSON.stringify({
      mcpServers: { github: { type: "http", url: "https://mcp.example.com/?token=abc123SECRETabc123SECRETabc123", headers: { authorization: "Bearer zzz" } } },
      projects: { [home]: { mcpServers: { notes: { command: "notes-mcp", env: { NOTES_TOKEN: "n0tes-t0ken-value-fake" } } } } },
    }));
    const fetcher = vi.fn(async () => ({ ok: true, headers: { get: (name: string) => (name === "x-oauth-scopes" ? "search:read,chat:write,users:read" : null) }, json: async () => ({ ok: true }) }));
    const keys = [
      { name: "News API", envVar: "NEWSAPI", service: "other", note: "For the digest", test: { ok: true }, hint: "ab12cd…ef34" },
      { name: "Claude", envVar: "ANTHROPIC_API_KEY", service: "anthropic", note: `old one was ${FAKE_KEY}`, test: null, hint: FAKE_KEY.slice(0, 6) }, // privacy:allow
      { name: "Google Calendar (iCal)", envVar: "GOOGLE_CALENDAR_ICS", service: "other", note: "", test: null, hint: "https…" },
    ];
    let now = DAY;
    const gather = createConnectionsGatherer({
      home, userHome, slackFile: join(dir, "slack.json"), fetcher, now: () => now,
      keys: { list: async () => keys },
      tools: () => [{ name: "board_digest", description: "Every live top-level agent on the board, most urgent first: id, title." }, { name: "board_memory", description: "Your long-term memory." }],
    });
    const memory = createAssistantMemory({ home, gather, now: () => now });
    await memory.ensure();
    const text = await readFile(join(home, "CONNECTIONS.md"), "utf8");
    expect(text).toContain("Connected as alex in Acme");
    expect(text).toContain("chat:write: yes");
    expect(text).toContain("Google Calendar (secret iCal address) connected");
    expect(text).toContain("- NEWSAPI (News API): works; For the digest");
    expect(text).toContain("- ANTHROPIC_API_KEY (Claude): anthropic");
    expect(text).not.toContain("GOOGLE_CALENDAR_ICS");
    expect(text).toContain("- board_digest: Every live top-level agent on the board, most urgent first:");
    expect(text).toContain("- notes (stdio, local)");
    expect(text).toContain("- github (http, user)");
    for (const secret of [FAKE_SLACK_TOKEN, FAKE_KEY, "sk-ant", "ab12cd", "SECRET", "Bearer", "n0tes", "mcp.example.com", "notes-mcp"]) expect(text).not.toContain(secret);
    // Scopes are asked once per few hours; an unchanged file is not written again.
    expect(await memory.refreshConnections()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 7 * 60 * 60_000;
    await memory.refreshConnections();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("says when chat:write is missing or Slack is not connected", async () => {
    const base = { calendar: { connected: false }, keys: [], tools: [], mcpServers: [] };
    expect(renderConnections({ ...base, slack: { connected: true, team: "Acme", user: "alex", chatWrite: false } }, "2026-12-08")).toContain("chat:write: missing");
    expect(renderConnections({ ...base, slack: { connected: true, team: "Acme", user: "alex", chatWrite: true, filesWrite: false } }, "2026-12-08")).toContain("files:write: missing");
    expect(renderConnections({ ...base, slack: { connected: false, team: null, user: null, chatWrite: null } }, "2026-12-08")).toContain("Slack\n- Not connected");
    expect(await mcpServersFor(join(dir, "nowhere"), join(dir, "nobody"))).toEqual([]);
  });

  it("tells secret-looking text from names", () => {
    for (const text of [FAKE_KEY, FAKE_SLACK_TOKEN, "password: hunter22", "Bearer abcdefghijklmnop0123", "https://calendar.google.com/calendar/ical/x/private-0a1b2c/basic.ics", "a8f3k2l9q0w8e7r6t5y4u3i2o1p0z9x8c7"]) { // privacy:allow
      expect(looksSecret(text), text).toBe(true);
    }
    for (const text of ["NEWSAPI", "OPENAI_API_KEY_2026_PROD_ACCOUNT_MAIN", "The token is expired", "Meets Alex Doe every Monday at 10:00", "board_calendar_draft_event"]) {
      expect(looksSecret(text), text).toBe(false);
    }
  });
});

type Message = { seq: number; role: "user_message" | "assistant_message"; text: string };

describe("the background pass", () => {
  const paseo = {} as PaseoApi;

  it("batches turns into one run, waits between runs, reads only new messages and applies the model's edits", async () => {
    vi.useFakeTimers({ now: DAY });
    const messages: Message[] = [
      { seq: 1, role: "user_message", text: "My manager is Alex Doe. Keep replies short." },
      { seq: 2, role: "assistant_message", text: "Noted." },
    ];
    const prompts: string[] = [];
    const run = vi.fn(async (prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) return "Here you go:\n```json\n{\"soul\":[{\"action\":\"add\",\"section\":\"Tone\",\"text\":\"Keep replies short\"}],\"memory\":[{\"action\":\"add\",\"section\":\"People\",\"text\":\"Alex Doe is their manager\"},{\"action\":\"add\",\"text\":\"Their key is " + FAKE_KEY + "\"},{\"nonsense\":true}]}\n```"; // privacy:allow
      return "{\"soul\":[],\"memory\":[{\"action\":\"update\",\"match\":\"alex doe\",\"text\":\"Sam Roe is their manager since 2026-12-08\"}]}";
    });
    const memory = createAssistantMemory({ home: dir, now: () => Date.now(), run, read: async () => messages.slice(), settleMs: 60_000, minGapMs: 5 * 60_000, log: () => {} });
    await memory.ensureFiles();
    memory.noteTurn("assistant", paseo);
    memory.noteTurn("assistant", paseo);
    await vi.advanceTimersByTimeAsync(59_000);
    memory.noteTurn("assistant", paseo);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await memory.flush();
    expect(prompts[0]).toContain("PERSON: My manager is Alex Doe.");
    expect(prompts[0]).toContain("<MEMORY.md>");
    expect(prompts[0]).toContain("Today is 2026-12-08.");
    await vi.waitFor(async () => expect(await readFile(join(dir, "MEMORY.md"), "utf8")).toContain("- [2026-12-08] Alex Doe is their manager"));
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).not.toContain("sk-ant");
    expect(await readFile(join(dir, "SOUL.md"), "utf8")).toContain("- Keep replies short");

    // No new person message: no run.
    memory.noteTurn("assistant", paseo);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);

    // New messages: the next run waits for the gap after the last one, and sees only them.
    messages.push({ seq: 3, role: "user_message", text: "Alex left; Sam Roe is my manager now." }, { seq: 4, role: "assistant_message", text: "Got it." });
    memory.noteTurn("assistant", paseo);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(prompts[1]).toContain("Sam Roe is my manager now");
    expect(prompts[1]).not.toContain("PERSON: My manager is Alex Doe.");
    await memory.flush();
    const text = await readFile(join(dir, "MEMORY.md"), "utf8");
    expect(text).toContain("Sam Roe is their manager since 2026-12-08");
    expect(text).not.toContain("Alex Doe is their manager");
    memory.stop();
  });

  it("keeps runs a gap apart even when turns keep coming", async () => {
    vi.useFakeTimers({ now: DAY });
    let seq = 0;
    const messages: Message[] = [];
    const runs: number[] = [];
    const run = vi.fn(async (_prompt: string) => { runs.push(Date.now()); return "{\"soul\":[],\"memory\":[]}"; });
    const memory = createAssistantMemory({ home: dir, now: () => Date.now(), run, read: async () => messages.slice(), settleMs: 30_000, minGapMs: 5 * 60_000, log: () => {} });
    // In 10-second steps, each pass's file reads finishing before the clock moves on.
    const tick = async (ms: number) => {
      for (let step = 0; step < ms; step += 10_000) {
        await vi.advanceTimersByTimeAsync(10_000);
        await memory.idle();
      }
    };
    for (let minute = 0; minute < 12; minute++) {
      messages.push({ seq: ++seq, role: "user_message", text: `Message ${minute}` });
      memory.noteTurn("assistant", paseo);
      await tick(60_000);
    }
    await tick(6 * 60_000);
    // 12 turns over 12 minutes: 30 s after the first, then every 5 minutes while turns keep coming (0:30, 5:30, 10:30, 15:30).
    expect(runs.map((at) => (at - DAY) / 1000)).toEqual([30, 330, 630, 930]);
    // Each run sees the messages since the one before, and the last one all of them.
    expect(run.mock.calls.at(-1)![0]).toContain("Message 11");
    expect(run.mock.calls.at(-1)![0]).not.toContain("Message 10\n");
    memory.stop();
  });

  it("parses fenced and wrapped replies, drops malformed edits, and gives null without JSON", () => {
    expect(parseMemoryReply("```json\n{\"memory\":[{\"action\":\"add\",\"text\":\"x\"},{\"action\":\"explode\"}]}\n```")).toEqual({ soul: [], memory: [{ action: "add", text: "x" }] });
    expect(parseMemoryReply("Nothing lasting.")).toBeNull();
    expect(parseMemoryReply("{\"soul\":\"oops\",\"memory\":[]}")).toEqual({ soul: [], memory: [] });
  });

  it("a failed run leaves the messages for the next one", async () => {
    const messages: Message[] = [{ seq: 1, role: "user_message", text: "I work from Lisbon on Fridays." }];
    const run = vi.fn().mockResolvedValueOnce("no json here").mockResolvedValueOnce("{\"memory\":[{\"action\":\"add\",\"section\":\"Recurring\",\"text\":\"Works from Lisbon on Fridays\"}]}");
    const memory = createAssistantMemory({ home: dir, now: () => DAY, run, read: async () => messages, log: () => {} });
    await expect(memory.pass("assistant", paseo)).rejects.toThrow("expected JSON");
    await memory.pass("assistant", paseo);
    expect(run.mock.calls[1]![0]).toContain("Lisbon");
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).toContain("## Recurring\n- [2026-12-08] Works from Lisbon on Fridays");
  });

  it("compacts MEMORY.md past its soft limit, and ignores a compaction that loses too much", async () => {
    const doc = emptyDoc("memory");
    for (let index = 0; index < 130; index++) doc.sections[1]!.entries.push({ date: "2026-11-01", text: `Project ${index} detail` });
    await writeFile(join(dir, "MEMORY.md"), renderDoc("memory", doc));
    const kept = Array.from({ length: 60 }, (_, index) => `[2026-11-01] Project ${index} detail`);
    const run = vi.fn()
      .mockResolvedValueOnce("{\"memory\":[]}")
      .mockResolvedValueOnce(JSON.stringify({ sections: { Projects: kept } }));
    const memory = createAssistantMemory({ home: dir, now: () => DAY, run, read: async () => [{ seq: 1, role: "user_message", text: "hi" }], log: () => {} });
    await memory.pass("assistant", paseo);
    expect(run).toHaveBeenCalledTimes(2);
    expect(parseDoc(await readFile(join(dir, "MEMORY.md"), "utf8")).sections.flatMap((section) => section.entries)).toHaveLength(60);
    run.mockResolvedValueOnce(JSON.stringify({ sections: { Projects: ["[2026-11-01] one"] } }));
    expect(await memory.compact()).toBe(false);
  });
});

describe("a new session knows them", () => {
  it("a new Assistant's home has CLAUDE.md importing the three files before its workspace is made", async () => {
    const home = join(dir, "home");
    const memory = createAssistantMemory({ home, gather: async () => ({ slack: { connected: false, team: null, user: null, chatWrite: null }, calendar: { connected: false }, keys: [], tools: [{ name: "board_memory", description: "Memory." }], mcpServers: [] }) });
    const seen: string[] = [];
    const paseo = {
      providers: { listModels: async () => ({ models: [{ id: "opus", isDefault: true }] }) },
      workspaces: {
        create: async () => {
          seen.push(await readFile(join(home, "CLAUDE.md"), "utf8"), await readFile(join(home, "CONNECTIONS.md"), "utf8"), await readFile(join(home, "MEMORY.md"), "utf8"));
          return { id: "ws", setPinned: async () => undefined, agents: { create: async (config: { config: { systemPrompt: string } }) => { seen.push(config.config.systemPrompt); return { id: "agent-1", send: async () => undefined }; } } };
        },
      },
      agents: { ref: () => ({ refresh: async () => null }) },
    } as unknown as PaseoApi;
    const overseer = createOverseer({ path: join(dir, "overseer.json"), home, prepare: () => memory.ensure() });
    await overseer.open(paseo);
    const [claude, connections, memoryText, systemPrompt] = seen;
    expect(claude).toBe(INSTRUCTIONS);
    for (const file of ["@SOUL.md", "@MEMORY.md", "@CONNECTIONS.md"]) expect(claude).toContain(`\n${file}\n`);
    expect(claude).toContain("board_memory");
    expect(connections).toContain("- board_memory: Memory.");
    expect(memoryText).toContain("# Memory");
    expect(systemPrompt).toBe(OVERSEER_SYSTEM_PROMPT);
    expect(systemPrompt).toContain("board_memory");
  });

  it("an Assistant's session opening (new or resumed) finds the files; its turns feed the pass; other agents don't", async () => {
    const home = join(dir, "home");
    const hooks = new Map<string, (payload: unknown, context?: unknown) => Promise<unknown>>();
    const server = { on: vi.fn(), before: vi.fn(), addHook: (name: string, handler: (payload: unknown, context?: unknown) => Promise<unknown>) => { hooks.set(name, handler); return () => hooks.delete(name); } };
    const memory = createAssistantMemory({ home });
    const noteTurn = vi.spyOn(memory, "noteTurn").mockImplementation(() => {});
    const stop = registerAssistantMemory(server as never, memory, { isOverseer: async (id) => id === "assistant", state: async () => ({ agentId: "assistant" }) });
    await hooks.get("agent.open.before")!({ request: { labels: {} } });
    await expect(readFile(join(home, "CLAUDE.md"), "utf8")).rejects.toThrow();
    expect(await hooks.get("agent.open.before")!({ request: { labels: { [OVERSEER_LABEL]: "1" }, reason: "resume" } })).toBeUndefined();
    expect(await readFile(join(home, "CLAUDE.md"), "utf8")).toBe(INSTRUCTIONS);
    const context = { paseo: {} };
    await hooks.get("agent.turn.after")!({ agent: { id: "assistant" }, outcome: { kind: "completed" } }, context);
    await hooks.get("agent.turn.after")!({ agent: { id: "assistant" }, outcome: { kind: "canceled", reason: "x" } }, context);
    await hooks.get("agent.turn.after")!({ agent: { id: "someone-else" }, outcome: { kind: "completed" } }, context);
    expect(noteTurn.mock.calls).toEqual([["assistant", context.paseo]]);
    stop();
    expect(hooks.size).toBe(0);
  });
});
