import React, { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, View, useWindowDimensions, type NativeScrollEvent } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { ExtendedThemeTokens } from "../../components/theme-tokens";
import { useThemeTokens } from "../../components/theme-tokens";
import { useEnhancerPreferences } from "../../preferences";
import { MarkdownView } from "../../components/markdown/markdown-view";
import { ToolCallout } from "../../components/tool-callouts";
import { ReasoningCard } from "../../components/reasoning-trace";
import { UserMessage } from "../../components/user-message";
import { SystemCard } from "../../components/system-card";
import { NoticeCallout } from "../../components/notice-callout";
import { TaskList } from "../../components/task-list";
import { HostAgentStateContext } from "../../components/agent-row-target";
import { parseSystemEnvelope } from "../../system-envelope";
import { isAssistantPlaceholder } from "../../assistant-text";
import { classifyTool, type ToolCallPayload, type ToolCallView } from "../../tools/classify";
import { transformCompaction, transformToolCall } from "../../tools/transform";
import { reasoningText, segmentReasoning } from "../../reasoning/segment";
import { useCodexProvider } from "../../state/provider-family";
import { PathContext } from "../../ui/path-text";
import { SyncedLoader } from "../../ui/synced-loader";
import { SelectionTranslationScope } from "../../translation/ui";
import type { TaskListData, TaskStatus } from "../../../shared/contracts";
import { TaskText as Text, HOST_FONT as F, useTasksFontAdjustment } from "../typography";
import { turnRunning, type TaskCard } from "../model";
import type { TasksLanguage } from "../i18n";
import type { ConversationFeed, ConversationRow } from "../data/conversation";
import { tipProps } from "./card-hints";
import type { TaskTokens } from "./tokens";

/**
 * This fork: the agent's whole conversation in the details panel, read as
 * in its own tab: the person's messages, the replies as Markdown, thoughts
 * folded, each tool call one row that opens to its input and output, and
 * notices and errors. The newest is at the bottom and the panel opens there.
 *
 * Rows are the plugin's own chat views (`ToolCallout`, `ReasoningCard`,
 * `UserMessage`, `MarkdownView`), drawn outside the host's timeline as the
 * settings preview draws them. Only a window of the rows read is mounted:
 * the newest few, and a page more each time the reader reaches the top
 * (reading an earlier page when every row read is shown). Each row is
 * memoized on its row object, which the feed keeps while it is unchanged,
 * so a live chunk draws only the reply it extends.
 *
 * The view follows new rows while the reader is at the bottom; scrolled up,
 * it holds still and offers a jump to the latest.
 *
 * It scrolls in one of two ways. On its own (`AgentConversation` without
 * `scroll`), in a box that fills its page or has a height, reading earlier
 * rows as the reader reaches its top. Or inline, in a scroller the details
 * already have (the touch sheet's, where the header scrolls away above the
 * tabs): the caller hands that scroller's events to a `ConversationScroll`,
 * and earlier rows come with a press, so the header above stays reachable.
 */

/** Rows mounted when the conversation opens in a scroller of its own, and kept while following the bottom. */
const WINDOW = 30;
/** Inline, under the header: fewer, so the header is a short scroll up. */
const INLINE_WINDOW = 12;
/** Rows added at the top each time the reader asks for earlier ones. */
const PAGE = 30;
/** Within this of the bottom counts as at the bottom. */
const BOTTOM_SLACK = 32;
/** Within this of the top asks for earlier rows (a scroller of its own). */
const TOP_SLACK = 240;

type ScrollNode = { scrollTo?(options: { y: number; animated?: boolean }): void; scrollToEnd?(options?: { animated?: boolean }): void };

/**
 * A scroller as the conversation follows it: where it is, whether the reader
 * is at the bottom, and the place to hold while rows are added above. The
 * scroller's owner calls `onScroll`, `onContentSize` and `onViewport`.
 */
export interface ConversationScroll {
  attach(node: ScrollNode | null): void;
  onScroll(native: Pick<NativeScrollEvent, "contentOffset"> & Partial<Pick<NativeScrollEvent, "layoutMeasurement" | "contentSize">>): void;
  onContentSize(height: number): void;
  onViewport(height: number): void;
  /** The reader has left the bottom. */
  away(): boolean;
  subscribe(listener: () => void): () => void;
  jump(): void;
}

