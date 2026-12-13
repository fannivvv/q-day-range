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
  classical: { name: string; publicKeyBytes: number; signatureBytes: number; signMs: number | null; verifyMs: number | null };
  postQuantum: { name: string; publicKeyBytes: number; signatureBytes: number; signMs: number | null; verifyMs: number | null };
  method: string;
  machine: string;
  note: string;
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
  'Cryptography is real (@noble/curves Ed25519, @noble/post-quantum ML-DSA-65). The post-quantum library is not independently audited; npm test checks its key generation (25 cases) and signature verification (30 cases, valid and deliberately broken) against the official NIST ML-DSA-65 test vectors.',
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

export async function runRange(
  targets: Target[],
  attacks: Attack[],
  options: { machine?: string; timedRuns?: number } = {},
): Promise<RangeReport> {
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
    costs: measureCosts(options.machine ?? 'not recorded', options.timedRuns ?? TIMED_RUNS),
    assumptions: ASSUMPTIONS,
  };
}

const WARMUP_RUNS = 50;
const TIMED_RUNS = 200;

function measureCosts(machine: string, timedRuns: number): Costs {
  const message = { kind: 'payment', from: 'alice', to: 'bob', amount: 1, nonce: 'bench', day: 0 };
  const measure = (scheme: typeof classical | typeof postQuantum) => {
    const keys = scheme.keygen();
    for (let i = 0; i < (timedRuns > 0 ? WARMUP_RUNS : 0); i++) scheme.verify(scheme.sign(message, keys.secretKey), message, keys.publicKey);
    const signTimes: number[] = [];
    const verifyTimes: number[] = [];
    // Always make one signature, so sizes are right even when timing is off (the browser).
    let sig = scheme.sign(message, keys.secretKey);
    if (!scheme.verify(sig, message, keys.publicKey)) throw new Error(`${scheme.name} failed to verify its own signature`);
    for (let i = 0; i < timedRuns; i++) {
      const t = performance.now();
      sig = scheme.sign(message, keys.secretKey);
      signTimes.push(performance.now() - t);
    }
    for (let i = 0; i < timedRuns; i++) {
      const t = performance.now();
      if (!scheme.verify(sig, message, keys.publicKey)) throw new Error(`${scheme.name} failed to verify its own signature`);
      verifyTimes.push(performance.now() - t);
    }
    return {
      name: scheme.name,
      publicKeyBytes: keys.publicKey.length / 2,
      signatureBytes: sig.length / 2,
      signMs: timedRuns > 0 ? median(signTimes) : null,
      verifyMs: timedRuns > 0 ? median(verifyTimes) : null,
    };
  };
  return {
    classical: measure(classical),
    postQuantum: measure(postQuantum),
    method:
      timedRuns > 0
        ? `median of ${timedRuns} runs after ${WARMUP_RUNS} warm-up runs, in one process, including message encoding`
        : 'not measured here (browser timers are too coarse); run the command-line harness for timings',
    machine,
    note:
      timedRuns > 0
        ? 'Both libraries are pure JavaScript (@noble). Timings vary a lot between JavaScript engines and machines, and native implementations behave differently again, so do not read the ratios as a general comparison of the two schemes. The first call in a fresh process is much slower (several ms for ML-DSA-65 signing) because of JavaScript warm-up. Sizes are fixed by the standards and hold for any implementation.'
        : 'Sizes are fixed by the standards and hold for any implementation.',
  };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const m = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return Math.round(m * 1000) / 1000;
}
