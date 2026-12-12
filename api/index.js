// Vercel Function entry: every /api/* request (plus /healthz and /r/<key>/robots.txt) is rewritten here
// by vercel.json. The dashboard (public/index.html, public/static/*) and the detection script (public/a.js)
// are plain static files and never reach this function.
import { createApp } from '../src/server.js';

let app; // reused across invocations while the instance stays warm

export default async function handler(req, res) {
  try {
    app ??= createApp();
    const { handler: route } = await app;
    return route(req, res);
  } catch (err) {
    app = undefined; // retry setup on the next request (e.g. Turso was briefly unreachable)
    console.error('startup failed', err);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'server not configured: check TURSO_DATABASE_URL and TURSO_AUTH_TOKEN' }));
  }
}
