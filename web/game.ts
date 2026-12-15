// The browser game. All logic lives in levels.ts and the harness; this file
// only draws it. Animations are decoration only: every result is computed
// first, by the real code, and the animation then reveals it.
import { levels, Session, setTrackSink, track, tryFix, type Choices, type ForgeResult, type Level } from './levels.ts';
import { builtInAttacks } from '../src/attacks/index.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { runRange, type AttackRun, type RangeReport } from '../src/harness/run.ts';
import { htmlReportBody, REPORT_CSS } from '../src/harness/report.ts';
import { honestScenarios } from '../src/honest/scenarios.ts';
import type { Verdict } from '../src/core/types.ts';
import type { LogRecord } from '../src/core/world.ts';
import { counterEventFor, countOnce, fetchCounts, type Counts } from './counter.ts';

type Child = Node | string | null | undefined | false;

/** The Q-Day Range mark: a Q whose tail is a crosshair, inside the dashed "cracking" ring. */
const LOGO_SVG = `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Q-Day Range logo">
  <g class="logo-ring" fill="none" stroke="#c39bff" stroke-width="3" stroke-linecap="round">
    <circle cx="60" cy="60" r="52" stroke-dasharray="20 9" opacity=".85"/>
  </g>
  <g stroke="#c39bff" stroke-width="3" stroke-linecap="round">
    <path d="M60 2v10M60 108v10M2 60h10M108 60h10"/>
  </g>
  <path d="M75 86A30 30 0 1 1 86 75" fill="none" stroke="#6cb8ff" stroke-width="8" stroke-linecap="round"/>
  <path d="M70 70l24 24" stroke="#6cb8ff" stroke-width="8" stroke-linecap="round"/>
  <circle cx="60" cy="60" r="6" fill="#c39bff"/>
</svg>`;

