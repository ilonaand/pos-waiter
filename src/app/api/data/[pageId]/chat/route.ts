import {api, readBody} from '@/server/http';
import {requireSameOrigin} from '@/server/config';
import {dataChatRequest, dataChatStatus} from '@/server/data-chat';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = {params: Promise<{pageId: string}>};
export async function GET(request: Request, context: Context) {return api(async () => dataChatStatus((await context.params).pageId), 200, request);}
export async function POST(request: Request, context: Context) {return api(async () => {requireSameOrigin(request); return dataChatRequest((await context.params).pageId, await readBody(request, 128 * 1024), request);}, 200, request);}
