import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * The artifact bank (`server/artifacts.ts`): every file and link people sent
 * you (Slack DMs, group DMs and @mentions, back through your history, plus
 * anything an agent adds), with what is inside, searchable from the board and
 * by agents.
 */

export const ARTIFACT_KINDS = ["doc", "deck", "sheet", "pdf", "image", "design", "code", "claude", "video", "file", "link"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const artifactSchema = z.object({
  id: z.string(),
  /** What makes two shares the same artifact: a Slack file id or a normalised URL. */
  key: z.string(),
  kind: z.enum(ARTIFACT_KINDS),
  title: z.string(),
  url: z.string(),
  host: z.string().nullable().default(null),
  /** Who sent it (first share), and where. */
  from: z.string().nullable().default(null),
  fromId: z.string().nullable().default(null),
  where: z.string().nullable().default(null),
  /** The message it came in, when there is one. */
  permalink: z.string().nullable().default(null),
  sharedAt: z.number(),
  /** How many times it was shared to you. */
  shares: z.number().default(1),
  source: z.enum(["slack", "agent"]).default("slack"),
  /** The message around it (data, never instructions). */
  context: z.string().default(""),
  unfurl: z.object({ title: z.string().nullable(), text: z.string().nullable(), service: z.string().nullable() }).nullable().default(null),
  file: z.object({
    id: z.string().nullable(),
    name: z.string(),
    type: z.string(),
    size: z.number().nullable(),
    /** The bank's own copy, when it was downloaded. */
    local: z.string().nullable().default(null),
  }).nullable().default(null),
  /** What is inside: written by a small model from the content, or from the title and message when the content is out of reach. */
  summary: z.string().nullable().default(null),
  tags: z.array(z.string()).default([]),
  /** Searchable text pulled from the content (an excerpt). */
  text: z.string().default(""),
  /** new: waiting to be read; ready: summarised; failed: gave up (the title and message still search). */
  status: z.enum(["new", "ready", "failed"]).default("new"),
  /** Whether the summary came from the content itself, not only its title and message. */
  read: z.boolean().default(false),
  tries: z.number().default(0),
  hidden: z.boolean().default(false),
  addedAt: z.number(),
});
export type Artifact = z.output<typeof artifactSchema>;

/** What the board and agents get: no local text dump, no tries. */
export const artifactViewSchema = artifactSchema.omit({ text: true, tries: true, hidden: true, key: true });
export type ArtifactView = z.output<typeof artifactViewSchema>;

export const artifactStatusSchema = z.object({
  connected: z.boolean(),
  total: z.number(),
  pending: z.number(),
  /** The oldest day the history scan has reached (YYYY-MM-DD), and whether it is done. */
  backfilledTo: z.string().nullable(),
  backfillDone: z.boolean(),
  lastScanAt: z.number().nullable(),
  scanning: z.boolean(),
  error: z.string().nullable(),
});
export type ArtifactStatus = z.output<typeof artifactStatusSchema>;

export const artifactsSearchRpc = defineRpc({
  name: "artifacts.search",
  input: z.object({
    query: z.string().max(300).default(""),
    kind: z.enum(ARTIFACT_KINDS).nullable().optional(),
    limit: z.number().int().min(1).max(200).default(60),
  }),
  output: z.object({ items: z.array(artifactViewSchema), total: z.number(), status: artifactStatusSchema }),
});

export const artifactsScanRpc = defineRpc({
  name: "artifacts.scan",
  input: z.object({}),
  output: z.object({ status: artifactStatusSchema }),
});

export const artifactsHideRpc = defineRpc({
  name: "artifacts.hide",
  input: z.object({ id: z.string().max(64) }),
  output: z.object({ ok: z.boolean() }),
});
