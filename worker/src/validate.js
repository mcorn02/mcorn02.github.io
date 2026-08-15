/**
 * Boundary validation for lead payloads.
 *
 * Nothing past this module trusts the request body. Every value is trimmed,
 * length-capped, and type-checked; callers receive a fresh object rather than
 * the parsed body itself.
 *
 * Two shapes are accepted:
 *   - full    — the visitor pressed submit. Every field is required.
 *   - partial — autosave while they are still typing. Only a valid email is
 *               required, since that is the minimum that makes a row useful.
 */

const MAX_FIELD_LEN = 200;

// Deliberately conservative: catches typos without trying to be RFC 5322.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// Airtable record IDs are "rec" plus 14 alphanumerics.
const RECORD_ID_PATTERN = /^rec[A-Za-z0-9]{14}$/;

// Submissions faster than this are almost certainly automated.
const MIN_FILL_MS = 2000;

/** Coerce an unknown value to a trimmed, capped string. */
function clean(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_FIELD_LEN);
}

/** Shared bot checks. Returns an error result, or null when the request looks human. */
function botChecks(body, { checkTiming }) {
  // Honeypot: a field hidden from humans. Any value means a bot filled it in.
  if (clean(body.website) !== '') {
    return { ok: false, error: 'Invalid request.', botLike: true };
  }

  // Timing check. Skipped for autosaves — those fire while the visitor is
  // still typing, well inside the threshold, and would always trip it.
  if (checkTiming) {
    const renderedAt = Number(body.renderedAt);
    if (Number.isFinite(renderedAt) && renderedAt > 0 && Date.now() - renderedAt < MIN_FILL_MS) {
      return { ok: false, error: 'Invalid request.', botLike: true };
    }
  }

  return null;
}

/** Extract the signed record ID pair, if the client supplied one. */
export function readRecordRef(body) {
  const recordId = clean(body && body.recordId);
  const signature = clean(body && body.recordSig);
  if (!RECORD_ID_PATTERN.test(recordId)) return null;
  return { recordId, signature };
}

/**
 * Validate a completed submission.
 *
 * @returns {{ ok: true, lead: object } | { ok: false, error: string, botLike?: boolean }}
 *   `botLike` signals the caller should respond with success but write nothing,
 *   so bots get no feedback that they were detected.
 */
export function validateLead(body) {
  if (body === null || typeof body !== 'object') {
    return { ok: false, error: 'Invalid request.' };
  }

  const bot = botChecks(body, { checkTiming: true });
  if (bot) return bot;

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

/**
 * Validate an in-progress autosave. Only the email must be valid; the rest is
 * whatever the visitor has typed so far.
 */
export function validatePartial(body) {
  if (body === null || typeof body !== 'object') {
    return { ok: false, error: 'Invalid request.' };
  }

  const bot = botChecks(body, { checkTiming: false });
  if (bot) return bot;

  const email = clean(body.email);
  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'A valid email is required.' };
  }

  return {
    ok: true,
    lead: {
      firstName: clean(body.firstName),
      lastName: clean(body.lastName),
      email,
      company: clean(body.company),
    },
  };
}
