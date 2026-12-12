// Registry of known AI crawlers, fetchers and agents, seeded from the research doc
// "Tracking AI agents and crawlers on your sites" (vendor pages opened 12 Dec 2026).
//
// purpose: training | search | user-fetch | agent | other
// robots:  what the vendor says about robots.txt — yes | partial | no | unknown
// verify:  ip   -> ids of SOURCES (published IP range files)
//          rdns -> hostname suffixes for reverse-then-forward DNS
//          wba  -> Web Bot Auth Signature-Agent origins
// control: a robots.txt token only; never appears in a User-Agent.

export const SOURCES = [
  { id: 'openai-gptbot', company: 'OpenAI', url: 'https://openai.com/gptbot.json' },
  { id: 'openai-searchbot', company: 'OpenAI', url: 'https://openai.com/searchbot.json' },
  { id: 'openai-chatgpt-user', company: 'OpenAI', url: 'https://openai.com/chatgpt-user.json' },
  { id: 'openai-adsbot', company: 'OpenAI', url: 'https://openai.com/adsbot.json' },
  { id: 'anthropic', company: 'Anthropic', url: 'https://claude.com/crawling/bots.json' },
  { id: 'google-googlebot', company: 'Google', url: 'https://developers.google.com/static/search/apis/ipranges/googlebot.json' },
  { id: 'google-special', company: 'Google', url: 'https://developers.google.com/static/search/apis/ipranges/special-crawlers.json' },
  { id: 'google-user-fetchers', company: 'Google', url: 'https://developers.google.com/static/search/apis/ipranges/user-triggered-fetchers.json' },
  { id: 'google-user-fetchers-google', company: 'Google', url: 'https://developers.google.com/static/search/apis/ipranges/user-triggered-fetchers-google.json' },
  { id: 'google-common', company: 'Google', url: 'https://developers.google.com/static/crawling/ipranges/common-crawlers.json' },
  { id: 'google-agents', company: 'Google', url: 'https://developers.google.com/static/crawling/ipranges/user-triggered-agents.json' },
  { id: 'perplexity-bot', company: 'Perplexity', url: 'https://www.perplexity.ai/perplexitybot.json' },
  { id: 'perplexity-user', company: 'Perplexity', url: 'https://www.perplexity.ai/perplexity-user.json' },
  { id: 'bing', company: 'Microsoft', url: 'https://www.bing.com/toolbox/bingbot.json' },
  { id: 'apple', company: 'Apple', url: 'https://search.developer.apple.com/applebot.json' },
  { id: 'commoncrawl', company: 'Common Crawl', url: 'https://index.commoncrawl.org/ccbot.json' },
];

const GOOGLE_RDNS = ['googlebot.com', 'google.com', 'googleusercontent.com'];

