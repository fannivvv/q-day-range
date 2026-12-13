// The browser game. All logic lives in levels.ts and the harness; this file
// only draws it. Animations are decoration only: every result is computed
// first, by the real code, and the animation then reveals it.
import { levels, Session, track, tryFix, type Choices, type ForgeResult, type Level } from './levels.ts';
import { builtInAttacks } from '../src/attacks/index.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { runRange, type AttackRun, type RangeReport } from '../src/harness/run.ts';
import { htmlReportBody, REPORT_CSS } from '../src/harness/report.ts';
import { honestScenarios } from '../src/honest/scenarios.ts';
import type { Verdict } from '../src/core/types.ts';
import type { LogRecord } from '../src/core/world.ts';

type Child = Node | string | null | undefined | false;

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
  /** Which step is on screen; undefined means the current one. */
  viewStep?: number;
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

/** Pop-ups and confetti belong to the moment they celebrate: clear them when the view changes. */
function clearEffects(): void {
  for (const e of document.querySelectorAll('.popup, .confetti')) e.remove();
}

function resetLevel(level: Level): void {
  clearEffects();
  state.levels.delete(level.id);
  track('reset', { level: level.id });
  render();
  window.scrollTo(0, 0);
}

function go(view: string, anchor?: string): void {
  clearEffects();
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
    el('button', { class: 'brand', onclick: () => go('intro') }, el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '◆'), ' Q-DAY RANGE'),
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
  );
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

/** The hero's stat cards, from the same live harness run as the grid. */
function overviewStats(): HTMLElement {
  const r = state.report;
  if (!r) return el('div', { class: 'stats' }, statCard('Running the harness', '…', '', 'every attack, in your browser'));
  const broken = r.results.filter((t) => r.attacks.some((a) => t.attacks[a.id]!.qdayOn.status === 'got-through')).length;
  const defended = r.results.find((t) => t.target.id === 'defended');
  const heldByDefended = defended ? r.attacks.filter((a) => defended.attacks[a.id]!.qdayOn.status !== 'got-through').length : 0;
  const honestOk = defended ? honestScenarios.filter((s) => defended.honest[s.id]!.outcome === 'accepted').length : 0;
  const total = r.results.length * r.attacks.length;
  const heldBefore = r.results.reduce((n, t) => n + r.attacks.filter((a) => t.attacks[a.id]!.qdayOff.status !== 'got-through').length, 0);
  return el(
    'div',
    { class: 'stats' },
    statCard('Designs broken after Q-day', `${broken} of ${r.results.length}`, 'att'),
    statCard('Attacks the defended design held', `${heldByDefended} of ${r.attacks.length}`, 'def'),
    statCard('Honest traffic on Defended', `${honestOk} of ${honestScenarios.length}`, 'lim', 'one known limit, shown below'),
    statCard('Held before Q-day', total === heldBefore ? `all ${total}` : `${heldBefore} of ${total}`, '', 'no quantum computer, no breach'),
  );
}

