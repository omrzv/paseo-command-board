import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SLACK_UNREACHABLE, createSlackInbox, groupBursts, parseClassification, plainSlackText, reviewLinks, slackApi } from "../../server/slack";

describe("slack helpers", () => {
  it("turns Slack markup into plain text", () => {
    const names = new Map([["U1", "dana"]]);
    expect(plainSlackText("hey <@U1> see <https://x.dev|the doc> and <#C1|eng> &amp; <https://y.dev>", names))
      .toBe("hey @dana see the doc (https://x.dev) and #eng & https://y.dev");
  });

  it("finds review links", () => {
    expect(reviewLinks("pls review https://claude.ai/public/artifacts/abc and https://github.com/a/b/pull/12 thanks")).toEqual([
      "https://claude.ai/public/artifacts/abc",
      "https://github.com/a/b/pull/12",
    ]);
    expect(reviewLinks("nothing here https://example.com")).toEqual([]);
  });

  it("parses the classifier's array and drops malformed rows", () => {
    expect(parseClassification('[{"i":0,"kind":"review","title":"Review the artifact"},{"i":"x"}]')).toEqual([]);
    expect(parseClassification('ok: [{"i":2,"kind":"question","title":"Answer Dana"}]')).toEqual([{ i: 2, kind: "question", title: "Answer Dana" }]);
    expect(parseClassification("none")).toEqual([]);
  });
});

describe("slack inbox", () => {
  async function setup(classifyReply: string, mine: Array<{ channel: string; tsOffsetMin: number; thread?: string }> = []) {
    const dir = await mkdtemp(join(tmpdir(), "slack-"));
    const path = join(dir, "slack.json");
    const now = Date.parse("2026-11-03T12:00:00Z");
    const ts = (offsetMin: number) => ((now + offsetMin * 60_000) / 1000).toFixed(6);
    const posted: Array<Record<string, unknown>> = [];
    const call = async (method: string, _token: string, params: Record<string, unknown>) => {
      if (method === "auth.test") return { ok: true, user_id: "UME", user: "alice", team: "Acme", url: "https://acme.slack.com/" };
      if (method === "users.info") return { ok: true, user: { profile: { display_name: params.user === "U1" ? "dana" : "x" } } };
      if (method === "chat.postMessage") { posted.push(params); return { ok: true }; }
      if (method === "search.messages") {
        const query = String(params.query);
        if (query.startsWith("is:dm")) return { ok: true, messages: { matches: [
          { user: "U1", text: "can you review https://claude.ai/public/artifacts/abc ?", ts: ts(-30), channel: { id: "D1", is_im: true } },
          { user: "U1", text: "lunch?", ts: ts(-20), channel: { id: "D1", is_im: true } },
        ] } };
        if (query.startsWith("<@UME>")) return { ok: true, messages: { matches: [
          { user: "U2", text: "<@UME> what do you think about the rollout?", ts: ts(-15), channel: { id: "C1", name: "eng" } },
        ] } };
        if (query.startsWith("from:me")) return { ok: true, messages: { matches: mine.map((m) => ({
          user: "UME", text: "x", ts: ts(m.tsOffsetMin), channel: { id: m.channel },
          permalink: `https://acme.slack.com/archives/${m.channel}/p1${m.thread ? `?thread_ts=${m.thread}` : ""}`,
        })) } };
      }
      throw new Error(`unexpected ${method}`);
    };
    const inbox = createSlackInbox({ path, call, classify: async () => classifyReply, now: () => now });
    return { inbox, path, posted, ts };
  }

  it("connects, reads DMs and mentions by search, keeps the classified tasks, and never returns the token", async () => {
    const { inbox, path } = await setup('[{"i":0,"kind":"request","title":"Review Dana\'s artifact"},{"i":2,"kind":"question","title":"Answer about rollout"}]');
    expect(await inbox.connect("bad")).toMatchObject({ ok: false });
    expect(await inbox.connect("xoxp-123-456")).toEqual({ ok: true, error: null });
    await inbox.scan();
    const all = await inbox.inbox();
    // "lunch?" asks nothing: it still shows, as a plain message.
    expect(all.filter((item) => item.kind === "message").map((item) => item.text)).toEqual(["lunch?"]);
    const items = all.filter((item) => item.kind !== "message");
    expect(items.map((item) => item.title)).toEqual(["Answer about rollout", "Review Dana's artifact"]);
    const review = items[1]!;
    expect(review).toMatchObject({ where: "@dana", from: "dana", kind: "review", replied: false, state: "open", direct: true });
    expect(review.links).toEqual(["https://claude.ai/public/artifacts/abc"]);
    expect(review.permalink).toMatch(/^https:\/\/acme\.slack\.com\/archives\/D1\/p\d+$/);
    expect(items[0]!.where).toBe("#eng");
    const status = await inbox.status();
    expect(status).toMatchObject({ connected: true, team: "Acme", user: "alice", error: null });
    expect(JSON.stringify(status)).not.toContain("xoxp");
    expect(((await stat(path)).mode & 0o777).toString(8)).toBe("600");
    expect(await readFile(path, "utf8")).toContain("xoxp-123-456");
    expect(await inbox.setState(review.id, "done")).toBe(true);
    expect((await inbox.inbox()).find((item) => item.id === review.id)!.state).toBe("done");
    // This fork: sent on to an agent, the item keeps the agent's title.
    expect(await inbox.setState(items[0]!.id, "done", "Fix the rollout")).toBe(true);
    expect((await inbox.inbox()).find((item) => item.id === items[0]!.id)).toMatchObject({ state: "done", sentTo: "Fix the rollout" });
  });

  it("closes items the person answered: later in the DM, in the thread, or in the channel soon after", async () => {
    const mentionTs = ((Date.parse("2026-11-03T12:00:00Z") - 15 * 60_000) / 1000).toFixed(6);
    const { inbox } = await setup(
      '[{"i":0,"kind":"request","title":"Review"},{"i":2,"kind":"question","title":"Rollout"}]',
      [{ channel: "D1", tsOffsetMin: -5 }, { channel: "C1", tsOffsetMin: -1, thread: mentionTs }],
    );
    await inbox.connect("xoxp-1");
    await inbox.scan();
    const items = await inbox.inbox();
    expect(items.every((item) => item.replied && item.state === "done")).toBe(true);
  });

  it("does not add the same message twice, and always replies in the thread", async () => {
    const { inbox, posted } = await setup('[{"i":0,"kind":"request","title":"Do it"},{"i":2,"kind":"question","title":"Rollout"}]');
    await inbox.connect("xoxp-1");
    await inbox.scan();
    await inbox.scan();
    const items = (await inbox.inbox()).filter((item) => item.kind !== "message");
    expect(items).toHaveLength(2);
    const dm = items.find((item) => item.direct)!;
    const channel = items.find((item) => !item.direct)!;
    expect(await inbox.reply(dm.id, "on it", true)).toEqual({ ok: true, error: null });
    expect(await inbox.reply(channel.id, "looks good")).toEqual({ ok: true, error: null });
    // Always in the message's thread; broadcast also shows it in the DM or channel.
    expect(posted[0]).toEqual({ channel: "D1", text: "on it", thread_ts: dm.id.split(":")[1], reply_broadcast: true });
    expect(posted[1]).toEqual({ channel: "C1", text: "looks good", thread_ts: channel.id.split(":")[1] });
    expect((await inbox.inbox()).filter((item) => item.kind !== "message").every((item) => item.state === "done" && item.replied)).toBe(true);
  });

  it("answers a task's message after the inbox let it go, in the thread the task kept", async () => {
    const { inbox, posted } = await setup("[]");
    await inbox.connect("xoxp-1");
    expect(await inbox.reply("C9:1700000000.000200", "done, thanks", false, "1700000000.000100")).toEqual({ ok: true, error: null });
    expect(posted.at(-1)).toEqual({ channel: "C9", text: "done, thanks", thread_ts: "1700000000.000100" });
    expect(await inbox.reply("D9:1700000000.000300", "ok")).toEqual({ ok: true, error: null });
    expect(posted.at(-1)).toEqual({ channel: "D9", text: "ok", thread_ts: "1700000000.000300" });
    expect(await inbox.reply("nonsense", "x")).toMatchObject({ ok: false });
  });
});