// Order matters: the first pattern that matches a User-Agent wins, so specific tokens come first.
export const BOTS = [
  // OpenAI
  { id: 'gptbot', name: 'GPTBot', company: 'OpenAI', purpose: 'training', ua: /GPTBot/i, robotsToken: 'GPTBot', robots: 'yes', verify: { ip: ['openai-gptbot'] } },
  { id: 'oai-searchbot', name: 'OAI-SearchBot', company: 'OpenAI', purpose: 'search', ua: /OAI-SearchBot/i, robotsToken: 'OAI-SearchBot', robots: 'yes', verify: { ip: ['openai-searchbot'] } },
  { id: 'chatgpt-user', name: 'ChatGPT-User', company: 'OpenAI', purpose: 'user-fetch', ua: /ChatGPT-User/i, robotsToken: 'ChatGPT-User', robots: 'partial', verify: { ip: ['openai-chatgpt-user'] } },
  { id: 'oai-adsbot', name: 'OAI-AdsBot', company: 'OpenAI', purpose: 'other', ua: /OAI-AdsBot/i, robotsToken: 'OAI-AdsBot', robots: 'unknown', verify: { ip: ['openai-adsbot'] } },

  // Anthropic
  { id: 'claude-searchbot', name: 'Claude-SearchBot', company: 'Anthropic', purpose: 'search', ua: /Claude-SearchBot/i, robotsToken: 'Claude-SearchBot', robots: 'yes', verify: { ip: ['anthropic'] } },
  { id: 'claude-user', name: 'Claude-User', company: 'Anthropic', purpose: 'user-fetch', ua: /Claude-User/i, robotsToken: 'Claude-User', robots: 'yes', verify: { ip: ['anthropic'] } },
  // Hosted browser: the token is appended to a normal Chrome UA. Its IPs are published in the
  // SAIL draft format at claude.com/.well-known/sail, which this app does not parse yet.
  { id: 'claude-agent', name: 'Claude-Agent', company: 'Anthropic', purpose: 'agent', ua: /Claude-Agent/i, robotsToken: null, robots: 'unknown', verify: {} },
  { id: 'claudebot', name: 'ClaudeBot', company: 'Anthropic', purpose: 'training', ua: /ClaudeBot/i, robotsToken: 'ClaudeBot', robots: 'yes', verify: { ip: ['anthropic'] } },

  // Google
  { id: 'google-agent', name: 'Google-Agent', company: 'Google', purpose: 'agent', ua: /Google-Agent/i, robotsToken: null, robots: 'no', verify: { ip: ['google-agents'], wba: ['https://agent.bot.goog'] } },
  { id: 'google-geminiNotebook', name: 'Google-GeminiNotebook', company: 'Google', purpose: 'user-fetch', ua: /Google-GeminiNotebook|Google-NotebookLM/i, robotsToken: null, robots: 'no', verify: { ip: ['google-user-fetchers', 'google-user-fetchers-google'], rdns: GOOGLE_RDNS } },
  { id: 'google-cloudvertexbot', name: 'Google-CloudVertexBot', company: 'Google', purpose: 'other', ua: /Google-CloudVertexBot/i, robotsToken: 'Google-CloudVertexBot', robots: 'yes', verify: { ip: ['google-common', 'google-special'], rdns: GOOGLE_RDNS } },
  { id: 'googleother', name: 'GoogleOther', company: 'Google', purpose: 'other', ua: /GoogleOther/i, robotsToken: 'GoogleOther', robots: 'yes', verify: { ip: ['google-common', 'google-googlebot'], rdns: GOOGLE_RDNS } },
  { id: 'googlebot', name: 'Googlebot', company: 'Google', purpose: 'search', ua: /Googlebot/i, robotsToken: 'Googlebot', robots: 'yes', verify: { ip: ['google-googlebot', 'google-common'], rdns: GOOGLE_RDNS } },
  { id: 'google-extended', name: 'Google-Extended', company: 'Google', purpose: 'training', ua: null, control: true, robotsToken: 'Google-Extended', robots: 'yes', verify: {} },

  // Perplexity
  { id: 'perplexity-user', name: 'Perplexity-User', company: 'Perplexity', purpose: 'user-fetch', ua: /Perplexity-User/i, robotsToken: 'Perplexity-User', robots: 'no', verify: { ip: ['perplexity-user'] } },
  { id: 'perplexitybot', name: 'PerplexityBot', company: 'Perplexity', purpose: 'search', ua: /PerplexityBot/i, robotsToken: 'PerplexityBot', robots: 'yes', verify: { ip: ['perplexity-bot'] } },

  // Microsoft (bingbot also feeds Copilot grounding and training)
  { id: 'bingbot', name: 'bingbot', company: 'Microsoft', purpose: 'search', ua: /bingbot/i, robotsToken: 'bingbot', robots: 'yes', verify: { ip: ['bing'], rdns: ['search.msn.com'] } },

  // Meta (no verification method published)
  { id: 'meta-externalfetcher', name: 'meta-externalfetcher', company: 'Meta', purpose: 'user-fetch', ua: /meta-externalfetcher/i, robotsToken: 'meta-externalfetcher', robots: 'partial', verify: {} },
  { id: 'meta-webindexer', name: 'meta-webindexer', company: 'Meta', purpose: 'search', ua: /meta-webindexer/i, robotsToken: 'meta-webindexer', robots: 'yes', verify: {} },
  { id: 'meta-externalagent', name: 'meta-externalagent', company: 'Meta', purpose: 'training', ua: /meta-externalagent/i, robotsToken: 'meta-externalagent', robots: 'yes', verify: {} },

  // Apple
  { id: 'applebot-extended', name: 'Applebot-Extended', company: 'Apple', purpose: 'training', ua: null, control: true, robotsToken: 'Applebot-Extended', robots: 'yes', verify: {} },
  { id: 'applebot', name: 'Applebot', company: 'Apple', purpose: 'search', ua: /Applebot/i, robotsToken: 'Applebot', robots: 'yes', verify: { ip: ['apple'], rdns: ['applebot.apple.com'] } },

  // Amazon
  { id: 'amzn-searchbot', name: 'Amzn-SearchBot', company: 'Amazon', purpose: 'search', ua: /Amzn-SearchBot/i, robotsToken: 'Amzn-SearchBot', robots: 'yes', verify: {} },
  { id: 'amzn-user', name: 'Amzn-User', company: 'Amazon', purpose: 'user-fetch', ua: /Amzn-User/i, robotsToken: 'Amzn-User', robots: 'partial', verify: {} },
  { id: 'amazonbot', name: 'Amazonbot', company: 'Amazon', purpose: 'training', ua: /Amazonbot/i, robotsToken: 'Amazonbot', robots: 'yes', verify: { rdns: ['crawl.amazonbot.amazon'] } },

  // Common Crawl
  { id: 'ccbot', name: 'CCBot', company: 'Common Crawl', purpose: 'training', ua: /CCBot/i, robotsToken: 'CCBot', robots: 'yes', verify: { ip: ['commoncrawl'], rdns: ['crawl.commoncrawl.org'] } },

  // Mistral
  { id: 'mistralai-user', name: 'MistralAI-User', company: 'Mistral', purpose: 'user-fetch', ua: /MistralAI-User/i, robotsToken: 'MistralAI-User', robots: 'unknown', verify: {} },
  { id: 'mistralai-index', name: 'MistralAI-Index', company: 'Mistral', purpose: 'search', ua: /MistralAI-Index/i, robotsToken: 'MistralAI-Index', robots: 'unknown', verify: {} },
  { id: 'mistralai-training', name: 'MistralAI-Training', company: 'Mistral', purpose: 'training', ua: /MistralAI-Training/i, robotsToken: 'MistralAI-Training', robots: 'yes', verify: {} },

  // No published verification
  { id: 'bytespider', name: 'Bytespider', company: 'ByteDance', purpose: 'training', ua: /Bytespider/i, robotsToken: 'Bytespider', robots: 'no', verify: {} },
  { id: 'deepseekbot', name: 'DeepSeekBot', company: 'DeepSeek', purpose: 'training', ua: /DeepSeekBot/i, robotsToken: 'DeepSeekBot', robots: 'unknown', verify: {} },
  { id: 'grok', name: 'GrokBot', company: 'xAI', purpose: 'user-fetch', ua: /GrokBot|xAI-Grok|Grok-DeepSearch/i, robotsToken: 'GrokBot', robots: 'no', verify: {} },

  // Others listed by ai.robots.txt
  { id: 'cohere', name: 'cohere-ai', company: 'Cohere', purpose: 'training', ua: /cohere-ai|cohere-training-data-crawler/i, robotsToken: 'cohere-ai', robots: 'unknown', verify: {} },
  { id: 'duckassistbot', name: 'DuckAssistBot', company: 'DuckDuckGo', purpose: 'user-fetch', ua: /DuckAssistBot/i, robotsToken: 'DuckAssistBot', robots: 'yes', verify: {} },
  { id: 'youbot', name: 'YouBot', company: 'You.com', purpose: 'search', ua: /YouBot/i, robotsToken: 'YouBot', robots: 'unknown', verify: {} },
  { id: 'diffbot', name: 'Diffbot', company: 'Diffbot', purpose: 'training', ua: /Diffbot/i, robotsToken: 'Diffbot', robots: 'unknown', verify: {} },
];

