import { z } from 'zod';
import { AppError } from './errors';
export const credentialsSchema = z
  .object({
    email: z.string().trim().toLowerCase().max(254).email(),
    password: z
      .string()
      .refine(
        (value) =>
          [...value].length >= 12 && Buffer.byteLength(value, 'utf8') <= 72
      ),
  })
  .strict();
export const loginCredentialsSchema = credentialsSchema.extend({
  password: z.string().min(1),
});
export const privateSettingSchema = z
  .object({
    homeMessage: z.string().max(160),
    locale: z.enum(['en', 'ru']),
  })
  .strict();
export const appSettingSchema = z
  .object({ displayName: z.string().trim().min(1).max(120) })
  .strict();
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError('invalid_input', 400);
  return result.data;
}
