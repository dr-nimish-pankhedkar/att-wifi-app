import webpush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';

let keys: { pub: string; priv: string } | null = null;

export async function vapidKeys(supabase: SupabaseClient) {
  if (keys) return keys;
  const { data } = await supabase.from('app_secrets').select('key, value').in('key', ['vapid_public', 'vapid_private']);
  const m = new Map((data ?? []).map((r) => [r.key, r.value]));
  if (!m.get('vapid_public') || !m.get('vapid_private')) return null;
  keys = { pub: m.get('vapid_public')!, priv: m.get('vapid_private')! };
  return keys;
}

export interface PushMsg { title: string; body: string; tag?: string; kind?: 'new' | 'late' | 'test'; url?: string }

/** Send a push to every kitchen device. Never throws; gives up after ~2 s so ordering is never slowed. */
export async function pushKitchen(supabase: SupabaseClient, msg: PushMsg) {
  const work = (async () => {
    const k = await vapidKeys(supabase);
    if (!k) return 0;
    webpush.setVapidDetails('mailto:jpfoods1125@gmail.com', k.pub, k.priv);
    const { data: subs } = await supabase.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('role', 'kitchen');
    let ok = 0;
    await Promise.all((subs ?? []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(msg), { TTL: 600, urgency: 'high' });
        ok++;
        await supabase.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).eq('id', s.id);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await supabase.from('push_subscriptions').delete().eq('id', s.id); // device unsubscribed
      }
    }));
    return ok;
  })().catch(() => 0);
  return Promise.race([work, new Promise<number>((r) => setTimeout(() => r(-1), 2000))]);
}
