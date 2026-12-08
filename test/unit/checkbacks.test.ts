import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkbackText, createCheckbackStore, createPaseoKeeper, registerCheckbacksServer, runDueCheckbacks, scheduleCheckbackTool,
} from "../../server/checkbacks";
import { createStopMarks } from "../../server/tasks/stop-marks";
import { registerTasksServer } from "../../server/tasks/register";
import { checkbackPresets, checkbackTip, checkbackWhen, parseCheckbackTime } from "../../shared/checkback-time";
import { DEFAULT_CHECKBACK_MESSAGE } from "../../shared/checkbacks-rpc";
import { groupCheckbacks } from "../../client/tasks/data/checkbacks";
import type { PaseoApi } from "../../server/paseo-types";

const T0 = Date.parse("2026-12-08T10:00:00Z");
const MIN = 60_000;
let dir = "";
let now = T0;
const clock = () => now;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "checkbacks-"));
  now = T0;
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A fake Paseo whose agents are this table: status, archived, or missing (null). */
function fakePaseo(agents: Record<string, { status: string; archivedAt?: string | null } | null | "error">) {
  const send = vi.fn(async (_id: string, _text: string, _options?: unknown) => {});
  const paseo = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => {
          const agent = agents[id];
          if (agent === "error") throw new Error("unreachable");
          return agent ? { agent: { id, ...agent } } : null;
        },
        send: (text: string, options?: unknown) => send(id, text, options),
      }),
    },
  } as unknown as PaseoApi;
  return { paseo, send };
}

describe("check-back store", () => {
  it("validates, lists soonest first, cancels, and survives a restart", async () => {
    const path = join(dir, "checkbacks.json");
    const store = createCheckbackStore(path, clock);
    expect(await store.add({ agentId: "a", kind: "message", dueAt: "not a time" })).toEqual({ error: "The time is not a valid date." });
    expect(await store.add({ agentId: "a", kind: "message", dueAt: T0 - 10 * MIN })).toEqual({ error: "The time is in the past." });
    expect(await store.add({ agentId: "a", kind: "message", dueAt: T0 + 31 * 24 * 60 * MIN })).toMatchObject({ error: expect.stringContaining("30 days") });
    expect(await store.add({ agentId: "../x", kind: "message", dueAt: T0 + MIN })).toEqual({ error: "Invalid agent id." });
    const later = await store.add({ agentId: "a", kind: "message", dueAt: new Date(T0 + 60 * MIN).toISOString(), message: "  look at CI " });
    const sooner = await store.add({ agentId: "b", kind: "remind", dueAt: T0 + 5 * MIN, message: "ignored" });
    const fallback = await store.add({ agentId: "a", kind: "message", dueAt: T0 + 90 * MIN });
    if (!("checkback" in later) || !("checkback" in sooner) || !("checkback" in fallback)) throw new Error("not added");
    expect(later.checkback).toMatchObject({ message: "look at CI", by: "person", status: "pending" });
    expect(sooner.checkback.message).toBe("");
    expect(fallback.checkback.message).toBe(DEFAULT_CHECKBACK_MESSAGE);
    expect((await store.pending()).map((item) => item.id)).toEqual([sooner.checkback.id, later.checkback.id, fallback.checkback.id]);
    expect((await store.pending(["a"])).length).toBe(2);
    expect(await store.cancel(fallback.checkback.id)).toBe(true);
    expect(await store.cancel(fallback.checkback.id)).toBe(false);
    const again = createCheckbackStore(path, clock);
    expect((await again.pending()).map((item) => item.id)).toEqual([sooner.checkback.id, later.checkback.id]);
    expect(JSON.parse(await readFile(path, "utf8")).checkbacks).toHaveLength(3);
  });

  it("knows which agents are snoozed until their reminder is due", async () => {
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    await store.add({ agentId: "a", kind: "remind", dueAt: T0 + 30 * MIN });
    await store.add({ agentId: "b", kind: "message", dueAt: T0 + 30 * MIN });
    expect([...await store.snoozed()]).toEqual(["a"]);
    now = T0 + 31 * MIN;
    expect([...await store.snoozed()]).toEqual([]);
    expect((await store.due()).map((item) => item.agentId)).toEqual(["a", "b"]);
  });
});

