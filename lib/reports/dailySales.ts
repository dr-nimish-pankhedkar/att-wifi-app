import type { SupabaseClient } from '@supabase/supabase-js';

/* ---------- dates (IST) ---------- */
export const todayIST = () => new Date().toLocaleString('en-CA', { timeZone: 'Asia/Kolkata' }).split(',')[0];
export function shiftDate(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}
const startIST = (d: string) => new Date(`${d}T00:00:00+05:30`).toISOString();
const istHour = (iso: string) => Number(new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).slice(0, 2));
const mins = (a: string, b: string) => Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / 60000);

interface Line { name: string; price: number; qty: number; kot_status: string; kot_round: number; created_at: string; ready_at: string | null; menu_item_id: string | null }
interface Order {
  id: string; bill_no: number; source: string; table_id: string | null; status: string; created_at: string; settled_at: string | null;
  subtotal: number; discount: number; loyalty_redeemed: number; loyalty_earned: number; total: number; payment_mode: string | null;
  cash_amount: number; upi_amount: number; customer_id: string | null; customer_phone: string | null; cancel_reason: string | null;
  feedback_rating: string | null; due_paid_at: string | null;
  settled_by_profile: { name: string } | null; order_items: Line[];
}

const SELECT = 'id, bill_no, source, table_id, status, created_at, settled_at, subtotal, discount, loyalty_redeemed, loyalty_earned, total, payment_mode, cash_amount, upi_amount, customer_id, customer_phone, cancel_reason, feedback_rating, due_paid_at, settled_by_profile:profiles!settled_by(name), order_items(name, price, qty, kot_status, kot_round, created_at, ready_at, menu_item_id)';

async function ordersFor(supabase: SupabaseClient, from: string, to: string) {
  const [settled, cancelled, open] = await Promise.all([
    supabase.from('orders').select(SELECT).eq('status', 'settled').gte('settled_at', from).lt('settled_at', to).limit(5000),
    supabase.from('orders').select(SELECT).eq('status', 'cancelled').gte('created_at', from).lt('created_at', to).limit(2000),
    supabase.from('orders').select('id, bill_no, total, created_at').eq('status', 'open').lt('created_at', to).limit(200),
  ]);
  if (settled.error) throw new Error(settled.error.message);
  return { settled: (settled.data ?? []) as unknown as Order[], cancelled: (cancelled.data ?? []) as unknown as Order[], open: open.data ?? [] };
}

const n = (x: unknown) => Number(x) || 0;
const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((s, x) => s + f(x), 0);

export interface SalesReport {
  date: string;
  bills: number; net: number; gross: number; discount: number; pointsUsed: number; avgBill: number;
  cash: number; upi: number; dueGiven: number; dueBills: number; duesCollected: number; duesCollectedCash: number; duesCollectedUpi: number; duesOutstanding: number;
  dineIn: number; takeaway: number; cancelled: { bill_no: number; total: number; reason: string | null }[]; openBills: { bill_no: number; total: number }[];
  discounts: { by: string; amount: number; bills: number }[];
  topItems: { name: string; qty: number; revenue: number }[]; categories: { name: string; revenue: number }[];
  hours: { hour: number; bills: number; net: number }[];
  avgKot: number | null; lateKots: number; kots: number; avgTable: number | null;
  withPhone: number; newCustomers: number; repeatCustomers: number; pointsEarned: number; rewards: number;
  feedback: { loved: number; okay: number; improve: number };
  prevDay: number; lastWeek: number; lastWeekBills: number; mtd: number; mtdDays: number; lastMonthSameDays: number;
  insights: string[];
}

