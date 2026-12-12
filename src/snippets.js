// Install snippets shown on the Setup tab, filled in with the server URL and the site's key.

const HEADERS = `['user-agent', 'referer', 'accept', 'signature', 'signature-input', 'signature-agent']`;
const SKIP = String.raw`/\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf)$/i`;

export function snippets(base, key) {
  const collect = `${base}/api/collect`;
  return [
    {
      id: 'cloudflare',
      title: 'Cloudflare Worker',
      lang: 'js',
      note: 'Route this Worker in front of your site (for example example.com/*). It passes every request through unchanged and reports it in the background. Cloudflare supplies the client IP and ASN.',
      code: `// Agent Analytics collector for Cloudflare Workers
const COLLECT_URL = '${collect}';
const SITE_KEY = '${key}';
const HEADERS = ${HEADERS};
const SKIP = ${SKIP}; // static assets; remove to count them too

export default {
  async fetch(request, env, ctx) {
    const response = await fetch(request);
    const url = new URL(request.url);
    if (!SKIP.test(url.pathname)) {
      const headers = {};
      for (const h of HEADERS) {
        const v = request.headers.get(h);
        if (v) headers[h] = v;
      }
      const event = {
        ts: Date.now(),
        method: request.method,
        url: request.url,
        status: response.status,
        ip: request.headers.get('cf-connecting-ip'),
        asn: request.cf?.asn,
        country: request.cf?.country,
        headers,
      };
      ctx.waitUntil(
        fetch(COLLECT_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-aa-key': SITE_KEY },
          body: JSON.stringify({ events: [event] }),
        }).catch(() => {}),
      );
    }
    return response;
  },
};
`,
    },
    {
      id: 'express',
      title: 'Node.js / Express middleware',
      lang: 'js',
      note: 'Batches events and sends them every 2 seconds. Behind a proxy or load balancer, set app.set("trust proxy", true) so req.ip is the real client.',
      code: `// agent-analytics.js — Express middleware (Node 18+, no dependencies)
const COLLECT_URL = '${collect}';
const SITE_KEY = '${key}';
const HEADERS = ${HEADERS};
const SKIP = ${SKIP};
const queue = [];

function flush() {
  if (!queue.length) return;
  const events = queue.splice(0, 500);
  fetch(COLLECT_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aa-key': SITE_KEY },
    body: JSON.stringify({ events }),
  }).catch(() => {});
}
setInterval(flush, 2000).unref();

export function agentAnalytics() {
  return (req, res, next) => {
    res.on('finish', () => {
      if (SKIP.test(req.path)) return;
      const headers = {};
      for (const h of HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
      queue.push({
        ts: Date.now(),
        method: req.method,
        url: \`\${req.protocol}://\${req.get('host')}\${req.originalUrl}\`,
        status: res.statusCode,
        ip: req.ip,
        headers,
      });
      if (queue.length >= 500) flush();
    });
    next();
  };
}

// In your app:
//   import { agentAnalytics } from './agent-analytics.js';
//   app.use(agentAnalytics());
`,
    },
    {
      id: 'nextjs',
      title: 'Next.js / Vercel middleware',
      lang: 'ts',
      note: 'Middleware runs before the response exists, so status is reported as 0. Put this in middleware.ts at the project root.',
      code: `// middleware.ts
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server';

const COLLECT_URL = '${collect}';
const SITE_KEY = '${key}';
const HEADERS = ${HEADERS};

export function middleware(req: NextRequest, event: NextFetchEvent) {
  const headers: Record<string, string> = {};
  for (const h of HEADERS) {
    const v = req.headers.get(h);
    if (v) headers[h] = v;
  }
  const ip = req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  event.waitUntil(
    fetch(COLLECT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aa-key': SITE_KEY },
      body: JSON.stringify({ events: [{ ts: Date.now(), method: req.method, url: req.url, status: 0, ip, headers }] }),
    }).catch(() => {}),
  );
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\\\.(?:png|jpg|jpeg|gif|webp|svg|css|js)$).*)'],
};
`,
    },
    {
      id: 'logs',
      title: 'nginx / Apache access logs',
      lang: 'sh',
      note: 'Works on any host, including shared hosting. Logs in the standard "combined" format carry IP, path, status, referrer and user agent; signatures are not in logs, so Web Bot Auth checks need one of the live collectors. You can also upload a log file below.',
      code: `# From the agent-analytics folder, send a log file to this server:
npm run import-log -- /var/log/nginx/access.log --url ${base} --key ${key}

# Or run it from cron every 10 minutes on the rotated log:
# */10 * * * * cd /opt/agent-analytics && npm run import-log -- /var/log/nginx/access.log.1 --url ${base} --key ${key}
`,
    },
    {
      id: 'script',
      title: 'Agent browser detection script',
      lang: 'html',
      note: 'Optional. Crawlers never run JavaScript, but agent browsers (ChatGPT agent, Atlas, Comet, Claude for Chrome, Browser Use) do. This 4 KB script records mouse, keyboard and scroll behaviour and what the visitor did, then scores each session. It sets no cookies and records no typed text.',
      code: `<script src="${base}/a.js" data-key="${key}" defer></script>

<!-- Record what agents do. Clicks on elements with data-aa are tracked automatically: -->
<button data-aa="add_to_cart">Add to cart</button>

<!-- Or from your own code: -->
<script>
  window.agentAnalytics && window.agentAnalytics.track('checkout_started', { value: 49 });
</script>
`,
    },
  ];
}
