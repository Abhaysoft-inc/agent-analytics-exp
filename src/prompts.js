// Prompt tracking: a site's list of questions, asked to each configured AI engine on a schedule.
// Every answer is stored with the sources it cited, so the dashboard can show share of voice
// (how often the site is cited), its position, and which other sites win each question.

import { ENGINES, ENGINE_BY_ID, runEngine, scoreAnswer } from './engines.js';

const DAY = 86400000;
export const RERUN_AFTER_MS = 20 * 3600000; // once a day, with slack for the cron's timing

/** Engines a site asks: its saved choice, else every engine that has a key. */
export function siteEngines(settings, cfg) {
  const configured = ENGINES.filter((e) => cfg[e.id]?.key).map((e) => e.id);
  let chosen = null;
  try {
    chosen = settings.engines ? JSON.parse(settings.engines) : null;
  } catch {
    chosen = null;
  }
  return Array.isArray(chosen) ? configured.filter((id) => chosen.includes(id)) : configured;
}

export const brandTerms = (settings) => String(settings.brand || '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * The prompt and engine pairs that are due, oldest first.
 * force: include pairs run recently too (a "Run now" for one prompt).
 */
export function duePairs(prompts, engines, lastRuns, now = Date.now(), { force = false } = {}) {
  const last = new Map(lastRuns.map((r) => [`${r.prompt_id}|${r.engine}`, r.last]));
  const pairs = [];
  for (const p of prompts) {
    for (const e of engines) {
      const t = last.get(`${p.id}|${e}`) || 0;
      if (force || now - t >= RERUN_AFTER_MS) pairs.push({ prompt: p, engine: e, last: t });
    }
  }
  return pairs.sort((a, b) => a.last - b.last);
}

/**
 * Runs due prompts for one site until the time budget runs out.
 * @returns {Promise<{ran: number, failed: number, remaining: number, results: object[]}>}
 */
export async function runSitePrompts(db, site, { cfg, runner = runEngine, budgetMs = 40_000, concurrency = 4, promptId, force = false, fetch: fetchImpl, now = Date.now } = {}) {
  const settings = await db.settings(site.id);
  const engines = siteEngines(settings, cfg);
  if (!engines.length) return { ran: 0, failed: 0, remaining: 0, results: [], error: 'No engine has an API key. Add one in Vercel and redeploy.' };
  let prompts = await db.listPrompts(site.id);
  if (promptId) prompts = prompts.filter((p) => p.id === promptId);
  const queue = duePairs(prompts, engines, await db.lastRuns(site.id), now(), { force });
  const start = now();
  const terms = brandTerms(settings);
  const results = [];
  let failed = 0;
  // Each call can take up to ~50 s; only start one when there is time for it to finish.
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length && now() - start < budgetMs) {
      const { prompt, engine } = queue.shift();
      const ts = now();
      let row;
      try {
        const out = await runner(engine, prompt.text, { cfg, country: settings.country || '', fetch: fetchImpl });
        const score = scoreAnswer(out, site.domain, terms);
        row = { promptId: prompt.id, engine, ts, ...score, sources: out.sources.slice(0, 30), answer: out.answer };
      } catch (e) {
        failed++;
        row = { promptId: prompt.id, engine, ts, cited: false, position: null, mentioned: false, sources: [], answer: '', error: e.message || String(e) };
      }
      await db.insertPromptRun(site.id, row);
      results.push(row);
    }
  });
  await Promise.all(workers);
  return { ran: results.length, failed, remaining: queue.length, results };
}

/** Latest run per prompt and engine (errors ignored when an older good run exists). */
function latestRuns(runs) {
  const latest = new Map();
  for (const r of runs) {
    const k = `${r.prompt_id}|${r.engine}`;
    const cur = latest.get(k);
    if (!cur || (cur.error && !r.error) || (!!cur.error === !!r.error && r.ts > cur.ts)) latest.set(k, r);
  }
  return latest;
}

/**
 * Share of voice for a site over a period.
 * Every successful answer counts once; "cited" means a source was on the site's domain.
 */
