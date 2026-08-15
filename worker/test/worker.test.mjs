// Exercises the Worker end-to-end with a mocked Airtable endpoint.
import worker from '../src/index.js';

const ORIGIN = 'https://mcorn02.github.io';
const env = { AIRTABLE_TOKEN: 'pat_fake', AIRTABLE_BASE_ID: 'appFAKE', AIRTABLE_TABLE: 'tblFAKE' };

let airtableCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  airtableCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ id: 'recABCDEFGH123456' }), { status: 200 });
};

const post = (body, method = 'POST') =>
  worker.fetch(
    new Request('https://w.dev/', {
      method,
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    }),
    env
  );

const valid = { firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', company: 'Acme' };

let failures = 0;
async function check(name, fn) {
  airtableCalls = [];
  try {
    await fn();
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

await check('valid lead → 200 + Airtable write', async () => {
  const r = await post(valid);
  const j = await r.json();
  assert(r.status === 200, `status ${r.status}`);
  assert(j.success === true && j.error === null, `envelope ${JSON.stringify(j)}`);
  assert(airtableCalls.length === 1, `${airtableCalls.length} Airtable calls`);
  const f = airtableCalls[0].body.fields;
  assert(f['First Name'] === 'Jane' && f['Last Name'] === 'Doe', 'name fields');
  assert(f.Email === 'jane@example.com' && f.Company === 'Acme', 'email/company');
  assert(typeof f['Submitted At'] === 'string' && f.Source === 'website-hero', 'meta fields');
  assert(airtableCalls[0].url.includes('appFAKE/tblFAKE'), `url ${airtableCalls[0].url}`);
});

await check('missing email → 400, no write', async () => {
  const r = await post({ ...valid, email: '' });
  assert(r.status === 400, `status ${r.status}`);
  assert(airtableCalls.length === 0, 'wrote to Airtable');
});

await check('malformed email → 400', async () => {
  const r = await post({ ...valid, email: 'not-an-email' });
  assert(r.status === 400 && airtableCalls.length === 0, `status ${r.status}`);
});

await check('missing first name → 400', async () => {
  const r = await post({ ...valid, firstName: '   ' });
  assert(r.status === 400 && airtableCalls.length === 0, `status ${r.status}`);
});

await check('missing company → 400, no write', async () => {
  const r = await post({ ...valid, company: '' });
  assert(r.status === 400, `status ${r.status}`);
  assert(airtableCalls.length === 0, 'wrote to Airtable');
});

await check('honeypot filled → 200 but NO write', async () => {
  const r = await post({ ...valid, website: 'http://spam.example' });
  const j = await r.json();
  assert(r.status === 200 && j.success === true, 'should look successful to the bot');
  assert(airtableCalls.length === 0, 'honeypot submission was written to Airtable');
});

// A password manager can fill the off-screen honeypot for a real visitor. The
// drop is intentional, but it must leave a trace or that lead is unrecoverable.
await check('honeypot drop is logged, not silent', async () => {
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await post({ ...valid, website: 'http://spam.example' });
  } finally {
    console.warn = realWarn;
  }
  assert(warnings.length === 1, `expected 1 warning, got ${warnings.length}`);
  assert(warnings[0].includes('jane@example.com'), 'warning omits the lost email');
});

await check('an immediate submit still writes (restored draft, no timing gate)', async () => {
  const r = await post({ ...valid, renderedAt: Date.now() });
  assert((await r.json()).success === true, 'rejected an instant submit');
  assert(airtableCalls.length === 1, 'a fast but genuine submission was silently dropped');
});

await check('GET → 405', async () => {
  const r = await post(null, 'GET');
  assert(r.status === 405, `status ${r.status}`);
});

await check('OPTIONS → 204 with CORS headers', async () => {
  const r = await post(null, 'OPTIONS');
  assert(r.status === 204, `status ${r.status}`);
  assert(r.headers.get('Access-Control-Allow-Origin') === ORIGIN, 'origin not echoed');
});

await check('disallowed origin is not echoed back', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
    env
  );
  assert(r.headers.get('Access-Control-Allow-Origin') !== 'https://evil.example', 'echoed evil origin');
});

// CORS headers are advisory — only a browser honours them. These cover the
// server-side enforcement, which is what actually protects the base.
await check('POST from a disallowed origin → 403, no write', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify(valid),
    }),
    env
  );
  assert(r.status === 403, `status ${r.status}`);
  assert(airtableCalls.length === 0, 'wrote a row for a disallowed origin');
});

await check('POST with no Origin header (curl, server-side client) → 403, no write', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    }),
    env
  );
  assert(r.status === 403, `status ${r.status}`);
  assert(airtableCalls.length === 0, 'wrote a row for an origin-less request');
});

await check('malformed JSON → 400', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', { method: 'POST', headers: { Origin: ORIGIN }, body: '{oops' }),
    env
  );
  assert(r.status === 400, `status ${r.status}`);
});

await check('Airtable failure → 502, generic message, no leak', async () => {
  globalThis.fetch = async () => new Response('{"error":{"type":"TABLE_NOT_FOUND","message":"secret detail"}}', { status: 404 });
  const r = await post(valid);
  const j = await r.json();
  assert(r.status === 502, `status ${r.status}`);
  assert(!JSON.stringify(j).includes('TABLE_NOT_FOUND'), 'leaked Airtable internals to client');
});

await check('overlong field is capped at 200 chars', async () => {
  globalThis.fetch = async (url, init) => {
    airtableCalls.push({ url, body: JSON.parse(init.body) });
    return new Response('{}', { status: 200 });
  };
  await post({ ...valid, firstName: 'x'.repeat(5000) });
  assert(airtableCalls[0].body.fields['First Name'].length === 200, 'not capped');
});

await check('rate limiter blocks → 429', async () => {
  const limited = { ...env, RATE_LIMITER: { limit: async () => ({ success: false }) } };
  const r = await worker.fetch(
    new Request('https://w.dev/', { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify(valid) }),
    limited
  );
  assert(r.status === 429, `status ${r.status}`);
});

await check('falls back to the Leads table name when no table is set', async () => {
  await worker.fetch(
    new Request('https://w.dev/', { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify(valid) }),
    { AIRTABLE_TOKEN: 'pat_fake', AIRTABLE_BASE_ID: 'appFAKE' }
  );
  assert(airtableCalls[0].url.endsWith('/appFAKE/Leads'), `url ${airtableCalls[0].url}`);
});

await check('missing config → 502, not a crash', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify(valid) }),
    {}
  );
  assert(r.status === 502, `status ${r.status}`);
});

globalThis.fetch = realFetch;
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
