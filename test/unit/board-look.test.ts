import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Meeting } from "../../shared/calendar-rpc";
import type { BoardProject } from "../../shared/projects-rpc";
import { setNewLookForTests } from "../../client/tasks/look";
import { contrastRatio, lookColors, SOLID_CONTRAST } from "../../client/tasks/look-colors";
import { answerableDecision, cardAge, cardStrength, firstSentence, reviewSentence, stateWords } from "../../client/tasks/look-card-model";
import { dayBlocks, dayRange } from "../../client/tasks/board/day-line-model";
import { tagsThatFit } from "../../client/tasks/board/tag-fit";
import { TABLE_LANES, tableLayout, tagCardOrder, tagRows } from "../../client/tasks/board/tags-model";
import { tagIcon } from "../../client/tasks/board/tag-icon";
import { boardLaneLayout, laneWidthIn } from "../../client/tasks/board/navigation";
import { boardLaneOrder, type LaneId, type TaskCard } from "../../client/tasks/model";

const NOW = Date.parse("2026-12-31T11:05:00");
const HOUR = 3_600_000;
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const card = (over: Record<string, unknown>) => ({ id: "a", lane: "review", status: "idle", children: [], timing: {}, ...over }) as unknown as TaskCard;
const tag = (id: string, name = id): BoardProject => ({ id, name, color: "#4da3ff" }) as BoardProject;

describe("the board's look: colours", () => {
  it("keeps white text readable on every filled card, light and dark", () => {
    for (const color of ["#4da3ff", "#8ed14f", "#f2c94c", "#ff7a59", "#e86ea4", "#22b8cf", "#a5876b", null, "nonsense"]) {
      for (const dark of [false, true]) expect(contrastRatio(lookColors(color, dark).solid, "#ffffff"), `${color}`).toBeGreaterThanOrEqual(SOLID_CONTRAST);
    }
  });

  it("draws a brown tag and a card with no tag in the slate family, not brown", () => {
    const blueLeads = (hex: string) => parseInt(hex.slice(5, 7), 16) > parseInt(hex.slice(1, 3), 16);
    expect(blueLeads(lookColors("#a5876b", false).solid)).toBe(true);
    expect(blueLeads(lookColors(null, false).solid)).toBe(true);
  });
});

describe("the board's look: cards", () => {
  it("fills what waits for an answer, washes what is to look at, and draws the rest as lines", () => {
    const decision = { ask: { kind: "decision", ask: "Which one?" } };
    expect(cardStrength(card({ lane: "needs_input" }))).toBe("solid");
    expect(cardStrength(card(decision))).toBe("solid");
    expect(cardStrength(card(decision), true)).toBe("wash");
    expect(answerableDecision(card({ ...decision, lane: "done" }), false)).toBe(false);
    expect(cardStrength(card({}))).toBe("wash");
    expect(cardStrength(card({ lane: "running" }))).toBe("line");
    expect(cardStrength(card({ lane: "done" }))).toBe("line");
  });

  it("says what a waiting card wants in one line", () => {
    const wants = (permission: object) => stateWords(card({ lane: "needs_input", permission: { remaining: 0, title: "", ...permission } }));
    expect(wants({ kind: "tool", summary: "make\n fuzz" })).toEqual({ text: "Wants to run", strong: "make fuzz" });
    expect(wants({ kind: "question", summary: "Which dates?", remaining: 2 }).text).toBe("Which dates? (+2)");
    expect(wants({ kind: "plan", summary: "New board" }).text).toBe("Plan ready: New board");
    expect(stateWords(card({ status: "failed", error: "No  network" })).text).toBe("No network");
  });

  it("gives a waiting card an age even with no attention time", () => {
    expect(cardAge(card({ lane: "needs_input", timing: { attentionAt: ago(9), updatedAt: ago(1) } }), NOW)).toBe("9m");
    expect(cardAge(card({ lane: "needs_input", timing: { attentionAt: null, turnStartedAt: null, updatedAt: ago(130) } }), NOW)).toBe("2h");
    expect(cardAge(card({ lane: "needs_input", timing: {} }), NOW)).toBe("");
  });
});

describe("the board's look: lanes", () => {
  beforeEach(() => setNewLookForTests(true));
  afterEach(() => setNewLookForTests(false));

  it("puts review before running", () => {
    expect(boardLaneOrder(true)).toEqual(["needs_input", "review", "running", "done", "archived"]);
    expect(boardLaneOrder(false)).toEqual(["needs_input", "review", "running", "done"]);
    setNewLookForTests(false);
    expect(boardLaneOrder(false)).toEqual(["needs_input", "running", "review", "done"]);
  });

  it("gives waiting and review the most room, fits a normal window and scrolls a narrow one", () => {
    const order = boardLaneOrder(false);
    const layout = boardLaneLayout(1130, order, []);
    expect(layout.scroll).toBe(false);
    expect(laneWidthIn(layout, "review")).toBeGreaterThan(laneWidthIn(layout, "running"));
    expect(laneWidthIn(layout, "running")).toBeGreaterThan(laneWidthIn(layout, "done"));
    expect(boardLaneLayout(600, order, []).scroll).toBe(true);
    expect(laneWidthIn(boardLaneLayout(1130, order, ["done"]), "review")).toBeGreaterThan(laneWidthIn(layout, "review"));
    expect(laneWidthIn(boardLaneLayout(1130, order, [], "wide"), "review")).toBeGreaterThan(laneWidthIn(layout, "review"));
  });
});

