import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, TextInput, View, type TextStyle } from "react-native";
import { GrowingInput } from "../../components/growing-input";
import { DictateInline } from "../cards/dictate-button";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { mix, withAlpha } from "../../components/theme-tokens";
import { openLink } from "../../components/open-link";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { customEmojiParts, slackEmoji } from "../../../shared/slack-emoji";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import { formatRelative } from "../cards/format";
import {
  type SlackItem,
  type SlackStatus,
  slackConnectRpc,
  slackInboxRpc,
  slackScanRpc,
  slackEmojiRpc,
  slackFilesRpc,
  slackReplyRpc,
  slackSetStateRpc,
} from "../../../shared/slack-rpc";
import { LinkedText } from "../cards/linked-text";
import { todosAddRpc } from "../../../shared/todos-rpc";
import { todosChanged } from "./todo-events";
import { SlackAgentPicker, slackFilesText, slackOrigin, useSlackForward } from "./slack-forward";
import { ChannelLinksSection } from "./channel-links";
import type { TaskCard } from "../model";
import { newLook } from "../look";
import { useHover } from "../../ui/use-hover";
import { COLUMN_COUNT, COLUMN_TITLE, Initials, LookButton, LookIconButton, personColor, useTeamColors } from "./look-people";

const POLL_MS = 30_000;
const COLLAPSED_WIDTH = 40;
const KIND_ICON: Record<SlackItem["kind"], string> = { review: "FileSearch", request: "ListTodo", question: "MessageCircleQuestion", message: "MessageSquare" };
const KIND_LABEL: Record<SlackItem["kind"], string> = { review: "Review", request: "To do", question: "Question", message: "Message" };
/** Slack's aubergine, the column's mark. */
const SLACK_COLOR = "#7c3085";

function linkLabel(url: string): string {
  if (url.includes("claude.ai")) return "Claude artifact";
  if (url.includes("/pull/")) return `PR #${url.match(/\/pull\/(\d+)/)?.[1] ?? ""}`;
  if (url.includes("docs.google.com")) return "Google Doc";
  if (url.includes("notion.so")) return "Notion";
  if (url.includes("figma.com")) return "Figma";
  if (url.includes("linear.app")) return "Linear";
  return "Link";
}

/**
 * The Slack inbox beside the lanes: messages that are tasks for the person,
 * newest first, with Open in Slack, Done and Dismiss. Without a connection it
 * offers the token form; collapsed, it is a strip with the open count.
 */
/** The phone's full-screen column. */
const FILL = { flex: 1, minHeight: 0, paddingLeft: 12, paddingRight: 4, paddingTop: 4 } as const;