describe("due check-backs", () => {
  it("sends to an idle agent, waits for a running one, drops archived and missing ones", async () => {
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    const reviews = createStopMarks(join(dir, "reviews.json"), clock);
    for (const agentId of ["idle", "busy", "archived", "gone"]) await store.add({ agentId, kind: "message", dueAt: T0 + MIN, message: `hi ${agentId}` });
    const mine = await store.add({ agentId: "self", kind: "message", dueAt: T0 + MIN, message: "check the deploy", by: "agent" });
    const { paseo, send } = fakePaseo({
      idle: { status: "idle" }, self: { status: "closed" }, busy: { status: "running" }, archived: { status: "idle", archivedAt: "2026-12-08T09:00:00Z" }, gone: null,
    });
    // Not due yet: nothing happens.
    expect(await runDueCheckbacks({ store, reviews, paseo })).toEqual({ sent: [], waiting: [], dropped: [] });
    now = T0 + 2 * MIN;
    const result = await runDueCheckbacks({ store, reviews, paseo });
    expect(result.sent).toHaveLength(2);
    expect(result.waiting).toHaveLength(1);
    expect(result.dropped).toHaveLength(2);
    expect(send.mock.calls.map(([id, text]) => [id, text])).toEqual([["idle", "hi idle"], ["self", "[Check-back you scheduled] check the deploy"]]);
    expect((await store.pending()).map((item) => item.agentId)).toEqual(["busy"]);
    const all = await store.all();
    expect(all.find((item) => item.agentId === "archived")).toMatchObject({ status: "dropped", note: "The agent was archived." });
    expect(all.find((item) => "checkback" in mine && item.id === mine.checkback.id)).toMatchObject({ status: "sent" });
    // The running agent finished: the next pass sends it, once.
    const after = fakePaseo({ busy: { status: "idle" } });
    await runDueCheckbacks({ store, reviews, paseo: after.paseo });
    await runDueCheckbacks({ store, reviews, paseo: after.paseo });
    expect(after.send).toHaveBeenCalledTimes(1);
  });

  it("brings a reminder back to To review as a fresh review mark, even before Paseo is reachable", async () => {
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    const reviews = createStopMarks(join(dir, "reviews.json"), clock);
    await store.add({ agentId: "a", kind: "remind", dueAt: T0 + MIN });
    await store.add({ agentId: "b", kind: "message", dueAt: T0 + MIN });
    now = T0 + 5 * MIN;
    const result = await runDueCheckbacks({ store, reviews, paseo: null });
    expect(result.sent).toHaveLength(1);
    expect(result.waiting).toHaveLength(1);
    expect(await reviews.list()).toEqual([{ agentId: "a", stoppedAt: new Date(now).toISOString() }]);
  });

  it("gives up on a message whose send keeps failing", async () => {
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    const reviews = createStopMarks(join(dir, "reviews.json"), clock);
    await store.add({ agentId: "a", kind: "message", dueAt: T0 + MIN });
    now = T0 + 2 * MIN;
    const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { status: "idle" } }), send: async () => { throw new Error("nope"); } }) } } as unknown as PaseoApi;
    for (let pass = 0; pass < 9; pass++) expect((await runDueCheckbacks({ store, reviews, paseo })).waiting).toHaveLength(1);
    expect((await runDueCheckbacks({ store, reviews, paseo })).dropped).toHaveLength(1);
    expect((await store.all())[0]).toMatchObject({ status: "dropped", note: "nope", attempts: 10 });
  });

  it("words the message by who set it", () => {
    expect(checkbackText({ message: "x", by: "person", createdAt: "" })).toBe("x");
    expect(checkbackText({ message: "x", by: "overseer", createdAt: "" })).toBe("[Check-back from the Overseer] x");
  });
});

