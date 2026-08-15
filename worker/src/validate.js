/**
 * Boundary validation for the lead payload.
 *
 * Nothing past this module trusts the request body. Every value is trimmed,
 * length-capped, and type-checked; the caller receives a fresh object rather
 * than the parsed body itself.
 */

const MAX_FIELD_LEN = 200;

// Deliberately conservative: catches typos without trying to be RFC 5322.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** Coerce an unknown value to a trimmed, capped string. */
function clean(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_FIELD_LEN);
}

/**
 * Validate a parsed request body.
 *
 * @returns {{ ok: true, lead: object } | { ok: false, error: string, botLike?: boolean }}
 *   `botLike` signals the caller should respond with success but write nothing,
 *   so bots get no feedback that they were detected.
 */
export function validateLead(body) {
  if (body === null || typeof body !== 'object') {
    return { ok: false, error: 'Invalid request.' };
  }

  // Honeypot: a field hidden from humans. Any value means a bot filled it in.
  if (clean(body.website) !== '') {
    return { ok: false, error: 'Invalid request.', botLike: true };
  }

  // NOTE: there was also a "submitted too fast after page load" check here.
  // It silently dropped real leads: the form restores a saved draft, so a
  // returning visitor lands on a filled-in form and can submit in well under
  // the threshold. A bot check that discards genuine submissions without
  // telling anyone is worse than no check — the honeypot, origin allowlist,
  // and rate limit carry this instead.

  const firstName = clean(body.firstName);
  const lastName = clean(body.lastName);
  const email = clean(body.email);
  const company = clean(body.company);

  if (firstName === '') return { ok: false, error: 'First name is required.' };
  if (lastName === '') return { ok: false, error: 'Last name is required.' };
  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (company === '') return { ok: false, error: 'Company is required.' };

  return { ok: true, lead: { firstName, lastName, email, company } };
}
