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

Response is always `{ "success": boolean, "error": string | null }`.

Nothing is sent until the visitor presses submit. What they type is kept in
their own browser (localStorage) so a refresh doesn't lose it; that draft is
cleared once the lead is sent.

## Abuse protection

- **Origin allowlist** — `src/cors.js`. Only `mcorn02.github.io` and localhost
  may post. Update `ALLOWED_ORIGINS` if the site moves to a custom domain.
- **Honeypot** — the `website` field is hidden from humans. If it is filled,
  the Worker returns success and writes nothing.
- **Rate limit** — 5 requests/minute per IP via the `RATE_LIMITER` binding.
  If the binding is unavailable on your plan, delete the `[[unsafe.bindings]]`
  block (the Worker degrades gracefully) and add a WAF rate-limiting rule on
  the Worker route in the Cloudflare dashboard instead.

There is deliberately **no timing check**. An earlier version rejected
submissions made under 2s after page render, which silently discarded real
leads: the form restores a saved draft, so a returning visitor lands on a
filled-in form and can legitimately submit in well under the threshold. See the
note in `src/validate.js`.