// Agents that announce themselves only through a Web Bot Auth signature (no UA token).
export const SIGNATURE_AGENTS = {
  'https://chatgpt.com': { company: 'OpenAI', name: 'ChatGPT agent' },
  'https://agent.bot.goog': { company: 'Google', name: 'Google-Agent' },
};

export const PURPOSES = ['training', 'search', 'user-fetch', 'agent', 'other'];

export const BOTS_BY_ID = new Map(BOTS.map((b) => [b.id, b]));

/** Finds the registry entry whose UA pattern matches, or null. */
export function matchBot(ua) {
  if (!ua) return null;
  for (const bot of BOTS) {
    if (bot.ua && bot.ua.test(ua)) return bot;
  }
  return null;
}

// Automated clients that are not AI products: SEO tools, monitors, HTTP libraries.
const GENERIC_BOT = /bot\b|bot\/|crawl|spider|slurp|scrape|fetcher|curl\/|wget|python-requests|python-urllib|httpx|aiohttp|go-http-client|okhttp|axios|node-fetch|undici|java\/|libwww|headlesschrome|phantomjs|lighthouse|monitor|uptime|pingdom|semrush|ahrefs|mj12|dotbot/i;

export function isGenericBot(ua) {
  if (!ua) return true; // real browsers always send a UA
  return GENERIC_BOT.test(ua);
}

/** Serialisable view of the registry for the dashboard. */
export function registryView() {
  return BOTS.map((b) => ({
    id: b.id,
    name: b.name,
    company: b.company,
    purpose: b.purpose,
    robotsToken: b.robotsToken,
    robots: b.robots,
    control: !!b.control,
    verify: {
      ip: b.verify.ip || [],
      rdns: b.verify.rdns || [],
      wba: b.verify.wba || [],
    },
  }));
}
