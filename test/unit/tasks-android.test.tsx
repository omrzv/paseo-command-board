import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => ({ ...(await import("./helpers/rn-mock")), Icon: (props: object) => React.createElement("Icon", props) }));

import { BackHandler, Keyboard } from "./helpers/rn-mock";
import { useAndroidBack } from "../../client/tasks/phone/android-back";
import { KeyboardRoom } from "../../client/tasks/phone/keyboard-room";
import { CatchUp, closeCatchUp, openCatchUp, useCatchUpOpen } from "../../client/tasks/board/catch-up";
import type { BoardController } from "../../client/tasks/board/use-board";

const scope = globalThis as { __rnMockOS?: string };
let renderer: TestRenderer.ReactTestRenderer | undefined;
afterEach(() => {
  act(() => closeCatchUp());
  act(() => renderer?.unmount());
  renderer = undefined;
  delete scope.__rnMockOS;
});

function Back(props: { active: boolean; onBack(): void }) {
  useAndroidBack(props.active, props.onBack);
  return null;
}

describe("Android's Back button", () => {
  it("is taken only while something is open, and only on Android", () => {
    const onBack = vi.fn();
    scope.__rnMockOS = "android";
    act(() => { renderer = TestRenderer.create(<Back active={false} onBack={onBack} />); });
    expect(BackHandler.__emit("hardwareBackPress")).toBe(false);
    act(() => renderer!.update(<Back active onBack={onBack} />));
    expect(BackHandler.__emit("hardwareBackPress")).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    act(() => renderer!.update(<Back active={false} onBack={onBack} />));
    expect(BackHandler.__count("hardwareBackPress")).toBe(0);
    act(() => renderer!.unmount());
    scope.__rnMockOS = "ios";
    act(() => { renderer = TestRenderer.create(<Back active onBack={onBack} />); });
    expect(BackHandler.__count("hardwareBackPress")).toBe(0);
  });

  it("closes Catch up instead of leaving the board", () => {
    scope.__rnMockOS = "android";
    const board = { language: "en", hostId: "h", visible: true, lanes: { review: { id: "review", cards: [], hasMore: false, loading: false } }, cardById: () => undefined, callbacks: {} } as unknown as BoardController;
    let open = false;
    function Probe() { open = useCatchUpOpen(); return null; }
    act(() => { renderer = TestRenderer.create(<><CatchUp board={board} theme={{ colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never} compact /><Probe /></>); });
    act(() => openCatchUp());
    expect(open).toBe(true);
    let handled = false;
    act(() => { handled = BackHandler.__emit("hardwareBackPress"); });
    expect(handled).toBe(true);
    expect(open).toBe(false);
  });
});

describe("the keyboard on Android", () => {
  const room = () => renderer!.root.find((node) => typeof node.type === "string" && node.props.testID === "room");
  const padding = () => [room().props.style].flat(3).reduce((at: number | undefined, style: { paddingBottom?: number } | null) => style?.paddingBottom ?? at, undefined);

  it("pads a view by the part of it the keyboard covers, and lets go when it hides", () => {
    scope.__rnMockOS = "android";
    act(() => {
      renderer = TestRenderer.create(<KeyboardRoom testID="room" style={{ flex: 1 }}><></></KeyboardRoom>, {
        createNodeMock: () => ({ measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 80, 400, 700) }),
      });
    });
    expect(padding()).toBeUndefined();
    act(() => { Keyboard.__emit("keyboardDidShow", { endCoordinates: { screenY: 500, height: 300 } }); });
    expect(padding()).toBe(280);
    act(() => { Keyboard.__emit("keyboardDidHide", {}); });
    expect(padding()).toBeUndefined();
  });

  it("adds nothing where the window already shrank above the keyboard", () => {
    scope.__rnMockOS = "android";
    act(() => {
      renderer = TestRenderer.create(<KeyboardRoom testID="room"><></></KeyboardRoom>, {
        createNodeMock: () => ({ measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 80, 400, 420) }),
      });
    });
    act(() => { Keyboard.__emit("keyboardDidShow", { endCoordinates: { screenY: 500, height: 300 } }); });
    expect(padding()).toBeUndefined();
  });

  it("does nothing on iOS, where KeyboardAvoidingView does it", () => {
    scope.__rnMockOS = "ios";
    act(() => { renderer = TestRenderer.create(<KeyboardRoom testID="room"><></></KeyboardRoom>); });
    expect(Keyboard.__count("keyboardDidShow")).toBe(0);
  });
});
