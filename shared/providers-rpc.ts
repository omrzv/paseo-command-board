import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const option = z.object({ id: z.string(), label: z.string(), isDefault: z.boolean().optional() });

/** The providers and their models as the daemon sees them, read on the plugin's server (the app's own copy can come back empty). */
export const boardProvidersRpc = defineRpc({
  name: "board.providers",
  input: z.object({}),
  output: z.object({
    entries: z.array(z.object({
      provider: z.string(),
      label: z.string().optional(),
      enabled: z.boolean().optional(),
      status: z.string(),
      models: z.array(z.object({
        id: z.string(),
        label: z.string(),
        isDefault: z.boolean().optional(),
        isSelectable: z.boolean().optional(),
        thinkingOptions: z.array(option).optional(),
        defaultThinkingOptionId: z.string().nullable().optional(),
      })).optional(),
      modes: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
      defaultModeId: z.string().nullable().optional(),
    })),
  }),
});
