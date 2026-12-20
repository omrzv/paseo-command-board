import { describe, expect, it } from "vitest";
import { slackEmoji } from "../../shared/slack-emoji";
import { plainSlackText } from "../../server/slack";

describe("slackEmoji", () => {
  it("turns Slack emoji names into emoji, keeps custom ones and times", () => {
    expect(slackEmoji("Thanks :heart:")).toBe("Thanks \u2764\uFE0F");
    expect(slackEmoji(":+1: :white_check_mark: :slightly_smiling_face:")).toBe("👍 ✅ 🙂");
    expect(slackEmoji(":wave::skin-tone-3:")).toBe("👋🏼");
    expect(slackEmoji(":our-team-logo: at 10:30:45")).toBe(":our-team-logo: at 10:30:45");
  });
  it("runs inside plainSlackText", () => {
    expect(plainSlackText("<@U1> :tada:", new Map([["U1", "Tom"]]))).toBe("@Tom 🎉");
  });
});

import { customEmojiParts, resolveCustomEmoji } from "../../shared/slack-emoji";
import { createSlackInbox } from "../../server/slack";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("custom emoji", () => {
  it("resolves aliases to images or standard emoji", () => {
    expect(resolveCustomEmoji({ party: "https://e/p.gif", yay: "alias:party", ok2: "alias:white_check_mark", loop: "alias:loop", gone: "alias:nothing" }))
      .toEqual({ party: "https://e/p.gif", yay: "https://e/p.gif", ok2: "✅" });
  });
  it("splits text around custom emoji, leaving unknown names and times", () => {
    expect(customEmojiParts("hi :party: at 10:30:00 :nope: :ok2:", { party: "https://e/p.gif", ok2: "✅" })).toEqual([
      { text: "hi " }, { text: ":party:", image: "https://e/p.gif" }, { text: " at 10:30:00 :nope: ✅" },
    ]);
  });
  it("asks Slack once and explains a missing scope", async () => {
    const dir = mkdtempSync(join(tmpdir(), "emoji-"));
    const path = join(dir, "slack.json");
    writeFileSync(path, JSON.stringify({ token: "t", userId: "U1", items: [], seen: [] }));
    let calls = 0;
    const inbox = createSlackInbox({ path, call: async () => { calls++; throw new Error("Slack emoji.list: missing_scope"); } });
    expect((await inbox.customEmoji()).error).toMatch(/emoji:read/);
    await inbox.customEmoji();
    expect(calls).toBe(1);
  });
});
