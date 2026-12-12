// Real cryptography. Only the quantum step (deriving a classical private key
// from its public key) is simulated, by the oracle in oracle.ts.
import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

export type Hex = string;

export interface KeyPair {
  publicKey: Hex;
  secretKey: Hex;
}

/** Canonical encoding: JSON with sorted keys, so signer and verifier hash the same bytes. */
export function encode(value: unknown): Uint8Array {
  return utf8ToBytes(canonicalJson(value));
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function hash(value: unknown): Hex {
  return bytesToHex(sha256(value instanceof Uint8Array ? value : encode(value)));
}

export const classical = {
  name: 'Ed25519',
  keygen(): KeyPair {
    const { publicKey, secretKey } = ed25519.keygen();
    return { publicKey: bytesToHex(publicKey), secretKey: bytesToHex(secretKey) };
  },
  sign(message: unknown, secretKey: Hex): Hex {
    return bytesToHex(ed25519.sign(encode(message), hexToBytes(secretKey)));
  },
  verify(signature: Hex | undefined, message: unknown, publicKey: Hex | undefined): boolean {
    if (!signature || !publicKey) return false;
    try {
      return ed25519.verify(hexToBytes(signature), encode(message), hexToBytes(publicKey));
    } catch {
      return false;
    }
  },
};

export const postQuantum = {
  name: 'ML-DSA-65',
  keygen(seed?: Uint8Array): KeyPair {
    const { publicKey, secretKey } = ml_dsa65.keygen(seed);
    return { publicKey: bytesToHex(publicKey), secretKey: bytesToHex(secretKey) };
  },
  sign(message: unknown, secretKey: Hex): Hex {
    return bytesToHex(ml_dsa65.sign(encode(message), hexToBytes(secretKey)));
  },
  verify(signature: Hex | undefined, message: unknown, publicKey: Hex | undefined): boolean {
    if (!signature || !publicKey) return false;
    try {
      return ml_dsa65.verify(hexToBytes(signature), encode(message), hexToBytes(publicKey));
    } catch {
      return false;
    }
  },
};

export { bytesToHex, hexToBytes };
