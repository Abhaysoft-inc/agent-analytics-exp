// Creates a "Demo shop" site filled with 90 days of generated traffic, so the dashboard
// can be explored before any real collector is installed. Deterministic: same data every run.
// Usage: npm run seed            (replaces any previous demo site)
import { config } from '../src/config.js';
import { Db } from '../src/db.js';
import { BOTS_BY_ID } from '../src/registry.js';
import { generateRobots, parseRobots, isAllowed } from '../src/robots.js';
import { scoreSession } from '../src/behavior.js';

const DAYS = 90;
const DAY = 86400000;
const POLICY_DAYS_AGO = 21; // the demo site blocked training crawlers three weeks ago

let seed = 20261212;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const poisson = (mean) => Math.max(0, Math.round(mean + (rnd() - 0.5) * 2 * Math.sqrt(Math.max(mean, 1))));

const PRODUCTS = ['trail-runner-2', 'road-glide', 'ultra-light-vest', 'merino-socks', 'storm-shell-jacket', 'race-belt', 'recovery-slides', 'carbon-plate-pro'];
const POSTS = ['how-to-choose-running-shoes', 'marathon-training-plan', 'trail-vs-road', 'carbon-plates-explained', 'injury-prevention', 'best-running-socks'];
const PAGES = {
  content: ['/', ...POSTS.map((p) => `/blog/${p}`), ...PRODUCTS.map((p) => `/products/${p}`), '/docs/returns', '/docs/shipping', '/about', '/pricing'],
  product: PRODUCTS.map((p) => `/products/${p}`),
  agent: [...PRODUCTS.map((p) => `/products/${p}`), '/cart', '/checkout', '/account/orders'],
};

const UA = {
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
};

