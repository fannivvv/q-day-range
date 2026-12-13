// The anonymous play counter: which events it accepts, that it stores only a
// number per event, and that the browser side stays off in local and automated runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { levels } from '../web/levels.ts';
import { EVENTS, GET, POST } from '../web/api/count.ts';
import { counterEventFor, countingEnabled } from '../web/counter.ts';

test('counter events are exactly: warm-up started, plus one win per level', () => {
  assert.deepEqual([...EVENTS].sort(), ['warm-up-started', ...levels.map((l) => `won-${l.id}`)].sort());
});

test('game events map to counter events', () => {
  assert.equal(counterEventFor('qday', { level: 'warm-up', on: 'true' }), 'warm-up-started');
  assert.equal(counterEventFor('qday', { level: 'warm-up', on: 'false' }), null);
  assert.equal(counterEventFor('derive', { level: 'warm-up', ok: 'false' }), 'warm-up-started');
  assert.equal(counterEventFor('qday', { level: 'downgrade', on: 'true' }), null);
  for (const l of levels) assert.equal(counterEventFor('solve', { level: l.id }), `won-${l.id}`);
  assert.equal(counterEventFor('solve', { level: 'made-up' }), null);
  assert.equal(counterEventFor('view', { view: 'intro' }), null);
  assert.equal(counterEventFor('fix', { level: 'downgrade', held: 'true' }), null);
});

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

test('the browser never counts locally, from a file, in an automated or headless browser', () => {
  const live = { protocol: 'https:', hostname: 'qdr.example', search: '' };
  const chrome = { userAgent: 'Mozilla/5.0 Chrome/131.0' };
  assert.equal(countingEnabled(live, chrome, memStore()), true);
  assert.equal(countingEnabled({ ...live, protocol: 'http:', hostname: 'localhost' }, chrome, memStore()), false);
  assert.equal(countingEnabled({ ...live, protocol: 'http:', hostname: '127.0.0.1' }, chrome, memStore()), false);
  assert.equal(countingEnabled({ ...live, protocol: 'file:', hostname: '' }, chrome, memStore()), false);
  assert.equal(countingEnabled(live, { ...chrome, webdriver: true }, memStore()), false);
  assert.equal(countingEnabled(live, { userAgent: 'Mozilla/5.0 HeadlessChrome/131.0' }, memStore()), false);
});

test('?nocount switches counting off in that browser for good', () => {
  const store = memStore();
  const chrome = { userAgent: 'Mozilla/5.0 Chrome/131.0' };
  assert.equal(countingEnabled({ protocol: 'https:', hostname: 'qdr.example', search: '?nocount' }, chrome, store), false);
  assert.equal(countingEnabled({ protocol: 'https:', hostname: 'qdr.example', search: '' }, chrome, store), false);
});

// A fake Upstash REST endpoint that records every command it receives.
function fakeStore(values: Record<string, number> = {}) {
  const commands: unknown[][] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body)) as string[];
    commands.push(cmd);
    if (cmd[0] === 'INCR') {
      values[cmd[1]!] = (values[cmd[1]!] ?? 0) + 1;
      return Response.json({ result: values[cmd[1]!] });
    }
    if (cmd[0] === 'MGET') return Response.json({ result: cmd.slice(1).map((k) => (k in values ? String(values[k]) : null)) });
    return Response.json({ error: 'unexpected' }, { status: 400 });
  }) as typeof fetch;
  process.env.KV_REST_API_URL = 'https://store.invalid';
  process.env.KV_REST_API_TOKEN = 'test-token';
  return {
    commands,
    values,
    restore() {
      globalThis.fetch = realFetch;
      delete process.env.KV_REST_API_URL;
      delete process.env.KV_REST_API_TOKEN;
    },
  };
}

const post = (body: string, origin: string | null = 'https://qdr.example') =>
  POST(new Request('https://qdr.example/api/count', { method: 'POST', body, headers: origin ? { Origin: origin } : {} }));

test('POST turns away counts from other sites or with no Origin, without touching the store', async () => {
  const store = fakeStore();
  try {
    assert.equal((await post('won-hijack', 'https://evil.example')).status, 403);
    assert.equal((await post('won-hijack', null)).status, 403);
    assert.deepEqual(store.commands, []);
  } finally {
    store.restore();
  }
});

test('POST counts a known event and stores nothing but the number', async () => {
  const store = fakeStore();
  try {
    const res = await post('won-hijack');
    assert.equal(res.status, 204);
    assert.deepEqual(store.commands, [['INCR', 'qdr:count:won-hijack']]);
    assert.deepEqual(store.values, { 'qdr:count:won-hijack': 1 });
  } finally {
    store.restore();
  }
});

test('POST rejects unknown or oversized events without touching the store', async () => {
  const store = fakeStore();
  try {
    assert.equal((await post('people-played')).status, 400);
    assert.equal((await post('')).status, 400);
    assert.equal((await post('won-hijack'.padEnd(100, ' '))).status, 400);
    assert.deepEqual(store.commands, []);
  } finally {
    store.restore();
  }
});

test('GET returns every event, with zero for ones never counted', async () => {
  const store = fakeStore({ 'qdr:count:warm-up-started': 7, 'qdr:count:won-warm-up': 5 });
  try {
    const res = await GET();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /s-maxage=60/);
    const { counts } = (await res.json()) as { counts: Record<string, number> };
    assert.deepEqual(counts, { 'warm-up-started': 7, 'won-warm-up': 5, 'won-downgrade': 0, 'won-hijack': 0, 'won-back-dating': 0 });
  } finally {
    store.restore();
  }
});

test('with no store configured, the counter says so instead of failing', async () => {
  assert.equal((await post('won-hijack')).status, 503);
  assert.equal((await GET()).status, 503);
});

test('the function reads no header but Origin, no IP addresses or cookies, and never logs', () => {
  const src = readFileSync(new URL('../web/api/count.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const headerReads = [...src.matchAll(/headers\.get\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(headerReads, ["'origin'"]);
  assert.doesNotMatch(src, /x-forwarded-for|x-real-ip|x-vercel-ip|cookie|user-agent|console\./i);
});

test('the privacy line is on every view and uses the agreed wording', () => {
  const src = readFileSync(new URL('../web/game.ts', import.meta.url), 'utf8');
  assert.match(src, /Anonymous count only: we don't store IP addresses\./);
  assert.match(src, /The warm-up was started \$\{/);
  assert.doesNotMatch(src, /people played/i);
});
