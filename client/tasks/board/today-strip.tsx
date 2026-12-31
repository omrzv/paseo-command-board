import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, View, type TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Modal } from "../modal";
import { withAlpha } from "../../components/theme-tokens";
import { openLink } from "../../components/open-link";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import { LinkedText } from "../cards/linked-text";
import { keysChanged } from "./keys-events";
import { newLook } from "../look";
import { tipProps } from "../cards/card-hints";
import { dayBlocks, dayRange } from "./day-line-model";
import { type CalendarStatus, type Meeting, calendarConnectRpc, calendarTodayRpc } from "../../../shared/calendar-rpc";
import { type Member, type TeamTask, memberColor, teamListRpc } from "../../../shared/team-rpc";

const POLL_MS = 2 * 60_000;
const TICK_MS = 30_000;
const INPUT = { outlineStyle: "none" } as unknown as TextStyle;
const HOUR = 3_600_000;

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

function dayBounds(now: number): { start: number; end: number } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return { start: start.getTime(), end: start.getTime() + 24 * HOUR };
}

/** The meeting on now, else the next one today or tomorrow; all-day ones never count. */
export function currentOrNext(meetings: Meeting[], now: number): { meeting: Meeting; now: boolean } | null {
  const timed = meetings.filter((meeting) => !meeting.allDay && meeting.end > now);
  const on = timed.find((meeting) => meeting.start <= now);
  if (on) return { meeting: on, now: true };
  return timed[0] ? { meeting: timed[0], now: false } : null;
}

