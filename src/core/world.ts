// A tiny simulated agent economy: four agents, a key registry, a public
// hash-chained log and a transcript of everything signed in public.
import { classical, hash, postQuantum, type Hex, type KeyPair } from './crypto.ts';
import { QDayOracle } from './oracle.ts';
import type { Day, KeyRegistration, Payment, Receipt, Signatures, Signed } from './types.ts';

export const MIGRATION_DAY: Day = 100;
export const TODAY: Day = 102;

export interface RegistryEntry {
  classical: Hex;
  pq?: Hex;
}

export interface Commitment {
  kind: 'commitment';
  agent: string;
  /** sha-256 of the post-quantum public key the agent will register later. */
  pqKeyDigest: Hex;
}

export type LogEntry =
  | { type: 'anchor'; digest: Hex }
  | { type: 'commitment'; body: Commitment; classicalSig: Hex };

export interface LogRecord {
  seq: number;
  /** Stamped by the log server when the entry is appended, never by the submitter. */
  day: Day;
  entry: LogEntry;
  prev: Hex;
  hash: Hex;
}

/**
 * Append-only, hash-chained public log. In this demo it is one server the
 * range runs and everyone trusts to stamp the right day. In real use it would
 * be a public transparency log, a blockchain, or several independent anchors.
 */
export class PublicLog {
  readonly #records: LogRecord[] = [];
  readonly #clock: () => Day;

  constructor(clock: () => Day) {
    this.#clock = clock;
  }

  append(entry: LogEntry): LogRecord {
    const seq = this.#records.length;
    const prev = seq === 0 ? '0'.repeat(64) : this.#records[seq - 1]!.hash;
    const day = this.#clock();
    const record = { seq, day, entry, prev, hash: hash({ seq, day, entry, prev }) };
    this.#records.push(record);
    return record;
  }

  get records(): readonly LogRecord[] {
    return this.#records;
  }

  findAnchor(digest: Hex): LogRecord | undefined {
    return this.#records.find((r) => r.entry.type === 'anchor' && r.entry.digest === digest);
  }

  commitmentsBy(agent: string): LogRecord[] {
    return this.#records.filter((r) => r.entry.type === 'commitment' && r.entry.body.agent === agent);
  }

  verifyChain(): boolean {
    return this.#records.every((r, i) => {
      const prev = i === 0 ? '0'.repeat(64) : this.#records[i - 1]!.hash;
      return r.prev === prev && r.hash === hash({ seq: r.seq, day: r.day, entry: r.entry, prev: r.prev });
    });
  }
}

/** An honest agent's private keys. Only the world setup and honest scenarios use these. */
export interface HonestAgent {
  name: string;
  classical: KeyPair;
  /** Registered post-quantum key, once the agent has migrated. */
  pq?: KeyPair;
  /** The post-quantum key the agent intends to register (and may have committed to). */
  plannedPq: KeyPair;
}

export class World {
  day: Day = 0;
  readonly migrationDay = MIGRATION_DAY;
  readonly oracle: QDayOracle;
  readonly log = new PublicLog(() => this.day);
  readonly transcript: Signed<Payment | Receipt | KeyRegistration>[] = [];
  readonly #registry = new Map<string, RegistryEntry>();
  readonly #agents = new Map<string, HonestAgent>();

  constructor(options: { qday: boolean }) {
    this.oracle = new QDayOracle(options.qday);
  }

  // ---- public state, readable by targets and attackers ----

