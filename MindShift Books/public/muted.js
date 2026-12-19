/* public/muted.js — "Muted creators" (Content Regulation v1). Loaded on pages that recommend content.
   Rule: a muted creator's content is hidden from recommendation surfaces (For You, timelines, suggestions, reels, "more from")
   for people who DON'T follow them. Profiles, direct links, search and the Following feed are never touched.
   The list comes from our own server (memory, no Firestore). Changes are pushed live over Server-Sent Events, so when an admin
   mutes someone the cards disappear from open feeds within a second or two. */
(function () {
  if (window.MSBMuted) return;
  var KEY = 'msb_muted_v1';
  var uids = new Set(), ready = false, listeners = [], follows = null, es = null, pollT = null, retryT = null, lastAt = 0;

  try { var _c = JSON.parse(localStorage.getItem(KEY) || 'null'); if (_c && Array.isArray(_c.uids)) uids = new Set(_c.uids); } catch (e) {}   // last known list, replaced as soon as the server answers
  function apply(p) {
    if (!p || !Array.isArray(p.uids) || p.ready === false) return false;
    if (p.at && p.at < lastAt) return true;                  // an older message arriving late
    lastAt = p.at || lastAt;
    var next = new Set(p.uids), added = [], removed = [];
    next.forEach(function (u) { if (!uids.has(u)) added.push(u); });
    uids.forEach(function (u) { if (!next.has(u)) removed.push(u); });
    uids = next; var first = !ready; ready = true;
    try { localStorage.setItem(KEY, JSON.stringify({ uids: p.uids, at: p.at })); } catch (e) {}
    if (first || added.length || removed.length) listeners.slice().forEach(function (fn) { try { fn({ added: added, removed: removed, first: first }); } catch (e) {} });
    return true;
  }
  function fetchList() {
    return fetch('/api/muted-creators', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (p) { if (!apply(p)) retryT = setTimeout(fetchList, 3000); }).catch(function () { retryT = setTimeout(fetchList, 5000); });
  }
  function startStream() {
    if (!window.EventSource) { poll(); return; }
    try { es = new EventSource('/api/muted-creators/stream'); } catch (e) { poll(); return; }
    es.onmessage = function (m) { try { apply(JSON.parse(m.data)); } catch (e) {} };
    es.onerror = function () { if (es && es.readyState === 2) { es.close(); es = null; poll(); } };   // server said no (full) → quiet polling
  }
  function poll() { if (pollT) return; pollT = setInterval(function () { if (!document.hidden) fetchList(); }, 20000); }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) fetchList(); });   // coming back to the tab: catch up at once
  window.addEventListener('online', fetchList);

  var M = window.MSBMuted = {
    isMuted: function (uid) { return !!uid && uids.has(uid); },
    /* the one rule: hide it if the creator is muted AND the viewer doesn't follow them */
    hides: function (uid) { return !!uid && uids.has(uid) && !(follows && follows.has(uid)); },
    setFollows: function (set) { follows = set || null; },      // pages hand in the viewer's followed-uid Set
    ready: function () { return ready; },
    any: function () { return uids.size > 0; },
    onChange: function (fn) { listeners.push(fn); if (ready) { try { fn({ added: [], removed: [], first: true }); } catch (e) {} } },
    /* keep an array of items whose author uid comes from get(item) */
    filter: function (arr, get) { return uids.size ? arr.filter(function (x) { return !M.hides(get(x)); }) : arr; },
    /* take muted creators' cards out of the DOM. Cards are .acard / [data-author-uid]; People-to-follow cards are [data-card-uid] */
    sweep: function (root) {
      if (!uids.size) return 0; root = root || document; var n = 0;
      root.querySelectorAll('.acard').forEach(function (c) {
        var a = c.querySelector('[data-author-uid]'); var u = a && a.getAttribute('data-author-uid');
        if (u && M.hides(u)) { c.remove(); n++; }
      });
      root.querySelectorAll('[data-card-uid]').forEach(function (c) { if (M.hides(c.getAttribute('data-card-uid'))) { c.remove(); n++; } });
      return n;
    }
  };
  fetchList().then(startStream);
})();
