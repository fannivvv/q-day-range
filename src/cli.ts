// npm run harness -- [--qday on|off|both] [--out DIR] [extra-attack-or-target.ts ...]
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Attack } from './core/attack.ts';
import type { Target } from './core/types.ts';
import { builtInAttacks } from './attacks/index.ts';
import { builtInTargets } from './targets/index.ts';
import { runRange } from './harness/run.ts';
import { htmlReport, terminalReport } from './harness/report.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    qday: { type: 'string', default: 'both' },
    out: { type: 'string', default: 'report' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`Usage: npm run harness -- [--qday on|off|both] [--out DIR] [file.ts ...]

Runs every attack against every design and writes DIR/index.html.
Extra files may export attacks ({ kind: 'attack', ... }) or targets ({ kind: 'target', ... }).`);
  process.exit(0);
}

if (!['on', 'off', 'both'].includes(values.qday!)) {
  console.error(`--qday must be on, off or both (got ${values.qday})`);
  process.exit(2);
}

const attacks: Attack[] = [...builtInAttacks];
const targets: Target[] = [...builtInTargets];

for (const file of positionals) {
  const mod = (await import(pathToFileURL(resolve(file)).href)) as Record<string, unknown>;
  let found = 0;
  for (const value of Object.values(mod)) {
    const kind = (value as { kind?: unknown } | null)?.kind;
    if (kind === 'attack') attacks.push(value as Attack), found++;
    if (kind === 'target') targets.push(value as Target), found++;
  }
  if (found === 0) {
    console.error(`${file}: no export with kind 'attack' or 'target'`);
    process.exit(2);
  }
  console.log(`loaded ${found} plug-in(s) from ${file}`);
}

const ids = [...attacks.map((a) => `attack:${a.id}`), ...targets.map((t) => `target:${t.id}`)];
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dupes.length) {
  console.error(`duplicate ids: ${dupes.join(', ')}`);
  process.exit(2);
}

const report = await runRange(targets, attacks, {
  machine: `${os.cpus()[0]?.model ?? 'unknown CPU'}, ${process.platform} ${process.arch}, Node ${process.version}`,
});
console.log(terminalReport(report, { off: values.qday !== 'on', on: values.qday !== 'off' }));

const outDir = resolve(values.out!);
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'index.html'), htmlReport(report));
writeFileSync(
  resolve(outDir, 'report.json'),
  JSON.stringify({ ...report, attacks: report.attacks.map(({ id, name, description }) => ({ id, name, description })) }, null, 2),
);
console.log(`\nReport written to ${resolve(outDir, 'index.html')}`);

const crashed = report.results.some((r) => Object.values(r.attacks).some((a) => a.qdayOff.status === 'error' || a.qdayOn.status === 'error'));
process.exit(crashed ? 1 : 0);
