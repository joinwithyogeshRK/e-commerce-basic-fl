/**
 * Side-effect-only env loader for scripts.
 *
 * Must be the FIRST import in any CLI entry point. ES module imports are
 * evaluated before the importing module's body runs, so calling dotenv inside
 * `main()` is too late — `core/config/env.ts` has already validated an empty
 * `process.env` by then. Importing this module first fixes the ordering.
 *
 * Next.js loads .env.local itself, so this is only needed outside Next.
 */
import { config } from 'dotenv';

config({ path: '.env.local' });
config({ path: '.env' });
