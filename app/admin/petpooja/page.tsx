'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import readXlsxFile from 'read-excel-file/browser';
import AdminNav from '@/components/admin/AdminNav';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { authFetch } from '@/lib/supabase/authFetch';
import { detect, toRecords, type Kind } from '@/lib/petpooja/parse';

const LABEL: Record<Kind, string> = { orders: 'Orders: Master Report', items: 'Item Report With Customer/Order Details', daily: 'Growth Report: Day Wise', spend: 'Total Customer Spend Report' };
interface Stats { orders: number; items: number; daily: number; spend: number; from: string | null; to: string | null }

export default function PetpoojaImport() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => { createClient().auth.getUser().then(({ data: { user } }) => (user ? setReady(true) : router.replace('/admin/login'))); }, [router]);
  const loadStats = useCallback(async () => {
    const res = await authFetch('/api/admin/petpooja-import'); if (res.ok) setStats(await res.json());
  }, []);
  useEffect(() => { if (ready) loadStats(); }, [ready, loadStats]);

  async function importFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const say = (m: string) => setLog((l) => [...l, m]);
    for (const f of Array.from(files)) {
      try {
        say(`Reading ${f.name}…`);
        const out = (await readXlsxFile(f)) as unknown as unknown[];
        // newer read-excel-file returns [{ sheet, data }]; older returns the rows directly
        const rows = (Array.isArray(out[0]) ? out : (out[0] as { data: unknown[] }).data) as (string | number | boolean | Date | null)[][];
        const d = detect(rows);
        if (!d) { say(`⏭  ${f.name}: not one of the 4 supported reports — skipped`); continue; }
        const recs = toRecords(d.kind, rows);
        for (let i = 0; i < recs.length; i += 500) {
          const res = await authFetch('/api/admin/petpooja-import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: d.kind, rows: recs.slice(i, i + 500) }) });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
        }
        say(`✓ ${LABEL[d.kind]}: ${recs.length.toLocaleString('en-IN')} rows saved`);
      } catch (e) { say(`✗ ${f.name}: ${(e as Error).message}`); toast.error(`${f.name}: ${(e as Error).message}`); }
    }
    setBusy(false); loadStats();
  }

  const d = (s: string | null) => (s ? new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—');
  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-stone-50">
      <AdminNav />
      <main className="flex-1 p-4 md:p-6 max-w-3xl space-y-5">
        <div>
          <h1 className="text-2xl font-bold">PetPooja history</h1>
          <p className="text-sm text-muted-foreground">Keep your old PetPooja sales in this app. Upload the Excel exports; uploading the same file again just updates it.</p>
        </div>
        {stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[['Bills', stats.orders], ['Item lines', stats.items], ['Days', stats.daily], ['Customers', stats.spend]].map(([l, v]) => (
              <div key={l as string} className="rounded-xl border bg-white p-3"><p className="text-xs text-muted-foreground">{l}</p><p className="text-xl font-bold">{Number(v).toLocaleString('en-IN')}</p></div>
            ))}
            <p className="col-span-full text-xs text-muted-foreground">Bills stored from {d(stats.from)} to {d(stats.to)}</p>
          </div>
        )}
        <div className="rounded-xl border bg-white p-4 space-y-3">
          <p className="text-sm font-medium">Upload these PetPooja exports (.xlsx) — select all at once:</p>
          <ul className="text-sm list-disc pl-5 text-muted-foreground">{Object.values(LABEL).map((l) => <li key={l}>{l}</li>)}</ul>
          <label className="block">
            <input type="file" accept=".xlsx" multiple disabled={busy} onChange={(e) => importFiles(e.target.files)} className="block w-full text-sm" />
          </label>
          {busy && <p className="text-sm">Importing… keep this page open.</p>}
          {log.length > 0 && <pre className="text-xs bg-stone-50 rounded p-2 whitespace-pre-wrap">{log.join('\n')}</pre>}
        </div>
        <Button variant="outline" onClick={loadStats}>Refresh counts</Button>
      </main>
    </div>
  );
}