interface ScrollInternals extends ConversationScroll {
  metrics: { offset: number; viewport: number; content: number };
  pinned: boolean;
  /** Rows were added at the top: the offset and content height to hold the reader's place from. */
  anchor: { offset: number; content: number } | null;
  toEnd(animated: boolean): void;
  scrollTo(y: number): void;
  /** What the conversation does when the scroller moves or its content changes. */
  bind(handlers: { content(): void; scrolled(): void; jump(): void } | null): void;
}

export function createConversationScroll(): ConversationScroll {
  let node: ScrollNode | null = null;
  let handlers: { content(): void; scrolled(): void; jump(): void } | null = null;
  let away = false;
  const listeners = new Set<() => void>();
  const setAway = (next: boolean) => {
    if (next === away) return;
    away = next;
    for (const listener of [...listeners]) listener();
  };
  const scroll: ScrollInternals = {
    metrics: { offset: 0, viewport: 0, content: 0 },
    pinned: true,
    anchor: null,
    attach(next) { node = next; },
    toEnd(animated) { node?.scrollToEnd?.({ animated }); },
    scrollTo(y) {
      scroll.metrics.offset = y;
      node?.scrollTo?.({ y, animated: false });
    },
    bind(next) { handlers = next; },
    onScroll(native) {
      const metrics = scroll.metrics;
      metrics.offset = Math.max(0, native.contentOffset.y);
      if (native.layoutMeasurement) metrics.viewport = native.layoutMeasurement.height;
      if (native.contentSize) metrics.content = native.contentSize.height;
      scroll.pinned = metrics.viewport <= 0 || metrics.offset + metrics.viewport >= metrics.content - BOTTOM_SLACK;
      setAway(!scroll.pinned);
      handlers?.scrolled();
    },
    onContentSize(height) {
      scroll.metrics.content = height;
      const held = scroll.anchor;
      if (held) {
        scroll.anchor = null;
        scroll.scrollTo(Math.max(0, held.offset + (height - held.content)));
        return;
      }
      if (scroll.pinned) scroll.toEnd(false);
      handlers?.content();
    },
    onViewport(height) {
      scroll.metrics.viewport = height;
      if (scroll.pinned) scroll.toEnd(false);
      handlers?.content();
    },
    away: () => away,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    jump() {
      scroll.pinned = true;
      setAway(false);
      handlers?.jump();
      scroll.toEnd(true);
    },
  };
  return scroll;
}

export interface AgentConversationProps {
  feed: ConversationFeed;
  card: TaskCard;
  theme: PluginTheme;
  tokens: TaskTokens;
  language: TasksLanguage;
  touch: boolean;
  /** The card's text inset. */
  padH: number;
  /** Inline in the caller's scroller, which hands its events here; absent scrolls on its own. */
  scroll?: ConversationScroll;
  /** Inline: the page is the one shown. A hidden page neither follows nor moves the scroller. */
  active?: boolean;
  /** Inline: the caller restores a saved offset, so the view does not jump to the bottom when it opens. */
  restoring?: boolean;
  /** On its own: a box of most of the window's height (in a panel that scrolls as a whole); else it fills its parent. */
  boxed?: boolean;
  /** Drawn after the last row: the pending questions. */
  footer?: React.ReactNode;
  /** A provider subagent is read on a timer while it runs; others follow live. */
  poll?: number;
  /** The session whose translation settings apply to selections. */
  translationAgentId?: string;
  testID?: string;
}

interface RowContext {
  tokens: ExtendedThemeTokens;
  compact: boolean;
  variant: ReturnType<typeof useEnhancerPreferences>["markdownVariant"];
  font: number;
  codex: boolean;
  agentId: string;
  translationAgentId?: string;
  onRevealPath?(path: string, onMissing?: () => void): void;
}

export function AgentConversation(props: AgentConversationProps) {
  return props.boxed ? <WindowBox {...props} /> : <ConversationView {...props} />;
}

/** The box's height follows the window; only the conversation draws again as it resizes, not the details around it. */
function WindowBox(props: AgentConversationProps) {
  const window = useWindowDimensions();
  return <ConversationView {...props} height={Math.max(320, Math.round(window.height * 0.6))} />;
}

