import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * This fork: the conversation's rows in Chat Polish's look
 * (`conversation-rows.tsx`), outside the host's timeline as the details
 * panel draws them.
 */

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return {
    Icon: (props: object) => React.createElement("Icon", props),
    Markdown: (props: { children: string }) => React.createElement("Markdown", props, props.children),
    ScrollView: rn.ScrollView,
    TextInput: rn.TextInput,
    copyText: vi.fn(async () => {}),
    useToast: () => ({ show() {}, error() {} }),
  };
});
const paseoHost = {};
vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ data: undefined }),
  usePaseo: () => paseoHost,
  useRpc: () => async () => null,
}));
await import("./helpers/quiet-renderer");
const { default: TestRenderer, act } = await import("react-test-renderer");
const { AgentConversation } = await import("../../client/tasks/cards/conversation");
const { taskTokens } = await import("../../client/tasks/cards/tokens");
const { previewSampleCards } = await import("../../client/tasks/sample-cards");

const THEME = { colors: {
  surface0: "#ffffff", surface1: "#f7f7f8", surface2: "#efeff1", border: "#e2e2e6",
  foreground: "#1b1b1f", foregroundMuted: "#6b6b75", accent: "#3b6fe0", accentForeground: "#ffffff",
  statusSuccess: "#1f8a5b", statusWarning: "#a36a00", statusDanger: "#d93636",
} };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("conversation rows in Chat Polish's look", () => {
  it("draws a turn of each kind without the host's timeline", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const rows = [
      { type: "user_message", text: "Fix the login bug" },
      { type: "reasoning", text: "**Looking**\n\nThe session expires early." },
      { type: "tool_call", callId: "c1", name: "Read", status: "completed", error: null, detail: { type: "read", filePath: "/repo/src/login.ts", content: "export {}" } },
      { type: "tool_call", callId: "c2", name: "Bash", status: "failed", error: "exit 1", detail: { type: "shell", command: "npm test", output: "1 failed" } },
      { type: "todo", items: [{ text: "Find it", completed: true }] },
      { type: "error", message: "Rate limited" },
      { type: "assistant_message", text: "Fixed in `src/login.ts`.\n\n- one\n- two" },
    ].map((item, index) => ({ key: `e:${index}`, item, seqStart: index, seqEnd: index, timestamp: "2026-12-08T09:00:00Z" }));
    const state = { status: "ready" as const, rows, epoch: "e", hasOlder: false, older: "idle" as const, error: null };
    const feed = { get: () => state, subscribe: () => () => {}, open: () => () => {}, loadOlder() {}, refresh() {} };
    const card = { ...previewSampleCards(Date.parse("2026-12-08T10:00:00Z")).find((sample) => sample.id === "sample-running")!, lane: "done" as const };
    let renderer: ReturnType<typeof TestRenderer.create> | undefined;
    await act(async () => {
      renderer = TestRenderer.create(<AgentConversation feed={feed as never} card={card} theme={THEME} tokens={taskTokens(THEME)} language="en" touch={false} padH={16} />);
    });
    const root = renderer!.root;
    const byId = (id: string) => root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    for (const id of ["detail-conversation-user", "detail-conversation-steps", "detail-conversation-notice", "detail-conversation-reply"]) expect(byId(id).length, id).toBeGreaterThan(0);
    // The steps between the prompt and the reply open to each of them.
    await act(async () => byId("detail-conversation-steps-row")[0]!.props.onPress());
    for (const id of ["detail-conversation-thought", "detail-conversation-tool", "detail-conversation-plan"]) expect(byId(id).length, id).toBeGreaterThan(0);
    const text = JSON.stringify(renderer!.toJSON());
    expect(text).toContain("Fix the login bug");
    expect(text).toContain("login.ts");
    expect(text).toContain("Rate limited");
    await act(async () => renderer!.unmount());
  });
});
