import { z } from 'zod';

/** Example values from .env.example and deploy/api.env.example: never valid in production. */
const PLACEHOLDER_SECRETS = ['change-me-to-a-long-random-string-at-least-32-chars', 'generate-with-openssl-rand-base64-48'];

export const configSchema = z
  .object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4101),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  APP_URL: z.url().default('http://localhost:4100'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** Requests per minute per IP on login, signup and password reset. */
  THROTTLE_LIMIT: z.coerce.number().int().positive().default(10),
  AWS_REGION: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  /** Product images (P4). Without S3_BUCKET, image uploads are turned off. */
  S3_BUCKET: z.string().optional(),
  /** Public base URL of the bucket, e.g. https://bucket.s3.ap-southeast-1.amazonaws.com */
  S3_PUBLIC_URL: z.url().optional(),
  /** Only for S3-compatible storage other than AWS. */
  S3_ENDPOINT: z.url().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    const secret = env.JWT_SECRET;
    // 43 chars = base64 of 32 random bytes.
    if (secret.length < 43 || secret.includes('generate-with') || PLACEHOLDER_SECRETS.includes(secret)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'In production JWT_SECRET must be random, at least 43 characters (openssl rand -base64 48)',
      });
    }
    // Without them the mailer logs emails, reset links included.
    for (const key of ['AWS_REGION', 'EMAIL_FROM'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required in production (password reset emails)` });
    }
  });

export type Config = z.infer<typeof configSchema>;

export const config: Config = configSchema.parse(process.env);
