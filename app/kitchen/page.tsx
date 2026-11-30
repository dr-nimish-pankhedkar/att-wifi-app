'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Check, CloudOff, LogOut, VolumeX } from 'lucide-react';
import PosLogin from '@/components/pos/PosLogin';
import QuickNav from '@/components/pos/QuickNav';
import { usePosLive } from '@/lib/pos/useLive';
import { cn } from '@/lib/utils';
import { getSession, isNetworkError, posApi, SessionExpired, setSession, type StoredSession } from '@/lib/pos/client';
import { SOURCE_LABEL, type KotStatus, type OrderSource } from '@/lib/pos/types';

interface TicketItem { id: string; name: string; variation_name: string | null; addons: { name: string }[]; qty: number; note: string | null; kot_status: KotStatus; ready_at?: string | null }
interface Ticket { key: string; order_id: string; bill_no: number; source: OrderSource; table: string | null; customer_name: string | null; round: number; created_at: string; items: TicketItem[] }

const FALLBACK_POLL_MS = 6000;

// One shared AudioContext. Browsers start it "suspended" until the first touch on the page;
// any tap anywhere (e.g. "Start preparing") unlocks it for the rest of the session.
let audioCtx: AudioContext | null = null;
function ctx(): AudioContext | null {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch { return null; }
}
const soundOn = () => audioCtx?.state === 'running';

/** Everything goes through a compressor so the sounds play as loud as the speaker allows. */
function out(c: AudioContext) {
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -20; comp.knee.value = 0; comp.ratio.value = 12; comp.attack.value = 0.002; comp.release.value = 0.2;
  const master = c.createGain(); master.gain.value = 1.6;
  comp.connect(master); master.connect(c.destination);
  return comp;
}

/** NEW KOT — a loud ringing bell, struck three times (ding… ding… ding…), about 3 seconds. */
function bell() {
  const c = ctx(); if (!c) return;
  const dest = out(c);
  const partials = [[1, 1], [2.76, 0.6], [5.4, 0.4], [8.93, 0.25]]; // bell overtones
  [0, 0.9, 1.8].forEach((at) => {
    const t = c.currentTime + at;
    for (const [mult, amp] of partials) {
      const o = c.createOscillator(); const g = c.createGain();
      o.type = 'sine'; o.frequency.value = 830 * mult;
      o.connect(g); g.connect(dest);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(amp, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      o.start(t); o.stop(t + 1.45);
    }
  });
}

/** LATE KOT — a completely different sound: an old-phone style "brrring-brrring" ring, twice, about 4 seconds. */
function lateRing() {
  const c = ctx(); if (!c) return;
  const dest = out(c);
  [0, 2].forEach((at) => {
    const t0 = c.currentTime + at;
    const o1 = c.createOscillator(); const o2 = c.createOscillator(); const g = c.createGain();
    o1.type = 'square'; o2.type = 'square'; o1.frequency.value = 440; o2.frequency.value = 480;
    o1.connect(g); o2.connect(g); g.connect(dest);
    g.gain.setValueAtTime(0, t0);
    for (let k = 0; k < 24; k++) { // 20 Hz flutter for 1.2 s = the "brrr" of a phone bell
      g.gain.setValueAtTime(0.35, t0 + k * 0.05);
      g.gain.setValueAtTime(0, t0 + k * 0.05 + 0.025);
    }
    o1.start(t0); o2.start(t0); o1.stop(t0 + 1.25); o2.stop(t0 + 1.25);
  });
}

const beep = bell;
const alarm = lateRing;

function minutesSince(iso: string, now: number) { return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000)); }

