import React, { createContext, useContext, useMemo, useState } from "react";
import { Platform, Pressable, TextInput, View, type TextStyle } from "react-native";
import { SheetTextInput } from "../../components/sheet-text-input";
import { Icon } from "@getpaseo/plugin/client/ui";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { withAlpha } from "../../components/theme-tokens";
import { DEFAULT_CHECKBACK_MESSAGE, type Checkback, type CheckbackKind } from "../../../shared/checkbacks-rpc";
import { checkbackPresets, checkbackWhen, parseCheckbackTime } from "../../../shared/checkback-time";
import { addCheckback, cancelCheckback, useAgentCheckbacks } from "../data/checkbacks";
import type { TaskCard } from "../model";
import type { TaskTokens } from "./tokens";
import { tipProps } from "./card-hints";

/**
 * This fork: check-backs in a card's details, under the summary. "Check back"
 * sends the agent a message at a time; "Remind me" takes the card out of To
 * review now and brings it back then. The pending ones are listed with a
 * cancel each.
 */

/** Done, as the details' own button presses it: "Remind me" uses it to take the card out of To review at once. */
export type CheckbackRead = { pending(agentId: string): boolean; press(card: TaskCard): void };
export const CheckbackReadContext = createContext<CheckbackRead | null>(null);

const INPUT = (Platform.OS === "web" ? { outlineStyle: "none" } : {}) as TextStyle;

type Draft = { kind: CheckbackKind; preset: "1h" | "3h" | "tomorrow" | "pick"; typed: string; message: string };

/** Whether a card gets the section: a live Paseo agent of its own. */
export function checkbacksShown(card: Pick<TaskCard, "subagent" | "archived">): boolean {
  return !card.subagent && !card.archived;
}

