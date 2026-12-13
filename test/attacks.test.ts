// Every attack must get through the designs it is meant to break and be held
// by the others. If a change quietly alters a design, these fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtInAttacks } from '../src/attacks/index.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { runAttack, runRange } from '../src/harness/run.ts';

// After Q-day: which designs each attack is expected to break.
const BREAKS: Record<string, string[]> = {
  'forged-payment': ['classical-only'],
  downgrade: ['classical-only', 'naive-hybrid'],
  'back-dating': ['classical-only', 'naive-hybrid', 'strict-hybrid'],
  'key-migration-hijack': ['classical-only', 'naive-hybrid', 'strict-hybrid'],
};

test('every built-in attack has an expectation', () => {
  assert.deepEqual(builtInAttacks.map((a) => a.id).sort(), Object.keys(BREAKS).sort());
});

for (const attack of builtInAttacks) {
  for (const target of builtInTargets) {
    const expected = BREAKS[attack.id]!.includes(target.id) ? 'got-through' : 'held';

    test(`after Q-day: ${attack.id} vs ${target.id} -> ${expected}`, async () => {
      const run = await runAttack(target, attack, true);
      assert.equal(run.status, expected, run.detail);
    });

    test(`before Q-day: ${attack.id} vs ${target.id} -> blocked`, async () => {
      const run = await runAttack(target, attack, false);
      assert.equal(run.status, 'no-quantum', run.detail);
    });
  }
}

test('the defended design holds against every attack', async () => {
  const defended = builtInTargets.find((t) => t.id === 'defended')!;
  for (const attack of builtInAttacks) {
    assert.equal((await runAttack(defended, attack, true)).status, 'held', attack.id);
  }
});

test('example plug-in attack loads and the defended design holds against it', async () => {
  const { commitmentSquat } = await import('../examples/attacks/commitment-squat.ts');
  const defended = builtInTargets.find((t) => t.id === 'defended')!;
  const strict = builtInTargets.find((t) => t.id === 'strict-hybrid')!;
  assert.equal((await runAttack(defended, commitmentSquat, true)).status, 'held');
  assert.equal((await runAttack(strict, commitmentSquat, true)).status, 'got-through');
});

test('the cost table reports real sizes even when timing is off (as in the browser)', async () => {
  const { costs } = await runRange(builtInTargets, builtInAttacks, { timedRuns: 0 });
  assert.deepEqual(
    [costs.classical.signatureBytes, costs.classical.publicKeyBytes, costs.postQuantum.signatureBytes, costs.postQuantum.publicKeyBytes],
    [64, 32, 3309, 1952],
  );
  assert.equal(costs.classical.signMs, null);
  // With no timings, the footnote must not talk about timings.
  assert.equal(costs.note, 'Sizes are fixed by the standards and hold for any implementation.');
  assert.doesNotMatch(costs.note, /ms|timing|warm-up/i);
});