export function SlackColumn(props: { theme: PluginTheme; width: number; visible: boolean; /** The phone: the whole screen, never collapsed or hidden. */ fill?: boolean; /** Hears how many items wait on you. */ onOpenCount?(count: number): void }) {
  const tokens = taskTokens(props.theme);
  // The RPC functions may be new on each render; refs keep the effects below from rerunning.
  const inboxNow = useRpc(slackInboxRpc);
  const setStateNow = useRpc(slackSetStateRpc);
  const scanNow = useRpc(slackScanRpc);
  // The workspace's own emoji, drawn as images in messages (needs the emoji:read scope; none without it).
  const emojiNow = useRpc(slackEmojiRpc);
  const [customEmoji, setCustomEmoji] = useState<Readonly<Record<string, string>> | undefined>(undefined);
  const emojiRef = useRef(emojiNow);
  emojiRef.current = emojiNow;
  useEffect(() => { void Promise.resolve().then(() => emojiRef.current({})).then((result) => setCustomEmoji(result?.emoji), () => {}); }, []);
  const addTodoNow = useRpc(todosAddRpc);
  const filesNow = useRpc(slackFilesRpc);
  const rpc = useRef({ inbox: inboxNow, setState: setStateNow, scan: scanNow, addTodo: addTodoNow, files: filesNow });
  rpc.current = { inbox: inboxNow, setState: setStateNow, scan: scanNow, addTodo: addTodoNow, files: filesNow };
  const [items, setItems] = useState<SlackItem[]>([]);
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [hidden, setHidden] = useState(false);
  const onOpenCount = props.onOpenCount;
  // The count is what asks something of the person; plain messages sit under the asks.
  const openCount = items.filter((item) => item.state === "open" && item.kind !== "message").length;
  useEffect(() => { onOpenCount?.(openCount); }, [openCount, onOpenCount]);
  const alive = useRef(true);

  const refresh = useCallback(() => {
    void rpc.current.inbox({}).then((result) => {
      if (!alive.current) return;
      // An older server, or one without Slack, answers something else: the column stays away.
      if (!result || !Array.isArray(result.items) || typeof result.status?.connected !== "boolean") return;
      setItems(result.items);
      setStatus(result.status);
    }).catch(() => {
      // An older server without Slack: the column stays away.
    });
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!props.visible) return () => { alive.current = false; };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => { alive.current = false; clearInterval(timer); };
  }, [refresh, props.visible]);

  // While a scan runs, look again soon.
  useEffect(() => {
    if (!status?.scanning) return;
    const timer = setTimeout(refresh, 4_000);
    return () => clearTimeout(timer);
  }, [status, refresh]);

  const change = useCallback((item: SlackItem, state: SlackItem["state"], sentTo?: string) => {
    setItems((current) => current.map((entry) => (entry.id === item.id ? { ...entry, state, ...(sentTo ? { sentTo } : {}) } : entry)));
    void rpc.current.setState({ id: item.id, state, ...(sentTo ? { sentTo } : {}) }).catch(refresh);
  }, [refresh]);

  /** This fork: the message went to one of the person's agents (the card's Agent button); it closes as Task's does, naming the agent. */
  const sentToAgent = useCallback((item: SlackItem, agent: TaskCard) => change(item, "done", agent.title.slice(0, 200)), [change]);

  /** The message becomes one of My tasks, keeping what it says, its links and where it came from; the Slack item closes. */
  const makeTask = useCallback((item: SlackItem) => {
    // Attached files are saved on this machine first, so an agent started from the task can read them.
    const attached = typeof rpc.current.files === "function"
      ? Promise.resolve(rpc.current.files({ id: item.id, download: true })).then((result) => slackFilesText(result.files, result.error), () => "")
      : Promise.resolve("");
    void attached.then((files) => rpc.current.addTodo({
      title: item.title,
      notes: [`${slackOrigin(item)}:\n${slackEmoji(item.text)}`, files].filter(Boolean).join("\n\n"),
      links: item.links,
      source: { kind: "slack", from: item.from, where: item.where, permalink: item.permalink, slackId: item.id, ...(item.threadTs ? { threadTs: item.threadTs } : {}), direct: item.direct === true },
    })).then(() => {
      todosChanged();
      change(item, "done");
    }, () => refresh());
  }, [change, refresh]);

  // This fork: the channel → agent links, shown from the header's # button.
  const [linksOpen, setLinksOpen] = useState(false);
  if (status === null || (hidden && !props.fill)) return null;
  const open = items.filter((item) => item.state === "open" && item.kind !== "message");
  const messages = items.filter((item) => item.state === "open" && item.kind === "message").sort((left, right) => right.at - left.at);
  const closed = items.filter((item) => item.state !== "open");

  if (collapsed && !props.fill) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="Show Slack inbox" onPress={() => setCollapsed(false)} testID="slack-column-collapsed"
        style={{ width: COLLAPSED_WIDTH, alignItems: "center", paddingTop: 12, gap: 8, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
        <Icon name="MessageSquareText" size={18} color={SLACK_COLOR} />
        {open.length > 0 ? <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.status.warning }}>{open.length}</Text> : null}
      </Pressable>
    );
  }

  const cardOf = (item: SlackItem) => <SlackCard key={item.id} item={item} tokens={tokens} touch={props.fill === true || Platform.OS !== "web"} onState={change} emoji={customEmoji} {...(item.state === "open" ? { onMakeTask: makeTask, onSentToAgent: sentToAgent } : null)} />;
  if (newLook()) {
    return (
      <View testID="slack-column" style={props.fill ? { flex: 1, minHeight: 0, paddingHorizontal: 6 } : { width: props.width, paddingHorizontal: 5, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
        <View style={{ height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 7 }}>
          <Text style={{ ...COLUMN_TITLE, color: tokens.foreground }}>Slack</Text>
          <Text style={{ ...COLUMN_COUNT, color: tokens.foregroundMuted }}>{status.connected ? open.length : ""}</Text>
          <View style={{ flex: 1 }} />
          {status.connected ? <LookIconButton icon="Hash" label={linksOpen ? "Hide channel links" : "Channels to agents"} tokens={tokens} active={linksOpen} onPress={() => setLinksOpen((open) => !open)} /> : null}
          {status.connected ? (
            <LookIconButton icon={status.scanning ? "Loader" : "RefreshCw"} label={status.scanning ? "Scanning Slack" : "Scan Slack now"} tokens={tokens} onPress={() => { void rpc.current.scan({}).then((result) => setStatus(result.status)); }} />
          ) : props.fill ? null : <LookIconButton icon="X" label="Hide until the board reopens" tokens={tokens} onPress={() => setHidden(true)} />}
          {props.fill ? null : <LookIconButton icon="PanelLeftClose" label="Collapse" tokens={tokens} onPress={() => setCollapsed(true)} />}
        </View>
        {!status.connected ? (
          <View style={{ paddingLeft: 7 }}><ConnectForm tokens={tokens} onConnected={(next) => { setStatus(next); refresh(); }} /></View>
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1 }} contentContainerStyle={{ gap: 5, paddingTop: 2, paddingBottom: 16 }}>
            {linksOpen ? <ChannelLinksSection tokens={tokens} tint={SLACK_COLOR} /> : null}
            {status.error ? <Text style={{ fontSize: F.sm, paddingHorizontal: 7, color: tokens.danger }}>{status.error}</Text> : null}
            {open.length === 0 && messages.length === 0 ? (
              <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted, padding: 7 }}>
                {status.lastScanAt ? `Nothing waiting on you. Scanned ${formatRelative(Date.now() - status.lastScanAt, "en")}.` : "Scanning your DMs and mentions\u2026"}
              </Text>
            ) : null}
            {open.map(cardOf)}
            {messages.length > 0 ? <Text testID="slack-messages-label" style={{ marginTop: open.length > 0 ? 8 : 0, paddingHorizontal: 7, fontSize: 12.5, fontWeight: "600", color: tokens.foregroundMuted }}>{`Messages ${messages.length}`}</Text> : null}
            {messages.map(cardOf)}
            {closed.length > 0 ? <Text style={{ marginTop: 8, paddingHorizontal: 7, fontSize: 12.5, fontWeight: "600", color: tokens.foregroundMuted }}>Closed today</Text> : null}
            {closed.map(cardOf)}
          </ScrollView>
        )}
      </View>
    );
  }

  return (
    <View testID="slack-column" style={props.fill ? FILL : { width: props.width, paddingLeft: 12, paddingTop: 4, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
      <View style={{ height: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 8 }}>
        <Icon name="MessageSquareText" size={16} color={SLACK_COLOR} />
        <Text style={{ fontSize: F.base, fontWeight: "600", color: tokens.foreground }}>Slack</Text>
        <Text style={{ fontSize: F.base, color: tokens.foregroundMuted }}>{status.connected ? open.length : ""}</Text>
        <View style={{ flex: 1 }} />
        {status.connected ? <HeaderButton icon="Hash" label={linksOpen ? "Hide channel links" : "Channels → agents"} tokens={tokens} onPress={() => setLinksOpen((open) => !open)} /> : null}
        {status.connected ? (
          <HeaderButton icon={status.scanning ? "Loader" : "RefreshCw"} label={status.scanning ? "Scanning Slack…" : "Scan Slack now"} tokens={tokens} onPress={() => { void rpc.current.scan({}).then((result) => setStatus(result.status)); }} />
        ) : props.fill ? null : (
          <HeaderButton icon="X" label="Hide until the board reopens" tokens={tokens} onPress={() => setHidden(true)} />
        )}
        {props.fill ? null : <HeaderButton icon="PanelLeftClose" label="Collapse" tokens={tokens} onPress={() => setCollapsed(true)} />}
      </View>
      {!status.connected ? (
        <ConnectForm tokens={tokens} onConnected={(next) => { setStatus(next); refresh(); }} />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1 }} contentContainerStyle={{ gap: 8, paddingRight: 8, paddingBottom: 16 }}>
          {linksOpen ? <ChannelLinksSection tokens={tokens} tint={SLACK_COLOR} /> : null}
          {status.error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{status.error}</Text> : null}
          {open.length === 0 && messages.length === 0 ? (
            <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted, paddingVertical: 12 }}>
              {status.lastScanAt ? `Nothing waiting on you. Scanned ${formatRelative(Date.now() - status.lastScanAt, "en")}.` : "Scanning your DMs and mentions…"}
            </Text>
          ) : null}
          {open.map((item) => <SlackCard key={item.id} item={item} tokens={tokens} onState={change} onMakeTask={makeTask} onSentToAgent={sentToAgent} emoji={customEmoji} />)}
          {messages.length > 0 ? <Text testID="slack-messages-label" style={{ marginTop: open.length > 0 ? 8 : 0, fontSize: F.sm, color: tokens.foregroundMuted }}>{`Messages · ${messages.length}`}</Text> : null}
          {messages.map((item) => <SlackCard key={item.id} item={item} tokens={tokens} onState={change} onMakeTask={makeTask} onSentToAgent={sentToAgent} emoji={customEmoji} />)}
          {closed.length > 0 ? <Text style={{ marginTop: 8, fontSize: F.sm, color: tokens.foregroundMuted }}>Closed today</Text> : null}
          {closed.map((item) => <SlackCard key={item.id} item={item} tokens={tokens} onState={change} emoji={customEmoji} />)}
        </ScrollView>
      )}
    </View>
  );
}

