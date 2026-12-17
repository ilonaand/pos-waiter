import { applicationReadiness } from '../../../../server/readiness';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  const { status, body } = await applicationReadiness();
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}
