import React, { useState } from "react";
import { Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { Modal } from "../modal";
import { TaskText as Text, TasksTypography, HOST_FONT as F, HOST_LINE, taskControlHeight, useTasksFontScale } from "../typography";
import { assignProject, saveProject, useAgentProject, useBoardProjects } from "../data/checkbacks";

/**
 * This fork: the card menu's "Project…": move the agent to one of the board's
 * projects, take it out of any, or start a new project and move it there.
 */
export function ProjectDialog(props: { agentId: string; title: string; theme: PluginTheme; onClose(): void }) {
  const projects = useBoardProjects();
  const current = useAgentProject(props.agentId);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scale = useTasksFontScale();
  const colors = props.theme.colors;

  const run = async (work: () => Promise<{ ok: boolean; error: string | null }>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await work();
    setBusy(false);
    if (result.ok) props.onClose();
    else setError(result.error ?? "Could not save.");
  };
  const pick = (projectId: string | null) => run(() => assignProject(props.agentId, projectId));
  const create = () => run(async () => {
    const made = await saveProject({ name: name.trim() });
    if (!made.ok || !("project" in made) || !made.project) return { ok: false, error: made.error ?? "Could not make the project." };
    return assignProject(props.agentId, made.project.id);
  });

  const row = (key: string, label: string, color: string | null, on: boolean, onPress: () => void) => (
    <Pressable key={key} testID={`project-pick-${key}`} accessibilityRole="menuitem" accessibilityLabel={label} accessibilityState={{ selected: on, disabled: busy }} disabled={busy} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: taskControlHeight(34, scale), paddingHorizontal: 10, borderRadius: 8, backgroundColor: pressed || on ? colors.surface2 : "transparent" })}>
      <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: color ?? "transparent", borderWidth: color ? 0 : 1, borderColor: colors.border }} />
      <Text style={{ flex: 1, fontSize: F.base, lineHeight: HOST_LINE.base, color: color ?? colors.foregroundMuted, fontWeight: color ? "600" : "400" }}>{label}</Text>
      {on ? <Icon name="Check" size={16} color={colors.foreground} /> : null}
    </Pressable>
  );

  return (
    <Modal title={`Project · ${props.title}`} open onOpenChange={(open) => { if (!open && !busy) props.onClose(); }}>
      <Modal.Content scrollable>
        <TasksTypography theme={props.theme}>
          <View style={{ gap: 4 }} testID="project-dialog">
            {projects.map((project) => row(project.id, project.name, project.color, current?.id === project.id, () => void pick(project.id)))}
            {row("none", "No project", null, !current, () => void pick(null))}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
              <TextInput
                testID="project-new-input"
                accessibilityLabel="New project"
                placeholder="New project, press Enter"
                value={name}
                onChangeText={(value) => { setName(value); setError(null); }}
                editable={!busy}
                autoFocus={projects.length === 0}
                returnKeyType="done"
                onSubmitEditing={() => { if (name.trim()) void create(); }}
                style={{ flex: 1, minHeight: taskControlHeight(36, scale), paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, borderColor: colors.border, color: colors.foreground, backgroundColor: colors.surface0, fontSize: Math.round(F.base * scale) }}
              />
              <Pressable testID="project-new-save" accessibilityRole="button" accessibilityLabel="Add project" disabled={busy || !name.trim()} onPress={() => void create()}
                style={{ minHeight: taskControlHeight(36, scale), paddingHorizontal: 14, justifyContent: "center", borderRadius: 8, backgroundColor: colors.accent, opacity: busy || !name.trim() ? 0.5 : 1 }}>
                <Text style={{ fontSize: F.base, lineHeight: HOST_LINE.base, color: colors.accentForeground }}>Add</Text>
              </Pressable>
            </View>
            {error ? <Text accessibilityRole="alert" style={{ fontSize: F.sm, color: colors.statusDanger }}>{error}</Text> : null}
          </View>
        </TasksTypography>
      </Modal.Content>
    </Modal>
  );
}
