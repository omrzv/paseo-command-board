import React, { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, View, type GestureResponderEvent, type TextStyle, type ViewStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { askAnswerText } from "../../../shared/asks";
import { mix, withAlpha } from "../../components/theme-tokens";
import { useHover } from "../../ui/use-hover";
import type { PermissionButton } from "../actions";
import { flushAnswer, queueAnswer, undoAnswer, useAgentSend, usePendingAnswer } from "../actions/pending-answers";
import type { TodoSummary } from "../data/todo-summary";
import type { TasksLanguage } from "../i18n";
import { cardAge, reviewSentence, stateWords, type CardStrength } from "../look-card-model";
import { WASH, type LookColors } from "../look-colors";
import type { TaskCard } from "../model";
import { TaskText as Text } from "../typography";
import { tipProps } from "./card-hints";
import { useTime, type TimeSource } from "./clock";
import { SpinnerRing } from "./status-icon";
import type { TaskTokens } from "./tokens";

/**
 * This fork's look of a short card. How strongly it is drawn says how much it
 * needs the person: filled with its tag's colour while it waits for an answer
 * (the answers on it), a wash of the colour once there is something to look at
 * (a check marks it read), a plain line while it runs or when it is done. In
 * the Tags view every card is one line under its tag's name.
 */
const WEB = Platform.OS === "web";

/** `cells`: the table by tag, where every card is white on its tag's row. */
export const CardShape = createContext<"cards" | "cells">("cards");
export const useCardShape = () => useContext(CardShape);

export type LookShape = CardStrength | "cell";

/** The card's own box; the lane sets the space between cards. */
export function lookCardStyle(options: { shape: LookShape; colors: LookColors; tokens: TaskTokens; compact: boolean; hovered: boolean; current: boolean; focused: boolean; highlighted: boolean; done: boolean }): ViewStyle {
  const { shape, colors, tokens, compact, hovered } = options;
  // Every card is a card: filled while it waits, a strong wash to review, a light one while it runs or is done, white in the table.
  const wash = (amount: number) => mix(tokens.card.background, colors.solid, tokens.isDark ? amount * 1.5 : amount);
  const rest = shape === "solid" ? colors.solid : shape === "wash" ? wash(WASH.light) : shape === "cell" ? (tokens.isDark ? mix(tokens.card.background, "#ffffff", 0.05) : "#ffffff") : wash(options.done ? 0.06 : 0.11);
  const background = options.highlighted && shape !== "solid" ? tokens.card.highlight : hovered ? mix(rest, tokens.isDark || shape === "solid" ? "#ffffff" : "#000000", 0.04) : rest;
  const ring = options.highlighted ? tokens.accent : options.current ? (shape === "cell" ? colors.solid : tokens.foreground) : null;
  const edge = shape === "solid" ? "transparent" : shape === "cell" ? withAlpha(tokens.foreground, tokens.isDark ? 0.1 : 0.05) : withAlpha(colors.solid, tokens.isDark ? 0.4 : options.done ? 0.2 : 0.32);
  return {
    paddingHorizontal: compact ? 12 : 9,
    paddingVertical: compact ? 10 : options.done && shape !== "cell" ? 5 : 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: edge,
    backgroundColor: background,
    ...(ring ? { boxShadow: `0 0 0 1.5px ${tokens.surface0}, 0 0 0 3px ${ring}` } : shape === "cell" && !tokens.isDark ? { boxShadow: "0 1px 2px rgba(18,22,32,.08)" } : null),
    ...(WEB ? ({ outlineStyle: options.focused ? "solid" : undefined, outlineWidth: 1, outlineColor: tokens.foregroundMuted, outlineOffset: 2, cursor: "pointer" } as object) : null),
  } as ViewStyle;
}

function AgeText(props: TimeSource & { card: TaskCard; style: TextStyle }) {
  const { card } = props;
  const value = useTime(props, (now) => cardAge(card, now));
  return <Text testID="task-card-age" style={props.style}>{value}</Text>;
}

/** One answer on a filled card: white for the first, a lighter patch of the card for the rest. */
function Answer(props: { label: string; icon?: string; primary: boolean; colors: LookColors; compact: boolean; /** The table: black and grey, as its cards are white. */ plain?: boolean; onSolid: boolean; tokens: TaskTokens; disabled?: boolean; testID: string; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const { colors, tokens, onSolid } = props;
  const fill = onSolid ? (props.primary ? "#ffffff" : withAlpha("#ffffff", hovered ? 0.32 : 0.22)) : props.primary ? (props.plain ? tokens.foreground : colors.solid) : withAlpha(tokens.foreground, hovered ? 0.13 : 0.07);
  // Text on white keeps the light theme's dark ink in both themes.
  const ink = onSolid ? (props.primary ? mix(colors.solid, "#000000", 0.18) : "#ffffff") : props.primary ? (props.plain ? tokens.surface0 : "#ffffff") : tokens.foreground;
  const height = props.compact ? 36 : 23;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} testID={props.testID} disabled={props.disabled} onPress={props.onPress} {...hoverProps} {...tipProps(props.label)}
      hitSlop={props.compact ? 4 : 0}
      style={{ ...(props.icon ? { width: height } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 72 }), height, paddingHorizontal: props.icon ? 0 : 7, borderRadius: 6, alignItems: "center", justifyContent: "center",
        backgroundColor: hovered && props.primary && onSolid ? "#f1f2f4" : fill, opacity: props.disabled ? 0.5 : 1 }}>
      {props.icon ? <Icon name={props.icon} size={13} color={ink} /> : <Text numberOfLines={1} style={{ fontSize: props.compact ? 14 : 12.5, fontWeight: "600", color: ink }}>{props.label}</Text>}
    </Pressable>
  );
}

