import React, { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { mix } from "../../components/theme-tokens";
import { CardShape } from "../cards/look-card";
import type { CardCallbacks } from "../cards";
import { taskTokens } from "../cards/tokens";
import { useBoardProjects, useProjectMap } from "../data/checkbacks";
import { lookColors, type LookColors } from "../look-colors";
import type { TaskCard } from "../model";
import { TaskText as Text } from "../typography";
import { CardCell, LoadMoreRow, WindowSegments, laneHue } from "./board-parts";
import { tagIcon } from "./tag-icon";
import { columnScroll, DONE_SHOWN, TABLE, TABLE_LANES, tableLayout, tagRows, type TableLane, type TagRow } from "./tags-model";
import type { BoardController } from "./use-board";

/** The details have slid in beside the board, and it has its new width. */
export const DETAILS_SETTLED_MS = 420;

/**
 * This fork: the board as a table. A row per tag on its own colour, the tag's
 * block at the left, a column per lane, and white cards in the cells. On a
 * phone each tag is a coloured block with its cards one under another.
 */
export function TagsView(props: { board: BoardController; theme: PluginTheme; compact?: boolean; width: number; /** What the columns are sized for, when not the room there is now. */ sizingWidth?: number; callbacks: CardCallbacks; focusId?: string | null; currentId?: string | null; coverRoom?: number }) {
  const { board, theme, compact = false } = props;
  const tokens = taskTokens(theme);
  const tags = useBoardProjects();
  const tagOf = useProjectMap();
  const lanes = board.lanes;
  const { rows, quiet } = useMemo(() => tagRows(tags, tagOf, lanes), [tags, tagOf, lanes]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpened((was) => { const next = new Set(was); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const layout = tableLayout(props.width, props.sizingWidth);
  // The card whose details open comes out from under them, as a lane's does.
  const cover = props.coverRoom ?? 0;
  const scroller = useRef<ScrollView>(null);
  const scrolled = useRef(0);
  const openLane = props.currentId ? TABLE_LANES.find((lane) => lanes[lane].cards.some((card) => card.id === props.currentId)) ?? null : null;
  const latest = useRef({ columns: layout.columns, visible: props.width - cover });
  latest.current = { columns: layout.columns, visible: props.width - cover };
  useEffect(() => {
    if (compact || !openLane) return;
    const show = () => {
      const x = columnScroll(latest.current.columns, openLane, scrolled.current, latest.current.visible);
      if (x !== null) scroller.current?.scrollTo({ x, animated: true });
    };
    // After the render that gives the table its room to scroll, and again once details beside it have slid in.
    const timers = [setTimeout(show, 50), setTimeout(show, DETAILS_SETTLED_MS)];
    return () => timers.forEach(clearTimeout);
  }, [compact, openLane, props.currentId, props.width, cover]);
  const keyOf = (row: TagRow) => row.tag?.id ?? "none";
  const cardOf = (card: TaskCard) => (
    <CardCell key={card.id} board={board} card={card} theme={theme} compact={compact} fresh={false} focused={props.focusId === card.id} current={props.currentId === card.id} callbacks={props.callbacks} />
  );
  const cards = (row: TagRow, lane: TableLane) => {
    const all = row.cells[lane];
    if (lane !== "done") return all.map(cardOf);
    const open = opened.has(keyOf(row));
    const first = compact ? 0 : DONE_SHOWN;
    return (
      <>
        {/* The card whose details are open stays in sight, folded or not. */}
        {(open ? all : all.filter((card, index) => index < first || card.id === props.currentId)).map(cardOf)}
        {all.length > first ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} testID={`tag-done-${keyOf(row)}`} onPress={() => toggle(keyOf(row))} hitSlop={compact ? 6 : 2} style={{ minHeight: compact ? 32 : 20, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon name={open ? "ChevronUp" : "ChevronDown"} size={11} color={tokens.foregroundMuted} />
            <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>{open ? "Fewer" : compact ? `${all.length} done` : `${all.length - first} more`}</Text>
          </Pressable>
        ) : null}
      </>
    );
  };
  const band = (colors: LookColors) => mix(tokens.surface0, colors.solid, tokens.isDark ? 0.24 : 0.17);
  const range = board.params.doneWindow ?? board.defaults.doneWindow;
  const footer = (
    <>
      {!board.params.query.trim() && (lanes.done.hasMore || lanes.done.loading) ? <LoadMoreRow shown={lanes.done.cards.length} loading={lanes.done.loading} onPress={board.tasks.loadMoreDone} theme={theme} strings={board.strings} large={compact} /> : null}
      {lanes.archived.cards.length ? (
        <View style={{ gap: 6 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: opened.has("archived") }} testID="table-archived" onPress={() => toggle("archived")} style={{ minHeight: compact ? 40 : 26, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name={opened.has("archived") ? "ChevronDown" : "ChevronRight"} size={12} color={tokens.foregroundMuted} />
            <Text style={{ fontSize: 14, fontWeight: "600", color: tokens.foregroundMuted }}>Archived</Text>
            <Text style={{ fontSize: 14, color: tokens.foregroundMuted }}>{lanes.archived.cards.length}</Text>
          </Pressable>
          {opened.has("archived") ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {lanes.archived.cards.slice(0, 40).map((card) => <View key={card.id} style={{ width: compact ? "100%" : 230 }}>{cardOf(card)}</View>)}
            </View>
          ) : null}
        </View>
      ) : null}
      {quiet.length ? (
        <View testID="tags-quiet" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: 6 }}>
          <Text style={{ fontSize: 12.5, color: tokens.foregroundMuted }}>No agents</Text>
          {quiet.map((tag) => (
            <View key={tag.id} style={{ borderRadius: 5, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: lookColors(tag.color, tokens.isDark).solid }}>
              <Text style={{ fontSize: 12.5, fontWeight: "600", color: "#ffffff" }}>{tag.name}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {rows.length === 0 ? <Text style={{ fontSize: 14, color: tokens.foregroundMuted, padding: 6 }}>{board.tasks.ready ? "Nothing open." : "Loading\u2026"}</Text> : null}
    </>
  );

  if (compact) {
    return (
      <CardShape.Provider value="cells">
        <ScrollView testID="tags-view" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 24, gap: 8 }}>
          {rows.map((row) => {
            const colors = lookColors(row.tag?.color, tokens.isDark);
            return (
              <View key={keyOf(row)} testID={`tag-row-${keyOf(row)}`} style={{ borderRadius: 14, padding: 7, gap: 6, backgroundColor: band(colors) }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7, borderRadius: 9, paddingHorizontal: 10, height: 34, backgroundColor: colors.solid }}>
                  <Icon name={tagIcon(row.tag?.name)} size={15} color="#ffffff" />
                  <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontSize: 15, fontWeight: "700", color: "#ffffff" }}>{row.tag?.name ?? "No tag"}</Text>
                  <Text style={{ fontSize: 13, color: "rgba(255,255,255,0.88)" }}>{row.count}</Text>
                </View>
                {TABLE_LANES.map((lane) => row.cells[lane].length ? <React.Fragment key={lane}>{cards(row, lane)}</React.Fragment> : null)}
              </View>
            );
          })}
          {footer}
        </ScrollView>
      </CardShape.Provider>
    );
  }

  return (
    <CardShape.Provider value="cells">
      <ScrollView ref={scroller} onScroll={(event) => { scrolled.current = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={16} testID="tags-view" horizontal scrollEnabled={layout.total > props.width || cover > 0} showsHorizontalScrollIndicator={layout.total > props.width || cover > 0} style={{ flex: 1 }} contentContainerStyle={{ width: layout.total + cover, paddingRight: cover }}>
        <View style={{ width: layout.total, minHeight: 0 }}>
          <View style={{ height: 30, flexDirection: "row", alignItems: "center", gap: TABLE.gap, paddingHorizontal: TABLE.edge + TABLE.pad }}>
            <View style={{ width: TABLE.tile }} />
            {TABLE_LANES.map((lane) => (
              <View key={lane} testID={`table-head-${lane}`} style={{ width: layout.columns[lane], flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 4 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: laneHue(theme, lane) }} />
                <Text accessibilityRole="header" style={{ fontSize: 14.2, fontWeight: "600", color: tokens.foreground }}>{board.strings.lanes[lane]}</Text>
                <Text style={{ fontSize: 14.2, color: tokens.foregroundMuted }}>{lanes[lane].cards.length}</Text>
                <View style={{ flex: 1 }} />
                {lane === "review" && !board.params.query.trim() ? <Text style={{ marginRight: 8, fontSize: 12.5, color: tokens.foregroundMuted }}>{board.strings.windows[range]}</Text> : null}
                {lane === "done" ? <WindowSegments value={range} onChange={(doneWindow) => board.setParams((params) => ({ ...params, doneWindow }))} theme={theme} strings={board.strings} tip={board.strings.tips.doneWindow} marks /> : null}
              </View>
            ))}
          </View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: TABLE.edge, paddingBottom: 60, gap: 7 }}>
            {rows.map((row) => {
              const colors = lookColors(row.tag?.color, tokens.isDark);
              return (
                <View key={keyOf(row)} testID={`tag-row-${keyOf(row)}`} style={{ flexDirection: "row", gap: TABLE.gap, padding: TABLE.pad, borderRadius: 13, backgroundColor: band(colors) }}>
                  <View style={{ width: TABLE.tile, minHeight: 66, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 8, justifyContent: "space-between", gap: 6, backgroundColor: colors.solid, ...(Platform.OS === "web" ? { backgroundImage: `linear-gradient(160deg, ${mix(colors.solid, "#ffffff", 0.1)}, ${colors.solid})` } as object : null) }}>
                    <Icon name={tagIcon(row.tag?.name)} size={16} color="#ffffff" />
                    <View>
                      <Text accessibilityRole="header" numberOfLines={2} style={{ fontSize: 14.2, fontWeight: "700", color: "#ffffff" }}>{row.tag?.name ?? "No tag"}</Text>
                      <Text style={{ fontSize: 12.3, color: "rgba(255,255,255,0.88)" }}>{`${row.count} agent${row.count === 1 ? "" : "s"}`}</Text>
                    </View>
                  </View>
                  {TABLE_LANES.map((lane) => <View key={lane} testID={`tag-cell-${keyOf(row)}-${lane}`} style={{ width: layout.columns[lane], gap: 5 }}>{cards(row, lane)}</View>)}
                </View>
              );
            })}
            {footer}
          </ScrollView>
        </View>
      </ScrollView>
    </CardShape.Provider>
  );
}
