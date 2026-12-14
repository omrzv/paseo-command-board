import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => import("./helpers/rn-mock"));

import { createOutbox, forAgent } from "../../server/assistant-outbox";
import { createAssistantSlack, matchPeople, slackErrorText } from "../../server/assistant-slack";
import { eventDraft, freeSlots, googleStamp, localIso, parseTime } from "../../server/assistant-calendar";
import { assistantTools, draftFiles } from "../../server/assistant-tools";
import { ASSISTANT_TOOL_NAMES, assistantAllowedTools, isAssistantTool, registerAssistantPermissions } from "../../server/assistant-permissions";
import { overseerTools } from "../../server/overseer-tools";
import { createAskStore, needsYouTool } from "../../server/asks";
import { createCheckbackStore } from "../../server/checkbacks";
import { createStopMarks } from "../../server/tasks/stop-marks";
import { createTodoStore } from "../../server/todos";
import { createAssistantMemory, memoryTool } from "../../server/assistant-memory";
import { assistantSpecialistTools, createSpecialists } from "../../server/specialists";
import { createSkillLibrary, learnTool, skillTool } from "../../server/skills";
import { artifactTools, createArtifactBank } from "../../server/artifacts";
import type { SlackCall } from "../../server/slack";
import { isAssistantKey } from "../../client/tasks/board/assistant-state";
import { pendingCount, shownDrafts } from "../../client/tasks/data/assistant-outbox";
import type { OutboxDraft } from "../../shared/assistant-rpc";

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "assistant-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const ME = "assistant-1";
const overseer = { isOverseer: async (id: string) => id === ME };
const context = (id: string) => ({ agent: { id }, paseo: {}, signal: new AbortController().signal }) as never;

