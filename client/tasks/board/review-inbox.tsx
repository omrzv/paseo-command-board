import React, { useRef } from "react";
import { Platform, Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { taskTokens } from "../cards/tokens";
import { ProjectIcon } from "../cards/project-icon";
import { newLook } from "../look";
import { useHover } from "../../ui/use-hover";
import type { TasksLanguage } from "../i18n";
import type { TaskCard } from "../model";
import type { ReviewFolds, ReviewSection, ReviewTriage } from "./review-triage";

const SECTION: Record<ReviewSection, { en: string; zh: string; icon: string }> = {
  decide: { en: "Decide", zh: "需要决定", icon: "Split" },
  do: { en: "Do", zh: "需要操作", icon: "Hand" },
  check: { en: "Check", zh: "需要查看", icon: "Eye" },
  update: { en: "Updates", zh: "更新", icon: "CircleCheck" },
  older: { en: "Older", zh: "较早", icon: "Archive" },
};

export function reviewSectionLabel(section: ReviewSection, language: TasksLanguage): string {
  return language === "zh" ? SECTION[section].zh : SECTION[section].en;
}

/**
 * This fork: one review card with what goes above it in the inbox (its
 * section's header, its project's header when the section holds two or more
 * of that project's cards), and the stack's rule beside it.
 */
export function ReviewCell(props: { card: TaskCard; triage: ReviewTriage | undefined; theme: PluginTheme; language: TasksLanguage; hostId?: string; onClear?(card: TaskCard): void; children: React.ReactNode }) {
  const triage = props.triage;
  const look = newLook();
  const rootRef = useRef<View>(null);
  const { hovered } = useHover(rootRef);
  if (!triage) return <>{props.children}</>;
  const tokens = taskTokens(props.theme);
  const section = SECTION[triage.section];
  const stack = triage.stack;
  // This fork: an update needs nothing: × takes it out of view (not Done) until it has something newer.
  const clear = triage.section === "update" && props.onClear ? props.onClear : null;
  const card = clear && look ? (
    <View ref={rootRef}>
      {props.children}
      {/* Over the card's time, while the pointer is on it (always on touch). */}
      {hovered || Platform.OS !== "web" ? (
        <Pressable accessibilityRole="button" accessibilityLabel={props.language === "zh" ? "\u4ece\u89c6\u56fe\u4e2d\u79fb\u9664" : "Remove from view"} testID="review-clear" onPress={() => clear(props.card)} hitSlop={6}
          style={{ position: "absolute", top: 4, right: 40, width: 20, height: 20, borderRadius: 6, zIndex: 4, alignItems: "center", justifyContent: "center", backgroundColor: tokens.card.background }}>
          <Icon name="X" size={12} color={tokens.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  ) : clear ? (
    <View>
      {props.children}
      <Pressable accessibilityRole="button" accessibilityLabel={props.language === "zh" ? "从视图中移除" : "Remove from view"} testID="review-clear" onPress={() => clear(props.card)} hitSlop={6}
        style={{ position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: tokens.card.background, borderWidth: 1, borderColor: tokens.card.border }}>
        <Icon name="X" size={12} color={tokens.foregroundMuted} />
      </Pressable>
    </View>
  ) : props.children;
  if (look) {
    return (
      <View testID="review-cell">
        {triage.sectionStart ? <Text testID={`review-section-${triage.section}`} style={{ paddingTop: 4, paddingBottom: 5, paddingHorizontal: 2, fontSize: 12.5, fontWeight: "600", color: tokens.foregroundMuted }}>{reviewSectionLabel(triage.section, props.language)}</Text> : null}
        {card}
      </View>
    );
  }
  return (
    <View testID="review-cell">
      {triage.sectionStart ? (
        <View testID={`review-section-${triage.section}`} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingTop: 6, paddingBottom: 6 }}>
          <Icon name={section.icon} size={12} color={tokens.foregroundMuted} />
          <Text style={{ fontSize: F.sm, fontWeight: "800", letterSpacing: 0.6, color: tokens.foregroundMuted }}>{reviewSectionLabel(triage.section, props.language).toUpperCase()}</Text>
          <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.foregroundMuted, opacity: 0.7 }}>{triage.sectionCount}</Text>
          <View style={{ flex: 1, height: 1, backgroundColor: tokens.card.border }} />
        </View>
      ) : null}
      {stack?.start ? (
        <View testID="review-stack-head" style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 4, paddingBottom: 6 }}>
          <ProjectIcon location={props.card.location} size={16} hostId={props.hostId} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: F.sm, fontWeight: "700", color: tokens.foreground }}>{stack.name}</Text>
          <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{stack.count}</Text>
        </View>
      ) : null}
      {stack ? <View style={{ marginLeft: 6, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: tokens.card.border }}>{card}</View> : card}
    </View>
  );
}

/** Under the inbox: the folded updates and older cards, each opened or folded with one press. */
export function ReviewFoldRow(props: { folds: ReviewFolds | undefined; theme: PluginTheme; language: TasksLanguage; onToggle?(fold: "update" | "older"): void }) {
  const folds = props.folds;
  if (!folds || !props.onToggle || (folds.update === 0 && folds.older === 0)) return null;
  const tokens = taskTokens(props.theme);
  const zh = props.language === "zh";
  const item = (fold: "update" | "older", count: number) => {
    if (count === 0) return null;
    const open = folds.open[fold];
    const label = fold === "update"
      ? (zh ? `${count} 条更新（无需操作）` : `${count} update${count === 1 ? "" : "s"}, nothing needed`)
      : (zh ? `${count} 条超过 3 天` : `${count} older than 3 days`);
    return (
      <Pressable key={fold} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={`review-fold-${fold}`} onPress={() => props.onToggle?.(fold)} hitSlop={4}
        style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={tokens.foregroundMuted} />
        <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{open ? (zh ? `收起：${label}` : `Hide ${label}`) : label}</Text>
      </Pressable>
    );
  };
  return (
    <View testID="review-folds" style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, paddingHorizontal: 6, paddingVertical: 10, marginTop: 4, borderTopWidth: 1, borderTopColor: tokens.card.border, borderStyle: "dashed" }}>
      {item("update", folds.update)}
      {item("older", folds.older)}
    </View>
  );
}