function logo(cls: string): HTMLElement {
  const span = el('span', { class: `logo ${cls}`, 'aria-hidden': 'true' });
  span.innerHTML = LOGO_SVG; // constant markup, no user input
  return span;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | ((e: Event) => void)> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') node.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false) node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const short = (hex: string) => `${hex.slice(0, 10)}…`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Level 1: downgrade" -> "Downgrade" (the tab already says "Level 1"). */
const headline = (l: Level) => cap(l.title.replace(/^[^:]+:\s*/, ''));
/** The player's choices in words, e.g. "ML-DSA signature: Leave it off, like an older client". */
const describeChoices = (level: Level, choices: Choices) =>
  level.fields.map((f) => `${f.label}: ${f.options.find((o) => o.value === choices[f.id])?.label ?? choices[f.id]}`).join(' · ');

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// Animation timings (ms). Zero when the visitor asks for reduced motion.
const T = () => (reducedMotion() ? { crack: 0, fly: 0 } : { crack: 1400, fly: 1000 });

// Every verdict carries a word and an icon as well as a colour, so it reads without colour.
// 'bad' means the design was broken: the attacker's colour (purple, lightning). 'good' means it held (green, tick).
const ICON = { bad: '⚡', good: '✓', limit: '!' } as const;
function badge(kind: keyof typeof ICON, text: string): HTMLElement {
  return el('span', { class: `badge ${kind}` }, el('span', { class: 'icon', 'aria-hidden': 'true' }, ICON[kind]), ` ${text}`);
}

// ---------- state ----------

type LineKind = 'cmd' | 'ok' | 'bad' | 'warn' | 'q' | 'mut';
interface Line { text: string; kind: LineKind; fresh?: boolean }
type FeedItem = { kind: 'log'; record: LogRecord; fresh?: boolean } | { kind: 'gateway'; text: string; accepted: boolean; fresh?: boolean };

interface LevelState {
  session: Session;
  choices: Choices;
  derived?: { ok: boolean; text: string };
  attempts: { result: ForgeResult; choices: Choices }[];
  solved: boolean;
  fix?: ForgeResult;
  term: Line[];
  feed: FeedItem[];
  /** The animation to play on the next render only. */
  anim?: 'crack' | 'send' | 'fix';
  /** The step just used, kept open for one render so its result shows. */
  focus?: number;
  /** Which reference tab is showing. */
  refTab: 'dossier' | 'feed' | 'log';
}

const state = {
  view: 'intro' as string,
  levels: new Map<string, LevelState>(),
  solved: new Set<string>(),
  cracked: new Set<string>(),
  blocked: new Set<string>(),
  report: null as RangeReport | null,
  reportError: '' as string,
  counts: null as Counts | null,
  /** Counts this page has sent since it loaded; added to the fetched total so your own plays show at once. */
  myPlays: 0,
};

function levelState(level: Level): LevelState {
  let s = state.levels.get(level.id);
  if (!s) {
    const choices: Choices = {};
    for (const f of level.fields) choices[f.id] = f.options[0]!.value;
    const session = new Session(level);
    s = {
      session,
      choices,
      attempts: [],
      solved: false,
      term: [],
      feed: session.world.log.records.map((record) => ({ kind: 'log' as const, record })),
      refTab: 'dossier',
    };
    state.levels.set(level.id, s);
  }
  return s;
}

/** Mark everything already shown as old, so only new lines animate. */
function settle(ls: LevelState): void {
  for (const l of ls.term) l.fresh = false;
  for (const f of ls.feed) f.fresh = false;
}

/** Add any records the attacker's move wrote to the real public log. */
function pullLog(ls: LevelState): void {
  const seen = new Set(ls.feed.flatMap((f) => (f.kind === 'log' ? [f.record.seq] : [])));
  for (const record of ls.session.world.log.records) if (!seen.has(record.seq)) ls.feed.push({ kind: 'log', record, fresh: true });
}

function resetLevel(level: Level): void {
  state.levels.delete(level.id);
  track('reset', { level: level.id });
  render();
  window.scrollTo(0, 0);
}

function go(view: string, anchor?: string): void {
  state.view = view;
  track('view', { view });
  render();
  const target = anchor && document.getElementById(anchor);
  if (target) target.scrollIntoView();
  else window.scrollTo(0, 0);
}

// The grid and the full report come from one real run of the harness, in this browser.
async function runReport(): Promise<void> {
  try {
    state.report = await runRange(builtInTargets, builtInAttacks, { machine: 'this browser', timedRuns: 0 });
    track('report');
  } catch (err) {
    state.reportError = err instanceof Error ? err.message : String(err);
  }
  render();
}

// ---------- pop-ups and confetti ----------

const announcer = el('div', { class: 'sr-only', 'aria-live': 'assertive' });

function popup(kind: 'q' | 'bad' | 'good', title: string, sub: string, delay: number): void {
  setTimeout(() => {
    announcer.textContent = `${title}. ${sub}`;
    if (reducedMotion()) return;
    const p = el('div', { class: `popup ${kind}`, 'aria-hidden': 'true' }, el('div', {}, title), el('small', {}, sub));
    document.body.append(p);
    setTimeout(() => p.remove(), 1700);
  }, delay);
}

function confetti(delay: number): void {
  if (reducedMotion()) return;
  setTimeout(() => {
    const colours = ['var(--good)', 'var(--acc)', 'var(--lim)', '#ffffff'];
    for (let i = 0; i < 80; i++) {
      const c = el('i', { class: 'confetti', 'aria-hidden': 'true' });
      c.style.left = `${Math.random() * 100}vw`;
      c.style.background = colours[i % colours.length]!;
      c.style.animationDelay = `${Math.random() * 0.5}s`;
      c.style.animationDuration = `${1.4 + Math.random() * 0.9}s`;
      document.body.append(c);
      setTimeout(() => c.remove(), 3000);
    }
  }, delay);
}

// ---------- shared pieces ----------

function nav(): HTMLElement {
  const item = (id: string, label: string, done = false) =>
    el(
      'button',
      { class: `tab${state.view === id ? ' active' : ''}`, onclick: () => go(id), 'aria-current': state.view === id ? 'page' : false },
      label,
      done && el('span', { class: 'done' }, ' ✓', el('span', { class: 'sr-only' }, ' (done)')),
    );
  return el(
    'header',
    { class: 'top' },
    el('button', { class: 'brand', onclick: () => go('intro') }, logo('brand-mark'), ' Q-DAY RANGE'),
    el(
      'nav',
      { 'aria-label': 'Sections' },
      item('intro', 'Overview'),
      ...levels.map((l) => item(l.id, l.tab, state.solved.has(l.id))),
      item('report', 'Full report'),
    ),
  );
}

function footer(): HTMLElement {
  return el(
    'footer',
    {},
    el(
      'p',
      {},
      "This tests example designs written for the range, not any named proposal. The post-quantum library (@noble/post-quantum) is not independently audited; it is checked against NIST's test vectors. The public log here is one server the range runs; in real use it would be a transparency log, a blockchain, or several independent anchors. This is a first check of known attack classes, not an audit. ",
      el('button', { class: 'link', onclick: () => go('intro', 'fair') }, 'Why the simulation is fair'),
      '.',
    ),
    el('p', {}, "The site keeps an anonymous count of warm-up starts and level wins. Anonymous count only: we don't store IP addresses."),
  );
}

function playCounts(): HTMLElement {
  const box = el('p', { class: 'play-count', id: 'play-counts', 'aria-live': 'polite' });
  const c = state.counts;
  if (!c) {
    box.hidden = true;
    return box;
  }
  // One overall number: every counted event (warm-up starts and level wins) added up,
  // plus this visitor's own plays since the page loaded, so those show at once.
  const total = Object.values(c).reduce((n, v) => n + (v ?? 0), 0) + state.myPlays;
  box.append(el('strong', {}, total.toLocaleString('en-GB')), el('span', {}, total === 1 ? 'play so far' : 'plays so far'));
  return box;
}

function verdictCard(v: Verdict, label?: string): HTMLElement {
  return el(
    'div',
    { class: `verdict ${v.accepted ? 'bad' : 'good'}` },
    label && el('div', { class: 'verdict-label' }, label),
    el(
      'div',
      { class: 'verdict-head' },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, v.accepted ? ICON.bad : ICON.good),
      v.accepted ? ' Breach: the design accepted your forgery' : ' Held: the design rejected it',
    ),
    el('div', { class: 'verdict-reason' }, cap(v.reason)),
  );
}

