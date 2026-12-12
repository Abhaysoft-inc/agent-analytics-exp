# Agent Analytics

A self-hosted tracker for AI crawlers and agents on your sites. It is built from the research doc
*Tracking AI agents and crawlers on your sites* (Dec 2026). It covers that doc's build plan and the gaps it found:

- **Server-side collection on any host:** a Cloudflare Worker, Express middleware, Next.js/Vercel middleware, or plain nginx/Apache access logs. Most AI visitors never run JavaScript, so collection has to happen at the server.
- **Verification of every claimed bot:** each vendor's published IP lists (16 files, refreshed daily), reverse-then-forward DNS, and Web Bot Auth signatures (RFC 9421, tested against the RFC's own vectors).
- **Spoof reports:** requests that claim to be GPTBot or Googlebot but don't come from the vendor.
- **Stealth reports:** requests from an AI vendor's own IP ranges that use a browser user agent instead of naming a bot.
- **Agent-browser detection:** a 4 KB script that scores sessions on mouse, keyboard and scroll behaviour, and records what the agent did (add to cart, checkout, form submits).
- **AI referrals:** people arriving from ChatGPT, Perplexity, Claude, Gemini, Copilot and others, plus crawls per referred visit for each company.
- **robots.txt:** a policy builder (block training, allow search, and so on) and a check of which bots ignored it. Spoofed requests are never counted against the vendor they impersonate.

It needs Node 22.13 or later and one dependency, `@libsql/client`, used only when data is stored in Turso. Locally it uses Node's built-in SQLite, crypto and DNS.

## Run it

```sh
npm start          # dashboard at http://localhost:8787
npm run seed       # optional: adds a "Demo shop (sample data)" site with 90 days of generated traffic
npm test
```

If there are no sites yet, the server creates an empty one called "My site" on start. Add your own site under **Setup**, then copy its install snippet.

## Install on a site

The Setup tab gives ready-to-paste code with your server URL and site key filled in:

| Where your site runs | Use |
| --- | --- |
| Cloudflare | Worker in front of the site; Cloudflare supplies IP and ASN |
| Node / Express | `app.use(agentAnalytics())` middleware |
| Next.js / Vercel | `middleware.ts` |
| Anything with access logs | `npm run import-log -- access.log --key <site key> --url <server>`, or upload the file in Setup |
| Agent-browser detection (optional) | `<script src="<server>/a.js" data-key="<site key>" defer></script>` |

Signatures (Web Bot Auth) are only visible to the live collectors, not to log files.

## Deploying on Vercel with Turso

On Vercel the API runs as one function (`api/index.js`), the dashboard and `a.js` are static files from `public/`, data lives in Turso, and Vercel Cron refreshes the vendor IP lists daily (`vercel.json`).

1. **Create the Turso database.** Sign up at turso.tech and create a database (CLI: `turso db create agent-analytics`). Copy its URL (`libsql://…`) and create a token (`turso db tokens create agent-analytics`). The tables are created on first request.
2. **Create the Vercel project from this folder.** Either push it to GitHub and import the repo in Vercel, or run `npx vercel` here. Framework preset: Other. No build command.
3. **Set the environment variables** (Project → Settings → Environment Variables):

   | Variable | Value |
   | --- | --- |
   | `TURSO_DATABASE_URL` | `libsql://…` from step 1 |
   | `TURSO_AUTH_TOKEN` | token from step 1 |
   | `ADMIN_TOKEN` | a long random string; you type it once to open the dashboard |
   | `CRON_SECRET` | another random string; Vercel Cron sends it to `/api/cron/refresh` |

4. **Deploy**, open `https://<project>.vercel.app`, sign in with `ADMIN_TOKEN`, add your site under Setup, and copy its key. The first request on a new database takes about 10 seconds while it downloads the vendor IP lists.

