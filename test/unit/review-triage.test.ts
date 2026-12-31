import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => import("./helpers/rn-mock"));
import { OLDER_AFTER_MS, reviewSection, triageReview, withReviewInbox } from "../../client/tasks/board/review-triage";
import { sampleCards } from "../../client/tasks/sample-cards";
import { LANE_ORDER, type LaneModel, type TaskCard } from "../../client/tasks/model";
import type { Ask, AskKind } from "../../shared/asks";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const base = sampleCards(NOW).find((card) => card.lane === "review" && !card.parent)!;

function card(id: string, kind: AskKind | null, project: string, minutesAgo = 10, extra: Partial<TaskCard> = {}): TaskCard {
  const ask: Ask | null = kind ? { agentId: id, kind, ask: id, context: null, decisions: [], links: [], source: "agent", at: NOW - minutesAgo * 60_000 } : null;
  return {
    ...base, id, parent: null, subagent: undefined, status: "unread", lane: "review", ask,
    location: { ...base.location, projectId: project, projectName: project },
    timing: { ...base.timing, updatedAt: new Date(NOW - minutesAgo * 60_000).toISOString() },
    ...extra,
  } as TaskCard;
}

describe("the To review inbox", () => {
  it("sorts cards by what the person has to do", () => {
    expect(reviewSection(card("a", "decision", "p"), NOW)).toBe("decide");
    expect(reviewSection(card("a", "action", "p"), NOW)).toBe("do");
    expect(reviewSection(card("a", "review", "p"), NOW)).toBe("check");
    expect(reviewSection(card("a", null, "p"), NOW)).toBe("check");
    expect(reviewSection(card("a", "done", "p"), NOW)).toBe("update");
    expect(reviewSection(card("a", "review", "p", 1, { status: "failed" }), NOW)).toBe("do");
    expect(reviewSection(card("a", "decision", "p", OLDER_AFTER_MS / 60_000 + 5), NOW)).toBe("older");
  });

  it("orders sections, keeps a project's cards together under one header, and folds updates and older cards", () => {
    const cards = [
      card("check-1", "review", "web", 5),
      card("update-1", "done", "web", 1),
      card("decide-api-1", "decision", "api", 30),
      card("decide-web", "decision", "web", 2),
      card("decide-api-2", "decision", "api", 3),
      card("old", "action", "web", 5 * 24 * 60),
    ];
    const closed = triageReview(cards, NOW, { update: false, older: false });
    // Projects in the order of their most pressing (here newest) card.
    expect(closed.cards.map((c) => c.id)).toEqual(["decide-web", "decide-api-2", "decide-api-1", "check-1"]);
    expect(closed.folds).toMatchObject({ update: 1, older: 1 });
    expect(closed.triage["decide-web"]).toEqual({ section: "decide", sectionStart: true, sectionCount: 3, stack: null });
    expect(closed.triage["decide-api-2"]).toEqual({ section: "decide", sectionStart: false, sectionCount: 3, stack: { key: "api", name: "api", count: 2, start: true, end: false } });
    expect(closed.triage["decide-api-1"]).toMatchObject({ sectionStart: false, stack: { start: false, end: true } });
    expect(closed.triage["check-1"]).toMatchObject({ section: "check", sectionStart: true, stack: null });
    // The same card objects: memoized cards keep their render.
    expect(closed.cards[3]).toBe(cards[0]);
    const open = triageReview(cards, NOW, { update: true, older: true });
    expect(open.cards.map((c) => c.id).slice(-2)).toEqual(["update-1", "old"]);
  });

  it("leaves a sorted board as it is, and counts Older from the board's latest activity", () => {
    const lanes = Object.fromEntries(LANE_ORDER.map((id) => [id, { id, cards: [], hasMore: false, loading: false }])) as unknown as Record<(typeof LANE_ORDER)[number], LaneModel>;
    lanes.review = { ...lanes.review, cards: [card("a", "decision", "p", 5 * 24 * 60), card("b", "review", "p", 5 * 24 * 60 + 10)] };
    expect(withReviewInbox(lanes, true, NOW, { update: false, older: false })).toBe(lanes);
    // Five days quiet: the newest card is the reference, so nothing folds.
    const inbox = withReviewInbox(lanes, false, NOW, { update: false, older: false });
    expect(inbox.review.cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(inbox.review.reviewFolds).toMatchObject({ update: 0, older: 0 });
  });
});

describe("the Assistant stays out of the lanes (this fork)", () => {
  it("drops its card from every lane and leaves the lanes as they are without it", async () => {
    const { withoutCard } = await import("../../client/tasks/board/without-card");
    const lanes = Object.fromEntries(LANE_ORDER.map((id) => [id, { id, cards: [], hasMore: false, loading: false }])) as unknown as Record<(typeof LANE_ORDER)[number], LaneModel>;
    lanes.running = { ...lanes.running, cards: [card("assistant", null, "p"), card("other", null, "p")] };
    const without = withoutCard(lanes, "assistant");
    expect(without.running.cards.map((c) => c.id)).toEqual(["other"]);
    expect(without.review).toBe(lanes.review);
    expect(withoutCard(lanes, null)).toBe(lanes);
    expect(withoutCard(lanes, "nobody")).toBe(lanes);
  });
});

describe("still working, and × out of view (this fork)", () => {
  it("keeps a card whose agent waits on its own background work in Running, for two hours at most", async () => {
    const { withStillWorking, STILL_WORKING_MS } = await import("../../client/tasks/data");
    const working = card("w", "working", "p", 5);
    const moved = withStillWorking(working, NOW);
    expect(moved).toMatchObject({ lane: "running", status: "running", waitingOnSubtasks: true });
    expect(moved.ask).toBeUndefined();
    const stale = withStillWorking(working, NOW + STILL_WORKING_MS + 10 * 60_000);
    expect(stale.lane).toBe("review");
    expect(stale.ask).toBeUndefined();
    expect(withStillWorking(card("d", "decision", "p"), NOW).lane).toBe("review");
  });

  it("hides a review card until it has something newer", async () => {
    const { hideFromReview, isHiddenFromReview, resetReviewHiddenForTests } = await import("../../client/tasks/actions/review-hidden");
    const { withoutHiddenReview } = await import("../../client/tasks/board/without-card");
    resetReviewHiddenForTests();
    const update = card("u", "done", "p", 10);
    hideFromReview(update);
    expect(isHiddenFromReview(update)).toBe(true);
    const newer = { ...update, timing: { ...update.timing, updatedAt: new Date(NOW + 60_000).toISOString() } };
    expect(isHiddenFromReview(newer)).toBe(false);
    const lanes = Object.fromEntries(LANE_ORDER.map((id) => [id, { id, cards: [], hasMore: false, loading: false }])) as unknown as Record<(typeof LANE_ORDER)[number], LaneModel>;
    lanes.review = { ...lanes.review, cards: [update, card("x", "review", "p")] };
    expect(withoutHiddenReview(lanes, (c) => isHiddenFromReview(c)).review.cards.map((c) => c.id)).toEqual(["x"]);
    resetReviewHiddenForTests();
  });
});

describe("subagents have no card of their own (this fork)", () => {
  it("drops provider subagent cards from the lanes", async () => {
    const { withoutSubagentCards } = await import("../../client/tasks/board/without-card");
    const lanes = Object.fromEntries(LANE_ORDER.map((id) => [id, { id, cards: [], hasMore: false, loading: false }])) as unknown as Record<(typeof LANE_ORDER)[number], LaneModel>;
    lanes.running = { ...lanes.running, cards: [card("parent", null, "p"), { ...card("sub", null, "p"), subagent: { subtitle: "", type: "x" } } as unknown as TaskCard] };
    expect(withoutSubagentCards(lanes).running.cards.map((c) => c.id)).toEqual(["parent"]);
    expect(withoutSubagentCards(lanes).review).toBe(lanes.review);
  });

  it("with a time range shows every card inside it, none folded as older, and leaves out what is past it", () => {
    const day = 24 * 60;
    const cards = [card("new", "review", "web", 5), card("five-days", "action", "web", 5 * day), card("two-weeks", "review", "web", 14 * day)];
    const lanes = Object.fromEntries(LANE_ORDER.map((id) => [id, { id, cards: id === "review" ? cards : [], hasMore: false, loading: false }])) as unknown as Record<(typeof LANE_ORDER)[number], LaneModel>;
    const shown = (ms: number | null) => { const review = withReviewInbox(lanes, false, NOW, { update: false, older: false }, { ms }).review; expect(review.reviewFolds?.older).toBe(0); return review.cards.map((item) => item.id); };
    expect(shown(7 * day * 60_000)).toEqual(["five-days", "new"]);
    expect(shown(day * 60_000)).toEqual(["new"]);
    expect(shown(null)).toEqual(["five-days", "new", "two-weeks"]);
  });
});
