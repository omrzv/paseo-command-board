import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * This fork: agents another agent started (`server/spawned.ts`). The board
 * hides them from its lanes unless the person shows them.
 */
export const spawnedEntrySchema = z.object({
  /** The agent that started it, when the server could tell. */
  parentId: z.string().nullable(),
  at: z.number(),
});
export type SpawnedEntry = z.output<typeof spawnedEntrySchema>;

export const spawnedListRpc = defineRpc({
  name: "spawned.list",
  input: z.object({}),
  output: z.object({ spawned: z.record(z.string(), spawnedEntrySchema) }),
});
