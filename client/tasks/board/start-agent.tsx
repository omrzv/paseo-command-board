import React, { useEffect, useMemo, useState } from "react";
import { Pressable, TextInput, View, type TextStyle, Platform } from "react-native";
import { SheetTextInput } from "../../components/sheet-text-input";
import type { PaseoApi } from "@getpaseo/client";
import { useRpc } from "@getpaseo/plugin/client";
import { boardProvidersRpc } from "../../../shared/providers-rpc";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Modal } from "../modal";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, TasksTypography, HOST_FONT as F } from "../typography";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import type { Todo } from "../../../shared/todos-rpc";
import { agentPrompt } from "./todo-model";

const INPUT = { outlineStyle: "none" } as unknown as TextStyle;

/** `key` tells projects apart in the list; `projectId` is what the daemon knows them by (the key is "host:server:path"). */
type Project = { key: string; projectId: string | null; name: string; rootPath: string; kind: "directory" | "git" | "non_git" };
type Model = { id: string; label: string; thinking: Array<{ id: string; label: string }>; defaultThinking: string | null; isDefault: boolean };
type Provider = { id: string; label: string; models: Model[]; modes: Array<{ id: string; label: string }>; defaultMode: string | null };

/** A slug for a worktree's folder and branch: lower case words joined by dashes. */
export function worktreeSlug(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";
}

/**
 * Starts an agent from one of My tasks: pick the project, a name for the new
 * workspace (a git project can branch off into a worktree), the provider,
 * model, thinking and mode, read and edit the first message (the task, its
 * notes, links and Slack origin), add more context, and start.
 */
type SnapshotEntry = Awaited<ReturnType<PaseoApi["providers"]["snapshot"]>>["entries"][number];

/**
 * The providers with their models. Paseo finds providers lazily, so a snapshot taken
 * too early has no models yet: wait for discovery (where the host can), then ask a
 * ready provider that still lists none for its models directly.
 */
async function readyProviders(paseo: PaseoApi, fromServer?: () => Promise<{ entries: unknown[] }>): Promise<SnapshotEntry[]> {
  const entries = await readyProvidersHere(paseo).catch(() => [] as SnapshotEntry[]);
  const usable = (list: SnapshotEntry[]) => list.some((entry) => entry.enabled !== false && entry.status === "ready" && (entry.models?.length ?? 0) > 0);
  if (usable(entries) || !fromServer) return entries;
  // The app's copy of the API can come back without models; the plugin's server reads the daemon directly.
  const served = await fromServer().then((result) => result.entries as SnapshotEntry[], () => [] as SnapshotEntry[]);
  return usable(served) ? served : entries;
}

async function readyProvidersHere(paseo: PaseoApi): Promise<SnapshotEntry[]> {
  const api = paseo.providers;
  const result = typeof api.waitForReady === "function"
    ? await api.waitForReady({ timeoutMs: 15_000 }).catch(() => api.snapshot())
    : await api.snapshot();
  return Promise.all(result.entries.map(async (entry) => {
    if (entry.enabled === false || entry.status !== "ready" || (entry.models?.length ?? 0) > 0 || typeof api.listModels !== "function") return entry;
    try {
      const listed = await api.listModels(entry.provider);
      return listed.models?.length ? { ...entry, models: listed.models } as SnapshotEntry : entry;
    } catch {
      return entry;
    }
  }));
}

