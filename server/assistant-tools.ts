import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Meeting } from "../shared/calendar-rpc";
import type { Overseer } from "./overseer";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve as resolvePath } from "node:path";
import type { OutboxFile } from "../shared/assistant-rpc";
import { MAX_FILE_BYTES, type AssistantSlack } from "./assistant-slack";
import { forAgent, type Outbox } from "./assistant-outbox";
import { clockMinutes, eventDraft, freeSlots, localIso } from "./assistant-calendar";
import type { createCalendar } from "./calendar";
import type { createTodoStore } from "./todos";

/**
 * This fork: the Assistant's personal tools (Slack, calendar, to-dos, the
 * outbox), on top of the Overseer's board tools. Attached at session open
 * with them, to the agent carrying the Overseer's label; each call checks
 * again that the caller is the Assistant the board started.
 *
 * Outward actions only draft: `board_slack_send` and
 * `board_calendar_draft_event` put a draft in the outbox, which the person
 * sends or opens from the board (`server/assistant-outbox.ts`).
 */

export interface AssistantToolDeps {
  overseer: Pick<Overseer, "isOverseer">;
  outbox: Pick<Outbox, "add" | "list">;
  slack: Pick<AssistantSlack, "resolve" | "search" | "read">;
  calendar: Pick<ReturnType<typeof createCalendar>, "today">;
  todos: Pick<ReturnType<typeof createTodoStore>, "add" | "update" | "list">;
  now?: () => number;
}

const ok = (value: unknown): AgentToolResult => ({ text: typeof value === "string" ? value : JSON.stringify(value) });
const fail = (message: string): AgentToolResult => ({ isError: true, text: message });
const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Files to attach to a draft: each path (absolute, or from ~) must be a file
 * of at most `MAX_FILE_BYTES`. Only noted here; read and uploaded when the
 * person presses Send.
 */
