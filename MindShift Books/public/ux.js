/* public/ux.js — makes taps land the first time. Loaded (defer) on every page.
   · touchstart listener: switches on :active feedback on iOS Safari.
   · tap rescue: if a page re-renders (innerHTML / live snapshot) between the finger going down and coming up, the browser drops the click
     because the element under the finger is gone. When that happens to an element that has an id, and the same id exists again right
     under the finger, we deliver the click to it. Taps that already produced a click are never touched (no double fire). */
(function () {
  if (window.__msbUx) return; window.__msbUx = 1;
  document.addEventListener('touchstart', function () {}, { passive: true });

  var down = null, lastClick = 0;
  document.addEventListener('click', function () { lastClick = Date.now(); }, true);

  function idAncestor(el) {
    for (var n = el; n && n !== document.documentElement; n = n.parentElement) if (n.id) return n;
    return null;
  }
  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') { down = null; return; }
    var a = idAncestor(e.target);
    down = a ? { id: a.id, node: a, x: e.clientX, y: e.clientY, t: Date.now() } : null;
  }, { passive: true, capture: true });

  document.addEventListener('pointerup', function (e) {
    var d = down; down = null;
    if (!d) return;
    if (Math.abs(e.clientX - d.x) > 10 || Math.abs(e.clientY - d.y) > 10 || Date.now() - d.t > 700) return;   // a scroll or long-press, not a tap
    var upAt = Date.now();
    setTimeout(function () {
      if (lastClick >= upAt - 5) return;                    // the browser delivered the click: nothing to rescue
      if (d.node && d.node.isConnected) return;             // same element still there, so the page decided not to act on it
      var fresh = document.getElementById(d.id);
      if (!fresh) return;
      var hit = document.elementFromPoint(d.x, d.y);
      if (hit && (fresh === hit || fresh.contains(hit))) { try { hit.click(); } catch (_) {} }
    }, 90);
  }, { passive: true, capture: true });
})();

/* Instant loading: turn on the service worker for everyone, then quietly save the main pages (HTML only, no scripts run). */
(function () {
  if (!('serviceWorker' in navigator) || window.__msbSpeed) return; window.__msbSpeed = 1;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/' }).then(function () {
      return navigator.serviceWorker.ready;
    }).then(function () {
      var c = navigator.connection;
      if (c && (c.saveData || /2g/.test(c.effectiveType || ''))) return;   // don't spend people's data
      setTimeout(function () {
        if (!window.caches) return;
        caches.open('msb-speed-v1-pages').then(function (cache) {
          ['/', '/articles', '/books', '/library', '/messages', '/profile'].forEach(function (p) {
            cache.match(p).then(function (hit) {
              if (!hit) fetch(p).then(function (r) { if (r.ok && !r.redirected) cache.put(p, r); }).catch(function () {});
            });
          });
        });
      }, 2500);
    }).catch(function () {});
  });
})();

/* Instant tap response on every page: no double-tap wait, and buttons/links dim the moment they're touched. */
(function () {
  if (window.__msbTap) return; window.__msbTap = 1;
  var s = document.createElement('style');
  s.textContent = ':where(a[href],button,[role="button"],[onclick],[data-action],summary,label){touch-action:manipulation;-webkit-tap-highlight-color:transparent}' +
    ':where(a[href],button,[role="button"],[data-action],summary):active{opacity:.6}';
  (document.head || document.documentElement).appendChild(s);
})();
