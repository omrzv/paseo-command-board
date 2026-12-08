import type { Meeting } from "../shared/calendar-rpc";

/**
 * This fork: the Assistant's calendar helpers. The board reads the calendar
 * through its private iCal address and cannot write it, so an event is a
 * Google Calendar "create event" page, prefilled: the person saves it there.
 */

const MAX_EVENT_MS = 14 * 24 * 60 * 60_000;

const pad = (value: number) => String(value).padStart(2, "0");

/** An ISO time in this machine's zone, with its offset: "2026-12-08T14:00:00+02:00". */
export function localIso(ms: number): string {
  const date = new Date(ms);
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`;
}

/** Google's `dates` form: UTC, "20261208T120000Z". */
export function googleStamp(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

/** An ISO time (with an offset, or this machine's local time without one) as epoch ms. */
export function parseTime(text: string): number | null {
  const value = text.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface EventDraftInput {
  title: string;
  start: string;
  end: string;
  description?: string;
  location?: string;
}

/** The event checked, and Google Calendar's prefilled page for it. */
export function eventDraft(input: EventDraftInput): { title: string; start: string; end: string; description: string; location: string; url: string } {
  const start = parseTime(input.start);
  const end = parseTime(input.end);
  if (start === null || end === null) throw new Error("start and end must be ISO times, such as 2026-12-08T14:00 (local) or 2026-12-08T14:00:00+02:00.");
  if (end <= start) throw new Error("end must be after start.");
  if (end - start > MAX_EVENT_MS) throw new Error("An event of more than 14 days is probably a mistake.");
  const title = input.title.trim();
  const description = (input.description ?? "").trim();
  const location = (input.location ?? "").trim();
  const query = [
    "action=TEMPLATE",
    `text=${encodeURIComponent(title)}`,
    `dates=${googleStamp(start)}/${googleStamp(end)}`,
    ...(description ? [`details=${encodeURIComponent(description)}`] : []),
    ...(location ? [`location=${encodeURIComponent(location)}`] : []),
  ].join("&");
  return { title, start: localIso(start), end: localIso(end), description, location, url: `https://calendar.google.com/calendar/render?${query}` };
}

/** Minutes past midnight from "HH:MM". */
export function clockMinutes(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/**
 * The free stretches of one day between `from` and `to` (minutes past
 * midnight, local), at least `minimum` minutes long. All-day events don't
 * block time; every other meeting does, tentative ones included.
 */
export function freeSlots(meetings: readonly Pick<Meeting, "start" | "end" | "allDay">[], day: number, from: number, to: number, minimum = 15, notBefore = 0): Array<{ start: string; end: string; minutes: number }> {
  const midnight = new Date(day);
  midnight.setHours(0, 0, 0, 0);
  const at = (minutes: number) => {
    const date = new Date(midnight);
    date.setMinutes(minutes);
    return date.getTime();
  };
  const windowStart = Math.max(at(from), notBefore);
  const windowEnd = at(to);
  const busy = meetings
    .filter((meeting) => !meeting.allDay && meeting.end > windowStart && meeting.start < windowEnd)
    .map((meeting) => [Math.max(meeting.start, windowStart), Math.min(meeting.end, windowEnd)] as const)
    .sort((left, right) => left[0] - right[0]);
  const slots: Array<{ start: string; end: string; minutes: number }> = [];
  let cursor = windowStart;
  const add = (end: number) => {
    const minutes = Math.floor((end - cursor) / 60_000);
    if (minutes >= minimum) slots.push({ start: localIso(cursor), end: localIso(end), minutes });
  };
  for (const [start, end] of busy) {
    if (start > cursor) add(start);
    cursor = Math.max(cursor, end);
  }
  if (windowEnd > cursor) add(windowEnd);
  return slots;
}
