import nextEnv from '@next/env';
import { errorText, selectLocale } from '../src/i18n/dictionaries';
import { publicError } from '../src/server/errors';
import { closeDatabase } from '../src/server/database';
export async function command(operation: () => Promise<void>) {
  nextEnv.loadEnvConfig(process.cwd());
  try {
    await operation();
  } catch (error) {
    console.error(
      errorText(
        publicError(error).code,
        selectLocale(process.env.STARTER_LOCALE)
      )
    );
    process.exitCode = 1;
  } finally {
    await closeDatabase().catch(() => undefined);
  }
}
