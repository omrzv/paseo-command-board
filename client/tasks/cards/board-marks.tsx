import React from "react";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { TaskText as Text, HOST_FONT as F, HOST_LINE, useTasksFontScale } from "../typography";
import { withAlpha } from "../../components/theme-tokens";
import { checkbackTip } from "../../../shared/checkback-time";
import { useAgentChannels, useAgentCheckbacks, useOverseerId, useSpecialistName } from "../data/checkbacks";
import type { TaskTokens } from "./tokens";
import { tipProps } from "./card-hints";

/**
 * This fork: the marks at the end of a card's title row: "Assistant" on the
 * Assistant's (Overseer's) card, so it is easy to find, and a clock while something is
 * scheduled for the agent (a check-back or a reminder).
 */
export function CardBoardMarks(props: { agentId: string; tokens: TaskTokens }) {
  const checkbacks = useAgentCheckbacks(props.agentId);
  const overseerId = useOverseerId();
  const scale = useTasksFontScale();
  const overseer = overseerId === props.agentId;
  const specialist = useSpecialistName(props.agentId);
  const channels = useAgentChannels(props.agentId);
  if (!overseer && !specialist && checkbacks.length === 0 && channels.length === 0) return null;
  const { tokens } = props;
  const height = Math.round(HOST_LINE.sm * scale);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 4, flexShrink: 1, maxWidth: "50%", marginTop: 1 }} testID="task-card-board-marks">
      {overseer ? (
        <View {...tipProps("Your Assistant: open it with the toolbar's Assistant button or `")} testID="task-card-overseer"
          style={{ flexDirection: "row", alignItems: "center", gap: 3, height, paddingHorizontal: 5, borderRadius: 4, backgroundColor: withAlpha(tokens.accent, tokens.isDark ? 0.24 : 0.14) }}>
          <Icon name="Sparkles" size={11} color={tokens.accentText} />
          <Text numberOfLines={1} style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, fontWeight: "600", color: tokens.accentText }}>Assistant</Text>
        </View>
      ) : null}
      {specialist ? (
        <View {...tipProps(`Standing specialist: ${specialist}`)} testID="task-card-specialist"
          style={{ flexDirection: "row", alignItems: "center", gap: 3, height, paddingHorizontal: 5, borderRadius: 4, backgroundColor: withAlpha(tokens.accent, tokens.isDark ? 0.16 : 0.09) }}>
          <Icon name="Bot" size={11} color={tokens.accentText} />
          <Text numberOfLines={1} style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, fontWeight: "600", color: tokens.accentText }}>Specialist</Text>
        </View>
      ) : null}
      {channels.length ? (
        <View {...tipProps(`Gets new messages from ${channels.map((name) => `#${name}`).join(", ")} (Slack)`)} testID="task-card-channels"
          style={{ flexDirection: "row", alignItems: "center", gap: 2, height, paddingHorizontal: 4, borderRadius: 4, backgroundColor: withAlpha(tokens.foreground, tokens.isDark ? 0.1 : 0.06) }}>
          <Icon name="Hash" size={11} color={tokens.foregroundMuted} />
          <Text numberOfLines={1} style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: tokens.foregroundMuted, maxWidth: 90 }}>{channels[0]}{channels.length > 1 ? ` +${channels.length - 1}` : ""}</Text>
        </View>
      ) : null}
      {checkbacks.length ? (
        <View {...tipProps(checkbackTip(checkbacks, Date.now()))} accessible accessibilityLabel={checkbackTip(checkbacks, Date.now())} testID="task-card-checkback"
          style={{ flexDirection: "row", alignItems: "center", gap: 2, height, paddingHorizontal: 4, borderRadius: 4, backgroundColor: withAlpha(tokens.status.warning, tokens.isDark ? 0.2 : 0.14) }}>
          <Icon name="Clock" size={11} color={tokens.status.warning} />
          {checkbacks.length > 1 ? <Text style={{ fontSize: F.sm - 1, lineHeight: HOST_LINE.sm, color: tokens.status.warning, fontVariant: ["tabular-nums"] }}>{checkbacks.length}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