export async function buildSalesReport(supabase: SupabaseClient, date: string): Promise<SalesReport> {
  const from = startIST(date), to = startIST(shiftDate(date, 1));
  const monthStart = `${date.slice(0, 8)}01`;
  const lmStart = shiftDate(monthStart, -1).slice(0, 8) + '01';
  const dayOfMonth = Number(date.slice(8));
  const lmSameDayEnd = shiftDate(lmStart, dayOfMonth);

  const [{ settled, cancelled, open }, prev, wk, mtdRes, lmRes, menu, st, dues, duesOpen, rewards, oldOpen, oldPaid] = await Promise.all([
    ordersFor(supabase, from, to),
    supabase.from('orders').select('total').eq('status', 'settled').gte('settled_at', startIST(shiftDate(date, -1))).lt('settled_at', from),
    supabase.from('orders').select('total').eq('status', 'settled').gte('settled_at', startIST(shiftDate(date, -7))).lt('settled_at', startIST(shiftDate(date, -6))),
    supabase.from('orders').select('total').eq('status', 'settled').gte('settled_at', startIST(monthStart)).lt('settled_at', to),
    supabase.from('orders').select('total').eq('status', 'settled').gte('settled_at', startIST(lmStart)).lt('settled_at', startIST(lmSameDayEnd)),
    supabase.from('menu_items').select('id, menu_categories(name)'),
    supabase.from('settings').select('kot_alert_minutes').limit(1).maybeSingle(),
    supabase.from('orders').select('total, due_paid_mode').eq('payment_mode', 'due').gte('due_paid_at', from).lt('due_paid_at', to),
    supabase.from('orders').select('total').eq('status', 'settled').eq('payment_mode', 'due').is('due_paid_at', null),
    supabase.from('customer_rewards').select('id', { count: 'exact', head: true }).gte('created_at', from).lt('created_at', to),
    supabase.from('pos_opening_dues').select('amount').is('paid_at', null),
    supabase.from('pos_opening_dues').select('amount, paid_mode').gte('paid_at', from).lt('paid_at', to),
  ]);
  const alertMin = n(st.data?.kot_alert_minutes) || 20;
  const catOf = new Map<string, string>();
  for (const m of (menu.data ?? []) as unknown as { id: string; menu_categories: { name: string } | null }[]) catOf.set(m.id, m.menu_categories?.name ?? 'Other');

  const bills = settled.length;
  const net = sum(settled, (o) => n(o.total));
  const gross = sum(settled, (o) => n(o.subtotal));
  const discount = sum(settled, (o) => n(o.discount));
  const pointsUsed = sum(settled, (o) => n(o.loyalty_redeemed));
  const due = settled.filter((o) => o.payment_mode === 'due');
  const paidNow = settled.filter((o) => o.payment_mode !== 'due'); // dues paid later are counted under duesCollected

  // discounts by who billed
  const dmap = new Map<string, { amount: number; bills: number }>();
  for (const o of settled) if (n(o.discount) > 0) {
    const k = o.settled_by_profile?.name ?? 'Unknown'; const v = dmap.get(k) ?? { amount: 0, bills: 0 };
    v.amount += n(o.discount); v.bills++; dmap.set(k, v);
  }

  // items & categories
  const imap = new Map<string, { qty: number; revenue: number }>(); const cmap = new Map<string, number>();
  const lines = settled.flatMap((o) => o.order_items ?? []).filter((l) => l.kot_status !== 'cancelled');
  for (const l of lines) {
    const rev = n(l.price) * n(l.qty);
    const v = imap.get(l.name) ?? { qty: 0, revenue: 0 }; v.qty += n(l.qty); v.revenue += rev; imap.set(l.name, v);
    const c = (l.menu_item_id && catOf.get(l.menu_item_id)) || 'Other'; cmap.set(c, (cmap.get(c) ?? 0) + rev);
  }

  // hours
  const hmap = new Map<number, { bills: number; net: number }>();
  for (const o of settled) { const h = istHour(o.created_at); const v = hmap.get(h) ?? { bills: 0, net: 0 }; v.bills++; v.net += n(o.total); hmap.set(h, v); }

  // kitchen timing per KOT round
  const kotMins: number[] = [];
  for (const o of settled) {
    const rounds = new Map<number, Line[]>();
    for (const l of (o.order_items ?? []).filter((x) => x.kot_status !== 'cancelled')) rounds.set(l.kot_round, [...(rounds.get(l.kot_round) ?? []), l]);
    for (const ls of rounds.values()) {
      if (ls.some((l) => !l.ready_at)) continue;
      const start = ls.map((l) => l.created_at).sort()[0]; const end = ls.map((l) => l.ready_at!).sort().pop()!;
      kotMins.push(mins(start, end));
    }
  }
  const tableMins = settled.filter((o) => o.table_id && o.settled_at).map((o) => mins(o.created_at, o.settled_at!));
  const avg = (a: number[]) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);

  // customers
  const custIds = [...new Set(settled.map((o) => o.customer_id).filter(Boolean))] as string[];
  let newCustomers = 0;
  if (custIds.length) {
    const { data } = await supabase.from('customers').select('id, created_at').in('id', custIds);
    newCustomers = (data ?? []).filter((c) => c.created_at >= from).length;
  }

  const r: SalesReport = {
    date, bills, net, gross, discount, pointsUsed, avgBill: bills ? Math.round(net / bills) : 0,
    cash: sum(paidNow, (o) => n(o.cash_amount)), upi: sum(paidNow, (o) => n(o.upi_amount)),
    dueGiven: sum(due, (o) => n(o.total)), dueBills: due.length,
    duesCollected: sum(dues.data ?? [], (o) => n(o.total)) + sum(oldPaid.data ?? [], (o) => n(o.amount)),
    duesCollectedCash: sum((dues.data ?? []).filter((o) => o.due_paid_mode === 'cash'), (o) => n(o.total)) + sum((oldPaid.data ?? []).filter((o) => o.paid_mode === 'cash'), (o) => n(o.amount)),
    duesCollectedUpi: sum((dues.data ?? []).filter((o) => o.due_paid_mode === 'upi'), (o) => n(o.total)) + sum((oldPaid.data ?? []).filter((o) => o.paid_mode === 'upi'), (o) => n(o.amount)),
    duesOutstanding: sum(duesOpen.data ?? [], (o) => n(o.total)) + sum(oldOpen.data ?? [], (o) => n(o.amount)),
    dineIn: settled.filter((o) => o.source === 'dine_in').length, takeaway: settled.filter((o) => o.source === 'takeaway').length,
    cancelled: cancelled.map((o) => ({ bill_no: o.bill_no, total: n(o.subtotal), reason: o.cancel_reason })),
    openBills: open.map((o) => ({ bill_no: o.bill_no, total: n(o.total) })),
    discounts: [...dmap.entries()].map(([by, v]) => ({ by, ...v })).sort((a, b) => b.amount - a.amount),
    topItems: [...imap.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 8),
    categories: [...cmap.entries()].map(([name, revenue]) => ({ name, revenue })).sort((a, b) => b.revenue - a.revenue),
    hours: [...hmap.entries()].map(([hour, v]) => ({ hour, ...v })).sort((a, b) => a.hour - b.hour),
    avgKot: avg(kotMins), lateKots: kotMins.filter((m) => m >= alertMin).length, kots: kotMins.length, avgTable: avg(tableMins),
    withPhone: settled.filter((o) => o.customer_id).length, newCustomers, repeatCustomers: custIds.length - newCustomers,
    pointsEarned: sum(settled, (o) => n(o.loyalty_earned)), rewards: rewards.count ?? 0,
    feedback: {
      loved: settled.filter((o) => o.feedback_rating === 'loved').length,
      okay: settled.filter((o) => o.feedback_rating === 'okay').length,
      improve: settled.filter((o) => o.feedback_rating === 'improve').length,
    },
    prevDay: sum(prev.data ?? [], (o) => n(o.total)), lastWeek: sum(wk.data ?? [], (o) => n(o.total)), lastWeekBills: (wk.data ?? []).length,
    mtd: sum(mtdRes.data ?? [], (o) => n(o.total)), mtdDays: dayOfMonth, lastMonthSameDays: sum(lmRes.data ?? [], (o) => n(o.total)),
    insights: [],
  };
  r.insights = insights(r, alertMin);
  return r;
}