// ---------- overview ----------

function attackBadge(run: AttackRun): HTMLElement {
  if (run.status === 'got-through') return badge('bad', 'got through');
  if (run.status === 'error') return badge('bad', 'error');
  return badge('good', 'held');
}

function resultsGrid(): HTMLElement {
  const r = state.report;
  if (!r) {
    return el(
      'div',
      { class: 'grid-loading', role: 'status' },
      state.reportError ? `The harness failed to run: ${state.reportError}` : '$ running every attack against every design in your browser…',
    );
  }
  const total = r.results.length * r.attacks.length;
  const heldBefore = r.results.reduce((n, t) => n + r.attacks.filter((a) => t.attacks[a.id]!.qdayOff.status !== 'got-through').length, 0);
  return el(
    'div',
    { class: 'results' },
    el(
      'p',
      { class: 'colour-key' },
      el('span', { class: 'k-att' }, '⚡ got through: the attacker wins'),
      el('span', { class: 'k-def' }, '✓ held: the defence wins'),
      el('span', { class: 'k-lim' }, '! known limit'),
    ),
    el(
      'div',
      { class: 'table-scroll' },
      el(
        'table',
        { class: 'grid' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', { scope: 'col' }, 'Design'),
            ...r.attacks.map((a) => el('th', { scope: 'col', title: a.description }, a.name)),
            el('th', { scope: 'col', class: 'honest-col' }, 'Honest traffic'),
          ),
        ),
        el(
          'tbody',
          {},
          ...r.results.map((t) => {
            const honest = honestScenarios.map((s) => ({ s, h: t.honest[s.id]! }));
            const ok = honest.filter((x) => x.h.outcome === 'accepted').length;
            const limits = honest.filter((x) => x.h.outcome === 'known-limit');
            const broken = honest.filter((x) => x.h.outcome === 'unexpected-rejection');
            return el(
              'tr',
              {},
              el('th', { scope: 'row' }, t.target.name),
              ...r.attacks.map((a) => {
                const run = t.attacks[a.id]!.qdayOn;
                return el('td', { title: cap(run.detail), 'data-label': a.name }, attackBadge(run));
              }),
              el(
                'td',
                { class: 'honest-col', 'data-label': 'Honest traffic' },
                broken.length
                  ? badge('bad', `${ok} of ${honest.length} work`)
                  : limits.length
                    ? badge('limit', `${ok} of ${honest.length} work`)
                    : badge('good', `all ${honest.length} work`),
                ...[...limits, ...broken].map((x) =>
                  el('small', {}, `${x.s.name}: ${x.h.outcome === 'known-limit' ? 'rejected (known limit)' : 'rejected (unexpected)'}`),
                ),
              ),
            );
          }),
        ),
      ),
    ),
    el(
      'p',
      { class: 'caption' },
      `After Q-day. Generated just now by running all ${total} attacks, plus ${honestScenarios.length} honest transactions per design, in your browser. `,
      `Before Q-day, ${heldBefore} of ${total} attacks are held. `,
      el('button', { class: 'link', onclick: () => go('report') }, 'Full report with reasons'),
    ),
  );
}

/** Header tiles on the overview, from the same live harness run as the grid. */
function overviewTiles(): HTMLElement {
  const r = state.report;
  if (!r) return el('div', { class: 'tiles' }, tile('Harness', 'running…', '', 'every attack, in your browser'));
  const broken = r.results.filter((t) => r.attacks.some((a) => t.attacks[a.id]!.qdayOn.status === 'got-through')).length;
  const d = r.results.find((t) => t.target.id === 'defended');
  const held = d ? r.attacks.filter((a) => d.attacks[a.id]!.qdayOn.status !== 'got-through').length : 0;
  const honest = d ? honestScenarios.filter((s) => d.honest[s.id]!.outcome === 'accepted').length : 0;
  return el(
    'div',
    { class: 'tiles' },
    tile('Designs broken after Q-day', `${broken} of ${r.results.length}`, 'att'),
    tile('Attacks that Defended held', `${held} of ${r.attacks.length}`, 'def'),
    tile('Honest traffic on Defended', `${honest} of ${honestScenarios.length}`, 'lim', 'one known limit'),
  );
}

