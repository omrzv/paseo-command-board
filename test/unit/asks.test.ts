import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askAnswerText, askComplete, type Ask } from "../../shared/asks";
import { attachSessionTools, createAskStore, needsYouTool, NEEDS_YOU_TOOL } from "../../server/asks";
import { modelAsk, parseInsightReply } from "../../server/insights";
import { flushAnswer, queueAnswer, resetPendingAnswersForTests, undoAnswer } from "../../client/tasks/actions/pending-answers";

const decision = (question: string, labels: string[], recommend: number | null = null) => ({ question, options: labels.map((label) => ({ label })), recommend });

describe("ask answers", () => {
  const ask: Pick<Ask, "decisions" | "source"> = { source: "agent", decisions: [decision("Cache backend?", ["Redis", "In-memory"]), decision("TTL?", ["1 h", "24 h"])] };

  it("names each question with its choice, own words included", () => {
    expect(askAnswerText(ask, [{ option: 0, words: "" }, { option: null, words: "48 h" }])).toBe("Cache backend?\n→ Redis\n\nTTL?\n→ 48 h");
    expect(askAnswerText(ask, [{ option: 1, words: "for now" }, { option: 1, words: "" }], "thanks")).toBe("Cache backend?\n→ In-memory: for now\n\nTTL?\n→ 24 h\n\nthanks");
  });

  it("sends a single inferred decision as the plain choice", () => {
    expect(askAnswerText({ source: "model", decisions: [decision("Staging or prod?", ["Staging", "Prod"])] }, [{ option: 0, words: "" }])).toBe("Staging");
  });

  it("is complete once every question has an option or words", () => {
    expect(askComplete(ask, [{ option: 0, words: "" }])).toBe(false);
    expect(askComplete(ask, [{ option: 0, words: "" }, { option: null, words: " " }])).toBe(false);
    expect(askComplete(ask, [{ option: 0, words: "" }, { option: null, words: "x" }])).toBe(true);
  });
});

describe("ask store and the needs_you tool", () => {
  let dir: string;
  let clock = 1_000;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "asks-")); clock = 1_000; });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const context = (id: string) => ({ agent: { id } as never, paseo: {} as never, signal: new AbortController().signal });

  it("keeps an agent's ask until its next turn, and prefers it to the model's reading", async () => {
    const store = createAskStore(join(dir, "asks.json"), () => clock);
    const tool = needsYouTool(store);
    expect(tool.name).toBe(NEEDS_YOU_TOOL);
    const result = await tool.execute({ kind: "decision", ask: "Pick a cache", decisions: [decision("Pick a cache", ["Redis", "LRU"], 0)] }, context("a"));
    expect(result.isError).toBeUndefined();
    const model = { ask: { agentId: "a", kind: "done" as const, ask: "Finished", context: null, decisions: [], links: [], source: "model" as const, at: 2_000 }, writtenAt: 2_000 };
    const [own] = await store.effective(["a"], () => model);
    expect(own).toMatchObject({ agentId: "a", kind: "decision", source: "agent", at: 1_000 });
    // The person answered: a new turn. The model's reading from before it is stale.
    clock = 3_000;
    await store.turnStarted("a");
    expect(await store.effective(["a"], () => model)).toEqual([]);
    // A reading written after the turn shows.
    expect(await store.effective(["a"], () => ({ ...model, writtenAt: 4_000 }))).toEqual([model.ask]);
    // It survives a restart.
    await tool.execute({ kind: "action", ask: "Log in to Vercel" }, context("b"));
    const again = createAskStore(join(dir, "asks.json"), () => clock);
    expect((await again.get("b"))?.ask).toBe("Log in to Vercel");
  });

  it("asks for options when the kind is decision", async () => {
    const tool = needsYouTool(createAskStore(join(dir, "asks.json")));
    const result = await tool.execute({ kind: "decision", ask: "Which?" }, context("a"));
    expect(result.isError).toBe(true);
  });

  it("attaches the tool to a person's interactive agent only", async () => {
    const handlers: Array<(input: { request: unknown }) => Promise<unknown>> = [];
    const server = { addHook: (_name: string, handler: (input: { request: unknown }) => Promise<unknown>) => { handlers.push(handler); return () => {}; }, before: vi.fn() };
    attachSessionTools(server as never, () => [needsYouTool(createAskStore(join(dir, "asks.json")))]);
    const request = { agentId: "a", purpose: "interactive", background: false, cwd: "/work", tools: [], provider: "claude" };
    const extended = await handlers[0]!({ request }) as { tools: Array<{ name: string }> };
    expect(extended.tools.map((tool) => tool.name)).toEqual([NEEDS_YOU_TOOL]);
    expect(await handlers[0]!({ request: { ...request, background: true } })).toBeUndefined();
    expect(await handlers[0]!({ request: { ...request, purpose: "history" } })).toBeUndefined();
    // A session that already has it is left alone.
    expect(await handlers[0]!({ request: { ...request, tools: extended.tools } })).toBeUndefined();
  });
});

