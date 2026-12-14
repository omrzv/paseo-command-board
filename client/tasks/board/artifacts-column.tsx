import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, View, type TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { selectionColorProps } from "../../components/text-selection";
import { openLink } from "../../components/open-link";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import { formatRelative } from "../cards/format";
import { type ArtifactKind, type ArtifactStatus, type ArtifactView, artifactsHideRpc, artifactsScanRpc, artifactsSearchRpc } from "../../../shared/artifacts-rpc";

const COLLAPSED_WIDTH = 40;
const INPUT = { outlineStyle: "none" } as unknown as TextStyle;
const SEARCH_DELAY_MS = 250;
const REFRESH_MS = 60_000;

/** The filter chips: the kinds people send most, in plain words. */
export const KIND_CHIPS: Array<{ kind: ArtifactKind | null; label: string }> = [
  { kind: null, label: "All" }, { kind: "doc", label: "Docs" }, { kind: "deck", label: "Decks" }, { kind: "sheet", label: "Sheets" },
  { kind: "pdf", label: "PDFs" }, { kind: "claude", label: "Claude" }, { kind: "image", label: "Images" }, { kind: "code", label: "Code" },
  { kind: "design", label: "Designs" }, { kind: "link", label: "Links" },
];

export const KIND_ICON: Record<ArtifactKind, string> = {
  doc: "FileText", deck: "Presentation", sheet: "Sheet", pdf: "FileType", image: "Image", design: "PenTool", code: "Code",
  claude: "Sparkles", video: "Video", file: "File", link: "Link",
};

/** "Indexing 34 more · history back to 2026-06-14", or why it cannot. */
export function bankLine(status: ArtifactStatus | null): string {
  if (!status) return "";
  if (!status.connected && status.total === 0) return "Connect Slack (Slack panel) to fill the bank.";
  const parts = [`${status.total} artifacts`];
  if (status.pending) parts.push(`reading ${status.pending} more`);
  if (status.backfilledTo) parts.push(status.backfillDone ? `history back to ${status.backfilledTo}` : `history scan at ${status.backfilledTo}…`);
  if (status.error) parts.push(`last scan failed: ${status.error}`);
  return parts.join(" · ");
}

/**
 * The artifact bank beside the lanes, folded by default: every file and link
 * people sent you on Slack (and ones agents added), with what is inside.
 * Search by words (title, what is inside, who, where, tags), filter by kind,
 * open the artifact or the message it came in.
 */
