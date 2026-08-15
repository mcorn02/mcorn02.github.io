/**
 * CORS handling for the lead-capture endpoint.
 *
 * The origin is allowlisted rather than wildcarded: `*` would let any site on
 * the internet post leads into the Airtable base.
 */

const ALLOWED_ORIGINS = [
  'https://mcorn02.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];

/**
 * Is this origin permitted to post leads?
 *
 * CORS headers alone do not protect the endpoint — they are advisory, and only
 * a browser honours them. `curl` and any server-side client can ignore them
 * entirely. The Worker therefore checks this itself before doing any work.
 */
export function isAllowedOrigin(origin) {
  return ALLOWED_ORIGINS.includes(origin);
}

/**
 * Build CORS headers for a request, echoing the origin only when allowlisted.
 * Returns a new object; never mutates its input.
 */
export function corsHeaders(origin) {
  const allowed = isAllowedOrigin(origin);

  return {
    'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

/** JSON response using the shared `{ success, error }` envelope. */
export function jsonResponse(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin),
    },
  });
}

export function ok(origin) {
  return jsonResponse({ success: true, error: null }, 200, origin);
}

export function fail(message, status, origin) {
  return jsonResponse({ success: false, error: message }, status, origin);
}
