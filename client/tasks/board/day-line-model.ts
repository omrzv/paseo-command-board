import type { Meeting } from "../../../shared/calendar-rpc";

/**
 * This fork: the whole day on one line. Where each meeting's block sits and
 * how much of its text it shows, worked out in points so names stay readable:
 * a block grows past its meeting's length for its name, up to the next block.
 */
export interface DayBlock {
  meeting: Meeting;
  left: number;
  width: number;
  /** Its start time fits beside its name. */
  showTime: boolean;
  past: boolean;
  /** On now, or the next one today. */
  focus: boolean;
}

const HOUR = 3_600_000;
const GAP = 3;
const MIN = 40;
const PAD = 14;
const TIME = 36;
/** What the block on now or next also holds: "in 25 min" and the join button. */
const FOCUS_EXTRA = 62;
const JOIN = 24;

export function dayRange(meetings: readonly Meeting[], dayStart: number): { from: number; to: number } {
  const dayEnd = dayStart + 24 * HOUR;
  let from = dayStart + 8.75 * HOUR;
  let to = dayStart + 18.25 * HOUR;
  for (const meeting of meetings) {
    from = Math.min(from, Math.max(dayStart, meeting.start) - 0.1 * HOUR);
    to = Math.max(to, Math.min(dayEnd, meeting.end) + 0.1 * HOUR);
  }
  return { from: Math.max(dayStart, from), to: Math.min(dayEnd, to) };
}

export function dayBlocks(meetings: readonly Meeting[], range: { from: number; to: number }, width: number, now: number, focusId: string | null, charWidth = 6.7): DayBlock[] {
  if (width <= 0) return [];
  const x = (ms: number) => ((Math.max(range.from, Math.min(range.to, ms)) - range.from) / (range.to - range.from)) * width;
  const sorted = [...meetings].sort((a, b) => a.start - b.start || a.end - b.end);
  // Each block starts after the one before it, even when both start at once, and none starts past the edge.
  const lefts: number[] = [];
  sorted.forEach((meeting, index) => lefts.push(index === 0 ? x(meeting.start) : Math.max(x(meeting.start), lefts[index - 1]! + MIN + GAP)));
  for (let index = sorted.length - 1, edge = width; index >= 0; index--) {
    lefts[index] = Math.max(0, Math.min(lefts[index]!, edge - MIN));
    edge = lefts[index]! - GAP;
  }
  return sorted.map((meeting, index) => {
    const left = lefts[index]!;
    const focus = meeting.id === focusId;
    const name = meeting.title.length * charWidth + PAD + (focus ? FOCUS_EXTRA + (meeting.joinUrl ? JOIN : 0) : 0);
    const limit = (index + 1 < sorted.length ? lefts[index + 1]! - GAP : width) - left;
    const natural = Math.max(x(meeting.end) - x(meeting.start) - 1, name + TIME);
    const block = Math.max(Math.min(MIN, limit), Math.min(natural, limit));
    return { meeting, left, width: block, showTime: block >= name + TIME - 4, past: meeting.end <= now, focus };
  });
}
