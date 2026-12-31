import React, { useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import type { BoardProject } from "../../../shared/projects-rpc";
import { mix, withAlpha } from "../../components/theme-tokens";
import { useHover } from "../../ui/use-hover";
import { NO_PROJECT, setShowSpawned, soloProject, toggleProjectHidden, useBoardFilter } from "../board-filter";
import { setBoardView, useBoardView } from "../board-view";
import { setCardView, useCardView } from "../card-view";
import { tipProps } from "../cards/card-hints";
import { taskTokens } from "../cards/tokens";
import { useBoardProjects, useOverseerId, useProjectMap, useSpawned } from "../data/checkbacks";
import { lookColors } from "../look-colors";
import type { LaneId, LaneModel, TaskCard } from "../model";
import { isShortcutMac } from "../open-shortcut";
import { canSwitchTheme, switchTheme } from "../theme-switch";
import { TaskText as Text } from "../typography";
import { openCatchUp } from "./catch-up";
import { StartAgentDialog } from "./start-agent";
import { tagsThatFit } from "./tag-fit";
import { ProjectEditDialog } from "./project-strip";
import { boardHides } from "./hidden-cards";
import type { BoardController } from "./use-board";

/**
 * This fork's look: the board's one toolbar row. On the left what the person
 * does (Catch up, start an agent) and the tags, which are also the filter; on
 * the right the board's view and its panels.
 */

const HEIGHT = 26;
const FONT = 14;

/** Open cards (waiting, to review, running) by tag, before the tags themselves filter them. */
export function openByTag(lanes: Record<LaneId, Pick<LaneModel, "cards">>, tagOf: ReadonlyMap<string, BoardProject>, hides?: (card: TaskCard) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const lane of ["needs_input", "review", "running"] as const) {
    for (const card of lanes[lane].cards) {
      if (hides?.(card)) continue;
      const tag = tagOf.get(card.id) ?? (card.parent ? tagOf.get(card.parent.id) : undefined);
      const id = tag?.id ?? NO_PROJECT;
      out.set(id, (out.get(id) ?? 0) + 1);
    }
  }
  return out;
}

