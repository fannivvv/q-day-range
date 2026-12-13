// The browser game. All logic lives in levels.ts and the harness; this file
// only draws it.
import { levels, Session, track, tryFix, type Choices, type ForgeResult, type Level } from './levels.ts';
import { builtInAttacks } from '../src/attacks/index.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { runRange, type AttackRun, type RangeReport } from '../src/harness/run.ts';
import { htmlReportBody, REPORT_CSS } from '../src/harness/report.ts';
import { honestScenarios } from '../src/honest/scenarios.ts';
import type { Verdict } from '../src/core/types.ts';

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
/** The player's choices in words, e.g. "ML-DSA signature: Leave it off, like an older client". */
const describeChoices = (level: Level, choices: Choices) =>
  level.fields.map((f) => `${f.label}: ${f.options.find((o) => o.value === choices[f.id])?.label ?? choices[f.id]}`).join(' · ');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Level 1: downgrade" -> "Downgrade" (the tab already says "Level 1"). */
const headline = (l: Level) => cap(l.title.replace(/^[^:]+:\s*/, ''));

// Every verdict carries a word and an icon as well as a colour, so it reads without colour.
const ICON = { bad: '✗', good: '✓', limit: '!' } as const;
function badge(kind: keyof typeof ICON, text: string): HTMLElement {
  return el('span', { class: `badge ${kind}` }, el('span', { class: 'icon', 'aria-hidden': 'true' }, ICON[kind]), ` ${text}`);
}

// ---------- state ----------

interface LevelState {
  session: Session;
  choices: Choices;
  derived?: { ok: boolean; text: string };
  attempts: { result: ForgeResult; choices: Choices }[];
  solved: boolean;
  fix?: ForgeResult;
}

const state = {
  view: 'intro' as string,
  levels: new Map<string, LevelState>(),
  solved: new Set<string>(),
  report: null as RangeReport | null,
  reportError: '' as string,
};

