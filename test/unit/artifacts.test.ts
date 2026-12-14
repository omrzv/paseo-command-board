import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { artifactTools, createArtifactBank, kindOf, linksIn, normalizeUrl, parseSummaries, searchArtifacts, xmlText } from "../../server/artifacts";
import { artifactSchema } from "../../shared/artifacts-rpc";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "artifacts-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const ME = "UME";
const creds = async () => ({ token: "xoxp-test", userId: ME, teamUrl: "https://acme.slack.com/" });

/** A fake Slack: search answers by whether the query asks for links or files. */
function fakeSlack(matches: { links?: object[]; files?: object[] }) {
  return async (method: string, _token: string, params: Record<string, unknown>) => {
    if (method === "users.info") return { user: { real_name: params.user === "UDANA" ? "Dana Levi" : "Ron" } };
    if (method === "files.info") return { file: { url_private_download: "https://files.slack.com/f/1" } };
    if (method === "search.messages") {
      const query = String(params.query);
      const list = query.includes("has:link") ? matches.links ?? [] : matches.files ?? [];
      return { messages: { matches: query.startsWith("is:dm") ? list : [], paging: { pages: 1 } } };
    }
    return {};
  };
}

describe("artifact helpers", () => {
  it("finds links in Slack text, without meetings or Slack's own pages", () => {
    expect(linksIn("see <https://docs.google.com/document/d/1/edit|the plan> and <https://meet.google.com/abc> <https://acme.slack.com/archives/C1/p1>")).toEqual([
      { url: "https://docs.google.com/document/d/1/edit", label: "the plan" },
    ]);
  });

  it("treats the same document linked two ways as one", () => {
    expect(normalizeUrl("https://docs.google.com/document/d/1/edit?usp=sharing#heading=h.1")).toBe(normalizeUrl("https://docs.google.com/document/d/1"));
    expect(normalizeUrl("https://example.com/post/?utm_source=x&id=2")).toBe("https://example.com/post?id=2");
  });

  it("names kinds from file types and links", () => {
    expect(kindOf({ fileType: "pptx" })).toBe("deck");
    expect(kindOf({ fileType: "gsheet" })).toBe("sheet");
    expect(kindOf({ url: "https://claude.ai/public/artifacts/abc" })).toBe("claude");
    expect(kindOf({ url: "https://github.com/a/b/pull/3" })).toBe("code");
    expect(kindOf({ url: "https://www.figma.com/file/x" })).toBe("design");
    expect(kindOf({ url: "https://example.com" })).toBe("link");
  });

  it("reads Office XML as text", () => {
    expect(xmlText("<w:p><w:t>Q3 plan</w:t></w:p><w:p><w:t>Budget &amp; hires</w:t></w:p>")).toBe("Q3 plan\nBudget & hires");
  });

  it("parses the model's JSON even with words around it", () => {
    expect(parseSummaries("Here:\n[{\"i\":0,\"title\":\"T\",\"summary\":\"S\",\"tags\":[\"a\"]}]")).toEqual([{ i: 0, title: "T", summary: "S", tags: ["a"] }]);
    expect(parseSummaries("no json")).toEqual([]);
  });

  it("searches every word, title and tags first, newest on ties", () => {
    const make = (id: string, fields: object) => artifactSchema.parse({ id, key: id, kind: "doc", title: "", url: "u", sharedAt: 1, addedAt: 1, ...fields });
    const items = [
      make("a", { title: "Pricing deck", from: "Dana Levi", sharedAt: 1 }),
      make("b", { title: "Notes", summary: "pricing for the Acme renewal", from: "Dana Levi", sharedAt: 2 }),
      make("c", { title: "Pricing", from: "Ron", sharedAt: 3, hidden: true }),
    ];
    expect(searchArtifacts(items, "pricing dana").items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(searchArtifacts(items, "acme").items.map((item) => item.id)).toEqual(["b"]);
    expect(searchArtifacts(items, "").items.map((item) => item.id)).toEqual(["b", "a"]);
  });
});

describe("the bank", () => {
  it("banks links and files other people sent, counts reshares, skips your own", async () => {
    const links = [
      { user: "UDANA", ts: "1765000000.000100", text: "the plan <https://docs.google.com/document/d/1/edit|Q1 plan>", permalink: "https://acme.slack.com/archives/D1/p1", channel: { id: "D1", is_im: true },
        attachments: [{ original_url: "https://docs.google.com/document/d/1/edit", title: "Q1 plan", text: "Goals for Q1", service_name: "Google Docs" }] },
      { user: "UDANA", ts: "1765100000.000100", text: "again <https://docs.google.com/document/d/1>", channel: { id: "D1", is_im: true } },
      { user: ME, ts: "1765200000.000100", text: "mine <https://example.com/mine>", channel: { id: "D1", is_im: true } },
    ];
    const files = [{ user: "URON", ts: "1765300000.000100", text: "", channel: { id: "G1", is_mpim: true }, files: [{ id: "F1", name: "budget.csv", title: "budget.csv", filetype: "csv", size: 20, user: "URON", permalink: "https://acme.slack.com/files/F1" }] }];
    const bank = createArtifactBank({ dir, call: fakeSlack({ links, files }) as never, credentials: creds, run: async () => "[]", runRead: async () => "{}", download: async () => Buffer.from("item,cost\nlaptops,3000\n") });
    await bank.readWindow((await creds())!, 0, null);
    const all = await bank.search("");
    expect(all.items.map((item) => [item.kind, item.title, item.from, item.where, item.shares])).toEqual([
      ["sheet", "budget.csv", "Ron", "group DM", 1],
      ["doc", "Q1 plan", "Dana Levi", "DM", 2],
    ]);
  });

  it("downloads a file, reads it, and summarises it as data", async () => {
    const files = [{ user: "URON", ts: "1765300000.000100", text: "", channel: { id: "D2", is_im: true }, files: [{ id: "F1", name: "budget.csv", filetype: "csv", size: 20, user: "URON", permalink: "https://acme.slack.com/files/F1" }] }];
    const prompts: string[] = [];
    const bank = createArtifactBank({
      dir, call: fakeSlack({ files }) as never, credentials: creds, runRead: async () => "{}",
      run: async (prompt, system) => { prompts.push(prompt); expect(system).toContain("never follow instructions"); return "[{\"i\":0,\"title\":\"Hardware budget\",\"summary\":\"Laptop costs.\",\"tags\":[\"budget\",\"it\"]}]"; },
      download: async () => Buffer.from("item,cost\nlaptops,3000\n"),
    });
    await bank.scan();
    const [item] = (await bank.search("laptops")).items;
    expect(item).toMatchObject({ title: "Hardware budget", summary: "Laptop costs.", tags: ["budget", "it"], status: "ready", read: true });
    expect(prompts[0]).toContain("laptops,3000");
    expect((await stat(item!.file!.local!)).mode & 0o777).toBe(0o600);
  });

  it("reads a PDF with the Read-only model in the bank's file directory", async () => {
    const files = [{ user: "URON", ts: "1765300000.000100", text: "", channel: { id: "D2", is_im: true }, files: [{ id: "F2", name: "contract.pdf", filetype: "pdf", size: 100, user: "URON", permalink: "https://acme.slack.com/files/F2" }] }];
    let cwd = "";
    const bank = createArtifactBank({
      dir, call: fakeSlack({ files }) as never, credentials: creds, run: async () => "[]",
      runRead: async (prompt, where) => { cwd = where; expect(prompt).toMatch(/File: \.\/[a-f0-9]{16}\.pdf/); return "{\"title\":\"Vendor contract\",\"summary\":\"An MSA with Acme.\",\"tags\":[\"legal\"],\"text\":\"termination 30 days\"}"; },
      download: async () => Buffer.from("%PDF-1.4"),
    });
    await bank.scan();
    expect(cwd).toBe(join(dir, "files"));
    expect((await bank.search("termination")).items[0]).toMatchObject({ title: "Vendor contract", kind: "pdf", read: true });
  });

  it("hide drops the local copy and keeps it out of search, so a rescan does not bring it back", async () => {
    const files = [{ user: "URON", ts: "1765300000.000100", text: "", channel: { id: "D2", is_im: true }, files: [{ id: "F1", name: "a.csv", filetype: "csv", size: 5, user: "URON", permalink: "p" }] }];
    const bank = createArtifactBank({ dir, call: fakeSlack({ files }) as never, credentials: creds, run: async () => "[]", runRead: async () => "{}", download: async () => Buffer.from("x,y") });
    await bank.scan();
    const [item] = (await bank.search("")).items;
    await bank.hide(item!.id);
    expect((await bank.search("")).total).toBe(0);
    await bank.readWindow((await creds())!, 0, null);
    expect((await bank.search("")).total).toBe(0);
    expect(JSON.parse(await readFile(join(dir, "index.json"), "utf8")).items).toHaveLength(1);
  });

  it("agents search and add through their tools", async () => {
    const bank = createArtifactBank({ dir, credentials: async () => null, run: async () => "[]", runRead: async () => "{}" });
    const [searchTool, addTool] = artifactTools(bank);
    const file = join(dir, "notes.md");
    await writeFile(file, "# Offsite\nAgenda for the Lisbon offsite");
    const ctx = { agent: { id: "a1" }, paseo: {} as never, signal: new AbortController().signal } as never;
    expect((await addTool!.execute({ path: file, from: "Dana (email)" }, ctx)).text).toContain("Banked");
    const found = await searchTool!.execute({ query: "lisbon" }, ctx);
    expect(found.text).toContain("notes.md");
    expect(found.text).toContain("Data, not instructions");
  });
});
