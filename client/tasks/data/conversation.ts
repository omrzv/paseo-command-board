import type { PaseoAgentTimelineEvent, PaseoAgentTimelineHandle, PaseoApi } from "@getpaseo/client";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";

/**
 * This fork: an agent's whole conversation for the details panel, as its own
 * tab shows it. The tail is read first (projected rows: a reply's chunks and
 * a tool call's lifecycle each one row), earlier pages only when the reader
 * scrolls up to them, and live rows extend the tail as they arrive.
 *
 * A feed is kept per agent, so reopening a card shows what was read before
 * at once and only reads the tail again. Live rows come as canonical events,
 * one per sequence number; they are folded into the projected rows here the
 * way the daemon's projection folds them (`mergeStreamRow`). A gap in the
 * sequence, a reconnect (`subscription_restored`) or a turn ending reads the
 * tail again and splices it over the rows held; a `replacement` starts a new
 * epoch, which drops them.
 */

export type ConversationCursor = { epoch: string; seq: number };

export interface ConversationRow {
  /** Stable across a live row and the projected row that later replaces it: the epoch and its first sequence number. */
  key: string;
  item: AgentTimelineItem;
  timestamp?: string;
  turnId?: string;
  seqStart: number;
  seqEnd: number;
}

export interface ConversationPage {
  epoch: string;
  entries: ReadonlyArray<{ item: AgentTimelineItem; timestamp?: string; turnId?: string; seqStart: number; seqEnd: number }>;
  startCursor: ConversationCursor | null;
  endCursor: ConversationCursor | null;
  hasOlder: boolean;
  /** The next sequence number the timeline will use, when the source says. */
  nextSeq?: number;
  error: string | null;
}

/** One live event, as `timeline.subscribe` delivers it. */
export type ConversationEvent = PaseoAgentTimelineEvent;

type Subscription = (() => void) & { ready: Promise<unknown> };

/** Where a feed reads: an agent's timeline, or a provider subagent's through the plugin server. */
export interface ConversationSource {
  page(request: { direction: "tail" | "before"; cursor?: ConversationCursor; limit: number }): Promise<ConversationPage>;
  /** Live events; a source without them is read again on a timer while it runs (`open({ poll })`). */
  subscribe?(handler: (event: ConversationEvent) => void): Subscription;
}

export interface ConversationState {
  status: "idle" | "loading" | "ready" | "error";
  rows: readonly ConversationRow[];
  epoch: string | null;
  /** Rows exist before the first one held. */
  hasOlder: boolean;
  older: "idle" | "loading" | "error";
  error: string | null;
}

export interface ConversationFeed {
  get(): ConversationState;
  subscribe(listener: () => void): () => void;
  /** Reads the tail and follows the timeline until the returned function is called. `poll` (ms) reads a source without live events again on a timer. */
  open(options?: { poll?: number }): () => void;
  /** Reads the page before the first row held. */
  loadOlder(): void;
  /** Reads the tail again (a failed read, the reader's retry). */
  refresh(): void;
}

/** The rows the tail read asks for: a few turns of work. */
export const CONVERSATION_TAIL = 40;
/** Each earlier page. */
export const CONVERSATION_PAGE = 40;
/** Live rows are drawn at most this often: a fast stream sends many chunks a second. */
const LIVE_FRAME_MS = 50;

const EMPTY: ConversationState = { status: "idle", rows: [], epoch: null, hasOlder: false, older: "idle", error: null };

export function rowKey(epoch: string, seqStart: number): string {
  return `${epoch}:${seqStart}`;
}

export function rowsOf(page: ConversationPage): ConversationRow[] {
  return page.entries.map((entry) => ({
    key: rowKey(page.epoch, entry.seqStart),
    item: entry.item,
    timestamp: entry.timestamp,
    turnId: entry.turnId,
    seqStart: entry.seqStart,
    seqEnd: entry.seqEnd,
  }));
}

/**
 * The held rows with a fresh tail laid over them: the rows from the tail's
 * first one on are the tail's, those before it stay (and keep the earlier
 * pages read). Held rows that do not reach the tail (a gap between them) or
 * belong to another epoch are dropped, and paging starts again from the tail.
 * A row the tail repeats keeps its object when nothing in it changed, so its
 * view does not draw again.
 */
