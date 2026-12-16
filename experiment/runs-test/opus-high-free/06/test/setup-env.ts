import { loadEnv } from '../src/config';

// DATABASE_URL comes from the environment; a local .env file is only a fallback.
loadEnv();
process.env.JWT_SECRET ??= 'test-secret';
