import { api, readBody } from '@/server/http';
import { requireSameOrigin } from '@/server/config';
import { readNavigation, saveNavigationPreferences } from '@/server/navigation';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  return api(() =>
    readNavigation(new URL(request.url).searchParams.get('locale') ?? undefined)
  );
}
export async function POST(request: Request) {
  return api(async () => {
    requireSameOrigin(request);
    return saveNavigationPreferences(await readBody(request, 32768));
  });
}
