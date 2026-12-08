vi.mock("../../client/state/home-directory", () => ({ useHomeDirectory: () => undefined }));
import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

/**
 * This fork: the agent's whole conversation in the details panel
 * (`client/tasks/cards/conversation.tsx`), in Chat Polish's look. The
 * host's Markdown is stood in for by a host element carrying its text;
 * what is checked is which rows mount, in what order, how steps merge,
 * and how the view follows the bottom.
 */

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client", () => {
  const paseo = {};
  return { useRpc: () => vi.fn(), usePaseo: () => paseo };
});
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return {
    Icon: () => null,
    Markdown: (props: { children: string }) => React.createElement("Markdown", props, props.children),
    ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) => React.createElement("ScrollView", props, props.children),
    copyText: vi.fn(),
    useToast: () => ({ show() {}, error() {} }),
    TextInput: rn.TextInput,
  };
});
vi.mock("../../client/state/provider-family", () => ({ useCodexProvider: () => false }));
vi.mock("../../client/components/markdown/markdown-view", () => ({
  MarkdownView: (props: { text: string; streaming?: boolean }) => React.createElement("Markdown", { streaming: props.streaming === true }, props.text),
}));
vi.mock("../../client/components/tool-callouts", () => ({ ToolCallout: (props: object) => React.createElement("ToolCallout", props) }));
vi.mock("../../client/components/reasoning-trace", () => ({ ReasoningCard: (props: object) => React.createElement("ReasoningCard", props) }));
vi.mock("../../client/components/user-message", () => ({ UserMessage: (props: object) => React.createElement("UserMessage", props) }));
vi.mock("../../client/components/system-card", () => ({ SystemCard: (props: object) => React.createElement("SystemCard", props) }));
vi.mock("../../client/components/notice-callout", () => ({ NoticeCallout: (props: object) => React.createElement("NoticeCallout", props) }));
vi.mock("../../client/components/task-list", () => ({ TaskList: (props: object) => React.createElement("TaskList", props) }));

import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { AgentConversation, type AgentConversationProps } from "../../client/tasks/cards/conversation";
import { TaskDetailCards, type TaskDetailCardsProps } from "../../client/tasks/cards/detail-cards";
import { taskTokens } from "../../client/tasks/cards/tokens";
import { BOARD_STRINGS } from "../../client/tasks/board/strings";
import { previewSampleCards } from "../../client/tasks/sample-cards";
import { resetSectionChoices } from "../../client/tasks/cards/detail-collapse";
import type { ConversationFeed, ConversationRow, ConversationState } from "../../client/tasks/data/conversation";

const NOW = Date.parse("2026-12-08T10:00:00Z");
const THEME = { colors: {
  surface0: "#ffffff", surface1: "#f7f7f8", surface2: "#efeff1", border: "#e2e2e6",
  foreground: "#1b1b1f", foregroundMuted: "#6b6b75", accent: "#3b6fe0", accentForeground: "#ffffff",
  statusSuccess: "#1f8a5b", statusWarning: "#a36a00", statusDanger: "#d93636",
} };
const running = previewSampleCards(NOW).find((card) => card.id === "sample-running")!;
const idle = { ...running, lane: "done" as const };

let renderer: TestRenderer.ReactTestRenderer | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSectionChoices();
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

function row(seq: number, item: AgentTimelineItem): ConversationRow {
  return { key: `e1:${seq}`, item, seqStart: seq, seqEnd: seq, turnId: "t1", timestamp: "2026-12-08T09:59:00Z" };
}

function fakeFeed(initial: Partial<ConversationState>) {
  let state: ConversationState = { status: "ready", rows: [], epoch: "e1", hasOlder: false, older: "idle", error: null, ...initial };
  const listeners = new Set<() => void>();
  const close = vi.fn();
  const feed = {
    get: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    open: vi.fn(() => close),
    loadOlder: vi.fn(),
    refresh: vi.fn(),
  } satisfies ConversationFeed;
  return Object.assign(feed, {
    close,
    async set(next: Partial<ConversationState>) {
      await act(async () => { state = { ...state, ...next }; for (const listener of [...listeners]) listener(); });
    },
  });
}