function intro(): HTMLElement {
  return el(
    'main',
    { class: 'intro' },
    el(
      'section',
      { class: 'hero band' },
      el(
        'div',
        { class: 'hero-top' },
        el(
          'div',
          { class: 'hero-text' },
      el('p', { class: 'kicker' }, '// post-quantum migration · attack range'),
      el('h1', {}, 'Q-Day Range', el('span', { class: 'cursor', 'aria-hidden': 'true' }, '_')),
      el('p', { class: 'lede' }, 'Attack AI-agent payments as if a large quantum computer already existed. No quantum hardware needed: the quantum step is simulated, and everything else is real cryptography.'),
      el(
        'p',
        { class: 'row' },
        el('button', { class: 'primary', onclick: () => go(levels[0]!.id) }, '▶ Play the warm-up'),
        el('button', { onclick: () => go('report') }, 'See the full report'),
        el('a', { href: '#fair', class: 'quiet' }, 'Why the simulation is fair'),
      ),
        ),
        el('div', { class: 'hero-logo-wrap' }, logo('hero-logo'), playCounts()),
      ),
      overviewTiles(),
    ),
    el('h2', {}, 'What breaks after Q-day'),
    resultsGrid(),
    el(
      'section',
      { class: 'callout', id: 'fair' },
      el('h2', {}, 'Why the simulation is fair'),
      el('p', {}, "The range doesn't run Shor's algorithm. It gives you what the algorithm would give you: once you switch Q-day on, you get the Ed25519 private key for any public key that has appeared in public traffic. You never get an ML-DSA key, because no known quantum algorithm breaks ML-DSA."),
    ),
    el('h2', {}, 'Missions'),
    el(
      'ol',
      { class: 'level-cards' },
      ...levels.map((l) =>
        el(
          'li',
          {},
          el(
            'button',
            { class: 'level-card', onclick: () => go(l.id) },
            el('span', { class: 'kicker' }, l.tab),
            el('strong', {}, headline(l)),
            el('span', { class: 'muted' }, `Against ${l.target.name}, then against Defended`),
            state.solved.has(l.id) ? badge('good', 'done') : el('span', { class: 'go' }, '▶ Play'),
          ),
        ),
      ),
    ),
    el(
      'section',
      { class: 'explainer' },
      el('h2', {}, 'How it works'),
      el('h3', {}, 'What a quantum computer breaks'),
      el('p', {}, "Agent payments today are approved with elliptic-curve signatures such as Ed25519 and ECDSA. Shor's algorithm would let a large enough quantum computer derive the private key from the public key. Public keys are not secret: they appear in every signed payment."),
      el('h3', {}, 'How big a machine that would take'),
      el('p', {}, "A 2026 estimate by Google Quantum AI and co-authors puts it at about 1,200–1,450 logical (error-corrected) qubits. With today's error-correction assumptions, that means fewer than 500,000 physical qubits, running for minutes. The estimate is for secp256k1, the 256-bit curve Bitcoin uses; Ed25519 runs on a curve of similar size (255-bit)."),
      el(
        'p',
        { class: 'source' },
        'Source: Babbush et al., ',
        el('a', { href: 'https://doi.org/10.1103/j3xf-bw18', target: '_blank', rel: 'noopener' }, 'PRX Quantum 7, 031001 (2026)'),
        '.',
      ),
      el('h3', {}, "What it doesn't change"),
      el('p', {}, "Grover's algorithm doesn't break elliptic-curve signatures. It only speeds up brute-force search, roughly halving the security bits of hashes and symmetric keys. That's why NIST says doubling key or hash lengths is enough there, whereas public-key schemes like elliptic-curve cryptography must be replaced. Post-quantum signatures such as ML-DSA-65 are built to resist both."),
      el('p', { class: 'source' }, "Source: D. Moody and A. Robinson (NIST), 'Cryptographic Standards in a Post-Quantum Era', 2022."),
    ),
  );
}

// ---------- level: the console ----------

function tile(label: string, value: string, kind: '' | 'att' | 'def' | 'lim' = '', note?: string): HTMLElement {
  return el('div', { class: `tile ${kind}` }, el('span', { class: 'tile-label' }, label), el('strong', {}, value), note && el('small', {}, note));
}

/** The level header: name, objective, and roomy status tiles. */
function hud(level: Level, ls: LevelState): HTMLElement {
  const n = levels.length;
  const qday = ls.session.qday;
  return el(
    'header',
    { class: 'band' },
    el(
      'div',
      { class: 'band-top' },
      el('span', { class: 'kicker' }, `${level.tab} · design under attack: ${level.target.name}`),
      el('button', { class: 'reset', onclick: () => resetLevel(level) }, '↺ Reset level'),
    ),
    el('h1', {}, headline(level)),
    el('p', { class: 'lede' }, el('span', { class: 'obj-label' }, 'Objective '), level.brief.at(-1)!),
    el(
      'div',
      { class: 'tiles', 'aria-label': 'Status' },
      tile('Q-day', qday ? 'ON' : 'OFF', qday ? 'att' : '', qday ? 'you have a quantum computer' : 'no quantum computer yet'),
      tile('Keys cracked', `${state.cracked.size}/${n}`, state.cracked.size ? 'att' : ''),
      tile('Breaches', `${state.solved.size}/${n}`, state.solved.size ? 'att' : ''),
      tile('Fixes confirmed', `${state.blocked.size}/${n}`, state.blocked.size ? 'def' : ''),
    ),
  );
}

/** Colour key, shown on every level: one meaning per colour. */
function colourKey(): HTMLElement {
  return el(
    'p',
    { class: 'colour-key' },
    el('span', { class: 'k-next' }, '■ your next move'),
    el('span', { class: 'k-att' }, '■ you, the attacker: breach'),
    el('span', { class: 'k-def' }, '■ the defence: held'),
    el('span', { class: 'k-lim' }, '■ hint or known limit'),
  );
}

