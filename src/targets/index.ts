// The four example designs. None of them is a real proposal: they are written
// to show, one row at a time, where a post-quantum migration can break.
import { hash } from '../core/crypto.ts';
import { accept, reject, type Target } from '../core/types.ts';
import {
  checkWhatIsPresent,
  classicalOk,
  committedInTime,
  oldKeyAuthorises,
  requireBoth,
  requireClassical,
} from './rules.ts';

export const classicalOnly: Target = {
  kind: 'target',
  id: 'classical-only',
  name: 'Classical only (today)',
  description: 'How agent payments work now: every message is approved with one Ed25519 signature.',
  policy: [
    'Payments and receipts need a valid Ed25519 signature from the registered key.',
    'Post-quantum signatures, if present, are ignored.',
    'A new post-quantum key is registered if the current Ed25519 key signs for it.',
  ],
  verifyPayment: (w, p) => requireClassical(w, p.body.from, p),
  verifyReceipt: (w, r) => requireClassical(w, r.body.issuer, r),
  verifyKeyRegistration: (w, k) => oldKeyAuthorises(w, k, false),
};

export const naiveHybrid: Target = {
  kind: 'target',
  id: 'naive-hybrid',
  name: 'Naive hybrid',
  description:
    'Adds ML-DSA signatures and checks every signature that is present, but keeps accepting Ed25519-only messages so older clients still work.',
  policy: [
    'If a message carries both signatures, both must be valid.',
    'A message with only an Ed25519 signature is still accepted (backward compatibility).',
    'A new post-quantum key is registered if the current Ed25519 key signs for it.',
  ],
  verifyPayment: (w, p) => checkWhatIsPresent(w, p.body.from, p),
  verifyReceipt: (w, r) => checkWhatIsPresent(w, r.body.issuer, r),
  verifyKeyRegistration: (w, k) => oldKeyAuthorises(w, k, false),
};

export const strictHybrid: Target = {
  kind: 'target',
  id: 'strict-hybrid',
  name: 'Strict hybrid',
  description:
    'Requires both signatures on everything new. Old receipts signed before migration day still count, and whoever holds the old key may register the new one.',
  policy: [
    'Payments need both a valid Ed25519 and a valid ML-DSA signature.',
    'Receipts issued on or after migration day need both signatures.',
    'Receipts dated before migration day are accepted with an Ed25519 signature only (they exist and must keep working).',
    'A new post-quantum key is registered if the current Ed25519 key signs for it and the new key proves possession.',
  ],
  verifyPayment: (w, p) => requireBoth(w, p.body.from, p),
  verifyReceipt: (w, r) =>
    r.body.issuedOn < w.migrationDay
      ? requireClassical(w, r.body.issuer, r)
      : requireBoth(w, r.body.issuer, r),
  verifyKeyRegistration: (w, k) => oldKeyAuthorises(w, k, true),
};

const ANCHOR_GRACE_DAYS = 1;

export const defended: Target = {
  kind: 'target',
  id: 'defended',
  name: 'Defended',
  description:
    'Strict hybrid plus two known patterns: agents commit to their future post-quantum key in a public log ahead of time, and receipts are anchored in the log when issued.',
  policy: [
    'Payments need both a valid Ed25519 and a valid ML-DSA signature.',
    'Receipts issued on or after migration day need both signatures.',
    `Receipts dated before migration day need an Ed25519 signature AND an anchor in the log stamped within ${ANCHOR_GRACE_DAYS} day of the receipt date and before migration day.`,
    'A new post-quantum key is registered only if it matches a commitment the agent logged before migration day, the current Ed25519 key signs for it, and the new key proves possession.',
  ],
  knownLimits: {
    'late-migrator':
      'An agent that never committed before migration day cannot migrate with its old key. Recovering it needs some other route (for example an out-of-band identity check); this design leaves that open.',
  },
  verifyPayment: (w, p) => requireBoth(w, p.body.from, p),
  verifyReceipt: (w, r) => {
    if (r.body.issuedOn >= w.migrationDay) return requireBoth(w, r.body.issuer, r);
    if (!classicalOk(w, r.body.issuer, r)) return reject('bad Ed25519 signature');
    const anchor = w.log.findAnchor(hash(r.body));
    if (!anchor) return reject('old receipt was never anchored in the log');
    if (anchor.day >= w.migrationDay) return reject(`anchored on day ${anchor.day}, after migration day`);
    if (anchor.day < r.body.issuedOn || anchor.day > r.body.issuedOn + ANCHOR_GRACE_DAYS) {
      return reject(`anchored on day ${anchor.day}, but the receipt claims day ${r.body.issuedOn}`);
    }
    return accept(`anchored on day ${anchor.day}`);
  },
  verifyKeyRegistration: (w, k) => {
    const base = oldKeyAuthorises(w, k, true);
    if (!base.accepted) return base;
    const commitment = committedInTime(w, k.body.agent, k.body.newPqPublicKey, w.migrationDay);
    return commitment.accepted ? accept(`${base.reason}; ${commitment.reason}`) : commitment;
  },
};

export const builtInTargets: Target[] = [classicalOnly, naiveHybrid, strictHybrid, defended];
