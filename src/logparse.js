// Parses nginx/Apache "combined" access log lines into collector events,
// so sites on any host can be analysed from their logs.

const LINE = /^(\S+) \S+ \S+ \[([^\]]+)\] "([A-Z]+) (\S+)(?: [^"]*)?" (\d{3}) \S+(?: "([^"]*)" "([^"]*)")?/;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** "10/Oct/2026:13:55:36 -0700" -> epoch ms */
export function parseLogTime(s) {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?: ([+-])(\d{2})(\d{2}))?/.exec(s);
  if (!m || MONTHS[m[2]] === undefined) return NaN;
  let t = Date.UTC(+m[3], MONTHS[m[2]], +m[1], +m[4], +m[5], +m[6]);
  if (m[7]) t -= (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60000;
  return t;
}

/**
 * @param {string} line
 * @param {string} host  site host, used to build the full URL
 * @returns {object|null} an event for classify(), or null if the line does not parse
 */
export function parseCombinedLine(line, host = 'localhost') {
  const m = LINE.exec(line.trim());
  if (!m) return null;
  const [, ip, time, method, target, status, referrer, ua] = m;
  const ts = parseLogTime(time);
  if (!Number.isFinite(ts)) return null;
  const path = target.startsWith('http') ? target : target.startsWith('/') ? target : '/' + target;
  let url;
  try {
    url = new URL(path, `https://${host}`).href;
  } catch {
    return null;
  }
  const headers = { 'user-agent': ua || '' };
  if (referrer && referrer !== '-') headers.referer = referrer;
  return { ts, ip, method, url, status: Number(status), headers };
}

export function parseLog(text, host) {
  const events = [];
  let skipped = 0;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const ev = parseCombinedLine(line, host);
    if (ev) events.push(ev);
    else skipped++;
  }
  return { events, skipped };
}