function HeaderButton(props: { icon: string; label: string; tokens: TaskTokens; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} hitSlop={4}
      style={{ width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={14} color={props.tokens.foregroundMuted} />
    </Pressable>
  );
}

/** "12m", "3h", "2d". */
function shortAge(at: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

function SlackCard(props: { /** No pointer to hover with: the buttons stay out. */ touch?: boolean; item: SlackItem; tokens: TaskTokens; onState(item: SlackItem, state: SlackItem["state"]): void; onMakeTask?(item: SlackItem): void; onSentToAgent?(item: SlackItem, agent: TaskCard): void; emoji?: Readonly<Record<string, string>> }) {
  const { item, tokens } = props;
  const closed = item.state !== "open";
  const [expanded, setExpanded] = useState(false);
  // This fork: the agent picker under the buttons, open after Agent.
  const forward = useSlackForward();
  const [picking, setPicking] = useState(false);
  useTeamColors();
  const look = newLook();
  const tint = item.kind === "review" ? tokens.accent : item.kind === "question" ? tokens.status.warning : item.kind === "message" ? tokens.foregroundMuted : look && tokens.isDark ? "#c07acb" : SLACK_COLOR;
  // A plain message has no task title: its own words are the card.
  const plain = item.kind === "message";
  const rootRef = useRef<View>(null);
  const { hovered } = useHover(rootRef);
  if (newLook()) {
    const raised = expanded || picking;
    const words = (text: string) => props.emoji ? customEmojiParts(slackEmoji(text), props.emoji).map((part) => part.text).join("") : slackEmoji(text);
    const button = props.touch ? 34 : 22;
    const icons = (
      <>
        {closed ? <LookIconButton size={button} icon="Undo2" label="Reopen" tokens={tokens} onPress={() => props.onState(item, "open")} /> : (
          <>
            <LookIconButton size={button} icon="Reply" label="Reply" tokens={tokens} onPress={() => setExpanded(true)} />
            {forward && props.onSentToAgent ? <LookIconButton size={button} icon="Bot" label="Send to an agent" tokens={tokens} active={picking} onPress={() => setPicking((was) => !was)} /> : null}
            {props.onMakeTask ? <LookIconButton size={button} icon="ListPlus" label="Make it a task" tokens={tokens} onPress={() => props.onMakeTask?.(item)} /> : null}
          </>
        )}
        <LookIconButton size={button} icon="ExternalLink" label="Open in Slack" tokens={tokens} onPress={() => openLink(item.permalink)} />
        {closed ? null : (
          <>
            {plain ? null : <LookIconButton size={button} icon="X" label="Not a task" tokens={tokens} onPress={() => props.onState(item, "dismissed")} />}
            <LookIconButton size={button} icon="Check" label="Done" tokens={tokens} color={tokens.success} onPress={() => props.onState(item, "done")} />
          </>
        )}
      </>
    );
    return (
      <View ref={rootRef} testID={`slack-card-${item.id}`}
        style={{ borderRadius: 9, paddingVertical: props.touch ? 9 : 7, paddingRight: 8, paddingLeft: 11, gap: 5, overflow: "hidden", opacity: closed && !expanded ? 0.55 : 1, backgroundColor: mix(raised && tokens.isDark ? tokens.surface2 : tokens.card.background, tint, (plain ? 0.05 : tokens.isDark ? 0.2 : 0.1) + (hovered && !raised ? 0.04 : 0)), ...(raised && !tokens.isDark ? { boxShadow: "0 0 0 1px rgba(18,22,32,.07), 0 1px 3px rgba(18,22,32,.07)" } : null) }}>
        <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, backgroundColor: tint }} />
        <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "Collapse message" : "Show the whole message"} onPress={() => setExpanded((was) => !was)} style={{ flexDirection: "row", gap: 8 }}>
          <Initials name={item.from} tokens={tokens} size={props.touch ? 26 : 21} color={personColor(item.from, tokens.isDark)} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "60%", fontSize: 13.5, fontWeight: "600", color: tokens.foreground }}>{item.from}</Text>
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: tokens.foregroundMuted }}>{item.direct ? "Direct message" : item.where}</Text>
              <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{shortAge(item.at)}</Text>
            </View>
            <View testID="slack-kind" style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, marginVertical: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, backgroundColor: mix(tint, "#000000", tokens.isDark ? 0.35 : 0.06) }}>
              <Icon name={KIND_ICON[item.kind]} size={10} color="#ffffff" />
              <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>{KIND_LABEL[item.kind]}</Text>
            </View>
            {plain ? null : <Text numberOfLines={expanded ? undefined : 2} style={{ fontSize: 13.8, fontWeight: "600", color: tokens.foreground, textDecorationLine: closed ? "line-through" : "none" }}>{words(item.title)}</Text>}
            <LinkedText text={slackEmoji(item.text)} emoji={props.emoji} linkColor={tokens.accentText} numberOfLines={expanded ? undefined : plain ? 3 : 2} selectable={expanded && Platform.OS !== "android"}
              style={{ fontSize: 13.2, lineHeight: 18, color: plain || expanded ? tokens.foreground : tokens.foregroundMuted }} />
          </View>
        </Pressable>
        {item.files?.length || item.links.length || item.sentTo || item.replied ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, paddingLeft: props.touch ? 34 : 29 }}>
            {(item.files ?? []).map((file, index) => (
              <Pressable key={`${file.name}-${index}`} testID="slack-files" accessibilityRole="link" accessibilityLabel={`${file.name} in Slack`} onPress={() => openLink(item.permalink)}
                style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, height: props.touch ? 28 : 19, borderRadius: 5, backgroundColor: withAlpha(tokens.foreground, 0.07), maxWidth: "100%" }}>
                <Icon name="Paperclip" size={10} color={tokens.foregroundMuted} />
                <Text numberOfLines={1} style={{ fontSize: 12.5, color: tokens.foreground, flexShrink: 1 }}>{file.name}</Text>
              </Pressable>
            ))}
            {item.links.map((url) => (
              <Pressable key={url} accessibilityRole="link" accessibilityLabel={url} onPress={() => openLink(url)}
                style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, height: props.touch ? 28 : 19, borderRadius: 5, backgroundColor: withAlpha(tokens.foreground, 0.07) }}>
                <Icon name="Link" size={10} color={tokens.foregroundMuted} />
                <Text style={{ fontSize: 12.5, color: tokens.foreground }}>{linkLabel(url)}</Text>
              </Pressable>
            ))}
            {item.sentTo ? <Text testID="slack-sent-to" numberOfLines={1} style={{ flexShrink: 1, fontSize: 12.5, color: tokens.success }}>{`Sent to ${item.sentTo}`}</Text>
              : item.replied && !closed ? <Text style={{ fontSize: 12.5, color: tokens.success }}>You replied</Text> : null}
          </View>
        ) : null}
        {raised && !closed && !props.touch ? (
          <View testID="slack-actions" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            {expanded ? null : <LookButton label="Reply" primary tokens={tokens} onPress={() => setExpanded(true)} />}
            {forward && props.onSentToAgent ? <LookButton icon="Bot" label="Agent" tokens={tokens} onPress={() => setPicking((was) => !was)} /> : null}
            {props.onMakeTask ? <LookButton icon="ListPlus" label="Task" tokens={tokens} onPress={() => props.onMakeTask?.(item)} /> : null}
            <LookIconButton icon="ExternalLink" label="Open in Slack" tokens={tokens} onPress={() => openLink(item.permalink)} />
            {plain ? null : <LookIconButton icon="X" label="Not a task" tokens={tokens} onPress={() => props.onState(item, "dismissed")} />}
            <LookIconButton icon="Check" label="Done" tokens={tokens} color={tokens.success} onPress={() => props.onState(item, "done")} />
          </View>
        ) : props.touch ? <View testID="slack-actions" style={{ flexDirection: "row", justifyContent: "space-between", paddingLeft: 26 }}>{icons}</View>
          : hovered ? (
            // Over the corner, so the messages below do not jump as the pointer passes.
            <View testID="slack-hover-actions" style={{ position: "absolute", top: 3, right: 4, flexDirection: "row", padding: 1, borderRadius: 7, backgroundColor: tokens.isDark ? tokens.surface2 : "#ffffff", boxShadow: "0 0 0 1px rgba(18,22,32,.08), 0 2px 6px rgba(18,22,32,.12)" }}>{icons}</View>
          ) : null}
        {picking && forward && !closed ? (
          <SlackAgentPicker item={item} tokens={tokens} tint={SLACK_COLOR} agents={forward.agents} send={forward.send} onCancel={() => setPicking(false)}
            onSent={(agent) => { setPicking(false); props.onSentToAgent?.(item, agent); }} />
        ) : null}
        {expanded && item.state === "open" ? <SlackReply item={item} tokens={tokens} tint={SLACK_COLOR} onSent={() => props.onState({ ...item, replied: true }, "done")} /> : null}
      </View>
    );
  }
  return (
    // Only the message itself toggles the card: the links, buttons and reply box below take their own presses.
    <View testID={`slack-card-${item.id}`}
      style={{ borderRadius: 10, borderWidth: 1, borderColor: expanded ? tint : tokens.card.border, backgroundColor: tokens.card.background, padding: 10, paddingLeft: 13, gap: 5, opacity: closed && !expanded ? 0.55 : 1, overflow: "hidden" }}>
      <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, backgroundColor: tint }} />
      <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "Collapse message" : "Show the whole message"} onPress={() => setExpanded((was) => !was)} style={{ gap: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name={KIND_ICON[item.kind]} size={13} color={tint} />
        <Text style={{ fontSize: F.sm, fontWeight: "600", color: tint }}>{KIND_LABEL[item.kind]}</Text>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, color: tokens.foregroundMuted }}>{` · ${item.from} · ${item.where}`}</Text>
        <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{formatRelative(Date.now() - item.at, "en")}</Text>
      </View>
      {plain ? null : <Text numberOfLines={2} style={{ fontSize: F.base, fontWeight: "600", color: tokens.foreground, textDecorationLine: closed ? "line-through" : "none" }}>{props.emoji ? customEmojiParts(slackEmoji(item.title), props.emoji).map((part) => part.text).join("") : slackEmoji(item.title)}</Text>}
      <LinkedText text={slackEmoji(item.text)} emoji={props.emoji} linkColor={tokens.accentText} numberOfLines={expanded ? undefined : plain ? 4 : 3} selectable={expanded && Platform.OS !== "android"}
        style={{ fontSize: expanded || plain ? F.base : F.sm, lineHeight: expanded ? Math.round(F.base * 1.45) : undefined, color: expanded || plain ? tokens.foreground : tokens.foregroundMuted }} />
      </Pressable>
      {item.files?.length ? (
        <View testID="slack-files" style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {item.files.map((file, index) => (
            <Pressable key={`${file.name}-${index}`} accessibilityRole="link" accessibilityLabel={`${file.name} in Slack`} onPress={() => openLink(item.permalink)}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, height: 22, borderRadius: 11, backgroundColor: withAlpha(tint, 0.12), maxWidth: "100%" }}>
              <Icon name="Paperclip" size={11} color={tint} />
              <Text numberOfLines={1} style={{ fontSize: F.sm, color: tint, flexShrink: 1 }}>{file.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {item.links.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {item.links.map((url) => (
            <Pressable key={url} accessibilityRole="link" accessibilityLabel={url} onPress={() => openLink(url)}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, height: 22, borderRadius: 11, backgroundColor: withAlpha(tint, 0.12) }}>
              <Icon name="ExternalLink" size={11} color={tint} />
              <Text style={{ fontSize: F.sm, color: tint }}>{linkLabel(url)}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {/* Wraps on a narrow column, so Done never falls off the edge. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", columnGap: 6, rowGap: 5, marginTop: 2 }}>
        {item.sentTo ? (
          <Text testID="slack-sent-to" numberOfLines={1} style={{ flexShrink: 1, fontSize: F.sm, color: tokens.success }}>{`Sent to ${item.sentTo}`}</Text>
        ) : item.replied && !closed ? <Text style={{ fontSize: F.sm, color: tokens.success }}>You replied</Text> : null}
        <View style={{ flex: 1 }} />
        <CardButton icon="MessageSquare" label="Open in Slack" tokens={tokens} onPress={() => openLink(item.permalink)} />
        {closed ? (
          <CardButton icon="Undo2" label="Reopen" tokens={tokens} onPress={() => props.onState(item, "open")} />
        ) : (
          <>
            <CardButton icon="Reply" label="Reply" tokens={tokens} labelled onPress={() => setExpanded(true)} />
            {props.onMakeTask ? <CardButton icon="ListPlus" label="Task" tokens={tokens} labelled onPress={() => props.onMakeTask?.(item)} /> : null}
            {forward && props.onSentToAgent ? <CardButton icon="Bot" label="Agent" tokens={tokens} labelled onPress={() => setPicking((was) => !was)} /> : null}
            {plain ? null : <CardButton icon="X" label="Not a task" tokens={tokens} onPress={() => props.onState(item, "dismissed")} />}
            <CardButton icon="Check" label="Done" tokens={tokens} strong onPress={() => props.onState(item, "done")} />
          </>
        )}
      </View>
      {picking && forward && !closed ? (
        <SlackAgentPicker item={item} tokens={tokens} tint={tint} agents={forward.agents} send={forward.send} onCancel={() => setPicking(false)}
          onSent={(agent) => { setPicking(false); props.onSentToAgent?.(item, agent); }} />
      ) : null}
      {expanded && item.state === "open" ? <SlackReply item={item} tokens={tokens} tint={tint} onSent={() => props.onState({ ...item, replied: true }, "done")} /> : null}
    </View>
  );
}

/** A reply posted as the person: in the message's thread, or in its DM. */
/** The message a reply answers: an inbox item, or the source a task kept. */
export type SlackReplyTarget = { id: string; where: string; direct?: boolean; threadTs?: string };

/** Always in the thread; the box also sends it to the channel or as a DM, as Slack's does. */
export function SlackReply(props: { item: SlackReplyTarget; tokens: TaskTokens; tint: string; onSent(): void; /** Ask the server to use this thread when the message left the inbox. */ keepThread?: boolean }) {
  const { tokens } = props;
  const reply = useRpc(slackReplyRpc);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [broadcast, setBroadcast] = useState(false);
  const send = () => {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setError(null);
    void reply({ id: props.item.id, text: message, broadcast, ...(props.keepThread && props.item.threadTs ? { threadTs: props.item.threadTs } : {}) }).then((result) => {
      if (result.ok) {
        setText("");
        props.onSent();
      } else setError(result.error);
    }, (caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught))).finally(() => setBusy(false));
  };
  const where = "Reply in thread";
  // Slack's own wording for the broadcast box.
  const broadcastLabel = props.item.direct ? "Also send as direct message" : `Also send to ${props.item.where}`;
  return (
    <View style={{ marginTop: 6, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, padding: 4, borderRadius: 8, borderWidth: 1.5, borderColor: props.tint }}>
        <GrowingInput
          testID="slack-reply-input"
          value={text}
          onChangeText={setText}
          autoFocus
          editable={!busy}
          placeholder={`${where}…`}
          placeholderTextColor={tokens.foregroundMuted}
          onSubmit={send}
          style={{ flex: 1, paddingHorizontal: 8, paddingVertical: 7, fontSize: F.sm, color: tokens.foreground, outlineStyle: "none" } as unknown as TextStyle}
        />
        <Pressable accessibilityRole="button" accessibilityLabel="Send to Slack" onPress={send} disabled={busy || !text.trim()}
          style={{ height: 30, paddingHorizontal: 10, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: props.tint, opacity: busy || !text.trim() ? 0.5 : 1 }}>
          <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{busy ? "Sending…" : "Send"}</Text>
        </Pressable>
        <DictateInline value={text} onChange={setText} tokens={tokens} zh={false} height={30} disabled={busy} />
      </View>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: broadcast }} accessibilityLabel={broadcastLabel} onPress={() => setBroadcast((was) => !was)} testID="slack-reply-broadcast"
        style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
        <View style={{ width: 16, height: 16, borderRadius: 4, borderWidth: 1.5, borderColor: broadcast ? props.tint : tokens.foregroundMuted, backgroundColor: broadcast ? props.tint : "transparent", alignItems: "center", justifyContent: "center" }}>
          {broadcast ? <Icon name="Check" size={11} color="#ffffff" /> : null}
        </View>
        <Text style={{ fontSize: F.sm, color: tokens.foreground }}>{broadcastLabel}</Text>
      </Pressable>
      {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
    </View>
  );
}

function CardButton(props: { icon: string; label: string; tokens: TaskTokens; strong?: boolean; labelled?: boolean; onPress(): void }) {
  const { tokens } = props;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 26, paddingHorizontal: props.strong ? 9 : 7, borderRadius: 6, borderWidth: 1, borderColor: props.strong ? tokens.success : tokens.card.border }}>
      <Icon name={props.icon} size={13} color={props.strong ? tokens.success : tokens.foregroundMuted} />
      {props.strong ? <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.success }}>{props.label}</Text> : props.labelled ? <Text style={{ fontSize: F.sm, color: tokens.foreground }}>{props.label}</Text> : null}
    </Pressable>
  );
}

