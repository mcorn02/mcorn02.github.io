# corn-leads

Cloudflare Worker that receives the lead form on `index.html` and writes each
submission to Airtable.

The website is static GitHub Pages, so it cannot hold an Airtable API token —
anything in the page is readable in view-source. This Worker holds the token
server-side and is the only thing the browser talks to.

## 1. Airtable setup

Create a base with a table named exactly `Leads` and these fields (names must
match — the Worker sends them verbatim):

| Field          | Type                                        |
| -------------- | ------------------------------------------- |
| `First Name`   | Single line text                            |
| `Last Name`    | Single line text                            |
| `Email`        | Email                                       |
| `Company`      | Single line text                            |
| `Submitted At` | Date (include time)                         |
| `Source`       | Single line text                            |
| `Status`       | Single select — options `Partial`, `Complete` |

`Status` drives the partial-capture flow (below). The Worker sends `typecast:
true`, so Airtable will create the select options on first write if you skip
them — but creating them up front keeps the field tidy.

Filter your table on `Status = Complete` for people who actually pressed
submit; `Partial` rows are abandoned forms.

Then create a **scoped** personal access token at
<https://airtable.com/create/tokens>:

- Scope: `data.records:write` only
- Access: this one base only

Scoping matters. A token with broader access would let anyone who compromised
the Worker read or delete other bases.

Grab the base ID (`app…`) from the base's API docs URL.

## 2. Configure

Put the base ID in `wrangler.toml` under `[vars]`, replacing `appREPLACE_ME`.

Store the token as a secret — never in a file:

```bash
cd worker
npx wrangler secret put AIRTABLE_TOKEN   # paste the token when prompted
```

## 3. Deploy

```bash
npx wrangler deploy
```

Wrangler prints the live URL, e.g. `https://corn-leads.<subdomain>.workers.dev`.

**Paste that URL into the `WORKER_URL` constant in `index.html`.** That is the
only wiring step between the Worker and the site.

## 4. Local development

```bash
npx wrangler dev          # serves on http://localhost:8787
```

`wrangler dev` needs the secret locally too. Create `worker/.dev.vars`
(gitignored):

```
AIRTABLE_TOKEN=pat...
```

Smoke test:

```bash
curl -X POST http://localhost:8787 \
  -H 'Content-Type: application/json' \
  -d '{"firstName":"Test","lastName":"User","email":"t@example.com","company":"Acme","renderedAt":0}'
# => {"success":true,"error":null}
```

Watch production logs with `npx wrangler tail`. Airtable failures are logged
there in full; the browser only ever sees a generic message.

## Request contract

`POST /` with JSON:

```json
{
  "firstName": "Jane",
  "lastName": "Doe",
  "email": "jane@example.com",
  "company": "Acme",
  "website": "",
  "renderedAt": 1755200000000
}
```

All of `firstName`, `lastName`, `email`, and `company` are required.

Response:

```json
{ "success": true, "error": null, "recordId": "rec…", "recordSig": "…" }
```

## Partial capture

The form autosaves while the visitor types. Once a valid email is present, the
page POSTs the same shape with `"partial": true`; only `email` is required, and
blank fields are omitted so an autosave never blanks out something already
filled. Those rows are marked `Status = Partial`.

The response carries a `recordId` and an HMAC `recordSig`. The page stores both
and sends them back with every later autosave and with the final submit, so one
visitor produces **one row** that gets updated in place — and pressing submit
promotes that row to `Status = Complete` rather than duplicating it.

**Why the signature:** the record ID round-trips through an untrusted browser.
Without a signature, anyone could POST an arbitrary record ID and overwrite
other rows in the base. The Worker refuses to PATCH any ID whose signature it
did not issue, falling back to creating a new row. The HMAC key is derived from
`AIRTABLE_TOKEN`, so there is still only one secret to manage; the token cannot
be recovered from a signature.

**Privacy note:** partial capture stores someone's name and email *before* they
choose to submit. Under GDPR/CCPA that is generally collection requiring a
lawful basis or consent. If the site takes EU or California traffic, add a
short notice near the form and be ready to honour deletion requests. Deleting
the `Status = Partial` rows periodically is a reasonable default.

To turn partial capture off, remove the `scheduleAutosave()` call in
`index.html` — the Worker will keep working for submit-only traffic.

## Abuse protection

- **Origin allowlist** — `src/cors.js`. Only `mcorn02.github.io` and localhost
  may post. Update `ALLOWED_ORIGINS` if the site moves to a custom domain.
- **Honeypot** — the `website` field is hidden from humans. If it is filled,
  the Worker returns success and writes nothing.
- **Timing check** — submissions under 2s after page render are rejected.
- **Rate limit** — 5 requests/minute per IP via the `RATE_LIMITER` binding.
  If the binding is unavailable on your plan, delete the `[[unsafe.bindings]]`
  block (the Worker degrades gracefully) and add a WAF rate-limiting rule on
  the Worker route in the Cloudflare dashboard instead.
