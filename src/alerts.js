// Alerts and the weekly summary.
//
// The daily job compares recent activity with what came before and stores an alert for sharp
// changes. Each alert has a dedupe key, so the same change is reported once. When a site has a
// webhook (Slack, Discord or anything that accepts JSON), new alerts and the weekly summary are
// posted to it.

const DAY = 86400000;
const pctChange = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 100) : null);
const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * Works out alerts for a site from aggregate numbers.
 * @param input.now
 * @param input.botsRecent       bots() for the last 24 hours
 * @param input.botsBefore       bots() for the 30 days before that
 * @param input.recent / prior   totals() for the last 24 hours and the 14 days before
 * @param input.week / prevWeek  visibility totals for the last 7 days and the 7 before
 * @param input.errorsRecent     aiErrors rows for the last 24 hours
 * @param input.promptChanges    [{prompt, engine, before, after}] for cited -> not cited and back
 */
export function evaluateAlerts(input) {
  const { now = Date.now() } = input;
  const day = dayKey(now);
  const out = [];

  const known = new Set((input.botsBefore || []).map((b) => b.bot_id));
  for (const b of input.botsRecent || []) {
    if (known.has(b.bot_id) || !b.bot_id) continue;
    out.push({
      kind: 'new-bot',
      severity: 'info',
      dedupe: `new-bot:${b.bot_id}`,
      title: `New AI visitor: ${b.bot_name || b.bot_id}`,
      detail: `${b.company || 'Unknown company'} made its first ${b.n} request${b.n === 1 ? '' : 's'} in 30 days.`,
      link: `#journeys/${encodeURIComponent(b.bot_id)}`,
    });
  }

  const r = input.recent || {};
  const p = input.prior || {};
  const impostorsNow = (r.spoofed || 0) + (r.undeclared || 0);
  const impostorsDaily = ((p.spoofed || 0) + (p.undeclared || 0)) / 14;
  if (impostorsNow >= 10 && impostorsNow >= 3 * Math.max(1, impostorsDaily)) {
    out.push({
      kind: 'impostors',
      severity: 'critical',
      dedupe: `impostors:${day}`,
      title: `Impostor spike: ${impostorsNow} fake or hidden bot requests in 24 hours`,
      detail: `Usually about ${Math.round(impostorsDaily)} a day.`,
      link: '#impostors',
    });
  }

  const w = input.week || {};
  const pw = input.prevWeek || {};
  if ((pw.fetches || 0) >= 20 && (w.fetches || 0) < pw.fetches * 0.5) {
    out.push({
      kind: 'fetch-drop',
      severity: 'warning',
      dedupe: `fetch-drop:${day}`,
      title: `Live fetches fell ${Math.abs(pctChange(w.fetches, pw.fetches))}% this week`,
      detail: `${w.fetches || 0} in the last 7 days against ${pw.fetches} the week before. Assistants are reading your pages for fewer questions.`,
      link: '#questions',
    });
  }
  if ((pw.fetches || 0) >= 10 && (w.fetches || 0) >= pw.fetches * 2) {
    out.push({
      kind: 'fetch-rise',
      severity: 'good',
      dedupe: `fetch-rise:${day}`,
      title: `Live fetches rose ${pctChange(w.fetches, pw.fetches)}% this week`,
      detail: `${w.fetches} in the last 7 days against ${pw.fetches} the week before.`,
      link: '#questions',
    });
  }
  if ((pw.clicks || 0) >= 10 && (w.clicks || 0) < pw.clicks * 0.5) {
    out.push({
      kind: 'clicks-drop',
      severity: 'warning',
      dedupe: `clicks-drop:${day}`,
      title: `Clicks from AI assistants fell ${Math.abs(pctChange(w.clicks, pw.clicks))}% this week`,
      detail: `${w.clicks || 0} in the last 7 days against ${pw.clicks} the week before.`,
      link: '#referrals',
    });
  }

  const errors = (input.errorsRecent || []).filter((e) => e.status >= 400);
  const errorCount = errors.reduce((a, e) => a + e.n, 0);
  if (errorCount >= 10) {
    const pages = new Set(errors.map((e) => e.page));
    out.push({
      kind: 'ai-errors',
      severity: 'warning',
      dedupe: `ai-errors:${day}`,
      title: `${errorCount} errors served to AI bots in 24 hours`,
      detail: `On ${pages.size} page${pages.size === 1 ? '' : 's'}, for example ${[...pages].slice(0, 3).join(', ')}.`,
      link: '#pages/errors',
    });
  }

  for (const c of input.promptChanges || []) {
    const lost = c.before && !c.after;
    out.push({
      kind: lost ? 'citation-lost' : 'citation-won',
      severity: lost ? 'warning' : 'good',
      dedupe: `citation:${c.promptId}:${c.engine}:${day}`,
      title: `${lost ? 'No longer cited' : 'Now cited'} by ${c.engineName}: “${c.prompt}”`,
      detail: lost ? 'The latest answer did not cite your site; the one before did.' : 'The latest answer cites your site; the one before did not.',
      link: `#prompts/${c.promptId}`,
    });
  }

  return out.map((a) => ({ ...a, ts: now }));
}

