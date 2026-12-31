import { useSyncExternalStore } from "react";

/** This fork: the board by lanes or by tag, kept on this device. */
export type BoardView = "lanes" | "tags";

const KEY = "control-room.boardView";
const listeners = new Set<() => void>();
const storage = (): Storage | null => (typeof localStorage !== "undefined" ? localStorage : null);
let view: BoardView | null = null;

function read(): BoardView {
  if (view) return view;
  try {
    view = storage()?.getItem(KEY) === "tags" ? "tags" : "lanes";
  } catch {
    view = "lanes";
  }
  return view;
}

export function setBoardView(next: BoardView): void {
  view = next;
  try {
    storage()?.setItem(KEY, next);
  } catch {
    // Kept for this session.
  }
  for (const listener of listeners) listener();
}

export function useBoardView(): BoardView {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read, () => "lanes");
}

/** For tests. */
export function resetBoardViewForTest(next: BoardView | null = null): void {
  view = next;
}