describe("slack api on a flaky network", () => {
  const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
  const dropped = () => Promise.reject(Object.assign(new TypeError("fetch failed")));

  it("retries a read after a dropped connection", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementationOnce(dropped).mockImplementationOnce(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    try {
      const pending = slackApi("search.messages", "xoxp-test", { query: "x" });
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("never sends a message twice and says the network is the problem", async () => {
    const fetchMock = vi.fn().mockImplementation(dropped);
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(slackApi("chat.postMessage", "xoxp-test", { channel: "C1", text: "hi" })).rejects.toThrow(SLACK_UNREACHABLE);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("slack bursts", () => {
  const at = (sec: number) => (1_800_000_000 + sec).toFixed(6);
  const msg = (user: string, sec: number, text: string, channelId = "D1") => ({ channelId, where: "@tom", user, text, ts: at(sec), direct: true, incoming: true });

  it("folds one person's quick messages in one place into one, and keeps others apart", () => {
    const out = groupBursts([
      msg("U1", 0, "the monthly is today"),
      msg("U1", 8, "oh you wrote yesterday"),
      msg("U2", 9, "hi"),
      msg("U1", 11, "so tomorrow is today"),
      msg("U1", 11 + 10 * 60, "later, new topic"),
      msg("U1", 12, "elsewhere", "D2"),
    ]);
    expect(out.map((m) => m.text)).toEqual(["the monthly is today\noh you wrote yesterday\nso tomorrow is today", "hi", "elsewhere", "later, new topic"]);
    expect(out[0]).toMatchObject({ ts: at(0), lastTs: at(11) });
    expect(out[0]!.ids).toHaveLength(3);
  });

  it("keeps a second full message apart: a long one, or one that opens with a greeting", () => {
    const long = `Hi Omer, the first results are up. ${"Could you run the same steps on the next batch too. ".repeat(6)}`;
    const out = groupBursts([
      msg("U1", 0, "Hi Omer,\nA long note about something else..."),
      msg("U1", 100, long),
      msg("U1", 130, "\u05d4\u05d9\u05d9, \u05e2\u05d5\u05d3 \u05d3\u05d1\u05e8"),
      msg("U1", 140, "and the files are attached"),
    ]);
    expect(out.map((m) => m.text.slice(0, 8))).toEqual(["Hi Omer,", "Hi Omer,", "\u05d4\u05d9\u05d9, \u05e2\u05d5\u05d3"]);
    expect(out[1]!.text).toBe(long);
    expect(out[2]!.text).toContain("and the files are attached");
  });
});
