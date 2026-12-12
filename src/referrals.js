// Detects human visits that arrived from an AI assistant, by referrer host or utm_source.

const SOURCES = [
  { id: 'chatgpt', name: 'ChatGPT', company: 'OpenAI', hosts: ['chatgpt.com', 'chat.openai.com'] },
  { id: 'perplexity', name: 'Perplexity', company: 'Perplexity', hosts: ['perplexity.ai'] },
  { id: 'claude', name: 'Claude', company: 'Anthropic', hosts: ['claude.ai'] },
  { id: 'gemini', name: 'Gemini', company: 'Google', hosts: ['gemini.google.com', 'bard.google.com'] },
  { id: 'copilot', name: 'Copilot', company: 'Microsoft', hosts: ['copilot.microsoft.com', 'copilot.cloud.microsoft'] },
  { id: 'meta-ai', name: 'Meta AI', company: 'Meta', hosts: ['meta.ai'] },
  { id: 'grok', name: 'Grok', company: 'xAI', hosts: ['grok.com'] },
  { id: 'deepseek', name: 'DeepSeek', company: 'DeepSeek', hosts: ['chat.deepseek.com'] },
  { id: 'mistral', name: 'Le Chat', company: 'Mistral', hosts: ['chat.mistral.ai'] },
  { id: 'you', name: 'You.com', company: 'You.com', hosts: ['you.com'] },
];

export const REFERRAL_SOURCES = SOURCES;
const BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

function hostMatches(host, candidates) {
  return candidates.some((c) => host === c || host.endsWith('.' + c));
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Returns a referral source id, or '' when the visit did not come from an AI assistant. */
export function detectReferral(referrer, pageUrl) {
  const host = hostOf(referrer);
  if (host) {
    for (const s of SOURCES) if (hostMatches(host, s.hosts)) return s.id;
  }
  let utm = '';
  try {
    utm = (new URL(pageUrl, 'http://x').searchParams.get('utm_source') || '').toLowerCase();
  } catch {
    utm = '';
  }
  if (utm) {
    for (const s of SOURCES) {
      if (s.id === utm || s.hosts.some((h) => utm === h || utm.endsWith('.' + h))) return s.id;
    }
  }
  return '';
}

export function referralInfo(id) {
  return BY_ID.get(id) || { id, name: id, company: id };
}