/** "In 12 min", "In 1 h 20", or tomorrow's time. */
export function untilText(start: number, now: number): string {
  const minutes = Math.max(0, Math.round((start - now) / 60_000));
  if (start >= dayBounds(now).end) return `Tomorrow ${clock(start)}`;
  if (minutes < 60) return `In ${minutes} min`;
  return `In ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60}` : ""}`;
}

/** The team member a meeting is with, by name or by the email's first part. */
export function memberIn(meeting: Meeting, members: Member[]): Member | null {
  for (const member of members) {
    const full = member.name.toLowerCase().trim();
    const first = full.split(/\s+/)[0] ?? "";
    for (const attendee of meeting.attendees) {
      const name = attendee.name.toLowerCase();
      const local = attendee.email.split("@")[0] ?? "";
      if ((full && name.includes(full)) || (first.length >= 3 && (name.split(/\s+/)[0] === first || local.startsWith(first)))) return member;
    }
  }
  return null;
}

/** Side-by-side rows for overlapping meetings: each gets the first row free at its start (at most 3). */
export function stackRows(meetings: Meeting[]): Map<string, { row: number; rows: number }> {
  const out = new Map<string, { row: number; rows: number }>();
  let group: Meeting[] = [];
  let groupEnd = 0;
  const close = () => {
    const ends: number[] = [];
    const rows = new Map<string, number>();
    for (const meeting of group) {
      let row = ends.findIndex((end) => end <= meeting.start);
      if (row < 0) { row = ends.length; ends.push(meeting.end); } else ends[row] = meeting.end;
      rows.set(meeting.id, Math.min(row, 2));
    }
    const count = Math.min(Math.max(ends.length, 1), 3);
    for (const meeting of group) out.set(meeting.id, { row: rows.get(meeting.id)!, rows: count });
    group = [];
  };
  for (const meeting of meetings) {
    if (group.length && meeting.start >= groupEnd) close();
    group.push(meeting);
    groupEnd = Math.max(groupEnd, meeting.end);
  }
  if (group.length) close();
  return out;
}

function useCalendar(visible: boolean) {
  const todayNow = useRpc(calendarTodayRpc);
  const teamNow = useRpc(teamListRpc);
  const rpc = useRef({ today: todayNow, team: teamNow });
  rpc.current = { today: todayNow, team: teamNow };
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [team, setTeam] = useState<{ members: Member[]; tasks: TeamTask[] }>({ members: [], tasks: [] });
  const [now, setNow] = useState(Date.now());
  const refresh = useCallback((force = false) => {
    void rpc.current.today(force ? { refresh: true } : {}).then((result) => {
      if (!result?.status) return;
      setStatus(result.status);
      setMeetings(Array.isArray(result.meetings) ? result.meetings : []);
    }, () => undefined);
    void rpc.current.team({}).then((result) => { if (Array.isArray(result?.members)) setTeam({ members: result.members, tasks: result.tasks }); }, () => undefined);
  }, []);
  useEffect(() => {
    if (!visible) return;
    refresh();
    const poll = setInterval(refresh, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [visible, refresh]);
  return { status, meetings, team, now, refresh };
}

/**
 * Today's meetings as a thin timeline across the top of the board, with the
 * meeting on now or next and its Join link. Read from the calendar's private
 * iCal address, kept in the Keys panel.
 */
export function TodayStrip(props: { theme: PluginTheme; visible: boolean }) {
  const tokens = taskTokens(props.theme);
  const { status, meetings, team, now, refresh } = useCalendar(props.visible);
  const [folded, setFolded] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [picked, setPicked] = useState<Meeting | null>(null);
  if (status === null || hidden) return null;
  if (!status.connected) return <ConnectStrip tokens={tokens} onConnected={() => refresh(true)} onHide={() => setHidden(true)} />;

  const { start: dayStart, end: dayEnd } = dayBounds(now);
  const today = meetings.filter((meeting) => meeting.start < dayEnd && meeting.end > dayStart);
  const timed = today.filter((meeting) => !meeting.allDay);
  const allDay = today.filter((meeting) => meeting.allDay);
  const focus = currentOrNext(meetings, now);
  const colorOf = (meeting: Meeting) => {
    const member = memberIn(meeting, team.members);
    return member ? memberColor(member, tokens.isDark) : tokens.accent;
  };

  const details = (
    <Modal title={picked?.title ?? ""} open={picked !== null} onOpenChange={(open) => !open && setPicked(null)}>
      <Modal.Content>
        {picked ? <MeetingDetails meeting={picked} tokens={tokens} team={team} now={now} /> : null}
      </Modal.Content>
    </Modal>
  );
  if (newLook()) {
    return (
      <>
        <DayLine meetings={timed} allDay={allDay} now={now} dayStart={dayStart} dayEnd={dayEnd} focus={focus} error={status.error} tokens={tokens} onPick={setPicked} />
        {details}
      </>
    );
  }

  const next = focus ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
      <Pressable accessibilityRole="button" onPress={() => setPicked(focus.meeting)} style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ fontSize: F.sm, color: tokens.foreground }}>
          <Text style={{ fontSize: F.sm, fontWeight: "700", color: focus.now ? tokens.success : tokens.status.warning }}>{focus.now ? `Now · until ${clock(focus.meeting.end)}` : untilText(focus.meeting.start, now)}</Text>
          {`  ${focus.meeting.title}`}
        </Text>
      </Pressable>
      {focus.meeting.joinUrl ? <JoinButton url={focus.meeting.joinUrl} tokens={tokens} /> : null}
    </View>
  ) : <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>No more meetings today</Text>;

  return (
    <View testID="today-strip" style={{ marginHorizontal: 12, marginBottom: 6, borderRadius: 10, borderWidth: 1, borderColor: tokens.card.border, backgroundColor: tokens.card.background, paddingHorizontal: 10, paddingVertical: folded ? 4 : 6, gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon name="CalendarDays" size={14} color={tokens.accentText} />
        <Text style={{ fontSize: F.sm, fontWeight: "700", color: tokens.foreground }}>Today</Text>
        <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{`${timed.length} meeting${timed.length === 1 ? "" : "s"}`}</Text>
        {allDay.map((meeting) => (
          <Pressable key={meeting.id} accessibilityRole="button" onPress={() => setPicked(meeting)} style={{ paddingHorizontal: 6, height: 18, borderRadius: 9, justifyContent: "center", backgroundColor: withAlpha(tokens.accent, 0.14) }}>
            <Text numberOfLines={1} style={{ fontSize: F.sm - 1, color: tokens.accentText }}>{meeting.title}</Text>
          </Pressable>
        ))}
        <View style={{ flex: 1 }} />
        {next}
        {status.error ? <Icon name="TriangleAlert" size={13} color={tokens.danger} /> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={folded ? "Show the timeline" : "Fold the timeline"} testID="today-fold" onPress={() => setFolded((was) => !was)} hitSlop={6}>
          <Icon name={folded ? "ChevronDown" : "ChevronUp"} size={14} color={tokens.foregroundMuted} />
        </Pressable>
      </View>
      {folded ? null : <Timeline meetings={timed} now={now} tokens={tokens} colorOf={colorOf} onPick={setPicked} />}
      {status.error && !folded ? <Text style={{ fontSize: F.sm - 1, color: tokens.danger }}>{status.error}</Text> : null}
      {details}
    </View>
  );
}

/** This fork's look: the whole day on one line, each meeting with its time and name; the one on now or next is dark, with how long until it and Join. */
function DayLine(props: { meetings: Meeting[]; allDay: Meeting[]; now: number; dayStart: number; dayEnd: number; focus: { meeting: Meeting; now: boolean } | null; error: string | null; tokens: TaskTokens; onPick(meeting: Meeting): void }) {
  const { meetings, now, tokens, focus } = props;
  const [width, setWidth] = useState(0);
  const range = dayRange(meetings, props.dayStart);
  const focusToday = focus && focus.meeting.start < props.dayEnd ? focus : null;
  const blocks = dayBlocks(meetings, range, width, now, focusToday?.meeting.id ?? null);
  const at = (ms: number) => ((ms - range.from) / (range.to - range.from)) * width;
  const hours = Array.from({ length: 25 }, (_, hour) => props.dayStart + hour * HOUR).filter((ms) => ms > range.from && ms < range.to);
  const small = 12.5;
  const HEIGHT = 26;
  return (
    <View testID="today-strip" style={{ height: HEIGHT, flexShrink: 0, marginHorizontal: 10, marginBottom: 7, flexDirection: "row", alignItems: "center", gap: 6 }}>
      {props.allDay.map((meeting) => (
        <Pressable key={meeting.id} accessibilityRole="button" accessibilityLabel={`All day: ${meeting.title}`} testID="today-all-day" onPress={() => props.onPick(meeting)} style={{ flexShrink: 0, maxWidth: 160, height: HEIGHT - 4, paddingHorizontal: 7, borderRadius: 6, justifyContent: "center", backgroundColor: withAlpha(tokens.foreground, 0.07) }}>
          <Text numberOfLines={1} style={{ fontSize: small, color: tokens.foreground }}>{meeting.title}</Text>
        </Pressable>
      ))}
      <View testID="today-timeline" onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))} style={{ flex: 1, minWidth: 0, height: HEIGHT, borderRadius: 7, backgroundColor: withAlpha(tokens.foreground, tokens.isDark ? 0.05 : 0.035), overflow: "hidden" }}>
        {hours.map((ms) => <View key={ms} pointerEvents="none" style={{ position: "absolute", left: at(ms), top: 0, bottom: 0, width: 1, backgroundColor: withAlpha(tokens.foreground, 0.07) }} />)}
        {meetings.length === 0 ? <Text style={{ fontSize: small, lineHeight: HEIGHT, paddingHorizontal: 8, color: tokens.foregroundMuted }}>No meetings today</Text> : null}
        {blocks.map((block) => {
          const { meeting } = block;
          const unanswered = meeting.myStatus === "tentative" || meeting.myStatus === "needs-action";
          const ink = block.focus ? tokens.surface0 : block.past ? tokens.foregroundMuted : tokens.foreground;
          const quiet = block.focus ? withAlpha(tokens.surface0, 0.72) : tokens.foregroundMuted;
          return (
            <View key={meeting.id} style={{ position: "absolute", left: block.left, width: block.width, top: 2, height: HEIGHT - 4, flexDirection: "row", alignItems: "center", borderRadius: 6, overflow: "hidden", borderWidth: 1, borderStyle: unanswered ? "dashed" : "solid",
              borderColor: block.focus ? tokens.foreground : withAlpha(tokens.foreground, unanswered ? 0.4 : 0.1), opacity: block.past ? 0.75 : 1, backgroundColor: block.focus ? tokens.foreground : block.past || unanswered ? "transparent" : tokens.isDark ? withAlpha("#ffffff", 0.1) : "#ffffff" }}>
              <Pressable accessibilityRole="button" accessibilityLabel={`${clock(meeting.start)} ${meeting.title}`} testID="today-meeting" onPress={() => props.onPick(meeting)} {...tipProps(`${clock(meeting.start)} - ${clock(meeting.end)}  ${meeting.title}${unanswered ? (meeting.myStatus === "tentative" ? " (maybe)" : " (not answered)") : ""}`)}
                style={{ flex: 1, minWidth: 0, height: "100%", paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 5 }}>
                {block.showTime ? <Text style={{ flexShrink: 0, fontSize: small, color: quiet, fontVariant: ["tabular-nums"] }}>{clock(meeting.start)}</Text> : null}
                <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: small, fontWeight: block.past ? "400" : "600", color: ink }}>{meeting.title}</Text>
                {block.focus ? <Text style={{ flexShrink: 0, fontSize: small, color: quiet }}>{focusToday?.now ? `until ${clock(meeting.end)}` : untilText(meeting.start, now).toLowerCase()}</Text> : null}
              </Pressable>
              {block.focus && meeting.joinUrl ? (
                <Pressable accessibilityRole="link" accessibilityLabel="Join the meeting" testID="today-join" onPress={() => openLink(meeting.joinUrl!)} {...tipProps("Join")} style={{ width: 22, height: 16, marginRight: 3, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: "#16a34a" }}>
                  <Icon name="Video" size={11} color="#ffffff" />
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {now >= range.from && now <= range.to ? <View pointerEvents="none" testID="today-now" style={{ position: "absolute", left: at(now), top: 0, bottom: 0, width: 2, backgroundColor: tokens.danger }} /> : null}
      </View>
      {focus && !focusToday ? (
        <Pressable accessibilityRole="button" testID="today-tomorrow" onPress={() => props.onPick(focus.meeting)} style={{ flexShrink: 0, maxWidth: 220 }}>
          <Text numberOfLines={1} style={{ fontSize: small, color: tokens.foregroundMuted }}>{`${untilText(focus.meeting.start, now)} ${focus.meeting.title}`}</Text>
        </Pressable>
      ) : null}
      {props.error ? <View testID="today-error" {...tipProps(props.error)}><Icon name="TriangleAlert" size={13} color={tokens.danger} /></View> : null}
    </View>
  );
}

function Timeline(props: { meetings: Meeting[]; now: number; tokens: TaskTokens; colorOf(meeting: Meeting): string; onPick(meeting: Meeting): void }) {
  const { meetings, now, tokens } = props;
  const { start: dayStart } = dayBounds(now);
  const firstHour = Math.min(8, ...meetings.map((meeting) => new Date(Math.max(meeting.start, dayStart)).getHours()));
  const lastHour = Math.max(19, ...meetings.map((meeting) => Math.min(24, Math.ceil((meeting.end - dayStart) / HOUR))));
  const from = dayStart + firstHour * HOUR;
  const span = (lastHour - firstHour) * HOUR;
  const pct = (ms: number) => Math.max(0, Math.min(100, ((ms - from) / span) * 100));
  const at = (ms: number) => `${pct(ms)}%`;
  const rows = stackRows(meetings);
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, index) => firstHour + index);
  const BAR = 26;
  return (
    <View testID="today-timeline" style={{ height: 14 + BAR }}>
      {hours.map((hour) => (
        <View key={hour} pointerEvents="none" style={{ position: "absolute", left: at(dayStart + hour * HOUR) as never, top: 0, bottom: 0, borderLeftWidth: 1, borderLeftColor: withAlpha(tokens.foreground, 0.07) }}>
          <Text style={{ fontSize: 9, color: tokens.foregroundMuted, marginLeft: 2 }}>{String(hour % 24).padStart(2, "0")}</Text>
        </View>
      ))}
      {meetings.map((meeting) => {
        const place = rows.get(meeting.id) ?? { row: 0, rows: 1 };
        const height = BAR / place.rows;
        const color = props.colorOf(meeting);
        const past = meeting.end <= now;
        const tentative = meeting.myStatus === "tentative" || meeting.myStatus === "needs-action";
        return (
          <Pressable key={meeting.id} accessibilityRole="button" accessibilityLabel={`${clock(meeting.start)} ${meeting.title}`} testID="today-meeting" onPress={() => props.onPick(meeting)}
            style={{
              position: "absolute", left: at(meeting.start) as never, width: `${Math.max(0.4, pct(meeting.end) - pct(meeting.start) - 0.15)}%` as never,
              minWidth: 6, top: 14 + place.row * height, height: height - 2, borderRadius: 5, paddingHorizontal: 5, justifyContent: "center", overflow: "hidden",
              backgroundColor: withAlpha(color, past ? 0.12 : 0.26), borderWidth: 1, borderStyle: tentative ? "dashed" : "solid", borderColor: withAlpha(color, past ? 0.3 : 0.75),
            }}>
            <Text numberOfLines={1} style={{ fontSize: place.rows > 1 ? 9 : F.sm - 2, fontWeight: "600", color: past ? tokens.foregroundMuted : tokens.foreground }}>{meeting.title}</Text>
          </Pressable>
        );
      })}
      {now >= from && now <= from + span ? (
        <View pointerEvents="none" testID="today-now" style={{ position: "absolute", left: at(now) as never, top: 10, bottom: 0, width: 2, borderRadius: 1, backgroundColor: tokens.danger }} />
      ) : null}
    </View>
  );
}

function JoinButton(props: { url: string; tokens: TaskTokens }) {
  return (
    <Pressable accessibilityRole="link" accessibilityLabel="Join the meeting" testID="today-join" onPress={() => openLink(props.url)}
      style={{ height: 24, paddingHorizontal: 9, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: props.tokens.success }}>
      <Icon name="Video" size={12} color="#ffffff" />
      <Text style={{ fontSize: F.sm - 1, fontWeight: "700", color: "#ffffff" }}>Join</Text>
    </Pressable>
  );
}

function MeetingDetails(props: { meeting: Meeting; tokens: TaskTokens; team: { members: Member[]; tasks: TeamTask[] }; now: number }) {
  const { meeting, tokens } = props;
  const member = memberIn(meeting, props.team.members);
  const theirs = member ? props.team.tasks.filter((task) => task.assigneeId === member.id && task.status !== "done") : [];
  return (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text style={{ fontSize: F.base, color: tokens.foreground }}>{meeting.allDay ? "All day" : `${clock(meeting.start)} – ${clock(meeting.end)}`}</Text>
        {meeting.myStatus && meeting.myStatus !== "accepted" ? <Text style={{ fontSize: F.sm, color: tokens.status.warning }}>{meeting.myStatus === "tentative" ? "Maybe" : "Not answered"}</Text> : null}
        <View style={{ flex: 1 }} />
        {meeting.joinUrl ? <JoinButton url={meeting.joinUrl} tokens={tokens} /> : null}
      </View>
      {meeting.location && meeting.location !== meeting.joinUrl ? <LinkedText text={meeting.location} linkColor={tokens.accentText} style={{ fontSize: F.sm, color: tokens.foregroundMuted }} /> : null}
      {member ? (
        <View testID="today-member-tasks" style={{ gap: 4, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(memberColor(member, tokens.isDark), 0.6) }}>
          <Text style={{ fontSize: F.sm, fontWeight: "700", color: memberColor(member, tokens.isDark) }}>{`${member.name}'s open tasks (${theirs.length})`}</Text>
          {theirs.length === 0 ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>Nothing open.</Text> : null}
          {theirs.slice(0, 8).map((task) => (
            <Text key={task.id} numberOfLines={2} style={{ fontSize: F.sm, color: tokens.foreground }}>
              <Text style={{ fontSize: F.sm, fontWeight: "700", color: task.status === "blocked" ? tokens.danger : tokens.foregroundMuted }}>{`${task.status.toUpperCase()}  `}</Text>
              {task.title}
              {task.updates.at(-1) ? <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{`  — ${task.updates.at(-1)!.text}`}</Text> : null}
            </Text>
          ))}
        </View>
      ) : null}
      {meeting.attendees.length > 0 ? (
        <View style={{ gap: 2 }}>
          <Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{`With ${meeting.attendees.length}`}</Text>
          <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>{meeting.attendees.map((attendee) => `${attendee.name || attendee.email}${attendee.status === "declined" ? " (no)" : attendee.status === "tentative" ? " (maybe)" : ""}`).join(", ")}</Text>
        </View>
      ) : null}
      {meeting.description ? <LinkedText text={meeting.description} linkColor={tokens.accentText} style={{ fontSize: F.sm, color: tokens.foreground }} /> : null}
    </View>
  );
}

