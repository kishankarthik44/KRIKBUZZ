import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(2500),
  DEMO_MATCH_ID: z.string().trim().min(1).default('demo'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default('krikbuzz-live-local-dev-jwt-secret-change-in-production'),
  JWT_EXPIRES_IN: z.string().trim().min(1).default('7d'),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(25),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(86_400_000).default(900_000),
  // Phase 3 AI Provider configuration
  AI_PROVIDER: z.enum(['auto', 'gemini', 'groq']).default('auto'),
  AI_MODEL: z.string().trim().optional(),
  GEMINI_API_KEY: z.string().trim().optional(),
  GROQ_API_KEY: z.string().trim().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(12000),
  AI_MODERATION_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(10000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
  AI_COMMENTARY_QUEUE_MAX: z.coerce.number().int().min(5).max(500).default(50),
  AI_COMMENTARY_BATCH_SIZE: z.coerce.number().int().min(1).max(10).default(3),
  AI_COMMENTARY_BATCH_WINDOW_MS: z.coerce.number().int().min(0).max(15_000).default(5200),
  AI_COMMENTARY_CACHE_ENABLED: z
    .preprocess((val) => {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') return val.toLowerCase() !== 'false';
      return true;
    }, z.boolean())
    .default(true),
  ASK_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(15),
  ASK_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  if (
    parsed.data.NODE_ENV === 'production' &&
    parsed.data.JWT_SECRET === 'krikbuzz-live-local-dev-jwt-secret-change-in-production'
  ) {
    throw new Error('JWT_SECRET must be explicitly set to a strong secret in production');
  }
  return parsed.data;
}
