/* ═══════════════════════════════════════════════════════════════════════
   MindShift Books — theme.js  (dark / light / system)
   Load as the FIRST script in <head>, as a plain blocking script, so the right theme is on <html>
   before the first paint (no white flash). Everything else is in /theme.css.

   The saved choice is 'system' | 'light' | 'dark' (default 'system' = follow the phone).
   Pages never need their own dark-mode code: they use the shared colour variables, and this file just
   flips   <html data-theme="dark|light">   and tells the browser (color-scheme + theme-color bar).

   API (for the Settings page and the sidebar):
     MSBTheme.get()        -> 'system' | 'light' | 'dark'   (what the person chose)
     MSBTheme.resolved()   -> 'light' | 'dark'              (what is actually showing)
     MSBTheme.set(choice)  -> saves, applies, and fires a 'msb-theme' event on window
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var KEY = 'msb_theme';
  var BAR = { light: '#ffffff', dark: '#0f1217' };
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function read() {
    try { var v = localStorage.getItem(KEY); return (v === 'light' || v === 'dark') ? v : 'system'; }
    catch (e) { return 'system'; }
  }
  function resolve(choice) {
    if (choice === 'light' || choice === 'dark') return choice;
    return (mq && mq.matches) ? 'dark' : 'light';
  }
  function apply() {
    var t = resolve(read());
    var root = document.documentElement;
    root.setAttribute('data-theme', t);
    root.style.colorScheme = t;                       // native inputs, scrollbars, overscroll
    var m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
    m.setAttribute('content', BAR[t]);                // phone's top bar colour
    return t;
  }

  apply();

  // follow the phone while the choice is 'system'
  if (mq) {
    var onSys = function () { if (read() === 'system') { apply(); fire(); } };
    if (mq.addEventListener) mq.addEventListener('change', onSys); else if (mq.addListener) mq.addListener(onSys);
  }
  // another open tab changed it
  window.addEventListener('storage', function (e) { if (e.key === KEY) { apply(); fire(); } });

  function fire() {
    try { window.dispatchEvent(new CustomEvent('msb-theme', { detail: { choice: read(), resolved: resolve(read()) } })); } catch (e) {}
  }

  window.MSBTheme = {
    get: read,
    resolved: function () { return resolve(read()); },
    set: function (choice) {
      if (choice !== 'light' && choice !== 'dark') choice = 'system';
      try { if (choice === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, choice); } catch (e) {}
      var root = document.documentElement;
      root.classList.add('msb-theme-anim');                 // cross-fade only for a deliberate switch
      apply(); fire();
      setTimeout(function () { root.classList.remove('msb-theme-anim'); }, 420);
    }
  };
})();

/* ═══════════════════════════════════════════════════════════════════════
   AVATAR FALLBACK (same file so every page gets it, nothing to wire up per page)
   A missing or broken profile picture used to show the browser's broken-image icon + alt text.
   Now it shows the person's initials on a colour picked from their name — the same person is always the
   same colour everywhere in the app.

   What counts as an avatar:  <img data-author-photo>, or a small round picture (≤ 200px, circular).
   Initials come from  data-name → alt → the name text next to the picture → otherwise a neutral person icon.
   If the real picture loads later (e.g. a live profile update), the initials step aside automatically.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var PALETTE = [
    ['#4f46e5', '#06b6d4'], ['#7c3aed', '#ec4899'], ['#f97316', '#f43f5e'], ['#059669', '#22d3ee'], ['#2563eb', '#7c3aed'],
    ['#db2777', '#f59e0b'], ['#0891b2', '#4f46e5'], ['#65a30d', '#10b981'], ['#e11d48', '#7c3aed'], ['#d97706', '#ef4444']
  ];
  // Pictures a sign-in provider makes up for people who never set one (Google's coloured letter circle, ui-avatars).
  // They load fine, so the app thinks they are real photos. Treat them as "no picture" → blank silhouette.
  var AUTOGEN = /googleusercontent\.com\/a\/default-user|ui-avatars\.com\/api/i;
  var GENERIC = /^(author|user|logo|image|photo|avatar|profile|profile photo|profile picture|mindshift books user)$/i;
  var ICON = '<svg viewBox="0 0 24 24" width="55%" height="55%" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M4.8 20c.9-3.6 3.8-5.4 7.2-5.4s6.3 1.8 7.2 5.4"/></svg>';

  function hash(str) { var h = 5381; for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return Math.abs(h); }
  function initialsOf(name) {
    var words = String(name || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '';
    var a = Array.from(words[0])[0] || '';
    var b = words.length > 1 ? (Array.from(words[words.length - 1])[0] || '') : '';
    return (a + b).toUpperCase();
  }
  function nameFor(img) {
    var n = img.getAttribute('data-name') || (img.parentElement && img.parentElement.getAttribute('data-name')) || img.getAttribute('alt') || img.getAttribute('title') || '';
    n = String(n).trim();
    if (n && !GENERIC.test(n)) return n;
    // the name written next to the picture, if any. Only inside a row that holds just this one picture,
    // so a list of many people can never lend its names to the wrong face.
    var row = img.parentElement, tries = 0;
    while (row && tries < 2) {
      if (row.querySelectorAll('img').length === 1) {
        var el = row.querySelector('[class*="name"],[class*="author"] b,[class*="author"] strong');
        if (el && !el.contains(img)) { var t = (el.textContent || '').trim(); if (t.length > 0 && t.length <= 60 && !GENERIC.test(t)) return t; }
      }
      row = row.parentElement; tries++;
    }
    return '';
  }
  function isAvatar(img) {
    if (img.hasAttribute('data-author-photo')) return true;
    var r = img.getBoundingClientRect(), w = r.width || img.width || 0, h = r.height || img.height || 0;
    if (!w || !h || Math.max(w, h) > 200 || Math.min(w, h) < 14) return false;
    var round = function (el) {
      var cs = getComputedStyle(el), br = parseFloat(cs.borderTopLeftRadius) || 0;
      return /%/.test(cs.borderTopLeftRadius) ? br >= 40 : br >= Math.min(w, h) * 0.4;
    };
    return round(img) || (img.parentElement && round(img.parentElement) && getComputedStyle(img.parentElement).overflow !== 'visible');
  }
  var styled = false;
  function addStyle() {
    if (styled) return; styled = true;
    var st = document.createElement('style');
    st.textContent = '.msb-avatar-fb{display:inline-flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;box-sizing:border-box;' +
      'color:#fff;font-weight:800;letter-spacing:.02em;line-height:1;text-transform:uppercase;user-select:none;-webkit-user-select:none;' +
      'font-family:inherit;box-shadow:inset 0 0 0 1px rgba(255,255,255,.16)}' +
      '.msb-avatar-fb.neutral{background:linear-gradient(135deg,#94a3b8,#64748b)!important}';
    document.head.appendChild(st);
  }
  function showFallback(img, force) {
    if (!img || img.dataset.msbFb === '1' || !img.parentNode) return;
    if (!force && !isAvatar(img)) return;
    addStyle();
    var r = img.getBoundingClientRect(), cs = getComputedStyle(img);
    var size = Math.round(r.width || parseFloat(cs.width) || img.width || 36), hgt = Math.round(r.height || parseFloat(cs.height) || img.height || size);
    var name = nameFor(img);
    var span = document.createElement('span');
    span.className = (img.className ? img.className + ' ' : '') + 'msb-avatar-fb msb-ph';
    span.setAttribute('role', 'img'); span.setAttribute('aria-label', name || 'Profile picture');
    span.style.cssText = 'width:' + size + 'px;height:' + hgt + 'px;border-radius:' + (cs.borderTopLeftRadius && cs.borderTopLeftRadius !== '0px' ? cs.borderTopLeftRadius : '50%') + ';';
    img.dataset.msbFb = '1'; img.style.display = 'none';
    img.parentNode.insertBefore(span, img.nextSibling);
    img._msbFb = span;
  }
  function restore(img) {          // the real picture arrived later → drop the placeholder
    if (!img._msbFb) return;
    try { img._msbFb.remove(); } catch (e) {}
    img._msbFb = null; img.dataset.msbFb = ''; img.style.display = '';
  }
  document.addEventListener('error', function (e) { var t = e.target; if (t && t.tagName === 'IMG') showFallback(t); }, true);
  document.addEventListener('load', function (e) { var t = e.target; if (t && t.tagName === 'IMG' && t.dataset && t.dataset.msbFb === '1' && t.naturalWidth > 0 && !AUTOGEN.test(t.currentSrc || t.src || '')) restore(t); }, true);

  // pictures that had already failed before this script ran, and "no picture" cases that quietly use the site logo
  var LOGO = /(^|\/)logo\.jpg(\?|$)/i;
  function check(img) {
    if (!img || img.tagName !== 'IMG') return;
    if (AUTOGEN.test(img.getAttribute('src') || '')) { showFallback(img, true); return; }
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) { showFallback(img); return; }
    if (img.hasAttribute('data-author-photo') && LOGO.test(img.getAttribute('src') || '')) {
      var alt = (img.getAttribute('alt') || '').trim();
      if (alt && !GENERIC.test(alt) && !/^mindshift\s*books?$/i.test(alt)) showFallback(img);   // a real person with no picture, not the official account
    }
  }
  function scan(root) { var list = (root.querySelectorAll ? root.querySelectorAll('img') : []); for (var i = 0; i < list.length; i++) check(list[i]); }
  function start() {
    scan(document);
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          if (muts[i].type === 'attributes') { check(muts[i].target); continue; }
          var added = muts[i].addedNodes;
          for (var j = 0; j < added.length; j++) { var n = added[j]; if (n.nodeType !== 1) continue; if (n.tagName === 'IMG') check(n); else scan(n); }
        }
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* ═══════════════════════════════════════════════════════════════════════
   TOP-GAP FIX (iOS Chrome / Gmail in-app browser)
   Pages pad their top bars with env(safe-area-inset-top) so nothing hides under the notch. That is only right
   when the site is installed to the home screen. In a normal browser tab the page already starts below the
   browser bar, but some iOS browsers still report a ~55px notch inset there → a big blank band above headers
   (Notifications, Messages, viewers…). Here, when NOT installed, every use of that inset is turned into 0px —
   in style sheets (linked, inline, and ones injected later) and in inline style attributes.
   Installed / standalone mode is left exactly as it was.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  try {
    var mm = window.matchMedia;
    if ((mm && (mm('(display-mode: standalone)').matches || mm('(display-mode: fullscreen)').matches)) || navigator.standalone === true) return;
  } catch (e) {}
  var KEY = 'safe-area-inset-top';
  var RE = /env\(\s*safe-area-inset-top\s*(?:,[^)]*)?\)/g;

  function fixSheet(sheet) {
    var rules;
    try { rules = sheet && sheet.cssRules; } catch (e) { return; }      // cross-origin sheet: not ours to touch
    if (!rules) return;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i], t = r.cssText;
      if (!t || t.indexOf(KEY) < 0) continue;
      try { sheet.insertRule(t.replace(RE, '0px'), i); sheet.deleteRule(i + 1); } catch (e) {}   // insert first: if it fails nothing is lost
    }
  }
  function fixInline(el) {
    var v = el.getAttribute && el.getAttribute('style');
    if (v && v.indexOf(KEY) > -1) el.setAttribute('style', v.replace(RE, '0px'));
  }
  function fixTree(root) {
    if (!root || root.nodeType !== 1) return;
    var tag = root.tagName;
    if (tag === 'STYLE' || (tag === 'LINK' && root.sheet)) fixSheet(root.sheet);
    fixInline(root);
    if (!root.querySelectorAll) return;
    var st = root.querySelectorAll('style'); for (var i = 0; i < st.length; i++) fixSheet(st[i].sheet);
    var il = root.querySelectorAll('[style*="' + KEY + '"]'); for (var j = 0; j < il.length; j++) fixInline(il[j]);
  }
  function fixAll() {
    for (var i = 0; i < document.styleSheets.length; i++) fixSheet(document.styleSheets[i]);
    fixTree(document.documentElement);
  }

  fixAll();
  document.addEventListener('DOMContentLoaded', fixAll);
  window.addEventListener('load', fixAll);
  document.addEventListener('load', function (e) { var t = e.target; if (t && t.tagName === 'LINK') fixSheet(t.sheet); }, true);   // stylesheets that finish loading later
  try {
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) fixTree(added[j]);       // styles injected by scripts, and elements created with an inline style
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
})();

/* ═══════════════════════════════════════════════════════════════════════
   BLANK PROFILE PICTURE
   Someone with no photo gets the plain grey "person" silhouette (head + shoulders, like Instagram) instead of
   a coloured circle with their first letter. One class does it:  .msb-ph  (background silhouette, letter hidden).
   This file also adds the class on its own to any avatar circle that would otherwise show a single letter,
   so every page, including ones built later, gets it without wiring anything up.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  if (window.MSBAvatar) return;
  function svg(bg, fg) {
    return "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='" + bg + "'/>" +
      "<circle cx='50' cy='36' r='18.5' fill='" + fg + "'/><ellipse cx='50' cy='100' rx='34' ry='28' fill='" + fg + "'/></svg>";
  }
  var LIGHT = svg('#d1d5db', '#ffffff'), DARK = svg('#3b4252', '#8a93a6');
  function uri(s) { return 'data:image/svg+xml,' + encodeURIComponent(s); }
  window.MSBAvatar = { uri: uri(LIGHT), uriDark: uri(DARK) };
  var st = document.createElement('style'); st.id = 'msb-ph-style';
  st.textContent =
    '.msb-ph{background:#d1d5db url("' + uri(LIGHT) + '") center/cover no-repeat!important;color:transparent!important;font-size:0!important;text-shadow:none!important}' +
    'html[data-theme="dark"] .msb-ph{background:#3b4252 url("' + uri(DARK) + '") center/cover no-repeat!important}';
  (document.head || document.documentElement).appendChild(st);

  var CLS = /(^|[\s_-])[ms]?(av|avatar)($|[\s_-])/i;      // av, c-av, sug-av, mav, sav, avatar-photo-wrap …
  var ONE = /^[\p{L}\p{N}?]$/u;                           // exactly one letter / digit / "?"
  function mark(el) {
    if (!el || el.nodeType !== 1 || el.classList.contains('msb-ph')) return;
    var c = el.getAttribute('class') || '';
    if (!c || /(^|\s)notif-av(\s|$)/.test(c)) return;      // notifications decide for themselves (MindShift system messages keep their M)
    if (!CLS.test(c) && !(el.matches && el.matches('.hero .ph'))) return;
    if (!ONE.test((el.textContent || '').trim())) return;
    if (el.parentElement && el.parentElement.closest && el.parentElement.closest('.msb-ph')) return;
    el.classList.add('msb-ph');
  }
  function up(el) { for (var i = 0; el && i < 3; i++, el = el.parentElement) mark(el); }
  function sweep(root) {
    if (!root || root.nodeType !== 1) return;
    mark(root);
    var l = root.querySelectorAll ? root.querySelectorAll('[class*="av"],.hero .ph') : [];
    for (var i = 0; i < l.length; i++) mark(l[i]);
  }
  function start() {
    sweep(document.body);
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'characterData') { up(m.target.parentElement); continue; }
          up(m.target);
          for (var j = 0; j < m.addedNodes.length; j++) {
            var n = m.addedNodes[j];
            if (n.nodeType === 1) sweep(n); else if (n.nodeType === 3) up(n.parentElement);
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* ═══════════════════════════════════════════════════════════════════════
   SWIPE-TO-DISMISS for full-screen viewers (same gesture as Instagram / X / Photos)
   Drag the picture up or down: it follows your finger while the dark background fades out.
   Let go past about 110px, or flick quickly, and the viewer closes. Let go early and it springs back.
   Sideways swipes are left alone (they still move between photos), and two-finger gestures are ignored.

     MSBSwipeDismiss.attach(rootEl, { content, fade, skip, onClose })
       content  element that follows the finger (default: the first <img> / track inside root)
       fade     elements that fade while dragging (close button, counter, bottom bar …)
       skip     CSS selector for areas that must NOT start a drag (e.g. the action bar)
       onClose  called when the viewer should close
   The old viewers that share <div id="imgViewerBg"> (profile, post, article pages) are attached automatically.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  if (window.MSBSwipeDismiss) return;
  var CLOSE_DIST = 110, FLICK_V = 0.4, FLICK_MIN = 40, AXIS_LOCK = 8;

  function parseRgba(c) {
    var m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return [10, 8, 20, 0.95];
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    return [p[0] || 0, p[1] || 0, p[2] || 0, p.length > 3 ? p[3] : 1];
  }

  function attach(root, opts) {
    if (!root || root._msbSwipe) return; root._msbSwipe = true; opts = opts || {};
    try { root.style.touchAction = 'pan-x'; } catch (e) {}
    var sx = 0, sy = 0, dy = 0, mode = '', base = null, samples = [], t0 = 0, tid = 0;

    function content() { return typeof opts.content === 'function' ? opts.content() : (opts.content || root.querySelector('#imgViewerImg,#imgViewerTrack,.iv-track,img')); }
    function fades() { var f = typeof opts.fade === 'function' ? opts.fade() : (opts.fade || []); return f.filter(Boolean); }
    function apply(d, animate) {
      var c = content(); if (!c) return;
      var prog = Math.min(Math.abs(d) / (window.innerHeight * 0.45), 1);
      var tr = animate ? 'transform .22s cubic-bezier(.2,.8,.3,1),opacity .22s,background-color .22s' : 'none';
      c.style.transition = tr; c.style.willChange = 'transform';
      c.style.transform = 'translate3d(0,' + d + 'px,0) scale(' + (1 - Math.min(Math.abs(d) / 1400, 0.16)) + ')';
      root.style.transition = animate ? 'background-color .22s, opacity .2s' : 'none';
      root.style.backgroundColor = 'rgba(' + base[0] + ',' + base[1] + ',' + base[2] + ',' + (base[3] * (1 - prog)).toFixed(3) + ')';
      var o = Math.max(0, 1 - prog * 1.6);
      fades().forEach(function (e) { e.style.transition = animate ? 'opacity .2s' : 'none'; e.style.opacity = o; });
    }
    function reset() {
      var c = content(); clearTimeout(tid);
      if (c) { c.style.transition = ''; c.style.transform = ''; c.style.willChange = ''; }
      root.style.transition = ''; root.style.backgroundColor = '';
      fades().forEach(function (e) { e.style.transition = ''; e.style.opacity = ''; });
      mode = ''; dy = 0;
    }

    root.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { mode = 'ignore'; return; }
      if (opts.skip && e.target.closest && e.target.closest(opts.skip)) { mode = 'ignore'; return; }
      var t = e.touches[0]; sx = t.clientX; sy = t.clientY; t0 = Date.now(); samples = [{ y: sy, t: t0 }]; dy = 0; mode = '';
      base = parseRgba(getComputedStyle(root).backgroundColor);
    }, { passive: true });

    root.addEventListener('touchmove', function (e) {
      if (mode === 'ignore' || mode === 'h') return;
      if (e.touches.length !== 1) { if (mode === 'v') { apply(0, true); } mode = 'ignore'; return; }
      var t = e.touches[0], ddx = t.clientX - sx, ddy = t.clientY - sy;
      if (!mode) {
        if (Math.abs(ddx) < AXIS_LOCK && Math.abs(ddy) < AXIS_LOCK) return;
        mode = (Math.abs(ddy) > Math.abs(ddx) * 1.15) ? 'v' : 'h';
        if (mode === 'h') return;
      }
      e.preventDefault();
      dy = ddy;
      var now = Date.now(); samples.push({ y: t.clientY, t: now }); while (samples.length > 2 && now - samples[0].t > 120) samples.shift();
      apply(dy, false);
    }, { passive: false });

    function end() {
      if (mode !== 'v') { mode = ''; return; }
      var vel = 0, a = samples[0], z = samples[samples.length - 1];            // speed over the last ~120ms of the drag
      if (a && z && samples.length > 1) vel = (z.y - a.y) / Math.max(z.t - a.t, 16);
      var dur = Date.now() - t0;                                               // a short, quick swipe counts as a flick even if it ends slowly
      if (dur < 300) { var avg = dy / Math.max(dur, 16); if (Math.abs(avg) > Math.abs(vel)) vel = avg; }
      var far = Math.abs(dy) > CLOSE_DIST || (Math.abs(vel) > FLICK_V && Math.abs(dy) > FLICK_MIN);
      if (far) {
        var dir = (dy < 0 || (dy === 0 && vel < 0)) ? -1 : 1;
        apply(dir * window.innerHeight, true);
        tid = setTimeout(function () {
          if (opts.onClose) opts.onClose();
          setTimeout(reset, 350);                  // reset only once the viewer is fully hidden, so nothing flashes back
        }, 200);
      } else { apply(0, true); tid = setTimeout(reset, 260); }
      mode = '';
    }
    root.addEventListener('touchend', end, { passive: true });
    root.addEventListener('touchcancel', end, { passive: true });
  }

  window.MSBSwipeDismiss = { attach: attach };

  // viewers that share the old markup (profile photo/cover, post pages, article pages)
  function auto() {
    var bg = document.getElementById('imgViewerBg');
    if (bg) attach(bg, {
      fade: function () { return [].slice.call(bg.querySelectorAll('.img-viewer-close,.img-viewer-count')); },
      onClose: function () { if (typeof window.closeImageViewer === 'function') window.closeImageViewer(); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto); else auto();
})();

/* ═══════════════════════════════════════════════════════════════════════
   Edge cover — full-screen viewers/screens on iPhone Safari.
   Safari's floating toolbar sits below the fixed layer, so while a full-screen image viewer / search screen / editor was open the
   page behind it showed through the strip under the toolbar. While one is open we make the page content behind it invisible and
   colour the canvas like the overlay. Nothing about layout or scrolling changes (the feed keeps its exact scroll position and
   its own scroll logic keeps working) — only visibility, which is flipped back when the viewer closes.
   MSBEdge.on(overlayEl, color) / MSBEdge.off() are also used by the reels viewer (reels.js).
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  if (window.MSBEdge) return;
  var SEL = ['#msbImgV', '.img-viewer-bg', '.search-screen', '.edit-screen', '.follow-screen', '.search-overlay', '.lb',
             '.shareimg-overlay', '.preview-modal', '#kv-pe', '#pe-te'].join(',');
  var root = document.documentElement, on = false, hiddenEls = [], timer = 0, manual = false;

  function parse(c) { var m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; var p = m[1].split(',').map(parseFloat); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
  function bgOf(el) {
    var c = parse(getComputedStyle(el).backgroundColor);
    if (!c || c.a === 0) return '#000';
    var lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255, base = lum < 0.5 ? 0 : 255;
    function mix(x) { return Math.round(x * c.a + base * (1 - c.a)); }
    return 'rgb(' + mix(c.r) + ',' + mix(c.g) + ',' + mix(c.b) + ')';
  }
  function hidePage(overlay) {
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], tn = k.tagName;
      if (tn === 'SCRIPT' || tn === 'STYLE' || tn === 'LINK' || tn === 'NOSCRIPT') continue;
      if (overlay && k.contains(overlay)) continue;
      if (k.hasAttribute('data-edge-hid')) continue;
      if (getComputedStyle(k).position === 'fixed') continue;          // overlays, sheets, toasts, the + button stay as they are
      k.setAttribute('data-edge-hid', '1'); hiddenEls.push(k);
    }
  }
  function showPage() { hiddenEls.forEach(function (k) { k.removeAttribute('data-edge-hid'); }); hiddenEls = []; }
  // The phone's top bar (Safari's status-bar strip) takes the overlay's colour too, then goes back on close.
  var barPrev = null;
  function setBar(c) {
    var m = document.querySelector('meta[name="theme-color"]'); if (!m) return;
    if (barPrev === null) barPrev = m.getAttribute('content');
    m.setAttribute('content', c);
  }
  function restoreBar() {
    if (barPrev === null) return;
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', barPrev);
    barPrev = null;
  }
  function enable(overlay, color) {
    root.style.setProperty('--msb-edge-bg', color || '#000');
    setBar(color || '#000');
    if (!on) { on = true; hidePage(overlay); root.classList.add('msb-edge-lock'); }
  }
  function disable() {
    if (!on) return; on = false;
    root.classList.remove('msb-edge-lock'); root.style.removeProperty('--msb-edge-bg'); showPage(); restoreBar();
  }
  window.MSBEdge = {
    on: function (el, color) { manual = true; enable(el, color); },
    off: function () { manual = false; disable(); }
  };

  function openOne() {
    var els = document.querySelectorAll(SEL), vw = window.innerWidth, vh = window.innerHeight;
    for (var i = 0; i < els.length; i++) {
      var el = els[i], cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.5 || cs.position !== 'fixed') continue;
      var r = el.getBoundingClientRect();
      var w = Math.min(r.right, vw) - Math.max(r.left, 0), h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      if (w >= vw * 0.9 && h >= vh * 0.8) return el;
    }
    return null;
  }
  function check() {
    timer = 0; if (manual) return;
    var el = openOne();
    if (el) enable(el, bgOf(el)); else disable();
  }
  function later() { if (!timer) timer = setTimeout(check, 60); }

  function start() {
    var st = document.createElement('style');
    st.textContent = 'html.msb-edge-lock{background:var(--msb-edge-bg,#000)!important}html.msb-edge-lock body{background:transparent!important}[data-edge-hid]{visibility:hidden!important}';
    document.head.appendChild(st);
    try { new MutationObserver(later).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] }); } catch (e) {}
    ['transitionend', 'animationend'].forEach(function (ev) { document.addEventListener(ev, later, true); });
    window.addEventListener('resize', later);
    later();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* Photo viewers: put the slide strip on photo #i, exactly centred. Setting scrollLeft once, straight after the viewer is shown, is too early on
   iPhone Safari (layout isn't settled and scroll-snap can pull it elsewhere), so the photo opened off-centre. We switch snapping off, set the position,
   and re-apply it a few times while the viewer finishes laying out. */
