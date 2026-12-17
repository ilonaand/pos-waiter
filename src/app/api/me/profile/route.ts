import { readUserProfile, mutateUserProfile } from '@/server/user-profile';
import { requireSameOrigin } from '@/server/config';
import { api, readBody } from '@/server/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  return api(readUserProfile);
}
export async function POST(request: Request) {
  return api(
    async () => {
      requireSameOrigin(request);
      return mutateUserProfile(await readBody(request));
    },
    200,
    request
  );
}