const rs = (x: number) => `₹${Math.round(x).toLocaleString('en-IN')}`;
const pct = (a: number, b: number) => (b ? Math.round(((a - b) / b) * 100) : null);
const hr = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;

function insights(r: SalesReport, alertMin: number): string[] {
  const out: string[] = [];
  if (!r.bills) return ['No bills were settled in the POS today.'];
  const wd = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
  const w = pct(r.net, r.lastWeek);
  if (w !== null) out.push(`Sales ${w >= 0 ? 'up' : 'down'} ${Math.abs(w)}% vs last ${wd} (${rs(r.lastWeek)}).`);
  const m = pct(r.mtd, r.lastMonthSameDays);
  if (m !== null) out.push(`Month so far ${rs(r.mtd)} — ${m >= 0 ? 'ahead of' : 'behind'} last month’s first ${r.mtdDays} days by ${Math.abs(m)}%.`);
  const peak = [...r.hours].sort((a, b) => b.net - a.net)[0];
  if (peak) out.push(`Busiest hour: ${hr(peak.hour)}–${hr((peak.hour + 1) % 24)} (${peak.bills} bills, ${rs(peak.net)}).`);
  if (r.topItems[0]) out.push(`Best seller: ${r.topItems[0].name} (${r.topItems[0].qty} sold).`);
  const dshare = r.gross ? Math.round((r.discount / r.gross) * 100) : 0;
  if (dshare >= 8) out.push(`Discounts were ${dshare}% of sales (${rs(r.discount)}) — higher than usual; see who gave them below.`);
  const ph = Math.round((r.withPhone / r.bills) * 100);
  out.push(ph < 50 ? `Only ${ph}% of bills had a customer number — ask at order time to grow loyalty & reviews.` : `${ph}% of bills had a customer number (${r.newCustomers} new, ${r.repeatCustomers} returning).`);
  if (r.lateKots) out.push(`${r.lateKots} of ${r.kots} KOTs took ${alertMin}+ min (avg ${r.avgKot} min).`);
  if (r.feedback.improve) out.push(`${r.feedback.improve} customer${r.feedback.improve > 1 ? 's' : ''} tapped “Needs improvement” on their bill — worth a call.`);
  if (r.openBills.length) out.push(`${r.openBills.length} bill${r.openBills.length > 1 ? 's are' : ' is'} still open (not paid or cancelled) — close ${r.openBills.length > 1 ? 'them' : 'it'} so the numbers are right.`);
  if (r.duesOutstanding) out.push(`Dues outstanding across all days: ${rs(r.duesOutstanding)}.`);
  return out;
}

