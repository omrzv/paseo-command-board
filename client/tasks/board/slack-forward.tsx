import React, { createContext, useContext, useMemo, useState } from "react";
import { Pressable, TextInput, View, type TextStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import type { TaskTokens } from "../cards/tokens";
import { formatRelative } from "../cards/format";
import type { LaneId, TaskCard } from "../model";
import type { SlackItem } from "../../../shared/slack-rpc";
import { useAgentSend } from "../actions/pending-answers";

/**
 * This fork: a Slack message sent on to an agent that already runs (the
 * card's Agent button). The board shares its agents here (`board-screen.tsx`)
 * so the Slack column needs no props for them; outside the board it is null
 * and the button stays away.
 */
export const BoardAgentsContext = createContext<ReadonlyMap<string, TaskCard> | null>(null);

/** Where a Slack message came from, as a task made from it and a forward both say it. */
export function slackOrigin(item: Pick<SlackItem, "from" | "where">): string {
  return `${item.from} in ${item.where}`;
}

/** What the agent receives: the person's note first, then the message quoted with its sender, channel and link. */
export function slackForwardText(item: Pick<SlackItem, "from" | "where" | "text" | "permalink">, note: string): string {
  const quoted = item.text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
  const message = `Slack message from ${slackOrigin(item)}:\n${quoted}\n${item.permalink}`;
  const context = note.trim();
  return context ? `${context}\n\n${message}` : message;
}

/** The last time anything happened on the agent: a turn, a prompt, an ask, or any other update. */
export function lastActive(card: TaskCard): number {
  const times = [card.timing.updatedAt, card.timing.lastUserMessageAt, card.timing.turnStartedAt, card.timing.attentionAt]
    .map((value) => (value ? Date.parse(value) : NaN))
    .filter((value) => Number.isFinite(value));
  return times.length ? Math.max(...times) : 0;
}

/** Agents a message can go to: not archived, matching every word of the search in the title or project, most recently active first. */
export function forwardTargets(cards: Iterable<TaskCard>, query: string, limit = 8): TaskCard[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (card: TaskCard) => {
    if (words.length === 0) return true;
    const haystack = [card.title, card.insight?.agentTitle, card.location.projectName, card.location.workspaceTitle, card.location.branch]
      .filter(Boolean).join(" ").toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  return [...cards]
    .filter((card) => card.lane !== "archived" && matches(card))
    .sort((left, right) => lastActive(right) - lastActive(left))
    .slice(0, limit);
}

const INPUT = { outlineStyle: "none" } as unknown as TextStyle;

function laneColor(lane: LaneId, tokens: TaskTokens): string {
  if (lane === "needs_input") return tokens.status.warning;
  if (lane === "running") return tokens.status.running;
  if (lane === "review") return tokens.status.success;
  return tokens.foregroundMuted;
}

/** The board's agents and how it sends to them; null where the board offers neither. */
export function useSlackForward(): { agents: ReadonlyMap<string, TaskCard>; send: (agentId: string, text: string) => Promise<void> } | null {
  const agents = useContext(BoardAgentsContext);
  const send = useAgentSend();
  return useMemo(() => (agents && send ? { agents, send } : null), [agents, send]);
}

/**
 * Pick one of the person's agents, add a note if you like, and Send: the
 * agent gets the note and the quoted message, joining its turn if one runs.
 */
export function SlackAgentPicker(props: {
  item: SlackItem;
  tokens: TaskTokens;
  tint: string;
  agents: ReadonlyMap<string, TaskCard>;
  send(agentId: string, text: string): Promise<void>;
  onSent(agent: TaskCard): void;
  onCancel(): void;
}) {
  const { tokens, tint } = props;
  const [query, setQuery] = useState("");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targets = useMemo(() => forwardTargets(props.agents.values(), query), [props.agents, query]);
  const chosen = chosenId ? props.agents.get(chosenId) ?? null : null;
  const now = Date.now();

  const submit = () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    void props.send(chosen.id, slackForwardText(props.item, note)).then(
      () => props.onSent(chosen),
      (caught: unknown) => { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(false); },
    );
  };

  return (
    <View testID="slack-agent-picker" style={{ marginTop: 6, gap: 6 }}>
      {chosen ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 30, borderRadius: 8, backgroundColor: withAlpha(tint, 0.12) }}>
            <Icon name="Bot" size={13} color={tint} />
            <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{chosen.title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Choose another agent" onPress={() => { setChosenId(null); setError(null); }} disabled={busy} hitSlop={6}>
              <Icon name="X" size={13} color={tokens.foregroundMuted} />
            </Pressable>
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, padding: 4, borderRadius: 8, borderWidth: 1.5, borderColor: tint }}>
            <TextInput
              testID="slack-agent-note"
              value={note}
              onChangeText={setNote}
              multiline
              autoFocus
              editable={!busy}
              placeholder="Add context (optional)…"
              placeholderTextColor={tokens.foregroundMuted}
              onKeyPress={(event) => {
                const native = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
                if (native.key === "Enter" && !native.shiftKey && !native.isComposing) {
                  (event as unknown as { preventDefault?(): void }).preventDefault?.();
                  submit();
                }
              }}
              style={[{ flex: 1, minHeight: 34, maxHeight: 120, paddingHorizontal: 8, paddingVertical: 7, fontSize: F.sm, color: tokens.foreground }, INPUT]}
            />
            <Pressable testID="slack-agent-send" accessibilityRole="button" accessibilityLabel={`Send to ${chosen.title}`} onPress={submit} disabled={busy}
              style={{ height: 30, paddingHorizontal: 10, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: tint, opacity: busy ? 0.5 : 1 }}>
              <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{busy ? "Sending…" : "Send"}</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1.5, borderColor: tint }}>
            <Icon name="Search" size={13} color={tokens.foregroundMuted} />
            <TextInput
              testID="slack-agent-search"
              value={query}
              onChangeText={setQuery}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Send to which agent? Search title or project"
              placeholderTextColor={tokens.foregroundMuted}
              onSubmitEditing={() => { if (targets[0]) setChosenId(targets[0].id); }}
              style={[{ flex: 1, height: 32, fontSize: F.sm, color: tokens.foreground }, INPUT]}
            />
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={props.onCancel} hitSlop={6}>
              <Icon name="X" size={13} color={tokens.foregroundMuted} />
            </Pressable>
          </View>
          {targets.length === 0 ? (
            <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted, paddingHorizontal: 4 }}>{query.trim() ? "No agent matches." : "No active agents."}</Text>
          ) : targets.map((card) => (
            <Pressable key={card.id} testID={`slack-agent-option-${card.id}`} accessibilityRole="button" accessibilityLabel={`Send to ${card.title}`} onPress={() => setChosenId(card.id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 6, paddingVertical: 5, borderRadius: 6 }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: laneColor(card.lane, tokens) }} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{card.title}</Text>
                <Text numberOfLines={1} style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>
                  {[card.location.projectName, lastActive(card) ? formatRelative(now - lastActive(card), "en") : null].filter(Boolean).join(" · ")}
                </Text>
              </View>
            </Pressable>
          ))}
        </>
      )}
      {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
    </View>
  );
}
