import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

// Next.js and the app's setup commands run from the application directory.
type Manifest = {
  applicationId: string;
  name: string;
  defaultLocale: string;
  accounts?: { signup?: 'admin-only' | 'open' };
  integrations?: {
    telegram?: {
      version: 1;
      access: 'members' | 'public';
      registration?: 'allow-signup' | 'existing-only';
    };
  };
};

// Next can load individual route bundles after the application has already
// started. All account and bot entry points use the selected deployment policy.
const server = process as typeof process & {
  naytronDeployedManifest?: Manifest;
};
const manifest: Manifest =
  server.naytronDeployedManifest ??
  parseYaml(readFileSync(join(process.cwd(), 'app.manifest.yaml'), 'utf8'));
if (manifest.integrations?.telegram) server.naytronDeployedManifest = manifest;
export default manifest;
