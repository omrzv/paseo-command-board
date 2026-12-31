import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => ({ ...await import("./helpers/rn-mock"), Icon: (props: object) => React.createElement("Icon", props) }));

import type { PermissionButton } from "../../client/tasks/actions";
import { LookBody, type LookShape } from "../../client/tasks/cards/look-card";
import { taskTokens } from "../../client/tasks/cards/tokens";
import { lookColors } from "../../client/tasks/look-colors";
import type { TaskCard } from "../../client/tasks/model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { surface0: "#ffffff", surface1: "#fafafa", surface2: "#eeeeee", border: "#dddddd", foreground: "#111111", foregroundMuted: "#777777", accent: "#3366ff", accentForeground: "#ffffff" } } as never;
const now = Date.parse("2026-12-31T11:05:00Z");
const buttons = [
  { key: "allow", label: "Allow", variant: "primary", kind: "respond", action: { behavior: "allow", id: null } },
  { key: "deny", label: "Deny", variant: "danger", kind: "respond", action: { behavior: "deny", id: null } },
] as unknown as PermissionButton[];

let renderer: ReturnType<typeof TestRenderer.create> | undefined;
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; });

function draw(shape: LookShape, card: Record<string, unknown>, over: Record<string, unknown> = {}) {
  const full = { id: "a", title: "Parser fuzzing", status: "idle", children: [], location: {}, timing: { updatedAt: "2026-12-31T11:00:00Z" }, ...card } as unknown as TaskCard;
  const props = { card: full, shape, colors: lookColors("#8ed14f", false), tokens: taskTokens(theme), theme, compact: false, name: full.title, tag: "Lab", buttons: [], now, language: "en", checkLabel: "Mark as read", ...over };
  act(() => { renderer = TestRenderer.create(React.createElement(LookBody, props as unknown as React.ComponentProps<typeof LookBody>)); });
  const find = (id: string) => renderer!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  const press = (id: string) => act(() => { renderer!.root.findAll((node) => node.props.testID === id && typeof node.props.onPress === "function")[0]!.props.onPress(); });
  return { find, press };
}

describe("a short card in the board's look", () => {
  it("answers a request on the card", () => {
    const onPermission = vi.fn();
    const { find, press } = draw("solid", { lane: "needs_input", permission: { kind: "tool", title: "Bash", summary: "make fuzz", remaining: 0 } }, { buttons, onPermission });
    expect(find("task-card-answers")).toHaveLength(1);
    press("task-card-answer-allow");
    press("task-card-answer-deny");
    expect(onPermission.mock.calls.map(([button]) => button.key)).toEqual(["allow", "deny"]);
  });

  it("offers a waiting plan to read", () => {
    const onPlan = vi.fn();
    draw("solid", { lane: "needs_input", permission: { kind: "plan", title: "Plan", summary: "New board", remaining: 0 } }, { buttons, onPlan }).press("task-card-view-plan");
    expect(onPlan).toHaveBeenCalledOnce();
  });

  it("marks a finished card read with its check, and gives a running one none", () => {
    const onCheck = vi.fn();
    draw("wash", { lane: "review" }, { onCheck }).press("task-card-read");
    expect(onCheck).toHaveBeenCalledOnce();
    act(() => renderer?.unmount());
    const running = draw("line", { lane: "running", status: "running" }, { animated: false });
    expect(running.find("task-card-read")).toHaveLength(0);
    expect(running.find("task-card-answers")).toHaveLength(0);
  });

  it("shows a review card's whole sentence and what it asks, never cut", () => {
    const summary = "Thirty two findings sorted, twenty eight are ready to send; INDEX.md lists them all in order.";
    const { find } = draw("wash", { lane: "review", ask: { kind: "action", ask: "Read the list and pick the ones to send", decisions: [] }, insight: { agentTitle: "", generatedAt: 0, summary: `${summary} More detail.` } }, { onCheck: vi.fn() });
    const sentence = find("task-card-sentence")[0]!;
    expect(sentence.props.children).toBe(summary);
    expect(sentence.props.numberOfLines).toBeUndefined();
    expect(find("task-card-ask")[0]!.props.numberOfLines).toBeUndefined();
  });

  it("keeps the answers on the card in the table, without the tag the row already names", () => {
    const { find } = draw("cell", { lane: "needs_input", permission: { kind: "tool", title: "Bash", summary: "make fuzz", remaining: 0 } }, { buttons });
    expect(find("task-card-answer-allow").length).toBeGreaterThan(0);
    expect(find("task-card-project-name")).toHaveLength(0);
  });
});
