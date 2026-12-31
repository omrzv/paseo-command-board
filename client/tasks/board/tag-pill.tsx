import React from "react";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { TaskText as Text } from "../typography";

/** A name on its own full colour: a tag, or what a Slack message asks for. */
export function TagPill(props: { label: string; color: string; icon?: string; testID?: string }) {
  return (
    <View testID={props.testID} style={{ flexShrink: 0, maxWidth: "60%", flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 1.5, backgroundColor: props.color }}>
      {props.icon ? <Icon name={props.icon} size={11} color="#ffffff" /> : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12.5, fontWeight: "600", color: "#ffffff" }}>{props.label}</Text>
    </View>
  );
}
