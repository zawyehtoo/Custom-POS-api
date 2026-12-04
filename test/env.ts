// Runs before every test file (and global setup), before src/config.ts is imported.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://retailpos:retailpos@localhost:5433/retailpos_test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.COOKIE_SECURE = 'false';
process.env.THROTTLE_LIMIT = '100000';
// Presigning is local, so dummy credentials are enough.
process.env.S3_BUCKET = 'test-bucket';
process.env.S3_PUBLIC_URL = 'https://images.example.test';
process.env.AWS_REGION = 'ap-southeast-1';
process.env.AWS_ACCESS_KEY_ID = 'test';
process.env.AWS_SECRET_ACCESS_KEY = 'test';
