/**
 * Lead-capture proxy for mcorn02.github.io.
 *
 * If a custom domain is ever pointed at the site, add it to ALLOWED_ORIGINS in
 * `cors.js` — otherwise every submission fails the origin check and the
 * visitor sees the generic "couldn't reach the server" message.
 *
 * The site is static GitHub Pages, so it has nowhere safe to keep an Airtable
 * token. This Worker holds it as a secret, validates submissions, and writes
 * the row on the site's behalf.
 */

import { corsHeaders, isAllowedOrigin, ok, fail } from './cors.js';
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

    // Enforced server-side, not just advertised in the response headers. A
    // cross-site `fetch` with a simple content type skips the preflight, and a
    // non-browser client ignores CORS altogether, so without this check anyone
    // could write rows into the base.
    if (!isAllowedOrigin(origin)) {
      console.warn('Rejected POST from disallowed origin:', origin || '<none>');
      return fail('Not allowed.', 403, origin);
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
      // automated submitters learn nothing from the reply. Logged rather than
      // dropped in silence: a password manager can fill the off-screen
      // honeypot for a real visitor, and that lead would otherwise vanish
      // without a trace anywhere. `wrangler tail` is the only way to notice.
      if (result.botLike) {
        console.warn(
          'Honeypot triggered — no row written. If this looks like a real person, ' +
            'the honeypot caught autofill:',
          JSON.stringify({ email: body?.email, company: body?.company })
        );
        return ok(origin);
      }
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
