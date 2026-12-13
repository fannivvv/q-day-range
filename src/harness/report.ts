import type { AttackRun, RangeReport } from './run.ts';
import { honestScenarios, type HonestOutcome } from '../honest/scenarios.ts';

const ATTACK_LABEL: Record<AttackRun['status'], string> = {
  'got-through': 'GOT THROUGH',
  held: 'held',
  'no-quantum': 'held',
  error: 'ERROR',
};

const HONEST_LABEL: Record<HonestOutcome, string> = {
  accepted: 'accepted',
  'known-limit': 'rejected (known limit)',
  'unexpected-rejection': 'REJECTED (unexpected)',
};

const ms = (x: number | null) => (x === null ? 'not measured' : `${x} ms`);

// ---------- terminal ----------

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ');
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

export function terminalReport(report: RangeReport, modes: { off: boolean; on: boolean }): string {
  const out: string[] = [];
  const attackHeader = ['Design', ...report.attacks.map((a) => a.name)];
  const attackRows = (mode: 'qdayOff' | 'qdayOn') =>
    report.results.map((r) => [r.target.name, ...report.attacks.map((a) => ATTACK_LABEL[r.attacks[a.id]![mode].status])]);

  out.push(`Q-Day Range  ·  attack suite v${report.suiteVersion}  ·  ${report.generatedAt}`, '');
  if (modes.off) out.push('BEFORE Q-DAY: no quantum computer yet, so the attacker cannot derive any private key.', table(attackHeader, attackRows('qdayOff')), '');
  if (modes.on) out.push('AFTER Q-DAY (attacker can derive any classical key it has seen)', table(attackHeader, attackRows('qdayOn')), '');

  out.push(
    'HONEST TRAFFIC (does the design still work?)',
    table(
      ['Design', ...honestScenarios.map((s) => s.name)],
      report.results.map((r) => [r.target.name, ...honestScenarios.map((s) => HONEST_LABEL[r.honest[s.id]!.outcome])]),
    ),
    '',
  );

  const limits = report.results.flatMap((r) =>
    Object.entries(r.target.knownLimits ?? {}).map(([id, why]) => `  ${r.target.name} / ${id}: ${why}`),
  );
  if (limits.length) out.push('KNOWN LIMITS', ...limits, '');

  const c = report.costs;
  out.push(
    'COST',
    `  ${c.classical.name}: signature ${c.classical.signatureBytes} B, public key ${c.classical.publicKeyBytes} B, sign ${ms(c.classical.signMs)}, verify ${ms(c.classical.verifyMs)}`,
    `  ${c.postQuantum.name}: signature ${c.postQuantum.signatureBytes} B, public key ${c.postQuantum.publicKeyBytes} B, sign ${ms(c.postQuantum.signMs)}, verify ${ms(c.postQuantum.verifyMs)}`,
    `  Timing: ${c.method}.`,
    `  Machine: ${c.machine}.`,
    `  Note: ${c.note}`,
    '',
    'ASSUMPTIONS',
    ...report.assumptions.map((a) => `  - ${a}`),
  );
  return out.join('\n');
}

// ---------- HTML ----------

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Icons as well as colour, so the tables read without colour.
const icon = (cls: 'bad' | 'ok' | 'limit') => `<span class="icon" aria-hidden="true">${cls === 'bad' ? '⚡' : cls === 'ok' ? '✓' : '!'}</span> `;

function attackCell(run: AttackRun): string {
  const cls = run.status === 'got-through' || run.status === 'error' ? 'bad' : 'ok';
  // Before Q-day the reason is the same everywhere and stated once above the table.
  if (run.status === 'no-quantum') return `<td class="${cls}">${icon(cls)}${esc(ATTACK_LABEL[run.status])}</td>`;
  return `<td class="${cls}" title="${esc(run.detail)}">${icon(cls)}${esc(ATTACK_LABEL[run.status])}<small>${esc(run.detail)}</small></td>`;
}

function honestCell(outcome: HonestOutcome, reason: string): string {
  const cls = outcome === 'accepted' ? 'ok' : outcome === 'known-limit' ? 'limit' : 'bad';
  return `<td class="${cls}">${icon(cls)}${esc(HONEST_LABEL[outcome])}<small>${esc(reason)}</small></td>`;
}

