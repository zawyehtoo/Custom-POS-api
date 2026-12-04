import { z } from 'zod';

const schema = z.object({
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
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.parse(process.env);
