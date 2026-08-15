/**
 * HMAC signing for Airtable record IDs.
 *
 * Partial-capture flow hands the browser a record ID so later keystrokes can
 * update the same row instead of creating a new one. That ID comes back from
 * an untrusted client, so an unsigned one would let anyone PATCH an arbitrary
 * record in the base by guessing or replaying an ID. Every ID is therefore
 * returned with a signature, and updates are refused without a valid one.
 *
 * The key is derived from AIRTABLE_TOKEN so deployment still needs only one
 * secret. HMAC is one-way — the token cannot be recovered from a signature.
 */

const KEY_INFO = 'lead-record-id-v1';

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`${secret}:${KEY_INFO}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function signRecordId(recordId, secret) {
  const key = await hmacKey(secret);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(recordId));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison, so signatures can't be discovered byte by byte. */
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyRecordId(recordId, signature, secret) {
  if (!recordId || !signature) return false;
  const expected = await signRecordId(recordId, secret);
  return timingSafeEqual(expected, signature);
}