/** Prompts whose latest answer from an engine changed between cited and not cited. */
export function citationChanges(runs, prompts, engineNames) {
  const byPair = new Map();
  for (const r of runs) {
    if (r.error) continue;
    const k = `${r.prompt_id}|${r.engine}`;
    const list = byPair.get(k) || [];
    list.push(r);
    byPair.set(k, list);
  }
  const text = new Map(prompts.map((p) => [p.id, p.text]));
  const out = [];
  for (const [k, list] of byPair) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.ts - a.ts);
    const [after, before] = list;
    if (!!after.cited === !!before.cited) continue;
    const [promptId, engine] = k.split('|');
    if (!text.has(promptId)) continue;
    out.push({ promptId, engine, engineName: engineNames[engine] || engine, prompt: text.get(promptId), before: !!before.cited, after: !!after.cited });
  }
  return out;
}

const SEVERITY_ICON = { critical: '🔴', warning: '🟠', good: '🟢', info: '🔵' };

/** A message body that both Slack ("text") and Discord ("content") accept. */
export function webhookBody(text) {
  return { text, content: text.length > 1900 ? text.slice(0, 1897) + '…' : text };
}

export function alertsText(site, alerts, dashboardUrl) {
  const lines = [`*Agent Analytics: ${site.domain || site.name}*`];
  for (const a of alerts) lines.push(`${SEVERITY_ICON[a.severity] || '•'} ${a.title}${a.detail ? ` — ${a.detail}` : ''}`);
  if (dashboardUrl) lines.push(`Open the dashboard: ${dashboardUrl}/#alerts`);
  return lines.join('\n');
}

/** The weekly summary, as plain text with light Slack-style formatting. */
export function digestText(site, r, reportUrl) {
  const fmtN = (n) => (n ?? 0).toLocaleString('en-US');
  const change = (cur, prev) => {
    if (!prev) return cur ? ' (new)' : '';
    const c = pctChange(cur, prev);
    return c === 0 ? ' (same)' : ` (${c > 0 ? '+' : ''}${c}%)`;
  };
  const lines = [
    `*Weekly AI visibility: ${site.domain || site.name}*`,
    `Live fetches for questions: ${fmtN(r.week.fetches)}${change(r.week.fetches, r.prevWeek.fetches)}`,
    `Likely questions: ${fmtN(r.week.questions)}${change(r.week.questions, r.prevWeek.questions)}`,
    `Clicks from AI assistants: ${fmtN(r.week.clicks)}${change(r.week.clicks, r.prevWeek.clicks)}`,
  ];
  if (r.share !== null && r.share !== undefined) lines.push(`Share of voice in tracked prompts: ${r.share}% of ${fmtN(r.answers)} answers`);
  if (r.impostors) lines.push(`Impostor requests: ${fmtN(r.impostors)}`);
  if (r.topAssistant) lines.push(`Most active assistant: ${r.topAssistant}`);
  if (r.topTopics?.length) lines.push(`Top question topics: ${r.topTopics.join('; ')}`);
  if (reportUrl) lines.push(`Full report: ${reportUrl}`);
  return lines.join('\n');
}

/** Posts to a webhook. Only https URLs are accepted. */
export async function postWebhook(url, text, { fetch: fetchImpl = fetch } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('The webhook is not a valid URL.');
  }
  if (u.protocol !== 'https:') throw new Error('The webhook must start with https://');
  const res = await fetchImpl(u, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(webhookBody(text)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`The webhook returned HTTP ${res.status}`);
}

export { DAY };
