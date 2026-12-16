'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRightLeft, ChefHat, CloudOff, LogOut, Minus, Plus, Receipt, RefreshCw, Search, ShoppingBag, StickyNote, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import PosLogin from '@/components/pos/PosLogin';
import ItemOptionsDialog, { type PickedLine } from '@/components/pos/ItemOptionsDialog';
import QuickNav from '@/components/pos/QuickNav';
import CustomerPicker, { forgetCustomers, useCustomers } from '@/components/pos/CustomerPicker';
import { cleanPhone, earnPoints, maxRedeemPoints, pointsToRupees } from '@/lib/pos/loyalty';
import { usePosLive } from '@/lib/pos/useLive';
import { cn } from '@/lib/utils';
import {
  dropQueued, enqueue, flushQueue, getQueue, getSession, isNetworkError, posApi, SessionExpired, setSession, uid,
  type QueuedOrder, type StoredSession,
} from '@/lib/pos/client';
import { billText, whatsappLink } from '@/lib/pos/billText';
import { describeRule, type CustomerReward, type MilestoneProgress } from '@/lib/pos/milestones';
import { AGGREGATORS_IN_POS, channelPrice, fromPrice, rupee, SOURCE_LABEL, type Area, type BillSettings, type Menu, type MenuItem, type OrderItemRow, type OrderRow, type OrderSource, type PaymentMode, type PosTable } from '@/lib/pos/types';

interface OpenOrder { id: string; bill_no: number; source: OrderSource; table_id: string | null; total: number; created_at: string; customer_name: string | null; ready: boolean; pending: boolean }
interface Floor { areas: Area[]; tables: PosTable[]; open_orders: OpenOrder[] }
type Target = { kind: 'table'; table: PosTable } | { kind: 'source'; source: OrderSource } | { kind: 'order'; orderId: string; openBill?: boolean };

const CACHE_MENU = 'pos.cache.menu';
const CACHE_FLOOR = 'pos.cache.floor';
const cacheGet = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { return null; } };
/** Only accept a menu / floor that has the lists the screens draw from; anything else is ignored. */
const okMenu = (m: unknown): m is Menu => !!m && Array.isArray((m as Menu).categories) && Array.isArray((m as Menu).items);
const okFloor = (f: unknown): f is Floor => !!f && Array.isArray((f as Floor).areas) && Array.isArray((f as Floor).tables) && Array.isArray((f as Floor).open_orders);
const cacheSet = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

const STATUS_STYLE: Record<string, string> = {
  new: 'bg-amber-100 text-amber-800', preparing: 'bg-blue-100 text-blue-800', ready: 'bg-green-100 text-green-800',
  served: 'bg-muted text-muted-foreground', cancelled: 'bg-red-50 text-red-400 line-through',
};

