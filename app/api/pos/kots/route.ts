export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePosUser, unauthorized } from '@/lib/pos/auth';

/** GET — every KOT of every open bill (all statuses), newest first, for the staff KOT list. */
export async function GET(request: NextRequest) {
  if (!(await requirePosUser(request))) return unauthorized();
  const { data, error } = await createAdminClient()
    .from('orders')
    .select('id, bill_no, source, customer_name, created_at, pos_tables(name), taken_by:profiles!captain_id(name), order_items(id, name, variation_name, addons, qty, price, note, kot_round, kot_status, created_at, cancel_reason, cancelled_by_profile:profiles!cancelled_by(name))')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ orders: data ?? [] });
}
