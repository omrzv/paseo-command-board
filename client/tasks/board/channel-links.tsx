import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, TextInput, View, type TextStyle } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import type { TaskTokens } from "../cards/tokens";
import { formatRelative } from "../cards/format";
import { forwardTargets, useSlackForward } from "./slack-forward";
import { refreshCheckbacks } from "../data/checkbacks";
import { type ChannelLink, type ChannelLinkTarget, type SlackChannel, channelLinksAddRpc, channelLinksChangeRpc, channelLinksListRpc, slackChannelsRpc } from "../../../shared/channel-links-rpc";
import { specialistsListRpc, type Specialist } from "../../../shared/standing-rpc";

const INPUT = { outlineStyle: "none" } as unknown as TextStyle;

/** "forwarded 12 · last 5 min ago · 2 waiting for the agent", or the link's problem. */
export function linkLine(link: ChannelLink, now: number): string {
  if (link.error) return link.error;
  if (!link.enabled) return "paused";
  const parts = [link.forwarded ? `forwarded ${link.forwarded}` : "nothing new yet"];
  if (link.lastForwardedAt) parts.push(`last ${formatRelative(now - link.lastForwardedAt, "en")} ago`);
  if (link.pending) parts.push(`${link.pending} waiting for the agent`);
  return parts.join(" · ");
}

/**
 * The Slack column's "Channels → agents": each link, Pause/Resume and Remove,
 * and "Link a channel": pick a channel you are in, an agent (or a specialist),
 * say what it should do with the messages. New messages then go to that agent
 * on their own; its replies are drafts you send.
 */
