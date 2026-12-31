import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";
import { FILL_PAGES, useFilledRange } from "../../client/tasks/board/fill-range";
import type { DoneWindow } from "../../shared/tasks-settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A done list of `pages` more pages, none of which adds a card the board shows. */
function harness(pages: number, over: { fails?: boolean } = {}) {
  let left = pages;
  let calls = 0;
  let state = { loading: false, error: null as string | null };
  let props: { window: DoneWindow; on: boolean } = { window: "7d", on: true };
  let renderer: ReturnType<typeof TestRenderer.create>;
  const load = () => {
    calls += 1;
    set({ loading: true });
    setTimeout(() => { if (over.fails) set({ loading: false, error: "no" }); else { left -= 1; set({ loading: false }); } }, 10);
  };
  function Probe(given: typeof props) {
    useFilledRange({ lanes: { done: { cards: [], hasMore: left > 0, loading: state.loading } }, ready: true, error: state.error, historyBlocked: false, loadMoreDone: load } as never, given.window, given.on);
    return null;
  }
  const draw = () => { if (renderer) renderer.update(<Probe {...props} />); else renderer = TestRenderer.create(<Probe {...props} />); };
  function set(next: Partial<typeof state>) { state = { ...state, ...next }; act(draw); }
  return { calls: () => calls, left: () => left, show: (next: Partial<typeof props> = {}) => { props = { ...props, ...next }; act(draw); }, unmount: () => act(() => renderer.unmount()) };
}

describe("Done filled to its range", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const run = () => { for (let step = 0; step < 160; step += 1) act(() => { vi.advanceTimersByTime(50); }); };

  it("reads page after page, though none of them adds a card to scroll", () => {
    const list = harness(5);
    list.show();
    run();
    expect([list.calls(), list.left()]).toEqual([5, 0]);
    list.unmount();
  });

  it("stops at a limit for All, and starts again for another range", () => {
    const list = harness(100);
    list.show({ window: "all" });
    run();
    expect(list.calls()).toBe(FILL_PAGES.all);
    list.show({ window: "24h" });
    run();
    expect(list.calls()).toBe(FILL_PAGES.all + FILL_PAGES["24h"]);
    list.unmount();
  });

  it("asks nothing while the board is closed, and not again after an error", () => {
    const closed = harness(3);
    closed.show({ on: false });
    run();
    expect(closed.calls()).toBe(0);
    closed.unmount();
    const failing = harness(3, { fails: true });
    failing.show();
    run();
    expect(failing.calls()).toBe(1);
    failing.unmount();
  });
});
