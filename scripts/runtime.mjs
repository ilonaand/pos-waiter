import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, unlink, lstat, } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
export const minimalRuntime = {
    database: 'none',
    authentication: 'none',
};
/** Missing metadata belongs only to applications created before runtime profiles. */
export const legacyRuntime = {
    database: 'mongodb',
    authentication: 'local-accounts',
};
export function applicationRuntime(value, fallback = minimalRuntime) {
    if (value === undefined)
        return { ...fallback };
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid application runtime.');
    const input = value;
    if (Object.keys(input).some((key) => !['database', 'authentication'].includes(key)) ||
        (input.database !== 'none' && input.database !== 'mongodb') ||
        (input.authentication !== 'none' &&
            input.authentication !== 'local-accounts') ||
        (input.database === 'none' && input.authentication !== 'none'))
        throw new Error('Local accounts require MongoDB. Choose a supported database and sign-in combination.');
    return {
        database: input.database,
        authentication: input.authentication,
    };
}
export function runtimeProfile(value) {
    const runtime = applicationRuntime(value);
    return runtime.authentication === 'local-accounts'
        ? 'mongo-auth'
        : runtime.database === 'mongodb'
            ? 'mongo-public'
            : 'no-services';
}
export const zipVersion = '3.10.2';
const defaultExport = 'export default config;';
const bothFormsExport = 'export default { ...config, skipTrailingSlashRedirect: true };';
/** Only the standalone config's explicit, single default export is transformed. */
export function routingMode(source) {
    const lines = source.split(/\r?\n/u);
    const exports = lines.filter((line) => /^\s*export\s+default\b/u.test(line));
    if (exports.length !== 1 ||
        lines.filter((line) => line.trim()).at(-1) !== exports[0] ||
        !/^const config: NextConfig = \{/mu.test(source))
        return 'custom';
    if (exports[0] === bothFormsExport &&
        !source.replace(bothFormsExport, '').includes('skipTrailingSlashRedirect'))
        return 'both';
    if (exports[0] === defaultExport &&
        !source.includes('skipTrailingSlashRedirect'))
        return 'default';
    return 'custom';
}
export function withTrailingSlashRouting(source, acceptBoth) {
    const mode = routingMode(source);
    if (mode === 'custom')
        throw new RuntimePreparationConflict(['next.config.ts']);
    if ((mode === 'both') === acceptBoth)
        return source;
    return source.replace(acceptBoth
        ? /^export default config;$/m
        : /^export default \{ \.\.\.config, skipTrailingSlashRedirect: true \};$/m, acceptBoth ? bothFormsExport : defaultExport);
}
/** Manifest capabilities must describe the libraries in the composed profile. */
export function installedRuntimeLibraries(libraries, packageJson) {
    return libraries.filter((item) => packageJson.dependencies?.[item.name] === `file:${item.archive}`);
}
// Previous pristine account starter sources. Preserve edits when upgrading older apps.
export const priorTelegramAccountSources = {
    'src/app/_components/AuthForm.tsx': '0eff232e17bee4d502326aac103f5b7155c9d00cf1a1f0e5649215af833c06a1',
    'src/app/login/page.tsx': 'c2287ae872491b1738e505086e47e342594ac05637c018afbda193515a37aa90',
    'src/app/signup/page.tsx': '18d3ff38348ec39aecc223bcb7328fa6e4ffdacbbac9da125195b930a63bbb93',
    'src/app/api/signup/route.ts': '6850c7bf49cab653ff3a7edf667dd25a1028d9cd9897388704ba11ee59db097a',
    'src/server/accounts.ts': '4d5af143b351137504b550f7be62e25169e8f55726f497ece88a874ca4a10e8f',
    'src/server/identity.ts': '8d120c7d35a12f9ab09af10996f968526d7bac1a3d3c10a037274a35a734a2df',
    'src/server/manifest.ts': '466c35ca1f655bcd4277a4a3273380fa106b6a559156cf32a762cba2af5aa080',
    'src/server/data-access.ts': '8518c8c05d4fb68594229c50780d0904f412b49d3807493baa2790c22d9d7ab6',
};
/** Compose live and web-only launchers without replacing an author's existing script. */
export function installTelegramPackage(pkg, archive) {
    const dependency = 'file:vendor/' + archive, live = 'node scripts/telegram-start.mjs';
    if ((pkg.dependencies['@gdmn/telegram'] &&
        pkg.dependencies['@gdmn/telegram'] !== dependency &&
        pkg.dependencies['@gdmn/telegram'] !== 'file:vendor/gdmn-telegram-0.1.2.tgz' &&
        pkg.dependencies['@gdmn/telegram'] !== 'file:vendor/gdmn-telegram-0.1.1.tgz' &&
        pkg.dependencies['@gdmn/telegram'] !== 'file:vendor/gdmn-telegram-0.1.0.tgz') ||
        (pkg.scripts['telegram:start'] && pkg.scripts['telegram:start'] !== live))
        throw new RuntimePreparationConflict(['package.json']);
    for (const name of ['dev', 'check', 'build', 'start']) {
        const web = 'web:' + name, wrapper = 'node scripts/telegram-web.mjs ' + name;
        if (!pkg.scripts[name])
            continue;
        if (pkg.scripts[web] && pkg.scripts[name] !== wrapper)
            throw new RuntimePreparationConflict(['package.json']);
        if (pkg.scripts[name] === wrapper && !pkg.scripts[web])
            throw new RuntimePreparationConflict(['package.json']);
        pkg.scripts[web] ??= pkg.scripts[name];
        pkg.scripts[name] = wrapper;
    }
    pkg.dependencies['@gdmn/telegram'] = dependency;
    pkg.scripts['telegram:start'] = live;
}
export async function readApplicationRuntime(directory) {
    return applicationRuntime(parse(await readFile(join(directory, 'app.manifest.yaml'), 'utf8')).runtime, legacyRuntime);
}
export class RuntimePreparationConflict extends Error {
    paths;
    constructor(paths) {
        super(`Runtime preparation would replace edited files: ${paths.slice(0, 20).join(', ')}. Preserve these edits before changing services.`);
        this.paths = paths;
        this.name = 'RuntimePreparationConflict';
    }
}
const digest = (value) => createHash('sha256').update(value).digest('hex');
function sameLegacyText(left, right) {
    if (digest(left) === digest(right))
        return true;
    if (left.includes(0) || right.includes(0))
        return false;
    try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        return (decoder.decode(left).replace(/\r\n/gu, '\n') ===
            decoder.decode(right).replace(/\r\n/gu, '\n'));
    }
    catch {
        return false;
    }
}
async function files(root, prefix = '') {
    const result = new Map();
    for (const entry of await readdir(join(root, prefix), {
        withFileTypes: true,
    })) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink())
            throw new Error('Runtime templates must not contain symbolic links.');
        if (entry.isDirectory())
            for (const [name, data] of await files(root, path))
                result.set(name, data);
        else if (entry.isFile())
            result.set(path, await readFile(join(root, path)));
    }
    return result;
}
/** Prepare starter-owned files before generation. Preflight every conflict before changing files.
 * Project pages and domain definitions remain owned by the author. No database is contacted.
 */
