// Scores a browser session as human or AI agent from the signals public/agent.js collects.
// Grounded in the research: agent browsers often click without moving the mouse (Akamai saw 63.2% of
// agent requests with zero mouse events), fill fields without keystrokes, jump-scroll, and type with
// machine-even timing; FP-Agent found behaviour separates them far better than fingerprints.

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * @param {object} s  signals from the beacon
 * @returns {{score:number, label:'agent'|'suspicious'|'human'|'passive', reasons:string[]}}
 */
export function scoreSession(s = {}) {
  const env = s.env || {};
  const sig = s.sig || {};
  const reasons = [];
  const weights = [];
  const flag = (w, reason) => {
    weights.push(w);
    reasons.push(reason);
  };

  const mm = num(sig.mm);
  const clicks = num(sig.clicks);
  const keys = num(sig.keys);
  const touches = num(sig.touches);
  const wheels = num(sig.wheels);
  const scrolls = num(sig.scrolls);
  const interactions = mm + clicks + keys + touches + wheels + scrolls + num(sig.inputs);

  // Hard automation tells
  if (env.webdriver) flag(0.7, 'navigator.webdriver is set');
  if (env.automation?.length) flag(0.7, 'automation globals: ' + env.automation.slice(0, 3).join(', '));
  if (env.headless) flag(0.6, 'headless browser user agent');
  if (num(sig.untrusted) > 0) flag(0.5, `${num(sig.untrusted)} synthetic (untrusted) input events`);

  // Behaviour
  if (clicks > 0 && mm === 0 && touches === 0) flag(clicks >= 3 ? 0.6 : 0.45, `${clicks} clicks with no mouse movement`);
  else if (num(sig.clicksNoMove) >= 2 && num(sig.clicksNoMove) >= clicks * 0.6) flag(0.3, `${num(sig.clicksNoMove)} of ${clicks} clicks had no mouse movement before them`);
  if (num(sig.inputsNoKey) > 0 && num(sig.pastes) === 0) flag(0.3, `${num(sig.inputsNoKey)} fields filled without keystrokes`);
  if (num(sig.pastes) > 0 && keys === 0) flag(0.15, 'text pasted with no typing');
  if (keys >= 8 && num(sig.kiN) >= 6) {
    const mean = num(sig.kiSum) / num(sig.kiN);
    const sd = Math.sqrt(Math.max(0, num(sig.kiSq) / num(sig.kiN) - mean * mean));
    if (sd < 8) flag(0.35, `keystroke timing too even (sd ${sd.toFixed(1)} ms)`);
  }
  if (num(sig.scrollJumps) >= 2 && wheels === 0 && touches === 0) flag(0.25, `${num(sig.scrollJumps)} page-sized scroll jumps with no wheel or touch`);
  if (mm >= 10 && num(sig.pathLen) > 0 && num(sig.disp) / num(sig.pathLen) > 0.98) flag(0.2, 'mouse moves in perfectly straight lines');

  // Environment oddities (weak alone)
  if (env.outerZero) flag(0.3, 'window has zero outer size');
  if (env.languages === 0) flag(0.15, 'no navigator.languages');

  let score = 1 - weights.reduce((acc, w) => acc * (1 - w), 1);

  const hard = env.webdriver || env.automation?.length || num(sig.untrusted) > 0;
  const humanLike = mm >= 30 && (wheels > 0 || touches > 0) && !(num(sig.disp) / Math.max(1, num(sig.pathLen)) > 0.98);
  if (humanLike && !hard) score *= 0.5;

  score = Math.round(score * 100) / 100;
  let label;
  if (score >= 0.7) label = 'agent';
  else if (score >= 0.4) label = 'suspicious';
  else if (interactions === 0) label = 'passive';
  else label = 'human';
  return { score, label, reasons };
}