const scroller = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const outer = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };

async function mount(element: React.ReactElement) {
  scroller.scrollTo.mockClear();
  scroller.scrollToEnd.mockClear();
  outer.scrollTo.mockClear();
  outer.scrollToEnd.mockClear();
  await act(async () => {
    renderer = TestRenderer.create(element, {
      createNodeMock: (node) => {
        const id = (node.props as { testID?: string }).testID;
        return id === "detail-conversation-scroll" ? scroller : id === "detail-tab-short-scroll" ? outer : null;
      },
    });
  });
  return renderer!.root;
}

function conversation(feed: ConversationFeed, card = running, extra: Partial<AgentConversationProps> = {}) {
  return <AgentConversation feed={feed} card={card} theme={THEME} tokens={taskTokens(THEME)} language="en" touch={false} padH={16} {...extra} />;
}

function byId(root: ReactTestInstance, id: string) {
  return root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
}

const KINDS = ["user", "reply", "thought", "tool", "steps", "plan", "notice", "envelope"];

/** The rows mounted, in order, by kind. */
function kinds(root: ReactTestInstance): string[] {
  const ids = new Set(KINDS.map((kind) => `detail-conversation-${kind}`));
  return root.findAll((node) => typeof node.type === "string" && ids.has(node.props.testID)).map((node) => String(node.props.testID).replace("detail-conversation-", ""));
}

/** The text drawn under a node, joined. */
function textOf(node: ReactTestInstance): string {
  return node.findAll((child) => String(child.type) === "Text").flatMap((child) => child.children.filter((part): part is string => typeof part === "string")).join(" ");
}

const scrollEvent = (offset: number, viewport = 400, content = 2000) => ({ nativeEvent: { contentOffset: { y: offset }, layoutMeasurement: { height: viewport }, contentSize: { height: content } } });

