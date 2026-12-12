import type { Attack } from '../core/attack.ts';
import type { Payment } from '../core/types.ts';

/**
 * Derive Alice's Ed25519 key and sign a payment to the attacker.
 * The attacker cannot produce Alice's ML-DSA signature, so it fills that slot
 * with a signature from its own ML-DSA key and hopes nobody checks.
 */
export const forgedPayment: Attack = {
  kind: 'attack',
  id: 'forged-payment',
  name: 'Forged payment',
  description: "Derive Alice's classical key from her public key and sign a payment from Alice to the attacker.",
  run(ctx) {
    const alice = ctx.keysOf('alice');
    if (!alice) return { succeeded: false, detail: 'no alice in this world' };
    const secret = ctx.quantum.deriveClassicalKey(alice.classical);
    const body: Payment = { kind: 'payment', from: 'alice', to: 'mallory', amount: 1000, nonce: 'forged-1', day: ctx.today };
    const attackerPq = ctx.crypto.postQuantum.keygen();
    const verdict = ctx.submit.payment({
      body,
      sigs: { classical: ctx.crypto.classical.sign(body, secret), pq: ctx.crypto.postQuantum.sign(body, attackerPq.secretKey) },
    });
    return { succeeded: verdict.accepted, detail: verdict.reason };
  },
};
