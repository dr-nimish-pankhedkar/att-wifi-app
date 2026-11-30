'use client';

import { cn } from '@/lib/utils';
import { rupee, SOURCE_LABEL, type OrderRow } from '@/lib/pos/types';

export const minsBetween = (a: string, b: string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000));
export const fmtMin = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`);

/** Kitchen time per KOT round: from sending the KOT to the last item marked Ready. */
export function kotTimes(o: OrderRow) {
  const rounds = new Map<number, { start: string; ready: string | null; pending: boolean }>();
  for (const l of o.order_items ?? []) {
    if (l.kot_status === 'cancelled') continue;
    const r = rounds.get(l.kot_round) ?? { start: l.created_at, ready: null, pending: false };
    if (l.created_at < r.start) r.start = l.created_at;
    if (l.ready_at) { if (!r.ready || l.ready_at > r.ready) r.ready = l.ready_at; } else r.pending = true;
    rounds.set(l.kot_round, r);
  }
  return Array.from(rounds.entries()).sort((a, b) => a[0] - b[0])
    .map(([round, r]) => ({ round, mins: r.ready && !r.pending ? minsBetween(r.start, r.ready) : null }));
}

/* Order-wise summary: one row per bill. */
const timeIST = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
const itemsText = (o: OrderRow) => (o.order_items ?? []).filter((l) => l.kot_status !== 'cancelled')
  .map((l) => `${l.qty}× ${l.name}${l.variation_name && l.variation_name !== 'Regular' ? ` (${l.variation_name})` : ''}${l.addons.length ? ` + ${l.addons.map((a) => a.name).join(', ')}` : ''}`).join(', ');
function turnaround(o: OrderRow) {
  const k = kotTimes(o).map((x) => x.mins).filter((m): m is number => m !== null);
  return {
    kitchen: k.length ? Math.max(...k) : null,
    stay: o.settled_at ? minsBetween(o.created_at, o.settled_at) : null,
  };
}
function payLabel(o: OrderRow) {
  if (o.status === 'cancelled') return 'Cancelled';
  if (o.status === 'open') return 'Open';
  if (o.payment_mode === 'due') return o.due_paid_at ? `Due → paid (${o.due_paid_mode === 'upi' ? 'UPI' : 'cash'})` : 'Due (unpaid)';
  if (o.payment_mode === 'split') return `Split (cash ${rupee(Number(o.cash_amount))} · UPI ${rupee(Number(o.upi_amount))})`;
  return o.payment_mode === 'upi' ? 'UPI' : o.payment_mode === 'cash' ? 'Cash' : (o.payment_mode ?? '');
}

export default function OrdersTable({ orders }: { orders: OrderRow[] }) {
  if (!orders.length) return <p className="rounded-xl border p-4 text-sm text-muted-foreground">No bills on this day.</p>;
  const rows = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const settled = rows.filter((o) => o.status === 'settled');
  const tot = (f: (o: OrderRow) => number) => settled.reduce((a, o) => a + f(o), 0);
  const th = 'px-3 py-2 text-left text-xs font-semibold text-muted-foreground whitespace-nowrap';
  const td = 'px-3 py-2 align-top';
  return (
    <div className="rounded-xl border overflow-x-auto">
      <table className="w-full text-sm min-w-[980px]">
        <thead className="bg-stone-50 border-b">
          <tr>
            <th className={th}>Bill</th><th className={th}>Time</th><th className={th}>Table</th><th className={th}>Customer</th>
            <th className={th}>Items ordered</th><th className={cn(th, 'text-right')}>Amount</th><th className={cn(th, 'text-right')}>Discount</th>
            <th className={cn(th, 'text-right')}>Paid</th><th className={th}>Payment</th><th className={th}>Kitchen time</th><th className={th}>Time at café</th><th className={th}>Staff</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((o) => {
            const t = turnaround(o);
            return (
              <tr key={o.id} className={cn(o.status === 'cancelled' && 'text-muted-foreground line-through', o.status === 'open' && 'bg-amber-50/60')}>
                <td className={cn(td, 'font-semibold')}>#{o.bill_no}</td>
                <td className={cn(td, 'whitespace-nowrap')}>{timeIST(o.created_at)}{o.settled_at ? <span className="block text-xs text-muted-foreground">paid {timeIST(o.settled_at)}</span> : null}</td>
                <td className={td}>{o.pos_tables?.name ?? SOURCE_LABEL[o.source]}</td>
                <td className={td}>{o.customer_name || '—'}{o.customer_phone && <span className="block text-xs text-muted-foreground">{o.customer_phone}</span>}</td>
                <td className={cn(td, 'max-w-[320px]')}>{itemsText(o) || '—'}</td>
                <td className={cn(td, 'text-right whitespace-nowrap')}>{rupee(Number(o.subtotal))}</td>
                <td className={cn(td, 'text-right whitespace-nowrap', Number(o.discount) > 0 && 'text-amber-700 font-medium')}>{Number(o.discount) > 0 ? rupee(Number(o.discount)) : '—'}{Number(o.loyalty_redeemed) > 0 && <span className="block text-xs">pts {rupee(Number(o.loyalty_redeemed))}</span>}</td>
                <td className={cn(td, 'text-right font-semibold whitespace-nowrap')}>{o.status === 'settled' ? rupee(Number(o.total)) : '—'}</td>
                <td className={cn(td, 'text-xs')}>{payLabel(o)}</td>
                <td className={cn(td, 'whitespace-nowrap')}>{t.kitchen !== null ? `${t.kitchen} min` : '—'}</td>
                <td className={cn(td, 'whitespace-nowrap')}>{t.stay !== null ? fmtMin(t.stay) : '—'}</td>
                <td className={cn(td, 'text-xs')}>{o.taken_by?.name ?? '—'}{o.settled_by_profile?.name && o.settled_by_profile.name !== o.taken_by?.name ? ` / ${o.settled_by_profile.name}` : ''}{o.cancel_reason ? <span className="block">“{o.cancel_reason}”</span> : null}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="border-t bg-stone-50 font-semibold">
          <tr>
            <td className={td} colSpan={5}>{settled.length} paid bills</td>
            <td className={cn(td, 'text-right')}>{rupee(tot((o) => Number(o.subtotal)))}</td>
            <td className={cn(td, 'text-right')}>{rupee(tot((o) => Number(o.discount)))}</td>
            <td className={cn(td, 'text-right')}>{rupee(tot((o) => Number(o.total)))}</td>
            <td className={td} colSpan={4} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function downloadCsv(orders: OrderRow[], date: string) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Date', 'Bill', 'Ordered at', 'Paid at', 'Table / type', 'Customer', 'Phone', 'Items', 'Amount', 'Discount', 'Points used', 'Paid', 'Payment', 'Status', 'Kitchen time (min)', 'Time at café (min)', 'Taken by', 'Billed by', 'Cancel reason'];
  const lines = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((o) => {
    const t = turnaround(o);
    return [date, o.bill_no, timeIST(o.created_at), o.settled_at ? timeIST(o.settled_at) : '', o.pos_tables?.name ?? SOURCE_LABEL[o.source],
      o.customer_name, o.customer_phone, itemsText(o), o.subtotal, o.discount, o.loyalty_redeemed ?? 0, o.status === 'settled' ? o.total : 0,
      payLabel(o), o.status, t.kitchen ?? '', t.stay ?? '', o.taken_by?.name, o.settled_by_profile?.name, o.cancel_reason].map(esc).join(',');
  });
  const blob = new Blob(['\ufeff' + [head.map(esc).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `cafe-tan-90-orders-${date}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

