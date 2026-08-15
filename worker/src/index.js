/**
 * Lead-capture proxy for michaelcorn.com / mcorn02.github.io.
 *
 * The site is static GitHub Pages, so it has nowhere safe to keep an Airtable
 * token. This Worker holds it as a secret, validates submissions, and writes
 * the row on the site's behalf.
 */

import { corsHeaders, ok, fail } from './cors.js';
import { validateLead } from './validate.js';
import { createLead } from './airtable.js';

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

    const result = validateLead(body);

    if (!result.ok) {
      // Bot-like traffic gets a success response and no Airtable write, so
      // automated submitters learn nothing from the reply.
      if (result.botLike) return ok(origin);
      return fail(result.error, 400, origin);
    }

    const written = await createLead(result.lead, env);

    if (!written.ok) {
      // Full detail to `wrangler tail`; generic message to the browser.
      console.error('Airtable write failed:', written.detail);
      return fail(GENERIC_ERROR, 502, origin);
    }

    return ok(origin);
  },
};
