import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, View, useWindowDimensions, type NativeScrollEvent } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { HostAgentStateContext } from "../../components/agent-row-target";
import { SyncedLoader } from "../../ui/synced-loader";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { turnRunning, type TaskCard } from "../model";
import type { TasksLanguage } from "../i18n";
import type { ConversationFeed } from "../data/conversation";
import { tipProps } from "./card-hints";
import { conversationBlocks } from "./conversation-steps";
import { ConversationBlockView, RowLookProvider, type RowLook } from "./conversation-rows";
import type { TaskTokens } from "./tokens";

/**
 * This fork: the agent's whole conversation in the details panel, read as
 * in its own tab, in Chat Polish's look (`conversation-rows.tsx`): the
 * person's messages as bubbles, the replies as the host's Markdown, each
 * tool call one quiet row that opens to its diff or output, and the
 * thoughts and tool calls between two replies folded into one row that
 * opens to each step. The newest is at the bottom and the panel opens there.
 *
 * Only a window of the rows read is mounted: the newest few, and a page
 * more each time the reader reaches the top (reading an earlier page when
 * every row read is shown). The window's rows are grouped into blocks
 * (`conversationBlocks`), each memoized on its row objects, which the feed
 * keeps while they are unchanged, so a live chunk draws only the block it
 * extends.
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

  const look = useMemo<RowLook>(() => ({
    tokens,
    language: props.language,
    touch: props.touch,
    translationAgentId: props.translationAgentId,
  }), [tokens, props.language, props.touch, props.translationAgentId]);

  const windowSize = inline ? INLINE_WINDOW : WINDOW;
  const rows = state.rows;
  // The first row mounted, by key; null until there are rows.
  const [start, setStart] = useState<string | null>(null);
  let from = start === null ? -1 : rows.findIndex((row) => row.key === start);
  if (from < 0) from = Math.max(0, rows.length - windowSize);
  const shown = rows.slice(from);
  const blocks = useMemo(() => conversationBlocks(rows.slice(from)), [rows, from]);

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
    body = blocks.map((block, index) => (
      <ConversationBlockView key={block.key} block={block} streaming={running && index === blocks.length - 1} />
    ));
  }

  // A reply, a thought or a run of steps still being written says so itself.
  const lastIsReply = lastRow?.item.type === "assistant_message" || lastRow?.item.type === "reasoning" || blocks[blocks.length - 1]?.type === "steps";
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
  const padding = { paddingHorizontal: props.padH - 4, paddingTop: 4, paddingBottom: 12, gap: 10 };
  if (inline) {
    return (
      <HostAgentStateContext.Provider value={false}>
        <RowLookProvider value={look}>
          <View testID={props.testID ?? "detail-conversation"} style={padding}>{content}</View>
        </RowLookProvider>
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
          <RowLookProvider value={look}>{content}</RowLookProvider>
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
