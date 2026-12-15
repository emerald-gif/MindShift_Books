// public/notifications.js
//
// Single shared implementation of the notification bell + panel, used by
// every article-ecosystem page that has the acct-nav-slot header (articles,
// article-read, profile, and any future page that gets the shared header).
// Previously this ~150-line system was pasted into articles.html only —
// which is exactly the "scattered" problem to avoid: one page had a working
// bell, the rest had none. Now there's exactly one copy; every page just
// calls initNotificationUI() and wires two lines into its own auth listener.
//
// Usage (inside a page's own <script type="module">, which already has its
// own `db` and already imported these exact Firestore functions for its own
// use — passed in here rather than re-imported, so there's only ever one
// Firestore SDK import per page):
//
//   import { initNotificationUI } from '/notifications.js';
//   const notif = initNotificationUI({
//     db,
//     getCurrentUser: () => currentUser,
//     getMyProfile:   () => myProfile,
//     fs: { collection, query, where, onSnapshot, getDocs, getCountFromServer, orderBy, limit, addDoc, writeBatch, serverTimestamp }
//   });
//
//   onAuthStateChanged(auth, user => {
//     if (user) notif.initNotifications(user.uid);
//     else notif.clearNotifications();
//   });
//
//   // wherever a like actually happens on that page:
//   notif.notifyArticleLike(article);
//
// The bell markup itself (<div class="notif-wrap" id="notifWrap">...) still
// lives in each page's shared header block, same as before — this module
// only injects the CSS and the slide-in panel, and wires the behavior.

let cssInjected = false;
let panelInjected = false;