function levelState(level: Level): LevelState {
  let s = state.levels.get(level.id);
  if (!s) {
    const choices: Choices = {};
    for (const f of level.fields) choices[f.id] = f.options[0]!.value;
    s = { session: new Session(level), choices, attempts: [], solved: false };
    state.levels.set(level.id, s);
  }
  return s;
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
    el('button', { class: 'brand', onclick: () => go('intro') }, 'Q-Day Range'),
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
      v.accepted ? ' Got through: the design accepted it' : ' Held: the design rejected it',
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
      state.reportError ? `The harness failed to run: ${state.reportError}` : 'Running every attack against every design in your browser…',
    );
  }
  const total = r.results.length * r.attacks.length;
  const heldBefore = r.results.reduce((n, t) => n + r.attacks.filter((a) => t.attacks[a.id]!.qdayOff.status !== 'got-through').length, 0);
  return el(
    'div',
    { class: 'results' },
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

function intro(): HTMLElement {
  return el(
    'main',
    { class: 'intro' },
    el(
      'section',
      { class: 'hero' },
      el('p', { class: 'kicker' }, 'Post-quantum migration · attack range'),
      el('h1', {}, 'Q-Day Range'),
      el('p', { class: 'lede' }, 'Attack AI-agent payments as if a large quantum computer already existed. No quantum hardware needed: the quantum step is simulated, and everything else is real cryptography.'),
      el(
        'p',
        { class: 'row' },
        el('button', { class: 'primary', onclick: () => go(levels[0]!.id) }, 'Play the warm-up'),
        el('button', { onclick: () => go('report') }, 'See the full report'),
        el('a', { href: '#fair', class: 'quiet' }, 'Why the simulation is fair'),
      ),
    ),
    el('h2', {}, 'What breaks after Q-day'),
    resultsGrid(),
    el(
      'section',
      { class: 'callout', id: 'fair' },
      el('h2', {}, 'Why the simulation is fair'),
      el('p', {}, "The range doesn't run Shor's algorithm. It gives you what the algorithm would give you: once you switch Q-day on, you get the Ed25519 private key for any public key that has appeared in public traffic. You never get an ML-DSA key, because no known quantum algorithm breaks ML-DSA."),
    ),
    el('h2', {}, 'Play it'),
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
            state.solved.has(l.id) ? badge('good', 'done') : el('span', { class: 'go' }, 'Play →'),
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

// ---------- level ----------

function worldPanel(ls: LevelState): HTMLElement {
  const w = ls.session.world;
  const committed = new Map<string, number>();
  for (const r of w.log.records) if (r.entry.type === 'commitment') committed.set(r.entry.body.agent, r.day);
  const victim = ls.session.level.victim;
  return el(
    'aside',
    { class: 'world', 'aria-label': 'The world' },
    el('h2', {}, 'The world'),
    el('p', { class: 'muted' }, `Today is day ${w.day}. Migration day was day ${w.migrationDay}.`),
    el(
      'ul',
      { class: 'agents' },
      ...w.agents().map((name) => {
        const k = w.keysOf(name)!;
        const day = committed.get(name);
        return el(
          'li',
          { class: `agent${name === victim ? ' victim' : ''}` },
          el('div', { class: 'agent-name' }, cap(name), name === victim && el('span', { class: 'target-tag' }, 'target')),
          el('div', {}, k.pq ? 'Migrated: Ed25519 + ML-DSA' : 'Not migrated: Ed25519 only'),
          el('div', { class: 'muted' }, w.oracle.hasSeen(k.classical) ? 'Ed25519 key seen in public' : 'Ed25519 key not seen in public'),
          el('div', { class: 'muted' }, day === undefined ? 'No key commitment' : `Committed to a future key on day ${day}`),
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

type StepStatus = 'done' | 'current' | 'todo';

function step(n: number, status: StepStatus, title: string, ...body: Child[]): HTMLElement {
  return el(
    'li',
    { class: `step ${status}` },
    el('div', { class: 'step-marker', 'aria-hidden': 'true' }, status === 'done' ? '✓' : String(n)),
    el('div', { class: 'step-body' }, el('h3', {}, title, status === 'done' && el('span', { class: 'sr-only' }, ' (done)')), ...body),
  );
}

function levelView(level: Level): HTMLElement {
  const ls = levelState(level);
  const qday = ls.session.qday;
  const derivedOk = !!ls.derived?.ok;
  const failed = ls.attempts.filter((a) => !a.result.verdict.accepted).length;
  const latest = ls.attempts.at(-1);
  const winning = ls.attempts.find((a) => a.result.verdict.accepted);
  const victim = cap(level.victim);

  // Steps are guided (the next one is highlighted) but never locked, except where
  // the game needs an earlier result: you can't send without a key, or replay a win you haven't had.
  const done = [qday, derivedOk, ls.solved, !!ls.fix];
  const current = done.indexOf(false);
  const status = (i: number): StepStatus => (done[i] ? 'done' : i === current ? 'current' : 'todo');
  const next = levels[levels.indexOf(level) + 1];

  const s1 = step(
    1,
    status(0),
    'Switch on Q-day',
    el(
      'label',
      { class: 'switch' },
      el('input', {
        type: 'checkbox',
        role: 'switch',
        checked: qday,
        onchange: (e) => {
          ls.session.setQday((e.target as HTMLInputElement).checked);
          track('qday', { level: level.id, on: String(ls.session.qday) });
          render();
        },
      }),
      el('span', { class: 'track', 'aria-hidden': 'true' }),
      el('span', {}, qday ? 'Q-day is ON: the attacker has a quantum computer' : 'Q-day is off: no quantum computer yet'),
    ),
  );

  const s2 = step(
    2,
    status(1),
    `Break ${victim}'s key`,
    el('p', { class: 'muted' }, `Run the quantum computer on ${victim}'s Ed25519 public key to get the private key.`),
    el(
      'button',
      {
        onclick: () => {
          const r = ls.session.derive();
          ls.derived = r.ok ? { ok: true, text: `Private key recovered: ${short(r.secret)}` } : { ok: false, text: `Refused: ${r.reason}` };
          track('derive', { level: level.id, ok: String(r.ok) });
          render();
        },
      },
      derivedOk ? 'Run it again' : 'Run the quantum computer',
    ),
    ls.derived && el('p', { class: 'result-line' }, ls.derived.ok ? badge('good', ls.derived.text) : badge('limit', ls.derived.text)),
  );

  const s3 = step(
    3,
    status(2),
    'Forge and send',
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
        class: 'primary',
        disabled: !derivedOk,
        onclick: () => {
          const choices = { ...ls.choices };
          const result = ls.session.forge(choices);
          ls.attempts.push({ result, choices });
          track('attempt', { level: level.id, accepted: String(result.verdict.accepted) });
          if (result.verdict.accepted && !ls.solved) {
            ls.solved = true;
            state.solved.add(level.id);
            track('solve', { level: level.id });
          }
          render();
        },
      },
      derivedOk ? 'Send it' : 'Send it (break the key first)',
    ),
    latest &&
      el(
        'div',
        { class: 'attempt', 'aria-live': 'polite' },
        el('p', { class: 'attempt-label' }, `Attempt ${ls.attempts.length}`, el('span', { class: 'muted' }, ` · ${describeChoices(level, latest.choices)}`)),
        verdictCard(latest.result.verdict),
        el('p', { class: 'sent' }, `You sent: ${latest.result.sent}`),
        latest.result.followUp && el('p', { class: 'follow' }, latest.result.followUp),
        !latest.result.verdict.accepted && winning && level.repeatNote && el('p', { class: 'hint' }, el('strong', {}, 'Why it failed this time: '), level.repeatNote),
      ),
    !ls.solved && (failed >= 2 || (ls.derived && !ls.derived.ok)) && el('p', { class: 'hint' }, el('strong', {}, 'Hint: '), level.hint),
    ls.attempts.length > 1 &&
      el(
        'details',
        { class: 'history', open: true },
        el('summary', {}, `All attempts (${ls.attempts.length})`),
        el(
          'ol',
          {},
          ...ls.attempts.map(({ result, choices }, i) =>
            el(
              'li',
              {},
              el('strong', {}, `Attempt ${i + 1} `),
              result.verdict.accepted ? badge('bad', 'got through') : badge('good', 'held'),
              el('div', {}, describeChoices(level, choices)),
            ),
          ),
        ),
      ),
  );

  const s4 = step(
    4,
    status(3),
    'Try it against the defended design',
    !ls.solved && el('p', { class: 'muted' }, 'Unlocks once a forgery gets through.'),
    ls.solved && el('p', { class: 'win' }, level.win),
    ls.solved && el('p', {}, level.fixIntro),
    ls.solved &&
      !ls.fix &&
      el(
        'button',
        {
          class: 'primary',
          onclick: () => {
            ls.fix = tryFix(level, winning!.choices); // replay exactly what worked
            track('fix', { level: level.id, held: String(!ls.fix.verdict.accepted) });
            render();
          },
        },
        'Replay the same move against Defended',
      ),
    ls.fix && el('div', { class: 'compare' }, verdictCard(winning!.result.verdict, level.target.name), verdictCard(ls.fix.verdict, level.fix.name)),
    ls.fix &&
      el(
        'p',
        { class: 'muted' },
        'The defended design has limits: it only protects agents that committed in time, and its log here is one trusted server. ',
        el('button', { class: 'link', onclick: () => go('report') }, 'See the full report for both'),
        '.',
      ),
  );

  return el(
    'main',
    { class: `level${qday ? ' qday-on' : ''}` },
    el(
      'div',
      { class: 'level-head' },
      el('div', {}, el('p', { class: 'kicker' }, level.tab), el('h1', {}, headline(level))),
      el('button', { class: 'reset', onclick: () => resetLevel(level) }, '↺ Reset level'),
    ),
    el('p', { class: 'target-line' }, 'Design under attack: ', el('strong', {}, level.target.name)),
    el('div', { class: 'brief' }, ...level.brief.map((p) => el('p', {}, p))),
    el('div', { class: 'level-grid' }, el('ol', { class: 'steps' }, s1, s2, s3, s4), worldPanel(ls)),
    ls.fix &&
      el(
        'p',
        { class: 'row next' },
        next
          ? el('button', { class: 'primary', onclick: () => go(next.id) }, `Next: ${next.tab}, ${headline(next).toLowerCase()}`)
          : el('button', { class: 'primary', onclick: () => go('report') }, 'See the full report'),
        el('button', { onclick: () => resetLevel(level) }, '↺ Play this level again'),
      ),
  );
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
  root.replaceChildren(nav(), view, footer());
}

// The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
// Let the first screen paint, then run the harness for the grid and the report.
setTimeout(() => void runReport(), 60);
