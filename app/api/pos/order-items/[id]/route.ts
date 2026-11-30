export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { bad, requirePosUser, unauthorized } from '@/lib/pos/auth';
import { notifyPos } from '@/lib/pos/notify';
import type { KotStatus } from '@/lib/pos/types';

const STATUSES: KotStatus[] = ['new', 'preparing', 'ready', 'served', 'cancelled'];

/** PATCH { kot_status } — kitchen moves items along; captain marks served or cancels a line. */
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const actor = await requirePosUser(request);
  if (!actor) return unauthorized();
  const body = await request.json().catch(() => null);
  const status: KotStatus = body?.kot_status;
  if (!STATUSES.includes(status)) return bad('Invalid status');

  const supabase = createAdminClient();
  const { data: item } = await supabase
    .from('order_items').select('id, order_id, kot_status, orders(status)').eq('id', params.id).maybeSingle();
  if (!item) return bad('Item not found', 404);
  if ((item.orders as unknown as { status: string } | null)?.status !== 'open') return bad('This bill is already closed');
  if (status === 'cancelled' && item.kot_status === 'served' && !actor.isAdmin) {
    return bad('Served items can only be removed by an admin', 403);
  }

  const patch: Record<string, unknown> = { kot_status: status };
  if (status === 'cancelled') {
    const reason = (body?.reason ?? '').toString().trim();
    if (!reason) return bad('Give a reason for cancelling');
    Object.assign(patch, { cancel_reason: reason.slice(0, 200), cancelled_by: actor.staffId, cancelled_at: new Date().toISOString() });
  }
  const { error } = await supabase.from('order_items').update(patch).eq('id', item.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Nothing left on the bill → cancel the order too, so the table frees up.
  let orderCancelled = false;
  if (status === 'cancelled') {
    const { count } = await supabase.from('order_items').select('id', { count: 'exact', head: true })
      .eq('order_id', item.order_id).neq('kot_status', 'cancelled');
    if (!count) {
      await supabase.from('orders').update({ status: 'cancelled', cancel_reason: 'All items cancelled', cancelled_by: actor.staffId })
        .eq('id', item.order_id).eq('status', 'open');
      orderCancelled = true;
    }
  }
  await Promise.all([notifyPos('kitchen'), orderCancelled ? notifyPos('order') : null]);
  return NextResponse.json({ ok: true, order_cancelled: orderCancelled });
}
