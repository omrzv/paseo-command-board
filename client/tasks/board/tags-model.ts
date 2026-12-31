import type { BoardProject } from "../../../shared/projects-rpc";
import type { LaneId, LaneModel, TaskCard } from "../model";

/** This fork: the board as a table, a row per tag and a column per lane. */
export const TABLE_LANES = ["needs_input", "review", "running", "done"] as const;
export type TableLane = (typeof TABLE_LANES)[number];

export interface TagRow {
  /** Null: the cards with no tag. */
  tag: BoardProject | null;
  cells: Record<TableLane, TaskCard[]>;
  /** Waiting, to review and running. */
  open: number;
  count: number;
}

/** The rows in the tags' own order, those with something open first; tags with no cards at all are `quiet`. */
export function tagRows(tags: readonly BoardProject[], tagOf: ReadonlyMap<string, BoardProject>, lanes: Record<LaneId, Pick<LaneModel, "cards">>): { rows: TagRow[]; quiet: BoardProject[] } {
  const make = (tag: BoardProject | null): TagRow => ({ tag, cells: { needs_input: [], review: [], running: [], done: [] }, open: 0, count: 0 });
  const byId = new Map<string | null, TagRow>(tags.map((tag) => [tag.id, make(tag)]));
  byId.set(null, make(null));
  for (const lane of TABLE_LANES) {
    for (const card of lanes[lane].cards) {
      const tag = tagOf.get(card.id) ?? (card.parent ? tagOf.get(card.parent.id) : undefined);
      const row = byId.get(tag?.id ?? null) ?? byId.get(null)!;
      row.cells[lane].push(card);
      row.count += 1;
      if (lane !== "done") row.open += 1;
    }
  }
  const all = [...byId.values()];
  const filled = all.filter((row) => row.count > 0);
  return {
    rows: [...filled.filter((row) => row.open > 0), ...filled.filter((row) => row.open === 0)],
    quiet: all.flatMap((row) => (row.count === 0 && row.tag ? [row.tag] : [])),
  };
}

/** Done cards a cell shows before "N more". */
export const DONE_SHOWN = 2;

/** The cards in reading order, for the keyboard: along each row, tag by tag. Folded done ones are left out. */
export function tagCardOrder(rows: readonly TagRow[]): string[] {
  return rows.flatMap((row) => TABLE_LANES.flatMap((lane) => (lane === "done" ? row.cells.done.slice(0, DONE_SHOWN) : row.cells[lane]).map((card) => card.id)));
}

export const TABLE = { tile: 104, gap: 7, pad: 7, edge: 10 } as const;
const WEIGHT: Readonly<Record<TableLane, number>> = { needs_input: 1.05, review: 1.15, running: 0.9, done: 0.8 };
/** Per weight 1: the narrowest a column gets before the table scrolls sideways. */
const MIN_UNIT = 136;
/** The widest: past it a card only spreads the same words apart. */
const MAX_UNIT = 320;

/** How far the table scrolls so that a card's column is in view, `visible` wide from `x`; null when it is already. */
export function columnScroll(columns: Record<TableLane, number>, lane: TableLane, x: number, visible: number): number | null {
  const start = TABLE.edge + TABLE.pad + TABLE.tile + TABLE.gap;
  const left = start + TABLE_LANES.slice(0, TABLE_LANES.indexOf(lane)).reduce((all, id) => all + columns[id] + TABLE.gap, 0);
  const right = left + columns[lane] + TABLE.pad;
  if (left >= x && right <= x + visible) return null;
  return Math.max(0, Math.min(left - TABLE.pad, right - visible));
}

/** The columns, sized for `sizing` and so the same whatever sidebar is open, and the table: at least `width`, and wider (it scrolls) when the columns need it. */
export function tableLayout(width: number, sizing = width): { columns: Record<TableLane, number>; total: number } {
  const fixed = 2 * TABLE.edge + 2 * TABLE.pad + TABLE.tile + TABLE_LANES.length * TABLE.gap;
  const sum = TABLE_LANES.reduce((all, lane) => all + WEIGHT[lane], 0);
  const unit = Math.min(MAX_UNIT, Math.max(MIN_UNIT, (sizing - fixed) / sum));
  const columns = Object.fromEntries(TABLE_LANES.map((lane) => [lane, Math.floor(unit * WEIGHT[lane])])) as Record<TableLane, number>;
  return { columns, total: Math.max(width, fixed + TABLE_LANES.reduce((all, lane) => all + columns[lane], 0)) };
}
