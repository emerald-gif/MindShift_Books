/* ══════════════════════════════════════════════════════════════════════
   SHARED MINDSHIFT SIDEBAR
   ──────────────────────────────────────────────────────────────────────
   One canonical copy of the slide-out nav menu, used by every page.
   Before this file existed, each .html page had its own hand-copied
   <aside class="sidebar">...</aside> block, so they'd all drifted apart
   (different items, different order, some missing "Bookstore", some
   missing "My Profile", etc). Now every page just drops:

       <div id="sidebar-slot"></div>
       <script src="/sidebar-nav.js"></script>

   where the old <aside> used to live, and this file renders the real
   thing into that slot. Change the menu ONCE, here, and it updates
   everywhere.

   The CSS for the sidebar is also injected from here (a <style> tag,
   appended once). It used to be copy-pasted into 9 separate page files
   (articles.html, profile.html, article-read.html, post-read.html,
   insights.html, settings.html, affiliate-dashboard.html, my-order.html,
   payout.html) — all nine had drifted into slightly different versions.
   Centralizing it here means a future visual change happens once. Every
   color below has a hardcoded fallback (var(--x, #hex)) rather than
   relying on the host page defining --p/--txt/etc., since a few of those
   nine pages (affiliate-dashboard.html, payout.html, my-order.html)
   don't define the same variable set the others do.

   Auth state (which items show, whether it's "Log In / Sign Up" or
   "Log Out") is read from window.MSBAuth — the single shared auth
   controller already used by the header account menu on every page and
   by /login and /signup themselves (see auth.js). This sidebar doesn't
   run its own separate Firebase listener; it just listens to the same
   'msb-auth-changed' event everything else does, so logging in or out
   anywhere on the site — login.html, signup.html, the header menu, or
   this sidebar's own Log Out link — updates every page's sidebar the
   same way, the moment auth.js knows about it.
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  var ICONS = {
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z"/><path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z"/></svg>',
    cap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10L12 5 2 10l10 5z"/><path d="M6 12v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5"/><line x1="22" y1="10" x2="22" y2="16"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
    plusCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    trending: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
    barChart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>',
    gift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 010-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 000-5C13 2 12 7 12 7z"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
    help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 115.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    receipt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2h16v20l-3-2-2 2-2-2-2 2-2-2-2 2-3-2z"/><line x1="8" y1="7" x2="16" y2="7"/><line x1="8" y1="11" x2="16" y2="11"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg>',
    currency: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M15 9.5c0-1.4-1.3-2.5-3-2.5s-3 1.1-3 2.5 1.3 2.2 3 2.5 3 1.1 3 2.5-1.3 2.5-3 2.5-3-1.1-3-2.5"/><line x1="12" y1="5" x2="12" y2="7"/><line x1="12" y1="17" x2="12" y2="19"/></svg>',
    external: '<svg class="sb-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',   // "opens in a new tab"
    chevron: '<svg class="sb-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>'
  };

  // "Publish a Book" carries the New pill for about two months from launch, then the pill removes itself.
  var PUBLISH_NEW_UNTIL = new Date('2027-02-20T00:00:00').getTime();
  var PUBLISH_PILL = Date.now() < PUBLISH_NEW_UNTIL ? '<span class="sb-new">New</span>' : '';

  function item(id, icon, label, onclick, extra, trail) {
    return (
      '<li' + (id ? ' id="' + id + '"' : '') + (extra || '') + ' onclick="' + onclick + '">' +
        '<span class="sb-ico">' + icon + '</span>' +
        '<span class="sb-label">' + label + '</span>' +
        (trail || ICONS.chevron) +
      '</li>'
    );
  }

  // Currency switch row — a segmented ₦ / $ control instead of a chevron link.
  function currencyRow() {
    return (
      '<li class="sb-cur-row" id="sbCurrencyRow">' +
        '<span class="sb-ico">' + ICONS.currency + '</span>' +
        '<span class="sb-label">Currency</span>' +
        '<span class="sb-cur-seg" role="group" aria-label="Currency">' +
          '<button type="button" data-cur="NGN" aria-label="Naira">\u20A6</button>' +
          '<button type="button" data-cur="USD" aria-label="US dollars">$</button>' +
        '</span>' +
      '</li>'
    );
  }

  // Theme row: Auto (follow the phone) / Light / Dark. Hidden on pages that don't load /theme.js.
  var T_AUTO  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17" /><path d="M12 3.5a8.5 8.5 0 010 17z" fill="currentColor"/></svg>';
  var T_LIGHT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg>';
  var T_DARK  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg>';
  function themeRow() {
    return (
      '<li class="sb-cur-row" id="sbThemeRow">' +
        '<span class="sb-ico">' + ICONS.moon + '</span>' +
        '<span class="sb-label">Theme</span>' +
        '<span class="sb-cur-seg sb-theme-seg" role="group" aria-label="Theme">' +
          '<button type="button" data-theme-choice="system" aria-label="Match my phone">' + T_AUTO + '</button>' +
          '<button type="button" data-theme-choice="light" aria-label="Light">' + T_LIGHT + '</button>' +
          '<button type="button" data-theme-choice="dark" aria-label="Dark">' + T_DARK + '</button>' +
        '</span>' +
      '</li>'
    );
  }

  var SIDEBAR_HTML =
    '<div class="sidebar-overlay" id="sidebarOverlay" onclick="toggleSidebar()" aria-hidden="true"></div>' +
    '<aside class="sidebar" id="sidebar" aria-hidden="true" data-open="false">' +
      '<div class="sb-top">' +
        '<div class="logo-row">' +
          '<img src="/MINDSHIFT.jpg" alt="logo">' +
          '<div class="sb-brand">MindShift Books</div>' +
        '</div>' +
        '<button type="button" class="sidebar-close-btn" onclick="toggleSidebar()" aria-label="Close menu">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="sb-scroll">' +
        '<ul class="sb-group">' +
          item(null, ICONS.file, 'Home', "window.location.href='/home'") +
          item(null, ICONS.book, 'Bookstore', "window.location.href='/books'") +
          item(null, ICONS.cap, 'Student Resources', "window.location.href='/student-resources'") +
        '</ul>' +

        '<ul class="sb-group" id="sbAccountGroup">' +
          item('sbProfileLink', ICONS.user, 'My Profile', "window.location.href='/profile'", ' style="display:none"') +
          item('sbInsightsLink', ICONS.barChart, 'Creator Studio<span class="sb-new">New</span>', "window.location.href='/creator'", ' style="display:none"') +
          item('sbLibraryLink', ICONS.bookmark, 'My Library', "window.location.href='/library'", ' style="display:none"') +
          item('sbOrdersLink', ICONS.receipt, 'My Orders', "window.location.href='/settings#orders'", ' style="display:none"') +
        '</ul>' +

        '<div class="sb-section-label">Discover</div>' +
        '<ul class="sb-group">' +
          item(null, ICONS.gift, 'Free eBooks', "window.location.href='/free-ebooks'") +
          item(null, ICONS.plusCircle, 'Publish a Book' + PUBLISH_PILL, "window.open('https://publish.mindshiftbooks.shop','_blank','noopener')", '', ICONS.external) +
          item(null, ICONS.share, 'Become an Affiliate', "window.open('/affiliate','_blank','noopener')", '', ICONS.external) +
        '</ul>' +

        '<div class="sb-section-label">About</div>' +
        '<ul class="sb-group">' +
          item(null, ICONS.gear, 'Settings<span class="sb-verify" id="sbSettingsVerify" style="display:none">Verify email</span>', "window.location.href='/settings'") +
          currencyRow() +
          themeRow() +
          item(null, ICONS.help, 'Support', "window.location.href='/support'") +
          item(null, ICONS.shield, 'Terms &amp; Privacy', "window.location.href='/legal'") +
        '</ul>' +

        '<ul class="sb-group" id="sbLogoutGroup" style="display:none">' +
          item('sbLogoutLink', ICONS.logout, 'Log Out', 'msLogout()', ' class="sidebar-logout" style="display:none"') +
        '</ul>' +

        '<div class="sidebar-auth-cta" id="sidebarAuthCta" style="display:none;">' +
          '<div class="sidebar-auth-icon" aria-hidden="true">\u2728</div>' +
          '<div class="sidebar-auth-text">Sign up to write articles, follow authors, and get a feed picked for you.</div>' +
          '<a href="/signup" class="btn sidebar-auth-signup">Sign Up Free</a>' +
          '<a href="/login" class="btn sidebar-auth-login">Log In</a>' +
        '</div>' +
      '</div>' +
    '</aside>';

  var SIDEBAR_CSS =
    /* Self-contained reset: some host pages (e.g. books.html) don't ship a
       global *{margin:0;padding:0;box-sizing:border-box} reset the way
       articles.html/profile.html do. Without this, the browser's default
       UA margin on <ul> (and default content-box sizing) leaks through and
       shows up as a gap above "Home" on those pages only. Lower specificity
       than the rules below, so it never overrides the deliberate
       paddings/margins already set on .sb-top, .sb-group, .sb-scroll, etc. */
    '.sidebar,.sidebar *,.sidebar *::before,.sidebar *::after{box-sizing:border-box;margin:0;padding:0}' +
    '.sidebar-overlay{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:1999;opacity:0;pointer-events:none;transition:opacity .28s ease}' +
    '.sidebar-overlay.sb-show{opacity:1;pointer-events:all}' +
    '.sidebar{position:fixed;top:0;left:-300px;width:280px;height:100%;background:var(--card,#fff);transition:left .32s cubic-bezier(.32,0,.15,1);z-index:2000;box-shadow:2px 0 24px rgba(15,23,42,.12);color:var(--txt,#0f172a);display:flex;flex-direction:column;overflow:hidden}' +
    '.sidebar .sb-top{display:flex;align-items:center;justify-content:space-between;padding:18px 14px 14px 18px;border-bottom:1px solid var(--border,#e2e8f0);flex-shrink:0}' +
    '.sidebar .logo-row{display:flex;align-items:center;gap:10px}' +
    '.sidebar .logo-row img{width:32px;height:32px;border-radius:8px;object-fit:cover}' +
    '.sidebar .sb-brand{font-weight:800;font-size:14.5px;color:var(--txt,#0f172a)}' +
    '.sidebar-close-btn{width:32px;height:32px;border-radius:50%;border:none;background:var(--bg,#f8fafc);color:var(--sub,#6b7280);cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;-webkit-tap-highlight-color:transparent}' +
    '.sidebar-close-btn:active{background:var(--border,#e2e8f0)}' +
    '.sidebar-close-btn svg{width:16px;height:16px}' +
    '.sidebar .sb-scroll{flex:1;overflow-y:auto;padding:14px 12px calc(env(safe-area-inset-bottom,0px) + 28px)}' +
    '.sidebar .sb-group{list-style:none;background:var(--card,#fff);border:1px solid var(--border,#e2e8f0);border-radius:16px;overflow:hidden;margin-bottom:16px;box-shadow:0 1px 3px rgba(15,23,42,.04)}' +
    '.sidebar .sb-group li{display:flex;align-items:center;gap:12px;padding:14px 14px;font-weight:600;font-size:14px;color:var(--txt,#0f172a);cursor:pointer;border-bottom:1px solid var(--border,#e2e8f0);-webkit-tap-highlight-color:transparent;transition:background .15s}' +
    '.sidebar .sb-group li:last-child{border-bottom:none}' +
    '.sidebar .sb-group li[style*="display: block"]{display:flex!important}' + /* safety: a page setting display:block must never stack the icon over the label */
    '.sidebar .sb-group li{position:relative}' +
    '.sidebar .sb-group li:active{background:var(--bg,#f8fafc)}' +
    '.sidebar .sb-group li.is-active{background:var(--c-tonal,#eef2ff);color:#4f46e5;font-weight:800}' +
    '.sidebar .sb-group li.is-active::before{content:"";position:absolute;left:0;top:9px;bottom:9px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,#4f46e5,#06b6d4)}' +
    '.sidebar .sb-group li.is-active .sb-ico,.sidebar .sb-group li.is-active .sb-chev{color:#4f46e5}' +
    '[data-theme="dark"] .sidebar .sb-group li.is-active{background:rgba(129,140,248,.16);color:#c7d2fe}' +
    '[data-theme="dark"] .sidebar .sb-group li.is-active::before{background:linear-gradient(180deg,#818cf8,#22d3ee)}' +
    '[data-theme="dark"] .sidebar .sb-group li.is-active .sb-ico,[data-theme="dark"] .sidebar .sb-group li.is-active .sb-chev{color:#a5b4fc}' +
    '.sidebar .sb-ico{display:flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;color:var(--sub,#6b7280)}' +
    '.sidebar .sb-ico svg{width:19px;height:19px}' +
    '.sidebar .sb-label{flex:1;min-width:0}' +
    '.sidebar .sb-chev{width:15px;height:15px;flex-shrink:0;color:var(--mute,#9ca3af)}' +
    '.sidebar .sb-group li.sb-cur-row{cursor:default}' +
    '.sidebar .sb-group li.sb-cur-row:active{background:transparent}' +
    '.sidebar .sb-cur-seg{display:inline-flex;background:var(--bg,#f1f5f9);border:1px solid var(--border,#e2e8f0);border-radius:999px;padding:2px;flex-shrink:0}' +
    '.sidebar .sb-cur-seg button{border:0;background:transparent;color:var(--sub,#6b7280);font-family:inherit;font-weight:700;font-size:13px;line-height:1;min-width:36px;height:28px;border-radius:999px;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .2s,color .2s}' +
    '.sidebar .sb-theme-seg button{min-width:34px;display:inline-flex;align-items:center;justify-content:center;padding:0}' +
    '.sidebar .sb-theme-seg button svg{width:16px;height:16px}' +
    '.sidebar .sb-cur-seg button.on{background:linear-gradient(135deg,#4f46e5,#06b6d4);color:#fff}' +
    '.sidebar .sb-cur-seg button:focus-visible{outline:2px solid #06b6d4;outline-offset:2px}' +
    '.sidebar .sidebar-logout{color:var(--red,#ef4444)}' +
    '.sidebar .sidebar-logout .sb-ico{color:var(--red,#ef4444)}' +
    '.sidebar .sb-section-label{font-size:11.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--mute,#9ca3af);padding:4px 8px 8px}' +
    '.sidebar-auth-cta{padding:16px;margin-top:4px;background:var(--bg,#f8fafc);border-radius:16px}' +
    '.sidebar-auth-icon{font-size:1.3rem;margin-bottom:4px}' +
    '.sidebar-auth-text{color:var(--sub,#6b7280);font-size:.78rem;line-height:1.4;margin-bottom:12px}' +
    '.sidebar-auth-cta .btn{display:block;width:100%;padding:10px 10px;font-size:.8rem;text-decoration:none;margin-bottom:8px;text-align:center;border-radius:10px;font-weight:700;box-sizing:border-box}' +
    '.sidebar-auth-cta .btn:last-child{margin-bottom:0}' +
    '.sidebar-auth-signup{background:var(--g,linear-gradient(90deg,#4f46e5,#06b6d4));color:#fff}' +
    '.sidebar-auth-login{background:var(--c-bg,#fff);color:var(--txt,#0f172a);border:1.5px solid var(--border,#e2e8f0)!important}' +
    '.sidebar-auth-login:hover{background:var(--bg,#f8fafc)}' +
    '.sidebar .sb-new{display:inline-block;margin-left:8px;padding:2px 7px;border-radius:99px;font-size:10.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;line-height:1.5;background:var(--c-tonal,#dbeafe);color:var(--c-ind,#1d4ed8);vertical-align:1px;white-space:nowrap}' +
    '.sidebar .sb-verify{display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:800;letter-spacing:.01em;background:#fef3c7;color:#b45309;vertical-align:1px;white-space:nowrap}' +
    '[data-theme="dark"] .sidebar .sb-verify{background:rgba(245,158,11,.18);color:#fbbf24}';

  var styleTag = document.createElement('style');
  styleTag.setAttribute('data-sidebar-nav', '');
  styleTag.textContent = SIDEBAR_CSS;
  document.head.appendChild(styleTag);

  var slot = document.getElementById('sidebar-slot');
  if (slot) {
    slot.outerHTML = SIDEBAR_HTML;
  } else {
    // No slot on this page (shouldn't normally happen) — bail out quietly
    // rather than injecting a floating sidebar nobody asked for.
    return;
  }

  // ── Where am I? ──
  // Marks the row for the page you're on (is-active + aria-current) in the phone drawer and the desktop rail.
  // Related pages count too: a book page lights up Bookstore, an article lights up Home, and so on.
  var NAV_ALIASES = {
    '/home':    ['/', '/articles', '/article-read', '/post-read', '/article-guide'],
    '/books':   ['/review', '/all-books', '/b'],
    '/creator': ['/insights', '/content-insights', '/comment-manager', '/monetization', '/suggestions', '/write', '/create-post'],
    '/support': ['/support-chat']
  };
  window.msbMarkSidebar = function () {
    var sb = document.getElementById('sidebar'); if (!sb) return;
    var path = (location.pathname.replace(/\/+$/, '') || '/').replace(/\.html$/, ''), hash = location.hash;
    var rows = sb.querySelectorAll('.sb-group li');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i], on = false;
      if (row.getAttribute('data-shell') === '1') on = row.textContent.trim() === 'Messages' && path === '/messages';
      else {
        var m = /href\s*=\s*'([^']+)'/.exec(row.getAttribute('onclick') || '');
        if (m) {
          var parts = m[1].split('#'), target = parts[0], frag = parts[1] ? '#' + parts[1] : '';
          var names = [target].concat(NAV_ALIASES[target] || []);
          on = names.some(function (n) { return path === n || (n !== '/' && path.indexOf(n + '/') === 0); });
          if (target === '/books' && window.MSB_BOOK_ID) on = true;           // a book's short link
          // "My Profile" only lights up on YOUR profile — not when you're viewing someone else's
          // (/profile/@name, /profile?uid=…). profile.html sets MSB_PROFILE_OWN once it knows who owns it.
          if (on && target === '/profile') {
            var q = new URLSearchParams(location.search);
            var viewingByName = path.indexOf('/profile/') === 0 || q.get('uid') || q.get('username');
            on = viewingByName ? window.MSB_PROFILE_OWN === true : true;
          }
          if (on && target === '/settings') on = frag ? hash === frag : hash !== '#orders';
          if (on && frag && target !== '/settings') on = hash === frag;
        }
      }
      row.classList.toggle('is-active', on);
      if (on) row.setAttribute('aria-current', 'page'); else row.removeAttribute('aria-current');
    }
  };
  window.msbMarkSidebar();
  window.addEventListener('hashchange', window.msbMarkSidebar);
  window.addEventListener('pageshow', window.msbMarkSidebar);

  // ── Currency switch (₦ / $) ──
  // Uses window.MSBCurrency (currency.js) when the page has it. currency.js loads near
  // the bottom of storefront pages, so at this point it usually doesn't exist yet — the
  // row re-syncs on the 'load' and 'msb-currency-changed' events. On pages without
  // currency.js the choice is still saved and applies next time a store page opens.
  function curGet() {
    if (window.MSBCurrency) return window.MSBCurrency.get();
    try {
      var v = localStorage.getItem('msbCurrency') || localStorage.getItem('msbCurrencyAuto');
      if (v === 'NGN' || v === 'USD') return v;
      return Intl.DateTimeFormat().resolvedOptions().timeZone === 'Africa/Lagos' ? 'NGN' : 'USD';
    } catch (e) { return 'NGN'; }
  }
  function curSync() {
    var c = curGet();
    var btns = document.querySelectorAll('#sbCurrencyRow [data-cur]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-cur') === c;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  var curRow = document.getElementById('sbCurrencyRow');
  if (curRow) {
    curRow.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-cur]') : null;
      if (!b) return;
      var c = b.getAttribute('data-cur');
      if (window.MSBCurrency) window.MSBCurrency.set(c);
      else { try { localStorage.setItem('msbCurrency', c); } catch (err) {} }
      curSync();
    });
  }
  curSync();
  window.addEventListener('load', curSync);
  window.addEventListener('msb-currency-changed', curSync);

  // ── Theme switch (Auto / Light / Dark) ── uses window.MSBTheme from /theme.js
  var thRow = document.getElementById('sbThemeRow');
  function thSync() {
    if (!window.MSBTheme) return;
    var c = window.MSBTheme.get();
    var btns = document.querySelectorAll('#sbThemeRow [data-theme-choice]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-theme-choice') === c;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  if (thRow) {
    // theme.js is deferred, so it may not exist yet: decide once the page has finished parsing
    var thReady = function () { thRow.style.display = window.MSBTheme ? '' : 'none'; thSync(); };
    thRow.style.display = 'none';
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', thReady); else thReady();
    thRow.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-theme-choice]') : null;
      if (!b || !window.MSBTheme) return;
      window.MSBTheme.set(b.getAttribute('data-theme-choice'));
      thSync();
    });
  }
  thSync();
  window.addEventListener('msb-theme', thSync);

  // ── Optimistic auth-item display ──
  // This script normally runs near the top of the page, well before auth.js
  // (loaded near the bottom, after the Firebase SDK script tags) has had a
  // chance to actually ask Firebase who's signed in — on a slow connection
  // that real answer can take a long time, leaving My Library/Log Out/etc.
  // hidden the whole time even though the person is signed in. auth.js
  // remembers the last resolved sign-in state in localStorage, so read that
  // directly here (no need to wait for auth.js itself to load) and show
  // those items right away if it says "signed in". applyAuthState() below
  // still runs once the real check finishes and will correct this if it's
  // ever actually wrong (e.g. someone signed out in another tab) — this is
  // only ever a same-load head start, never the final answer.
  try {
    if (localStorage.getItem('msb_last_signed_in') === '1') applyAuthState(true);
  } catch (e) {}

  // ── Open/close ──
  // Defined globally so old per-page copies (main.js, or a page's own
  // inline script) that also define toggleSidebar don't conflict —
  // they're functionally identical, last one to load just wins.
  window.toggleSidebar = function () {
    var sidebar = document.getElementById('sidebar');
    var overlay = document.getElementById('sidebarOverlay');
    if (!sidebar) return;
    var open = sidebar.getAttribute('data-open') === 'true';
    sidebar.setAttribute('data-open', open ? 'false' : 'true');
    sidebar.style.left = open ? '-300px' : '0px';
    sidebar.setAttribute('aria-hidden', open ? 'true' : 'false');
    if (overlay) overlay.classList.toggle('sb-show', !open);
    document.body.style.overflow = open ? '' : 'hidden';
  };

  // ── "Create" ──
  // Most pages load create-picker.js (adds window.openCreatePicker), but
  // a few don't. Fall back to the standalone create-post page instead of
  // throwing a JS error when it's missing.
  window.msOpenCreate = function () {
    if (typeof window.openCreatePicker === 'function') {
      window.openCreatePicker();
    } else {
      window.location.href = '/create-post';
    }
  };

  // ── "Saved Articles" ──
  // The real saved-articles sheet only exists on the articles feed page
  // (window.openSaved, defined in articles.html). From anywhere else,
  // send the user to the feed and ask it to open the sheet once it's
  // loaded (articles.html listens for ?saved=1).
  window.msOpenSaved = function () {
    if (typeof window.openSaved === 'function') {
      window.openSaved();
    } else {
      window.location.href = '/?saved=1';
    }
  };

  // ── "Log Out" ──
  // Goes through window.MSBAuth.signOut() — the same sign-out path as the
  // header account menu — which clears the session on this origin AND the
  // cross-domain relay cookie (see auth.js), so the affiliate subdomain
  // gets signed out too, not just this tab. Reload afterwards so every bit
  // of page state (not just the sidebar) reflects being signed out.
  window.msLogout = function () {
    if (window.MSBAuth && typeof window.MSBAuth.signOut === 'function') {
      window.MSBAuth.signOut().then(function () {
        window.location.href = '/';
      });
    } else {
      window.location.href = '/';
    }
  };

  // ── Auth-only items (My Profile / Creator Studio / Log Out / Saved Articles / sign-up CTA) ──
  // Reads state from window.MSBAuth instead of talking to Firebase directly,
  // so this sidebar always agrees with the header account menu and with
  // /login and /signup — they all share the one auth.js instance and its
  // 'msb-auth-changed' event. auth.js is usually included near the bottom
  // of the page (after this script runs up near the top), so poll briefly
  // until window.MSBAuth exists, then subscribe.
  function applyAuthState(user) {
    var isAuth = !!user;
    ['sbProfileLink', 'sbInsightsLink', 'sbLogoutLink', 'sbLibraryLink', 'sbOrdersLink'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = isAuth ? 'flex' : 'none';
    });
    var lg = document.getElementById('sbLogoutGroup');
    if (lg) lg.style.display = isAuth ? 'block' : 'none';
    var cta = document.getElementById('sidebarAuthCta');
    if (cta) cta.style.display = isAuth ? 'none' : 'block';
    verifyBadge(user);
  }

  // ── "Verify email" tag beside Settings ──
  // People who signed up with email + password before email verification existed are still unverified.
  // Same rule as auth.js: password-only account whose email isn't verified yet. The server marks the email verified
  // directly, so the phone's copy of the account can be out of date: reload it once per page load before showing the tag.
  function needsVerify(u) {
    if (!u || u === true) return false;
    var pd = u.providerData || [];
    return u.emailVerified === false && pd.length > 0 && pd.every(function (x) { return x.providerId === 'password'; });
  }
  function showVerifyBadge(on) {
    var el = document.getElementById('sbSettingsVerify');
    if (el) el.style.display = on ? 'inline-block' : 'none';
  }
  var _verifyReloaded = false;
  function verifyBadge(user) {
    if (!needsVerify(user)) { showVerifyBadge(false); return; }
    if (_verifyReloaded) { showVerifyBadge(true); return; }
    _verifyReloaded = true;
    try {
      user.reload().then(function () { showVerifyBadge(needsVerify(user)); }, function () { showVerifyBadge(true); });
    } catch (e) { showVerifyBadge(true); }
  }

  function wireAuth() {
    if (!window.MSBAuth || typeof window.MSBAuth.onAuthReady !== 'function') return false;
    window.MSBAuth.onAuthReady(applyAuthState); // first resolution (may already have happened)
    window.addEventListener('msb-auth-changed', function (e) {
      applyAuthState(e.detail && e.detail.user);
    });
    return true;
  }

  if (!wireAuth()) {
    var tries = 0;
    (function waitForAuth() {
      tries++;
      if (wireAuth()) return;
      if (tries < 100) setTimeout(waitForAuth, 100); // ~10s max
    })();
  }
})();


