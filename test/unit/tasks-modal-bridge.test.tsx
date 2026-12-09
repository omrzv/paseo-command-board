import React, { useContext } from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.hoisted(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
vi.mock("react-native", async () => import("./helpers/rn-mock"));

// The phone's host sheet: `Modal.Content`'s children are drawn in a portal that
// bridges only the host's contexts. Here they are kept and drawn in a root of their own.
const portal = vi.hoisted(() => ({ children: null as unknown }));
vi.mock("@getpaseo/plugin/client/ui", () => {
  const Modal = (props: { children?: unknown }) => props.children as never;
  Modal.Content = (props: { children?: unknown }) => { portal.children = props.children; return null; };
  return { Modal, Icon: () => null };
});

describe("the board's sheets on a phone", () => {
  it("carry the board's contexts into the host's portal, so an ask's options can reach the agent", async () => {
    const { Modal } = await import("../../client/tasks/modal");
    const { AgentSendContext } = await import("../../client/tasks/actions/pending-answers");
    const { BoardAgentsContext } = await import("../../client/tasks/board/slack-forward");
    const { MenuBoundsContext } = await import("../../client/ui/menu/cascade-menu");
    const { TasksFontScale } = await import("../../client/tasks/typography");
    const font = { scale: 15 / 14, adjustment: 1 };
    const send = vi.fn(async () => {});
    const agents = new Map();
    const bounds = { current: null };
    const seen: unknown[] = [];
    function Probe() {
      seen.push(useContext(AgentSendContext), useContext(BoardAgentsContext), useContext(MenuBoundsContext), useContext(TasksFontScale));
      return null;
    }
    act(() => {
      TestRenderer.create(
        <AgentSendContext.Provider value={send}>
          <BoardAgentsContext.Provider value={agents}>
            <MenuBoundsContext.Provider value={bounds}>
              <TasksFontScale.Provider value={font}>
              <Modal title="Details" open onOpenChange={() => {}}>
                <Modal.Content><Probe /></Modal.Content>
              </Modal>
              </TasksFontScale.Provider>
            </MenuBoundsContext.Provider>
          </BoardAgentsContext.Provider>
        </AgentSendContext.Provider>,
      );
    });
    act(() => { TestRenderer.create(portal.children as React.ReactElement); });
    expect(seen).toEqual([send, agents, bounds, font]);
  });
});
