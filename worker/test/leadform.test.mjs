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
    'privacy-banner', 'privacy-accept', 'privacy-optout', 'privacy-open',
  ];
  const els = Object.fromEntries(ids.map((id) => [id, new El(id)]));
  els['lead-step-2'].hidden = true;
  els['lead-success'].hidden = true;
  els['lead-error'].hidden = true;
  els['privacy-banner'].hidden = true;

  const requests = [];
  let nextId = 0;
  const responder = {
    fn: async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return {
        json: async () => ({
          success: true,
          error: null,
          recordId: `recTEST${String(++nextId).padStart(9, '0')}`,
          recordSig: 'sig-' + nextId,
        }),
      };
    },
  };

  const docListeners = {};
  const sandbox = {
    console: { warn() {}, error() {}, log() {} },
    JSON, Date, Math, Object, Promise, RegExp, Error, String, Number, setTimeout, clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    fetch: (...args) => responder.fn(...args),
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

  return { els, requests, store, sandbox, docListeners, responder };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTOSAVE_WAIT = 1700; // debounce is 1500ms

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

await check('autosave fires only after a valid email, and is debounced', async () => {
  const { els, requests } = buildHarness();
  await els['lead-first'].type('Jane');
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 0, 'autosaved without an email');

  await els['lead-email'].type('jane@example.com');
  assert(requests.length === 0, 'autosaved immediately instead of debouncing');
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 1, `expected 1 autosave, got ${requests.length}`);
  assert(requests[0].partial === true, 'autosave not marked partial');
  assert(requests[0].email === 'jane@example.com', 'wrong email sent');
});

await check('rapid typing collapses into a single autosave', async () => {
  const { els, requests } = buildHarness();
  await els['lead-email'].type('jane@example.com');
  for (const c of ['A', 'Ac', 'Acm', 'Acme']) {
    await els['lead-company'].type(c);
    await sleep(50);
  }
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 1, `expected 1 autosave, got ${requests.length}`);
  assert(requests[0].company === 'Acme', 'sent a stale value');
});

await check('record ref is stored and replayed so one visitor = one row', async () => {
  const { els, requests, store } = buildHarness();
  await els['lead-email'].type('jane@example.com');
  await sleep(AUTOSAVE_WAIT);

  const draft = JSON.parse(store['mc-lead-draft']);
  assert(draft.recordId && draft.recordSig, 'record ref not persisted');
  assert(requests[0].recordId === undefined, 'sent a record ID on the first save');

  await els['lead-company'].type('Acme');
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 2, `expected 2 autosaves, got ${requests.length}`);
  assert(requests[1].recordId === draft.recordId, 'did not replay the record ID');
  assert(requests[1].recordSig === draft.recordSig, 'did not replay the signature');
});

await check('unchanged values do not trigger a redundant autosave', async () => {
  const { els, requests } = buildHarness();
  await els['lead-email'].type('jane@example.com');
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 1, 'setup failed');

  await els['lead-email'].type('jane@example.com'); // retyped, same value
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 1, `resent unchanged values (${requests.length} calls)`);
});

await check('leaving the page flushes a pending autosave', async () => {
  const { els, requests, sandbox, docListeners } = buildHarness();
  await els['lead-email'].type('jane@example.com');
  assert(requests.length === 0, 'saved before the debounce elapsed');

  sandbox.document.visibilityState = 'hidden';
  for (const fn of docListeners.visibilitychange || []) await fn();
  await sleep(50);
  assert(requests.length === 1, 'pending autosave was lost when the visitor left');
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

await check('successful submit clears the draft and shows the thank-you', async () => {
  const { els, requests, store } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');
  await sleep(AUTOSAVE_WAIT);

  await els['lead-form'].fire('submit');
  await sleep(50);

  const final = requests[requests.length - 1];
  assert(final.partial !== true, 'final submit was marked partial');
  assert(final.recordId, 'submit did not carry the autosaved record ID');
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

// ── Privacy notice / opt-out ───────────────────────────────

await check('banner shows on a first visit, hides once acknowledged', async () => {
  const { els, store } = buildHarness();
  await sleep(10);
  assert(els['privacy-banner'].hidden === false, 'banner not shown to a new visitor');
  assert(els['privacy-banner'].classList.contains('is-visible'), 'no transition class');

  await els['privacy-accept'].fire('click');
  assert(els['privacy-banner'].hidden === true, 'banner still visible after Got it');
  assert(store['mc-privacy-choice'] === 'ok', `choice not stored: ${store['mc-privacy-choice']}`);
});

await check('banner stays hidden on a return visit', async () => {
  const { els } = buildHarness({ store: { 'mc-privacy-choice': 'ok' } });
  await sleep(10);
  assert(els['privacy-banner'].hidden === true, 'banner reappeared after acknowledgement');
});

await check('opt-out stops the draft being written', async () => {
  const { els, store } = buildHarness();
  await els['privacy-optout'].fire('click');
  assert(store['mc-privacy-choice'] === 'optout', 'choice not stored');

  await els['lead-first'].type('Jane');
  await els['lead-email'].type('jane@example.com');
  assert(store['mc-lead-draft'] === undefined, 'draft written despite opt-out');
});

await check('opt-out stops the autosave to Airtable', async () => {
  const { els, requests } = buildHarness();
  await els['privacy-optout'].fire('click');

  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');
  await sleep(AUTOSAVE_WAIT);
  assert(requests.length === 0, `autosaved ${requests.length} time(s) despite opt-out`);
});

await check('opt-out discards data already stored', async () => {
  const { els, store } = buildHarness();
  await els['lead-first'].type('Jane');
  await els['lead-email'].type('jane@example.com');
  await sleep(AUTOSAVE_WAIT);
  assert(store['mc-lead-draft'] !== undefined, 'setup: nothing was stored');

  await els['privacy-optout'].fire('click');
  assert(store['mc-lead-draft'] === undefined, 'opt-out left earlier data in storage');
});

await check('opt-out still allows an explicit submit', async () => {
  const { els, requests } = buildHarness();
  await els['privacy-optout'].fire('click');

  await els['lead-first'].type('Jane');
  await els['lead-last'].type('Doe');
  await els['lead-email'].type('jane@example.com');
  await els['lead-company'].type('Acme');
  await els['lead-form'].fire('submit');
  await sleep(50);

  assert(requests.length === 1, `expected the submit to send, got ${requests.length} request(s)`);
  assert(requests[0].partial !== true, 'submit was marked partial');
  assert(els['lead-success'].hidden === false, 'success not shown');
});

await check('the notice link reopens the banner after dismissal', async () => {
  const { els } = buildHarness({ store: { 'mc-privacy-choice': 'ok' } });
  await sleep(10);
  assert(els['privacy-banner'].hidden === true, 'setup: banner should start hidden');

  await els['privacy-open'].fire('click');
  await sleep(10);
  assert(els['privacy-banner'].hidden === false, 'link did not reopen the notice');
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