function ConnectForm(props: { tokens: TaskTokens; onConnected(status: SlackStatus): void }) {
  const { tokens } = props;
  const connect = useRpc(slackConnectRpc);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    void connect({ token: token.trim() }).then((result) => {
      if (result.ok) {
        setToken("");
        props.onConnected(result.status);
      } else setError(result.error);
    }, (caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught))).finally(() => setBusy(false));
  };
  return (
    <View testID="slack-connect" style={{ gap: 8, paddingRight: 8, paddingTop: 4 }}>
      <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>
        Paste your Slack User OAuth Token (xoxp-…) from your Slack app's OAuth &amp; Permissions page. It is stored only on this Paseo daemon.
      </Text>
      <TextInput
        testID="slack-token-input"
        value={token}
        onChangeText={setToken}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="xoxp-…"
        placeholderTextColor={tokens.foregroundMuted}
        onSubmitEditing={submit}
        style={{ height: 34, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.card.border, fontSize: F.sm, color: tokens.foreground, outlineStyle: "none" } as unknown as TextStyle}
      />
      {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Connect Slack" onPress={submit} disabled={busy || !token.trim()}
        style={{ height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: SLACK_COLOR, opacity: busy || !token.trim() ? 0.5 : 1 }}>
        <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{busy ? "Connecting…" : "Connect Slack"}</Text>
      </Pressable>
    </View>
  );
}
