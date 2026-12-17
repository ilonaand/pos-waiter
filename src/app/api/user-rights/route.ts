import { api, readBody } from '@/server/http';
import { loadUserRights, saveUserRights } from '@/server/user-rights';
import { requireSameOrigin } from '@/server/config';
export const runtime = 'nodejs';
export function GET(request: Request) {
  return api(
    () =>
      loadUserRights(
        new URL(request.url).searchParams.get('locale') ?? undefined
      ),
    200,
    request
  );
}
export function PATCH(request: Request) {
  return api(
    async () => {
      requireSameOrigin(request);
      return saveUserRights(await readBody(request, 128 * 1024));
    },
    200,
    request
  );
}
