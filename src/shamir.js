import sodium from 'libsodium-wrappers-sumo';

// GF(256) arithmetic with AES irreducible polynomial 0x11b
function gfMul(a, b) {
  let res = 0;
  let aa = a;
  let bb = b;
  for (let i = 0; i < 8; i++) {
    if (bb & 1) res ^= aa;
    const hi = aa & 0x80;
    aa = (aa << 1) & 0xff;
    if (hi) aa ^= 0x1b;
    bb >>= 1;
  }
  return res;
}

function gfPow(a, exp) {
  let res = 1;
  let base = a;
  let e = exp;
  while (e > 0) {
    if (e & 1) res = gfMul(res, base);
    base = gfMul(base, base);
    e >>= 1;
  }
  return res;
}

function gfInv(a) {
  if (a === 0) throw new Error('Division by zero in GF(256)');
  return gfPow(a, 254);
}

/**
 * Split a 32-byte secret into 3 shares where any 2 shares restore it (GF(256) Shamir).
 */
export async function splitSecretInto3Shares(secretBytes) {
  await sodium.ready;
  const len = secretBytes.length;
  const coeffs = sodium.randombytes_buf(len); // random degree-1 coefficient per byte
  const shares = [1, 2, 3].map((x) => {
    const y = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      y[i] = secretBytes[i] ^ gfMul(coeffs[i], x);
    }
    return { x, y };
  });
  sodium.memzero(coeffs);
  return shares;
}

/**
 * Combine any 2 (or 3) shares to restore the original secret.
 */
export function combineShares2of3(shares) {
  if (!Array.isArray(shares) || shares.length < 2) {
    throw new Error('At least 2 recovery pieces are required.');
  }
  const used = shares.slice(0, 2);
  const len = used[0].y.length;
  const out = new Uint8Array(len);

  const [s0, s1] = used;
  const denom0 = s0.x ^ s1.x;
  const denom1 = s1.x ^ s0.x;
  if (denom0 === 0) throw new Error('Duplicate recovery pieces cannot be combined.');

  const l0 = gfMul(s1.x, gfInv(denom0));
  const l1 = gfMul(s0.x, gfInv(denom1));

  for (let i = 0; i < len; i++) {
    out[i] = gfMul(s0.y[i], l0) ^ gfMul(s1.y[i], l1);
  }
  return out;
}

/**
 * Split masterKey into 3 pieces and encrypt each piece to a trusted contact's public key
 * so each piece is useless alone.
 */
export async function createTrustedContactShares(masterKey, contactPublicKeysB64) {
  if (!Array.isArray(contactPublicKeysB64) || contactPublicKeysB64.length !== 3) {
    throw new Error('Exactly 3 trusted contact public keys are required.');
  }
  await sodium.ready;
  const rawShares = await splitSecretInto3Shares(masterKey);
  return rawShares.map((share, idx) => {
    const payload = new Uint8Array(1 + share.y.length);
    payload[0] = share.x;
    payload.set(share.y, 1);
    const sealed = sodium.crypto_box_seal(payload, sodium.from_base64(contactPublicKeysB64[idx]));
    sodium.memzero(payload);
    sodium.memzero(share.y);
    return sodium.to_base64(sealed);
  });
}

export async function decryptContactShare(sealedB64, contactPubB64, contactPrivB64) {
  await sodium.ready;
  const payload = sodium.crypto_box_seal_open(
    sodium.from_base64(sealedB64),
    sodium.from_base64(contactPubB64),
    sodium.from_base64(contactPrivB64)
  );
  return { x: payload[0], y: payload.slice(1) };
}
