import { readAppSetting, writeAppSetting } from '@/server/settings';
import { requireSameOrigin } from '@/server/config';
import { api, readBody } from '@/server/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  return api(readAppSetting);
}
export async function PATCH(request: Request) {
  return api(async () => {
    requireSameOrigin(request);
    return writeAppSetting(await readBody(request));
  });
}
