// Small building blocks the example targets are made from.
import { classical, hash, postQuantum } from '../core/crypto.ts';
import type { World } from '../core/world.ts';
import type { Signed, SignedKeyRegistration, Verdict } from '../core/types.ts';
import { accept, reject } from '../core/types.ts';

export function classicalOk<T>(world: World, agent: string, m: Signed<T>): boolean {
  return classical.verify(m.sigs.classical, m.body, world.keysOf(agent)?.classical);
}

export function pqOk<T>(world: World, agent: string, m: Signed<T>): boolean {
  return postQuantum.verify(m.sigs.pq, m.body, world.keysOf(agent)?.pq);
}

/** Classical signature only. Today's rule. */
export function requireClassical<T>(world: World, agent: string, m: Signed<T>): Verdict {
  return classicalOk(world, agent, m) ? accept('valid Ed25519 signature') : reject('bad Ed25519 signature');
}

/**
 * Check every signature that is present, but still accept a message that has
 * only a classical signature (for older clients). This is the downgrade hole.
 */
export function checkWhatIsPresent<T>(world: World, agent: string, m: Signed<T>): Verdict {
  if (!classicalOk(world, agent, m)) return reject('bad Ed25519 signature');
  if (m.sigs.pq === undefined) return accept('legacy message: Ed25519 only, accepted for compatibility');
  return pqOk(world, agent, m) ? accept('both signatures valid') : reject('bad ML-DSA signature');
}

/** Both signatures, always, once the agent has a post-quantum key. */
export function requireBoth<T>(world: World, agent: string, m: Signed<T>): Verdict {
  if (!world.keysOf(agent)?.pq) return reject(`${agent} has no registered post-quantum key`);
  if (!classicalOk(world, agent, m)) return reject('bad Ed25519 signature');
  if (!pqOk(world, agent, m)) return reject('missing or bad ML-DSA signature');
  return accept('both signatures valid');
}

/** Old key authorises the new one, and the new key proves possession. */
export function oldKeyAuthorises(world: World, k: SignedKeyRegistration, proofOfPossession: boolean): Verdict {
  const { agent, newPqPublicKey } = k.body;
  if (!world.keysOf(agent)) return reject(`unknown agent ${agent}`);
  if (world.keysOf(agent)?.pq) return reject(`${agent} already has a post-quantum key`);
  if (!classicalOk(world, agent, k)) return reject('not authorised by the current Ed25519 key');
  if (proofOfPossession && !postQuantum.verify(k.sigs.pq, k.body, newPqPublicKey)) {
    return reject('new key did not prove possession');
  }
  return accept('authorised by the current Ed25519 key');
}

/**
 * Is there a commitment to exactly this post-quantum key, signed by the
 * agent's classical key and stamped by the log before the deadline?
 */
export function committedInTime(world: World, agent: string, pqPublicKey: string, deadline: number): Verdict {
  const digest = hash(pqPublicKey);
  const commitments = world.log.commitmentsBy(agent).filter((r) => {
    if (r.entry.type !== 'commitment') return false;
    return classical.verify(r.entry.classicalSig, r.entry.body, world.keysOf(agent)?.classical);
  });
  if (commitments.length === 0) return reject(`${agent} never committed to a post-quantum key`);
  const inTime = commitments.filter((r) => r.day < deadline);
  if (inTime.length === 0) return reject(`${agent}'s commitments were all logged on or after day ${deadline}`);
  const match = inTime.find((r) => r.entry.type === 'commitment' && r.entry.body.pqKeyDigest === digest);
  return match
    ? accept(`matches the commitment logged on day ${match.day}`)
    : reject('key does not match the commitment logged before the deadline');
}
