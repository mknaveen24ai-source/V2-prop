import { z } from "zod";

export const supportLoginSchema = z
  .object({
    email: z.string().trim().email().max(320),
    password: z.string().min(1).max(256),
    deviceId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export type SupportLoginInput = z.infer<typeof supportLoginSchema>;
