import React from "react";
import { Platform, Pressable, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { mix, withAlpha } from "../../components/theme-tokens";
import { useHover } from "../../ui/use-hover";
import { tipProps } from "../cards/card-hints";
import type { TaskTokens } from "../cards/tokens";
import { TaskText as Text } from "../typography";

/** This fork's look: what Slack, My tasks and Team share: initials, small icon buttons, the headers' text sizes. */
export const COLUMN_TITLE = { fontSize: 14.8, fontWeight: "600" as const };
export const COLUMN_COUNT = { fontSize: 13.5 };
export const HOVERS = Platform.OS === "web";

export function initials(name: string): string {
  const words = name.replace(/^[@#]/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? `${[...words[0]!][0]}${[...words[words.length - 1]!][0]}` : [...(words[0] ?? "?")].slice(0, 2).join("");
  return letters.toUpperCase();
}

export function Initials(props: { name: string; tokens: TaskTokens; size?: number }) {
  const size = props.size ?? 21;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0, alignItems: "center", justifyContent: "center", backgroundColor: mix(props.tokens.surface0, props.tokens.foreground, props.tokens.isDark ? 0.3 : 0.62) }}>
      <Text style={{ fontSize: 9.8, fontWeight: "700", color: "#ffffff" }}>{initials(props.name)}</Text>
    </View>
  );
}

export function LookIconButton(props: { icon: string; label: string; tokens: TaskTokens; onPress(): void; size?: number; active?: boolean; color?: string; testID?: string }) {
  const { hovered, hoverProps } = useHover();
  const size = props.size ?? 22;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} hitSlop={HOVERS ? 1 : 5} testID={props.testID} {...hoverProps} {...tipProps(props.label)}
      style={{ width: size, height: size, flexShrink: 0, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: props.active ? withAlpha(props.tokens.foreground, 0.12) : hovered ? withAlpha(props.tokens.foreground, 0.08) : "transparent" }}>
      <Icon name={props.icon} size={size > 26 ? 16 : 13} color={props.color ?? (hovered || props.active ? props.tokens.foreground : props.tokens.foregroundMuted)} />
    </Pressable>
  );
}

/** A labelled small button: the first of a row is filled. */
export function LookButton(props: { icon?: string; label: string; tokens: TaskTokens; primary?: boolean; onPress(): void; testID?: string; touch?: boolean }) {
  const { tokens } = props;
  const color = props.primary ? tokens.surface0 : tokens.foreground;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} testID={props.testID}
      style={{ height: props.touch ? 36 : 24, paddingHorizontal: props.touch ? 12 : 8, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: props.primary ? tokens.foreground : withAlpha(tokens.foreground, 0.07) }}>
      {props.icon ? <Icon name={props.icon} size={12} color={color} /> : null}
      <Text style={{ fontSize: 13.2, fontWeight: "600", color }}>{props.label}</Text>
    </Pressable>
  );
}