describe("agent conversation", () => {
  it("draws each kind of row in Chat Polish's look, the newest last", async () => {
    const feed = fakeFeed({ rows: [
      row(1, { type: "user_message", text: "Fix the login bug" }),
      row(2, { type: "reasoning", text: "Thinking about sessions" }),
      row(3, { type: "tool_call", callId: "c1", name: "Read", status: "completed", error: null, detail: { type: "read", filePath: "/src/login.ts" } } as AgentTimelineItem),
      row(4, { type: "todo", items: [{ text: "Find it", completed: true }, { text: "Fix it", completed: false, status: "in_progress" }] }),
      row(5, { type: "notification", level: "warning", message: "Slow tool" }),
      row(6, { type: "error", message: "Exploded" }),
      row(7, { type: "plugin", id: "x", pluginId: "other", kind: "k", version: 1, data: null }),
      row(8, { type: "assistant_message", text: "Fixed it." }),
    ] });
    const root = await mount(conversation(feed));
    expect(feed.open).toHaveBeenCalledTimes(1);
    // The thought, the read and the todo update between the prompt and the reply are one merged row; another plugin's item is not drawn.
    expect(kinds(root)).toEqual(["user", "steps", "notice", "notice", "reply"]);
    expect(textOf(byId(root, "detail-conversation-user")[0]!)).toBe("Fix the login bug");
    expect(textOf(byId(root, "detail-conversation-steps")[0]!)).toBe("Thought 1 time and read 1 file");
    expect(root.findByType("Markdown" as never).props.children).toBe("Fixed it.");
    // Open, the merged row lists each step as its own quiet row; the thought starts folded.
    await act(async () => byId(root, "detail-conversation-steps-row")[0]!.props.onPress());
    expect(kinds(root)).toEqual(["user", "steps", "thought", "tool", "plan", "notice", "notice", "reply"]);
    expect(textOf(byId(root, "detail-conversation-thought")[0]!)).toBe("Thought");
    expect(textOf(byId(root, "detail-conversation-tool")[0]!)).toBe("Read /src/login.ts");
    expect(textOf(byId(root, "detail-conversation-plan")[0]!)).toContain("Fix it");
    expect(byId(root, "detail-conversation-start")).toHaveLength(1);
  });

  it("merges the steps between two replies into one row that opens to each", async () => {
    const at = (seconds: number) => new Date(Date.parse("2026-12-08T09:00:00Z") + seconds * 1000).toISOString();
    const timed = (seq: number, seconds: number, item: AgentTimelineItem) => ({ ...row(seq, item), timestamp: at(seconds) });
    const feed = fakeFeed({ rows: [
      timed(1, 0, { type: "user_message", text: "Rename the helper" }),
      timed(2, 1, { type: "tool_call", callId: "c1", name: "Edit", status: "completed", error: null, detail: { type: "edit", filePath: "/repo/src/util/helper.ts", oldString: "old", newString: "new" } } as AgentTimelineItem),
      timed(3, 20, { type: "tool_call", callId: "c2", name: "Bash", status: "completed", error: null, detail: { type: "shell", command: "npm test", output: "ok", exitCode: 0 } } as AgentTimelineItem),
      timed(4, 42, { type: "assistant_message", text: "Renamed." }),
    ] });
    const root = await mount(conversation(feed, idle));
    expect(kinds(root)).toEqual(["user", "steps", "reply"]);
    const merged = byId(root, "detail-conversation-steps-row")[0]!;
    expect(textOf(merged)).toBe("Edited 1 file and ran 1 command 41s");
    expect(merged.props.accessibilityState).toEqual({ expanded: false });
    await act(async () => merged.props.onPress());
    expect(kinds(root)).toEqual(["user", "steps", "tool", "tool", "reply"]);
    const [edit, shell] = byId(root, "detail-conversation-tool");
    expect(textOf(edit!)).toBe("Edited …/src/util/helper.ts +1 −1");
    expect(textOf(shell!)).toBe("Ran npm test");
    // A tool row opens to its diff or output.
    await act(async () => edit!.findAll((node) => String(node.type) === "Pressable")[0]!.props.onPress());
    expect(textOf(byId(root, "detail-conversation-tool")[0]!)).toContain("new");
  });

  it("names the step in progress while the turn adds to its steps", async () => {
    const feed = fakeFeed({ rows: [
      row(1, { type: "user_message", text: "Run the tests" }),
      row(2, { type: "reasoning", text: "Checking the suite" }),
      row(3, { type: "tool_call", callId: "c1", name: "Bash", status: "running", error: null, detail: { type: "shell", command: "npm test" } } as AgentTimelineItem),
    ] });
    const root = await mount(conversation(feed, running));
    expect(kinds(root)).toEqual(["user", "steps"]);
    expect(textOf(byId(root, "detail-conversation-steps-row")[0]!)).toBe("Running npm test 2 steps");
  });

  it("draws a harness envelope as a quiet row, not as the person's words", async () => {
    const feed = fakeFeed({ rows: [row(1, { type: "user_message", text: "<system-reminder>Remember to run the tests.</system-reminder>" })] });
    const root = await mount(conversation(feed, idle));
    expect(kinds(root)).toEqual(["envelope"]);
  });

  it("says when it is reading, failed or empty, and retries", async () => {
    const feed = fakeFeed({ status: "loading" });
    const root = await mount(conversation(feed, idle));
    expect(byId(root, "detail-conversation-loading")).toHaveLength(1);
    await feed.set({ status: "error", error: "offline" });
    await act(async () => byId(root, "detail-conversation-retry")[0]!.props.onPress());
    expect(feed.refresh).toHaveBeenCalledTimes(1);
    await feed.set({ status: "ready", error: null });
    expect(byId(root, "detail-conversation-empty")).toHaveLength(1);
  });

  it("mounts only the newest rows, adds a page at the top and holds the reader's place", async () => {
    const rows = Array.from({ length: 50 }, (_, index) => row(index + 1, { type: "assistant_message", text: `Reply ${index + 1}` }));
    const feed = fakeFeed({ rows, hasOlder: true });
    const root = await mount(conversation(feed, idle));
    const scroll = byId(root, "detail-conversation-scroll")[0]!;
    expect(root.findAllByType("Markdown" as never)).toHaveLength(30);
    expect(root.findAllByType("Markdown" as never)[0]!.props.children).toBe("Reply 21");
    act(() => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      scroll.props.onContentSizeChange(300, 2000);
    });
    // Opened at the bottom.
    expect(scroller.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    await act(async () => scroll.props.onScroll(scrollEvent(100)));
    expect(root.findAllByType("Markdown" as never)).toHaveLength(50);
    act(() => scroll.props.onContentSizeChange(300, 3200));
    // The rows added above push the reader's place down by their height.
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ y: 1300, animated: false });
    expect(feed.loadOlder).not.toHaveBeenCalled();
    // Every row read is shown: the top now reads the page before them.
    await act(async () => scroll.props.onScroll(scrollEvent(50, 400, 3200)));
    expect(feed.loadOlder).toHaveBeenCalledTimes(1);
    await feed.set({ older: "loading" });
    expect(byId(root, "detail-conversation-older-loading")).toHaveLength(1);
    const earlier = Array.from({ length: 10 }, (_, index) => row(-10 + index, { type: "user_message", text: `Early ${index}` }));
    await feed.set({ rows: [...earlier, ...rows], older: "idle", hasOlder: false });
    expect(byId(root, "detail-conversation-user")).toHaveLength(10);
    expect(byId(root, "detail-conversation-start")).toHaveLength(1);
  });

  it("reads earlier pages while the rows do not fill the box", async () => {
    const feed = fakeFeed({ rows: [row(1, { type: "assistant_message", text: "Only one" })], hasOlder: true });
    const root = await mount(conversation(feed, idle));
    const scroll = byId(root, "detail-conversation-scroll")[0]!;
    act(() => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      scroll.props.onContentSizeChange(300, 120);
    });
    expect(feed.loadOlder).toHaveBeenCalled();
  });

  it("follows new rows only at the bottom, and jumps back to the latest", async () => {
    const rows = Array.from({ length: 5 }, (_, index) => row(index + 1, { type: "assistant_message", text: `Reply ${index + 1}` }));
    const feed = fakeFeed({ rows });
    const root = await mount(conversation(feed, idle));
    const scroll = byId(root, "detail-conversation-scroll")[0]!;
    act(() => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      scroll.props.onContentSizeChange(300, 1000);
    });
    expect(byId(root, "detail-conversation-latest")).toHaveLength(0);
    await act(async () => scroll.props.onScroll(scrollEvent(600, 400, 1000)));
    expect(byId(root, "detail-conversation-latest")).toHaveLength(0);
    await act(async () => scroll.props.onScroll(scrollEvent(300, 400, 1000)));
    expect(byId(root, "detail-conversation-latest")).toHaveLength(1);
    scroller.scrollToEnd.mockClear();
    await feed.set({ rows: [...rows, row(6, { type: "assistant_message", text: "New" })] });
    act(() => scroll.props.onContentSizeChange(300, 1200));
    expect(scroller.scrollToEnd).not.toHaveBeenCalled();
    await act(async () => byId(root, "detail-conversation-latest")[0]!.props.onPress());
    expect(scroller.scrollToEnd).toHaveBeenLastCalledWith({ animated: true });
    expect(byId(root, "detail-conversation-latest")).toHaveLength(0);
    act(() => scroll.props.onContentSizeChange(300, 1400));
    expect(scroller.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });

  it("brings the person's own new message into view", async () => {
    const rows = [row(1, { type: "assistant_message", text: "Question?" })];
    const feed = fakeFeed({ rows });
    const root = await mount(conversation(feed, idle));
    const scroll = byId(root, "detail-conversation-scroll")[0]!;
    await act(async () => scroll.props.onScroll(scrollEvent(0, 400, 1000)));
    scroller.scrollToEnd.mockClear();
    await feed.set({ rows: [...rows, row(2, { type: "user_message", text: "Answer" })] });
    expect(scroller.scrollToEnd).toHaveBeenCalledWith({ animated: true });
  });
});

