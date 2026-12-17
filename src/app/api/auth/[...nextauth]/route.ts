import NextAuth from 'next-auth';
import { authOptions } from '@/server/auth-options';
import { requireSameOrigin } from '@/server/config';
import { api } from '@/server/http';
import type { NextRequest } from 'next/server';
export const runtime = 'nodejs';
type Context = { params: Promise<{ nextauth: string[] }> };
export async function GET(request: NextRequest, context: Context) {
  return api(async () => NextAuth(authOptions())(request, context));
}
export async function POST(request: NextRequest, context: Context) {
  return api(async () => {
    requireSameOrigin(request);
    return NextAuth(authOptions())(request, context);
  });
}
