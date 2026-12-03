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

interface TicketItem { id: string; name: string; variation_name: string | null; addons: { name: string }[]; qty: number; note: string | null; kot_status: KotStatus; ready_at?: string | null; menu_items?: { name_mr: string | null } | null }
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

/** NEW KOT — a big electric "trrrring… trrrring" bell (like a school / shop-door bell), about 4 seconds. */
function bell() {
  const c = ctx(); if (!c) return;
  const dest = out(c);
  const partials: [number, number][] = [[1, 1], [2.32, 0.7], [4.25, 0.45], [6.8, 0.3]]; // bright metal bell
  const base = 1050;
  [[0, 1.7], [2.2, 1.7]].forEach(([at, len]) => {
    const t0 = c.currentTime + at;
    const strike = c.createGain(); strike.connect(dest);
    // clapper hits the bell ~18 times a second: sharp attack, quick decay, repeat
    strike.gain.setValueAtTime(0.0001, t0);
    for (let t = 0; t < len; t += 0.055) {
      strike.gain.setValueAtTime(0.9, t0 + t);
      strike.gain.exponentialRampToValueAtTime(0.25, t0 + t + 0.05);
    }
    strike.gain.setValueAtTime(0.9, t0 + len);
    strike.gain.exponentialRampToValueAtTime(0.0001, t0 + len + 0.6); // ring-out
    for (const [mult, amp] of partials) {
      const o = c.createOscillator(); const g = c.createGain();
      o.type = 'sine'; o.frequency.value = base * mult; g.gain.value = amp;
      o.connect(g); g.connect(strike);
      o.start(t0); o.stop(t0 + len + 0.65);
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

/* English / मराठी labels for the kitchen board (remembered per device). */
const TEXT = {
  en: {
    title: 'Kitchen orders', new: 'New', preparing: 'Preparing', ready: 'Ready',
    late: (n: number, m: number) => `⏰ ${n} late (over ${m} min)`, offline: 'No internet — retrying',
    sound: 'Sound is always on. The browser just needs one touch anywhere on this screen to start it.',
    madeIn: (n: number) => `made in ${n} min`, min: (n: number) => `${n} min`, addon: (r: number) => `add-on KOT ${r}`,
    start: 'Start preparing', progress: (d: number, t: number) => `${d}/${t} prepared · tick each item`, tickAll: 'Tick all',
    pickedUp: 'Picked up', empty: 'No pending orders', takeaway: 'Takeaway',
    logout: 'Log out of this device? You will need a PIN to log in again.',
    alertsOn: 'Rings even when app is closed ✓', alertsOff: 'Turn on ring when app is closed', alertsBlocked: 'Notifications are blocked — allow them in Chrome site settings',
    testSound: 'Test sounds', testClosed: 'Test closed-app ring',
  },
  mr: {
    title: 'किचन ऑर्डर्स', new: 'नवीन', preparing: 'बनत आहे', ready: 'तयार',
    late: (n: number, m: number) => `⏰ ${n} ऑर्डर उशीर (${m} मिनिटांपेक्षा जास्त)`, offline: 'इंटरनेट नाही — पुन्हा प्रयत्न सुरू',
    sound: 'आवाज नेहमी चालू आहे. सुरू होण्यासाठी स्क्रीनवर कुठेही एकदा टॅप करा.',
    madeIn: (n: number) => `${n} मिनिटांत तयार`, min: (n: number) => `${n} मि.`, addon: (r: number) => `जादा KOT ${r}`,
    start: 'बनवायला सुरुवात करा', progress: (d: number, t: number) => `${d}/${t} तयार · प्रत्येक पदार्थावर टिक करा`, tickAll: 'सगळे टिक करा',
    pickedUp: 'घेऊन गेले', empty: 'कोणतीही ऑर्डर बाकी नाही', takeaway: 'पार्सल',
    logout: 'या डिव्हाइसवरून लॉग आउट करायचे? पुन्हा लॉग इन करायला PIN लागेल.',
    alertsOn: 'अ‍ॅप बंद असतानाही रिंग वाजेल ✓', alertsOff: 'अ‍ॅप बंद असताना रिंग चालू करा', alertsBlocked: 'नोटिफिकेशन बंद आहेत — Chrome site settings मध्ये Allow करा',
    testSound: 'आवाज तपासा', testClosed: 'बंद अ‍ॅप रिंग तपासा',
  },
} as const;
type Lang = keyof typeof TEXT;

function minutesSince(iso: string, now: number) { return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000)); }

function b64ToBytes(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export default function KitchenPage() {
  const [session, setSess] = useState<StoredSession | null>(null);
  const [booted, setBooted] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [lang, setLangState] = useState<Lang>('en');
  useEffect(() => { try { if (localStorage.getItem('kitchen.lang') === 'mr') setLangState('mr'); } catch { /* storage blocked */ } }, []);
  const setLang = (l: Lang) => { setLangState(l); try { localStorage.setItem('kitchen.lang', l); } catch { /* ignore */ } };
  const tx = TEXT[lang];
  const [push, setPush] = useState<'on' | 'off' | 'blocked' | 'unsupported'>('off');

  // Closed-app alerts: this device subscribes to Web Push; the server rings it on every new KOT.
  const checkPush = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { setPush('unsupported'); return; }
    if (Notification.permission === 'denied') { setPush('blocked'); return; }
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    setPush(sub && Notification.permission === 'granted' ? 'on' : 'off');
    if (sub && Notification.permission === 'granted') posApi('/api/pos/push', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => {});
  }, []);
  async function enablePush() {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setPush(perm === 'denied' ? 'blocked' : 'off'); return; }
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await posApi<{ publicKey: string }>('/api/pos/push');
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      await posApi('/api/pos/push', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
      setPush('on'); toast.success(tx.alertsOn);
    } catch (e) { toast.error((e as Error).message); }
  }
  async function testClosed() {
    try { const r = await posApi<{ sent: number }>('/api/pos/push', { method: 'POST', body: JSON.stringify({ test: true }) }); toast.success(`Sent to ${Math.max(0, r.sent)} device(s) — lock the screen to hear it`); }
    catch (e) { toast.error((e as Error).message); }
  }
  function testSounds() { ctx(); bell(); setTimeout(() => lateRing(), 3600); setTimeout(() => setAudioReady(soundOn()), 100); }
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
    checkPush().catch(() => {});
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
  }, [live, load, keepAwake, checkPush]);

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
      if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
        navigator.serviceWorker?.getRegistration().then((reg) => reg?.showNotification(`⏰ ${keys.length} KOT late (over ${alertMin} min)`, {
          body: 'Open the kitchen screen', tag: 'late-kot', requireInteraction: true,
          icon: '/icons/icon-192x192.png', data: { url: '/kitchen' },
        } as NotificationOptions)).catch(() => {});
      }
    }
  }, [now, lateSig, live, alertMin]);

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
    { key: 'new', label: tx.new }, { key: 'preparing', label: tx.preparing }, { key: 'ready', label: tx.ready },
  ];
  const stageOf = (t: Ticket): 'new' | 'preparing' | 'ready' =>
    t.items.some((i) => i.kot_status === 'new') ? 'new' : t.items.some((i) => i.kot_status === 'preparing') ? 'preparing' : 'ready';

  return (
    <main className="min-h-screen bg-stone-900 text-white">
      <header className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <div className="flex items-center gap-3">
          <h1 className="font-bold text-lg">{tx.title}</h1>
          <QuickNav dark />
        </div>
        <div className="flex items-center gap-3 text-sm">
          <div className="flex rounded-full border border-white/30 overflow-hidden" role="group" aria-label="Language">
            {(['en', 'mr'] as Lang[]).map((l) => (
              <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l}
                className={cn('px-3 py-1.5 font-semibold', lang === l ? 'bg-white text-stone-900' : 'text-white/70')}>{l === 'en' ? 'EN' : 'मराठी'}</button>
            ))}
          </div>
          {lateCount > 0 && <span className="rounded-full bg-red-600 px-3 py-1 font-bold animate-pulse">{tx.late(lateCount, alertMin)}</span>}
          {!online && <span className="flex items-center gap-1 text-red-400"><CloudOff className="w-4 h-4" /> {tx.offline}</span>}
          <span className="text-white/50">{session.staff.name}</span>
          <button onClick={() => { if (confirm(tx.logout)) { setSession(null); setSess(null); } }}><LogOut className="w-5 h-5" /></button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-white/10 text-sm">
        {push === 'on' && <span className="rounded-full bg-green-700/60 px-3 py-1">{tx.alertsOn}</span>}
        {push === 'off' && <button onClick={enablePush} className="rounded-full bg-amber-500 text-black font-semibold px-3 py-1.5">{tx.alertsOff}</button>}
        {push === 'blocked' && <span className="rounded-full bg-red-700/70 px-3 py-1">{tx.alertsBlocked}</span>}
        <button onClick={testSounds} className="rounded-full border border-white/30 px-3 py-1.5">🔔 {tx.testSound}</button>
        {push === 'on' && <button onClick={testClosed} className="rounded-full border border-white/30 px-3 py-1.5">📳 {tx.testClosed}</button>}
        <a href="/sounds/cafe-tan-90-kot-bell.wav" download className="rounded-full border border-white/30 px-3 py-1.5">⬇ {lang === 'mr' ? 'बेलचा आवाज डाउनलोड करा' : 'Download bell sound'}</a>
      </div>
      {!audioReady && (
        <p role="status" className="flex items-center justify-center gap-2 bg-amber-500 text-black font-semibold px-4 py-2 text-sm">
          <VolumeX className="w-4 h-4" /> {tx.sound}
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
                        <span className="text-xl font-extrabold">{t.table ?? (t.source === 'takeaway' ? tx.takeaway : SOURCE_LABEL[t.source])}</span>
                        {c.key === 'ready' && took !== null
                          ? <span className="text-sm font-semibold text-green-700">{tx.madeIn(took)}</span>
                          : <span className={cn('text-sm font-semibold', late ? 'text-white bg-red-600 rounded px-2' : mins >= alertMin * 0.75 ? 'text-red-600' : 'text-stone-500')}>{late ? '⏰ ' : ''}{tx.min(mins)}</span>}
                      </div>
                      <p className="text-xs text-stone-500">#{t.bill_no}{t.round > 1 ? ` · ${tx.addon(t.round)}` : ''}{t.customer_name ? ` · ${t.customer_name}` : ''}</p>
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
                                <span className="font-bold">{i.qty} ×</span> {i.name}{i.menu_items?.name_mr ? <span className="text-stone-700"> ({i.menu_items.name_mr})</span> : ''}{i.variation_name && i.variation_name !== 'Regular' ? <span className="font-bold text-red-700"> · {i.variation_name === 'Jain' ? 'Jain / जैन' : i.variation_name}</span> : ''}
                                {i.addons?.length > 0 && <div className="text-sm text-stone-600">+ {i.addons.map((a) => a.name).join(', ')}</div>}
                                {i.note && <div className="text-sm font-semibold text-amber-700">“{i.note}”</div>}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="mt-3">
                        {c.key === 'new' && <button className="w-full rounded-lg bg-blue-600 text-white font-bold py-3" onClick={() => move(t, 'preparing')}>{tx.start}</button>}
                        {c.key === 'preparing' && (() => {
                          const live = t.items.filter((i) => i.kot_status !== 'served');
                          const doneN = live.filter((i) => i.kot_status === 'ready').length;
                          return (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-stone-600">{tx.progress(doneN, live.length)}</span>
                              <button className="text-sm underline text-stone-600 px-2 py-2" onClick={() => tickAll(t)}>{tx.tickAll}</button>
                            </div>
                          );
                        })()}
                        {c.key === 'ready' && <button className="w-full rounded-lg bg-stone-200 font-bold py-3" onClick={() => move(t, 'served')}>{tx.pickedUp}</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {tickets.length === 0 && <p className="text-center text-white/40 mt-10">{tx.empty}</p>}
    </main>
  );
}
