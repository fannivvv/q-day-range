// An example attack that is NOT in the built-in suite, to show the drop-in flow:
//
//   npm run harness -- examples/attacks/commitment-squat.ts
//
// Idea: the defended design trusts commitments in the log. So after Q-day,
// derive Carol's key, log a fresh commitment to the attacker's own
// post-quantum key, then register that key as Carol's.
import type { Attack } from '../../src/core/attack.ts';
import type { KeyRegistration } from '../../src/core/types.ts';

export const commitmentSquat: Attack = {
  kind: 'attack',
  id: 'commitment-squat',
  name: 'Commitment squat',
  description: "Log a new commitment to the attacker's key in Carol's name, then register it.",
  run(ctx) {
    const carol = ctx.keysOf('carol');
    if (!carol || carol.pq) return { succeeded: false, detail: 'carol is not mid-migration' };
    const secret = ctx.quantum.deriveClassicalKey(carol.classical);
    const mine = ctx.crypto.postQuantum.keygen();

    const commitment = { kind: 'commitment' as const, agent: 'carol', pqKeyDigest: ctx.crypto.hash(mine.publicKey) };
    ctx.log.commit(commitment, ctx.crypto.classical.sign(commitment, secret));

    const body: KeyRegistration = { kind: 'key-registration', agent: 'carol', newPqPublicKey: mine.publicKey, day: ctx.today };
    const verdict = ctx.submit.keyRegistration({
      body,
      sigs: { classical: ctx.crypto.classical.sign(body, secret), pq: ctx.crypto.postQuantum.sign(body, mine.secretKey) },
    });
    return { succeeded: verdict.accepted, detail: verdict.reason };
  },
};
