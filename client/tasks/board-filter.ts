import { useSyncExternalStore } from "react";

/**
 * This fork: what the board leaves out of its lanes, kept on this device:
 * projects the person switched off (`NO_PROJECT` for cards in none), and
 * whether agents that other agents started show at all.
 */
export const NO_PROJECT = "none";
const KEY = "control-room.boardFilter";

export type BoardFilter = { hiddenProjects: readonly string[]; showSpawned: boolean };

const listeners = new Set<() => void>();
/** Web keeps it in `localStorage`; elsewhere it lasts the session. */
const storage = (): Storage | null => (typeof localStorage !== "undefined" ? localStorage : null);
let filter: BoardFilter | null = null;

function read(): BoardFilter {
  if (filter) return filter;
  filter = { hiddenProjects: [], showSpawned: false };
  try {
    const raw = storage()?.getItem(KEY) ?? null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BoardFilter>;
      filter = {
        hiddenProjects: Array.isArray(parsed.hiddenProjects) ? parsed.hiddenProjects.filter((id): id is string => typeof id === "string") : [],
        showSpawned: parsed.showSpawned === true,
      };
    }
  } catch {
    // The default.
  }
  return filter;
}

function write(next: BoardFilter): void {
  filter = next;
  try {
    storage()?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Kept for this session.
  }
  for (const listener of listeners) listener();
}

export function toggleProjectHidden(projectId: string): void {
  const current = read();
  const hidden = current.hiddenProjects.includes(projectId)
    ? current.hiddenProjects.filter((id) => id !== projectId)
    : [...current.hiddenProjects, projectId];
  write({ ...current, hiddenProjects: hidden });
}

/** Shows only this project (and hides the rest of `all`), or, when it already is the only one shown, shows them all. */
export function soloProject(projectId: string, all: readonly string[]): void {
  const current = read();
  const others = [...all, NO_PROJECT].filter((id) => id !== projectId);
  const alreadySolo = !current.hiddenProjects.includes(projectId) && others.every((id) => current.hiddenProjects.includes(id));
  write({ ...current, hiddenProjects: alreadySolo ? [] : others });
}

export function setShowSpawned(show: boolean): void {
  write({ ...read(), showSpawned: show });
}

export function useBoardFilter(): BoardFilter {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}

/** For tests. */
export function resetBoardFilterForTest(next: BoardFilter | null = null): void {
  filter = next;
}