export default function CaptainPage() {
  const [session, setSess] = useState<StoredSession | null>(null);
  const [booted, setBooted] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [queue, setQueueState] = useState<QueuedOrder[]>([]);
  const [online, setOnline] = useState(true);
  const [target, setTarget] = useState<Target | null>(null);

  useEffect(() => {
    setSess(getSession());
    const cm = cacheGet<Menu>(CACHE_MENU), cf = cacheGet<Floor>(CACHE_FLOOR);
    setMenu(okMenu(cm) ? cm : null);
    setFloor(okFloor(cf) ? cf : null);
    setQueueState(getQueue());
    setOnline(navigator.onLine);
    setBooted(true);
  }, []);

  const handleErr = useCallback((e: unknown) => {
    if (e instanceof SessionExpired) { setSess(null); return; }
    if (isNetworkError(e)) { setOnline(false); return; }
    toast.error((e as Error).message);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [m, f] = await Promise.all([posApi<Menu>('/api/pos/menu'), posApi<Floor>('/api/pos/floor')]);
      if (okMenu(m)) { setMenu(m); cacheSet(CACHE_MENU, m); }
      if (okFloor(f)) { setFloor(f); cacheSet(CACHE_FLOOR, f); }
      if (!okMenu(m) || !okFloor(f)) { setOnline(false); return; }
      setOnline(true);
    } catch (e) { handleErr(e); }
  }, [handleErr]);

  const syncQueue = useCallback(async () => {
    if (!getQueue().length) return;
    const n = await flushQueue();
    setQueueState(getQueue());
    if (n) { toast.success(`${n} offline order${n > 1 ? 's' : ''} sent to kitchen`); refresh(); }
  }, [refresh]);

  useEffect(() => {
    if (!session) return;
    refresh(); syncQueue();
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [session, refresh, syncQueue]);
  // Live updates: instant when any order changes, quiet background refresh otherwise.
  usePosLive(() => { refresh(); syncQueue(); }, !!session && !target, 10_000);

  if (!booted) return null;
  if (!session) return <PosLogin title="Captain" subtitle="Enter your PIN to take orders" onLogin={setSess} />;

  if (target) {
    return (
      <OrderScreen
        target={target} menu={menu} floor={floor} onlineHint={online}
        onBack={(closedOrderId?: string) => {
          // A paid/cancelled bill frees its table immediately, before the server round trip.
          if (closedOrderId) setFloor((f) => {
            if (!f) return f;
            const next = { ...f, open_orders: f.open_orders.filter((o) => o.id !== closedOrderId) };
            cacheSet(CACHE_FLOOR, next);
            return next;
          });
          setTarget(null); refresh();
        }}
        onQueued={() => setQueueState(getQueue())}
        onError={handleErr}
        onOpenOrder={(orderId) => setTarget({ kind: 'order', orderId })}
      />
    );
  }

  const openByTable = new Map((floor?.open_orders ?? []).filter((o) => o.table_id).map((o) => [o.table_id!, o]));
  const nonTable = (floor?.open_orders ?? []).filter((o) => !o.table_id);

  return (
    <main className="min-h-screen bg-stone-50 pb-10">
      <header className="sticky top-0 z-20 bg-white border-b px-4 pt-2 pb-3">
        <QuickNav className="-ml-2 mb-1" />
        <div className="flex items-center justify-between">
        <div>
          <h1 className="font-bold">Tables</h1>
          <p className="text-xs text-muted-foreground">{session.staff.name}</p>
        </div>
        <div className="flex items-center gap-2">
          {!online && <span className="flex items-center gap-1 text-xs text-red-600"><CloudOff className="w-4 h-4" /> Offline</span>}
          <button onClick={() => { refresh(); syncQueue(); }} className="p-2"><RefreshCw className="w-5 h-5" /></button>
          <button onClick={() => { if (confirm('Log out of this device? You will need a PIN to log in again.')) { setSession(null); setSess(null); } }} className="p-2"><LogOut className="w-5 h-5" /></button>
        </div>
        </div>
      </header>

      {queue.length > 0 && (
        <div className="mx-4 mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900">{queue.length} order{queue.length > 1 ? 's' : ''} saved on this phone, not yet sent</p>
          <p className="text-amber-800 text-xs mb-2">They will be sent automatically when the internet is back. Tell the kitchen verbally meanwhile.</p>
          {queue.map((q) => (
            <div key={q.client_id} className="flex items-center justify-between py-1">
              <span>{q.label}{q.error && <span className="text-red-600"> — {q.error}</span>}</span>
              {q.error && <button className="text-red-600 text-xs" onClick={() => { dropQueued(q.client_id); setQueueState(getQueue()); }}>Discard</button>}
            </div>
          ))}
        </div>
      )}

      <section className={cn('px-3 mt-3 grid gap-2 max-w-md', AGGREGATORS_IN_POS ? 'grid-cols-3' : 'grid-cols-1')}>
        {((AGGREGATORS_IN_POS ? ['takeaway', 'zomato', 'swiggy'] : ['takeaway']) as OrderSource[]).map((s) => (
          <Button key={s} variant="outline" className="h-11" onClick={() => setTarget({ kind: 'source', source: s })}>
            <ShoppingBag className="w-4 h-4 mr-1" /> {SOURCE_LABEL[s]}
          </Button>
        ))}
      </section>

      {nonTable.length > 0 && (
        <section className="px-4 mt-5">
          <h2 className="text-sm font-semibold text-muted-foreground mb-2">Open takeaway orders</h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {nonTable.map((o) => (
              <div key={o.id} className={cn('rounded-xl border-2 bg-white overflow-hidden', o.ready ? 'border-green-500' : 'border-amber-400')}>
                <button onClick={() => setTarget({ kind: 'order', orderId: o.id })} className="w-full p-3 text-left">
                  <div className="font-semibold">{SOURCE_LABEL[o.source]} #{o.bill_no}{o.ready && <span className="ml-1 text-[10px] text-green-700 animate-pulse">READY</span>}</div>
                  <div className="text-xs text-muted-foreground truncate">{o.customer_name ?? ''}</div>
                  <div className="text-sm font-medium mt-1">{rupee(o.total)}</div>
                </button>
                <button onClick={() => setTarget({ kind: 'order', orderId: o.id, openBill: true })}
                  className="w-full h-7 bg-stone-900 text-white text-xs font-semibold flex items-center justify-center gap-1">
                  <Receipt className="w-3 h-3" /> Bill
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {!floor && <p className="px-4 mt-8 text-center text-muted-foreground">Loading…</p>}
      {/* All areas in one view: side by side on wide screens, stacked on phones. Tiles are fixed-size so everything fits at a glance. */}
      <div className="px-3 mt-4 flex flex-wrap gap-x-6 gap-y-4">
      {floor?.areas.map((a) => {
        const tables = floor.tables.filter((t) => t.area_id === a.id);
        if (!tables.length) return null;
        return (
          <section key={a.id} className="min-w-0">
            <h2 className="text-sm font-semibold text-muted-foreground mb-1.5">{a.name}</h2>
            <div className="flex flex-wrap gap-2">
              {tables.map((t) => {
                const o = openByTable.get(t.id);
                return (
                  <div key={t.id} className={cn('relative w-[84px] h-[84px] sm:w-[104px] sm:h-[104px] rounded-xl border-2 bg-white overflow-hidden',
                    !o && 'border-dashed border-stone-300',
                    o && !o.ready && 'border-amber-400 bg-amber-50',
                    o?.ready && 'border-green-500 bg-green-50')}>
                    <button onClick={() => setTarget({ kind: 'table', table: t })}
                      className={cn('absolute inset-0 flex flex-col items-center justify-center leading-tight', o && 'pb-6')}>
                      <span className="text-base sm:text-lg font-bold">{t.name}</span>
                      {o && <span className="text-xs font-medium">{rupee(o.total)}</span>}
                      {o && <TableTimer since={o.created_at} />}
                      {o?.ready && <span className="text-[10px] text-green-700 font-semibold animate-pulse">READY</span>}
                    </button>
                    {o && (
                      <button onClick={() => setTarget({ kind: 'order', orderId: o.id, openBill: true })}
                        className="absolute bottom-0 inset-x-0 h-6 bg-stone-900 text-white text-xs font-semibold flex items-center justify-center gap-1">
                        <Receipt className="w-3 h-3" /> Bill
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      </div>
      {floor && floor.tables.length === 0 && (
        <p className="px-4 mt-8 text-center text-muted-foreground text-sm">No tables yet. An admin can add them in Admin → POS setup.</p>
      )}
    </main>
  );
}

/* ───────────────────────── Order screen ───────────────────────── */

function OrderScreen({
  target, menu, floor, onlineHint, onBack, onQueued, onError, onOpenOrder,
}: {
  target: Target; menu: Menu | null; floor: Floor | null; onlineHint: boolean;
  onBack: (closedOrderId?: string) => void; onQueued: () => void; onError: (e: unknown) => void; onOpenOrder: (id: string) => void;
}) {
  const [order, setOrder] = useState<OrderRow | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(false);
  const [cart, setCart] = useState<PickedLine[]>([]);
  const [cat, setCat] = useState<string>('all');
  const [q, setQ] = useState('');
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [sending, setSending] = useState(false);
  const [showCart, setShowCart] = useState(false);
  const [settling, setSettling] = useState(false);
  const [moving, setMoving] = useState(false);
  const [noteOpen, setNoteOpen] = useState<number | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  // Opened via a table's "Bill" button: jump straight to the bill once the order has loaded.
  const autoBill = useRef(target.kind === 'order' && !!target.openBill);
  useEffect(() => {
    if (autoBill.current && order) { autoBill.current = false; setSettling(true); }
  }, [order]);
  const [customer, setCustomer] = useState({ name: '', phone: '' });

  const tableId = target.kind === 'table' ? target.table.id : order?.table_id ?? null;
  const tableName = floor?.tables.find((t) => t.id === tableId)?.name;
  const source: OrderSource = target.kind === 'source' ? target.source : order?.source ?? 'dine_in';
  const title = tableName ? `Table ${tableName}` : SOURCE_LABEL[source];

  const loadOrder = useCallback(async () => {
    let id: string | null = target.kind === 'order' ? target.orderId : null;
    if (target.kind === 'table') id = floor?.open_orders.find((o) => o.table_id === target.table.id)?.id ?? null;
    if (!id) { setOrder(null); return; }
    setLoadingOrder(true);
    try { setOrder((await posApi<{ order: OrderRow }>(`/api/pos/orders/${id}`)).order); }
    catch (e) { onError(e); }
    finally { setLoadingOrder(false); }
  }, [target, floor, onError]);

  useEffect(() => { loadOrder(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  usePosLive(loadOrder, !!order, 10_000);

  const items = useMemo(() => {
    if (!menu) return [];
    const term = q.trim().toLowerCase();
    return menu.items.filter((i) =>
      (cat === 'all' || i.category_id === cat) &&
      (!term || i.name.toLowerCase().includes(term) || (i.name_mr ?? '').includes(q.trim()) || (i.short_code ?? '').toLowerCase() === term));
  }, [menu, cat, q]);

  const cartTotal = cart.reduce((s, l) => s + l.unit * l.qty, 0);
  useEffect(() => { if (!cart.length) setShowCart(false); }, [cart.length]);
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);

  function addSimple(item: MenuItem) {
    if (!item.in_stock) { toast.error(`${item.name} is out of stock`); return; }
    if (item.variations.length || item.addon_group_ids.length) { setPicking(item); return; }
    addLine({ item, variation_id: null, variation_name: null, addons: [], qty: 1, note: '', unit: channelPrice(item, source, null) });
  }
  function addLine(l: PickedLine) {
    setCart((c) => {
      const same = c.findIndex((x) => x.item.id === l.item.id && x.variation_id === l.variation_id && !x.note && !l.note &&
        x.addons.map((a) => a.id).sort().join() === l.addons.map((a) => a.id).sort().join());
      if (same >= 0) return c.map((x, i) => (i === same ? { ...x, qty: Math.min(99, x.qty + l.qty) } : x));
      return [...c, l];
    });
    setPicking(null);
  }

  // Ask for the customer only until the bill has one.
  const needsCustomer = !order?.customer_phone;
  async function sendKot() {
    if (!cart.length) return;
    const digits = customer.phone.replace(/\D/g, '');
    if (digits && digits.length < 10) { toast.error('Enter a 10-digit phone number or leave it blank'); return; }
    const client_id = uid();
    const body = {
      client_id,
      order_id: order?.id,
      source,
      table_id: tableId,
      customer_name: !order ? customer.name || undefined : undefined,
      customer_phone: !order ? customer.phone || undefined : undefined,
      items: cart.map((l) => ({
        client_id: uid(), menu_item_id: l.item.id, variation_id: l.variation_id,
        addon_option_ids: l.addons.map((a) => a.id), qty: l.qty, note: l.note || null,
      })),
    };
    setSending(true);
    try {
      let res = await posApi<{ order: OrderRow }>('/api/pos/orders', { method: 'POST', body: JSON.stringify(body) });
      // Customer given on a later round of an existing bill → attach it to that bill.
      if (order && needsCustomer && (digits || customer.name.trim())) {
        try {
          res = await posApi<{ order: OrderRow }>(`/api/pos/orders/${order.id}`, {
            method: 'PATCH', body: JSON.stringify({ action: 'update', customer_name: customer.name || undefined, customer_phone: digits || undefined }),
          });
        } catch { /* items already sent; customer can still be added at billing */ }
      }
      setOrder(res.order); setCart([]); setShowCart(false); setCustomer({ name: '', phone: '' });
      toast.success('Sent to kitchen');
      if (target.kind !== 'order') onOpenOrder(res.order.id);
    } catch (e) {
      if (isNetworkError(e)) {
        enqueue({ client_id, body, label: `${title} · ${cartCount} item${cartCount > 1 ? 's' : ''} · ${rupee(cartTotal)}`, queued_at: Date.now() });
        onQueued(); setCart([]); setShowCart(false);
        toast.warning('No internet — order saved on this phone and will be sent automatically. Tell the kitchen now.');
        onBack();
      } else onError(e);
    } finally { setSending(false); }
  }

  async function moveTo(t: PosTable) {
    if (!order) return;
    if (!confirm(`Move bill #${order.bill_no} from ${tableName ? `table ${tableName}` : SOURCE_LABEL[source]} to table ${t.name}?`)) return;
    setMoveBusy(true);
    try {
      const res = await posApi<{ order: OrderRow }>(`/api/pos/orders/${order.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'update', table_id: t.id }) });
      setOrder(res.order); setMoving(false);
      toast.success(`Moved to table ${t.name}${tableName ? ` · ${tableName} is free now` : ''}`);
      onOpenOrder(res.order.id); // follow the bill, not the old table
    } catch (e) { onError(e); } finally { setMoveBusy(false); }
  }

  async function itemAction(id: string, kot_status: string, reason?: string) {
    try {
      const r = await posApi<{ order_cancelled?: boolean }>(`/api/pos/order-items/${id}`, { method: 'PATCH', body: JSON.stringify({ kot_status, reason }) });
      if (r.order_cancelled) { toast.success('All items removed — order cancelled, table is free'); onBack(); return; }
      loadOrder();
    }
    catch (e) { onError(e); }
  }

  const rounds = useMemo(() => {
    const m = new Map<number, NonNullable<OrderRow['order_items']>>();
    for (const it of order?.order_items ?? []) m.set(it.kot_round, [...(m.get(it.kot_round) ?? []), it]);
    return Array.from(m.entries()).sort((a, b) => a[0] - b[0]);
  }, [order]);

  const tile = (i: MenuItem) => {
    const inCart = cart.filter((l) => l.item.id === i.id).reduce((s, l) => s + l.qty, 0);
    return (
      <button key={i.id} onClick={() => addSimple(i)} disabled={!i.in_stock}
        className={cn('relative rounded-xl border bg-white p-3 text-left min-h-[72px] active:scale-[0.98] transition',
          !i.in_stock && 'opacity-40', inCart > 0 && 'border-primary ring-1 ring-primary')}>
        <span className={cn('absolute top-2 right-2 h-3 w-3 border flex items-center justify-center', i.food_type === 'veg' ? 'border-green-600' : 'border-red-600')}>
          <span className={cn('h-1.5 w-1.5 rounded-full', i.food_type === 'veg' ? 'bg-green-600' : 'bg-red-600')} />
        </span>
        <p className="text-sm font-medium pr-4 leading-tight">{i.name}</p>
        {i.name_mr && <p className="text-sm text-stone-700 leading-tight mt-0.5">{i.name_mr}</p>}
        <p className="text-xs text-muted-foreground mt-1">
          {i.variations.length > 1 ? `from ${rupee(fromPrice(i, source))}` : rupee(fromPrice(i, source))}{!i.in_stock && ' · out of stock'}
        </p>
        {inCart > 0 && <span className="absolute bottom-2 right-2 text-xs font-bold text-primary">×{inCart}</span>}
      </button>
    );
  };
  /** Menu items: sectioned like the printed card for "All", flat for a category or search. */
  const menuList = (grid: string) => {
    if (!menu) return null;
    if (cat === 'all' && !q.trim()) {
      return menu.categories.map((c) => {
        const list = items.filter((i) => i.category_id === c.id);
        if (!list.length) return null;
        return (
          <section key={c.id} className="mb-4">
            <h3 className="px-3 pb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">{c.name}</h3>
            <div className={grid}>{list.map(tile)}</div>
          </section>
        );
      });
    }
    return <div className={grid}>{items.map(tile)}</div>;
  };

  const wide = useWide();
  const dialogs = (
    <>
      <Dialog open={moving} onOpenChange={setMoving}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Move bill #{order?.bill_no} to…</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground -mt-2">All items, KOTs and the bill move together. {tableName ? `Table ${tableName} becomes free.` : ''}</p>
          {(floor?.areas ?? []).map((a) => {
            const busy = new Set((floor?.open_orders ?? []).map((o) => o.table_id));
            const free = (floor?.tables ?? []).filter((t) => t.area_id === a.id && t.id !== tableId);
            if (!free.length) return null;
            return (
              <div key={a.id}>
                <p className="text-sm font-semibold text-muted-foreground mb-1">{a.name}</p>
                <div className="grid grid-cols-4 gap-2">
                  {free.map((t) => {
                    const taken = busy.has(t.id);
                    return (
                      <button key={t.id} disabled={taken || moveBusy} onClick={() => moveTo(t)}
                        className={cn('h-14 rounded-xl border-2 font-bold', taken ? 'border-stone-200 text-stone-300' : 'border-stone-900 active:bg-stone-100')}>
                        {t.name}{taken && <span className="block text-[10px] font-normal">occupied</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </DialogContent>
      </Dialog>

      <ItemOptionsDialog item={picking} groups={menu?.addon_groups ?? []} source={source} onClose={() => setPicking(null)} onAdd={addLine} />

      {order && (
        <SettleDialog open={settling} order={order} bill={menu?.bill ?? { title: '', footer: '', address: '', phone: '', fssai: '', review_url: '' }} tableName={tableName}
          onClose={() => setSettling(false)} onError={onError} onChanged={loadOrder}
          onDone={(closed) => { setSettling(false); if (closed) onBack(order.id); else loadOrder(); }} />
      )}
    </>
  );
  const dir = useCustomers();
  const knownCustomer = dir?.customers.find((c) => c.phone === cleanPhone(order?.customer_phone || customer.phone));
  async function saveCustomer() {
    if (!order) return;
    const digits = customer.phone.replace(/\D/g, '');
    if (digits && digits.length < 10) { toast.error('Enter a 10-digit phone number'); return; }
    if (!digits && !customer.name.trim()) return;
    try {
      const res = await posApi<{ order: OrderRow }>(`/api/pos/orders/${order.id}`, {
        method: 'PATCH', body: JSON.stringify({ action: 'update', customer_name: customer.name || undefined, customer_phone: digits || undefined }),
      });
      setOrder(res.order); setCustomer({ name: '', phone: '' }); toast.success('Customer saved on this bill');
    } catch (e) { onError(e); }
  }

  if (wide) return (
    <main className="h-[100dvh] flex flex-col bg-stone-50 overflow-hidden">
      <header className="shrink-0 bg-white border-b px-3 py-2 flex items-center gap-2">
        <button onClick={() => onBack()} className="p-2" aria-label="Back to tables"><ArrowLeft className="w-5 h-5" /></button>
        <h1 className="font-bold text-lg truncate flex-1">{title}{order && <span className="text-muted-foreground font-normal"> · Bill #{order.bill_no}</span>}
          {!onlineHint && <span className="ml-2 text-xs text-red-600 font-normal">Offline — orders save on this device</span>}</h1>
        <QuickNav compact onTables={() => onBack()} className="shrink-0" />
        {order && <Button size="sm" variant="outline" onClick={() => setMoving(true)} aria-label="Move table"><ArrowRightLeft className="w-4 h-4 mr-1" /> Move</Button>}
      </header>
      <div className="flex-1 min-h-0 grid grid-cols-[minmax(150px,13%)_minmax(0,1fr)_minmax(340px,32%)]">
        {/* Left: categories */}
        <nav className="border-r bg-white overflow-y-auto py-2" aria-label="Categories">
          {[{ id: 'all', name: 'All items' }, ...(menu?.categories ?? [])].map((c) => (
            <button key={c.id} onClick={() => { setCat(c.id); setQ(''); }}
              className={cn('w-full text-left px-3 py-2.5 text-sm border-l-4 leading-tight', cat === c.id ? 'border-primary bg-primary/10 font-semibold' : 'border-transparent hover:bg-stone-50')}>
              {c.name}
            </button>
          ))}
        </nav>
        {/* Middle: items */}
        <section className="min-w-0 overflow-y-auto">
          <div className="sticky top-0 z-10 bg-stone-50 p-3">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item / मराठी / code"
                className="w-full rounded-lg border bg-white pl-9 pr-8 py-2 text-sm" />
              {q && <button className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setQ('')} aria-label="Clear search"><X className="w-4 h-4" /></button>}
            </div>
          </div>
          {!menu && <p className="p-4 text-center text-muted-foreground text-sm">Loading menu…</p>}
          <div className="pb-4">{menuList('px-3 grid grid-cols-3 xl:grid-cols-4 gap-2')}</div>
        </section>
        {/* Right: customer · bill · send */}
        <aside className="border-l bg-white flex flex-col min-h-0">
          <div className={cn('shrink-0 p-3 border-b space-y-2', !order?.customer_phone && !customer.phone && 'bg-amber-50')}>
            {order?.customer_phone ? (
              <div className="text-sm">
                <p className="font-semibold">{order.customer_name || 'Customer'} · {order.customer_phone}</p>
                {knownCustomer && <p className="text-xs text-muted-foreground">Regular · {knownCustomer.visits} visit{knownCustomer.visits === 1 ? '' : 's'}{dir?.loyalty.enabled ? ` · 🎁 ${knownCustomer.balance} points` : ''}</p>}
                {knownCustomer && (knownCustomer.due ?? 0) > 0 && <p className="text-xs font-semibold text-red-700">⚠ Unpaid due ₹{Math.round(knownCustomer.due ?? 0).toLocaleString('en-IN')}</p>}
              </div>
            ) : (
              <>
                <p className="text-xs font-semibold text-amber-900">📱 Ask: “May I have your mobile number for points &amp; rewards?”</p>
                <TakeawayCustomer value={customer} onChange={setCustomer} />
                {order && (customer.phone || customer.name) && <Button size="sm" variant="outline" onClick={saveCustomer}>Save customer on this bill</Button>}
              </>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
            {loadingOrder && !order && <p className="text-sm text-muted-foreground">Loading order…</p>}
            {rounds.map(([round, lines]) => (
              <div key={round}>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase">KOT {round} · sent</p>
                {lines.map((l) => (
                  <div key={l.id} className="flex items-center gap-2 py-1 border-b last:border-0 text-sm">
                    <span className={cn('flex-1 min-w-0 truncate', l.kot_status === 'cancelled' && 'line-through text-muted-foreground')}>
                      {l.qty} × {l.name}{l.variation_name && l.variation_name !== 'Regular' ? ` (${l.variation_name})` : ''}
                    </span>
                    <span className={cn('text-[10px] px-2 py-0.5 rounded-full font-medium', STATUS_STYLE[l.kot_status])}>{l.kot_status}</span>
                    <span className="w-14 text-right">{l.kot_status === 'cancelled' ? '' : rupee(Number(l.price) * l.qty)}</span>
                  </div>
                ))}
              </div>
            ))}
            {cart.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold text-primary uppercase">New — not sent yet</p>
                {cart.map((l, idx) => (
                  <div key={idx} className="py-1.5 border-b last:border-0">
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1 shrink-0">
                        <button aria-label="Less" className="h-7 w-7 rounded-full border flex items-center justify-center"
                          onClick={() => setCart((c) => c.flatMap((x, i) => (i !== idx ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}><Minus className="w-3.5 h-3.5" /></button>
                        <span className="w-5 text-center font-bold text-sm">{l.qty}</span>
                        <button aria-label="More" className="h-7 w-7 rounded-full border flex items-center justify-center"
                          onClick={() => setCart((c) => c.map((x, i) => (i === idx ? { ...x, qty: Math.min(99, x.qty + 1) } : x)))}><Plus className="w-3.5 h-3.5" /></button>
                      </div>
                      <div className="flex-1 min-w-0 leading-tight text-sm">
                        <p className="font-medium truncate">{l.item.name}</p>
                        {(l.variation_name || l.addons.length > 0) && <p className="text-xs text-muted-foreground truncate">{[l.variation_name, l.addons.map((a) => a.name).join(', ')].filter(Boolean).join(' · ')}</p>}
                      </div>
                      <span className="text-sm w-14 text-right">{rupee(l.unit * l.qty)}</span>
                      <button aria-label={`Note for ${l.item.name}`} onClick={() => setNoteOpen((n) => (n === idx ? null : idx))}
                        className={cn('h-7 w-7 rounded-full flex items-center justify-center', l.note ? 'bg-amber-100 text-amber-800' : 'text-muted-foreground')}><StickyNote className="w-3.5 h-3.5" /></button>
                      <button aria-label={`Remove ${l.item.name}`} onClick={() => setCart((c) => c.filter((_, i) => i !== idx))}
                        className="h-7 w-7 rounded-full flex items-center justify-center text-red-600"><X className="w-3.5 h-3.5" /></button>
                    </div>
                    {(noteOpen === idx || l.note) && (
                      <input autoFocus={noteOpen === idx} className="mt-1 w-full rounded border px-2 py-1 text-sm" placeholder="Note for kitchen" maxLength={200}
                        value={l.note} onChange={(e) => setCart((c) => c.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x)))} />
                    )}
                  </div>
                ))}
              </div>
            )}
            {!order && !cart.length && !loadingOrder && <p className="text-sm text-muted-foreground text-center pt-8">Tap items on the left to start the order.</p>}
          </div>
          <div className="shrink-0 border-t p-3 space-y-2">
            {order && <div className="flex justify-between text-sm"><span>Bill so far</span><span className="font-semibold">{rupee(order.total)}</span></div>}
            {cart.length > 0 && <div className="flex justify-between text-sm"><span>New items</span><span className="font-semibold">{rupee(cartTotal)}</span></div>}
            <Button className="w-full h-12 text-base" disabled={sending || !cart.length} onClick={sendKot}>
              <ChefHat className="w-5 h-5 mr-2" /> {sending ? 'Sending…' : cart.length ? `Send KOT · ${cartCount} item${cartCount > 1 ? 's' : ''}` : 'Send KOT'}
            </Button>
            {order && (
              <Button variant="outline" className="w-full h-11" onClick={() => setSettling(true)}><Receipt className="w-4 h-4 mr-1" /> Bill · {rupee(order.total)}</Button>
            )}
          </div>
        </aside>
      </div>
      {dialogs}
    </main>
  );

  return (
    <main className="min-h-screen bg-stone-50 pb-28">
      <header className="sticky top-0 z-20 bg-white border-b px-3 py-3 flex items-center gap-2">
        <button onClick={() => onBack()} className="p-2"><ArrowLeft className="w-5 h-5" /></button>
        <div className="flex-1 min-w-0">
          <h1 className="font-bold truncate">{title}{order && <span className="text-muted-foreground font-normal"> · Bill #{order.bill_no}</span>}</h1>
          {!onlineHint && <p className="text-xs text-red-600">Offline — new orders will be saved on this phone</p>}
        </div>
        <QuickNav compact onTables={() => onBack()} className="shrink-0" />
        {order && (
          <Button size="sm" variant="outline" onClick={() => setMoving(true)} aria-label="Move table"><ArrowRightLeft className="w-4 h-4" /></Button>
        )}
        {order && (
          <Button size="sm" onClick={() => setSettling(true)}><Receipt className="w-4 h-4 mr-1" /> Bill {rupee(order.total)}</Button>
        )}
      </header>

      {/* Existing order */}
      {loadingOrder && !order && <p className="p-4 text-sm text-muted-foreground">Loading order…</p>}
      {order && (
        <section className="m-3 rounded-xl bg-white border p-3">
          {rounds.map(([round, lines]) => (
            <div key={round} className="mb-2 last:mb-0">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase">KOT {round}</p>
              {lines.map((l) => (
                <div key={l.id} className="flex items-center gap-2 py-1.5 border-b last:border-0">
                  <div className="flex-1 min-w-0">
                    <p className={cn('text-sm', l.kot_status === 'cancelled' && 'line-through text-muted-foreground')}>
                      {l.qty} × {l.name}{l.variation_name ? ` (${l.variation_name})` : ''}
                      {(() => { const mr = menu?.items.find((m) => m.id === l.menu_item_id)?.name_mr; return mr ? <span className="block text-xs text-stone-600">{mr}</span> : null; })()}
                    </p>
                    {(l.addons.length > 0 || l.note) && (
                      <p className="text-xs text-muted-foreground truncate">{[l.addons.map((a) => a.name).join(', '), l.note].filter(Boolean).join(' · ')}</p>
                    )}
                  </div>
                  <span className={cn('text-[10px] px-2 py-0.5 rounded-full font-medium', STATUS_STYLE[l.kot_status])}>{l.kot_status}</span>
                  {l.kot_status === 'ready' && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => itemAction(l.id, 'served')}>Served</Button>}
                  {['new', 'preparing'].includes(l.kot_status) && (
                    <button className="p-1 text-red-500" onClick={() => { const why = prompt(`Why remove ${l.name}?`); if (why?.trim()) itemAction(l.id, 'cancelled', why.trim()); }}><Trash2 className="w-4 h-4" /></button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </section>
      )}

      {/* Menu */}
      <div className="sticky top-[57px] z-10 bg-stone-50 pt-2 pb-2 px-3 space-y-2">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item / मराठी / code"
            className="w-full rounded-lg border bg-white pl-9 pr-8 py-2 text-sm" />
          {q && <button className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setQ('')}><X className="w-4 h-4" /></button>}
        </div>
        <div className="flex gap-2 overflow-x-auto no-scrollbar">
          <Chip active={cat === 'all'} onClick={() => setCat('all')}>All</Chip>
          {menu?.categories.map((c) => <Chip key={c.id} active={cat === c.id} onClick={() => setCat(c.id)}>{c.name}</Chip>)}
        </div>
      </div>

      {!menu && <p className="p-4 text-center text-muted-foreground text-sm">Loading menu…</p>}
      {menuList('px-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2')}

      {/* Cart bar → review screen (captain repeats the order to the customer before it goes to the kitchen) */}
      {cart.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-30 bg-white border-t p-3">
          <Button className="w-full h-12 text-base" onClick={() => setShowCart(true)}>
            Review order · {cartCount} item{cartCount > 1 ? 's' : ''} · {rupee(cartTotal)}
          </Button>
        </div>
      )}

      <Dialog open={showCart} onOpenChange={setShowCart}>
        {/* Fits one screen: header and buttons stay put; only a long item list scrolls inside. */}
        <DialogContent className="flex flex-col gap-2 p-3 sm:p-4 max-h-[96dvh] h-auto">
          <DialogHeader className="space-y-0 text-left">
            <DialogTitle className="text-base">Confirm order · {title}</DialogTitle>
            <p className="text-xs text-muted-foreground">Read it back to the customer, then send.</p>
          </DialogHeader>
          <ul className="divide-y overflow-y-auto min-h-0 flex-1 -mx-1 px-1">
            {cart.map((l, idx) => (
              <li key={idx} className="py-1.5">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 shrink-0">
                    <button aria-label="Less" className="h-8 w-8 rounded-full border flex items-center justify-center"
                      onClick={() => setCart((c) => c.flatMap((x, i) => (i !== idx ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}><Minus className="w-4 h-4" /></button>
                    <span className="w-6 text-center font-bold">{l.qty}</span>
                    <button aria-label="More" className="h-8 w-8 rounded-full border flex items-center justify-center"
                      onClick={() => setCart((c) => c.map((x, i) => (i === idx ? { ...x, qty: Math.min(99, x.qty + 1) } : x)))}><Plus className="w-4 h-4" /></button>
                  </div>
                  <div className="flex-1 min-w-0 leading-tight">
                    <p className="text-sm font-semibold truncate">{l.item.name}{l.item.name_mr && <span className="font-normal text-stone-600"> · {l.item.name_mr}</span>}</p>
                    {(l.variation_name || l.addons.length > 0) && (
                      <p className="text-xs truncate">
                        {l.variation_name && <span className={cn(l.variation_name !== 'Regular' && 'font-semibold text-red-700')}>{l.variation_name}</span>}
                        {l.addons.length > 0 && <span className="text-muted-foreground">{l.variation_name ? ' · ' : ''}+ {l.addons.map((a) => a.name).join(', ')}</span>}
                      </p>
                    )}
                  </div>
                  <span className="text-sm font-medium shrink-0">{rupee(l.unit * l.qty)}</span>
                  <button aria-label={`Note for ${l.item.name}`} onClick={() => setNoteOpen((n) => (n === idx ? null : idx))}
                    className={cn('h-8 w-8 rounded-full flex items-center justify-center shrink-0', l.note ? 'bg-amber-100 text-amber-800' : 'text-muted-foreground')}><StickyNote className="w-4 h-4" /></button>
                  <button aria-label={`Remove ${l.item.name}`} onClick={() => setCart((c) => c.filter((_, i) => i !== idx))}
                    className="h-8 w-8 rounded-full flex items-center justify-center text-red-600 shrink-0"><X className="w-4 h-4" /></button>
                </div>
                {(noteOpen === idx || l.note) && (
                  <input autoFocus={noteOpen === idx} className="mt-1 w-full rounded border px-2 py-1 text-sm" placeholder="Note for kitchen (e.g. less spicy)" maxLength={200}
                    value={l.note} onChange={(e) => setCart((c) => c.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x)))} />
                )}
              </li>
            ))}
          </ul>
          <div className="shrink-0 space-y-2 border-t pt-2">
            <div className="flex justify-between text-base font-bold">
              <span>{cartCount} item{cartCount === 1 ? '' : 's'}{order ? <span className="text-xs font-normal text-muted-foreground"> · add-on to bill #{order.bill_no}</span> : null}</span>
              <span>{rupee(cartTotal)}</span>
            </div>
            {needsCustomer && <TakeawayCustomer value={customer} onChange={setCustomer} />}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" className="h-12" onClick={() => setShowCart(false)}><Plus className="w-4 h-4 mr-1" /> Add more</Button>
              <Button className="h-12" disabled={sending || !cart.length} onClick={sendKot}>
                <ChefHat className="w-4 h-4 mr-1" /> {sending ? 'Sending…' : 'Confirm & send'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {dialogs}
    </main>
  );
}

/** Laptop / landscape tablet: three-column order screen (categories · items · bill). */
function useWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const on = () => setWide(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick}
      className={cn('shrink-0 rounded-full px-3 py-1.5 text-sm border', active ? 'bg-primary text-primary-foreground border-primary' : 'bg-white')}>
      {children}
    </button>
  );
}

/* ───────────────────────── Settle bill ───────────────────────── */

function SettleDialog({ open, order, bill, tableName, onClose, onDone, onError, onChanged }: {
  open: boolean; order: OrderRow; bill: BillSettings; tableName?: string;
  onClose: () => void; onDone: (closed: boolean) => void; onError: (e: unknown) => void; onChanged: () => Promise<void> | void;
}) {
  const [qtyBusy, setQtyBusy] = useState<string | null>(null);
  const [askedPhone, setAskedPhone] = useState(false);
  /** Final +/− on the bill. Fewer asks for a reason; the removed part is kept as a cancelled line. */
  async function changeQty(l: OrderItemRow, qty: number) {
    let reason: string | undefined;
    if (qty < l.qty) {
      const r = prompt(`Why remove ${l.qty - qty} × ${l.name}?`);
      if (!r?.trim()) return;
      reason = r.trim();
    }
    setQtyBusy(l.id);
    try {
      const res = await posApi<{ order_cancelled?: boolean }>(`/api/pos/order-items/${l.id}`, { method: 'PATCH', body: JSON.stringify({ qty, reason }) });
      if (res.order_cancelled) { toast.success('All items removed — bill cancelled, table is free'); onDone(true); return; }
      await onChanged();
    } catch (e) { onError(e); } finally { setQtyBusy(null); }
  }
  const [paid, setPaid] = useState<OrderRow | null>(null);
  const [discount, setDiscount] = useState('0');
  const [mode, setMode] = useState<PaymentMode>('upi');
  const [cash, setCash] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [redeem, setRedeem] = useState(0);
  const [loyaltyResult, setLoyaltyResult] = useState<{ name: string; earned: number; redeemed: number; balance: number } | null>(null);
  const [newRewards, setNewRewards] = useState<CustomerReward[]>([]);
  const [given, setGiven] = useState<Set<string>>(new Set());
  const [ms, setMs] = useState<{ progress: MilestoneProgress[]; pending: CustomerReward[] } | null>(null);
  const dir = useCustomers();

  useEffect(() => {
    if (!open) return;
    setPaid(null); setRedeem(0); setLoyaltyResult(null); setNewRewards([]); setGiven(new Set());
    setDiscount(String(order.discount ?? 0)); setName(order.customer_name ?? ''); setPhone(order.customer_phone ?? '');
    setMode(order.source === 'zomato' || order.source === 'swiggy' ? 'online' : 'upi'); setCash('');
    // Only reset when the dialog opens — background refreshes of the order must not wipe the form.
  }, [open, order.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const subtotal = Number(order.subtotal);
  const disc = Math.min(Math.max(Number(discount) || 0, 0), subtotal);
  const cfg = dir?.loyalty;
  const known = dir?.customers.find((c) => c.phone === cleanPhone(phone));
  const knownId = known?.id;
  useEffect(() => {
    setMs(null);
    if (!open || !knownId) return;
    let live = true;
    posApi<{ progress: MilestoneProgress[]; pending: CustomerReward[] }>(`/api/pos/customers/${knownId}/rewards`).then((r) => live && setMs(r)).catch(() => {});
    return () => { live = false; };
  }, [open, knownId]);
  async function giveReward(customerId: string, rw: CustomerReward) {
    try {
      await posApi(`/api/pos/customers/${customerId}/rewards`, { method: 'POST', body: JSON.stringify({ reward_id: rw.id }) });
      setGiven((g) => new Set(g).add(rw.id)); toast.success(`Marked given: ${rw.reward}`);
    } catch (e) { onError(e); }
  }
  const maxPts = cfg && known ? maxRedeemPoints(cfg, subtotal, disc, known.balance) : 0;
  const usePts = Math.min(redeem, maxPts);
  const redeemRs = cfg && usePts > 0 ? pointsToRupees(cfg, usePts) : 0;
  const total = Math.round((subtotal - disc - redeemRs) * 100) / 100;
  const cashN = Number(cash) || 0;
  const willEarn = cfg && cleanPhone(phone) ? earnPoints(cfg, { subtotal, discount: disc, total }) : 0;

  async function settle() {
    if (phone && phone.replace(/\D/g, '').length < 10) { toast.error('Enter a 10-digit phone number or leave it blank'); return; }
    // Not mandatory, but always ask once before closing a bill without a number.
    if (!phone.trim() && !askedPhone && mode !== 'due') {
      setAskedPhone(true);
      toast('📱 Ask the customer for their mobile number — or tap again to continue without it');
      document.getElementById('settle-customer')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (mode === 'due' && (!name.trim() || phone.replace(/\D/g, '').length < 10)) { toast.error('For a due bill, enter the customer’s name and mobile number'); return; }
    setBusy(true);
    try {
      const res = await posApi<{ order: OrderRow; loyalty: typeof loyaltyResult; rewards?: CustomerReward[] }>(`/api/pos/orders/${order.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'settle', payment_mode: mode, discount: disc, customer_name: name, customer_phone: phone, redeem_points: usePts,
          cash_amount: mode === 'split' ? cashN : undefined, upi_amount: mode === 'split' ? Math.round((total - cashN) * 100) / 100 : undefined,
        }),
      });
      setPaid(res.order); setLoyaltyResult(res.loyalty); setNewRewards(res.rewards ?? []);
      forgetCustomers(); // balances changed
    } catch (e) { onError(e); } finally { setBusy(false); }
  }

  async function cancelOrder() {
    const reason = prompt('Reason for cancelling this order?');
    if (!reason?.trim()) return;
    setBusy(true);
    try {
      await posApi(`/api/pos/orders/${order.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'cancel', reason }) });
      toast.success('Order cancelled');
      onDone(true);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }

  const lines = (order.order_items ?? []).filter((l) => l.kot_status !== 'cancelled');

  if (paid) {
    const link = whatsappLink(phone, billText(paid, bill, window.location.origin, loyaltyResult));
    return (
      <Dialog open={open} onOpenChange={(o) => !o && onDone(true)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Bill #{paid.bill_no} {paid.payment_mode === 'due' ? 'saved as DUE' : 'paid'} · {rupee(Number(paid.total))}</DialogTitle></DialogHeader>
          {paid.payment_mode === 'due' && <p className="text-sm rounded-lg bg-red-50 text-red-800 px-3 py-2">Added to the <b>Dues</b> list under {paid.customer_name}. Collect it from Dues when they pay.</p>}
          {newRewards.map((rw) => (
            <div key={rw.id} className="rounded-lg bg-green-50 border border-green-300 px-3 py-2 text-sm flex items-center justify-between gap-2">
              <span>🎉 <b>{rw.rule_name}</b> unlocked — {rw.reward}</span>
              {given.has(rw.id) ? <span className="text-xs text-green-700">Given ✓</span>
                : <Button size="sm" className="h-8" onClick={() => paid.customer_id && giveReward(paid.customer_id, rw)}>Give now</Button>}
            </div>
          ))}
          <p className="text-sm text-muted-foreground">{tableName ? `Table ${tableName} is now free.` : 'Order closed.'}</p>
          {loyaltyResult && (
            <p className="text-sm rounded-lg bg-amber-50 px-3 py-2">
              🎁 {loyaltyResult.redeemed > 0 && `Used ${loyaltyResult.redeemed} pts · `}Earned <b>{loyaltyResult.earned}</b> pts · Balance <b>{loyaltyResult.balance}</b>
            </p>
          )}
          <input className="rounded-lg border px-3 py-2 text-sm" placeholder="Customer WhatsApp number" inputMode="numeric"
            value={phone} onChange={(e) => setPhone(e.target.value)} />
          {link ? (
            <a href={link} target="_blank" rel="noopener noreferrer"
              className="h-12 rounded-md bg-green-600 text-white font-semibold flex items-center justify-center">
              Send bill on WhatsApp
            </a>
          ) : (
            <p className="text-xs text-muted-foreground">Enter a 10-digit number to send the bill on WhatsApp.</p>
          )}
          <Button variant="outline" className="h-12" onClick={() => onDone(true)}>Done</Button>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Bill #{order.bill_no}</DialogTitle></DialogHeader>
        <div className="text-sm space-y-1">
          {lines.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" aria-label={`One less ${l.name}`} disabled={qtyBusy === l.id} onClick={() => changeQty(l, l.qty - 1)}
                  className="h-8 w-8 rounded-full border flex items-center justify-center disabled:opacity-40"><Minus className="w-4 h-4" /></button>
                <span className="w-6 text-center font-bold">{l.qty}</span>
                <button type="button" aria-label={`One more ${l.name}`} disabled={qtyBusy === l.id} onClick={() => changeQty(l, l.qty + 1)}
                  className="h-8 w-8 rounded-full border flex items-center justify-center disabled:opacity-40"><Plus className="w-4 h-4" /></button>
              </div>
              <span className="flex-1 min-w-0 leading-tight">{l.name}{l.variation_name && l.variation_name !== 'Regular' ? ` (${l.variation_name})` : ''}{l.addons.length ? <span className="text-muted-foreground"> + {l.addons.map((a) => a.name).join(', ')}</span> : ''}</span>
              <span className="shrink-0">{rupee(Number(l.price) * l.qty)}</span>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Use − / + to correct quantities before payment. Removing asks for a reason.</p>
          <div className="flex justify-between border-t pt-2 font-medium"><span>Subtotal</span><span>{rupee(subtotal)}</span></div>
          <div className="flex justify-between items-center"><span>Discount ₹</span>
            <input className="w-24 rounded border px-2 py-1 text-right" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
          </div>
          {redeemRs > 0 && <div className="flex justify-between text-green-700"><span>Points used ({usePts})</span><span>−{rupee(redeemRs)}</span></div>}
          <div className="flex justify-between text-lg font-bold"><span>Total</span><span>{rupee(total)}</span></div>
        </div>

        <div id="settle-customer" className={cn('rounded-lg p-2 -mx-2 space-y-1', !phone.trim() && (askedPhone ? 'bg-amber-100 ring-2 ring-amber-400' : 'bg-amber-50'))}>
          {!phone.trim() && <p className="text-xs font-semibold text-amber-900">📱 Ask: “May I have your mobile number for points &amp; rewards?”</p>}
          <CustomerPicker name={name} phone={phone} customers={dir?.customers} showBalance={!!cfg?.enabled}
            onChange={(v) => { setName(v.name); setPhone(v.phone); setRedeem(0); }} />
        </div>

        {cfg?.enabled && known && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span>🎁 <b>{known.balance}</b> points available</span>
              {maxPts > 0 ? (
                usePts > 0
                  ? <button className="text-xs underline" onClick={() => setRedeem(0)}>Don’t use</button>
                  : <Button size="sm" className="h-8" onClick={() => setRedeem(maxPts)}>Use {maxPts} pts (−{rupee(pointsToRupees(cfg, maxPts))})</Button>
              ) : (
                <span className="text-xs text-muted-foreground">{subtotal < cfg.redeem_min_core ? `Usable on bills of ${rupee(cfg.redeem_min_core)}+` : 'Not usable on this bill'}</span>
              )}
            </div>
            {usePts > 0 && (
              <div className="flex items-center gap-2 mt-2">
                <span className="text-xs">Points to use</span>
                <input className="w-20 rounded border px-2 py-1 text-right" inputMode="numeric" value={usePts}
                  onChange={(e) => setRedeem(Math.max(0, Math.floor(Number(e.target.value) || 0)))} />
                <span className="text-xs text-muted-foreground">max {maxPts}</span>
              </div>
            )}
          </div>
        )}
        {known && ms && (ms.pending.length > 0 || ms.progress.length > 0) && (
          <div className="rounded-lg border border-green-200 bg-green-50/60 px-3 py-2 text-sm space-y-1">
            {ms.pending.map((rw) => (
              <div key={rw.id} className="flex items-center justify-between gap-2">
                <span>🎁 Reward waiting: <b>{rw.reward}</b></span>
                {given.has(rw.id) ? <span className="text-xs text-green-700">Given ✓</span>
                  : <Button size="sm" variant="outline" className="h-8" onClick={() => giveReward(known.id, rw)}>Give now</Button>}
              </div>
            ))}
            {ms.progress.map((p) => (
              <p key={p.rule.id} className="text-xs text-muted-foreground">
                {p.rule.name}: <b className="text-foreground">{Math.min(p.count, p.rule.visits)}/{p.rule.visits}</b> visits ({describeRule(p.rule)}) → {p.rule.midway_at ? `${p.rule.midway_at}th: ${p.rule.midway_reward}, ${p.rule.visits}th: ${p.rule.reward}` : p.rule.reward}. {p.rule.min_bill ? `A ₹${p.rule.min_bill}+ bill counts as today’s visit.` : 'This bill counts as a visit.'}
              </p>
            ))}
          </div>
        )}
        {cfg?.enabled && willEarn > 0 && <p className="text-xs text-muted-foreground -mt-1">Customer will earn {willEarn} points on this bill.</p>}

        <div className={cn('grid gap-2', AGGREGATORS_IN_POS || order.source === 'zomato' || order.source === 'swiggy' ? 'grid-cols-5' : 'grid-cols-4')}>
          {((AGGREGATORS_IN_POS || order.source === 'zomato' || order.source === 'swiggy' ? ['cash', 'upi', 'split', 'online', 'due'] : ['cash', 'upi', 'split', 'due']) as PaymentMode[]).map((m) => (
            <button key={m} onClick={() => setMode(m)}
              className={cn('rounded-lg border py-3 text-sm font-medium capitalize', mode === m ? (m === 'due' ? 'bg-red-600 text-white border-red-600' : 'bg-primary text-primary-foreground border-primary') : 'bg-white')}>
              {m === 'online' ? 'Zomato/Swiggy' : m === 'upi' ? 'UPI' : m === 'due' ? 'Due' : m}
            </button>
          ))}
        </div>
        {mode === 'due' && <p className="text-xs text-red-700 -mt-1">Customer pays later. Name and mobile number are required. The table is freed and the bill goes to the Dues list.</p>}
        {mode === 'split' && (
          <div className="flex items-center gap-2 text-sm">
            <span>Cash ₹</span>
            <input className="w-24 rounded border px-2 py-1" inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} />
            <span className="text-muted-foreground">UPI {rupee(Math.max(0, total - cashN))}</span>
          </div>
        )}

        <Button className="h-12" disabled={busy || lines.length === 0 || (mode === 'split' && (cashN <= 0 || cashN >= total))} onClick={settle}>
          {busy ? 'Saving…' : mode === 'due' ? `Save as due · ${rupee(total)}` : !phone.trim() && askedPhone ? `Continue without number · ${rupee(total)}` : `Mark paid · ${rupee(total)}`}
        </Button>
        <button className="text-sm text-red-600" disabled={busy} onClick={cancelOrder}>Cancel whole order</button>
      </DialogContent>
    </Dialog>
  );
}

/** Minutes the table has been occupied (since the first KOT). */
function TableTimer({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const m = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60000));
  return <span className={cn('text-[10px] font-medium', m >= 90 ? 'text-red-600' : 'text-stone-500')}>⏱ {m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`}</span>;
}

function TakeawayCustomer({ value, onChange }: { value: { name: string; phone: string }; onChange: (v: { name: string; phone: string }) => void }) {
  const dir = useCustomers();
  return <CustomerPicker name={value.name} phone={value.phone} customers={dir?.customers} showBalance={!!dir?.loyalty.enabled} onChange={onChange} />;
}
