import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBoardProjects } from "../../server/board-projects";
import { PROJECT_COLORS } from "../../shared/projects-rpc";
import { insightPrompt, parseInsightReply } from "../../server/insights";
import { shortState } from "../../client/tasks/short-state";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function store() {
  const dir = await mkdtemp(join(tmpdir(), "board-projects-"));
  dirs.push(dir);
  let id = 0;
  const path = join(dir, "projects.json");
  return { path, projects: createBoardProjects(path, () => 1000, () => `p${++id}`) };
}

describe("board projects", () => {
  it("files an agent once from the model, matching an existing project by name", async () => {
    const { path, projects } = await store();
    const made = await projects.save({ name: "Business Owner" });
    expect(made).toEqual({ id: "p1", name: "Business Owner", color: PROJECT_COLORS[0] });
    expect(await projects.assignIfMissing("a1", "business owner")).toBe(true);
    // A filed agent is never moved by the model.
    expect(await projects.assignIfMissing("a1", "EASM")).toBe(false);
    const list = await projects.list();
    expect(list.assign.a1).toEqual({ projectId: "p1", by: "auto", at: 1000 });
    expect(list.projects).toHaveLength(1);
    expect(JSON.parse(await readFile(path, "utf8")).assign.a1.projectId).toBe("p1");
  });

  it("starts a new project in the next free colour when the model names one", async () => {
    const { projects } = await store();
    await projects.save({ name: "VSPM" });
    await projects.assignIfMissing("a2", "\"EASM.\"");
    const list = await projects.list();
    expect(list.projects.map((project) => [project.name, project.color])).toEqual([["VSPM", PROJECT_COLORS[0]], ["EASM", PROJECT_COLORS[1]]]);
    expect(list.assign.a2?.projectId).toBe("p2");
  });

  it("lets the person move, rename, recolour and delete", async () => {
    const { projects } = await store();
    const one = await projects.save({ name: "Talks" });
    const two = await projects.save({ name: "Personal" });
    await projects.assign("a1", one.id);
    await projects.assign("a1", two.id);
    expect((await projects.list()).assign.a1).toMatchObject({ projectId: two.id, by: "you" });
    await expect(projects.save({ id: one.id, name: "personal" })).rejects.toThrow(/already a project/);
    await projects.save({ id: one.id, name: "Conference talks", color: "#123456" });
    expect((await projects.list()).projects[0]).toEqual({ id: one.id, name: "Conference talks", color: "#123456" });
    await projects.remove(two.id);
    const list = await projects.list();
    expect(list.projects.map((project) => project.id)).toEqual([one.id]);
    expect(list.assign.a1).toBeUndefined();
    await expect(projects.assign("a1", "gone")).rejects.toThrow(/no longer exists/);
  });

  it("reads a broken file as empty and keeps going", async () => {
    const { path } = await store();
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "{nope");
    const projects = createBoardProjects(path);
    expect(await projects.list()).toEqual({ projects: [], assign: {} });
  });
});

describe("insight state and project", () => {
  it("lists the known projects for the model", () => {
    expect(insightPrompt([{ role: "user_message", text: "hi" }], ["VSPM", "EASM"])).toContain("Known projects: VSPM; EASM.");
    expect(insightPrompt([{ role: "user_message", text: "hi" }], [])).toContain("Known projects: (none yet).");
    expect(insightPrompt([{ role: "user_message", text: "hi" }])).not.toContain("Known projects");
  });

  it("parses the state and project fields", () => {
    const reply = parseInsightReply('{"title":"Fix tax","summary":"A. B.","state":"waiting for approval.","project":"Checkout"}');
    expect(reply).toMatchObject({ state: "waiting for approval", project: "Checkout" });
    expect(parseInsightReply('{"title":"Fix tax","summary":"A. B.","state":7}')).not.toHaveProperty("state");
  });
});

describe("shortState", () => {
  const base = { lane: "review" as const, status: "done" as const, insight: null, ask: undefined, stoppedManually: false };
  it("uses the model's words, except while a turn runs or a request waits", () => {
    expect(shortState({ ...base, insight: { agentTitle: "", summary: "", generatedAt: 0, state: "PR ready for review" } })).toBe("PR ready for review");
    expect(shortState({ ...base, lane: "running", status: "running", insight: { agentTitle: "", summary: "", generatedAt: 0, state: "done" } })).toBe("working");
    expect(shortState({ ...base, lane: "needs_input", status: "needs_input", insight: { agentTitle: "", summary: "", generatedAt: 0, state: "done" } })).toBe("needs your answer");
  });
  it("falls back to the lane", () => {
    expect(shortState(base)).toBe("ready for review");
    expect(shortState({ ...base, lane: "done" })).toBe("done");
    expect(shortState({ ...base, status: "failed" })).toBe("failed");
  });
});