describe("the insight model's reading", () => {
  it("reads needs from the reply, keeps options only for a decision, and drops a malformed one", () => {
    const reply = (needs: unknown) => JSON.stringify({ title: "Cache work", summary: "One. Two.", needs });
    expect(parseInsightReply(reply({ kind: "decision", ask: "Redis or LRU?", options: ["Redis", "LRU"], recommend: 0 }))?.needs).toEqual({ kind: "decision", ask: "Redis or LRU?", options: ["Redis", "LRU"], recommend: 0 });
    expect(parseInsightReply(reply({ kind: "review", ask: "Check the PR", options: ["a", "b"] }))?.needs?.options).toEqual([]);
    expect(parseInsightReply(reply({ kind: "nonsense" }))).toMatchObject({ title: "Cache work" });
    expect(parseInsightReply(reply({ kind: "nonsense" }))?.needs).toBeUndefined();
  });

  it("turns it into an ask the board shows", () => {
    const insight = { agentId: "a", title: "t", summary: "s", generatedAt: 5, needs: { kind: "decision" as const, ask: "Redis or LRU?", options: ["Redis", "LRU"], recommend: 1 } };
    expect(modelAsk(insight)).toEqual({ writtenAt: 5, ask: { agentId: "a", kind: "decision", ask: "Redis or LRU?", context: null, decisions: [decision("Redis or LRU?", ["Redis", "LRU"], 1)], links: [], source: "model", at: 5 } });
    expect(modelAsk({ ...insight, needs: null })).toBeUndefined();
  });
});

describe("answers wait before they go", () => {
  beforeEach(() => { vi.useFakeTimers(); resetPendingAnswersForTests(); });
  afterEach(() => { vi.useRealTimers(); });

  it("sends after the delay, unless undone; Send now sends at once", async () => {
    const send = vi.fn(async () => {});
    queueAnswer("a", "Redis", send, 6_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledWith("a", "Redis");
    queueAnswer("b", "Prod", send, 6_000);
    undoAnswer("b");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalledTimes(1);
    queueAnswer("c", "Staging", send, 6_000);
    flushAnswer("c", send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenLastCalledWith("c", "Staging");
  });
});

describe("waving an ask away (this fork)", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "asks-dismiss-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("hides the agent's ask and the model's reading until a newer one", async () => {
    let clock = 1_000;
    const store = createAskStore(join(dir, "asks.json"), () => clock);
    await store.set({ agentId: "a", kind: "action", ask: "Log in", context: null, decisions: [], links: [] });
    const model = { ask: { agentId: "a", kind: "action" as const, ask: "Run the digest", context: null, decisions: [], links: [], source: "model" as const, at: 1_500 }, writtenAt: 1_500 };
    clock = 2_000;
    await store.dismiss("a");
    expect(await store.effective(["a"], () => model)).toEqual([]);
    // A reading written later shows again.
    expect(await store.effective(["a"], () => ({ ...model, writtenAt: 2_500 }))).toHaveLength(1);
  });

  it("hides it on the board at once, and a newer ask from the agent shows", async () => {
    const { dismissAsk, isAskDismissed, resetAskDismissalsForTests, setAskDismisser } = await import("../../client/tasks/actions/ask-dismissals");
    resetAskDismissalsForTests();
    const remote = vi.fn(async () => ({ ok: true }));
    setAskDismisser(remote);
    dismissAsk("a", 100);
    expect(remote).toHaveBeenCalledWith("a");
    expect(isAskDismissed("a", 100)).toBe(true);
    expect(isAskDismissed("a", 200)).toBe(false);
    resetAskDismissalsForTests();
  });
});