describe("the agent tool's scheduling", () => {
  it("takes exactly one of at and after_minutes and returns a receipt", async () => {
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    expect(await scheduleCheckbackTool(store, { agentId: "a", message: "m", by: "agent" }, clock)).toMatchObject({ isError: true });
    expect(await scheduleCheckbackTool(store, { agentId: "a", message: "m", at: "2026-12-08T12:00:00Z", after_minutes: 5, by: "agent" }, clock)).toMatchObject({ isError: true });
    expect(await scheduleCheckbackTool(store, { agentId: "a", message: "m", at: "tomorrow", by: "agent" }, clock)).toMatchObject({ isError: true });
    expect(await scheduleCheckbackTool(store, { agentId: "a", message: "m", at: "2026-12-08T09:00:00Z", by: "agent" }, clock)).toEqual({ isError: true, text: "The time is in the past." });
    const receipt = await scheduleCheckbackTool(store, { agentId: "a", message: "check CI", after_minutes: 45, by: "agent" }, clock);
    expect(receipt.isError).toBeUndefined();
    expect(JSON.parse(receipt.text)).toMatchObject({ scheduled: true, agent_id: "a", due_at: new Date(T0 + 45 * MIN).toISOString() });
    expect((await store.pending())[0]).toMatchObject({ by: "agent", message: "check CI" });
  });
});

type Handler = (input: unknown, context?: unknown) => Promise<unknown>;
function stubServer() {
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, Array<(payload: unknown, context: unknown) => unknown>>();
  const server = {
    registerSettings() {},
    addHook(name: string, handler: (payload: unknown, context: unknown) => unknown) { hooks.set(name, [...(hooks.get(name) ?? []), handler]); return () => {}; },
    on() { return () => {}; },
    before() { return () => {}; },
    handle(contract: { name: string }, handler: Handler) { handlers.set(contract.name, handler); },
  } as unknown as PluginServerContext;
  const fire = async (name: string, payload: unknown, context: unknown = {}) => { for (const hook of hooks.get(name) ?? []) await hook(payload, context); };
  return { server, handlers, fire };
}

describe("check-backs on the server", () => {
  it("snoozes a card: a read mark, no review mark, and no pending review in tasks.reads until it is due", async () => {
    const { server, handlers, fire } = stubServer();
    const reads = createStopMarks(join(dir, "reads.json"), clock);
    const reviews = createStopMarks(join(dir, "reviews.json"), clock);
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    const keeper = createPaseoKeeper();
    registerTasksServer(server, createStopMarks(join(dir, "stops.json"), clock), undefined, undefined, reads, undefined, undefined, createStopMarks(join(dir, "unreads.json"), clock), reviews, () => store.snoozed());
    const stop = registerCheckbacksServer(server, { store, reads, reviews, keeper, tickMs: 60 * 60_000 });
    try {
      await fire("agent.turn.after", { agent: { id: "a" }, outcome: { kind: "completed" } });
      expect(await reviews.list()).toHaveLength(1);
      const pending = async () => ((await handlers.get("tasks.reads")!({})) as { pending: Array<{ agentId: string }> }).pending.map((entry) => entry.agentId);
      expect(await pending()).toEqual(["a"]);
      now = T0 + MIN;
      const added = await handlers.get("checkbacks.add")!({ agentId: "a", kind: "remind", dueAt: new Date(T0 + 60 * MIN).toISOString() }) as { ok: boolean };
      expect(added.ok).toBe(true);
      expect((await reads.list()).map((mark) => mark.agentId)).toEqual(["a"]);
      expect(await reviews.list()).toEqual([]);
      // A turn that ends meanwhile still holds no pending review while the snooze lasts.
      await fire("agent.turn.after", { agent: { id: "a" }, outcome: { kind: "completed" } });
      expect(await pending()).toEqual([]);
      now = T0 + 61 * MIN;
      await runDueCheckbacks({ store, reviews, paseo: null });
      expect(await pending()).toEqual(["a"]);
      const readAt = Date.parse((await reads.list())[0]!.stoppedAt);
      const reviewAt = Date.parse((await reviews.list())[0]!.stoppedAt);
      // Newer than the read mark: the board's `withReadMark` moves the card back to To review.
      expect(reviewAt).toBeGreaterThan(readAt);
      const list = await handlers.get("checkbacks.list")!({}) as { checkbacks: unknown[] };
      expect(list.checkbacks).toEqual([]);
    } finally {
      stop();
    }
  });

  it("rejects a bad time, cancels, and drops an archived agent's check-backs", async () => {
    const { server, handlers, fire } = stubServer();
    const store = createCheckbackStore(join(dir, "c.json"), clock);
    const stop = registerCheckbacksServer(server, { store, reads: createStopMarks(join(dir, "r.json"), clock), reviews: createStopMarks(join(dir, "v.json"), clock), keeper: createPaseoKeeper(), tickMs: 60 * 60_000 });
    try {
      expect(await handlers.get("checkbacks.add")!({ agentId: "a", kind: "message", dueAt: "yesterday" })).toMatchObject({ ok: false, error: expect.any(String) });
      const one = await handlers.get("checkbacks.add")!({ agentId: "a", kind: "message", dueAt: new Date(T0 + MIN).toISOString(), message: "hi" }) as { checkback: { id: string } };
      await handlers.get("checkbacks.add")!({ agentId: "b", kind: "message", dueAt: new Date(T0 + MIN).toISOString() });
      await handlers.get("checkbacks.add")!({ agentId: "b", kind: "message", dueAt: new Date(T0 + 2 * MIN).toISOString() });
      expect(await handlers.get("checkbacks.cancel")!({ id: one.checkback.id })).toEqual({ ok: true });
      await fire("agent.archive.after", { agent: { id: "b" }, archivedAt: "x" });
      expect(await store.pending()).toEqual([]);
    } finally {
      stop();
    }
  });

  it("keeps the latest Paseo it was handed and tells the ticks once", () => {
    const keeper = createPaseoKeeper();
    const first = vi.fn();
    keeper.onFirst(first);
    const a = {} as PaseoApi;
    const b = {} as PaseoApi;
    keeper.seen(undefined);
    keeper.seen(a);
    keeper.seen(b);
    expect(keeper.current()).toBe(b);
    expect(first).toHaveBeenCalledTimes(1);
  });
});

