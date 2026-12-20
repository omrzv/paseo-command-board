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