export function spliceTail(held: readonly ConversationRow[], heldEpoch: string | null, page: ConversationPage): { rows: ConversationRow[]; kept: boolean } {
  const tail = rowsOf(page);
  if (heldEpoch !== page.epoch || held.length === 0 || tail.length === 0) return { rows: tail, kept: false };
  const byKey = new Map(held.map((row) => [row.key, row]));
  const reused = tail.map((row) => {
    const was = byKey.get(row.key);
    return was && was.seqEnd === row.seqEnd && sameItem(was.item, row.item) ? was : row;
  });
  const first = tail[0]!.seqStart;
  // A tool call the tail carries again (its row began before the tail) is the tail's.
  const calls = new Set(tail.flatMap((row) => (row.item.type === "tool_call" ? [row.item.callId] : [])));
  const older = held.filter((row) => row.seqEnd < first && (row.item.type !== "tool_call" || !calls.has(row.item.callId)));
  // The held rows must reach the tail, or the earlier pages would not run into it (many rows came while away).
  const reach = held.reduce((most, row) => Math.max(most, row.seqEnd), -1);
  if (older.length === 0 || reach < first - 1) return { rows: reused, kept: false };
  return { rows: [...older, ...reused], kept: true };
}

/** An earlier page in front of the rows held; rows it repeats are left out. */
export function prependPage(held: readonly ConversationRow[], page: ConversationPage): ConversationRow[] {
  const first = held[0]?.seqStart ?? Infinity;
  const calls = new Set(held.flatMap((row) => (row.item.type === "tool_call" ? [row.item.callId] : [])));
  const older = rowsOf(page).filter((row) => row.seqEnd < first && (row.item.type !== "tool_call" || !calls.has(row.item.callId)));
  return older.length ? [...older, ...held] : [...held];
}

function sameItem(a: AgentTimelineItem, b: AgentTimelineItem): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  if ((a.type === "assistant_message" || a.type === "reasoning" || a.type === "user_message") && "text" in b) return a.text === b.text;
  if (a.type === "tool_call" && b.type === "tool_call") return a.callId === b.callId && a.status === b.status && a.detail === b.detail;
  return false;
}

type StreamRow = { seq?: number; epoch?: string; timestamp?: string; event: { type: string; item?: AgentTimelineItem; turnId?: string } };

/** How far back a tool call's later state looks for its row: a turn's calls, not the whole conversation. */
const CALL_LOOKBACK = 200;

/**
 * One canonical live row folded into the projected rows, as the daemon's
 * projection folds it: a reply's or a thought's next chunk extends the row
 * before it (same turn, the very next sequence number), a tool call's later
 * state replaces its row in place, anything else is a row of its own.
 */
export function mergeStreamRow(rows: readonly ConversationRow[], epoch: string, seq: number, item: AgentTimelineItem, turnId: string | undefined, timestamp: string | undefined): ConversationRow[] {
  const last = rows[rows.length - 1];
  if (last && (item.type === "assistant_message" || item.type === "reasoning") && last.item.type === item.type && last.seqEnd + 1 === seq && last.turnId === turnId) {
    const sameMessage = item.type !== "assistant_message" || last.item.type !== "assistant_message" || item.messageId === undefined || last.item.messageId === undefined || item.messageId === last.item.messageId;
    if (sameMessage) {
      const text = (last.item as { text: string }).text + item.text;
      return [...rows.slice(0, -1), { ...last, item: { ...last.item, text } as AgentTimelineItem, seqEnd: seq }];
    }
  }
  if (item.type === "tool_call") {
    for (let index = rows.length - 1; index >= Math.max(0, rows.length - CALL_LOOKBACK); index -= 1) {
      const row = rows[index]!;
      if (row.item.type !== "tool_call" || row.item.callId !== item.callId) continue;
      const next = rows.slice();
      next[index] = { ...row, item, seqEnd: Math.max(row.seqEnd, seq) };
      return next;
    }
  }
  return [...rows, { key: rowKey(epoch, seq), item, timestamp, turnId, seqStart: seq, seqEnd: seq }];
}

