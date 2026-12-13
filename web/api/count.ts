// Anonymous play counter for the Q-Day Range site (a Vercel Function).
//
// It stores one number per event name and nothing else: no IP address, no
// cookie, no user agent, no timestamp, no identifier of any kind. The only
// request header it reads is Origin, to turn away counts sent from other
// websites. It never logs.
//
// POST /api/count   body: an event name from EVENTS, as plain text  -> 204
// GET  /api/count   -> { counts: { [event]: number } }
//
// Storage is Upstash for Redis over its REST API, connected through the
// Vercel Marketplace, which sets KV_REST_API_URL and KV_REST_API_TOKEN.

export const EVENTS = [
  'warm-up-started',
  'won-warm-up',
  'won-downgrade',
  'won-hijack',
  'won-back-dating',
] as const;

export type CountEvent = (typeof EVENTS)[number];

const KEY_PREFIX = 'qdr:count:';

function store(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

async function redis(command: (string | number)[]): Promise<unknown> {
  const s = store();
  if (!s) throw new Error('counter store is not configured');
  const res = await fetch(s.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`counter store answered ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: string };
  if (body.error) throw new Error('counter store error');
  return body.result;
}

function isEvent(name: string): name is CountEvent {
  return (EVENTS as readonly string[]).includes(name);
}

const json = (data: unknown, status = 200, cache = 'no-store'): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': cache },
  });

/** True when the request came from a page on this same site. */
function sameSite(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameSite(request)) return json({ error: 'counts are only accepted from the game page' }, 403);
  const text = await request.text();
  const name = text.trim();
  if (text.length > 64 || !isEvent(name)) return json({ error: 'unknown event' }, 400);
  if (!store()) return json({ error: 'counter not configured' }, 503);
  try {
    await redis(['INCR', KEY_PREFIX + name]);
  } catch {
    return json({ error: 'counter unavailable' }, 502);
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(): Promise<Response> {
  if (!store()) return json({ error: 'counter not configured' }, 503);
  try {
    const values = (await redis(['MGET', ...EVENTS.map((e) => KEY_PREFIX + e)])) as (string | null)[];
    const counts = Object.fromEntries(EVENTS.map((e, i) => [e, Number(values[i] ?? 0) || 0]));
    // The numbers can lag by up to a minute: the CDN keeps a copy so a busy page
    // doesn't hit the store on every visit.
    return json({ counts }, 200, 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
  } catch {
    return json({ error: 'counter unavailable' }, 502);
  }
}
