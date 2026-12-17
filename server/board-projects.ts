import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { pluginDataDir } from "./plugin-data";
import {
  PROJECT_COLORS,
  boardProjectSchema,
  cleanProjectName,
  projectAssignmentSchema,
  projectsAssignRpc,
  projectsListRpc,
  projectsRemoveRpc,
  projectsSaveRpc,
  type BoardProject,
  type ProjectAssignment,
} from "../shared/projects-rpc";

/**
 * This fork: the board's projects (`projects.json`), each with a colour, and
 * which project each agent is in. See `shared/projects-rpc.ts`.
 */
export function boardProjectsPath(): string {
  return join(pluginDataDir(), "projects.json");
}

/** The model may start new projects, up to this many in all; past it, a guess that matches none is dropped. */
const MAX_PROJECTS = 40;

const fileSchema = z.object({ projects: z.array(z.unknown()).default([]), assign: z.record(z.string(), z.unknown()).default({}) });

type State = { projects: BoardProject[]; assign: Record<string, ProjectAssignment> };

export function createBoardProjects(path: string = boardProjectsPath(), now: () => number = Date.now, newId: () => string = () => randomUUID().slice(0, 8)) {
  let state: State | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const load = async (): Promise<State> => {
    if (state) return state;
    try {
      const raw = fileSchema.parse(JSON.parse(await readFile(path, "utf8")));
      const projects = raw.projects.flatMap((value) => {
        const one = boardProjectSchema.safeParse(value);
        return one.success ? [one.data] : [];
      });
      const ids = new Set(projects.map((project) => project.id));
      const assign = Object.fromEntries(Object.entries(raw.assign).flatMap(([id, value]) => {
        const one = projectAssignmentSchema.safeParse(value);
        return one.success && ids.has(one.data.projectId) ? [[id, one.data]] : [];
      }));
      state = { projects, assign };
    } catch {
      state = { projects: [], assign: {} };
    }
    return state;
  };
  const persist = () => {
    const snapshot = JSON.stringify(state, null, 1);
    writes = writes.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, path);
    });
    return writes;
  };
  const freeColor = (projects: readonly BoardProject[]) => {
    const used = new Set(projects.map((project) => project.color.toLowerCase()));
    return PROJECT_COLORS.find((color) => !used.has(color.toLowerCase())) ?? PROJECT_COLORS[projects.length % PROJECT_COLORS.length]!;
  };
  const byName = (projects: readonly BoardProject[], name: string) => projects.find((project) => project.name.toLowerCase() === name.toLowerCase());

  return {
    async list(): Promise<State> {
      const current = await load();
      return { projects: [...current.projects], assign: { ...current.assign } };
    },
    async names(): Promise<string[]> {
      return (await load()).projects.map((project) => project.name);
    },
    /** Creates a project (no id; an existing name returns that project) or renames / recolours one. */
    async save(input: { id?: string; name: string; color?: string }): Promise<BoardProject> {
      const current = await load();
      const name = cleanProjectName(input.name);
      if (!name) throw new Error("A project needs a name.");
      if (input.id) {
        const project = current.projects.find((entry) => entry.id === input.id);
        if (!project) throw new Error("That project no longer exists.");
        const clash = byName(current.projects, name);
        if (clash && clash.id !== project.id) throw new Error(`There is already a project called ${clash.name}.`);
        project.name = name;
        if (input.color) project.color = input.color;
        await persist();
        return { ...project };
      }
      const known = byName(current.projects, name);
      if (known) return { ...known };
      const project = { id: newId(), name, color: input.color ?? freeColor(current.projects) };
      current.projects.push(project);
      await persist();
      return { ...project };
    },
    async remove(id: string): Promise<void> {
      const current = await load();
      current.projects = current.projects.filter((project) => project.id !== id);
      for (const [agentId, entry] of Object.entries(current.assign)) if (entry.projectId === id) delete current.assign[agentId];
      await persist();
    },
    async assign(agentId: string, projectId: string | null, by: ProjectAssignment["by"] = "you"): Promise<void> {
      const current = await load();
      if (projectId === null) delete current.assign[agentId];
      else {
        if (!current.projects.some((project) => project.id === projectId)) throw new Error("That project no longer exists.");
        current.assign[agentId] = { projectId, by, at: now() };
      }
      await persist();
    },
    /** The model's project for an agent that has none: an existing one by name, else a new one. Never moves a filed agent. */
    async assignIfMissing(agentId: string, raw: string): Promise<boolean> {
      const current = await load();
      if (current.assign[agentId]) return false;
      const name = cleanProjectName(raw);
      if (!name) return false;
      let project = byName(current.projects, name);
      if (!project) {
        if (current.projects.length >= MAX_PROJECTS) return false;
        project = { id: newId(), name, color: freeColor(current.projects) };
        current.projects.push(project);
      }
      current.assign[agentId] = { projectId: project.id, by: "auto", at: now() };
      await persist();
      return true;
    },
  };
}

export type BoardProjects = ReturnType<typeof createBoardProjects>;

export function registerBoardProjects(server: PluginServerContext, projects: BoardProjects): void {
  const attempt = async <T>(work: () => Promise<T>) => {
    try {
      return { ok: true as const, error: null, value: await work() };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), value: null };
    }
  };
  server.handle(projectsListRpc, async () => projects.list());
  server.handle(projectsSaveRpc, async (input) => {
    const result = await attempt(() => projects.save(input));
    return { ok: result.ok, error: result.error, project: result.value };
  });
  server.handle(projectsRemoveRpc, async ({ id }) => {
    const result = await attempt(() => projects.remove(id));
    return { ok: result.ok, error: result.error };
  });
  server.handle(projectsAssignRpc, async ({ agentId, projectId }) => {
    const result = await attempt(() => projects.assign(agentId, projectId, "you"));
    return { ok: result.ok, error: result.error };
  });
}