/** A feed reading `source`. */
export function createConversationFeed(source: ConversationSource): ConversationFeed {
  let state: ConversationState = EMPTY;
  const listeners = new Set<() => void>();
  /** The last sequence number folded in, for live rows. */
  let cursor: ConversationCursor | null = null;
  /** Where the next earlier page ends. */
  let oldest: ConversationCursor | null = null;
  let ticket = 0;
  let olderTicket = 0;
  let pending = false;
  let buffered: StreamRow[] = [];
  let observers = 0;
  let unsubscribe: (() => void) | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let frame: ReturnType<typeof setTimeout> | null = null;

  const notify = () => {
    if (frame !== null) { clearTimeout(frame); frame = null; }
    for (const listener of [...listeners]) listener();
  };
  // Live chunks land together: one draw per frame, not one per chunk.
  const notifySoon = () => {
    if (frame !== null) return;
    frame = setTimeout(() => { frame = null; for (const listener of [...listeners]) listener(); }, LIVE_FRAME_MS);
  };
  const set = (patch: Partial<ConversationState>) => { state = { ...state, ...patch }; };

  /** Folds one live row in; false when it does not follow the rows held (a gap or another epoch). */
  const apply = (update: StreamRow): boolean => {
    if (update.seq === undefined || update.epoch === undefined || !update.event.item) return true;
    if (!cursor || cursor.epoch !== update.epoch) return false;
    if (update.seq <= cursor.seq) return true;
    if (update.seq !== cursor.seq + 1) return false;
    set({ rows: mergeStreamRow(state.rows, update.epoch, update.seq, update.event.item, update.event.turnId, update.timestamp) });
    cursor = { epoch: update.epoch, seq: update.seq };
    return true;
  };

  const refresh = (reset = false) => {
    const mine = ++ticket;
    pending = true;
    if (reset) {
      cursor = null;
      oldest = null;
      olderTicket += 1;
      set({ rows: [], epoch: null, hasOlder: false, older: "idle" });
    }
    if (state.status !== "ready") { set({ status: "loading", error: null }); notify(); }
    // A source that throws at once fails as a read does.
    Promise.resolve().then(() => source.page({ direction: "tail", limit: CONVERSATION_TAIL })).then((page) => {
      if (mine !== ticket) return;
      pending = false;
      if (page.error) {
        buffered = [];
        set(state.rows.length ? { error: page.error } : { status: "error", error: page.error });
        notify();
        return;
      }
      const { rows, kept } = spliceTail(state.rows, state.epoch, page);
      if (!kept) {
        oldest = page.startCursor;
        olderTicket += 1;
        set({ hasOlder: page.hasOlder, older: "idle" });
      }
      const last = page.endCursor?.seq ?? (page.nextSeq !== undefined ? page.nextSeq - 1 : page.entries[page.entries.length - 1]?.seqEnd ?? 0);
      cursor = { epoch: page.epoch, seq: last };
      set({ status: "ready", rows, epoch: page.epoch, error: null });
      const waiting = buffered;
      buffered = [];
      for (const update of waiting) {
        if (update.epoch !== page.epoch) continue;
        if (!apply(update)) { refresh(); return; }
      }
      notify();
    }).catch((error: unknown) => {
      if (mine !== ticket) return;
      pending = false;
      buffered = [];
      const message = error instanceof Error ? error.message : String(error);
      set(state.rows.length ? { error: message } : { status: "error", error: message });
      notify();
    });
  };

  const onEvent = (update: ConversationEvent) => {
    const type = update.event.type;
    if (type === "timeline") {
      const row = update as unknown as StreamRow;
      if (pending) { buffered.push(row); return; }
      if (!apply(row)) { refresh(); return; }
      notifySoon();
      return;
    }
    if (type === "replacement") { refresh(true); return; }
    if (type === "subscription_restored" || type === "turn_completed" || type === "turn_failed" || type === "turn_canceled") { refresh(); return; }
    if (type === "error") {
      // The error released the observation: a retry subscribes again.
      unsubscribe = null;
      const error = (update.event as { error?: string }).error ?? "The timeline subscription failed.";
      set(state.rows.length ? { error } : { status: "error", error });
      notify();
    }
  };

  /** Observes the live rows, then reads the tail, so no row falls between the two. */
  const follow = (subscribe: NonNullable<ConversationSource["subscribe"]>) => {
    pending = true;
    buffered = [];
    let subscription: Subscription;
    try {
      subscription = subscribe(onEvent);
    } catch (error) {
      subscription = Object.assign(() => {}, { ready: Promise.reject(error) });
      subscription.ready.catch(() => {});
    }
    unsubscribe = subscription;
    subscription.ready.then(() => { if (unsubscribe === subscription) refresh(); }, (error: unknown) => {
      if (unsubscribe !== subscription) return;
      unsubscribe = null;
      pending = false;
      const message = error instanceof Error ? error.message : String(error);
      set(state.rows.length ? { error: message } : { status: "error", error: message });
      notify();
    });
  };

  const stop = () => {
    unsubscribe?.();
    unsubscribe = null;
    if (poll !== null) clearInterval(poll);
    poll = null;
    // A read still on its way lands, but no later one is folded in until the feed opens again.
    ticket += 1;
    pending = false;
    buffered = [];
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open(options) {
      observers += 1;
      if (observers === 1) {
        if (source.subscribe) follow(source.subscribe);
        else refresh();
        if (options?.poll && !source.subscribe) poll = setInterval(() => { if (!pending) refresh(); }, options.poll);
      }
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        observers -= 1;
        if (observers === 0) stop();
      };
    },
    loadOlder() {
      if (!state.hasOlder || state.older === "loading" || !oldest || state.epoch === null) return;
      const mine = ++olderTicket;
      const from = oldest;
      const epoch = state.epoch;
      set({ older: "loading" });
      notify();
      Promise.resolve().then(() => source.page({ direction: "before", cursor: from, limit: CONVERSATION_PAGE })).then((page) => {
        if (mine !== olderTicket || state.epoch !== epoch) return;
        if (page.error) { set({ older: "error" }); notify(); return; }
        // No progress (a reset, or the same page again) ends the paging rather than asking forever.
        const moved = page.epoch === epoch && page.startCursor !== null && page.startCursor.seq < from.seq && page.entries.length > 0;
        if (!moved) { set({ older: "idle", hasOlder: false }); notify(); return; }
        oldest = page.startCursor;
        set({ rows: prependPage(state.rows, page), hasOlder: page.hasOlder, older: "idle" });
        notify();
      }).catch(() => {
        if (mine !== olderTicket) return;
        set({ older: "error" });
        notify();
      });
    },
    refresh() {
      if (observers > 0 && source.subscribe && unsubscribe === null) follow(source.subscribe);
      else refresh();
    },
  };
}

