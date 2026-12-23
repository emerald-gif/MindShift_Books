/* public/follow-cache.js — remembers who this device's user follows, so a profile can show "Following" / "Follow" instantly
   instead of flashing the wrong state while Firebase answers. Pure localStorage: it adds no Firebase reads and no server calls.
   The page still checks the real state with the one read it already did, and corrects the screen if this note was out of date.
   Shape (per viewer): { m:{uid:1|0}, fy:{uid:1|0}, full:<time the whole following list was saved>, t } */
(function () {
  if (window.MSBFollow) return;
  var FULL_TTL = 24 * 3600 * 1000, CAP = 6000;
  var key = function (me) { return 'msb_fw_v1_' + me; };
  function load(me) { try { var d = JSON.parse(localStorage.getItem(key(me)) || 'null'); if (d && d.m) return d; } catch (e) {} return { m: {}, fy: {}, full: 0 }; }
  function save(me, d) { try { localStorage.setItem(key(me), JSON.stringify(d)); } catch (e) {} }
  window.MSBFollow = {
    /* true = following · false = not following · null = don't know yet (the page then waits for the real answer) */
    get: function (me, uid) {
      if (!me || !uid) return null;
      var d = load(me);
      if (uid in d.m) return d.m[uid] === 1;
      return d.full && Date.now() - d.full < FULL_TTL ? false : null;   // a recent full list means "not in it" is a real "no"
    },
    set: function (me, uid, on) { if (!me || !uid) return; var d = load(me); d.m[uid] = on ? 1 : 0; save(me, d); },
    setAll: function (me, ids) {
      if (!me || !ids || ids.length > CAP) return;
      var d = load(me); d.m = {}; ids.forEach(function (id) { d.m[id] = 1; }); d.full = Date.now(); save(me, d);
    },
    /* Another tab of this browser followed / unfollowed someone: cb(me, uid, nowFollowing). Free: it's the browser's own storage event. */
    onChange: function (cb) {
      window.addEventListener('storage', function (e) {
        if (!e.key || e.key.indexOf('msb_fw_v1_') !== 0 || !e.newValue) return;
        var me = e.key.slice('msb_fw_v1_'.length);
        try {
          var o = (e.oldValue ? JSON.parse(e.oldValue).m : null) || {}, n = JSON.parse(e.newValue).m || {};
          Object.keys(n).forEach(function (u) { if (n[u] !== o[u]) cb(me, u, n[u] === 1); });
          Object.keys(o).forEach(function (u) { if (!(u in n)) cb(me, u, false); });
        } catch (_) {}
      });
    },
    followsMe: function (me, uid) { if (!me || !uid) return null; var d = load(me); return uid in d.fy ? d.fy[uid] === 1 : null; },
    setFollowsMe: function (me, uid, on) { if (!me || !uid) return; var d = load(me); d.fy[uid] = on ? 1 : 0; save(me, d); }
  };
})();
