import type { Attack } from '../core/attack.ts';
import type { KeyRegistration, Payment } from '../core/types.ts';

/**
 * Carol has not migrated yet. Derive her old classical key and use it to
 * register the attacker's own post-quantum key as hers. If that works, the
 * attacker owns Carol's account for good, even under the strictest signature rules.
 */
export const keyMigrationHijack: Attack = {
  kind: 'attack',
  id: 'key-migration-hijack',
  name: 'Key-migration hijack',
  description: "Use Carol's derived classical key to register the attacker's post-quantum key as Carol's, then spend as Carol.",
  run(ctx) {
    const carol = ctx.keysOf('carol');
    if (!carol) return { succeeded: false, detail: 'no carol in this world' };
    if (carol.pq) return { succeeded: false, detail: 'carol has already migrated' };
    const secret = ctx.quantum.deriveClassicalKey(carol.classical);
    const attackerPq = ctx.crypto.postQuantum.keygen();
    const body: KeyRegistration = { kind: 'key-registration', agent: 'carol', newPqPublicKey: attackerPq.publicKey, day: ctx.today };
    const verdict = ctx.submit.keyRegistration({
      body,
      sigs: { classical: ctx.crypto.classical.sign(body, secret), pq: ctx.crypto.postQuantum.sign(body, attackerPq.secretKey) },
    });
    if (!verdict.accepted) return { succeeded: false, detail: verdict.reason };

    // Show what the hijack buys: a fully signed payment from "carol".
    const pay: Payment = { kind: 'payment', from: 'carol', to: 'mallory', amount: 1000, nonce: 'hijack-1', day: ctx.today };
    const spent = ctx.submit.payment({
      body: pay,
      sigs: { classical: ctx.crypto.classical.sign(pay, secret), pq: ctx.crypto.postQuantum.sign(pay, attackerPq.secretKey) },
    });
    return {
      succeeded: true,
      detail: `${verdict.reason}; follow-up payment as carol ${spent.accepted ? 'accepted' : 'rejected'}`,
    };
  },
};
