import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentToolContext, AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { SKILL_BODY_MAX, SLUG, type Skill, type SkillView, skillSchema } from "../shared/standing-rpc";
import { pluginDataDir } from "./plugin-data";

/**
 * /learn → skill. After a task an agent writes what it learned as a skill
 * (`board_learn`): a SKILL.md with `name` and `description` frontmatter, the
 * same shape Claude Code skills use. It lands as a *proposal*. Only the person
 * approves it, on the board or with `board skills approve`; agents have no
 * tool for that. An approved skill is offered to later agents through
 * `board_skill` (its description lists the skills; the agent reads one when
 * a task matches), and only while SKILL.md still hashes to what was approved:
 * an edit made outside the review takes it off until it is approved again.
 *
 * Layout: `plugin-data/better-paseo/skills/index.json` and, per skill,
 * `skills/<slug>/SKILL.md` (approved) and `SKILL.proposed.md` (waiting).
 * Every call reads the files again, so the CLI and the daemon agree.
 */

const MAX_SKILLS = 100;
const indexSchema = z.object({ skills: z.array(skillSchema) });

export function skillsDir(): string {
  return join(pluginDataDir(), "skills");
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** "Triage Dependabot alerts!" → "triage-dependabot-alerts". */
export function slugify(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return SLUG.test(slug) ? slug : "";
}

/** One line, no frontmatter breakers. */
const oneLine = (text: string, max: number) => text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").replace(/^-+/, "").trim().slice(0, max);

export function renderSkill(input: { name: string; description: string; body: string }): string {
  return `---\nname: ${oneLine(input.name, 80)}\ndescription: ${oneLine(input.description, 400)}\n---\n\n${input.body.trim()}\n`;
}

/** The body under the frontmatter. */
export function skillBody(text: string): string {
  const match = text.match(/^---\n[\s\S]*?\n---\n?/);
  return (match ? text.slice(match[0].length) : text).trim();
}

export function createSkillLibrary(dir = skillsDir(), now: () => number = Date.now) {
  const indexPath = join(dir, "index.json");
  const file = (slug: string, which: "approved" | "proposed") => join(dir, slug, which === "approved" ? "SKILL.md" : "SKILL.proposed.md");
  const readText = (path: string) => readFile(path, "utf8").catch(() => null);
  let writes: Promise<unknown> = Promise.resolve();

  const load = async (): Promise<Skill[]> => {
    try {
      const parsed = indexSchema.safeParse(JSON.parse(await readFile(indexPath, "utf8")));
      return parsed.success ? parsed.data.skills : [];
    } catch {
      return [];
    }
  };
  const save = async (skills: Skill[]) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${indexPath}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ skills }, null, 2), { mode: 0o600 });
    await rename(temp, indexPath);
  };
  /** One change at a time, read-modify-write. */
  const change = <T>(fn: (skills: Skill[]) => Promise<T>): Promise<T> => {
    const next = writes.then(async () => fn(await load()));
    writes = next.catch(() => undefined);
    return next;
  };
  const stamp = () => new Date(now()).toISOString();

  const isActive = async (skill: Skill) => {
    if (skill.status !== "approved" || !skill.approvedSha) return false;
    const text = await readText(file(skill.slug, "approved"));
    return text !== null && sha256(text) === skill.approvedSha;
  };

  return {
    dir,
    list: load,
    async views(): Promise<SkillView[]> {
      const views: SkillView[] = [];
      for (const skill of await load()) {
        const text = (skill.pending ? await readText(file(skill.slug, "proposed")) : null) ?? await readText(file(skill.slug, "approved")) ?? "";
        views.push({ ...skill, active: await isActive(skill), body: text });
      }
      return views;
    },

    /** An agent's proposal: a new skill, or a change to one (the approved text stays in force meanwhile). */
    propose(input: { name: string; description: string; body: string; source?: { agentId: string; title: string | null } | null }): Promise<{ slug: string; created: boolean }> {
      return change(async (skills) => {
        const slug = slugify(input.name);
        if (!slug) throw new Error("Give the skill a name with letters or digits.");
        const body = input.body.trim();
        if (!body) throw new Error("The skill is empty.");
        if (body.length > SKILL_BODY_MAX) throw new Error(`Keep the skill under ${SKILL_BODY_MAX} characters.`);
        const existing = skills.find((skill) => skill.slug === slug);
        if (!existing && skills.length >= MAX_SKILLS) throw new Error(`The library is full (${MAX_SKILLS} skills).`);
        await mkdir(join(dir, slug), { recursive: true, mode: 0o700 });
        await writeFile(file(slug, "proposed"), renderSkill({ ...input, body }), { mode: 0o600 });
        const at = stamp();
        const entry: Skill = existing
          ? { ...existing, name: oneLine(input.name, 80), description: oneLine(input.description, 400), pending: true, status: existing.status === "rejected" ? "proposed" : existing.status, source: input.source ?? existing.source, updatedAt: at }
          : { slug, name: oneLine(input.name, 80), description: oneLine(input.description, 400), status: "proposed", approvedSha: null, pending: true, source: input.source ?? null, createdAt: at, updatedAt: at };
        await save(existing ? skills.map((skill) => (skill.slug === slug ? entry : skill)) : [...skills, entry]);
        return { slug, created: !existing };
      });
    },

    /** The person's decision. approve: the proposal becomes SKILL.md; reject: the proposal goes; retire: no agent gets it any more. */
    review(slug: string, action: "approve" | "reject" | "retire"): Promise<void> {
      return change(async (skills) => {
        const skill = skills.find((entry) => entry.slug === slug);
        if (!skill) throw new Error(`No skill "${slug}".`);
        const at = stamp();
        let next: Skill;
        if (action === "approve") {
          const proposed = await readText(file(slug, "proposed"));
          if (proposed === null && !skill.pending) {
            // Re-approving the file as it is now (after an edit by hand).
            const current = await readText(file(slug, "approved"));
            if (current === null) throw new Error("There is nothing to approve.");
            next = { ...skill, status: "approved", approvedSha: sha256(current), updatedAt: at };
          } else {
            if (proposed === null) throw new Error("The proposal's file is missing.");
            await rename(file(slug, "proposed"), file(slug, "approved"));
            next = { ...skill, status: "approved", approvedSha: sha256(proposed), pending: false, updatedAt: at };
          }
        } else if (action === "reject") {
          await rm(file(slug, "proposed"), { force: true });
          next = { ...skill, pending: false, status: skill.approvedSha ? skill.status : "rejected", updatedAt: at };
        } else {
          next = { ...skill, status: "rejected", approvedSha: null, updatedAt: at };
        }
        await save(skills.map((entry) => (entry.slug === slug ? next : entry)));
      });
    },

    /** What agents may use: approved, unchanged since approval. */
    async active(): Promise<Array<{ slug: string; name: string; description: string; body: string }>> {
      const out = [];
      for (const skill of await load()) {
        if (!(await isActive(skill))) continue;
        const text = await readText(file(skill.slug, "approved"));
        if (text !== null) out.push({ slug: skill.slug, name: skill.name, description: skill.description, body: skillBody(text) });
      }
      return out;
    },
  };
}
export type SkillLibrary = ReturnType<typeof createSkillLibrary>;

