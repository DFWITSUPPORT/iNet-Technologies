# iNet Technologies website

Vite + React (wouter) front end, prerendered to static HTML at build time, served by a small Express
server that also handles the lead forms.

```bash
npm install
npm run dev      # Express + Vite middleware on $PORT (default 5000); /api/lead works here too
npm run build    # dist/public (prerendered pages) + dist/index.cjs (server)
npm start        # production server: pages + /api/lead
npm run check    # tsc
npm test         # API tests (fake mail transport, no network)
```

## Lead forms → email

Every form on the site (Leak Audit, law-firm readiness review, the three guide request forms)
POSTs JSON to `POST /api/lead`. The server validates the request and emails it to `LEAD_TO_EMAIL`
through the Mailgun HTTP API, with Reply-To set to the visitor's address so you can just hit reply.

- **Spam protection:** a hidden honeypot field (bots get a fake 200), a minimum 2.5s between page
  load and submit, max field lengths, no links in the name field, 16 KB body limit, same-origin
  only. Rate limits (in memory, per instance; IPv6 counted per /64): 30 requests per 10 minutes
  per IP before validation, and 5 emails sent per IP per 10 minutes.
- **Never lost:** every submission is also written to stdout as one JSON line
  (`{"event":"lead","outcome":"sent" | "send_failed" | "config_missing" | ...}`). If Mailgun is
  down or misconfigured, the visitor sees an error plus the mailto fallback, and the lead is still
  in the deployment logs.
- **Code:** `server/lead/` (schema, handler, email rendering, Mailgun transport, rate limiter),
  `shared/leads.ts` (form ids), `client/src/lib/leads.ts` and `client/src/components/leak/LeadForm.tsx`.
  The transport is an interface (`MailTransport`), so SMTP or another provider can be added later
  without touching the route.

### Environment (Replit Secrets, never in code)

| Name | Example | Required |
|---|---|---|
| `MAILGUN_API_KEY` | Mailgun **sending** key for the domain below | yes |
| `MAILGUN_DOMAIN` | `mg.inet-technologies.com` | yes |
| `MAILGUN_REGION` | `us` or `eu`; must match the region the domain was created in | no (default `us`) |
| `LEAD_FROM_EMAIL` | `iNet Website <website@mg.inet-technologies.com>` | yes |
| `LEAD_TO_EMAIL` | `leads@example.test` (the inbox that receives leads) | yes |
| `TRUST_PROXY_HOPS` | `1` | no (default `1`; invalid values fall back to `1`); see step (d) |

On boot the server logs a warning naming any missing variables (names only, never values).

## Go-live steps

### (a) Mailgun: sending domain + key
1. Mailgun → **Send → Sending → Domains → Add new domain**: `mg.inet-technologies.com`. Using a
   subdomain keeps the main domain's Microsoft 365 mail (SPF/DKIM/MX) untouched. Pick region **US**
   (or EU, and then set `MAILGUN_REGION=eu`). DKIM key length 2048.
2. Mailgun shows the DNS records. In **Cloudflare → inet-technologies.com → DNS → Add record**,
   create each one exactly as shown, with **Proxy status: DNS only (grey cloud)**:
   - TXT `mg` → `v=spf1 include:mailgun.org ~all` (SPF)
   - TXT `<selector>._domainkey.mg` → the long `k=rsa; p=...` value (DKIM)
   - Optional: MX `mg` → `mxa.mailgun.org` and `mxb.mailgun.org`, priority 10 (bounce handling)
   - Optional: CNAME `email.mg` → `mailgun.org` (tracking; not needed, see step 4)
3. Back in Mailgun, click **Verify DNS settings**. It's usually minutes, but it can take up to an hour.
4. Domain settings → **Tracking**: turn click and open tracking **off** for this domain, so lead
   emails aren't rewritten.
5. Domain settings → **Sending API keys → Add sending key**. Copy it once and paste it straight
   into Replit Secrets (step b). A sending key can only send mail for this domain, which makes it
   safer than the account-wide private key.

### (b) Replit Secrets
In the Replit project, open **Tools → Secrets** and add:
`MAILGUN_API_KEY`, `MAILGUN_DOMAIN=mg.inet-technologies.com`, `MAILGUN_REGION=us`,
`LEAD_FROM_EMAIL=iNet Website <website@mg.inet-technologies.com>`, and `LEAD_TO_EMAIL` set to the
inbox that should receive leads. `LEAD_TO_EMAIL` is required: there is deliberately no default
in code, since this repo is public.
Then make sure they also appear under the deployment's secrets (**Deployments → Settings → Secrets**),
and add them there if they don't.

### (c) Switch the deployment from Static to Autoscale
This PR already changes `.replit` to `deploymentTarget = "autoscale"` with the commands below, so
after you pull, the Deployments pane should show these values. Confirm or set them:
1. **Deployments** → your deployment → **Settings** → change the deployment type to **Autoscale**
   (Reserved VM works the same way. It costs a fixed monthly amount and has no cold starts.)
2. **Build command:** `npm run build`. **Run command:** `npm start`.
3. **Port:** the server listens on `$PORT`, which `.replit` sets to `5000`, mapped to external
   port 80. Nothing to change.
4. Machine: the smallest size is plenty. Max machines: 1 or 2.
5. **Custom domain:** after the first Autoscale deploy, check that **Settings → Domains** still
   shows `inet-technologies.com` as verified. If Replit asks you to re-link it, add the A/TXT records
   it gives you in Cloudflare (DNS only).

Cost: Autoscale bills for compute while it handles requests and scales to zero when idle, so expect
a small usage charge (see Replit's pricing page). The first hit after an idle period has a cold
start of a second or two. Reserved VM avoids that for a flat fee.

Rollback: switch back to **Static** with public directory `dist/public`. The pages are still
prerendered; forms will show their error state and fall back to the mailto link.

### (d) After merging
1. In Replit: **Git → Pull** (main).
2. **Deploy / Redeploy** and wait for it to go live.
3. Open https://inet-technologies.com/leak-audit, fill in the form (take a few seconds; very fast
   submits are treated as bots) and submit. You should see "Got it. Your request is in."
4. Check the `LEAD_TO_EMAIL` inbox, including Junk. The subject is
   `New website lead: Leak Audit request – <company>`. Hit Reply and confirm it addresses the
   submitter.
5. In the **deployment logs**, find the `{"event":"lead","outcome":"sent",...}` line and check
   that `ip` is your real public IP. If it shows a 10.x/35.x/Google address instead, add the secret
   `TRUST_PROXY_HOPS=2` and redeploy; otherwise everyone shares one rate-limit bucket.
   Then check that X-Forwarded-For can't be spoofed:
   ```bash
   curl -s -X POST https://inet-technologies.com/api/lead \
     -H 'Content-Type: application/json' -H 'X-Forwarded-For: 1.2.3.4' -d '{}'
   ```
   It returns a 400 validation error. The matching `"outcome":"invalid"` log line must show your
   real IP, **not** `1.2.3.4`. If it shows 1.2.3.4, `TRUST_PROXY_HOPS` is too high: lower it and
   redeploy.
6. If you see `"outcome":"config_missing"` or `"send_failed"`, the line just before it says which
   env var is missing or what Mailgun returned (the key itself is never logged).