export function ChannelLinksSection(props: { tokens: TaskTokens; tint: string }) {
  const { tokens, tint } = props;
  const listNow = useRpc(channelLinksListRpc);
  const changeNow = useRpc(channelLinksChangeRpc);
  const rpc = useRef({ listNow, changeNow });
  rpc.current = { listNow, changeNow };
  const [links, setLinks] = useState<ChannelLink[]>([]);
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(() => {
    void rpc.current.listNow({}).then((result) => { if (Array.isArray(result?.links)) setLinks(result.links); }, () => undefined);
    void refreshCheckbacks();
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const now = Date.now();
  return (
    <View testID="channel-links" style={{ gap: 6, padding: 8, borderRadius: 9, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: tokens.card.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="Hash" size={13} color={tint} />
        <Text style={{ flex: 1, fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>Channels → agents</Text>
        {adding ? null : (
          <Pressable accessibilityRole="button" testID="channel-link-add" onPress={() => setAdding(true)} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="Plus" size={12} color={tint} />
            <Text style={{ fontSize: F.sm, color: tint }}>Link a channel</Text>
          </Pressable>
        )}
      </View>
      {links.length === 0 && !adding ? <Text style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>Link a channel to an agent and its new messages go to that agent on their own. Its replies wait for your Send.</Text> : null}
      {links.map((link) => (
        <View key={link.id} testID={`channel-link-${link.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: link.error ? tokens.danger : link.enabled ? tokens.success : tokens.foregroundMuted }} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontSize: F.sm, color: tokens.foreground }}>
              <Text style={{ fontWeight: "600" }}>#{link.channelName}</Text> → {link.target.title}{link.target.kind === "specialist" ? " (specialist)" : ""}
            </Text>
            <Text numberOfLines={2} style={{ fontSize: F.sm - 1, color: link.error ? tokens.danger : tokens.foregroundMuted }}>{linkLine(link, now)}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={link.enabled ? "Pause" : "Resume"} hitSlop={4} onPress={() => { void rpc.current.changeNow({ id: link.id, action: link.enabled ? "pause" : "resume" }).then(refresh); }}>
            <Icon name={link.enabled ? "Pause" : "Play"} size={13} color={tokens.foregroundMuted} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Remove the link" hitSlop={4} onPress={() => { void rpc.current.changeNow({ id: link.id, action: "remove" }).then(refresh); }}>
            <Icon name="X" size={13} color={tokens.foregroundMuted} />
          </Pressable>
        </View>
      ))}
      {adding ? <LinkForm tokens={tokens} tint={tint} onDone={() => { setAdding(false); refresh(); }} /> : null}
    </View>
  );
}

function LinkForm(props: { tokens: TaskTokens; tint: string; onDone(): void }) {
  const { tokens, tint } = props;
  const channelsNow = useRpc(slackChannelsRpc);
  const specialistsNow = useRpc(specialistsListRpc);
  const addNow = useRpc(channelLinksAddRpc);
  const forward = useSlackForward();
  const [query, setQuery] = useState("");
  const [channels, setChannels] = useState<SlackChannel[]>([]);
  const [channel, setChannel] = useState<SlackChannel | null>(null);
  const [agentQuery, setAgentQuery] = useState("");
  const [specialists, setSpecialists] = useState<Specialist[]>([]);
  const [target, setTarget] = useState<ChannelLinkTarget | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (channel) return;
    const timer = setTimeout(() => {
      void channelsNow({ query }).then((result) => { setChannels(result.channels); setError(result.error); }, () => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [channelsNow, query, channel]);
  useEffect(() => { void specialistsNow({}).then((result) => setSpecialists(result.specialists ?? []), () => undefined); }, [specialistsNow]);
  const agents = useMemo(() => (forward ? forwardTargets(forward.agents.values(), agentQuery, 6) : []), [forward, agentQuery]);
  const words = agentQuery.toLowerCase().trim();
  const shownSpecialists = specialists.filter((specialist) => !words || specialist.name.toLowerCase().includes(words)).slice(0, 4);

  const field = [{ height: 30, paddingHorizontal: 8, borderRadius: 7, fontSize: F.sm, color: tokens.foreground, backgroundColor: withAlpha(tokens.foreground, 0.05) }, INPUT];
  const option = (key: string, label: string, sub: string | null, onPress: () => void) => (
    <Pressable key={key} accessibilityRole="button" onPress={onPress} style={{ paddingHorizontal: 6, paddingVertical: 4, borderRadius: 6 }}>
      <Text numberOfLines={1} style={{ fontSize: F.sm, color: tokens.foreground }}>{label}</Text>
      {sub ? <Text numberOfLines={1} style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>{sub}</Text> : null}
    </Pressable>
  );
  const chosen = (label: string, onClear: () => void) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 28, borderRadius: 7, backgroundColor: withAlpha(tint, 0.12) }}>
      <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Change" onPress={onClear} hitSlop={6}><Icon name="X" size={12} color={tokens.foregroundMuted} /></Pressable>
    </View>
  );

  return (
    <View testID="channel-link-form" style={{ gap: 5 }}>
      {channel ? chosen(`#${channel.name}`, () => setChannel(null)) : (
        <>
          <TextInput testID="channel-link-channel" autoFocus value={query} onChangeText={setQuery} placeholder="Which channel? (ones you're in)" placeholderTextColor={tokens.foregroundMuted} autoCapitalize="none" style={field} />
          {channels.map((entry) => option(entry.id, `#${entry.name}${entry.private ? " 🔒" : ""}`, null, () => setChannel(entry)))}
        </>
      )}
      {channel ? (target ? chosen(`→ ${target.title}${target.kind === "specialist" ? " (specialist)" : ""}`, () => setTarget(null)) : (
        <>
          <TextInput testID="channel-link-agent" autoFocus value={agentQuery} onChangeText={setAgentQuery} placeholder="To which agent or specialist?" placeholderTextColor={tokens.foregroundMuted} style={field} />
          {shownSpecialists.map((specialist) => option(`s-${specialist.slug}`, `${specialist.name} (specialist)`, specialist.description || null, () => setTarget({ kind: "specialist", slug: specialist.slug, title: specialist.name })))}
          {agents.map((card) => option(card.id, card.title, card.location.projectName ?? null, () => setTarget({ kind: "agent", agentId: card.id, title: card.title })))}
          {!forward ? <Text style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>Open the board to pick an agent.</Text> : null}
        </>
      )) : null}
      {channel && target ? (
        <>
          <TextInput testID="channel-link-note" value={note} onChangeText={setNote} multiline placeholder="What should it do with these messages? (e.g. triage each alert, draft a reply when it's ours)" placeholderTextColor={tokens.foregroundMuted}
            style={[{ minHeight: 56, padding: 8, borderRadius: 7, fontSize: F.sm, color: tokens.foreground, backgroundColor: withAlpha(tokens.foreground, 0.05), textAlignVertical: "top" }, INPUT]} />
          <Text style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>From now on, people's new messages and thread replies in #{channel.name} go to it. Its replies are drafts you send.</Text>
        </>
      ) : null}
      {error ? <Text style={{ fontSize: F.sm - 1, color: tokens.danger }}>{error}</Text> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Pressable accessibilityRole="button" onPress={props.onDone}><Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>Cancel</Text></Pressable>
        <Pressable accessibilityRole="button" testID="channel-link-save" disabled={!channel || !target}
          onPress={() => {
            if (!channel || !target) return;
            void addNow({ channelId: channel.id, channelName: channel.name, target, note, threads: true }).then((result) => (result.ok ? props.onDone() : setError(result.error)), (caught: unknown) => setError(String(caught)));
          }}
          style={{ paddingHorizontal: 10, height: 26, borderRadius: 6, justifyContent: "center", backgroundColor: tint, opacity: channel && target ? 1 : 0.4 }}>
          <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>Link</Text>
        </Pressable>
      </View>
    </View>
  );
}
