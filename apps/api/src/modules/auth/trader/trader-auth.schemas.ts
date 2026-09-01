import { z } from "zod";

const email = z.string().trim().email().max(320);
const password = z.string().min(12).max(256);

export const registerSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email,
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/),
    password,
    passwordConfirmation: z.string(),
    acceptTerms: z.literal(true),
    acceptPrivacy: z.literal(true),
    acceptRiskDisclosure: z.literal(true),
    acceptMarketing: z.boolean(),
  })
  .strict()
  .refine((value) => value.password === value.passwordConfirmation, {
    path: ["passwordConfirmation"],
    message: "Passwords do not match",
  });

export const tokenSchema = z.object({ token: z.string().min(32).max(512) }).strict();
export const emailSchema = z.object({ email }).strict();
export const loginSchema = z
  .object({ email, password: z.string().min(1).max(256), deviceId: z.string().max(200).optional() })
  .strict();
export const resetPasswordSchema = z
  .object({ token: z.string().min(32).max(512), password, passwordConfirmation: z.string() })
  .strict()
  .refine((value) => value.password === value.passwordConfirmation, {
    path: ["passwordConfirmation"],
    message: "Passwords do not match",
  });

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
