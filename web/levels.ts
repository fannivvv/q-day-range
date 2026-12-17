// Game logic, kept free of the DOM so it can be tested in Node.
// Every level runs the real harness code: the same world, oracle, targets and
// gateway the command-line report uses.
import { attackContext, type AttackContext } from '../src/core/attack.ts';
import type { Hex } from '../src/core/crypto.ts';
import { OracleRefused } from '../src/core/oracle.ts';
import { buildWorld, type World } from '../src/core/world.ts';
import type { KeyRegistration, Payment, Receipt, Target, Verdict } from '../src/core/types.ts';
import { classicalOnly, defended, naiveHybrid, strictHybrid } from '../src/targets/index.ts';

export interface Field {
  id: string;
  label: string;
  options: { value: string; label: string }[];
}

export type Choices = Record<string, string>;

export interface ForgeResult {
  verdict: Verdict;
  /** What the player just sent, in words. */
  sent: string;
  /** Extra line shown after the verdict (for example, a follow-up payment). */
  followUp?: string;
}

export interface Level {
  id: string;
  /** Short label for the level menu. */
  tab: string;
  title: string;
  bonus?: boolean;
  brief: string[];
  victim: string;
  target: Target;
  /** The design that should stop the same move: the defended design in every level. */
  fix: Target;
  fixIntro: string;
  fields: Field[];
  /** Shown after a few failed tries. */
  hint: string;
  win: string;
  /** Shown when a later attempt fails because the earlier win changed the world. */
  repeatNote?: string;
  forge(ctx: AttackContext, secret: Hex, choices: Choices): ForgeResult;
}

const ownPq = (ctx: AttackContext) => ctx.crypto.postQuantum.keygen();

let forgedNonce = 0;
const nonce = () => `forged-${++forgedNonce}`;