describe("the board's look: the day on one line", () => {
  const start = Date.parse("2026-12-31T00:00:00");
  const meeting = (id: string, from: number, hours: number, title = id, over: Partial<Meeting> = {}) => ({ id, title, start: start + from * HOUR, end: start + (from + hours) * HOUR, allDay: false, attendees: [], ...over }) as unknown as Meeting;

  it("covers the working day and stretches for an early or late meeting", () => {
    const usual = dayRange([], start);
    expect(usual).toEqual({ from: start + 8.75 * HOUR, to: start + 18.25 * HOUR });
    const long = dayRange([meeting("early", 7, 1), meeting("late", 21, 1)], start);
    expect(long.from).toBeLessThan(start + 7 * HOUR);
    expect(long.to).toBeGreaterThan(start + 22 * HOUR);
  });

  it("shows every meeting, none over another or past the edge, even when they overlap", () => {
    const day = [meeting("a", 9, 0.5, "Daily"), meeting("b", 9, 1, "Planning"), meeting("c", 9.25, 0.25, "Call"), meeting("d", 18, 0.25, "A late meeting with a long name")];
    for (const width of [320, 700, 1500]) {
      const blocks = dayBlocks(day, dayRange(day, start), width, NOW, "d");
      expect(blocks.map((block) => block.meeting.id)).toEqual(["a", "b", "c", "d"]);
      blocks.forEach((block, index) => {
        expect(block.width).toBeGreaterThan(0);
        expect(block.left).toBeGreaterThanOrEqual(0);
        expect(block.left + block.width).toBeLessThanOrEqual((blocks[index + 1]?.left ?? width) + 0.001);
      });
      expect(blocks[3]!.focus).toBe(true);
      expect(blocks[0]!.past).toBe(true);
    }
  });
});

describe("the board's look: tags", () => {
  it("shows the tag chips that fit and leaves room for the rest", () => {
    const names = ["Lab", "Board", "Papers", "Vendors"];
    expect(tagsThatFit(names, 2000)).toBe(4);
    expect(tagsThatFit(names, 0)).toBe(0);
    const some = tagsThatFit(names, 220);
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(4);
  });

  it("puts every card in its tag's row and its lane's column; a subtask goes with its parent's tag", () => {
    const lanes = (over: Partial<Record<LaneId, TaskCard[]>>) => Object.fromEntries((["needs_input", "review", "running", "done", "archived"] as const).map((id) => [id, { cards: over[id] ?? [] }])) as unknown as Parameters<typeof tagRows>[2];
    const tags = [tag("old"), tag("lab"), tag("board"), tag("quiet")];
    const tagOf = new Map([["1", tags[1]!], ["2", tags[1]!], ["3", tags[2]!], ["5", tags[2]!], ["6", tags[0]!]]);
    const { rows, quiet } = tagRows(tags, tagOf, lanes({
      running: [card({ id: "1" }), card({ id: "child", parent: { id: "3" } })],
      needs_input: [card({ id: "2" })],
      review: [card({ id: "3" }), card({ id: "4" })],
      done: [card({ id: "5" }), card({ id: "6" }), card({ id: "7", parent: { id: "6" } }), card({ id: "8", parent: { id: "6" } })],
    }));
    const shape = rows.map((row) => [row.tag?.id ?? null, ...TABLE_LANES.map((lane) => row.cells[lane].map((item) => item.id).join(" "))]);
    expect(shape).toEqual([["lab", "2", "", "1", ""], ["board", "", "3", "child", "5"], [null, "", "4", "", ""], ["old", "", "", "", "6 7 8"]]);
    expect(quiet.map((item) => item.id)).toEqual(["quiet"]);
    expect(tagCardOrder(rows)).toEqual(["2", "1", "3", "child", "5", "4", "6", "7"]);
  });

  it("fits the table to the board and only scrolls it once the columns get too narrow", () => {
    expect(tableLayout(1130).total).toBe(1130);
    const { columns, total } = tableLayout(1130);
    expect(TABLE_LANES.reduce((sum, lane) => sum + columns[lane], 0)).toBeLessThan(total);
    expect(columns.review).toBeGreaterThan(columns.done);
    expect(tableLayout(500).total).toBeGreaterThan(500);
  });

  it("gives every tag a picture, the same one each time", () => {
    for (const name of ["Lab", "Talks", "Something else", "", null]) expect(tagIcon(name)).toMatch(/^[A-Z]/);
    expect(tagIcon("Something else")).toBe(tagIcon("Something else"));
  });
});

describe("the board's look: a review card's sentence", () => {
  it("takes the first whole sentence, past dots inside names", () => {
    expect(firstSentence("Sorted v1.2 files; INDEX.md is ready. More follows.")).toBe("Sorted v1.2 files; INDEX.md is ready.");
    expect(firstSentence("No dot at all")).toBe("No dot at all");
  });

  it("says what was done and what is asked, once each", () => {
    const insight = { summary: "Done and checked." };
    expect(reviewSentence(card({ insight, ask: { kind: "action", ask: "Pick one" } }))).toEqual({ summary: "Done and checked.", ask: "Pick one" });
    expect(reviewSentence(card({ insight, ask: { kind: "action", ask: "Pick one" } }), true).ask).toBe("");
    expect(reviewSentence(card({ insight, ask: { kind: "done", ask: "Nothing" } })).ask).toBe("");
    expect(reviewSentence(card({}))).toEqual({ summary: "Ready for review", ask: "" });
  });
});
