// The browser game. All logic lives in levels.ts and the harness; this file
// only draws it.
import { levels, Session, track, tryFix, type Choices, type ForgeResult, type Level } from './levels.ts';
import { builtInAttacks } from '../src/attacks/index.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { runRange } from '../src/harness/run.ts';
import { htmlReportBody, REPORT_CSS } from '../src/harness/report.ts';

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
  reportHtml: '' as string,
  reportRunning: false,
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

function go(view: string): void {
  state.view = view;
  track('view', { view });
  // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
  window.scrollTo(0, 0);
}

// ---------- views ----------

function nav(): HTMLElement {
  const item = (id: string, label: string, extra = '') =>
    el('button', { class: `tab${state.view === id ? ' active' : ''}${extra}`, onclick: () => go(id) }, label);
  return el(
    'nav',
    {},
    item('intro', 'How it works'),
    ...levels.map((l) => item(l.id, `${l.tab}${l.bonus ? ' (bonus)' : ''}${state.solved.has(l.id) ? ' ·  done' : ''}`)),
    item('report', 'Full report'),
  );
}

function intro(): HTMLElement {
  return el(
    'main',
    { class: 'intro' },
    el('h1', {}, 'Q-Day Range'),
    el('p', { class: 'lede' }, 'Attack AI-agent payments as if a large quantum computer already existed. No quantum hardware needed: the quantum step is simulated, and everything else is real cryptography.'),
    el('h2', {}, 'What a quantum computer breaks'),
    el('p', {}, "Agent payments today are approved with elliptic-curve signatures such as Ed25519 and ECDSA. Shor's algorithm would let a large enough quantum computer derive the private key from the public key. Public keys are not secret: they appear in every signed payment."),
    el('h2', {}, "What it doesn't change"),
    el('p', {}, "Grover's algorithm speeds up brute-force search, which matters for symmetric keys and hashes. It doesn't let anyone forge these signatures, so it doesn't change the picture here. Post-quantum signatures such as ML-DSA-65 are built to resist both."),
    el('h2', {}, 'How big a machine that would take'),
    el('p', { class: 'placeholder' }, 'PLACEHOLDER: published estimate of the quantum computer needed to break 256-bit elliptic-curve keys, with its source. To be added after checking.'),
    el('h2', {}, 'Why the simulation is fair'),
    el('p', {}, "The range doesn't run Shor's algorithm. It gives you what the algorithm would give you: once you switch Q-day on, you get the Ed25519 private key for any public key that has appeared in public traffic. You never get an ML-DSA key, because no known quantum algorithm breaks ML-DSA."),
    el('h2', {}, 'The levels'),
    el(
      'ol',
      {},
      ...levels.map((l) => el('li', {}, el('strong', {}, `${l.title}${l.bonus ? ' (bonus)' : ''}`), `: against ${l.target.name}, then against Defended.`)),
    ),
    el('p', {}, el('button', { class: 'primary', onclick: () => go(levels[0]!.id) }, 'Start the warm-up')),
  );
}

function worldPanel(ls: LevelState): HTMLElement {
  const w = ls.session.world;
  const commitments = w.log.records.filter((r) => r.entry.type === 'commitment');
  return el(
    'section',
    { class: 'panel world' },
    el(
      'label',
      { class: `switch${ls.session.qday ? ' on' : ''}` },
      el('input', {
        type: 'checkbox',
        checked: ls.session.qday,
        onchange: (e) => {
          ls.session.setQday((e.target as HTMLInputElement).checked);
          track('qday', { level: ls.session.level.id, on: String(ls.session.qday) });
          // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
        },
      }),
      el('span', {}, ls.session.qday ? 'Q-day: ON. The attacker has a quantum computer.' : 'Q-day: off'),
    ),
    el('p', { class: 'muted' }, `Today is day ${w.day}. Migration day was day ${w.migrationDay}.`),
    el(
      'table',
      {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Agent'), el('th', {}, 'Ed25519 key'), el('th', {}, 'ML-DSA key'), el('th', {}, 'Seen in public'))),
      el(
        'tbody',
        {},
        ...w.agents().map((name) => {
          const k = w.keysOf(name)!;
          return el(
            'tr',
            { class: name === ls.session.level.victim ? 'victim' : '' },
            el('td', {}, name),
            el('td', { class: 'mono' }, short(k.classical)),
            el('td', { class: 'mono' }, k.pq ? short(k.pq) : 'not migrated'),
            el('td', {}, w.oracle.hasSeen(k.classical) ? 'yes' : 'no'),
          );
        }),
      ),
    ),
    el('h3', {}, 'Public log: key commitments'),
    el('ul', { class: 'log' }, ...commitments.map((r) => el('li', {}, `day ${r.day}: ${r.entry.type === 'commitment' ? r.entry.body.agent : ''} committed to a future ML-DSA key`))),
  );
}

function attackPanel(level: Level, ls: LevelState): HTMLElement {
  const derived = ls.derived;
  const failed = ls.attempts.filter((a) => !a.result.verdict.accepted).length;
  return el(
    'section',
    { class: 'panel attack' },
    el('h3', {}, `1. Derive ${level.victim}'s private key`),
    el(
      'button',
      {
        onclick: () => {
          const r = ls.session.derive();
          ls.derived = r.ok
            ? { ok: true, text: `Got it: ${short(r.secret)} (the Ed25519 private key behind ${level.victim}'s public key)` }
            : { ok: false, text: `Refused: ${r.reason}` };
          track('derive', { level: level.id, ok: String(r.ok) });
          // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
        },
      },
      `Run the quantum computer on ${level.victim}'s public key`,
    ),
    derived && el('p', { class: derived.ok ? 'good' : 'refused' }, derived.text),
    el('h3', {}, '2. Forge and send'),
    ...level.fields.map((f) =>
      el(
        'fieldset',
        {},
        el('legend', {}, f.label),
        ...f.options.map((o) =>
          el(
            'label',
            { class: 'option' },
            el('input', {
              type: 'radio',
              name: `${level.id}-${f.id}`,
              value: o.value,
              checked: ls.choices[f.id] === o.value,
              onchange: () => {
                ls.choices[f.id] = o.value;
              },
            }),
            ` ${o.label}`,
          ),
        ),
      ),
    ),
    el(
      'button',
      {
        class: 'primary',
        disabled: !derived?.ok,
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
          // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
        },
      },
      derived?.ok ? 'Send it' : 'Send it (derive the key first)',
    ),
    el(
      'ol',
      { class: 'attempts' },
      ...ls.attempts.map(({ result }) =>
        el(
          'li',
          { class: result.verdict.accepted ? 'through' : 'held' },
          el('div', { class: 'sent' }, `Sent: ${result.sent}`),
          el('div', { class: 'verdict' }, result.verdict.accepted ? `GOT THROUGH: ${result.verdict.reason}` : `Rejected: ${result.verdict.reason}`),
          result.followUp && el('div', { class: 'follow' }, result.followUp),
        ),
      ),
    ),
    !ls.solved && (failed >= 2 || (!derived?.ok && ls.derived)) && el('p', { class: 'hint' }, `Hint: ${level.hint}`),
  );
}

