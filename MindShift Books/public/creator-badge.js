/* public/creator-badge.js — ONE script that draws the Creator badge next to a person's name, on every page that loads it.

   HOW A PAGE OPTS IN (nothing else to call):
     · Anything already marked for author-live.js works as is:  <div data-author-uid="UID"> … <span data-author-name>Name</span> … </div>
       (falls back to .acard-author-name / .author-name / .c-name inside that wrapper)
     · Any other name element:  <span data-badge-uid="UID">Name</span>
   Load it once:  <script src="/creator-badge.js" defer></script>

   WHERE THE LIST COMES FROM: GET /api/creator-badges (kept by the server, cached 5 min). The browser never reads users/{uid} for this, so it adds
   no Firestore reads. The list is also kept in localStorage for 10 minutes so cards paint with their badge on the very first frame.
   Cards that appear later (infinite scroll, a chat opening, search results) are caught by a MutationObserver. */
(function () {
  if (window.MSBCreatorBadge) return;
  var KEY = 'msb_cb_v2', TTL = 2 * 60 * 1000, uids = null, fetching = null, timer = 0, over = {};   // over = per-uid truth from a page that already has the live user record (beats the cached list)
  function has(u) { if (Object.prototype.hasOwnProperty.call(over, u)) return over[u]; return !!(uids && uids.has(u)); }
  var NAME_SEL = '[data-author-name],.acard-author-name,.xcard-author-name,.author-name,.c-name';

  var st = document.createElement('style');
  st.textContent = '.msb-cb{display:inline-block;height:1.25em;width:auto;min-height:15px;max-height:17px;border-radius:0;object-fit:contain;vertical-align:-0.22em;margin-left:3px;flex:none;-webkit-user-select:none;user-select:none;pointer-events:none}';
  (document.head || document.documentElement).appendChild(st);

  function readCache() {
    try { var c = JSON.parse(localStorage.getItem(KEY)); if (c && Array.isArray(c.u)) return c; } catch (e) {}
    return null;
  }
  function setList(arr) { uids = new Set(arr); }
  function load() {
    var c = readCache();
    if (c) setList(c.u);
    if (c && Date.now() - c.t < TTL) return Promise.resolve();
    if (fetching) return fetching;
    fetching = fetch('/api/creator-badges', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && Array.isArray(j.uids) && j.ready !== false) {
          setList(j.uids);
          try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), u: j.uids })); } catch (e) {}
        } else if (j && j.ready === false) {
          // the server was still waking up and had no list yet: don't remember that as "no badges"; ask again shortly
          try { localStorage.removeItem(KEY); } catch (e) {}
          setTimeout(function () { load().then(function () { apply(document); }); }, 4000);
        }
      })
      .catch(function () {})
      .then(function () { fetching = null; });
    return fetching;
  }

  function badgeEl(uid) {
    var b = document.createElement('img');
    b.className = 'msb-cb'; b.src = '/fcbadge-sm.png'; b.alt = 'Creator'; b.title = 'Creator';
    b.setAttribute('data-u', uid); b.setAttribute('draggable', 'false');
    return b;
  }
  function ownerUid(b) {
    var p = b.previousElementSibling;
    if (p && p.getAttribute('data-badge-uid')) return p.getAttribute('data-badge-uid');
    var w = b.closest('[data-badge-uid]') || b.closest('[data-author-uid]');
    return w ? (w.getAttribute('data-badge-uid') || w.getAttribute('data-author-uid')) : '';
  }
  function put(nameEl, uid) {
    // already has the right badge?
    var nx = nameEl.nextElementSibling;
    if (nx && nx.classList && nx.classList.contains('msb-cb') && nx.getAttribute('data-u') === uid) return;
    var inside = nameEl.querySelector(':scope > .msb-cb');
    if (inside && inside.getAttribute('data-u') === uid) return;
    var cs = window.getComputedStyle(nameEl), pd = nameEl.parentElement ? (window.getComputedStyle(nameEl.parentElement).display || '') : '';
    var inl = (cs.display || '').indexOf('inline') === 0 || pd.indexOf('flex') >= 0 || pd.indexOf('grid') >= 0;   // in a flex row (feed cards) the badge sits beside the name
    var b = badgeEl(uid);
    if (inl) {
      // in a flex/grid row the parent's gap (8px on feed cards) would push the badge away from the name, so cancel most of it
      if (pd.indexOf('flex') >= 0 || pd.indexOf('grid') >= 0) {
        var g = parseFloat(window.getComputedStyle(nameEl.parentElement).columnGap) || 0;
        b.style.marginLeft = (3 - g) + 'px';
      }
      nameEl.insertAdjacentElement('afterend', b);
    }
    else {                                        // a block name (e.g. the chat header): badge goes inside, before any streak chip
      var stk = nameEl.querySelector(':scope > .stk');
      if (stk) nameEl.insertBefore(b, stk); else nameEl.appendChild(b);
    }
  }
  function apply(root) {
    if (!uids && !Object.keys(over).length) return;
    var scope = root && root.querySelectorAll ? root : document;
    // 1) drop badges that no longer belong (list changed, or a header was reused for someone else)
    document.querySelectorAll('.msb-cb').forEach(function (b) {
      var u = b.getAttribute('data-u');
      if (!has(u) || ownerUid(b) !== u) b.remove();
    });
    // 2) explicit name elements
    scope.querySelectorAll('[data-badge-uid]').forEach(function (el) {
      var u = el.getAttribute('data-badge-uid');
      if (u && has(u)) put(el, u);
    });
    // 3) author-live style wrappers
    scope.querySelectorAll('[data-author-uid]').forEach(function (w) {
      var u = w.getAttribute('data-author-uid');
      if (!u || !has(u)) return;
      var els = w.querySelectorAll(NAME_SEL), pick = null;
      for (var i = 0; i < els.length; i++) { if (els[i].closest('[data-author-uid]') === w) { pick = els[i]; break; } }
      if (pick) put(pick, u);
    });
  }
  function soon() { clearTimeout(timer); timer = setTimeout(function () { apply(document); }, 60); }

  var mo = new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (m.type === 'attributes') { soon(); return; }
      for (var j = 0; j < m.addedNodes.length; j++) {
        var n = m.addedNodes[j];
        if (n.nodeType === 1 && !(n.classList && n.classList.contains('msb-cb'))) { soon(); return; }
      }
    }
  });
  function start() {
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-badge-uid', 'data-author-uid'] });
    var c = readCache(); if (c) { setList(c.u); apply(document); }          // instant paint from the last list we saw
    load().then(function () { apply(document); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  window.MSBCreatorBadge = { set: function (uid, on) { if (!uid) return; over[uid] = !!on; apply(document); }, refresh: function (root) { load().then(function () { apply(root || document); }); } };
})();
