import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  CHECKBACK_MAX_AHEAD_MS, CHECKBACK_MESSAGE_MAX, DEFAULT_CHECKBACK_MESSAGE, type Checkback, type CheckbackKind, checkbackSchema,
  checkbacksAddRpc, checkbacksCancelRpc, checkbacksListRpc,
} from "../shared/checkbacks-rpc";
import type { PaseoApi } from "./paseo-types";
import { pluginDataDir } from "./plugin-data";
import { onHookEvent } from "./hooks";

/**
 * This fork: check-backs (`shared/checkbacks-rpc.ts`). One JSON file in the
 * plugin's data directory holds them; a tick every 30 s sends the due ones,
 * so a daemon restart fires the overdue ones once, on its first tick.
 *
 * - A "message" goes to the agent only while it is not running (else the
 *   next tick tries again); an archived or vanished agent drops it.
 * - A "remind" took the card out of To review when it was set (a read mark,
 *   its review mark cleared, and no pending review while it waits); when due
 *   it marks the review pending again, so the card is back in To review.
 */

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
export const CHECKBACK_TICK_MS = 30_000;
/** Settled check-backs stay in the file this long, then go. */
const SETTLED_KEPT_MS = 7 * 24 * 60 * 60_000;
const PENDING_PER_AGENT = 20;
const PENDING_TOTAL = 500;
/** A send that keeps failing (not a running agent: an error) is given up after this many tries. */
const MAX_ATTEMPTS = 10;

export function checkbacksPath(): string {
  return join(pluginDataDir(), "checkbacks.json");
}

/** The review and read marks of `server/tasks/register.ts`; the same instances, so neither overwrites the other's file. */
export interface ReviewMarks {
  list(): Promise<Array<{ agentId: string; stoppedAt: string }>>;
  mark(agentId: string): Promise<void>;
  clear(agentId: string): Promise<void>;
}

export type AddCheckback = { agentId: string; kind: CheckbackKind; dueAt: string | number; message?: string; by?: Checkback["by"] };

export function createCheckbackStore(path = checkbacksPath(), now: () => number = Date.now) {
  let items: Checkback[] | null = null;
  let writes: Promise<unknown> = Promise.resolve();

  const load = async (): Promise<Checkback[]> => {
    if (items) return items;
    try {
      const parsed = z.object({ checkbacks: z.array(checkbackSchema) }).safeParse(JSON.parse(await readFile(path, "utf8")));
      items = parsed.success ? parsed.data.checkbacks : [];
    } catch {
      items = [];
    }
    return items;
  };

  const persist = () => {
    const cutoff = now() - SETTLED_KEPT_MS;
    items = (items ?? []).filter((item) => item.status === "pending" || Date.parse(item.settledAt ?? "") >= cutoff);
    const snapshot = JSON.stringify({ checkbacks: items });
    const next = writes.then(async () => {
      const temp = `${path}.${process.pid}.tmp`;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, path);
    }).catch(() => {
      // Kept in memory; the next change writes again.
    });
    writes = next;
    return next;
  };

  const settle = async (id: string, status: Exclude<Checkback["status"], "pending">, note: string | null = null) => {
    const item = (await load()).find((entry) => entry.id === id);
    if (!item || item.status !== "pending") return false;
    item.status = status;
    item.settledAt = new Date(now()).toISOString();
    item.note = note;
    await persist();
    return true;
  };

  return {
    /** Pending ones, soonest first. */
    async pending(agentIds?: readonly string[]): Promise<Checkback[]> {
      const wanted = agentIds ? new Set(agentIds) : null;
      return (await load())
        .filter((item) => item.status === "pending" && (!wanted || wanted.has(item.agentId)))
        .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    },
    async all(): Promise<Checkback[]> {
      return [...(await load())];
    },
    /** Validates and stores one; the error says what is wrong, for a person or an agent to read. */
    async add(input: AddCheckback): Promise<{ checkback: Checkback } | { error: string }> {
      if (!AGENT_ID.test(input.agentId)) return { error: "Invalid agent id." };
      const due = typeof input.dueAt === "number" ? input.dueAt : Date.parse(input.dueAt);
      if (!Number.isFinite(due)) return { error: "The time is not a valid date." };
      const at = now();
      // A minute of slack for a clock that runs behind; anything older is a mistake.
      if (due < at - 60_000) return { error: "The time is in the past." };
      if (due > at + CHECKBACK_MAX_AHEAD_MS) return { error: "The time is more than 30 days ahead." };
      const message = (input.message ?? "").trim();
      if (message.length > CHECKBACK_MESSAGE_MAX) return { error: `The message is longer than ${CHECKBACK_MESSAGE_MAX} characters.` };
      const list = await load();
      const pending = list.filter((item) => item.status === "pending");
      if (pending.length >= PENDING_TOTAL) return { error: "Too many check-backs are scheduled." };
      if (pending.filter((item) => item.agentId === input.agentId).length >= PENDING_PER_AGENT) return { error: "This agent already has 20 check-backs scheduled." };
      const checkback: Checkback = {
        id: randomUUID(),
        agentId: input.agentId,
        kind: input.kind,
        message: input.kind === "message" ? message || DEFAULT_CHECKBACK_MESSAGE : "",
        dueAt: new Date(Math.max(due, at)).toISOString(),
        createdAt: new Date(at).toISOString(),
        by: input.by ?? "person",
        status: "pending",
        settledAt: null,
        note: null,
        attempts: 0,
      };
      list.push(checkback);
      await persist();
      return { checkback };
    },
    cancel: (id: string) => settle(id, "cancelled"),
    sent: (id: string) => settle(id, "sent"),
    drop: (id: string, note: string) => settle(id, "dropped", note),
    /** A failed send; true once it has failed too often and was dropped. */
    async failed(id: string, note: string): Promise<boolean> {
      const item = (await load()).find((entry) => entry.id === id);
      if (!item || item.status !== "pending") return false;
      item.attempts += 1;
      if (item.attempts >= MAX_ATTEMPTS) return settle(id, "dropped", note);
      await persist();
      return false;
    },
    /** Every pending one of an agent that is gone (archived). */
    async dropAgent(agentId: string, note: string): Promise<number> {
      const list = await load();
      let dropped = 0;
      for (const item of list) {
        if (item.agentId !== agentId || item.status !== "pending") continue;
        item.status = "dropped";
        item.settledAt = new Date(now()).toISOString();
        item.note = note;
        dropped += 1;
      }
      if (dropped) await persist();
      return dropped;
    },
    /** Pending ones whose time has come, soonest first. */
    async due(): Promise<Checkback[]> {
      const at = now();
      return (await this.pending()).filter((item) => Date.parse(item.dueAt) <= at);
    },
    /** Agents with a reminder still waiting: no pending review for them until it is due. */
    async snoozed(): Promise<Set<string>> {
      const at = now();
      return new Set((await load()).filter((item) => item.status === "pending" && item.kind === "remind" && Date.parse(item.dueAt) > at).map((item) => item.agentId));
    },
  };
}