const learnInput = z.object({
  name: z.string().trim().min(3).max(80).describe("Short name, e.g. \"Triage Dependabot alerts\"."),
  description: z.string().trim().min(10).max(400).describe("One or two sentences: what it does and when to use it (agents pick skills by this)."),
  body: z.string().trim().min(20).max(SKILL_BODY_MAX).describe("Markdown: when to use it, the steps that worked, commands and paths, pitfalls and how to check the result. General, no secrets, no one-off details."),
});

/**
 * `board_learn`: write what this task taught you as a reusable skill. A
 * proposal only; the person reviews it on the board. `onProposed` tells them
 * (a to-do in My tasks).
 */
export function learnTool(library: SkillLibrary, onProposed?: (skill: { slug: string; name: string; created: boolean; agentId: string }) => Promise<void>): AgentToolDefinition {
  return {
    name: "board_learn",
    description: "When the person says /learn (or asks you to remember how to do this), write what you learned in this task as a reusable skill (a SKILL.md): when to use it, the steps that worked, pitfalls, how to check the result. It is a proposal: the person reviews it on the board before any agent gets it. Same name = a revision of that skill.",
    input: learnInput,
    async execute(input: unknown, context: AgentToolContext) {
      try {
        const args = learnInput.parse(input ?? {});
        const result = await library.propose({ ...args, source: { agentId: context.agent.id, title: null } });
        await onProposed?.({ slug: result.slug, name: args.name, created: result.created, agentId: context.agent.id }).catch(() => undefined);
        return { text: `Proposed skill "${result.slug}" (${result.created ? "new" : "revision"}). It waits for the person's review on the board (Specialists › Skills); tell them in one line.` };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

const skillInput = z.object({ name: z.string().trim().min(1).max(80).describe("The skill's name or slug from the list.") });

/**
 * `board_skill`: the approved skills, listed in the description (built at
 * session open), read on demand. Returns null when there are none and the
 * agent has no use for the tool.
 */
export function skillTool(skills: ReadonlyArray<{ slug: string; name: string; description: string; body: string }>): AgentToolDefinition | null {
  if (!skills.length) return null;
  const list = skills.slice(0, 40).map((skill) => `- ${skill.slug}: ${skill.description}`).join("\n");
  return {
    name: "board_skill",
    description: `Skills the person approved for their agents. Before a task one of these covers, read it with this tool and follow it.\n${list}`,
    input: skillInput,
    async execute(input: unknown) {
      const args = skillInput.parse(input ?? {});
      const wanted = slugify(args.name) || args.name;
      const skill = skills.find((entry) => entry.slug === wanted || entry.name.toLowerCase() === args.name.toLowerCase());
      if (!skill) return { isError: true, text: `No approved skill "${args.name}". Known: ${skills.map((entry) => entry.slug).join(", ")}` };
      return { text: `# ${skill.name}\n\n${skill.body}` };
    },
  };
}