window.MSBPlaceTrack = function (track, index) {
  if (!track) return;
  var go = function () {
    track.style.scrollSnapType = 'none';
    track.scrollLeft = (index || 0) * track.clientWidth;
    track.style.scrollSnapType = '';
  };
  go(); requestAnimationFrame(go); setTimeout(go, 120); setTimeout(go, 320);
};


/* After a full-screen viewer closes, iPhone Safari can leave the page behind it undrawn (blank feed) until the next touch.
   A 1px scroll nudge that is put straight back, plus a scroll event for lazy-loading code, makes it redraw immediately. */
window.MSBRepaint = function () {
  var y = window.pageYOffset || 0;
  var max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  var d = y < max ? 1 : -1;
  try { window.scrollTo(0, Math.max(0, y + d)); } catch (e) {}
  requestAnimationFrame(function () {
    try { window.scrollTo(0, y); } catch (e) {}
    window.dispatchEvent(new Event('scroll'));
    setTimeout(function () { window.dispatchEvent(new Event('scroll')); }, 120);
  });
};

/* ── Home-screen icon + installable web app (added with browser push) ──
   Gives EVERY page that loads theme.js the MindShift logo as its app icon and links the web app manifest, so
   "Add to Home Screen" shows the logo (not a grey letter) and — on iPhone — installs as a real app, which is what
   lets it receive push notifications. Skips anything a page already declares itself. */