/* ══════════════════════════════════════════════════════════════════════
   NIGERIA INDEPENDENCE DAY — 1 October 2026 ONLY
   ──────────────────────────────────────────────────────────────────────
   Two touches, both injected from this shared file so every page gets them:
     • a small Nigerian flag next to the page title in the header
     • a "Happy 66th Independence Day" card at the top of the side menu
       (no close button — it simply stays up for the day)
   It matches that exact date in Lagos time, so it switches itself off on
   2 October and does NOT come back next year — swap in a new idea then.
   No Firestore reads, no server calls.
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  try {
    if (window.top !== window) return;                           // not inside iframes/embeds
    var lagosDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
    if (lagosDate !== '2026-10-01') return;

    var FLAG =
      '<svg viewBox="0 0 30 20" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">' +
        '<rect width="10" height="20" fill="#008751"/><rect x="10" width="10" height="20" fill="#fff"/><rect x="20" width="10" height="20" fill="#008751"/>' +
      '</svg>';

    var css = document.createElement('style');
    css.textContent =
      '.ng-flag{display:inline-flex;flex-shrink:0;width:24px;height:16px;border-radius:3px;overflow:hidden;font-style:normal;' +
        'box-shadow:0 0 0 1px var(--c-handle,rgba(15,23,42,.16)),0 1px 3px rgba(15,23,42,.12)}' +
      '.ng-flag.big{width:34px;height:23px;border-radius:4px}' +
      '.ng-side{display:flex;align-items:center;gap:12px;margin:0 0 14px;padding:12px 14px;border-radius:14px;' +
        'background:linear-gradient(135deg,var(--c-surface,#e8f7ef),var(--c-bg,#fff));border:1.5px solid rgba(0,135,81,.28)}' +
      '.ng-side .ng-t{font-size:13.5px;font-weight:800;color:var(--c-ok-txt,#006b40);line-height:1.25}' +
      '.ng-side .ng-s{font-size:12px;color:var(--c-sub,#4b5563);margin-top:2px}';
    document.head.appendChild(css);

    function ordinal(n) {
      var s = (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
      return n + s;
    }

    function mount() {
      // Header: flag after the page title
      var titles = document.querySelectorAll('header .header-top h1');
      for (var i = 0; i < titles.length; i++) {
        if (titles[i].querySelector('.ng-flag')) continue;
        var f = document.createElement('i');
        f.className = 'ng-flag';
        f.setAttribute('role', 'img');
        f.setAttribute('aria-label', 'Nigerian flag');
        f.innerHTML = FLAG;
        titles[i].appendChild(f);
      }
      // Side menu: greeting card at the top of the list (not dismissible)
      var scroll = document.querySelector('#sidebar .sb-scroll');
      if (scroll && !scroll.querySelector('.ng-side')) {
        var card = document.createElement('div');
        card.className = 'ng-side';
        card.setAttribute('role', 'note');
        card.innerHTML =
          '<i class="ng-flag big" aria-hidden="true">' + FLAG + '</i>' +
          '<div><div class="ng-t">Happy ' + ordinal(2026 - 1960) + ' Independence Day, Nigeria!</div>' +
          '<div class="ng-s">Proudly Nigerian \u00B7 1 October 2026</div></div>';
        scroll.insertBefore(card, scroll.firstChild);
      }
    }
    mount();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  } catch (e) { /* a seasonal touch must never break a page */ }
})();

/* Messages row: every page that has this menu now gets "Messages" (with its unread badge) automatically.
   It used to be added page by page, so pages like the bookstore and Free eBooks were missing it.
   messages-nav.js waits for the page's own Firebase app and the menu, and does nothing if either never shows up. */
(function () {
  try {
    if (document.querySelector('script[src*="messages-nav.js"]')) return;
    var s = document.createElement('script');
    s.type = 'module';
    s.src = '/messages-nav.js?v=4';
    (document.head || document.documentElement).appendChild(s);
  } catch (e) { /* the menu must never break a page */ }
})();
