import { describe, expect, it } from "vitest";

import { linkLine } from "../../client/tasks/board/channel-link-line";

const base = { id: "l", channelId: "C", channelName: "alerts", target: { kind: "agent" as const, agentId: "a", title: "A" }, note: "", threads: true, enabled: true, createdAt: 0, cursor: null, forwarded: 0, lastForwardedAt: null, pending: 0, error: null };

describe("linkLine", () => {
  it("says ago once", () => {
    expect(linkLine({ ...base, forwarded: 3, lastForwardedAt: 1_000, pending: 2 }, 1_000 + 5 * 60_000)).toBe("forwarded 3 · last 5m ago · 2 waiting for the agent");
  });
  it("shows a problem or a pause first", () => {
    expect(linkLine({ ...base, error: "gone" }, 0)).toBe("gone");
    expect(linkLine({ ...base, enabled: false }, 0)).toBe("paused");
    expect(linkLine(base, 0)).toBe("nothing new yet");
  });
});
