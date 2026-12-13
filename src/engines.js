// Prompt tracking engines: ask an AI assistant a question with web search on, and return its
// answer and the sources it cited. Each engine needs its provider's API key in the environment.
//
//   chatgpt     OPENAI_API_KEY      OpenAI Responses API with the web_search tool
//   perplexity  PERPLEXITY_API_KEY  Perplexity Sonar (search is built in)
//   claude      ANTHROPIC_API_KEY   Claude Messages API with the server-side web search tool
//   gemini      GEMINI_API_KEY      Gemini generateContent with Google Search grounding
//
// These calls are billed by each provider. Models can be changed with OPENAI_MODEL,
// PERPLEXITY_MODEL, ANTHROPIC_MODEL and GEMINI_MODEL.

import Anthropic from '@anthropic-ai/sdk';

const TIMEOUT_MS = 45_000;

export const ENGINES = [
  { id: 'chatgpt', name: 'ChatGPT', provider: 'OpenAI', env: 'OPENAI_API_KEY', modelEnv: 'OPENAI_MODEL', model: 'gpt-5-mini' },
  { id: 'perplexity', name: 'Perplexity', provider: 'Perplexity', env: 'PERPLEXITY_API_KEY', modelEnv: 'PERPLEXITY_MODEL', model: 'sonar' },
  { id: 'claude', name: 'Claude', provider: 'Anthropic', env: 'ANTHROPIC_API_KEY', modelEnv: 'ANTHROPIC_MODEL', model: 'claude-opus-5-5' },
  { id: 'gemini', name: 'Gemini', provider: 'Google', env: 'GEMINI_API_KEY', modelEnv: 'GEMINI_MODEL', model: 'gemini-2.5-flash' },
];
export const ENGINE_BY_ID = Object.fromEntries(ENGINES.map((e) => [e.id, e]));

/** Engine settings from the environment: which engines have a key, and the model each one uses. */
export function engineConfig(env = process.env) {
  return Object.fromEntries(ENGINES.map((e) => [e.id, { key: env[e.env] || '', model: env[e.modelEnv] || e.model }]));
}

export function engineStatus(cfg) {
  return ENGINES.map((e) => ({ id: e.id, name: e.name, provider: e.provider, env: e.env, model: cfg[e.id]?.model || e.model, configured: !!cfg[e.id]?.key }));
}

/** "https://www.Example.com/a" -> "example.com" */
export function domainOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function addSource(list, url, title) {
  if (!url) return;
  const domain = domainOf(url);
  if (!domain || list.some((s) => s.url === url)) return;
  list.push({ url, title: String(title || '').slice(0, 200), domain });
}

async function postJson(fetchImpl, url, headers, body) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.error || json?.message || text.slice(0, 200);
    throw new Error(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  if (!json) throw new Error('The provider returned something that is not JSON.');
  return json;
}

// ---------- OpenAI (ChatGPT) ----------

export function parseOpenAI(json) {
  const sources = [];
  let answer = '';
  for (const item of json.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type !== 'output_text') continue;
      answer += c.text || '';
      for (const a of c.annotations || []) if (a.type === 'url_citation') addSource(sources, a.url, a.title);
    }
  }
  return { answer: answer || json.output_text || '', sources };
}

async function chatgpt(prompt, { key, model, country }, fetchImpl) {
  const tool = { type: 'web_search' };
  if (country) tool.user_location = { type: 'approximate', country };
  const json = await postJson(fetchImpl, 'https://api.openai.com/v1/responses', { authorization: `Bearer ${key}` }, {
    model,
    input: prompt,
    tools: [tool],
  });
  return parseOpenAI(json);
}

// ---------- Perplexity ----------

export function parsePerplexity(json) {
  const sources = [];
  const answer = json.choices?.[0]?.message?.content || '';
  const results = json.search_results || [];
  for (const url of json.citations || []) {
    const r = results.find((x) => x.url === url);
    addSource(sources, url, r?.title);
  }
  for (const r of results) addSource(sources, r.url, r.title);
  return { answer, sources };
}

