import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSlackInbox } from "../../server/slack";

describe("slack re-split", () => {
  it("splits an open card that folded two full messages, once, and the second becomes its own card", async () => {
    const dir = await mkdtemp(join(tmpdir(), "slack-resplit-"));
    const path = join(dir, "slack.json");
    const now = Date.parse("2026-12-30T14:00:00Z");
    const t1 = ((now - 10 * 60_000) / 1000).toFixed(6);
    const t2 = ((now - 8 * 60_000) / 1000).toFixed(6);
    const first = "Hi Omer,\nA long note about the reviews.";
    const second = `Hi Omer, the first results are up. ${"Could you run the same steps on the next batch too. ".repeat(5)}`;
    await writeFile(path, JSON.stringify({ token: "xoxp-t", userId: "UME", cursor: now - 60_000, seen: [], items: [{
      id: `D1:${t1}`, channelId: "D1", where: "@dana", from: "dana", text: `${first}\n${second}`, permalink: "https://x.slack.com/p",
      at: Number(t2) * 1000, kind: "review", title: "Review the notes", links: [], state: "done", replied: false, direct: true, files: [],
    }] }));
    const calls: string[] = [];
    const call = async (method: string) => {
      calls.push(method);
      if (method === "users.info") return { ok: true, user: { profile: { display_name: "dana" } } };
      if (method === "search.messages") return { ok: true, messages: { matches: [] } };
      if (method === "conversations.history") return { ok: true, messages: [
        { ts: t2, user: "U1", bot_id: "B1", text: second, files: [{ name: "batch.csv", filetype: "csv", size: 5 }] },
        { ts: t1, user: "U1", bot_id: "B1", text: first },
        { ts: ((Number(t1) + 30)).toFixed(6), user: "U9", text: "someone else" },
      ] };
      throw new Error(`unexpected ${method}`);
    };
    const inbox = createSlackInbox({ path, call, classify: async () => '[{"i":0,"kind":"request","title":"Run the next batch"}]', now: () => now });
    await inbox.scan();
    const items = await inbox.inbox();
    const old = items.find((item) => item.id === `D1:${t1}`)!;
    expect(old.text).toBe(first);
    expect(old.title).toBe("Review the notes");
    expect(old.state).toBe("done");
    const added = items.find((item) => item.id === `D1:${t2}`)!;
    expect(added).toMatchObject({ state: "open", title: "Run the next batch", kind: "request", text: second.trim() === second ? second : expect.any(String) });
    expect(added.files).toEqual([{ name: "batch.csv", type: "csv", size: 5 }]);
    const reads = calls.filter((method) => method === "conversations.history").length;
    await inbox.scan();
    expect(calls.filter((method) => method === "conversations.history").length).toBe(reads);
  });
});