(function(){
  try{
    var h = document.head; if(!h) return;
    var add = function(rel, href, extra){
      if(h.querySelector('link[rel="'+rel+'"]')) return;
      var l = document.createElement('link'); l.rel = rel; l.href = href;
      if(extra) for(var k in extra) l.setAttribute(k, extra[k]);
      h.appendChild(l);
    };
    add('manifest', '/manifest.webmanifest');
    add('apple-touch-icon', '/apple-touch-icon.png');
    if(!h.querySelector('meta[name="apple-mobile-web-app-title"]')){
      var m = document.createElement('meta'); m.name = 'apple-mobile-web-app-title'; m.content = 'MindShift Books'; h.appendChild(m);
    }
  }catch(e){}
})();

/* ── Phone text sizes: slightly smaller across the app (matches the feed). One place to tune. ── */
(function(){
  var h = 'html body ';
  var rules = {
    '.pcard-text':'14.5px', '.acard-title':'16.5px', '.acard-author-name':'13px',
    /* profile + MindShift profile */
    '.profile-name':'20px', '.profile-bio':'13.5px', '.stats-row .stat-num':'15.5px', '.follow-name':'13.5px',
    '.ms-hero .profile-name':'22px', '.ms-hero .profile-bio':'13.5px', '.ms-hero .stat-num':'15.5px',
    /* notifications */
    '.notif-sheet-title':'17px', '.notif-msg':'13px', '.notif-av':'15px', '.notif-empty-ttl':'15.5px',
    /* search */
    '.xacc-name':'13.5px', '.xcard.big .xcard-title':'14px',
    /* settings */
    '.me-name':'19px'
  };
  if(/^\/messages/.test(location.pathname)) Object.assign(rules, {
    '.bar-title':'20px', '.row-name':'15px', '.row-last':'13.5px', '.chat-name':'15.5px', '.msg':'14.5px',
    '.prow-name':'15px', '.prow-sub':'13px', '.pres-name':'14px', '.sheet-item':'15px', '.rx-name':'15px',
    '.in-name':'20px', '.in-row':'15px'
  });
  var css = '@media (max-width:719px){' + Object.keys(rules).map(function(s){ return h + s + '{font-size:' + rules[s] + '}'; }).join('') + '}';
  function add(){ var st = document.createElement('style'); st.id = 'msbTextSizes'; st.textContent = css; document.head.appendChild(st); }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();

/* ── Shared polish: feel only, nothing here changes layout. Delete this block to undo it. ── */
(function(){
  var css = [
    'html{-webkit-text-size-adjust:100%;text-size-adjust:100%}',
    'body{-webkit-font-smoothing:antialiased}',
    'button,a,[role="button"],label{-webkit-tap-highlight-color:transparent;touch-action:manipulation}',
    /* gentle press: uses "scale", so it never overrides a button\'s own transform */
    'button:not(:disabled),[role="button"]{transition-property:scale,opacity,background-color,color,border-color,box-shadow,transform;transition-duration:.15s}',
    'button:not(:disabled):active,[role="button"]:active{scale:.97;opacity:.85}',
    /* drawers glide the same way everywhere */
    '.share-sheet,.auth-sheet,.download-sheet,.rp-sheet{transition-timing-function:cubic-bezier(.32,.72,0,1)!important;overscroll-behavior:contain}',
    /* keyboard users still see where they are */
    'button:focus-visible,a:focus-visible{outline:2px solid #4f46e5;outline-offset:2px}',
    '@media (prefers-reduced-motion:reduce){button:active,[role="button"]:active{scale:1}}'
  ].join('');
  var st = document.createElement('style'); st.id = 'msbPolish'; st.textContent = css;
  /* first in <head>, so every page\'s own styles still win */
  var h = document.head; h.insertBefore(st, h.firstChild);
})();

/* ── Christmas 2026: a hat on the header logo and gentle snow. Switches itself off after January 1. ── */
(function(){
  if (Date.now() >= new Date(2027, 0, 2).getTime()) return;
  var HAT = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160" viewBox="0 0 40 32"><path d="M6 24C8 10 18 2 28 5c5 2 7 7 8 12l-6-4c0 4 1 8 2 11z" fill="#dc2626"/><rect x="3" y="21" width="32" height="8" rx="4" fill="#fff" stroke="#94a3b8" stroke-width="1"/><circle cx="35" cy="18" r="4.5" fill="#fff" stroke="#94a3b8" stroke-width="1"/></svg>');
  var hat = new Image(); hat.src = HAT;

  // The hat is painted INTO the logo picture, so no box around the logo can cut it off.
  function wear(img){
    if (!hat.complete || !img.complete || !img.naturalWidth) { hat.addEventListener('load', hats); img.addEventListener('load', hats, { once: true }); return; }
    var c = document.createElement('canvas'), x = c.getContext('2d');
    c.width = c.height = 240;
    x.fillStyle = '#fff'; x.fillRect(0, 0, 240, 240);
    x.drawImage(img, 30, 48, 190, 190);
    x.save(); x.translate(82, 62); x.rotate(-0.24); x.drawImage(hat, -68, -54, 136, 109); x.restore();
    try { img.src = c.toDataURL('image/png'); img.dataset.xmas = '1'; } catch (_) {}
  }

  function hats(){
    document.querySelectorAll('img[src*="MINDSHIFT"], img[src*="logo.jpg"]').forEach(function(img){
      if (img.dataset.xmas || !img.closest('header, nav, aside, [class*="brand"], [class*="topbar"], [class*="sidebar"]') || img.closest('.acard, footer')) return;
      wear(img);
    });
  }

  function snow(){
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var c = document.createElement('canvas'), x = c.getContext('2d'), W = innerWidth, H = innerHeight, d = Math.min(devicePixelRatio || 1, 2), start = null;
    c.width = W * d; c.height = H * d; x.scale(d, d);
    c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483000';
    document.body.appendChild(c);
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    // One six-armed snowflake, drawn once and reused.
    var flake = document.createElement('canvas'), k = flake.getContext('2d');
    flake.width = flake.height = 64;
    k.translate(32, 32); k.strokeStyle = dark ? '#fff' : '#6b9cf0'; k.lineWidth = 3.5; k.lineCap = 'round';
    for (var n = 0; n < 6; n++) {
      k.beginPath(); k.moveTo(0, 0); k.lineTo(0, -28);
      k.moveTo(0, -17); k.lineTo(-8, -25); k.moveTo(0, -17); k.lineTo(8, -25);
      k.stroke(); k.rotate(Math.PI / 3);
    }
    var f = Array.from({ length: 24 }, function(){ var z = 9 + Math.random() * 13; return { x: Math.random() * W, y: -Math.random() * H, z: z, v: 25 + z * 3, p: Math.random() * 6, s: Math.random() - .5 }; });
    var last;
    requestAnimationFrame(function step(t){
      if (start === null) start = last = t;
      var age = (t - start) / 1000, dt = Math.min((t - last) / 1000, .05); last = t;
      if (innerWidth !== W || Math.abs(innerHeight - H) > 120) {   // rotated or resized
        W = innerWidth; H = innerHeight; c.width = W * d; c.height = H * d; x.setTransform(d, 0, 0, d, 0, 0);
      }
      x.clearRect(0, 0, W, H);
      var fade = .85;
      f.forEach(function(o){
        o.y += o.v * dt;
        if (o.y > H + 20) { o.y = -20; o.x = Math.random() * W; }
        x.save(); x.globalAlpha = fade * (.35 + o.z / 40);
        x.translate(o.x + Math.sin(age + o.p) * 18, o.y); x.rotate(age * o.s + o.p);
        x.drawImage(flake, -o.z / 2, -o.z / 2, o.z, o.z); x.restore();
      });
      requestAnimationFrame(step);
    });
  }

  function start(){
    hats(); snow();
    var wait; new MutationObserver(function(){ clearTimeout(wait); wait = setTimeout(hats, 250); }).observe(document.body, { childList: true, subtree: true });
    addEventListener('load', hats);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
