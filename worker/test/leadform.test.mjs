/**
 * Exercises the lead-form script from index.html in a stubbed DOM.
 *
 * The script is extracted from the page rather than duplicated here, so this
 * test fails if the inline JS drifts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const INDEX = resolve(here, '../../index.html');

function extractLeadFormScript() {
  const html = readFileSync(INDEX, 'utf8');
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const script = blocks.find((b) => b.includes('WORKER_URL'));
  if (!script) throw new Error('Could not find the lead-form script in index.html');
  return script;
}

// ── Minimal DOM ────────────────────────────────────────────
class El {
  constructor(id) {
    this.id = id;
    this.value = '';
    this.hidden = false;
    this.textContent = '';
    this.disabled = false;
    this.focused = false;
    this._listeners = {};
    this._classes = new Set();
    this.classList = {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      contains: (c) => this._classes.has(c),
    };
  }
  addEventListener(type, fn) {
    (this._listeners[type] ||= []).push(fn);
  }
  focus() {
    this.focused = true;
  }
  async fire(type, event = {}) {
    for (const fn of this._listeners[type] || []) await fn({ preventDefault() {}, ...event });
  }
  /** Simulate typing: set the value and fire `input`, as a browser would. */
  async type(text) {
    this.value = text;
    await this.fire('input');
  }
}

