import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { CardShape } from "../cards/look-card";
import type { CardCallbacks } from "../cards";
import { taskTokens } from "../cards/tokens";
import { useBoardProjects, useProjectMap } from "../data/checkbacks";
import { lookColors } from "../look-colors";
import type { TaskCard } from "../model";
import { TaskText as Text } from "../typography";
import { CardCell } from "./board-parts";
import { tagColumns, tagColumnsFor, tagGroups, type TagGroup } from "./tags-model";
import type { BoardController } from "./use-board";

/**
 * This fork: the board by tag. Lines, not cards: each tag's name, and under it
 * one thin row per agent (its state and how long), what waits for the person
 * first and bold, with its answers on the row. Done ones fold under a count;
 * tags with nothing open share one line at the end.
 */
export function TagsView(props: { board: BoardController; theme: PluginTheme; compact?: boolean; width: number; callbacks: CardCallbacks; focusId?: string | null; currentId?: string | null; coverRoom?: number }) {
  const { board, theme } = props;
  const tokens = taskTokens(theme);
  const tags = useBoardProjects();
  const tagOf = useProjectMap();
  const lanes = board.lanes;
  const { groups, quiet } = useMemo(() => tagGroups(tags, tagOf, lanes), [tags, tagOf, lanes]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpened((was) => { const next = new Set(was); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const columns = tagColumns(groups, tagColumnsFor(props.width));
  const line = (card: TaskCard) => (
    <View key={card.id} style={{ borderTopWidth: 1, borderTopColor: tokens.card.border }}>
      <CardCell board={board} card={card} theme={theme} compact={props.compact === true} fresh={false} focused={props.focusId === card.id} current={props.currentId === card.id} callbacks={props.callbacks} />
    </View>
  );
  const keyOf = (group: TagGroup) => group.tag?.id ?? "none";
  const doneToggle = (group: TagGroup) => group.done.length ? (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: opened.has(keyOf(group)) }} testID={`tag-done-${keyOf(group)}`} onPress={() => toggle(keyOf(group))} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name={opened.has(keyOf(group)) ? "ChevronDown" : "ChevronRight"} size={11} color={tokens.foregroundMuted} />
      <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{`${group.done.length} done`}</Text>
    </Pressable>
  ) : null;
  const section = (group: TagGroup) => {
    const color = lookColors(group.tag?.color, tokens.isDark);
    return (
      <View key={keyOf(group)} testID={`tag-group-${keyOf(group)}`} style={{ marginBottom: 16 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 6, paddingBottom: 5 }}>
          <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: color.dot }} />
          <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 1, fontSize: 14.2, fontWeight: "700", color: group.tag ? color.ink : tokens.foreground }}>{group.tag?.name ?? "No tag"}</Text>
          <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{group.open.length}</Text>
          <View style={{ flex: 1 }} />
          {doneToggle(group)}
        </View>
        {group.open.map(line)}
        {opened.has(keyOf(group)) ? group.done.map(line) : null}
      </View>
    );
  };
  return (
    <CardShape.Provider value="lines">
      <ScrollView testID="tags-view" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: props.compact ? 8 : 12, paddingTop: 8, paddingBottom: 60, paddingRight: (props.compact ? 8 : 12) + (props.coverRoom ?? 0) }}>
        {groups.length === 0 ? <Text style={{ fontSize: 14, color: tokens.foregroundMuted, padding: 6 }}>{board.tasks.ready ? "Nothing open." : "Loading\u2026"}</Text> : null}
        <View style={{ flexDirection: "row", gap: 28 }}>
          {columns.map((column, index) => <View key={index} style={{ flex: 1, minWidth: 0 }}>{column.map(section)}</View>)}
        </View>
        {quiet.length ? (
          <View testID="tags-quiet" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 6, paddingHorizontal: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: tokens.card.border }}>
            <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>Nothing open</Text>
            {quiet.map((group) => (
              <View key={keyOf(group)} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: lookColors(group.tag?.color, tokens.isDark).dot }} />
                <Text style={{ fontSize: 12.5, color: tokens.foreground }}>{group.tag?.name ?? "No tag"}</Text>
                {doneToggle(group)}
              </View>
            ))}
          </View>
        ) : null}
        {quiet.filter((group) => opened.has(keyOf(group))).map((group) => <View key={keyOf(group)} style={{ paddingTop: 10 }}><Text style={{ fontSize: 12.5, fontWeight: "600", paddingHorizontal: 6, paddingBottom: 4, color: lookColors(group.tag?.color, tokens.isDark).ink }}>{group.tag?.name ?? "No tag"}</Text>{group.done.map(line)}</View>)}
      </ScrollView>
    </CardShape.Provider>
  );
}

/** The rows in reading order, for the keyboard. */
export function tagLineOrder(groups: readonly TagGroup[], columns: number): string[] {
  return tagColumns(groups, columns).flatMap((column) => column.flatMap((group) => group.open.map((card) => card.id)));
}
