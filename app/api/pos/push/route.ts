export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { bad, requirePosUser, unauthorized } from '@/lib/pos/auth';
import { pushKitchen, vapidKeys } from '@/lib/pos/push';

/** GET — public key for subscribing this device to kitchen alerts. */
export async function GET(request: NextRequest) {
  if (!(await requirePosUser(request))) return unauthorized();
  const k = await vapidKeys(createAdminClient());
  if (!k) return bad('Alerts are not set up', 500);
  return NextResponse.json({ publicKey: k.pub });
}

/** POST { subscription } — register this device; POST { test: true } — send a test alert to all kitchen devices. */
export async function POST(request: NextRequest) {
  const actor = await requirePosUser(request);
  if (!actor) return unauthorized();
  const body = await request.json().catch(() => null);
  const supabase = createAdminClient();
  if (body?.test) {
    const n = await pushKitchen(supabase, { title: '🔔 Test alert — Café Tan 90°', body: 'This is how a new KOT will ring when the kitchen screen is closed.', tag: `test-${Date.now()}`, kind: 'test' });
    return NextResponse.json({ sent: n });
  }
  const sub = body?.subscription;
  const endpoint = sub?.endpoint, p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string') return bad('Bad subscription');
  const { error } = await supabase.from('push_subscriptions').upsert({
    endpoint, p256dh, auth, role: 'kitchen', staff_id: actor.staffId, user_agent: request.headers.get('user-agent')?.slice(0, 200) ?? null,
  }, { onConflict: 'endpoint' });
  if (error) return bad(error.message, 500);
  return NextResponse.json({ ok: true });
}

/** DELETE { endpoint } — stop alerts on this device. */
export async function DELETE(request: NextRequest) {
  if (!(await requirePosUser(request))) return unauthorized();
  const body = await request.json().catch(() => null);
  if (typeof body?.endpoint !== 'string') return bad('Bad request');
  await createAdminClient().from('push_subscriptions').delete().eq('endpoint', body.endpoint);
  return NextResponse.json({ ok: true });
}
