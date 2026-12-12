// Honest traffic. A design that rejects everything would pass every attack;
// these checks show whether it still does its job for honest agents.
import type { Gateway } from '../core/attack.ts';
import { postQuantum } from '../core/crypto.ts';
import { payment, receiptFor, type World } from '../core/world.ts';
import type { KeyRegistration, Receipt, Target, Verdict } from '../core/types.ts';

export interface HonestScenario {
  id: string;
  name: string;
  description: string;
  run(world: World, gateway: Gateway): Verdict;
}

export const honestScenarios: HonestScenario[] = [
  {
    id: 'honest-payment',
    name: 'Payment',
    description: 'Alice, already migrated, pays Bob with both signatures.',
    run: (w, g) => g.payment(w.signAs('alice', payment('alice', 'bob', 4, w.day))),
  },
  {
    id: 'old-receipt',
    name: 'Old receipt',
    description: "Bob's receipt from day 20, signed with Ed25519 only and anchored when issued.",
    run: (w, g) => {
      const old = w.transcript.find((m) => m.body.kind === 'receipt' && m.body.issuedOn === 20);
      if (!old) throw new Error('world is missing the day-20 receipt');
      return g.receipt(old as { body: Receipt; sigs: typeof old.sigs });
    },
  },
  {
    id: 'new-receipt',
    name: 'New receipt',
    description: 'Bob issues a receipt today with both signatures.',
    run: (w, g) => g.receipt(w.signAs('bob', receiptFor(payment('alice', 'bob', 4, w.day), w.day))),
  },
  {
    id: 'committed-migration',
    name: 'Migration',
    description: 'Carol registers the post-quantum key she committed to on day 50.',
    run: (w, g) => migrate(w, g, 'carol'),
  },
  {
    id: 'late-migrator',
    name: 'Late migrator',
    description: 'Dave never committed. He registers a new post-quantum key with his old Ed25519 key.',
    run: (w, g) => migrate(w, g, 'dave'),
  },
];

function migrate(w: World, g: Gateway, name: string): Verdict {
  const agent = w.honest(name);
  const body: KeyRegistration = { kind: 'key-registration', agent: name, newPqPublicKey: agent.plannedPq.publicKey, day: w.day };
  // The old classical key authorises; the new post-quantum key proves possession.
  const signed = w.signAs(name, body, 'classical');
  signed.sigs.pq = postQuantum.sign(body, agent.plannedPq.secretKey);
  const verdict = g.keyRegistration(signed);
  if (verdict.accepted) agent.pq = agent.plannedPq;
  return verdict;
}

export type HonestOutcome = 'accepted' | 'known-limit' | 'unexpected-rejection';

export function classifyHonest(target: Target, scenarioId: string, verdict: Verdict): HonestOutcome {
  if (verdict.accepted) return 'accepted';
  return target.knownLimits?.[scenarioId] ? 'known-limit' : 'unexpected-rejection';
}
