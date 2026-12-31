import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { Pressable, TextInput, View, type TextStyle } from "react-native";
import { GrowingInput } from "../../components/growing-input";
import { DictateInline } from "../cards/dictate-button";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import type { TaskTokens } from "../cards/tokens";
import { formatRelative } from "../cards/format";
import type { TaskCard } from "../model";
import { slackFilesRpc, type SlackItem } from "../../../shared/slack-rpc";
import { slackFilesText } from "../../../shared/slack-files-text";
export { slackFilesText };
import { useAgentSend } from "../actions/pending-answers";
import { slackEmoji } from "../../../shared/slack-emoji";
import { agentNameOf, agentProjectOf, useAgentNames, useOverseerId, useProjectMap, useSpawned } from "../data/checkbacks";
import { lookColors } from "../look-colors";
import { boardHides } from "./hidden-cards";
import { projectInk } from "../project-colors";
import { shortState } from "../short-state";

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
  const quoted = slackEmoji(item.text).split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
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
    const haystack = [agentNameOf(card.id), agentProjectOf(card.id)?.name, card.title, card.insight?.agentTitle, card.location.projectName, card.location.workspaceTitle, card.location.branch]
      .filter(Boolean).join(" ").toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  return [...cards]
    .filter((card) => card.lane !== "archived" && matches(card))
    .sort((left, right) => lastActive(right) - lastActive(left))
    .slice(0, limit);
}

const INPUT = { outlineStyle: "none" } as unknown as TextStyle;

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
  const spawned = useSpawned();
  const assistantId = useOverseerId();
  // Only the person's own agents: one another agent started reports to that agent.
  const targets = useMemo(() => forwardTargets([...props.agents.values()].filter((card) => !card.subagent && !boardHides(card, { projectOf: new Map(), spawned, hiddenProjects: [], showSpawned: false, searching: false, noProject: "", assistantId })), query), [props.agents, query, spawned, assistantId]);
  const chosen = chosenId ? props.agents.get(chosenId) ?? null : null;
  const names = useAgentNames();
  const projectOf = useProjectMap();
  const chosenProject = chosen ? projectOf.get(chosen.id) : undefined;
  const now = Date.now();
  // The message's attached files (asked of Slack when the picker opens), sent along unless unticked.
  const filesNow = useRpc(slackFilesRpc);
  const filesRef = useRef(filesNow);
  filesRef.current = filesNow;
  const [files, setFiles] = useState<string[]>(() => (props.item.files ?? []).map((file) => file.name));
  const [withFiles, setWithFiles] = useState(true);
  useEffect(() => {
    if (typeof filesRef.current !== "function") return;
    void Promise.resolve(filesRef.current({ id: props.item.id })).then((result) => { if (result?.files) setFiles(result.files.map((file) => file.name)); }, () => {});
  }, [props.item.id]);

  const submit = () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    const fetchFiles = files.length && withFiles && typeof filesRef.current === "function"
      ? Promise.resolve(filesRef.current({ id: props.item.id, download: true })).then((result) => slackFilesText(result.files, result.error), (caught: unknown) => slackFilesText(files.map((name) => ({ name, type: "", size: 0, path: null })), caught instanceof Error ? caught.message : String(caught)))
      : Promise.resolve("");
    void fetchFiles.then((attached) => props.send(chosen.id, [slackForwardText(props.item, note), attached].filter(Boolean).join("\n\n"))).then(
      () => props.onSent(chosen),
      (caught: unknown) => { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(false); },
    );
  };

  return (
    <View testID="slack-agent-picker" style={{ marginTop: 6, gap: 6 }}>
      {chosen ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 30, borderRadius: 8, backgroundColor: withAlpha(chosenProject?.color ?? tint, 0.16), borderLeftWidth: chosenProject ? 4 : 0, borderLeftColor: chosenProject?.color }}>
            <Icon name="Bot" size={13} color={chosenProject ? projectInk(chosenProject.color, tokens.isDark) : tint} />
            {chosenProject ? <Text numberOfLines={1} style={{ fontSize: F.sm, fontWeight: "700", color: projectInk(chosenProject.color, tokens.isDark) }}>{chosenProject.name}</Text> : null}
            <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{names.get(chosen.id) ?? chosen.title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Choose another agent" onPress={() => { setChosenId(null); setError(null); }} disabled={busy} hitSlop={6}>
              <Icon name="X" size={13} color={tokens.foregroundMuted} />
            </Pressable>
          </View>
          {files.length ? (
            <Pressable testID="slack-agent-files" accessibilityRole="checkbox" accessibilityState={{ checked: withFiles }} onPress={() => setWithFiles((was) => !was)} disabled={busy}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
              <Icon name={withFiles ? "SquareCheck" : "Square"} size={14} color={withFiles ? tint : tokens.foregroundMuted} />
              <Icon name="Paperclip" size={12} color={tokens.foregroundMuted} />
              <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>{`Send ${files.length === 1 ? files[0] : `${files.length} files`} too`}</Text>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, padding: 4, borderRadius: 8, borderWidth: 1.5, borderColor: tint }}>
            <GrowingInput
              testID="slack-agent-note"
              value={note}
              onChangeText={setNote}
              autoFocus
              editable={!busy}
              placeholder="Add context (optional)…"
              placeholderTextColor={tokens.foregroundMuted}
              onSubmit={submit}
              style={[{ flex: 1, minHeight: 34, maxHeight: 120, paddingHorizontal: 8, paddingVertical: 7, fontSize: F.sm, color: tokens.foreground }, INPUT]}
            />
            <Pressable testID="slack-agent-send" accessibilityRole="button" accessibilityLabel={`Send to ${chosen.title}`} onPress={submit} disabled={busy}
              style={{ height: 30, paddingHorizontal: 10, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: tint, opacity: busy ? 0.5 : 1 }}>
              <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{busy ? "Sending…" : "Send"}</Text>
            </Pressable>
            <DictateInline value={note} onChange={setNote} tokens={tokens} zh={false} height={30} disabled={busy} />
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
              placeholder="Send to which agent?"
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
          ) : targets.map((card) => {
            const project = projectOf.get(card.id);
            const name = names.get(card.id) ?? card.title;
            return (
              <Pressable key={card.id} testID={`slack-agent-option-${card.id}`} accessibilityRole="button" accessibilityLabel={`Send to ${name}`} onPress={() => setChosenId(card.id)}
                style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 6, paddingVertical: 5, borderRadius: 6, backgroundColor: project ? withAlpha(project.color, tokens.isDark ? 0.14 : 0.16) : "transparent", borderLeftWidth: project ? 4 : 0, borderLeftColor: project?.color }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{name}</Text>
                  <Text numberOfLines={1} style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>
                    {[shortState(card), lastActive(card) ? formatRelative(now - lastActive(card), "en") : null].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                {project ? (
                  <View style={{ flexShrink: 0, maxWidth: "45%", borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, backgroundColor: lookColors(project.color, tokens.isDark).solid }}>
                    <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>{project.name}</Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </>
      )}
      {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
    </View>
  );
}
