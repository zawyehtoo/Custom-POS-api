import { configSchema } from '../src/config';

describe('config', () => {
  const env = (NODE_ENV: string, JWT_SECRET: string) =>
    configSchema.safeParse({ NODE_ENV, JWT_SECRET, DATABASE_URL: 'postgresql://x', AWS_REGION: 'ap-southeast-1', EMAIL_FROM: 'a@b.test' }).success;

  it('rejects placeholder or short JWT secrets in production only', () => {
    expect(env('production', 'generate-with-openssl-rand-base64-48')).toBe(false);
    expect(env('production', 'change-me-to-a-long-random-string-at-least-32-chars')).toBe(false);
    expect(env('production', 'x'.repeat(42))).toBe(false);
    expect(env('production', 'x'.repeat(43))).toBe(true);
    expect(env('development', 'change-me-to-a-long-random-string-at-least-32-chars')).toBe(true);
  });

  it('requires an email provider in production', () => {
    const base = { NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(43), DATABASE_URL: 'postgresql://x' };
    expect(configSchema.safeParse(base).success).toBe(false);
    expect(configSchema.safeParse({ ...base, AWS_REGION: 'ap-southeast-1' }).success).toBe(false);
    expect(configSchema.safeParse({ ...base, AWS_REGION: 'ap-southeast-1', EMAIL_FROM: 'a@b.test' }).success).toBe(true);
  });
});