export async function prepareApplicationRuntime(input) {
    const manifestPath = join(input.directory, 'app.manifest.yaml');
    const manifestBytes = await readFile(manifestPath);
    const manifest = parse(manifestBytes.toString('utf8'));
    const runtime = applicationRuntime(input.runtime);
    const current = applicationRuntime(manifest.runtime, legacyRuntime);
    if (runtimeProfile(runtime) === runtimeProfile(current)) {
        if (manifest.runtime === undefined) {
            manifest.runtime = runtime;
            const text = stringify(manifest);
            await writeFile(manifestPath, text);
            input.onSourceWrite?.(manifestPath, text, digest(manifestBytes));
        }
        return;
    }
    const before = await files(join(input.bundleDirectory, 'profiles', runtimeProfile(current)));
    const after = await files(join(input.bundleDirectory, 'profiles', runtimeProfile(runtime)));
    if (manifest.integrations?.telegram) {
        if ((manifest.integrations.telegram.access === 'members' ||
            manifest.accounts?.signup === 'admin-only') &&
            runtime.authentication !== 'local-accounts')
            throw new Error('The current account policy requires local accounts.');
        const integration = join(input.bundleDirectory, 'integrations', 'telegram');
        for (const [profile, contents] of [
            [current, before],
            [runtime, after],
        ]) {
            for (const path of ['package.json', 'pnpm-lock.yaml']) {
                contents.set(path, await readFile(join(integration, 'profiles', runtimeProfile(profile), path)));
            }
            const adapter = profile.authentication === 'local-accounts' ? 'members' : 'public';
            for (const [path, bytes] of await files(join(integration, adapter)))
                contents.set(path, bytes);
        }
    }
    // The installed direct dependency is the project's selection, including after export.
    const actualPackagePath = join(input.directory, 'package.json');
    if (!(await lstat(actualPackagePath)).isFile())
        throw new RuntimePreparationConflict(['package.json']);
    const actualPackage = JSON.parse(await readFile(actualPackagePath, 'utf8'));
    const hasZip = actualPackage.dependencies?.jszip === zipVersion;
    if (hasZip) {
        for (const [profile, contents] of [
            [current, before],
            [runtime, after],
        ]) {
            const pkg = JSON.parse(contents.get('package.json').toString());
            pkg.dependencies.jszip = zipVersion;
            contents.set('package.json', Buffer.from(JSON.stringify(pkg, null, 2) + '\n'));
            contents.set('pnpm-lock.yaml', await readFile(join(input.bundleDirectory, 'integrations/zip', runtimeProfile(profile), manifest.integrations?.telegram ? 'telegram.yaml' : 'base.yaml')));
        }
    }
    const changes = [];
    const conflicts = [];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
        if (path === 'scripts/environment.mjs' || path === 'scripts/runtime.mjs')
            continue;
        let existing;
        try {
            let checked = resolve(input.directory, path);
            while (relative(resolve(input.directory), checked)) {
                if ((await lstat(checked).catch((error) => {
                    if (error.code === 'ENOENT')
                        return undefined;
                    throw error;
                }))?.isSymbolicLink())
                    throw new Error('Runtime source contains a symbolic link.');
                checked = dirname(checked);
            }
            existing = await readFile(join(input.directory, path));
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        let old = manifest.runtime === undefined && input.legacyBaseline
            ? await input.legacyBaseline(path)
            : before.get(path), next = after.get(path);
        if (manifest.runtime === undefined && hasZip && path === 'pnpm-lock.yaml') {
            const prepared = before.get(path);
            if (prepared && existing && sameLegacyText(prepared, existing))
                old = prepared;
        }
        if (path === 'next.config.ts' &&
            existing &&
            routingMode(existing.toString()) === 'both') {
            if (old && routingMode(old.toString()) === 'default')
                old = Buffer.from(withTrailingSlashRouting(old.toString(), true));
            if (next)
                next = Buffer.from(withTrailingSlashRouting(next.toString(), true));
        }
        if (existing && next && sameLegacyText(existing, next))
            continue;
        if (path === 'package.json' && existing && old && next) {
            const actual = JSON.parse(existing.toString()), expected = JSON.parse(old.toString());
            expected.name = actual.name;
            expected.version = actual.version;
            if (manifest.runtime === undefined && hasZip)
                expected.dependencies.jszip = zipVersion;
            const replacement = JSON.parse(next.toString());
            replacement.name = actual.name;
            replacement.version = actual.version;
            if (isDeepStrictEqual(actual, replacement))
                continue;
            if (!isDeepStrictEqual(actual, expected)) {
                conflicts.push(path);
                continue;
            }
            changes.push({
                path,
                previous: existing,
                data: Buffer.from(JSON.stringify(replacement, null, 2) + '\n'),
            });
            continue;
        }
        if (existing &&
            (!old ||
                (!sameLegacyText(existing, old) &&
                    digest(Buffer.from(existing.toString('utf8').replace(/\r\n/gu, '\n'))) !== priorTelegramAccountSources[path]))) {
            // These are intentional application extension seams, not replaceable starter machinery.
            if ([
                'src/app/page.tsx',
                'src/app/layout.tsx',
                'src/app/globals.css',
                'src/server/owned-data-model.json',
                'src/server/application-access.ts',
            ].includes(path) &&
                next)
                continue;
            conflicts.push(path);
            continue;
        }
        changes.push({ path, data: next, previous: existing });
    }
    if (conflicts.length)
        throw new RuntimePreparationConflict(conflicts);
    for (const { path, data, previous } of changes) {
        const target = join(input.directory, path);
        if (data) {
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, data);
        }
        else
            await unlink(target).catch((error) => {
                if (error.code !== 'ENOENT')
                    throw error;
            });
        input.onSourceWrite?.(target, data ?? null, previous ? digest(previous) : null);
    }
    manifest.runtime = runtime;
    const bundle = JSON.parse(await readFile(join(input.bundleDirectory, 'bundle.manifest.json'), 'utf8'));
    manifest.libraries = installedRuntimeLibraries(bundle.libraries, JSON.parse(await readFile(join(input.directory, 'package.json'), 'utf8')));
    const text = stringify(manifest);
    await writeFile(manifestPath, text);
    input.onSourceWrite?.(manifestPath, text, digest(manifestBytes));
}
