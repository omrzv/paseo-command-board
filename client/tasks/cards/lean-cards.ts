/**
 * This fork: lean cards. Every card leads with its project's letter and one sentence (no project › workspace
 * line), and the timer shares the model pill's line, so a lane shows more cards. To review cards are always lean.
 * The upstream layout tests turn it off (test/unit/helpers/upstream-card-layout.ts).
 */
let lean = true;
export function leanCards(): boolean {
  return lean;
}
export function setLeanCardsForTests(on: boolean): void {
  lean = on;
}
