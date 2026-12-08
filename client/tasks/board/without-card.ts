import type { LaneId, LaneModel } from "../model";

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