export function summarizePrompts(prompts, runs, domain, engineIds) {
  const ok = runs.filter((r) => !r.error);
  const own = String(domain || '').toLowerCase().replace(/^www\./, '');
  const isOwn = (d) => !!own && (d === own || d.endsWith('.' + own));
  const latest = latestRuns(runs);

  const engines = engineIds.map((id) => {
    const rs = ok.filter((r) => r.engine === id);
    const cited = rs.filter((r) => r.cited);
    const pos = cited.map((r) => r.position).filter(Boolean);
    return {
      id,
      name: ENGINE_BY_ID[id]?.name || id,
      answers: rs.length,
      cited: cited.length,
      mentioned: rs.filter((r) => r.mentioned).length,
      share: rs.length ? Math.round((cited.length / rs.length) * 1000) / 10 : null,
      avgPosition: pos.length ? Math.round((pos.reduce((a, b) => a + b, 0) / pos.length) * 10) / 10 : null,
      errors: runs.filter((r) => r.engine === id && r.error).length,
    };
  });

  const rows = prompts.map((p) => {
    const cells = {};
    for (const id of engineIds) {
      const r = latest.get(`${p.id}|${id}`);
      cells[id] = r ? { ts: r.ts, cited: !!r.cited, position: r.position, mentioned: !!r.mentioned, error: r.error || '', top: (r.sources || []).filter((s) => !isOwn(s.domain)).slice(0, 3).map((s) => s.domain) } : null;
    }
    const pr = ok.filter((r) => r.prompt_id === p.id);
    return {
      id: p.id,
      text: p.text,
      created: p.created,
      cells,
      answers: pr.length,
      cited: pr.filter((r) => r.cited).length,
      share: pr.length ? Math.round((pr.filter((r) => r.cited).length / pr.length) * 1000) / 10 : null,
    };
  });

  // Other sites cited in the same answers: the competition for these questions.
  const competitors = new Map();
  for (const r of ok) {
    const seen = new Set();
    for (const s of r.sources || []) {
      if (!s.domain || isOwn(s.domain) || seen.has(s.domain)) continue;
      seen.add(s.domain);
      const c = competitors.get(s.domain) || { domain: s.domain, answers: 0, prompts: new Set(), engines: new Set() };
      c.answers++;
      c.prompts.add(r.prompt_id);
      c.engines.add(r.engine);
      competitors.set(s.domain, c);
    }
  }

  // Daily share of voice.
  const days = new Map();
  for (const r of ok) {
    const day = Math.floor(r.ts / DAY);
    const d = days.get(day) || { day, answers: 0, cited: 0 };
    d.answers++;
    if (r.cited) d.cited++;
    days.set(day, d);
  }

  const answers = ok.length;
  const cited = ok.filter((r) => r.cited).length;
  return {
    totals: {
      prompts: prompts.length,
      answers,
      cited,
      mentioned: ok.filter((r) => r.mentioned).length,
      share: answers ? Math.round((cited / answers) * 1000) / 10 : null,
      errors: runs.length - answers,
      lastRun: runs.reduce((a, r) => Math.max(a, r.ts), 0) || null,
    },
    engines,
    prompts: rows,
    competitors: [...competitors.values()]
      .map((c) => ({ domain: c.domain, answers: c.answers, prompts: c.prompts.size, engines: [...c.engines].map((id) => ENGINE_BY_ID[id]?.name || id), share: answers ? Math.round((c.answers / answers) * 1000) / 10 : 0 }))
      .sort((a, b) => b.answers - a.answers)
      .slice(0, 30),
    trend: [...days.values()].sort((a, b) => a.day - b.day).map((d) => ({ ...d, share: Math.round((d.cited / d.answers) * 1000) / 10 })),
  };
}

/** Suggested prompts: question-like search queries and likely-question topics not yet tracked. */
export function suggestPrompts({ gscQueries = [], topics = [] }, existing) {
  const have = new Set(existing.map((p) => p.text.trim().toLowerCase()));
  const out = [];
  const add = (text, from) => {
    const t = String(text || '').trim();
    if (t.length < 8 || have.has(t.toLowerCase()) || out.some((o) => o.text.toLowerCase() === t.toLowerCase())) return;
    out.push({ text: t, from });
  };
  const QUESTION = /^(how|what|which|why|when|where|who|is|are|can|does|do|should|best|top)\b|\?$|\bvs\.?\b/i;
  for (const q of gscQueries) if (QUESTION.test(q.query) || q.query.split(/\s+/).length >= 4) add(q.query, 'Google search query');
  for (const t of topics) if (t.topic && t.topic !== 'Home page' && t.topic !== 'Untitled pages') add(t.topic, 'Likely question topic');
  return out.slice(0, 12);
}