function ConversationView(props: AgentConversationProps & { height?: number }) {
  const { feed, card, tokens } = props;
  const inline = props.scroll !== undefined;
  const [own] = useState(createConversationScroll);
  const scroll = (props.scroll ?? own) as ScrollInternals;
  const active = !inline || props.active !== false;
  const state = useSyncExternalStore(feed.subscribe, feed.get, feed.get);
  const running = turnRunning(card) && card.closed !== true;
  const poll = running ? props.poll : undefined;
  useEffect(() => feed.open(poll ? { poll } : undefined), [feed, poll]);

  const preferences = useEnhancerPreferences();
  const prose = useThemeTokens(props.theme, preferences);
  const adjustment = useTasksFontAdjustment();
  const codex = useCodexProvider(card.provider);
  const { reveal } = useContext(PathContext);
  const context = useMemo<RowContext>(() => ({
    tokens: prose,
    compact: props.touch,
    variant: preferences.markdownVariant,
    // The details' reading size, as the latest reply had it (`TimelineTextBody`).
    font: Math.round(prose.typography.content.size * 0.9 * adjustment),
    codex,
    agentId: card.id,
    translationAgentId: props.translationAgentId,
    onRevealPath: reveal,
  }), [prose, props.touch, preferences.markdownVariant, adjustment, codex, card.id, props.translationAgentId, reveal]);

  const windowSize = inline ? INLINE_WINDOW : WINDOW;
  const rows = state.rows;
  // The first row mounted, by key; null until there are rows.
  const [start, setStart] = useState<string | null>(null);
  let from = start === null ? -1 : rows.findIndex((row) => row.key === start);
  if (from < 0) from = Math.max(0, rows.length - windowSize);
  const shown = rows.slice(from);

  /** The reader asked for earlier rows before the page arrived. */
  const wantOlder = useRef(false);
  const live = useRef({ rows, from, hasOlder: state.hasOlder, older: state.older, active, windowSize });
  live.current = { rows, from, hasOlder: state.hasOlder, older: state.older, active, windowSize };

  /** Shows earlier rows: those read and not mounted, else the page before them. */
  const showOlder = useCallback(() => {
    const now = live.current;
    if (scroll.anchor || !now.active) return;
    if (now.from > 0) {
      scroll.anchor = { offset: scroll.metrics.offset, content: scroll.metrics.content };
      setStart(now.rows[Math.max(0, now.from - PAGE)]!.key);
      return;
    }
    if (now.hasOlder && now.older !== "loading") {
      wantOlder.current = true;
      feed.loadOlder();
    }
  }, [feed, scroll]);

  // A page shown for the first time (or again) starts at the bottom, unless its offset is being restored.
  const opened = useRef(false);
  useEffect(() => {
    if (!active) { opened.current = false; return; }
    if (opened.current) return;
    opened.current = true;
    if (inline && props.restoring) { scroll.pinned = false; return; }
    if (!inline || scroll.pinned) scroll.toEnd(false);
  }, [active, inline, props.restoring, scroll]);

  useEffect(() => {
    if (!active) return;
    scroll.bind({
      content() {
        // Too few rows to scroll (a scroller of its own): read earlier ones until the box is full or there are none.
        const { content, viewport } = scroll.metrics;
        if (!inline && viewport > 0 && content > 0 && content <= viewport + 1) showOlder();
      },
      scrolled() {
        if (!inline && scroll.metrics.offset < TOP_SLACK) showOlder();
      },
      jump() {
        const now = live.current;
        if (now.rows.length > now.windowSize) setStart(now.rows[now.rows.length - now.windowSize]!.key);
      },
    });
    return () => scroll.bind(null);
  }, [active, inline, scroll, showOlder]);

  // Settle the window: name its first row once there are rows, and while
  // following the bottom keep it to the newest few (a long live turn would
  // otherwise mount every row it adds).
  const firstShown = shown[0]?.key ?? null;
  useEffect(() => {
    if (rows.length === 0) return;
    if (start === null || rows.findIndex((row) => row.key === start) < 0) { setStart(firstShown); return; }
    if (scroll.pinned && rows.length - from > windowSize + PAGE) setStart(rows[rows.length - windowSize]!.key);
  }, [rows, start, from, firstShown, windowSize, scroll]);

  // An earlier page arrived after the reader asked: show it.
  useEffect(() => {
    if (!wantOlder.current || state.older === "loading") return;
    wantOlder.current = false;
    if (from > 0) showOlder();
  }, [rows, from, state.older, showOlder]);

  // The person's own new message brings the view back to the bottom.
  const lastRow = rows[rows.length - 1];
  const lastKey = lastRow?.key;
  const lastIsUser = lastRow?.item.type === "user_message";
  const seenLast = useRef(lastKey);
  useEffect(() => {
    if (seenLast.current === lastKey) return;
    const first = seenLast.current === undefined;
    seenLast.current = lastKey;
    if (!first && lastIsUser && active && !scroll.pinned) scroll.jump();
  }, [lastKey, lastIsUser, active, scroll]);

  const zh = props.language === "zh";
  const muted = { fontSize: F.sm, color: tokens.foregroundMuted };
  const more = from > 0 || state.hasOlder;
  const top = state.older === "loading" ? (
    <View testID="detail-conversation-older-loading" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 8 }}>
      <SyncedLoader color={tokens.foreground} />
      <Text style={muted}>{zh ? "正在加载更早的消息" : "Loading earlier messages"}</Text>
    </View>
  ) : more ? (
    <Pressable accessibilityRole="button" testID="detail-conversation-older" onPress={showOlder} style={{ alignSelf: "center", paddingVertical: 8, paddingHorizontal: 12 }}>
      <Text style={{ fontSize: F.sm, fontWeight: "500", color: tokens.accentText }}>{state.older === "error" ? (zh ? "加载失败，重试" : "Could not load earlier messages. Retry") : (zh ? "加载更早的消息" : "Load earlier messages")}</Text>
    </Pressable>
  ) : state.status === "ready" && rows.length > 0 ? (
    <Text testID="detail-conversation-start" style={[muted, { alignSelf: "center", paddingVertical: 8 }]}>{zh ? "对话开始" : "Start of the conversation"}</Text>
  ) : null;

  let body: React.ReactNode;
  if (rows.length === 0 && (state.status === "loading" || state.status === "idle")) {
    body = (
      <View testID="detail-conversation-loading" accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12 }}>
        <SyncedLoader color={tokens.foreground} />
        <Text style={muted}>{zh ? "正在读取对话" : "Reading the conversation"}</Text>
      </View>
    );
  } else if (rows.length === 0 && state.status === "error") {
    body = (
      <View testID="detail-conversation-error" style={{ gap: 6, paddingVertical: 12 }}>
        <Text style={muted}>{zh ? `无法读取对话：${state.error ?? ""}` : `Could not read the conversation: ${state.error ?? ""}`}</Text>
        <Pressable accessibilityRole="button" testID="detail-conversation-retry" onPress={() => feed.refresh()} style={{ alignSelf: "flex-start" }}>
          <Text style={{ fontSize: F.sm, fontWeight: "500", color: tokens.accentText }}>{zh ? "重试" : "Retry"}</Text>
        </Pressable>
      </View>
    );
  } else if (rows.length === 0) {
    body = <Text testID="detail-conversation-empty" style={[muted, { paddingVertical: 12 }]}>{zh ? "还没有消息" : "No messages yet"}</Text>;
  } else {
    body = shown.map((row, index) => (
      <ConversationRowView key={row.key} row={row} streaming={running && index === shown.length - 1} context={context} />
    ));
  }

  const lastIsReply = lastRow?.item.type === "assistant_message" || lastRow?.item.type === "reasoning";
  const content = (
    <>
      {top}
      {body}
      {running && rows.length > 0 && !lastIsReply ? (
        <View testID="detail-conversation-working" accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 4 }}>
          <SyncedLoader color={tokens.foreground} />
          <Text style={muted}>{zh ? "正在工作" : "Working"}</Text>
        </View>
      ) : null}
      {state.error && rows.length > 0 ? (
        <Pressable accessibilityRole="button" testID="detail-conversation-stale" onPress={() => feed.refresh()}>
          <Text style={muted}>{zh ? "对话可能不是最新的，点按重新读取" : "The conversation may be out of date. Press to read it again."}</Text>
        </Pressable>
      ) : null}
    </>
  );
  const padding = { paddingHorizontal: props.padH - 4, paddingTop: 4, paddingBottom: 12, gap: 8 };
  if (inline) {
    return (
      <HostAgentStateContext.Provider value={false}>
        <View testID={props.testID ?? "detail-conversation"} style={padding}>{content}</View>
        {props.footer}
      </HostAgentStateContext.Provider>
    );
  }
  return (
    <HostAgentStateContext.Provider value={false}>
      <View testID={props.testID ?? "detail-conversation"} style={props.height !== undefined ? { height: props.height } : { flex: 1, minHeight: 0 }}>
        <ScrollView
          ref={(node: ScrollNode | null) => scroll.attach(node)}
          style={{ flex: 1 }}
          contentContainerStyle={padding}
          // A box inside a panel that scrolls as a whole still scrolls on Android.
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={(event) => scroll.onScroll(event.nativeEvent)}
          onLayout={(event) => scroll.onViewport(event.nativeEvent.layout.height)}
          onContentSizeChange={(_width, height) => scroll.onContentSize(height)}
          testID="detail-conversation-scroll"
        >
          {content}
          {props.footer}
        </ScrollView>
        <ConversationJump scroll={scroll} tokens={tokens} language={props.language} />
      </View>
    </HostAgentStateContext.Provider>
  );
}