function injectStylesOnce() {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.notif-wrap{position:relative;flex-shrink:0}
.notif-badge{position:absolute;top:2px;right:2px;background:linear-gradient(135deg,#f43f5e,#ef4444);color:#fff;font-size:10px;font-weight:800;min-width:17px;height:17px;border-radius:99px;display:none;align-items:center;justify-content:center;padding:0 4px;border:2px solid var(--c-bg,#fff);line-height:1;pointer-events:none;box-shadow:0 2px 6px rgba(239,68,68,.4);animation:nbadgepop .35s cubic-bezier(.34,1.56,.64,1)}
@keyframes nbadgepop{0%{transform:scale(0)}100%{transform:scale(1)}}

.notif-sheet{position:fixed;inset:0;z-index:2500;background:var(--bg,#f8fafc);display:flex;flex-direction:column;overflow:hidden;transform:translateX(100%);transition:transform .32s cubic-bezier(.32,0,.15,1);visibility:hidden}
.notif-sheet.on{transform:none;visibility:visible}

.notif-sheet-top{display:flex;align-items:center;gap:12px;padding:calc(12px + env(safe-area-inset-top,0px)) 16px 12px;flex-shrink:0;background:rgba(var(--glass-rgb,255,255,255),.88);-webkit-backdrop-filter:saturate(180%) blur(14px);backdrop-filter:saturate(180%) blur(14px);border-bottom:1px solid rgba(15,23,42,.06);position:relative;z-index:2}
.notif-back-btn{width:38px;height:38px;border-radius:50%;background:var(--c-surface,#f1f5f9);border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--txt,#0f172a);flex-shrink:0;transition:background .15s,transform .15s}
.notif-back-btn:active{transform:scale(.92);background:var(--c-surface,#e2e8f0)}
.notif-sheet-titles{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.notif-sheet-title{font-size:19px;font-weight:900;color:var(--txt,#0f172a);letter-spacing:-.3px;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.notif-sheet-sub{font-size:12px;font-weight:700;color:var(--p,#4f46e5);display:none}
.notif-mark-all-btn{width:38px;height:38px;color:var(--p,#4f46e5);background:var(--c-tonal,#eef2ff);border:none;cursor:pointer;padding:0;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s,transform .15s}
.notif-mark-all-btn:hover{background:var(--c-tonal2,#e0e7ff)}
.notif-mark-all-btn:active{transform:scale(.95)}

.notif-list{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:4px 0 calc(28px + env(safe-area-inset-bottom,0px));overscroll-behavior:contain}
.notif-group-label{font-size:11.5px;font-weight:800;letter-spacing:.7px;text-transform:uppercase;color:var(--mute,#94a3b8);padding:18px 20px 8px}

.notif-empty{text-align:center;padding:72px 32px 40px}
.notif-empty-ico{width:84px;height:84px;margin:0 auto 18px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:linear-gradient(135deg,var(--c-surface,#eef2ff),var(--c-tonal,#e0f2fe));box-shadow:0 8px 24px rgba(79,70,229,.12)}
.notif-empty-ico svg{stroke:var(--p,#4f46e5)!important}
.notif-empty-ttl{font-size:17px;font-weight:900;color:var(--txt,#0f172a);margin-bottom:8px;letter-spacing:-.2px}
.notif-empty-sub{font-size:13.5px;color:var(--mute,#94a3b8);line-height:1.65;max-width:280px;margin:0 auto}

.notif-item{display:flex;align-items:flex-start;gap:13px;margin:4px 12px;padding:13px 14px;cursor:pointer;transition:background .15s,transform .15s,box-shadow .15s;position:relative;background:var(--c-bg,#fff);border-radius:16px;border:1px solid rgba(15,23,42,.05);animation:nitemin .35s ease both;-webkit-tap-highlight-color:transparent}
.notif-item:active{transform:scale(.985);background:var(--c-bg2,#f8fafc)}
.notif-item.unread{background:linear-gradient(rgba(79,70,229,.05),rgba(79,70,229,.05)),var(--c-bg,#fff)}
@keyframes nitemin{0%{opacity:0;transform:translateY(8px)}100%{opacity:1;transform:none}}

.notif-unread-dot{position:absolute;top:17px;right:15px;width:8px;height:8px;border-radius:50%;background:var(--p,#4f46e5)}
.notif-unread-dot.invisible{display:none}

.notif-lead{position:relative;flex-shrink:0}
.notif-av{width:46px;height:46px;border-radius:50%;background:var(--g,linear-gradient(90deg,#4f46e5,#06b6d4));display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:800;color:#fff;flex-shrink:0;overflow:hidden;border:2px solid var(--c-bg,#fff);box-shadow:0 1px 4px rgba(15,23,42,.12)}
.notif-av img{width:100%;height:100%;object-fit:cover;display:block}
.notif-av-stack{display:flex;flex-shrink:0;width:62px;height:46px;position:relative}
.notif-av-stack .notif-av-stacked{position:absolute;top:6px;width:34px;height:34px;border:2px solid var(--c-bg,#fff);font-size:13px}
.notif-av-stack .notif-av-stacked:nth-child(1){left:28px;z-index:3}
.notif-av-stack .notif-av-stacked:nth-child(2){left:14px;z-index:2}
.notif-av-stack .notif-av-stacked:nth-child(3){left:0;z-index:1}

.notif-type{position:absolute;right:-3px;bottom:-3px;width:21px;height:21px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:2px solid var(--c-bg,#fff);color:#fff;z-index:5}
.notif-type svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.notif-type.like{background:#ef4444}.notif-type.like svg{fill:currentColor;stroke:none}
.notif-type.follow{background:#4f46e5}
.notif-type.comment{background:#0ea5e9}
.notif-type.repost{background:#10b981}
.notif-type.ok{background:#10b981}
.notif-type.warn{background:#f59e0b}
.notif-type.info{background:#64748b}
.notif-type.mention{background:#7c3aed}
.notif-snip{color:var(--c-sub2,#64748b)}
.notif-item.unread .notif-snip{color:var(--c-sub,#475569)}

.notif-body{flex:1;min-width:0;padding-top:1px;padding-right:14px}
.notif-msg{font-size:14px;color:var(--c-sub,#334155);line-height:1.5;word-wrap:break-word;overflow-wrap:anywhere}
.notif-msg strong{font-weight:800;color:var(--txt,#0f172a)}
.notif-item.unread .notif-msg{color:var(--txt,#0f172a)}
.notif-time{font-size:11.5px;color:var(--mute,#94a3b8);margin-top:4px;font-weight:700}
.notif-cta{display:inline-block;margin-top:9px;background:linear-gradient(135deg,#4f46e5,#6366f1);color:#fff;border:none;padding:8px 16px;border-radius:99px;font-size:12.5px;font-weight:800;cursor:pointer;box-shadow:0 4px 14px rgba(79,70,229,.28);font-family:inherit}
.notif-cta:active{transform:scale(.97)}

.notif-spinner-wrap{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:48px;gap:12px;color:var(--mute,#9ca3af);font-size:13px;font-weight:600}
.notif-spinner{width:26px;height:26px;border:3px solid var(--border2,#e2e8f0);border-top-color:var(--p,#4f46e5);border-radius:50%;animation:nspin .7s linear infinite}
@keyframes nspin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}

.notif-skel{display:flex;gap:13px;margin:4px 12px;padding:14px;background:var(--c-bg,#fff);border-radius:16px;border:1px solid rgba(15,23,42,.05)}
.notif-skel-av,.notif-skel-l1,.notif-skel-l2{background:linear-gradient(90deg,var(--c-surface,#eef2f7) 25%,var(--c-bg,#f8fafc) 50%,var(--c-surface,#eef2f7) 75%);background-size:200% 100%;animation:nshimmer 1.3s linear infinite}
.notif-skel-av{width:46px;height:46px;border-radius:50%;flex-shrink:0}
.notif-skel-lines{flex:1;display:flex;flex-direction:column;gap:9px;padding-top:6px}
.notif-skel-l1{height:11px;border-radius:6px;width:88%}
.notif-skel-l2{height:9px;border-radius:6px;width:34%}
@keyframes nshimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}

.notif-filter-bar{flex-shrink:0;display:flex;align-items:center;min-width:0}
.notif-filter-btn{display:inline-flex;align-items:center;gap:7px;max-width:100%;padding:8px 12px 8px 14px;border-radius:99px;border:0;background:var(--g,linear-gradient(90deg,#4f46e5,#06b6d4));color:#fff;box-shadow:0 4px 12px -4px rgba(79,70,229,.55);font-family:inherit;font-size:13.5px;font-weight:700;cursor:pointer;transition:background .15s,transform .15s,border-color .15s;-webkit-tap-highlight-color:transparent}
.notif-filter-btn:active{transform:scale(.96)}
.notif-filter-btn-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:112px}
.notif-filter-btn svg{flex-shrink:0;transition:transform .2s}
.notif-filter-btn.open svg{transform:rotate(180deg)}

.notif-fback{position:absolute;inset:0;z-index:10;background:rgba(15,23,42,.45);opacity:0;visibility:hidden;transition:opacity .25s,visibility .25s}
.notif-fback.on{opacity:1;visibility:visible}
.notif-fsheet{position:absolute;left:0;right:0;bottom:0;z-index:11;background:var(--c-bg,#fff);border-radius:22px 22px 0 0;padding:8px 16px calc(16px + env(safe-area-inset-bottom,0px));transform:translateY(100%);visibility:hidden;transition:transform .3s cubic-bezier(.32,0,.15,1),visibility .3s;box-shadow:0 -10px 40px rgba(15,23,42,.18)}
.notif-fsheet.on{transform:none;visibility:visible}
.notif-fgrab{width:38px;height:4px;border-radius:99px;background:rgba(15,23,42,.15);margin:4px auto 12px}
.notif-ftitle{display:block;font-size:16px;font-weight:900;color:var(--txt,#0f172a);padding:0 8px 6px;letter-spacing:-.2px}
.notif-frow{display:flex;align-items:center;gap:12px;width:100%;padding:11px 8px;border:none;background:none;font-family:inherit;cursor:pointer;border-radius:14px;text-align:left;color:var(--txt,#0f172a);-webkit-tap-highlight-color:transparent;transition:background .15s}
.notif-frow:active{background:var(--c-surface,#f1f5f9)}
.notif-fico{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;background:#64748b}
.notif-fico svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.notif-fico.like{background:#ef4444}.notif-fico.mention{background:#7c3aed}.notif-fico.comment{background:#0ea5e9}.notif-fico.repost{background:#10b981}.notif-fico.follow{background:#4f46e5}.notif-fico.info{background:#64748b}
.notif-fico.all{background:var(--p,#4f46e5)}
.notif-flabel{flex:1;font-size:14.5px;font-weight:700}
.notif-fcount{font-size:11px;font-weight:800;background:var(--p,#4f46e5);color:#fff;border-radius:99px;padding:2px 8px;line-height:1.4}
.notif-fcheck{width:22px;height:22px;border-radius:7px;border:2px solid var(--border2,#cbd5e1);display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s,border-color .15s}
.notif-fcheck svg{width:13px;height:13px;stroke:#fff;fill:none;stroke-width:3.2;stroke-linecap:round;stroke-linejoin:round;opacity:0;transition:opacity .15s}
.notif-frow.on .notif-fcheck{background:var(--p,#4f46e5);border-color:var(--p,#4f46e5)}
.notif-frow.on .notif-fcheck svg{opacity:1}
.notif-fdone{width:100%;margin-top:10px;padding:13px;border:none;border-radius:14px;background:linear-gradient(135deg,#4f46e5,#6366f1);color:#fff;font-family:inherit;font-size:14px;font-weight:800;cursor:pointer;box-shadow:0 4px 14px rgba(79,70,229,.28)}
.notif-fdone:active{transform:scale(.98)}

/* first-time tour: blurred + dimmed page, one spotlight, a card with an arrow (same look as Messages) */
.ntour{position:fixed;inset:0;z-index:2700;touch-action:none;-webkit-tap-highlight-color:transparent;overflow:hidden}
.ntour-p{position:absolute;display:block;background:rgba(15,23,42,.58);-webkit-backdrop-filter:blur(5px);backdrop-filter:blur(5px);transition:top .3s ease,left .3s ease,width .3s ease,height .3s ease}
.ntour-ring{position:absolute;border-radius:16px;pointer-events:auto;box-shadow:0 0 0 2px #fff,0 0 0 6px rgba(129,140,248,.6);transition:top .3s ease,left .3s ease,width .3s ease,height .3s ease,opacity .2s;animation:ntourPulse 1.6s ease-in-out infinite}
@keyframes ntourPulse{0%,100%{box-shadow:0 0 0 2px #fff,0 0 0 6px rgba(129,140,248,.6)}50%{box-shadow:0 0 0 2px #fff,0 0 0 10px rgba(129,140,248,.25)}}
.ntour-card{position:absolute;background:var(--c-bg,#fff);border-radius:20px;padding:18px 18px 14px;box-shadow:0 20px 56px rgba(15,23,42,.4);transition:top .3s ease,left .3s ease}
.ntour-arrow{position:absolute;width:16px;height:16px;background:var(--c-bg,#fff);border-radius:4px;transform:rotate(45deg)}
.ntour-arrow.up{top:-7px}.ntour-arrow.down{bottom:-7px}.ntour-arrow.none{display:none}
.ntour-t{font-size:17px;font-weight:800;color:var(--txt,#0f172a);margin:0 0 6px;letter-spacing:-.2px}
.ntour-x{font-size:14.5px;line-height:1.48;color:var(--sub,#475569);margin:0}
.ntour-foot{display:flex;align-items:center;justify-content:space-between;margin-top:16px;gap:10px}
.ntour-dots{display:flex;gap:5px}
.ntour-dots i{width:6px;height:6px;border-radius:99px;background:var(--c-line2,#d6dbe6);transition:all .2s}
.ntour-dots i.on{width:18px;background:var(--p,#4f46e5)}
.ntour-btns{display:flex;align-items:center;gap:6px}
.ntour-skip{padding:9px 12px;font:inherit;font-size:14px;font-weight:700;color:var(--mute,#94a3b8);background:none;border:0;cursor:pointer}
.ntour-next{padding:10px 20px;font:inherit;font-size:14.5px;font-weight:800;color:#fff;background:var(--g,linear-gradient(90deg,#4f46e5,#06b6d4));border:0;border-radius:99px;cursor:pointer;box-shadow:0 4px 14px rgba(79,70,229,.3)}
@media (prefers-reduced-motion:reduce){.ntour-p,.ntour-ring,.ntour-card{transition:none}.ntour-ring{animation:none}}

@media (min-width:720px){
  .notif-sheet{left:auto;width:440px;box-shadow:-12px 0 40px rgba(15,23,42,.14)}
}
@media (prefers-reduced-motion:reduce){
  .notif-item,.notif-badge{animation:none}
  .notif-sheet,.notif-fsheet,.notif-fback{transition:none}
}
`;
  document.head.appendChild(style);
}

function injectPanelOnce() {
  if (panelInjected) return;
  panelInjected = true;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
<div class="notif-sheet" id="notifSheet">
  <div class="notif-sheet-top">
    <button class="notif-back-btn" onclick="closeNotifPanel()" aria-label="Back"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg></button>
    <div class="notif-sheet-titles">
      <span class="notif-sheet-title">Notifications</span>
      <span class="notif-sheet-sub" id="notifSheetSub"></span>
    </div>
    <div class="notif-filter-bar" id="notifFilterBar" style="display:none">
      <button type="button" class="notif-filter-btn" id="notifFilterBtn" onclick="openNotifFilter()" aria-haspopup="dialog" aria-expanded="false"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="18" x2="14" y2="18"/></svg><span class="notif-filter-btn-label" id="notifFilterLabel">All</span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></button>
    </div>
    <button class="notif-mark-all-btn" id="notifMarkAllBtn" onclick="markAllRead()" style="display:none" aria-label="Mark all read" title="Mark all read"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg></button>
  </div>
  <div class="notif-list" id="notifList">
    <div class="notif-empty"><div class="notif-empty-ico"><svg width="38" height="38" fill="none" viewBox="0 0 24 24" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg></div><div class="notif-empty-ttl">You&#39;re all caught up</div><div class="notif-empty-sub">Likes, follows, comments and reposts on your work will show up here.</div></div>
  </div>
  <div class="notif-fback" id="notifFBack" onclick="closeNotifFilter()"></div>
  <div class="notif-fsheet" id="notifFSheet" role="dialog" aria-label="Filter notifications">
    <div class="notif-fgrab"></div>
    <span class="notif-ftitle">Show notifications</span>
    <div id="notifFRows"></div>
    <button type="button" class="notif-fdone" onclick="closeNotifFilter()">Done</button>
  </div>
</div>`;
  document.body.appendChild(wrap.firstElementChild);
}

// Notification text is written server-side, so any "₦2,000" in it is plain text.
// When the visitor is viewing in dollars (currency.js on the page), show the fixed
// $ voucher amount instead. A no-op on pages without currency.js or in naira mode.
function nMoney(s) {
  var C = window.MSBCurrency;
  if (!C || C.get() !== 'USD' || s == null) return s;
  return String(s).replace(/\u20A6\s?([\d,]+)/g, function (m, num) {
    var n = parseInt(num.replace(/,/g, ''), 10);
    return n ? C.fmt(n, { voucher: true, plain: n === 2000 }) : m;
  });
}
function nEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function nTrunc(s, n) { return s.length > n ? s.slice(0, n) + '…' : s; }
function nTimeAgo(ts) {
  if (!ts) return '';
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  const sec = (Date.now() - date.getTime()) / 1000;
  if (sec < 60) return 'just now';
  if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
  if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
  if (sec < 604800) return Math.floor(sec / 86400) + 'd ago';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
// Likes/follows/reposts pile up fast when something takes off — nobody
// wants 15 separate "X liked your post" rows. Grouped types render as
// "Alice liked your post" for one person, "Alice and Bob liked your post"
// for two, "Alice, Bob and 6 others liked your post" beyond that — using
// however many actor names the bucket actually has on hand (capped at 5,
// see upsertGrouped) plus the real total count for the "N others" part.
// Comments deliberately never go through this — a comment has real
// content worth seeing on its own line, collapsing it into a headcount
// would just hide the thing you'd actually want to read.
function actorListText(n) {
  const names = (Array.isArray(n.actorNames) && n.actorNames.length) ? n.actorNames : [n.actorName || 'Someone'];
  const total = n.totalCount || names.length;
  if (total <= 1) return `<strong>${nEsc(names[0] || 'Someone')}</strong>`;
  if (total === 2) return `<strong>${nEsc(names[0])}</strong> and <strong>${nEsc(names[1] || names[0])}</strong>`;
  const others = total - 2;
  return `<strong>${nEsc(names[0])}</strong>, <strong>${nEsc(names[1] || names[0])}</strong> and ${others} other${others === 1 ? '' : 's'}`;
}
// Only allow same-site relative paths ("/comment-manager"), never "//evil.com" or "javascript:".
function nSafeCtaUrl(u) {
  return (typeof u === 'string' && u.charAt(0) === '/' && u.charAt(1) !== '/' && u.indexOf('\\') === -1) ? u : '';
}
function notifMessage(n) {
  const name = actorListText(n);
  const title = n.targetTitle ? ` <strong>${nEsc(nTrunc(n.targetTitle, 45))}</strong>` : '';
  switch (n.type) {
    case 'follow':       return `${name} started following you`;
    case 'article_like': return `${name} liked your ${n.targetType==='post'?'post':'article'}${title}`;
    case 'comment_like': return `${name} liked your comment on${title}`;
    case 'new_comment':  return `${name} commented on your ${n.targetType==='post'?'post':'article'}${title}`;
    case 'comment_reply':return `${name} replied to your comment on${title}`;
    case 'mention':      return `${name} mentioned you in ${n.targetType==='article'?'an article':n.targetType==='comment'?'a comment':n.targetType==='repost'?'a repost':'a post'}${n.targetTitle ? `<span class="notif-snip">: “${nEsc(nTrunc(n.targetTitle, 60))}”</span>` : ''}`;
    case 'repost':       return `${name} reposted your ${n.targetType==='post'?'post':'article'}${title}`;
    case 'repost_quote': return `${name} reposted your ${n.targetType==='post'?'post':'article'} with a caption${title}`;
    case 'admin_message':    return `<strong>${nEsc(nMoney(n.title || 'Message from MindShift Books'))}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    case 'founding_creator_earned': case 'creator_badge_earned': return `<strong>${nEsc('You earned the Creator badge!')}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    case 'ebook_voucher_earned':    return `<strong>${nEsc(nMoney(n.title || 'Your voucher is ready'))}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    case 'feature_announcement':    return `<strong>${nEsc(n.title || 'New on MindShift Books')}</strong>${n.message ? ' — ' + nEsc(n.message) : ''}`;
    case 'article_approved': return `<strong>${nEsc(n.title || 'Your article was approved!')}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    case 'article_rejected': return `<strong>${nEsc(n.title || 'Article update')}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    case 'article_removed': case 'post_removed': return `<strong>${nEsc(n.title || 'Content removed')}</strong>${n.message ? ' — ' + nEsc(nMoney(n.message)) : ''}`;
    default:              return `${name} interacted with you`;
  }
}
// Small coloured badge on the avatar so the kind of notification reads at a glance.
const N_ICONS = {
  heart:   '<svg viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 000-7.78z"/></svg>',
  user:    '<svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>',
  comment: '<svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.4 8.4 0 01-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.4 8.4 0 013.8-.9h.5a8.5 8.5 0 018 8z"/></svg>',
  repost:  '<svg viewBox="0 0 24 24"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>',
  check:   '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
  alert:   '<svg viewBox="0 0 24 24"><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  at:      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/></svg>',
  bell:    '<svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>'
};
function nTypeBadge(type) {
  switch (type) {
    case 'article_like': case 'comment_like': return ['like', N_ICONS.heart];
    case 'follow':                            return ['follow', N_ICONS.user];
    case 'mention':                           return ['mention', N_ICONS.at];
    case 'new_comment': case 'comment_reply': return ['comment', N_ICONS.comment];
    case 'repost': case 'repost_quote':       return ['repost', N_ICONS.repost];
    case 'article_approved':                  return ['ok', N_ICONS.check];
    case 'founding_creator_earned': case 'creator_badge_earned': case 'ebook_voucher_earned': return ['ok', N_ICONS.check];
    case 'article_rejected': case 'article_removed': case 'post_removed': return ['warn', N_ICONS.alert];
    default:                                  return ['info', N_ICONS.bell];
  }
}
function nGroupLabel(ts) {
  if (!ts) return 'Earlier';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((startToday.getTime() - d.getTime()) / 86400000) + 1;
  if (d >= startToday) return 'Today';
  if (diffDays <= 1) return 'Yesterday';
  if (diffDays <= 7) return 'This week';
  return 'Earlier';
}
// Notification filters. Several raw types can live under one filter (a reply and a
// new comment are both "Comments", a post like and a comment like are both "Likes"; a plain repost and a quote repost are both
// "Reposts"). Empty selection = All.
const N_FILTERS = [
  { key: 'mention', label: 'Mentions', kind: 'mention', icon: 'at',      types: ['mention'] },
  { key: 'comment', label: 'Comments', kind: 'comment', icon: 'comment', types: ['new_comment', 'comment_reply'] },
  { key: 'repost',  label: 'Reposts',  kind: 'repost',  icon: 'repost',  types: ['repost', 'repost_quote'] },
  { key: 'like',    label: 'Likes',    kind: 'like',    icon: 'heart',   types: ['article_like', 'comment_like'] },
  { key: 'follow',  label: 'Follows',  kind: 'follow',  icon: 'user',    types: ['follow'] },
  { key: 'update',  label: 'Updates',  kind: 'info',    icon: 'bell',    types: ['admin_message', 'feature_announcement', 'founding_creator_earned', 'creator_badge_earned', 'ebook_voucher_earned', 'article_approved', 'article_rejected', 'article_removed', 'post_removed'] }
];
function buildNotifItem(id, n, idx) {
  const unread = !n.read, msg = notifMessage(n), time = nTimeAgo(n.lastAt || n.createdAt);
  const photos = Array.isArray(n.actorPhotos) ? n.actorPhotos.filter(Boolean) : [];
  let avHtml;
  if (photos.length > 1) {
    // Stacked avatars for a grouped bucket — most recent actor on top,
    // capped at 3 shown regardless of how many are actually in the bucket.
    const shown = photos.slice(-3).reverse();
    avHtml = `<div class="notif-av-stack">${shown.map(p => `<div class="notif-av notif-av-stacked"><img src="${nEsc(p)}" alt="" onerror="this.style.display='none'"></div>`).join('')}</div>`;
  } else {
    const init = (n.actorName || 'M').charAt(0).toUpperCase(); // system messages (no actor) show an M for MindShift
    const avInner = n.actorPhoto ? `<img src="${nEsc(n.actorPhoto)}" alt="" onerror="this.style.display='none'">`
      : n.type === 'ebook_voucher_earned' ? `<span style="font-size:20px">🎁</span>`
      : n.type === 'feature_announcement' ? `<span style="font-size:20px">✨</span>`
      : init;
    // a person with no photo gets the blank silhouette; MindShift system messages (no actor) keep their M
    const blank = !n.actorPhoto && n.actorName && n.type !== 'ebook_voucher_earned' && n.type !== 'feature_announcement';
    avHtml = `<div class="notif-av${blank ? ' msb-ph' : ''}">${avInner}</div>`;
  }
  const [kind, icon] = nTypeBadge(n.type);
  // Optional call-to-action button (feature announcements). Only same-site paths are allowed.
  const ctaHtml = (n.ctaLabel && nSafeCtaUrl(n.ctaUrl))
    ? `<button type="button" class="notif-cta" onclick="event.stopPropagation();handleNotifTap('${nEsc(id)}')">${nEsc(n.ctaLabel)}</button>` : '';
  const delay = Math.min(idx || 0, 12) * 25;
  return `<div class="notif-item ${unread ? 'unread' : ''}" style="animation-delay:${delay}ms" onclick="handleNotifTap('${nEsc(id)}')"><span class="notif-unread-dot ${unread ? '' : 'invisible'}"></span><div class="notif-lead">${avHtml}<span class="notif-type ${kind}">${icon}</span></div><div class="notif-body"><div class="notif-msg">${msg}</div>${ctaHtml}<div class="notif-time">${time}</div></div></div>`;
}
function buildNotifList(docs) {
  let last = '', idx = 0;
  return docs.map(d => {
    const data = d.data();
    const label = nGroupLabel(data.lastAt || data.createdAt);
    const head = label !== last ? `<div class="notif-group-label">${label}</div>` : '';
    last = label;
    return head + buildNotifItem(d.id, data, idx++);
  }).join('');
}
function notifSkeleton() {
  const row = '<div class="notif-skel"><div class="notif-skel-av"></div><div class="notif-skel-lines"><div class="notif-skel-l1"></div><div class="notif-skel-l2"></div></div></div>';
  return row.repeat(5);
}

import { retryRead } from '/resilient.js';

// Sends one "X mentioned you" notification per mentioned person. Standalone on purpose: the composer
// page has no bell/panel, so it can't use initNotificationUI. The doc id is deterministic
// (mention_<type>_<targetId>_<recipient>), so editing a post never notifies the same person twice —
// only people newly added to the post get a notification.
// targetType: 'post' | 'article' (mentioned in the content itself), 'repost' (mentioned in a repost caption —
// targetId is the quote-repost post id), or 'comment' (mentioned in a comment/reply — targetId is the post or
// article the comment lives on, commentId the comment, parentType 'post'|'article' tells the tap where to go).
// skipUids: people already getting a more specific notification for the same action (e.g. the author of the
// comment being replied to gets "replied to your comment") so nobody is notified twice.
// Tell the server a bell notification was just created so it can push the recipient (see server/push.js).
// Fire-and-forget: the server re-reads the notification, checks the recipient's switches, and trusts nothing from here.
export function msbPingPush(user, nid) {
  try {
    if (!user || !nid || typeof user.getIdToken !== 'function') return;
    user.getIdToken().then(t => fetch('/api/push/notify', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify({ nid: String(nid) })
    })).catch(() => {});
  } catch (e) {}
}
try { window.msbPingPush = msbPingPush; } catch (e) {}

export async function sendMentionNotifications({ db, fs, currentUser, profile, mentions, targetId, targetType, snippet, commentId, parentType, skipUids }) {
  const { doc, getDoc, setDoc, serverTimestamp } = fs;
  if (!currentUser || !targetId || !Array.isArray(mentions) || !mentions.length) return;
  const actorName = (profile && profile.name) || currentUser.displayName || 'Someone';
  const actorPhoto = (profile && profile.photo) || currentUser.photoURL || '';
  const actorUsername = (profile && profile.username) || '';
  const title = String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  await Promise.all(mentions.slice(0, 10).map(async m => {
    if (!m || !m.uid || m.uid === currentUser.uid || m.uid === 'official') return;   // the brand account isn't a user: its mentions show on /mindshift-profile
    if (Array.isArray(skipUids) && skipUids.indexOf(m.uid) !== -1) return;
    const id = `mention_${targetType || 'post'}_${commentId || targetId}_${m.uid}`;
    try {
      const ref = doc(db, 'notifications', id);
      if ((await getDoc(ref)).exists()) return;
      await setDoc(ref, {
        recipientUid: m.uid, type: 'mention', actorUid: currentUser.uid, actorName, actorPhoto, actorUsername,
        targetId, targetTitle: title, targetType: targetType || 'post',
        ...(targetType === 'comment' ? { commentId: commentId || null, parentType: parentType === 'article' ? 'article' : 'post' } : {}),
        read: false, createdAt: serverTimestamp(), lastAt: serverTimestamp()
      });
      msbPingPush(currentUser, id);
    } catch (e) { console.warn('mention notification failed for', m.uid, e && e.code); }
  }));
}

export function initNotificationUI({ db, getCurrentUser, getMyProfile, fs }) {
  injectStylesOnce();
  injectPanelOnce();

  const { collection, query, where, onSnapshot, getDocs, getCountFromServer, orderBy, limit, addDoc, writeBatch, serverTimestamp, doc, getDoc, setDoc, runTransaction } = fs;
  const notifCache = new Map();
  const activeFilters = new Set(); // keys from N_FILTERS; empty = All

  // Short-lived list cache: reopening the panel within a minute re-uses the list
  // already fetched (0 reads) instead of querying Firestore again. Expires on its
  // own, is dropped on sign-out, and is updated in place by markAllRead.
  const LIST_CACHE_MS = 60 * 1000;
  let listDocs = null, listUid = null, listAt = 0;
  // null = not known yet. Lets closing the panel skip the "mark all read" query
  // when we already know nothing is unread.
  let badgeCount = null, listUnread = null;
  let lastCountAt = 0; // when the badge count was last fetched, so returning to the page can refresh it (max once a minute)

  // Likes, follows, and reposts land in a shared 3-hour bucket per
  // (type, target-or-recipient) instead of one doc per event — see the
  // module-level notes above for the full reasoning. The window number is
  // just current-time-divided-by-3-hours, so two people acting near each
  // other compute the SAME bucket id independently, with no lookup query
  // needed to find "the open one".
  const GROUP_WINDOW_MS = 3 * 60 * 60 * 1000;
  function groupWindowIndex() { return Math.floor(Date.now() / GROUP_WINDOW_MS); }

  // Reads the bucket and decides, in one transaction, whether this actor is
  // starting it, joining it, or (if they already acted in this window)
  // being ignored — a like→unlike→like within the same window shouldn't
  // duplicate them in the list or re-open something they already caused.
  // Joining an existing bucket always sets read:false, even if the
  // recipient had already seen the earlier version — a new person showing
  // up is new information and deserves to resurface, not stay buried under
  // a dot they already dismissed.
  async function upsertGrouped(bucketId, info) {
    const ref = doc(db, 'notifications', bucketId);
    let created = false, changed = false;
    try {
      await runTransaction(db, async (tx) => {
        created = false; changed = false;
        const snap = await tx.get(ref);
        if (!snap.exists()) {
          created = true;
          tx.set(ref, {
            recipientUid: info.recipientUid, type: info.type,
            targetId: info.targetId || null, targetTitle: info.targetTitle || '', targetType: info.targetType || 'post',
            actorUid: info.actorUid, actorName: info.actorName, actorPhoto: info.actorPhoto, actorUsername: info.actorUsername || '',
            actorUids: [info.actorUid], actorNames: [info.actorName], actorPhotos: [info.actorPhoto],
            totalCount: 1, grouped: true,
            read: false, createdAt: serverTimestamp(), lastAt: serverTimestamp()
          });
          return;
        }
        const data = snap.data();
        const actorUids = Array.isArray(data.actorUids) ? data.actorUids : (data.actorUid ? [data.actorUid] : []);
        if (actorUids.includes(info.actorUid)) return; // already counted this person in this window
        changed = true;
        tx.update(ref, {
          actorUids: [...actorUids, info.actorUid].slice(-5),
          actorNames: [...(data.actorNames || [data.actorName]).filter(Boolean), info.actorName].slice(-5),
          actorPhotos: [...(data.actorPhotos || [data.actorPhoto]).filter(Boolean), info.actorPhoto].slice(-5),
          actorUid: info.actorUid, actorName: info.actorName, actorPhoto: info.actorPhoto, actorUsername: info.actorUsername || '',
          totalCount: (data.totalCount || actorUids.length || 1) + 1,
          read: false, lastAt: serverTimestamp()
        });
      });
      // New bucket → always ping. Another person joining an existing bucket → ping only for follows and reposts (each
      // person gets their own push); extra likes in the same window stay silent: one buzz per window.
      if (created || (changed && (info.type === 'follow' || info.type === 'repost' || info.type === 'repost_quote'))) msbPingPush(getCurrentUser(), bucketId);
    } catch (e) {}
  }

  function updateBadge(count) {
    badgeCount = count;
    const badge = document.getElementById('notifBadge');
    const wrap = document.getElementById('notifWrap');
    if (wrap) wrap.style.display = 'block';
    if (!badge) return;
    if (count > 0) { badge.textContent = count > 9 ? '9+' : String(count); badge.style.display = 'flex'; }
    else badge.style.display = 'none';
  }

  // Was a live onSnapshot query listener, re-attached from scratch on every
  // single page load (this is a multi-page site, not an SPA — the whole
  // module re-runs on every navigation). Firestore bills a fresh read for
  // every matching unread doc on that first snapshot, with an unbounded
  // query and zero benefit from "live" updates since the page unloads on
  // the next click anyway. Swapped for a single getCountFromServer() call:
  // one aggregation read per page load instead of one read per unread
  // notification, and no lingering listener to unsubscribe.
  function initNotifications(uid) {
    lastCountAt = Date.now();
    const q = query(collection(db, 'notifications'), where('recipientUid', '==', uid), where('read', '==', false));
    getCountFromServer(q).then(snap => updateBadge(snap.data().count)).catch(() => {});
  }

  // Coming back with the browser's back button can restore the page exactly as it was left (including a stale
  // badge) without re-running any code — recount in that case only.
  if (!window.__msbNotifPageshow) {
    window.__msbNotifPageshow = true;
    window.addEventListener('pageshow', e => {
      if (!e.persisted) return;
      const u = getCurrentUser(); if (!u) return;
      listAt = 0;
      initNotifications(u.uid);
    });
    // Coming back to the tab/app: the badge was only counted when the page loaded, so recount — but at most once
    // a minute, so flicking between apps can't pile up reads (each recount is one aggregation read).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const u = getCurrentUser(); if (!u || Date.now() - lastCountAt < 60 * 1000) return;
      initNotifications(u.uid);
    });
  }

  function clearNotifications() {
    listDocs = null; listUid = null; listAt = 0; badgeCount = null; listUnread = null;
    const badge = document.getElementById('notifBadge');
    if (badge) badge.style.display = 'none';
    const wrap = document.getElementById('notifWrap');
    if (wrap) wrap.style.display = 'none';
  }

  function renderList(docs) {
    const listEl = document.getElementById('notifList');
      if (!docs.length) {
        listEl.innerHTML = '<div class="notif-empty"><div class="notif-empty-ico"><svg width="38" height="38" fill="none" viewBox="0 0 24 24" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg></div><div class="notif-empty-ttl">You&#39;re all caught up</div><div class="notif-empty-sub">Likes, follows, comments and reposts on your work will show up here.</div></div>';
        const subE = document.getElementById('notifSheetSub'); if (subE) subE.style.display = 'none';
        document.getElementById('notifMarkAllBtn').style.display = 'none';
        const barE = document.getElementById('notifFilterBar'); if (barE) barE.style.display = 'none';
        listUnread = 0;
        return;
      }
      const unreadCount = docs.filter(d => !d.data().read).length;
      document.getElementById('notifMarkAllBtn').style.display = unreadCount ? 'flex' : 'none';
      const subEl = document.getElementById('notifSheetSub');
      if (subEl) { subEl.textContent = unreadCount + ' new'; subEl.style.display = unreadCount ? 'block' : 'none'; }
      listUnread = unreadCount;
      const bar = document.getElementById('notifFilterBar'); if (bar) bar.style.display = 'flex';
      updateFilterUI();
      const shown = filteredDocs(docs);
      listEl.innerHTML = shown.length ? buildNotifList(shown) : filteredEmptyHtml();
      ntourSoon();
  }

  // ----- filtering (client-side over the notifications already loaded) -----
  function filteredDocs(docs) {
    if (!activeFilters.size) return docs;
    const allowed = new Set();
    N_FILTERS.forEach(f => { if (activeFilters.has(f.key)) f.types.forEach(t => allowed.add(t)); });
    return docs.filter(d => allowed.has(d.data().type));
  }
  function filterLabel() {
    if (!activeFilters.size) return 'All';
    const labels = N_FILTERS.filter(f => activeFilters.has(f.key)).map(f => f.label);
    return labels.length === 1 ? labels[0] : labels.length + ' selected';
  }
  function filteredEmptyHtml() {
    const names = N_FILTERS.filter(f => activeFilters.has(f.key)).map(f => f.label.toLowerCase());
    const what = names.length === 1 ? names[0] : 'notifications of these kinds';
    const bell = N_ICONS.bell.replace('<svg viewBox="0 0 24 24">', '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">');
    return '<div class="notif-empty"><div class="notif-empty-ico">' + bell + '</div><div class="notif-empty-ttl">Nothing here yet</div><div class="notif-empty-sub">No ' + what + ' to show right now.</div><button type="button" onclick="setNotifFilter(\'all\')" style="margin-top:14px;background:var(--c-tonal,#eef2ff);color:var(--p,#4f46e5);border:none;padding:10px 22px;border-radius:99px;font-size:13px;font-weight:800;cursor:pointer;font-family:inherit">Show all</button></div>';
  }
  const N_CHECK = '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>';
  function renderFilterRows() {
    const rowsEl = document.getElementById('notifFRows'); if (!rowsEl) return;
    const unreadBy = {};
    (listDocs || []).forEach(d => {
      const n = d.data(); if (n.read) return;
      const f = N_FILTERS.find(x => x.types.indexOf(n.type) !== -1);
      if (f) unreadBy[f.key] = (unreadBy[f.key] || 0) + 1;
    });
    const row = (key, label, kind, icon, on, count) =>
      '<button type="button" class="notif-frow' + (on ? ' on' : '') + '" role="checkbox" aria-checked="' + on + '" onclick="setNotifFilter(\'' + key + '\')">' +
      '<span class="notif-fico ' + kind + '">' + icon + '</span><span class="notif-flabel">' + label + '</span>' +
      (count ? '<span class="notif-fcount">' + (count > 9 ? '9+' : count) + '</span>' : '') +
      '<span class="notif-fcheck">' + N_CHECK + '</span></button>';
    rowsEl.innerHTML = row('all', 'All', 'all', N_ICONS.bell, !activeFilters.size, 0) +
      N_FILTERS.map(f => row(f.key, f.label, f.kind, N_ICONS[f.icon], activeFilters.has(f.key), unreadBy[f.key] || 0)).join('');
  }
  function updateFilterUI() {
    const lbl = document.getElementById('notifFilterLabel'); if (lbl) lbl.textContent = filterLabel();
    const btn = document.getElementById('notifFilterBtn'); if (btn) btn.classList.toggle('active', activeFilters.size > 0);
    renderFilterRows();
  }
  window.openNotifFilter = function () {
    renderFilterRows();
    document.getElementById('notifFBack').classList.add('on');
    document.getElementById('notifFSheet').classList.add('on');
    const btn = document.getElementById('notifFilterBtn');
    if (btn) { btn.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); }
  };
  window.closeNotifFilter = function () {
    const back = document.getElementById('notifFBack'), sheet = document.getElementById('notifFSheet');
    if (back) back.classList.remove('on');
    if (sheet) sheet.classList.remove('on');
    const btn = document.getElementById('notifFilterBtn');
    if (btn) { btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
  };
  // 'all' clears every tick; any other key toggles. The list updates live behind the drawer.
  window.setNotifFilter = function (key) {
    if (key === 'all') activeFilters.clear();
    else if (activeFilters.has(key)) activeFilters.delete(key);
    else activeFilters.add(key);
    if (listDocs) renderList(listDocs);
    const listEl = document.getElementById('notifList'); if (listEl) listEl.scrollTop = 0;
  };

  // ----- first-time tour -----
  // Same idea as the Messages tour: shown once per person per device, the page behind goes blurred and dim, one
  // spot stays sharp with a ring, and "Continue" moves the spotlight on. Steps whose target isn't on screen are
  // skipped. It only starts once the list has rendered with at least one notification in it.
  const NTOUR_STEPS = [
    { title: 'Notifications just got an upgrade 👋', text: 'You can now filter what you see. Here’s a quick look around — about 10 seconds.' },
    { sel: '#notifFilterBtn', title: 'Filter your notifications', text: 'Tap here to choose what you want to see — mentions, comments, reposts, likes and more. Tick as many as you like.' },
    { sel: '.notif-item', title: 'Tap to open', text: 'Tap any notification to jump straight to it. Likes, follows and reposts are grouped so a busy post stays tidy.' },
    { sel: '#notifMarkAllBtn', title: 'Mark all read', text: 'Tap the check mark to clear all the new-notification dots in one go.' }
  ];
  let NTOUR = null;
  const ntourKey = uid => 'msb_ntour_v1_' + uid;
  function ntourSeen(uid) { try { return !!localStorage.getItem(ntourKey(uid)); } catch (e) { return true; } } // storage blocked → never nag
  function ntourTarget(st) {
    if (!st.sel) return null;
    const el = document.querySelector(st.sel); if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? el : null;
  }
  function ntourSoon() {
    const u = getCurrentUser();
    if (!u || NTOUR || ntourSeen(u.uid)) return;
    clearTimeout(ntourSoon.t);
    ntourSoon.t = setTimeout(() => {
      const sh = document.getElementById('notifSheet');
      if (NTOUR || !sh || !sh.classList.contains('on')) return; // panel was closed in the meantime
      startNotifTour();
    }, 800); // let the panel finish sliding in so the spotlight lands in the right place
  }
  function startNotifTour() {
    const u = getCurrentUser();
    if (NTOUR || !u) return;
    const steps = NTOUR_STEPS.filter(st => !st.sel || ntourTarget(st));
    if (steps.length < 2) return;
    try { localStorage.setItem(ntourKey(u.uid), '1'); } catch (e) {}
    const root = document.createElement('div');
    root.className = 'ntour'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Quick tour');
    root.innerHTML = '<i class="ntour-p"></i><i class="ntour-p"></i><i class="ntour-p"></i><i class="ntour-p"></i><div class="ntour-ring"></div>'
      + '<div class="ntour-card"><div class="ntour-arrow none"></div><h3 class="ntour-t"></h3><p class="ntour-x"></p>'
      + '<div class="ntour-foot"><div class="ntour-dots"></div><div class="ntour-btns"><button class="ntour-skip" type="button">Skip</button><button class="ntour-next" type="button">Continue</button></div></div></div>';
    document.body.appendChild(root);
    const T = NTOUR = { i: 0, end: null };
    const q = sel => root.querySelector(sel), P = root.querySelectorAll('.ntour-p'), ring = q('.ntour-ring'), card = q('.ntour-card'), arrow = q('.ntour-arrow');
    const end = () => {
      if (NTOUR !== T) return;
      NTOUR = null; root.remove();
      window.removeEventListener('resize', place); window.removeEventListener('popstate', end); document.removeEventListener('keydown', onKey, true);
    };
    T.end = end;
    const next = () => { if (T.i >= steps.length - 1) end(); else { T.i++; paint(); } };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); end(); }
      else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); next(); }
    };
    function place() {
      if (NTOUR !== T) return;
      const st = steps[T.i], el = ntourTarget(st), vw = innerWidth, vh = innerHeight, pad = 6;
      let x, y, w, h;
      if (el) { const r = el.getBoundingClientRect(); x = Math.max(0, r.left - pad); y = Math.max(0, r.top - pad); w = Math.min(vw - x, r.width + pad * 2); h = Math.min(vh - y, r.height + pad * 2); }
      else { x = vw / 2; y = vh / 2; w = 0; h = 0; } // no target (welcome step): everything is dimmed, the card sits in the middle
      const box = (n, l, t, ww, hh) => { n.style.left = l + 'px'; n.style.top = t + 'px'; n.style.width = Math.max(0, ww) + 'px'; n.style.height = Math.max(0, hh) + 'px'; };
      box(P[0], 0, 0, vw, y); box(P[1], 0, y + h, vw, vh - (y + h)); box(P[2], 0, y, x, h); box(P[3], x + w, y, vw - (x + w), h);
      box(ring, x, y, w, h); ring.style.opacity = el ? 1 : 0; ring.style.pointerEvents = el ? 'auto' : 'none';
      const cw = Math.min(340, vw - 32); card.style.width = cw + 'px';
      const ch = card.offsetHeight;
      let left, top;
      if (el) {
        const cx = x + w / 2, below = (vh - (y + h)) >= ch + 28; // below the spot if it fits, otherwise above it
        left = Math.min(Math.max(16, cx - cw / 2), vw - cw - 16);
        top = below ? y + h + 14 : y - ch - 14;
        arrow.className = 'ntour-arrow ' + (below ? 'up' : 'down');
        arrow.style.left = Math.min(Math.max(18, cx - left - 8), cw - 34) + 'px';
      } else {
        left = (vw - cw) / 2; top = (vh - ch) / 2; arrow.className = 'ntour-arrow none';
      }
      card.style.left = left + 'px'; card.style.top = Math.min(Math.max(12, top), Math.max(12, vh - ch - 12)) + 'px';
    }
    function paint() {
      const st = steps[T.i], last = T.i === steps.length - 1, el = ntourTarget(st);
      if (el) { try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {} }
      q('.ntour-t').textContent = st.title; q('.ntour-x').textContent = st.text;
      q('.ntour-dots').innerHTML = steps.map((_, k) => '<i class="' + (k === T.i ? 'on' : '') + '"></i>').join('');
      q('.ntour-next').textContent = last ? 'Got it' : 'Continue';
      q('.ntour-skip').hidden = last;
      place();
      requestAnimationFrame(place); // once more after the scroll above has settled
      try { q('.ntour-next').focus({ preventScroll: true }); } catch (_) {}
    }
    q('.ntour-next').onclick = next;
    q('.ntour-skip').onclick = end;
    window.addEventListener('resize', place); window.addEventListener('popstate', end); document.addEventListener('keydown', onKey, true);
    paint();
  }

  async function loadNotifications() {
    const currentUser = getCurrentUser();
    if (!currentUser) return;
    // Fresh enough? Show what we already have — no query, no skeleton flash.
    if (listDocs && listUid === currentUser.uid && Date.now() - listAt < LIST_CACHE_MS) {
      renderList(listDocs);
      return;
    }
    const listEl = document.getElementById('notifList');
    listEl.innerHTML = notifSkeleton();
    const barL = document.getElementById('notifFilterBar'); if (barL) barL.style.display = 'none';
    try {
      const q = query(collection(db, 'notifications'), where('recipientUid', '==', currentUser.uid), orderBy('lastAt', 'desc'), limit(40));
      // Timeout + retry: a dead connection used to leave this spinner forever.
      const snap = await retryRead(() => getDocs(q), { tries: 2, timeoutMs: 10000 });
      notifCache.clear();
      snap.docs.forEach(d => notifCache.set(d.id, d.data()));
      // Plain copies so the cache can be edited (marked read) without another read.
      listDocs = snap.docs.map(d => { const data = d.data(); return { id: d.id, data: () => data }; });
      listUid = currentUser.uid; listAt = Date.now();
      renderList(listDocs);
      // Free badge correction: the list was just fetched anyway. If it holds every notification (under the 40
      // limit) its unread count is exact; otherwise it can only raise a stale badge, never lower it.
      const loadedUnread = listDocs.filter(d => !d.data().read).length;
      updateBadge(snap.size < 40 ? loadedUnread : Math.max(badgeCount || 0, loadedUnread));
    } catch (e) {
      listEl.innerHTML = '<div class="notif-empty"><div class="notif-empty-ico"><svg width="44" height="44" fill="none" viewBox="0 0 24 24" stroke="#9ca3af" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m0 3.75h.008M10.29 3.86l-8.18 14.18A1.5 1.5 0 003.42 20.5h17.16a1.5 1.5 0 001.31-2.46L13.71 3.86a1.5 1.5 0 00-2.42 0z"/></svg></div><div class="notif-empty-ttl">Couldn&#39;t load</div><div class="notif-empty-sub">Check your connection and try again.</div><button onclick="retryNotifs()" style="margin-top:14px;background:linear-gradient(135deg,#4f46e5,#6366f1);color:#fff;border:none;padding:10px 24px;border-radius:99px;font-size:13px;font-weight:800;cursor:pointer;box-shadow:0 4px 14px rgba(79,70,229,.3)">Try again</button></div>';
    }
  }

  window.retryNotifs = function () { listAt = 0; loadNotifications(); };

  window.openNotifPanel = function () {
    document.getElementById('notifSheet').classList.add('on');
    document.body.style.overflow = 'hidden';
    loadNotifications();
  };
  window.closeNotifPanel = function () {
    document.getElementById('notifSheet').classList.remove('on');
    window.closeNotifFilter();
    if (NTOUR) NTOUR.end();
    document.body.style.overflow = '';
    if (badgeCount === 0 && listUnread === 0) return Promise.resolve(); // nothing unread — skip the query
    return window.markAllRead();
  };
  window.handleNotifTap = async function (id) {
    const n = notifCache.get(id); if (!n) return;
    // Let "mark all read" reach the server BEFORE the page navigates away: leaving mid-request cancels it, and the
    // old unread count then comes back on the next page. Capped so a slow connection can't stall the tap.
    await Promise.race([window.closeNotifPanel(), new Promise(r => setTimeout(r, 1500))]);
    switch (n.type) {
      case 'follow':
        // actorUid is stable forever; actorUsername is a snapshot taken when
        // the notification was created and goes stale the moment the actor
        // renames (their old usernames/{handle} reservation gets deleted on
        // rename, so the @handle route 404s with "no profile found"). uid
        // is the reliable route — username is not used here on purpose.
        if (n.actorUid) location.href = `/profile?uid=${encodeURIComponent(n.actorUid)}`;
        else if (n.actorUsername) location.href = `/profile/@${encodeURIComponent(n.actorUsername)}`;
        break;
      case 'article_like': case 'new_comment': case 'comment_like': case 'comment_reply': case 'repost': case 'repost_quote': case 'mention':
        if (n.targetId) {
          // a mention in a comment points at the post/article the comment lives on (parentType); a mention in a
          // repost caption points at the quote-repost post itself.
          const isPost = n.targetType === 'comment' ? n.parentType !== 'article' : (n.targetType === 'post' || n.targetType === 'repost');
          location.href = (isPost ? '/post-read' : '/article-read') + `?id=${n.targetId}`;
        }
        break;
      case 'article_approved':
        if (n.articleId) location.href = `/article-read?id=${n.articleId}`; break;
      case 'article_rejected': case 'admin_message': case 'article_removed': case 'post_removed':
        location.href = `/profile`; break;
      case 'founding_creator_earned':
    case 'creator_badge_earned':
        location.href = `/creator`; break;
      case 'ebook_voucher_earned':
        location.href = `/books`; break;
      case 'feature_announcement': {
        const dest = nSafeCtaUrl(n.ctaUrl);
        if (dest) location.href = dest;
        break;
      }
    }
  };
  window.markAllRead = async function () {
    const currentUser = getCurrentUser();
    if (!currentUser) return;
    // Instant: clear the highlights, the button and the badge right now, then confirm with the server.
    if (listDocs) listDocs.forEach(d => { d.data().read = true; });
    notifCache.forEach(n => { n.read = true; });
    listUnread = 0;
    document.querySelectorAll('#notifList .notif-item.unread').forEach(el => {
      el.classList.remove('unread');
      const dot = el.querySelector('.notif-unread-dot'); if (dot) dot.classList.add('invisible');
    });
    const btn = document.getElementById('notifMarkAllBtn'); if (btn) btn.style.display = 'none';
    const subM = document.getElementById('notifSheetSub'); if (subM) subM.style.display = 'none';
    updateBadge(0);
    renderFilterRows();
    try {
      const q = query(collection(db, 'notifications'), where('recipientUid', '==', currentUser.uid), where('read', '==', false));
      const snap = await getDocs(q);
      if (snap.empty) return;
      const batch = writeBatch(db);
      snap.docs.forEach(d => batch.update(d.ref, { read: true }));
      await batch.commit();
    } catch (e) {
      // The write didn't go through — put the real count back so the badge isn't lying, and reload the list next time.
      listAt = 0;
      initNotifications(currentUser.uid);
    }
  };

  // `kind` tells us whether the liked item is a 'post' or an 'article', since
  // the two live in separate Firestore collections and the notification tap
  // handler needs to know which read-page to route to. Callers that already
  // carry a `.type` field on the item (articles.html, profile.html feeds)
  // don't need to pass it — it's inferred. Callers on a page dedicated to one
  // content type only (article-read.html, post-read.html) should pass it
  // explicitly, since the article/post object built there has no `.type`.
  async function notifyArticleLike(art, kind) {
    const currentUser = getCurrentUser();
    if (!currentUser || !art) return;
    if (!art.authorUid || art.authorUid === currentUser.uid) return;
    const targetType = kind || (art.type === 'post' ? 'post' : 'article');
    const myProfile = getMyProfile ? getMyProfile() : null;
    const actorName = myProfile?.name || 'Someone', actorPhoto = myProfile?.photo || '', actorUsername = myProfile?.username || '';
    const bucketId = `like_${art.id}_${groupWindowIndex()}`;
    await upsertGrouped(bucketId, {
      recipientUid: art.authorUid, type: 'article_like', targetId: art.id, targetTitle: art.title || '', targetType,
      actorUid: currentUser.uid, actorName, actorPhoto, actorUsername
    });
  }

  async function notifyFollow(targetUid) {
    const currentUser = getCurrentUser();
    if (!currentUser || !targetUid || targetUid === currentUser.uid) return;
    const myProfile = getMyProfile ? getMyProfile() : null;
    const actorName = myProfile?.name || 'Someone', actorPhoto = myProfile?.photo || '', actorUsername = myProfile?.username || '';
    const bucketId = `follow_${targetUid}_${groupWindowIndex()}`;
    await upsertGrouped(bucketId, {
      recipientUid: targetUid, type: 'follow', targetId: null, targetTitle: '', targetType: '',
      actorUid: currentUser.uid, actorName, actorPhoto, actorUsername
    });
  }

  // Covers all three comment-related notification types in one place — new
  // top-level comment on an article, a reply to a comment, and a like on a
  // comment. Unlike notifyArticleLike/notifyFollow, the recipient is passed
  // in explicitly rather than derived from the article: a reply's recipient
  // is the parent comment's author, not necessarily the article's author, so
  // the caller (which already knows the comment tree) resolves that and just
  // tells this function who to notify.
  async function notifyComment({ type, recipientUid, articleId, articleTitle, commentId, contentType }) {
    const currentUser = getCurrentUser();
    if (!currentUser || !recipientUid || recipientUid === currentUser.uid) return;
    const myProfile = getMyProfile ? getMyProfile() : null;
    const actorName = myProfile?.name || 'Someone', actorPhoto = myProfile?.photo || '', actorUsername = myProfile?.username || '';
    const payload = {
      recipientUid, type, actorUid: currentUser.uid, actorName, actorPhoto, actorUsername,
      targetId: articleId || null, targetTitle: articleTitle || '', commentId: commentId || null,
      targetType: contentType || 'article',
      read: false, createdAt: serverTimestamp(), lastAt: serverTimestamp()
    };
    if (type === 'comment_like' && commentId) {
      // Deterministic doc ID: liking/unliking the same comment repeatedly
      // re-sends the same doc ID (one getDoc) instead of ever piling up
      // duplicate "X liked your comment" notifications.
      const dedupId = `clike_${currentUser.uid}_${commentId}`;
      try {
        const existing = await getDoc(doc(db, 'notifications', dedupId));
        if (existing.exists()) return;
        await setDoc(doc(db, 'notifications', dedupId), payload);
        msbPingPush(currentUser, dedupId);
      } catch (e) {}
      return;
    }
    try { const r = await addDoc(collection(db, 'notifications'), payload); msbPingPush(currentUser, r.id); } catch (e) {}
  }

  // Covers both repost kinds — the recipient is always whoever's content
  // got directly reposted (the target passed in), matching the "point at
  // what you directly reposted, not the root" rule: reposting a repost
  // notifies the reposter, not the original author further back.
  async function notifyRepost({ recipientUid, targetId, targetTitle, targetType, kind }) {
    const currentUser = getCurrentUser();
    if (!currentUser || !recipientUid || recipientUid === currentUser.uid) return;
    const myProfile = getMyProfile ? getMyProfile() : null;
    const actorName = myProfile?.name || 'Someone', actorPhoto = myProfile?.photo || '', actorUsername = myProfile?.username || '';
    const type = kind === 'quote' ? 'repost_quote' : 'repost';
    const bucketId = `${type}_${targetId}_${groupWindowIndex()}`;
    await upsertGrouped(bucketId, {
      recipientUid, type, targetId: targetId || null, targetTitle: targetTitle || '', targetType: targetType || 'post',
      actorUid: currentUser.uid, actorName, actorPhoto, actorUsername
    });
  }

  // Profile views are analytics, not an actionable alert — nobody needs a
  // bell notification every time someone looks at their profile, but an
  // author does want to know their view count on Insights.
  //
  // This used to write straight to Firestore from the client — a direct
  // increment of profileViewCount on the PROFILE OWNER's user doc, from
  // whoever happened to be viewing it. That's very likely why the counter
  // was stuck at 0: most Firestore rule setups only let a user write their
  // own users/{uid} doc, so a viewer incrementing someone else's counter
  // was probably being rejected every time — and the old code caught and
  // silently dropped that error, so the failure never surfaced anywhere.
  // Now it just calls the server, which does the write with the Admin SDK
  // (always bypasses security rules) and actually logs failures.
  async function trackProfileView(targetUid) {
    const currentUser = getCurrentUser();           // may be null — logged-out visitors count too
    if (!targetUid || (currentUser && targetUid === currentUser.uid)) return;
    // Cheap client-side skip: one request per profile per tab session. The server
    // is the real dedup (one count per viewer per profile per calendar day).
    const skipKey = `msb_pv_${targetUid}`;
    try { if (sessionStorage.getItem(skipKey)) return; } catch (e) {}
    try {
      const headers = { 'Content-Type': 'application/json' };
      const body = { targetUid };
      if (currentUser) {
        headers.Authorization = `Bearer ${await currentUser.getIdToken()}`;
      } else {
        let anonId = '';
        try { anonId = localStorage.getItem('msb_anon_id') || ''; } catch (e) {}
        if (!anonId) {
          anonId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9_-]/g, '');
          try { localStorage.setItem('msb_anon_id', anonId); } catch (e) {}
        }
        body.anonId = anonId;
      }
      const resp = await fetch('/api/profile/track-view', { method: 'POST', headers, body: JSON.stringify(body) });
      if (!resp.ok) { console.error('trackProfileView: server rejected the view', resp.status); return; }
      try { sessionStorage.setItem(skipKey, '1'); } catch (e) {}
    } catch (e) {
      console.error('trackProfileView failed:', e);
    }
  }

  return { initNotifications, clearNotifications, notifyArticleLike, notifyFollow, notifyComment, notifyRepost, trackProfileView };
}
