// Copy this file, rename it, and run:
//
//   npm run harness -- path/to/your-attack.ts
//
// Your attack runs against every design, before and after Q-day, in a fresh
// world each time. Everything you can see and do is on `ctx`; see
// src/core/attack.ts (AttackContext) for the full list.
import type { Attack } from '../src/core/attack.ts';

export const myAttack: Attack = {
  kind: 'attack',
  id: 'my-attack', // unique, kebab-case
  name: 'My attack', // shown as a column in the report
  description: 'One sentence: what the attacker does and what it hopes the design accepts.',
  run(ctx) {
    // 1. Pick a victim and look up their public keys.
    const victim = ctx.keysOf('alice');
    if (!victim) return { succeeded: false, detail: 'no victim' };

    // 2. After Q-day, derive their classical private key. (Throws before Q-day;
    //    the harness records that as "held (no Q)".)
    const secret = ctx.quantum.deriveClassicalKey(victim.classical);

    // 3. Forge something and submit it. Return whether the design accepted it.
    const body = { kind: 'payment' as const, from: 'alice', to: 'mallory', amount: 1, nonce: 'mine-1', day: ctx.today };
    const verdict = ctx.submit.payment({ body, sigs: { classical: ctx.crypto.classical.sign(body, secret) } });
    return { succeeded: verdict.accepted, detail: verdict.reason };
  },
};