function tool(tools: AgentToolDefinition[], name: string) {
  const found = tools.find((entry) => entry.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

/** A Slack workspace with two Danas, one Ben, #eng and a DM with Ben. */
function fakeSlack(overrides: Record<string, (params: Record<string, string | number | boolean>) => Record<string, unknown>> = {}, upload?: (url: string, bytes: Uint8Array) => Promise<{ ok: boolean; status: number }>) {
  const calls: Array<{ method: string; params: Record<string, string | number | boolean> }> = [];
  const call: SlackCall = async (method, _token, params) => {
    calls.push({ method, params });
    const handler = overrides[method];
    if (handler) return handler(params);
    if (method === "users.list") {
      return { members: [
        { id: "U0000001", name: "dana.c", profile: { real_name: "Dana Cohen", display_name: "Dana" } },
        { id: "U0000002", name: "dana.l", profile: { real_name: "Dana Levi", display_name: "" } },
        { id: "U0000003", name: "ben", profile: { real_name: "Ben Ari", display_name: "Ben" } },
        { id: "U0000004", name: "gone", deleted: true, profile: { real_name: "Gone Person" } },
      ] };
    }
    if (method === "conversations.list") return { channels: [{ id: "C0000001", name: "eng" }, { id: "D0000003", is_im: true, user: "U0000003" }] };
    if (method === "conversations.open") return { channel: { id: `D-${String(params.users)}` } };
    if (method === "chat.postMessage") return { ok: true, ts: "1765000000.000100", channel: String(params.channel) };
    if (method === "search.messages") return { messages: { matches: [{ user: "U0000003", text: "ship it <@U0000001>", ts: "1765000000.000200", permalink: "https://example.slack.com/x", channel: { id: "C0000001", name: "eng" } }] } };
    if (method === "conversations.history") return { messages: [{ user: "U0000003", text: "second", ts: "2.0" }, { user: "U0000001", text: "first", ts: "1.0" }] };
    throw new Error(`Slack ${method}: unknown_method`);
  };
  const slack = createAssistantSlack({ call, upload, credentials: async () => ({ token: "xoxp-test", teamUrl: "https://example.slack.com/", userId: "U0000009" }) });
  return { slack, calls };
}

describe("the Assistant's Slack", () => {
  it("finds people by name or handle, a channel by #name, and refuses an ambiguous name", async () => {
    const { slack, calls } = fakeSlack();
    expect(await slack.resolve("Ben")).toEqual({ channel: "D0000003", label: "DM with Ben Ari (@ben)" });
    expect(await slack.resolve("@dana.l")).toEqual({ channel: "D-U0000002", label: "DM with Dana Levi (@dana.l)" });
    expect(await slack.resolve("#eng")).toEqual({ channel: "C0000001", label: "#eng" });
    expect(await slack.resolve("eng")).toEqual({ channel: "C0000001", label: "#eng" });
    await expect(slack.resolve("dana")).rejects.toThrow(/Several people match "dana": Dana Cohen \(@dana\.c\), Dana Levi \(@dana\.l\)/);
    await expect(slack.resolve("#nope")).rejects.toThrow(/No channel #nope/);
    await expect(slack.resolve("Gone Person")).rejects.toThrow(/No Slack person or channel/);
    // Resolving never posts.
    expect(calls.some((entry) => entry.method === "chat.postMessage")).toBe(false);
  });

  it("falls back to the user id when Slack will not open the DM", async () => {
    const { slack } = fakeSlack({
      "conversations.list": () => { throw new Error("Slack conversations.list: missing_scope"); },
      "conversations.open": () => { throw new Error("Slack conversations.open: missing_scope"); },
    });
    expect(await slack.resolve("Ben")).toEqual({ channel: "U0000003", label: "DM with Ben Ari (@ben)" });
  });

  it("matches exact names before partial ones", () => {
    const users = [{ id: "1", name: "al", realName: "Al Smith", displayName: "" }, { id: "2", name: "alice", realName: "Alice Jones", displayName: "" }];
    expect(matchPeople(users, "al").map((user) => user.id)).toEqual(["1"]);
    expect(matchPeople(users, "jones").map((user) => user.id)).toEqual(["2"]);
    const bens = [{ id: "1", name: "ben", realName: "Ben Ari", displayName: "" }, { id: "2", name: "benc", realName: "Ben Cohen", displayName: "" }];
    expect(matchPeople(bens, "ben").map((user) => user.id)).toEqual(["1", "2"]);
    expect(matchPeople(bens, "@ben").map((user) => user.id)).toEqual(["1"]);
  });

  it("says which scope to add when Slack answers missing_scope", async () => {
    expect(slackErrorText("chat.postMessage", new Error("Slack chat.postMessage: missing_scope"))).toMatch(/chat:write.*reinstall/);
    const { slack } = fakeSlack({ "chat.postMessage": () => { throw new Error("Slack chat.postMessage: missing_scope"); } });
    await expect(slack.post("C0000001", "hi", null)).rejects.toThrow(/lacks the chat:write user scope/);
  });

  it("searches and reads with names, oldest first", async () => {
    const { slack } = fakeSlack();
    const found = await slack.search("ship", 5);
    expect(found[0]).toMatchObject({ where: "#eng", from: "Ben Ari", text: "ship it @Dana Cohen" });
    const read = await slack.read("#eng", 10);
    expect(read.messages.map((message) => message.text)).toEqual(["first", "second"]);
  });

  it("sends files with the message: each uploaded, then shared in one message with its text", async () => {
    const file = join(dir, "vendors.xlsx");
    await writeFile(file, "xlsx-bytes");
    const uploads: Array<{ url: string; size: number }> = [];
    const { slack, calls } = fakeSlack({
      "files.getUploadURLExternal": (params) => ({ upload_url: `https://files.slack.com/upload/${String(params.filename)}`, file_id: "F0000001" }),
      "files.completeUploadExternal": () => ({ files: [{ id: "F0000001" }] }),
    }, async (url, bytes) => { uploads.push({ url, size: bytes.length }); return { ok: true, status: 200 }; });
    const sent = await slack.post("U0000003", "Here's the list", null, [{ path: file, name: "vendors.xlsx", size: 10 }]);
    expect(uploads).toEqual([{ url: "https://files.slack.com/upload/vendors.xlsx", size: 10 }]);
    expect(calls.map((call) => call.method)).toEqual(["conversations.open", "files.getUploadURLExternal", "files.completeUploadExternal"]);
    expect(calls.at(-1)!.params).toEqual({ files: JSON.stringify([{ id: "F0000001", title: "vendors.xlsx" }]), channel_id: "D-U0000003", initial_comment: "Here's the list" });
    expect(sent.permalink).toBe("https://example.slack.com/archives/D-U0000003");
    expect(calls.some((call) => call.method === "chat.postMessage")).toBe(false);
  });

  it("posts nothing when an attachment is gone, and names files:write when Slack refuses the upload", async () => {
    const { slack, calls } = fakeSlack({ "files.getUploadURLExternal": () => { throw new Error("Slack files.getUploadURLExternal: missing_scope"); } });
    await expect(slack.post("C0000001", "hi", null, [{ path: join(dir, "nope.xlsx"), name: "nope.xlsx", size: 1 }])).rejects.toThrow(/is gone/);
    const file = join(dir, "a.txt");
    await writeFile(file, "a");
    await expect(slack.post("C0000001", "hi", null, [{ path: file, name: "a.txt", size: 1 }])).rejects.toThrow(/lacks the files:write user scope/);
    expect(calls.some((call) => call.method === "files.completeUploadExternal" || call.method === "chat.postMessage")).toBe(false);
  });

  it("posts with a permalink to the team", async () => {
    const { slack, calls } = fakeSlack();
    expect(await slack.post("C0000001", "hello", "1764000000.000001")).toEqual({ ts: "1765000000.000100", channel: "C0000001", permalink: "https://example.slack.com/archives/C0000001/p1765000000000100?thread_ts=1764000000.000001&cid=C0000001" });
    expect(calls.at(-1)).toEqual({ method: "chat.postMessage", params: { channel: "C0000001", text: "hello", thread_ts: "1764000000.000001" } });
  });
});

describe("the outbox", () => {
  const slackDraft = { agentId: ME, kind: "slack" as const, slack: { channel: "C0000001", label: "#eng", text: "Deploying now", threadTs: null } };

  it("sends only on the board's act with the draft's nonce, with the person's edit, once", async () => {
    const post = vi.fn(async () => ({ ts: "1.1", channel: "C0000001", permalink: "https://example.slack.com/p" }));
    const outbox = createOutbox({ path: join(dir, "o.json"), slack: { post } });
    const draft = await outbox.add(slackDraft);
    expect(draft.state).toBe("pending");
    expect(await outbox.act({ id: draft.id, nonce: "guess", action: "send" })).toMatchObject({ ok: false, error: "No such draft." });
    expect(post).not.toHaveBeenCalled();
    const sent = await outbox.act({ id: draft.id, nonce: draft.nonce, action: "send", text: "Deploying in 5" });
    expect(sent).toMatchObject({ ok: true, draft: { state: "sent", permalink: "https://example.slack.com/p", slack: { text: "Deploying in 5" } } });
    expect(post).toHaveBeenCalledWith("C0000001", "Deploying in 5", null, []);
    expect(await outbox.act({ id: draft.id, nonce: draft.nonce, action: "send" })).toMatchObject({ ok: false, error: "It was already sent." });
    expect(post).toHaveBeenCalledTimes(1);
    // Read back by a restarted server.
    const again = createOutbox({ path: join(dir, "o.json") });
    expect((await again.get(draft.id))?.state).toBe("sent");
  });

  it("keeps a failed send for another try, and drops what the person discards", async () => {
    let fail = true;
    const outbox = createOutbox({ path: join(dir, "o.json"), slack: { post: async () => { if (fail) throw new Error("Slack refused chat.postMessage: missing chat:write"); return { ts: "1", channel: "C", permalink: null }; } } });
    const draft = await outbox.add(slackDraft);
    expect(await outbox.act({ id: draft.id, nonce: draft.nonce, action: "send" })).toMatchObject({ ok: false, draft: { state: "failed", error: expect.stringContaining("chat:write") } });
    fail = false;
    expect(await outbox.act({ id: draft.id, nonce: draft.nonce, action: "send" })).toMatchObject({ ok: true, draft: { state: "sent", error: null } });
    const other = await outbox.add(slackDraft);
    expect(await outbox.act({ id: other.id, nonce: other.nonce, action: "discard" })).toMatchObject({ ok: true, draft: { state: "discarded" } });
    expect(await outbox.act({ id: other.id, nonce: other.nonce, action: "send" })).toMatchObject({ ok: false });
  });

  it("marks an event opened, and never sends one", async () => {
    const post = vi.fn();
    const outbox = createOutbox({ path: join(dir, "o.json"), slack: { post } });
    const event = eventDraft({ title: "Focus", start: "2026-12-08T14:00", end: "2026-12-08T16:00" });
    const draft = await outbox.add({ agentId: ME, kind: "event", event });
    expect(await outbox.act({ id: draft.id, nonce: draft.nonce, action: "send" })).toMatchObject({ ok: false });
    expect(await outbox.act({ id: draft.id, nonce: draft.nonce, action: "opened" })).toMatchObject({ ok: true, draft: { state: "opened" } });
    expect(post).not.toHaveBeenCalled();
    expect(forAgent(draft)).not.toHaveProperty("nonce");
  });
});

describe("the Assistant's calendar helpers", () => {
  it("builds Google's prefilled create-event link in UTC", () => {
    const start = Date.UTC(2026, 11, 8, 12, 0, 0);
    expect(googleStamp(start)).toBe("20261208T120000Z");
    const draft = eventDraft({ title: "Focus time", start: "2026-12-08T12:00:00Z", end: "2026-12-08T14:30:00Z", description: "Deep work & no Slack" });
    expect(draft.url).toBe("https://calendar.google.com/calendar/render?action=TEMPLATE&text=Focus%20time&dates=20261208T120000Z/20261208T143000Z&details=Deep%20work%20%26%20no%20Slack");
    expect(parseTime(draft.start)).toBe(start);
    expect(() => eventDraft({ title: "x", start: "tomorrow", end: "later" })).toThrow(/ISO times/);
    expect(() => eventDraft({ title: "x", start: "2026-12-08T14:00", end: "2026-12-08T13:00" })).toThrow(/after start/);
  });

  it("lists the free stretches of a working day around meetings", () => {
    const day = new Date(2026, 11, 8, 0, 0, 0).getTime();
    const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes).getTime();
    const meetings = [
      { start: at(10), end: at(11), allDay: false },
      { start: at(10, 30), end: at(11, 30), allDay: false },
      { start: at(13), end: at(13, 10), allDay: false },
      { start: day, end: day + 86_400_000, allDay: true },
    ];
    const slots = freeSlots(meetings, day, 9 * 60, 18 * 60, 25);
    expect(slots.map((slot) => [slot.start, slot.end, slot.minutes])).toEqual([
      [localIso(at(9)), localIso(at(10)), 60],
      [localIso(at(11, 30)), localIso(at(13)), 90],
      [localIso(at(13, 10)), localIso(at(18)), 290],
    ]);
    // From now on, for today.
    expect(freeSlots(meetings, day, 9 * 60, 18 * 60, 25, at(17, 0))).toEqual([{ start: localIso(at(17)), end: localIso(at(18)), minutes: 60 }]);
  });
});

describe("the Assistant's tools", () => {
  function setup() {
    const post = vi.fn(async () => ({ ts: "1", channel: "C", permalink: null }));
    const outbox = createOutbox({ path: join(dir, "o.json"), slack: { post } });
    const { slack } = fakeSlack();
    const todos = createTodoStore(join(dir, "todos.json"));
    const at = (hours: number) => new Date(2026, 11, 8, hours).getTime();
    const calendar = { today: async () => ({ status: { connected: true, name: "", fetchedAt: 1, error: null }, meetings: [{ id: "m", title: "Standup", start: at(10), end: at(11), allDay: false, location: "", description: "", joinUrl: null, organizer: "", attendees: [], myStatus: "accepted" }] }) };
    const tools = assistantTools({ overseer, outbox, slack, calendar, todos, now: () => at(8) });
    return { tools, outbox, post, todos };
  }

  it("answer only the Assistant", async () => {
    const { tools } = setup();
    for (const entry of tools) {
      expect(await entry.execute({}, context("someone-else"))).toEqual({ isError: true, text: "Only the board's Assistant can use this tool." });
    }
  });

  it("only draft a Slack message: nothing is posted and the agent never sees the nonce", async () => {
    const { tools, outbox, post } = setup();
    const result = await tool(tools, "board_slack_send").execute({ to: "Ben", text: "Running 10 min late" }, context(ME));
    expect(JSON.parse(result.text!)).toMatchObject({ drafted: true, sent: false, to: "DM with Ben Ari (@ben)" });
    expect(post).not.toHaveBeenCalled();
    const [draft] = await outbox.list();
    expect(draft).toMatchObject({ state: "pending", agentId: ME, slack: { channel: "D0000003", text: "Running 10 min late" } });
    expect(result.text).not.toContain(draft!.nonce);
    const listed = await tool(tools, "board_outbox").execute({}, context(ME));
    expect(listed.text).not.toContain(draft!.nonce);
    expect(JSON.parse(listed.text!).drafts[0]).toMatchObject({ id: draft!.id, state: "pending", to: "DM with Ben Ari (@ben)" });
    // Files are only noted: checked to exist, shown on the board, uploaded on Send.
    const file = join(dir, "report.xlsx");
    await writeFile(file, "12345");
    const attached = JSON.parse((await tool(tools, "board_slack_send").execute({ to: "Ben", text: "The list", files: "~/report.xlsx".replace("~", dir) }, context(ME))).text!);
    expect(attached).toMatchObject({ drafted: true, sent: false, attached: ["report.xlsx"] });
    expect((await outbox.list())[0]!.slack!.files).toEqual([{ path: file, name: "report.xlsx", size: 5 }]);
    expect(post).not.toHaveBeenCalled();
    expect(await tool(tools, "board_slack_send").execute({ to: "Ben", text: "x", files: [join(dir, "missing.xlsx")] }, context(ME))).toMatchObject({ isError: true, text: expect.stringContaining("No such file") });
    expect(await tool(tools, "board_slack_send").execute({ to: "Ben", text: "x", files: "relative.xlsx" }, context(ME))).toMatchObject({ isError: true, text: expect.stringContaining("full path") });
    // An ambiguous name drafts nothing.
    expect(await tool(tools, "board_slack_send").execute({ to: "dana", text: "hi" }, context(ME))).toMatchObject({ isError: true });
    expect(await outbox.list()).toHaveLength(2);
  });

  it("read attachment paths from ~, once each, and refuse folders", async () => {
    await writeFile(join(dir, "a.xlsx"), "abc");
    expect(await draftFiles(["~/a.xlsx", join(dir, "a.xlsx")], dir)).toEqual([{ path: join(dir, "a.xlsx"), name: "a.xlsx", size: 3 }]);
    await expect(draftFiles(["~"], dir)).rejects.toThrow(/Not a file/);
  });

  it("draft an event as a Google Calendar link, and read the day with its free time", async () => {
    const { tools, outbox } = setup();
    const result = JSON.parse((await tool(tools, "board_calendar_draft_event").execute({ title: "Focus", start: "2026-12-08T14:00", end: "2026-12-08T16:00" }, context(ME))).text!);
    expect(result).toMatchObject({ drafted: true, created: false, url: expect.stringMatching(/^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=Focus&dates=/) });
    expect((await outbox.list())[0]).toMatchObject({ kind: "event", state: "pending" });
    const today = JSON.parse((await tool(tools, "board_calendar_today").execute({ day: "today" }, context(ME))).text!);
    expect(today.days).toHaveLength(1);
    expect(today.days[0].meetings).toEqual([expect.objectContaining({ title: "Standup", my_status: "accepted" })]);
    expect(today.days[0].free.map((slot: { minutes: number }) => slot.minutes)).toEqual([60, 420]);
  });

  it("add and tick off to-dos in the board's store", async () => {
    const { tools, todos } = setup();
    const added = JSON.parse((await tool(tools, "board_todo_add").execute({ title: "Book flights", due: "2026-12-10" }, context(ME))).text!);
    expect(added).toMatchObject({ added: true, title: "Book flights", due: "2026-12-10" });
    expect(await tool(tools, "board_todo_done").execute({ id: added.id }, context(ME))).toMatchObject({ text: expect.stringContaining("\"done\":true") });
    expect((await todos.list())[0]).toMatchObject({ id: added.id, done: true });
    expect(await tool(tools, "board_todo_done").execute({ id: "nope" }, context(ME))).toMatchObject({ isError: true });
  });
});

describe("the Assistant's permissions", () => {
  it("pre-approves exactly the tools it gets, all on Paseo's MCP server", async () => {
    const checkbacks = createCheckbackStore(join(dir, "c.json"));
    const set = [
      ...overseerTools({ overseer: { isOverseer: overseer.isOverseer, state: async () => ({ agentId: ME, workspaceId: null, createdAt: null, promptVersion: 1 }) }, checkbacks, reviews: createStopMarks(join(dir, "v.json")), reads: createStopMarks(join(dir, "r.json")) }),
      needsYouTool(createAskStore(join(dir, "asks.json"))),
      ...setupTools(),
      // This fork: the Assistant's memory (`server/assistant-memory.ts`).
      memoryTool({ overseer, memory: createAssistantMemory({ home: join(dir, "home") }) }),
      // Standing work: its specialist tools, and the skill tools every session gets at open.
      ...assistantSpecialistTools(createSpecialists({ path: join(dir, "sp.json"), root: join(dir, "sp") })),
      learnTool(createSkillLibrary(join(dir, "skills"))),
      skillTool([{ slug: "a", name: "A", description: "a", body: "a" }])!,
      ...artifactTools(createArtifactBank({ dir: join(dir, "art"), credentials: async () => null, run: async () => "", runRead: async () => "" })),
    ];
    expect(set.map((entry) => entry.name).sort()).toEqual([...ASSISTANT_TOOL_NAMES].sort());
    expect(assistantAllowedTools()).toContain("mcp__paseo__board_digest");
    expect(isAssistantTool("mcp__paseo__board_slack_send")).toBe(true);
    expect(isAssistantTool("board_todo_add")).toBe(true);
    expect(isAssistantTool("Bash")).toBe(false);
    expect(isAssistantTool("mcp__other__board_digest")).toBe(false);
  });

  function setupTools() {
    return assistantTools({ overseer, outbox: createOutbox({ path: join(dir, "o.json") }), slack: fakeSlack().slack, calendar: { today: async () => ({ status: { connected: false, name: "", fetchedAt: null, error: null }, meetings: [] }) }, todos: createTodoStore(join(dir, "t.json")) });
  }

  it("allows the Assistant's own board tools when it asks, and nothing else", async () => {
    const hooks = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>();
    const server = { addHook: vi.fn((name: string, handler: (payload: unknown, context: unknown) => Promise<unknown>) => { hooks.set(name, handler); return () => {}; }), on: vi.fn(), before: vi.fn() } as unknown as PluginServerContext;
    registerAssistantPermissions(server, overseer.isOverseer);
    const respond = vi.fn(async (_id: string, _input: unknown) => undefined);
    const paseo = { agents: { ref: (id: string) => ({ respondToPermission: (input: unknown) => respond(id, input) }) } };
    const fire = (agentId: string, name: string, kind = "tool") => hooks.get("agent.permission.before")!({ agent: { id: agentId }, request: { id: `r-${name}`, name, kind, provider: "claude" } }, { paseo });
    await fire(ME, "mcp__paseo__board_digest");
    await fire(ME, "Bash");
    await fire(ME, "mcp__claude_ai_Notion__notion-calendar-create-events");
    await fire("someone-else", "mcp__paseo__board_digest");
    await fire(ME, "mcp__paseo__board_slack_send", "question");
    expect(respond.mock.calls).toEqual([[ME, { requestId: "r-mcp__paseo__board_digest", response: { behavior: "allow" } }]]);
  });
});

describe("the Assistant panel's model", () => {
  const draft = (id: string, state: OutboxDraft["state"]): OutboxDraft => ({ id, nonce: "n", agentId: ME, kind: "slack", state, createdAt: 1, slack: { channel: "C", label: "#x", text: "t", threadTs: null, files: [] }, event: null, doneAt: null, error: null, permalink: null });

  it("lists what waits first, then the latest settled, and counts what waits", () => {
    const drafts = [draft("a", "sent"), draft("b", "pending"), draft("c", "discarded"), draft("d", "failed"), draft("e", "opened"), draft("f", "sent"), draft("g", "sent")];
    expect(shownDrafts(drafts).map((entry) => entry.id)).toEqual(["b", "d", "a", "e", "f"]);
    expect(pendingCount(drafts)).toBe(2);
  });

  it("drops a sent draft cleared with × (never one still waiting)", () => {
    const drafts = [draft("a", "sent"), draft("b", "pending"), draft("e", "opened"), draft("f", "sent"), draft("g", "sent")];
    expect(shownDrafts(drafts, ["a", "b"]).map((entry) => entry.id)).toEqual(["b", "e", "f", "g"]);
  });

  it("opens on ` with no modifier, never while typing", () => {
    const key = (fields: Partial<KeyboardEvent> = {}) => ({ key: "`", metaKey: false, ctrlKey: false, altKey: false, isComposing: false, defaultPrevented: false, ...fields });
    expect(isAssistantKey(key(), null)).toBe(true);
    expect(isAssistantKey(key({ metaKey: true }), null)).toBe(false);
    expect(isAssistantKey(key({ key: "a" }), null)).toBe(false);
    expect(isAssistantKey(key(), { tagName: "TEXTAREA" } as Element)).toBe(false);
    expect(isAssistantKey(key(), { tagName: "DIV", isContentEditable: true } as unknown as Element)).toBe(false);
  });
});
