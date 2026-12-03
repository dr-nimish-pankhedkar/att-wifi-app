export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePosAdmin, unauthorized, bad } from '@/lib/pos/auth';

const TABLE = { orders: 'pp_orders', items: 'pp_order_items', daily: 'pp_daily', spend: 'pp_customer_spend' } as const;
const KEY = { orders: 'invoice_no,ordered_at', items: 'invoice_no,ordered_at,status,line_no', daily: 'day', spend: 'phone' } as const;

/** POST { kind, rows } — upsert one chunk of a PetPooja export into the archive (admins only). Re-importing is safe. */
export async function POST(request: NextRequest) {
  if (!(await requirePosAdmin(request))) return unauthorized();
  const body = await request.json().catch(() => null);
  const kind = body?.kind as keyof typeof TABLE;
  if (!TABLE[kind] || !Array.isArray(body?.rows)) return bad('Bad request');
  if (body.rows.length > 1000) return bad('Send at most 1000 rows at a time');
  const { error } = await createAdminClient().from(TABLE[kind]).upsert(body.rows, { onConflict: KEY[kind] });
  if (error) return bad(error.message, 500);
  return NextResponse.json({ ok: true, n: body.rows.length });
}

/** GET — how much history is stored. */
export async function GET(request: NextRequest) {
  if (!(await requirePosAdmin(request))) return unauthorized();
  const s = createAdminClient();
  const count = async (t: string) => (await s.from(t).select('*', { count: 'exact', head: true })).count ?? 0;
  const [orders, items, daily, spend, first, last] = await Promise.all([
    count('pp_orders'), count('pp_order_items'), count('pp_daily'), count('pp_customer_spend'),
    s.from('pp_orders').select('ordered_at').order('ordered_at').limit(1).maybeSingle(),
    s.from('pp_orders').select('ordered_at').order('ordered_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  return NextResponse.json({ orders, items, daily, spend, from: first.data?.ordered_at ?? null, to: last.data?.ordered_at ?? null });
}
