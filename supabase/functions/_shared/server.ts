// Shared server helpers: Supabase clients, auth, push sending, CORS.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { buildPushHTTPRequest } from 'npm:@pushforge/builder@2';
import { makeClaude } from './claude.js';
import { rowToItem, withDefaults } from './logic.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const pickKey = (dictName: string, legacy: string) => {
  try { const d = JSON.parse(env(dictName) || '{}'); return d.default || Object.values(d)[0] || env(legacy); } catch { return env(legacy); }
};
export const SUPABASE_URL = env('SUPABASE_URL');
const SECRET_KEY = pickKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY') as string;
const PUBLISHABLE_KEY = pickKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY') as string;

/** Admin client: bypasses row-level security. Only use after checking who is calling. */
export const admin: SupabaseClient = createClient(SUPABASE_URL, SECRET_KEY, { auth: { persistSession: false } });

export const claude = makeClaude({
  apiKey: env('ANTHROPIC_API_KEY'),
  fastModel: env('CLAUDE_FAST_MODEL') || 'claude-haiku-5-5',
  visionModel: env('CLAUDE_VISION_MODEL') || 'claude-sonnet-5-5',
});
export const AI_DAILY_CAP = +(env('AI_DAILY_CAP') || 150);

export const cors = {
  'Access-Control-Allow-Origin': env('APP_ORIGIN') || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

/** The signed-in user behind a request, or null. */
export async function userFrom(req: Request) {
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const c = createClient(SUPABASE_URL, PUBLISHABLE_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await c.auth.getUser();
  return error ? null : data.user;
}

/** Turn a failure into a code the app can explain (no secrets in the detail). */
export function errorCode(e: unknown) {
  const err = e as { status?: number; message?: string };
  const msg = String(err?.message || e || '');
  if (msg.startsWith('claude ')) {
    if (err.status === 401 || err.status === 403) return { code: 'ai_key', detail: 'Claude rejected the API key' };
    if (/credit|billing|balance/i.test(msg)) return { code: 'ai_credit', detail: 'Claude account has no credit' };
    if (err.status === 404 || /model/i.test(msg) && err.status === 400) return { code: 'ai_model', detail: msg.slice(0, 200) };
    if (err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500) return { code: 'busy', detail: msg.slice(0, 120) };
    return { code: 'ai_error', detail: msg.replace(/sk-ant-[\w-]+/g, '[key]').slice(0, 240) };
  }
  if (/no JSON/i.test(msg)) return { code: 'ai_unreadable', detail: 'Claude’s answer could not be read' };
  return { code: 'failed', detail: msg.slice(0, 240) };
}

export async function countAiCall(userId: string) {
  const { data, error } = await admin.rpc('bump_ai_usage', { p_user: userId });
  if (error) throw error;
  return data as number;
}

export async function loadUser(userId: string) {
  const [{ data: srow }, { data: rows }] = await Promise.all([
    admin.from('settings').select('data').eq('user_id', userId).maybeSingle(),
    admin.from('expenses').select('*').eq('user_id', userId).gte('date', new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10)),
  ]);
  return { settings: withDefaults(srow?.data), items: (rows ?? []).map(rowToItem) };
}

/** Send a notification to every device the user has subscribed. Removes dead subscriptions. */
/** Push to every device the user has turned notifications on for. Returns how many accepted it. */
export async function pushTo(userId: string, payload: { title: string; body: string; tag?: string; url?: string }) {
  return (await pushAll(userId, payload)).filter((r) => r.ok).length;
}

/** Same as pushTo, but reports the push service's answer for each device. */
export async function pushAll(userId: string, payload: { title: string; body: string; tag?: string; url?: string }) {
  const privateJWK = env('VAPID_PRIVATE_KEY');
  if (!privateJWK) return [] as { endpoint: string; status: number; ok: boolean }[];
  const { data: subs } = await admin.from('push_subscriptions').select('*').eq('user_id', userId);
  const out: { endpoint: string; status: number; ok: boolean }[] = [];
  for (const s of subs ?? []) {
    let status = 0;
    try {
      const { endpoint, headers, body } = await buildPushHTTPRequest({
        privateJWK: JSON.parse(privateJWK),
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        message: { payload, adminContact: env('VAPID_CONTACT') || 'mailto:admin@example.com', options: { ttl: 3600 * 12, urgency: 'high', topic: payload.tag?.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, '') } },
      });
      const res = await fetch(endpoint, { method: 'POST', headers, body });
      status = res.status;
      if (!res.ok) console.error('push rejected', status, (await res.text()).slice(0, 200));
      // 404/410: the device unsubscribed. 403: the subscription was made with a different key.
      // Either way it can never receive again; the app re-subscribes the next time it opens.
      if (status === 404 || status === 410 || status === 403) await admin.from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', s.endpoint);
    } catch (e) { console.error('push failed', e); }
    out.push({ endpoint: s.endpoint, status, ok: status >= 200 && status < 300 });
  }
  return out;
}