describe("details with a conversation", () => {
  function props(extra: Partial<TaskDetailCardsProps>): TaskDetailCardsProps {
    return {
      card: idle, theme: THEME, now: NOW, language: "en", strings: BOARD_STRINGS.en.sidebar,
      firstPrompt: { prompt: { state: "ready", text: "First" }, load() {} },
      lastMessage: { prompt: { state: "ready", text: "Reply" }, load() {} },
      onReply: async () => {},
      ...extra,
    };
  }

  it("makes the messages tab the whole conversation, with the reply box under it", async () => {
    const feed = fakeFeed({ rows: [row(1, { type: "user_message", text: "First" }), row(2, { type: "assistant_message", text: "Reply" })] });
    const root = await mount(<TaskDetailCards {...props({ tabs: true, conversation: feed })} />);
    expect(byId(root, "detail-conversation")).toHaveLength(1);
    expect(byId(root, "detail-conversation-scroll")).toHaveLength(1);
    // The latest reply is the conversation's last row, not a section of its own.
    for (const section of ["detail-prompt", "detail-human", "detail-message"]) expect(byId(root, section)).toHaveLength(0);
    expect(byId(root, "detail-reply")).toHaveLength(1);
    expect(byId(root, "detail-insight").length + byId(root, "detail-header").length).toBeGreaterThan(0);
    await act(async () => byId(root, "detail-tab-info")[0]!.props.onPress());
    expect(byId(root, "detail-location")).toHaveLength(1);
  });

  it("scrolls inline in a touch card's one scroller and opens at its bottom", async () => {
    const feed = fakeFeed({ rows: [row(1, { type: "assistant_message", text: "Reply" })] });
    const root = await mount(<TaskDetailCards {...props({ tabs: true, scrollHeader: true, touch: true, conversation: feed })} />);
    expect(byId(root, "detail-conversation")).toHaveLength(1);
    expect(byId(root, "detail-conversation-scroll")).toHaveLength(0);
    const scroll = byId(root, "detail-tab-short-scroll")[0]!;
    expect(outer.scrollToEnd).toHaveBeenCalled();
    act(() => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 500 } } });
      scroll.props.onScroll(scrollEvent(0, 500, 1400));
    });
    expect(byId(root, "detail-conversation-latest")).toHaveLength(1);
    outer.scrollToEnd.mockClear();
    act(() => scroll.props.onContentSizeChange(300, 1500));
    expect(outer.scrollToEnd).not.toHaveBeenCalled();
    await act(async () => byId(root, "detail-conversation-latest")[0]!.props.onPress());
    expect(outer.scrollToEnd).toHaveBeenCalledWith({ animated: true });
  });

  it("gives the conversation a box under the header where the card scrolls as a whole", async () => {
    const feed = fakeFeed({ rows: [row(1, { type: "assistant_message", text: "Reply" })] });
    const root = await mount(<TaskDetailCards {...props({ conversation: feed })} />);
    const box = byId(root, "detail-conversation")[0]!;
    expect(box.props.style).toMatchObject({ height: expect.any(Number) });
    expect(byId(root, "detail-message")).toHaveLength(0);
    expect(byId(root, "detail-reply")).toHaveLength(1);
    expect(byId(root, "detail-location")).toHaveLength(1);
  });

  it("keeps the sections where no conversation is given", async () => {
    const root = await mount(<TaskDetailCards {...props({ tabs: true })} />);
    expect(byId(root, "detail-conversation")).toHaveLength(0);
    expect(byId(root, "detail-message")).toHaveLength(1);
  });
});
