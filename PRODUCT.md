# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary user is a growth/SEO operator who runs their own sites (rankotalk.in first) and does SEO work for clients. They glance at the dashboard daily for a few minutes to see what changed. They also show it, or screenshots of it, to clients, so every view has to make sense to someone who did not set it up.

## Product Purpose

Agent Analytics is a self-hosted tracker for AI crawlers and agents. It records every request server-side, identifies AI bots, verifies their claims (vendor IP lists, reverse DNS, Web Bot Auth signatures), and flags spoofed and undeclared AI traffic. It also scores browser sessions for agent behaviour, tracks clicks arriving from AI assistants, and generates and checks robots.txt rules. Success means the operator knows, at a glance, how visible their content is to AI assistants and what to do about it.

## Positioning

The tool runs on the operator's own infrastructure (Vercel and Turso, or any Node server) and checks every bot claim instead of trusting user agents. It reports what the vendors' own dashboards do not: impostors, AI traffic hiding behind browser user agents, and robots.txt violations by real bots.

## Operating Context

- Collectors: a Vercel Routing Middleware on the Astro site, a Cloudflare Worker, Express or Next.js middleware, or an uploaded nginx/Apache access log.
- The detection script `a.js` runs on pages to score browser sessions.
- The dashboard is a single static page plus a JSON admin API protected by `ADMIN_TOKEN`.
- It is deployed at agent-analytics-exp.vercel.app with a Turso database.

## Capabilities and Constraints

- What comes first on opening: AI visibility. That means which assistants read and cite pages, live fetches made for user questions, likely questions, and clicks from ChatGPT, Perplexity and others.
- No AI vendor sends the user's prompt. "Likely questions" are inferred from clusters of live-fetch requests and the pages they read, and must be presented as inferences, never as the real query.
- The site uses only server-side data the app records. There are no third-party scripts, and no fonts are loaded from third-party CDNs unless self-hosted.
- Hosted database reads are billed, so the dashboard refreshes every 5 minutes, not continuously.
- There is no build step: plain ES modules, served statically from `public/`.

## Brand Commitments

- The name is "Agent Analytics".
- The user made these binding: a professional SaaS dashboard look, navigation in a sidebar, solid colours with no gradients, and a good typeface.

## Evidence on Hand

- Real traffic from rankotalk.in, which is still small.
- The local demo seed (`npm run seed`) generates synthetic traffic, which is labelled as demo data in the UI.
- There are no customers, testimonials or benchmarks, and none may be invented.

## Product Principles

1. Lead with AI visibility, then trust (verification), then problems to act on.
2. Every number must be explainable to a client in one sentence.
3. Inferences are labelled as inferences: likely questions, likely agents and likely citations.
4. A daily glance is the main use: what changed since yesterday must be visible without clicking.

## Accessibility & Inclusion

- Status is never shown by colour alone.
- Charts have table views.
- Light and dark themes are both supported.
