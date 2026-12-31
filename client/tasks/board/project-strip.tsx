import { projectInk } from "../project-colors";
import React, { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Modal } from "../modal";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F, HOST_LINE } from "../typography";
import { taskTokens } from "../cards/tokens";
import { removeProject, saveProject, useBoardProjects, useProjectCounts, useSpawned } from "../data/checkbacks";
import { NO_PROJECT, setShowSpawned, soloProject, toggleProjectHidden, useBoardFilter } from "../board-filter";
import { canSwitchTheme, switchTheme } from "../theme-switch";
import { toggleCardView, useCardView, setCardView } from "../card-view";
import { PROJECT_COLORS, type BoardProject } from "../../../shared/projects-rpc";
import { isShortcutMac } from "../open-shortcut";

/**
 * This fork: the strip above the lanes. A Short / Detailed switch for the
 * cards (⌘J); the legend of the board's projects, each one's colour, name and
 * agent count, which is also the filter: pressing a project hides or shows its
 * cards, ⌥-pressing shows it alone, a right-click or long press edits it, "+"
 * starts one. Then whether agents other agents started show, and a light /
 * dark switch.
 */
export function ProjectStrip(props: { theme: PluginTheme; visible: boolean }) {
  const tokens = taskTokens(props.theme);
  const colors = props.theme.colors;
  const projects = useBoardProjects();
  const counts = useProjectCounts();
  const view = useCardView();
  const [editing, setEditing] = useState<BoardProject | "new" | null>(null);
  const filter = useBoardFilter();
  const spawned = useSpawned();
  const hidden = new Set(filter.hiddenProjects);
  const mac = isShortcutMac();

  useCardViewKey(props.visible);

  /** A chip that is on or off: a neutral one for "No project" and the agent-started toggle. */
  const toggleChip = (testID: string, label: string, on: boolean, onPress: () => void, tip: string) => (
    <Pressable key={testID} testID={testID} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${on ? "Hide" : "Show"} ${label}`} onPress={onPress}
      {...({ title: tip } as object)}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 26, paddingHorizontal: 9, borderRadius: 13, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: on ? colors.surface2 : "transparent", opacity: on ? 1 : 0.6 }}>
      <Icon name={on ? "Eye" : "EyeOff"} size={13} color={colors.foregroundMuted} />
      <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: on ? colors.foreground : colors.foregroundMuted }}>{label}</Text>
    </Pressable>
  );

  const segment = (value: "short" | "detailed", label: string) => {
    const on = view === value;
    return (
      <Pressable key={value} testID={`card-view-${value}`} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${label} cards`}
        onPress={() => setCardView(value)}
        style={{ paddingHorizontal: 10, height: 24, justifyContent: "center", borderRadius: 6, backgroundColor: on ? colors.surface0 : "transparent", ...(on ? { boxShadow: `0 0 0 1px ${tokens.card.border}` } : null) }}>
        <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: on ? colors.foreground : colors.foregroundMuted, fontWeight: on ? "600" : "400" }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <View testID="project-strip" style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 6 }}>
      <View style={{ flexDirection: "row", padding: 2, borderRadius: 8, backgroundColor: colors.surface2 }}
        {...({ title: `Short or detailed cards (${mac ? "⌘" : "Ctrl+"}J)` } as object)}>
        {segment("short", "Short")}
        {segment("detailed", "Detailed")}
      </View>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {projects.map((project) => {
          const off = hidden.has(project.id);
          return (
            <Pressable key={project.id} testID={`project-chip-${project.id}`} accessibilityRole="button" accessibilityState={{ selected: !off }}
              accessibilityLabel={`${off ? "Show" : "Hide"} project ${project.name}`}
              onPress={(event) => ((event?.nativeEvent as { altKey?: boolean } | undefined)?.altKey ? soloProject(project.id, projects.map((entry) => entry.id)) : toggleProjectHidden(project.id))}
              onLongPress={() => setEditing(project)}
              {...({ onContextMenu: (event: { preventDefault(): void }) => { event.preventDefault(); setEditing(project); }, title: `${off ? "Show" : "Hide"} ${project.name} · ⌥-click: only this · right-click: edit` } as object)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 9, borderRadius: 13, backgroundColor: off ? "transparent" : withAlpha(project.color, tokens.isDark ? 0.22 : 0.26), borderWidth: 1.5, borderColor: withAlpha(project.color, off ? 0.3 : tokens.isDark ? 0.6 : 0.85), opacity: off ? 0.55 : 1 }}>
              <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: off ? "transparent" : project.color, borderWidth: off ? 1.5 : 0, borderColor: project.color }} />
              <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: off ? colors.foregroundMuted : tokens.isDark ? colors.foreground : projectInk(project.color, false), fontWeight: "700", textDecorationLine: off ? "line-through" : "none" }}>{project.name}</Text>
              <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.foregroundMuted }}>{counts.get(project.id) ?? 0}</Text>
            </Pressable>
          );
        })}
        {projects.length ? toggleChip("project-chip-none", "No project", !hidden.has(NO_PROJECT), () => toggleProjectHidden(NO_PROJECT), "Cards in no project") : null}
        <Pressable testID="project-chip-new" accessibilityRole="button" accessibilityLabel="New project" onPress={() => setEditing("new")}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 26, paddingHorizontal: 9, borderRadius: 13, borderWidth: 1, borderStyle: "dashed", borderColor: tokens.card.border }}>
          <Icon name="Plus" size={13} color={colors.foregroundMuted} />
          <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.foregroundMuted }}>{projects.length ? "Project" : "Add a project to colour cards"}</Text>
        </Pressable>
        {filter.hiddenProjects.length ? (
          <Pressable testID="project-chip-show-all" accessibilityRole="button" accessibilityLabel="Show all projects" onPress={() => { for (const id of filter.hiddenProjects) toggleProjectHidden(id); }}
            style={{ height: 26, paddingHorizontal: 6, justifyContent: "center" }}>
            <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.accent }}>Show all</Text>
          </Pressable>
        ) : null}
      </View>
      {toggleChip("spawned-toggle", spawned.size ? `Agent-started ${spawned.size}` : "Agent-started", filter.showSpawned, () => setShowSpawned(!filter.showSpawned), "Agents other agents started. They report to the agent that made them, so they and other agents' subtasks stay off the lanes unless shown (a search always finds them).")}
      {canSwitchTheme() ? (
        <Pressable testID="theme-switch" accessibilityRole="button" accessibilityLabel={tokens.isDark ? "Switch to light mode" : "Switch to dark mode"} onPress={() => switchTheme(tokens.isDark)}
          {...({ title: tokens.isDark ? "Light mode (reloads the window)" : "Dark mode (reloads the window)" } as object)}
          style={{ width: 28, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: colors.surface2 }}>
          <Icon name={tokens.isDark ? "Sun" : "Moon"} size={15} color={colors.foreground} />
        </Pressable>
      ) : null}
      {editing ? <ProjectEditDialog theme={props.theme} project={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </View>
  );
}

