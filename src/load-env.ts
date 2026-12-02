import { existsSync } from 'node:fs';

// Local development reads .env; production gets real environment variables (no .env file).
if (existsSync('.env')) process.loadEnvFile('.env');
