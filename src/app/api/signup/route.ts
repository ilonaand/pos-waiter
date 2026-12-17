import { signup } from '@/server/accounts';
import { requireSameOrigin } from '@/server/config';
import { api, readBody } from '@/server/http';
export const runtime = 'nodejs';
export async function POST(request: Request) {
  return api(async () => {
    requireSameOrigin(request);
    return signup(
      await readBody(request),
      request.headers.get('x-app-signup-channel') === 'telegram'
    );
  }, 201);
}
