/* studio-ui.js — shared "Studio" building blocks (TikTok Studio + Facebook Monetise feel)
   Used by creator.html and insights.html. Plain script (no module) so any page can use it.
     MSBStudio.tools([{ico,label,href,badge}])            -> 2-column rectangle tiles
     MSBStudio.banners([{title,sub,cta,href,bg}])          -> swipe banners with dots
     MSBStudio.updates(title, seeAllHref, [{ico,title,body,href,id}])  -> swipe cards, dismissible
     MSBStudio.programmes(title, [{ico,title,body,meta,href}])         -> list rows with chevron
     MSBStudio.academy(title, sub, [{cat,title,body,tryit,bg,ico}])    -> category chips + tall swipe cards (tap = bottom sheet)
     MSBStudio.wire(rootEl)                                -> call once after inserting any of the above
   All colors use the host page's CSS variables with fallbacks. */
(function () {
  if (window.MSBStudio) return;

  var css =
    '.ms-h{display:flex;align-items:center;justify-content:space-between;margin:26px 16px 0}' +
    '.ms-h b{font-size:18px;font-weight:900;letter-spacing:-.2px;color:var(--txt,#0f172a)}' +
    '.ms-h a{font-size:13.5px;font-weight:800;color:var(--p,#4f46e5);text-decoration:none}' +
    '.ms-h svg{width:18px;height:18px;fill:none;stroke:var(--txt,#0f172a);stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}' +
    '.ms-sub{margin:3px 16px 0;font-size:12.5px;font-weight:600;color:var(--sub,#6b7280)}' +
    /* rectangle tiles */
    '.ms-tiles{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 16px 0}' +
    '.ms-tile{display:flex;align-items:center;gap:11px;padding:15px 14px;border:1.5px solid var(--border2,var(--border,#eaedf2));border-radius:16px;background:var(--card,#fff);color:var(--txt,#0f172a);text-decoration:none;font-size:14.5px;font-weight:800;min-width:0}' +
    '.ms-tile.wide{grid-column:span 2}' +
    '.ms-tile:active{background:var(--c-surface,#f4f6f9)}' +
    '.ms-tile svg{width:22px;height:22px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.ms-tile span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.ms-tile i{font-style:normal;margin-left:auto;font-size:10px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;padding:2px 7px;border-radius:99px;background:var(--c-tonal,#dbeafe);color:var(--c-ind,#1d4ed8)}' +
    /* swipers */
    '.ms-row{display:flex;gap:12px;overflow-x:auto;padding:12px 16px 4px;scroll-snap-type:x mandatory;scroll-padding-left:16px;scrollbar-width:none;-webkit-overflow-scrolling:touch}' +
    '.ms-row::-webkit-scrollbar{display:none}' +
    '.ms-row>*{scroll-snap-align:start;flex-shrink:0}' +
    /* banners */
    '.ms-ban{flex:0 0 100%;position:relative;min-height:172px;border-radius:22px;padding:20px 18px;color:#fff;text-decoration:none;display:flex;flex-direction:column;justify-content:center;overflow:hidden}' +
    '.ms-ban::after{content:"";position:absolute;right:-40px;bottom:-50px;width:190px;height:190px;border-radius:50%;background:rgba(255,255,255,.12)}' +
    '.ms-ban::before{content:"";position:absolute;right:50px;top:-40px;width:110px;height:110px;border-radius:50%;background:rgba(255,255,255,.08)}' +
    '.ms-ban b{font-size:21px;font-weight:900;line-height:1.2;max-width:78%;position:relative;z-index:1}' +
    '.ms-ban p{font-size:13.5px;font-weight:600;line-height:1.45;margin-top:8px;max-width:76%;opacity:.92;position:relative;z-index:1}' +
    '.ms-ban em{font-style:normal;align-self:flex-start;margin-top:14px;padding:8px 16px;border-radius:99px;background:#fff;color:#0f172a;font-size:13px;font-weight:800;position:relative;z-index:1}' +
    '.ms-dots{display:flex;justify-content:center;gap:5px;margin-top:8px}' +
    '.ms-dots i{width:16px;height:4px;border-radius:4px;background:var(--border2,var(--border,#d6dbe3));transition:.2s}' +
    '.ms-dots i.on{width:22px;background:var(--txt,#0f172a)}' +
    /* updates cards */
    '.ms-upd{flex:0 0 82%;max-width:330px;position:relative;display:block;border:1.5px solid var(--border2,var(--border,#eaedf2));border-radius:18px;padding:16px;background:var(--card,#fff);color:var(--txt,#0f172a);text-decoration:none;min-height:128px}' +
    '.ms-upd>svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.ms-upd b{display:block;font-size:15.5px;font-weight:900;margin-top:12px;line-height:1.3;padding-right:6px}' +
    '.ms-upd p{font-size:13.5px;color:var(--sub,#6b7280);line-height:1.45;margin-top:4px;font-weight:500}' +
    '.ms-x{position:absolute;top:10px;right:10px;width:34px;height:34px;border-radius:50%;border:0;background:var(--c-surface,#e9ecf1);color:var(--txt,#0f172a);display:flex;align-items:center;justify-content:center;cursor:pointer}' +
    '.ms-x svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round}' +
    /* programme rows */
    '.ms-prog{margin:6px 0 0}' +
    '.ms-pr{display:flex;align-items:center;gap:14px;padding:14px 16px;text-decoration:none;color:var(--txt,#0f172a)}' +
    '.ms-pr:active{background:var(--c-surface,#f4f6f9)}' +
    '.ms-pr>svg:first-child{width:26px;height:26px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;align-self:flex-start;margin-top:2px}' +
    '.ms-pr div{flex:1;min-width:0}' +
    '.ms-pr b{display:block;font-size:16px;font-weight:800}' +
    '.ms-pr p{font-size:13.5px;line-height:1.4;color:var(--txt,#0f172a);margin-top:2px;font-weight:500}' +
    '.ms-pr small{display:block;font-size:12.5px;color:var(--sub,#6b7280);margin-top:3px;font-weight:600}' +
    '.ms-pr .ms-chev{width:20px;height:20px;flex-shrink:0;fill:none;stroke:var(--mute,#9ca3af);stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}' +
    /* academy */
    '.ms-chips{display:flex;gap:8px;overflow-x:auto;padding:12px 16px 0;scrollbar-width:none}' +
    '.ms-chips::-webkit-scrollbar{display:none}' +
    '.ms-chips button{flex:0 0 auto;border:1px solid var(--border2,var(--border,#eaedf2));background:var(--card,#fff);color:var(--txt,#0f172a);font:inherit;font-size:13px;font-weight:700;padding:8px 15px;border-radius:99px;cursor:pointer}' +
    '.ms-chips button.on{background:var(--txt,#0f172a);color:var(--bg,#fff);border-color:var(--txt,#0f172a)}' +
    '.ms-ac{flex:0 0 46%;max-width:200px;aspect-ratio:9/14;border-radius:18px;position:relative;overflow:hidden;color:#fff;border:0;padding:14px;text-align:left;font:inherit;cursor:pointer;display:flex;flex-direction:column;justify-content:flex-end}' +
    '.ms-ac::before{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 35%,rgba(0,0,0,.55))}' +
    '.ms-ac::after{content:"";position:absolute;right:-30px;top:-30px;width:130px;height:130px;border-radius:50%;background:rgba(255,255,255,.14)}' +
    '.ms-ac-t{position:absolute;top:12px;left:12px;z-index:1;font-size:10.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;padding:4px 9px;border-radius:99px;background:rgba(0,0,0,.28)}' +
    '.ms-ac-i{position:absolute;top:52px;left:14px;z-index:1;width:46px;height:46px;border-radius:14px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center}' +
    '.ms-ac-i svg{width:24px;height:24px;fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.ms-ac b{position:relative;z-index:1;font-size:18px;font-weight:900;line-height:1.2}' +
    '.ms-ac small{position:relative;z-index:1;font-size:11.5px;font-weight:700;opacity:.9;margin-top:6px}' +
    /* sheet */
    '.ms-ov{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2000;opacity:0;pointer-events:none;transition:.2s}' +
    '.ms-ov.on{opacity:1;pointer-events:auto}' +
    '.ms-sh{position:fixed;left:0;right:0;bottom:0;z-index:2001;background:var(--card,#fff);color:var(--txt,#0f172a);border-radius:22px 22px 0 0;padding:20px 20px 28px;max-width:560px;margin:0 auto;transform:translateY(105%);transition:transform .25s cubic-bezier(.2,.8,.2,1)}' +
    '.ms-sh.on{transform:none}' +
    '.ms-sh .g{width:42px;height:4px;border-radius:4px;background:var(--border2,var(--border,#d6dbe3));margin:-8px auto 14px}' +
    '.ms-sh .c{font-size:10.5px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;color:var(--mute,#9ca3af)}' +
    '.ms-sh h3{font-size:20px;font-weight:900;margin-top:4px;line-height:1.25}' +
    '.ms-sh p{font-size:14px;line-height:1.6;color:var(--sub,#6b7280);margin-top:8px}' +
    '.ms-sh .t{margin-top:14px;padding:11px 13px;border-radius:12px;background:var(--c-tonal,#eef2ff);font-size:13.5px;line-height:1.5}' +
    '.ms-sh .t b{color:var(--p,#4f46e5)}' +
    '.ms-sh button{margin-top:16px;width:100%;border:0;border-radius:12px;padding:13px;font:inherit;font-size:14px;font-weight:800;background:var(--txt,#0f172a);color:var(--bg,#fff);cursor:pointer}';

  var st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  var P = {
    plus: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>',
    chart: '<svg viewBox="0 0 24 24"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>',
    wallet: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h13v4"/><path d="M3 7v11a2 2 0 002 2h16V9H5a2 2 0 01-2-2z"/><circle cx="17" cy="14.5" r="1"/></svg>',
    chat: '<svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>',
    bulb: '<svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0012 3z"/></svg>',
    flame: '<svg viewBox="0 0 24 24"><path d="M12 22c4.4 0 8-3.1 8-7 0-3-2-5-3-7-.5 2-2 3-2 3 .5-3-1-6-3-8-1 3 0 5-2 7-2 2-3 3-3 5 0 3.6 2.2 7 5 7z"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>',
    share: '<svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
    users: '<svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>',
    gift: '<svg viewBox="0 0 24 24"><path d="M20 12v10H4V12M2 7h20v5H2zM12 22V7"/><path d="M12 7H7.5a2.5 2.5 0 010-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 000-5C13 2 12 7 12 7z"/></svg>',
    chev: '<svg class="ms-chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  var BG = {
    indigo: 'linear-gradient(135deg,#818cf8,#4f46e5)', violet: 'linear-gradient(135deg,#a78bfa,#6d28d9)',
    sky: 'linear-gradient(135deg,#38bdf8,#0284c7)', orange: 'linear-gradient(135deg,#fb923c,#ea580c)',
    pink: 'linear-gradient(135deg,#f472b6,#db2777)', blue: 'linear-gradient(135deg,#60a5fa,#2563eb)',
    green: 'linear-gradient(135deg,#34d399,#059669)', cyan: 'linear-gradient(135deg,#22d3ee,#0891b2)',
    forest: 'linear-gradient(135deg,#14532d,#166534 55%,#15803d)', night: 'linear-gradient(135deg,#1e1b4b,#4338ca)'
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ico(k) { return P[k] || k || ''; }

  var DKEY = 'msb_studio_dismissed_v1';
  function dismissed() { try { return JSON.parse(localStorage.getItem(DKEY)) || []; } catch (e) { return []; } }
  function dismiss(id) { try { var d = dismissed(); if (d.indexOf(id) < 0) d.push(id); localStorage.setItem(DKEY, JSON.stringify(d)); } catch (e) {} }

  var API = {
    P: P, BG: BG,

    tools: function (items) {
      return '<div class="ms-tiles">' + items.map(function (t) {
        return '<a class="ms-tile' + (t.wide ? ' wide' : '') + '" href="' + esc(t.href) + '">' + ico(t.ico) + '<span>' + esc(t.label) + '</span>' + (t.badge ? '<i>' + esc(t.badge) + '</i>' : '') + '</a>';
      }).join('') + '</div>';
    },

    banners: function (items) {
      return '<div class="ms-row" data-ms-banners>' + items.map(function (b) {
        return '<a class="ms-ban" href="' + esc(b.href) + '" style="background:' + (BG[b.bg] || b.bg || BG.indigo) + '"><b>' + esc(b.title) + '</b><p>' + esc(b.sub) + '</p>' + (b.cta ? '<em>' + esc(b.cta) + '</em>' : '') + '</a>';
      }).join('') + '</div><div class="ms-dots">' + items.map(function (_, i) { return '<i' + (i ? '' : ' class="on"') + '></i>'; }).join('') + '</div>';
    },

    updates: function (title, seeAll, items) {
      var gone = dismissed();
      var list = items.filter(function (u) { return gone.indexOf(u.id) < 0; });
      if (!list.length) return '';
      return '<div class="ms-h"><b>' + esc(title) + '</b>' + (seeAll ? '<a href="' + esc(seeAll) + '">See all</a>' : '') + '</div>' +
        '<div class="ms-row">' + list.map(function (u) {
          return '<a class="ms-upd" href="' + esc(u.href) + '" data-id="' + esc(u.id) + '">' + ico(u.ico) +
            '<button type="button" class="ms-x" aria-label="Dismiss">' + P.x + '</button><b>' + esc(u.title) + '</b><p>' + esc(u.body) + '</p></a>';
        }).join('') + '</div>';
    },

    programmes: function (title, items) {
      return '<div class="ms-h"><b>' + esc(title) + '</b></div><div class="ms-prog">' + items.map(function (r) {
        if (r.soon) {   /* not available yet: plain row, no link, no chevron */
          return '<div class="ms-pr" style="cursor:default">' + ico(r.ico) + '<div><b>' + esc(r.title) + '</b><p>' + esc(r.body) + '</p>' +
            (r.meta ? '<small>' + esc(r.meta) + '</small>' : '') + '</div></div>';
        }
        return '<a class="ms-pr" href="' + esc(r.href) + '">' + ico(r.ico) + '<div><b>' + esc(r.title) + '</b><p>' + esc(r.body) + '</p>' +
          (r.meta ? '<small>' + esc(r.meta) + '</small>' : '') + '</div>' + P.chev + '</a>';
      }).join('') + '</div>';
    },

    academy: function (title, sub, items) {
      var cats = ['All']; items.forEach(function (t) { if (cats.indexOf(t.cat) < 0) cats.push(t.cat); });
      window.__msAcademy = items;
      return '<div class="ms-h"><b>' + esc(title) + '</b></div>' + (sub ? '<div class="ms-sub">' + esc(sub) + '</div>' : '') +
        '<div class="ms-chips" data-ms-chips>' + cats.map(function (c, i) { return '<button type="button" data-c="' + esc(c) + '"' + (i ? '' : ' class="on"') + '>' + esc(c) + '</button>'; }).join('') + '</div>' +
        '<div class="ms-row" data-ms-academy>' + items.map(function (t, i) {
          return '<button type="button" class="ms-ac" data-i="' + i + '" data-cat="' + esc(t.cat) + '" style="background:' + (BG[t.bg] || t.bg || BG.indigo) + '">' +
            '<span class="ms-ac-t">' + esc(t.cat) + '</span><span class="ms-ac-i">' + ico(t.ico) + '</span><b>' + esc(t.title) + '</b><small>Tap to read</small></button>';
        }).join('') + '</div>';
    },

    wire: function (root) {
      root = root || document;
      /* banner dots */
      root.querySelectorAll('[data-ms-banners]').forEach(function (row) {
        if (row.__w) return; row.__w = 1;
        var dots = row.nextElementSibling ? row.nextElementSibling.querySelectorAll('i') : [];
        row.addEventListener('scroll', function () {
          var first = row.firstElementChild; if (!first) return;
          var step = first.getBoundingClientRect().width + 12;
          var i = Math.max(0, Math.min(dots.length - 1, Math.round(row.scrollLeft / step)));
          dots.forEach(function (d, k) { d.classList.toggle('on', k === i); });
        }, { passive: true });
        /* gentle auto-advance, stops as soon as the person touches it */
        var n = row.children.length, k = 0, timer = null;
        function stop() { if (timer) { clearInterval(timer); timer = null; } }
        if (n > 1) {
          timer = setInterval(function () {
            k = (k + 1) % n;
            row.scrollTo({ left: k * (row.firstElementChild.getBoundingClientRect().width + 12), behavior: 'smooth' });
          }, 5000);
          ['touchstart', 'pointerdown', 'wheel'].forEach(function (ev) { row.addEventListener(ev, stop, { passive: true, once: true }); });
        }
      });
      /* dismiss update cards */
      root.querySelectorAll('.ms-upd .ms-x').forEach(function (b) {
        if (b.__w) return; b.__w = 1;
        b.addEventListener('click', function (e) {
          e.preventDefault(); e.stopPropagation();
          var card = b.closest('.ms-upd'); dismiss(card.getAttribute('data-id'));
          var row = card.parentElement; card.remove();
          if (!row.children.length) { var h = row.previousElementSibling; row.remove(); if (h && h.classList.contains('ms-h')) h.remove(); }
        });
      });
      /* academy chips + sheet */
      root.querySelectorAll('[data-ms-chips]').forEach(function (chips) {
        if (chips.__w) return; chips.__w = 1;
        var row = chips.nextElementSibling;
        chips.addEventListener('click', function (e) {
          var b = e.target.closest('button'); if (!b) return;
          chips.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
          row.querySelectorAll('.ms-ac').forEach(function (c) { c.style.display = (b.dataset.c === 'All' || c.dataset.cat === b.dataset.c) ? '' : 'none'; });
          row.scrollTo({ left: 0 });
        });
        row.addEventListener('click', function (e) {
          var c = e.target.closest('.ms-ac'); if (!c) return;
          openSheet((window.__msAcademy || [])[Number(c.dataset.i)]);
        });
      });
    }
  };

  var ov, sh;
  function openSheet(t) {
    if (!t) return;
    if (!ov) {
      ov = document.createElement('div'); ov.className = 'ms-ov';
      sh = document.createElement('div'); sh.className = 'ms-sh';
      document.body.appendChild(ov); document.body.appendChild(sh);
      ov.addEventListener('click', closeSheet);
    }
    sh.innerHTML = '<div class="g"></div><div class="c">' + esc(t.cat) + '</div><h3>' + esc(t.title) + '</h3><p>' + esc(t.body) + '</p>' +
      (t.tryit ? '<div class="t"><b>Try this:</b> ' + esc(t.tryit) + '</div>' : '') + '<button type="button">Got it</button>';
    sh.querySelector('button').addEventListener('click', closeSheet);
    requestAnimationFrame(function () { ov.classList.add('on'); sh.classList.add('on'); });
  }
  function closeSheet() { if (ov) { ov.classList.remove('on'); sh.classList.remove('on'); } }

  window.MSBStudio = API;
})();
