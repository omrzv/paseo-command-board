import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return {
    ...rn,
    Icon: (props: object) => React.createElement("Icon", props),
    Modal: Object.assign(() => null, { Content: () => null }),
    FlatList: (props: Record<string, unknown>) => React.createElement("FlatList", props, props.ListEmptyComponent as React.ReactNode, props.ListFooterComponent as React.ReactNode),
  };
});
// Keep the real lanes, loading UI and data store; unrelated board chrome is outside this regression.
vi.mock("../../client/tasks/board/filter-bar", async (importOriginal) => ({ ...await importOriginal<object>(), DesktopToolbar: () => null, DesktopFilterBar: () => null }));
vi.mock("../../client/tasks/board/tablet-toolbar", () => ({ TabletToolbar: () => null }));
vi.mock("../../client/tasks/board/details-sidebar", () => ({ DetailsSidebar: () => null }));
// Stand-ins that report counts and offer the hide-all press, as the real columns do.
vi.mock("../../client/tasks/board/slack-column", async () => {
  const { useEffect } = await import("react");
  return { SlackColumn: (props: { onOpenCount?(count: number): void }) => { useEffect(() => props.onOpenCount?.(3), []); return React.createElement("SlackStub"); } };
});
vi.mock("../../client/tasks/board/todo-column", async () => {
  const { useEffect } = await import("react");
  return { TodoColumn: (props: { onCounts?(open: number, urgent: number): void; onHideAll?(): void }) => { useEffect(() => props.onCounts?.(5, 1), []); return React.createElement("TodoStub", { onHideAll: props.onHideAll }); } };
});
vi.mock("../../client/tasks/board/keys-column", () => ({ KeysColumn: () => null }));
vi.mock("../../client/tasks/board/artifacts-column", () => ({ ArtifactsColumn: () => null }));
vi.mock("../../client/tasks/board/standing-column", () => ({ StandingColumn: () => null }));
vi.mock("../../client/tasks/board/team-column", () => ({ TeamColumn: () => null }));
vi.mock("../../client/tasks/board/today-strip", () => ({ TodayStrip: () => null, PhoneToday: () => null }));
vi.mock("../../client/tasks/cards/card-hints", () => ({ BoardTips: () => null, tipProps: () => ({}) }));

import { Animated } from "react-native";
import { DEFAULT_TASKS_SETTINGS } from "../../shared/tasks-settings";
import { DesktopBoard } from "../../client/tasks/board/desktop-board";
import { LanePager } from "../../client/tasks/board/phone-board";
import { LoadMoreRow } from "../../client/tasks/board/board-parts";
import { EMPTY_PARAMS, resetBoardSessions } from "../../client/tasks/board/params";
import { BOARD_STRINGS } from "../../client/tasks/board/strings";
import { keepSameLanes, type BoardController } from "../../client/tasks/board/use-board";
import { filterLanes, useTasks, type TasksHandle, type TasksOptions } from "../../client/tasks/data";
import { EMPTY_FILTERS, LANE_ORDER, type LaneId, type LaneModel } from "../../client/tasks/model";
import { createFakePaseo, makeAgent } from "./helpers/fake-paseo";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme = { colors: { surface0: "#fff", surface1: "#fafafa", surface2: "#eee", border: "#ddd", foreground: "#111", foregroundMuted: "#777", accent: "#36f" } } as never;
const noop = () => {};
let renderer: ReturnType<typeof TestRenderer.create> | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.restoreAllMocks();
  resetBoardSessions();
  delete (globalThis as { __rnMockOS?: string }).__rnMockOS;
});

function boardFor(tasks: TasksHandle, query: string): BoardController {
  const lanes = filterLanes(tasks.lanes, { ...EMPTY_FILTERS, query });
  const board: Partial<BoardController> = {
    hostId: "loading-test", language: "en", strings: BOARD_STRINGS.en,
    settings: DEFAULT_TASKS_SETTINGS, laneWidth: DEFAULT_TASKS_SETTINGS.board.laneWidth,
    laneOrder: LANE_ORDER, params: { ...EMPTY_PARAMS, query },
    defaults: { hideSubtasks: false, doneWindow: "all" },
    tasks, lanes, hidden: Object.fromEntries(LANE_ORDER.map((id) => [id, tasks.lanes[id].cards.length - lanes[id].cards.length])) as Record<LaneId, number>,
    callbacks: { onReveal: noop }, visible: false, highlighted: null,
    cardById: (id: string) => tasks.byId.get(id),
  };
  return board as BoardController;
}

