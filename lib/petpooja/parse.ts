/** Turns PetPooja report exports (rows from an .xlsx) into rows for the pp_* archive tables. */
export type Kind = 'orders' | 'items' | 'daily' | 'spend';
type Cell = string | number | boolean | Date | null;

const num = (v: Cell) => (v === null || v === '' ? 0 : Number(v) || 0);
const str = (v: Cell) => (v === null || v === undefined || v === '' ? null : String(v).trim());
const phone = (v: Cell) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
/** PetPooja timestamps are IST wall-clock, e.g. "2026-11-30 11:31:00". */
const ist = (v: Cell) => {
  if (v instanceof Date) return v.toISOString();
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  return new Date(`${s.replace(' ', 'T')}${s.length <= 10 ? 'T00:00:00' : ''}+05:30`).toISOString();
};

export function detect(rows: Cell[][]): { kind: Kind; name: string } | null {
  const name = String(rows.find((r) => r[0] === 'Name:')?.[1] ?? '');
  if (/^Orders: Master Report/i.test(name)) return { kind: 'orders', name };
  if (/^Item Report With Customer\/Order Details/i.test(name)) return { kind: 'items', name };
  if (/^Growth Report: Day Wise/i.test(name)) return { kind: 'daily', name };
  if (/^Total Customer Spend Report/i.test(name)) return { kind: 'spend', name };
  return name ? null : null;
}

function table(rows: Cell[][], firstHeader: string) {
  const h = rows.findIndex((r) => r[0] === firstHeader);
  if (h < 0) throw new Error(`Header "${firstHeader}" not found`);
  const head = rows[h].map((c) => String(c ?? '').trim());
  const col = (name: string) => head.indexOf(name);
  const body = rows.slice(h + 1).filter((r) => r[0] !== null && !['Total', 'Min.', 'Max.', 'Avg.'].includes(String(r[0])));
  return { col, body };
}

export function toRecords(kind: Kind, rows: Cell[][]): Record<string, unknown>[] {
  if (kind === 'orders') {
    const { col, body } = table(rows, 'Invoice No.');
    const g = (r: Cell[], n: string) => r[col(n)] ?? null;
    return body.filter((r) => ist(g(r, 'Date'))).map((r) => ({
      invoice_no: str(g(r, 'Invoice No.')), ordered_at: ist(g(r, 'Date')), biller: str(g(r, 'Biller')), kot_no: str(g(r, 'KOT No.')),
      payment_type: str(g(r, 'Payment Type')), payment_desc: str(g(r, 'Payment Description')), order_type: str(g(r, 'Order Type')),
      status: str(g(r, 'Status')), area: str(g(r, 'Area')), sub_order_type: str(g(r, 'Sub Order Type')),
      phone: phone(g(r, 'Phone')), name: str(g(r, 'Name')), persons: Math.round(num(g(r, 'Persons'))) || null, cancel_reason: str(g(r, 'Order Cancel Reason')),
      my_amount: num(g(r, 'My Amount (₹)')), discount: num(g(r, 'Discount (₹)')), net_sales: num(g(r, 'Net Sales (₹)(M.A - D)')),
      delivery_charge: num(g(r, 'Delivery Charge')), container_charge: num(g(r, 'Container Charge')), round_off: num(g(r, 'Round Off')),
      waived_off: num(g(r, 'Waived off')), tip: num(g(r, 'Tip (₹)')), total: num(g(r, 'Total (₹)')),
    }));
  }
  if (kind === 'items') {
    const { col, body } = table(rows, 'Date');
    const g = (r: Cell[], n: string) => r[col(n)] ?? null;
    const line = new Map<string, number>();
    return body.filter((r) => ist(g(r, 'Timestamp')) && str(g(r, 'Invoice No.'))).map((r) => {
      const inv = str(g(r, 'Invoice No.'))!, status = str(g(r, 'Status')) ?? 'Success';
      const k = `${inv}|${status}|${g(r, 'Timestamp')}`; const n = (line.get(k) ?? 0) + 1; line.set(k, n);
      return {
        invoice_no: inv, line_no: n, status, ordered_at: ist(g(r, 'Timestamp')),
        item_name: str(g(r, 'Item Name')) ?? '?', variation: str(g(r, 'Variation')), category: str(g(r, 'Category')),
        price: num(g(r, 'Price')), qty: num(g(r, 'Qty.')), sub_total: num(g(r, 'Sub Total')), discount: num(g(r, 'Discount')), final_total: num(g(r, 'Final Total')),
        payment_type: str(g(r, 'Payment Type')), order_type: str(g(r, 'Order Type')), area: str(g(r, 'Area')), table_no: str(g(r, 'Table No.')),
        server_name: str(g(r, 'Server Name')), phone: phone(g(r, 'Phone')), name: str(g(r, 'Name')),
      };
    });
  }
  if (kind === 'daily') {
    const { col, body } = table(rows, 'Date');
    const g = (r: Cell[], n: string) => r[col(n)] ?? null;
    return body.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(g(r, 'Date')))).map((r) => ({
      day: String(g(r, 'Date')), orders: Math.round(num(g(r, 'Orders'))), my_amount: num(g(r, 'My Amount (₹)')), discount: num(g(r, 'Discount (₹)')),
      net_sales: num(g(r, 'Net Sales (₹)(M.A - D)')), total: num(g(r, 'Total (₹)')),
      dine_in_orders: Math.round(num(g(r, 'Dine In Orders'))), dine_in: num(g(r, 'Dine In')),
      pick_up_orders: Math.round(num(g(r, 'Pick Up Orders'))), pick_up: num(g(r, 'Pick Up')),
      delivery_orders: Math.round(num(g(r, 'Delivery Orders'))), delivery: num(g(r, 'Delivery')),
      cash: num(g(r, 'Cash')), card: num(g(r, 'Card')), due: num(g(r, 'Due Payment')), upi: num(g(r, 'UPI')), other_upi: num(g(r, 'Other [UPI]')),
    }));
  }
  const { col, body } = table(rows, 'Customer Phone');
  const g = (r: Cell[], n: string) => r[col(n)] ?? null;
  const seen = new Map<string, Record<string, unknown>>();
  for (const r of body) {
    const p = phone(g(r, 'Customer Phone')); if (!p) continue;
    const prev = seen.get(p);
    const rec = { phone: p, name: str(g(r, 'Customer Name')), address: str(g(r, 'Customer Address')), total: num(g(r, 'Total (₹)')) + (prev ? Number(prev.total) : 0), invoices: (String(g(r, 'Invoice') ?? '').match(/Invoice ID/g)?.length ?? 0) + (prev ? Number(prev.invoices) : 0) };
    seen.set(p, rec);
  }
  return [...seen.values()];
}
