import React, { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, View, type StyleProp, type TextStyle } from "react-native";
import { Icon, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { parseSystemEnvelope } from "../../system-envelope";
import { isAssistantPlaceholder } from "../../assistant-text";
import { SelectionTranslationScope } from "../../translation/ui";
import { selectionColorProps } from "../../components/text-selection";
import { TaskText as Text, TASK_MONO } from "../typography";
import type { TasksLanguage } from "../i18n";
import type { ConversationRow } from "../data/conversation";
import {
  compactionText, stepDuration, stepSummary, stepWord, todoRowData, toolRowData,
  type ConversationBlock, type Tone, type ToolRowData, type ToolRowDetail, type TodoStatus,
} from "./conversation-steps";
import type { TaskTokens } from "./tokens";

/**
 * This fork: the conversation's rows in Chat Polish's look. Thoughts and
 * tool calls are quiet one-line rows, faded until hovered or opened; the
 * steps between two replies are one row that opens to each; the person's
 * messages are bubbles and the replies are the host's Markdown.
 *
 * Adapted from Chat Polish by Hieu Le (MIT, github.com/lthieu96/paseo-chat-polish),
 * `client/views.tsx` (`Row`, `ToolDetail`, `ToolItem`, `MergedSteps`,
 * `ThoughtItem`, `TodoItem`, `NoticeItem`), drawn in the board's theme
 * tokens instead of the host timeline's, without its animations and
 * preferences (its defaults: faded rows, icons shown, details folded).
 */

export interface RowLook {
  tokens: TaskTokens;
  language: TasksLanguage;
  /** A touch screen: no hover, so the chevrons always show. */
  touch: boolean;
  translationAgentId?: string;
}

const LookContext = createContext<RowLook | null>(null);
export const RowLookProvider = LookContext.Provider;
function useLook(): RowLook {
  const look = useContext(LookContext);
  if (!look) throw new Error("A conversation row needs its look");
  return look;
}

const ICON_SLOT = 20;
/** A row's details sit under its verb, past the icon. */
const INDENT = 28;
/** How far an idle row steps back (Chat Polish's "faded"); hovered, opened or running it comes back. */
const QUIET = 0.45;
const BODY = 13;
const CODE = 12;
const CODE_LINE = 18;
const MONO: TextStyle = { fontFamily: TASK_MONO };

/** Hex color with alpha; other colors come back unchanged. */
function alpha(color: string, a: number): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (!match) return color;
  const hex = match[1]!.length === 3 ? [...match[1]!].map((ch) => ch + ch).join("") : match[1]!;
  return `#${hex}${Math.round(a * 255).toString(16).padStart(2, "0")}`;
}

/** The sunken surface behind code: a step darker than the page. */
function sunken(color: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return color;
  const n = parseInt(match[1]!, 16);
  return `#${[16, 8, 0].map((shift) => Math.round(((n >> shift) & 255) * 0.86).toString(16).padStart(2, "0")).join("")}`;
}

const rule = (tokens: TaskTokens) => alpha(tokens.border, 0.6);

function toneColor(tokens: TaskTokens, tone: Tone | undefined): string {
  if (tone === "success") return tokens.success;
  if (tone === "danger") return tokens.danger;
  if (tone === "warning") return tokens.warning;
  if (tone === "accent") return tokens.accentText;
  return tokens.foregroundMuted;
}

/** Shows `value` until its key changes, then keeps each new one up at least `hold` ms, so a run that steps quickly reads as a few calm label changes. */
function useSteady<T>(value: T, key: string, hold: number, active: boolean): T {
  const [shown, setShown] = useState({ key, value });
  const since = useRef(0);
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    if (!active) {
      since.current = 0;
      if (key !== shown.key) setShown({ key, value: latest.current });
      return;
    }
    if (key === shown.key) return;
    const timer = setTimeout(() => {
      since.current = Date.now();
      setShown({ key, value: latest.current });
    }, Math.max(0, since.current + hold - Date.now()));
    return () => clearTimeout(timer);
  }, [key, shown.key, hold, active]);
  return active && key !== shown.key ? shown.value : value;
}

