import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
const toast = { show: vi.fn(), error: vi.fn() };
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return { ...rn, Icon: (props: object) => React.createElement("Icon", props), useToast: () => toast };
});
vi.mock("../../client/components/open-link", () => ({ openLink: vi.fn() }));
vi.mock("@getpaseo/plugin/client", async (importOriginal) => ({ ...await importOriginal<object>(), useRpc: () => vi.fn(async () => ({})) }));

import { AssistantColumn } from "../../client/tasks/board/assistant-panel";
import { resetAssistantOpenForTest, setAssistantOpen } from "../../client/tasks/board/assistant-state";
import { fileSize, OutboxCard } from "../../client/tasks/cards/outbox-card";
import { openLink } from "../../client/components/open-link";
import { taskTokens } from "../../client/tasks/cards/tokens";
import type { OutboxDraft } from "../../shared/assistant-rpc";
import type { BoardController } from "../../client/tasks/board/use-board";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme = { colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never;
let renderer: ReturnType<typeof TestRenderer.create> | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  setAssistantOpen(false);
  resetAssistantOpenForTest();
  vi.clearAllMocks();
});

const byTestId = (id: string) => renderer!.root.findAll((node) => node.props.testID === id && typeof node.type !== "string" ? true : node.props.testID === id);
const textOf = (node: TestRenderer.ReactTestInstance): string => node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

describe("the Assistant column", () => {
  it("draws nothing while closed, and offers to start the Assistant when there is none", () => {
    const board = { visible: true, cardById: () => undefined, paseo: {}, language: "en" } as unknown as BoardController;
    act(() => { renderer = TestRenderer.create(<AssistantColumn board={board} theme={theme} touch={false} />); });
    expect(renderer!.toJSON()).toBeNull();
    act(() => setAssistantOpen(true));
    expect(byTestId("assistant-column").length).toBeGreaterThan(0);
    expect(byTestId("assistant-start").length).toBeGreaterThan(0);
    act(() => { byTestId("assistant-close")[0]!.props.onPress(); });
    expect(renderer!.toJSON()).toBeNull();
  });
});

describe("an outbox card", () => {
  const tokens = taskTokens(theme);
  const slack: OutboxDraft = { id: "d1", nonce: "n1", agentId: "a", kind: "slack", state: "pending", createdAt: 1, slack: { channel: "C1", label: "#eng", text: "Deploying now", threadTs: null, files: [] }, event: null, doneAt: null, error: null, permalink: null };

  it("sends a Slack draft only on Send, with the person's edit", async () => {
    const act$ = vi.fn(async () => null);
    act(() => { renderer = TestRenderer.create(<OutboxCard draft={slack} tokens={tokens} act={act$} />); });
    expect(textOf(renderer!.root)).toContain("Slack to #eng");
    expect(textOf(renderer!.root)).toContain("Waiting for your Send");
    expect(act$).not.toHaveBeenCalled();
    act(() => { byTestId("outbox-edit-toggle")[0]!.props.onPress(); });
    act(() => { byTestId("outbox-edit")[0]!.props.onChangeText("Deploying in 5"); });
    await act(async () => { byTestId("outbox-send")[0]!.props.onPress(); });
    expect(act$).toHaveBeenCalledWith(slack, "send", "Deploying in 5");
    expect(toast.show).toHaveBeenCalledWith("Sent to #eng");
  });

  it("shows a draft's attachments: name, size and where it is, uploaded only on Send", () => {
    const withFile: OutboxDraft = { ...slack, slack: { ...slack.slack!, files: [{ path: "/Users/me/Desktop/vendors.xlsx", name: "vendors.xlsx", size: 48_300 }] } };
    act(() => { renderer = TestRenderer.create(<OutboxCard draft={withFile} tokens={tokens} act={vi.fn(async () => null)} />); });
    expect(byTestId("outbox-file").length).toBeGreaterThan(0);
    const text = textOf(renderer!.root);
    expect(text).toContain("vendors.xlsx");
    expect(text).toContain("47 KB");
    expect(text).toContain("/Users/me/Desktop/vendors.xlsx");
    expect(text).toContain("Uploaded with the message when you press Send.");
    expect(fileSize(512)).toBe("512 B");
    expect(fileSize(3.2 * 1024 * 1024)).toBe("3.2 MB");
  });

  it("opens an event in Google Calendar and notes it", async () => {
    const event: OutboxDraft = { ...slack, kind: "event", slack: null, event: { title: "Focus", start: "2026-12-08T14:00:00+00:00", end: "2026-12-08T16:00:00+00:00", description: "", location: "", url: "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Focus" } };
    const act$ = vi.fn(async () => null);
    act(() => { renderer = TestRenderer.create(<OutboxCard draft={event} tokens={tokens} act={act$} />); });
    expect(byTestId("outbox-send")).toHaveLength(0);
    await act(async () => { byTestId("outbox-open-event")[0]!.props.onPress(); });
    expect(openLink).toHaveBeenCalledWith(event.event!.url);
    expect(act$).toHaveBeenCalledWith(event, "opened", undefined);
  });
});
