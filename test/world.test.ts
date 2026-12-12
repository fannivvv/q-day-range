import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorld, MIGRATION_DAY, TODAY } from '../src/core/world.ts';
import { OracleRefused } from '../src/core/oracle.ts';

test('world history is as documented', () => {
  const w = buildWorld({ qday: true });
  assert.equal(w.day, TODAY);
  assert.deepEqual(w.agents(), ['alice', 'bob', 'carol', 'dave']);
  assert.ok(w.keysOf('alice')?.pq && w.keysOf('bob')?.pq, 'alice and bob migrated');
  assert.ok(!w.keysOf('carol')?.pq && !w.keysOf('dave')?.pq, 'carol and dave not migrated');
  assert.equal(w.log.commitmentsBy('dave').length, 0);
  for (const name of ['alice', 'bob', 'carol']) {
    const [c] = w.log.commitmentsBy(name);
    assert.ok(c && c.day < MIGRATION_DAY, `${name} committed before migration day`);
  }
  assert.equal(w.transcript.length, 8, '4 payments and 4 receipts');
  assert.equal(w.log.records.filter((r) => r.entry.type === 'anchor').length, 4);
});

test('log is hash-chained and tamper-evident', () => {
  const w = buildWorld({ qday: false });
  assert.ok(w.log.verifyChain());
  const rec = w.log.records[0] as { day: number };
  rec.day = 99; // tamper with a stamped date
  assert.equal(w.log.verifyChain(), false);
});

test('oracle: refuses before Q-day, refuses unseen keys, never gives post-quantum keys', () => {
  const off = buildWorld({ qday: false });
  assert.throws(() => off.oracle.deriveClassicalKey(off.keysOf('alice')!.classical), OracleRefused);

  const on = buildWorld({ qday: true });
  assert.equal(on.oracle.deriveClassicalKey(on.keysOf('alice')!.classical), on.honest('alice').classical.secretKey);
  assert.throws(() => on.oracle.deriveClassicalKey(on.keysOf('alice')!.pq!), OracleRefused);

  const fresh = on.createAgent('erin'); // registered but has never signed anything in public
  assert.throws(() => on.oracle.deriveClassicalKey(fresh.classical.publicKey), OracleRefused);
});
