/*! Agent Analytics browser script. Records behaviour counts (never typed text) to tell agent browsers from people. */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.agentAnalytics) return;
  var key = script.getAttribute('data-key') || (/[?&]k=([^&]+)/.exec(script.src) || [])[1];
  if (!key) return;
  var endpoint = script.getAttribute('data-endpoint') || new URL('/api/beacon', script.src).href;

  function rid() {
    var a = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var sid, pages = 1;
  try {
    sid = sessionStorage.getItem('aa_sid');
    if (!sid) { sid = rid(); sessionStorage.setItem('aa_sid', sid); }
    pages = Number(sessionStorage.getItem('aa_pages') || 0) + 1;
    sessionStorage.setItem('aa_pages', String(pages));
  } catch (e) { sid = sid || rid(); }

  var t0 = Date.now();
  var now = function () { return Date.now(); };
  var s = {
    mm: 0, pathLen: 0, disp: 0, clicks: 0, clicksNoMove: 0, untrusted: 0,
    keys: 0, kiSum: 0, kiSq: 0, kiN: 0, pastes: 0, inputs: 0, inputsNoKey: 0,
    scrolls: 0, scrollJumps: 0, wheels: 0, touches: 0
  };
  var actions = [];
  var dirty = true;
  var last = { move: 0, key: 0, paste: 0, wheel: 0, touch: 0, x: null, y: null, burstX: null, burstY: null, burstLen: 0, scrollY: window.scrollY };

  function trusted(e) { if (e.isTrusted === false) s.untrusted++; }
  function on(type, fn, target) { (target || window).addEventListener(type, fn, { passive: true, capture: true }); }

  function endBurst() {
    if (last.burstX !== null && last.burstLen > 0 && s.mm >= 5) {
      s.pathLen += last.burstLen;
      s.disp += Math.hypot(last.x - last.burstX, last.y - last.burstY);
    }
    last.burstX = null;
    last.burstLen = 0;
  }

  on('mousemove', function (e) {
    trusted(e);
    var t = now();
    if (t - last.move > 300) { endBurst(); last.burstX = e.clientX; last.burstY = e.clientY; }
    else if (last.x !== null) last.burstLen += Math.hypot(e.clientX - last.x, e.clientY - last.y);
    last.x = e.clientX; last.y = e.clientY; last.move = t;
    s.mm++; dirty = true;
  });
  on('click', function (e) {
    trusted(e);
    s.clicks++;
    var t = now();
    if (t - last.move > 1000 && t - last.touch > 1000) s.clicksNoMove++;
    var el = e.target && e.target.closest ? e.target.closest('[data-aa]') : null;
    if (el) actions.push({ t: 'click', l: el.getAttribute('data-aa'), ts: t });
    dirty = true;
  });
  on('keydown', function (e) {
    trusted(e);
    var t = now();
    if (last.key && t - last.key < 2000) {
      var d = t - last.key;
      s.kiSum += d; s.kiSq += d * d; s.kiN++;
    }
    last.key = t; s.keys++; dirty = true;
  });
  on('paste', function () { s.pastes++; last.paste = now(); dirty = true; });
  on('input', function (e) {
    var t = now();
    s.inputs++;
    var el = e.target;
    var typed = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !/^(checkbox|radio|range|file|color|submit|button)$/i.test(el.type || '');
    if (typed && t - last.key > 1000 && t - last.paste > 1000) s.inputsNoKey++;
    dirty = true;
  });
  on('wheel', function (e) { trusted(e); s.wheels++; last.wheel = now(); });
  on('touchstart', function (e) { trusted(e); s.touches++; last.touch = now(); });
  on('scroll', function () {
    var t = now();
    var y = window.scrollY;
    var delta = Math.abs(y - last.scrollY);
    if (delta > window.innerHeight * 0.9 && t - last.wheel > 500 && t - last.touch > 500 && t - last.key > 500) s.scrollJumps++;
    last.scrollY = y; s.scrolls++; dirty = true;
  });
  on('submit', function (e) {
    var f = e.target;
    actions.push({ t: 'submit', l: (f && (f.getAttribute('data-aa') || f.id || f.getAttribute('name') || f.getAttribute('action'))) || 'form', ts: now() });
    dirty = true;
  }, document);

  function env() {
    var auto = [];
    var names = ['__playwright__binding__', '__pwInitScripts', '_phantom', 'callPhantom', '__nightmare', '_selenium', 'domAutomation', 'domAutomationController', '__webdriver_evaluate', '__selenium_unwrapped', '__fxdriver_unwrapped'];
    for (var i = 0; i < names.length; i++) if (names[i] in window) auto.push(names[i]);
    try {
      for (var k in document) if (/^\$?cdc_|^\$wdc_/.test(k)) { auto.push(k); break; }
    } catch (e) { /* ignore */ }
    var nav = navigator;
    return {
      webdriver: nav.webdriver === true,
      headless: /HeadlessChrome/.test(nav.userAgent),
      automation: auto,
      languages: nav.languages ? nav.languages.length : 0,
      plugins: nav.plugins ? nav.plugins.length : 0,
      outerZero: window.outerWidth === 0 && window.outerHeight === 0,
      cores: nav.hardwareConcurrency || 0,
      screen: screen.width + 'x' + screen.height,
      touch: 'ontouchstart' in window
    };
  }

  function flush(final) {
    if (!dirty && !actions.length && !final) return;
    endBurst();
    var body = JSON.stringify({
      k: key, sid: sid, url: location.href, ref: document.referrer, ua: navigator.userAgent,
      pages: pages, dur: now() - t0, sig: s, env: env(), actions: actions.splice(0, 50)
    });
    dirty = false;
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' }))) return;
    } catch (e) { /* fall through */ }
    try { fetch(endpoint, { method: 'POST', body: body, keepalive: true, headers: { 'content-type': 'text/plain' } }); } catch (e) { /* ignore */ }
  }

  setTimeout(function () { flush(true); }, 4000);
  setInterval(function () { flush(false); }, 15000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(true); });
  window.addEventListener('pagehide', function () { flush(true); });

  window.agentAnalytics = {
    track: function (name, props) {
      actions.push({ t: 'event', l: String(name).slice(0, 64), ts: now(), p: props && typeof props === 'object' ? props : undefined });
      dirty = true;
    },
    sessionId: sid
  };
})();
