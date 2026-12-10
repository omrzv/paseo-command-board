import React, { useState } from "react";
import { Pressable, TextInput, View, type TextStyle } from "react-native";
import { SheetTextInput } from "../../components/sheet-text-input";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { OutboxDraft } from "../../../shared/assistant-rpc";
import { withAlpha } from "../../components/theme-tokens";
import { openLink } from "../../components/open-link";
import { selectionColorProps } from "../../components/text-selection";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import type { TaskTokens } from "./tokens";
import { DictateInline } from "./dictate-button";

/**
 * This fork: one of the Assistant's drafts (`server/assistant-outbox.ts`), on
 * the board for the person's own decision. A Slack message goes only when they
 * press Send (after Edit, with their words); an event opens in Google
 * Calendar, prefilled, and exists once they save it there.
 */

const SLACK = "#7c3085";

/** A file's size as people read it: 512 B, 14 KB, 3.2 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / 1024 / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function eventWhen(start: string, end: string, locale?: string): string {
  const from = new Date(start);
  const to = new Date(end);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return `${start} – ${end}`;
  const day = from.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
  const time = (date: Date) => date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const sameDay = from.toDateString() === to.toDateString();
  return sameDay ? `${day}, ${time(from)}–${time(to)}` : `${day}, ${time(from)} – ${to.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" })}, ${time(to)}`;
}

function Button(props: { label: string; icon: string; tokens: TaskTokens; onPress(): void; primary?: boolean; color?: string; disabled?: boolean; testID?: string }) {
  const { tokens } = props;
  const color = props.color ?? tokens.accent;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} testID={props.testID} disabled={props.disabled} onPress={props.onPress} hitSlop={2}
      style={{ height: 30, paddingHorizontal: 10, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 5, opacity: props.disabled ? 0.5 : 1,
        backgroundColor: props.primary ? color : "transparent", borderWidth: props.primary ? 0 : 1, borderColor: tokens.card.border }}>
      <Icon name={props.icon} size={13} color={props.primary ? "#ffffff" : tokens.foreground} />
      <Text style={{ fontSize: F.sm, fontWeight: "700", color: props.primary ? "#ffffff" : tokens.foreground }}>{props.label}</Text>
    </Pressable>
  );
}

export function OutboxCard(props: { draft: OutboxDraft; tokens: TaskTokens; act(draft: OutboxDraft, action: "send" | "opened" | "discard", text?: string): Promise<unknown>; onClear?(draft: OutboxDraft): void }) {
  const { draft, tokens } = props;
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.slack?.text ?? "");
  const [busy, setBusy] = useState(false);
  const open = draft.state === "pending" || draft.state === "failed";
  const color = draft.kind === "slack" ? SLACK : tokens.accentText;

  const run = (action: "send" | "opened" | "discard", done?: string) => {
    if (busy) return;
    setBusy(true);
    const edited = action === "send" && text.trim() && text.trim() !== draft.slack?.text ? text.trim() : undefined;
    props.act(draft, action, edited)
      .then(() => { setEditing(false); if (done) toast.show?.(done); })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  };

  const inputStyle: TextStyle = {
    textAlignVertical: "top",
    minHeight: 70, maxHeight: 220, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1,
    borderColor: tokens.accent, backgroundColor: tokens.card.background, fontSize: F.sm, color: tokens.foreground, ...({ outlineStyle: "none" } as object),
  };

  const status = draft.state === "sent" ? "Sent" : draft.state === "opened" ? "Opened in Google Calendar" : draft.state === "discarded" ? "Discarded" : draft.state === "failed" ? "Not sent" : draft.kind === "slack" ? "Waiting for your Send" : "Waiting for you to save it";

  return (
    <View testID={`outbox-${draft.kind}`} style={{ padding: 10, gap: 8, borderRadius: 8, borderWidth: 1, borderColor: open ? withAlpha(color, 0.5) : tokens.card.border, backgroundColor: open ? withAlpha(color, tokens.isDark ? 0.1 : 0.05) : "transparent", opacity: open ? 1 : 0.75 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={draft.kind === "slack" ? "Slack" : "CalendarDays"} size={14} color={color} />
        <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, fontWeight: "700", color: tokens.foreground }}>
          {draft.kind === "slack" ? `Slack to ${draft.slack?.label ?? "?"}${draft.slack?.threadTs ? " (in thread)" : ""}` : `Event: ${draft.event?.title ?? ""}`}
        </Text>
        <Text style={{ fontSize: F.sm, color: draft.state === "failed" ? tokens.danger : tokens.foregroundMuted }}>{status}</Text>
        {!open && props.onClear ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear" testID="outbox-clear" onPress={() => props.onClear!(draft)} hitSlop={6}
            style={{ width: 20, height: 20, borderRadius: 5, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={13} color={tokens.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {draft.kind === "slack" ? (
        editing ? (
          <SheetTextInput testID="outbox-edit" value={text} onChangeText={setText} multiline autoFocus style={inputStyle} />
        ) : (
          <Text selectable {...selectionColorProps()} style={{ fontSize: F.sm, color: tokens.foreground }}>{draft.slack?.text}</Text>
        )
      ) : draft.event ? (
        <View style={{ gap: 2 }}>
          <Text style={{ fontSize: F.sm, color: tokens.foreground }}>{eventWhen(draft.event.start, draft.event.end)}</Text>
          {draft.event.location ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{draft.event.location}</Text> : null}
          {draft.event.description ? <Text numberOfLines={3} style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{draft.event.description}</Text> : null}
        </View>
      ) : null}
      {draft.kind === "slack" && draft.slack?.files.length ? (
        <View testID="outbox-files" style={{ gap: 4 }}>
          {draft.slack.files.map((file) => (
            <View key={file.path} testID="outbox-file" style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 7, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: tokens.card.background }}>
              <Icon name="Paperclip" size={13} color={tokens.foregroundMuted} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{file.name}</Text>
                <Text numberOfLines={1} ellipsizeMode="middle" style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{file.path}</Text>
              </View>
              <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{fileSize(file.size)}</Text>
            </View>
          ))}
          {open ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>Uploaded with the message when you press Send.</Text> : null}
        </View>
      ) : null}
      {draft.error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{draft.error}</Text> : null}
      {draft.kind === "slack" && open ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button label={draft.state === "failed" ? "Try again" : "Send"} icon="Send" primary color={SLACK} tokens={tokens} disabled={busy || (editing && !text.trim())} onPress={() => run("send", `Sent to ${draft.slack?.label ?? "Slack"}`)} testID="outbox-send" />
          {editing ? <DictateInline value={text} onChange={setText} tokens={tokens} zh={false} height={30} disabled={busy} /> : null}
          <Button label={editing ? "Cancel edit" : "Edit"} icon={editing ? "X" : "Pencil"} tokens={tokens} disabled={busy} onPress={() => { setText(draft.slack?.text ?? ""); setEditing(!editing); }} testID="outbox-edit-toggle" />
          <Button label="Discard" icon="Trash2" tokens={tokens} disabled={busy} onPress={() => run("discard")} testID="outbox-discard" />
        </View>
      ) : null}
      {draft.kind === "event" && draft.event && draft.state !== "discarded" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button label={draft.state === "opened" ? "Open again" : "Open in Google Calendar"} icon="ExternalLink" primary={draft.state === "pending"} tokens={tokens} disabled={busy}
            onPress={() => { openLink(draft.event!.url); if (draft.state === "pending") run("opened"); }} testID="outbox-open-event" />
          {draft.state === "pending" ? <Button label="Discard" icon="Trash2" tokens={tokens} disabled={busy} onPress={() => run("discard")} testID="outbox-discard" /> : null}
        </View>
      ) : null}
      {draft.state === "sent" && draft.permalink ? (
        <Pressable accessibilityRole="link" onPress={() => openLink(draft.permalink!)} hitSlop={2} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name="ExternalLink" size={12} color={tokens.accentText} />
          <Text style={{ fontSize: F.sm, color: tokens.accentText }}>Open in Slack</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
