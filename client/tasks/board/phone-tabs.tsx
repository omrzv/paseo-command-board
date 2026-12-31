import React, { useEffect, useState } from "react";
import { Keyboard, Platform, Pressable, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { taskTokens } from "../cards/tokens";
import { androidContentBottomPad, useSafeInsets } from "../../details/shell/safe-area";
import { TaskText as Text } from "../typography";
import { useAssistantWaiting } from "./assistant-panel";
import { setPhoneAssistantOpen, usePhoneAssistantOpen } from "./assistant-state";
import type { BoardController } from "./use-board";

export type PhoneTab = "board" | "day" | "slack" | "todos" | "team";

const TABS: ReadonlyArray<{ id: PhoneTab; label: string; icon: string }> = [
  { id: "board", label: "Board", icon: "LayoutGrid" },
  { id: "day", label: "Day", icon: "Calendar" },
  { id: "slack", label: "Slack", icon: "MessageSquare" },
  { id: "todos", label: "Tasks", icon: "ListChecks" },
  { id: "team", label: "Team", icon: "Users" },
];

/** This fork's look: the phone's bottom bar. It steps aside for the keyboard. */
export function PhoneTabs(props: { board: BoardController; view: string; onChange(view: PhoneTab): void; theme: PluginTheme }) {
  const tokens = taskTokens(props.theme);
  const open = usePhoneAssistantOpen();
  const waiting = useAssistantWaiting(props.board, !open);
  const [insets, probe] = useSafeInsets("view");
  const bottom = Platform.OS === "ios" ? insets?.bottom ?? 0 : androidContentBottomPad(0);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const shown = Keyboard.addListener("keyboardDidShow", () => setTyping(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setTyping(false));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  const tab = (item: { id: string; label: string; icon: string }, on: boolean, onPress: () => void, badge = 0) => (
    <Pressable key={item.id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={badge ? `${item.label}, ${badge} waiting for you` : item.label} testID={`phone-view-${item.id}`} onPress={onPress}
      style={{ flex: 1, minWidth: 0, height: 52, alignItems: "center", justifyContent: "center", gap: 3 }}>
      <View>
        <Icon name={item.icon} size={20} color={on ? tokens.foreground : tokens.foregroundMuted} />
        {badge ? (
          <View style={{ position: "absolute", top: -5, right: -9, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "#dc3a2a" }}>
            <Text style={{ fontSize: 10, fontWeight: "700", color: "#ffffff" }}>{badge}</Text>
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: on ? "600" : "500", color: on ? tokens.foreground : tokens.foregroundMuted }}>{item.label}</Text>
    </Pressable>
  );
  return (
    <>
      {probe}
      {typing ? null : (
        <View accessibilityRole="tablist" testID="phone-tabs" style={{ flexDirection: "row", paddingHorizontal: 4, paddingBottom: bottom, borderTopWidth: 1, borderTopColor: tokens.card.border, backgroundColor: tokens.surface0 }}>
          {TABS.map((item) => tab(item, props.view === item.id, () => props.onChange(item.id)))}
          {tab({ id: "assistant", label: "Assistant", icon: "Sparkles" }, false, () => setPhoneAssistantOpen(true), waiting)}
        </View>
      )}
    </>
  );
}
