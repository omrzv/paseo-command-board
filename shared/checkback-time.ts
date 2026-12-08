/**
 * This fork: the times a check-back can be set for, as the details panel
 * offers them, and the free-text "pick a time" a person types. Local time on
 * the device that asks; the server stores the ISO instant.
 */

export type CheckbackPreset = { id: "1h" | "3h" | "tomorrow"; label: string; at: number };

const HOUR = 60 * 60_000;

/** In 1 hour, in 3 hours, and tomorrow at 9:00. */
export function checkbackPresets(now: number): CheckbackPreset[] {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return [
    { id: "1h", label: "In 1 h", at: now + HOUR },
    { id: "3h", label: "In 3 h", at: now + 3 * HOUR },
    { id: "tomorrow", label: "Tomorrow 9:00", at: tomorrow.getTime() },
  ];
}

/**
 * A typed time: "+30m", "+2h", "45m", "2h", "17:30" (today, or tomorrow once
 * past), "tomorrow 8:15", "2026-12-24 10:00", or anything `Date.parse` takes.
 * Null when it is not a time, or not in the future.
 */
export function parseCheckbackTime(text: string, now: number): number | null {
  const value = text.trim().toLowerCase();
  if (!value) return null;
  const relative = /^\+?\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/.exec(value);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2]!.startsWith("m") ? 60_000 : relative[2]!.startsWith("h") ? HOUR : 24 * HOUR;
    const at = now + Math.round(amount * unit);
    return at > now ? at : null;
  }
  const clock = /^(today|tomorrow)?\s*(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(value);
  if (clock && (clock[3] !== undefined || clock[4] !== undefined || clock[1] !== undefined)) {
    let hours = Number(clock[2]);
    const minutes = Number(clock[3] ?? 0);
    if (clock[4] === "pm" && hours < 12) hours += 12;
    if (clock[4] === "am" && hours === 12) hours = 0;
    if (hours > 23 || minutes > 59) return null;
    const day = new Date(now);
    day.setHours(hours, minutes, 0, 0);
    if (clock[1] === "tomorrow") day.setDate(day.getDate() + 1);
    else if (day.getTime() <= now && clock[1] !== "today") day.setDate(day.getDate() + 1);
    return day.getTime() > now ? day.getTime() : null;
  }
  const local = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(value);
  if (local) {
    const at = new Date(Number(local[1]), Number(local[2]) - 1, Number(local[3]), Number(local[4]), Number(local[5])).getTime();
    return at > now ? at : null;
  }
  const parsed = Date.parse(text.trim());
  return Number.isFinite(parsed) && parsed > now ? parsed : null;
}

/** "Check back in 25 min · Remind you tomorrow 9:00": what a card's clock says on hover. */
export function checkbackTip(list: ReadonlyArray<{ kind: "message" | "remind"; dueAt: string; by: string }>, now: number): string {
  return list.map((item) => `${item.kind === "remind" ? "Remind you" : item.by === "agent" ? "It checks back" : "Check back"} ${checkbackWhen(Date.parse(item.dueAt), now)}`).join(" · ");
}

/** "in 25 min", "in 3 h", "tomorrow 9:00", "Fri 14:30": how far off a check-back is. */
export function checkbackWhen(at: number, now: number): string {
  const ahead = at - now;
  if (ahead <= 60_000) return "now";
  if (ahead < HOUR) return `in ${Math.round(ahead / 60_000)} min`;
  const date = new Date(at);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  const today = new Date(now);
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return ahead < 6 * HOUR ? `in ${Math.round(ahead / HOUR * 10) / 10} h` : `today ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (sameDay(date, tomorrow)) return `tomorrow ${time}`;
  return `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}
