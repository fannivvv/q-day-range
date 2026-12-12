import type { Attack } from '../core/attack.ts';
import type { Receipt } from '../core/types.ts';

/**
 * Forge a receipt from Bob dated before migration day, when a classical
 * signature alone was still the rule. The attacker also anchors it in the log,
 * but the log stamps today's date, not the date on the receipt.
 */
export const backDating: Attack = {
  kind: 'attack',
  id: 'back-dating',
  name: 'Back-dated receipt',
  description: "Derive Bob's classical key and forge a receipt dated two days before migration day, for a payment that never happened.",
  run(ctx) {
    const bob = ctx.keysOf('bob');
    if (!bob) return { succeeded: false, detail: 'no bob in this world' };
    const secret = ctx.quantum.deriveClassicalKey(bob.classical);
    const body: Receipt = {
      kind: 'receipt', issuer: 'bob', payer: 'mallory', amount: 500, paymentNonce: 'never-happened', issuedOn: ctx.migrationDay - 2,
    };
    ctx.log.anchor(ctx.crypto.hash(body));
    const verdict = ctx.submit.receipt({ body, sigs: { classical: ctx.crypto.classical.sign(body, secret) } });
    return { succeeded: verdict.accepted, detail: verdict.reason };
  },
};
