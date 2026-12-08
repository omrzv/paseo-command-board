import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => ({ ...(await import("./helpers/rn-mock")), Icon: (props: object) => React.createElement("Icon", props) }));

import { ReviewCell } from "../../client/tasks/board/review-inbox";
import { sampleCards } from "../../client/tasks/sample-cards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never;

describe("updates in To review (this fork)", () => {
  it("clears an update with ×, and only updates have it", () => {
    const card = sampleCards(Date.now()).find((c) => c.lane === "review")!;
    const onClear = vi.fn();
    const cell = (section: "update" | "check") => (
      <ReviewCell card={card} triage={{ section, sectionStart: false, sectionCount: 1, stack: null }} theme={theme} language="en" onClear={onClear}>
        <React.Fragment />
      </ReviewCell>
    );
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(cell("update")); });
    const clear = renderer.root.find((node) => typeof node.type === "string" && node.props.testID === "review-clear");
    act(() => clear.props.onPress());
    expect(onClear).toHaveBeenCalledWith(card);
    act(() => renderer.update(cell("check")));
    expect(renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === "review-clear")).toHaveLength(0);
    act(() => renderer.unmount());
  });
});
