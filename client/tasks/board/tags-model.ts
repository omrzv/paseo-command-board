import type { BoardProject } from "../../../shared/projects-rpc";
import type { LaneId, LaneModel, TaskCard } from "../model";

/** This fork: the board by tag. Each tag with its open cards, what waits for the person first. */
export interface TagGroup {
  /** Null: the cards with no tag. */
  tag: BoardProject | null;
  open: TaskCard[];
  done: TaskCard[];
}

const OPEN: readonly LaneId[] = ["needs_input", "review", "running"];

export function tagGroups(tags: readonly BoardProject[], tagOf: ReadonlyMap<string, BoardProject>, lanes: Record<LaneId, Pick<LaneModel, "cards">>): { groups: TagGroup[]; quiet: TagGroup[] } {
  const byId = new Map<string | null, TagGroup>(tags.map((tag) => [tag.id, { tag, open: [], done: [] }]));
  byId.set(null, { tag: null, open: [], done: [] });
  const groupOf = (card: TaskCard) => {
    const tag = tagOf.get(card.id) ?? (card.parent ? tagOf.get(card.parent.id) : undefined);
    return byId.get(tag?.id ?? null) ?? byId.get(null)!;
  };
  for (const lane of OPEN) for (const card of lanes[lane].cards) groupOf(card).open.push(card);
  for (const card of lanes.done.cards) groupOf(card).done.push(card);
  const all = [...byId.values()];
  return { groups: all.filter((group) => group.open.length > 0), quiet: all.filter((group) => group.open.length === 0 && (group.tag !== null || group.done.length > 0)) };
}

/** Spreads the groups over columns, in order, each into the shortest one so far. */
export function tagColumns<T extends { open: readonly unknown[]; done: readonly unknown[] }>(groups: readonly T[], columns: number): T[][] {
  const out: T[][] = Array.from({ length: Math.max(1, columns) }, () => []);
  const heights = out.map(() => 0);
  for (const group of groups) {
    const at = heights.indexOf(Math.min(...heights));
    out[at]!.push(group);
    heights[at]! += group.open.length + 1.8;
  }
  return out;
}

/** Two columns once each still fits a name, its state and its answers. */
export function tagColumnsFor(width: number): number {
  return width >= 860 ? 2 : 1;
}
