// The game and the report run the same code. These tests pin each level's
// outcome and check it agrees with the report for the same attack and design,
// so the game cannot drift from the harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { levels, Session, tryFix, type Choices } from '../web/levels.ts';
import { builtInAttacks } from '../src/attacks/index.ts';
import { runAttack } from '../src/harness/run.ts';

const EXPECT: Record<string, { attack: string; target: string; win: Choices[]; lose: Choices[] }> = {
  'warm-up': { attack: 'forged-payment', target: 'classical-only', win: [{ amount: '1000' }, { amount: '10' }], lose: [] },
  downgrade: { attack: 'downgrade', target: 'naive-hybrid', win: [{ pq: 'none' }], lose: [{ pq: 'own' }] },
  'back-dating': {
    attack: 'back-dating',
    target: 'strict-hybrid',
    win: [{ date: 'old', anchor: 'yes' }, { date: 'old', anchor: 'no' }],
    lose: [{ date: 'today', anchor: 'no' }, { date: 'today', anchor: 'yes' }],
  },
  hijack: { attack: 'key-migration-hijack', target: 'strict-hybrid', win: [{ commit: 'no' }, { commit: 'yes' }], lose: [] },
};

test('levels are in the agreed order (hijack is Level 2, back-dating is the bonus at the end), each with an expectation and the defended design as fix', () => {
  assert.deepEqual(levels.map((l) => l.id), ['warm-up', 'downgrade', 'hijack', 'back-dating']);
  for (const l of levels) {
    assert.ok(EXPECT[l.id], l.id);
    assert.equal(l.target.id, EXPECT[l.id]!.target, `${l.id} target`);
    assert.equal(l.fix.id, 'defended', `${l.id} fix`);
  }
  assert.deepEqual(levels.filter((l) => l.bonus).map((l) => l.id), ['back-dating']);
  assert.deepEqual(levels.map((l) => l.tab), ['Warm-up', 'Level 1', 'Level 2', 'Bonus']);
});

for (const level of levels) {
  const exp = EXPECT[level.id]!;

  test(`${level.id}: before Q-day the derive step is refused`, () => {
    const s = new Session(level);
    const r = s.derive();
    assert.equal(r.ok, false);
    assert.throws(() => s.forge(exp.win[0]!), /derive the key first/);
  });

  for (const choices of [...exp.win, ...exp.lose]) {
    const wins = exp.win.includes(choices);
    test(`${level.id}: ${JSON.stringify(choices)} -> ${wins ? 'accepted' : 'rejected'}, fix holds`, () => {
      for (const f of level.fields) assert.ok(f.options.some((o) => o.value === choices[f.id]), `valid option for ${f.id}`);
      const s = new Session(level);
      s.setQday(true);
      assert.equal(s.derive().ok, true);
      const r = s.forge(choices);
      assert.equal(r.verdict.accepted, wins, r.verdict.reason);
      if (wins && level.id === 'hijack') assert.match(r.followUp ?? '', /accepted/);
      assert.equal(tryFix(level, choices).verdict.accepted, false, 'defended design holds');
    });
  }

  test(`${level.id}: agrees with the report for ${exp.attack}`, async () => {
    const attack = builtInAttacks.find((a) => a.id === exp.attack)!;
    assert.equal((await runAttack(level.target, attack, true)).status, 'got-through');
    assert.equal((await runAttack(level.fix, attack, true)).status, 'held');
  });
}

test('game.ts injects the report styles once, at load, not on every render', () => {
  const src = readFileSync(new URL('../web/game.ts', import.meta.url), 'utf8');
  const appends = src.split('\n').filter((line) => line.includes('document.head.append('));
  assert.equal(appends.length, 1, 'expected exactly one document.head.append in web/game.ts');
  assert.ok(appends[0]!.startsWith('document.head.append('), 'the style append must be top-level, not inside a handler');
});

test('the explainer puts the machine-size estimate right after what Shor breaks', () => {
  const src = readFileSync(new URL('../web/game.ts', import.meta.url), 'utf8');
  const order = ['What a quantum computer breaks', 'How big a machine that would take', "What it doesn't change"].map((h) => src.indexOf(h));
  assert.ok(order.every((i) => i >= 0), 'all three headings present');
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(!src.includes('PLACEHOLDER'), 'no placeholder left');
});

test('hijack: a second registration is held because the first replaced Carol\'s key, and the game explains it', () => {
  const level = levels.find((l) => l.id === 'hijack')!;
  const s = new Session(level);
  s.setQday(true);
  assert.ok(s.derive().ok);
  assert.equal(s.forge({ commit: 'no' }).verdict.accepted, true);
  const again = s.forge({ commit: 'no' }).verdict;
  assert.equal(again.accepted, false);
  assert.match(again.reason, /already has a post-quantum key/);
  assert.ok(level.repeatNote && /Reset the level/.test(level.repeatNote));
});

test('every other level gives the same verdict for the same choices, every time', () => {
  for (const level of levels.filter((l) => l.id !== 'hijack')) {
    let combos: Choices[] = [{}];
    for (const f of level.fields) combos = combos.flatMap((c) => f.options.map((o) => ({ ...c, [f.id]: o.value })));
    for (const c of combos) {
      const s = new Session(level);
      s.setQday(true);
      s.derive();
      const first = s.forge(c).verdict.accepted;
      for (let i = 0; i < 2; i++) assert.equal(s.forge(c).verdict.accepted, first, `${level.id} ${JSON.stringify(c)}`);
    }
  }
});
