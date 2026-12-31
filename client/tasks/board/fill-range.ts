import { useEffect, useRef, useState } from "react";
import type { DoneWindow } from "../../../shared/tasks-settings";
import type { TasksHandle } from "../data";

/** Pages of 50 read on their own: a range is read whole; "All" stops here and goes on with "Load more". */
export const FILL_PAGES: Readonly<Record<DoneWindow, number>> = { "24h": 20, "7d": 40, all: 8 };
const PAUSE_MS = 80;

/**
 * This fork: Done holds everything the chosen range covers. The daemon's pages
 * also carry agents that other agents started, which the board hides, so a
 * first page can be full and the lane nearly empty: nothing to scroll, and so
 * nothing that asked for the next page.
 */
export function useFilledRange(tasks: Pick<TasksHandle, "lanes" | "ready" | "error" | "historyBlocked" | "loadMoreDone">, window: DoneWindow, on: boolean): void {
  const { hasMore, loading } = tasks.lanes.done;
  const read = useRef({ window, pages: 0 });
  if (read.current.window !== window) read.current = { window, pages: 0 };
  // Counts the asks: a page that came between two draws leaves `loading` as it was.
  const [asked, setAsked] = useState(0);
  const wanted = on && tasks.ready && !tasks.error && !tasks.historyBlocked && hasMore && !loading;
  const load = tasks.loadMoreDone;
  useEffect(() => {
    if (!wanted || read.current.pages >= FILL_PAGES[window]) return;
    const timer = setTimeout(() => {
      read.current.pages += 1;
      load();
      setAsked((was) => was + 1);
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wanted, window, load, asked]);
}