interface QuietRowProps {
  icon: string;
  iconColor?: string;
  verb: string;
  target?: string;
  mono?: boolean;
  meta?: string;
  metaColor?: string;
  /** Running: at full strength. */
  live?: boolean;
  struck?: boolean;
  open?: boolean;
  onToggle?: () => void;
  testID?: string;
}

/** One line: icon, verb, target, meta and a chevron that shows on hover; idle rows fade until hovered or opened. */
function QuietRow(props: QuietRowProps) {
  const { tokens, touch } = useLook();
  const [hovered, setHovered] = useState(false);
  const quiet = !(hovered || props.open || props.live);
  return (
    <Pressable
      testID={props.testID}
      disabled={!props.onToggle}
      onPress={props.onToggle}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      accessibilityRole={props.onToggle ? "button" : undefined}
      accessibilityState={props.onToggle ? { expanded: !!props.open } : undefined}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26, paddingVertical: 3, opacity: quiet ? QUIET : 1 }}
    >
      <View style={{ width: ICON_SLOT, height: 18, alignItems: "center", justifyContent: "center" }}>
        <Icon name={props.icon} size={15} color={props.iconColor ?? tokens.foregroundMuted} />
      </View>
      {/* Baseline: the verb and a mono target a point smaller line up. */}
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: BODY, fontWeight: "500", color: tokens.foreground, flexShrink: props.target ? 0 : 1 }}>{props.verb}</Text>
        {props.target ? (
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={[
              { fontSize: BODY, color: hovered ? tokens.foreground : tokens.foregroundMuted, opacity: hovered ? 1 : 0.85, flexShrink: 1 },
              props.mono ? { ...MONO, fontSize: CODE } : null,
              props.struck ? { textDecorationLine: "line-through" } : null,
            ]}
          >
            {props.target}
          </Text>
        ) : null}
      </View>
      {props.meta ? (
        <Text numberOfLines={1} style={{ fontSize: BODY - 2, color: props.metaColor ?? tokens.foregroundMuted, fontVariant: ["tabular-nums"], marginLeft: "auto", flexShrink: 0 }}>{props.meta}</Text>
      ) : <View style={{ flex: 1 }} />}
      {props.onToggle ? (
        <View style={{ opacity: hovered || props.open || touch ? 0.7 : 0, transform: [{ rotate: props.open ? "90deg" : "0deg" }] }}>
          <Icon name="ChevronRight" size={12} color={tokens.foregroundMuted} />
        </View>
      ) : null}
    </Pressable>
  );
}

function Scroll({ children, horizontal }: { children: ReactNode; horizontal?: boolean }) {
  return (
    <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled>
      {horizontal ? <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ flexGrow: 1 }}>{children}</ScrollView> : children}
    </ScrollView>
  );
}

