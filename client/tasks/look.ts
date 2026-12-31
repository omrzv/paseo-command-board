/**
 * This fork's own look of the board (2026-12-31): small text, one toolbar row,
 * a one-line day, cards filled with their tag's colour, the Assistant in the
 * bottom right corner. On by default. The upstream tests describe the earlier
 * drawing, so they switch it off (`test/unit/helpers/upstream-card-layout.ts`).
 */
let on = true;

export function newLook(): boolean {
  return on;
}

export function setNewLookForTests(value: boolean): void {
  on = value;
}

/** Text of the board under the new look: the host's 14 becomes 12, its 12 becomes 11. */
export const LOOK_FONT_SCALE = 0.88;