/** "Sending in 4 s", with Undo and Send now, in the card's own colours. */
function Pending(props: { agentId: string; due: number; text: string; color: string }) {
  const send = useAgentSend();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const words = { fontSize: 12.5, color: props.color } as const;
  return (
    <View testID="ask-pending" style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 23 }}>
      <Text numberOfLines={1} style={{ ...words, flexShrink: 1 }}>{`Sending in ${Math.max(0, Math.ceil((props.due - Date.now()) / 1000))} s: ${props.text.split("\n").filter(Boolean).pop() ?? ""}`}</Text>
      <Pressable accessibilityRole="button" testID="ask-undo" onPress={() => undoAnswer(props.agentId)} hitSlop={6}><Text style={{ ...words, fontWeight: "700" }}>Undo</Text></Pressable>
      {send ? <Pressable accessibilityRole="button" testID="ask-send-now" onPress={() => flushAnswer(props.agentId, send)} hitSlop={6}><Text style={words}>Send now</Text></Pressable> : null}
    </View>
  );
}

export interface LookBodyProps extends TimeSource {
  card: TaskCard;
  shape: LookShape;
  colors: LookColors;
  tokens: TaskTokens;
  theme: PluginTheme;
  compact: boolean;
  language: TasksLanguage;
  /** The card's name, highlighted by the search. */
  name: ReactNode;
  tag: string | null;
  dismissed: boolean;
  todo?: TodoSummary | null;
  hovered: boolean;
  animated?: boolean;
  buttons: readonly PermissionButton[];
  permissionDisabled: boolean;
  onPermission?(button: PermissionButton): void;
  /** Marks it read; absent when there is nothing to mark. */
  onCheck?: () => void;
  checkLabel: string;
  checkPending: boolean;
  onPlan?: () => void;
  issue: string | null;
  onParent?: () => void;
  timeHint: object;
  onLongPress?(event: GestureResponderEvent): void;
}

