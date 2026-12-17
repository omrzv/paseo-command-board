import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: the board's own projects (not Paseo's workspaces): a name and a
 * colour each, and which project every agent belongs to. The summary model
 * files a new agent once (`by: "auto"`); the person moves it from the card's
 * menu (`by: "you"`), and the model never moves it again.
 */

/** Distinct colours that read on dark and light cards; a new project takes the first one not in use. */
export const PROJECT_COLORS = ["#4ea7fc", "#f2994a", "#4cb782", "#bb87fc", "#eb5757", "#f2c94c", "#26b5ce", "#e879a6", "#a5876b", "#8fd14f", "#5e6ad2", "#ff7a59"] as const;

export const boardProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type BoardProject = z.output<typeof boardProjectSchema>;

export const projectAssignmentSchema = z.object({ projectId: z.string().min(1), by: z.enum(["you", "auto"]), at: z.number() });
export type ProjectAssignment = z.output<typeof projectAssignmentSchema>;

export const projectsListRpc = defineRpc({
  name: "projects.list",
  input: z.object({}),
  output: z.object({ projects: z.array(boardProjectSchema), assign: z.record(z.string(), projectAssignmentSchema) }),
});

/** Creates a project (no id) or renames / recolours one. */
export const projectsSaveRpc = defineRpc({
  name: "projects.save",
  input: z.object({ id: z.string().min(1).optional(), name: z.string().max(200), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable(), project: boardProjectSchema.nullable() }),
});

/** Deletes a project; its agents go back to no project. */
export const projectsRemoveRpc = defineRpc({
  name: "projects.remove",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

/** Moves an agent to a project; null takes it out of any. */
export const projectsAssignRpc = defineRpc({
  name: "projects.assign",
  input: z.object({ agentId: z.string().min(1), projectId: z.string().min(1).nullable() }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

/** A project name as the board keeps it: one line, no quotes or end punctuation, at most 40 characters. */
export function cleanProjectName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").replace(/^["'`*\s]+|["'`*.\s:;,!]+$/gu, "").trim().slice(0, 40).trim();
  return name ? name : null;
}