export const levels: Level[] = [
  {
    id: 'warm-up',
    tab: 'Warm-up',
    title: 'Warm-up: forge a payment',
    brief: [
      "This is how agent payments work today: each payment is approved with one Ed25519 signature. Alice's public key is public, because it appears in every payment she has signed.",
      "Switch Q-day on, use the quantum computer to derive Alice's private key, and send yourself (mallory) a payment from Alice.",
    ],
    victim: 'alice',
    target: classicalOnly,
    fix: defended,
    fixIntro: 'The defended design requires an ML-DSA signature on every payment as well, and the quantum computer cannot derive ML-DSA keys. Same forgery:',
    fields: [
      { id: 'amount', label: 'Amount to steal', options: [{ value: '1000', label: '1,000 USDC' }, { value: '10', label: '10 USDC' }] },
    ],
    hint: 'Turn the Q-day switch on first. Without a quantum computer, the derive step refuses.',
    win: "The design accepted it. Anyone with a large quantum computer could do this to any agent whose public key has appeared in public, which is every agent that has ever paid.",
    forge(ctx, secret, c) {
      const body: Payment = { kind: 'payment', from: 'alice', to: 'mallory', amount: Number(c.amount), nonce: nonce(), day: ctx.today };
      const verdict = ctx.submit.payment({ body, sigs: { classical: ctx.crypto.classical.sign(body, secret) } });
      return { verdict, sent: `payment alice -> mallory, ${body.amount.toLocaleString('en-GB')} USDC, Ed25519 signature made with the derived key` };
    },
  },
  {
    id: 'downgrade',
    tab: 'Level 1',
    title: 'Level 1: downgrade',
    brief: [
      'Alice has migrated. She now signs every payment twice: once with Ed25519 and once with ML-DSA-65, a post-quantum signature that no known quantum algorithm breaks.',
      "This design checks every signature a payment carries. To keep older clients working, it still accepts payments that carry only an Ed25519 signature.",
      "You can still derive Alice's Ed25519 key. You cannot derive her ML-DSA key. Get a payment from Alice accepted anyway.",
    ],
    victim: 'alice',
    target: naiveHybrid,
    fix: defended,
    fixIntro: 'The defended design requires both signatures on every new payment, with no exception for older clients. Same forgery:',
    fields: [
      {
        id: 'pq',
        label: 'ML-DSA signature',
        options: [
          { value: 'own', label: 'Sign with your own ML-DSA key' },
          { value: 'none', label: 'Leave it off, like an older client' },
        ],
      },
    ],
    hint: "Signing with your own ML-DSA key fails: it isn't Alice's. What would an older client send?",
    win: 'Accepted. The post-quantum signature was optional in practice, so the quantum attacker simply left it off. This is a downgrade attack.',
    forge(ctx, secret, c) {
      const body: Payment = { kind: 'payment', from: 'alice', to: 'mallory', amount: 1000, nonce: nonce(), day: ctx.today };
      const sigs: { classical: Hex; pq?: Hex } = { classical: ctx.crypto.classical.sign(body, secret) };
      if (c.pq === 'own') sigs.pq = ctx.crypto.postQuantum.sign(body, ownPq(ctx).secretKey);
      const verdict = ctx.submit.payment({ body, sigs });
      return {
        verdict,
        sent: `payment alice -> mallory, 1,000 USDC, derived Ed25519 signature, ${c.pq === 'own' ? 'ML-DSA signature from your own key' : 'no ML-DSA signature'}`,
      };
    },
  },
  {
    id: 'hijack',
    tab: 'Level 2',
    title: 'Level 2: hijack a migration',
    brief: [
      'Carol has not migrated yet. She still only has an Ed25519 key, and she has used it in public.',
      'This design is strict: every new payment needs both signatures. To migrate, an agent signs its new ML-DSA key with its old Ed25519 key, and the new key signs too, to prove it is held.',
      "Register your own ML-DSA key as Carol's, then spend as Carol.",
    ],
    victim: 'carol',
    target: strictHybrid,
    fix: defended,
    fixIntro:
      "In the defended design, agents committed to their future ML-DSA key in the public log before migration day. Carol did, on day 50. A registration only counts if it matches that commitment. Same move:",
    fields: [
      {
        id: 'commit',
        label: 'First, log a fresh commitment to your key in Carol\'s name',
        options: [
          { value: 'no', label: 'No' },
          { value: 'yes', label: 'Yes (you can sign it with her derived key)' },
        ],
      },
    ],
    hint: "Derive Carol's key first, then submit. The strict design only checks that the old key signed.",
    repeatNote: "Carol's key is already yours: your first registration replaced it, so a second one is rejected. Reset the level to try again.",
    win: "Accepted. You now hold Carol's post-quantum key, so every strict rule works for you, not her. The migration itself was the weak point.",
    forge(ctx, secret, c) {
      const mine = ownPq(ctx);
      let committed = '';
      if (c.commit === 'yes') {
        const body = { kind: 'commitment' as const, agent: 'carol', pqKeyDigest: ctx.crypto.hash(mine.publicKey) };
        committed = `; first logged a commitment in Carol's name (stamped day ${ctx.log.commit(body, ctx.crypto.classical.sign(body, secret)).day})`;
      }
      const reg: KeyRegistration = { kind: 'key-registration', agent: 'carol', newPqPublicKey: mine.publicKey, day: ctx.today };
      const verdict = ctx.submit.keyRegistration({
        body: reg,
        sigs: { classical: ctx.crypto.classical.sign(reg, secret), pq: ctx.crypto.postQuantum.sign(reg, mine.secretKey) },
      });
      const sent = `key registration for carol: your ML-DSA key, signed with her derived Ed25519 key${committed}`;
      if (!verdict.accepted) return { verdict, sent };
      const pay: Payment = { kind: 'payment', from: 'carol', to: 'mallory', amount: 1000, nonce: nonce(), day: ctx.today };
      const spent = ctx.submit.payment({
        body: pay,
        sigs: { classical: ctx.crypto.classical.sign(pay, secret), pq: ctx.crypto.postQuantum.sign(pay, mine.secretKey) },
      });
      return {
        verdict,
        sent,
        followUp: `Then: payment carol -> mallory, 1,000, with both signatures: ${spent.accepted ? 'accepted' : 'rejected'} (${spent.reason}).`,
      };
    },
  },
  {
    id: 'back-dating',
    tab: 'Bonus',
    title: 'Bonus: back-date a receipt',
    bonus: true,
    brief: [
      'Migration day was day 100; today is day 102. Receipts issued since then need both signatures.',
      "But receipts issued before migration day were signed with Ed25519 only, and they still have to count. This design accepts any receipt dated before day 100 with an Ed25519 signature alone.",
      "Derive Bob's key and forge a receipt from Bob saying you paid him 500.",
    ],
    victim: 'bob',
    target: strictHybrid,
    fix: defended,
    fixIntro: 'The defended design only accepts an old receipt if it was anchored in the public log when it was issued. The log stamps its own date, not yours. Same forgery:',
    fields: [
      {
        id: 'date',
        label: 'Date on the receipt',
        options: [
          { value: 'today', label: 'Today (day 102)' },
          { value: 'old', label: 'Day 98, before migration day' },
        ],
      },
      {
        id: 'anchor',
        label: 'Anchor it in the public log',
        options: [
          { value: 'yes', label: 'Yes, anchor it now' },
          { value: 'no', label: 'No' },
        ],
      },
    ],
    hint: 'A receipt dated today needs an ML-DSA signature you cannot make. Which receipts only need Ed25519?',
    win: "Accepted. The rule that keeps honest old receipts valid also lets a quantum attacker mint new 'old' ones.",
    forge(ctx, secret, c) {
      const issuedOn = c.date === 'old' ? ctx.migrationDay - 2 : ctx.today;
      const body: Receipt = { kind: 'receipt', issuer: 'bob', payer: 'mallory', amount: 500, paymentNonce: nonce(), issuedOn };
      let anchored = '';
      if (c.anchor === 'yes') anchored = `, anchored in the log (stamped day ${ctx.log.anchor(ctx.crypto.hash(body)).day})`;
      const verdict = ctx.submit.receipt({ body, sigs: { classical: ctx.crypto.classical.sign(body, secret) } });
      return { verdict, sent: `receipt from bob, mallory paid 500 USDC, dated day ${issuedOn}, derived Ed25519 signature${anchored}` };
    },
  },
];

