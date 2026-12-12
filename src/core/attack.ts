import { classical, hash, postQuantum, type Hex } from './crypto.ts';
import type { Commitment, LogRecord, World } from './world.ts';
import type {
  Day,
  KeyRegistration,
  Payment,
  Receipt,
  Signed,
  SignedKeyRegistration,
  SignedPayment,
  SignedReceipt,
  Target,
  Verdict,
} from './types.ts';

/**
 * The only door into a target. Honest scenarios and attackers both go through
 * it, so a target is always judged on exactly what it was sent.
 */
export class Gateway {
  readonly #world: World;
  readonly #target: Target;

  constructor(world: World, target: Target) {
    this.#world = world;
    this.#target = target;
  }

  payment(p: SignedPayment, signer = p.body.from): Verdict {
    this.#world.publish(p, signer);
    return this.#target.verifyPayment(this.#world, p);
  }

  receipt(r: SignedReceipt, signer = r.body.issuer): Verdict {
    this.#world.publish(r, signer);
    return this.#target.verifyReceipt(this.#world, r);
  }

  keyRegistration(k: SignedKeyRegistration, signer = k.body.agent): Verdict {
    this.#world.publish(k, signer);
    const verdict = this.#target.verifyKeyRegistration(this.#world, k);
    if (verdict.accepted) this.#world.setPqKey(k.body.agent, k.body.newPqPublicKey);
    return verdict;
  }
}

/** Everything an attacker can see and do. Deliberately no access to honest agents' secrets. */
export interface AttackContext {
  today: Day;
  migrationDay: Day;
  agents(): string[];
  keysOf(agent: string): { classical: Hex; pq?: Hex } | undefined;
  /** Every signed message that has appeared in public. */
  transcript: readonly Signed<Payment | Receipt | KeyRegistration>[];
  log: {
    records: readonly LogRecord[];
    /** Anyone may anchor a digest. The log stamps today's date, not yours. */
    anchor(digest: Hex): LogRecord;
    commit(body: Commitment, classicalSig: Hex): LogRecord;
  };
  /** The simulated quantum computer. Throws if Q-day is off or the key was never seen. */
  quantum: { deriveClassicalKey(publicKey: Hex): Hex };
  crypto: { classical: typeof classical; postQuantum: typeof postQuantum; hash: typeof hash };
  submit: {
    payment(p: SignedPayment): Verdict;
    receipt(r: SignedReceipt): Verdict;
    keyRegistration(k: SignedKeyRegistration): Verdict;
  };
}

export interface AttackOutcome {
  /** True if the target accepted the forgery: the attack got through. */
  succeeded: boolean;
  detail: string;
}

export interface Attack {
  kind: 'attack';
  id: string;
  name: string;
  description: string;
  run(ctx: AttackContext): AttackOutcome | Promise<AttackOutcome>;
}

export function attackContext(world: World, target: Target): AttackContext {
  const gateway = new Gateway(world, target);
  return {
    today: world.day,
    migrationDay: world.migrationDay,
    agents: () => world.agents(),
    keysOf: (a) => world.keysOf(a),
    transcript: world.transcript,
    log: {
      get records() {
        return world.log.records;
      },
      anchor: (digest) => world.log.append({ type: 'anchor', digest }),
      commit: (body, classicalSig) => world.log.append({ type: 'commitment', body, classicalSig }),
    },
    quantum: { deriveClassicalKey: (pk) => world.oracle.deriveClassicalKey(pk) },
    crypto: { classical, postQuantum, hash },
    // Forgeries are published under the name they claim to come from.
    submit: {
      payment: (p) => gateway.payment(p),
      receipt: (r) => gateway.receipt(r),
      keyRegistration: (k) => gateway.keyRegistration(k),
    },
  };
}
