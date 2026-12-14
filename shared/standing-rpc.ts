import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Standing work: skills agents learn (`server/skills.ts`), standing
 * specialist agents (`server/specialists.ts`) and routines that wake them on a
 * timer or an incoming webhook (`server/routines.ts`).
 *
 * Safety: agents can only *propose* skills; a skill reaches later agents only
 * after the person approves it on the board, and only while its file still
 * has the content they approved. Specialists' definitions, permissions and
 * routines change only through these RPCs (the board) or the `board` CLI,
 * never through an agent tool.
 */

/** The label every specialist's agent carries; its value is the specialist's slug. */
export const SPECIALIST_LABEL = "board.specialist";
export const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const slugSchema = z.string().regex(SLUG, "lowercase letters, digits and dashes");

// ── Skills ──────────────────────────────────────────────────────────────────

export const SKILL_BODY_MAX = 20_000;

export const skillSchema = z.object({
  slug: slugSchema,
  name: z.string(),
  description: z.string(),
  /** proposed: waiting for the person; approved: attached to agents; rejected: kept for the record. */
  status: z.enum(["proposed", "approved", "rejected"]),
  /** SHA-256 of the approved SKILL.md; the skill is attached only while the file still matches. */
  approvedSha: z.string().nullable().default(null),
  /** A proposal waiting for review (a new skill, or a change to an approved one). */
  pending: z.boolean().default(false),
  source: z.object({ agentId: z.string(), title: z.string().nullable() }).nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Skill = z.output<typeof skillSchema>;

export const skillViewSchema = skillSchema.extend({
  /** Approved and unchanged since: what agents get. */
  active: z.boolean(),
  /** The text to review: the proposal when there is one, else the approved file. */
  body: z.string(),
});
export type SkillView = z.output<typeof skillViewSchema>;

export const skillsListRpc = defineRpc({
  name: "standing.skills.list",
  input: z.object({}),
  output: z.object({ skills: z.array(skillViewSchema) }),
});

export const skillsReviewRpc = defineRpc({
  name: "standing.skills.review",
  input: z.object({ slug: slugSchema, action: z.enum(["approve", "reject", "retire"]) }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

// ── Routines ────────────────────────────────────────────────────────────────

export const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("every"), minutes: z.number().int().min(5).max(7 * 24 * 60) }),
  z.object({ kind: z.literal("cron"), expression: z.string().trim().min(9).max(100) }),
  z.object({ kind: z.literal("webhook"), debounceSeconds: z.number().int().min(0).max(3600).default(30) }),
]);
export type Trigger = z.output<typeof triggerSchema>;

/** What a routine wakes: one of the person's specialists, or an existing Paseo schedule (run once). */
export const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("specialist"), slug: slugSchema }),
  z.object({ kind: z.literal("paseo-schedule"), scheduleId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
]);
export type Target = z.output<typeof targetSchema>;

export const routineRunSchema = z.object({
  at: z.string(),
  by: z.enum(["timer", "webhook", "manual"]),
  ok: z.boolean(),
  note: z.string(),
});

export const routineSchema = z.object({
  id: slugSchema,
  name: z.string().trim().min(1).max(120),
  trigger: triggerSchema,
  target: targetSchema,
  /** What the specialist is told (ignored for a Paseo schedule, which has its own prompt). */
  prompt: z.string().max(8_000).default(""),
  enabled: z.boolean().default(true),
  /** Webhooks only: 48 hex characters, part of the URL. */
  secret: z.string().nullable().default(null),
  lastRunAt: z.string().nullable().default(null),
  runs: z.array(routineRunSchema).default([]),
});
export type Routine = z.output<typeof routineSchema>;
export type RoutineInput = z.input<typeof routineSchema>;

export const routineViewSchema = routineSchema.omit({ secret: true }).extend({ webhookUrl: z.string().nullable() });
export type RoutineView = z.output<typeof routineViewSchema>;

export const routinesListRpc = defineRpc({
  name: "standing.routines.list",
  input: z.object({}),
  output: z.object({ routines: z.array(routineViewSchema), listening: z.string().nullable(), error: z.string().nullable() }),
});

export const routinesSetEnabledRpc = defineRpc({
  name: "standing.routines.enable",
  input: z.object({ id: slugSchema, enabled: z.boolean() }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

export const routinesRunNowRpc = defineRpc({
  name: "standing.routines.run",
  input: z.object({ id: slugSchema }),
  output: z.object({ ok: z.boolean(), note: z.string() }),
});

// ── Specialists ─────────────────────────────────────────────────────────────

export const specialistSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(1).max(80),
  /** One line: what it is for. The Assistant reads it to pick who gets a job. */
  description: z.string().trim().max(400).default(""),
  /** Its standing instructions (its role, how to work, what to report). */
  instructions: z.string().max(24_000).default(""),
  provider: z.string().default("claude"),
  /** "claude/<model>" or a bare model id; null: the provider's default. */
  model: z.string().nullable().default(null),
  /** Approved skills it always gets (by slug), on top of the board-wide ones. */
  skills: z.array(slugSchema).default([]),
  /** Extra tools it may use without asking (Claude `allowedTools` entries). Edited by the person only. */
  allowedTools: z.array(z.string().max(200)).max(50).default([]),
  paused: z.boolean().default(false),
  agentId: z.string().nullable().default(null),
  workspaceId: z.string().nullable().default(null),
  createdAt: z.string().nullable().default(null),
});
export type Specialist = z.output<typeof specialistSchema>;
export type SpecialistInput = z.input<typeof specialistSchema>;

export const specialistsListRpc = defineRpc({
  name: "standing.specialists.list",
  input: z.object({}),
  output: z.object({ specialists: z.array(specialistSchema) }),
});

export const specialistsOpenRpc = defineRpc({
  name: "standing.specialists.open",
  input: z.object({ slug: slugSchema }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), error: z.string().nullable() }),
});

export const specialistsPauseRpc = defineRpc({
  name: "standing.specialists.pause",
  input: z.object({ slug: slugSchema, paused: z.boolean() }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});
