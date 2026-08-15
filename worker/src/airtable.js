/**
 * Airtable read/write path.
 *
 * The API token lives only in Worker secrets (`wrangler secret put
 * AIRTABLE_TOKEN`) and is never sent to the browser.
 */

const AIRTABLE_API = 'https://api.airtable.com/v0';
const TABLE_NAME = 'Leads';
const SOURCE = 'website-hero';

export const STATUS_PARTIAL = 'Partial';
export const STATUS_COMPLETE = 'Complete';

function tableUrl(env) {
  return `${AIRTABLE_API}/${env.AIRTABLE_BASE_ID}/${encodeURIComponent(TABLE_NAME)}`;
}

/** Build the Airtable field map. Blank values are omitted so a partial
 *  autosave never overwrites a filled field with an empty string. */
function toFields(lead, status) {
  const fields = {
    Email: lead.email,
    'Submitted At': new Date().toISOString(),
    Source: SOURCE,
    Status: status,
  };

  if (lead.firstName) fields['First Name'] = lead.firstName;
  if (lead.lastName) fields['Last Name'] = lead.lastName;
  if (lead.company) fields.Company = lead.company;

  return fields;
}

function missingConfig(env) {
  if (!env.AIRTABLE_TOKEN || !env.AIRTABLE_BASE_ID) {
    return { ok: false, detail: 'AIRTABLE_TOKEN or AIRTABLE_BASE_ID is not configured.' };
  }
  return null;
}

async function airtableRequest(url, method, payload, env) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${env.AIRTABLE_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return { ok: false, detail: `Network error reaching Airtable: ${err.message}` };
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '<unreadable body>');
    return { ok: false, detail: `Airtable ${response.status}: ${detail}` };
  }

  const body = await response.json().catch(() => ({}));
  return { ok: true, id: body.id };
}

/**
 * Create one lead row.
 *
 * @returns {{ ok: true, id: string } | { ok: false, detail: string }}
 *   `detail` is for server-side logs only — it may echo base structure and
 *   must not be forwarded to the client.
 */
export async function createLead(lead, status, env) {
  const bad = missingConfig(env);
  if (bad) return bad;

  return airtableRequest(
    tableUrl(env),
    'POST',
    { fields: toFields(lead, status), typecast: true },
    env
  );
}

/** Update an existing row in place. Used by autosave and by the final submit
 *  when the visitor already has a partial row. */
export async function updateLead(recordId, lead, status, env) {
  const bad = missingConfig(env);
  if (bad) return bad;

  return airtableRequest(
    `${tableUrl(env)}/${encodeURIComponent(recordId)}`,
    'PATCH',
    { fields: toFields(lead, status), typecast: true },
    env
  );
}