export function CheckbackSection(props: { card: TaskCard; tokens: TaskTokens; padH: number }) {
  const { card, tokens } = props;
  const pending = useAgentCheckbacks(card.id);
  const read = useContext(CheckbackReadContext);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const presets = useMemo(() => checkbackPresets(now), [now]);
  if (!checkbacksShown(card)) return null;
  // A subtask is reviewed through its parent: it has no To review of its own to leave.
  const canRemind = !card.parent;

  const start = (kind: CheckbackKind) => {
    setNow(Date.now());
    setError(null);
    setDraft({ kind, preset: kind === "remind" ? "tomorrow" : "1h", typed: "", message: DEFAULT_CHECKBACK_MESSAGE });
  };
  const dueAt = (value: Draft): number | null => value.preset === "pick" ? parseCheckbackTime(value.typed, Date.now()) : presets.find((preset) => preset.id === value.preset)?.at ?? null;
  const picked = draft ? dueAt(draft) : null;

  const save = async () => {
    if (!draft || saving) return;
    const at = dueAt(draft);
    if (at === null) {
      setError("Type a time like 17:30, tomorrow 8:15, +45m or 2026-12-24 10:00.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await addCheckback({ agentId: card.id, kind: draft.kind, dueAt: new Date(at).toISOString(), ...(draft.kind === "message" ? { message: draft.message.trim() || DEFAULT_CHECKBACK_MESSAGE } : {}) });
      // The server already set the read mark; Done moves the card at once and clears Paseo's own unread.
      if (draft.kind === "remind" && card.readable && read && !read.pending(card.id)) read.press(card);
      setDraft(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const chip = (label: string, on: boolean, onPress: () => void, testID: string) => (
    <Pressable key={testID} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={onPress} testID={testID}
      style={{ height: 24, paddingHorizontal: 8, borderRadius: 12, justifyContent: "center", borderWidth: 1, borderColor: on ? tokens.accent : tokens.card.border, backgroundColor: on ? withAlpha(tokens.accent, 0.14) : "transparent" }}>
      <Text style={{ fontSize: F.sm, color: on ? tokens.accentText : tokens.foreground }}>{label}</Text>
    </Pressable>
  );
  const action = (icon: string, label: string, tip: string, onPress: () => void, testID: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} {...tipProps(tip)} onPress={onPress} testID={testID}
      style={{ height: 24, paddingHorizontal: 8, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderColor: tokens.card.border }}>
      <Icon name={icon} size={12} color={tokens.foregroundMuted} />
      <Text style={{ fontSize: F.sm, color: tokens.foreground }}>{label}</Text>
    </Pressable>
  );

  return (
    <View testID="detail-checkbacks" style={{ marginHorizontal: props.padH, marginBottom: 8, gap: 6 }}>
      {draft ? null : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {action("Clock", "Check back", "Send this agent a message later", () => start("message"), "detail-checkback-message")}
          {canRemind ? action("Hourglass", "Remind me", "Out of To review now, back at the time you pick", () => start("remind"), "detail-checkback-remind") : null}
        </View>
      )}
      {draft ? (
        <View testID="detail-checkback-form" style={{ gap: 6, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: withAlpha(tokens.foreground, 0.03) }}>
          <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{draft.kind === "message" ? "Check back with the agent" : "Remind me about this task"}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {presets.map((preset) => chip(preset.label, draft.preset === preset.id, () => setDraft({ ...draft, preset: preset.id }), `detail-checkback-preset-${preset.id}`))}
            {chip("Pick a time", draft.preset === "pick", () => setDraft({ ...draft, preset: "pick" }), "detail-checkback-preset-pick")}
          </View>
          {draft.preset === "pick" ? (
            <SheetTextInput value={draft.typed} onChangeText={(typed) => setDraft({ ...draft, typed })} autoFocus placeholder="17:30, tomorrow 8:15, +45m, 2026-12-24 10:00"
              placeholderTextColor={tokens.foregroundMuted} onSubmitEditing={() => void save()} testID="detail-checkback-time"
              style={[{ height: 28, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: tokens.card.border, fontSize: F.sm, color: tokens.foreground }, INPUT]} />
          ) : null}
          {draft.kind === "message" ? (
            <SheetTextInput value={draft.message} onChangeText={(message) => setDraft({ ...draft, message })} multiline testID="detail-checkback-text"
              placeholderTextColor={tokens.foregroundMuted} placeholder={DEFAULT_CHECKBACK_MESSAGE}
              style={[{ minHeight: 48, textAlignVertical: "top", paddingHorizontal: 8, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: tokens.card.border, fontSize: F.sm, color: tokens.foreground }, INPUT]} />
          ) : (
            <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>The card leaves To review now and comes back then.</Text>
          )}
          {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ flex: 1, fontSize: F.sm, color: tokens.foregroundMuted }}>{picked !== null ? checkbackWhen(picked, Date.now()) : draft.preset === "pick" && draft.typed.trim() ? "Not a time yet" : ""}</Text>
            <Pressable accessibilityRole="button" onPress={() => { setDraft(null); setError(null); }} testID="detail-checkback-cancel" style={{ height: 26, paddingHorizontal: 10, justifyContent: "center" }}>
              <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={saving || picked === null} onPress={() => void save()} testID="detail-checkback-save"
              style={{ height: 26, paddingHorizontal: 10, borderRadius: 6, justifyContent: "center", backgroundColor: tokens.accent, opacity: saving || picked === null ? 0.5 : 1 }}>
              <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{saving ? "Scheduling…" : "Schedule"}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {pending.map((item) => <PendingRow key={item.id} item={item} tokens={tokens} />)}
    </View>
  );
}

function PendingRow(props: { item: Checkback; tokens: TaskTokens }) {
  const { item, tokens } = props;
  const [cancelling, setCancelling] = useState(false);
  const what = item.kind === "remind" ? "Remind you" : item.by === "agent" ? "Agent checks back" : item.by === "overseer" ? "Assistant checks back" : "Check back";
  return (
    <View testID="detail-checkback-row" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
      <View style={{ paddingTop: 2 }}>
        <Icon name={item.kind === "remind" ? "Hourglass" : "Clock"} size={12} color={tokens.status.warning} />
      </View>
      <Text numberOfLines={2} style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>
        <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{`${what} ${checkbackWhen(Date.parse(item.dueAt), Date.now())}`}</Text>
        {item.message ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{`  ${item.message}`}</Text> : null}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Cancel this check-back" {...tipProps("Cancel")} disabled={cancelling} hitSlop={6} testID="detail-checkback-row-cancel"
        onPress={() => { setCancelling(true); void cancelCheckback(item.id).catch(() => undefined).finally(() => setCancelling(false)); }}
        style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center", opacity: cancelling ? 0.4 : 1 }}>
        <Icon name="X" size={12} color={tokens.foregroundMuted} />
      </Pressable>
    </View>
  );
}
