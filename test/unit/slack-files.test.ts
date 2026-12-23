import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSlackInbox, fileRefs, safeFileName } from "../../server/slack";
import { slackFilesText } from "../../shared/slack-files-text";

const item = { id: "D1:100.000100", channelId: "D1", where: "@Hadar", from: "Hadar", text: "please run it", permalink: "https://x.slack.com/p", at: 100_000.1, kind: "request", title: "Run it", links: [], state: "open", replied: false, direct: true };

describe("Slack files", () => {
  it("names files safely and drops deleted ones", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName(".env")).toBe("env");
    expect(fileRefs([{ name: "a.csv", filetype: "csv", size: 10 }, { mode: "tombstone", name: "gone" }])).toEqual([{ name: "a.csv", type: "csv", size: 10 }]);
    expect(fileRefs([])).toBeUndefined();
  });

  it("downloads a message's CSV for an agent, with the token, only from files.slack.com", async () => {
    const dir = mkdtempSync(join(tmpdir(), "slack-files-"));
    process.env.PASEO_HOME = dir;
    const path = join(dir, "slack.json");
    writeFileSync(path, JSON.stringify({ token: "xoxp-t", userId: "U1", items: [item], seen: [] }));
    const calls: string[] = [];
    const inbox = createSlackInbox({
      path,
      call: async (method) => {
        calls.push(method);
        return { messages: [{ ts: "100.000100", files: [
          { name: "domains.csv", filetype: "csv", size: 12, url_private_download: "https://files.slack.com/f/domains.csv" },
          { name: "evil.txt", filetype: "text", size: 3, url_private_download: "https://evil.example/x" },
        ] }] };
      },
      fetchFile: (async (url: string, init: { headers: Record<string, string> }) => {
        expect(url).toBe("https://files.slack.com/f/domains.csv");
        expect(init.headers.Authorization).toBe("Bearer xoxp-t");
        return new Response("a.com\nb.com\n", { headers: { "content-type": "text/csv" } });
      }) as unknown as typeof fetch,
    });
    const listed = await inbox.files(item.id, false);
    expect(listed.files.map((file) => [file.name, file.path])).toEqual([["domains.csv", null], ["evil.txt", null]]);
    const got = await inbox.files(item.id, true);
    expect(calls).toEqual(["conversations.history", "conversations.history"]);
    const saved = got.files[0]!.path!;
    expect(readFileSync(saved, "utf8")).toBe("a.com\nb.com\n");
    expect(statSync(saved).mode & 0o777).toBe(0o600);
    expect(got.files[1]!.path).toBeNull();
    expect(got.error).toMatch(/evil\.txt/);
    const text = slackFilesText(got.files, null);
    expect(text).toContain(saved);
    expect(text).toContain("evil.txt: not downloaded");
  });
});
