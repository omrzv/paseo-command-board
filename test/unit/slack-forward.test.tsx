import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

const rpcs = vi.hoisted(() => new Map<string, ReturnType<typeof vi.fn>>());
vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => ({ Icon: (props: object) => React.createElement("Icon", props) }));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: (definition: { name: string }) => rpcs.get(definition.name) }));

import { SlackColumn } from "../../client/tasks/board/slack-column";
import { BoardAgentsContext, forwardTargets, slackForwardText } from "../../client/tasks/board/slack-forward";
import { AgentSendContext } from "../../client/tasks/actions/pending-answers";
import { sampleCards } from "../../client/tasks/sample-cards";
import type { LaneId, TaskCard } from "../../client/tasks/model";
import type { SlackItem } from "../../shared/slack-rpc";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme = { colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never;

const message: SlackItem = {
  id: "C1:1700000000.000100",
  channelId: "C1",
  where: "#eng",
  from: "dana",
  text: "The deploy broke the export.\n\nCan you look?",
  permalink: "https://acme.slack.com/archives/C1/p1700000000000100",
  at: Date.parse("2026-12-08T10:00:00Z"),
  kind: "request",
  title: "Look at the broken export",
  links: [],
  state: "open",
  replied: false,
};

function card(id: string, title: string, lane: LaneId, updatedAt: string, projectName = "paseo"): TaskCard {
  const base = sampleCards(Date.parse("2026-12-08T12:00:00Z"))[0]!;
  return {
    ...base,
    id,
    title,
    lane,
    insight: null,
    location: { ...base.location, projectName, workspaceTitle: null, branch: null },
    timing: { ...base.timing, updatedAt, lastUserMessageAt: null, turnStartedAt: null, attentionAt: null },
  };
}

const agents = [
  card("a-old", "Export to CSV", "done", "2026-12-08T08:00:00Z"),
  card("a-new", "Fix the deploy pipeline", "running", "2026-12-08T11:00:00Z", "infra"),
  card("a-archived", "Old export work", "archived", "2026-12-08T11:30:00Z"),
];

describe("forwarding a Slack message to an agent", () => {
  it("puts the note first, then the message quoted with sender, channel and link", () => {
    expect(slackForwardText(message, "  This is the bug from standup ")).toBe(
      "This is the bug from standup\n\nSlack message from dana in #eng:\n> The deploy broke the export.\n>\n> Can you look?\nhttps://acme.slack.com/archives/C1/p1700000000000100",
    );
    expect(slackForwardText(message, "")).toBe(
      "Slack message from dana in #eng:\n> The deploy broke the export.\n>\n> Can you look?\nhttps://acme.slack.com/archives/C1/p1700000000000100",
    );
  });

  it("lists the agents most recently active first, leaves out archived ones, and searches title and project", () => {
    expect(forwardTargets(agents, "").map((entry) => entry.id)).toEqual(["a-new", "a-old"]);
    expect(forwardTargets(agents, "export").map((entry) => entry.id)).toEqual(["a-old"]);
    expect(forwardTargets(agents, "INFRA deploy").map((entry) => entry.id)).toEqual(["a-new"]);
    expect(forwardTargets(agents, "nothing")).toEqual([]);
  });
});

describe("the Slack card's Agent button", () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; rpcs.clear(); });

  const status = { connected: true, team: "Acme", user: "me", lastScanAt: 1, scanning: false, error: null };
  const byTestId = (id: string) => renderer!.root.find((node) => node.props.testID === id && typeof node.type === "string");
  const button = (label: string) => renderer!.root.find((node) => node.props.accessibilityLabel === label && node.props.onPress);
  const textOf = (node: ReactTestInstance): string => node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

  async function mount(send: ((agentId: string, text: string) => Promise<void>) | null) {
    const setState = vi.fn(async () => ({ ok: true }));
    rpcs.set("slack.inbox", vi.fn(async () => ({ items: [message], status })));
    rpcs.set("slack.set-state", setState);
    rpcs.set("slack.scan", vi.fn(async () => ({ status })));
    rpcs.set("todos.add", vi.fn(async () => ({})));
    const byId = new Map(agents.map((entry) => [entry.id, entry]));
    await act(async () => {
      renderer = TestRenderer.create(
        <AgentSendContext.Provider value={send}>
          <BoardAgentsContext.Provider value={byId}>
            <SlackColumn theme={theme} width={320} visible />
          </BoardAgentsContext.Provider>
        </AgentSendContext.Provider>,
      );
    });
    return { setState };
  }

  it("picks an agent, adds a note, sends one message, and closes the item naming the agent", async () => {
    const send = vi.fn(async (_agentId: string, _text: string) => {});
    const { setState } = await mount(send);
    await act(async () => button("Agent").props.onPress());
    const options = renderer!.root.findAll((node) => typeof node.type === "string" && String(node.props.testID ?? "").startsWith("slack-agent-option-"));
    expect(options.map((node) => node.props.testID)).toEqual(["slack-agent-option-a-new", "slack-agent-option-a-old"]);
    await act(async () => byTestId("slack-agent-search").props.onChangeText("csv"));
    await act(async () => byTestId("slack-agent-option-a-old").props.onPress());
    await act(async () => byTestId("slack-agent-note").props.onChangeText("Related to your CSV work"));
    await act(async () => byTestId("slack-agent-send").props.onPress());

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("a-old", slackForwardText(message, "Related to your CSV work"));
    expect(setState).toHaveBeenCalledWith({ id: message.id, state: "done", sentTo: "Export to CSV" });
    expect(textOf(byTestId("slack-sent-to"))).toBe("Sent to Export to CSV");
    expect(renderer!.root.findAll((node) => node.props.testID === "slack-agent-picker")).toHaveLength(0);
  });

  it("offers only the person's own agents, not a subagent or one another agent started", async () => {
    agents.push(
      { ...card("a-sub", "Helper", "review", "2026-12-08T11:50:00Z"), subagent: { subtitle: "", type: "x" } } as unknown as TaskCard,
      { ...card("a-child", "Started by another", "review", "2026-12-08T11:55:00Z"), parent: { id: "a-new", title: "Fix the deploy pipeline" } } as unknown as TaskCard,
    );
    try {
      await mount(vi.fn(async () => {}));
      await act(async () => button("Agent").props.onPress());
      const options = renderer!.root.findAll((node) => typeof node.type === "string" && String(node.props.testID ?? "").startsWith("slack-agent-option-"));
      expect(options.map((node) => node.props.testID)).toEqual(["slack-agent-option-a-new", "slack-agent-option-a-old"]);
    } finally {
      agents.length = 3;
    }
  });

  it("keeps the picker and shows the error when the send fails", async () => {
    const send = vi.fn(async () => { throw new Error("agent is gone"); });
    const { setState } = await mount(send);
    await act(async () => button("Agent").props.onPress());
    await act(async () => byTestId("slack-agent-option-a-new").props.onPress());
    await act(async () => byTestId("slack-agent-send").props.onPress());
    expect(setState).not.toHaveBeenCalled();
    expect(renderer!.root.findAll((node) => (node.type as unknown) === "Text" && textOf(node) === "agent is gone")).toHaveLength(1);
  });

  it("offers no Agent button where the board cannot send", async () => {
    await mount(null);
    expect(renderer!.root.findAll((node) => node.props.accessibilityLabel === "Agent")).toHaveLength(0);
  });
});