  agents(): string[] {
    return [...this.#registry.keys()];
  }

  keysOf(agent: string): Readonly<RegistryEntry> | undefined {
    const entry = this.#registry.get(agent);
    return entry && { ...entry };
  }

  /** Every signed message that goes out in public passes through here. */
  publish<T extends Payment | Receipt | KeyRegistration>(signed: Signed<T>, signer: string): void {
    this.transcript.push(signed as Signed<Payment | Receipt | KeyRegistration>);
    const keys = this.#registry.get(signer);
    if (keys) this.oracle.observe(keys.classical);
  }

  /** The harness calls this only after a target accepts a key registration. */
  setPqKey(agent: string, pqPublicKey: Hex): void {
    const entry = this.#registry.get(agent);
    if (!entry) throw new Error(`unknown agent ${agent}`);
    entry.pq = pqPublicKey;
  }

  // ---- honest agents (private) ----

  createAgent(name: string): HonestAgent {
    if (this.#agents.has(name)) throw new Error(`agent ${name} exists`);
    const agent: HonestAgent = { name, classical: classical.keygen(), plannedPq: postQuantum.keygen() };
    this.#agents.set(name, agent);
    this.#registry.set(name, { classical: agent.classical.publicKey });
    this.oracle.enrol(agent.classical.publicKey, agent.classical.secretKey);
    return agent;
  }

  honest(name: string): HonestAgent {
    const agent = this.#agents.get(name);
    if (!agent) throw new Error(`no honest agent ${name}`);
    return agent;
  }

  /** Sign with whatever keys the agent currently has registered. */
  signAs<T>(name: string, body: T, which: 'classical' | 'hybrid' = 'hybrid'): Signed<T> {
    const agent = this.honest(name);
    const sigs: Signatures = { classical: classical.sign(body, agent.classical.secretKey) };
    if (which === 'hybrid' && agent.pq) sigs.pq = postQuantum.sign(body, agent.pq.secretKey);
    return { body, sigs };
  }

  commit(name: string): void {
    const agent = this.honest(name);
    const body: Commitment = { kind: 'commitment', agent: name, pqKeyDigest: hash(agent.plannedPq.publicKey) };
    this.log.append({ type: 'commitment', body, classicalSig: classical.sign(body, agent.classical.secretKey) });
    this.oracle.observe(agent.classical.publicKey);
  }

  /** Migrate during setup, before any target is involved. */
  migrateDirectly(name: string): void {
    const agent = this.honest(name);
    agent.pq = agent.plannedPq;
    this.setPqKey(name, agent.pq.publicKey);
  }
}

let nonceCounter = 0;
const nonce = () => `n${++nonceCounter}`;

export function payment(from: string, to: string, amount: number, day: Day): Payment {
  return { kind: 'payment', from, to, amount, nonce: nonce(), day };
}

export function receiptFor(p: Payment, issuedOn: Day): Receipt {
  return { kind: 'receipt', issuer: p.to, payer: p.from, amount: p.amount, paymentNonce: p.nonce, issuedOn };
}

/**
 * The shared history every run starts from.
 *
 *   day 10   alice, bob, carol, dave join with classical keys
 *   day 20   alice pays bob; bob issues a receipt and anchors it in the log
 *   day 30   carol and dave each pay bob; bob anchors both receipts
 *   day 50   alice, bob and carol commit to their future post-quantum keys (dave does not)
 *   day 100  migration day: alice and bob register post-quantum keys
 *   day 101  alice pays bob with both signatures; bob's receipt is anchored
 *   day 102  today. carol and dave have not migrated yet.
 */
export function buildWorld(options: { qday: boolean }): World {
  const w = new World(options);
  w.day = 10;
  for (const name of ['alice', 'bob', 'carol', 'dave']) w.createAgent(name);

  const honestPayment = (from: string, amount: number, which: 'classical' | 'hybrid') => {
    const p = payment(from, 'bob', amount, w.day);
    w.publish(w.signAs(from, p, which), from);
    const r = receiptFor(p, w.day);
    w.publish(w.signAs('bob', r, which), 'bob');
    w.log.append({ type: 'anchor', digest: hash(r) });
  };

  w.day = 20;
  honestPayment('alice', 5, 'classical');
  w.day = 30;
  honestPayment('carol', 3, 'classical');
  honestPayment('dave', 2, 'classical');

  w.day = 50;
  for (const name of ['alice', 'bob', 'carol']) w.commit(name);

  w.day = MIGRATION_DAY;
  w.migrateDirectly('alice');
  w.migrateDirectly('bob');

  w.day = 101;
  honestPayment('alice', 7, 'hybrid');

  w.day = TODAY;
  return w;
}
