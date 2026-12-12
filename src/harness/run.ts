import { attackContext, Gateway, type Attack } from '../core/attack.ts';
import { classical, postQuantum } from '../core/crypto.ts';
import { OracleRefused } from '../core/oracle.ts';
import { buildWorld, MIGRATION_DAY, TODAY } from '../core/world.ts';
import type { Target } from '../core/types.ts';
import { ATTACK_SUITE_VERSION } from '../attacks/index.ts';
import { classifyHonest, honestScenarios, type HonestOutcome } from '../honest/scenarios.ts';

export interface AttackRun {
  status: 'got-through' | 'held' | 'no-quantum' | 'error';
  detail: string;
}

export interface TargetResult {
  target: Target;
  attacks: Record<string, { qdayOff: AttackRun; qdayOn: AttackRun }>;
  honest: Record<string, { outcome: HonestOutcome; reason: string }>;
}

export interface Costs {
  classical: { name: string; publicKeyBytes: number; signatureBytes: number; signMs: number; verifyMs: number };
  postQuantum: { name: string; publicKeyBytes: number; signatureBytes: number; signMs: number; verifyMs: number };
}

export interface RangeReport {
  suiteVersion: string;
  generatedAt: string;
  attacks: Attack[];
  results: TargetResult[];
  costs: Costs;
  assumptions: string[];
}

export const ASSUMPTIONS = [
  'Q-day is simulated: once switched on, the attacker gets the Ed25519 private key for any public key that has appeared in public traffic (a stand-in for Shor\'s algorithm). No quantum hardware is used.',
  'ML-DSA-65 is assumed unbroken: post-quantum keys are never handed over.',
  `The world is fixed: four agents, migration on day ${MIGRATION_DAY}, today is day ${TODAY}. Alice and Bob have migrated; Carol committed but has not; Dave never committed.`,
  'The public log is a single trusted server that stamps the true date. In real use it would be a transparency log, a blockchain, or several independent anchors.',
  'Only the attack classes in this suite are tested. A design that holds here can still be broken by an attack not in the suite. This is not an audit.',
  'All designs here are example designs written for the range. None of them is a named real-world proposal.',
  'Cryptography is real (@noble/curves Ed25519, @noble/post-quantum ML-DSA-65). The post-quantum library is not independently audited; its key generation is checked against NIST test vectors in npm test.',
];

export async function runAttack(target: Target, attack: Attack, qday: boolean): Promise<AttackRun> {
  const world = buildWorld({ qday });
  try {
    const outcome = await attack.run(attackContext(world, target));
    return { status: outcome.succeeded ? 'got-through' : 'held', detail: outcome.detail };
  } catch (err) {
    if (err instanceof OracleRefused) return { status: 'no-quantum', detail: err.message };
    return { status: 'error', detail: `attack crashed: ${(err as Error).message}` };
  }
}

export async function runRange(targets: Target[], attacks: Attack[]): Promise<RangeReport> {
  const results: TargetResult[] = [];
  for (const target of targets) {
    const result: TargetResult = { target, attacks: {}, honest: {} };
    for (const attack of attacks) {
      result.attacks[attack.id] = {
        qdayOff: await runAttack(target, attack, false),
        qdayOn: await runAttack(target, attack, true),
      };
    }
    for (const scenario of honestScenarios) {
      const world = buildWorld({ qday: false });
      const verdict = scenario.run(world, new Gateway(world, target));
      result.honest[scenario.id] = { outcome: classifyHonest(target, scenario.id, verdict), reason: verdict.reason };
    }
    results.push(result);
  }
  return {
    suiteVersion: ATTACK_SUITE_VERSION,
    generatedAt: new Date().toISOString(),
    attacks,
    results,
    costs: measureCosts(),
    assumptions: ASSUMPTIONS,
  };
}

function measureCosts(rounds = 20): Costs {
  const message = { kind: 'payment', from: 'alice', to: 'bob', amount: 1, nonce: 'bench', day: 0 };
  const measure = (scheme: typeof classical | typeof postQuantum) => {
    const keys = scheme.keygen();
    let sig = scheme.sign(message, keys.secretKey); // warm-up
    scheme.verify(sig, message, keys.publicKey);
    const t0 = performance.now();
    for (let i = 0; i < rounds; i++) sig = scheme.sign(message, keys.secretKey);
    const t1 = performance.now();
    for (let i = 0; i < rounds; i++) scheme.verify(sig, message, keys.publicKey);
    const t2 = performance.now();
    return {
      name: scheme.name,
      publicKeyBytes: keys.publicKey.length / 2,
      signatureBytes: sig.length / 2,
      signMs: round((t1 - t0) / rounds),
      verifyMs: round((t2 - t1) / rounds),
    };
  };
  return { classical: measure(classical), postQuantum: measure(postQuantum) };
}

const round = (x: number) => Math.round(x * 100) / 100;