function layoutDesktop() {
  act(() => {
    renderer!.root.findAll((node) => (node.type as unknown) === "View" && typeof node.props.onLayout === "function")
      .forEach((node) => node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 3000, height: 800 } } }));
  });
}

function laneList(id: LaneId, compact: boolean): ReactTestInstance[] {
  const lane = renderer!.root.findByProps({ testID: compact ? `phone-lane-${id}` : `lane-${id}` });
  return lane.findAll((node) => (node.type as unknown) === "FlatList");
}

async function mount(fake: ReturnType<typeof createFakePaseo>, compact: boolean, lane: LaneId, options: TasksOptions, query = "no-matching-task") {
  let current!: TasksHandle;
  let updateOptions!: React.Dispatch<React.SetStateAction<TasksOptions>>;
  function Harness() {
    const [currentOptions, setOptions] = React.useState(options);
    updateOptions = setOptions;
    current = useTasks(fake.paseo, currentOptions);
    const board = boardFor(current, query);
    const rootRef = React.useRef(null);
    const handlers = React.useRef(null);
    const scrollToTop = React.useRef<(() => void) | null>(null);
    return compact
      ? <LanePager lane={lane} board={board} theme={theme} callbacks={{ onReveal: noop }} listRef={rootRef} scrollToTop={scrollToTop} breathing={new Animated.Value(1)} reduced locked={false} onDrag={noop} onSettle={noop} />
      : <DesktopBoard screen={{ theme, host: { id: "loading-test", label: "Local" }, layout: { compact: false, platform: "web" }, params: {} }} board={board} rootRef={rootRef} handlers={handlers} />;
  }
  await act(async () => { renderer = TestRenderer.create(<Harness />); });
  if (!compact) layoutDesktop();
  return { get current() { return current; }, updateOptions: (next: TasksOptions) => updateOptions(next) };
}

describe("Slack, My tasks and Team hide together (this fork)", () => {
  it("hides all three with one press, shows the waiting counts on the rail, and brings them back with one press", async () => {
    const fake = createFakePaseo({ agents: [makeAgent({ id: "task-1" })] });
    await mount(fake, false, "running", { doneWindow: "all", includeDone: true, includeArchived: false });
    const block = () => renderer!.root.find((node) => (node.type as unknown) === "View" && node.props.testID === "board-people-block");
    const rail = () => renderer!.root.findAll((node) => node.props.testID === "people-rail" && typeof node.type === "string");
    expect(rail()).toHaveLength(0);
    expect(block().props.style.display).toBeUndefined();
    // The fold is its own strip on the side's edge, not a button in My tasks.
    const todo = renderer!.root.find((node) => (node.type as unknown) === "TodoStub");
    expect(todo.props.onHideAll).toBeUndefined();
    const strip = renderer!.root.find((node) => node.props.testID === "people-hide" && typeof node.props.onPress === "function");
    act(() => strip.props.onPress());
    expect(renderer!.root.findAll((node) => node.props.testID === "people-hide")).toHaveLength(0);
    // Hidden, not unmounted: the columns keep counting for the rail.
    expect(block().props.style.display).toBe("none");
    expect(renderer!.root.findAll((node) => (node.type as unknown) === "SlackStub")).toHaveLength(1);
    expect(rail()).toHaveLength(1);
    const counts = rail()[0]!.findAll((node) => (node.type as unknown) === "Text").map((node) => node.props.children);
    expect(counts).toEqual([3, 5]);
    act(() => rail()[0]!.props.onPress());
    expect(rail()).toHaveLength(0);
    expect(block().props.style.display).toBeUndefined();
  });
});
