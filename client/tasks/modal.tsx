import React, { useContext, type ComponentProps, type ReactNode } from "react";
import { Modal as HostModal } from "@getpaseo/plugin/client/ui";
import { AgentSendContext } from "./actions/pending-answers";
import { BoardAgentsContext } from "./board/slack-forward";
import { CheckbackReadContext } from "./cards/checkback-section";
import { MenuBoundsContext } from "../ui/menu/cascade-menu";

/**
 * This fork: the host's `Modal`, with the board's own contexts carried into
 * the sheet. On iOS and Android the host draws `Modal.Content`'s children in
 * its own portal (`AdaptiveModalSheet`), which bridges only the host's
 * contexts: without this an ask's options in the phone's details sheet had no
 * way to reach the agent (`AgentSendContext` was null) and did nothing.
 * `Modal.Content` itself renders where it is written, inside the board, so it
 * can read them there and provide them again around its children.
 */

type ContentProps = ComponentProps<typeof HostModal.Content>;

function carry(children: ReactNode, values: { send: unknown; agents: unknown; checkbacks: unknown; bounds: unknown }): ReactNode {
  return (
    <AgentSendContext.Provider value={values.send as never}>
      <BoardAgentsContext.Provider value={values.agents as never}>
        <CheckbackReadContext.Provider value={values.checkbacks as never}>
          <MenuBoundsContext.Provider value={values.bounds as never}>{children}</MenuBoundsContext.Provider>
        </CheckbackReadContext.Provider>
      </BoardAgentsContext.Provider>
    </AgentSendContext.Provider>
  );
}

export function ModalContent(props: ContentProps) {
  const values = {
    send: useContext(AgentSendContext),
    agents: useContext(BoardAgentsContext),
    checkbacks: useContext(CheckbackReadContext),
    bounds: useContext(MenuBoundsContext),
  };
  return <HostModal.Content {...props}>{carry(props.children, values)}</HostModal.Content>;
}

function ModalRoot(props: ComponentProps<typeof HostModal>) {
  return <HostModal {...props} />;
}

/** `Content` is the carrying one; the host's `supportsFooter` is read from it when asked (a host may set it late). */
export const Modal = Object.defineProperty(Object.assign(ModalRoot, { Content: ModalContent }), "supportsFooter", {
  get: () => (HostModal as typeof HostModal & { supportsFooter?: boolean }).supportsFooter,
}) as typeof ModalRoot & { Content: typeof ModalContent; supportsFooter?: boolean };
