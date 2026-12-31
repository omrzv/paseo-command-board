import React, { useEffect, useState } from "react";
import { Platform, Pressable, TextInput, View, type TextStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { askAnswerText, askComplete, type Ask, type AskKind, type AskPick } from "../../../shared/asks";
import { withAlpha } from "../../components/theme-tokens";
import { openLink } from "../../components/open-link";
import { selectionColorProps } from "../../components/text-selection";
import { flushAnswer, queueAnswer, undoAnswer, useAgentSend, usePendingAnswer } from "../actions/pending-answers";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import type { TasksLanguage } from "../i18n";
import { newLook } from "../look";
import type { TaskTokens } from "./tokens";
import { GrowingInput } from "../../components/growing-input";
import { DictateInline } from "./dictate-button";
import { HoverBox } from "../../components/hover-box";
import { dismissAsk, useAskDismissed } from "../actions/ask-dismissals";
import { tipProps } from "./card-hints";

/** This fork: only the web hovers; on a phone the card's ask stays folded, so it shows what a tap needs. */
const HOVERS = Platform.OS === "web";
const LETTERS = "ABCDE";


const KIND: Record<AskKind, { icon: string; en: string; zh: string }> = {
  decision: { icon: "Split", en: "Decision", zh: "需要决定" },
  action: { icon: "Hand", en: "Your action", zh: "需要你操作" },
  review: { icon: "Eye", en: "Review", zh: "需要审阅" },
  done: { icon: "CircleCheck", en: "Finished", zh: "已完成" },
  working: { icon: "Loader", en: "Still working", zh: "仍在进行" },
};

export function askKindLabel(kind: AskKind, language: TasksLanguage): string {
  return language === "zh" ? KIND[kind].zh : KIND[kind].en;
}

export function askKindIcon(kind: AskKind): string {
  return KIND[kind].icon;
}

export function askColor(kind: AskKind, tokens: TaskTokens): string {
  return kind === "done" ? tokens.success : kind === "decision" ? tokens.accentText : tokens.status.warning;
}

/** Quick answers for asks with no options: what pressing them tells the agent. */
const QUICK: Partial<Record<AskKind, Array<{ en: string; zh: string; text: string }>>> = {
  action: [{ en: "Done it", zh: "已完成", text: "Done, go ahead." }],
  review: [{ en: "Looks good", zh: "没问题", text: "Reviewed: looks good, go ahead." }],
};

/** "Sending in 4 s · Undo · Send now" while an answer waits to go. */
function PendingRow(props: { agentId: string; tokens: TaskTokens; language: TasksLanguage; text: string; due: number }) {
  const send = useAgentSend();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((props.due - Date.now()) / 1000));
  const zh = props.language === "zh";
  const { tokens } = props;
  return (
    <View testID="ask-pending" style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <Icon name="Send" size={12} color={tokens.accentText} />
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: F.sm, color: tokens.foreground }}>
        {zh ? `${left} 秒后发送：` : `Sending in ${left} s: `}<Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{props.text.split("\n").filter(Boolean).pop()}</Text>
      </Text>
      <Pressable accessibilityRole="button" testID="ask-undo" onPress={() => undoAnswer(props.agentId)} hitSlop={4}>
        <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.accentText }}>{zh ? "撤销" : "Undo"}</Text>
      </Pressable>
      {send ? (
        <Pressable accessibilityRole="button" testID="ask-send-now" onPress={() => flushAnswer(props.agentId, send)} hitSlop={4}>
          <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{zh ? "立即发送" : "Send now"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * What the agent needs from the person, answered in place: an option per
 * question (one press answers a single question), their own words ("Something
 * else"), or a quick reply for an action or a review. `compact` is the task
 * card's version: the ask and, for one question, its options.
 */
export function AskCard(props: { ask: Ask; agentId: string; tokens: TaskTokens; language: TasksLanguage; compact?: boolean; padH?: number }) {
  const { ask, tokens, language } = props;
  const zh = language === "zh";
  const send = useAgentSend();
  const { pending, error } = usePendingAnswer(props.agentId);
  const [picks, setPicks] = useState<AskPick[]>(() => ask.decisions.map(() => ({ option: null, words: "" })));
  const [note, setNote] = useState("");
  // A new ask starts blank.
  useEffect(() => {
    setPicks(ask.decisions.map(() => ({ option: null, words: "" })));
    setNote("");
  }, [ask.at, ask.decisions]);
  const dismissed = useAskDismissed(props.agentId, ask.at);
  const color = askColor(ask.kind, tokens);
  const single = ask.decisions.length === 1;
  const answer = (text: string) => {
    if (!send || !text.trim()) return;
    queueAnswer(props.agentId, text, send);
  };
  const pick = (decision: number, option: number) => {
    const next = picks.map((was, index) => (index === decision ? { option, words: "" } : was));
    setPicks(next);
    // One question: the press is the answer.
    if (single) answer(askAnswerText(ask, next, note));
  };
  const inputStyle: TextStyle = {
    flex: 1, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1,
    borderColor: tokens.card.border, backgroundColor: tokens.card.background, fontSize: F.sm, color: tokens.foreground, ...({ outlineStyle: "none" } as object),
  };

  const headerFor = (expanded: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
      <View style={{ paddingTop: 2 }}><Icon name={askKindIcon(ask.kind)} size={13} color={color} /></View>
      <Text numberOfLines={props.compact && !expanded && !newLook() ? 2 : undefined} style={{ flex: 1, fontSize: props.compact ? F.sm : F.base, fontWeight: "600", color: tokens.foreground }}>
        {props.compact ? null : <Text style={{ fontSize: F.sm, fontWeight: "700", color }}>{askKindLabel(ask.kind, language)}{" · "}</Text>}
        {ask.ask}
      </Text>
      {!props.compact && ask.source === "model" ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{zh ? "推测" : "inferred"}</Text> : null}
      {/* This fork: not needed any more: wave it away (until the agent asks something new). */}
      <Pressable accessibilityRole="button" accessibilityLabel={zh ? "不再需要" : "Not needed"} {...tipProps(zh ? "从视图中移除（不标记完成）" : "Remove from view (not Done)")}
        testID="ask-dismiss" onPress={() => dismissAsk(props.agentId, ask.at)} hitSlop={6} style={{ paddingTop: 2 }}>
        <Icon name="X" size={13} color={tokens.foregroundMuted} />
      </Pressable>
    </View>
  );

  if (dismissed) return null;
  if (props.compact) {
    if (ask.kind === "done") return null;
    const options = single ? ask.decisions[0]!.options : [];
    // This fork: hovering the card's ask opens it in place: the whole question, its context, every option in full
    // with what it leads to, and each question of a multi-question ask.
    const full = () => (
      <View testID="ask-compact-full" style={{ gap: 6 }}>
        {ask.context ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{ask.context}</Text> : null}
        {ask.decisions.map((decision, d) => (
          <View key={d} style={{ gap: 4 }}>
            {single && decision.question === ask.ask ? null : <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{decision.question}</Text>}
            {decision.options.map((option, o) => {
              const recommended = decision.recommend === o;
              const row = (
                <>
                  <Text style={{ fontSize: F.sm, fontWeight: "700", color, width: 12 }}>{LETTERS[o]}</Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: F.sm, color: tokens.foreground }}>{option.label}{recommended ? <Text style={{ color: tokens.foregroundMuted }}>{zh ? " · 推荐" : " · recommended"}</Text> : null}</Text>
                    {option.consequence ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{option.consequence}</Text> : null}
                  </View>
                </>
              );
              const box = { flexDirection: "row" as const, gap: 6, paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6, borderWidth: 1,
                borderColor: recommended ? withAlpha(color, 0.7) : tokens.card.border, backgroundColor: recommended ? withAlpha(color, tokens.isDark ? 0.16 : 0.08) : "transparent" };
              return single ? (
                <Pressable key={o} accessibilityRole="button" accessibilityLabel={option.label} testID="ask-compact-option" disabled={!send} onPress={() => pick(0, o)} style={box}>{row}</Pressable>
              ) : <View key={o} style={box}>{row}</View>;
            })}
          </View>
        ))}
        {single ? null : <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{zh ? "打开详情来回答" : "Open the card to answer"}</Text>}
      </View>
    );
    return (
      <HoverBox testID="ask-compact" style={{ gap: 6, paddingTop: 6 }} render={(expanded) => (<>
        {headerFor(expanded)}
        {pending ? <PendingRow agentId={props.agentId} tokens={tokens} language={language} text={pending.text} due={pending.due} /> : expanded ? full() : options.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            {options.map((option, index) => (
              <Pressable key={index} accessibilityRole="button" accessibilityLabel={option.label} testID="ask-compact-option" disabled={!send} onPress={() => pick(0, index)} hitSlop={2}
                style={{ maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, ...(HOVERS ? { height: 24 } : { minHeight: 28, paddingVertical: 3 }), borderRadius: 6, borderWidth: 1,
                  borderColor: ask.decisions[0]!.recommend === index ? withAlpha(color, 0.7) : tokens.card.border, backgroundColor: ask.decisions[0]!.recommend === index ? withAlpha(color, tokens.isDark ? 0.16 : 0.08) : "transparent" }}>
                <Text style={{ fontSize: F.sm, fontWeight: "700", color }}>{LETTERS[index]}</Text>
                <Text numberOfLines={HOVERS ? 1 : 2} style={{ flexShrink: 1, fontSize: F.sm, color: tokens.foreground }}>{option.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : !single && !HOVERS ? (
          // A phone never hovers: a multi-question ask says where its questions are.
          <Text testID="ask-compact-hint" style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{zh ? "打开详情来回答" : "Open the card to answer"}</Text>
        ) : null}
      </>)} />
    );
  }

  return (
    <View testID="ask-card" style={{ marginHorizontal: props.padH ?? 0, marginBottom: 8, padding: 10, gap: 10, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(color, 0.45), backgroundColor: withAlpha(color, tokens.isDark ? 0.1 : 0.05) }}>
      {headerFor(true)}
      {ask.context ? <Text selectable {...selectionColorProps()} style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{ask.context}</Text> : null}
      {ask.decisions.map((decision, d) => (
        <View key={d} testID="ask-decision" style={{ gap: 6 }}>
          {single && decision.question === ask.ask ? null : <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{decision.question}</Text>}
          {decision.options.map((option, o) => {
            const on = picks[d]?.option === o;
            const recommended = decision.recommend === o;
            return (
              <Pressable key={o} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={option.label} testID="ask-option" disabled={!send || !!pending} onPress={() => pick(d, o)}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 7, borderRadius: 7, borderWidth: 1,
                  borderColor: on ? color : recommended ? withAlpha(color, 0.5) : tokens.card.border, backgroundColor: on ? withAlpha(color, tokens.isDark ? 0.2 : 0.1) : tokens.card.background }}>
                <Text style={{ width: 14, fontSize: F.sm, fontWeight: "700", color }}>{LETTERS[o]}</Text>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: F.sm, fontWeight: on ? "700" : "500", color: tokens.foreground }}>{option.label}{recommended ? <Text style={{ fontSize: F.sm, fontWeight: "600", color }}>{zh ? "  · 推荐" : "  · recommended"}</Text> : null}</Text>
                  {option.consequence ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{option.consequence}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {single ? null : (
            <GrowingInput testID="ask-words" value={picks[d]?.words ?? ""} editable={!pending} placeholder={zh ? "其他…" : "Something else…"} placeholderTextColor={tokens.foregroundMuted}
              onChangeText={(words) => setPicks((was) => was.map((p, index) => (index === d ? { option: words.trim() ? null : p.option, words } : p)))} style={inputStyle} />
          )}
        </View>
      ))}
      {ask.links.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {ask.links.map((link, index) => (
            <Pressable key={index} accessibilityRole="link" testID="ask-link" onPress={() => openLink(link.url)} hitSlop={2}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, height: 26, borderRadius: 6, borderWidth: 1, borderColor: tokens.card.border }}>
              <Icon name="ExternalLink" size={12} color={tokens.accentText} />
              <Text style={{ fontSize: F.sm, color: tokens.accentText }}>{link.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {pending ? <PendingRow agentId={props.agentId} tokens={tokens} language={language} text={pending.text} due={pending.due} /> : ask.kind === "done" ? null : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <GrowingInput testID="ask-note" value={note} placeholder={single || ask.decisions.length === 0 ? (zh ? "或者写下你的回答…" : "Or answer in your own words…") : (zh ? "补充说明（可选）" : "Anything to add (optional)")} placeholderTextColor={tokens.foregroundMuted}
            onChangeText={setNote} onSubmit={() => answer(ask.decisions.length > 1 ? askAnswerText(ask, picks, note) : note)} style={inputStyle} />
          {(QUICK[ask.kind] ?? []).map((quick) => (
            <Pressable key={quick.en} accessibilityRole="button" testID="ask-quick" disabled={!send} onPress={() => answer(note.trim() ? `${quick.text}\n\n${note.trim()}` : quick.text)}
              style={{ height: 34, paddingHorizontal: 10, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: withAlpha(color, tokens.isDark ? 0.22 : 0.12) }}>
              <Text style={{ fontSize: F.sm, fontWeight: "700", color }}>{zh ? quick.zh : quick.en}</Text>
            </Pressable>
          ))}
          {ask.decisions.length > 1 || note.trim() ? (
            <Pressable accessibilityRole="button" testID="ask-send" disabled={!send || (ask.decisions.length > 1 ? !askComplete(ask, picks) : !note.trim())}
              onPress={() => answer(ask.decisions.length > 1 ? askAnswerText(ask, picks, note) : note)}
              style={{ height: 34, paddingHorizontal: 12, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: tokens.accent,
                opacity: ask.decisions.length > 1 && !askComplete(ask, picks) ? 0.45 : 1 }}>
              <Icon name="Send" size={13} color="#ffffff" />
              <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>{zh ? "发送" : "Send"}</Text>
            </Pressable>
          ) : null}
          <DictateInline value={note} onChange={setNote} tokens={tokens} zh={zh} disabled={!!pending} />
        </View>
      )}
      {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
    </View>
  );
}
