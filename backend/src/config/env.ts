import 'dotenv/config';
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().min(1).max(65535),
  DATABASE_URL: z.string().min(1),
  CORS_ORIGIN: z.string().min(1),
  YELLOW_DURATION_MS: z.coerce.number().int().min(100),
  ALL_RED_DURATION_MS: z.coerce.number().int().min(100),
  MANUAL_OVERRIDE_DURATION_MS: z.coerce.number().int().min(1000),
  CONTROLLER_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(100),
  TIMER_TICK_INTERVAL_MS: z.coerce.number().int().min(20),
  CONTROLLER_AUTO_ACK: booleanString,
  CONTROLLER_AUTO_ACK_DELAY_MS: z.coerce.number().int().min(0),
});

export type AppEnv = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration: ${issues}`);
}

export const env: AppEnv = parsed.data;
