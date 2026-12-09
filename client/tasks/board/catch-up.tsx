import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useAndroidBack } from "../phone/android-back";
import { KeyboardRoom } from "../phone/keyboard-room";
import { Platform, Pressable, ScrollView, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { selectionColorProps } from "../../components/text-selection";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import { ProjectIcon } from "../cards/project-icon";
import { AskCard } from "../cards/ask-card";
import { LinkedText } from "../cards/linked-text";
import { workspaceColor } from "../cards/workspace-color";
import type { TaskCard } from "../model";
import type { TasksLanguage } from "../i18n";
import { showOverseer as showInDetails } from "./overseer-button";
import { reviewSectionLabel } from "./review-inbox";
import type { BoardController } from "./use-board";

/**
 * This fork: Catch up. The To review inbox dealt one card at a time, in its
 * order: the task, where it stands, what it needs (answered in place), and
 * Done, Skip, Back or Open chat. Keys on a computer: → or J next, ← or K back,
 * D done, O open chat, Esc close.
 */

let opened = false;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
export function openCatchUp(): void { opened = true; emit(); }
export function closeCatchUp(): void { opened = false; emit(); }
export function useCatchUpOpen(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => opened, () => false);
}

/** The lane header's entry: "Catch up · 5". */
export function CatchUpButton(props: { count: number; theme: PluginTheme; language: TasksLanguage }) {
  if (props.count === 0) return null;
  const tokens = taskTokens(props.theme);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Catch up" testID="catch-up-open" onPress={openCatchUp} hitSlop={4}
      style={{ height: 24, paddingHorizontal: 8, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: withAlpha(tokens.accent, tokens.isDark ? 0.22 : 0.12) }}>
      <Icon name="Play" size={11} color={tokens.accentText} />
      <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.accentText }}>{props.language === "zh" ? `逐个处理 · ${props.count}` : `Catch up · ${props.count}`}</Text>
    </Pressable>
  );
}

function Action(props: { label: string; keyHint?: string; icon: string; color: string; tokens: TaskTokens; onPress(): void; testID: string; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} testID={props.testID} disabled={props.disabled} onPress={props.onPress} hitSlop={4}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, height: 34, borderRadius: 8, opacity: props.disabled ? 0.4 : 1, borderWidth: 1, borderColor: props.tokens.card.border }}>
      <Icon name={props.icon} size={14} color={props.color} />
      <Text style={{ fontSize: F.sm, fontWeight: "600", color: props.color }}>{props.label}</Text>
      {props.keyHint && Platform.OS === "web" ? <Text style={{ fontSize: F.sm, color: props.tokens.foregroundMuted }}>{props.keyHint}</Text> : null}
    </Pressable>
  );
}

