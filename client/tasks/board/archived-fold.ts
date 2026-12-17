/** This fork: the archived lane opens folded. Upstream's tests draw it open (`test/unit/helpers/upstream-card-layout.ts`). */
let folds = true;

export function archivedFoldsOnOpen(): boolean {
  return folds;
}

export function setArchivedFoldsOnOpenForTests(next: boolean): void {
  folds = next;
}
