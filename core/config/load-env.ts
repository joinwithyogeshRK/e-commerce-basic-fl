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

// dotenv never overwrites an already-set variable, so the first file to
// define a key wins. `.env.test` must therefore load first under test, or
// `.env.local` would silently point a test run at the development database.
if (process.env.APP_ENV === 'test' || process.env.NODE_ENV === 'test') {
  config({ path: '.env.test' });
}
config({ path: '.env.local' });
config({ path: '.env' });