function Deck(props: { board: BoardController; theme: PluginTheme; compact: boolean; ids: string[] }) {
  const { board, theme } = props;
  const tokens = taskTokens(theme);
  const language = board.language;
  const zh = language === "zh";
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const id = props.ids[index];
  const card: TaskCard | undefined = id ? board.cardById(id) : undefined;
  const total = props.ids.length;
  const finished = index >= total;
  const next = () => setIndex((was) => Math.min(total, was + 1));
  const back = () => setIndex((was) => Math.max(0, was - 1));
  const markDone = () => {
    if (!card) return;
    board.callbacks.onRead?.(card);
    setDone((was) => new Set(was).add(card.id));
    next();
  };
  const openChat = () => {
    if (!card) return;
    closeCatchUp();
    showInDetails(card.id);
  };
  const keys = useMemo(() => ({ next, back, markDone, openChat }), [card, total]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (event.key === "Escape") closeCatchUp();
      else if (event.key === "ArrowRight" || event.key === "j") keys.next();
      else if (event.key === "ArrowLeft" || event.key === "k") keys.back();
      else if (event.key === "d") keys.markDone();
      else if (event.key === "o") keys.openChat();
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [keys]);

  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text style={{ fontSize: F.base, fontWeight: "700", color: tokens.foreground }}>{zh ? "逐个处理" : "Catch up"}</Text>
      <Text testID="catch-up-position" style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{finished ? `${total} / ${total}` : `${index + 1} / ${total}`}</Text>
      <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: tokens.card.border }}>
        <View style={{ width: `${Math.round((Math.min(index, total) / Math.max(1, total)) * 100)}%`, height: 4, borderRadius: 2, backgroundColor: tokens.accent }} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={zh ? "关闭" : "Close"} testID="catch-up-close" onPress={closeCatchUp} hitSlop={8}>
        <Icon name="X" size={16} color={tokens.foregroundMuted} />
      </Pressable>
    </View>
  );

  if (finished || !card) {
    return (
      <View style={{ gap: 18 }}>
        {header}
        <View testID="catch-up-finished" style={{ alignItems: "center", gap: 8, paddingVertical: 28 }}>
          <Icon name="PartyPopper" size={28} color={tokens.success} />
          <Text style={{ fontSize: F.xl, fontWeight: "700", color: tokens.foreground }}>{zh ? "全部处理完了" : "All caught up"}</Text>
          <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{zh ? `完成 ${done.size} 项` : `${done.size} marked done`}</Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
            {total > 0 ? <Action label={zh ? "上一个" : "Back"} icon="ChevronLeft" color={tokens.foreground} tokens={tokens} onPress={back} testID="catch-up-back" /> : null}
            <Action label={zh ? "关闭" : "Close"} icon="X" color={tokens.foreground} tokens={tokens} onPress={closeCatchUp} testID="catch-up-done-close" />
          </View>
        </View>
      </View>
    );
  }

  const location = card.location;
  const color = workspaceColor(location, tokens.isDark) ?? tokens.accent;
  const where = [location.projectName, location.workspaceName].filter(Boolean).join(" › ");
  const handled = done.has(card.id) || card.lane !== "review";
  const section = board.lanes.review?.reviewTriage?.[card.id]?.section;
  return (
    <View style={{ gap: 14, flexShrink: 1, minHeight: 0 }}>
      {header}
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ProjectIcon location={location} size={18} hostId={board.hostId} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: F.sm, color: tokens.foregroundMuted }}>{where}</Text>
          {section ? <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.foregroundMuted }}>{"· "}{reviewSectionLabel(section, language)}</Text> : null}
          {handled ? <Text testID="catch-up-handled" style={{ fontSize: F.sm, fontWeight: "700", color: tokens.success }}>{zh ? "· 已处理" : "· handled"}</Text> : null}
        </View>
        <Text selectable {...selectionColorProps()} testID="catch-up-title" style={{ fontSize: F["2xl"], lineHeight: 28, fontWeight: "700", color: tokens.foreground }}>{card.title}</Text>
        {card.insight?.summary ? (
          <View style={{ padding: 12, borderRadius: 8, borderLeftWidth: 3, borderLeftColor: color, backgroundColor: withAlpha(color, tokens.isDark ? 0.14 : 0.08) }}>
            <LinkedText selectable text={card.insight.summary} linkColor={tokens.accentText} style={{ fontSize: F.base, lineHeight: 21, color: tokens.foreground }} />
          </View>
        ) : null}
        {card.error ? <Text selectable {...selectionColorProps()} style={{ fontSize: F.sm, color: tokens.danger }}>{card.error}</Text> : null}
        {card.ask ? <AskCard key={card.id} ask={card.ask} agentId={card.id} tokens={tokens} language={language} /> : null}
      </ScrollView>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between" }}>
        <Action label={zh ? "上一个" : "Back"} keyHint="←" icon="ChevronLeft" color={tokens.foreground} tokens={tokens} onPress={back} disabled={index === 0} testID="catch-up-back" />
        <Action label={zh ? "打开对话" : "Open chat"} keyHint="O" icon="MessageSquare" color={tokens.foreground} tokens={tokens} onPress={openChat} testID="catch-up-open-chat" />
        <Action label={zh ? "完成" : "Done"} keyHint="D" icon="Check" color={tokens.success} tokens={tokens} onPress={markDone} disabled={!board.callbacks.onRead || handled} testID="catch-up-mark-done" />
        <Action label={zh ? "下一个" : "Next"} keyHint="→" icon="ChevronRight" color={tokens.foreground} tokens={tokens} onPress={next} testID="catch-up-next" />
      </View>
    </View>
  );
}

/** The Catch up overlay over the board, while open. The deck is the inbox as it stood when it opened. */
export function CatchUp(props: { board: BoardController; theme: PluginTheme; compact: boolean }) {
  const open = useCatchUpOpen();
  const [ids, setIds] = useState<string[]>([]);
  const reviewCards = props.board.lanes.review?.cards;
  useEffect(() => {
    if (open) setIds((reviewCards ?? []).map((card) => card.id));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Android's Back closes the deck, not the board.
  useAndroidBack(open && props.board.visible, closeCatchUp);
  if (!open) return null;
  const tokens = taskTokens(props.theme);
  return (
    <KeyboardRoom testID="catch-up" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 50, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: props.compact ? 0 : 24 }}>
      <Pressable accessible={false} onPress={closeCatchUp} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View style={{ width: "100%", maxWidth: props.compact ? undefined : 760, maxHeight: "100%", flexShrink: 1, padding: props.compact ? 16 : 22, borderRadius: props.compact ? 0 : 16, borderWidth: props.compact ? 0 : 1, borderColor: tokens.card.border, backgroundColor: tokens.card.background, ...(props.compact ? { flex: 1 } : null) }}>
        <Deck key={ids.join(",")} board={props.board} theme={props.theme} compact={props.compact} ids={ids} />
      </View>
    </KeyboardRoom>
  );
}