export type CheckbackStore = ReturnType<typeof createCheckbackStore>;

/**
 * An agent tool's call: `at` (ISO) or `after_minutes`, exactly one. The
 * result is the receipt the agent reads, or an error saying what to fix.
 */
export async function scheduleCheckbackTool(
  store: CheckbackStore,
  input: { agentId: string; message: string; at?: string; after_minutes?: number; by: Checkback["by"] },
  now: () => number = Date.now,
): Promise<{ text: string; isError?: boolean }> {
  if ((input.at === undefined) === (input.after_minutes === undefined)) {
    return { isError: true, text: "Give exactly one of `at` (an ISO 8601 time with its offset) or `after_minutes`." };
  }
  const due = input.at !== undefined ? Date.parse(input.at) : now() + Math.round(input.after_minutes! * 60_000);
  if (!Number.isFinite(due)) return { isError: true, text: "`at` is not an ISO 8601 time, e.g. 2026-12-08T15:30:00+02:00." };
  const added = await store.add({ agentId: input.agentId, kind: "message", dueAt: due, message: input.message, by: input.by });
  if ("error" in added) return { isError: true, text: added.error };
  const { checkback } = added;
  return {
    text: JSON.stringify({
      scheduled: true,
      id: checkback.id,
      agent_id: checkback.agentId,
      due_at: checkback.dueAt,
      note: "The message arrives at that time, or right after the agent's turn ends if it is running then. The person sees a clock on the card and can cancel it.",
    }),
  };
}

/** What the agent reads when a check-back arrives. */
export function checkbackText(item: Pick<Checkback, "message" | "by" | "createdAt">): string {
  if (item.by === "agent") return `[Check-back you scheduled] ${item.message}`;
  if (item.by === "overseer") return `[Check-back from the Overseer] ${item.message}`;
  return item.message;
}

/**
 * The latest `PaseoApi` a hook or RPC handed the server: the tick has no
 * context of its own, as `provider-subagents.ts` keeps the first one it sees.
 */