export function htmlReportBody(report: RangeReport): string {
  const attackTable = (mode: 'qdayOff' | 'qdayOn') => `
    <table>
      <thead><tr><th>Design</th>${report.attacks.map((a) => `<th title="${esc(a.description)}">${esc(a.name)}</th>`).join('')}</tr></thead>
      <tbody>${report.results
        .map((r) => `<tr><th>${esc(r.target.name)}</th>${report.attacks.map((a) => attackCell(r.attacks[a.id]![mode])).join('')}</tr>`)
        .join('')}</tbody>
    </table>`;

  const honestTable = `
    <table>
      <thead><tr><th>Design</th>${honestScenarios.map((s) => `<th title="${esc(s.description)}">${esc(s.name)}</th>`).join('')}</tr></thead>
      <tbody>${report.results
        .map((r) => `<tr><th>${esc(r.target.name)}</th>${honestScenarios.map((s) => honestCell(r.honest[s.id]!.outcome, r.honest[s.id]!.reason)).join('')}</tr>`)
        .join('')}</tbody>
    </table>`;

  const designs = report.results
    .map(
      (r) => `
    <section class="design">
      <h3>${esc(r.target.name)}</h3>
      <p>${esc(r.target.description)}</p>
      <ul>${r.target.policy.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      ${Object.entries(r.target.knownLimits ?? {})
        .map(([id, why]) => `<p class="limit-note"><strong>Known limit (${esc(id)}):</strong> ${esc(why)}</p>`)
        .join('')}
    </section>`,
    )
    .join('');

  const c = report.costs;
  const costRow = (x: typeof c.classical) =>
    `<tr><th>${esc(x.name)}</th><td>${x.signatureBytes} B</td><td>${x.publicKeyBytes} B</td><td>${ms(x.signMs)}</td><td>${ms(x.verifyMs)}</td></tr>`;

  return `
<h1>Q-Day Range report</h1>
<p class="meta">Attack suite v${esc(report.suiteVersion)} · generated ${esc(report.generatedAt)} · no quantum hardware used</p>

<h2>Before Q-day</h2>
<p>No quantum computer yet, so the attacker cannot derive any private key. Every attack is held for that reason unless a cell says otherwise.</p>
${attackTable('qdayOff')}

<h2>After Q-day</h2>
<p>The attacker can derive the Ed25519 private key for any public key it has seen in public traffic.</p>
${attackTable('qdayOn')}

<h2>Honest traffic</h2>
<p>A design that rejects everything would pass every attack. These rows show whether it still works for honest agents.</p>
${honestTable}

<h2>Designs</h2>
${designs}

<h2>Cost</h2>
<table>
  <thead><tr><th>Scheme</th><th>Signature</th><th>Public key</th><th>Sign (median)</th><th>Verify (median)</th></tr></thead>
  <tbody>${costRow(c.classical)}${costRow(c.postQuantum)}</tbody>
</table>
<p class="meta">Timing: ${esc(c.method)}. Machine: ${esc(c.machine)}.</p>
<p class="meta">${esc(c.note)}</p>

<h2>Assumptions</h2>
<ul class="assumptions">${report.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
`;
}

export const REPORT_CSS = `
  :root { color-scheme: light dark; --bad: #b42318; --limit: #8a6100; --muted: #6b7280; }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
  h1 { margin-bottom: 0; }
  .meta { color: var(--muted); margin-top: .25rem; }
  table { border-collapse: collapse; width: 100%; margin: .5rem 0 1.5rem; }
  th, td { border: 1px solid #d0d5dd; padding: .5rem .6rem; text-align: left; vertical-align: top; }
  thead th { background: color-mix(in srgb, currentColor 6%, transparent); }
  td small { display: block; color: var(--muted); font-size: .8em; margin-top: .2rem; }
  td.bad { color: var(--bad); font-weight: 600; background: color-mix(in srgb, var(--bad) 12%, transparent); }
  td.limit { color: var(--limit); font-weight: 600; background: color-mix(in srgb, var(--limit) 12%, transparent); }
  td .icon { font-weight: 700; }
  .design { border-top: 1px solid #d0d5dd; padding-top: .5rem; }
  .limit-note { color: var(--limit); }
  .assumptions li { margin-bottom: .3rem; }
`;

export function htmlReport(report: RangeReport): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Q-Day Range report</title>
<style>${REPORT_CSS}</style>
</head>
<body>
${htmlReportBody(report)}</body>
</html>
`;
}
