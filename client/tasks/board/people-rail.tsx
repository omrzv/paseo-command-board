import React from "react";
import { Platform, Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { taskTokens } from "../cards/tokens";
import { tipProps } from "../cards/card-hints";
import { withAlpha } from "../../components/theme-tokens";

const SLACK_COLOR = "#7c3085";
const RAIL_WIDTH = 40;
const STORAGE_KEY = "bc-people-hidden";

let remembered: boolean | null = null;

function webStorage(): Storage | null {
  if (Platform.OS !== "web") return null;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Whether Slack, My tasks and Team are hidden behind the rail: kept across reloads on web, for the session elsewhere. */
export function readPeopleHidden(): boolean {
  if (remembered !== null) return remembered;
  try {
    remembered = webStorage()?.getItem(STORAGE_KEY) === "1";
  } catch {
    remembered = false;
  }
  return remembered;
}

export function writePeopleHidden(hidden: boolean): void {
  remembered = hidden;
  try {
    webStorage()?.setItem(STORAGE_KEY, hidden ? "1" : "0");
  } catch {
    // Storage blocked: the session still remembers.
  }
}

/**
 * Slack, My tasks and Team folded into one thin strip, with what is waiting in
 * each; one press brings all three back.
 */
export function PeopleRail(props: { theme: PluginTheme; slackOpen: number; todosOpen: number; todosUrgent: number; onShow(): void; /** This fork: inside the board's side rail, with no edge of its own. */ docked?: boolean }) {
  const tokens = taskTokens(props.theme);
  const count = (value: number, color: string) => (value > 0 ? <Text style={{ fontSize: F.sm, fontWeight: "700", color }}>{value}</Text> : null);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Show Slack, My tasks and Team" onPress={props.onShow} testID="people-rail" {...tipProps("Show Slack, My tasks and Team (⌘S)")}
      style={props.docked ? { width: RAIL_WIDTH, alignItems: "center", paddingTop: 10, paddingBottom: 8, gap: 8 } : { width: RAIL_WIDTH, alignItems: "center", paddingTop: 10, gap: 8, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
      <Icon name="ChevronsRight" size={16} color={tokens.foregroundMuted} />
      <View style={{ alignItems: "center", gap: 3 }}>
        <Icon name="MessageSquareText" size={18} color={SLACK_COLOR} />
        {count(props.slackOpen, tokens.status.warning)}
      </View>
      <View style={{ alignItems: "center", gap: 3 }}>
        <Icon name="ListChecks" size={18} color={tokens.accentText} />
        {count(props.todosOpen, props.todosUrgent > 0 ? tokens.status.warning : tokens.foregroundMuted)}
      </View>
      <Icon name="Users" size={18} color={tokens.accentText} />
    </Pressable>
  );
}

/**
 * This fork: the fold for the whole left side (Slack, My tasks, Team), at the
 * top of the board's side rail rather than inside one column's header.
 */
export function PeopleHideStrip(props: { theme: PluginTheme; onHide(): void }) {
  const tokens = taskTokens(props.theme);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Hide Slack, My tasks and Team" onPress={props.onHide} testID="people-hide" {...tipProps("Hide Slack, My tasks and Team (⌘S)")}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered === true;
        return { width: 30, height: 30, marginBottom: 4, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: hovered || state.pressed ? withAlpha(tokens.foreground, 0.08) : "transparent" };
      }}>
      <Icon name="ChevronsLeft" size={16} color={tokens.foregroundMuted} />
    </Pressable>
  );
}