describe("check-back times", () => {
  const base = new Date(2026, 11, 8, 14, 0, 0).getTime();
  it("offers 1 h, 3 h and tomorrow at 9:00", () => {
    const presets = checkbackPresets(base);
    expect(presets.map((preset) => preset.at)).toEqual([base + 60 * MIN, base + 180 * MIN, new Date(2026, 11, 9, 9, 0).getTime()]);
  });

  it("reads typed times", () => {
    expect(parseCheckbackTime("+45m", base)).toBe(base + 45 * MIN);
    expect(parseCheckbackTime("2h", base)).toBe(base + 120 * MIN);
    expect(parseCheckbackTime("17:30", base)).toBe(new Date(2026, 11, 8, 17, 30).getTime());
    // Already past today: tomorrow.
    expect(parseCheckbackTime("9:15", base)).toBe(new Date(2026, 11, 9, 9, 15).getTime());
    expect(parseCheckbackTime("tomorrow 8:15", base)).toBe(new Date(2026, 11, 9, 8, 15).getTime());
    expect(parseCheckbackTime("5pm", base)).toBe(new Date(2026, 11, 8, 17, 0).getTime());
    expect(parseCheckbackTime("2026-12-24 10:00", base)).toBe(new Date(2026, 11, 24, 10, 0).getTime());
    expect(parseCheckbackTime("today 9:00", base)).toBeNull();
    expect(parseCheckbackTime("25:00", base)).toBeNull();
    expect(parseCheckbackTime("soon", base)).toBeNull();
    expect(parseCheckbackTime("", base)).toBeNull();
  });

  it("says when, briefly, and groups the board's copy by agent", () => {
    expect(checkbackWhen(base + 25 * MIN, base)).toBe("in 25 min");
    expect(checkbackWhen(base + 90 * MIN, base)).toBe("in 1.5 h");
    expect(checkbackWhen(new Date(2026, 11, 9, 9, 0).getTime(), base)).toBe("tomorrow 9:00");
    const item = (id: string, agentId: string, dueAt: number) => ({ id, agentId, kind: "message" as const, message: "", dueAt: new Date(dueAt).toISOString(), createdAt: "", by: "person" as const, status: "pending" as const, settledAt: null, note: null, attempts: 0 });
    const grouped = groupCheckbacks([item("2", "a", base + 2), item("1", "a", base + 1), item("3", "b", base)]);
    expect(grouped.get("a")!.map((entry) => entry.id)).toEqual(["1", "2"]);
    expect(checkbackTip([{ kind: "remind", dueAt: new Date(base + 25 * MIN).toISOString(), by: "person" }, { kind: "message", dueAt: new Date(base + 30 * MIN).toISOString(), by: "agent" }], base))
      .toBe("Remind you in 25 min · It checks back in 30 min");
  });
});