/** What a tool row opens to: its output, diff, list, text, or raw input and output. */
function ToolDetail({ data }: { data: ToolRowDetail }) {
  const { tokens, language } = useLook();
  const line = rule(tokens);
  const block = { borderRadius: 8, backgroundColor: sunken(tokens.surface0), borderWidth: 1, borderColor: line, overflow: "hidden" as const };
  const code: StyleProp<TextStyle> = { ...MONO, fontSize: CODE, lineHeight: CODE_LINE, color: tokens.foreground };
  const ruled = { paddingLeft: 18, borderLeftWidth: 1, borderLeftColor: line, gap: 4, paddingVertical: 2 };
  switch (data.kind) {
    case "output":
      return (
        <View style={block}>
          {data.command ? (
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: data.text ? 1 : 0, borderBottomColor: line }}>
              <Text style={[code, { color: tokens.foregroundMuted }]}>$</Text>
              <Text selectable {...selectionColorProps()} style={[code, { flex: 1 }]}>{data.command}</Text>
              {data.cwd ? <Text style={[code, { color: tokens.foregroundMuted, fontSize: CODE - 1 }]}>{data.cwd.split("/").pop()}</Text> : null}
            </View>
          ) : null}
          {data.text ? (
            <Scroll>
              <Text selectable {...selectionColorProps()} style={[code, { color: tokens.foregroundMuted, paddingHorizontal: 12, paddingVertical: 9 }]}>{data.text}</Text>
            </Scroll>
          ) : null}
        </View>
      );
    case "diff": {
      // An edit without hunk headers has no line numbers: no empty gutter then.
      const digits = data.lines.reduce((most, diff) => Math.max(most, String(diff.n ?? "").length), 0);
      return (
        <View style={block}>
          <Scroll horizontal>
            <View style={{ paddingVertical: 6, flexGrow: 1 }}>
              {data.lines.map((diff, index) => {
                const color = diff.sign === "+" ? tokens.success : diff.sign === "-" ? tokens.danger : undefined;
                return (
                  <View key={index} style={{ flexDirection: "row", gap: 12, paddingHorizontal: 12, paddingVertical: 1, backgroundColor: color ? alpha(color, 0.12) : undefined }}>
                    <Text style={[code, { color: color ?? tokens.foregroundMuted, width: CODE, flexShrink: 0, marginRight: -6 }]}>{diff.sign}</Text>
                    {digits ? <Text style={[code, { color: tokens.foregroundMuted, opacity: 0.6, textAlign: "right", fontVariant: ["tabular-nums"], flexShrink: 0 }]}>{String(diff.n ?? "").padStart(digits, " ")}</Text> : null}
                    <Text selectable {...selectionColorProps()} style={[code, { flexGrow: 1, flexShrink: 0 }, color ? { color } : null]}>{diff.text}</Text>
                  </View>
                );
              })}
            </View>
          </Scroll>
        </View>
      );
    }
    case "io":
      return (
        <View style={block}>
          {(["input", "output"] as const).map((key, index) => (
            <View key={key} style={[{ paddingHorizontal: 12, paddingVertical: 9 }, index === 0 ? { borderBottomWidth: 1, borderBottomColor: line } : null]}>
              <Text style={{ fontSize: 10, fontWeight: "600", letterSpacing: 0.8, marginBottom: 4, color: tokens.foregroundMuted }}>{stepWord(language, key)}</Text>
              <Scroll><Text selectable {...selectionColorProps()} style={code}>{data[key]}</Text></Scroll>
            </View>
          ))}
        </View>
      );
    case "list":
      return (
        <View style={ruled}>
          {data.items.map((entry, index) => (
            <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {entry.icon ? <Icon name={entry.icon} size={13} color={toneColor(tokens, entry.tone)} /> : null}
              <Text numberOfLines={1} style={[code, { flexShrink: 1 }]}>{entry.text}</Text>
            </View>
          ))}
        </View>
      );
    case "text":
      return (
        <View style={ruled}>
          <Scroll><Text selectable {...selectionColorProps()} style={{ fontSize: BODY - 1, lineHeight: Math.round((BODY - 1) * 1.45), color: tokens.foregroundMuted }}>{data.text}</Text></Scroll>
        </View>
      );
  }
}

/** A tool call: one row that opens to its diff or output; a failure shows its first line under it. */
export function ToolStep({ data }: { data: ToolRowData }) {
  const { tokens } = useLook();
  const [open, setOpen] = useState(false);
  return (
    <View testID="detail-conversation-tool" style={data.status === "canceled" ? { opacity: 0.55 } : null}>
      <QuietRow
        icon={data.icon}
        iconColor={data.status === "failed" ? tokens.danger : undefined}
        verb={data.verb}
        target={data.target}
        mono={data.mono}
        meta={data.meta}
        metaColor={data.metaTone ? toneColor(tokens, data.metaTone) : undefined}
        live={data.status === "running"}
        struck={data.status === "canceled"}
        open={open}
        onToggle={data.detail ? () => setOpen((was) => !was) : undefined}
      />
      {data.error ? (
        <Text numberOfLines={open ? undefined : 2} style={{ fontSize: BODY - 1, lineHeight: Math.round((BODY - 1) * 1.45), color: tokens.danger, paddingLeft: INDENT }}>{data.error}</Text>
      ) : null}
      {data.detail && open ? (
        <View style={{ paddingLeft: INDENT, paddingTop: 2, marginTop: 6, marginBottom: 12 }}><ToolDetail data={data.detail} /></View>
      ) : null}
    </View>
  );
}

