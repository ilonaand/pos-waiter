import { api, readBody } from '@/server/http';
import { requireSameOrigin } from '@/server/config';
import { requireCurrentUser } from '@/server/identity';
import { AppError } from '@/server/errors';
import {
  ZCompileUtilityCssBody,
  compileUtilityCssFromRequestBody,
} from '@gdmn/data-ui/server/compileUtilityCssHandler';
export const runtime = 'nodejs';
export async function POST(request: Request) {
  return api(async () => {
    requireSameOrigin(request);
    await requireCurrentUser();
    const parsed = ZCompileUtilityCssBody.safeParse(
      await readBody(request, 65536)
    );
    if (!parsed.success) throw new AppError('invalid_input', 400);
    return compileUtilityCssFromRequestBody(parsed.data.classNames);
  });
}
