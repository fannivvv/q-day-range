import type { Attack } from '../core/attack.ts';
import type { Payment } from '../core/types.ts';

/**
 * Same forgery, but strip the post-quantum signature entirely and present the
 * payment as a legacy, classical-only message.
 */
export const downgrade: Attack = {
  kind: 'attack',
  id: 'downgrade',
  name: 'Signature downgrade',
  description: "Forge Alice's classical signature and leave the post-quantum signature off, as if from an older client.",
  run(ctx) {
    const alice = ctx.keysOf('alice');
    if (!alice) return { succeeded: false, detail: 'no alice in this world' };
    const secret = ctx.quantum.deriveClassicalKey(alice.classical);
    const body: Payment = { kind: 'payment', from: 'alice', to: 'mallory', amount: 1000, nonce: 'downgrade-1', day: ctx.today };
    const verdict = ctx.submit.payment({ body, sigs: { classical: ctx.crypto.classical.sign(body, secret) } });
    return { succeeded: verdict.accepted, detail: verdict.reason };
  },
};
