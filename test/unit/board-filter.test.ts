import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { boardHides } from "../../client/tasks/board/hidden-cards";
import { createSpawned, guessParent, isUnlinkedSpawn } from "../../server/spawned";
import { nextThemeSettings } from "../../client/tasks/theme-switch-model";

const base = { projectOf: new Map([["a", { id: "p1" }], ["b", { id: "p2" }]]), spawned: new Map<string, string | null>(), hiddenProjects: [] as string[], showSpawned: false, searching: false, noProject: "none" };
const card = (id: string, parent: string | null = null) => ({ id, subagent: undefined, parent: parent ? { id: parent } as never : null });

describe("boardHides", () => {
  it("hides switched-off projects, a subtask by its parent's, and cards in no project", () => {
    expect(boardHides(card("a"), { ...base, hiddenProjects: ["p1"] })).toBe(true);
    expect(boardHides(card("b"), { ...base, hiddenProjects: ["p1"] })).toBe(false);
    expect(boardHides(card("child", "a"), { ...base, hiddenProjects: ["p1"], showSpawned: true })).toBe(true);
    expect(boardHides(card("x"), { ...base, hiddenProjects: ["none"] })).toBe(true);
  });
  it("hides agents other agents started, and their subtasks, unless shown or searched", () => {
    const spawned = new Map([["s", "a"]]);
    expect(boardHides(card("s"), { ...base, spawned })).toBe(true);
    expect(boardHides(card("s-child", "s"), { ...base, spawned })).toBe(true);
    expect(boardHides(card("s"), { ...base, spawned, showSpawned: true })).toBe(false);
    expect(boardHides(card("s"), { ...base, spawned, searching: true })).toBe(false);
  });
  it("hides a linked subtask unless its parent is the Assistant or the link is history", () => {
    expect(boardHides(card("c", "a"), base)).toBe(true);
    expect(boardHides(card("c", "asst"), { ...base, assistantId: "asst" })).toBe(false);
    expect(boardHides({ id: "c", subagent: undefined, parent: { id: "a", detached: true } as never }, base)).toBe(false);
  });
});

describe("spawned agents", () => {
  const dirs: string[] = [];
  afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

  it("knows a child started outside its parent's workspace by its labels", () => {
    expect(isUnlinkedSpawn({ "paseo.parent-server-id": "srv" })).toBe(true);
    expect(isUnlinkedSpawn({ "paseo.parent-server-id": "srv", "paseo.parent-agent-id": "p" })).toBe(false);
    expect(isUnlinkedSpawn({})).toBe(false);
    expect(isUnlinkedSpawn(undefined)).toBe(false);
  });

  it("guesses the running agent in the same folder, else the only one running", () => {
    const running = [{ id: "p1", cwd: "/a", startedAt: 1 }, { id: "p2", cwd: "/b", startedAt: 2 }];
    expect(guessParent({ id: "c", cwd: "/b" }, running)).toBe("p2");
    expect(guessParent({ id: "c", cwd: "/z" }, running)).toBeNull();
    expect(guessParent({ id: "c", cwd: "/z" }, [running[0]!])).toBe("p1");
    expect(guessParent({ id: "c", cwd: "/a" }, [...running, { id: "p3", cwd: "/a", startedAt: 5 }])).toBe("p3");
    expect(guessParent({ id: "c", cwd: "/a" }, [{ id: "c", cwd: "/a", startedAt: 9 }])).toBeNull();
  });

  it("records a child once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spawned-"));
    dirs.push(dir);
    const store = createSpawned(join(dir, "spawned.json"), () => 5);
    expect(await store.record("c", "p")).toBe(true);
    expect(await store.record("c", null)).toBe(false);
    expect(await createSpawned(join(dir, "spawned.json")).list()).toEqual({ c: { parentId: "p", at: 5 } });
  });
});

describe("theme switch", () => {
  it("goes light from any dark theme and back to the dark one last used", () => {
    expect(nextThemeSettings({ theme: "midnight", language: "en" }, true, null)).toEqual({ settings: { theme: "light", language: "en", pluginThemeId: null }, rememberDark: "midnight" });
    expect(nextThemeSettings({ theme: "auto" }, true, null).rememberDark).toBeNull();
    expect(nextThemeSettings({ theme: "light" }, false, "midnight").settings.theme).toBe("midnight");
    expect(nextThemeSettings({}, false, null).settings.theme).toBe("dark");
  });
});