function ConnectStrip(props: { tokens: TaskTokens; onConnected(): void; onHide(): void }) {
  const { tokens } = props;
  const connectNow = useRpc(calendarConnectRpc);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    void connectNow({ url: url.trim() }).then((result) => {
      if (result.ok) { setUrl(""); keysChanged(); props.onConnected(); } else setError(result.error);
    }, (caught: unknown) => setError(String(caught))).finally(() => setBusy(false));
  };
  return (
    <View testID="today-connect" style={{ marginHorizontal: 12, marginBottom: 6, borderRadius: 10, borderWidth: 1, borderStyle: "dashed", borderColor: tokens.card.border, paddingHorizontal: 10, paddingVertical: 6, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="CalendarDays" size={14} color={tokens.foregroundMuted} />
        <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted }}>See today's meetings here</Text>
        <Pressable accessibilityRole="button" testID="today-connect-open" onPress={() => setOpen((was) => !was)}><Text style={{ fontSize: F.sm, fontWeight: "600", color: tokens.accentText }}>Connect your calendar</Text></Pressable>
        <View style={{ flex: 1 }} />
        <Pressable accessibilityRole="button" accessibilityLabel="Hide until the board reopens" onPress={props.onHide} hitSlop={6}><Icon name="X" size={13} color={tokens.foregroundMuted} /></Pressable>
      </View>
      {open ? (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: F.sm - 1, color: tokens.foregroundMuted }}>
            Google Calendar → Settings (gear) → your calendar under "Settings for my calendars" → Integrate calendar → copy "Secret address in iCal format". It is kept in your Mac's Keychain (Keys panel).
          </Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <TextInput testID="today-connect-url" value={url} onChangeText={setUrl} onSubmitEditing={connect} secureTextEntry autoCapitalize="none" autoCorrect={false}
              placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics" placeholderTextColor={tokens.foregroundMuted}
              style={[{ flex: 1, height: 30, paddingHorizontal: 8, borderRadius: 6, fontSize: F.sm, color: tokens.foreground, backgroundColor: withAlpha(tokens.foreground, 0.05) }, INPUT]} />
            <Pressable accessibilityRole="button" testID="today-connect-save" disabled={busy || !url.trim()} onPress={connect}
              style={{ height: 30, paddingHorizontal: 12, borderRadius: 6, justifyContent: "center", backgroundColor: tokens.accent, opacity: busy || !url.trim() ? 0.5 : 1 }}>
              <Text style={{ fontSize: F.sm, fontWeight: "600", color: "#ffffff" }}>{busy ? "Reading…" : "Connect"}</Text>
            </Pressable>
          </View>
          {error ? <Text style={{ fontSize: F.sm - 1, color: tokens.danger }}>{error}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The phone: one line with the meeting on now or next; a tap lists the day. */
export function PhoneToday(props: { theme: PluginTheme; visible: boolean }) {
  const tokens = taskTokens(props.theme);
  const { status, meetings, team, now } = useCalendar(props.visible);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Meeting | null>(null);
  if (!status?.connected) return null;
  const focus = currentOrNext(meetings, now);
  const { end: dayEnd } = dayBounds(now);
  const today = meetings.filter((meeting) => meeting.start < dayEnd);
  return (
    <>
      <Pressable accessibilityRole="button" testID="phone-today" onPress={() => setOpen(true)} style={{ marginHorizontal: 8, marginTop: 6, minHeight: 34, paddingHorizontal: 10, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: tokens.card.background, borderWidth: 1, borderColor: tokens.card.border }}>
        <Icon name="CalendarDays" size={14} color={tokens.accentText} />
        <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>
          {focus ? <Text style={{ fontSize: F.sm, fontWeight: "700", color: focus.now ? tokens.success : tokens.status.warning }}>{focus.now ? "Now  " : `${untilText(focus.meeting.start, now)}  `}</Text> : null}
          {focus ? focus.meeting.title : "No more meetings today"}
        </Text>
        {focus?.meeting.joinUrl ? <JoinButton url={focus.meeting.joinUrl} tokens={tokens} /> : null}
      </Pressable>
      <Modal title="Today" open={open} onOpenChange={setOpen}>
        <Modal.Content>
          <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
            {picked ? (
              <>
                <Pressable accessibilityRole="button" onPress={() => setPicked(null)}><Text style={{ fontSize: F.sm, color: tokens.accentText }}>‹ All meetings</Text></Pressable>
                <Text style={{ fontSize: F.base, fontWeight: "700", color: tokens.foreground }}>{picked.title}</Text>
                <MeetingDetails meeting={picked} tokens={tokens} team={team} now={now} />
              </>
            ) : today.map((meeting) => (
              <Pressable key={meeting.id} accessibilityRole="button" onPress={() => setPicked(meeting)} style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: tokens.card.border, opacity: meeting.end <= now ? 0.5 : 1 }}>
                <Text style={{ width: 92, fontSize: F.sm, color: tokens.foregroundMuted }}>{meeting.allDay ? "All day" : `${clock(meeting.start)}–${clock(meeting.end)}`}</Text>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>{meeting.title}</Text>
                {meeting.joinUrl && meeting.end > now ? <JoinButton url={meeting.joinUrl} tokens={tokens} /> : null}
              </Pressable>
            ))}
          </ScrollView>
        </Modal.Content>
      </Modal>
    </>
  );
}

