import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  CONVERSATION_PAGE,
  CONVERSATION_TAIL,
  agentConversationFeed,
  createConversationFeed,
  mergeStreamRow,
  prependPage,
  rowsOf,
  spliceTail,
  type ConversationCursor,
  type ConversationEvent,
  type ConversationPage,
  type ConversationSource,
} from "../../client/tasks/data/conversation";
import { readSubagentConversation } from "../../server/subagent-conversation";

/** This fork: the details panel's whole-conversation feed (`client/tasks/data/conversation.ts`). */

type Entry = ConversationPage["entries"][number];

const user = (text: string): AgentTimelineItem => ({ type: "user_message", text });
const reply = (text: string, messageId?: string): AgentTimelineItem => ({ type: "assistant_message", text, ...(messageId ? { messageId } : {}) });
const tool = (callId: string, status: "running" | "completed"): AgentTimelineItem => ({ type: "tool_call", callId, name: "Read", status, error: null, detail: { type: "read", filePath: "/a.ts" } } as AgentTimelineItem);

function entry(seqStart: number, item: AgentTimelineItem, seqEnd = seqStart, turnId = "t1"): Entry {
  return { item, seqStart, seqEnd, turnId, timestamp: "2026-12-08T10:00:00Z" };
}

function page(entries: Entry[], options: { epoch?: string; hasOlder?: boolean } = {}): ConversationPage {
  const epoch = options.epoch ?? "e1";
  const first = entries[0];
  const last = entries[entries.length - 1];
  return {
    epoch,
    entries,
    startCursor: first ? { epoch, seq: first.seqStart } : null,
    endCursor: last ? { epoch, seq: last.seqEnd } : null,
    hasOlder: options.hasOlder ?? false,
    error: null,
  };
}

function live(seq: number, item: AgentTimelineItem, epoch = "e1", turnId = "t1"): ConversationEvent {
  return { agentId: "a", seq, epoch, timestamp: "2026-12-08T10:00:01Z", event: { type: "timeline", item, provider: "claude", turnId } } as unknown as ConversationEvent;
}

function control(type: string, extra: object = {}): ConversationEvent {
  return { agentId: "a", event: { type, ...extra } } as unknown as ConversationEvent;
}

/** A source whose reads the test answers, and whose live events it sends. */
function fakeSource() {
  const reads: Array<{ request: { direction: string; cursor?: ConversationCursor; limit: number }; resolve(page: ConversationPage): void; reject(error: Error): void }> = [];
  let handler: ((event: ConversationEvent) => void) | null = null;
  let ready: { resolve(): void; reject(error: Error): void } | null = null;
  const order: string[] = [];
  const unsubscribe = vi.fn();
  const source: ConversationSource = {
    page(request) {
      order.push(`page:${request.direction}`);
      return new Promise((resolve, reject) => reads.push({ request, resolve, reject }));
    },
    subscribe(next) {
      order.push("subscribe");
      handler = next;
      const promise = new Promise<void>((resolve, reject) => { ready = { resolve, reject }; });
      return Object.assign(() => { unsubscribe(); handler = null; }, { ready: promise });
    },
  };
  return {
    source,
    reads,
    order,
    unsubscribe,
    send: (event: ConversationEvent) => handler?.(event),
    ready: async () => { ready?.resolve(); await flush(); },
    fail: async (error: Error) => { ready?.reject(error); await flush(); },
    answer: async (value: ConversationPage, at = reads.length - 1) => { reads[at]!.resolve(value); await flush(); },
  };
}

async function flush() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

const texts = (rows: readonly { item: AgentTimelineItem }[]) => rows.map((row) => row.item.type === "tool_call" ? `tool:${row.item.callId}:${row.item.status}` : `${row.item.type}:${(row.item as { text?: string }).text ?? ""}`);

afterEach(() => {
  vi.useRealTimers();
});