export function LookBody(props: LookBodyProps) {
  const { card, shape, colors, tokens, compact } = props;
  const send = useAgentSend();
  const { pending, error } = usePendingAnswer(card.id);
  const solid = shape === "solid";
  const cell = shape === "cell";
  const failed = card.status === "failed";
  const waits = card.lane === "needs_input" || (card.lane === "review" && card.ask?.kind === "decision" && !props.dismissed);
  const calm = card.lane === "done" || card.lane === "archived";
  const main = solid ? "#ffffff" : tokens.foreground;
  const second = solid ? withAlpha("#ffffff", 0.9) : shape === "wash" ? withAlpha(tokens.foreground, 0.72) : tokens.foregroundMuted;
  const title = compact ? 15.5 : 14.2;
  const small = compact ? 14 : 12.5;
  const review = card.lane === "review" ? reviewSentence(card, props.dismissed) : null;
  const words = stateWords(card, { dismissed: props.dismissed, todo: props.todo });
  const time = <View {...props.timeHint}><AgeText card={card} now={props.now} clock={props.clock} style={{ fontSize: small, color: second, fontVariant: ["tabular-nums"] }} /></View>;

  // What can be answered here: a request's own buttons, or the one question of a decision.
  const decision = waits && card.lane === "review" && card.ask?.decisions.length === 1 ? card.ask.decisions[0]! : null;
  const answers: ReactNode[] = [];
  const base = { colors, tokens, compact, plain: cell, onSolid: solid };
  if (card.lane === "needs_input") {
    const plan = card.permission?.kind === "plan";
    // The primary answer leads; a question's own options keep their order.
    const ordered = [...props.buttons];
    ordered.forEach((button, index) => {
      const viewAll = button.kind === "question" && ordered.length > 1;
      answers.push(<Answer key={button.key} {...base} label={button.label} icon={viewAll ? "MessageCircleQuestion" : undefined} primary={index === 0} testID={`task-card-answer-${button.key}`}
        disabled={button.kind === "respond" && props.permissionDisabled} onPress={() => props.onPermission?.(button)} />);
      if (plan && index === 0 && props.onPlan) answers.push(<Answer key="read-plan" {...base} label="Read plan" primary={false} testID="task-card-view-plan" onPress={props.onPlan} />);
    });
  } else if (decision && card.ask) {
    const ask = card.ask;
    decision.options.forEach((option, index) => answers.push(
      <Answer key={index} {...base} label={option.label} primary={(decision.recommend ?? 0) === index} testID="ask-compact-option" disabled={!send}
        onPress={() => { if (send) queueAnswer(card.id, askAnswerText(ask, [{ option: index, words: "" }]), send); }} />));
  }
  const pendingRow = pending ? <Pending agentId={card.id} due={pending.due} text={pending.text} color={main} /> : null;

  const check = props.onCheck ? <CheckButton {...props} onPress={props.onCheck} size={compact ? 36 : 24} /> : null;
  const mark = card.lane === "running"
    ? props.animated === false ? <Ring color={colors.dot} /> : <SpinnerRing size={13} color={colors.dot} />
    : <View style={{ width: 13, alignItems: "center" }}><View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: failed ? tokens.danger : colors.dot }} /></View>;
  const marks = (
    <>
      {card.scheduled ? <Icon name="CalendarClock" size={12} color={second} /> : null}
      {card.children.length ? <View {...tipProps(`${card.children.length} subtask${card.children.length === 1 ? "" : "s"}`)} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}><Icon name="Network" size={11} color={second} /><Text style={{ fontSize: small, color: second }}>{card.children.length}</Text></View> : null}
      {props.issue ? <View {...tipProps(props.issue)}><Icon name="TriangleAlert" size={12} color={solid ? "#ffffff" : tokens.warning} /></View> : null}
    </>
  );
  const state = (lines: number) => (
    <Text numberOfLines={lines} testID="task-card-state" style={{ flexShrink: 1, minWidth: 0, fontSize: small, color: failed && !solid ? tokens.danger : second }}>
      {words.text}{words.strong ? <Text style={{ fontWeight: "600", color: main }}>{` ${words.strong}`}</Text> : null}
    </Text>
  );
  const parent = card.parent && props.onParent ? (
    <Pressable accessibilityRole="button" accessibilityLabel="Show the agent that started it" onPress={props.onParent} hitSlop={4} testID="task-card-meta-parent" style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 1000, minWidth: 0 }}>
      <Icon name="CornerLeftUp" size={11} color={second} />
      <Text numberOfLines={1} style={{ fontSize: small, color: second, flexShrink: 1 }}>{card.parent.title ?? ""}</Text>
    </Pressable>
  ) : null;
  const pr = card.location.pullRequest?.number != null ? (
    <View testID="pill-pr" style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
      <Icon name="GitPullRequest" size={11} color={second} />
      <Text style={{ fontSize: small, color: second }}>{`#${card.location.pullRequest.number}`}</Text>
    </View>
  ) : null;

  const tag = props.tag && !cell ? (
    <View style={{ flexShrink: 0, maxWidth: "60%", borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, backgroundColor: solid ? withAlpha("#ffffff", 0.2) : colors.solid }}>
      <Text numberOfLines={1} testID="task-card-project-name" style={{ fontSize: compact ? 13 : 12, fontWeight: "600", color: "#ffffff" }}>{props.tag}</Text>
    </View>
  ) : null;
  const running = card.lane === "running";
  // What to read before answering or checking: whole, never cut.
  const full = card.lane === "needs_input" || review;
  const said = { fontSize: compact ? 14.5 : 13.4, lineHeight: compact ? 20 : 18 } as const;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {running ? mark : null}
          <Text numberOfLines={review ? 2 : 1} testID="task-card-title" style={{ flex: 1, minWidth: 0, fontSize: title, fontWeight: "600", color: calm ? withAlpha(tokens.foreground, 0.85) : main }}>{props.name}</Text>
          {marks}
          {time}
        </View>
        {review ? (
          <>
            {review.summary ? <Text testID="task-card-sentence" style={{ ...said, color: review.ask ? second : main }}>{review.summary}</Text> : null}
            {review.ask ? <Text testID="task-card-ask" style={{ ...said, fontWeight: "600", color: main }}>{review.ask}</Text> : null}
          </>
        ) : full ? <Text testID="task-card-sentence" style={{ ...said, color: main }}>{words.text}{words.strong ? <Text style={{ fontWeight: "600", color: main }}>{` ${words.strong}`}</Text> : null}</Text> : null}
        {tag || !full || pr || parent ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {tag}
            {full ? null : state(1)}
            {pr}
            {parent}
          </View>
        ) : null}
        {pendingRow || answers.length ? <View testID="task-card-answers" style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 3 }}>{pendingRow ?? answers}</View> : null}
        {error ? <Text style={{ fontSize: small, color: solid ? "#ffffff" : tokens.danger }}>{error}</Text> : null}
      </View>
      {solid ? null : check}
    </View>
  );
}

function Ring(props: { color: string }) {
  return <View style={{ width: 11, height: 11, margin: 1, borderRadius: 6, borderWidth: 1.5, borderColor: withAlpha(props.color, 0.5) }} />;
}

function CheckButton(props: LookBodyProps & { size: number; onPress(): void }) {
  const { hovered, hoverProps } = useHover();
  const { tokens, colors } = props;
  const plain = props.shape === "cell";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.checkLabel} testID="task-card-read" disabled={props.checkPending} onPress={props.onPress} hitSlop={props.compact ? 6 : 3} {...hoverProps} {...tipProps(props.checkLabel)}
      style={{ width: props.size, height: props.size, flexShrink: 0, borderRadius: 7, alignItems: "center", justifyContent: "center", opacity: props.checkPending ? 0.5 : 1,
        backgroundColor: hovered ? colors.solid : plain ? withAlpha(colors.dot, tokens.isDark ? 0.28 : 0.16) : tokens.isDark ? withAlpha("#ffffff", 0.14) : "#ffffff" }}>
      <Icon name="Check" size={props.compact ? 17 : 13} color={hovered ? "#ffffff" : colors.ink} />
    </Pressable>
  );
}