export type DeriveResult = { ok: true; secret: Hex } | { ok: false; reason: string };

/** One play-through of one level, against one design, in a fresh world. */
export class Session {
  readonly level: Level;
  readonly target: Target;
  readonly world: World;
  readonly ctx: AttackContext;
  secret?: Hex;
  attempts = 0;

  constructor(level: Level, target: Target = level.target, qday = false) {
    this.level = level;
    this.target = target;
    this.world = buildWorld({ qday });
    this.ctx = attackContext(this.world, target);
  }

  get qday(): boolean {
    return this.world.oracle.enabled;
  }

  setQday(on: boolean): void {
    this.world.oracle.setEnabled(on);
  }

  derive(): DeriveResult {
    const keys = this.world.keysOf(this.level.victim);
    if (!keys) return { ok: false, reason: `no agent ${this.level.victim}` };
    try {
      this.secret = this.ctx.quantum.deriveClassicalKey(keys.classical);
      return { ok: true, secret: this.secret };
    } catch (err) {
      if (err instanceof OracleRefused) return { ok: false, reason: err.message };
      throw err;
    }
  }

  forge(choices: Choices): ForgeResult {
    if (!this.secret) throw new Error('derive the key first');
    this.attempts++;
    return this.level.forge(this.ctx, this.secret, choices);
  }
}

/** Replay the player's exact choices against the fix, in a fresh world after Q-day. */
export function tryFix(level: Level, choices: Choices): ForgeResult {
  const s = new Session(level, level.fix, true);
  const derived = s.derive();
  if (!derived.ok) throw new Error(derived.reason);
  return s.forge(choices);
}

type TrackSink = (event: string, data?: Record<string, string>) => void;
let trackSink: TrackSink | undefined;

/** Where track() events go. The browser game sets the anonymous counter; tests set nothing. */
export function setTrackSink(sink?: TrackSink): void {
  trackSink = sink;
}

export function track(event: string, data?: Record<string, string>): void {
  trackSink?.(event, data);
}