// Real bots: [botId, daily mean at start, daily mean today, ua, ip prefix, verification method, page pool]
const BOT_TRAFFIC = [
  ['gptbot', 110, 150, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)', '20.171.207.', 'ip', 'content'],
  ['claudebot', 95, 120, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)', '160.79.104.', 'ip', 'content'],
  ['ccbot', 40, 40, 'CCBot/2.0 (https://commoncrawl.org/faq/)', '18.97.14.', 'ip', 'content'],
  ['bytespider', 55, 70, 'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)', '110.249.201.', 'none', 'content'],
  ['meta-externalagent', 50, 75, 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', '57.141.0.', 'none', 'content'],
  ['amazonbot', 22, 25, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/600.2.5 (KHTML, like Gecko) Version/8.0.2 Safari/600.2.5 (Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)', '52.70.240.', 'rdns', 'content'],
  ['deepseekbot', 4, 12, 'Mozilla/5.0 (compatible; DeepSeekBot/1.0)', '47.82.11.', 'none', 'content'],
  ['googlebot', 140, 150, 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', '66.249.66.', 'ip', 'content'],
  ['bingbot', 70, 80, 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', '40.77.167.', 'ip', 'content'],
  ['applebot', 18, 22, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)', '17.241.75.', 'rdns', 'content'],
  ['oai-searchbot', 30, 55, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot', '20.42.10.', 'ip', 'content'],
  ['claude-searchbot', 15, 30, 'Mozilla/5.0 (compatible; Claude-SearchBot/1.0; +https://claude.com/crawling)', '160.79.105.', 'ip', 'content'],
  ['perplexitybot', 25, 30, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)', '44.221.181.', 'ip', 'content'],
  ['chatgpt-user', 20, 60, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot', '23.98.142.', 'ip', 'product'],
  ['claude-user', 8, 22, 'Mozilla/5.0 (compatible; Claude-User/1.0; +https://claude.com/crawling)', '160.79.106.', 'ip', 'product'],
  ['perplexity-user', 10, 18, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)', '44.221.182.', 'ip', 'product'],
  ['meta-externalfetcher', 6, 10, 'meta-externalfetcher/1.1', '57.141.2.', 'none', 'product'],
  ['grok', 2, 7, 'Mozilla/5.0 (compatible; GrokBot/1.0)', '35.212.77.', 'none', 'product'],
  ['duckassistbot', 3, 5, 'DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)', '20.191.45.', 'none', 'product'],
  ['google-agent', 0.5, 4, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 (compatible; Google-Agent)', '66.249.79.', 'signature', 'agent'],
  ['claude-agent', 0.5, 5, `${UA.chrome} Claude-Agent/1.0`, '160.79.107.', 'none', 'agent'],
];

// Live fetches come in bursts: one person's question makes an assistant read a few related pages
// within seconds. Each set below is one kind of question; some answers get clicked.
const QUESTION_BOTS = { 'chatgpt-user': 'chatgpt', 'claude-user': 'claude', 'perplexity-user': 'perplexity' };
const QUESTION_SETS = [
  ['/products/trail-runner-2', '/products/road-glide', '/blog/trail-vs-road'],
  ['/blog/how-to-choose-running-shoes', '/products/trail-runner-2'],
  ['/blog/marathon-training-plan', '/blog/injury-prevention'],
  ['/products/carbon-plate-pro', '/blog/carbon-plates-explained'],
  ['/products/merino-socks', '/blog/best-running-socks'],
  ['/docs/returns', '/docs/shipping'],
  ['/products/storm-shell-jacket'],
  ['/pricing', '/products/ultra-light-vest', '/products/race-belt'],
];

const SPOOFS = [
  ['gptbot', 3, BOT_TRAFFIC[0][3], ['203.0.113.17', '203.0.113.88', '198.51.100.23'], 'AS64500'],
  ['googlebot', 5, BOT_TRAFFIC[7][3], ['198.51.100.140', '198.51.100.141', '192.0.2.55'], 'AS64501'],
  ['claudebot', 1.5, BOT_TRAFFIC[1][3], ['203.0.113.201'], 'AS64502'],
];

async function main() {
  // Always the local database: demo data should never land in a production Turso database.
  const db = await Db.open({ dbPath: config.dbPath });
  for (const s of (await db.listSites()).filter((x) => x.demo)) await db.deleteSite(s.id);
  const site = await db.createSite({ name: 'Demo shop (sample data)', domain: 'demo-shop.example', demo: true });

  const policy = { purposes: { training: 'block', search: 'allow', 'user-fetch': 'allow', agent: 'allow', other: 'allow' }, disallowPaths: ['/checkout', '/account'], sitemap: 'https://demo-shop.example/sitemap.xml' };
  const robotsText = generateRobots(policy);
  const robots = parseRobots(robotsText);
  await db.updateSiteRobots(site.id, robotsText, policy);

  const now = Date.now();
  const start = now - DAYS * DAY;
  const policyStart = now - POLICY_DAYS_AGO * DAY;
  const rows = [];
  const at = (dayStart) => dayStart + Math.floor(rnd() * DAY);
  const base = (over) => ({
    method: 'GET', status: 200, ua: '', ip: '', asn: '', country: '', referrer: '', accept_md: 0, kind: 'human',
    bot_id: '', bot_name: '', company: '', purpose: '', verification: 'none', method_used: '', undeclared: 0, referral: '', robots_allowed: null, note: '',
    ...over,
  });

  for (let d = 0; d < DAYS; d++) {
    const dayStart = start + d * DAY;
    const progress = d / (DAYS - 1);
    const weekday = new Date(dayStart).getUTCDay();
    const weekly = weekday === 0 || weekday === 6 ? 0.8 : 1.05;
    const policyOn = dayStart >= policyStart;

    for (const [id, a, b, ua, prefix, method, pool] of BOT_TRAFFIC) {
      const bot = BOTS_BY_ID.get(id);
      const n = poisson((a + (b - a) * progress) * weekly);
      for (let i = 0; i < n; i++) {
        if (QUESTION_BOTS[id]) break; // generated as question bursts below
        const ts = at(dayStart);
        // After the block, crawlers that honour robots.txt mostly stop and only re-read robots.txt.
        const obeys = bot.robots === 'yes';
        const blockedForBot = policyOn && bot.robotsToken && !isAllowed(robots, bot.robotsToken, '/');
        let path = pick(PAGES[pool]);
        if (blockedForBot && obeys) {
          if (rnd() > 0.06) continue;
          path = '/robots.txt';
        }
        if (pool === 'product' && rnd() < 0.15) path += `?utm_source=${id}`;
        const verification = method === 'none' ? 'unverifiable' : 'verified';
        rows.push(base({
          ts, path, ua, ip: prefix + (1 + Math.floor(rnd() * 250)), kind: 'ai', bot_id: id, bot_name: bot.name, company: bot.company,
          purpose: bot.purpose, verification, method_used: method === 'none' ? '' : method,
          status: rnd() < 0.0005 ? 500 : 200,
          accept_md: (bot.purpose === 'user-fetch' || bot.purpose === 'search') && rnd() < 0.25 ? 1 : 0,
          robots_allowed: policyOn && bot.robotsToken ? (isAllowed(robots, bot.robotsToken, path.split('?')[0]) ? 1 : 0) : null,
          method: bot.purpose === 'agent' && path === '/checkout' && rnd() < 0.4 ? 'POST' : 'GET',
        }));
      }
    }

    // Questions: bursts of live fetches, and sometimes a click on a cited page minutes later
    for (const [id, a, b, ua, prefix] of BOT_TRAFFIC.filter((r) => QUESTION_BOTS[r[0]])) {
      const bot = BOTS_BY_ID.get(id);
      for (let q = 0, n = poisson(((a + (b - a) * progress) * weekly) / 2.2); q < n; q++) {
        const set = pick(QUESTION_SETS);
        const pages = set.filter((_, i) => i === 0 || rnd() < 0.85);
        let ts = at(dayStart);
        const ip = prefix + (1 + Math.floor(rnd() * 250));
        for (const path of pages) {
          rows.push(base({
            ts, path, ua, ip, kind: 'ai', bot_id: id, bot_name: bot.name, company: bot.company, purpose: bot.purpose,
            verification: 'verified', method_used: 'ip', accept_md: rnd() < 0.25 ? 1 : 0,
            robots_allowed: policyOn && bot.robotsToken ? 1 : null,
          }));
          ts += 600 + Math.floor(rnd() * 6000);
        }
        if (rnd() < 0.3) {
          const src = QUESTION_BOTS[id];
          rows.push(base({
            ts: ts + 60_000 + Math.floor(rnd() * 20 * 60_000), path: src === 'chatgpt' ? `${pick(pages)}?utm_source=chatgpt.com` : pick(pages),
            ua: pick([UA.iphone, UA.mac, UA.chrome, UA.safari]), ip: '198.18.' + Math.floor(rnd() * 255) + '.' + Math.floor(rnd() * 255),
            referrer: src === 'chatgpt' ? '' : { claude: 'https://claude.ai/', perplexity: 'https://www.perplexity.ai/' }[src], referral: src,
          }));
        }
      }
    }

    // An old product URL still in AI indexes: it now returns 404.
    for (let i = 0, n = poisson(1.2); i < n; i++) {
      const [id, , , ua, prefix] = pick(BOT_TRAFFIC.filter((r) => ['oai-searchbot', 'perplexitybot', 'claude-searchbot', 'chatgpt-user'].includes(r[0])));
      const bot = BOTS_BY_ID.get(id);
      rows.push(base({
        ts: at(dayStart), path: pick(['/products/trail-runner-1', '/blog/2023-shoe-guide']), ua, ip: prefix + (1 + Math.floor(rnd() * 250)), kind: 'ai', bot_id: id,
        bot_name: bot.name, company: bot.company, purpose: bot.purpose, verification: 'verified', method_used: 'ip', status: 404, robots_allowed: policyOn && bot.robotsToken ? 1 : null,
      }));
    }

    // ChatGPT agent: signed with Web Bot Auth, browser UA, no token
    for (let i = 0, n = poisson(1 + 9 * progress); i < n; i++) {
      const path = pick(PAGES.agent);
      rows.push(base({
        ts: at(dayStart), path, ua: UA.mac, ip: '104.210.140.' + Math.floor(rnd() * 250), kind: 'ai', bot_id: 'signed:chatgpt.com', bot_name: 'ChatGPT agent',
        company: 'OpenAI', purpose: 'agent', verification: 'verified', method_used: 'signature',
        robots_allowed: null, method: path === '/checkout' && rnd() < 0.5 ? 'POST' : 'GET',
      }));
    }

    // Spoofers
    for (const [id, mean, ua, ips, asn] of SPOOFS) {
      const bot = BOTS_BY_ID.get(id);
      for (let i = 0, n = poisson(mean * (0.6 + progress)); i < n; i++) {
        rows.push(base({
          ts: at(dayStart), path: pick([...PAGES.content, '/wp-login.php', '/.env', '/admin']), ua, ip: pick(ips), asn, kind: 'ai', bot_id: id, bot_name: bot.name,
          company: bot.company, purpose: bot.purpose, verification: 'spoofed', note: 'IP not in vendor ranges', status: rnd() < 0.3 ? 404 : 200,
        }));
      }
    }

    // Undeclared: Perplexity-owned IPs with a plain Chrome UA
    for (let i = 0, n = poisson(1 + 4 * progress); i < n; i++) {
      rows.push(base({
        ts: at(dayStart), path: pick(PAGES.product), ua: UA.chrome, ip: '44.221.183.' + Math.floor(rnd() * 250), kind: 'ai',
        bot_id: 'undeclared:perplexity', bot_name: 'Undeclared (Perplexity IP)', company: 'Perplexity', purpose: 'other',
        verification: 'verified', method_used: 'ip', undeclared: 1, note: 'IP in perplexity-user ranges, UA does not declare a bot',
      }));
    }

    // People, some arriving from AI assistants
    const referralMeans = { chatgpt: 8 + 22 * progress, perplexity: 4 + 6 * progress, claude: 1 + 5 * progress, gemini: 2 + 3 * progress, copilot: 1 + 1 * progress };
    const refHosts = { chatgpt: 'https://chatgpt.com/', perplexity: 'https://www.perplexity.ai/', claude: 'https://claude.ai/', gemini: 'https://gemini.google.com/', copilot: 'https://copilot.microsoft.com/' };
    for (const [src, mean] of Object.entries(referralMeans)) {
      for (let i = 0, n = poisson(mean * weekly); i < n; i++) {
        const path = pick(PAGES.product.concat(POSTS.map((p) => `/blog/${p}`)));
        rows.push(base({ ts: at(dayStart), path: src === 'chatgpt' && rnd() < 0.7 ? `${path}?utm_source=chatgpt.com` : path, ua: pick([UA.iphone, UA.mac, UA.chrome, UA.safari]), ip: '198.18.' + Math.floor(rnd() * 255) + '.' + Math.floor(rnd() * 255), referrer: src === 'chatgpt' && rnd() < 0.3 ? '' : refHosts[src], referral: src }));
      }
    }
    for (let i = 0, n = poisson(380 * weekly); i < n; i++) {
      rows.push(base({ ts: at(dayStart), path: pick(PAGES.content.concat(['/cart', '/checkout'])), ua: pick([UA.iphone, UA.mac, UA.chrome, UA.safari]), ip: '198.18.' + Math.floor(rnd() * 255) + '.' + Math.floor(rnd() * 255), referrer: pick(['', '', 'https://www.google.com/', 'https://duckduckgo.com/', 'https://www.instagram.com/']) }));
    }
    // Other automated clients
    for (let i = 0, n = poisson(90); i < n; i++) {
      rows.push(base({ ts: at(dayStart), path: pick(PAGES.content), ua: pick(['Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)', 'Mozilla/5.0 (compatible; SemrushBot/7~bl)', 'curl/8.4.0', 'python-requests/2.32.3', 'UptimeRobot/2.0']), ip: '192.0.2.' + Math.floor(rnd() * 250), kind: 'bot' }));
    }
  }

  rows.sort((a, b) => a.ts - b.ts);
  await db.insertHits(site.id, rows);

  // Browser sessions from the detection script
  let sessions = 0;
  for (let d = 0; d < DAYS; d++) {
    const dayStart = start + d * DAY;
    const progress = d / (DAYS - 1);
    const make = async (kind) => {
      const t0 = dayStart + Math.floor(rnd() * DAY);
      const sid = Math.floor(rnd() * 1e16).toString(16).padStart(14, '0') + d.toString(16);
      let sig;
      let env = { webdriver: false, headless: false, automation: [], languages: 2, screen: '1512x982' };
      let actions = [];
      let ua = pick([UA.mac, UA.chrome, UA.safari]);
      let landing = pick(PAGES.content);
      let dur;
      if (kind === 'human') {
        const mm = 60 + Math.floor(rnd() * 600);
        const keys = rnd() < 0.3 ? 10 + Math.floor(rnd() * 40) : 0;
        const ki = 110 + rnd() * 80;
        sig = { mm, pathLen: mm * 18, disp: mm * 11, clicks: 1 + Math.floor(rnd() * 8), clicksNoMove: 0, untrusted: 0, keys, kiSum: keys * ki, kiSq: keys * (ki * ki + 2500), kiN: keys, pastes: 0, inputs: keys, inputsNoKey: 0, scrolls: 20 + Math.floor(rnd() * 80), scrollJumps: 0, wheels: 10 + Math.floor(rnd() * 60), touches: 0 };
        dur = 15000 + Math.floor(rnd() * 400000);
        if (rnd() < 0.08) actions.push({ t: 'click', l: 'add_to_cart', ts: t0 + 30000 });
      } else if (kind === 'passive') {
        sig = { mm: 0, clicks: 0, keys: 0, scrolls: 0, wheels: 0, touches: 0 };
        dur = 2000 + Math.floor(rnd() * 8000);
        ua = UA.iphone;
      } else {
        // agent browser: clicks without moving, fills forms without typing, jumps
        const style = pick(['chatgpt', 'comet', 'browser-use']);
        landing = pick(PAGES.product);
        const clicks = 3 + Math.floor(rnd() * 8);
        sig = { mm: style === 'comet' ? Math.floor(rnd() * 12) : 0, pathLen: 400, disp: 399, clicks, clicksNoMove: clicks, untrusted: style === 'browser-use' ? clicks : 0, keys: 0, kiN: 0, pastes: 0, inputs: 4, inputsNoKey: 4, scrolls: 6, scrollJumps: 3 + Math.floor(rnd() * 4), wheels: 0, touches: 0 };
        if (style === 'browser-use') env = { ...env, webdriver: rnd() < 0.5, automation: rnd() < 0.4 ? ['__pwInitScripts'] : [] };
        dur = 20000 + Math.floor(rnd() * 120000);
        const sku = pick(PRODUCTS);
        actions = [
          { t: 'click', l: 'add_to_cart', ts: t0 + 9000, p: { sku } },
          { t: 'event', l: 'checkout_started', ts: t0 + 15000 },
          ...(rnd() < 0.6 ? [{ t: 'submit', l: 'checkout-form', ts: t0 + 26000 }] : []),
        ];
      }
      const { score, label, reasons } = scoreSession({ sig, env });
      // Where the visit came from: AI assistants send fewer but more engaged visitors in this sample.
      let referrer = '';
      let referral = '';
      let pagesSeen = 1 + Math.floor(rnd() * 6);
      if (kind === 'human') {
        const r = rnd();
        if (r < 0.09) {
          referral = pick(['chatgpt', 'chatgpt', 'perplexity', 'claude', 'gemini']);
          pagesSeen = 2 + Math.floor(rnd() * 6);
          dur = Math.round(dur * 1.4);
        } else if (r < 0.45) {
          referrer = pick(['https://www.google.com/', 'https://www.google.com/', 'https://www.bing.com/', 'https://duckduckgo.com/']);
        } else if (r < 0.6) {
          referrer = pick(['https://www.instagram.com/', 'https://www.reddit.com/', 'https://news.ycombinator.com/']);
          pagesSeen = 1 + Math.floor(rnd() * 3);
        }
      }
      await db.upsertSession(site.id, {
        sid, started: t0, now: t0 + dur, ua, ip: '', landing, referrer, referral, pages: pagesSeen, duration: dur,
        score, label, reasons, signals: { sig, env }, actions,
      });
      sessions++;
    };
    for (let i = 0, n = poisson(28); i < n; i++) await make('human');
    for (let i = 0, n = poisson(6); i < n; i++) await make('passive');
    for (let i = 0, n = poisson(0.5 + 4 * progress); i < n; i++) await make('agent');
  }

  await seedAeo(db, site, now);

  console.log(`Demo site "${site.name}" created with ${rows.length.toLocaleString()} requests and ${sessions.toLocaleString()} browser sessions over ${DAYS} days.`);
  await db.close();
}


// ---------- AEO sample data: sitemap, tracked questions with answers, alerts ----------

const RIVALS = ['runnersguide.example', 'trailhub.example', 'gearlab.example', 'forum.runtalk.example', 'bigbox-sports.example', 'shoe-reviews.example'];
const TRACKED = [
  ['best trail running shoes for beginners', ['/products/trail-runner-2', '/blog/trail-vs-road'], 0.55],
  ['how to choose running shoes', ['/blog/how-to-choose-running-shoes'], 0.7],
  ['are carbon plate shoes worth it', ['/blog/carbon-plates-explained', '/products/carbon-plate-pro'], 0.35],
  ['16 week marathon training plan', ['/blog/marathon-training-plan'], 0.2],
  ['best running socks to prevent blisters', ['/blog/best-running-socks', '/products/merino-socks'], 0.45],
  ['waterproof running jacket that is breathable', ['/products/storm-shell-jacket'], 0.15],
  ['how to avoid shin splints when running', ['/blog/injury-prevention'], 0.1],
  ['running shoe return policy free returns', ['/docs/returns'], 0.6],
];
const ENGINE_SKEW = { chatgpt: 1, perplexity: 1.25, claude: 0.85, gemini: 0.6 };

async function seedAeo(db, site, now) {
  const DOMAIN = 'https://demo-shop.example';
  // Sitemap: every content page plus a few that no AI has read, with recent edit dates.
  const unread = ['/blog/half-marathon-pacing', '/blog/strength-training-for-runners', '/products/heat-gear-cap', '/docs/size-guide', '/careers'];
  const pages = [...new Set([...PAGES.content, ...unread])].map((page) => ({
    page,
    url: DOMAIN + page,
    lastmod: page === '/' ? now - 2 * DAY : now - Math.floor(rnd() * 75) * DAY - Math.floor(rnd() * DAY),
  }));
  await db.replaceSitemap(site.id, pages, now);
  await db.saveSettings(site.id, {
    sitemap_url: DOMAIN + '/sitemap.xml', sitemap_synced: now, sitemap_count: pages.length,
    brand: 'Demo shop', country: 'US', engines: JSON.stringify(['chatgpt', 'perplexity', 'claude', 'gemini']),
  });

  // Tracked questions, asked daily for 30 days. Citation odds drift up over the month.
  const prompts = await db.addPrompts(site.id, TRACKED.map((t) => t[0]));
  const rows = [];
  for (let d = 29; d >= 0; d--) {
    for (const [i, p] of prompts.entries()) {
      const [, ownPages, odds] = TRACKED[i];
      for (const [engine, skew] of Object.entries(ENGINE_SKEW)) {
        const ts = now - d * DAY - 3 * 3600000 + Math.floor(rnd() * 3600000);
        if (rnd() < 0.015) {
          rows.push({ promptId: p.id, engine, ts, error: engine === 'gemini' ? 'HTTP 429: quota exceeded' : 'HTTP 500: upstream timeout' });
          continue;
        }
        const cited = rnd() < Math.min(0.95, odds * skew * (0.8 + 0.4 * ((29 - d) / 29)));
        const rivals = [...RIVALS].sort(() => rnd() - 0.5).slice(0, 3 + Math.floor(rnd() * 3));
        const sources = rivals.map((r) => ({ url: `https://${r}/${p.text.split(' ').slice(0, 3).join('-')}`, title: `${p.text} | ${r.split('.')[0]}`, domain: r }));
        let position = null;
        if (cited) {
          position = 1 + Math.floor(rnd() * Math.min(4, sources.length));
          sources.splice(position - 1, 0, { url: DOMAIN + pick(ownPages), title: `${p.text} | Demo shop`, domain: 'demo-shop.example' });
        }
        const mentioned = cited || rnd() < 0.08;
        const answer = `Here is a short answer to “${p.text}”.\n\n` +
          `Most guides agree on a few points: comfort and fit come first, then the terrain you run on and how far you go each week. ` +
          (mentioned ? 'Demo shop has a clear guide on this and stocks several options. ' : '') +
          `Sites like ${rivals[0]} and ${rivals[1]} compare popular models side by side.\n\nSources are listed below.`;
        rows.push({ promptId: p.id, engine, ts, cited, position, mentioned, sources, answer });
      }
    }
  }
  for (const r of rows) await db.insertPromptRun(site.id, r);

  await db.addAlerts(site.id, [
    { ts: now - 2 * 3600000, dedupe: 'demo:won', kind: 'citation-won', severity: 'good', title: 'Now cited by Perplexity: “are carbon plate shoes worth it”', detail: 'The latest answer cites your site; the one before did not.', link: `#prompts/${prompts[2].id}` },
    { ts: now - 26 * 3600000, dedupe: 'demo:errors', kind: 'ai-errors', severity: 'warning', title: '14 errors served to AI bots in 24 hours', detail: 'On 2 pages, for example /products/trail-runner-1, /blog/2023-shoe-guide.', link: '#pages/errors' },
    { ts: now - 3 * DAY, dedupe: 'demo:newbot', kind: 'new-bot', severity: 'info', title: 'New AI visitor: Claude-Agent', detail: 'Anthropic made its first 3 requests in 30 days.', link: '#journeys/claude-agent' },
    { ts: now - 6 * DAY, dedupe: 'demo:impostors', kind: 'impostors', severity: 'critical', title: 'Impostor spike: 41 fake or hidden bot requests in 24 hours', detail: 'Usually about 9 a day.', link: '#impostors' },
  ]);
}

await main();
