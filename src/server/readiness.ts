import manifest from './manifest';
import { applicationConfig } from './config';
import { requireReadyDatabase } from './database';
import { AppError, publicError } from './errors';

/** Read-only starter readiness also works when launched without Naytron. */
export async function applicationReadiness() {
  const identity = {
    applicationId: manifest.applicationId,
    ...(process.env.NAYTRON_LAUNCH_ID
      ? { launchId: process.env.NAYTRON_LAUNCH_ID }
      : {}),
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    applicationConfig();
    await Promise.race([
      requireReadyDatabase(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AppError('database_unavailable', 503)),
          1500
        );
      }),
    ]);
    return { status: 200, body: { ...identity, ready: true } };
  } catch (error) {
    return {
      status: 503,
      body: { ...identity, ready: false, error: publicError(error).code },
    };
  } finally {
    clearTimeout(timer);
  }
}