export default function KitchenPage() {
  const [session, setSess] = useState<StoredSession | null>(null);
  const [booted, setBooted] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [alertMin, setAlertMin] = useState(20);
  const seen = useRef<Set<string> | null>(null);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);

  useEffect(() => { setSess(getSession()); setBooted(true); }, []);

  const load = useCallback(async () => {
    try {
      const res = await posApi<{ tickets: Ticket[]; alert_minutes?: number }>('/api/pos/kitchen');
      if (res.alert_minutes) setAlertMin(res.alert_minutes);
      const fresh = res.tickets.filter((t) => t.items.some((i) => i.kot_status === 'new'));
      if (seen.current) {
        if (fresh.some((t) => !seen.current!.has(t.key))) beep();
      }
      seen.current = new Set(res.tickets.map((t) => t.key));
      setTickets(res.tickets); setOnline(true);
    } catch (e) {
      if (e instanceof SessionExpired) setSess(null);
      else if (isNetworkError(e)) setOnline(false);
      else toast.error((e as Error).message);
    }
  }, []);

  const live = !!session;

  // Keep the screen on for as long as the kitchen board is open — no "start shift" tap needed.
  const keepAwake = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const nav = navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void>; addEventListener?: (e: string, f: () => void) => void }> } };
      if (!nav.wakeLock || wakeLock.current) return;
      const lock = await nav.wakeLock.request('screen');
      wakeLock.current = lock;
      lock.addEventListener?.('release', () => { wakeLock.current = null; });
    } catch { /* not supported, or the browser wants a tap first — retried on the next tap */ }
  }, []);

  useEffect(() => {
    if (!live) return;
    load();
    keepAwake();
    ctx();
    setTimeout(() => setAudioReady(soundOn()), 300);
    const clock = setInterval(() => { setNow(Date.now()); keepAwake(); setAudioReady(soundOn()); }, 15000);
    const vis = () => { if (document.visibilityState === 'visible') { keepAwake(); load(); } };
    const touch = () => { ctx(); keepAwake(); setTimeout(() => setAudioReady(soundOn()), 50); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    return () => {
      clearInterval(clock);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      wakeLock.current?.release().catch(() => {}); wakeLock.current = null;
    };
  }, [live, load, keepAwake]);

  usePosLive(load, live, FALLBACK_POLL_MS);

  // Late KOT: ring once the moment a KOT crosses the alert time, then every 5 minutes while any KOT is still late.
  const lateKeys = tickets.filter((t) => t.items.some((i) => i.kot_status === 'new' || i.kot_status === 'preparing') && minutesSince(t.created_at, now) >= alertMin).map((t) => t.key);
  const lateCount = lateKeys.length;
  const lateSig = lateKeys.join('|');
  const lastRing = useRef(0);
  const rungFor = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!live) return;
    const keys = lateSig ? lateSig.split('|') : [];
    rungFor.current = new Set([...rungFor.current].filter((k) => keys.includes(k)));
    if (!keys.length) return;
    const newlyLate = keys.some((k) => !rungFor.current.has(k));
    if (newlyLate || Date.now() - lastRing.current >= 5 * 60_000) {
      lastRing.current = Date.now();
      keys.forEach((k) => rungFor.current.add(k));
      alarm();
    }
  }, [now, lateSig, live]);

  /** Tick / untick one item while preparing. When every item is ticked the ticket moves to Ready by itself. */
  async function toggleItem(i: TicketItem) {
    const to: KotStatus = i.kot_status === 'ready' ? 'preparing' : 'ready';
    setTickets((cur) => cur.map((x) => ({ ...x, items: x.items.map((y) => (y.id === i.id ? { ...y, kot_status: to, ready_at: to === 'ready' ? new Date().toISOString() : null } : y)) })));
    try { await posApi(`/api/pos/order-items/${i.id}`, { method: 'PATCH', body: JSON.stringify({ kot_status: to }) }); }
    catch (e) { toast.error((e as Error).message); load(); }
  }

  async function tickAll(t: Ticket) {
    const todo = t.items.filter((i) => i.kot_status === 'preparing' || i.kot_status === 'new');
    await Promise.all(todo.map((i) => toggleItem(i)));
  }

  async function move(t: Ticket, kot_status: 'preparing' | 'ready' | 'served') {
    setTickets((cur) => cur.map((x) => x.key !== t.key ? x : {
      ...x, items: x.items.map((i) => ({ ...i, kot_status: (kot_status === 'served' ? (i.kot_status === 'ready' ? 'served' : i.kot_status) : kot_status) as KotStatus })),
    }).filter((x) => x.items.some((i) => i.kot_status !== 'served')));
    try { await posApi('/api/pos/kitchen', { method: 'POST', body: JSON.stringify({ order_id: t.order_id, round: t.round, kot_status }) }); }
    catch (e) { toast.error((e as Error).message); }
    load();
  }

  if (!booted) return null;
  if (!session) return <PosLogin title="Kitchen" subtitle="Enter your PIN to open the order board" onLogin={setSess} />;

  const cols: { key: 'new' | 'preparing' | 'ready'; label: string }[] = [
    { key: 'new', label: 'New' }, { key: 'preparing', label: 'Preparing' }, { key: 'ready', label: 'Ready' },
  ];
  const stageOf = (t: Ticket): 'new' | 'preparing' | 'ready' =>
    t.items.some((i) => i.kot_status === 'new') ? 'new' : t.items.some((i) => i.kot_status === 'preparing') ? 'preparing' : 'ready';

  return (
    <main className="min-h-screen bg-stone-900 text-white">
      <header className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <div className="flex items-center gap-3">
          <h1 className="font-bold text-lg">Kitchen orders</h1>
          <QuickNav dark />
        </div>
        <div className="flex items-center gap-3 text-sm">
          {lateCount > 0 && <span className="rounded-full bg-red-600 px-3 py-1 font-bold animate-pulse">⏰ {lateCount} late (over {alertMin} min)</span>}
          {!online && <span className="flex items-center gap-1 text-red-400"><CloudOff className="w-4 h-4" /> No internet — retrying</span>}
          <span className="text-white/50">{session.staff.name}</span>
          <button onClick={() => { if (confirm('Log out of this device? You will need a PIN to log in again.')) { setSession(null); setSess(null); } }}><LogOut className="w-5 h-5" /></button>
        </div>
      </header>

      {!audioReady && (
        <p role="status" className="flex items-center justify-center gap-2 bg-amber-500 text-black font-semibold px-4 py-2 text-sm">
          <VolumeX className="w-4 h-4" /> Sound is always on. The browser just needs one touch anywhere on this screen to start it.
        </p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3">
        {cols.map((c) => {
          const list = tickets.filter((t) => stageOf(t) === c.key);
          return (
            <section key={c.key}>
              <h2 className="text-sm font-semibold text-white/60 mb-2">{c.label} ({list.length})</h2>
              <div className="space-y-3">
                {list.map((t) => {
                  const mins = minutesSince(t.created_at, now);
                  const late = c.key !== 'ready' && mins >= alertMin;
                  const readyAt = t.items.map((i) => i.ready_at).filter(Boolean).sort().pop();
                  const took = readyAt ? Math.max(0, Math.round((new Date(readyAt).getTime() - new Date(t.created_at).getTime()) / 60000)) : null;
                  return (
                    <div key={t.key} className={cn('rounded-xl p-3 bg-white text-stone-900 border-l-8', late && 'ring-4 ring-red-500 animate-pulse',
                      c.key === 'new' && 'border-amber-500', c.key === 'preparing' && 'border-blue-500', c.key === 'ready' && 'border-green-500')}>
                      <div className="flex items-center justify-between">
                        <span className="text-xl font-extrabold">{t.table ?? SOURCE_LABEL[t.source]}</span>
                        {c.key === 'ready' && took !== null
                          ? <span className="text-sm font-semibold text-green-700">made in {took} min</span>
                          : <span className={cn('text-sm font-semibold', late ? 'text-white bg-red-600 rounded px-2' : mins >= alertMin * 0.75 ? 'text-red-600' : 'text-stone-500')}>{late ? '⏰ ' : ''}{mins} min</span>}
                      </div>
                      <p className="text-xs text-stone-500">#{t.bill_no}{t.round > 1 ? ` · add-on KOT ${t.round}` : ''}{t.customer_name ? ` · ${t.customer_name}` : ''}</p>
                      <ul className="mt-2 space-y-1">
                        {t.items.map((i) => {
                          const tickable = c.key !== 'new' && (i.kot_status === 'preparing' || i.kot_status === 'ready');
                          const done = i.kot_status === 'ready' || i.kot_status === 'served';
                          return (
                            <li key={i.id} className={cn('flex items-start gap-3 text-base', i.kot_status === 'served' && 'opacity-40', done && c.key === 'preparing' && 'text-stone-400')}>
                              {c.key !== 'new' && (
                                <button type="button" disabled={!tickable} onClick={() => toggleItem(i)}
                                  aria-label={done ? `Untick ${i.name}` : `Mark ${i.name} prepared`} aria-pressed={done}
                                  className={cn('shrink-0 w-11 h-11 rounded-full border-[3px] flex items-center justify-center transition-colors',
                                    done ? 'bg-green-600 border-green-600 text-white' : 'border-stone-400 bg-white active:bg-stone-100')}>
                                  {done && <Check className="w-6 h-6" strokeWidth={3} />}
                                </button>
                              )}
                              <div className={cn('pt-2 min-w-0', done && c.key === 'preparing' && 'line-through')}>
                                <span className="font-bold">{i.qty} ×</span> {i.name}{i.variation_name && i.variation_name !== 'Regular' ? <span className="font-bold text-red-700"> ({i.variation_name})</span> : ''}
                                {i.addons?.length > 0 && <div className="text-sm text-stone-600">+ {i.addons.map((a) => a.name).join(', ')}</div>}
                                {i.note && <div className="text-sm font-semibold text-amber-700">“{i.note}”</div>}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="mt-3">
                        {c.key === 'new' && <button className="w-full rounded-lg bg-blue-600 text-white font-bold py-3" onClick={() => move(t, 'preparing')}>Start preparing</button>}
                        {c.key === 'preparing' && (() => {
                          const live = t.items.filter((i) => i.kot_status !== 'served');
                          const doneN = live.filter((i) => i.kot_status === 'ready').length;
                          return (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-stone-600">{doneN}/{live.length} prepared · tick each item</span>
                              <button className="text-sm underline text-stone-600 px-2 py-2" onClick={() => tickAll(t)}>Tick all</button>
                            </div>
                          );
                        })()}
                        {c.key === 'ready' && <button className="w-full rounded-lg bg-stone-200 font-bold py-3" onClick={() => move(t, 'served')}>Picked up</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {tickets.length === 0 && <p className="text-center text-white/40 mt-10">No pending orders</p>}
    </main>
  );
}