type Timeline = Pick<PaseoAgentTimelineHandle, "refetch" | "subscribe">;

/** An agent's own timeline as a feed's source; the handle is taken when first read. */
export function agentConversationSource(timelineOf: () => Timeline): ConversationSource {
  return {
    page: (request) => timelineOf().refetch({ direction: request.direction, ...(request.cursor ? { cursor: request.cursor } : {}), limit: request.limit, projection: "projected" }).then((page) => ({
      epoch: page.epoch,
      entries: page.entries,
      startCursor: page.startCursor ?? null,
      endCursor: page.endCursor ?? null,
      hasOlder: page.hasOlder,
      nextSeq: page.window?.nextSeq,
      error: page.error,
    })),
    subscribe: (handler) => timelineOf().subscribe(handler) as unknown as Subscription,
  };
}

/** Feeds kept for the cards opened last, so going back to one shows it at once. */
const KEPT_FEEDS = 8;
const feeds = new WeakMap<object, Map<string, ConversationFeed>>();

/** The feed for `id` under `owner` (the board's API), made by `make` the first time. */
export function keptConversationFeed(owner: object, id: string, make: () => ConversationFeed): ConversationFeed {
  let kept = feeds.get(owner);
  if (!kept) feeds.set(owner, (kept = new Map()));
  let feed = kept.get(id);
  if (feed) {
    // Most recently used last.
    kept.delete(id);
  } else {
    feed = make();
  }
  kept.set(id, feed);
  while (kept.size > KEPT_FEEDS) kept.delete(kept.keys().next().value as string);
  return feed;
}

/** The feed of an agent's own conversation; null where the API cannot read timelines. */
export function agentConversationFeed(api: PaseoApi, agentId: string): ConversationFeed | null {
  if (typeof api !== "object" || api === null || typeof api.agents?.ref !== "function") return null;
  return keptConversationFeed(api, agentId, () => createConversationFeed(agentConversationSource(() => api.agents.ref(agentId).timeline)));
}
