import type { Hex } from './crypto.ts';

/**
 * The simulated quantum computer.
 *
 * Shor's algorithm lets a large enough quantum computer derive the private key
 * behind any elliptic-curve public key. The oracle stands in for that machine:
 * once Q-day is switched on, it returns the classical private key for any
 * classical public key that has appeared in public traffic. It never returns
 * post-quantum keys, because no known quantum algorithm breaks ML-DSA.
 */
export class QDayOracle {
  #enabled: boolean;
  readonly #vault = new Map<Hex, Hex>(); // classical public key -> secret key
  readonly #seen = new Set<Hex>();
  readonly #calls: { publicKey: Hex; granted: boolean }[] = [];

  constructor(enabled: boolean) {
    this.#enabled = enabled;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** Flip the Q-day switch (the game does this; the harness fixes it per run). */
  setEnabled(on: boolean): void {
    this.#enabled = on;
  }

  /** Called by the world when it creates a classical key pair. Not visible to attackers. */
  enrol(publicKey: Hex, secretKey: Hex): void {
    this.#vault.set(publicKey, secretKey);
  }

  /** Called by the world whenever a public key appears in public traffic. */
  observe(publicKey: Hex): void {
    this.#seen.add(publicKey);
  }

  hasSeen(publicKey: Hex): boolean {
    return this.#seen.has(publicKey);
  }

  /** What the attacker can do with a quantum computer: public key in, private key out. */
  deriveClassicalKey(publicKey: Hex): Hex {
    const granted = this.#enabled && this.#seen.has(publicKey) && this.#vault.has(publicKey);
    this.#calls.push({ publicKey, granted });
    if (!this.#enabled) throw new OracleRefused('Q-day is off: no quantum computer yet.');
    if (!this.#seen.has(publicKey)) throw new OracleRefused('That public key has never appeared in public traffic.');
    const secret = this.#vault.get(publicKey);
    if (!secret) throw new OracleRefused('Not a classical key: post-quantum keys cannot be derived.');
    return secret;
  }

  get calls(): readonly { publicKey: Hex; granted: boolean }[] {
    return this.#calls;
  }
}

export class OracleRefused extends Error {}