describe("conversation rows", () => {
  it("folds a reply's chunks and a tool call's states the way the projection does", () => {
    let rows = rowsOf(page([entry(1, user("Fix it"))]));
    rows = mergeStreamRow(rows, "e1", 2, reply("Look"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 3, reply("ing now"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 4, tool("c1", "running"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 5, reply("Found it"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 6, tool("c1", "completed"), "t1", undefined);
    expect(texts(rows)).toEqual(["user_message:Fix it", "assistant_message:Looking now", "tool:c1:completed", "assistant_message:Found it"]);
    // The live row's key is the projected row's: the epoch and its first sequence number.
    expect(rows.map((row) => row.key)).toEqual(["e1:1", "e1:2", "e1:4", "e1:5"]);
    expect(rows[2]!.seqEnd).toBe(6);
  });

  it("starts a new reply row for another message or another turn", () => {
    let rows = mergeStreamRow([], "e1", 1, reply("One", "m1"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 2, reply("Two", "m2"), "t1", undefined);
    rows = mergeStreamRow(rows, "e1", 3, reply("Three"), "t2", undefined);
    expect(texts(rows)).toEqual(["assistant_message:One", "assistant_message:Two", "assistant_message:Three"]);
  });

  it("splices a fresh tail over the rows held, keeping earlier pages and unchanged row objects", () => {
    const held = rowsOf(page([entry(1, user("a")), entry(2, reply("b")), entry(3, tool("c1", "running"), 3), entry(4, reply("c"))]));
    const fresh = page([entry(3, tool("c1", "completed"), 5), entry(4, reply("c")), entry(6, reply("d"))]);
    const { rows, kept } = spliceTail(held, "e1", fresh);
    expect(kept).toBe(true);
    expect(texts(rows)).toEqual(["user_message:a", "assistant_message:b", "tool:c1:completed", "assistant_message:c", "assistant_message:d"]);
    expect(rows[0]).toBe(held[0]);
    // The reply the tail repeats unchanged keeps its object, so its view does not draw again.
    expect(rows[3]).toBe(held[3]);
  });

  it("drops the rows held when the tail does not reach them or is another epoch", () => {
    const held = rowsOf(page([entry(1, user("a")), entry(2, reply("b"))]));
    expect(spliceTail(held, "e1", page([entry(90, reply("far"))])).kept).toBe(false);
    expect(texts(spliceTail(held, "e1", page([entry(90, reply("far"))])).rows)).toEqual(["assistant_message:far"]);
    expect(texts(spliceTail(held, "e1", page([entry(1, user("new"))], { epoch: "e2" })).rows)).toEqual(["user_message:new"]);
  });

  it("puts an earlier page in front, leaving out what it repeats", () => {
    const held = rowsOf(page([entry(5, tool("c1", "completed"), 7), entry(8, reply("late"))]));
    const older = page([entry(3, user("early")), entry(4, reply("then")), entry(5, tool("c1", "running"), 5)]);
    expect(texts(prependPage(held, older))).toEqual(["user_message:early", "assistant_message:then", "tool:c1:completed", "assistant_message:late"]);
  });
});

describe("conversation feed", () => {
  it("observes before it reads, folds rows that arrive meanwhile, and draws live chunks together", async () => {
    vi.useFakeTimers();
    const fake = fakeSource();
    const feed = createConversationFeed(fake.source);
    const listener = vi.fn();
    feed.subscribe(listener);
    const close = feed.open();
    expect(fake.order).toEqual(["subscribe"]);
    await fake.ready();
    expect(fake.order).toEqual(["subscribe", "page:tail"]);
    expect(fake.reads[0]!.request).toEqual({ direction: "tail", limit: CONVERSATION_TAIL });
    expect(feed.get().status).toBe("loading");
    // A chunk that lands while the tail is read waits for it.
    fake.send(live(3, reply(" there")));
    await fake.answer(page([entry(1, user("Hi")), entry(2, reply("Hello"))]));
    expect(texts(feed.get().rows)).toEqual(["user_message:Hi", "assistant_message:Hello there"]);
    listener.mockClear();
    fake.send(live(4, reply("!")));
    fake.send(live(5, reply("!")));
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(texts(feed.get().rows)).toEqual(["user_message:Hi", "assistant_message:Hello there!!"]);
    close();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("reads the tail again after a gap, a reconnect or a turn's end, and starts over on a replacement", async () => {
    const fake = fakeSource();
    const feed = createConversationFeed(fake.source);
    feed.open();
    await fake.ready();
    await fake.answer(page([entry(1, user("a")), entry(2, reply("b"))], { hasOlder: true }));
    // A gap in the sequence.
    fake.send(live(9, reply("x")));
    await flush();
    expect(fake.reads).toHaveLength(2);
    await fake.answer(page([entry(2, reply("b")), entry(3, tool("c1", "completed"), 8), entry(9, reply("x"))]));
    expect(texts(feed.get().rows)).toEqual(["user_message:a", "assistant_message:b", "tool:c1:completed", "assistant_message:x"]);
    // The earlier pages are still there to read.
    expect(feed.get().hasOlder).toBe(true);
    fake.send(control("subscription_restored"));
    await flush();
    expect(fake.reads).toHaveLength(3);
    await fake.answer(page([entry(9, reply("x")), entry(10, user("more"))]));
    expect(texts(feed.get().rows).slice(-2)).toEqual(["assistant_message:x", "user_message:more"]);
    fake.send(control("turn_completed", { provider: "claude" }));
    await flush();
    expect(fake.reads).toHaveLength(4);
    await fake.answer(page([entry(10, user("more"))]));
    fake.send(control("replacement", { epoch: "e2" }));
    expect(feed.get().rows).toEqual([]);
    await flush();
    await fake.answer(page([entry(1, user("rewound"))], { epoch: "e2" }));
    expect(texts(feed.get().rows)).toEqual(["user_message:rewound"]);
    expect(feed.get().epoch).toBe("e2");
  });

  it("pages back from the first row until the timeline says there is nothing older", async () => {
    const fake = fakeSource();
    const feed = createConversationFeed(fake.source);
    feed.open();
    await fake.ready();
    await fake.answer(page([entry(50, user("late"))], { hasOlder: true }));
    feed.loadOlder();
    feed.loadOlder();
    await flush();
    expect(fake.reads).toHaveLength(2);
    expect(fake.reads[1]!.request).toEqual({ direction: "before", cursor: { epoch: "e1", seq: 50 }, limit: CONVERSATION_PAGE });
    expect(feed.get().older).toBe("loading");
    await fake.answer(page([entry(20, user("early")), entry(21, reply("then"))], { hasOlder: true }));
    expect(texts(feed.get().rows)).toEqual(["user_message:early", "assistant_message:then", "user_message:late"]);
    feed.loadOlder();
    await flush();
    expect(fake.reads[2]!.request.cursor).toEqual({ epoch: "e1", seq: 20 });
    // The same page again is no progress: paging stops rather than asking forever.
    await fake.answer(page([entry(20, user("early"))], { hasOlder: true }));
    expect(feed.get().hasOlder).toBe(false);
    expect(feed.get().older).toBe("idle");
  });

  it("reports a failed read and subscribes again on retry", async () => {
    const fake = fakeSource();
    const feed = createConversationFeed(fake.source);
    feed.open();
    await fake.fail(new Error("offline"));
    expect(feed.get()).toMatchObject({ status: "error", error: "offline" });
    feed.refresh();
    expect(fake.order).toEqual(["subscribe", "subscribe"]);
    await fake.ready();
    await fake.answer(page([entry(1, user("back"))]));
    expect(feed.get()).toMatchObject({ status: "ready", error: null });
    // A subscription error released the observation: the retry subscribes again too.
    fake.send(control("error", { error: "dropped" }));
    expect(feed.get().error).toBe("dropped");
    feed.refresh();
    expect(fake.order.filter((step) => step === "subscribe")).toHaveLength(3);
  });

  it("reads a source without live events again on a timer while asked to", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => page([entry(1, reply("report"))]));
    const feed = createConversationFeed({ page: read });
    const close = feed.open({ poll: 5000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(texts(feed.get().rows)).toEqual(["assistant_message:report"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(2);
    close();
    await vi.advanceTimersByTimeAsync(10000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("has no feed where the API cannot read timelines, and one per agent where it can", () => {
    expect(agentConversationFeed(undefined as never, "a")).toBeNull();
    const api = { agents: { ref: vi.fn(() => ({ timeline: { refetch: vi.fn(), subscribe: vi.fn() } })) } };
    const feed = agentConversationFeed(api as never, "a");
    expect(feed).not.toBeNull();
    expect(agentConversationFeed(api as never, "a")).toBe(feed);
    expect(agentConversationFeed(api as never, "b")).not.toBe(feed);
    // The handle is taken when the feed first reads.
    expect(api.agents.ref).not.toHaveBeenCalled();
  });
});

describe("subagent conversation server", () => {
  it("passes whole items and cursors through, and says why it could not read", async () => {
    const close = vi.fn(async () => {});
    const fetchProviderSubagentTimeline = vi.fn(async () => ({
      epoch: "s1",
      rows: [{ item: { type: "assistant_message", text: "done" }, timestamp: "t", seq: 4 }, { item: { type: "tool_call", callId: "c" }, seq: 6, seqStart: 5, seqEnd: 6 }],
      startCursor: { epoch: "s1", seq: 4 },
      endCursor: { epoch: "s1", seq: 6 },
      hasOlder: true,
    }));
    const result = await readSubagentConversation(async () => ({ fetchProviderSubagentTimeline, close }), { parentAgentId: "p", subagentId: "s", direction: "before", cursor: { epoch: "s1", seq: 9 }, limit: 40 });
    expect(fetchProviderSubagentTimeline).toHaveBeenCalledWith("p", "s", { direction: "before", limit: 40, cursor: { epoch: "s1", seq: 9 } });
    expect(result).toEqual({
      epoch: "s1",
      rows: [{ item: { type: "assistant_message", text: "done" }, timestamp: "t", seqStart: 4, seqEnd: 4 }, { item: { type: "tool_call", callId: "c" }, seqStart: 5, seqEnd: 6 }],
      startCursor: { epoch: "s1", seq: 4 },
      endCursor: { epoch: "s1", seq: 6 },
      hasOlder: true,
      error: null,
    });
    expect(close).toHaveBeenCalled();
    expect((await readSubagentConversation(async () => ({ close }), { parentAgentId: "p", subagentId: "s", direction: "tail", limit: 40 })).error).toBe("This Paseo cannot read subagent timelines.");
    expect((await readSubagentConversation(async () => null, { parentAgentId: "p", subagentId: "s", direction: "tail", limit: 40 })).error).toBe("Could not reach the Paseo daemon.");
  });
});
