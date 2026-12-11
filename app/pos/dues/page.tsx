'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Wallet } from 'lucide-react';
import PosLogin from '@/components/pos/PosLogin';
import QuickNav from '@/components/pos/QuickNav';
import { Button } from '@/components/ui/button';
import { getSession, posApi, SessionExpired, type StoredSession } from '@/lib/pos/client';
import { usePosLive } from '@/lib/pos/useLive';
import { rupee } from '@/lib/pos/types';
import { cn } from '@/lib/utils';

interface Due {
  id: string; opening?: boolean; bill_no: number | string; customer_name: string | null; customer_phone: string | null; total: number; settled_at: string;
  due_paid_at: string | null; due_paid_mode: 'cash' | 'upi' | null;
  pos_tables: { name: string } | null; settled_by_profile: { name: string } | null; due_paid_by_profile: { name: string } | null;
}

const ago = (iso: string) => {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

export default function DuesPage() {
  const [session, setSess] = useState<StoredSession | null>(null);
  const [booted, setBooted] = useState(false);
  const [data, setData] = useState<{ dues: Due[]; collected_today: Due[] } | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => { setSess(getSession()); setBooted(true); }, []);
  const load = useCallback(async () => {
    try { setData(await posApi('/api/pos/dues')); }
    catch (e) { if (e instanceof SessionExpired) setSess(null); else toast.error((e as Error).message); }
  }, []);
  useEffect(() => { if (session) load(); }, [session, load]);
  usePosLive(load, !!session, 30_000);

  /** Customer paid the whole balance — mark every bill of this customer paid. */
  async function collectAll(key: string, name: string, bills: Due[], total: number, mode: 'cash' | 'upi') {
    if (!confirm(`${name} paid the full ${rupee(total)} (${bills.length} bills) by ${mode === 'cash' ? 'cash' : 'UPI'}?`)) return;
    setBusy(key);
    let done = 0;
    try {
      for (const d of bills) { await posApi('/api/pos/dues', { method: 'POST', body: JSON.stringify({ order_id: d.id, mode, opening: !!d.opening }) }); done++; }
      toast.success(`${done} bill${done === 1 ? '' : 's'} marked paid`);
    } catch (e) { toast.error(`${done} of ${bills.length} marked paid — ${(e as Error).message}`); }
    finally { setBusy(null); load(); }
  }

  async function collect(d: Due, mode: 'cash' | 'upi') {
    if (!confirm(`${d.customer_name ?? 'Customer'} paid ${rupee(Number(d.total))} by ${mode === 'cash' ? 'cash' : 'UPI'}?`)) return;
    setBusy(d.id);
    try { await posApi('/api/pos/dues', { method: 'POST', body: JSON.stringify({ order_id: d.id, mode, opening: !!d.opening }) }); toast.success('Due marked paid'); load(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  if (!booted) return null;
  if (!session) return <PosLogin title="Dues" subtitle="Enter your PIN" onLogin={setSess} />;

  const term = q.trim().toLowerCase();
  const dues = (data?.dues ?? []).filter((d) => !term || d.customer_name?.toLowerCase().includes(term) || d.customer_phone?.includes(term) || String(d.bill_no).toLowerCase() === term);
  // One card per customer (by phone, else by name), oldest bill first inside.
  const groups = new Map<string, { key: string; name: string; phone: string | null; bills: Due[]; total: number }>();
  for (const d of dues) {
    const key = d.customer_phone || (d.customer_name ?? '').trim().toLowerCase() || d.id;
    const g = groups.get(key) ?? { key, name: d.customer_name ?? 'No name', phone: d.customer_phone, bills: [], total: 0 };
    g.bills.push(d); g.total += Number(d.total);
    groups.set(key, g);
  }
  const customers = [...groups.values()].sort((a, b) => b.total - a.total);
  for (const g of customers) g.bills.sort((a, b) => a.settled_at.localeCompare(b.settled_at));
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
  const outstanding = (data?.dues ?? []).reduce((a, d) => a + Number(d.total), 0);
  const today = data?.collected_today ?? [];
  const tCash = today.filter((d) => d.due_paid_mode === 'cash').reduce((a, d) => a + Number(d.total), 0);
  const tUpi = today.filter((d) => d.due_paid_mode === 'upi').reduce((a, d) => a + Number(d.total), 0);

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="sticky top-0 z-10 bg-white border-b px-3 py-2 flex items-center justify-between">
        <h1 className="font-semibold flex items-center gap-1"><Wallet className="w-4 h-4 text-red-600" /> Dues</h1>
        <QuickNav compact />
      </header>
      <main className="p-3 space-y-3 max-w-lg mx-auto">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border bg-white p-3"><p className="text-xs text-muted-foreground">Still to collect</p><p className="text-xl font-bold text-red-700">{rupee(outstanding)}</p><p className="text-xs">{new Set((data?.dues ?? []).map((d) => d.customer_phone || d.customer_name || d.id)).size} customers · {data?.dues.length ?? 0} bills</p></div>
          <div className="rounded-xl border bg-white p-3"><p className="text-xs text-muted-foreground">Collected today</p><p className="text-xl font-bold text-green-700">{rupee(tCash + tUpi)}</p><p className="text-xs">Cash {rupee(tCash)} · UPI {rupee(tUpi)}</p></div>
        </div>
        <input className="w-full rounded-lg border px-3 py-2 text-sm" placeholder="Search name, phone or bill no." value={q} onChange={(e) => setQ(e.target.value)} />
        {!data && <p className="text-sm text-muted-foreground">Loading…</p>}
        {data && customers.length === 0 && <p className="text-center text-sm text-muted-foreground py-6">No dues 🎉</p>}
        <ul className="space-y-2">
          {customers.map((g) => {
            const oldest = g.bills[0].settled_at;
            const days = Math.floor((Date.now() - new Date(oldest).getTime()) / 86400_000);
            const open = openKey === g.key;
            return (
              <li key={g.key} className={cn('rounded-xl border bg-white p-3', days >= 7 && 'border-red-400')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{g.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {g.phone && <><a className="underline" href={`tel:${g.phone}`}>{g.phone}</a> · </>}
                      {g.bills.length} bill{g.bills.length === 1 ? '' : 's'} · oldest {ago(oldest)}
                    </p>
                  </div>
                  <span className="text-xl font-bold text-red-700 shrink-0">{rupee(g.total)}</span>
                </div>
                <button className="mt-1 text-sm font-medium text-blue-700 underline" onClick={() => setOpenKey(open ? null : g.key)}>
                  {open ? 'Hide breakup ▴' : 'See breakup ▾'}
                </button>
                {open && (
                  <ul className="mt-2 rounded-lg border divide-y text-sm">
                    {g.bills.map((d) => (
                      <li key={d.id} className="px-2 py-2">
                        <div className="flex justify-between gap-2">
                          <span>
                            <b>{fmtDate(d.settled_at)}</b>
                            <span className="text-xs text-muted-foreground"> · {d.opening ? `PetPooja bill ${d.bill_no}` : `Bill #${d.bill_no}`}{d.pos_tables ? ` · ${d.pos_tables.name}` : ''}{!d.opening && d.settled_by_profile?.name ? ` · by ${d.settled_by_profile.name}` : ''}</span>
                          </span>
                          <span className="font-semibold">{rupee(Number(d.total))}</span>
                        </div>
                        {g.bills.length > 1 && (
                          <div className="flex gap-2 mt-1 justify-end">
                            <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={!!busy} onClick={() => collect(d, 'cash')}>Paid this · cash</Button>
                            <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={!!busy} onClick={() => collect(d, 'upi')}>Paid this · UPI</Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <Button variant="outline" disabled={!!busy} onClick={() => collectAll(g.key, g.name, g.bills, g.total, 'cash')}>{g.bills.length > 1 ? 'Paid all · cash' : 'Paid by cash'}</Button>
                  <Button variant="outline" disabled={!!busy} onClick={() => collectAll(g.key, g.name, g.bills, g.total, 'upi')}>{g.bills.length > 1 ? 'Paid all · UPI' : 'Paid by UPI'}</Button>
                </div>
              </li>
            );
          })}
        </ul>
        {today.length > 0 && (
          <section>
            <h2 className="text-sm font-semibold text-muted-foreground mt-4 mb-1">Collected today</h2>
            <ul className="rounded-xl border bg-white divide-y text-sm">
              {today.map((d) => (
                <li key={d.id} className="flex justify-between px-3 py-2">
                  <span>{d.customer_name} · #{d.bill_no} · {d.due_paid_mode === 'cash' ? 'Cash' : 'UPI'}{d.due_paid_by_profile?.name ? ` · ${d.due_paid_by_profile.name}` : ''}</span>
                  <span className="font-medium">{rupee(Number(d.total))}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
