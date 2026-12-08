import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => ({ ...(await import("./helpers/rn-mock")), Icon: (props: object) => React.createElement("Icon", props) }));

import { CatchUp, closeCatchUp, openCatchUp } from "../../client/tasks/board/catch-up";
import { sampleCards } from "../../client/tasks/sample-cards";
import type { BoardController } from "../../client/tasks/board/use-board";
import type { TaskCard } from "../../client/tasks/model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never;
let renderer: TestRenderer.ReactTestRenderer | undefined;

afterEach(() => {
  act(() => closeCatchUp());
  act(() => renderer?.unmount());
  renderer = undefined;
});

const host = (root: ReactTestInstance, id: string) => root.find((node) => typeof node.type === "string" && node.props.testID === id);
const text = (node: ReactTestInstance): string => node.children.map((child) => (typeof child === "string" ? child : text(child))).join("");

describe("Catch up (this fork)", () => {
  it("deals the inbox one card at a time: next, back, done, then all caught up", () => {
    const base = sampleCards(Date.now()).find((card) => card.lane === "review")!;
    const cards: TaskCard[] = [
      { ...base, id: "one", title: "First task", lane: "review" },
      { ...base, id: "two", title: "Second task", lane: "review" },
    ];
    const onRead = vi.fn();
    const board = {
      language: "en", hostId: "h",
      lanes: { review: { id: "review", cards, hasMore: false, loading: false, reviewTriage: { one: { section: "decide", sectionStart: true, sectionCount: 2, stack: null } } } },
      cardById: (id: string) => cards.find((card) => card.id === id),
      callbacks: { onRead },
    } as unknown as BoardController;
    act(() => { renderer = TestRenderer.create(<CatchUp board={board} theme={theme} compact={false} />); });
    expect(renderer!.root.findAll((node) => node.props.testID === "catch-up")).toHaveLength(0);
    act(() => openCatchUp());
    const root = renderer!.root;
    expect(text(host(root, "catch-up-title"))).toBe("First task");
    expect(text(host(root, "catch-up-position"))).toBe("1 / 2");
    act(() => host(root, "catch-up-next").props.onPress());
    expect(text(host(root, "catch-up-title"))).toBe("Second task");
    act(() => host(root, "catch-up-back").props.onPress());
    act(() => host(root, "catch-up-mark-done").props.onPress());
    expect(onRead).toHaveBeenCalledWith(cards[0]);
    expect(text(host(root, "catch-up-title"))).toBe("Second task");
    act(() => host(root, "catch-up-next").props.onPress());
    expect(host(root, "catch-up-finished")).toBeDefined();
    act(() => host(root, "catch-up-done-close").props.onPress());
    expect(renderer!.root.findAll((node) => node.props.testID === "catch-up")).toHaveLength(0);
  });
});
