import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The app's AsyncStorage on a phone: Hermes has no `localStorage`.
const { saved, asyncStorage } = vi.hoisted(() => {
const saved = new Map<string, string>();
const asyncStorage = {
  multiGet(keys: string[], done: (errors: null, values: [string, string | null][]) => void) {
    setTimeout(() => done(null, keys.map((key) => [key, saved.get(key) ?? null])), 0);
  },
  multiSet(values: [string, string][], done: (errors: null) => void) {
    for (const [key, value] of values) saved.set(key, value);
    setTimeout(() => done(null), 0);
  },
};
return { saved, asyncStorage };
});
vi.mock("react-native", async () => ({ ...(await import("./helpers/rn-mock")), NativeModules: { RNCAsyncStorage: asyncStorage } }));

const card = (id: string, updatedAt: string) => ({ id, timing: { updatedAt, lastTurnEndedAt: null, lastUserMessageAt: null } }) as never;
const draft = (id: string) => ({ id, nonce: "n", agentId: "a", kind: "slack", state: "sent", createdAt: 1, slack: { channel: "C", label: "#x", text: "t", threadTs: null }, event: null, doneAt: 2, error: null, permalink: null }) as never;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("what × hides on a phone", () => {
  beforeEach(async () => {
    (globalThis as { __rnMockOS?: string }).__rnMockOS = "ios";
    saved.clear();
    vi.resetModules();
  });
  afterEach(() => {
    delete (globalThis as { __rnMockOS?: string }).__rnMockOS;
  });

  it("keeps an Updates card hidden after the app restarts", async () => {
    const first = await import("../../client/tasks/actions/review-hidden");
    first.hideFromReview(card("c1", "2026-12-09T10:00:00Z"));
    await settle();
    vi.resetModules();
    const restarted = await import("../../client/tasks/actions/review-hidden");
    expect(restarted.isHiddenFromReview(card("c1", "2026-12-09T10:00:00Z"))).toBe(false);
    await settle();
    expect(restarted.isHiddenFromReview(card("c1", "2026-12-09T10:00:00Z"))).toBe(true);
    expect(restarted.isHiddenFromReview(card("c1", "2026-12-09T11:00:00Z"))).toBe(false);
  });

  it("keeps a sent draft cleared after the app restarts", async () => {
    const first = await import("../../client/tasks/data/assistant-outbox");
    first.clearDraft("d1");
    await settle();
    vi.resetModules();
    const restarted = await import("../../client/tasks/data/assistant-outbox");
    restarted.shownDrafts([draft("d1")]);
    await settle();
    expect(restarted.shownDrafts([draft("d1"), draft("d2")]).map((entry: { id: string }) => entry.id)).toEqual(["d2"]);
  });
});