export async function draftFiles(paths: readonly string[], home = homedir()): Promise<OutboxFile[]> {
  const files: OutboxFile[] = [];
  for (const given of paths) {
    const expanded = given === "~" ? home : given.startsWith("~/") ? join(home, given.slice(2)) : given;
    if (!isAbsolute(expanded)) throw new Error(`Give the file's full path (or one from ~): ${given}`);
    const path = resolvePath(expanded);
    const info = await stat(path).catch(() => null);
    if (!info) throw new Error(`No such file: ${given}`);
    if (!info.isFile()) throw new Error(`Not a file: ${given}`);
    if (info.size > MAX_FILE_BYTES) throw new Error(`${given} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    if (!files.some((file) => file.path === path)) files.push({ path, name: basename(path), size: info.size });
  }
  return files;
}

function meetingRow(meeting: Meeting) {
  return {
    title: meeting.title,
    start: meeting.allDay ? localIso(meeting.start).slice(0, 10) : localIso(meeting.start),
    end: meeting.allDay ? localIso(meeting.end).slice(0, 10) : localIso(meeting.end),
    all_day: meeting.allDay,
    ...(meeting.location ? { location: clip(meeting.location, 120) } : {}),
    ...(meeting.joinUrl ? { join_url: meeting.joinUrl } : {}),
    ...(meeting.myStatus ? { my_status: meeting.myStatus } : {}),
    ...(meeting.attendees.length ? { with: meeting.attendees.slice(0, 8).map((attendee) => attendee.name || attendee.email) } : {}),
  };
}

export function assistantTools(deps: AssistantToolDeps): AgentToolDefinition[] {
  const now = deps.now ?? Date.now;
  const guarded = <Input extends z.ZodType>(tool: { name: string; description: string; input: Input; run(input: z.output<Input>, context: AgentToolContext): Promise<AgentToolResult> }): AgentToolDefinition => ({
    name: tool.name,
    description: tool.description,
    input: tool.input,
    async execute(input: unknown, context: AgentToolContext) {
      try {
        if (!(await deps.overseer.isOverseer(context.agent.id))) return fail("Only the board's Assistant can use this tool.");
        return await tool.run(tool.input.parse(input ?? {}), context);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });

  return [
    guarded({
      name: "board_slack_send",
      description: [
        "Draft a Slack message from the person (their own account) to a person, a channel or a thread. It is NOT sent:",
        "the board shows them the draft with Send, Edit and Discard, and only their Send posts it. Draft only what they asked for,",
        "in their voice, then tell them it is waiting for their Send. Don't draft the same message twice; board_outbox shows what happened to it.",
        "To attach files from their computer, give `files` (full paths, or from ~): the draft shows them, and they are uploaded with the message only on Send.",
      ].join(" "),
      input: z.object({
        to: z.string().trim().min(1).max(200).describe("A person's name or @handle, a #channel, or a Slack conversation or user id."),
        text: z.string().trim().min(1).max(8_000).describe("The message, as the person would write it (Slack markdown)."),
        thread_ts: z.string().trim().regex(/^\d+\.\d+$/).optional().describe("Reply in this thread (its first message's ts)."),
        files: z.union([z.string().trim().min(1).max(1_000), z.array(z.string().trim().min(1).max(1_000)).max(10)]).optional()
          .describe("A file to attach, or a list (up to 10): full paths on the person's computer, or from ~. Uploaded only when they press Send."),
      }),
      async run(input, context) {
        const files = await draftFiles(input.files === undefined ? [] : typeof input.files === "string" ? [input.files] : input.files);
        const target = await deps.slack.resolve(input.to);
        const draft = await deps.outbox.add({ agentId: context.agent.id, kind: "slack", slack: { channel: target.channel, label: target.label, text: input.text, threadTs: input.thread_ts ?? null, files } });
        return ok({ drafted: true, sent: false, draft_id: draft.id, to: target.label, ...(files.length ? { attached: files.map((file) => file.name) } : {}), note: `Waiting for their Send on the board. Nothing was posted${files.length ? " or uploaded" : ""}. Say so in one line.` });
      },
    }),
    guarded({
      name: "board_slack_search",
      description: "Search the person's Slack (what their account can see) with Slack's search syntax: words, from:@name, in:#channel, after:YYYY-MM-DD. Newest first.",
      input: z.object({
        query: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(50).optional().describe("At most this many messages (default 20)."),
      }),
      async run(input) {
        return ok({ messages: await deps.slack.search(input.query, input.limit ?? 20) });
      },
    }),
    guarded({
      name: "board_slack_read",
      description: "Read the latest messages of a conversation (oldest first): a DM with a person (name or @handle), a #channel, an id; or one thread with thread_ts.",
      input: z.object({
        conversation: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
        thread_ts: z.string().trim().regex(/^\d+\.\d+$/).optional(),
      }),
      async run(input) {
        return ok(await deps.slack.read(input.conversation, input.limit ?? 20, input.thread_ts));
      },
    }),
    guarded({
      name: "board_calendar_today",
      description: "The person's meetings today and tomorrow from their Google Calendar (read-only, declined ones left out), with the free stretches in their working hours. Times are local with their offset.",
      input: z.object({
        day: z.enum(["today", "tomorrow", "both"]).optional().describe("Default both."),
        work_start: z.string().trim().regex(/^\d{1,2}:\d{2}$/).optional().describe("Working hours start, HH:MM (default 09:00)."),
        work_end: z.string().trim().regex(/^\d{1,2}:\d{2}$/).optional().describe("Working hours end, HH:MM (default 18:00)."),
        min_free_minutes: z.number().int().min(5).max(480).optional().describe("Shortest free stretch to list (default 25)."),
      }),
      async run(input) {
        const { status, meetings } = await deps.calendar.today();
        if (!status.connected) return fail("The board has no calendar: the person adds their Google Calendar's secret iCal address from the Today strip.");
        const from = clockMinutes(input.work_start ?? "09:00") ?? 540;
        const to = clockMinutes(input.work_end ?? "18:00") ?? 1080;
        const today = new Date(now());
        today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const after = new Date(tomorrow);
        after.setDate(after.getDate() + 1);
        const days = [
          { name: "today", start: today.getTime(), end: tomorrow.getTime() },
          { name: "tomorrow", start: tomorrow.getTime(), end: after.getTime() },
        ].filter((day) => (input.day ?? "both") === "both" || input.day === day.name);
        return ok({
          now: localIso(now()),
          ...(status.error ? { warning: status.error } : {}),
          days: days.map((day) => {
            const own = meetings.filter((meeting) => meeting.end > day.start && meeting.start < day.end);
            return {
              day: day.name,
              date: localIso(day.start).slice(0, 10),
              meetings: own.map(meetingRow),
              free: freeSlots(own, day.start, from, to, input.min_free_minutes ?? 25, now()),
            };
          }),
        });
      },
    }),
    guarded({
      name: "board_calendar_draft_event",
      description: [
        "Draft a Google Calendar event (focus time, a reminder, a meeting slot) for the person. Nothing is created: the board shows them",
        "an \"Open in Google Calendar\" button with the event prefilled, and it exists only once they save it there. Check",
        "board_calendar_today first so it doesn't clash. Times: ISO, local (2026-12-08T14:00) or with an offset.",
      ].join(" "),
      input: z.object({
        title: z.string().trim().min(1).max(200),
        start: z.string().trim().min(10).max(40),
        end: z.string().trim().min(10).max(40),
        description: z.string().trim().max(2_000).optional(),
        location: z.string().trim().max(300).optional(),
      }),
      async run(input, context) {
        const event = eventDraft(input);
        const draft = await deps.outbox.add({ agentId: context.agent.id, kind: "event", event });
        return ok({ drafted: true, created: false, draft_id: draft.id, event: { title: event.title, start: event.start, end: event.end }, url: event.url, note: "They open it from the board and save it in Google Calendar. Say so in one line." });
      },
    }),
    guarded({
      name: "board_todo_add",
      description: "Add a to-do to the person's own list (the board's My tasks column).",
      input: z.object({
        title: z.string().trim().min(1).max(200),
        due: z.string().trim().regex(DAY).optional().describe("Due day, YYYY-MM-DD."),
        notes: z.string().trim().max(2_000).optional(),
      }),
      async run(input) {
        const todo = await deps.todos.add({ title: input.title, due: input.due ?? null, notes: input.notes ?? "" });
        return ok({ added: true, id: todo.id, title: todo.title, due: todo.due });
      },
    }),
    guarded({
      name: "board_todo_done",
      description: "Tick off one of the person's to-dos (id from board_list_todos). They can undo it on the board for a week.",
      input: z.object({ id: z.string().trim().min(1).max(100) }),
      async run(input) {
        const todo = await deps.todos.update({ id: input.id, done: true });
        if (!todo) return fail(`No to-do ${input.id}. Call board_list_todos for the ids.`);
        return ok({ done: true, id: todo.id, title: todo.title });
      },
    }),
    guarded({
      name: "board_outbox",
      description: "Your drafts (Slack messages, events) of the last day and what the person did with them: pending, sent, opened, discarded or failed (with Slack's error).",
      input: z.object({}),
      async run() {
        const drafts = (await deps.outbox.list()).slice(0, 30).map(forAgent).map((draft) => ({
          id: draft.id,
          kind: draft.kind,
          state: draft.state,
          created_at: localIso(draft.createdAt),
          ...(draft.slack ? { to: draft.slack.label, text: clip(draft.slack.text, 300), ...(draft.slack.files.length ? { files: draft.slack.files.map((file) => file.name) } : {}) } : {}),
          ...(draft.event ? { event: { title: draft.event.title, start: draft.event.start, end: draft.event.end } } : {}),
          ...(draft.error ? { error: draft.error } : {}),
          ...(draft.permalink ? { link: draft.permalink } : {}),
        }));
        return ok({ drafts });
      },
    }),
  ];
}