export function StartAgentDialog(props: {
  /** Without one it is "New workspace": the first message is optional, and empty makes the workspace alone. */
  todo?: Todo;
  paseo: PaseoApi;
  theme: PluginTheme;
  onClose(): void;
  onStarted(agentId: string | null, workspaceId: string): void;
}) {
  const fromTask = props.todo !== undefined;
  const tokens = taskTokens(props.theme);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [name, setName] = useState(props.todo?.title.slice(0, 60) ?? "");
  const [worktree, setWorktree] = useState(true);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [thinkingId, setThinkingId] = useState<string | null>(null);
  const [modeId, setModeId] = useState<string | null>(null);
  const [message, setMessage] = useState(() => (props.todo ? agentPrompt(props.todo, "") : ""));
  const [extra, setExtra] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const providersNow = useRpc(boardProvidersRpc);
  useEffect(() => {
    let live = true;
    void Promise.all([props.paseo.projects.list(), readyProviders(props.paseo, typeof providersNow === "function" ? () => providersNow({}) : undefined)]).then(([projectList, snapshot]) => {
      if (!live) return;
      const found: Project[] = (projectList.projects ?? []).map((project) => ({
        key: project.projectKey ?? project.projectId,
        projectId: project.projectId ?? null,
        name: project.projectCustomName || project.projectDisplayName,
        rootPath: project.projectRootPath,
        kind: project.projectKind,
      })).sort((left, right) => left.name.localeCompare(right.name));
      const ready: Provider[] = snapshot
        .filter((entry) => entry.enabled !== false && entry.status === "ready" && (entry.models?.length ?? 0) > 0)
        .map((entry) => ({
          id: entry.provider,
          label: entry.label ?? entry.provider,
          models: (entry.models ?? []).filter((model) => model.isSelectable !== false).map((model) => ({
            id: model.id,
            label: model.label,
            thinking: (model.thinkingOptions ?? []).map((option) => ({ id: option.id, label: option.label })),
            defaultThinking: model.defaultThinkingOptionId ?? model.thinkingOptions?.find((option) => option.isDefault)?.id ?? null,
            isDefault: model.isDefault === true,
          })),
          modes: (entry.modes ?? []).map((mode) => ({ id: mode.id, label: mode.label })),
          defaultMode: entry.defaultModeId ?? null,
        }));
      setProjects(found);
      setProviders(ready);
      setProjectKey((current) => current ?? found[0]?.key ?? null);
      const provider = ready.find((entry) => entry.id === "claude") ?? ready[0];
      if (provider) pickProvider(provider);
    }, (caught: unknown) => {
      if (live) setLoadError(caught instanceof Error ? caught.message : String(caught));
    });
    return () => { live = false; };
  }, [props.paseo]);

  function pickProvider(provider: Provider) {
    setProviderId(provider.id);
    const model = provider.models.find((entry) => entry.isDefault) ?? provider.models[0];
    setModelId(model?.id ?? null);
    setThinkingId(model?.defaultThinking ?? null);
    setModeId(provider.defaultMode ?? provider.modes[0]?.id ?? null);
  }

  const project = projects?.find((entry) => entry.key === projectKey) ?? null;
  const provider = providers?.find((entry) => entry.id === providerId) ?? null;
  const model = provider?.models.find((entry) => entry.id === modelId) ?? null;
  const prompt = useMemo(() => (extra.trim() ? `${message.trim()}\n\nAdditional context:\n${extra.trim()}` : message.trim()), [message, extra]);
  const withAgent = prompt.length > 0;
  const canStart = !!project && name.trim().length > 0 && (withAgent ? !!provider && !!model : !fromTask) && !starting;

  const start = async () => {
    if (!canStart || !project) return;
    setStarting(true);
    setError(null);
    try {
      const title = name.trim();
      const workspace = await props.paseo.workspaces.create({
        title,
        source: project.kind === "git" && worktree
          ? { kind: "worktree", cwd: project.rootPath, ...(project.projectId ? { projectId: project.projectId } : {}), action: "branch-off", worktreeSlug: worktreeSlug(title) }
          : { kind: "directory", path: project.rootPath, ...(project.projectId ? { projectId: project.projectId } : {}) },
      });
      if (!withAgent || !provider || !model) {
        props.onStarted(null, workspace.id);
        return;
      }
      const agent = await workspace.agents.create({
        config: {
          provider: `${provider.id}/${model.id}`,
          ...(modeId ? { modeId } : {}),
          ...(thinkingId ? { thinkingOptionId: thinkingId } : {}),
        },
        prompt,
        title,
      });
      props.onStarted(agent.id, workspace.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setStarting(false);
    }
  };

  return (
    <Modal title={fromTask ? "Start an agent from this task" : "New workspace"} open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 14, ...(Platform.OS === "web" ? { minWidth: 520 } : { width: "100%" }) }}>
        <TasksTypography theme={props.theme}>
          <View style={{ gap: 14 }}>
            {loadError ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{loadError}</Text> : null}
            {projects === null || providers === null ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>Loading projects and models…</Text> : (
              <>
                <Field label="Project" tokens={tokens}>
                  <Chips tokens={tokens} value={projectKey} onChange={setProjectKey} options={projects.map((entry) => ({ id: entry.key, label: entry.name, hint: entry.rootPath }))} />
                </Field>
                <Field label="New workspace" tokens={tokens}>
                  <SheetTextInput value={name} onChangeText={setName} placeholder="Workspace name" placeholderTextColor={tokens.foregroundMuted}
                    style={[boxStyle(tokens), { height: 36 }, INPUT]} />
                  {project?.kind === "git" ? (
                    <Chips tokens={tokens} value={worktree ? "worktree" : "folder"} onChange={(value) => setWorktree(value === "worktree")}
                      options={[{ id: "worktree", label: `New branch and worktree (${worktreeSlug(name)})` }, { id: "folder", label: "In the project folder" }]} />
                  ) : project ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{`In ${project.rootPath}`}</Text> : null}
                </Field>
                <Field label="Agent" tokens={tokens}>
                  {providers.length === 0 ? <Text testID="start-agent-no-providers" style={{ fontSize: F.sm, color: tokens.danger }}>No agent is ready: Paseo found no provider with models. Check Settings › Providers, then open this again.</Text> : null}
                  <Chips tokens={tokens} value={providerId} onChange={(id) => { const next = providers.find((entry) => entry.id === id); if (next) pickProvider(next); }}
                    options={providers.map((entry) => ({ id: entry.id, label: entry.label }))} />
                  {provider ? <Chips tokens={tokens} value={modelId} onChange={(id) => { setModelId(id); setThinkingId(provider.models.find((entry) => entry.id === id)?.defaultThinking ?? null); }}
                    options={provider.models.map((entry) => ({ id: entry.id, label: entry.label }))} /> : null}
                </Field>
                {model && model.thinking.length > 0 ? (
                  <Field label="Thinking" tokens={tokens}>
                    <Chips tokens={tokens} value={thinkingId} onChange={setThinkingId} options={model.thinking} />
                  </Field>
                ) : null}
                {provider && provider.modes.length > 0 ? (
                  <Field label="Mode" tokens={tokens}>
                    <Chips tokens={tokens} value={modeId} onChange={setModeId} options={provider.modes} />
                  </Field>
                ) : null}
                <Field label={fromTask ? "First message (from the task)" : "First message (optional: leave empty to just open the workspace)"} tokens={tokens}>
                  <SheetTextInput value={message} onChangeText={setMessage} multiline placeholder={fromTask ? undefined : "What should the agent do?"} placeholderTextColor={tokens.foregroundMuted} style={[boxStyle(tokens), { minHeight: 120, maxHeight: 260, textAlignVertical: "top" }, INPUT]} />
                </Field>
                {fromTask ? <Field label="More context" tokens={tokens}>
                  <SheetTextInput value={extra} onChangeText={setExtra} multiline placeholder="Anything else the agent should know or do…" placeholderTextColor={tokens.foregroundMuted}
                    style={[boxStyle(tokens), { minHeight: 70, textAlignVertical: "top" }, INPUT]} />
                </Field> : null}
              </>
            )}
            {error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{error}</Text> : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Pressable accessibilityRole="button" onPress={props.onClose} style={{ height: 34, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: tokens.card.border, justifyContent: "center" }}>
                <Text style={{ fontSize: F.sm, color: tokens.foreground }}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={withAgent ? "Start agent" : "Create workspace"} disabled={!canStart} onPress={() => { void start(); }} testID="start-agent-submit"
                style={{ height: 34, paddingHorizontal: 16, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: tokens.accent, opacity: canStart ? 1 : 0.45 }}>
                <Icon name={starting ? "Loader" : withAgent ? "Play" : "FolderPlus"} size={14} color="#ffffff" />
                <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>{starting ? "Starting…" : withAgent ? "Start agent" : "Create workspace"}</Text>
              </Pressable>
            </View>
          </View>
        </TasksTypography>
      </Modal.Content>
    </Modal>
  );
}

function boxStyle(tokens: TaskTokens): TextStyle {
  return { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: tokens.card.border, fontSize: F.sm, color: tokens.foreground, backgroundColor: tokens.card.background };
}

function Field(props: { label: string; tokens: TaskTokens; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: F.sm, fontWeight: "600", color: props.tokens.foregroundMuted }}>{props.label}</Text>
      {props.children}
    </View>
  );
}

function Chips(props: { tokens: TaskTokens; value: string | null; onChange(id: string): void; options: Array<{ id: string; label: string; hint?: string }> }) {
  const { tokens } = props;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {props.options.map((option) => {
        const selected = option.id === props.value;
        return (
          <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityHint={option.hint} onPress={() => props.onChange(option.id)}
            style={{ height: 28, paddingHorizontal: 10, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: selected ? tokens.accent : tokens.card.border, backgroundColor: selected ? withAlpha(tokens.accent, 0.14) : "transparent" }}>
            <Text style={{ fontSize: F.sm, color: selected ? tokens.accentText : tokens.foreground, fontWeight: selected ? "600" : "400" }}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
