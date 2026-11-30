export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const revalidate = 0;
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePosAdmin, unauthorized, bad } from '@/lib/pos/auth';
import { sendEmail } from '@/lib/email';
import { buildSalesReport, renderSalesEmail, todayIST } from '@/lib/reports/dailySales';

/** GET ?date= — preview the nightly sales email as HTML. POST { date? } — email it now. Admins only. */
export async function GET(request: NextRequest) {
  if (!(await requirePosAdmin(request))) return unauthorized();
  const date = request.nextUrl.searchParams.get('date') ?? todayIST();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad('Invalid date');
  const mail = renderSalesEmail(await buildSalesReport(createAdminClient(), date));
  return new NextResponse(mail.html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  if (!(await requirePosAdmin(request))) return unauthorized();
  const body = await request.json().catch(() => ({}));
  const date = typeof body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayIST();
  const report = await buildSalesReport(createAdminClient(), date);
  const mail = renderSalesEmail(report);
  const res = await sendEmail(mail.subject, mail.html, mail.text);
  if (!res.ok) return bad(res.error ?? 'Email failed', 500);
  return NextResponse.json({ ok: true, date, net: report.net, bills: report.bills });
}
