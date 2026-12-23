/* ═══════════════════════════════════════════════════════════════════════
   CREATE PICKER — shared across articles.html, article-read.html,
   profile.html, books.html, insights.html, settings.html.
   Replaces the old direct "/write" link: tapping "Create" now opens a
   small bottom sheet letting the user choose Post or Article, instead of
   jumping straight into the article editor.
   Also injects a floating "+" button (bottom-right, like Substack's) that
   opens the exact same sheet — just a faster-to-reach shortcut to the
   sidebar's existing "Create" item, not a second/different flow.
   Plain script (not a module) so it works on every page unchanged. Builds
   its own markup + styles on load so no per-page HTML edits are needed
   beyond swapping the sidebar item / buttons to call openCreatePicker().
   ═══════════════════════════════════════════════════════════════════════ */
(function(){
  function inject(){
    if(document.getElementById('cpk-overlay')) return; // already injected

    var style = document.createElement('style');
    style.textContent = `
#cpk-fab{position:fixed;right:16px;bottom:max(env(safe-area-inset-bottom,0px),16px);width:52px;height:52px;border-radius:16px;
  background:linear-gradient(135deg,#4f46e5,#06b6d4);border:none;cursor:pointer;z-index:900;
  display:flex;align-items:center;justify-content:center;box-shadow:0 10px 24px -8px rgba(79,70,229,.65);
  transition:transform .22s cubic-bezier(.34,1.4,.64,1)}
#cpk-fab:active{transform:scale(.92)}
#cpk-fab svg{width:22px;height:22px;stroke:#fff;fill:none;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
#cpk-overlay{position:fixed;inset:0;background:rgba(11,18,32,.45);z-index:9998;opacity:0;pointer-events:none;transition:opacity .28s ease;
  -webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
#cpk-overlay.on{opacity:1;pointer-events:all}
#cpk-sheet{position:fixed;left:0;right:0;bottom:0;z-index:9999;background:var(--c-bg,#fff);border-radius:28px 28px 0 0;
  max-width:480px;margin:0 auto;transform:translateY(100%);transition:transform .42s cubic-bezier(.2,.9,.25,1);
  padding:0 0 max(env(safe-area-inset-bottom,0px),14px);box-shadow:0 0 0 .5px var(--ds-hairline,rgba(15,23,42,.08)),0 -18px 60px -12px rgba(15,23,42,.35)}
#cpk-sheet.on{transform:translateY(0)}
.cpk-drag{width:36px;height:5px;border-radius:3px;background:var(--c-handle,rgba(15,23,42,.14));margin:10px auto 0}
.cpk-title{padding:16px 20px 0;font-size:18px;font-weight:800;letter-spacing:-.02em;color:var(--c-ink,#0b1220)}
.cpk-txt{display:flex;flex-direction:column;gap:2px;min-width:0}
.cpk-txt small{font-size:13px;font-weight:500;color:var(--c-sub,#566074)}
.cpk-opts{display:flex;flex-direction:column;gap:10px;padding:12px 16px 10px}
.cpk-opt{display:flex;align-items:center;gap:14px;width:100%;text-align:left;border:none;border-radius:22px;background:var(--ds-fill,rgba(15,23,42,.04));
  padding:15px 14px;cursor:pointer;font-family:inherit;font-size:16px;font-weight:700;color:var(--c-ink,#0b1220);-webkit-tap-highlight-color:transparent;transition:transform .2s,background .15s}
.cpk-opt:active{transform:scale(.96);background:var(--ds-fill-2,rgba(15,23,42,.08))}
.cpk-opt-ico{width:44px;height:44px;flex:none;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(99,102,241,.12);color:#4f46e5}
.cpk-opt-ico svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.cpk-opt-ico.cards{background:none}
.cpk-opt-ico.cards svg{width:44px;height:44px;stroke:none}
@media (prefers-reduced-motion:reduce){#cpk-sheet,#cpk-overlay,.cpk-opt{transition-duration:.01ms}}
`;
    document.head.appendChild(style);

    var overlay = document.createElement('div');
    overlay.id = 'cpk-overlay';
    overlay.onclick = window.closeCreatePicker;
    document.body.appendChild(overlay);

    var sheet = document.createElement('div');
    sheet.id = 'cpk-sheet';
    sheet.innerHTML =
      '<div class="cpk-drag"></div>' +
      '<div class="cpk-title">Create</div>' +
      '<div class="cpk-opts">' +
        '<button type="button" class="cpk-opt" onclick="window.location.href=\'/create-post\'">' +
          '<span class="cpk-opt-ico cards"><svg viewBox="0 0 48 48" aria-hidden="true"><rect x="9" y="7" width="30" height="24" rx="7" fill="#4f6df5" opacity=".28" transform="rotate(-12 24 19)"/><rect x="7" y="15" width="34" height="26" rx="8" fill="#3563f0"/><path d="M15 24h18M15 32h11" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg></span><span class="cpk-txt">Post<small>Share a quick thought or photo</small></span>' +
        '</button>' +
        '<button type="button" class="cpk-opt" onclick="window.location.href=\'/write\'">' +
          '<span class="cpk-opt-ico"><svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></span><span class="cpk-txt">Article<small>Write a longer story</small></span>' +
        '</button>' +
      '</div>';
    document.body.appendChild(sheet);

    // The floating "+" is only for the main feed (For You / Following /
    // Explore all live on this one page, articles.html, served at "/home").
    // Everywhere else that loads this script (article-read, post-read,
    // profile, books, settings, insights, suggestions) still gets the
    // sheet + overlay wired up — just no floating button cluttering a
    // reading screen — and "Create" in the sidebar still works there too.
    if (isFeedPage()) {
      var fab = document.createElement('button');
      fab.id = 'cpk-fab';
      fab.type = 'button';
      fab.setAttribute('aria-label', 'Create');
      fab.innerHTML = '<svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
      fab.onclick = window.openCreatePicker;
      document.body.appendChild(fab);
    }
  }

  function isFeedPage(){
    var path = location.pathname.replace(/\/+$/, '') || '/';
    // The feed is served at /home (the root "/" is now the marketing landing page, which must not get the button).
    return path === '/home' || path === '/home.html' || path === '/articles' || path === '/articles.html';
  }

  window.openCreatePicker = function(){
    inject();
    document.getElementById('cpk-overlay').classList.add('on');
    requestAnimationFrame(function(){
      document.getElementById('cpk-sheet').classList.add('on');
    });
    document.body.style.overflow = 'hidden';
  };

  window.closeCreatePicker = function(){
    var overlay = document.getElementById('cpk-overlay');
    var sheet = document.getElementById('cpk-sheet');
    if(sheet) sheet.classList.remove('on');
    if(overlay) overlay.classList.remove('on');
    document.body.style.overflow = '';
  };

  // Inject immediately (not just on first openCreatePicker() call) so the
  // floating "+" button is visible on page load, not only after someone
  // taps "Create" in the sidebar once.
  if (document.body) inject();
  else document.addEventListener('DOMContentLoaded', inject);
})();

/* Floating + button: slides away while scrolling down, returns on scroll up. */
(function(){
  var s = document.createElement('style');
  s.textContent = '#cpk-fab{transition:transform .25s ease,opacity .25s ease}#cpk-fab.cpk-away{transform:translateY(160%);opacity:0;pointer-events:none}';
  document.head.appendChild(s);
  var last = window.scrollY;
  window.addEventListener('scroll', function(){
    var y = window.scrollY, fab = document.getElementById('cpk-fab');
    if(Math.abs(y - last) < 8) return;   // ignore tiny finger wobbles
    if(fab) fab.classList.toggle('cpk-away', y > last && y > 80);
    last = y;
  }, {passive:true});
})();