function buildHarness({ store = {} } = {}) {
  const ids = [
    'lead-form', 'lead-step-2', 'lead-submit', 'lead-error', 'lead-success',
    'lead-first', 'lead-last', 'lead-email', 'lead-company', 'lead-website',
  ];
  const els = Object.fromEntries(ids.map((id) => [id, new El(id)]));
  els['lead-step-2'].hidden = true;
  els['lead-success'].hidden = true;
  els['lead-error'].hidden = true;

  const requests = [];
  const responder = {
    fn: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ success: true, error: null }) };
    },
  };

  const docListeners = {};
  const winListeners = {};
  const sandbox = {
    console: { warn() {}, error() {}, log() {} },
    JSON, Date, Math, Object, Promise, RegExp, Error, String, Number, clearTimeout,
    // Long timers are collapsed so the submit deadline can be exercised without
    // the suite actually sitting there for 15 seconds.
    setTimeout: (fn, ms, ...rest) => setTimeout(fn, ms >= 1000 ? 5 : ms, ...rest),
    AbortController,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    fetch: (...args) => responder.fn(...args),
    window: {
      addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); },
    },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: {
      getElementById: (id) => els[id] || null,
      addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
      visibilityState: 'visible',
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(extractLeadFormScript(), sandbox);

  return { els, requests, store, sandbox, docListeners, winListeners, responder };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// ── Tests ──────────────────────────────────────────────────

await check('step 2 stays hidden until name + valid email are present', async () => {
  const { els } = buildHarness();
  assert(els['lead-step-2'].hidden === true, 'step 2 visible at load');

  await els['lead-first'].type('Jane');
  assert(els['lead-step-2'].hidden === true, 'revealed on first name alone');

  await els['lead-last'].type('Doe');
  assert(els['lead-step-2'].hidden === true, 'revealed without an email');

  await els['lead-email'].type('not-an-email');
  assert(els['lead-step-2'].hidden === true, 'revealed on a malformed email');

  await els['lead-email'].type('jane@example.com');
  assert(els['lead-step-2'].hidden === false, 'did not reveal when all three were valid');
  await sleep(10);
  assert(els['lead-step-2'].classList.contains('is-visible'), 'transition class not applied');
});

await check('nothing is sent to the server before submit', async () => {
  const { els, requests } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');
  await sleep(1800); // longer than any plausible debounce
  assert(requests.length === 0, `sent ${requests.length} request(s) before submit`);
});

await check('draft is written to localStorage as the visitor types', async () => {
  const { els, store } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-company'].type('Acme');
  const draft = JSON.parse(store['mc-lead-draft']);
  assert(draft.firstName === 'Jane', `firstName not saved: ${JSON.stringify(draft)}`);
  assert(draft.company === 'Acme', 'company not saved');
});

await check('draft is restored on reload, with step 2 already open', async () => {
  const store = {
    'mc-lead-draft': JSON.stringify({
      firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', company: 'Acme',
    }),
  };
  const { els } = buildHarness({ store });
  assert(els['lead-first'].value === 'Jane', 'first name not restored');
  assert(els['lead-email'].value === 'jane@example.com', 'email not restored');
  assert(els['lead-company'].value === 'Acme', 'company not restored');
  assert(els['lead-step-2'].hidden === false, 'step 2 not open for a complete draft');
  assert(els['lead-step-2'].classList.contains('is-visible'), 'restored without the visible class');
});

await check('corrupt draft in storage does not break the form', async () => {
  const { els } = buildHarness({ store: { 'mc-lead-draft': '{not json' } });
  assert(els['lead-first'].value === '', 'garbage restored into the field');
  await els['lead-first'].type('Jane');
  assert(els['lead-first'].value === 'Jane', 'form unusable after a corrupt draft');
});

await check('submit is blocked when company is empty', async () => {
  const { els, requests } = buildHarness();
  els['lead-first'].value = 'Jane';
  els['lead-last'].value = 'Doe';
  els['lead-email'].value = 'jane@example.com';
  await els['lead-form'].fire('submit');
  assert(requests.length === 0, 'submitted without a company');
  assert(els['lead-error'].hidden === false, 'no error shown');
  assert(/company/i.test(els['lead-error'].textContent), `unexpected message: ${els['lead-error'].textContent}`);
  assert(els['lead-company'].focused === true, 'did not focus the offending field');
});

await check('submit is blocked on a malformed email', async () => {
  const { els, requests } = buildHarness();
  els['lead-first'].value = 'Jane';
  els['lead-last'].value = 'Doe';
  els['lead-email'].value = 'nope';
  els['lead-company'].value = 'Acme';
  await els['lead-form'].fire('submit');
  assert(requests.length === 0, 'submitted with a bad email');
  assert(els['lead-error'].hidden === false, 'no error shown');
});

await check('successful submit sends once, clears the draft, shows thank-you', async () => {
  const { els, requests, store } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');

  await els['lead-form'].fire('submit');
  await sleep(50);

  assert(requests.length === 1, `expected 1 request, got ${requests.length}`);
  const sent = requests[0];
  assert(sent.firstName === 'Jane' && sent.lastName === 'Doe', 'names not sent');
  assert(sent.email === 'jane@example.com' && sent.company === 'Acme', 'email/company not sent');
  assert(store['mc-lead-draft'] === undefined, 'draft survived a successful submit');
  assert(els['lead-form'].hidden === true, 'form still visible');
  assert(els['lead-success'].hidden === false, 'success message not shown');
});

await check('failed submit keeps the draft and re-enables the button', async () => {
  const { els, store, responder } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');

  responder.fn = async () => { throw new Error('network down'); };
  await els['lead-form'].fire('submit');
  await sleep(50);

  assert(els['lead-success'].hidden === true, 'showed success after a failure');
  assert(els['lead-error'].hidden === false, 'no error surfaced to the visitor');
  assert(els['lead-submit'].disabled === false, 'button left disabled after a failure');
  assert(store['mc-lead-draft'] !== undefined, "cleared the visitor's draft on failure");
});

await check('server-side rejection is surfaced to the visitor', async () => {
  const { els, responder } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');

  responder.fn = async () => ({ json: async () => ({ success: false, error: 'Company is required.' }) });
  await els['lead-form'].fire('submit');
  await sleep(50);

  assert(els['lead-error'].hidden === false, 'server error not shown');
  assert(els['lead-error'].textContent === 'Company is required.', `got: ${els['lead-error'].textContent}`);
  assert(els['lead-success'].hidden === true, 'showed success despite a rejection');
});

// Password managers fill fields without firing `input`. Before this was
// handled, such a visitor saw a filled-in name and email and no submit button.
await check('autofill via `change` still reveals step 2', async () => {
  const { els } = buildHarness();
  els['lead-first'].value = 'Jane';
  els['lead-last'].value = 'Doe';
  els['lead-email'].value = 'jane@example.com';
  await els['lead-email'].fire('change');

  assert(els['lead-step-2'].hidden === false, 'step 2 never revealed after autofill');
});

await check('bfcache restore reveals step 2', async () => {
  const { els, winListeners } = buildHarness();
  els['lead-first'].value = 'Jane';
  els['lead-last'].value = 'Doe';
  els['lead-email'].value = 'jane@example.com';

  assert(winListeners.pageshow?.length === 1, 'no pageshow listener registered');
  for (const fn of winListeners.pageshow) await fn({});

  assert(els['lead-step-2'].hidden === false, 'step 2 never revealed on bfcache restore');
});

// The row is already written at this point; reporting failure would prompt a
// resubmit and duplicate the lead.
await check('200 with an unreadable body is treated as success, not a retry', async () => {
  const { els, responder, store } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');

  responder.fn = async () => ({ ok: true, json: async () => { throw new Error('not JSON'); } });
  await els['lead-form'].fire('submit');
  await sleep(50);

  assert(els['lead-success'].hidden === false, 'did not show success on a 2xx');
  assert(els['lead-error'].hidden === true, 'showed an error despite a successful write');
  assert(store['mc-lead-draft'] === undefined, 'left a draft that would prompt a resubmit');
});

await check('a stalled request times out instead of hanging on "Sending…"', async () => {
  const { els, responder } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');

  // Never settles on its own — only the AbortController can end this.
  responder.fn = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  await els['lead-form'].fire('submit');
  await sleep(50); // the harness collapses the 15s deadline to 5ms

  assert(els['lead-error'].hidden === false, 'no error shown — the form hung silently');
  assert(/took too long/i.test(els['lead-error'].textContent),
    `expected a timeout message, got: ${els['lead-error'].textContent}`);
  assert(els['lead-submit'].disabled === false, 'button left disabled, so no retry is possible');
  assert(els['lead-submit'].textContent !== 'Sending…', 'button still reads "Sending…"');
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
