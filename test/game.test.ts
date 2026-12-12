// The game and the report run the same code. These tests pin each level's
// outcome and check it agrees with the report for the same attack and design,
// so the game cannot drift from the harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
