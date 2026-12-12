// A design that rejects everything would pass every attack test. These check
// that each design still works for honest agents, and that the defended
// design's one known limit stays a limit (so the hijack cannot quietly reopen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../src/core/attack.ts';
import { buildWorld } from '../src/core/world.ts';
import { builtInTargets } from '../src/targets/index.ts';
import { classifyHonest, honestScenarios } from '../src/honest/scenarios.ts';

const EXPECTED_LIMITS: Record<string, string[]> = { defended: ['late-migrator'] };

for (const target of builtInTargets) {
  for (const scenario of honestScenarios) {
    const limited = EXPECTED_LIMITS[target.id]?.includes(scenario.id) ?? false;
    test(`${target.id}: honest ${scenario.id} -> ${limited ? 'rejected (known limit)' : 'accepted'}`, () => {
      const world = buildWorld({ qday: false });
      const verdict = scenario.run(world, new Gateway(world, target));
      assert.equal(classifyHonest(target, scenario.id, verdict), limited ? 'known-limit' : 'accepted', verdict.reason);
    });
  }
}

test('known limits declared by targets match the expectations here', () => {
  for (const target of builtInTargets) {
    assert.deepEqual(Object.keys(target.knownLimits ?? {}).sort(), (EXPECTED_LIMITS[target.id] ?? []).sort(), target.id);
  }
});