/* ---------- email ---------- */
export function renderSalesEmail(r: SalesReport): { subject: string; html: string; text: string } {
  const dateStr = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const chg = (a: number, b: number) => { const p = pct(a, b); return p === null ? '' : `<span style="color:${p >= 0 ? '#15803d' : '#b91c1c'};font-size:12px"> ${p >= 0 ? '▲' : '▼'} ${Math.abs(p)}%</span>`; };
  const tile = (label: string, value: string, sub = '') => `<td style="padding:12px;border:1px solid #f3f4f6;vertical-align:top;width:33%"><div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px">${label}</div><div style="font-size:20px;font-weight:700;color:#111827;margin-top:2px">${value}</div>${sub ? `<div style="font-size:12px;color:#6b7280;margin-top:2px">${sub}</div>` : ''}</td>`;
  const h2 = (t: string) => `<h2 style="margin:20px 24px 8px;font-size:14px;color:#78350f">${t}</h2>`;
  const row = (a: string, b: string, bold = false) => `<tr><td style="padding:6px 24px;font-size:13px;color:#374151${bold ? ';font-weight:700' : ''}">${a}</td><td style="padding:6px 24px;font-size:13px;text-align:right${bold ? ';font-weight:700' : ''}">${b}</td></tr>`;
  const maxH = Math.max(1, ...r.hours.map((h) => h.net));

  const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f9fafb;font-family:sans-serif">
<div style="max-width:640px;margin:32px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
  <div style="background:#78350f;padding:20px 24px">
    <p style="margin:0;color:#fde68a;font-size:11px;letter-spacing:1px;text-transform:uppercase">café tan 90°</p>
    <h1 style="margin:4px 0 0;color:#fff;font-size:20px">💰 Daily Sales &amp; Finance Report</h1>
    <p style="margin:4px 0 0;color:#fde68a;font-size:13px">${dateStr}</p>
  </div>
  <table style="width:100%;border-collapse:collapse;margin-top:12px"><tr>
    ${tile('Net sales', rs(r.net) + chg(r.net, r.prevDay), `yesterday ${rs(r.prevDay)}`)}
    ${tile('Bills', String(r.bills), `${r.dineIn} dine-in · ${r.takeaway} takeaway`)}
    ${tile('Avg bill', rs(r.avgBill), `month so far ${rs(r.mtd)}`)}
  </tr></table>
  ${h2('💡 Insights')}
  <ul style="margin:0 24px;padding-left:18px;font-size:13px;color:#374151;line-height:1.6">${r.insights.map((i) => `<li>${i}</li>`).join('')}</ul>
  ${h2('Money')}
  <table style="width:100%;border-collapse:collapse">
    ${row('Gross (menu price)', rs(r.gross))}
    ${row('Discounts given', `− ${rs(r.discount)}`)}
    ${row('Paid with loyalty points', `− ${rs(r.pointsUsed)}`)}
    ${row('Net sales', rs(r.net), true)}
    ${row('Cash received', rs(r.cash))}
    ${row('UPI received', rs(r.upi))}
    ${r.dueBills ? row(`Given on due (${r.dueBills} bills)`, rs(r.dueGiven)) : ''}
    ${r.duesCollected ? row('Old dues collected today', `${rs(r.duesCollected)} (cash ${rs(r.duesCollectedCash)} · UPI ${rs(r.duesCollectedUpi)})`) : ''}
    ${row('Cash in counter from today’s sales + dues', rs(r.cash + r.duesCollectedCash), true)}
    ${row('All dues still unpaid', rs(r.duesOutstanding))}
  </table>
  ${r.discounts.length ? `${h2('Discounts by staff')}<table style="width:100%;border-collapse:collapse">${r.discounts.map((d) => row(`${d.by} (${d.bills} bill${d.bills > 1 ? 's' : ''})`, rs(d.amount))).join('')}</table>` : ''}
  ${h2('Top items')}
  <table style="width:100%;border-collapse:collapse">${r.topItems.map((i) => row(`${i.qty} × ${i.name}`, rs(i.revenue))).join('') || row('No items', '')}</table>
  ${h2('By category')}
  <table style="width:100%;border-collapse:collapse">${r.categories.map((c) => row(c.name, `${rs(c.revenue)} · ${r.gross ? Math.round((c.revenue / r.gross) * 100) : 0}%`)).join('')}</table>
  ${h2('Hour by hour')}
  <table style="width:100%;border-collapse:collapse">${r.hours.map((h) => `<tr><td style="padding:3px 24px;font-size:12px;width:70px;color:#374151">${hr(h.hour)}</td><td style="padding:3px 0"><div style="height:12px;background:#d97706;border-radius:3px;width:${Math.max(2, Math.round((h.net / maxH) * 100))}%"></div></td><td style="padding:3px 24px;font-size:12px;text-align:right;width:110px">${h.bills} · ${rs(h.net)}</td></tr>`).join('')}</table>
  ${h2('Kitchen & tables')}
  <table style="width:100%;border-collapse:collapse">
    ${row('Average kitchen time per KOT', r.avgKot !== null ? `${r.avgKot} min` : '—')}
    ${row('KOTs over the alarm time', `${r.lateKots} of ${r.kots}`)}
    ${row('Average time on table', r.avgTable !== null ? `${r.avgTable} min` : '—')}
  </table>
  ${h2('Customers & loyalty')}
  <table style="width:100%;border-collapse:collapse">
    ${row('Bills with a customer number', `${r.withPhone} of ${r.bills}`)}
    ${row('New / returning customers', `${r.newCustomers} / ${r.repeatCustomers}`)}
    ${row('Points earned / used', `${Math.round(r.pointsEarned)} / ${rs(r.pointsUsed)}`)}
    ${row('Visit rewards unlocked', String(r.rewards))}
    ${row('Bill feedback 😍 / 🙂 / 😕', `${r.feedback.loved} / ${r.feedback.okay} / ${r.feedback.improve}`)}
  </table>
  ${r.cancelled.length ? `${h2('Cancelled orders')}<table style="width:100%;border-collapse:collapse">${r.cancelled.map((c) => row(`#${c.bill_no}${c.reason ? ` — ${c.reason}` : ''}`, rs(c.total))).join('')}</table>` : ''}
  ${r.openBills.length ? `${h2('⚠️ Bills still open')}<table style="width:100%;border-collapse:collapse">${r.openBills.map((b) => row(`#${b.bill_no}`, rs(b.total))).join('')}</table>` : ''}
  <div style="padding:12px 24px;margin-top:16px;background:#f9fafb;border-top:1px solid #f3f4f6">
    <p style="margin:0;font-size:11px;color:#9ca3af;text-align:center">POS sales only (dine-in &amp; takeaway). Zomato/Swiggy not included. · Automated daily report · café tan 90°</p>
  </div>
</div></body></html>`;

  const text = [
    `café tan 90° — Daily Sales Report, ${dateStr}`,
    `Net sales ${rs(r.net)} · ${r.bills} bills · avg ${rs(r.avgBill)}`,
    `Cash ${rs(r.cash)} · UPI ${rs(r.upi)} · Discounts ${rs(r.discount)} · Due given ${rs(r.dueGiven)}`,
    '', 'Insights:', ...r.insights.map((i) => `- ${i}`),
    '', 'Top items:', ...r.topItems.map((i) => `- ${i.qty} × ${i.name} (${rs(i.revenue)})`),
  ].join('\n');
  return { subject: `💰 Sales ${rs(r.net)} · ${r.bills} bills — ${dateStr}`, html, text };
}