/**
 * "Latest", over the bottom of the scroller while the reader is away from
 * it. It sits in a strip of no height right under the scroller, so a caller
 * whose scroller is shared (inline) places it after that scroller.
 */
export function ConversationJump(props: { scroll: ConversationScroll; tokens: TaskTokens; language: TasksLanguage }) {
  const { scroll, tokens } = props;
  const away = useSyncExternalStore(scroll.subscribe, scroll.away, scroll.away);
  if (!away) return null;
  const label = props.language === "zh" ? "跳到最新" : "Jump to latest";
  return (
    <View pointerEvents="box-none" style={{ height: 0, zIndex: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        {...tipProps(label)}
        testID="detail-conversation-latest"
        onPress={() => scroll.jump()}
        style={{ position: "absolute", right: 12, bottom: 10, flexDirection: "row", alignItems: "center", gap: 4, height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: tokens.card.background, borderWidth: 1, borderColor: tokens.card.border, boxShadow: tokens.card.shadow } as object}
      >
        <Icon name="ArrowDown" size={13} color={tokens.foreground} />
        <Text style={{ fontSize: F.sm, fontWeight: "500", color: tokens.foreground }}>{props.language === "zh" ? "最新" : "Latest"}</Text>
      </Pressable>
    </View>
  );
}

/** One row of the conversation; drawn again only when its row, its streaming or the shared look changes. */
const ConversationRowView = memo(function ConversationRowView(props: { row: ConversationRow; streaming: boolean; context: RowContext }) {
  const { row, context } = props;
  const item = row.item;
  switch (item.type) {
    case "user_message":
      return <UserRow text={item.text} timestamp={row.timestamp} context={context} />;
    case "assistant_message":
      return <ReplyRow text={item.text} streaming={props.streaming} context={context} />;
    case "reasoning":
      return <ThoughtRow rowKey={row.key} text={item.text} streaming={props.streaming} context={context} />;
    case "tool_call":
    case "compaction":
      return <ToolRow item={item} streaming={props.streaming} context={context} />;
    case "todo":
      return <PlanRow rowKey={row.key} items={item.items} context={context} />;
    case "error":
      return <NoticeCallout data={{ id: row.key, level: "error", message: item.message, fatal: true }} tokens={context.tokens} compact={context.compact} at={stamp(row.timestamp)} />;
    case "notification":
      return <NoticeCallout data={{ id: row.key, level: item.level, message: item.message }} tokens={context.tokens} compact={context.compact} at={stamp(row.timestamp)} />;
    default:
      // Another plugin's own items: its renderer is not here.
      return null;
  }
});

function stamp(timestamp: string | undefined): Date | undefined {
  const at = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(at) ? new Date(at) : undefined;
}

function UserRow(props: { text: string; timestamp?: string; context: RowContext }) {
  const { context } = props;
  // A task notification or a reminder the harness wrote is drawn as the chat draws it, not as the person's words.
  const envelope = useMemo(() => parseSystemEnvelope(props.text), [props.text]);
  if (envelope) return <SystemCard envelope={envelope} tokens={context.tokens} compact={context.compact} />;
  if (!props.text.trim()) return null;
  return <View testID="detail-conversation-user"><UserMessage text={props.text} timestamp={stamp(props.timestamp)} tokens={context.tokens} compact={context.compact} /></View>;
}

function ReplyRow(props: { text: string; streaming: boolean; context: RowContext }) {
  const { context } = props;
  const text = props.text.trim();
  if (!text || isAssistantPlaceholder(text)) return null;
  const markdown = <MarkdownView text={text} codexDirectives={context.codex} streaming={props.streaming} tokens={context.tokens} variant={context.variant} compact={context.compact} size={context.font} onRevealPath={context.onRevealPath} />;
  return (
    <View testID="detail-conversation-reply" style={{ paddingHorizontal: 2 }}>
      {context.translationAgentId ? (
        <SelectionTranslationScope agentId={context.translationAgentId} kind="assistant_message" streaming={props.streaming}>{markdown}</SelectionTranslationScope>
      ) : markdown}
    </View>
  );
}

function ThoughtRow(props: { rowKey: string; text: string; streaming: boolean; context: RowContext }) {
  const [expanded, setExpanded] = useState(false);
  const segmentation = useMemo(() => segmentReasoning(props.text), [props.text]);
  if (!props.text.trim()) return null;
  return (
    <View testID="detail-conversation-thought">
      <ReasoningCard
        segmentation={segmentation}
        streaming={props.streaming}
        durationMs={null}
        expanded={expanded}
        onToggle={() => setExpanded((was) => !was)}
        tokens={props.context.tokens}
        compact={props.context.compact}
        storeKey={`board-conversation:${props.context.agentId}:${props.rowKey}`}
        copyText={reasoningText(segmentation)}
      />
    </View>
  );
}

/** A tool call (or a compaction) as the chat's row: read by the same transformer and classifier the live timeline uses. */
export function conversationToolView(item: AgentTimelineItem, streaming: boolean): ToolCallView | null {
  const phase = streaming ? "streaming" : "complete";
  const result = item.type === "tool_call" ? transformToolCall({ item, phase }) : item.type === "compaction" ? transformCompaction({ item }) : undefined;
  if (result && result.items.length === 0) return null;
  const claimed = result?.items[0];
  const payload: ToolCallPayload | null = claimed && claimed.type === "plugin"
    ? claimed.data as unknown as ToolCallPayload
    : item.type === "tool_call"
      // A call the plugin leaves to the host (an agent message it cannot read) still gets a plain row.
      ? { name: item.name, status: item.status, detail: item.detail as unknown as Record<string, unknown>, callId: item.callId, error: item.error == null ? null : String(item.error) }
      : null;
  return payload ? classifyTool(payload) : null;
}

function ToolRow(props: { item: AgentTimelineItem; streaming: boolean; context: RowContext }) {
  const view = useMemo(() => conversationToolView(props.item, props.streaming), [props.item, props.streaming]);
  if (!view) return null;
  return <View testID="detail-conversation-tool"><ToolCallout data={view} tokens={props.context.tokens} compact={props.context.compact} onRevealPath={props.context.onRevealPath} /></View>;
}

function PlanRow(props: { rowKey: string; items: ReadonlyArray<{ text: string; completed: boolean; id?: string; status?: string }>; context: RowContext }) {
  const data = useMemo<TaskListData>(() => ({
    id: `board-conversation:${props.rowKey}`,
    phaseName: "",
    tasks: props.items.map((task, index) => ({
      id: task.id ?? String(index),
      title: task.text,
      phase: "",
      status: (task.status === "in_progress" || task.status === "completed" || task.status === "pending" ? task.status : task.completed ? "completed" : "pending") as TaskStatus,
    })),
  }), [props.rowKey, props.items]);
  if (data.tasks.length === 0) return null;
  return <View testID="detail-conversation-plan"><TaskList data={data} tokens={props.context.tokens} compact={props.context.compact} /></View>;
}