function intro(): HTMLElement {
  return el(
    'main',
    { class: 'intro' },
    el(
      'section',
      { class: 'hero band' },
      el('div', { class: 'band-top' }, el('span', { class: 'kicker' }, 'Post-quantum migration · attack range')),
      el('h1', {}, 'Attack AI-agent payments as if Q-day had already happened.'),
      el('p', { class: 'lede' }, 'No quantum hardware needed: the quantum step is simulated, and everything else is real cryptography. Play the attacker against four designs, then see whether the fix holds.'),
      el(
        'p',
        { class: 'row' },
        el('button', { class: 'cta', onclick: () => go(levels[0]!.id) }, '▶ Play the warm-up'),
        el('button', { class: 'ghost', onclick: () => go('report') }, 'See the full report'),
        el('a', { href: '#fair', class: 'quiet' }, 'Why the simulation is fair'),
      ),
      overviewStats(),
    ),
    el(
      'ol',
      { class: 'stepper static', 'aria-label': 'How a level works' },
      ...STEPS.map((title, i) => el('li', {}, el('span', { class: 'dot', 'aria-hidden': 'true' }, String(i + 1)), el('strong', {}, title), el('small', {}, STEP_NOTES[i]))),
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

/** One agent card; the target gets the cracking ring. */
function agentCard(ls: LevelState, name: string, anim: LevelState['anim']): HTMLElement {
  const w = ls.session.world;
  const k = w.keysOf(name)!;
  const commitment = w.log.records.find((r) => r.entry.type === 'commitment' && r.entry.body.agent === name);
  const isVictim = name === ls.session.level.victim;
  const cracked = isVictim && !!ls.derived?.ok;
  const cls = ['agent', isVictim && 'victim', cracked && (anim === 'crack' ? 'cracking' : 'cracked')].filter(Boolean).join(' ');
  return el(
    'div',
    { class: cls, style: `--crack:${T().crack}ms` },
    el('span', { class: 'ring', 'aria-hidden': 'true' }),
    el('div', { class: 'agent-name' }, cap(name), isVictim && el('span', { class: 'tag' }, cracked ? 'KEY CRACKED' : 'TARGET')),
    el('div', {}, k.pq ? 'Ed25519 + ML-DSA' : 'Ed25519 only'),
    el('div', { class: 'muted' }, `${w.oracle.hasSeen(k.classical) ? 'key seen in public' : 'key not seen in public'} · ${commitment ? `committed day ${commitment.day}` : 'no key commitment'}`),
  );
}

function lane(label: string, gateway: string, result: ForgeResult | undefined, animate: boolean): HTMLElement {
  const t = T();
  return el(
    'div',
    { class: `lane${animate ? ' animate' : ''}`, style: `--fly:${t.fly}ms`, 'aria-hidden': 'true' },
    el('span', { class: 'end a' }, 'YOU'),
    animate && el('span', { class: 'packet', onanimationend: (e) => (e.target as HTMLElement).remove() }, label),
    result && el('span', { class: `stamp ${result.verdict.accepted ? 'bad' : 'good'}` }, result.verdict.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`),
    el('span', { class: 'end g' }, 'GATEWAY', el('small', {}, gateway)),
  );
}

const STEPS = ['Switch on Q-day', 'Crack the key', 'Forge and send', 'Test the fix'];
const STEP_NOTES = ['give yourself a quantum computer', "derive the target's private key", 'get a forgery accepted', 'same move against Defended'];

function stepper(ls: LevelState, done: boolean[], current: number, shown: number): HTMLElement {
  return el(
    'ol',
    { class: 'stepper', 'aria-label': 'Steps' },
    ...STEPS.map((title, i) =>
      el(
        'li',
        { class: [done[i] ? 'done' : i === current ? 'current' : 'todo', i === shown && 'shown'].filter(Boolean).join(' ') },
        el(
          'button',
          {
            'aria-current': i === shown ? 'step' : false,
            onclick: () => {
              ls.viewStep = i;
              render();
            },
          },
          el('span', { class: 'dot', 'aria-hidden': 'true' }, done[i] ? '✓' : String(i + 1)),
          el('strong', {}, title, done[i] && el('span', { class: 'sr-only' }, ' (done)')),
          el('small', {}, STEP_NOTES[i]),
        ),
      ),
    ),
  );
}

function statCard(label: string, value: string, kind: '' | 'att' | 'def' | 'lim' = '', note?: string): HTMLElement {
  return el('div', { class: `stat ${kind}` }, el('span', { class: 'stat-label' }, label), el('strong', {}, value), note && el('small', {}, note));
}

function worldTabs(ls: LevelState): HTMLElement {
  const w = ls.session.world;
  const tab = (id: LevelState['refTab'], label: string) =>
    el(
      'button',
      {
        role: 'tab',
        class: `pill${ls.refTab === id ? ' active' : ''}`,
        'aria-selected': ls.refTab === id ? 'true' : 'false',
        onclick: () => {
          ls.refTab = id;
          render();
        },
      },
      label,
    );
  let body: HTMLElement;
  if (ls.refTab === 'feed') {
    body = el(
      'ol',
      { class: 'feed-list' },
      ...ls.feed.map((f) => {
        if (f.kind === 'log') {
          const r = f.record;
          const what = r.entry.type === 'commitment' ? `commitment · ${r.entry.body.agent} → key ${short(r.entry.body.pqKeyDigest)}` : `anchor · ${short(r.entry.digest)}`;
          return el('li', {}, el('span', { class: 'muted' }, `#${r.seq} · day ${r.day} · `), what, el('span', { class: 'hash' }, ` · hash ${r.hash.slice(0, 8)}`));
        }
        return el('li', {}, el('span', { class: 'muted' }, 'gateway · '), f.accepted ? badge('bad', 'accepted') : badge('good', 'rejected'), ` ${f.text}`);
      }),
    );
  } else if (ls.refTab === 'log') {
    body = el(
      'div',
      { class: 'term', role: 'log' },
      ls.term.length === 0 && el('div', { class: 'line mut' }, '$ awaiting orders…'),
      ...ls.term.map((l) => el('div', { class: `line ${l.kind}` }, l.text)),
    );
  } else {
    body = el(
      'div',
      {},
      el('p', { class: 'muted small' }, `Today is day ${w.day}. Migration day was day ${w.migrationDay}.`),
      el('div', { class: 'agents' }, ...w.agents().map((name) => agentCard(ls, name, undefined))),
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
  return el(
    'section',
    { class: 'world', 'aria-label': 'The world' },
    el('div', { class: 'pills', role: 'tablist' }, tab('dossier', 'Agents'), tab('feed', `Public log + gateway (${ls.feed.length})`), tab('log', 'Console log')),
    el('div', { class: 'card' }, body),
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
  const objective = level.brief.at(-1)!;
  const started = qday || !!ls.derived || ls.attempts.length > 0;

  // One step on screen at a time. The stepper shows where you are; any step
  // can be opened from it, so nothing is locked except what needs a key or a breach.
  const done = [qday, derivedOk, ls.solved, !!ls.fix];
  const current = done.indexOf(false);
  const shown = ls.viewStep ?? (current === -1 ? 3 : current);
  const primary = (i: number) => (i === current ? 'primary' : '');
  const show = (i: number) => {
    ls.viewStep = i;
  };
  const continueTo = (i: number) =>
    el('p', { class: 'row continue' }, el('button', { class: 'primary', onclick: () => { ls.viewStep = undefined; render(); window.scrollTo(0, 0); } }, `Continue: ${STEPS[i]} →`));

  let card: HTMLElement;
  if (shown === 0) {
    card = el(
      'section',
      { class: 'step-card', 'aria-label': STEPS[0] },
      el('h2', {}, '1 · Switch on Q-day'),
      el('p', { class: 'muted' }, 'Give yourself a large quantum computer. Without one, the key cannot be cracked.'),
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
            ls.term.push({ text: `$ qday --${on ? 'on' : 'off'}`, kind: 'cmd' });
            ls.term.push(on ? { text: 'quantum computer online', kind: 'q' } : { text: 'quantum computer offline', kind: 'mut' });
            ls.viewStep = undefined;
            track('qday', { level: level.id, on: String(on) });
            render();
          },
        }),
        el('span', { class: 'track', 'aria-hidden': 'true' }),
        el('span', { class: 'switch-text' }, qday ? 'Q-day is ON: you have a quantum computer' : 'Q-day is off'),
      ),
    );
  } else if (shown === 1) {
    card = el(
      'section',
      { class: 'step-card', 'aria-label': STEPS[1] },
      el('h2', {}, `2 · Crack ${victim}'s key`),
      el('p', { class: 'muted' }, `${victim}'s Ed25519 public key has appeared in public. Run the quantum computer on it to get the private key.`),
      agentCard(ls, level.victim, anim),
      el(
        'p',
        { class: 'row' },
        el(
          'button',
          {
            class: primary(1),
            onclick: () => {
              settle(ls);
              const r = ls.session.derive();
              ls.term.push({ text: `$ qpu crack --target ${level.victim} --scheme ed25519`, kind: 'cmd' });
              if (r.ok) {
                ls.derived = { ok: true, text: `Private key recovered: ${short(r.secret)}` };
                ls.term.push({ text: `⚡ Private key recovered: ${short(r.secret)}`, kind: 'q' });
                ls.anim = 'crack';
                if (!state.cracked.has(level.id)) popup('q', '⚡ KEY CRACKED', `${victim}'s Ed25519 private key`, t.crack);
                state.cracked.add(level.id);
              } else {
                ls.derived = { ok: false, text: `Refused: ${r.reason}` };
                ls.term.push({ text: `! Refused: ${r.reason}`, kind: 'warn' });
              }
              show(1);
              track('derive', { level: level.id, ok: String(r.ok) });
              render();
            },
          },
          `▶ ${derivedOk ? 'Run it again' : `Run the quantum computer on ${victim}'s key`}`,
        ),
      ),
      (anim === 'crack' || derivedOk) && el('div', { class: `qbar${anim === 'crack' ? ' run' : ' full'}`, style: `--crack:${t.crack}ms`, 'aria-hidden': 'true' }, el('i', {})),
      ls.derived &&
        el(
          'p',
          { class: `result-line${anim === 'crack' ? ' reveal' : ''}`, style: `--fly:${t.crack}ms` },
          ls.derived.ok ? el('span', { class: 'badge att' }, `⚡ ${ls.derived.text}`) : badge('limit', ls.derived.text),
        ),
      !derivedOk && ls.derived && el('p', { class: 'hint' }, el('strong', {}, 'Hint: '), level.hint),
      derivedOk && !ls.solved && el('div', { class: anim === 'crack' ? 'reveal' : '', style: `--fly:${t.crack}ms` }, continueTo(2)),
    );
  } else if (shown === 2) {
    card = el(
      'section',
      { class: 'step-card', 'aria-label': STEPS[2] },
      el('h2', {}, '3 · Forge and send'),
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
            ls.term.push({ text: `$ send ${result.sent}`, kind: 'cmd' });
            ls.term.push({ text: `${v.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`} by ${level.target.name}: ${v.reason}`, kind: v.accepted ? 'q' : 'ok' });
            pullLog(ls);
            ls.feed.push({ kind: 'gateway', text: `${level.target.name} · ${resultLabel(result)}`, accepted: v.accepted });
            ls.anim = 'send';
            show(2);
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
          latest.result.followUp && el('p', { class: 'follow' }, latest.result.followUp),
          !latest.result.verdict.accepted && winning && level.repeatNote && el('p', { class: 'hint' }, el('strong', {}, 'Why it failed this time: '), level.repeatNote),
          latest.result.verdict.accepted && el('p', { class: 'win' }, level.win),
          ls.solved && !ls.fix && continueTo(3),
        ),
      !ls.solved && failed >= 2 && el('p', { class: 'hint' }, el('strong', {}, 'Hint: '), level.hint),
      ls.attempts.length > 1 &&
        el(
          'details',
          { class: 'history' },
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
  } else {
    card = el(
      'section',
      { class: 'step-card', 'aria-label': STEPS[3] },
      el('h2', {}, '4 · Test the fix'),
      !ls.solved && el('p', { class: 'muted' }, 'Get a forgery through first (step 3). Then replay the same move against the defended design.'),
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
              ls.term.push({ text: `$ replay --gateway defended`, kind: 'cmd' });
              ls.term.push({ text: `${v.accepted ? `${ICON.bad} ACCEPTED` : `${ICON.good} REJECTED`} by ${level.fix.name}: ${v.reason}`, kind: v.accepted ? 'q' : 'ok' });
              ls.feed.push({ kind: 'gateway', text: `${level.fix.name} · same move replayed`, accepted: v.accepted });
              ls.anim = 'fix';
              ls.viewStep = undefined;
              if (!v.accepted) {
                state.blocked.add(level.id);
                popup('good', `${ICON.good} DEFENDED HELD`, v.reason, t.fly + 100);
                confetti(t.fly + 100);
              }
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
          { class: 'muted small' },
          'The defended design has limits: it only protects agents that committed in time, and its log here is one trusted server. ',
          el('button', { class: 'link', onclick: () => go('report') }, 'See the full report'),
          '.',
        ),
      ls.fix &&
        el(
          'p',
          { class: 'row next' },
          next
            ? el('button', { class: 'primary', onclick: () => go(next.id) }, `▶ Next: ${next.tab}, ${headline(next).toLowerCase()}`)
            : el('button', { class: 'primary', onclick: () => go('report') }, '▶ See the full report'),
          el('button', { onclick: () => resetLevel(level) }, '↺ Play this level again'),
        ),
    );
  }

  const result = ls.fix
    ? statCard('Result', ls.fix.verdict.accepted ? 'Defended broke' : 'Defended held', ls.fix.verdict.accepted ? 'att' : 'def', `breach against ${level.target.name}, fix confirmed`)
    : ls.solved
      ? statCard('Result', 'Breach', 'att', `${level.target.name} accepted your forgery`)
      : statCard('Result', 'No breach yet', '', ls.attempts.length ? `${ls.attempts.length} attempt${ls.attempts.length > 1 ? 's' : ''}` : 'nothing sent');

  return el(
    'main',
    { class: `level${qday ? ' qday-on' : ''}` },
    el(
      'section',
      { class: 'hero band' },
      el(
        'div',
        { class: 'band-top' },
        el('span', { class: 'kicker' }, `${level.tab} · design under attack: ${level.target.name}`),
        el('button', { class: 'ghost', onclick: () => resetLevel(level) }, '↺ Reset level'),
      ),
      el('h1', {}, headline(level)),
      el('p', { class: 'lede' }, objective),
      el(
        'div',
        { class: 'stats' },
        statCard('Q-day', qday ? 'ON' : 'Off', qday ? 'att' : '', qday ? 'you have a quantum computer' : 'no quantum computer yet'),
        statCard(`${victim}'s key`, derivedOk ? 'Cracked' : 'Safe', derivedOk ? 'att' : '', derivedOk ? 'private key recovered' : 'not cracked yet'),
        result,
      ),
    ),
    !started
      ? el('section', { class: 'brief' }, ...level.brief.slice(0, -1).map((p) => el('p', {}, p)))
      : el('details', { class: 'brief' }, el('summary', {}, 'Briefing'), ...level.brief.slice(0, -1).map((p) => el('p', {}, p))),
    stepper(ls, done, current, shown),
    card,
    worldTabs(ls),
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

render();
// Let the first screen paint, then run the harness for the grid and the report.
setTimeout(() => void runReport(), 60);
