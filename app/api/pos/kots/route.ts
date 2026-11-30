export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePosUser, unauthorized } from '@/lib/pos/auth';

/**
 * GET ?date=YYYY-MM-DD — every KOT of that day's bills (default today, IST), paid, open or cancelled,
 * plus any bill still open from an earlier day. Newest first.
 */
export async function GET(request: NextRequest) {
  if (!(await requirePosUser(request))) return unauthorized();
  const today = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Kolkata' }).split(',')[0];
  const q = request.nextUrl.searchParams.get('date');
  const date = q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : today;
  const from = new Date(`${date}T00:00:00+05:30`).toISOString();
  const to = new Date(new Date(from).getTime() + 86400_000).toISOString();
  let query = createAdminClient()
    .from('orders')
    .select('id, bill_no, source, status, customer_name, created_at, pos_tables(name), taken_by:profiles!captain_id(name), order_items(id, name, variation_name, addons, qty, price, note, kot_round, kot_status, created_at, cancel_reason, cancelled_by_profile:profiles!cancelled_by(name))')
    .order('created_at', { ascending: false })
    .limit(500);
  query = date === today
    ? query.or(`and(created_at.gte.${from},created_at.lt.${to}),status.eq.open`)
    : query.gte('created_at', from).lt('created_at', to);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ orders: data ?? [] });
}
