'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ClipboardList, X } from 'lucide-react';
import PosLogin from '@/components/pos/PosLogin';
import QuickNav from '@/components/pos/QuickNav';
import { getSession, posApi, SessionExpired, type StoredSession } from '@/lib/pos/client';
import { usePosLive } from '@/lib/pos/useLive';
import { rupee, SOURCE_LABEL, type KotStatus, type OrderSource } from '@/lib/pos/types';
import { cn } from '@/lib/utils';

interface Item {
  id: string; name: string; variation_name: string | null; addons: { name: string }[] | null; qty: number; price: number; note: string | null;
  kot_round: number; kot_status: KotStatus; created_at: string; cancel_reason: string | null; cancelled_by_profile: { name: string } | null;
}
interface Order {
  id: string; bill_no: number; source: OrderSource; status: 'open' | 'settled' | 'cancelled'; customer_name: string | null; created_at: string;
  pos_tables: { name: string } | null; taken_by: { name: string } | null; order_items: Item[];
}
interface Kot { key: string; order: Order; round: number; created_at: string; items: Item[] }

const STATUS: Record<KotStatus, { label: string; cls: string }> = {
  new: { label: 'New', cls: 'bg-amber-100 text-amber-800' },
  preparing: { label: 'Preparing', cls: 'bg-blue-100 text-blue-800' },
  ready: { label: 'Ready', cls: 'bg-green-100 text-green-800' },
  served: { label: 'Served', cls: 'bg-stone-100 text-stone-600' },
  cancelled: { label: 'Cancelled', cls: 'bg-red-100 text-red-700' },
};
const live = (i: Item) => i.kot_status !== 'cancelled';
const ago = (iso: string) => { const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`; };

type Filter = 'running' | 'all';
const todayIST = () => new Date().toLocaleString('en-CA', { timeZone: 'Asia/Kolkata' }).split(',')[0];

export default function KotsPage() {
  const [session, setSess] = useState<StoredSession | null>(null);
  const [booted, setBooted] = useState(false);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [filter, setFilter] = useState<Filter>('running');
  const [date, setDate] = useState(todayIST());
  const [busy, setBusy] = useState(false);

  useEffect(() => { setSess(getSession()); setBooted(true); }, []);
  const load = useCallback(async () => {
    try { const r = await posApi<{ orders: Order[] }>(`/api/pos/kots?date=${date}`); setOrders(r.orders); }
    catch (e) { if (e instanceof SessionExpired) setSess(null); else toast.error((e as Error).message); }
  }, [date]);
  useEffect(() => { if (session) load(); }, [session, load]);
  usePosLive(load, !!session, 10_000);

  if (!booted) return null;
  if (!session) return <PosLogin title="KOTs" subtitle="Enter your PIN" onLogin={setSess} />;

  const kots: Kot[] = [];
  for (const o of orders ?? []) {
    const rounds = new Map<number, Item[]>();
    for (const i of o.order_items) rounds.set(i.kot_round, [...(rounds.get(i.kot_round) ?? []), i]);
    for (const [round, items] of rounds) {
      kots.push({ key: `${o.id}:${round}`, order: o, round, items, created_at: items.map((i) => i.created_at).sort()[0] });
    }
  }
  kots.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const running = (k: Kot) => k.order.status === 'open' && k.items.some((i) => ['new', 'preparing', 'ready'].includes(i.kot_status));
  const shown = filter === 'running' ? kots.filter(running) : kots;

  const ask = (what: string) => { const r = prompt(`Reason for cancelling ${what}?`); return r?.trim() || null; };

  async function cancelItem(i: Item) {
    const reason = ask(`${i.qty} × ${i.name}`); if (!reason) return;
    setBusy(true);
    try {
      const r = await posApi<{ order_cancelled?: boolean }>(`/api/pos/order-items/${i.id}`, { method: 'PATCH', body: JSON.stringify({ kot_status: 'cancelled', reason }) });
      toast.success(r.order_cancelled ? 'Item cancelled — nothing left, so the bill was cancelled and the table is free' : 'Item cancelled');
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); load(); }
  }

  async function reduceOne(i: Item) {
    const reason = ask(`1 × ${i.name} (keep ${i.qty - 1})`); if (!reason) return;
    setBusy(true);
    try { await posApi(`/api/pos/order-items/${i.id}`, { method: 'PATCH', body: JSON.stringify({ qty: i.qty - 1, reason }) }); toast.success(`${i.name}: now ${i.qty - 1}`); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); load(); }
  }

  async function cancelKot(k: Kot) {
    const todo = k.items.filter((i) => ['new', 'preparing', 'ready'].includes(i.kot_status));
    if (!todo.length) return;
    const reason = ask(`KOT ${k.round} (${todo.length} item${todo.length > 1 ? 's' : ''})`); if (!reason) return;
    setBusy(true);
    try {
      for (const i of todo) await posApi(`/api/pos/order-items/${i.id}`, { method: 'PATCH', body: JSON.stringify({ kot_status: 'cancelled', reason }) });
      toast.success(`KOT ${k.round} cancelled`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); load(); }
  }

  async function cancelBill(o: Order) {
    const reason = ask(`the whole bill #${o.bill_no}`); if (!reason) return;
    setBusy(true);
    try { await posApi(`/api/pos/orders/${o.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'cancel', reason }) }); toast.success(`Bill #${o.bill_no} cancelled — table is free`); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); load(); }
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="sticky top-0 z-10 bg-white border-b px-3 py-2 flex items-center justify-between">
        <h1 className="font-semibold flex items-center gap-1"><ClipboardList className="w-4 h-4" /> KOTs</h1>
        <QuickNav compact />
      </header>
      <main className="p-3 space-y-3 max-w-2xl mx-auto">
        <div className="flex gap-2 text-sm">
          {([['running', `Running (${kots.filter(running).length})`], ['all', `All KOTs (${kots.length})`]] as [Filter, string][]).map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)}
              className={cn('rounded-full border px-3 py-1.5', filter === k ? 'bg-stone-900 text-white border-stone-900' : 'bg-white')}>{l}</button>
          ))}
          <input type="date" aria-label="Day" className="ml-auto rounded-lg border px-2 py-1 text-sm" value={date} max={todayIST()}
            onChange={(e) => { if (e.target.value) { setDate(e.target.value); setFilter('all'); setOrders(null); } }} />
        </div>
        {!orders && <p className="text-sm text-muted-foreground">Loading…</p>}
        {orders && shown.length === 0 && <p className="text-center text-sm text-muted-foreground py-8">{filter === 'running' ? 'No KOTs running right now. Tap “All KOTs” to see earlier ones.' : 'No KOTs on this day.'}</p>}

        {shown.map((k) => {
          const where = k.order.pos_tables?.name ?? SOURCE_LABEL[k.order.source];
          const isOpen = k.order.status === 'open';
          const canCancel = isOpen && k.items.some((i) => ['new', 'preparing', 'ready'].includes(i.kot_status));
          const onlyKot = new Set(k.order.order_items.filter(live).map((i) => i.kot_round)).size <= 1;
          return (
            <section key={k.key} className="rounded-xl border bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-lg font-bold">{where} <span className="text-sm font-medium text-muted-foreground">· KOT {k.round}</span>
                    {!isOpen && <span className={cn('ml-2 text-xs rounded-full px-2 py-0.5 align-middle', k.order.status === 'settled' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-700')}>{k.order.status === 'settled' ? 'Bill paid' : 'Bill cancelled'}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Bill #{k.order.bill_no} · {ago(k.created_at)} ago{k.order.taken_by?.name ? ` · by ${k.order.taken_by.name}` : ''}{k.order.customer_name ? ` · ${k.order.customer_name}` : ''}
                  </p>
                </div>
                <span className="text-sm font-semibold">{rupee(k.items.filter(live).reduce((a, i) => a + Number(i.price) * i.qty, 0))}</span>
              </div>
              <ul className="mt-2 divide-y">
                {k.items.map((i) => (
                  <li key={i.id} className="flex items-center gap-2 py-2">
                    <div className={cn('flex-1 min-w-0 text-sm', i.kot_status === 'cancelled' && 'line-through text-muted-foreground')}>
                      <span className="font-semibold">{i.qty} ×</span> {i.name}
                      {i.variation_name && i.variation_name !== 'Regular' && <span className="text-red-700"> ({i.variation_name})</span>}
                      {i.addons && i.addons.length > 0 && <span className="text-muted-foreground"> + {i.addons.map((a) => a.name).join(', ')}</span>}
                      {i.note && <span className="block text-xs text-amber-700">“{i.note}”</span>}
                      {i.kot_status === 'cancelled' && i.cancel_reason && (
                        <span className="block text-xs no-underline text-red-700">Cancelled{i.cancelled_by_profile?.name ? ` by ${i.cancelled_by_profile.name}` : ''}: {i.cancel_reason}</span>
                      )}
                    </div>
                    <span className={cn('text-xs rounded-full px-2 py-0.5 shrink-0', STATUS[i.kot_status].cls)}>{STATUS[i.kot_status].label}</span>
                    {isOpen && i.qty > 1 && ['new', 'preparing', 'ready'].includes(i.kot_status) && (
                      <button type="button" disabled={busy} onClick={() => reduceOne(i)} aria-label={`Cancel one ${i.name}`}
                        className="shrink-0 h-9 px-2 -my-2 rounded-full border border-red-300 text-red-700 text-xs font-semibold">−1</button>
                    )}
                    {isOpen && ['new', 'preparing', 'ready'].includes(i.kot_status) && (
                      <button type="button" disabled={busy} onClick={() => cancelItem(i)} aria-label={`Cancel ${i.name}`}
                        className="shrink-0 w-11 h-11 -my-2 flex items-center justify-center rounded-full text-red-600 active:bg-red-50">
                        <X className="w-5 h-5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {canCancel && (
                <div className="flex flex-wrap gap-2 mt-2">
                  <button type="button" disabled={busy} onClick={() => cancelKot(k)} className="rounded-lg border border-red-300 text-red-700 text-sm font-medium px-3 py-2">
                    Cancel this KOT
                  </button>
                  {!onlyKot && (
                    <button type="button" disabled={busy} onClick={() => cancelBill(k.order)} className="rounded-lg border text-sm px-3 py-2 text-muted-foreground">
                      Cancel whole bill #{k.order.bill_no}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
        <p className="text-xs text-muted-foreground text-center pt-2">Served items can only be cancelled by an admin. Every cancellation records who did it and why.</p>
      </main>
    </div>
  );
}
