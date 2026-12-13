// Browser side of the anonymous play counter (see web/api/count.ts).
// Sends only an event name. Counts each event at most once per page load, and
// never counts on localhost, from a file, or in an automated browser (tests).

import type { CountEvent } from './api/count.ts';

export type Counts = Partial<Record<CountEvent, number>>;

const sent = new Set<CountEvent>();

const OPT_OUT_KEY = 'qdr-no-count';

/** Visiting with ?nocount switches counting off in this browser for good (for your own and test plays). */
function optedOut(loc: Pick<Location, 'search'>, storage: Pick<Storage, 'getItem' | 'setItem'> | null): boolean {
  try {
    if (new URLSearchParams(loc.search).has('nocount')) storage?.setItem(OPT_OUT_KEY, '1');
    return storage?.getItem(OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

function localStore(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export function countingEnabled(
  loc: Pick<Location, 'protocol' | 'hostname' | 'search'> = location,
  nav: { webdriver?: boolean; userAgent?: string } = navigator,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = localStore(),
): boolean {
  if (loc.protocol !== 'https:' && loc.protocol !== 'http:') return false;
  if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(loc.hostname)) return false;
  if (nav.webdriver || /HeadlessChrome/.test(nav.userAgent ?? '')) return false;
  return !optedOut(loc, storage);
}

/** Sends the event at most once per page load. Returns true only when a count was actually sent. */
export function countOnce(event: CountEvent): boolean {
  if (sent.has(event)) return false;
  sent.add(event);
  if (!countingEnabled()) return false;
  try {
    const body = new Blob([event], { type: 'text/plain' });
    if (!navigator.sendBeacon?.('/api/count', body)) {
      void fetch('/api/count', { method: 'POST', body: event, keepalive: true }).catch(() => {});
    }
  } catch {
    // Counting must never break the game.
    return false;
  }
  return true;
}

export async function fetchCounts(loc: Pick<Location, 'protocol' | 'hostname'> = location): Promise<Counts | null> {
  if (loc.protocol !== 'https:' && loc.protocol !== 'http:') return null;
  if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(loc.hostname)) return null;
  try {
    const res = await fetch('/api/count');
    if (!res.ok) return null;
    const body = (await res.json()) as { counts?: Counts };
    return body.counts ?? null;
  } catch {
    return null;
  }
}

/** Maps the game's track() events to counter events. */
export function counterEventFor(event: string, data?: Record<string, string>): CountEvent | null {
  const level = data?.level;
  if (!level) return null;
  if (level === 'warm-up' && ((event === 'qday' && data.on === 'true') || event === 'derive' || event === 'attempt')) return 'warm-up-started';
  if (event === 'solve') {
    const name = `won-${level}`;
    return (['won-warm-up', 'won-downgrade', 'won-hijack', 'won-back-dating'] as const).find((e) => e === name) ?? null;
  }
  return null;
}
