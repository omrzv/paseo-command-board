import React, { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Modal } from "../modal";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F, HOST_LINE } from "../typography";
import { taskTokens } from "../cards/tokens";
import { removeProject, saveProject, useBoardProjects, useProjectCounts } from "../data/checkbacks";
import { toggleCardView, useCardView, setCardView } from "../card-view";
import { PROJECT_COLORS, type BoardProject } from "../../../shared/projects-rpc";
import { isShortcutMac } from "../open-shortcut";

/**
 * This fork: the strip above the lanes. A Short / Detailed switch for the
 * cards (⌘J), and the legend of the board's projects: each one's colour, name
 * and agent count. Pressing a project edits it; "+" starts one.
 */
export function ProjectStrip(props: { theme: PluginTheme; visible: boolean }) {
  const tokens = taskTokens(props.theme);
  const colors = props.theme.colors;
  const projects = useBoardProjects();
  const counts = useProjectCounts();
  const view = useCardView();
  const [editing, setEditing] = useState<BoardProject | "new" | null>(null);
  const mac = isShortcutMac();

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || !props.visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.code !== "KeyJ" || event.shiftKey || event.altKey || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      toggleCardView();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [props.visible, mac]);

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
        {projects.map((project) => (
          <Pressable key={project.id} testID={`project-chip-${project.id}`} accessibilityRole="button" accessibilityLabel={`Edit project ${project.name}`} onPress={() => setEditing(project)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 9, borderRadius: 13, backgroundColor: withAlpha(project.color, tokens.isDark ? 0.2 : 0.14), borderWidth: 1, borderColor: withAlpha(project.color, 0.55) }}>
            <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: project.color }} />
            <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.foreground, fontWeight: "600" }}>{project.name}</Text>
            <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.foregroundMuted }}>{counts.get(project.id) ?? 0}</Text>
          </Pressable>
        ))}
        <Pressable testID="project-chip-new" accessibilityRole="button" accessibilityLabel="New project" onPress={() => setEditing("new")}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 26, paddingHorizontal: 9, borderRadius: 13, borderWidth: 1, borderStyle: "dashed", borderColor: tokens.card.border }}>
          <Icon name="Plus" size={13} color={colors.foregroundMuted} />
          <Text style={{ fontSize: F.sm, lineHeight: HOST_LINE.sm, color: colors.foregroundMuted }}>{projects.length ? "Project" : "Add a project to colour cards"}</Text>
        </Pressable>
      </View>
      {editing ? <ProjectEditDialog theme={props.theme} project={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </View>
  );
}

/** Rename, recolour or delete a project; with no project, start one. */
function ProjectEditDialog(props: { theme: PluginTheme; project: BoardProject | null; onClose(): void }) {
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
    <Modal title={props.project ? "Edit project" : "New project"} open onOpenChange={(open) => { if (!open && !busy) props.onClose(); }}>
      <Modal.Content scrollable>
        <View style={{ gap: 14 }} testID="project-edit-dialog">
          <TextInput testID="project-edit-name" accessibilityLabel="Project name" placeholder="Project name" value={name} autoFocus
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
              <Pressable testID="project-edit-delete" accessibilityRole="button" accessibilityLabel={confirmDelete ? "Confirm delete" : "Delete project"} disabled={busy}
                onPress={() => (confirmDelete ? void run(() => removeProject(props.project!.id)) : setConfirmDelete(true))}
                style={{ height: 34, paddingHorizontal: 12, justifyContent: "center", borderRadius: 10, backgroundColor: confirmDelete ? colors.statusDanger : colors.surface2 }}>
                <Text style={{ fontSize: F.base, color: confirmDelete ? "#ffffff" : colors.statusDanger }}>{confirmDelete ? "Delete, its cards keep no project" : "Delete"}</Text>
              </Pressable>
            ) : null}
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel" disabled={busy} onPress={props.onClose}
              style={{ height: 34, paddingHorizontal: 14, justifyContent: "center", borderRadius: 10, backgroundColor: colors.surface2 }}>
              <Text style={{ fontSize: F.base, color: colors.foreground }}>Cancel</Text>
            </Pressable>
            <Pressable testID="project-edit-save" accessibilityRole="button" accessibilityLabel="Save project" disabled={!canSave} onPress={() => void save()}
              style={{ height: 34, paddingHorizontal: 14, justifyContent: "center", borderRadius: 10, backgroundColor: colors.accent, opacity: canSave ? 1 : 0.5 }}>
              <Text style={{ fontSize: F.base, color: colors.accentForeground }}>{props.project ? "Save" : "Add"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