/** Cmd/Ctrl+J: short or detailed cards, while the board is on screen. */
export function useCardViewKey(visible: boolean): void {
  const mac = isShortcutMac();
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || !visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.code !== "KeyJ" || event.shiftKey || event.altKey || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      toggleCardView();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible, mac]);
}

/** Rename, recolour or delete a tag; with none, start one. */
export function ProjectEditDialog(props: { theme: PluginTheme; project: BoardProject | null; onClose(): void }) {
  const colors = props.theme.colors;
  const projects = useBoardProjects();
  const used = new Set(projects.filter((entry) => entry.id !== props.project?.id).map((entry) => entry.color.toLowerCase()));
  const [name, setName] = useState(props.project?.name ?? "");
  const [color, setColor] = useState<string>(props.project?.color ?? PROJECT_COLORS.find((entry) => !used.has(entry.toLowerCase())) ?? PROJECT_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<{ ok: boolean; error: string | null }>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await work();
    setBusy(false);
    if (result.ok) props.onClose();
    else setError(result.error ?? "Could not save.");
  };
  const save = () => run(() => saveProject({ ...(props.project ? { id: props.project.id } : {}), name: name.trim(), color }));
  const canSave = !busy && name.trim().length > 0;
  return (
    <Modal title={props.project ? "Edit tag" : "New tag"} open onOpenChange={(open) => { if (!open && !busy) props.onClose(); }}>
      <Modal.Content scrollable>
        <View style={{ gap: 14 }} testID="project-edit-dialog">
          <TextInput testID="project-edit-name" accessibilityLabel="Tag name" placeholder="Tag name" value={name} autoFocus
            onChangeText={(value) => { setName(value); setError(null); }} onSubmitEditing={() => { if (canSave) void save(); }} returnKeyType="done"
            style={{ minHeight: 38, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, borderColor: colors.border, color: colors.foreground, backgroundColor: colors.surface0, fontSize: F.base }} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {PROJECT_COLORS.map((entry) => (
              <Pressable key={entry} testID={`project-color-${entry.slice(1)}`} accessibilityRole="button" accessibilityLabel={`Colour ${entry}`} accessibilityState={{ selected: entry === color }} onPress={() => setColor(entry)}
                style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: entry, borderWidth: 2, borderColor: entry === color ? colors.foreground : "transparent", opacity: used.has(entry.toLowerCase()) && entry !== color ? 0.45 : 1 }} />
            ))}
          </View>
          {error ? <Text accessibilityRole="alert" style={{ fontSize: F.sm, color: colors.statusDanger }}>{error}</Text> : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {props.project ? (
              <Pressable testID="project-edit-delete" accessibilityRole="button" accessibilityLabel={confirmDelete ? "Confirm delete" : "Delete tag"} disabled={busy}
                onPress={() => (confirmDelete ? void run(() => removeProject(props.project!.id)) : setConfirmDelete(true))}
                style={{ height: 34, paddingHorizontal: 12, justifyContent: "center", borderRadius: 10, backgroundColor: confirmDelete ? colors.statusDanger : colors.surface2 }}>
                <Text style={{ fontSize: F.base, color: confirmDelete ? "#ffffff" : colors.statusDanger }}>{confirmDelete ? "Delete, its cards keep no tag" : "Delete"}</Text>
              </Pressable>
            ) : null}
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel" disabled={busy} onPress={props.onClose}
              style={{ height: 34, paddingHorizontal: 14, justifyContent: "center", borderRadius: 10, backgroundColor: colors.surface2 }}>
              <Text style={{ fontSize: F.base, color: colors.foreground }}>Cancel</Text>
            </Pressable>
            <Pressable testID="project-edit-save" accessibilityRole="button" accessibilityLabel="Save tag" disabled={!canSave} onPress={() => void save()}
              style={{ height: 34, paddingHorizontal: 14, justifyContent: "center", borderRadius: 10, backgroundColor: colors.accent, opacity: canSave ? 1 : 0.5 }}>
              <Text style={{ fontSize: F.base, color: colors.accentForeground }}>{props.project ? "Save" : "Add"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
