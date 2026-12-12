// Checks @noble/post-quantum ML-DSA-65 key generation against NIST's official
// ACVP test vectors (25 cases, see the source field in the vectors file), and
// cross-checks signatures against Node's built-in ML-DSA if this Node has it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const vectors = JSON.parse(readFileSync(new URL('./vectors/ml-dsa-65-keygen.json', import.meta.url), 'utf8')) as {
  parameterSet: string;
  tests: { tcId: number; seed: string; pk: string; sk: string }[];
};

test('vector file is ML-DSA-65 with 25 cases', () => {
  assert.equal(vectors.parameterSet, 'ML-DSA-65');
  assert.equal(vectors.tests.length, 25);
});

for (const v of vectors.tests) {
  test(`NIST ML-DSA-65 keyGen tcId ${v.tcId}`, () => {
    const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(v.seed));
    assert.equal(bytesToHex(publicKey).toUpperCase(), v.pk.toUpperCase());
    assert.equal(bytesToHex(secretKey).toUpperCase(), v.sk.toUpperCase());
  });
}

const nodeHasMlDsa = (() => {
  try {
    crypto.generateKeyPairSync('ml-dsa-65' as never);
    return true;
  } catch {
    return false;
  }
})();

test('cross-check with Node built-in ML-DSA-65, both directions', { skip: !nodeHasMlDsa && 'this Node has no ML-DSA' }, () => {
  const msg = Buffer.from('q-day-range cross-check');
  const seed = crypto.randomBytes(32);
  const noble = ml_dsa65.keygen(seed);

  const node = crypto.generateKeyPairSync('ml-dsa-65' as never) as unknown as { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };
  const nodeSig = crypto.sign(null, msg, node.privateKey);
  const nodeRawPub = node.publicKey.export({ format: 'jwk' }) as { pub?: string };
  assert.ok(nodeRawPub.pub, 'Node exports raw ML-DSA public key in JWK');
  assert.ok(ml_dsa65.verify(nodeSig, msg, Buffer.from(nodeRawPub.pub!, 'base64url')), 'noble verifies Node signature');

  const nobleSig = ml_dsa65.sign(msg, noble.secretKey);
  const nobleAsNode = crypto.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: Buffer.from(noble.publicKey).toString('base64url') }, format: 'jwk' } as never);
  assert.ok(crypto.verify(null, msg, nobleAsNode, nobleSig), 'Node verifies noble signature');
});
