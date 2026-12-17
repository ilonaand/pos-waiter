import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { applicationRuntime, legacyRuntime } from './runtime.mjs';
/** Shared by creation and the emitted application's env:init command. */
export async function initializeEnvironment(directory, options = {}) {
    const manifest = parseYaml(await readFile(join(/* turbopackIgnore: true */ directory, 'app.manifest.yaml'), 'utf8'));
    if (!/^[a-f0-9]{32}$/u.test(manifest.applicationId))
        throw new Error('Invalid application ID.');
    const runtime = applicationRuntime(manifest.runtime, legacyRuntime);
    const values = {
        APPLICATION_ORIGIN: `http://app-${manifest.applicationId}.localhost:3000`,
        ...(runtime.authentication === 'local-accounts'
            ? {
                NEXTAUTH_URL: `http://app-${manifest.applicationId}.localhost:3000`,
                NEXTAUTH_SECRET: randomBytes(32).toString('base64url'),
            }
            : {}),
        ...(runtime.database === 'mongodb'
            ? {
                MONGODB_DATABASE: options.databaseName ?? `app_${manifest.applicationId}`,
                MONGODB_URI: options.mongodbUri ?? '',
                DATA_CHAT_BASE_URL: '',
                DATA_CHAT_API_KEY: '',
                DATA_CHAT_MODEL: '',
                DATA_CHAT_MAX_TURN_USD: '0.1',
                DATA_CHAT_ALLOW_PUBLIC: 'false',
            }
            : {}),
    };
    if (runtime.database === 'mongodb' &&
        !/^[A-Za-z0-9_-]{1,63}$/u.test(values.MONGODB_DATABASE ?? ''))
        throw new Error('Invalid database name.');
    const content = '# Local application configuration.\n' +
        Object.entries(values)
            .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
            .join('\n') +
        '\n';
    try {
        await writeFile(join(/* turbopackIgnore: true */ directory, '.env.local'), content, {
            flag: 'wx',
            mode: 0o600,
        });
        return { created: true };
    }
    catch (error) {
        if (error.code === 'EEXIST')
            return { created: false };
        throw error;
    }
}
