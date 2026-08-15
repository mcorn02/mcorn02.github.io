/**
 * Airtable write path.
 *
 * The API token lives only in Worker secrets (`wrangler secret put
 * AIRTABLE_TOKEN`) and is never sent to the browser.
 */

const AIRTABLE_API = 'https://api.airtable.com/v0';
// Airtable accepts either a table ID or a table name here. wrangler.toml sets
// the ID, which survives the table being renamed.
const DEFAULT_TABLE = 'Leads';
const SOURCE = 'website-hero';

/**
 * Append one lead row.
 *
 * @returns {{ ok: true } | { ok: false, detail: string }}
 *   `detail` is for server-side logs only — it may echo base structure and
 *   must not be forwarded to the client.
 */
export async function createLead(lead, env) {
  if (!env.AIRTABLE_TOKEN || !env.AIRTABLE_BASE_ID) {
    return { ok: false, detail: 'AIRTABLE_TOKEN or AIRTABLE_BASE_ID is not configured.' };
  }

  const table = env.AIRTABLE_TABLE || DEFAULT_TABLE;
  const url = `${AIRTABLE_API}/${env.AIRTABLE_BASE_ID}/${encodeURIComponent(table)}`;

  const payload = {
    fields: {
      'First Name': lead.firstName,
      'Last Name': lead.lastName,
      Email: lead.email,
      Company: lead.company,
      'Submitted At': new Date().toISOString(),
      Source: SOURCE,
    },
    typecast: true,
  };

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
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

  return { ok: true };
}