export function createPaseoKeeper() {
  let latest: PaseoApi | null = null;
  const listeners = new Set<() => void>();
  return {
    seen(paseo: PaseoApi | undefined | null) {
      if (!paseo || paseo === latest) return;
      const first = latest === null;
      latest = paseo;
      if (first) for (const listener of listeners) listener();
    },
    current: () => latest,
    /** Called once, when the first API arrives. */
    onFirst(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export type PaseoKeeper = ReturnType<typeof createPaseoKeeper>;

const RUNNING = new Set(["running", "initializing"]);

/** One pass over the due check-backs. Never throws; a failure waits for the next pass. */
export async function runDueCheckbacks(deps: { store: CheckbackStore; reviews: ReviewMarks; paseo: PaseoApi | null }): Promise<{ sent: string[]; waiting: string[]; dropped: string[] }> {
  const result = { sent: [] as string[], waiting: [] as string[], dropped: [] as string[] };
  for (const item of await deps.store.due()) {
    let snapshot: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>> | undefined;
    if (deps.paseo) {
      try {
        snapshot = await deps.paseo.agents.ref(item.agentId).refresh();
      } catch {
        snapshot = undefined;
      }
    }
    if (snapshot === null || snapshot?.agent.archivedAt) {
      await deps.store.drop(item.id, snapshot === null ? "The agent is gone." : "The agent was archived.");
      result.dropped.push(item.id);
      continue;
    }
    if (item.kind === "remind") {
      // Back in To review: a review mark newer than the read mark the snooze left.
      await deps.reviews.mark(item.agentId);
      await deps.store.sent(item.id);
      result.sent.push(item.id);
      continue;
    }
    // A message needs Paseo and an agent that is not mid-turn; either way the next pass tries again.
    if (!deps.paseo || snapshot === undefined || RUNNING.has(snapshot.agent.status)) {
      if (deps.paseo && snapshot === undefined && await deps.store.failed(item.id, "Paseo could not read the agent.")) result.dropped.push(item.id);
      else result.waiting.push(item.id);
      continue;
    }
    try {
      await deps.paseo.agents.ref(item.agentId).send(checkbackText(item), { activeTurnBehavior: "steer" });
      await deps.store.sent(item.id);
      result.sent.push(item.id);
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      if (await deps.store.failed(item.id, note.slice(0, 300))) result.dropped.push(item.id);
      else result.waiting.push(item.id);
    }
  }
  return result;
}

/** Runs `runDueCheckbacks` every `tickMs`, one pass at a time. */
export function startCheckbackTicks(deps: { store: CheckbackStore; reviews: ReviewMarks; keeper: PaseoKeeper; tickMs?: number }): { tick(): Promise<void>; stop(): void } {
  let running: Promise<void> | null = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return Promise.resolve();
    running ??= runDueCheckbacks({ store: deps.store, reviews: deps.reviews, paseo: deps.keeper.current() })
      .then(() => undefined, (error: unknown) => {
        console.warn(`[checkbacks] ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => { running = null; });
    return running;
  };
  const timer = setInterval(() => void tick(), deps.tickMs ?? CHECKBACK_TICK_MS);
  (timer as { unref?: () => void }).unref?.();
  // Overdue messages after a restart go as soon as the server can reach Paseo.
  let soon: ReturnType<typeof setTimeout> | null = null;
  const offFirst = deps.keeper.onFirst(() => {
    soon = setTimeout(() => void tick(), 2_000);
    (soon as { unref?: () => void }).unref?.();
  });
  void tick();
  return {
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
      if (soon) clearTimeout(soon);
      offFirst();
    },
  };
}

/**
 * The check-backs' RPCs, hooks and ticks. `reads` and `reviews` are the Tasks
 * server's own mark stores. Returns the teardown.
 */
export function registerCheckbacksServer(
  server: PluginServerContext,
  deps: { store: CheckbackStore; reads: ReviewMarks; reviews: ReviewMarks; keeper: PaseoKeeper; tickMs?: number },
): () => void {
  const { store, reads, reviews, keeper } = deps;
  const ticks = startCheckbackTicks({ store, reviews, keeper, tickMs: deps.tickMs });
  server.handle(checkbacksListRpc, async ({ agentIds }, context) => {
    keeper.seen(context?.paseo);
    return { checkbacks: await store.pending(agentIds) };
  });
  server.handle(checkbacksAddRpc, async (input, context) => {
    keeper.seen(context?.paseo);
    const added = await store.add({ ...input, by: "person" });
    if ("error" in added) return { ok: false, error: added.error, checkback: null };
    if (input.kind === "remind") {
      // Out of To review now: as Done does, a read mark and no pending review.
      await reads.mark(input.agentId);
      await reviews.clear(input.agentId);
    }
    return { ok: true, error: null, checkback: added.checkback };
  });
  server.handle(checkbacksCancelRpc, async ({ id }, context) => {
    keeper.seen(context?.paseo);
    return { ok: await store.cancel(id) };
  });
  const offs = [
    onHookEvent(server, "agent.turn.before", (_event, context) => keeper.seen(context?.paseo)),
    onHookEvent(server, "agent.turn.after", (_event, context) => keeper.seen(context?.paseo)),
    onHookEvent(server, "agent.create.after", (_event, context) => keeper.seen(context?.paseo)),
    onHookEvent(server, "agent.archive.after", async ({ agent }, context) => {
      keeper.seen(context?.paseo);
      await store.dropAgent(agent.id, "The agent was archived.");
    }),
  ];
  return () => {
    ticks.stop();
    for (const off of offs) {
      try { off(); } catch { /* the host tears hooks down itself */ }
    }
  };
}