export function BarIcon(props: { icon: string; label: string; tip?: string; theme: PluginTheme; active?: boolean; badge?: number; onPress(): void; testID?: string; children?: ReactNode }) {
  const tokens = taskTokens(props.theme);
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} accessibilityState={{ selected: props.active === true }} onPress={props.onPress} testID={props.testID} {...hoverProps} {...tipProps(props.tip ?? props.label)}
      style={{ width: HEIGHT, height: HEIGHT, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: props.active ? withAlpha(tokens.foreground, 0.12) : hovered ? withAlpha(tokens.foreground, 0.07) : "transparent" }}>
      {props.children ?? <Icon name={props.icon} size={15} color={props.active || hovered ? tokens.foreground : tokens.foregroundMuted} />}
      {props.badge ? (
        <View pointerEvents="none" style={{ position: "absolute", top: -1, right: -1, minWidth: 13, height: 13, paddingHorizontal: 3, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: tokens.foreground }}>
          <Text style={{ fontSize: 10, fontWeight: "700", color: tokens.surface0 }}>{props.badge > 99 ? "99+" : props.badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function Segments<T extends string>(props: { theme: PluginTheme; value: T; items: ReadonlyArray<{ value: T; label: string; testID: string; hint: string }>; onChange(value: T): void; tip: string }) {
  const tokens = taskTokens(props.theme);
  return (
    <View {...tipProps(props.tip)} style={{ flexDirection: "row", padding: 2, borderRadius: 8, backgroundColor: withAlpha(tokens.foreground, 0.07) }}>
      {props.items.map((item) => {
        const on = props.value === item.value;
        return (
          <Pressable key={item.value} testID={item.testID} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={item.hint} onPress={() => props.onChange(item.value)}
            style={{ height: HEIGHT - 4, paddingHorizontal: 8, justifyContent: "center", borderRadius: 6, backgroundColor: on ? (tokens.isDark ? withAlpha("#ffffff", 0.16) : "#ffffff") : "transparent", ...(on && !tokens.isDark ? { boxShadow: "0 0 0 1px rgba(18,22,32,.06), 0 1px 2px rgba(18,22,32,.08)" } : null) }}>
            <Text style={{ fontSize: FONT, fontWeight: on ? "600" : "500", color: on ? tokens.foreground : tokens.foregroundMuted }}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function LookLead(props: { board: BoardController; theme: PluginTheme; onOpenAgent?(agentId: string): void }) {
  const { board, theme } = props;
  const tokens = taskTokens(theme);
  const [starting, setStarting] = useState(false);
  const review = board.lanes.review?.cards.length ?? 0;
  const mac = isShortcutMac();
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`Catch up, ${review} to review`} testID="catch-up-open" disabled={review === 0} onPress={openCatchUp} {...tipProps("Go through what needs your review, one at a time")}
        style={{ flexShrink: 0, height: HEIGHT, paddingLeft: 9, paddingRight: 6, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: tokens.foreground, opacity: review === 0 ? 0.35 : 1 }}>
        <Icon name="Play" size={11} color={tokens.surface0} />
        <Text style={{ fontSize: FONT, fontWeight: "600", color: tokens.surface0 }}>Catch up</Text>
        <View style={{ minWidth: 18, paddingHorizontal: 5, borderRadius: 5, alignItems: "center", backgroundColor: withAlpha(tokens.surface0, 0.24) }}>
          <Text style={{ fontSize: 12.5, fontWeight: "600", color: tokens.surface0 }}>{review}</Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Start an agent" testID="board-start-agent" onPress={() => setStarting(true)} {...tipProps("Start an agent, or make a workspace")}
        style={{ flexShrink: 0, height: HEIGHT, paddingLeft: 7, paddingRight: 9, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: withAlpha(tokens.foreground, 0.07) }}>
        <Icon name="Plus" size={13} color={tokens.foreground} />
        <Text style={{ fontSize: FONT, fontWeight: "600", color: tokens.foreground }}>Agent</Text>
      </Pressable>
      <TagChips board={board} theme={theme} mac={mac} />
      {starting ? (
        <StartAgentDialog paseo={board.paseo} theme={theme} onClose={() => setStarting(false)}
          onStarted={(agentId, workspaceId) => {
            setStarting(false);
            if (agentId && props.onOpenAgent) props.onOpenAgent(agentId);
            else board.openWorkspace?.(workspaceId);
          }} />
      ) : null}
    </>
  );
}

/** The tags: a press hides or shows one, Option-press shows it alone, a right-click edits it. The rest sit behind "more". */
export function TagChips(props: { board: BoardController; theme: PluginTheme; mac: boolean }) {
  const tokens = taskTokens(props.theme);
  const tags = useBoardProjects();
  const projectOf = useProjectMap();
  const filter = useBoardFilter();
  const hidden = new Set(filter.hiddenProjects);
  const spawned = useSpawned();
  const assistantId = useOverseerId();
  // What the lanes would show with every tag on: agents other agents started count only while they are shown.
  const counts = openByTag(props.board.tasks.lanes, projectOf, (card) => card.id === assistantId || boardHides(card, { projectOf, spawned, hiddenProjects: [], showSpawned: filter.showSpawned, searching: false, noProject: NO_PROJECT, assistantId }));
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<BoardProject | "new" | null>(null);
  // Tags with nothing open go last, so the row shows the ones in use.
  const ordered = [...tags.filter((tag) => (counts.get(tag.id) ?? 0) > 0), ...tags.filter((tag) => (counts.get(tag.id) ?? 0) === 0)];
  const room = tagsThatFit(ordered.map((tag) => tag.name), width - 44);
  const rest = ordered.length - room;
  const all = tags.map((tag) => tag.id);
  const alt = props.mac ? "\u2325" : "Alt+";
  const press = (tag: BoardProject, event: { nativeEvent?: unknown } | undefined) => {
    if ((event?.nativeEvent as { altKey?: boolean } | undefined)?.altKey) soloProject(tag.id, all);
    else toggleProjectHidden(tag.id);
  };
  const showAll = () => { for (const id of filter.hiddenProjects) toggleProjectHidden(id); };
  const nothingHidden = hidden.size === 0;
  const dot = (tag: BoardProject, off: boolean) => {
    const color = lookColors(tag.color, tokens.isDark).dot;
    return <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: off ? 1.5 : 0, borderColor: color, backgroundColor: off ? "transparent" : color }} />;
  };
  return (
    <View testID="project-strip" onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, zIndex: open ? 40 : 1 }}>
      <Pressable testID="project-chip-show-all" accessibilityRole="button" accessibilityState={{ selected: nothingHidden }} accessibilityLabel="Show all tags" onPress={showAll}
        style={{ height: HEIGHT, paddingHorizontal: 8, borderRadius: 7, justifyContent: "center", backgroundColor: nothingHidden ? withAlpha(tokens.foreground, 0.07) : "transparent" }}>
        <Text style={{ fontSize: FONT, fontWeight: "600", color: nothingHidden ? tokens.foreground : tokens.accentText }}>All</Text>
      </Pressable>
      {ordered.slice(0, room).map((tag) => {
        const off = hidden.has(tag.id);
        return (
          <Pressable key={tag.id} testID={`project-chip-${tag.id}`} accessibilityRole="button" accessibilityState={{ selected: !off }} accessibilityLabel={`${off ? "Show" : "Hide"} tag ${tag.name}`}
            onPress={(event) => press(tag, event)} onLongPress={() => setEditing(tag)}
            {...({ onContextMenu: (event: { preventDefault(): void }) => { event.preventDefault(); setEditing(tag); }, title: `${off ? "Show" : "Hide"} ${tag.name} \u00b7 ${alt}click: only this \u00b7 right-click: edit` } as object)}
            style={(state) => { const solid = lookColors(tag.color, tokens.isDark).solid; const over = (state as { hovered?: boolean }).hovered; return { flexShrink: 0, height: HEIGHT - 2, paddingHorizontal: 8, borderRadius: 7, borderWidth: 1, borderColor: off ? withAlpha(solid, 0.55) : "transparent", flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: off ? (over ? withAlpha(solid, 0.12) : "transparent") : over ? mix(solid, "#ffffff", 0.1) : solid }; }}>
            <Text numberOfLines={1} style={{ fontSize: 13.6, fontWeight: "600", color: off ? tokens.foregroundMuted : "#ffffff", textDecorationLine: off ? "line-through" : "none" }}>{tag.name}</Text>
            {counts.get(tag.id) ? <Text style={{ fontSize: 13.6, color: off ? tokens.foregroundMuted : "rgba(255,255,255,0.88)" }}>{counts.get(tag.id)}</Text> : null}
          </Pressable>
        );
      })}
      <View>
        <Pressable testID="project-chip-more" accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel="All tags and tag settings" onPress={() => setOpen(!open)}
          style={{ height: HEIGHT, paddingHorizontal: 7, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: open ? withAlpha(tokens.foreground, 0.1) : "transparent" }}>
          <Text style={{ fontSize: FONT, color: tokens.foregroundMuted }}>{tags.length === 0 ? "Add a tag" : rest > 0 ? `${rest} more` : "Tags"}</Text>
          <Icon name="ChevronDown" size={11} color={tokens.foregroundMuted} />
        </Pressable>
        {open ? (
          <>
            <Pressable accessibilityLabel="Close the tags" onPress={() => setOpen(false)} style={{ position: (Platform.OS === "web" ? "fixed" : "absolute") as "absolute", top: Platform.OS === "web" ? 0 : -2000, left: Platform.OS === "web" ? 0 : -2000, right: Platform.OS === "web" ? 0 : -2000, bottom: Platform.OS === "web" ? 0 : -2000 }} />
            <ScrollView testID="project-menu" style={{ position: "absolute", top: HEIGHT + 4, left: 0, width: 268, maxHeight: 460, borderRadius: 10, backgroundColor: tokens.isDark ? tokens.surface2 : tokens.surface0, boxShadow: tokens.popoverShadow, borderWidth: 1, borderColor: tokens.card.border }} contentContainerStyle={{ padding: 5 }}>
              {ordered.map((tag) => {
                const off = hidden.has(tag.id);
                return (
                  <View key={tag.id} style={{ flexDirection: "row", alignItems: "center" }}>
                    <Pressable testID={`project-menu-${tag.id}`} accessibilityRole="button" accessibilityState={{ selected: !off }} accessibilityLabel={`${off ? "Show" : "Hide"} tag ${tag.name}`} onPress={(event) => press(tag, event)}
                      style={{ flex: 1, minWidth: 0, minHeight: 28, paddingHorizontal: 7, flexDirection: "row", alignItems: "center", gap: 7, opacity: off ? 0.5 : 1 }}>
                      {dot(tag, off)}
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: FONT, color: tokens.foreground, textDecorationLine: off ? "line-through" : "none" }}>{tag.name}</Text>
                      <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{counts.get(tag.id) ?? 0}</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Show only ${tag.name}`} testID={`project-only-${tag.id}`} onPress={() => soloProject(tag.id, all)} hitSlop={2} style={{ paddingHorizontal: 6, height: 26, justifyContent: "center" }}>
                      <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>Only</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${tag.name}`} testID={`project-edit-${tag.id}`} onPress={() => { setOpen(false); setEditing(tag); }} hitSlop={2} style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}>
                      <Icon name="Pencil" size={12} color={tokens.foregroundMuted} />
                    </Pressable>
                  </View>
                );
              })}
              <View style={{ height: 1, marginVertical: 4, backgroundColor: tokens.card.border }} />
              <MenuRow icon={hidden.has(NO_PROJECT) ? "EyeOff" : "Eye"} label="Cards with no tag" trail={String(counts.get(NO_PROJECT) ?? 0)} on={!hidden.has(NO_PROJECT)} testID="project-chip-none" theme={props.theme} onPress={() => toggleProjectHidden(NO_PROJECT)} />
              <MenuRow icon={filter.showSpawned ? "Eye" : "EyeOff"} label="Started by other agents" trail={spawned.size ? String(spawned.size) : ""} on={filter.showSpawned} testID="spawned-toggle" theme={props.theme} onPress={() => setShowSpawned(!filter.showSpawned)}
                tip="Agents other agents started. They report to the agent that made them, so they stay off the lanes unless shown (a search always finds them)." />
              <MenuRow icon="Plus" label="New tag" on testID="project-chip-new" theme={props.theme} onPress={() => { setOpen(false); setEditing("new"); }} />
            </ScrollView>
          </>
        ) : null}
      </View>
      {editing ? <ProjectEditDialog theme={props.theme} project={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </View>
  );
}

function MenuRow(props: { icon: string; label: string; trail?: string; on: boolean; tip?: string; theme: PluginTheme; testID: string; onPress(): void }) {
  const tokens = taskTokens(props.theme);
  return (
    <Pressable testID={props.testID} accessibilityRole="button" accessibilityState={{ selected: props.on }} accessibilityLabel={props.label} onPress={props.onPress} {...tipProps(props.tip)}
      style={{ minHeight: 28, paddingHorizontal: 7, flexDirection: "row", alignItems: "center", gap: 7, opacity: props.on ? 1 : 0.6 }}>
      <Icon name={props.icon} size={13} color={tokens.foregroundMuted} />
      <Text style={{ flex: 1, fontSize: FONT, color: tokens.foreground }}>{props.label}</Text>
      {props.trail ? <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{props.trail}</Text> : null}
    </Pressable>
  );
}

/** Lanes or tags, short or detailed cards, the side panels' buttons and the theme. */
export function LookTail(props: { theme: PluginTheme; panels: ReactNode }) {
  const tokens = taskTokens(props.theme);
  const view = useBoardView();
  const card = useCardView();
  const key = isShortcutMac() ? "\u2318J" : "Ctrl+J";
  return (
    <>
      <Segments theme={props.theme} value={view} onChange={setBoardView} tip="The board by lane, or by tag"
        items={[{ value: "lanes", label: "Lanes", testID: "board-view-lanes", hint: "Board by lane" }, { value: "tags", label: "Tags", testID: "board-view-tags", hint: "Board by tag" }]} />
      {/* A card is one line in the Tags view, so its size only matters in the lanes. */}
      {view === "lanes" ? <Segments theme={props.theme} value={card} onChange={setCardView} tip={`Short or detailed cards (${key})`}
        items={[{ value: "short", label: "Short", testID: "card-view-short", hint: "Short cards" }, { value: "detailed", label: "Detailed", testID: "card-view-detailed", hint: "Detailed cards" }]} /> : null}
      {props.panels}
      {canSwitchTheme() ? <BarIcon icon={tokens.isDark ? "Sun" : "Moon"} label={tokens.isDark ? "Switch to light mode" : "Switch to dark mode"} tip={tokens.isDark ? "Light mode (reloads the window)" : "Dark mode (reloads the window)"} theme={props.theme} testID="theme-switch" onPress={() => switchTheme(tokens.isDark)} /> : null}
    </>
  );
}