function outcome(level: Level, ls: LevelState): HTMLElement | false {
  if (!ls.solved) return false;
  const winning = ls.attempts.find((a) => a.result.verdict.accepted)!;
  const idx = levels.indexOf(level);
  const next = levels[idx + 1];
  return el(
    'section',
    { class: 'panel outcome' },
    el('p', { class: 'win' }, level.win),
    el('h3', {}, 'Does the fix hold?'),
    el('p', {}, level.fixIntro),
    ls.fix
      ? el(
          'p',
          { class: ls.fix.verdict.accepted ? 'through' : 'held-big' },
          ls.fix.verdict.accepted ? `GOT THROUGH: ${ls.fix.verdict.reason}` : `Held: ${ls.fix.verdict.reason}.`,
        )
      : el(
          'button',
          {
            onclick: () => {
              ls.fix = tryFix(level, winning.choices); // replay exactly what worked
              track('fix', { level: level.id, held: String(!ls.fix.verdict.accepted) });
              // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
            },
          },
          'Try the same move against the defended design',
        ),
    ls.fix &&
      el(
        'p',
        { class: 'muted' },
        'The defended design has limits: it only protects agents that committed in time, and its log here is one trusted server. See the full report for both.',
      ),
    el(
      'p',
      { class: 'row' },
      next && el('button', { class: 'primary', onclick: () => go(next.id) }, `Next: ${next.tab}${next.bonus ? ' (bonus)' : ''}`),
      el('button', { onclick: () => go('report') }, 'See the full report'),
    ),
  );
}

function levelView(level: Level): HTMLElement {
  const ls = levelState(level);
  return el(
    'main',
    { class: 'level' },
    el('h1', {}, level.title, level.bonus && el('span', { class: 'tag' }, 'bonus')),
    el('p', { class: 'muted' }, `Design under attack: ${level.target.name}.`),
    ...level.brief.map((p) => el('p', {}, p)),
    el('div', { class: 'grid' }, worldPanel(ls), attackPanel(level, ls)),
    outcome(level, ls),
    el(
      'p',
      {},
      el(
        'button',
        {
          class: 'link',
          onclick: () => {
            state.levels.delete(level.id);
            // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
          },
        },
        'Reset this level',
      ),
    ),
  );
}

function reportView(): HTMLElement {
  const main = el(
    'main',
    { class: 'report' },
    el('h1', {}, 'Full report'),
    el('p', {}, 'Every attack against every design, before and after Q-day, plus honest traffic. It runs in your browser with the same code as the game and the command-line harness.'),
  );
  if (state.reportHtml) {
    const div = el('div', {});
    div.innerHTML = state.reportHtml; // generated by htmlReportBody, which escapes all text
    main.append(div);
  } else {
    main.append(
      el(
        'button',
        {
          class: 'primary',
          disabled: state.reportRunning,
          onclick: async () => {
            state.reportRunning = true;
            // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
            await new Promise((r) => setTimeout(r, 30)); // let the button repaint
            const report = await runRange(builtInTargets, builtInAttacks, { machine: 'this browser', timedRuns: 0 });
            state.reportHtml = htmlReportBody(report);
            state.reportRunning = false;
            track('report');
            // The report's own table styles, scoped to the report view.
document.head.append(el('style', {}, REPORT_CSS.replace(/\bbody\s*\{[^}]*\}/, '').replace(/^\s*:root[^}]*\}/m, '')));

render();
          },
        },
        state.reportRunning ? 'Running every attack…' : 'Run the full report',
      ),
    );
  }
  return main;
}

function footer(): HTMLElement {
  return el(
    'footer',
    {},
    el(
      'p',
      {},
      "This tests example designs written for the range, not any named proposal. The post-quantum library (@noble/post-quantum) is not independently audited; it is checked against NIST's test vectors. The public log here is one server the range runs; in real use it would be a transparency log, a blockchain, or several independent anchors. This is a first check of known attack classes, not an audit.",
    ),
  );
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
