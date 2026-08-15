// Exercises the Worker end-to-end with a mocked Airtable endpoint.
import worker from '../src/index.js';

const ORIGIN = 'https://mcorn02.github.io';
const env = { AIRTABLE_TOKEN: 'pat_fake', AIRTABLE_BASE_ID: 'appFAKE' };

const REC_ID = 'recABCDEFGH123456'; // "rec" + 14 alphanumerics, as Airtable issues

let airtableCalls = [];
const realFetch = globalThis.fetch;
const mockAirtable = async (url, init) => {
  airtableCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ id: REC_ID }), { status: 200 });
};
globalThis.fetch = mockAirtable;

const post = (body, method = 'POST') =>
  worker.fetch(
    new Request('https://w.dev/', {
      method,
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    }),
    env
  );

const valid = { firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', company: 'Acme', renderedAt: 0 };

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
  assert(airtableCalls[0].url.includes('appFAKE/Leads'), `url ${airtableCalls[0].url}`);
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

await check('too-fast submission → 200 but NO write', async () => {
  const r = await post({ ...valid, renderedAt: Date.now() - 100 });
  assert((await r.json()).success === true, 'should look successful');
  assert(airtableCalls.length === 0, 'fast submission was written');
});

await check('slow-enough submission → writes', async () => {
  await post({ ...valid, renderedAt: Date.now() - 60000 });
  assert(airtableCalls.length === 1, 'legitimate slow fill was rejected');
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

await check('missing config → 502, not a crash', async () => {
  const r = await worker.fetch(
    new Request('https://w.dev/', { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify(valid) }),
    {}
  );
  assert(r.status === 502, `status ${r.status}`);
});

// ── Autosave / partial capture ─────────────────────────────

await check('partial with valid email → creates a "Partial" row', async () => {
  globalThis.fetch = mockAirtable;
  const r = await post({ partial: true, email: 'jane@example.com', firstName: 'Jane' });
  const j = await r.json();
  assert(j.success === true, 'not successful');
  assert(airtableCalls.length === 1 && airtableCalls[0].method === 'POST', 'did not create');
  assert(airtableCalls[0].body.fields.Status === 'Partial', 'status not Partial');
  assert(j.recordId === REC_ID && typeof j.recordSig === 'string', 'no signed record ref returned');
});

await check('partial without a valid email → 400, no write', async () => {
  const r = await post({ partial: true, firstName: 'Jane' });
  assert(r.status === 400 && airtableCalls.length === 0, `status ${r.status}`);
});

await check('partial skips the timing check (visitor is still typing)', async () => {
  const r = await post({ partial: true, email: 'jane@example.com', renderedAt: Date.now() });
  assert((await r.json()).success === true, 'rejected a legitimate fast autosave');
  assert(airtableCalls.length === 1, 'no write');
});

await check('partial does not overwrite filled fields with blanks', async () => {
  await post({ partial: true, email: 'jane@example.com', firstName: '', company: '' });
  const f = airtableCalls[0].body.fields;
  assert(!('First Name' in f) && !('Company' in f), `blank fields sent: ${JSON.stringify(f)}`);
});

await check('signed record ID → PATCHes the same row, no duplicate', async () => {
  const first = await (await post({ partial: true, email: 'jane@example.com' })).json();
  airtableCalls = [];
  const r = await post({
    partial: true,
    email: 'jane@example.com',
    company: 'Acme',
    recordId: first.recordId,
    recordSig: first.recordSig,
  });
  assert((await r.json()).success === true, 'not successful');
  assert(airtableCalls.length === 1, `${airtableCalls.length} calls`);
  assert(airtableCalls[0].method === 'PATCH', `method ${airtableCalls[0].method}`);
  assert(airtableCalls[0].url.includes(REC_ID), 'patched the wrong record');
});

await check('submit promotes the autosaved row to "Complete"', async () => {
  const partial = await (await post({ partial: true, email: 'jane@example.com' })).json();
  airtableCalls = [];
  await post({ ...valid, recordId: partial.recordId, recordSig: partial.recordSig });
  assert(airtableCalls.length === 1 && airtableCalls[0].method === 'PATCH', 'did not update in place');
  assert(airtableCalls[0].body.fields.Status === 'Complete', 'status not Complete');
});

await check('forged signature → refuses to PATCH, creates instead', async () => {
  const r = await post({ ...valid, recordId: REC_ID, recordSig: 'deadbeef'.repeat(8) });
  assert((await r.json()).success === true, 'not successful');
  assert(airtableCalls.length === 1, `${airtableCalls.length} calls`);
  assert(airtableCalls[0].method === 'POST', 'PATCHed a record with a forged signature');
});

await check('unsigned record ID → refuses to PATCH', async () => {
  await post({ ...valid, recordId: REC_ID });
  assert(airtableCalls[0].method === 'POST', 'PATCHed a record with no signature');
});

await check('malformed record ID is ignored', async () => {
  await post({ ...valid, recordId: '../../evil', recordSig: 'x' });
  assert(airtableCalls[0].method === 'POST', 'used a malformed record ID');
  assert(!airtableCalls[0].url.includes('evil'), 'malformed ID reached the URL');
});

await check('signatures differ per record ID', async () => {
  const { signRecordId } = await import('../src/sign.js');
  const a = await signRecordId('recAAAAAAAAAAAAA', 'pat_fake');
  const b = await signRecordId('recBBBBBBBBBBBBB', 'pat_fake');
  assert(a !== b, 'signature does not depend on the record ID');
  assert(a === (await signRecordId('recAAAAAAAAAAAAA', 'pat_fake')), 'signature is not stable');
  assert(a !== (await signRecordId('recAAAAAAAAAAAAA', 'other_secret')), 'signature ignores the key');
});

await check('deleted row → PATCH fails, falls back to creating', async () => {
  const partial = await (await post({ partial: true, email: 'jane@example.com' })).json();
  airtableCalls = [];
  let call = 0;
  globalThis.fetch = async (url, init) => {
    call++;
    airtableCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
    if (call === 1) return new Response('{"error":"NOT_FOUND"}', { status: 404 });
    return new Response(JSON.stringify({ id: REC_ID }), { status: 200 });
  };
  const r = await post({ ...valid, recordId: partial.recordId, recordSig: partial.recordSig });
  assert((await r.json()).success === true, 'lead was lost when its row had been deleted');
  assert(airtableCalls.length === 2 && airtableCalls[1].method === 'POST', 'did not fall back to create');
  globalThis.fetch = mockAirtable;
});

globalThis.fetch = realFetch;
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