Costs to watch: every tracked page view is one function invocation and one row written, and each dashboard load runs about a dozen aggregate queries that Turso bills by rows read. The dashboard auto-refreshes every 5 minutes.

`npm run seed` always writes to the local file, never to Turso. `npm run refresh` with `TURSO_DATABASE_URL` set refreshes the vendor lists in Turso from your machine.

## Running on your own server

Run `npm start` on any machine with Node 22.13 or later. Without Turso variables it stores data in a local SQLite file:

```sh
HOST=0.0.0.0 PORT=8787 ADMIN_TOKEN=<long random string> PUBLIC_URL=https://analytics.example.com npm start
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | none | Store data in Turso instead of the local file |
| `CRON_SECRET` | none | Secret for `/api/cron/refresh` (Vercel Cron) |
| `ADMIN_TOKEN` | none | Protects the dashboard and its API. Set it whenever the server is reachable from outside. Collection uses per-site keys. |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | Listen address |
| `PUBLIC_URL` | request host | URL used in the install snippets |
| `DB_PATH` | `data/agent-analytics.db` | SQLite file |
| `TRUST_PROXY` | off (on when running on Vercel) | Set to `1` behind a reverse proxy, to read `X-Forwarded-For` |
| `DNS_SERVERS` | system | Resolvers for reverse-DNS checks. If the system resolver can't answer PTR queries, the server falls back to 1.1.1.1 and 8.8.8.8 and says so in Setup. |
| `SIGNATURE_AGENTS` | none | Extra Web Bot Auth origins whose key directories may be fetched. Only allowlisted origins are fetched, so request headers can't make the server call arbitrary URLs. |
| `REFRESH_HOURS` | `24` | Vendor IP list refresh interval |

## How a request is classified

1. **The user agent names a known AI bot.** It is checked by Web Bot Auth signature, then the vendor's IP list, then reverse DNS. The result is *verified*, *spoofed* (a check was possible and failed), or *unverifiable* (the vendor publishes no method, as with Meta, ByteDance, DeepSeek and xAI).
2. **No bot token, but a valid Web Bot Auth signature.** It is a verified signed agent, for example ChatGPT agent (`Signature-Agent: "https://chatgpt.com"`).
3. **No bot token, but the IP is in an AI vendor's published ranges.** It is *undeclared* AI traffic.
4. **Generic automation** (curl, SEO crawlers, headless browsers) is counted as other bots.
5. **Everything else is a browser.** It is checked for an AI-assistant referrer or `utm_source`.

A DNS timeout or resolver failure always means *unverifiable*, never *spoofed*.

## Project layout

```
api/index.js       Vercel Function entry (rewrites in vercel.json send /api/* here)
src/server.js      request handler: collection endpoints, dashboard API, cron, local server
src/store.js       storage adapters: built-in SQLite locally, Turso in production
src/db.js          schema and queries (async, same SQL on both adapters)
src/classify.js    request → verified / spoofed / undeclared / referral row
src/registry.js    known AI bots and vendor IP list URLs (edit to add bots)
src/webbotauth.js  RFC 9421 / Web Bot Auth verification
src/ipranges.js    vendor IP list download, cache and CIDR lookup
src/rdns.js        reverse-then-forward DNS with resolver self-test
src/robots.js      robots.txt parser, compliance check and generator
src/behavior.js    agent-browser session scoring
public/            dashboard (index.html, static/) and a.js, the detection script
scripts/           seed-demo, refresh-ranges, import-log
test/              node:test suites (server tests run on both storage adapters)
```

## Known limits

- Anthropic's hosted browser (`Claude-Agent`) publishes its IPs in the SAIL draft format, which isn't parsed yet, so it shows as unverifiable.
- Agent-browser scoring uses heuristics drawn from the FP-Agent and Akamai findings. It is not a trained model, so treat "Suspicious" as a lead, not a verdict.
- Replay protection for Web Bot Auth nonces isn't implemented. Analytics doesn't need it, but access control would.