export function ArtifactsColumn(props: { /** This fork: folded state from the board, which stacks folded panels in one rail. */ collapsed?: boolean; onCollapsedChange?(collapsed: boolean): void; theme: PluginTheme; width: number; visible: boolean; fill?: boolean }) {
  const tokens = taskTokens(props.theme);
  const searchNow = useRpc(artifactsSearchRpc);
  const scanNow = useRpc(artifactsScanRpc);
  const hideNow = useRpc(artifactsHideRpc);
  const rpc = useRef({ searchNow, scanNow, hideNow });
  rpc.current = { searchNow, scanNow, hideNow };

  const [ownCollapsed, setOwnCollapsed] = useState(true);
  const collapsed = props.collapsed ?? ownCollapsed;
  const setCollapsed = props.onCollapsedChange ?? setOwnCollapsed;
  const docked = props.collapsed !== undefined;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ArtifactKind | null>(null);
  const [items, setItems] = useState<ArtifactView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<ArtifactStatus | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const shown = !collapsed || props.fill === true;

  const run = useCallback((words: string, only: ArtifactKind | null) => {
    void rpc.current.searchNow({ query: words, kind: only, limit: 80 }).then((result) => {
      if (!Array.isArray(result?.items)) return;
      setItems(result.items);
      setTotal(result.total);
      setStatus(result.status);
    }, () => setItems((current) => current ?? []));
  }, []);

  // Search as you type (a short pause first), on a kind change, and every minute while shown.
  useEffect(() => {
    if (!props.visible) return;
    const timer = setTimeout(() => run(query, kind), query ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [run, query, kind, props.visible, shown]);
  useEffect(() => {
    if (!props.visible || !shown) return;
    const timer = setInterval(() => run(query, kind), REFRESH_MS);
    return () => clearInterval(timer);
  }, [run, query, kind, props.visible, shown]);

  if (items === null) return null;

  if (!shown) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="Show the artifact bank" onPress={() => setCollapsed(false)} testID="artifacts-column-collapsed"
        style={docked ? { width: COLLAPSED_WIDTH, alignItems: "center", paddingVertical: 6, gap: 4 } : { width: COLLAPSED_WIDTH, alignItems: "center", paddingTop: 12, gap: 8, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
        <Icon name="Library" size={18} color={tokens.foregroundMuted} />
      </Pressable>
    );
  }

  return (
    <View testID="artifacts-column" style={props.fill ? { flex: 1, minHeight: 0, paddingLeft: 12, paddingTop: 4 } : { width: props.width, paddingLeft: 12, paddingTop: 4, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
      <View style={{ height: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 8 }}>
        <Icon name="Library" size={16} color={tokens.foregroundMuted} />
        <Text style={{ fontSize: F.base, fontWeight: "600", color: tokens.foreground }}>Artifacts</Text>
        <Text style={{ fontSize: F.base, color: tokens.foregroundMuted }}>{query || kind ? total : status?.total ?? total}</Text>
        <View style={{ flex: 1 }} />
        <SmallButton icon="RefreshCw" label="Scan Slack now" tokens={tokens} onPress={() => { void rpc.current.scanNow({}).then((result) => setStatus(result.status), () => undefined); }} />
        {props.fill ? null : <SmallButton icon="PanelLeftClose" label="Collapse" tokens={tokens} onPress={() => setCollapsed(true)} />}
      </View>
      <TextInput value={query} onChangeText={setQuery} placeholder="Find: a topic, a person, a client, a file…" placeholderTextColor={tokens.foregroundMuted} testID="artifacts-search"
        style={[{ marginRight: 8, marginBottom: 6, height: 30, paddingHorizontal: 8, borderRadius: 7, fontSize: F.sm, color: tokens.foreground, backgroundColor: withAlpha(tokens.foreground, 0.05) }, INPUT]} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingRight: 8, marginBottom: 6 }}>
        {KIND_CHIPS.map((chip) => {
          const on = kind === chip.kind;
          return (
            <Pressable key={chip.label} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setKind(chip.kind)}
              style={{ height: 22, paddingHorizontal: 7, borderRadius: 11, justifyContent: "center", borderWidth: 1, borderColor: on ? tokens.accent : tokens.card.border, backgroundColor: on ? withAlpha(tokens.accent, 0.14) : "transparent" }}>
              <Text style={{ fontSize: F.sm - 1, color: on ? tokens.accentText : tokens.foregroundMuted }}>{chip.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text testID="artifacts-status" style={{ fontSize: F.sm - 1, color: status?.error ? tokens.danger : tokens.foregroundMuted, paddingRight: 8, paddingBottom: 6 }}>{bankLine(status)}</Text>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ gap: 5, paddingRight: 8, paddingBottom: 16 }}>
        {items.length === 0 ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted, paddingVertical: 8 }}>{query || kind ? "Nothing matches." : "Nothing banked yet. The first scan runs a minute after the daemon starts."}</Text> : null}
        {items.map((item) => (
          <ArtifactRow key={item.id} item={item} tokens={tokens} open={open === item.id} onToggle={() => setOpen((current) => (current === item.id ? null : item.id))}
            onHide={() => { void rpc.current.hideNow({ id: item.id }).then(() => setItems((current) => (current ?? []).filter((entry) => entry.id !== item.id)), () => undefined); }} />
        ))}
      </ScrollView>
    </View>
  );
}

function ArtifactRow(props: { item: ArtifactView; tokens: TaskTokens; open: boolean; onToggle(): void; onHide(): void }) {
  const { item, tokens } = props;
  const when = formatRelative(Date.now() - item.sharedAt, "en");
  const byline = [item.from, item.where, when, item.shares > 1 ? `shared ${item.shares}×` : null].filter(Boolean).join(" · ");
  return (
    <View testID={`artifact-${item.id}`} style={{ borderRadius: 9, borderWidth: 1, borderColor: props.open ? withAlpha(tokens.accent, 0.6) : tokens.card.border, backgroundColor: tokens.card.background, paddingHorizontal: 8, paddingVertical: 6, gap: 5 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={props.open ? `Close ${item.title}` : `Open ${item.title}`} onPress={props.onToggle} style={{ flexDirection: "row", gap: 7 }}>
        <View style={{ paddingTop: 2 }}><Icon name={KIND_ICON[item.kind]} size={14} color={tokens.foregroundMuted} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={props.open ? undefined : 1} style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{item.title}</Text>
          <Text numberOfLines={1} style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>{byline}</Text>
          {item.summary ? <Text numberOfLines={props.open ? undefined : 2} style={{ fontSize: F.sm - 1, color: tokens.foreground }}>{item.summary}</Text>
            : item.status === "new" ? <Text style={{ fontSize: F.sm - 1, fontStyle: "italic", color: tokens.foregroundMuted }}>Reading it…</Text> : null}
        </View>
      </Pressable>
      {props.open ? (
        <View style={{ gap: 6 }}>
          {item.tags.length ? <Text style={{ fontSize: F.sm - 1, color: tokens.accentText }}>{item.tags.map((tag) => `#${tag}`).join("  ")}</Text> : null}
          {item.context ? <Text selectable {...selectionColorProps()} numberOfLines={4} style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted, fontStyle: "italic" }}>“{item.context}”</Text> : null}
          {!item.read && item.summary ? <Text style={{ fontSize: F.sm - 2, color: tokens.foregroundMuted }}>From its title and message: the content was out of reach.</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <RowButton icon="ExternalLink" label="Open" tokens={tokens} onPress={() => openLink(item.url)} />
            {item.permalink ? <RowButton icon="MessageSquare" label="Message" tokens={tokens} onPress={() => openLink(item.permalink!)} /> : null}
            <View style={{ flex: 1 }} />
            <RowButton icon="EyeOff" label="Hide" tokens={tokens} onPress={props.onHide} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function RowButton(props: { icon: string; label: string; tokens: TaskTokens; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress}
      style={{ height: 26, paddingHorizontal: 8, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderColor: props.tokens.card.border }}>
      <Icon name={props.icon} size={12} color={props.tokens.foregroundMuted} />
      <Text style={{ fontSize: F.sm, color: props.tokens.foreground }}>{props.label}</Text>
    </Pressable>
  );
}

function SmallButton(props: { icon: string; label: string; tokens: TaskTokens; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} hitSlop={4}
      style={{ width: 26, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={13} color={props.tokens.foregroundMuted} />
    </Pressable>
  );
}
