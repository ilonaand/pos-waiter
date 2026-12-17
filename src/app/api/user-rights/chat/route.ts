import { api, readBody } from '@/server/http';
import { requireSameOrigin } from '@/server/config';
import { rightsChatRequest, rightsChatStatus } from '@/server/rights-chat';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET(request: Request) { return api(rightsChatStatus, 200, request); }
export function POST(request: Request) { return api(async () => { requireSameOrigin(request); return rightsChatRequest(await readBody(request, 128 * 1024), request); }, 200, request); }
