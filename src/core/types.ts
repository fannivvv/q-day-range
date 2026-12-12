import type { Hex } from './crypto.ts';
import type { World } from './world.ts';

/** Time in the simulation is counted in whole days. */
export type Day = number;

export interface Signatures {
  /** Ed25519 signature by the agent's registered classical key. */
  classical?: Hex;
  /** ML-DSA-65 signature by the agent's registered post-quantum key. */
  pq?: Hex;
}

export interface Payment {
  kind: 'payment';
  from: string;
  to: string;
  amount: number;
  nonce: string;
  day: Day;
}

export interface Receipt {
  kind: 'receipt';
  issuer: string;
  payer: string;
  amount: number;
  paymentNonce: string;
  issuedOn: Day;
}

export interface KeyRegistration {
  kind: 'key-registration';
  agent: string;
  newPqPublicKey: Hex;
  day: Day;
}

export interface Signed<T> {
  body: T;
  sigs: Signatures;
}

/**
 * A key registration carries two signatures:
 *  - classical: the agent's current classical key authorises the change;
 *  - pq: the new post-quantum key signs too, proving its holder has it.
 */
export type SignedPayment = Signed<Payment>;
export type SignedReceipt = Signed<Receipt>;
export type SignedKeyRegistration = Signed<KeyRegistration>;

export interface Verdict {
  accepted: boolean;
  reason: string;
}

export const accept = (reason: string): Verdict => ({ accepted: true, reason });
export const reject = (reason: string): Verdict => ({ accepted: false, reason });

/**
 * The shape every design plugs into. A target answers three questions and
 * describes itself in plain English. It reads public state from the world;
 * when it accepts a key registration, the harness updates the registry.
 */
export interface Target {
  kind: 'target';
  id: string;
  name: string;
  description: string;
  /** The rules, one per line, as a reader would check them. */
  policy: string[];
  /** Ids of honest scenarios this design rejects on purpose, with the reason. */
  knownLimits?: Record<string, string>;
  verifyPayment(world: World, payment: SignedPayment): Verdict;
  verifyReceipt(world: World, receipt: SignedReceipt): Verdict;
  verifyKeyRegistration(world: World, registration: SignedKeyRegistration): Verdict;
}
