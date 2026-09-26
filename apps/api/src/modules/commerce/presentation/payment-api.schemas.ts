import { z } from "zod";

export const initiateChallengePaymentSchema = z.object({}).strict();

export type InitiateChallengePaymentRequest = z.infer<typeof initiateChallengePaymentSchema>;