/** This fork's look, on the phone: the whole day as a list, with where now is and the next meeting dark with Join. */
export function PhoneDay(props: { theme: PluginTheme; visible: boolean }) {
  const tokens = taskTokens(props.theme);
  const { status, meetings, team, now, refresh } = useCalendar(props.visible);
  const [picked, setPicked] = useState<Meeting | null>(null);
  const { start: dayStart, end: dayEnd } = dayBounds(now);
  const today = meetings.filter((meeting) => meeting.start < dayEnd && meeting.end > dayStart).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
  const focus = currentOrNext(meetings, now);
  const focusToday = focus && focus.meeting.start < dayEnd ? focus : null;
  // The now line stands before the first meeting still to start.
  const nowBefore = today.find((meeting) => !meeting.allDay && meeting.start > now)?.id ?? null;
  const nowLine = (
    <View key="now" testID="phone-day-now" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tokens.danger }} />
      <Text style={{ fontSize: F.base, fontWeight: "600", color: tokens.danger }}>{`Now, ${clock(now)}`}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: withAlpha(tokens.danger, 0.3) }} />
    </View>
  );
  const title = new Date(now).toLocaleDateString("en-US", { weekday: "long" });
  return (
    <View testID="phone-day" style={{ flex: 1, minHeight: 0 }}>
      <Text accessibilityRole="header" style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, fontSize: 20, fontWeight: "700", color: tokens.foreground }}>{title}</Text>
      {status && !status.connected ? <ConnectStrip tokens={tokens} onConnected={() => refresh(true)} onHide={() => undefined} /> : null}
      {status?.connected ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 24 }}>
          {status.error ? <Text style={{ paddingHorizontal: 12, paddingBottom: 8, fontSize: F.sm, color: tokens.danger }}>{status.error}</Text> : null}
          {today.length === 0 ? <Text style={{ paddingHorizontal: 12, fontSize: F.base, color: tokens.foregroundMuted }}>No meetings today</Text> : null}
          {today.map((meeting) => {
            const on = focusToday?.meeting.id === meeting.id;
            const past = !meeting.allDay && meeting.end <= now;
            const ink = on ? tokens.surface0 : past ? tokens.foregroundMuted : tokens.foreground;
            const quiet = on ? withAlpha(tokens.surface0, 0.72) : tokens.foregroundMuted;
            const answer = meeting.myStatus === "tentative" ? ", maybe" : meeting.myStatus === "needs-action" ? ", not answered" : "";
            const when = meeting.allDay ? "All day" : on ? (focusToday!.now ? `Now, until ${clock(meeting.end)}` : `Starts ${untilText(meeting.start, now).toLowerCase()}`) : `until ${clock(meeting.end)}`;
            return (
              <React.Fragment key={meeting.id}>
                {meeting.id === nowBefore ? nowLine : null}
                <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 10, backgroundColor: on ? tokens.foreground : "transparent" }}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${meeting.allDay ? "All day" : clock(meeting.start)} ${meeting.title}`} testID="phone-day-meeting" onPress={() => setPicked(meeting)}
                    style={{ flex: 1, minWidth: 0, minHeight: 50, paddingLeft: 12, paddingRight: 8, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 14 }}>
                    <Text style={{ width: 42, fontSize: F.base, color: quiet, fontVariant: ["tabular-nums"] }}>{meeting.allDay ? "" : clock(meeting.start)}</Text>
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text numberOfLines={1} style={{ fontSize: F.base, fontWeight: past ? "400" : "600", color: ink }}>{meeting.title}</Text>
                      <Text numberOfLines={1} style={{ fontSize: F.sm, color: quiet }}>{`${when}${answer}`}</Text>
                    </View>
                  </Pressable>
                  {meeting.joinUrl && !past ? (
                    <Pressable accessibilityRole="link" accessibilityLabel={`Join ${meeting.title}`} testID="phone-day-join" onPress={() => openLink(meeting.joinUrl!)}
                      style={{ height: 36, marginRight: 8, paddingHorizontal: 12, borderRadius: 9, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: on ? "#16a34a" : withAlpha(tokens.foreground, 0.07) }}>
                      <Icon name="Video" size={14} color={on ? "#ffffff" : tokens.foreground} />
                      <Text style={{ fontSize: F.sm, fontWeight: "700", color: on ? "#ffffff" : tokens.foreground }}>Join</Text>
                    </Pressable>
                  ) : null}
                </View>
              </React.Fragment>
            );
          })}
          {today.length > 0 && nowBefore === null ? nowLine : null}
          {focus && !focusToday ? (
            <Pressable accessibilityRole="button" testID="phone-day-tomorrow" onPress={() => setPicked(focus.meeting)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}>
              <Text numberOfLines={1} style={{ fontSize: F.base, color: tokens.foregroundMuted }}>{`${untilText(focus.meeting.start, now)}: ${focus.meeting.title}`}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
      <Modal title={picked?.title ?? ""} open={picked !== null} onOpenChange={(open) => !open && setPicked(null)}>
        <Modal.Content>{picked ? <MeetingDetails meeting={picked} tokens={tokens} team={team} now={now} /> : null}</Modal.Content>
      </Modal>
    </View>
  );
}
