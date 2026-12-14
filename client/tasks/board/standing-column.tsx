import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { withAlpha } from "../../components/theme-tokens";
import { selectionColorProps } from "../../components/text-selection";
import { useCopy } from "../../ui/use-copy";
import { TaskText as Text, HOST_FONT as F, TASK_MONO as MONO } from "../typography";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import {
  routinesListRpc, routinesRunNowRpc, routinesSetEnabledRpc, skillsListRpc, skillsReviewRpc, specialistsListRpc, specialistsOpenRpc, specialistsPauseRpc,
  type RoutineView, type SkillView, type Specialist, type Trigger,
} from "../../../shared/standing-rpc";

const COLLAPSED_WIDTH = 40;
const REFRESH_MS = 30_000;

export function triggerText(trigger: Trigger): string {
  if (trigger.kind === "every") return trigger.minutes % 60 === 0 ? `every ${trigger.minutes / 60} h` : `every ${trigger.minutes} min`;
  if (trigger.kind === "cron") return `cron ${trigger.expression}`;
  return trigger.debounceSeconds ? `webhook · folds ${trigger.debounceSeconds}s` : "webhook";
}

/** Skills waiting for the person: a proposal, or an approved file changed since. */
export function skillsWaiting(skills: readonly SkillView[]): number {
  return skills.filter((skill) => skill.pending || (skill.status === "approved" && !skill.active)).length;
}

/**
 * Standing work beside the lanes, folded by default: the person's specialists
 * (Open, Pause), their routines (Run now, on/off, copy a webhook's URL) and the
 * skills agents proposed with /learn (Approve, Reject, Retire). The fold shows
 * how many skills wait for review. Definitions are added with `bin/board.mjs`.
 */