async function perplexity(prompt, { key, model }, fetchImpl) {
  const json = await postJson(fetchImpl, 'https://api.perplexity.ai/chat/completions', { authorization: `Bearer ${key}` }, {
    model,
    messages: [{ role: 'user', content: prompt }],
  });
  return parsePerplexity(json);
}

// ---------- Anthropic (Claude) ----------

/** Cited sources first (in the order the answer cites them), then other search results. */
export function parseClaude(content) {
  const sources = [];
  const searched = [];
  let answer = '';
  for (const block of content || []) {
    if (block.type === 'text') {
      answer += block.text || '';
      for (const c of block.citations || []) if (c.type === 'web_search_result_location') addSource(sources, c.url, c.title);
    } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      // An error result is an object, not a list, and is skipped here.
      for (const r of block.content) if (r.type === 'web_search_result') searched.push(r);
    }
  }
  for (const r of searched) addSource(sources, r.url, r.title);
  return { answer, sources };
}

async function claude(prompt, { key, model, country }, fetchImpl) {
  const client = new Anthropic({ apiKey: key, fetch: fetchImpl, timeout: TIMEOUT_MS, maxRetries: 1 });
  const tool = { type: 'web_search_20260318', name: 'web_search', max_uses: 5 };
  if (country) tool.user_location = { type: 'approximate', country };
  const messages = [{ role: 'user', content: prompt }];
  const content = [];
  let container;
  // The server-side search loop can pause; send the paused turn back unchanged to resume it.
  for (let i = 0; i < 4; i++) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      tools: [tool],
      messages,
      ...(container ? { container } : {}),
    });
    if (response.container?.id) container = response.container.id;
    content.push(...response.content);
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to answer this question.');
    if (response.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: response.content });
  }
  return parseClaude(content);
}

// ---------- Google (Gemini) ----------

export function parseGemini(json) {
  const sources = [];
  const cand = json.candidates?.[0];
  const answer = (cand?.content?.parts || []).map((p) => p.text || '').join('');
  for (const chunk of cand?.groundingMetadata?.groundingChunks || []) {
    const web = chunk.web;
    if (!web) continue;
    // Gemini links through a redirect; its title is the source's domain.
    const title = String(web.title || '');
    const looksLikeDomain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(title);
    const url = looksLikeDomain ? `https://${title.toLowerCase()}/` : web.uri;
    if (!url || sources.some((s) => s.domain === domainOf(url))) continue;
    addSource(sources, url, title);
  }
  return { answer, sources };
}

async function gemini(prompt, { key, model }, fetchImpl) {
  const json = await postJson(
    fetchImpl,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': key },
    { contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ google_search: {} }] },
  );
  return parseGemini(json);
}

const RUNNERS = { chatgpt, perplexity, claude, gemini };

/**
 * Asks one engine one question.
 * @returns {Promise<{answer: string, sources: {url, title, domain}[]}>}
 */
export async function runEngine(engineId, prompt, { cfg, country = '', fetch: fetchImpl = fetch } = {}) {
  const run = RUNNERS[engineId];
  if (!run) throw new Error(`Unknown engine ${engineId}`);
  const c = cfg?.[engineId];
  if (!c?.key) throw new Error(`${ENGINE_BY_ID[engineId].env} is not set`);
  return run(prompt, { key: c.key, model: c.model, country }, fetchImpl);
}

/**
 * Scores an answer for one site.
 *   cited:     a source is on the site's domain
 *   position:  1-based rank of the site among the distinct cited domains
 *   mentioned: the answer text names the site (domain or one of the brand terms)
 */
export function scoreAnswer({ answer, sources }, domain, brandTerms = []) {
  const own = String(domain || '').toLowerCase().replace(/^www\./, '');
  const isOwn = (d) => !!own && (d === own || d.endsWith('.' + own));
  const domains = [];
  for (const s of sources) if (!domains.includes(s.domain)) domains.push(s.domain);
  const idx = domains.findIndex(isOwn);
  const text = String(answer || '').toLowerCase();
  const terms = [own, own.split('.')[0], ...brandTerms].map((t) => String(t || '').trim().toLowerCase()).filter((t) => t.length >= 3);
  return {
    cited: idx >= 0,
    position: idx >= 0 ? idx + 1 : null,
    mentioned: terms.some((t) => text.includes(t)),
  };
}
