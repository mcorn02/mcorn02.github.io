/**
 * Lead-capture proxy for michaelcorn.com / mcorn02.github.io.
 *
 * The site is static GitHub Pages, so it has nowhere safe to keep an Airtable
 * token. This Worker holds it as a secret, validates submissions, and writes
 * the row on the site's behalf.
 *
 * Two request shapes:
 *   { partial: true, ... }  autosave while the visitor types — creates or
 *                           updates a row marked "Partial"
 *   { ... }                 the visitor pressed submit — promotes that row to
 *                           "Complete", or creates it outright
 */

import { corsHeaders, jsonResponse, ok, fail } from './cors.js';
import { validateLead, validatePartial, readRecordRef } from './validate.js';
import { createLead, updateLead, STATUS_PARTIAL, STATUS_COMPLETE } from './airtable.js';
import { signRecordId, verifyRecordId } from './sign.js';

const GENERIC_ERROR = "Something went wrong — email me directly at michaelcorn02@gmail.com.";

/** Per-IP rate limit. No-ops if the binding is absent so local dev still works. */
async function withinRateLimit(request, env) {
  if (!env.RATE_LIMITER) return true;

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    return success;
  } catch (err) {
    console.error('Rate limiter failed, allowing request:', err.message);
    return true;
  }
}

/**
 * Write the lead, updating the visitor's existing row when they have one.
 * A record ID is only trusted with a valid signature — otherwise anyone could
 * PATCH arbitrary rows in the base.
 */
async function persist(body, lead, status, env) {
  const ref = readRecordRef(body);

  if (ref) {
    const trusted = await verifyRecordId(ref.recordId, ref.signature, env.AIRTABLE_TOKEN);
    if (trusted) {
      const updated = await updateLead(ref.recordId, lead, status, env);
      if (updated.ok) return { ok: true, id: ref.recordId, signature: ref.signature };

      // The row may have been deleted in Airtable since. Fall through and
      // create a fresh one rather than losing the lead.
      console.error('Update failed, creating a new row instead:', updated.detail);
    } else {
      console.error('Rejected an unsigned or mis-signed record ID.');
    }
  }

  const created = await createLead(lead, status, env);
  if (!created.ok) return created;

  return {
    ok: true,
    id: created.id,
    signature: created.id ? await signRecordId(created.id, env.AIRTABLE_TOKEN) : null,
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== 'POST') {
      return fail('Method not allowed.', 405, origin);
    }

    if (!(await withinRateLimit(request, env))) {
      return fail('Too many submissions. Please try again in a minute.', 429, origin);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return fail('Invalid request.', 400, origin);
    }

    const isPartial = body !== null && typeof body === 'object' && body.partial === true;
    const result = isPartial ? validatePartial(body) : validateLead(body);

    if (!result.ok) {
      // Bot-like traffic gets a success response and no Airtable write, so
      // automated submitters learn nothing from the reply.
      if (result.botLike) return ok(origin);
      return fail(result.error, 400, origin);
    }

    const status = isPartial ? STATUS_PARTIAL : STATUS_COMPLETE;
    const written = await persist(body, result.lead, status, env);

    if (!written.ok) {
      // Full detail to `wrangler tail`; generic message to the browser.
      console.error('Airtable write failed:', written.detail);
      return fail(GENERIC_ERROR, 502, origin);
    }

    // The signed pair lets the next keystroke update this same row.
    return jsonResponse(
      { success: true, error: null, recordId: written.id, recordSig: written.signature },
      200,
      origin
    );
  },
};