export function StandingColumn(props: { /** This fork: folded state from the board, which stacks folded panels in one rail. */ collapsed?: boolean; onCollapsedChange?(collapsed: boolean): void; theme: PluginTheme; width: number; visible: boolean; fill?: boolean; onOpenAgent?(agentId: string): void }) {
  const tokens = taskTokens(props.theme);
  const listSpecialists = useRpc(specialistsListRpc);
  const listRoutines = useRpc(routinesListRpc);
  const listSkills = useRpc(skillsListRpc);
  const openSpecialist = useRpc(specialistsOpenRpc);
  const pauseSpecialist = useRpc(specialistsPauseRpc);
  const runRoutine = useRpc(routinesRunNowRpc);
  const enableRoutine = useRpc(routinesSetEnabledRpc);
  const reviewSkill = useRpc(skillsReviewRpc);
  const rpc = useRef({ listSpecialists, listRoutines, listSkills, openSpecialist, pauseSpecialist, runRoutine, enableRoutine, reviewSkill });
  rpc.current = { listSpecialists, listRoutines, listSkills, openSpecialist, pauseSpecialist, runRoutine, enableRoutine, reviewSkill };

  const [specialists, setSpecialists] = useState<Specialist[] | null>(null);
  const [routines, setRoutines] = useState<RoutineView[]>([]);
  const [listener, setListener] = useState<{ listening: string | null; error: string | null }>({ listening: null, error: null });
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [ownCollapsed, setOwnCollapsed] = useState(true);
  const collapsed = props.collapsed ?? ownCollapsed;
  const setCollapsed = props.onCollapsedChange ?? setOwnCollapsed;
  const docked = props.collapsed !== undefined;
  const [openSkill, setOpenSkill] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void rpc.current.listSpecialists({}).then((result) => { if (Array.isArray(result?.specialists)) setSpecialists(result.specialists); }, () => setSpecialists((current) => current ?? []));
    void rpc.current.listRoutines({}).then((result) => {
      if (!Array.isArray(result?.routines)) return;
      setRoutines(result.routines);
      setListener({ listening: result.listening, error: result.error });
    }, () => undefined);
    void rpc.current.listSkills({}).then((result) => { if (Array.isArray(result?.skills)) setSkills(result.skills); }, () => undefined);
  }, []);
  useEffect(() => {
    if (!props.visible) return;
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, props.visible, collapsed]);
  const fail = (error: unknown) => setNote(error instanceof Error ? error.message : String(error));
  const done = (result: { ok: boolean; error?: string | null; note?: string }) => { setNote(result.ok ? (result.note ?? null) : (result.error ?? result.note ?? "Failed")); refresh(); };

  if (specialists === null) return null;
  const waiting = skillsWaiting(skills);

  if (collapsed && !props.fill) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`Show specialists${waiting ? `, ${waiting} skills to review` : ""}`} onPress={() => setCollapsed(false)} testID="standing-column-collapsed"
        style={docked ? { width: COLLAPSED_WIDTH, alignItems: "center", paddingVertical: 6, gap: 4 } : { width: COLLAPSED_WIDTH, alignItems: "center", paddingTop: 12, gap: 8, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
        <Icon name="Bot" size={18} color={tokens.foregroundMuted} />
        {waiting > 0 ? <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.accentText }}>{waiting}</Text> : null}
      </Pressable>
    );
  }

  return (
    <View testID="standing-column" style={props.fill ? { flex: 1, minHeight: 0, paddingLeft: 12, paddingTop: 4 } : { width: props.width, paddingLeft: 12, paddingTop: 4, borderRightWidth: 1, borderRightColor: tokens.card.border }}>
      <View style={{ height: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 8 }}>
        <Icon name="Bot" size={16} color={tokens.foregroundMuted} />
        <Text style={{ fontSize: F.base, fontWeight: "600", color: tokens.foreground }}>Specialists</Text>
        <View style={{ flex: 1 }} />
        <SmallButton icon="RefreshCw" label="Refresh" tokens={tokens} onPress={refresh} />
        {props.fill ? null : <SmallButton icon="PanelLeftClose" label="Collapse" tokens={tokens} onPress={() => setCollapsed(true)} />}
      </View>
      {note ? <Text testID="standing-note" style={{ fontSize: F.sm, color: tokens.foregroundMuted, paddingRight: 8, paddingBottom: 6 }}>{note}</Text> : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 5, paddingRight: 8, paddingBottom: 16 }}>
        {specialists.length === 0 ? <Muted tokens={tokens}>No specialists yet. Add one: node bin/board.mjs specialists add &lt;slug&gt; --name "…"</Muted> : null}
        {specialists.map((specialist) => (
          <Row key={specialist.slug} tokens={tokens} testID={`specialist-${specialist.slug}`} dot={specialist.paused ? tokens.foregroundMuted : specialist.agentId ? tokens.success : withAlpha(tokens.foreground, 0.2)}
            title={specialist.name} subtitle={specialist.paused ? "paused" : specialist.description || (specialist.agentId ? "started" : "not started")}>
            <SmallButton icon="MessageSquare" label={`Open ${specialist.name}`} tokens={tokens}
              onPress={() => { void rpc.current.openSpecialist({ slug: specialist.slug }).then((result) => { if (result.ok && result.agentId) props.onOpenAgent?.(result.agentId); done(result); }, fail); }} />
            <SmallButton icon={specialist.paused ? "Play" : "Pause"} label={specialist.paused ? "Resume" : "Pause"} tokens={tokens}
              onPress={() => { void rpc.current.pauseSpecialist({ slug: specialist.slug, paused: !specialist.paused }).then(done, fail); }} />
          </Row>
        ))}

        <Heading tokens={tokens}>Routines</Heading>
        {listener.error ? <Text style={{ fontSize: F.sm, color: tokens.danger }}>{listener.error}</Text> : null}
        {routines.length === 0 ? <Muted tokens={tokens}>None. node bin/board.mjs routines add …</Muted> : null}
        {routines.map((routine) => {
          const last = routine.runs[0];
          return (
            <Row key={routine.id} tokens={tokens} testID={`routine-${routine.id}`} dot={!routine.enabled ? tokens.foregroundMuted : last && !last.ok ? tokens.danger : tokens.success}
              title={routine.name} subtitle={`${triggerText(routine.trigger)}${last ? ` · ${last.ok ? "ok" : "failed"}: ${last.note}` : ""}`}>
              {routine.webhookUrl ? <CopyUrlButton url={routine.webhookUrl} tokens={tokens} onCopied={() => setNote("Webhook URL copied (works from this computer only).")} /> : null}
              <SmallButton icon="Play" label="Run now" tokens={tokens} onPress={() => { void rpc.current.runRoutine({ id: routine.id }).then(done, fail); }} />
              <SmallButton icon={routine.enabled ? "ToggleRight" : "ToggleLeft"} label={routine.enabled ? "Turn off" : "Turn on"} tokens={tokens}
                onPress={() => { void rpc.current.enableRoutine({ id: routine.id, enabled: !routine.enabled }).then(done, fail); }} />
            </Row>
          );
        })}

        <Heading tokens={tokens}>{waiting ? `Skills · ${waiting} to review` : "Skills"}</Heading>
        {skills.length === 0 ? <Muted tokens={tokens}>None yet. Tell an agent /learn after a task.</Muted> : null}
        {skills.map((skill) => {
          const open = openSkill === skill.slug;
          const state = skill.pending ? "proposal" : skill.active ? "active" : skill.status === "approved" ? "changed: off" : skill.status;
          return (
            <View key={skill.slug} testID={`skill-${skill.slug}`}>
              <Row tokens={tokens} dot={skill.active ? tokens.success : skill.pending || skill.status === "approved" ? tokens.status.warning : tokens.foregroundMuted}
                title={skill.name} subtitle={`${state} · ${skill.description}`} onPress={() => setOpenSkill(open ? null : skill.slug)}>
                {skill.pending || (skill.status === "approved" && !skill.active) ? (
                  <SmallButton icon="Check" label="Approve" tokens={tokens} onPress={() => { void rpc.current.reviewSkill({ slug: skill.slug, action: "approve" }).then(done, fail); }} />
                ) : null}
                {skill.pending ? <SmallButton icon="X" label="Reject" tokens={tokens} onPress={() => { void rpc.current.reviewSkill({ slug: skill.slug, action: "reject" }).then(done, fail); }} /> : null}
                {!skill.pending && skill.active ? <SmallButton icon="Archive" label="Retire" tokens={tokens} onPress={() => { void rpc.current.reviewSkill({ slug: skill.slug, action: "retire" }).then(done, fail); }} /> : null}
              </Row>
              {open ? (
                <Text selectable {...selectionColorProps()} style={{ fontSize: F.sm - 1, fontFamily: MONO, color: tokens.foreground, padding: 8, marginTop: 3, borderRadius: 6, backgroundColor: withAlpha(tokens.foreground, 0.05) }}>
                  {skill.body}
                </Text>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

function Heading(props: { tokens: TaskTokens; children: React.ReactNode }) {
  return <Text style={{ fontSize: F.sm, fontWeight: "600", color: props.tokens.foregroundMuted, marginTop: 10 }}>{props.children}</Text>;
}

function Muted(props: { tokens: TaskTokens; children: React.ReactNode }) {
  return <Text style={{ fontSize: F.sm, color: props.tokens.foregroundMuted, paddingVertical: 4 }}>{props.children}</Text>;
}

function Row(props: { tokens: TaskTokens; title: string; subtitle: string; dot: string; testID?: string; onPress?(): void; children?: React.ReactNode }) {
  const { tokens } = props;
  const body = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: props.dot }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{props.title}</Text>
        <Text numberOfLines={2} style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>{props.subtitle}</Text>
      </View>
      {props.children}
    </View>
  );
  return (
    <View testID={props.testID} style={{ borderRadius: 9, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: tokens.card.background, paddingHorizontal: 8, paddingVertical: 6 }}>
      {props.onPress ? <Pressable accessibilityRole="button" onPress={props.onPress}>{body}</Pressable> : body}
    </View>
  );
}

function CopyUrlButton(props: { url: string; tokens: TaskTokens; onCopied(): void }) {
  const { copy } = useCopy();
  return <SmallButton icon="Link" label="Copy webhook URL" tokens={props.tokens} onPress={() => { copy(props.url); props.onCopied(); }} />;
}

function SmallButton(props: { icon: string; label: string; tokens: TaskTokens; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} hitSlop={4}
      style={{ width: 26, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={13} color={props.tokens.foregroundMuted} />
    </Pressable>
  );
}
