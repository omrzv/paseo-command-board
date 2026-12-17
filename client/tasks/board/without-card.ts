import type { LaneId, LaneModel, TaskCard } from "../model";

/** This fork: the lanes without one card (the Assistant's); lanes without it stay the same objects. */
export function withoutCard(lanes: Record<LaneId, LaneModel>, id: string | null): Record<LaneId, LaneModel> {
  if (!id) return lanes;
  let changed = false;
  const next = { ...lanes };
  for (const lane of Object.keys(lanes) as LaneId[]) {
    const model = lanes[lane];
    if (!model.cards.some((card) => card.id === id)) continue;
    changed = true;
    next[lane] = { ...model, cards: model.cards.filter((card) => card.id !== id) };
  }
  return changed ? next : lanes;
}

/** This fork: the review lane without the cards × took out of view (`review-hidden.ts`). */
export function withoutHiddenReview(lanes: Record<LaneId, LaneModel>, hidden: (card: TaskCard) => boolean): Record<LaneId, LaneModel> {
  const review = lanes.review;
  if (!review.cards.some(hidden)) return lanes;
  return { ...lanes, review: { ...review, cards: review.cards.filter((card) => !hidden(card)) } };
}

/** This fork: provider subagents ("In session") get no card of their own; they show under their parent's subtasks. */
export function withoutSubagentCards(lanes: Record<LaneId, LaneModel>): Record<LaneId, LaneModel> {
  let changed = false;
  const next = { ...lanes };
  for (const lane of Object.keys(lanes) as LaneId[]) {
    const model = lanes[lane];
    if (!model.cards.some((card) => card.subagent)) continue;
    changed = true;
    next[lane] = { ...model, cards: model.cards.filter((card) => !card.subagent) };
  }
  return changed ? next : lanes;
}

/** This fork: the lanes without the cards `hide` picks (a hidden project, an agent another agent started); untouched lanes stay the same objects. */
export function withoutCards(lanes: Record<LaneId, LaneModel>, hide: (card: TaskCard) => boolean): Record<LaneId, LaneModel> {
  let changed = false;
  const next = { ...lanes };
  for (const lane of Object.keys(lanes) as LaneId[]) {
    const model = lanes[lane];
    if (!model.cards.some(hide)) continue;
    changed = true;
    next[lane] = { ...model, cards: model.cards.filter((card) => !hide(card)) };
  }
  return changed ? next : lanes;
}
