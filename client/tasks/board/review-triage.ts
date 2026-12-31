import { ASK_RANK } from "../../../shared/asks";
import type { LaneModel, LaneId, TaskCard } from "../model";

/**
 * This fork: the To review lane as an inbox. Cards are sorted into what the
 * person has to do (decide, do, check), then news that needs nothing
 * (updates) and anything untouched for days (older), which fold away. Within
 * a section, cards of the same project sit together under one project header.
 * The lane stays a list of the same card objects: each card's place is kept
 * beside them (`LaneModel.reviewTriage`) and its headers are drawn above it,
 * so focus, scrolling, card motion and memoized cards keep working.
 */
export const REVIEW_SECTIONS = ["decide", "do", "check", "update", "older"] as const;
export type ReviewSection = (typeof REVIEW_SECTIONS)[number];
export const FOLDED_SECTIONS: ReadonlySet<ReviewSection> = new Set(["update", "older"]);

/** Past this, a review card with nothing new folds into Older. */
export const OLDER_AFTER_MS = 3 * 24 * 60 * 60_000;

export interface ReviewTriage {
  section: ReviewSection;
  /** The first card of its section: the section header goes above it. */
  sectionStart: boolean;
  sectionCount: number;
  /** Two or more cards of one project in this section: the project header goes above the first. */
  stack: { key: string; name: string; count: number; start: boolean; end: boolean } | null;
}

export interface ReviewFolds {
  update: number;
  older: number;
  /** Whether each folded group is open. */
  open: { update: boolean; older: boolean };
}

function stamp(value: string | null | undefined): number {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
}

function lastTouched(card: TaskCard): number {
  return Math.max(stamp(card.timing.updatedAt), card.ask?.at ?? 0);
}

export function reviewSection(card: TaskCard, now: number, keepOlder = false): ReviewSection {
  const last = lastTouched(card);
  if (!keepOlder && last > 0 && now - last > OLDER_AFTER_MS) return "older";
  if (card.status === "failed") return "do";
  switch (card.ask?.kind) {
    case "decision": return "decide";
    case "action": return "do";
    case "done": return "update";
    default: return "check";
  }
}

function projectKey(card: TaskCard): { key: string; name: string } | null {
  const name = card.location.projectName;
  if (!name) return null;
  return { key: card.location.projectId ?? name, name };
}

/** Most pressing first within a section: errors, then by ask kind, then the newest. */
function pressing(left: TaskCard, right: TaskCard): number {
  const rank = (card: TaskCard) => (card.status === "failed" ? -1 : card.ask ? ASK_RANK[card.ask.kind] : 3);
  return rank(left) - rank(right) || stamp(right.timing.updatedAt) - stamp(left.timing.updatedAt);
}

/** The review cards in inbox order (the same card objects), each card's place by id, and how many each fold holds. */
export function triageReview(cards: readonly TaskCard[], now: number, open: ReviewFolds["open"], keepOlder = false): { cards: TaskCard[]; triage: Record<string, ReviewTriage>; folds: ReviewFolds } {
  const bySection = new Map<ReviewSection, TaskCard[]>(REVIEW_SECTIONS.map((section) => [section, []]));
  for (const card of cards) bySection.get(card.parent ? "check" : reviewSection(card, now, keepOlder))!.push(card);
  const out: TaskCard[] = [];
  const places: Record<string, ReviewTriage> = {};
  for (const section of REVIEW_SECTIONS) {
    const list = bySection.get(section)!;
    if (list.length === 0) continue;
    if (FOLDED_SECTIONS.has(section) && !open[section as "update" | "older"]) continue;
    // Projects stay together, in the order of their most pressing card.
    const sorted = [...list].sort(pressing);
    const groups = new Map<string, TaskCard[]>();
    for (const card of sorted) {
      const key = projectKey(card)?.key ?? `card:${card.id}`;
      const group = groups.get(key);
      if (group) group.push(card);
      else groups.set(key, [card]);
    }
    let first = true;
    for (const group of groups.values()) {
      const project = projectKey(group[0]!);
      group.forEach((card, index) => {
        const triage: ReviewTriage = {
          section,
          sectionStart: first,
          sectionCount: list.length,
          stack: group.length > 1 && project ? { key: project.key, name: project.name, count: group.length, start: index === 0, end: index === group.length - 1 } : null,
        };
        first = false;
        places[card.id] = triage;
        out.push(card);
      });
    }
  }
  return {
    cards: out,
    triage: places,
    folds: { update: bySection.get("update")!.length, older: bySection.get("older")!.length, open },
  };
}

/**
 * The lanes with To review as an inbox; any other lane, and a lane the person
 * sorted, stay as they are. With a `range` (the board's time range, null for
 * all time) nothing folds by age: cards inside it all show, older ones are out.
 */
export function withReviewInbox(lanes: Record<LaneId, LaneModel>, sorted: boolean, now: number, open: ReviewFolds["open"], range?: { ms: number | null }): Record<LaneId, LaneModel> {
  const all = lanes.review;
  if (!all) return lanes;
  const kept = range && range.ms !== null ? all.cards.filter((card) => { const last = lastTouched(card); return last === 0 || now - last <= range.ms!; }) : all.cards;
  const review = kept.length === all.cards.length ? all : { ...all, cards: kept };
  if (sorted && review !== all) return { ...lanes, review };
  if (sorted || !review) return lanes;
  // "Older" counts from the board's latest activity, not the clock: after a week away, nothing folds before something new happens.
  let latest = 0;
  for (const lane of Object.values(lanes)) for (const card of lane.cards) latest = Math.max(latest, stamp(card.timing.updatedAt));
  const { cards, triage, folds } = triageReview(review.cards, latest > 0 ? Math.min(now, latest) : now, open, range !== undefined);
  return { ...lanes, review: { ...review, cards, reviewTriage: triage, reviewFolds: folds } };
}
