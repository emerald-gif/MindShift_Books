/* push.js — browser push notifications for messages (Firebase Cloud Messaging).
   One shared module, loaded as a module:  import('/push.js')   (messages-nav.js, messages.html and message-settings.html do it)

   What it does
   · Messages page → maybePrompt(): a MindShift-styled "Never miss a message" overlay (Enable Notifications / Not Now).
     Only the Enable button triggers the browser's own permission box. granted → never asked again, denied → never nagged,
     "Not Now" → quiet for 7 days.
   · Once permission is granted, every page that loads this registers the browser with FCM (re-sent at most weekly) and
     listens for pushes while the site is open: a visible MindShift tab gets an in-app popup + the unread badge bumps,
     and no system notification (the service worker stays quiet when a tab is visible).
   · notifyMessage(cid, mid): tells the server "I just sent this message" so it can push the other person.
   Everything quietly does nothing if the browser can't do push or PUSH_VAPID_KEY isn't set on the server. */
import { getApps } from 'https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js';

if (window.msbPush) { /* already loaded on this page */ }
else (function () {
  const SDK = 'https://www.gstatic.com/firebasejs/10.11.0/firebase-messaging.js';
  const OFF_KEY = 'msb_push_off_v1_', LATER_KEY = 'msb_push_later_v1', REG_KEY = 'msb_push_reg_v1', LATER_MS = 7 * 86400000, REREG_MS = 7 * 86400000;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  let cfgP = null, msgP = null, listening = false, curToken = '', overlayShown = false;
  const app = () => getApps()[0] || null;
  const user = () => { const a = app(); return a ? getAuth(a).currentUser : null; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function config() {
    if (!cfgP) cfgP = fetch('/api/push/config').then(r => r.json()).catch(() => ({ enabled: false }));
    return cfgP;
  }
  async function api(path, body) {
    const u = user(); if (!u) throw new Error('signed out');
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await u.getIdToken() }, body: JSON.stringify(body || {}) });
    if (!r.ok) throw new Error('push api ' + r.status);
    return r.json();
  }

  // the person's own switch (Message settings → Browser notifications), kept per account on this browser
  const myOff = () => { const u = user(); try { return !!u && localStorage.getItem(OFF_KEY + u.uid) === '1'; } catch (e) { return false; } };
  const setOff = v => { const u = user(); if (!u) return; try { v ? localStorage.setItem(OFF_KEY + u.uid, '1') : localStorage.removeItem(OFF_KEY + u.uid); } catch (e) {} };

  /* 'unsupported' | 'off' (server switch not set) | 'default' | 'granted' | 'denied' */
  async function state() {
    if (!supported) return 'unsupported';
    const c = await config(); if (!c.enabled) return 'off';
    return Notification.permission;
  }

  async function messagingSdk() {
    if (!msgP) msgP = import(SDK);
    return msgP;
  }

  /* get this browser's FCM token and make sure the server has it (no-op unless permission is granted) */
  async function register() {
    if (!supported || Notification.permission !== 'granted') return false;
    const u = user(), a = app(); if (!u || !a) return false;
    if (myOff()) return false;                                   // they switched it off for this browser
    const cfg = await config(); if (!cfg.enabled) return false;
    try {
      const reg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const sdk = await messagingSdk();
      const m = sdk.getMessaging(a);
      const token = await sdk.getToken(m, { vapidKey: cfg.vapidKey, serviceWorkerRegistration: reg });
      if (!token) return false;
      curToken = token;
      let last = null; try { last = JSON.parse(localStorage.getItem(REG_KEY)); } catch (e) {}
      if (!last || last.t !== token || last.u !== u.uid || Date.now() - last.at > REREG_MS) {
        await api('/api/push/register', { token });
        try { localStorage.setItem(REG_KEY, JSON.stringify({ t: token, u: u.uid, at: Date.now() })); } catch (e) {}
      }
      if (!listening) { listening = true; sdk.onMessage(m, onForeground); }
      return true;
    } catch (e) { console.warn('[push] register failed', e && e.message || e); return false; }
  }

  /* called from the Enable button — the ONLY place the browser's permission box is requested */
  async function enable() {
    if (!supported) return 'unsupported';
    setOff(false);
    let p = Notification.permission;
    if (p === 'default') { try { p = await Notification.requestPermission(); } catch (e) { p = Notification.permission; } }
    if (p === 'granted') await register();
    return p;
  }

  /* the settings switch turned OFF: stop pushes to this browser (the browser's permission itself stays as it was) */
  async function disable() { setOff(true); await unregister(); }
  const isOn = () => supported && Notification.permission === 'granted' && !myOff();

  async function unregister() {      // on sign-out, so the next person on a shared browser doesn't get this account's pushes
    try {
      let last = null; try { last = JSON.parse(localStorage.getItem(REG_KEY)); } catch (e) {}
      const token = curToken || (last && last.t);
      if (token && user()) await api('/api/push/unregister', { token });
      localStorage.removeItem(REG_KEY);
    } catch (e) {}
  }

  /* tell the server a message was just sent (fire-and-forget; the server re-checks everything) */
  function notifyMessage(cid, mid) {
    if (!cid || !mid) return;
    config().then(c => { if (c.enabled) api('/api/push/message', { cid, mid }).catch(() => {}); });
  }

  /* ───────── in-app popup (a push arrives while the site is open and visible) ───────── */
  let popEl = null, popT = 0;
  function css() {
    if (document.getElementById('msb-push-css')) return;
    const s = document.createElement('style'); s.id = 'msb-push-css';
    s.textContent = `
.msbp-pop{position:fixed;left:50%;top:calc(10px + env(safe-area-inset-top));transform:translate(-50%,-140%);width:min(440px,calc(100vw - 20px));z-index:100000;display:flex;align-items:center;gap:12px;padding:11px 12px 11px 11px;border-radius:18px;background:var(--c-bg,#fff);color:var(--txt,#0f172a);border:1px solid var(--border,#e5e7eb);box-shadow:0 12px 36px rgba(15,23,42,.22);transition:transform .35s cubic-bezier(.2,.9,.3,1);cursor:pointer;font-family:'Segoe UI',system-ui,-apple-system,Roboto,sans-serif}
.msbp-pop.on{transform:translate(-50%,0)}
.msbp-av{width:42px;height:42px;border-radius:50%;background:linear-gradient(135deg,#4f46e5,#06b6d4);flex-shrink:0;overflow:hidden;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800}
.msbp-av img{width:100%;height:100%;object-fit:cover;display:block}
.msbp-tx{flex:1;min-width:0}
.msbp-t{font-size:14.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.msbp-t span{font-weight:600;color:var(--sub,#6b7280)}
.msbp-b{font-size:13.5px;color:var(--sub,#6b7280);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.msbp-x{width:30px;height:30px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;color:var(--mute,#9ca3af);background:none;border:none;cursor:pointer}
.msbp-x:active{background:var(--c-surface,#f1f5f9)}
.msbp-x svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round}
.msbo{position:fixed;inset:0;z-index:100001;background:rgba(15,23,42,.55);display:flex;align-items:flex-end;justify-content:center;opacity:0;transition:opacity .25s;font-family:'Segoe UI',system-ui,-apple-system,Roboto,sans-serif}
.msbo.on{opacity:1}
.msbo-card{width:min(460px,100%);background:var(--c-bg,#fff);color:var(--txt,#0f172a);border-radius:26px 26px 0 0;padding:28px 24px calc(22px + env(safe-area-inset-bottom));text-align:center;transform:translateY(40px);transition:transform .3s cubic-bezier(.2,.9,.3,1)}
.msbo.on .msbo-card{transform:none}
@media(min-width:560px){.msbo{align-items:center}.msbo-card{border-radius:26px;padding-bottom:24px}}
.msbo-ic{width:68px;height:68px;margin:0 auto 16px;border-radius:22px;background:linear-gradient(135deg,#4f46e5,#06b6d4);display:flex;align-items:center;justify-content:center;box-shadow:0 10px 26px rgba(79,70,229,.35)}
.msbo-ic svg{width:34px;height:34px;fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.msbo h2{font-size:22px;font-weight:800;letter-spacing:-.02em;margin-bottom:8px}
.msbo p{font-size:14.5px;line-height:1.55;color:var(--sub,#6b7280);margin:0 auto 20px;max-width:340px}
.msbo-go{display:block;width:100%;padding:14px;border-radius:99px;border:none;background:linear-gradient(135deg,#4f46e5,#2563eb);color:#fff;font-size:15.5px;font-weight:800;cursor:pointer;font-family:inherit}
.msbo-go:active{transform:scale(.98)}
.msbo-no{display:block;width:100%;margin-top:6px;padding:12px;border:none;background:none;color:var(--sub,#6b7280);font-size:14.5px;font-weight:700;cursor:pointer;font-family:inherit}
.msbo ol{text-align:left;margin:0 auto 18px;max-width:340px;padding-left:20px;font-size:14px;line-height:1.6;color:var(--sub,#6b7280)}
.msbo ol b{color:var(--txt,#0f172a)}
`;
    document.head.appendChild(s);
  }

  function openUrl(u) { try { location.href = u; } catch (e) {} }
  function showPop(d) {
    css();
    if (!popEl) {
      popEl = document.createElement('div'); popEl.className = 'msbp-pop';
      document.body.appendChild(popEl);
    }
    const init = esc(String(d.title || '?').trim()[0] || '?').toUpperCase();
    const hasIcon = !!(d.icon && !/MINDSHIFT\.jpg/.test(d.icon));
    popEl.innerHTML = '<div class="msbp-av' + (hasIcon ? '' : ' msb-ph') + '">' + (hasIcon ? '<img src="' + esc(d.icon) + '" alt="" onerror="this.parentNode.classList.add(\'msb-ph\');this.remove()">' : '') + init + '</div>' +
      '<div class="msbp-tx"><div class="msbp-t">' + esc(d.title) + ' <span>sent you a message</span></div><div class="msbp-b">' + esc(d.body) + '</div></div>' +
      '<button class="msbp-x" aria-label="Dismiss"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    const url = d.url || '/messages';
    popEl.onclick = e => { if (e.target.closest('.msbp-x')) { hidePop(); return; } hidePop(); openUrl(url); };
    requestAnimationFrame(() => requestAnimationFrame(() => popEl.classList.add('on')));
    clearTimeout(popT); popT = setTimeout(hidePop, 5500);
  }
  function hidePop() { clearTimeout(popT); if (popEl) popEl.classList.remove('on'); }

  function onForeground(payload) {
    const d = (payload && payload.data) || {};
    if (d.type !== 'message') return;
    const u = user(); if (u && d.recipientUid && d.recipientUid !== u.uid) return;     // meant for someone else on this browser
    if (myOff()) return;
    // already looking at that chat → it updates live, no popup
    try { if (window.msbOpenChatWith && window.msbOpenChatWith() === d.senderUid) return; } catch (e) {}
    try { sessionStorage.removeItem('msb_unread_v1'); } catch (e) {}
    window.dispatchEvent(new CustomEvent('msb-push-message', { detail: d }));           // messages-nav bumps the sidebar badge
    showPop(d);
  }

  // the notification was tapped while a MindShift tab was already open
  navigator.serviceWorker && navigator.serviceWorker.addEventListener && navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'msb-push-open' && e.data.url) openUrl(e.data.url);
  });

  /* ───────── the "Never miss a message" overlay ───────── */
  const BELL = '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0"/></svg>';
  function overlay(inner) {
    css();
    const o = document.createElement('div'); o.className = 'msbo';
    o.innerHTML = '<div class="msbo-card"><div class="msbo-ic">' + BELL + '</div>' + inner + '</div>';
    document.body.appendChild(o);
    requestAnimationFrame(() => requestAnimationFrame(() => o.classList.add('on')));
    const close = () => { o.classList.remove('on'); setTimeout(() => o.remove(), 300); overlayShown = false; };
    o.addEventListener('click', e => { if (e.target === o) close(); });
    return { o, close };
  }

  async function showEnableOverlay() {
    if (overlayShown) return; overlayShown = true;
    const { o, close } = overlay('<h2>Never miss an update</h2><p>Get notified about messages, comments, new followers and more, even when you’re not on MindShift Books.</p>' +
      '<button class="msbo-go">Enable Notifications</button><button class="msbo-no">Not Now</button>');
    o.querySelector('.msbo-no').onclick = () => { try { localStorage.setItem(LATER_KEY, String(Date.now())); } catch (e) {} close(); };
    o.querySelector('.msbo-go').onclick = async () => {
      close();
      const p = await enable();
      if (p === 'denied') try { localStorage.setItem(LATER_KEY, String(Date.now() + 365 * 86400000)); } catch (e) {}
      if (p === 'granted') window.dispatchEvent(new CustomEvent('msb-push-enabled'));
    };
  }

  /* how to turn notifications back on once the browser has them blocked (no repeated prompting — the person asks for it) */
  function showHelp() {
    if (overlayShown) return; overlayShown = true;
    const { o, close } = overlay('<h2>Turn notifications back on</h2><p>Your browser is blocking notifications for MindShift Books, so only you can switch them on:</p>' +
      '<ol><li>Tap the <b>lock or settings icon</b> next to the web address.</li><li>Open <b>Site settings</b> (or <b>Permissions</b>).</li><li>Set <b>Notifications</b> to <b>Allow</b>, then come back and refresh.</li></ol>' +
      '<button class="msbo-go">Got it</button>');
    o.querySelector('.msbo-go').onclick = close;
  }

  /* iPhone/iPad in a normal browser tab: websites can't send push there until they're added to the Home Screen,
     so instead of the permission overlay we show the steps (same look, different content). */
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = () => navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const IOS_KEY = 'msb_push_ios_later_v1';

  function showIosSteps() {
    if (overlayShown) return; overlayShown = true;
    const { o, close } = overlay('<h2>Get notifications</h2><p>On iPhone, notifications work once MindShift Books is on your Home Screen. It takes about 10 seconds:</p>' +
      '<ol><li>Open this page in <b>Safari</b> (if you’re in another browser).</li><li>Tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</li><li>Open <b>MindShift Books</b> from your Home Screen and tap <b>Enable Notifications</b> when asked.</li></ol>' +
      '<button class="msbo-go">Got it</button><button class="msbo-no">Not Now</button>');
    const later = () => { try { localStorage.setItem(IOS_KEY, String(Date.now())); } catch (e) {} close(); };
    o.querySelector('.msbo-go').onclick = later;
    o.querySelector('.msbo-no').onclick = later;
  }

  /* Messages page: ask once, nicely, when it makes sense */
  async function maybePrompt() {
    try {
      const st = await state();
      if (st === 'unsupported') {
        if (!isIos || isStandalone() || !user()) return false;                    // not an iPhone tab (or an old iOS that can't do push at all)
        const cfg = await config(); if (!cfg.enabled) return false;
        const l = Number(localStorage.getItem(IOS_KEY) || 0);
        if (l && Date.now() - l < LATER_MS) return false;
        showIosSteps(); return true;
      }
      if (st !== 'default') return false;
      const later = Number(localStorage.getItem(LATER_KEY) || 0);
      if (later && Date.now() - later < LATER_MS) return false;
      if (!user()) return false;
      showEnableOverlay(); return true;
    } catch (e) { return false; }
  }

  window.msbPush = { state, enable, disable, isOn, register, unregister, notifyMessage, maybePrompt, showEnableOverlay, showHelp, showIosSteps };

  // warm the (cached) server config now, so the prompt doesn't wait on a network round-trip when it's time to show
  if (supported) config();

  // already allowed? register quietly on any page and start listening
  const a = app();
  if (a && supported) onAuthStateChanged(getAuth(a), u => { if (u && Notification.permission === 'granted') register(); });
})();

export const msbPush = window.msbPush;
export default window.msbPush;
