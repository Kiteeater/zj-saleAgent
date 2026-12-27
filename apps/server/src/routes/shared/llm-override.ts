import { z } from "zod";

export const llmOverrideSchema = z
  .object({
    apiKey: z.string().optional(),
    baseURL: z.string().optional(),
    model: z.string().optional(),
  })
  .optional();