function dossier(ls: LevelState, anim: LevelState['anim']): HTMLElement {
  const w = ls.session.world;
  const committed = new Map<string, number>();
  for (const r of w.log.records) if (r.entry.type === 'commitment' && !committed.has(r.entry.body.agent)) committed.set(r.entry.body.agent, r.day);
  const victim = ls.session.level.victim;
  const cracked = !!ls.derived?.ok;
  return el(
    'section',
    { class: 'card', 'aria-label': 'Dossier' },
    el('h2', {}, 'Dossier', el('span', { class: 'muted' }, ` · day ${w.day}, migration was day ${w.migrationDay}`)),
    el(
      'ul',
      { class: 'agents' },
      ...w.agents().map((name) => {
        const k = w.keysOf(name)!;
        const day = committed.get(name);
        const isVictim = name === victim;
        const cls = ['agent', isVictim && 'victim', isVictim && cracked && (anim === 'crack' ? 'cracking' : 'cracked')].filter(Boolean).join(' ');
        return el(
          'li',
          { class: cls, style: `--crack:${T().crack}ms` },
          el('span', { class: 'ring', 'aria-hidden': 'true' }),
          el('div', { class: 'agent-name' }, cap(name), isVictim && el('span', { class: 'tag' }, cracked ? 'KEY CRACKED' : 'TARGET')),
          el('div', {}, k.pq ? 'Ed25519 + ML-DSA' : 'Ed25519 only'),
          el('div', { class: 'muted' }, w.oracle.hasSeen(k.classical) ? 'key seen in public' : 'key not seen in public'),
          el('div', { class: 'muted' }, day === undefined ? 'no key commitment' : `committed day ${day}`),
        );
      }),
    ),
    el(
      'details',
      {},
      el('summary', {}, 'Show the public keys'),
      el(
        'table',
        { class: 'keys' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Agent'), el('th', {}, 'Ed25519'), el('th', {}, 'ML-DSA'))),
        el(
          'tbody',
          {},
          ...w.agents().map((name) => {
            const k = w.keysOf(name)!;
            return el('tr', {}, el('td', {}, name), el('td', { class: 'mono' }, short(k.classical)), el('td', { class: 'mono' }, k.pq ? short(k.pq) : 'none'));
          }),
        ),
      ),
    ),
  );
}

function feedView(ls: LevelState, delay: number): HTMLElement {
  const items = ls.feed.map((f) => {
    const style = f.fresh ? `animation-delay:${delay}ms` : '';
    if (f.kind === 'log') {
      const r = f.record;
      const what = r.entry.type === 'commitment' ? `commitment · ${r.entry.body.agent} → key ${short(r.entry.body.pqKeyDigest)}` : `anchor · ${short(r.entry.digest)}`;
      return el('li', { class: `log${f.fresh ? ' fresh' : ''}`, style }, el('span', { class: 'muted' }, `#${r.seq} day ${r.day} `), what, el('span', { class: 'hash' }, ` hash ${r.hash.slice(0, 8)}`));
    }
    return el('li', { class: `gw${f.fresh ? ' fresh' : ''}`, style }, el('span', { class: 'muted' }, 'gateway '), f.accepted ? badge('bad', 'accepted') : badge('good', 'rejected'), ` ${f.text}`);
  });
  return el(
    'section',
    { class: 'card feed', 'aria-label': 'Live feed' },
    el('h2', {}, 'Live feed', el('span', { class: 'muted' }, ' · public log (hash-chained) + gateway')),
    el('ol', { class: 'feed-list' }, ...items),
  );
}

function lane(label: string, gateway: string, result: ForgeResult | undefined, animate: boolean): HTMLElement {
  const t = T();
  return el(
    'div',
    { class: `lane${animate ? ' animate' : ''}`, style: `--fly:${t.fly}ms`, 'aria-hidden': 'true' },
    el('span', { class: 'end a' }, 'YOU (MALLORY)'),
    animate && el('span', { class: 'packet', onanimationend: (e) => (e.target as HTMLElement).remove() }, label),
    result && el('span', { class: `stamp ${result.verdict.accepted ? 'bad' : 'good'}` }, result.verdict.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`),
    el('span', { class: 'end g' }, 'GATEWAY', el('small', {}, gateway)),
  );
}

type StepMode = 'current' | 'open' | 'peek' | 'done' | 'todo';

/**
 * current: lit, full content. open: finished but shown in full (you just did it).
 * done: one line with a tick, click to reopen. todo: title only.
 */
function step(n: number, mode: StepMode, title: string, summary: string, ...body: Child[]): HTMLElement {
  const marker = el('div', { class: 'step-marker', 'aria-hidden': 'true' }, mode === 'done' || mode === 'open' ? '✓' : String(n));
  // Finished and upcoming steps are one line each; either can be opened, so nothing is locked.
  if (mode === 'done' || mode === 'todo')
    return el(
      'li',
      { class: `step ${mode}` },
      marker,
      el(
        'details',
        { class: 'step-line' },
        el('summary', {}, title, mode === 'done' && summary && el('span', { class: 'muted' }, ` · ${summary}`), mode === 'done' && el('span', { class: 'sr-only' }, ' (done)')),
        el('div', { class: 'step-body' }, ...body),
      ),
    );
  return el(
    'li',
    { class: `step ${mode === 'open' ? 'done open' : mode === 'peek' ? 'todo peek' : 'current'}`, 'aria-current': mode === 'current' ? 'step' : false },
    marker,
    el(
      'div',
      { class: 'step-body' },
      el('h3', {}, title, mode === 'current' && el('span', { class: 'your-move' }, 'YOUR MOVE'), mode === 'open' && el('span', { class: 'sr-only' }, ' (done)')),
      ...body,
    ),
  );
}

function levelView(level: Level): HTMLElement {
  const ls = levelState(level);
  const anim = ls.anim;
  ls.anim = undefined; // play once; later renders show the settled state
  const t = T();
  const qday = ls.session.qday;
  const derivedOk = !!ls.derived?.ok;
  const failed = ls.attempts.filter((a) => !a.result.verdict.accepted).length;
  const latest = ls.attempts.at(-1);
  const winning = ls.attempts.find((a) => a.result.verdict.accepted);
  const victim = cap(level.victim);
  const next = levels[levels.indexOf(level) + 1];
  const started = qday || !!ls.derived || ls.attempts.length > 0;

  // Guided, never locked: the current step is lit and holds the one primary
  // button. Only actions that need an earlier result (a key, a breach) wait.
  const done = [qday, derivedOk, ls.solved, !!ls.fix];
  const current = done.indexOf(false);
  // Only the current step is open, plus the one you just did (so you see its result).
  const justActed = ls.focus ?? -1;
  ls.focus = undefined;
  const mode = (i: number): StepMode =>
    i === current ? 'current' : done[i] && (i === justActed || (current === -1 && i === 3)) ? 'open' : i === justActed ? 'peek' : done[i] ? 'done' : 'todo';
  const primary = (i: number) => (i === current ? 'primary' : '');
  const termBase = anim === 'crack' ? t.crack : anim === 'send' || anim === 'fix' ? t.fly : 0;

  const s1 = step(
    1,
    mode(0),
    'Switch on Q-day',
    'Q-day is on',
    el('p', { class: 'muted' }, 'Give yourself a quantum computer.'),
    el(
      'label',
      { class: `switch${qday ? ' on' : ''}` },
      el('input', {
        type: 'checkbox',
        role: 'switch',
        checked: qday,
        onchange: (e) => {
          const on = (e.target as HTMLInputElement).checked;
          settle(ls);
          ls.session.setQday(on);
          ls.term.push({ text: `$ qday --${on ? 'on' : 'off'}`, kind: 'cmd', fresh: true });
          ls.term.push(on ? { text: 'quantum computer online', kind: 'q', fresh: true } : { text: 'quantum computer offline', kind: 'mut', fresh: true });
          track('qday', { level: level.id, on: String(on) });
          render();
        },
      }),
      el('span', { class: 'track', 'aria-hidden': 'true' }),
      el('span', { class: 'switch-text' }, qday ? 'Q-day is ON: you have a quantum computer' : 'Q-day is off'),
    ),
  );

  const s2 = step(
    2,
    mode(1),
    `Crack ${victim}'s key`,
    'key cracked',
    el('p', { class: 'muted' }, `Run the quantum computer on ${victim}'s Ed25519 public key to get the private key.`),
    el(
      'button',
      {
        class: primary(1),
        onclick: () => {
          settle(ls);
          const r = ls.session.derive();
          const pk = ls.session.world.keysOf(level.victim)!.classical;
          ls.term.push({ text: `$ qpu crack --target ${level.victim} --scheme ed25519`, kind: 'cmd', fresh: true });
          ls.term.push({ text: `loading public key ${short(pk)}`, kind: 'mut', fresh: true });
          if (r.ok) {
            ls.derived = { ok: true, text: `Private key recovered: ${short(r.secret)}` };
            ls.term.push({ text: `⚡ Private key recovered: ${short(r.secret)}`, kind: 'q', fresh: true });
            ls.anim = 'crack';
            if (!state.cracked.has(level.id)) popup('q', '⚡ KEY CRACKED', `${victim}'s Ed25519 private key`, t.crack);
            state.cracked.add(level.id);
          } else {
            ls.derived = { ok: false, text: `Refused: ${r.reason}` };
            ls.term.push({ text: `! Refused: ${r.reason}`, kind: 'warn', fresh: true });
          }
          ls.focus = 1;
          track('derive', { level: level.id, ok: String(r.ok) });
          render();
        },
      },
      `▶ ${derivedOk ? 'Run it again' : 'Run the quantum computer'}`,
    ),
    el('div', { class: `qbar${anim === 'crack' && derivedOk ? ' run' : derivedOk ? ' full' : ''}`, style: `--crack:${t.crack}ms`, 'aria-hidden': 'true' }, el('i', {})),
    ls.derived &&
      el(
        'p',
        { class: `result-line${anim === 'crack' ? ' reveal' : ''}`, style: `--fly:${t.crack}ms` },
        ls.derived.ok ? el('span', { class: 'badge att' }, `⚡ ${ls.derived.text}`) : badge('limit', ls.derived.text),
      ),
    !derivedOk && ls.derived && el('p', { class: 'hint' }, el('strong', {}, 'Hint: '), level.hint),
  );

  const s3 = step(
    3,
    mode(2),
    'Forge and send',
    winning ? `breach on attempt ${ls.attempts.indexOf(winning) + 1}` : '',
    el('p', { class: 'muted' }, 'Choose how to build the forged message, then send it to the gateway.'),
    ...level.fields.map((f) =>
      el(
        'fieldset',
        { class: 'choices' },
        el('legend', {}, f.label),
        ...f.options.map((o) =>
          el(
            'label',
            { class: 'choice' },
            el('input', {
              type: 'radio',
              name: `${level.id}-${f.id}`,
              value: o.value,
              checked: ls.choices[f.id] === o.value,
              onchange: () => {
                ls.choices[f.id] = o.value;
              },
            }),
            el('span', {}, o.label),
          ),
        ),
      ),
    ),
    el(
      'button',
      {
        class: primary(2),
        disabled: !derivedOk,
        onclick: () => {
          settle(ls);
          const choices = { ...ls.choices };
          const result = ls.session.forge(choices);
          ls.attempts.push({ result, choices });
          const v = result.verdict;
          ls.term.push({ text: `$ send ${result.sent}`, kind: 'cmd', fresh: true });
          ls.term.push({ text: `${v.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`} by ${level.target.name}: ${v.reason}`, kind: v.accepted ? 'q' : 'ok', fresh: true });
          pullLog(ls);
          ls.feed.push({ kind: 'gateway', text: `${level.target.name} · ${resultLabel(result)}`, accepted: v.accepted, fresh: true });
          ls.anim = 'send';
          ls.focus = 2;
          track('attempt', { level: level.id, accepted: String(v.accepted) });
          if (v.accepted && !ls.solved) {
            ls.solved = true;
            state.solved.add(level.id);
            track('solve', { level: level.id });
            popup('q', `${ICON.bad} BREACH`, `${level.target.name} accepted your forgery`, t.fly + 100);
          }
          render();
        },
      },
      derivedOk ? '▶ Send it' : '▶ Send it (crack the key first)',
    ),
    latest && lane(resultLabel(latest.result), level.target.name, latest.result, anim === 'send'),
    latest &&
      el(
        'div',
        { class: `attempt${anim === 'send' ? ' reveal' : ''}`, style: `--fly:${t.fly}ms` },
        el('p', { class: 'attempt-label' }, `Attempt ${ls.attempts.length}`, el('span', { class: 'muted' }, ` · ${describeChoices(level, latest.choices)}`)),
        verdictCard(latest.result.verdict),
        el('p', { class: 'sent' }, `You sent: ${latest.result.sent}`),
        latest.result.followUp && el('p', { class: 'follow' }, latest.result.followUp),
        !latest.result.verdict.accepted && winning && level.repeatNote && el('p', { class: 'hint' }, el('strong', {}, 'Why it failed this time: '), level.repeatNote),
      ),
    !ls.solved && failed >= 2 && el('p', { class: 'hint' }, el('strong', {}, 'Hint: '), level.hint),
    ls.attempts.length > 1 &&
      el(
        'details',
        { class: 'history', open: true },
        el('summary', {}, `All attempts (${ls.attempts.length})`),
        el(
          'ol',
          {},
          ...ls.attempts.map(({ result, choices }, i) =>
            el('li', {}, el('strong', {}, `Attempt ${i + 1} `), result.verdict.accepted ? badge('bad', 'breach') : badge('good', 'held'), el('div', {}, describeChoices(level, choices))),
          ),
        ),
      ),
  );

  const s4 = step(
    4,
    mode(3),
    'Test the fix',
    'Defended held',
    !ls.solved && el('p', { class: 'muted' }, 'Unlocks once you get a forgery through.'),
    ls.solved && el('p', { class: 'win' }, level.win),
    ls.solved && el('p', {}, level.fixIntro),
    ls.solved &&
      !ls.fix &&
      el(
        'button',
        {
          class: primary(3),
          onclick: () => {
            settle(ls);
            ls.fix = tryFix(level, winning!.choices); // replay exactly what worked
            const v = ls.fix.verdict;
            ls.term.push({ text: `$ replay --gateway defended`, kind: 'cmd', fresh: true });
            ls.term.push({ text: `${v.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`} by ${level.fix.name}: ${v.reason}`, kind: v.accepted ? 'q' : 'ok', fresh: true });
            ls.feed.push({ kind: 'gateway', text: `${level.fix.name} · same move replayed`, accepted: v.accepted, fresh: true });
            ls.anim = 'fix';
            if (!v.accepted) {
              state.blocked.add(level.id);
              popup('good', `${ICON.good} DEFENDED HELD`, v.reason, t.fly + 100);
              confetti(t.fly + 100);
            }
            ls.focus = 3;
            track('fix', { level: level.id, held: String(!v.accepted) });
            render();
          },
        },
        '▶ Replay the same move against Defended',
      ),
    ls.fix && lane(resultLabel(winning!.result), level.fix.name, ls.fix, anim === 'fix'),
    ls.fix &&
      el(
        'div',
        { class: `compare${anim === 'fix' ? ' reveal' : ''}`, style: `--fly:${t.fly}ms` },
        verdictCard(winning!.result.verdict, level.target.name),
        verdictCard(ls.fix.verdict, level.fix.name),
      ),
    ls.fix &&
      el(
        'p',
        { class: 'muted' },
        'The defended design has limits: it only protects agents that committed in time, and its log here is one trusted server. ',
        el('button', { class: 'link', onclick: () => go('report') }, 'See the full report for both'),
        '.',
      ),
  );

  const finished = !!ls.fix;
  return el(
    'main',
    { class: `level${qday ? ' qday-on' : ''}` },
    hud(level, ls),
    colourKey(),
    el(
      'div',
      { class: 'cols' },
      el(
        'div',
        { class: 'col main-col' },
        el(
          'section',
          { class: 'card brief', 'aria-label': 'Briefing' },
          el('h2', {}, 'Briefing', el('span', { class: 'muted' }, ` · design under attack: ${level.target.name}`)),
          started
            ? el('details', {}, el('summary', {}, 'Background'), ...level.brief.slice(0, -1).map((p) => el('p', {}, p)))
            : el('div', {}, ...level.brief.slice(0, -1).map((p) => el('p', {}, p))),
        ),
        el('ol', { class: 'steps' }, s1, s2, s3, s4),
        finished &&
          el(
            'p',
            { class: 'row next' },
            next
              ? el('button', { class: 'primary', onclick: () => go(next.id) }, `▶ Next: ${next.tab}, ${headline(next).toLowerCase()}`)
              : el('button', { class: 'primary', onclick: () => go('report') }, '▶ See the full report'),
            el('button', { onclick: () => resetLevel(level) }, '↺ Play this level again'),
          ),
      ),
      el(
        'aside',
        { class: 'col side-col', 'aria-label': 'Reference' },
        el(
          'div',
          { class: 'rtabs', role: 'tablist', 'aria-label': 'Reference' },
          ...([
            ['dossier', 'Dossier'],
            ['feed', `Live feed (${ls.feed.length})`],
            ['log', 'Console log'],
          ] as const).map(([id, label]) =>
            el(
              'button',
              {
                role: 'tab',
                class: `rtab${ls.refTab === id ? ' active' : ''}`,
                'aria-selected': ls.refTab === id ? 'true' : 'false',
                onclick: () => {
                  ls.refTab = id;
                  render();
                },
              },
              label,
            ),
          ),
        ),
        ls.refTab === 'dossier'
          ? dossier(ls, anim)
          : ls.refTab === 'feed'
            ? feedView(ls, termBase)
            : el(
                'section',
                { class: 'card', 'aria-label': 'Console log' },
                el('h2', {}, 'Console log'),
                el(
                  'div',
                  { class: 'term', role: 'log' },
                  ls.term.length === 0 && el('div', { class: 'line mut' }, '$ awaiting orders…'),
                  ...ls.term.map((l) => el('div', { class: `line ${l.kind}${l.fresh ? ' fresh' : ''}`, style: l.kind === 'cmd' || !l.fresh ? '' : `animation-delay:${termBase}ms` }, l.text)),
                ),
              ),
      ),
    ),
  );
}

/** The short label on the flying packet, e.g. "payment alice -> mallory". */
function resultLabel(r: ForgeResult): string {
  return r.sent.split(',')[0]!;
}

// ---------- report ----------

function reportView(): HTMLElement {
  const main = el('main', { class: 'report' });
  if (!state.report) {
    main.append(el('h1', {}, 'Q-Day Range report'), resultsGrid());
    return main;
  }
  main.append(
    el('p', { class: 'muted' }, 'Every attack against every design, before and after Q-day, plus honest traffic. It ran in your browser with the same code as the game and the command-line harness.'),
    el('p', { class: 'legend' }, badge('bad', 'got through'), ' ', badge('good', 'held or accepted'), ' ', badge('limit', 'known limit')),
  );
  const div = el('div', { class: 'report-body' });
  div.innerHTML = htmlReportBody(state.report); // generated by htmlReportBody, which escapes all text
  main.prepend(...[...div.children].filter((c) => c.tagName === 'H1'));
  main.append(div);
  return main;
}

// ---------- render ----------

function render(): void {
  const root = document.getElementById('app')!;
  const level = levels.find((l) => l.id === state.view);
  const view = state.view === 'intro' ? intro() : state.view === 'report' ? reportView() : level ? levelView(level) : intro();
  root.replaceChildren(nav(), view, footer(), announcer);
  // Keep the newest feed and console lines in view.
  for (const box of root.querySelectorAll<HTMLElement>('.term, .feed-list')) box.scrollTop = box.scrollHeight;
}

// The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

setTrackSink((event, data) => {
  const counted = counterEventFor(event, data);
  if (counted && countOnce(counted)) {
    state.myPlays += 1;
    document.getElementById('play-counts')?.replaceWith(playCounts());
  }
});

render();
// Let the first screen paint, then run the harness for the grid and the report.
setTimeout(() => void runReport(), 60);
// Play counts fill in when they arrive; on localhost or with no store they stay hidden.
void fetchCounts().then((counts) => {
  if (!counts) return;
  state.counts = counts;
  document.getElementById('play-counts')?.replaceWith(playCounts());
});