/** A thought: "Thought" (or "Thinking" while it streams), opening to its paragraphs. */
export function ThoughtStep({ text, streaming }: { text: string; streaming: boolean }) {
  const { tokens, language } = useLook();
  const [open, setOpen] = useState(false);
  const paragraphs = useMemo(() => text.trim().split(/\n\s*\n/), [text]);
  return (
    <View testID="detail-conversation-thought">
      <QuietRow icon="Brain" verb={stepWord(language, streaming ? "thinking" : "thought")} live={streaming} open={open} onToggle={paragraphs[0] ? () => setOpen((was) => !was) : undefined} />
      {open ? (
        <View style={{ paddingLeft: 9, marginTop: 4 }}>
          <View style={{ paddingLeft: 18, borderLeftWidth: 1, borderLeftColor: rule(tokens), gap: 10, paddingVertical: 2 }}>
            {paragraphs.map((paragraph, index) => (
              <Text key={index} selectable {...selectionColorProps()} style={{ fontSize: BODY, lineHeight: Math.round(BODY * 1.6), color: tokens.foregroundMuted }}>{paragraph}</Text>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function TodoLine({ status, text }: { status: TodoStatus; text: string }) {
  const { tokens } = useLook();
  const [icon, color] = status === "completed" ? ["CircleCheck", tokens.success] : status === "in_progress" ? ["CircleDot", tokens.accentText] : ["Circle", tokens.foregroundMuted];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Icon name={icon} size={14} color={color} />
      <Text style={[{ fontSize: BODY, flexShrink: 1, color: status === "completed" ? tokens.foregroundMuted : tokens.foreground }, status === "completed" ? { textDecorationLine: "line-through" } : null]}>{text}</Text>
    </View>
  );
}

/** A todo update: "Tasks 1 / 3", a progress bar and the task in progress; open, the list. */
export function TodoStep({ item }: { item: Extract<AgentTimelineItem, { type: "todo" }> }) {
  const { tokens, language, touch } = useLook();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const { items, active } = useMemo(() => todoRowData(item), [item]);
  if (items.length === 0) return null;
  const done = items.filter((task) => task.status === "completed").length;
  return (
    <View testID="detail-conversation-plan">
      <Pressable
        onPress={() => setOpen((was) => !was)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 26, paddingVertical: 3 }}
      >
        <View style={{ width: ICON_SLOT, height: 18, alignItems: "center", justifyContent: "center" }}>
          <Icon name="ListChecks" size={15} color={tokens.foregroundMuted} />
        </View>
        <Text style={{ fontSize: BODY, fontWeight: "500", color: tokens.foreground }}>{stepWord(language, "tasks")}</Text>
        <Text style={{ ...MONO, fontSize: CODE, color: tokens.foregroundMuted }}>{done} / {items.length}</Text>
        <View style={{ width: 56, height: 3, borderRadius: 2, overflow: "hidden", backgroundColor: tokens.surface2 }}>
          <View style={{ width: Math.round((56 * done) / items.length), height: 3, borderRadius: 2, backgroundColor: tokens.accent }} />
        </View>
        {active ? <Text numberOfLines={1} style={{ fontSize: BODY, flexShrink: 1, color: hovered ? tokens.foreground : tokens.foregroundMuted }}>{active}</Text> : null}
        <View style={{ flex: 1 }} />
        <View style={{ opacity: hovered || open || touch ? 0.7 : 0, transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <Icon name="ChevronRight" size={12} color={tokens.foregroundMuted} />
        </View>
      </Pressable>
      {open ? (
        <View style={{ paddingLeft: INDENT, paddingTop: 2, paddingBottom: 6, gap: 6 }}>
          {items.map((task, index) => <TodoLine key={index} status={task.status} text={task.text} />)}
        </View>
      ) : null}
    </View>
  );
}

/** One step, inside a merged row or on its own. */
function Step({ row, streaming }: { row: ConversationRow; streaming: boolean }) {
  const { language } = useLook();
  const item = row.item;
  const tool = useMemo(() => (item.type === "tool_call" ? toolRowData(item, language) : null), [item, language]);
  if (tool) return <ToolStep data={tool} />;
  if (item.type === "reasoning") return <ThoughtStep text={item.text} streaming={streaming} />;
  if (item.type === "todo") return <TodoStep item={item} />;
  return null;
}

/**
 * The steps between two replies as one row. Done, it says what they did
 * ("Edited 1 file and ran 1 command") and how long they took; working, it
 * names the step in progress (the last one while the turn adds to it); a failed step turns its icon red. Open, it
 * lists each step as its own row.
 */
export const MergedSteps = memo(function MergedSteps(props: { block: Extract<ConversationBlock, { type: "steps" }>; streaming: boolean }) {
  const { tokens, language } = useLook();
  const [open, setOpen] = useState(false);
  const rows = props.block.rows;
  const items = rows.map((row) => row.item);
  // The step in progress, or while the turn is still adding to the run, the one just done (not the summary, which would flash).
  const liveIndex = findLastIndex(items, (item) => item.type === "tool_call" && item.status === "running");
  const live = liveIndex >= 0 ? items[liveIndex] : props.streaming ? items[items.length - 1] : undefined;
  const now = live?.type === "tool_call" ? toolRowData(live, language) : undefined;
  const fresh = live && live.type !== "todo"
    ? { verb: now?.verb ?? stepWord(language, props.streaming ? "thinking" : "thought"), target: now?.target, mono: now?.mono }
    : { verb: stepSummary(items, language), target: undefined, mono: false };
  const label = useSteady(fresh, `${fresh.verb}\n${fresh.target ?? ""}`, 700, !!live);
  const failed = items.filter((item) => item.type === "tool_call" && item.status === "failed").length;
  const zh = language === "zh";
  const meta = failed
    ? (zh ? `${failed} 项失败` : `${failed} failed`)
    : live
      ? (zh ? `${rows.length} 步` : `${rows.length} steps`)
      : props.block.ms ? stepDuration(props.block.ms) : undefined;
  return (
    <View testID="detail-conversation-steps">
      <QuietRow
        testID="detail-conversation-steps-row"
        icon="ListTree"
        iconColor={failed ? tokens.danger : undefined}
        verb={label.verb}
        target={label.target}
        mono={label.mono}
        meta={meta}
        metaColor={failed ? tokens.danger : undefined}
        live={!!live}
        open={open}
        onToggle={() => setOpen((was) => !was)}
      />
      {open ? (
        <View style={{ marginLeft: 9, paddingLeft: 15, paddingVertical: 3, borderLeftWidth: 1, borderLeftColor: rule(tokens) }}>
          {rows.map((row, index) => <Step key={row.key} row={row} streaming={props.streaming && index === rows.length - 1} />)}
        </View>
      ) : null}
    </View>
  );
}, (was, next) => was.streaming === next.streaming && sameSteps(was.block, next.block));

function sameSteps(was: Extract<ConversationBlock, { type: "steps" }>, next: Extract<ConversationBlock, { type: "steps" }>): boolean {
  return was.ms === next.ms && was.rows.length === next.rows.length && was.rows.every((row, index) => row === next.rows[index]);
}

function findLastIndex<T>(list: readonly T[], test: (value: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index -= 1) if (test(list[index]!)) return index;
  return -1;
}

/** An error inline in red; a notice or a compaction as a quiet divider. */
function NoticeRow({ tone, icon, text, divider }: { tone: Tone; icon: string; text: string; divider: boolean }) {
  const { tokens } = useLook();
  const color = toneColor(tokens, tone);
  if (!divider) {
    return (
      <View testID="detail-conversation-notice" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 3 }}>
        <View style={{ width: ICON_SLOT, height: 20, alignItems: "center", justifyContent: "center" }}><Icon name={icon} size={15} color={color} /></View>
        <Text selectable {...selectionColorProps()} style={{ fontSize: BODY, fontWeight: "500", lineHeight: 20, color, flex: 1 }}>{text}</Text>
      </View>
    );
  }
  const hair = { flex: 1, height: 1, backgroundColor: rule(tokens) };
  return (
    <View testID="detail-conversation-notice" accessibilityRole="text" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }}>
      <View style={hair} />
      <Icon name={icon} size={12} color={color} />
      <Text numberOfLines={2} style={{ fontSize: BODY - 2, color: tone === "danger" ? color : tokens.foregroundMuted, flexShrink: 1 }}>{text}</Text>
      <View style={hair} />
    </View>
  );
}

/** The person's message: a bubble at the right. A notice the harness wrote is a quiet row, not their words. */
function UserBubble({ text }: { text: string }) {
  const { tokens } = useLook();
  const envelope = useMemo(() => parseSystemEnvelope(text), [text]);
  const [open, setOpen] = useState(false);
  if (envelope) {
    const icon = envelope.failed ? "CircleAlert" : envelope.kind === "message" ? "Bot" : envelope.kind === "job" || envelope.kind === "process" ? "SquareTerminal" : "Bell";
    const meta = envelope.chips.map((chip) => chip.value).filter(Boolean).slice(0, 2).join(" · ") || undefined;
    return (
      <View testID="detail-conversation-envelope">
        <QuietRow icon={icon} iconColor={envelope.failed ? tokens.danger : undefined} verb={envelope.sender ?? envelope.title} target={envelope.sender ? envelope.title : undefined} meta={meta} open={open} onToggle={envelope.body ? () => setOpen((was) => !was) : undefined} />
        {open && envelope.body ? <View style={{ paddingLeft: INDENT, paddingTop: 2, marginTop: 6, marginBottom: 12 }}><ToolDetail data={{ kind: "text", text: envelope.body }} /></View> : null}
      </View>
    );
  }
  if (!text.trim()) return null;
  return (
    <View testID="detail-conversation-user" style={{ alignSelf: "flex-end", maxWidth: "85%", marginTop: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 16, backgroundColor: tokens.surface2 }}>
      <Text selectable {...selectionColorProps()} style={{ fontSize: BODY + 1, lineHeight: Math.round((BODY + 1) * 1.55), color: tokens.foreground }}>{text.trim()}</Text>
    </View>
  );
}

/** A reply, in the host's Markdown as the chat draws it. */
function ReplyText({ text, streaming }: { text: string; streaming: boolean }) {
  const { translationAgentId } = useLook();
  const trimmed = text.trim();
  if (!trimmed || isAssistantPlaceholder(trimmed)) return null;
  const markdown = <Markdown>{trimmed}</Markdown>;
  return (
    <View testID="detail-conversation-reply" style={{ paddingHorizontal: 2 }}>
      {translationAgentId ? <SelectionTranslationScope agentId={translationAgentId} kind="assistant_message" streaming={streaming}>{markdown}</SelectionTranslationScope> : markdown}
    </View>
  );
}

/** One block of the conversation; drawn again only when its rows, its streaming or the look changes. */
export const ConversationBlockView = memo(function ConversationBlockView(props: { block: ConversationBlock; streaming: boolean }) {
  const { block } = props;
  const { language } = useLook();
  if (block.type === "steps") return <MergedSteps block={block} streaming={props.streaming} />;
  const item = block.row.item;
  switch (item.type) {
    case "user_message":
      return <UserBubble text={item.text} />;
    case "assistant_message":
      return <ReplyText text={item.text} streaming={props.streaming} />;
    case "reasoning":
    case "tool_call":
    case "todo":
      return <Step row={block.row} streaming={props.streaming} />;
    case "compaction": {
      const notice = compactionText(item, language);
      return <NoticeRow tone="muted" icon="Minimize2" text={notice.text} divider />;
    }
    case "error":
      return <NoticeRow tone="danger" icon="CircleAlert" text={item.message} divider={false} />;
    case "notification":
      return <NoticeRow tone={item.level === "error" ? "danger" : item.level === "warning" ? "warning" : "muted"} icon={item.level === "info" ? "Info" : "TriangleAlert"} text={item.message} divider />;
    default:
      // Another plugin's own items: its renderer is not here.
      return null;
  }
}, (was, next) => was.streaming === next.streaming && (was.block === next.block
  || (was.block.type === "row" && next.block.type === "row" && was.block.row === next.block.row)
  || (was.block.type === "steps" && next.block.type === "steps" && sameSteps(was.block, next.block))));
