// server.js
// MindShift Books - Single source of truth for products + Paystack endpoints
const express = require('express');
const path = require('path');
const fetch = require('node-fetch');
const cors = require('cors');
const bodyParser = require('body-parser');
// firebase-admin itself is required once, inside ./server/shared.js — every
// file (including this one) gets the already-initialized `admin` from there.
const { MetricServiceClient } = require('@google-cloud/monitoring');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const fs = require('fs');

const app = express();
// gzip/brotli-style compression for HTML, JS and JSON: the article and post pages are ~150 KB of HTML each,
// which is ~35 KB compressed — a big difference on a slow phone connection. Optional: if the package isn't
// installed yet the server just runs without it.
try { const _compression = require('compression'); app.use(_compression({ filter: (req, res) => req.path === '/api/muted-creators/stream' ? false : _compression.filter(req, res) })); } catch (e) { console.warn('[compression] not installed — run npm install'); }
const PORT = process.env.PORT || 3000;

// Render (and most PaaS hosts) sit the app behind a reverse proxy, so the
// real client IP arrives via X-Forwarded-For rather than the raw socket.
// Without this, Express ignores X-Forwarded-For and express-rate-limit
// throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR — worse, every request would
// resolve to the proxy's IP, so all visitors would share one rate-limit
// bucket instead of being limited individually. `1` = trust the first
// hop (Render's own proxy) — correct for a single reverse proxy in front.
app.set('trust proxy', 1);

// ── MAINTENANCE MODE ─────────────────────────────────────────────────────────
// Full-site lockdown while we're over the Firebase read quota. Every request
// gets a static maintenance page — no Firestore, no other route logic runs —
// EXCEPT /admin (the dashboard + its login/logout) and /api/admin/* (the
// dashboard's own AJAX calls), so the admin panel keeps working normally.
// Plain static files (css/js/images) are also let through since the admin
// dashboard needs a couple of them (/MINDSHIFT.jpg, /article-categories.js,
// /image-compress.js) and serving them costs nothing Firebase-related anyway.
//
// Toggle: set MAINTENANCE_MODE=false as a Render env var (and restart) to
// bring the public site back. Defaults to ON — flip this default to 'false'
// once you're ready, or just set the env var.
const MAINTENANCE_MODE = (process.env.MAINTENANCE_MODE || 'true').toLowerCase() !== 'false';
if (MAINTENANCE_MODE) {
  console.warn('[maintenance] MAINTENANCE_MODE is ON — only /admin and /api/admin/* are reachable. Set MAINTENANCE_MODE=false to restore the public site.');
}
app.use((req, res, next) => {
  if (!MAINTENANCE_MODE) return next();
  const p = req.path || '';
  if (p === '/admin' || p.startsWith('/admin/')) return next();      // dashboard, login, logout
  if (p.startsWith('/api/admin')) return next();                     // dashboard's own API calls
  if (/\.(css|js|mjs|jpg|jpeg|png|gif|svg|webp|ico|woff2?|ttf)$/i.test(p)) return next(); // static assets, no Firebase cost
  res.status(503).set({ 'Retry-After': '3600', 'Cache-Control': 'no-store' }).sendFile(path.join(__dirname, 'public', 'maintenance.html'));
});

// ── Security headers (helmet) ──────────────────────────────────────────────
// crossOriginOpenerPolicy is explicitly disabled here: helmet's default
// ("same-origin") severs window.opener between this site and any popup it
// opens. Firebase's signInWithPopup() relies on window.opener to message
// the sign-in result back once the Google popup completes — with COOP
// left on its default, that message never arrives, the popup finishes
// successfully on Google's side, and the page is just left sitting there
// with no error and no way forward. This is the actual cause of the
// Google sign-in stall on /login and /signup.
app.use(helmet({
  contentSecurityPolicy: false, // CSP managed separately if needed
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  // helmet's default ('same-origin') stops the affiliate subdomain from showing our book covers.
  // 'same-site' allows *.mindshiftbooks.shop (our own subdomains) while still blocking other websites.
  crossOriginResourcePolicy: { policy: 'same-site' }
}));

// ── CORS — only allows our own domain ──────────────────────────────────────
const ALLOWED_ORIGINS = [
  'https://mindshiftbooks.shop',
  'https://www.mindshiftbooks.shop',
  'https://affiliate.mindshiftbooks.shop',
  'https://support.mindshiftbooks.shop'
];
app.use(cors({
  origin: (origin, cb) => {
    // allow server-to-server (no origin) and our own domain
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    cb(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type']
}));

// ── Affiliate subdomain routing ─────────────────────────────────────────────
// The affiliate area lives at affiliate.mindshiftbooks.shop instead of
// mindshiftbooks.shop/affiliate/*. This has to run before express.static()
// further down: "/" on the main domain now has its own explicit route (see
// the homepage routing block below — Articles, not the bookstore, is the
// homepage), and express.static would otherwise catch the subdomain's root
// on its own before this code ever got a chance to look at it.
//   - Request arrives on the affiliate subdomain, on one of the four known
//     page paths ("/", "/apply", "/dashboard", "/payout"): rewrite to the
//     matching /affiliate/... path so it falls through to the actual
//     handlers (defined later, unchanged) that serve those HTML files.
//     Everything else on that subdomain — static assets like /auth.js or
//     /styles.css, API calls, images — passes through untouched, so the
//     static file server and API routes keep working exactly as normal.
//   - Request arrives on the main domain at an old /affiliate/* URL: 301 it
//     out to the equivalent path on the subdomain, so old links/bookmarks
//     still land somewhere real.
const AFFILIATE_HOST = 'affiliate.mindshiftbooks.shop';
const AFFILIATE_SITE_URL = process.env.AFFILIATE_URL || `https://${AFFILIATE_HOST}`;
const AFFILIATE_ECOSYSTEM_PATHS = new Set(['/affiliate', '/affiliate/apply', '/affiliate/dashboard', '/affiliate/payout', '/affiliate/readers']);
const AFFILIATE_SUBDOMAIN_PAGE_MAP = {
  '/': '/affiliate',
  '/apply': '/affiliate/apply',
  '/dashboard': '/affiliate/dashboard',
  '/payout': '/affiliate/payout',
  '/readers': '/affiliate/readers'
};
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === AFFILIATE_HOST) {
    const mapped = AFFILIATE_SUBDOMAIN_PAGE_MAP[req.path];
    if (mapped) {
      req.url = mapped + req.url.slice(req.path.length);
    }
    return next();
  }
  if (AFFILIATE_ECOSYSTEM_PATHS.has(req.path)) {
    const suffix = req.path.replace(/^\/affiliate/, '') || '/';
    return res.redirect(301, `${AFFILIATE_SITE_URL}${suffix}${req.url.slice(req.path.length)}`);
  }
  return next();
});

// ── Support subdomain routing ───────────────────────────────────────────────
// The Help Center and support chat live at support.mindshiftbooks.shop. Same app, one extra custom domain on the
// Render service, so no second deployment. Runs before express.static (like the affiliate block above).
//   - On the support subdomain:  "/" -> the Help Center,  "/chat" -> the support chat. Assets and APIs pass straight through.
//   - On the main domain:  /support and /support-chat (and their .html forms) redirect to the subdomain, keeping ?query
//     (browsers keep #anchors on their own, so /support#faq-payment-methods still lands on that question).
// Only the real main-site hosts redirect, so localhost and the *.onrender.com address still serve /support for testing.
// SAFETY: the redirect is temporary (302) until you set SUPPORT_REDIRECT_PERMANENT=1, and
//         SUPPORT_SUBDOMAIN_REDIRECT=off turns the redirect off instantly if the subdomain ever has a problem.
const SUPPORT_HOST = 'support.mindshiftbooks.shop';
const SUPPORT_SITE_URL = process.env.SUPPORT_URL || `https://${SUPPORT_HOST}`;
const SUPPORT_REDIRECT_ON = process.env.SUPPORT_SUBDOMAIN_REDIRECT !== 'off';
const SUPPORT_REDIRECT_CODE = process.env.SUPPORT_REDIRECT_PERMANENT === '1' ? 301 : 302;
const SUPPORT_SUBDOMAIN_PAGE_MAP = { '/': '/support', '/chat': '/support-chat' };
const SUPPORT_MAIN_TO_SUB = { '/support': '/', '/support.html': '/', '/support-chat': '/chat', '/support-chat.html': '/chat' };
const MAIN_SITE_HOSTS = new Set(['mindshiftbooks.shop', 'www.mindshiftbooks.shop']);
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === SUPPORT_HOST) {
    const mapped = SUPPORT_SUBDOMAIN_PAGE_MAP[req.path];
    if (mapped) req.url = mapped + req.url.slice(req.path.length);
    return next();
  }
  if (SUPPORT_REDIRECT_ON && MAIN_SITE_HOSTS.has(host) && Object.prototype.hasOwnProperty.call(SUPPORT_MAIN_TO_SUB, req.path)) {
    return res.redirect(SUPPORT_REDIRECT_CODE, SUPPORT_SITE_URL + SUPPORT_MAIN_TO_SUB[req.path] + req.url.slice(req.path.length));
  }
  return next();
});

// ── Rate limiters ──────────────────────────────────────────────────────────
// Strict limit on the order-lookup endpoint (prevents email enumeration)
const ordersLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Moderate limit on payment endpoints (prevents checkout spam)
const payLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Feed counters (likes / reposts / comments) — mounted BEFORE the shared /api/ limiter on purpose, it has its own
// higher limit (see server/counts.js): the feed calls it a few times per open and phones on one network share an address.
app.use(require('./server/counts'));

// Browser push notifications (messages first). Mounted BEFORE the shared /api/ limiter for the same reason as counts:
// every sent message pings /api/push/message, so it needs its own allowance (see server/push.js).
const pushRouter = require('./server/push');
app.use(pushRouter);

// Write a bell notification AND push it (respecting the person's push switches). The push never blocks or fails the write.
async function addNotif(obj) {
  const ref = await db.collection('notifications').add(obj);
  pushRouter.pushNotif(ref.id, obj);
  return ref;
}

// The push service worker must always be fetched fresh, or a fix to it would never reach people who already have it.
app.get('/firebase-messaging-sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.sendFile(require('path').join(__dirname, 'public', 'firebase-messaging-sw.js'));
});

// General API limit (catches everything else)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', (req, res, next) => req.path.indexOf('/muted-creators') === 0 ? next() : apiLimiter(req, res, next));   // the muted list is in-memory and cheap; shared mobile IPs would burn through 100/15min

// Image-upload endpoints all receive their image as a base64 data URI in
// the JSON body, which needs far more than 400kb of headroom. body-parser
// sets req._body once a request's body has been parsed, and every later
// bodyParser.json() call in the chain for that same request just checks
// that flag and no-ops — so a bigger limit declared only at the route
// (further down this file, after the global one below) never actually
// takes effect once the global parser has already run and either parsed
// the body under its own limit or rejected it with a 413. To actually give
// these routes more room, the larger-limit parser has to run *first*, for
// exactly these paths, before the global 400kb one gets a chance to.
const IMAGE_UPLOAD_PATHS = new Set([
  '/api/upload-image',
  '/api/admin/posts/upload-image',
  '/api/admin/articles/upload-image'
]);
app.use((req, res, next) => {
  if (IMAGE_UPLOAD_PATHS.has(req.path)) {
    return bodyParser.json({ limit: '8mb' })(req, res, next);
  }
  next();
});

// 400kb for everything else — plenty for ordinary JSON payloads once image
// uploads (above) are carved out to their own higher limit.
app.use(bodyParser.json({ limit: '400kb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '400kb' }));

// ── TEMP: client-error → server log ──────────────────────────────────────
// Added so the "this query needs a composite index" error from the new
// profile.html pagination (which normally only shows in browser devtools,
// with the create-index link inside e.message) shows up in these server
// logs instead. Safe to delete this whole block once that index is
// confirmed created — it's not meant as permanent error tracking.
app.post('/api/debug/log', (req, res) => {
  const { context, code, message } = req.body || {};
  console.error(`[client-log]${context ? ' ' + context : ''}${code ? ' code=' + code : ''}:`, String(message || '').slice(0, 2000));
  res.json({ ok: true });
});

// Clean URLs: redirect any request that still ends in .html to the extension-less version
app.get(/\.html$/, (req, res, next) => {
  const clean = req.path.replace(/\.html$/, '') || '/';
  const qs = req.url.slice(req.path.length); // preserves ?query
  return res.redirect(301, clean + qs);
});

// ── Link previews + live sitemap ──────────────────────────────────────────
// server/seo.js writes the right <title> / Open Graph / Twitter tags into
// /post-read, /article-read and /profile pages (WhatsApp, X, Facebook and
// Google don't run the page's JavaScript, so they previously saw a generic
// card for every shared link) and serves a live /sitemap.xml that includes
// published articles, posts and public profiles. Registered BEFORE the
// /profile/@:username route and express.static below so it wins over both;
// on any problem it falls through to the normal page / static sitemap.
require('./server/seo')(app, { publicDir: path.join(__dirname, 'public') });
// Tell the saved-page cache (server/seo.js) that something changed, here and on any other running copy of the server.
// kind: 'profile' | 'article' | 'post' (with an id), or 'all' to clear everything (used after bulk jobs).
const seoForget = (kind, id) => { try { return app.locals.seoInvalidate && app.locals.seoInvalidate(kind, id); } catch (_) { return 0; } };

// ── Homepage: Articles, not the bookstore ──────────────────────────────────
// mindshiftbooks.shop's default landing page is now the article ecosystem.
// The bookstore didn't go away — it moved to /books (the sidebar's
// "Bookstore" link already points there) — but "/" itself now serves
// articles.html instead of the old index.html. Both routes are explicit
// sendFile calls rather than relying on express.static's default-index
// behavior, so which file answers "/" is a one-line, easy-to-find decision
// here rather than an implicit consequence of what's named index.html on
// disk. Registered before express.static for the same shadowing reason as
// the /my-order and /account redirects right below.
// UPDATE: "/" is now the marketing landing page (public/index.html) that explains
// the platform and invites people to sign up / log in. Signed-in visitors are sent
// on to /home by a small script on that page. The article feed lives at /home.
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/home', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'articles.html'));
});
app.get('/books', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'books.html'));
});
app.get('/books/all', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'all-books.html'));
});

// Publishing is live on its own site. Registered before express.static so the old coming-soon page is never served.
app.get(['/publish', '/publish.html'], (req, res) => res.redirect(302, 'https://publish.mindshiftbooks.shop'));

// Book page — registered HERE, before express.static (whose `extensions:['html']` fallback would otherwise
// serve review.html as-is and this handler would never run). The share preview (WhatsApp, X, Facebook, Google) is read from the HTML the server sends,
// not from the page's JavaScript, so for /review?id=<book> we write that book's own title, summary and
// COVER into the tags. Unknown ids keep the generic tags.
const _reviewFile = path.join(__dirname, 'public', 'review.html');
function _escAttr(v){ return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function _setMeta(html, attr, name, value){
  const re = new RegExp('(<meta\\s+' + attr + '="' + name + '"\\s+content=")[^"]*(")');
  return re.test(html) ? html.replace(re, (m0, a, b) => a + _escAttr(value) + b) : html;
}
function _bookSummary(p){
  let t = String(p.description || '').replace(/\r/g,'').trim();
  const lines = t.split('\n').map(x => x.trim()).filter(Boolean);
  if (lines.length && lines[0].toUpperCase() === lines[0] && lines[0].length < 90) lines.shift();   // drop the all-caps title line
  t = lines.slice(0, 3).map(l => /[.!?\u2026]$/.test(l) ? l : l + '.').join(' ').replace(/\s+/g,' ');
  if (t.length > 170) t = t.slice(0, 167).replace(/\s+\S*$/, '') + '…';
  return t;
}
let authorCatalogEnsure = null;   // set once ./server/author-catalog is created (below)
let authorCatalogResolveCode = null;
async function serveReviewPage(req, res, id) {
  if (id && authorCatalogEnsure && !(bookstoreRouter.PRODUCTS && bookstoreRouter.PRODUCTS[id])) await authorCatalogEnsure([id]).catch(() => {});
  return serveReviewPageNow(req, res, id);
}
// review.html links its files relatively (styles.css, MINDSHIFT.jpg ...). That only works at the site root; on a path-style
// link such as /b/<id> the browser would look for /b/styles.css and the page would show up unstyled. Make them root-relative.
function _absAssets(html) {
  return html.replace(/(\s(?:src|href|poster)=")(?![\/#$]|\{|[a-zA-Z][a-zA-Z0-9+.-]*:)([^"]+)"/g, '$1/$2"');
}
function serveReviewPageNow(req, res, id) {
  const p = bookstoreRouter.PRODUCTS && bookstoreRouter.PRODUCTS[id];
  if (!p) {
    return fs.readFile(_reviewFile, 'utf8', (err, html) => {
      if (err) return res.sendFile(_reviewFile);
      res.set('Content-Type', 'text/html; charset=utf-8'); res.send(_absAssets(html));
    });
  }
  fs.readFile(_reviewFile, 'utf8', (err, html) => {
    if (err) return res.sendFile(_reviewFile);
    html = _absAssets(html);
    const base = (process.env.PUBLIC_URL || 'https://mindshiftbooks.shop').replace(/\/$/, '');
    const url = `${base}/review?id=${encodeURIComponent(p.id)}`;
    const title = `${p.title} | MindShift Books`;
    const summary = _bookSummary(p);
    const desc = [summary, p.priceNGN ? `₦${Number(p.priceNGN).toLocaleString('en-NG')}` : '', 'Instant PDF delivery.'].filter(Boolean).join(' ');
    // A designed 1200x630 card when the book has one; otherwise the cover itself (resized small so WhatsApp shows it).
    const wide = p.preview && p.preview.ogImage;
    const image = wide ? `${base}/${encodeURI(p.preview.ogImage)}`
                : p.coverPath ? `${base}/_img?src=/${encodeURI(String(p.coverPath).replace(/^\/+/, ''))}&w=640`
                : p.coverUrl ? p.coverUrl
                : `${base}/og-image.jpg`;
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${_escAttr(title)}</title>`);
    html = html.replace('</head>', '<script>window.MSB_BOOK_ID=' + JSON.stringify(p.id) + ';</script></head>');
    html = _setMeta(html, 'name', 'description', desc);
    html = _setMeta(html, 'property', 'og:title', title);
    html = _setMeta(html, 'property', 'og:description', desc);
    html = _setMeta(html, 'property', 'og:url', url);
    html = _setMeta(html, 'property', 'og:image', image);
    html = _setMeta(html, 'name', 'twitter:title', title);
    html = _setMeta(html, 'name', 'twitter:description', desc);
    html = _setMeta(html, 'name', 'twitter:image', image);
    html = _setMeta(html, 'name', 'twitter:card', wide ? 'summary_large_image' : 'summary');
    html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, (m0, a, b) => a + _escAttr(url) + b);
    if (!wide) html = html.replace(/\s*<meta property="og:image:(?:width|height)" content="\d+" \/>/g, '');   // the 1200x630 sizes only fit the designed cards
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });
}
app.get('/review', (req, res) => serveReviewPage(req, res, String(req.query.id || '')));
// Short book links, Selar-style:  https://mindshiftbooks.shop/<code>   (e.g. /fzcgwrh). Same page and same share
// preview as /review?id=...  Codes live in BOOK_SHORT_CODES in server/bookstore.js. Only a real code matches here;
// every other single-segment path (/books, /login, ...) falls straight through with next().
app.get('/:code', async (req, res, next) => {
  let id = bookstoreRouter.bookIdForShortCode(req.params.code);
  if (!id && authorCatalogResolveCode) id = await authorCatalogResolveCode(req.params.code).catch(() => null);   // authors' books
  if (!id) return next();
  return serveReviewPage(req, res, id);
});
// Older form, kept so links already shared keep working: /b/<code> or /b/<full-id>
app.get('/b/:code', (req, res) => serveReviewPage(req, res, bookstoreRouter.resolveBookCode(req.params.code) || ''));

// /profile/@username is a client-side-parsed clean URL — profile.html reads
// the username straight out of location.pathname (see the _pathUsername
// regex in profile.html). But express.static's `extensions:['html']` fallback
// below only maps an EXACT path to a same-named file (/profile -> profile.html);
// it has no file called "public/profile/@someone.html" to find, so every
// author-name / avatar link built as `/profile/@${username}` (article-read.html,
// articles.html, notifications.js, etc.) fell through to the catch-all 404
// handler at the bottom of this file. Registered here, before express.static,
// so it always wins over that 404 for this one path shape.
app.get('/profile/@:username', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'profile.html'));
});

// /my-order is the old email-lookup page, and /account is the retired
// account.html (Order History + My Details now live inline inside
// /settings — see settings.html: showSettingsView('orders'/'details'),
// same /api/my-orders and /api/account backend either way). Both
// permanently redirect so old links/bookmarks still land somewhere useful
// instead of breaking. Registered BEFORE express.static below on purpose:
// account.html may still physically exist in public/ until it's deleted,
// and static-file resolution runs in registration order — if it were
// registered after, a lingering account.html would get served directly
// and this redirect would silently never fire.
app.get('/my-order', (req, res) => {
  res.redirect(301, '/settings');
});
app.get('/account', (req, res) => {
  res.redirect(301, '/settings');
});

// On-the-fly image optimizer: /_img?src=/some.jpg&w=480 → resized + compressed (WebP) + cached. Must sit before express.static.
try {
  const _img = require('./server/img-optimizer')({ publicDir: path.join(__dirname, 'public'), cacheDir: path.join(__dirname, 'cache', 'img') });
  app.get('/_img', _img);                                           // exact size: /_img?src=/tda.jpg&w=480
  // AUTOMATIC: every plain request for a local .jpg/.png is served compressed (WebP, max 1440px wide) — covers, banners, anything added later.
  // Anything unexpected falls through to express.static, i.e. the original file. Add ?raw=1 to get the untouched original.
  app.get(/\.(?:jpe?g|png)$/i, (req, res, next) => {
    if (req.query.raw !== undefined) return next();
    req._imgAuto = true; req.query = { src: req.path, w: 1440 };
    return _img(req, res, next);
  });
} catch (e) { console.warn('[img] optimizer not mounted:', e.message); }

// Serve static assets (public folder only — /files is NOT served statically)
// Explicit Cache-Control here matters: without it, browsers fall back to
// *heuristic* caching (guessing a TTL from Last-Modified) and can silently
// keep serving an old CSS/HTML file after a deploy — which is exactly what
// caused the affiliate page swiper to look fixed one load and broken the
// next, on the same phone, same URL. 'no-cache' doesn't mean "don't cache",
// it means "always ask the server first" — the server replies 304 (cheap,
// no re-download) if the file hasn't changed, so this stays fast but never
// silently stale.
// The Creator badge page moved from /founding-creator to /creator. Old links (shared URLs, the emails
// that are still being sent) keep working through this permanent redirect.
app.get('/founding-creator', (req, res) => res.redirect(301, '/creator'));

app.use(express.static(path.join(__dirname, 'public'), {
  // Lets clean URLs like /profile or /articles resolve to
  // public/profile.html / public/articles.html automatically, instead of
  // 404ing just because there's no explicit app.get(...) route for that
  // page below. Only kicks in when there's no exact file match first.
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    // Images (book covers especially) used to be re-checked with the server on EVERY view, which is a wasted round trip per image
    // and the reason covers felt slow. Images now come straight from the phone's cache; HTML/JS/CSS keep 'no-cache' so deploys show up at once.
    if (/[\\/]covers[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    else if (/\.(?:jpe?g|png|webp|gif|svg|ico|woff2?)$/i.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    else res.setHeader('Cache-Control', 'no-cache');
  }
}));

// Firebase admin, Firestore db, and the rest of the shared core now live in
// ./server/shared.js — everything below just pulls what it needs from
// there. Affiliate domain routes have moved to ./server/affiliate.js.
const shared = require('./server/shared');
const {
  admin, db,
  BREVO_API_KEY, BREVO_SENDER_NAME, BREVO_SENDER_EMAIL, PUBLIC_SITE_URL,
  derivePublicUrl,
  CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET,
  extractImageBuffer, uploadImageToCloudinary, uploadBannerImageToCloudinary,
  requireUser, optionalUser,
  lagosNow, nextMondayISO, AFFILIATE_MIN_PAYOUT,
  _adminReadCache
} = shared;

// Paystack / email config
const PAYSTACK_BASE = 'https://api.paystack.co';
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || null;
const PAYSTACK_PUBLIC_KEY = process.env.PAYSTACK_PUBLIC_KEY || null;
const PUBLIC_PDF_URL = process.env.PUBLIC_PDF_URL || null;

// Brevo (formerly Sendinblue) transactional email config — BREVO_API_KEY,
// BREVO_SENDER_NAME, BREVO_SENDER_EMAIL, and PUBLIC_SITE_URL now come from
// ./server/shared.js (destructured above). Only the per-template IDs still
// used directly in this file stay here; BREVO_BANK_OTP_TEMPLATE_ID and
// BREVO_AFFILIATE_WELCOME_TEMPLATE_ID moved to ./server/affiliate.js with
// the routes that use them.
const BREVO_TEMPLATE_ID = Number(process.env.BREVO_TEMPLATE_ID || 1); // order receipt / delivery email
const BREVO_DIGEST_TEMPLATE_ID = Number(process.env.BREVO_DIGEST_TEMPLATE_ID || 9); // twice-daily activity digest
// SUSPENDED (Dec 2026): both template-#9 senders — the 12 PM / 7 PM activity digest AND the Mon/Wed/Fri 3 PM + 5 PM
// reward nudges — stay completely off unless DIGEST_EMAILS_ENABLED=1 is set on Render. While off, neither job is even
// scheduled: no startup run, no hourly timer, so they make ZERO Firestore reads in the background. To bring them back,
// set DIGEST_EMAILS_ENABLED=1 and redeploy (no code change needed). The admin "send a test email" button still works.
const DIGEST_EMAILS_ENABLED = process.env.DIGEST_EMAILS_ENABLED === '1';
if (!DIGEST_EMAILS_ENABLED) console.log('[digest] activity-digest + reward-nudge emails are SUSPENDED (set DIGEST_EMAILS_ENABLED=1 to resume)');
const BREVO_WELCOME_TEMPLATE_ID = Number(process.env.BREVO_WELCOME_TEMPLATE_ID || 2); // new-account welcome email
const BREVO_CUSTOMER_DISCOUNT_TEMPLATE_ID = 7; // fixed-content "books are discounted right now" announcement to every registered customer — content lives entirely in Brevo template #7, this just triggers the send
const BREVO_CREATOR_OUTREACH_TEMPLATE_ID = 8; // one template covers every creator-outreach stage (initial ask + 2 follow-ups) — same "one template, which blocks render depends on which params are sent" pattern as templates 5-7. Build the template with conditional blocks keyed on isInitial / isFollowUp1 / isFollowUp2.
const BREVO_FOUNDING_CREATOR_TEMPLATE_ID = Number(process.env.BREVO_FOUNDING_CREATOR_TEMPLATE_ID || 10); // every Founding Creator badge lifecycle email (live / at-risk / final warning / removed / welcome back) — same "one template, conditional blocks" pattern as #8. Build the template with blocks keyed on isLive / isAtRisk / isFinalWarning / isRemoved / isWelcomeBack — see email-templates/founding-creator-template-10.html
// (AFFILIATE_HOST / AFFILIATE_SITE_URL / AFFILIATE_ECOSYSTEM_PATHS are declared
// near the top of the file, before the static file server — see the comment there.)

// Creator discovery — YouTube Data API (free, official, no scraping) lets us
// search channels by niche keyword directly. Get a key from Google Cloud
// Console → enable "YouTube Data API v3" → create an API key.
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY || null;

// Creator enrichment — Instagram's Graph API "Business Discovery" endpoint
// looks up public stats for a handle you already have (it cannot search by
// niche — Instagram has no public discovery API). Needs your own Instagram
// professional account connected to a Meta app: IG_BUSINESS_ID is that
// account's numeric ID, IG_ACCESS_TOKEN is a long-lived token for it (these
// expire ~60 days and need refreshing — see Meta's Graph API docs).
const IG_BUSINESS_ID = process.env.IG_BUSINESS_ID || null;
const IG_ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN || null;

// The mid-template banner image for creator outreach emails (Template #8).
// One shared banner across all outreach sends — set this once you have the
// image hosted somewhere (Cloudinary, your own /public folder, wherever).
// Left empty until you add it; the template hides the banner block entirely
// when this is blank, so nothing breaks in the meantime.
const CREATOR_OUTREACH_BANNER_URL = process.env.CREATOR_OUTREACH_BANNER_URL || '';

// Creator discovery — X (Twitter) has a real search API, but as of Feb 2026
// it's pay-per-use with no free tier: ~$0.005 per post read, no monthly
// minimum. Every search costs real money on whatever card is attached to
// the X Developer account — there's no quota buffer like YouTube has.
// X_BEARER_TOKEN is the App-Only Bearer Token from the X Developer Portal.
const X_BEARER_TOKEN = process.env.X_BEARER_TOKEN || null;

// Cloudinary config + extractImageBuffer/uploadImageToCloudinary/
// uploadBannerImageToCloudinary all now come from ./server/shared.js
// (destructured near the top of this file).

// ---------------- Video posts: direct-to-Cloudinary upload ----------------
// Per MindShift_Books_Video_Architecture_Specification: video bytes must
// never pass through Render. This endpoint hands the already-authenticated
// browser a short-lived signed-upload payload (timestamp + signature) so it
// can POST the video file straight to Cloudinary's own upload API. Render
// only ever sees this tiny signing request — never the video itself.
const CLOUDINARY_VIDEO_FOLDER = 'mindshift-posts-video';
function signCloudinaryParams(params) {
  // Cloudinary signature = sha1 of every param sorted by key, `key=value`
  // joined by `&`, with the API secret appended — same recipe as the image
  // uploader above, just generalized to an arbitrary param set since video
  // uploads need eager/resource_type params the image path doesn't use.
  const sorted = Object.keys(params).sort();
  const payload = sorted.map(k => `${k}=${params[k]}`).join('&') + CLOUDINARY_API_SECRET;
  return crypto.createHash('sha1').update(payload).digest('hex');
}

// Scheduled posts: save a post to go live later (see ./server/scheduled-posts.js)
require('./server/scheduled-posts')(app, { db, admin, requireUser, pushNotif: pushRouter.pushNotif });
// Text-only copy of the newest articles/posts for the in-app search, cached for 10 min so Firestore cost stays flat however many people search
// (wrapped so that if this optional file is ever missing or broken, the site still starts and search just uses what it already loaded)
try { require('./server/search-index')(app, { db }); } catch (e) { console.error('[search-index] NOT LOADED:', e && e.message); }
// Ratings and feedback from the support chat -> Firestore 'supportReviews' (admin list at /api/admin/support-reviews)
// (wrapped for the same reason: a missing/broken file here must never stop the whole server from starting)
try { require('./server/support-reviews')(app, { db, admin, optionalUser, requireAdminApi }); } catch (e) { console.error('[support-reviews] NOT LOADED:', e && e.message); }
// Listen to articles: natural voice recorded once per article (needs AZURE_SPEECH_KEY / AZURE_SPEECH_REGION — without them the app just uses the phone's voice)
try { require('./server/listen-audio')(app, { db, admin, requireUser }); } catch (e) { console.error('[listen-audio] NOT LOADED (Listen button falls back to the phone voice):', e && e.message); }

app.post('/api/video/upload-signature', requireUser, async (req, res) => {
  try {
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({ error: 'Video hosting is not configured (missing Cloudinary credentials).' });
    }
    const timestamp = Math.round(Date.now() / 1000);
    // eager: generate a jpg poster frame at upload time so the feed has a
    // thumbnail the moment processing finishes, instead of deriving one
    // client-side later.
    const eager = 'f_jpg,so_0';
    const paramsToSign = { eager, folder: CLOUDINARY_VIDEO_FOLDER, timestamp };
    const signature = signCloudinaryParams(paramsToSign);
    return res.json({
      ok: true,
      cloudName: CLOUDINARY_CLOUD_NAME,
      apiKey: CLOUDINARY_API_KEY,
      timestamp,
      folder: CLOUDINARY_VIDEO_FOLDER,
      eager,
      signature
    });
  } catch (err) {
    console.error('/api/video/upload-signature error', err);
    return res.status(500).json({ error: 'Could not prepare video upload' });
  }
});

// ---------------- Voice messages: direct-to-Cloudinary upload ----------------
// Same idea as the video endpoint above: the browser records a voice note and
// uploads it straight to Cloudinary, so Render only ever sees this tiny signing
// request, never the audio. Cloudinary stores audio under the "video" resource
// type. No eager/transformations here: playback only asks Cloudinary for a
// converted copy (mp3) on the rare browser that can't play the original.
const CLOUDINARY_VOICE_FOLDER = 'mindshift-voice';
app.post('/api/voice/upload-signature', requireUser, async (req, res) => {
  try {
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({ error: 'Voice hosting is not configured (missing Cloudinary credentials).' });
    }
    const timestamp = Math.round(Date.now() / 1000);
    const paramsToSign = { folder: CLOUDINARY_VOICE_FOLDER, timestamp };
    const signature = signCloudinaryParams(paramsToSign);
    return res.json({
      ok: true,
      cloudName: CLOUDINARY_CLOUD_NAME,
      apiKey: CLOUDINARY_API_KEY,
      timestamp,
      folder: CLOUDINARY_VOICE_FOLDER,
      signature
    });
  } catch (err) {
    console.error('/api/voice/upload-signature error', err);
    return res.status(500).json({ error: 'Could not prepare voice upload' });
  }
});

// ---------------- Chat photos & videos: direct-to-Cloudinary upload ----------------
// Same idea as the video and voice endpoints above: the browser uploads the
// photo/video straight to Cloudinary, so Render only ever sees this tiny
// signing request. POST /api/chat/upload-signature?kind=image|video
//  - image: plain signed upload (the browser has already shrunk it to <=1600px).
//  - video: also asks Cloudinary to build, in the background (eager_async), a
//    720p H.264 copy (what people actually stream, far smaller than a phone's
//    original) and a poster frame. If the 720p copy isn't ready yet the chat
//    falls back to the original, so nothing ever blocks.
// NOTE: these two eager strings are mirrored in public/messages.html
// (VID_T and POSTER_T). Change them in both places together.
const CLOUDINARY_CHAT_FOLDER = 'mindshift-chat';
const CHAT_VIDEO_EAGER = 'c_limit,f_mp4,q_auto,vc_h264,w_720|c_limit,f_jpg,so_0,w_640';
app.post('/api/chat/upload-signature', requireUser, async (req, res) => {
  try {
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({ error: 'Media hosting is not configured (missing Cloudinary credentials).' });
    }
    const kind = req.query.kind === 'video' ? 'video' : 'image';
    const timestamp = Math.round(Date.now() / 1000);
    const paramsToSign = kind === 'video'
      ? { eager: CHAT_VIDEO_EAGER, eager_async: 'true', folder: CLOUDINARY_CHAT_FOLDER, timestamp }
      : { folder: CLOUDINARY_CHAT_FOLDER, timestamp };
    const signature = signCloudinaryParams(paramsToSign);
    return res.json({
      ok: true,
      kind,
      resourceType: kind,
      cloudName: CLOUDINARY_CLOUD_NAME,
      apiKey: CLOUDINARY_API_KEY,
      timestamp,
      folder: CLOUDINARY_CHAT_FOLDER,
      eager: kind === 'video' ? CHAT_VIDEO_EAGER : undefined,
      eagerAsync: kind === 'video' ? 'true' : undefined,
      signature
    });
  } catch (err) {
    console.error('/api/chat/upload-signature error', err);
    return res.status(500).json({ error: 'Could not prepare upload' });
  }
});

// ---------------- View-once photos, videos & voice notes ----------------
// The message document for a view-once item carries NO media link, so the
// recipient's phone can never read it straight from Firestore. The link lives in
// the server-only `onceMedia/{cid}_{mid}` document (add a rule that denies all
// client access to it — see the notes) and is handed over exactly once:
//   POST /api/chat/once-register  sender, right after the upload, before the message is written
//   POST /api/chat/once-open      recipient taps: marks it opened and returns the link, once
//   POST /api/chat/once-done      viewer closed (recipient) or sender unsent it: file is destroyed
// A sweeper also destroys anything opened >30 min ago and anything unopened for 30 days.
const ONCE_CID_RE = /^[A-Za-z0-9]{6,128}_[A-Za-z0-9]{6,128}$/;
const ONCE_MID_RE = /^[A-Za-z0-9]{6,40}$/;
const ONCE_KINDS = new Set(['image', 'video', 'voice']);
const onceKey = (cid, mid) => cid + '_' + mid;
function onceParties(cid, uid) {
  if (!ONCE_CID_RE.test(String(cid || ''))) return null;
  const parts = String(cid).split('_');
  if (parts.length !== 2 || parts[0] === parts[1] || !parts.includes(uid)) return null;
  return { other: parts[0] === uid ? parts[1] : parts[0] };
}
// public_id + resource type from one of OUR Cloudinary URLs (voice notes live under "video")
function cloudinaryRefOf(url) {
  const m = String(url || '').match(/^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video)\/upload\/(?:[^/]+\/)*?(?:v\d+\/)?((?:mindshift-chat|mindshift-voice)\/[^.?]+)(?:\.[A-Za-z0-9]+)?(?:\?.*)?$/);
  if (!m || m[1] !== CLOUDINARY_CLOUD_NAME) return null;
  return { resourceType: m[2], publicId: decodeURIComponent(m[3]) };
}
async function destroyCloudinaryAsset(url) {
  const ref = cloudinaryRefOf(url);
  if (!ref || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) return false;
  const timestamp = Math.round(Date.now() / 1000);
  const params = { invalidate: 'true', public_id: ref.publicId, timestamp };
  const body = new URLSearchParams({ ...params, timestamp: String(timestamp), api_key: CLOUDINARY_API_KEY, signature: signCloudinaryParams(params) });
  try {
    const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${ref.resourceType}/destroy`, { method: 'POST', body });
    const j = await r.json().catch(() => ({}));
    return r.ok && (j.result === 'ok' || j.result === 'not found');
  } catch (e) { return false; }
}

app.post('/api/chat/once-register', requireUser, async (req, res) => {
  try {
    const { cid, mid, kind, url } = req.body || {};
    const who = onceParties(cid, req.uid);
    if (!who || !ONCE_MID_RE.test(String(mid || '')) || !ONCE_KINDS.has(kind)) return res.status(400).json({ error: 'Bad request.' });
    const ref = cloudinaryRefOf(url);
    if (!ref || (kind === 'voice') !== ref.publicId.startsWith('mindshift-voice/')) return res.status(400).json({ error: 'Bad media link.' });
    await db.collection('onceMedia').doc(onceKey(cid, mid)).create({
      cid, mid, kind, url: String(url), senderUid: req.uid, recipientUid: who.other,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.json({ ok: true });
  } catch (err) {
    if (err && (err.code === 6 || /already exists/i.test(err.message || ''))) return res.json({ ok: true, dup: true });   // retry of the same upload
    console.error('/api/chat/once-register error', err);
    return res.status(500).json({ error: 'Could not prepare this message.' });
  }
});

app.post('/api/chat/once-open', requireUser, async (req, res) => {
  try {
    const { cid, mid } = req.body || {};
    if (!onceParties(cid, req.uid) || !ONCE_MID_RE.test(String(mid || ''))) return res.status(400).json({ error: 'Bad request.' });
    const msgRef = db.collection('conversations').doc(cid).collection('messages').doc(mid);
    const secRef = db.collection('onceMedia').doc(onceKey(cid, mid));
    const out = await db.runTransaction(async tx => {
      const [m, s] = await Promise.all([tx.get(msgRef), tx.get(secRef)]);
      if (!m.exists || !s.exists) return { status: 404 };
      const md = m.data() || {}, sd = s.data() || {};
      if (md.once !== true || md.deleted === true || md.senderUid === req.uid || sd.recipientUid !== req.uid || sd.senderUid !== md.senderUid) return { status: 403 };
      if (md.onceOpened === true || sd.openedAt) return { status: 410 };
      tx.update(msgRef, { onceOpened: true, onceAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.update(secRef, { openedAt: admin.firestore.FieldValue.serverTimestamp() });
      return { status: 200, url: sd.url, kind: sd.kind };
    });
    if (out.status === 410) return res.status(410).json({ error: 'Already opened.' });
    if (out.status === 404) return res.status(404).json({ error: 'No longer available.' });
    if (out.status !== 200) return res.status(403).json({ error: 'Not allowed.' });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, url: out.url, kind: out.kind });
  } catch (err) {
    console.error('/api/chat/once-open error', err);
    return res.status(500).json({ error: 'Could not open this message.' });
  }
});

app.post('/api/chat/once-done', requireUser, async (req, res) => {
  try {
    const { cid, mid } = req.body || {};
    if (!onceParties(cid, req.uid) || !ONCE_MID_RE.test(String(mid || ''))) return res.status(400).json({ error: 'Bad request.' });
    const secRef = db.collection('onceMedia').doc(onceKey(cid, mid));
    const s = await secRef.get();
    if (!s.exists) return res.json({ ok: true });
    const sd = s.data() || {};
    // the recipient may finish an opened one; the sender may pull one back before it is opened
    const allowed = (sd.recipientUid === req.uid && sd.openedAt) || sd.senderUid === req.uid;
    if (!allowed) return res.status(403).json({ error: 'Not allowed.' });
    if (await destroyCloudinaryAsset(sd.url)) await secRef.delete();
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/chat/once-done error', err);
    return res.status(500).json({ error: 'Could not finish.' });
  }
});

async function sweepOnceMedia() {
  try {
    const now = Date.now();
    const old = await Promise.all([
      db.collection('onceMedia').where('openedAt', '<=', admin.firestore.Timestamp.fromMillis(now - 30 * 60 * 1000)).limit(50).get(),
      db.collection('onceMedia').where('createdAt', '<=', admin.firestore.Timestamp.fromMillis(now - 30 * 86400000)).limit(50).get()
    ]);
    const seen = new Set();
    for (const snap of old) for (const d of snap.docs) {
      if (seen.has(d.id)) continue; seen.add(d.id);
      if (await destroyCloudinaryAsset((d.data() || {}).url)) await d.ref.delete().catch(() => {});
    }
  } catch (e) { console.warn('[once sweep]', e && e.message || e); }
}
setInterval(sweepOnceMedia, 10 * 60 * 1000).unref();

// ---------------- Creator badge list (feeds /creator-badge.js, the one script that draws the badge everywhere) ----------------
// The browser never reads users/{uid} just to decide whether to show a badge. The server keeps the list of people whose Creator
// badge is currently ACTIVE (the same rule the profile page uses: faded = hidden from visitors, lost = gone) in memory, saves it in
// meta/creatorBadgeList so a restart costs one read, and serves it from GET /api/creator-badges with a 5-minute public cache.
let CREATOR_BADGE_UIDS = [], CREATOR_BADGE_AT = 0, _cbSyncTimer = null, CREATOR_BADGE_READY = false, _cbLoading = null;   // READY = the list has really been loaded since boot (an empty list before that is NOT 'nobody has a badge')
async function syncCreatorBadgeList() {
  if (!db) return;
  try {
    const [a, b] = await Promise.all([
      db.collection('users').where('creatorBadge.status', '==', 'active').select().get(),
      db.collection('users').where('foundingCreator.status', '==', 'active').select('creatorBadge.status').get()     // old field name, kept as a safety net
    ]);
    const set = new Set();
    a.docs.forEach(d => set.add(d.id));
    // The old field is only a fallback for people who have no creatorBadge record yet. If they DO have one, that record
    // is the truth (it's what the profile page reads) — a stale 'active' on the old field must not keep the badge
    // beside their name after the new record has faded or lost it.
    b.docs.forEach(d => { if (!d.get('creatorBadge.status')) set.add(d.id); });
    CREATOR_BADGE_UIDS = Array.from(set).sort(); CREATOR_BADGE_AT = Date.now(); CREATOR_BADGE_READY = true;
    await db.collection('meta').doc('creatorBadgeList').set({ uids: CREATOR_BADGE_UIDS, at: admin.firestore.Timestamp.now() });
  } catch (e) { console.warn('[creator-badges] sync failed', e && e.message || e); }
}
function queueCreatorBadgeSync() {            // call after anything that changes a badge's status; bursts become one sync
  if (_cbSyncTimer) return;
  _cbSyncTimer = setTimeout(() => { _cbSyncTimer = null; syncCreatorBadgeList(); }, 3000);
  if (_cbSyncTimer.unref) _cbSyncTimer.unref();
}
async function loadCreatorBadgeList() {
  if (!db) return;
  try {
    const snap = await db.collection('meta').doc('creatorBadgeList').get();
    if (snap.exists && Array.isArray(snap.get('uids'))) {
      CREATOR_BADGE_UIDS = snap.get('uids'); const at = snap.get('at'); CREATOR_BADGE_AT = at && at.toMillis ? at.toMillis() : Date.now(); CREATOR_BADGE_READY = true;
      return;
    }
  } catch (e) {}
  await syncCreatorBadgeList();                // first ever run (or the doc is missing)
}
setTimeout(loadCreatorBadgeList, 4000).unref();
setInterval(syncCreatorBadgeList, 6 * 60 * 60 * 1000).unref();   // safety net for any status change that didn't call queueCreatorBadgeSync()
app.get('/api/creator-badges', async (req, res) => {
  // Right after Render wakes up the list is still loading. Never hand out (or let anyone cache) an empty list as if it were the real one:
  // wait for the load (max ~6s); if it still isn't ready, answer ready:false + no-store so the page retries instead of remembering "no badges".
  if (!CREATOR_BADGE_READY) {
    try {
      if (!_cbLoading) _cbLoading = loadCreatorBadgeList().finally(() => { _cbLoading = null; });
      await Promise.race([_cbLoading, new Promise(r => setTimeout(r, 6000))]);
    } catch (e) {}
  }
  if (!CREATOR_BADGE_READY) { res.set('Cache-Control', 'no-store'); return res.json({ uids: [], at: 0, ready: false }); }
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ uids: CREATOR_BADGE_UIDS, at: CREATOR_BADGE_AT, ready: true });
});

// Admin-dashboard twin of the above. The admin panel authenticates with its
// own password-based session cookie (requireAdminApi / hasValidAdminSession)
// rather than a Firebase customer account, so it has no ID token to satisfy
// requireUser with — this exists so posting a video as the official
// MindShift Books account works the same way (signed direct-to-Cloudinary
// upload, Render never touches the video bytes) without needing to fake a
// Firebase login for the admin session.
app.post('/api/admin/video/upload-signature', requireAdminApi, async (req, res) => {
  try {
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({ error: 'Video hosting is not configured (missing Cloudinary credentials).' });
    }
    const timestamp = Math.round(Date.now() / 1000);
    const eager = 'f_jpg,so_0';
    const paramsToSign = { eager, folder: CLOUDINARY_VIDEO_FOLDER, timestamp };
    const signature = signCloudinaryParams(paramsToSign);
    return res.json({
      ok: true,
      cloudName: CLOUDINARY_CLOUD_NAME,
      apiKey: CLOUDINARY_API_KEY,
      timestamp,
      folder: CLOUDINARY_VIDEO_FOLDER,
      eager,
      signature
    });
  } catch (err) {
    console.error('/api/admin/video/upload-signature error', err);
    return res.status(500).json({ error: 'Could not prepare video upload' });
  }
});

// Fires once, right after a brand-new account doc is created (see
// /api/account/init). Fire-and-forget — a failed welcome email should never
// block or fail account creation, so this always resolves quietly.
async function sendWelcomeEmail(email, name) {
  if (!BREVO_API_KEY || !email) return;
  try {
    const emailRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': BREVO_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email, name: name || undefined }],
        templateId: BREVO_WELCOME_TEMPLATE_ID,
        params: { name: name || 'there' }
      })
    });
    if (!emailRes.ok) {
      const txt = await emailRes.text().catch(() => null);
      console.error('Brevo welcome email error', emailRes.status, txt);
    }
  } catch (e) {
    console.warn('Brevo welcome email send failed', e.message || e);
  }
}

// requireUser (customer account auth middleware) now lives in
// ./server/shared.js. sendBankOtpEmail and sendAffiliateWelcomeEmail moved
// to ./server/affiliate.js with the routes that call them.
// Admin dashboard credentials + session (cookie-based — no browser Basic Auth
// popup). Set ADMIN_PASSWORD as a Render env var — the dashboard refuses to
// serve anything until it's set, so there's no accidental "default password"
// exposure.
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || null;
if (!ADMIN_PASSWORD) {
  console.warn('ADMIN_PASSWORD not set — /admin dashboard is disabled until it is configured.');
}

// Session secret signs a short-lived cookie so admin/dashboard.html doesn't
// need to keep re-sending credentials on every request. Ephemeral fallback
// mirrors the DOWNLOAD_SECRET pattern below — set the env var on Render so
// admins don't get logged out on every restart.
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || (() => {
  const s = crypto.randomBytes(32).toString('hex');
  console.warn('ADMIN_SESSION_SECRET not set — using an ephemeral secret. Set this env var on Render or admin logins will be forced to re-login on every restart.');
  return s;
})();
const ADMIN_SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 days, in seconds
// Domain-scoped (cookie name ms_admin_d) so the affiliate service (affiliate.mindshiftbooks.shop) accepts the
// same admin login. A new name on purpose: old host-only `ms_admin` cookies are ignored, so everyone simply
// signs in once more instead of looping between /admin and /admin/login.
const ADMIN_COOKIE_DOMAIN = process.env.ADMIN_COOKIE_DOMAIN || '.mindshiftbooks.shop';

function mintAdminSession() {
  const expiry = Date.now() + ADMIN_SESSION_MAX_AGE * 1000;
  const payload = `admin|${expiry}`;
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('hex').slice(0, 32);
  return Buffer.from(`${payload}|${sig}`).toString('base64url');
}

function validateAdminSession(token) {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split('|');
    if (parts.length !== 3) return false;
    const [tag, expiryStr, sig] = parts;
    if (tag !== 'admin') return false;
    const expected = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(`${tag}|${expiryStr}`).digest('hex').slice(0, 32);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    const expiry = Number(expiryStr);
    return Number.isFinite(expiry) && Date.now() <= expiry;
  } catch { return false; }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  });
  return out;
}

function hasValidAdminSession(req) {
  if (!ADMIN_PASSWORD) return false;
  const cookies = parseCookies(req);
  return !!(cookies.ms_admin_d && validateAdminSession(cookies.ms_admin_d));
}

function checkAdminCredentials(user, pass) {
  const userBuf = Buffer.from(String(user || ''));
  const passBuf = Buffer.from(String(pass || ''));
  const expectedUserBuf = Buffer.from(ADMIN_USER);
  const expectedPassBuf = Buffer.from(ADMIN_PASSWORD || '');
  const userOk = userBuf.length === expectedUserBuf.length && crypto.timingSafeEqual(userBuf, expectedUserBuf);
  const passOk = passBuf.length === expectedPassBuf.length && crypto.timingSafeEqual(passBuf, expectedPassBuf);
  return userOk && passOk;
}

// Protects the /admin page: redirects to the branded login page if not signed in.
function requireAdminPage(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).type('text/plain').send('Admin dashboard not configured. Set ADMIN_PASSWORD on the server.');
  if (hasValidAdminSession(req)) return next();
  return res.redirect('/admin/login');
}

// Protects /api/admin/*: returns JSON so the dashboard's own JS can redirect on 401.
function requireAdminApi(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin dashboard not configured.' });
  if (hasValidAdminSession(req)) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

function toKobo(ngn) { return Math.round(Number(ngn) * 100); }

// requireUser (customer account auth middleware, Firebase ID tokens) now
// lives in ./server/shared.js — destructured near the top of this file.

// ── Cross-subdomain session relay (mindshiftbooks.shop <-> affiliate.mindshiftbooks.shop) ──
// Firebase Auth persists the signed-in session in this origin's own storage
// (IndexedDB, scoped per-origin) — so a customer who signs in on
// mindshiftbooks.shop shows up signed OUT on affiliate.mindshiftbooks.shop in
// the same browser, and vice versa. That's the "auth state isn't syncing"
// bug: two different origins, two separate local sessions.
//
// Fix mirrors the admin session pattern above (same HMAC-signed, expiring
// cookie shape) but scoped to Domain=.mindshiftbooks.shop, so the cookie is
// readable on BOTH the main site and the affiliate subdomain, and carries a
// uid instead of a fixed 'admin' tag. Minted only after requireUser verifies
// a real Firebase ID token, so this can't be forged into "log me in as
// someone else."
//
// Important: this cookie is a *relay*, never a credential. It doesn't grant
// API access by itself — every /api/affiliate/* and /api/account* route
// still goes through requireUser's real ID-token check. Its only job is to
// let the *other* origin ask Firebase for a fresh custom token for that uid
// and silently re-establish a real, working session there too (see
// auth.js's onAuthStateChanged, which calls /api/session/status whenever
// this origin's own Firebase session comes back empty).
const USER_SESSION_SECRET = process.env.USER_SESSION_SECRET || (() => {
  const s = crypto.randomBytes(32).toString('hex');
  console.warn('USER_SESSION_SECRET not set — using an ephemeral secret. Set this env var on Render or cross-subdomain login sync will reset on every restart.');
  return s;
})();
const USER_SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 days, in seconds — matches ADMIN_SESSION_MAX_AGE
const USER_SESSION_COOKIE_DOMAIN = '.mindshiftbooks.shop'; // leading dot = visible on the main site AND affiliate.mindshiftbooks.shop

function mintUserSession(uid) {
  const expiry = Date.now() + USER_SESSION_MAX_AGE * 1000;
  const payload = `user|${uid}|${expiry}`;
  const sig = crypto.createHmac('sha256', USER_SESSION_SECRET).update(payload).digest('hex').slice(0, 32);
  return Buffer.from(`${payload}|${sig}`).toString('base64url');
}

// Returns the uid from a valid, unexpired token, or null.
function validateUserSession(token) {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split('|');
    if (parts.length !== 4) return null;
    const [tag, uid, expiryStr, sig] = parts;
    if (tag !== 'user' || !uid) return null;
    const expected = crypto.createHmac('sha256', USER_SESSION_SECRET).update(`${tag}|${uid}|${expiryStr}`).digest('hex').slice(0, 32);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const expiry = Number(expiryStr);
    if (!Number.isFinite(expiry) || Date.now() > expiry) return null;
    return uid;
  } catch { return null; }
}

// Called by auth.js right after a real sign-in resolves on either origin —
// plants/refreshes the relay cookie so the other origin knows this uid is signed in.
// Records the user's IANA timezone (e.g. 'America/New_York') so scheduled
// emails can avoid their night. Sent by auth.js once per device+account.
app.post('/api/me/timezone', requireUser, async (req, res) => {
  try {
    const tz = String((req.body && req.body.tz) || '');
    if (!validTimeZone(tz)) return res.status(400).json({ error: 'Invalid timezone' });
    const uref = db.collection('users').doc(req.uid);
    await uref.set({ tz }, { merge: true });
    // A creator whose badge is already scheduled moves to THEIR Monday in the newly saved timezone.
    // Only a still-upcoming schedule is moved — an overdue one is left to run, never skipped.
    try {
      const cur = await uref.get();
      const fc = cur.exists ? cur.get('creatorBadge') : null;
      if (fc && (fc.status === 'active' || fc.status === 'faded') && fc.nextEvalAt && fc.nextEvalAt.toMillis() > Date.now()) {
        let ts;
        if (fc.pendingStart) { const k = fcPendingStartKey(fc); ts = k ? zonedMidnightFromKeyMs(tz, k) : nextLocalMondayMs(tz, Date.now()); }
        else ts = nextLocalMondayMs(tz, Date.now());
        await uref.update({ 'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(ts) });
      }
    } catch (e) { /* best effort — the weekly safety net still covers it */ }
    res.json({ ok: true });
  } catch (err) {
    console.error('/api/me/timezone error', err);
    res.status(500).json({ error: 'Could not save timezone.' });
  }
});

app.post('/api/session/sync', requireUser, (req, res) => {
  const token = mintUserSession(req.uid);
  res.setHeader('Set-Cookie', `ms_user=${token}; Domain=${USER_SESSION_COOKIE_DOMAIN}; HttpOnly; Secure; SameSite=Lax; Max-Age=${USER_SESSION_MAX_AGE}; Path=/`);
  res.json({ ok: true });
});

// Called by auth.js when THIS origin's own Firebase session comes back
// empty — checks the relay cookie and, if valid, hands back a fresh custom
// token the client can use with signInWithCustomToken() to restore a real
// session here too. No requireUser here on purpose: by definition there's no
// local ID token yet on this origin — the relay cookie is the only proof available.
app.get('/api/session/status', async (req, res) => {
  const cookies = parseCookies(req);
  const uid = cookies.ms_user && validateUserSession(cookies.ms_user);
  if (!uid) return res.json({ loggedIn: false });
  try {
    const customToken = await admin.auth().createCustomToken(uid);
    return res.json({ loggedIn: true, customToken });
  } catch (err) {
    return res.json({ loggedIn: false });
  }
});

// Called by auth.js on sign-out (either origin). Clears the relay cookie so
// the other origin stops silently restoring the session on its next load,
// and revokes the uid's refresh tokens so an already-open tab on the other
// origin can't keep going once its current short-lived ID token expires.
app.post('/api/session/clear', requireUser, async (req, res) => {
  res.setHeader('Set-Cookie', `ms_user=; Domain=${USER_SESSION_COOKIE_DOMAIN}; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/`);
  try { await admin.auth().revokeRefreshTokens(req.uid); } catch (err) {}
  res.json({ ok: true });
});

// ---------------- Affiliate program ----------------
// The affiliate pages and /api/affiliate/* (apply, dashboard, bank OTP, payouts) now run as
// their own service (mindshift-affiliate repo) at affiliate.mindshiftbooks.shop.
// Only this tiny public lookup stays here because signup.html (main site) uses it to show
// "Referred by [Name]". Admin-side affiliate logic (payout generation, the Affiliates tab)
// also stays in this file for now.
app.get('/api/affiliate/code-info/:code', async (req, res) => {
  try {
    if (!db) return res.json({ name: null });
    const code = String(req.params.code || '').toUpperCase().slice(0, 40);
    const doc = await db.collection('affiliates').doc(code).get();
    return res.json({ name: doc.exists ? (doc.data().name || null) : null });
  } catch (err) {
    return res.json({ name: null });
  }
});

// Link previews for the post composer (server-side fetch of a URL's title / image — see server/link-preview.js)
app.use(require('./server/link-preview'));

/**
 * Get USD -> NGN exchange rate
 * Priority:
 *  1) process.env.FX_RATE (manual override, e.g. 1500)
 *  2) live lookup via exchangerate.host
 *  3) fallback to 1500
 */
async function getExchangeRate() {
  const FALLBACK = 1500;

  // 1) env override
  if (process.env.FX_RATE) {
    const v = Number(process.env.FX_RATE);
    if (!Number.isNaN(v) && v > 0) {
      console.log('[FX] using FX_RATE env override =>', v);
      return v;
    } else {
      console.warn('[FX] FX_RATE env var is invalid:', process.env.FX_RATE);
    }
  }

  // 2) live lookup
  try {
    console.log('[FX] attempting live lookup via exchangerate.host');
    const resp = await fetch('https://api.exchangerate.host/convert?from=USD&to=NGN');
    const json = await resp.json().catch(() => null);
    const rate = json && (json.info?.rate || json.result);
    if (rate && Number.isFinite(rate) && Number(rate) > 0) {
      console.log('[FX] live rate fetched =>', rate);
      return Number(rate);
    } else {
      console.warn('[FX] live lookup returned invalid rate:', json);
    }
  } catch (err) {
    console.warn('[FX] live lookup failed:', err.message || err);
  }

  // 3) fallback
  console.warn(`[FX] falling back to fixed rate => ${FALLBACK}`);
  return FALLBACK;
}

// The product catalog, gated downloads, free eBooks library + reader, book
// preview pages, /config, and the schema.org endpoint all now live in
// ./server/bookstore.js as an Express Router, mounted here. PRODUCTS and
// mintDownloadToken are still needed directly below (in /api/track,
// /api/orders, /api/pay, etc. — not yet moved), so they're pulled back out
// of the same module.
const bookstoreRouter = require('./server/bookstore');
const { PRODUCTS, mintDownloadToken } = bookstoreRouter;
// In-app notices for the Publishing + Affiliate dashboards (server/work-notify.js). Defined here, ahead of everything that uses it.
const workNotify = require('./server/work-notify')({ admin, db });
// Books published through MindShift Publishing are loaded into PRODUCTS (see server/author-catalog.js). This router
// must come BEFORE the store router: it serves author-book downloads and loads them on demand.
const authorCatalog = require('./server/author-catalog')({
  admin, db, PRODUCTS, validateDownloadToken: bookstoreRouter.validateDownloadToken,
  shortCodes: { register: bookstoreRouter.registerShortCode, unregister: bookstoreRouter.unregisterShortCode, lookup: bookstoreRouter.bookIdForShortCode }
});
authorCatalogEnsure = authorCatalog.ensure;
authorCatalogResolveCode = authorCatalog.resolveCode;
app.use(authorCatalog.router);
app.use(bookstoreRouter);
app.use(require('./server/book-reviews'));
if (db) authorCatalog.startSyncJob();
// Trending (views / checkouts / sales per book, refreshed hourly) — ranks the category shelves and fills New Releases.
const trending = require('./server/trending')({ admin, db, PRODUCTS });
if (db) trending.startJob();
// Publishing tab of the admin dashboard (review books, authors, settings).
app.use(require('./server/admin-publishing')({ admin, db, requireAdminApi, authorCatalog, notify: workNotify }));

// Product-specific affiliate attribution (click tracking, commissions, settlement, refunds).
// See server/affiliate-attribution.js. The affiliate dashboard itself is the separate affiliate service.
const affiliateAttr = require('./server/affiliate-attribution')({
  admin, db, PRODUCTS, getExchangeRate, requireAdminApi, notify: workNotify,
  publicBaseUrl: process.env.PUBLIC_URL
});
app.use(affiliateAttr.router);
if (db) affiliateAttr.startSettlementJob();

// Author royalties for books published through MindShift Publishing (see server/author-royalties.js).
const authorRoyalties = require('./server/author-royalties')({ admin, db, PRODUCTS, requireAdminApi, notify: workNotify });
app.use(authorRoyalties.router);
if (db) authorRoyalties.startSettlementJob();

// ---------- /api/track - first-party page-view beacon (no third-party pixels) ----------
// Fires from a tiny snippet on each page. No cookies, no IP storage, no
// cross-site identifiers — just a type + path + optional productId, so the
// admin dashboard can show views/downloads/purchases per book.
const TRACK_TYPES = new Set(['home', 'review', 'preview', 'page', 'affiliate_click', 'whoami_result', 'whoami_download', 'whoami_share']);

// ---------------- Affiliate payouts ----------------
// The weekly Monday payout batch and the admin payout/broadcast/promo-kit routes now live in the
// separate affiliate service (mindshift-affiliate repo). The admin dashboard calls them there.

// ── Creator outreach (affiliate recruitment) ────────────────────────────────
// Scores an imported creator 0-100 on the same rubric as the original
// Creator CRM spreadsheet: engagement (0-40), follower-band fit (0-20),
// manually-set niche fit (0-25), posting recency (0-15). Re-run whenever
// nicheFit changes so the tier stays accurate.
function computeCreatorScore(c) {
  const followers = Number(c.followers) || 0;
  const engagement = Number(c.engagementRate) || 0; // stored as a fraction, e.g. 0.045 = 4.5%
  const daysSincePost = Number(c.daysSinceLastPost);

  const engagementPts = Math.min(engagement * 800, 40);
  let followersPts = 0;
  if (followers >= 2000 && followers <= 6000) followersPts = 20;
  else if (followers >= 1000 && followers <= 10000) followersPts = 12;
  else if (followers > 10000) followersPts = 5;
  let nichePts = 0;
  if (c.nicheFit === 'High') nichePts = 25;
  else if (c.nicheFit === 'Medium') nichePts = 15;
  else if (c.nicheFit === 'Low') nichePts = 5;
  let recencyPts = 0;
  if (!isNaN(daysSincePost)) {
    if (daysSincePost <= 30) recencyPts = 15;
    else if (daysSincePost <= 60) recencyPts = 10;
    else if (daysSincePost <= 90) recencyPts = 5;
  }

  const score = Math.round(engagementPts + followersPts + nichePts + recencyPts);
  let tier = 'Discard';
  if (score >= 80) tier = 'A - Contact First';
  else if (score >= 60) tier = 'B - Contact Next';
  else if (score >= 40) tier = 'C - Keep';
  return { score, tier };
}

// Pulls the first email-looking string out of a bio/description, so a
// channel or profile that already lists a contact email gets it filled in
// automatically instead of the admin typing it by hand later.
function extractEmailFromText(text) {
  if (!text) return '';
  const m = String(text).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return m ? m[0] : '';
}

// Shared upsert used by both the "discover" preview→save flows below. Takes
// already-normalized candidate objects (handle, platform, country,
// followers, engagementRate, nicheFit, daysSinceLastPost, email, source) —
// the same shape CSV rows are turned into — scores them, and writes them to
// the same `creators` collection the CSV importer uses, so every source
// (CSV, YouTube discovery, Instagram enrichment) feeds one pipeline.
async function upsertCreatorCandidates(candidates) {
  if (!db) throw new Error('Database unavailable');
  const BATCH_LIMIT = 400; // Firestore batch write cap is 500
  let imported = 0, skipped = 0;
  for (let i = 0; i < candidates.length; i += BATCH_LIMIT) {
    const chunk = candidates.slice(i, i + BATCH_LIMIT);
    const batch = db.batch();
    chunk.forEach(c => {
      const handle = String(c.handle || '').trim();
      if (!handle) { skipped++; return; }
      const email = String(c.email || '').toLowerCase().trim();
      const followers = Number(c.followers) || 0;
      let engagementRate = Number(c.engagementRate) || 0;
      if (engagementRate > 1) engagementRate = engagementRate / 100; // tolerate "4.5" meaning 4.5%
      const daysSinceLastPostRaw = Number(c.daysSinceLastPost);
      const daysSinceLastPost = isNaN(daysSinceLastPostRaw) ? null : daysSinceLastPostRaw;
      const nicheFit = ['High', 'Medium', 'Low'].includes(c.nicheFit) ? c.nicheFit : 'Medium';
      const { score, tier } = computeCreatorScore({ followers, engagementRate, nicheFit, daysSinceLastPost });

      const docId = (email || handle).toLowerCase().replace(/[^a-z0-9._@-]/g, '_').slice(0, 200);
      const ref = db.collection('creators').doc(docId);
      batch.set(ref, {
        handle,
        platform: c.platform || '',
        country: c.country || '',
        followers, engagementRate, nicheFit, daysSinceLastPost, email,
        score, tier,
        status: 'Not Contacted', dateContacted: null, lastFollowUp: null, followUpCount: 0,
        replied: 'N', affiliateSignup: 'N', affiliateCode: '', salesGenerated: 0, notes: '',
        source: c.source || 'manual',
        createdAt: admin.firestore.Timestamp.now()
      }, { merge: true });
      imported++;
    });
    await batch.commit();
  }
  return { imported, skipped, total: candidates.length };
}

// Searches YouTube by niche keyword (search.list, type=channel), then pulls
// subscriber counts and a real-ish engagement estimate for each match from
// its 5 most recent uploads. This is the one platform with a genuine public
// discovery API — no scraping, no ToS risk. Engagement is computed as
// (likes+comments)/subscribers per video, averaged — same "% of followers
// who engage" scale as the Instagram/TikTok numbers already in the sheet,
// so computeCreatorScore treats every source the same way.
async function youtubeSearchChannels(query, maxResults, regionCode) {
  if (!YOUTUBE_API_KEY) throw new Error('YOUTUBE_API_KEY is not set in the environment.');
  const n = Math.min(Math.max(Number(maxResults) || 15, 1), 50); // 50 is YouTube's actual per-request ceiling

  let searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&q=${encodeURIComponent(query)}&maxResults=${n}&key=${YOUTUBE_API_KEY}`;
  if (regionCode) searchUrl += `&regionCode=${encodeURIComponent(regionCode)}`; // biases results toward that region — YouTube doesn't guarantee an exact channel-country match
  const searchRes = await fetch(searchUrl);
  const searchData = await searchRes.json();
  if (!searchRes.ok) throw new Error(searchData.error?.message || 'YouTube search failed.');
  const channelIds = (searchData.items || []).map(it => it.id && it.id.channelId).filter(Boolean);
  if (!channelIds.length) return [];

  const channelsUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${channelIds.join(',')}&key=${YOUTUBE_API_KEY}`;
  const channelsRes = await fetch(channelsUrl);
  const channelsData = await channelsRes.json();
  if (!channelsRes.ok) throw new Error(channelsData.error?.message || 'YouTube channel lookup failed.');

  const candidates = [];
  for (const ch of (channelsData.items || [])) {
    const subscriberCount = ch.statistics && ch.statistics.hiddenSubscriberCount ? 0 : (Number(ch.statistics && ch.statistics.subscriberCount) || 0);
    const uploadsPlaylist = ch.contentDetails && ch.contentDetails.relatedPlaylists && ch.contentDetails.relatedPlaylists.uploads;
    let daysSinceLastPost = null;
    let engagementRate = 0;

    if (uploadsPlaylist) {
      try {
        const plUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${uploadsPlaylist}&maxResults=5&key=${YOUTUBE_API_KEY}`;
        const plRes = await fetch(plUrl);
        const plData = await plRes.json();
        const items = plData.items || [];
        const videoIds = items.map(it => it.contentDetails && it.contentDetails.videoId).filter(Boolean);
        const publishDates = items.map(it => it.contentDetails && it.contentDetails.videoPublishedAt).filter(Boolean);
        if (publishDates.length) {
          const latest = publishDates.slice().sort().reverse()[0];
          daysSinceLastPost = Math.floor((Date.now() - new Date(latest).getTime()) / 86400000);
        }
        if (videoIds.length) {
          const vUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${videoIds.join(',')}&key=${YOUTUBE_API_KEY}`;
          const vRes = await fetch(vUrl);
          const vData = await vRes.json();
          const rates = (vData.items || []).map(v => {
            const likes = Number(v.statistics && v.statistics.likeCount) || 0;
            const comments = Number(v.statistics && v.statistics.commentCount) || 0;
            return subscriberCount > 0 ? (likes + comments) / subscriberCount : 0;
          });
          if (rates.length) engagementRate = rates.reduce((a, b) => a + b, 0) / rates.length;
        }
      } catch (e) { /* engagement/recency is best-effort — a channel with no readable uploads still gets imported, just scores lower on those two factors */ }
    }

    candidates.push({
      handle: ch.snippet && ch.snippet.customUrl ? `@${ch.snippet.customUrl.replace(/^@/, '')}` : ((ch.snippet && ch.snippet.title) || ''),
      platform: 'YouTube',
      country: (ch.snippet && ch.snippet.country) || '',
      followers: subscriberCount,
      engagementRate,
      nicheFit: 'Medium',
      daysSinceLastPost,
      email: extractEmailFromText(ch.snippet && ch.snippet.description),
      channelUrl: `https://youtube.com/channel/${ch.id}`,
      seenKey: `youtube_${ch.id}`, // channel ID, not handle — stable even if they change their custom URL
      source: 'youtube-discovery'
    });
  }
  return candidates;
}

// Looks up ONE Instagram handle via the Graph API's Business Discovery
// endpoint. This is a lookup, not a search — Instagram has no public API to
// find accounts by niche/keyword, which is the real reason tools like
// Modash exist. You still have to find handles yourself (Explore, hashtags,
// etc.); this just auto-fills the stats once you have a handle.
async function instagramBusinessDiscovery(handle) {
  if (!IG_BUSINESS_ID || !IG_ACCESS_TOKEN) throw new Error('IG_BUSINESS_ID and IG_ACCESS_TOKEN are not set in the environment.');
  const clean = String(handle).replace(/^@/, '').trim();
  if (!clean) throw new Error('Empty handle.');
  const fields = `business_discovery.username(${clean}){username,followers_count,biography,media.limit(6){like_count,comments_count,timestamp}}`;
  const url = `https://graph.facebook.com/v19.0/${IG_BUSINESS_ID}?fields=${encodeURIComponent(fields)}&access_token=${IG_ACCESS_TOKEN}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error((data.error && data.error.message) || `Could not look up @${clean}.`);
  const bd = data.business_discovery;
  if (!bd) throw new Error(`@${clean} isn't a public Business/Creator account — Instagram only exposes this data for professional accounts.`);

  const followers = Number(bd.followers_count) || 0;
  const media = (bd.media && bd.media.data) || [];
  let daysSinceLastPost = null;
  let engagementRate = 0;
  if (media.length) {
    const timestamps = media.map(m => m.timestamp).filter(Boolean);
    if (timestamps.length) {
      const latest = timestamps.slice().sort().reverse()[0];
      daysSinceLastPost = Math.floor((Date.now() - new Date(latest).getTime()) / 86400000);
    }
    const rates = media.map(m => {
      const likes = Number(m.like_count) || 0;
      const comments = Number(m.comments_count) || 0;
      return followers > 0 ? (likes + comments) / followers : 0;
    });
    engagementRate = rates.reduce((a, b) => a + b, 0) / rates.length;
  }

  return {
    handle: `@${bd.username}`,
    platform: 'Instagram',
    country: '',
    followers,
    engagementRate,
    nicheFit: 'Medium',
    daysSinceLastPost,
    email: extractEmailFromText(bd.biography),
    seenKey: `instagram_${bd.username.toLowerCase()}`,
    source: 'instagram-enrichment'
  };
}

// Searches X (Twitter) via the real Recent Search endpoint — a genuine
// keyword search, unlike Instagram/Facebook. Only covers the last 7 days
// (that's what recent-search means), and costs real money per read (see
// X_BEARER_TOKEN comment above) — kept intentionally low-volume by default.
// Groups matching posts by author, so someone with 3 matching tweets still
// only shows up once as one candidate.
async function xSearchAuthors(query, maxResults) {
  if (!X_BEARER_TOKEN) throw new Error('X_BEARER_TOKEN is not set in the environment.');
  const n = Math.min(Math.max(Number(maxResults) || 10, 1), 100); // 100 is X's actual per-request ceiling — real money either way, see cost comment above

  const searchQuery = `${query} -is:retweet`;
  const url = `https://api.x.com/2/tweets/search/recent?query=${encodeURIComponent(searchQuery)}&max_results=${n}&expansions=author_id&tweet.fields=created_at,public_metrics&user.fields=username,name,description,public_metrics`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${X_BEARER_TOKEN}` } });
  const data = await res.json();
  if (!res.ok) throw new Error((data.detail || data.title) || 'X search failed.');

  const tweets = data.data || [];
  const users = (data.includes && data.includes.users) || [];
  const usersById = {};
  users.forEach(u => { usersById[u.id] = u; });

  // Group each author's matching tweets together so we can average their
  // engagement across however many showed up in this search.
  const byAuthor = {};
  tweets.forEach(t => {
    if (!byAuthor[t.author_id]) byAuthor[t.author_id] = [];
    byAuthor[t.author_id].push(t);
  });

  const candidates = [];
  for (const authorId of Object.keys(byAuthor)) {
    const user = usersById[authorId];
    if (!user) continue;
    const followers = (user.public_metrics && user.public_metrics.followers_count) || 0;
    const authorTweets = byAuthor[authorId];

    const rates = authorTweets.map(t => {
      const m = t.public_metrics || {};
      const engagements = (Number(m.like_count) || 0) + (Number(m.retweet_count) || 0) + (Number(m.reply_count) || 0);
      return followers > 0 ? engagements / followers : 0;
    });
    const engagementRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0;

    const latestDate = authorTweets.map(t => t.created_at).filter(Boolean).sort().reverse()[0];
    const daysSinceLastPost = latestDate ? Math.floor((Date.now() - new Date(latestDate).getTime()) / 86400000) : null;

    candidates.push({
      handle: `@${user.username}`,
      platform: 'X',
      country: '',
      followers,
      engagementRate,
      nicheFit: 'Medium',
      daysSinceLastPost,
      email: extractEmailFromText(user.description),
      profileUrl: `https://x.com/${user.username}`,
      seenKey: `x_${authorId}`, // user ID, stable even if they change their @handle
      source: 'x-discovery'
    });
  }
  return candidates;
}

// Minimal CSV parser (handles quoted fields with embedded commas) so a
// Modash export — or an export of the original Creator CRM spreadsheet —
// can be pasted straight in without a new dependency. Header matching is
// alias-based and case-insensitive so either source works unmodified.
function parseCreatorCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter(l => l.trim().length);
  if (!lines.length) return [];
  const parseLine = (line) => {
    const out = []; let cur = ''; let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cur += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim());
  };
  const headers = parseLine(lines[0]).map(h => h.toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => { row[h] = cells[idx] || ''; });
    rows.push(row);
  }
  return rows;
}

const CREATOR_FIELD_ALIASES = {
  handle: ['handle', 'name', 'username', 'handle / name'],
  platform: ['platform'],
  country: ['country', 'location'],
  followers: ['followers'],
  engagementRate: ['engagement rate', 'engagementrate', 'engagement'],
  nicheFit: ['niche fit', 'nichefit'],
  daysSinceLastPost: ['days since last post', 'dayssincelastpost'],
  email: ['email']
};
function pickCreatorField(row, field) {
  for (const alias of CREATOR_FIELD_ALIASES[field]) {
    if (row[alias] !== undefined) return row[alias];
  }
  return '';
}

// Same "one template, conditional params" pattern as sendCustomerDiscountEmail
// above: all three stages of the outreach sequence (initial ask, follow-up 1,
// follow-up 2) go through the single Brevo template #8, and the isInitial /
// isFollowUp1 / isFollowUp2 flags let the template show the right block.
async function sendCreatorOutreachEmail(creator, stage) {
  if (!BREVO_API_KEY || !creator.email) return { ok: false, error: 'Missing Brevo API key or recipient email.' };
  try {
    const emailRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: creator.email, name: creator.handle || undefined }],
        templateId: BREVO_CREATOR_OUTREACH_TEMPLATE_ID,
        params: {
          name: creator.handle || 'there',
          platform: creator.platform || 'social',
          tier: creator.tier || '',
          isInitial: stage === 'initial',
          isFollowUp1: stage === 'followup1',
          isFollowUp2: stage === 'followup2',
          affiliateUrl: AFFILIATE_SITE_URL,
          shopUrl: PUBLIC_SITE_URL,
          bannerImageUrl: CREATOR_OUTREACH_BANNER_URL
        }
      })
    });
    if (!emailRes.ok) {
      const txt = await emailRes.text().catch(() => null);
      return { ok: false, error: `Brevo ${emailRes.status}: ${(txt || '').slice(0, 160)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e.message || String(e)).slice(0, 160) };
  }
}

const CREATOR_DAILY_SEND_CAP = 100; // raised from 40 — moving faster toward the 1,000-creator target; keep an eye on reply/open rates as this ramps up on a still-young authenticated domain
const CREATOR_FOLLOWUP_GAP_DAYS = 4;
const CREATOR_MAX_FOLLOWUPS = 2; // after this, auto-marked Declined so nobody gets chased indefinitely

// Runs the whole outreach cycle once: initial emails to any "Not Contacted"
// creator (highest score first, capped per run), then follow-ups to anyone
// silent for CREATOR_FOLLOWUP_GAP_DAYS+ days. Also callable directly from
// the admin dashboard's "Send outreach now" button, not just the cron.
async function runDailyCreatorOutreachCycle() {
  if (!db) return { initialSent: 0, followUpsSent: 0 };
  const now = admin.firestore.Timestamp.now();
  const nowMs = Date.now();

  // Everyone "Not Contacted" is eligible — no tier gate. Sorted highest
  // score first, so the strongest fits still get reached before weaker
  // ones, but nobody is permanently excluded from the automatic cycle
  // purely for scoring lower.
  let initialSent = 0;
  const initialSnap = await db.collection('creators')
    .where('status', '==', 'Not Contacted')
    .orderBy('score', 'desc')
    .limit(CREATOR_DAILY_SEND_CAP)
    .get();
  for (const doc of initialSnap.docs) {
    if (initialSent >= CREATOR_DAILY_SEND_CAP) break;
    const creator = doc.data();
    if (!creator.email) continue;
    const result = await sendCreatorOutreachEmail(creator, 'initial');
    if (result.ok) {
      await doc.ref.update({ status: 'Contacted', dateContacted: now });
      initialSent++;
    } else {
      await doc.ref.update({ notes: `Send failed: ${result.error}` });
    }
    await new Promise(r => setTimeout(r, 300)); // small pause between sends
  }

  let followUpsSent = 0;
  const followUpSnap = await db.collection('creators')
    .where('status', 'in', ['Contacted', 'Follow-up 1'])
    .get();
  for (const doc of followUpSnap.docs) {
    if (followUpsSent >= CREATOR_DAILY_SEND_CAP) break;
    const creator = doc.data();
    if (!creator.email || creator.replied === 'Y') continue;
    const lastTouch = creator.lastFollowUp || creator.dateContacted;
    if (!lastTouch) continue;
    const lastTouchMs = lastTouch.toMillis ? lastTouch.toMillis() : new Date(lastTouch).getTime();
    const daysSince = (nowMs - lastTouchMs) / (1000 * 60 * 60 * 24);
    if (daysSince < CREATOR_FOLLOWUP_GAP_DAYS) continue;

    const followUpCount = Number(creator.followUpCount) || 0;
    if (followUpCount >= CREATOR_MAX_FOLLOWUPS) {
      await doc.ref.update({ status: 'Declined' });
      continue;
    }
    const stage = followUpCount === 0 ? 'followup1' : 'followup2';
    const result = await sendCreatorOutreachEmail(creator, stage);
    if (result.ok) {
      await doc.ref.update({
        status: followUpCount === 0 ? 'Follow-up 1' : 'Follow-up 2',
        lastFollowUp: now,
        followUpCount: followUpCount + 1
      });
      followUpsSent++;
    } else {
      await doc.ref.update({ notes: `Follow-up failed: ${result.error}` });
    }
    await new Promise(r => setTimeout(r, 300));
  }

  return { initialSent, followUpsSent };
}

// Runs once per Lagos calendar day, backed by a Firestore doc (not just an
// in-memory flag) so a server restart doesn't trigger a duplicate run —
// same guard pattern as maybeRunWeeklyPayoutCheck above.
// Writes one entry to the activity log every time outreach actually sends
// something — automatic daily cycle, "Send outreach now", or "Send to
// selected". This is what powers the terminal-style log screen in the
// dashboard, so anything that happened while the admin wasn't watching
// (the daily cron, mainly) still shows up when they check back.
async function logCreatorOutreachRun(entry) {
  if (!db) return;
  try {
    await db.collection('creatorOutreachLogs').add({
      ...entry,
      at: admin.firestore.Timestamp.now()
    });
  } catch (err) {
    console.error('[creator-outreach] failed to write log entry', err);
  }
}

async function maybeRunDailyCreatorOutreach() {
  if (!db) return;
  try {
    const now = lagosNow();
    const dayKey = now.toISOString().slice(0, 10);
    const stateRef = db.collection('meta').doc('creatorOutreachSchedule');
    const stateDoc = await stateRef.get();
    if (stateDoc.exists && stateDoc.data().lastRunDay === dayKey) return;

    const result = await runDailyCreatorOutreachCycle();
    await stateRef.set({ lastRunDay: dayKey, lastRunAt: admin.firestore.Timestamp.now(), lastRunResult: result }, { merge: true });
    await logCreatorOutreachRun({ source: 'auto', ...result });
    console.log('[creator-outreach] daily run:', result);
  } catch (err) {
    console.error('[creator-outreach] daily run failed', err);
    await logCreatorOutreachRun({ source: 'auto', error: err.message || 'Daily run failed' });
  }
}

if (db) {
  maybeRunDailyCreatorOutreach();
  setInterval(maybeRunDailyCreatorOutreach, 60 * 60 * 1000);
}

// ── Activity digest (retention email) ───────────────────────────────────────
// Twice a day — 12:00 PM and 7:00 PM, Lagos time — everyone with new
// likes/comments/follows/reposts (or a real jump in post views) since the
// last run gets ONE email covering all of it. This exists specifically so
// we're not also firing an email per individual event on top of the
// in-app notification center that already does that in real time.
//
// The "smart" part lives here, not in the Brevo template: real names
// (pulled straight off the notification docs — no separate lookup),
// pluralized/prioritized into a single most-relevant headline per person,
// so "Sarah just followed you!" beats a flat "You have 1 new notification"
// even though the template itself is a static layout.
const DIGEST_TYPE_GROUPS = {
  follow: 'follows',
  article_like: 'likes',
  new_comment: 'comments',
  comment_reply: 'comments',
  comment_like: 'comments',
  repost: 'reposts',
  repost_quote: 'reposts'
};

// "Sarah" / "Sarah and David" / "Sarah, David and 4 others"
// `total` is the real headcount behind `names`. For grouped types
// (follows/likes/reposts) a bucket doc only keeps the last few actor
// names (see upsertGrouped's .slice(-5) in notifications.js), so "and N
// others" has to be computed off the true totalCount, not off however
// many names happened to survive that cap — otherwise "220 new
// followers: Chidi and 3 others" undercounts everyone past the cap.
function formatActorList(names, total) {
  const uniq = [...new Set(names.filter(Boolean))];
  if (!uniq.length) return 'Someone';
  const count = total || uniq.length;
  if (uniq.length === 1) {
    if (count <= 1) return uniq[0];
    const rest = count - 1;
    return `${uniq[0]} and ${rest} other${rest > 1 ? 's' : ''}`;
  }
  if (count <= 2) return `${uniq[0]} and ${uniq[1]}`;
  const rest = Math.max(count - 2, 1);
  return `${uniq[0]}, ${uniq[1]} and ${rest} other${rest > 1 ? 's' : ''}`;
}

// Sums current viewCount across everything a user has authored, so a
// digest can report "47 new views" as a delta against last time — the
// viewCount fields themselves (articleMeta/postMeta) are lifetime totals,
// there's no time-windowed view log to query directly.
async function currentTotalViews(uid) {
  const [articleSnap, postSnap] = await Promise.all([
    db.collection('articles').where('authorUid', '==', uid).get(),
    db.collection('posts').where('authorUid', '==', uid).get()
  ]);
  const metaRefs = [
    ...articleSnap.docs.map(d => db.collection('articleMeta').doc(d.id)),
    ...postSnap.docs.map(d => db.collection('postMeta').doc(d.id))
  ];
  if (!metaRefs.length) return 0;
  const metaSnaps = await Promise.all(metaRefs.map(r => r.get().catch(() => null)));
  return metaSnaps.reduce((sum, s) => sum + ((s && s.exists && s.data().viewCount) || 0), 0);
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// A few variants per scenario, picked randomly each send, so the subject
// doesn't read as the exact same robotic line every single time — nothing
// is tracked about which variant went out, so repeats are fine.
const DIGEST_SUBJECT_POOLS = {
  follow: (name) => [`🎉 ${name} just followed you!`, `👋 New follower alert: ${name}`, `🚀 ${name} is now following you`],
  comment: (name, first) => [`💬 ${name} just commented on your content`, `🔥 People are talking about your post, ${first}`, `👀 ${name} left you a comment`],
  repost: (name, first) => [`🔁 ${name} just reposted your content`, `📣 Your content is spreading, ${first}`],
  like: (name) => [`❤️ ${name} liked your content`, `🔥 ${name} is loving what you posted`, `💛 Your content just got some love from ${name}`],
  views: (_, first) => [`👀 Your content is getting noticed, ${first}`, `📈 More eyes on your content today`, `🚀 ${first}, people are discovering your content`]
};
const DIGEST_PREVIEW_FALLBACKS = [`Tap to see everything that happened today 👇`, `Open up for the full update`, `Here's everything since your last check-in`];

async function sendDigestEmail(user, groups, viewDelta) {
  const { follows, likes, comments, reposts } = groups;
  const firstName = (user.name || 'there').split(' ')[0];

  // Priority order — the single most exciting thing leads, not just
  // whatever happened to be first. A new follower beats a like; a
  // view-count bump only leads when there's genuinely nothing else.
  let primaryType = null, primaryName = null;
  if (follows.count) { primaryType = 'follow'; primaryName = formatActorList(follows.names, follows.count); }
  else if (comments.count) { primaryType = 'comment'; primaryName = formatActorList(comments.names, comments.count); }
  else if (reposts.count) { primaryType = 'repost'; primaryName = formatActorList(reposts.names, reposts.count); }
  else if (likes.count) { primaryType = 'like'; primaryName = formatActorList(likes.names, likes.count); }
  else if (viewDelta > 0) { primaryType = 'views'; }
  else return { ok: false, skipped: true };

  const headlineByType = {
    follow: `${primaryName} just followed you! 🎉`,
    comment: `${primaryName} commented on your content 💬`,
    repost: `${primaryName} reposted your content 🔁`,
    like: `${primaryName} liked your content ❤️`,
    views: `People are discovering your content more 👀`
  };
  const headline = headlineByType[primaryType];
  const subject = pick(DIGEST_SUBJECT_POOLS[primaryType](primaryName, firstName));

  const lines = [];
  if (follows.count) lines.push({ type: 'follow', emoji: '👤', text: `${follows.count} new follower${follows.count > 1 ? 's' : ''}: ${formatActorList(follows.names, follows.count)}` });
  if (likes.count) lines.push({ type: 'like', emoji: '❤️', text: `${likes.count} like${likes.count > 1 ? 's' : ''} from ${formatActorList(likes.names, likes.count)}` });
  if (comments.count) lines.push({ type: 'comment', emoji: '💬', text: `${comments.count} comment${comments.count > 1 ? 's' : ''} from ${formatActorList(comments.names, comments.count)}` });
  if (reposts.count) lines.push({ type: 'repost', emoji: '🔁', text: `${reposts.count} repost${reposts.count > 1 ? 's' : ''} from ${formatActorList(reposts.names, reposts.count)}` });
  if (viewDelta > 0) lines.push({ type: 'views', emoji: '👀', text: `${viewDelta} new view${viewDelta > 1 ? 's' : ''} on your content` });

  // Preview/preheader text teases whatever's NOT already in the subject
  // line, so opening the email feels worth it instead of just repeating
  // what they already read in the inbox list. Falls back to a generic
  // curiosity line when the subject already covered the only thing that happened.
  const otherLines = lines.filter(l => l.type !== primaryType);
  const previewText = otherLines.length
    ? `Plus ${otherLines.map(l => l.text.split(' from ')[0].split(': ')[0]).join(' and ')} waiting for you 👇`
    : pick(DIGEST_PREVIEW_FALLBACKS);

  const summaryHtml = lines.map(l => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;">
      <tr>
        <td style="width:28px;vertical-align:top;font-size:16px;">${l.emoji}</td>
        <td style="font-family:'Inter',Arial,sans-serif;font-size:14px;color:#0f172a;line-height:1.5;">${l.text}</td>
      </tr>
    </table>`).join('');

  if (!BREVO_API_KEY || !user.email) return { ok: false, error: 'missing key/email' };
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: user.email, name: user.name || undefined }],
        subject,
        templateId: BREVO_DIGEST_TEMPLATE_ID,
        params: { first_name: firstName, headline, summary_html: summaryHtml, cta_link: 'https://mindshiftbooks.shop/articles', preview_text: previewText }
      })
    });
    if (!res.ok) { const txt = await res.text().catch(() => null); return { ok: false, error: txt }; }
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
}

async function runProfileDigestCycle(windowStartMs) {
  if (!db) return { emailsSent: 0, recipientsChecked: 0 };
  const windowStart = admin.firestore.Timestamp.fromMillis(windowStartMs);

  const notifSnap = await db.collection('notifications')
    .where('lastAt', '>=', windowStart)
    .get();

  // Two tiny lookups (only users who opted out / recently resumed — .select()
  // with no fields returns just doc IDs) so opted-out users are dropped
  // BEFORE any per-user work below.
  //  - optedOut: anyone with the digest switched off.
  //  - resumedAt: anyone who switched it back ON since this window began.
  //    Their notifications from before the switch-on moment are ignored, so
  //    turning it back on never sends a "here's what happened while it was
  //    off" digest (the view baseline is reset separately, in the PATCH route).
  const [offSnap, resumedSnap] = await Promise.all([
    db.collection('users').where('emailPrefs.activityDigest', '==', false).select().get(),
    db.collection('users').where('emailPrefs.activityDigestResumedAt', '>=', windowStart)
      .select('emailPrefs.activityDigestResumedAt').get()
  ]);
  const optedOut = new Set(offSnap.docs.map(d => d.id));
  const resumedAt = new Map();
  resumedSnap.docs.forEach(d => {
    const t = d.get('emailPrefs.activityDigestResumedAt');
    if (t && t.toMillis) resumedAt.set(d.id, t.toMillis());
  });
  const skippedOptOut = new Set();

  // Follows/likes/reposts are grouped client-side into 3-hour bucket docs
  // (notifications.js: upsertGrouped) — a single Firestore doc can carry
  // totalCount: 220 and actorNames: [last 5] representing 220 separate
  // people. Comments are never grouped (one doc per comment), so they
  // naturally fall back to the single actorName form. `count` sums
  // totalCount (falling back to 1 for ungrouped docs) so it always reflects
  // real people, never Firestore document count. Only the name list is
  // capped, never the number — formatActorList uses the real `count`
  // above to say "and N others" correctly even past that cap.
  const NAME_CAP = 10;
  const byRecipient = new Map();
  notifSnap.docs.forEach(d => {
    const n = d.data();
    const group = DIGEST_TYPE_GROUPS[n.type];
    if (!group || !n.recipientUid) return;
    if (optedOut.has(n.recipientUid)) { skippedOptOut.add(n.recipientUid); return; }
    const floor = resumedAt.get(n.recipientUid);
    if (floor && n.lastAt && n.lastAt.toMillis && n.lastAt.toMillis() < floor) return;
    if (!byRecipient.has(n.recipientUid)) {
      byRecipient.set(n.recipientUid, {
        follows: { names: [], count: 0 }, likes: { names: [], count: 0 },
        comments: { names: [], count: 0 }, reposts: { names: [], count: 0 }
      });
    }
    const bucket = byRecipient.get(n.recipientUid)[group];
    const docCount = n.totalCount || 1;
    const docNames = (Array.isArray(n.actorNames) && n.actorNames.length) ? n.actorNames : [n.actorName || 'Someone'];
    bucket.count += docCount;
    docNames.forEach(name => { if (bucket.names.length < NAME_CAP) bucket.names.push(name); });
  });

  let emailsSent = 0, skippedQuiet = 0;
  for (const [uid, groups] of byRecipient.entries()) {
    try {
      const userSnap = await db.collection('users').doc(uid).get();
      if (!userSnap.exists) continue;
      const user = userSnap.data();
      if (!user.email) continue;
      // Last-moment safety check: they may have switched it off while this
      // cycle was already running.
      if (user.emailPrefs && user.emailPrefs.activityDigest === false) continue;
      // In their night → skip this slot (the notifications are still in the
      // app; the view baseline isn't advanced, so nothing is double-counted).
      if (isQuietHourFor(user.tz)) { skippedQuiet++; continue; }

      const currentViews = await currentTotalViews(uid);
      const viewDelta = Math.max(0, currentViews - (user.lastDigestViewTotal || 0));

      const result = await sendDigestEmail(user, groups, viewDelta);
      if (result.ok) emailsSent++;

      // Snapshot regardless of send outcome — an email-send failure shouldn't
      // cause the same view-delta to be reported twice next cycle.
      await db.collection('users').doc(uid).set({ lastDigestViewTotal: currentViews }, { merge: true }).catch(() => null);
      await new Promise(r => setTimeout(r, 250)); // small pause between sends, same courtesy as the outreach cron
    } catch (err) {
      console.error('[digest] failed for recipient', uid, err);
    }
  }

  return { emailsSent, recipientsChecked: byRecipient.size, skippedOptOut: skippedOptOut.size, skippedQuiet };
}

// Hourly check, same guard pattern as the other scheduled jobs — a
// Firestore doc tracks the last slot ("YYYY-MM-DD-AM" / "-PM") that
// actually ran, so a restart can never trigger a duplicate send for a slot
// already sent, and a slot that was missed (server was down right at
// noon) still fires on the very next hourly tick instead of being skipped
// for the whole day.
async function maybeRunProfileDigest() {
  if (!db) return;
  try {
    const now = lagosNow();
    const hour = now.getUTCHours(); // Lagos-shifted clock, same convention as lagosNow() everywhere else
    let slot = null;
    if (hour >= 19) slot = 'PM';
    else if (hour >= 12) slot = 'AM';
    if (!slot) return;

    const dayKey = now.toISOString().slice(0, 10);
    const slotKey = `${dayKey}-${slot}`;
    const stateRef = db.collection('meta').doc('profileDigestSchedule');
    const stateDoc = await stateRef.get();
    const prev = stateDoc.exists ? stateDoc.data() : null;
    if (prev && prev.lastRunSlot === slotKey) return;

    // Window = since the last successful run, defaulting to 12h back for the
    // very first run ever (so day one doesn't email people about their
    // entire notification history at once).
    const windowStartMs = (prev && prev.lastRunAt) ? prev.lastRunAt.toMillis() : (Date.now() - 12 * 60 * 60 * 1000);
    const result = await runProfileDigestCycle(windowStartMs);

    await stateRef.set({ lastRunSlot: slotKey, lastRunAt: admin.firestore.Timestamp.now(), lastRunResult: result }, { merge: true });
    console.log('[digest] slot run:', slotKey, result);
  } catch (err) {
    console.error('[digest] run failed', err);
  }
}

if (db && DIGEST_EMAILS_ENABLED) {
  maybeRunProfileDigest();
  setInterval(maybeRunProfileDigest, 60 * 60 * 1000);
}

// ── Reward reminder emails (profile not finished / voucher unused) ──────────
// Two afternoon sends, Mon / Wed / Fri, Lagos time, both through the digest
// template (#9, BREVO_DIGEST_TEMPLATE_ID). The template shows the normal
// activity summary unless one of the two flags below is true, so the 12 PM /
// 7 PM digest is completely unaffected.
//   3 PM → is_profile_nudge:    hasn't claimed the ₦2,000 voucher yet (profile not finished)
//   5 PM → is_voucher_reminder: claimed the voucher, hasn't used it
// Same email for everyone in each group — no progress numbers. Each user is
// marked with users/{uid}.nudges.<kind>.lastDay, so a restart or an extra
// hourly tick can never send the same person twice in a day.
const NUDGE_DAYS = [1, 3, 5];          // Mon, Wed, Fri (Lagos-shifted clock, Sun=0)
const NUDGE_MAX_PER_TICK = 300;        // safety cap per hourly tick
const NUDGE_VOUCHER_FALLBACK = 2000;
const NUDGE_KINDS = {
  profile: { startHour: 15, endHour: 17 }, // 3 PM (a missed tick still catches up until 5 PM)
  voucher: { startHour: 17, endHour: 19 }  // 5 PM (catches up until 7 PM)
};

const nairaFmt = (n) => '₦' + String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const NUDGE_COPY = {
  profile: {
    // Only this subject: it's the one that landed in Gmail's Inbox; the versions
    // with the ₦ amount, the 🎁 emoji or "free" in the subject went to Promotions.
    subjects: () => [
      `You haven't claimed your Creator badge`
    ],
    headlines: (first, amt) => [
      `You're leaving ${amt} on the table.`,
      `Your Creator badge is still unclaimed.`,
      `${amt} free — you just haven't unlocked it yet.`
    ],
    previews: (amt) => [
      `Your profile isn't complete yet — here's what you're missing 👇`,
      `${amt} + your Creator badge are waiting`,
      `Finish your profile to unlock both 🎁`
    ]
  },
  voucher: {
    // Plain, personal wording like the 3 PM subject that reached the Inbox — no ₦ amount,
    // no emoji, no "free" — since every version with those went to Promotions.
    subjects: (first) => [
      `You haven't used your voucher yet, ${first}`,
      `You haven't used your reward yet`,
      `${first}, your voucher hasn't been used`
    ],
    headlines: (first, amt) => [
      `That ${amt} is already yours.`,
      `You earned ${amt} — use it.`,
      `Your ${amt} voucher is ready to spend.`
    ],
    previews: (amt) => [
      `It's applied automatically at checkout`,
      `You already earned it — pick your next book`,
      `It's already on your account`
    ]
  }
};

async function sendRewardNudgeEmail(user, kind) {
  if (!BREVO_API_KEY || !user.email) return { ok: false, error: 'missing key/email' };
  const firstName = (user.name || 'there').split(' ')[0];
  const amount = nairaFmt(kind === 'voucher'
    ? ((user.ebookVoucher && user.ebookVoucher.amount) || NUDGE_VOUCHER_FALLBACK)
    : NUDGE_VOUCHER_FALLBACK);
  const copy = NUDGE_COPY[kind];
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: user.email, name: user.name || undefined }],
        subject: pick(copy.subjects(firstName, amount)),
        templateId: BREVO_DIGEST_TEMPLATE_ID,
        params: {
          first_name: firstName,
          headline: pick(copy.headlines(firstName, amount)),
          preview_text: pick(copy.previews(amount)),
          voucher_amount: amount,
          is_profile_nudge: kind === 'profile',
          is_voucher_reminder: kind === 'voucher',
          cta_link: kind === 'profile' ? `${PUBLIC_SITE_URL}/complete-profile` : `${PUBLIC_SITE_URL}/books`
        }
      })
    });
    if (!res.ok) { const txt = await res.text().catch(() => null); return { ok: false, error: `Brevo ${res.status}: ${(txt || '').slice(0, 160)}` }; }
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
}

async function runRewardNudgeCycle(kind, dayKey) {
  // Voucher reminders can be queried directly. "Hasn't claimed" can't (Firestore
  // != skips docs where the field is missing), so the profile nudge reads all
  // users but only pulls the handful of fields it needs.
  // NOTE: 'profile' also needs photo/cover/bio/categories — this nudge is about
  // the profile itself being finished, which is NOT the same as ebookVoucher.claimed
  // (that only flips once the whole checklist — profile + 10 follows + content +
  // 10 likes — is done). Using the voucher flag here was sending this email to
  // people whose profile was already complete but hadn't finished the rest of
  // the checklist yet. See claim-profile-voucher for the matching profileDone logic.
  const fields = kind === 'profile'
    ? ['name', 'email', 'ebookVoucher', 'emailPrefs', 'nudges', 'tz', 'photo', 'cover', 'bio', 'categories']
    : ['name', 'email', 'ebookVoucher', 'emailPrefs', 'nudges', 'tz'];
  const base = kind === 'voucher' ? db.collection('users').where('ebookVoucher.claimed', '==', true) : db.collection('users');
  const snap = await base.select(...fields).get();

  let sent = 0, failed = 0, skippedOptOut = 0;
  for (const doc of snap.docs) {
    if (sent >= NUDGE_MAX_PER_TICK) break;
    const u = doc.data();
    if (!u.email) continue;
    const v = u.ebookVoucher;
    if (kind === 'profile') {
      const hasPhoto = !!u.photo;
      const hasCover = !!u.cover;
      const hasBio = !!(u.bio && String(u.bio).trim());
      const hasCategories = Array.isArray(u.categories) && u.categories.length > 0;
      if (hasPhoto && hasCover && hasBio && hasCategories) continue;    // profile itself is done — this nudge doesn't apply
    }
    if (kind === 'voucher' && (!v || !v.claimed || v.used)) continue;   // nothing left to use
    if (u.emailPrefs && u.emailPrefs.activityDigest === false) { skippedOptOut++; continue; }
    if (isQuietHourFor(u.tz)) continue; // their night — try again next Mon/Wed/Fri
    const n = u.nudges || {};
    if (n[kind] && n[kind].lastDay === dayKey) continue;                // already sent today
    if (kind === 'voucher' && n.profile && n.profile.lastDay === dayKey) continue; // just got the 3 PM one

    const result = await sendRewardNudgeEmail(u, kind);
    if (result.ok) {
      sent++;
      await doc.ref.set({ nudges: { [kind]: { lastDay: dayKey, count: admin.firestore.FieldValue.increment(1) } } }, { merge: true }).catch(() => null);
    } else {
      failed++;
      console.error('[reward-nudge] send failed:', kind, doc.id, result.error);
    }
    await new Promise(r => setTimeout(r, 250)); // small pause between sends, same courtesy as the digest
  }
  return { sent, failed, skippedOptOut };
}

let rewardNudgeRunning = false;
async function maybeRunRewardNudges() {
  if (!db || !BREVO_API_KEY || rewardNudgeRunning) return;
  rewardNudgeRunning = true;
  try {
    const now = lagosNow();
    if (!NUDGE_DAYS.includes(now.getUTCDay())) return;
    const hour = now.getUTCHours(); // Lagos-shifted clock, same convention as the digest
    const dayKey = now.toISOString().slice(0, 10);
    for (const kind of Object.keys(NUDGE_KINDS)) {
      const w = NUDGE_KINDS[kind];
      if (hour < w.startHour || hour >= w.endHour) continue;
      const result = await runRewardNudgeCycle(kind, dayKey);
      if (result.sent || result.failed) console.log('[reward-nudge]', kind, dayKey, result);
    }
  } catch (err) {
    console.error('[reward-nudge] run failed', err);
  } finally {
    rewardNudgeRunning = false;
  }
}

if (db && DIGEST_EMAILS_ENABLED) {
  maybeRunRewardNudges();
  setInterval(maybeRunRewardNudges, 60 * 60 * 1000);
}

// ── Founding Creator weekly evaluation ──────────────────────────────────────
// No external cron / Render cron service needed — same self-scheduling
// pattern as the digest above: an hourly tick inside this already-running
// process checks whether a new tracked week has started (guarded by a
// Firestore doc so a restart can never double-run, and a missed hour just
// catches up on the next tick) and, only then, walks every active/faded
// badge and decides who stays, who fades, and who loses it for good.
async function runFoundingCreatorWeeklyCycle() {
  if (!db) return { checked: 0, active: 0, faded: 0, lost: 0 };
  const nowMs = Date.now();
  // Only badges whose owner's Monday has arrived (nextEvalAt <= now) — usually none, so this is ~1 read.
  const snap = await db.collection('users')
    .where('creatorBadge.nextEvalAt', '<=', admin.firestore.Timestamp.fromMillis(nowMs)).get();

  let checked = 0, active = 0, faded = 0, lost = 0;
  for (const doc of snap.docs) {
    const u = doc.data();
    const fc = u.creatorBadge;
    if (!fc || (fc.status !== 'active' && fc.status !== 'faded' && fc.status !== 'lost')) {
      // Nothing left to evaluate (malformed) — stop scheduling it.
      await doc.ref.update({ 'creatorBadge.nextEvalAt': admin.firestore.FieldValue.delete() }).catch(() => null);
      continue;
    }
    checked++;
    const tz = fcUserTz(u);
    const thisWeekKey = localWeekKey(tz, nowMs);                                    // this creator's own Monday
    const nextEvalTs = admin.firestore.Timestamp.fromMillis(nextLocalMondayMs(tz, nowMs));
    const weekStartTs = admin.firestore.Timestamp.fromMillis(localMondayStartMs(tz, nowMs));

    // Still waiting for the Monday their tracking starts (launch grace / late-week earners).
    if (fc.pendingStart) {
      const startKey = fcPendingStartKey(fc);
      try {
        if (startKey && thisWeekKey >= startKey) {
          const totals = await currentContentTotals(doc.id);
          await doc.ref.update({
            'creatorBadge.pendingStart': false,
            'creatorBadge.snapshot': totals,
            'creatorBadge.weekStart': weekStartTs,
            'creatorBadge.lastCheckedWeek': thisWeekKey,
            'creatorBadge.nextEvalAt': nextEvalTs
          });
        } else {
          await doc.ref.update({ 'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(startKey ? zonedMidnightFromKeyMs(tz, startKey) : nextLocalMondayMs(tz, nowMs)) });
        }
      } catch (err) { console.error('[founding-creator] start-tracking failed for', doc.id, err); }
      active++; continue;
    }
    // Win-back challenge waiting for its Monday: take the fresh snapshot when it arrives, judge a week later.
    if (fc.winBackPending) {
      const startKey = fc.winBackStartKey || null;
      try {
        if (!startKey || thisWeekKey >= startKey) {
          const totals = await currentContentTotals(doc.id);
          await doc.ref.update({
            'creatorBadge.winBackPending': false,
            'creatorBadge.winBackStartKey': admin.firestore.FieldValue.delete(),
            'creatorBadge.snapshot': totals,
            'creatorBadge.weekStart': weekStartTs,
            'creatorBadge.lastCheckedWeek': thisWeekKey,
            'creatorBadge.nextEvalAt': nextEvalTs
          });
        } else {
          await doc.ref.update({ 'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(zonedMidnightFromKeyMs(tz, startKey)) });
        }
      } catch (err) { console.error('[founding-creator] win-back start failed for', doc.id, err); }
      lost++; continue;
    }
    // Already judged for this local week (or earned this week — their first tracked week isn't over):
    // nothing to judge, just line up the next Monday.
    if (fc.lastCheckedWeek && fc.lastCheckedWeek >= thisWeekKey) {
      try { await doc.ref.update({ 'creatorBadge.nextEvalAt': nextEvalTs }); } catch (err) { console.error('[founding-creator] reschedule failed for', doc.id, err); }
      if (fc.status === 'active') active++; else faded++;
      continue;
    }
    try {
      const totals = await currentContentTotals(doc.id);
      const s = fc.snapshot || { content: 0, views: 0, engagement: 0 };
      const gained = {
        content: Math.max(0, totals.content - s.content),
        views: Math.max(0, totals.views - s.views),
        engagement: Math.max(0, totals.engagement - s.engagement)
      };
      const met = gained.content >= FOUNDING_CREATOR_TARGET.content &&
                  gained.views >= FOUNDING_CREATOR_TARGET.views &&
                  gained.engagement >= FOUNDING_CREATOR_TARGET.engagement;

      let newStatus, missedAt;
      if (fc.status === 'active') {
        // First miss → one grace week, faded and hidden from other users.
        newStatus = met ? 'active' : 'faded';
        missedAt = met ? null : thisWeekKey;
      } else if (fc.status === 'lost') {
        // Lost badges can be won back: hit a full week's target and it returns on its own.
        newStatus = met ? 'active' : 'lost';
        missedAt = met ? null : fc.missedAt;
      } else {
        // Already faded — meeting the target this week restores it;
        // missing it a second week running loses it (it can still be won back the same way).
        newStatus = met ? 'active' : 'lost';
        missedAt = met ? null : fc.missedAt;
      }

      const update = {
        'creatorBadge.status': newStatus,
        'creatorBadge.lastCheckedWeek': thisWeekKey,
        'creatorBadge.missedAt': missedAt
      };
      // Emails ride along in the same write as the status change (queued, not
      // sent here — see the Founding Creator emails block further down; they go out
      // in the creator's own daytime).
      if (fc.status === 'lost' && newStatus === 'active') { update['creatorBadge.emailQueue'] = fcQueuedEmail('regained'); update['creatorBadge.winBackNudged'] = false; }
      else if (fc.status === 'faded' && newStatus === 'active') update['creatorBadge.emailQueue'] = fcQueuedEmail('welcomeBack');
      else if (fc.status !== 'lost' && newStatus === 'lost') update['creatorBadge.emailQueue'] = fcQueuedEmail('removed');
      else if (fc.status === 'active' && newStatus === 'faded') update['creatorBadge.emailQueue'] = fcQueuedEmail('faded');
      else if (fc.status === 'active' && newStatus === 'active') update['creatorBadge.emailQueue'] = fcQueuedEmail('newWeek');
      // A lost badge keeps being tracked: a fresh weekly snapshot, judged again next Monday.
      update['creatorBadge.snapshot'] = totals;
      update['creatorBadge.weekStart'] = weekStartTs;
      update['creatorBadge.nextEvalAt'] = nextEvalTs;
      await doc.ref.update(update);
      if (newStatus === 'active') active++; else if (newStatus === 'faded') faded++; else lost++;
    } catch (err) {
      console.error('[founding-creator] eval failed for', doc.id, err);
    }
  }
  return { checked, active, faded, lost };
}

// Win-back challenge for a removed badge: it begins on the creator's NEXT Monday 00:00 (their local time)
// and runs one full Monday-Sunday week, never "from now". Until that Monday the badge is parked in
// winBackPending; the Monday evaluator takes the fresh snapshot, and the Monday after that judges it.
function fcWinBackPendingFields(tz, nowMs) {
  const startMs = nextLocalMondayMs(tz, nowMs);
  const key = localWeekKey(tz, startMs + 3600 * 1000);
  return {
    'creatorBadge.winBackPending': true,
    'creatorBadge.winBackStartKey': key,
    'creatorBadge.lastCheckedWeek': localWeekKey(tz, nowMs),
    'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(startMs)
  };
}

// Gives every tracked badge that has no nextEvalAt yet one, so the hourly tick can find it. Runs on the first
// tick after deploy and then once per badge-week as a safety net for any badge created without one. Badge
// holders are few, so the scan is cheap; the hourly path never scans.
let fcAdoptSweepKey = null;
async function adoptFoundingCreatorSchedules() {
  if (!db) return;
  const sweepKey = weekMondayKey(fcNow());
  if (fcAdoptSweepKey === sweepKey) return;
  const stateRef = db.collection('meta').doc('foundingCreatorLocalSchedule');
  const st = await stateRef.get();
  if (st.exists && st.data().lastSweepKey && st.data().lastSweepKey >= sweepKey) { fcAdoptSweepKey = sweepKey; return; }
  const nowMs = Date.now();
  const snap = await db.collection('users').where('creatorBadge.status', 'in', ['active', 'faded', 'lost']).get();
  let adopted = 0;
  for (const doc of snap.docs) {
    const u = doc.data(), fc = u.creatorBadge;
    if (!fc || fc.nextEvalAt) continue;
    const tz = fcUserTz(u);
    let ts;
    if (fc.pendingStart) {
      const startKey = fcPendingStartKey(fc);
      ts = startKey ? zonedMidnightFromKeyMs(tz, startKey) : nextLocalMondayMs(tz, nowMs);
    } else {
      // Judged already for this creator's current local week → wait for the next Monday; otherwise their
      // Monday has already arrived and they're due now.
      ts = (fc.lastCheckedWeek && fc.lastCheckedWeek >= localWeekKey(tz, nowMs)) ? nextLocalMondayMs(tz, nowMs) : localMondayStartMs(tz, nowMs);
    }
    try {
      const upd = { 'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(ts) };
      if (fc.status === 'lost') {
        // Lost before win-back existed: the challenge starts on their next Monday and runs a full week.
        Object.assign(upd, fcWinBackPendingFields(tz, nowMs));
      }
      await doc.ref.update(upd); adopted++;
    }
    catch (err) { console.error('[founding-creator] adopt schedule failed for', doc.id, err); }
  }
  await stateRef.set({ lastSweepKey: sweepKey, lastSweepAt: admin.firestore.Timestamp.now(), adopted }, { merge: true });
  fcAdoptSweepKey = sweepKey;
  if (adopted) console.log('[founding-creator] scheduled', adopted, 'badges on their own Monday');
}

async function maybeRunFoundingCreatorCheck() {
  if (!db) return;
  try {
    await adoptFoundingCreatorSchedules();
    const result = await runFoundingCreatorWeeklyCycle();
    if (result.checked) {
      seoForget('all');   // badges just changed status for many people
      queueCreatorBadgeSync();
      await db.collection('meta').doc('foundingCreatorSchedule').set({ lastRunAt: admin.firestore.Timestamp.now(), lastRunResult: result }, { merge: true });
      console.log('[founding-creator] per-creator Monday run:', result);
    }
  } catch (err) {
    console.error('[founding-creator] weekly run failed', err);
  }
}

// Runs exactly once, ever: the moment the launch grace period's cutoff
// Monday actually arrives, every badge still sitting in "pendingStart"
// gets its real snapshot taken (as of right now, i.e. the actual start of
// their first tracked week — none of the pre-launch days factor in) and
// starts counting for real. Guarded by a Firestore flag, same as the
// migration, so a restart can't re-run it and re-snapshot everyone.
async function maybeActivatePendingFoundingCreators() {
  if (!db) return;
  try {
    const graceUntilMs = await foundingCreatorGraceUntil();
    if (!graceUntilMs) return;
    const now = lagosNow();
    if (now.getTime() < graceUntilMs) return; // grace period still open

    const graceRef = db.collection('meta').doc('foundingCreatorGrace');
    const graceDoc = await graceRef.get();
    if (graceDoc.exists && graceDoc.data().activated) return;

    const snap = await db.collection('users').where('creatorBadge.pendingStart', '==', true).get();
    let activated = 0;
    for (const doc of snap.docs) {
      try {
        const totals = await currentContentTotals(doc.id);
        await doc.ref.update({
          'creatorBadge.pendingStart': false,
          'creatorBadge.snapshot': totals,
          'creatorBadge.weekStart': admin.firestore.Timestamp.fromDate(mondayStartOfWeek(now)),
          'creatorBadge.lastCheckedWeek': weekMondayKey(now),
          'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(nextLocalMondayMs(fcUserTz(doc.data()), Date.now()))
        });
        activated++;
      } catch (err) { console.error('[founding-creator] activate-pending failed for', doc.id, err); }
    }
    await graceRef.set({ activated: true, activatedAt: admin.firestore.Timestamp.now(), activatedCount: activated }, { merge: true });
    seoForget('all');
    console.log('[founding-creator] launch grace period ended — activated', activated, 'pending badges');
  } catch (err) {
    console.error('[founding-creator] activate-pending run failed', err);
  }
}

if (db) {
  maybeRunFoundingCreatorCheck();
  maybeActivatePendingFoundingCreators();
  setInterval(() => { maybeRunFoundingCreatorCheck(); maybeActivatePendingFoundingCreators(); }, 60 * 60 * 1000);
}

// One-time backfill, guarded so it only ever runs once across every deploy/
// restart: (1) any UNUSED already-claimed voucher still at the old ₦1,000
// gets bumped to ₦2,000 — a voucher already spent is left alone since it
// already redeemed its old value; (2) anyone who already meets all 4
// checklist steps but has no foundingCreator record yet gets the badge
// granted immediately, starting in Active status, no re-claim needed.
async function runFoundingCreatorMigration() {
  if (!db) return;
  try {
    const flagRef = db.collection('meta').doc('foundingCreatorMigration');
    const flagDoc = await flagRef.get();
    if (flagDoc.exists && flagDoc.data().done) return;

    const snap = await db.collection('users').where('ebookVoucher.claimed', '==', true).get();
    let voucherBumped = 0, badgesGranted = 0;
    for (const doc of snap.docs) {
      const u = doc.data();
      const updates = {};
      if (u.ebookVoucher && !u.ebookVoucher.used && u.ebookVoucher.amount === 1000) {
        updates['ebookVoucher.amount'] = PROFILE_VOUCHER_AMOUNT;
        voucherBumped++;
      }
      if (!u.creatorBadge || !u.creatorBadge.status) {
        updates.creatorBadge = await buildFoundingCreatorRecord(doc.id, lagosNow());
        badgesGranted++;
      }
      if (Object.keys(updates).length) await doc.ref.update(updates).catch(err => console.error('[founding-creator] migration write failed for', doc.id, err));
    }
    if (badgesGranted) queueCreatorBadgeSync();   // new badges were just granted
    await flagRef.set({ done: true, ranAt: admin.firestore.Timestamp.now(), voucherBumped, badgesGranted }, { merge: true });
    console.log('[founding-creator] one-time migration complete:', { voucherBumped, badgesGranted });
  } catch (err) {
    console.error('[founding-creator] migration failed', err);
  }
}
if (db) runFoundingCreatorMigration();

// One-time only, and separately guarded from the migration above: anyone
// who already had a Founding Creator badge BEFORE this grace-period logic
// existed was still judged on the old, unfair mid-week clock — a short
// first week, or a "faded" status earned while that clock was broken.
// This folds them into the exact same grace reset new/migrated badges
// get: back to Active, parked pending, real tracking starting fresh next
// Monday, same as everyone else. Only runs if the grace window hasn't
// already closed by the time this deploy goes live; already-'lost'
// badges are left alone as a separate, permanent state.
async function realignExistingFoundingCreatorsToGrace() {
  if (!db) return;
  try {
    const flagRef = db.collection('meta').doc('foundingCreatorGraceRealign');
    const flagDoc = await flagRef.get();
    if (flagDoc.exists && flagDoc.data().done) return;

    const graceUntilMs = await foundingCreatorGraceUntil();
    if (!graceUntilMs || lagosNow().getTime() >= graceUntilMs) {
      // Grace window already closed before this could run — nothing to
      // realign against. Mark done so this doesn't keep checking forever.
      await flagRef.set({ done: true, skipped: true, ranAt: admin.firestore.Timestamp.now() }, { merge: true });
      return;
    }

    const snap = await db.collection('users').where('creatorBadge.status', 'in', ['active', 'faded']).get();
    let realigned = 0;
    for (const doc of snap.docs) {
      const fc = doc.data().creatorBadge;
      if (fc.pendingStart) continue; // already on the new grace flow (granted after this deploy)
      try {
        await doc.ref.update({
          'creatorBadge.status': 'active',
          'creatorBadge.pendingStart': true,
          'creatorBadge.weekStart': admin.firestore.Timestamp.fromMillis(graceUntilMs),
          'creatorBadge.snapshot': null,
          'creatorBadge.lastCheckedWeek': null,
          'creatorBadge.missedAt': null
        });
        realigned++;
      } catch (err) { console.error('[founding-creator] realign failed for', doc.id, err); }
    }
    if (realigned) queueCreatorBadgeSync();   // those badges just changed status
    await flagRef.set({ done: true, ranAt: admin.firestore.Timestamp.now(), realigned }, { merge: true });
    console.log('[founding-creator] realigned', realigned, 'existing badges into the launch grace period');
  } catch (err) {
    console.error('[founding-creator] realign run failed', err);
  }
}
if (db) realignExistingFoundingCreatorsToGrace();

// One-time: badges earned Wednesday→now of the CURRENT week (before this
// late-week rule existed) get the same treatment new late-week grants get
// now — badge stays live, goal starts next Monday instead of being judged
// on a few days. Only touches active, still-tracked badges granted this
// week; anyone already evaluated by a Monday run is left alone. Must be
// deployed before Monday's weekly check to have any effect.
async function realignLateWeekFoundingCreators() {
  if (!db) return;
  try {
    const flagRef = db.collection('meta').doc('foundingCreatorLateWeekRealign');
    const flag = await flagRef.get();
    if (flag.exists && flag.data().done) return;
    const now = fcNow();
    const monday = mondayStartOfWeek(now); // badge-week clock (see fcNow)
    const thisWeekKey = weekMondayKey(now);
    const nextMondayMs = monday.getTime() + 7 * 24 * 60 * 60 * 1000;
    // Wednesday 00:00 UTC as a real instant = badge-week start (Mon 12:00 UTC) + 36h.
    const wedCutoffMs = monday.getTime() + 12 * 60 * 60 * 1000 + 36 * 60 * 60 * 1000;
    const snap = await db.collection('users')
      .where('creatorBadge.earnedAt', '>=', admin.firestore.Timestamp.fromMillis(wedCutoffMs)).get();
    let moved = 0;
    for (const doc of snap.docs) {
      const fc = doc.data().creatorBadge;
      if (!fc || fc.status !== 'active' || fc.pendingStart) continue;
      if (fc.lastCheckedWeek !== thisWeekKey) continue; // not granted this week, or already evaluated
      try {
        await doc.ref.update({
          'creatorBadge.pendingStart': true,
          'creatorBadge.weekStart': admin.firestore.Timestamp.fromMillis(nextMondayMs),
          'creatorBadge.snapshot': null,
          'creatorBadge.lastCheckedWeek': null,
          'creatorBadge.missedAt': null,
          'creatorBadge.nextEvalAt': admin.firestore.Timestamp.fromMillis(zonedMidnightFromKeyMs(fcUserTz(doc.data()), new Date(nextMondayMs).toISOString().slice(0, 10)))
        });
        moved++;
      } catch (err) { console.error('[founding-creator] late-week realign failed for', doc.id, err); }
    }
    await flagRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), moved }, { merge: true });
    console.log('[founding-creator] late-week realign: moved', moved, 'badges to start next Monday');
  } catch (err) {
    console.error('[founding-creator] late-week realign run failed', err);
  }
}
if (db) realignLateWeekFoundingCreators();

app.post('/api/track', (req, res) => {
  // Always respond fast; analytics must never slow down or break the page.
  res.status(204).end();
  if (!db) return;
  try {
    const { type, path: p, productId, ref, affCode, archetype, vid: clientVid } = req.body || {};
    if (!TRACK_TYPES.has(type)) return;
    const payload = {
      type,
      path: typeof p === 'string' ? p.slice(0, 200) : null,
      productId: (productId && PRODUCTS[productId]) ? productId : null,
      ref: typeof ref === 'string' ? ref.slice(0, 300) : null,
      createdAt: admin.firestore.Timestamp.now()
    };
    // Which "Who Am I" archetype the result/download/share belongs to —
    // only meaningful for the whoami_* types, kept short since it's just
    // a slug like "overthinker", not free text.
    if (type.startsWith('whoami_') && typeof archetype === 'string' && archetype.trim()) {
      payload.archetype = archetype.trim().slice(0, 40);
    }
    // Page view of a book: counted once per visitor per day for trending, and for the author's analytics if it's an author's book.
    if (type === 'review' && payload.productId && PRODUCTS[payload.productId]) {
      const bk = PRODUCTS[payload.productId];
      trending.recordView(payload.productId, req, clientVid).then(first => {
        if (first && bk.source === 'author') authorRoyalties.bump(bk.authorUid, payload.productId, { views: 1 });
      }).catch(() => null);
    }
    if (type === 'affiliate_click' && typeof affCode === 'string' && affCode.trim()) {
      const code = affCode.trim().toUpperCase().slice(0, 40);
      payload.affCode = code;
      // Best-effort click counter on the affiliate doc itself — doesn't block
      // the response above, and a missing/invalid code just no-ops.
      // Unique-visitor counting: one click per visitor, per affiliate, per
      // (Lagos) day. The visitor id is a random id the browser keeps; for older
      // cached pages that don't send one we fall back to a hash of IP + browser.
      // An atomic create-if-absent claim decides who counts, so reloads,
      // extra tabs and concurrent beacons can never add a second click.
      const vid = (typeof clientVid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(clientVid))
        ? clientVid
        : crypto.createHash('sha1').update(String(req.ip || '') + '|' + String(req.get('user-agent') || '')).digest('hex').slice(0, 24);
      const dayKey = new Date(Date.now() + 3600000).toISOString().slice(0, 10);
      const affRef = db.collection('affiliates').doc(code);
      affRef.get().then(affSnap => {
        if (!affSnap.exists) return null;   // unknown code: no counter, no key doc
        const nowTs = admin.firestore.Timestamp.now();
        return db.collection('affiliateClickKeys').doc(`${code}_${vid}_${dayKey}`).create({
          code, createdAt: nowTs,
          expireAt: admin.firestore.Timestamp.fromMillis(Date.now() + 3 * 86400000)   // optional Firestore TTL field
        }).then(() => affRef.update({ clicks: admin.firestore.FieldValue.increment(1) }));
      }).catch(() => null);   // ALREADY_EXISTS = repeat visit today → intentionally not counted
    }
    db.collection('events').add(payload).catch(() => null);
  } catch { /* ignore malformed beacons */ }
});

// ---------- /api/orders - return orders for an email (enriched) ----------
app.get('/api/orders', ordersLimiter, async (req, res) => {
  try {
    const email = (req.query.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });
    // Basic email format check
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email address' });
    if (!db) return res.status(500).json({ error: 'Order lookup unavailable' });

    // Query Firestore for orders matching email
    const snap = await db.collection('my_order').where('email', '==', email).orderBy('paidAt', 'desc').get();
    const publicBase = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/$/, '') : derivePublicUrl(req);
    const rows = [];
    snap.forEach(doc => {
      const d = doc.data();

      // Every order is normalized to an `items` array, whether it was a
      // single-book purchase (legacy schema) or a multi-book cart checkout.
      let items;
      if (Array.isArray(d.items) && d.items.length) {
        items = d.items.map(it => {
          const product = it.productId && PRODUCTS[it.productId];
          return {
            productId: it.productId || null,
            title: (product && product.title) || it.title || null,
            pdfUrl: it.pdfUrl || null,
            coverUrl: (product && product.coverPath) ? `${publicBase}/${product.coverPath.replace(/^\/+/, '')}` : null,
            priceUSD: it.priceUSD || null
          };
        });
      } else if (d.productId) {
        // legacy single-item order saved before the cart system existed
        const product = PRODUCTS[d.productId];
        items = [{
          productId: d.productId,
          title: (product && product.title) || d.productTitle || null,
          pdfUrl: d.pdfUrl || null,
          coverUrl: (product && product.coverPath) ? `${publicBase}/${product.coverPath.replace(/^\/+/, '')}` : null,
          priceUSD: d.usd_price || null
        }];
      } else {
        items = [];
      }

      rows.push({
        id: doc.id,
        reference: d.reference || doc.id,
        buyerName: d.buyerName || null,
        ngn_amount: d.ngn_amount || null,
        paidAt: d.paidAt ? d.paidAt.toDate ? d.paidAt.toDate().toISOString() : d.paidAt : null,
        items: items.map(it => ({
          ...it,
          pdfUrl: it.pdfUrl || (it.productId ? `/dl/${mintDownloadToken(it.productId)}` : null)
        }))
      });
    });

    return res.json({ count: rows.length, rows });
  } catch (err) {
    console.error('/api/orders error', err);
    return res.status(500).json({ error: 'Could not retrieve orders. Please try again.' });
  }
});

// ---------- Account endpoints (require a signed-in Firebase user) ----------

// Called once right after sign-up / sign-in. Creates the users/{uid} profile
// doc if it doesn't exist yet, and "claims" any past orders placed with the
// same email before the account existed — so order history isn't empty for
// people who bought before accounts were a thing.
// ── Usernames ──
// Reserved in their own `usernames/{lower}` collection (doc id = the
// lowercased handle) rather than just a field on `users/{uid}`, so
// claiming one is a single atomic transaction against a doc keyed by the
// name itself — two people racing for the same handle can't both win,
// which a query-then-write against `users` couldn't guarantee.
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

function slugifyUsernameBase(input) {
  return String(input || '')
    .toLowerCase()
    .replace(/@.*/, '')          // if an email leaked in, drop the domain
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 16);
}

// Atomically claims `desired` for uid if free. Returns the claimed handle,
// or null if it's taken (letting the caller decide: error out for a
// user-chosen handle, or try another auto-generated candidate).
async function tryClaimUsername(desired, uid) {
  const lower = desired.toLowerCase();
  if (!USERNAME_RE.test(lower)) return null;
  const ref = db.collection('usernames').doc(lower);
  try {
    await db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (doc.exists) throw new Error('TAKEN');
      tx.set(ref, { uid, createdAt: admin.firestore.Timestamp.now() });
    });
    return lower;
  } catch (e) {
    if (e.message === 'TAKEN') return null;
    throw e;
  }
}

// For OAuth / no-preference signups: builds candidates from a name or
// email and claims the first one that's free (e.g. "jordan.o" ->
// "jordano", then "jordano4821" if taken). Falls back to a random
// "reader" handle if it somehow can't land one in a handful of tries —
// astronomically unlikely, but a signup must never hard-fail on this.
async function autoClaimUsername(seed, uid) {
  const base = slugifyUsernameBase(seed) || 'reader';
  const paddedBase = base.length < 3 ? (base + 'msb').slice(0, 16) : base;
  for (let attempt = 0; attempt < 6; attempt++) {
    const candidate = attempt === 0 ? paddedBase : `${paddedBase}${Math.floor(1000 + Math.random() * 9000)}`;
    const claimed = await tryClaimUsername(candidate, uid);
    if (claimed) return claimed;
  }
  return tryClaimUsername(`reader${Date.now().toString().slice(-8)}`, uid);
}

// Live availability check while typing on /signup. Doesn't claim
// anything — actual claiming happens atomically in /api/account/init so
// there's no gap between "looks free" and "actually reserved".
app.get('/api/username/available', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const lower = String(req.query.u || '').toLowerCase();
    if (!USERNAME_RE.test(lower)) {
      return res.json({ available: false, reason: '3-20 characters: letters, numbers, underscores only.' });
    }
    const doc = await db.collection('usernames').doc(lower).get();
    return res.json({ available: !doc.exists });
  } catch (err) {
    console.error('/api/username/available error', err);
    return res.status(500).json({ error: 'Could not check that username right now.' });
  }
});

// Called from the profile-edit sheet when a signed-in user changes their
// handle (as opposed to /api/account/init, which claims the *first* one at
// signup). Releases the old reservation and claims the new one — both
// against the same `usernames/{lower}` collection so there's exactly one
// source of truth for "is this handle taken" everywhere in the app.
app.post('/api/claim-username', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const newUsername = String((req.body || {}).newUsername || '').trim().toLowerCase();
    const oldUsername = String((req.body || {}).oldUsername || '').trim().toLowerCase();
    if (!USERNAME_RE.test(newUsername)) {
      return res.status(400).json({ error: '3-20 characters: letters, numbers, underscores only.' });
    }
    if (newUsername === oldUsername) return res.json({ ok: true, username: newUsername });

    const claimed = await tryClaimUsername(newUsername, req.uid);
    if (!claimed) return res.status(409).json({ error: 'That username is already taken.' });

    if (oldUsername) {
      const oldRef = db.collection('usernames').doc(oldUsername);
      const oldDoc = await oldRef.get();
      // Only release it if it was actually this user's — never let one
      // request accidentally free up someone else's handle.
      if (oldDoc.exists && oldDoc.data().uid === req.uid) {
        await oldRef.delete();
      }
    }
    return res.json({ ok: true, username: claimed });
  } catch (err) {
    console.error('/api/claim-username error', err);
    return res.status(500).json({ error: 'Could not save that username. Please try again.' });
  }
});

app.post('/api/account/init', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { name, affCode, username } = req.body || {};
    const userRef = db.collection('users').doc(req.uid);

    // Product-specific affiliate model: a sign-up is no longer attributed to an affiliate, and no
    // customer is permanently "owned" by one. (Old users keep their historical referredByCode
    // untouched; it simply no longer earns anything.) The `affCode` the client may still send is ignored.
    let referralFields = {};

    // Atomic "create if absent" — .create() fails with ALREADY_EXISTS if the
    // doc is already there, instead of the old get()-then-set() pattern
    // (read, then write) which had a race window: two concurrent requests
    // for the same brand-new uid could both read "doesn't exist yet" before
    // either had written, both treat it as a new account, and both fire the
    // welcome email. With .create(), only one of two racing requests can
    // ever win — the other lands in the catch block below as an existing
    // account, so exactly one welcome email goes out no matter how the
    // requests overlap.
    let isNewAccount = true;
    let claimedUsername = null;
    try {
      // Username: use what they typed on /signup if it's free, otherwise
      // (Google/Facebook, or a typed one that got sniped in the meantime)
      // auto-generate one from their name or email so account creation
      // never blocks on this — they can always change it later from Settings.
      const preferred = username && String(username).trim();
      claimedUsername = preferred ? await tryClaimUsername(preferred, req.uid) : null;
      if (!claimedUsername) {
        claimedUsername = await autoClaimUsername(
          (name && String(name).trim()) || req.userName || req.userEmail,
          req.uid
        );
      }

      await userRef.create({
        email: req.userEmail,
        name: (name && String(name).trim().slice(0, 120)) || req.userName || null,
        username: claimedUsername,
        createdAt: admin.firestore.Timestamp.now(),
        ...referralFields
      });
    } catch (createErr) {
      if (createErr.code === 6 /* ALREADY_EXISTS */ || /already exists/i.test(createErr.message || '')) {
        isNewAccount = false;
        // Existing account claimed a username doc above (harmless orphan if
        // so) before finding out it wasn't actually new — release it rather
        // than leave a dangling reservation nobody can ever use.
        if (claimedUsername) {
          db.collection('usernames').doc(claimedUsername).delete().catch(() => null);
          claimedUsername = null;
        }
        const existing = await userRef.get();
        const existingData = existing.data() || {};
        if (name && String(name).trim() && !existingData.name) {
          await userRef.update({ name: String(name).trim().slice(0, 120) });
        }
        // Backfill for accounts created before usernames existed.
        claimedUsername = existingData.username || null;
        if (!claimedUsername) {
          claimedUsername = await autoClaimUsername(
            existingData.name || req.userName || req.userEmail, req.uid
          );
          await userRef.update({ username: claimedUsername });
        }
      } else {
        throw createErr;
      }
    }

    // Credit the affiliate's signup counter — only once, only for a genuine
    // new account with a valid (non-self) referral code.
    if (isNewAccount && referralFields.referredByCode) {
      db.collection('affiliates').doc(referralFields.referredByCode).update({
        signups: admin.firestore.FieldValue.increment(1)
      }).then(() => _adminReadCache.delete('affiliates:all')).catch(() => null);
    }

    // Claim legacy orders: any past `my_order` doc with a matching email but
    // no uid yet gets tagged with this account.
    // Only for a VERIFIED email (Google/Facebook sign-ins are; email+password
    // sign-ups become verified once they click the Firebase link, and the claim
    // retries on every later sign-in). Without this, anyone could sign up with
    // someone else's email and take over their guest purchases.
    if (req.userEmail && req.emailVerified) {
      await claimGuestOrders(req.uid, req.userEmail);
    }

    // Welcome email — only on the very first account/init call for this uid.
    // Fired after the response is queued, not awaited, so a slow/failed
    // Brevo call never delays sign-up.
    if (isNewAccount && req.userEmail) {
      sendWelcomeEmail(req.userEmail, (name && String(name).trim()) || req.userName || null);
    }

    return res.json({ ok: true, isNewAccount, username: claimedUsername });
  } catch (err) {
    console.error('/api/account/init error', err);
    return res.status(500).json({ error: 'Could not set up your account. Please try again.' });
  }
});

// Called once from /welcome after the reader picks their interests —
// separate from /api/account/init so re-running init on a later sign-in
// never touches categories the reader already chose.
app.post('/api/account/categories', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { categories } = req.body || {};
    if (!Array.isArray(categories) || !categories.length) {
      return res.status(400).json({ error: 'Pick at least one category.' });
    }
    const clean = categories.filter(c => typeof c === 'string').slice(0, 10);
    await db.collection('users').doc(req.uid).set({ categories: clean }, { merge: true });
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/account/categories error', err);
    return res.status(500).json({ error: 'Could not save your interests. Please try again.' });
  }
});

// Re-checks the same 4 completion steps server-side (Admin SDK, so it can't
// be spoofed the way a client-writable field could) and — only the first
// time all 4 actually pass — grants a one-time ₦2,000 ebook voucher plus
// the Founding Creator badge. Safe to call repeatedly: once claimed, it
// just returns the existing state.
const PROFILE_VOUCHER_AMOUNT = 2000;

// ── Founding Creator badge ──────────────────────────────────────────────────
// Earned once, alongside the profile-setup voucher. Kept alive week to week
// by hitting an activity target; falls out of full color for one grace week
// if missed, and is permanently lost if that grace week is missed too.
//
// Lifecycle on users/{uid}.creatorBadge:
//   status: 'active' | 'faded' | 'lost'
//   earnedAt: Timestamp (first time it was granted)
//   weekStart: Timestamp (Monday 00:00 Lagos time of the week currently being tracked)
//   snapshot: { content, views, engagement } — lifetime totals as of weekStart
//   lastCheckedWeek: 'YYYY-MM-DD' (Monday key of the last week actually evaluated)
//   missedAt: 'YYYY-MM-DD' | null (Monday key of the week that first triggered "faded" — cleared on recovery)
const FOUNDING_CREATOR_TARGET = { content: 3, views: 30, engagement: 10 };

// Monday 00:00 (Lagos time) of the week containing `date` — a real Date,
// not just the key. Everyone's tracked week snaps to this same Mon–Sun
// boundary regardless of when they earned the badge, so someone who joins
// on a Thursday gets a short first week ending that Sunday, same as
// everyone else, instead of a rolling 7 days counted from signup.
function mondayStartOfWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return d;
}
// Same Monday, as the "YYYY-MM-DD" key used to dedupe weekly runs. Same
// convention as nextMondayISO() in server/shared.js.
function weekMondayKey(date) {
  return mondayStartOfWeek(date).toISOString().slice(0, 10);
}

// ── Badge-week clock + user timezone helpers ────────────────────────────────
// The Founding Creator week runs Monday 12:00 UTC → next Monday 12:00 UTC,
// i.e. it ends when Sunday has ended ANYWHERE on Earth ("Anywhere on Earth"
// deadline), so nobody loses part of their Sunday to a Lagos-only cutoff.
// fcNow() is a shifted clock (real time − 12h), used exactly like lagosNow()
// with mondayStartOfWeek()/weekMondayKey(): its "Monday 00:00" is real
// Monday 12:00 UTC. Everything else (payouts, digests) stays on Lagos time.
function fcNow() { return new Date(Date.now() - 12 * 60 * 60 * 1000); }

// ── Per-creator Monday ──────────────────────────────────────────────────────
// Each creator is judged the moment THEIR OWN Monday begins (00:00 in their saved timezone, Lagos if none is
// saved), not at one global instant. A creator's "week" is simply the stretch between their judgements (the
// snapshot diff), so nothing else about tracking changes. Every tracked badge carries
// foundingCreator.nextEvalAt (the UTC instant of its owner's next Monday 00:00); the hourly tick only reads
// badges whose nextEvalAt has passed, so cost stays tiny however many badges exist.
const FC_DEFAULT_TZ = 'Africa/Lagos';
function fcUserTz(u) { const tz = u && u.tz; return (tz && validTimeZone(tz)) ? tz : FC_DEFAULT_TZ; }
function tzOffsetMs(tz, ms) {
  let f = tzOffsetMs.cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    tzOffsetMs.cache.set(tz, f);
  }
  const p = {};
  f.formatToParts(new Date(ms)).forEach(x => { if (x.type !== 'literal') p[x.type] = Number(x.value); });
  return Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
tzOffsetMs.cache = new Map();
function zonedMidnightMs(tz, y, m, d) {           // UTC instant of local 00:00 on that local date (m = 1..12)
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  let t = guess - tzOffsetMs(tz, guess);
  t = guess - tzOffsetMs(tz, t);                   // second pass settles daylight-saving edges
  return t;
}
function zonedMondayParts(tz, ms) {                // the local calendar date of that week's Monday
  const d = new Date(ms + tzOffsetMs(tz, ms));
  const dow = d.getUTCDay();
  const back = dow === 0 ? 6 : dow - 1;
  const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));
  return { y: mon.getUTCFullYear(), m: mon.getUTCMonth() + 1, d: mon.getUTCDate() };
}
function localWeekKey(tz, ms) {                    // 'YYYY-MM-DD' of the local Monday (same key shape as weekMondayKey)
  const { y, m, d } = zonedMondayParts(tz, ms);
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}
function localMondayStartMs(tz, ms) { const { y, m, d } = zonedMondayParts(tz, ms); return zonedMidnightMs(tz, y, m, d); }
function nextLocalMondayMs(tz, ms) {
  const { y, m, d } = zonedMondayParts(tz, ms);
  const nxt = new Date(Date.UTC(y, m - 1, d + 7));
  return zonedMidnightMs(tz, nxt.getUTCFullYear(), nxt.getUTCMonth() + 1, nxt.getUTCDate());
}
function zonedMidnightFromKeyMs(tz, key) { const [y, m, d] = key.split('-').map(Number); return zonedMidnightMs(tz, y, m, d); }
// A pending badge's weekStart holds the Monday its tracking begins (stored as that date at 00:00 UTC).
function fcPendingStartKey(fc) {
  const ms = fc && fc.weekStart && fc.weekStart.toMillis ? fc.weekStart.toMillis() : 0;
  return ms ? new Date(ms).toISOString().slice(0, 10) : null;
}
async function fcTzForUid(uid) {
  try { const d = await db.collection('users').doc(uid).get(); return fcUserTz(d.exists ? d.data() : null); }
  catch (e) { return FC_DEFAULT_TZ; }
}

// Timezone helpers for "don't email people in the middle of their night".
// Users' IANA timezone is stored on users/{uid}.tz by /api/me/timezone.
// No tz stored → treated as "unknown": behaviour is exactly as before.
function validTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}
function localHourIn(tz, ms) {
  localHourIn.cache = localHourIn.cache || new Map();
  let f = localHourIn.cache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }); localHourIn.cache.set(tz, f); }
  return Number(f.format(ms === undefined ? Date.now() : ms));
}
// Quiet hours = 22:00–06:59 local. Unknown/invalid tz → never quiet.
function isQuietHourFor(tz, ms) {
  if (!tz) return false;
  try { const h = localHourIn(tz, ms); return h >= 22 || h < 7; } catch (e) { return false; }
}

// Calendar-day key (Lagos time), e.g. "2026-09-18" — used to dedupe
// profile views per viewer per DAY (not per viewer forever), so someone
// revisiting a profile tomorrow counts as a new view, same as LinkedIn's
// "who viewed your profile."
function lagosDateKey(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString().slice(0, 10);
}

// ── Launch grace period ─────────────────────────────────────────────────────
// One-time only: this feature is launching mid-week, so the days already
// gone this week shouldn't count against anyone. Every badge granted before
// the very next Monday — via the migration below or a fresh checklist
// completion — gets parked in a "pendingStart" state instead of starting
// its tracked week immediately. Real tracking (the actual snapshot) only
// gets taken once that Monday actually arrives (see
// maybeActivatePendingFoundingCreators below). Cached in memory after the
// first read/write so repeat calls don't hit Firestore every time; the
// value itself is set once, ever, the first time this code runs.
let foundingCreatorGraceUntilMs = null;
async function foundingCreatorGraceUntil() {
  if (foundingCreatorGraceUntilMs !== null) return foundingCreatorGraceUntilMs;
  if (!db) return 0;
  const ref = db.collection('meta').doc('foundingCreatorGrace');
  const doc = await ref.get();
  if (doc.exists && doc.data().graceUntil) {
    foundingCreatorGraceUntilMs = doc.data().graceUntil.toMillis();
  } else {
    const graceUntil = new Date(mondayStartOfWeek(lagosNow()).getTime() + 7 * 24 * 60 * 60 * 1000);
    await ref.set({ graceUntil: admin.firestore.Timestamp.fromDate(graceUntil), setAt: admin.firestore.Timestamp.now() }, { merge: true });
    foundingCreatorGraceUntilMs = graceUntil.getTime();
  }
  return foundingCreatorGraceUntilMs;
}

// Shared by the live grant (claim-profile-voucher) and the one-time
// migration below — builds the record to write, choosing between an
// immediate real week (normal case) and a pending/deferred week (only
// while the launch grace period above is still open).
async function buildFoundingCreatorRecord(uid, now) {
  const tz = await fcTzForUid(uid);   // the creator's own timezone decides when their Monday is
  const graceUntilMs = await foundingCreatorGraceUntil();
  if (graceUntilMs && now.getTime() < graceUntilMs) {
    return {
      status: 'active',
      earnedAt: admin.firestore.Timestamp.now(),
      weekStart: admin.firestore.Timestamp.fromMillis(graceUntilMs),
      snapshot: null,
      pendingStart: true,
      lastCheckedWeek: null,
      missedAt: null,
      nextEvalAt: admin.firestore.Timestamp.fromMillis(zonedMidnightFromKeyMs(tz, new Date(graceUntilMs).toISOString().slice(0, 10)))
    };
  }
  // Earned late in the badge week (from Wednesday 00:00 UTC onward): the badge
  // is live and visible right away, but the weekly goal only starts at the
  // NEXT week boundary — too few days left to fairly judge. Parked in the same
  // pending state as the launch grace; the weekly cycle starts real tracking.
  // Earned earlier in the week: falls through to a normal tracked week.
  const fnow = fcNow(); // badge-week clock: weeks turn over Monday 12:00 UTC
  const weekStartReal = mondayStartOfWeek(fnow).getTime() + 12 * 60 * 60 * 1000;
  if (Date.now() - weekStartReal >= 36 * 60 * 60 * 1000) {
    const startMs = mondayStartOfWeek(fnow).getTime() + 7 * 24 * 60 * 60 * 1000;
    return {
      status: 'active',
      earnedAt: admin.firestore.Timestamp.now(),
      weekStart: admin.firestore.Timestamp.fromMillis(startMs),
      snapshot: null,
      pendingStart: true,
      lastCheckedWeek: null,
      missedAt: null,
      nextEvalAt: admin.firestore.Timestamp.fromMillis(zonedMidnightFromKeyMs(tz, new Date(startMs).toISOString().slice(0, 10)))
    };
  }
  const totals = await currentContentTotals(uid);
  return {
    status: 'active',
    earnedAt: admin.firestore.Timestamp.now(),
    weekStart: admin.firestore.Timestamp.fromDate(mondayStartOfWeek(fnow)),
    snapshot: totals,
    pendingStart: false,
    lastCheckedWeek: weekMondayKey(fnow),
    missedAt: null,
    nextEvalAt: admin.firestore.Timestamp.fromMillis(nextLocalMondayMs(tz, Date.now()))
  };
}

// Lifetime content/views/engagement across everything a user has authored.
// Engagement is a flat sum — 1 like = 1 comment = 1 repost = 1 point — so a
// like-only creator can still hit the weekly target on volume alone, no
// comment/repost required. Mirrors the field sources already used by
// /api/admin/content/mindshift-insights (viewCount, commentCount,
// articleLikes.count, repostCounts.count) so it stays consistent with what
// creators already see on their own content-insights page.
async function currentContentTotalsDetailed(uid) {
  const [articleSnap, postSnap] = await Promise.all([
    db.collection('articles').where('authorUid', '==', uid).get(),
    db.collection('posts').where('authorUid', '==', uid).get()
  ]);
  const items = [
    ...articleSnap.docs.map(d => ({ id: d.id, metaCol: 'articleMeta', kind: 'article', data: d.data() || {} })),
    ...postSnap.docs.map(d => ({ id: d.id, metaCol: 'postMeta', kind: 'post', data: d.data() || {} }))
  ];
  const out = { content: items.length, views: 0, engagement: 0, likes: 0, comments: 0, reposts: 0,
                articles: articleSnap.size, posts: postSnap.size, top: null };
  if (!items.length) return out;

  const metaRefs = items.map(it => db.collection(it.metaCol).doc(it.id));
  const likeRefs = items.map(it => db.collection('articleLikes').doc(it.id));
  const repostRefs = items.map(it => db.collection('repostCounts').doc(it.id));
  const [metaSnaps, likeSnaps, repostSnaps] = await Promise.all([
    db.getAll(...metaRefs), db.getAll(...likeRefs), db.getAll(...repostRefs)
  ]);

  metaSnaps.forEach((s, i) => {
    const meta = s.exists ? s.data() : {};
    const like = likeSnaps[i].exists ? likeSnaps[i].data() : {};
    const repost = repostSnaps[i].exists ? repostSnaps[i].data() : {};
    const v = meta.viewCount || 0, l = like.count || 0, c = meta.commentCount || 0, r = repost.count || 0;
    out.views += v; out.likes += l; out.comments += c; out.reposts += r;
    out.engagement += l + c + r;
    if (!out.top || v > out.top.views) {
      const d = items[i].data;
      const raw = String(d.title || d.text || d.body || d.caption || '').replace(/\s+/g, ' ').trim();
      out.top = { id: items[i].id, kind: items[i].kind, views: v, likes: l, comments: c, reposts: r, title: raw.slice(0, 90) };
    }
  });
  return out;
}
// Same three numbers as always (content / views / engagement) — the badge snapshot and the weekly evaluator
// keep reading exactly this shape. The richer breakdown above is only used by the /creator screen.
async function currentContentTotals(uid) {
  const t = await currentContentTotalsDetailed(uid);
  return { content: t.content, views: t.views, engagement: t.engagement };
}

// Grants the badge the first time it's earned (called from
// claim-profile-voucher, right alongside the voucher itself). No-op if
// already granted — never resets an existing active/faded/lost state.
async function grantFoundingCreatorIfNeeded(uid, userRef, userData) {
  const existingBadge = userData.creatorBadge || userData.foundingCreator;   // old name = safety net during the rename rollout
  if (existingBadge && existingBadge.status) return existingBadge;
  const foundingCreator = await buildFoundingCreatorRecord(uid, lagosNow());
  await userRef.set({ creatorBadge: foundingCreator }, { merge: true });
  seoForget('profile', uid);
  queueCreatorBadgeSync();
  return foundingCreator;
}
app.post('/api/rewards/claim-profile-voucher', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const uid = req.uid;
    const userRef = db.collection('users').doc(uid);
    const userSnap = await userRef.get();
    const u = userSnap.exists ? userSnap.data() : {};

    // Already claimed — idempotent, just report back what they already have.
    // Still passes through the badge grant below (harmless no-op if already
    // granted) so an account that claimed the voucher before this badge
    // existed picks it up the next time this endpoint runs.
    if (u.ebookVoucher && u.ebookVoucher.claimed) {
      const foundingCreator = await grantFoundingCreatorIfNeeded(uid, userRef, u);
      return res.json({ ok: true, alreadyClaimed: true, voucher: u.ebookVoucher, foundingCreator });
    }

    let hasPhoto = !!u.photo;
    if (!hasPhoto) {
      // photo can come from Google sign-in and never get copied onto the
      // users/ doc if they've never opened the profile editor — check auth
      // directly so someone with a Google avatar isn't stuck at "incomplete".
      try {
        const authUser = await admin.auth().getUser(uid);
        hasPhoto = !!authUser.photoURL;
      } catch (e) { /* non-fatal — treat as no photo */ }
    }
    const hasCover = !!u.cover;
    const hasBio = !!(u.bio && String(u.bio).trim());
    const hasCategories = Array.isArray(u.categories) && u.categories.length > 0;
    const profileDone = hasPhoto && hasCover && hasBio && hasCategories;

    const [followSnap, articleSnap, postSnap] = await Promise.all([
      db.collection('follows').where('followerId', '==', uid).get(),
      db.collection('articles').where('authorUid', '==', uid).get(),
      db.collection('posts').where('authorUid', '==', uid).get()
    ]);
    const followDone = followSnap.size >= 10;
    const contentDone = (articleSnap.size + postSnap.size) >= 1;

    let likeCount = 0;
    try {
      const likesSnap = await db.collection('userLikes').doc(uid).get();
      if (likesSnap.exists) likeCount = Object.values(likesSnap.data()).filter(Boolean).length;
    } catch (e) { /* treat as 0 */ }
    const engageDone = likeCount >= 10;

    if (!(profileDone && followDone && contentDone && engageDone)) {
      return res.json({ ok: true, alreadyClaimed: false, eligible: false });
    }

    const voucher = { amount: PROFILE_VOUCHER_AMOUNT, claimed: true, claimedAt: admin.firestore.Timestamp.now(), used: false, usedAt: null, orderId: null };
    await userRef.set({ ebookVoucher: voucher }, { merge: true });
    const foundingCreator = await grantFoundingCreatorIfNeeded(uid, userRef, u);

    // Two separate in-app notifications for the two separate rewards — each
    // with its own CTA. The badge one uses the badge artwork itself as the
    // notif "avatar" (actorPhoto), same field the bell already renders an
    // image from for people notifications — here it's just a badge instead
    // of a face. Fire-and-forget: a failed write here shouldn't fail the
    // claim itself, the voucher/badge are already saved above.
    const now = admin.firestore.Timestamp.now();
    await Promise.all([
      addNotif({
        recipientUid: uid, type: 'creator_badge_earned',
        actorUid: 'official', actorName: 'MindShift Books', actorPhoto: `${PUBLIC_SITE_URL}/fcbadge.jpg`, actorUsername: 'official',
        title: 'You earned the Creator badge! 🏅',
        message: 'It\'s live on your profile now — hit your weekly goal to keep it glowing.',
        read: false, createdAt: now, lastAt: now
      }).catch(() => {}),
      addNotif({
        recipientUid: uid, type: 'ebook_voucher_earned',
        actorUid: 'official', actorName: 'MindShift Books', actorPhoto: '', actorUsername: 'official',
        title: `Your ${nairaFmt(PROFILE_VOUCHER_AMOUNT)} voucher is ready`,
        message: 'It\'s applied automatically at checkout — go pick your next book.',
        read: false, createdAt: now, lastAt: now
      }).catch(() => {})
    ]);

    return res.json({ ok: true, alreadyClaimed: false, eligible: true, voucher, foundingCreator });
  } catch (err) {
    console.error('/api/rewards/claim-profile-voucher error', err);
    return res.status(500).json({ error: 'Could not check your voucher eligibility. Please try again.' });
  }
});

app.get('/api/account', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const doc = await db.collection('users').doc(req.uid).get();
    const d = doc.exists ? doc.data() : {};
    return res.json({
      email: d.email || req.userEmail,
      name: d.name || req.userName || null,
      photo: d.photo || null,
      createdAt: d.createdAt ? (d.createdAt.toDate ? d.createdAt.toDate().toISOString() : d.createdAt) : null,
      referredByName: d.referredByName || null,
      // Missing = ON (everyone was already getting the digest before this setting existed)
      emailPrefs: { activityDigest: !(d.emailPrefs && d.emailPrefs.activityDigest === false) }
    });
  } catch (err) {
    console.error('/api/account error', err);
    return res.status(500).json({ error: 'Could not load your details.' });
  }
});

app.get('/api/rewards/voucher-status', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const doc = await db.collection('users').doc(req.uid).get();
    const voucher = (doc.exists && doc.data().ebookVoucher) || null;
    return res.json({ voucher });
  } catch (err) {
    console.error('/api/rewards/voucher-status error', err);
    return res.status(500).json({ error: 'Could not load voucher status.' });
  }
});

// GET /api/founding-creator/status — powers the /founding-creator detail
// screen: requirement numbers, this week's live progress (current lifetime
// totals minus the snapshot taken at the start of the tracked week), and
// enough state (status/missedAt/weekEnds) for the UI to explain exactly
// where the user stands. Progress here is computed live on every call —
// only the weekly cycle below actually advances/resets the snapshot.
app.get('/api/founding-creator/status', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const uid = req.uid;
    const snap = await db.collection('users').doc(uid).get();
    const u = snap.exists ? snap.data() : {};
    const fc = u.creatorBadge || u.foundingCreator || null;
    if (!fc || !fc.status) {
      return res.json({ earned: false, target: FOUNDING_CREATOR_TARGET });
    }

    // Launch grace period — real tracking hasn't started yet. weekStart
    // here holds the grace cutoff (the Monday it'll actually begin), not a
    // week already in progress.
    if (fc.pendingStart) {
      return res.json({
        earned: true,
        status: 'pending',
        target: FOUNDING_CREATOR_TARGET,
        trackingStartsAt: fc.weekStart && fc.weekStart.toDate ? fc.weekStart.toDate().toISOString() : null
      });
    }

    const totals = await currentContentTotalsDetailed(uid);
    const snapshot = fc.snapshot || { content: 0, views: 0, engagement: 0 };
    const progress = {
      content: Math.max(0, totals.content - snapshot.content),
      views: Math.max(0, totals.views - snapshot.views),
      engagement: Math.max(0, totals.engagement - snapshot.engagement)
    };
    // weekEndsAt is derived from the real, current calendar week — not the
    // stored fc.weekStart — so it always shows "days left until the actual
    // upcoming Sunday," never a rolling 7 days from whenever the badge
    // happened to be granted. (The stored weekStart is only used internally
    // by the weekly evaluator to reset the snapshot; it's not the source of
    // truth for what the user sees here.)
    let weekEndsAt = new Date(nextLocalMondayMs(fcUserTz(u), Date.now())).toISOString(); // the creator's own next Monday 00:00
    // Win-back challenge not started yet: it starts on their coming Monday and ends the Monday after.
    let winBackStartsAt = null;
    if (fc.status === 'lost' && fc.winBackPending) {
      const wbTz = fcUserTz(u);
      const startMs = fc.winBackStartKey ? zonedMidnightFromKeyMs(wbTz, fc.winBackStartKey) : nextLocalMondayMs(wbTz, Date.now());
      winBackStartsAt = new Date(startMs).toISOString();
      weekEndsAt = new Date(nextLocalMondayMs(wbTz, startMs)).toISOString();
      progress.content = 0; progress.views = 0; progress.engagement = 0;   // nothing counts before Monday
    }

    return res.json({
      earned: true,
      status: fc.status, // 'active' | 'faded' | 'lost'
      missedAt: fc.missedAt || null,
      target: FOUNDING_CREATOR_TARGET,
      progress,
      weekEndsAt,
      winBackStartsAt,
      earnedAt: fc.earnedAt && fc.earnedAt.toDate ? fc.earnedAt.toDate().toISOString() : null,
      lifetime: {
        content: totals.content, articles: totals.articles, posts: totals.posts,
        views: totals.views, likes: totals.likes, comments: totals.comments,
        reposts: totals.reposts, engagement: totals.engagement
      },
      top: totals.top
    });
  } catch (err) {
    console.error('/api/founding-creator/status error', err);
    return res.status(500).json({ error: 'Could not load your badge status.' });
  }
});

// ── Founding Creator emails (Brevo template #10) ────────────────────────────
// Seven lifecycle emails through ONE Brevo template (blocks keyed on isLive /
// isNewWeek / isAtRisk / isFaded / isFinalWarning / isRemoved / isWelcomeBack).
// In the emails "faded" is called "inactive" — greyed out and hidden from other
// people, but recoverable for one week.
//   live         — once, at launch, to everyone who earned the badge during the
//                  launch grace period. The only time this one ever goes out.
// Mondays (after the weekly evaluation) — exactly one of these per user:
//   newWeek      — hit last week's target, badge stays active: "new week, here's your goal".
//   faded        — missed last week's target, badge just went inactive: what
//                  happened, and the week they have to get it back.
//   welcomeBack  — was inactive, hit the target: badge is active again.
//   removed      — was inactive, missed again: badge removed (it can be won back).
//   regained     — badge was removed, hit a full week's target: restored automatically.
// Fridays — only for users still short of this week's target:
//   atRisk       — badge is active: hit it before the badge goes inactive.
//   finalWarning — badge is already inactive: miss it and it's removed.
//   winBack      — badge was removed: one reminder, hit this week's target to get it back.
//
// Nothing in here sends inline. Anything that should email is first written to
// users/{uid}.creatorBadge.emailQueue = { stage, queuedAt, attempts } — by
// the weekly cycle above (removed / welcomeBack) or by the launch + Friday jobs
// below — and an hourly tick flushes the queue, but only between 10:00 and
// 21:00 Lagos time, so a status change made at 12:05am Monday reaches an inbox
// at 10am instead. Each queued email is claimed in a transaction before it's
// sent, so a restart (or two overlapping instances during a deploy) can never
// send the same email twice. The Friday nudges are queued for everyone and the
// flush works out who's actually behind, using fresh numbers, so nobody who
// caught up in the meantime gets nagged.
const FC_EMAIL_STAGES = ['live', 'newWeek', 'atRisk', 'faded', 'finalWarning', 'removed', 'welcomeBack', 'winBack', 'regained', 'winBackLaunch'];
const FC_EMAIL_START_HOUR = 10;   // Lagos-shifted clock, same convention as the digest
const FC_EMAIL_END_HOUR = 21;
const FC_NUDGE_MIN_WEEKDAY = 5;   // Friday (Sun=0). Saturday still catches up if Friday was missed; Sunday never nudges.
const FC_LIVE_EMAIL_WINDOW_MS = 3 * 24 * 60 * 60 * 1000; // if the launch email somehow hasn't gone out within 3 days of launch, don't send a stale "it's live!" later
const FC_EMAIL_MAX_ATTEMPTS = 3;
const FC_DAY_MS = 24 * 60 * 60 * 1000;

function fcQueuedEmail(stage) {
  return { stage, queuedAt: admin.firestore.Timestamp.now(), attempts: 0 };
}

// This week's progress = lifetime totals now minus the snapshot taken at the
// start of the tracked week — same maths as the weekly evaluator and the
// /api/founding-creator/status endpoint.
function foundingCreatorProgress(fc, totals) {
  const s = fc.snapshot || { content: 0, views: 0, engagement: 0 };
  const progress = {
    content: Math.max(0, totals.content - s.content),
    views: Math.max(0, totals.views - s.views),
    engagement: Math.max(0, totals.engagement - s.engagement)
  };
  progress.met = progress.content >= FOUNDING_CREATOR_TARGET.content &&
                 progress.views >= FOUNDING_CREATOR_TARGET.views &&
                 progress.engagement >= FOUNDING_CREATOR_TARGET.engagement;
  return progress;
}

const FC_METRICS = [
  { key: 'content', label: 'Content posted' },
  { key: 'views', label: 'Views' },
  { key: 'engagement', label: 'Engagement (likes + comments + reposts)' }
];

// The three requirement rows, pre-rendered as email-safe table HTML and handed
// to the template as {{ params.progress_html }} — same idea as the digest's
// summary_html, since a Brevo template can't do the bar-width maths. With
// `progress` it shows a bar + "x/y" per requirement; without, just the targets.
function fcRowsHtml(progress) {
  const font = "font-family:'Inter',Arial,sans-serif;";
  return FC_METRICS.map(m => {
    const target = FOUNDING_CREATOR_TARGET[m.key];
    if (!progress) {
      return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;border-bottom:1px solid #e5e7eb;">
      <tr>
        <td style="${font}font-size:14px;color:#0f172a;padding:0 0 10px;">${m.label}</td>
        <td align="right" style="${font}font-size:14px;font-weight:700;color:#0f172a;padding:0 0 10px;white-space:nowrap;">${target} a week</td>
      </tr>
    </table>`;
    }
    const have = Math.min(progress[m.key], target);
    const done = have >= target;
    const pct = Math.round((have / target) * 100);
    const fill = done ? '#10b981' : '#2563eb';
    const bar = pct >= 100
      ? `<td style="height:8px;background:${fill};border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>`
      : pct <= 0
        ? `<td style="height:8px;font-size:0;line-height:0;">&nbsp;</td>`
        : `<td width="${pct}%" style="height:8px;background:${fill};border-radius:999px;font-size:0;line-height:0;">&nbsp;</td><td width="${100 - pct}%" style="height:8px;font-size:0;line-height:0;">&nbsp;</td>`;
    return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">
      <tr>
        <td style="${font}font-size:14px;color:#0f172a;">${m.label}</td>
        <td align="right" style="${font}font-size:14px;font-weight:700;color:${done ? '#059669' : '#0f172a'};white-space:nowrap;">${have}/${target}${done ? ' ✓' : ''}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding-top:6px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e5e7eb;border-radius:999px;"><tr>${bar}</tr></table>
        </td>
      </tr>
    </table>`;
  }).join('');
}

const FC_EMAIL_COPY = {
  live:         { accent: '#2563eb', faded: false, subject: (n) => `🏅 ${n}, your Creator badge is live`,                      preview: () => 'Tracking starts today — here’s what you need each week.' },
  newWeek:      { accent: '#4f46e5', faded: false, subject: (n) => `📅 New week, ${n} — here’s your badge target`,     preview: () => 'A new tracked week starts today. Hit all three targets by Sunday to keep your badge active.' },
  atRisk:       { accent: '#f59e0b', faded: false, subject: () => '⏳ Your Creator badge is at risk this week',                preview: (d) => `${d} day${d === 1 ? '' : 's'} left to hit this week’s target and keep your badge active.` },
  faded:        { accent: '#ef4444', faded: true,  subject: () => 'Your Creator badge is now inactive',                      preview: (d) => `You still have ${d} day${d === 1 ? '' : 's'} to get it back — here’s what to hit.` },
  finalWarning: { accent: '#ef4444', faded: true,  subject: () => '⚠️ Last chance to save your Creator badge',                 preview: (d) => `${d} day${d === 1 ? '' : 's'} left — miss this week and the badge is removed.` },
  removed:      { accent: '#64748b', faded: true,  subject: () => 'Your Creator badge was removed — you can win it back',   preview: () => 'Hit one full week’s target and it comes back automatically.' },
  welcomeBack:  { accent: '#10b981', faded: false, subject: (n) => `🎉 Welcome back, ${n} — your badge is active again`,     preview: () => 'You hit the target. Your badge is visible to everyone again.' },
  winBack:      { accent: '#7c3aed', faded: true,  subject: (n) => `${n}, your Creator badge is waiting for you`,             preview: (d) => `${d} day${d === 1 ? '' : 's'} left this week — hit the target and it comes back automatically.` },
  winBackLaunch:{ accent: '#6d28d9', faded: false,  subject: (n) => `🎉 Good news, ${n} — you can win your Creator badge back`, preview: () => 'Your challenge starts Monday. Hit all three targets in one full week and your badge returns. Plus: meet Creator Studio.' },
  regained:     { accent: '#10b981', faded: false, subject: (n) => `🏅 You’re back, ${n} — your Creator badge is restored`,   preview: () => 'You hit the target and won your badge back.' }
};

async function sendFoundingCreatorEmail(user, stage, { progress } = {}) {
  if (!BREVO_API_KEY || !user.email) return { ok: false, error: 'missing key/email' };
  const copy = FC_EMAIL_COPY[stage];
  if (!copy) return { ok: false, error: 'unknown stage: ' + stage };

  const firstName = String(user.name || 'there').split(' ')[0].replace(/[<>&"]/g, '') || 'there';
  const fcTz = fcUserTz(user);                                  // the creator's own Monday ends their week
  const nowMs = Date.now();
  // Win-back announcement: the challenge starts on the creator's coming Monday and runs a full week to Sunday.
  const wbKey = user.creatorBadge && user.creatorBadge.winBackStartKey;
  const wbStartMs = stage === 'winBackLaunch' ? (wbKey ? zonedMidnightFromKeyMs(fcTz, wbKey) : nextLocalMondayMs(fcTz, nowMs)) : null;
  const weekEndMs = wbStartMs ? nextLocalMondayMs(fcTz, wbStartMs) : nextLocalMondayMs(fcTz, nowMs);
  const daysLeft = Math.max(1, Math.ceil((weekEndMs - nowMs) / FC_DAY_MS));
  const weekEndsLabel = new Date(weekEndMs - 12 * 60 * 60 * 1000).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: fcTz });  // the Sunday before
  const winBackStartsLabel = wbStartMs ? new Date(wbStartMs + 12 * 60 * 60 * 1000).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: fcTz }) : '';
  const T = FOUNDING_CREATOR_TARGET;
  const showBars = (stage === 'atRisk' || stage === 'finalWarning' || stage === 'winBack') && !!progress;

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: user.email, name: user.name || undefined }],
        subject: copy.subject(firstName),
        templateId: BREVO_FOUNDING_CREATOR_TEMPLATE_ID,
        params: {
          first_name: firstName,
          preview_text: copy.preview(daysLeft),
          isLive: stage === 'live',
          isNewWeek: stage === 'newWeek',
          isAtRisk: stage === 'atRisk',
          isFaded: stage === 'faded',
          isFinalWarning: stage === 'finalWarning',
          isRemoved: stage === 'removed',
          isWelcomeBack: stage === 'welcomeBack',
          isWinBack: stage === 'winBack',
          isWinBackLaunch: stage === 'winBackLaunch',
          isRegained: stage === 'regained',
          progress_pct: progress ? Math.round(([progress.content / T.content, progress.views / T.views, progress.engagement / T.engagement].map(x => Math.min(1, x)).reduce((a, b) => a + b, 0) / 3) * 100) : 0,
          accent_color: copy.accent,
          badge_image_url: `${PUBLIC_SITE_URL}/${copy.faded ? 'fcbadge-email-faded.jpg' : 'fcbadge-email.jpg'}`,
          progress_html: stage === 'removed' || stage === 'regained' ? '' : fcRowsHtml(showBars ? progress : null),
          target_content: T.content,
          target_views: T.views,
          target_engagement: T.engagement,
          days_left: daysLeft,
          days_left_label: `${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
          week_ends_label: weekEndsLabel,
          win_back_starts_label: winBackStartsLabel,
          status_url: `${PUBLIC_SITE_URL}/creator`,
          create_url: `${PUBLIC_SITE_URL}/create-post`,
          insights_url: `${PUBLIC_SITE_URL}/insights`,
          year: String(new Date().getFullYear()),
          support_url: `${PUBLIC_SITE_URL}/support`
        }
      })
    });
    if (!res.ok) { const txt = await res.text().catch(() => null); return { ok: false, error: `Brevo ${res.status}: ${(txt || '').slice(0, 160)}` }; }
    return { ok: true };
  } catch (err) { return { ok: false, error: (err.message || String(err)).slice(0, 160) }; }
}

// Launch email: runs once, ever. Everyone who earned the badge BEFORE the
// launch grace period ended (i.e. everyone who was parked in "pendingStart")
// gets queued the first tick after launch. Deliberately keyed off earnedAt
// vs. the grace cutoff instead of hooking maybeActivatePendingFoundingCreators,
// so it still fires if that activation already ran before this code deployed.
// Badges earned AFTER launch never get it — for them the badge is live from
// the moment they earn it.
async function queueFoundingCreatorLiveEmails(now) {
  const graceUntilMs = await foundingCreatorGraceUntil();
  if (!graceUntilMs || now.getTime() < graceUntilMs) return 0;               // not launched yet
  if (now.getTime() > graceUntilMs + FC_LIVE_EMAIL_WINDOW_MS) return 0;      // too late to still be news
  const flagRef = db.collection('meta').doc('foundingCreatorLiveEmail');
  const flag = await flagRef.get();
  if (flag.exists && flag.data().done) return 0;

  const snap = await db.collection('users')
    .where('creatorBadge.earnedAt', '<', admin.firestore.Timestamp.fromMillis(graceUntilMs))
    .get();
  let queued = 0;
  for (const doc of snap.docs) {
    const fc = doc.data().creatorBadge;
    if (!fc || !['active', 'faded'].includes(fc.status) || fc.liveEmailQueuedAt) continue;
    // earnedAt is a real timestamp; graceUntilMs lives on the Lagos-shifted
    // clock (+1h). Line them up so someone who earned it in the last hour
    // before launch isn't mistaken for a pre-launch holder.
    if (!fc.earnedAt || !fc.earnedAt.toMillis || fc.earnedAt.toMillis() + 60 * 60 * 1000 >= graceUntilMs) continue;
    try {
      await doc.ref.update({
        'creatorBadge.emailQueue': fcQueuedEmail('live'),
        'creatorBadge.liveEmailQueuedAt': admin.firestore.Timestamp.now()
      });
      queued++;
    } catch (err) { console.error('[founding-creator] live-email queue failed for', doc.id, err); }
  }
  await flagRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), queued }, { merge: true });
  console.log('[founding-creator] launch email queued for', queued, 'badge holders');
  return queued;
}

// One-time automatic re-send of the launch email, for launch day only (Mon 21
// Sept). The first send went out with a template bug, so on the first check
// after this code is deployed — anywhere inside the normal 10:00–21:00 Lagos
// window — everyone who got that first email gets the corrected one. It runs
// once (meta flag + a per-person stamp), never after launch day, and never
// reaches anyone who didn't get the first email. Nothing to click.
async function queueFoundingCreatorLiveResend(now) {
  const graceUntilMs = await foundingCreatorGraceUntil();
  if (!graceUntilMs) return 0;
  if (now.getTime() < graceUntilMs || now.getTime() >= graceUntilMs + FC_DAY_MS) return 0; // launch day only
  const flagRef = db.collection('meta').doc('foundingCreatorLiveResend');
  const flag = await flagRef.get();
  if (flag.exists && flag.data().done) return 0;

  const snap = await db.collection('users')
    .where('creatorBadge.liveEmailQueuedAt', '>', admin.firestore.Timestamp.fromMillis(0))
    .get();
  let queued = 0;
  for (const doc of snap.docs) {
    const u = doc.data(); const fc = u.creatorBadge;
    if (!fc || !['active', 'faded'].includes(fc.status) || fc.liveResendAt || !u.email) continue;
    try {
      await doc.ref.update({
        'creatorBadge.emailQueue': fcQueuedEmail('live'),
        'creatorBadge.liveResendAt': admin.firestore.Timestamp.now()
      });
      queued++;
    } catch (err) { console.error('[founding-creator] live resend queue failed for', doc.id, err); }
  }
  await flagRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), queued }, { merge: true });
  console.log('[founding-creator] corrected launch email queued for', queued, 'badge holders');
  return queued;
}

// Friday (Saturday if Friday was missed), once per tracked week: queue the
// "you're behind" nudge for every live badge — atRisk if it's still in full
// color, finalWarning if it's already faded. The flush below drops anyone who
// has actually hit the target by the time it goes to send.
async function queueFoundingCreatorNudges(now) {
  if (now.getUTCDay() < FC_NUDGE_MIN_WEEKDAY) return 0;
  const thisWeekKey = weekMondayKey(now);
  const stateRef = db.collection('meta').doc('foundingCreatorNudgeSchedule');
  const stateDoc = await stateRef.get();
  if (stateDoc.exists && stateDoc.data().lastRunWeek === thisWeekKey) return 0;

  const snap = await db.collection('users').where('creatorBadge.status', 'in', ['active', 'faded', 'lost']).get();
  let queued = 0;
  for (const doc of snap.docs) {
    const fc = doc.data().creatorBadge;
    if (!fc || fc.pendingStart || fc.lastNudgeWeek === thisWeekKey) continue;
    if (fc.status === 'lost' && fc.winBackNudged) continue;   // lost badges get one win-back reminder, not one every week
    try {
      await doc.ref.update({
        'creatorBadge.emailQueue': fcQueuedEmail(fc.status === 'lost' ? 'winBack' : fc.status === 'faded' ? 'finalWarning' : 'atRisk'),
        'creatorBadge.lastNudgeWeek': thisWeekKey
      });
      queued++;
    } catch (err) { console.error('[founding-creator] nudge queue failed for', doc.id, err); }
  }
  await stateRef.set({ lastRunWeek: thisWeekKey, lastRunAt: admin.firestore.Timestamp.now(), queued }, { merge: true });
  console.log('[founding-creator] weekly nudges queued:', thisWeekKey, queued);
  return queued;
}

// One-time announcement, queued the first time this code runs after deploy: everyone who
// ALREADY lost their badge is told it can now be won back, and gets introduced to Creator
// Studio. Their win-back week starts on their next Monday (fresh snapshot taken then) and runs Monday to Sunday.
// Guarded by a Firestore flag so a restart can never send it twice; the hourly flush then
// delivers it during each person's own daytime. They skip the Friday win-back reminder
// this week (winBackNudged) so nobody gets two emails about it.
async function queueWinBackLaunchEmails() {
  const flagRef = db.collection('meta').doc('creatorBadgeWinBackLaunchV2');
  const flag = await flagRef.get();
  if (flag.exists && flag.data().done) return 0;
  const nowMs = Date.now();
  const snap = await db.collection('users').where('creatorBadge.status', '==', 'lost').get();
  let queued = 0;
  for (const doc of snap.docs) {
    const u = doc.data(), fc = u.creatorBadge;
    if (!fc) continue;   // V2 run: everyone still removed is (re)scheduled for Monday and gets the announcement, even if an earlier version already sent it
    try {
      const tz = fcUserTz(u);
      const upd = {
        'creatorBadge.emailQueue': fcQueuedEmail('winBackLaunch'),
        'creatorBadge.winBackAnnounced': true,
        'creatorBadge.winBackNudged': true
      };
      // Always (re)start their challenge on the coming Monday, even if they were already being scheduled.
      Object.assign(upd, fcWinBackPendingFields(tz, nowMs));
      await doc.ref.update(upd);
      queued++;
    } catch (err) { console.error('[creator-badge] win-back launch queue failed for', doc.id, err); }
  }
  await flagRef.set({ done: true, at: admin.firestore.Timestamp.now(), queued }, { merge: true });
  console.log('[creator-badge] win-back launch emails queued:', queued);
  return queued;
}

async function flushFoundingCreatorEmails() {
  const snap = await db.collection('users').where('creatorBadge.emailQueue.stage', 'in', FC_EMAIL_STAGES).get();
  let sent = 0, failed = 0, skipped = 0, deferred = 0;
  const lagosHourNow = lagosNow().getUTCHours();
  for (const doc of snap.docs) {
    const ref = doc.ref;
    // Only email during the recipient's own daytime (09:00–20:59 local). No
    // stored timezone → the old Lagos window. Not their time yet → leave it
    // queued; a later hourly tick picks it up.
    const userTz = doc.get('tz');
    let okNow;
    if (userTz && validTimeZone(userTz)) { const h = localHourIn(userTz); okNow = h >= 9 && h < 21; }
    else okNow = lagosHourNow >= FC_EMAIL_START_HOUR && lagosHourNow < FC_EMAIL_END_HOUR;
    if (!okNow) { deferred++; continue; }
    try {
      // Claim it first (at-most-once): whoever clears the queue entry owns the send.
      const claimed = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        const q = cur.exists ? cur.get('creatorBadge.emailQueue') : null;
        if (!q || !q.stage) return null;
        tx.update(ref, { 'creatorBadge.emailQueue': admin.firestore.FieldValue.delete() });
        return { user: cur.data(), queue: q };
      });
      if (!claimed) continue;

      const { user, queue } = claimed;
      const fc = user.creatorBadge || {};
      let stage = queue.stage;
      let progress = null;
      if (!user.email) { skipped++; continue; }

      if (stage === 'atRisk' || stage === 'finalWarning' || stage === 'winBack') {
        // State may have moved since it was queued — never warn about a badge
        // that's not tracking yet, never nag someone who's caught up.
        if (fc.pendingStart || fc.winBackPending) { skipped++; continue; }
        progress = foundingCreatorProgress(fc, await currentContentTotals(doc.id));
        if (progress.met) { skipped++; continue; }
        stage = fc.status === 'lost' ? 'winBack' : fc.status === 'faded' ? 'finalWarning' : 'atRisk';
      }

      if (stage === 'winBackLaunch' && fc.status !== 'lost') { skipped++; continue; }   // already won it back
      const result = await sendFoundingCreatorEmail(user, stage, { progress });
      if (result.ok) {
        sent++;
        await ref.update({ 'creatorBadge.lastEmail': { stage, at: admin.firestore.Timestamp.now() }, ...(stage === 'winBack' || stage === 'winBackLaunch' ? { 'creatorBadge.winBackNudged': true } : {}) }).catch(() => null);
      } else {
        failed++;
        const attempts = (queue.attempts || 0) + 1;
        console.error('[founding-creator] email failed:', stage, doc.id, result.error, `(attempt ${attempts}/${FC_EMAIL_MAX_ATTEMPTS})`);
        if (attempts < FC_EMAIL_MAX_ATTEMPTS) {
          await ref.update({ 'creatorBadge.emailQueue': { ...queue, attempts } }).catch(() => null);
        }
      }
      await new Promise(r => setTimeout(r, 250)); // small pause between sends, same courtesy as the digest
    } catch (err) {
      console.error('[founding-creator] flush failed for', doc.id, err);
    }
  }
  return { queued: snap.size, sent, failed, skipped, deferred };
}

let fcEmailTickRunning = false;
async function maybeRunFoundingCreatorEmails() {
  if (!db || !BREVO_API_KEY || fcEmailTickRunning) return;
  fcEmailTickRunning = true;
  try {
    const now = lagosNow();
    const hour = now.getUTCHours(); // Lagos-shifted clock, same convention as the digest
    // Queueing stays inside the Lagos window (bounds Firestore reads). Flushing
    // happens on every tick, but each queued user is only emailed during THEIR
    // own daytime (see flushFoundingCreatorEmails), so people abroad aren't
    // woken up and people in far timezones aren't starved by the Lagos window.
    const inLagosWindow = hour >= FC_EMAIL_START_HOUR && hour < FC_EMAIL_END_HOUR;
    await queueWinBackLaunchEmails();
    if (inLagosWindow) {
    await queueFoundingCreatorLiveEmails(now);
    await queueFoundingCreatorLiveResend(now);
    await queueFoundingCreatorNudges(fcNow());
    }
    const result = await flushFoundingCreatorEmails();
    if (result.queued) console.log('[founding-creator] email flush:', result);
  } catch (err) {
    console.error('[founding-creator] email tick failed', err);
  } finally {
    fcEmailTickRunning = false;
  }
}

if (db) {
  maybeRunFoundingCreatorEmails();
  setInterval(maybeRunFoundingCreatorEmails, 60 * 60 * 1000);
}

// POST /api/admin/founding-creator/test-email — sends one sample of any of the
// seven emails to any inbox so the template can be checked before launch.
// Body: { stage: 'live'|'newWeek'|'atRisk'|'faded'|'finalWarning'|'removed'|'welcomeBack', email: '...' }.
// requireAdminApi is explicit because this route sits above the blanket
// app.use('/api/admin', requireAdminApi) further down the file.
app.post('/api/admin/founding-creator/test-email', requireAdminApi, async (req, res) => {
  try {
    const stage = String((req.body && req.body.stage) || '').trim();
    const email = String((req.body && req.body.email) || '').trim();
    if (!FC_EMAIL_STAGES.includes(stage)) return res.status(400).json({ error: 'stage must be one of: ' + FC_EMAIL_STAGES.join(', ') });
    if (!email) return res.status(400).json({ error: 'email is required' });
    const sampleProgress = { content: 1, views: 12, engagement: 10 }; // one requirement done, two partly there
    const result = await sendFoundingCreatorEmail({ email, name: 'Test Creator' }, stage, { progress: sampleProgress });
    if (!result.ok) return res.status(502).json({ error: result.error || 'Send failed.' });
    return res.json({ ok: true, stage, sentTo: email });
  } catch (err) {
    console.error('/api/admin/founding-creator/test-email error', err);
    return res.status(500).json({ error: 'Could not send test email' });
  }
});

// POST /api/admin/digest-template/test-email — sends one sample of any of the
// three template #9 emails (12 PM / 7 PM activity digest, 3 PM profile reminder,
// 5 PM voucher reminder) to any inbox. Sample data only, never a real user's.
// Body: { kind: 'digest'|'profile'|'voucher', email: '...' }.
// requireAdminApi is explicit for the same reason as the founding-creator test route above.
// ══ REVERSE AN ORDER (fraud / refund / cancel) ═══════════════════════════════════════════════════════
// One screen reverses an order's author royalty AND every affiliate commission on it together, so one can't be forgotten.
// It does NOT refund the buyer in Paystack and does NOT remove their access to the book: those stay manual, on purpose.
// GET  /api/admin/order-reversal/lookup?reference=…   -> what is attached to this order, and who would end up owing money
// POST /api/admin/order-reversal/apply { reference, status:'refunded'|'cancelled', reason }
app.get('/api/admin/order-reversal/lookup', requireAdminApi, async (req, res) => {
  try {
    const reference = String(req.query.reference || '').trim().slice(0, 120);
    if (!reference) return res.status(400).json({ error: 'Enter an order reference.' });
    const [ord, roy, com] = await Promise.all([
      db.collection('my_order').where('reference', '==', reference).limit(1).get(),
      db.collection('authorRoyalties').where('orderReference', '==', reference).get(),
      db.collection('affiliateCommissions').where('orderReference', '==', reference).get()
    ]);
    if (ord.empty && roy.empty && com.empty) return res.status(404).json({ error: 'No order, royalty or commission found for that reference.' });
    const o = ord.empty ? null : ord.docs[0].data();
    const bal = d => { d = d || {}; return (d.earned || 0) - (d.paidOut || 0) - (d.pendingPayout || 0); };   // what they can withdraw right now
    const cache = {};
    const who = async (col, id) => { const k = col + '/' + id; if (!cache[k]) { const s = await db.collection(col).doc(String(id)).get(); cache[k] = s.exists ? s.data() : {}; } return cache[k]; };
    const done = st => st === 'refunded' || st === 'cancelled';
    const royalties = [];
    for (const d of roy.docs) {
      const c = d.data(), a = await who('authors', c.authorUid);
      const after = bal(a) - (c.status === 'confirmed' ? c.amount : 0);
      royalties.push({ id: d.id, bookTitle: c.bookTitle || '', productId: c.productId, name: a.penName || a.name || c.authorUid, email: a.email || '', amount: c.amount || 0, status: c.status, reversible: !done(c.status), owes: !done(c.status) && c.status === 'confirmed' && after < 0 ? -after : 0 });
    }
    const commissions = [];
    for (const d of com.docs) {
      const c = d.data(), a = await who('affiliates', c.affiliateCode);
      const after = bal(a) - (c.status === 'confirmed' ? c.amount : 0);
      commissions.push({ id: d.id, bookTitle: c.bookTitle || '', productId: c.productId, name: a.name || c.affiliateCode, email: a.email || '', amount: c.amount || 0, status: c.status, reversible: !done(c.status), owes: !done(c.status) && c.status === 'confirmed' && after < 0 ? -after : 0 });
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      reference,
      order: o ? { email: o.email || '', buyerName: o.buyerName || '', amount: o.ngn_amount || 0, paymentMethod: o.paymentMethod || '', paidAt: o.paidAt && o.paidAt.toMillis ? o.paidAt.toMillis() : null, titles: (o.items || []).map(i => i.title) } : null,
      royalties, commissions
    });
  } catch (e) { console.error('/api/admin/order-reversal/lookup', e && e.message || e); res.status(500).json({ error: 'Could not look that order up.' }); }
});
app.post('/api/admin/order-reversal/apply', requireAdminApi, async (req, res) => {
  try {
    const b = req.body || {};
    const reference = String(b.reference || '').trim().slice(0, 120), status = String(b.status || '');
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (!reference) return res.status(400).json({ error: 'Enter an order reference.' });
    if (!['refunded', 'cancelled'].includes(status)) return res.status(400).json({ error: 'Choose refunded or cancelled.' });
    if (reason.length < 3) return res.status(400).json({ error: 'Add a short reason. It goes in the log and in the emails to both people.' });
    const r1 = await authorRoyalties.reverseRoyaltiesForOrder(reference, status, null, reason);
    const r2 = await affiliateAttr.reverseCommissionsForOrder(reference, status, null, reason);
    db.collection('moderationLog').add({ type: 'order-reversal', reference, status, reason, royalties: r1.reversed || 0, commissions: r2.reversed || 0, at: admin.firestore.Timestamp.now(), by: 'admin' }).catch(() => {});
    res.json({ ok: true, royalties: r1.reversed || 0, commissions: r2.reversed || 0 });
  } catch (e) { console.error('/api/admin/order-reversal/apply', e && e.message || e); res.status(400).json({ error: String(e && e.message || 'Could not reverse that order.').slice(0, 300) }); }
});
// ══ end REVERSE AN ORDER ═══════════════════════════════════════════════════════════════════════════
// POST /api/admin/activity-email/test — sends a SAMPLE of any Publishing (template 16) / Affiliate (template 15) email to any inbox.
// body: { email, test } with test = 'affiliate:sale' | 'author:saleViaAffiliate' | 'both:sale' | … (see SAMPLES in server/activity-mail.js)
app.post('/api/admin/activity-email/test', requireAdminApi, async (req, res) => {
  try {
    const n = await require('./server/activity-mail').sendTest({ test: String((req.body || {}).test || ''), to: (req.body || {}).email });
    res.json({ ok: true, sent: n });
  } catch (err) {
    console.error('/api/admin/activity-email/test error', err && err.message || err);
    res.status(400).json({ error: String(err && err.message || 'Could not send.').slice(0, 300) });
  }
});
app.post('/api/admin/digest-template/test-email', requireAdminApi, async (req, res) => {
  try {
    const kind = String((req.body && req.body.kind) || '').trim();
    const email = String((req.body && req.body.email) || '').trim();
    if (!['digest', 'profile', 'voucher'].includes(kind)) return res.status(400).json({ error: 'kind must be one of: digest, profile, voucher' });
    if (!email) return res.status(400).json({ error: 'email is required' });
    const user = { email, name: 'Test Creator', ebookVoucher: { amount: NUDGE_VOUCHER_FALLBACK } };
    let result;
    if (kind === 'digest') {
      const groups = {
        follows: { names: ['Sarah', 'David'], count: 5 },
        likes: { names: ['Chidi', 'Amaka'], count: 12 },
        comments: { names: ['Tolu'], count: 1 },
        reposts: { names: [], count: 0 }
      };
      result = await sendDigestEmail(user, groups, 40);
    } else {
      result = await sendRewardNudgeEmail(user, kind);
    }
    if (!result.ok) return res.status(502).json({ error: result.error || 'Send failed.' });
    return res.json({ ok: true, kind, sentTo: email });
  } catch (err) {
    console.error('/api/admin/digest-template/test-email error', err);
    return res.status(500).json({ error: 'Could not send test email' });
  }
});

// POST /api/profile/track-view — records a profile view server-side via
// the Admin SDK, which always bypasses Firestore security rules. The
// previous version of this lived entirely client-side (a direct Firestore
// write to profileViewCount on someone ELSE's user doc) and silently
// swallowed every error — the leading suspect for why the counter stayed
// stuck at 0: most Firestore rule setups only let a user write their own
// users/{uid} doc, so that increment was very likely being rejected on
// every single view, with nothing surfacing the failure anywhere.
app.post('/api/profile/track-view', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });

    // Signed-in OR logged-out visitors both count. If a valid Firebase token is
    // sent we use the real uid; otherwise the browser's random anonymous id.
    let viewerKey = '', viewerUid = null;
    const authHeader = String(req.headers.authorization || '');
    if (authHeader.startsWith('Bearer ')) {
      try { viewerUid = (await admin.auth().verifyIdToken(authHeader.slice(7))).uid; viewerKey = viewerUid; } catch (e) { viewerUid = null; }
    }
    if (!viewerKey) {
      const anonId = String(req.body?.anonId || '').trim();
      if (!/^[A-Za-z0-9_-]{12,64}$/.test(anonId)) return res.json({ ok: true, counted: false });
      viewerKey = 'anon_' + anonId;
    }

    const targetUid = String(req.body?.targetUid || '').trim();
    if (!targetUid || targetUid === viewerUid || targetUid.includes('/')) return res.json({ ok: true, counted: false });

    // Only count real profiles (stops junk docs from made-up target ids).
    const targetSnap = await db.collection('users').doc(targetUid).get();
    if (!targetSnap.exists) return res.json({ ok: true, counted: false });

    // One count per viewer per profile per calendar day (.create() is atomic and
    // throws 'already-exists' on a repeat).
    const dateKey = lagosDateKey(lagosNow());
    const viewRef = db.collection('profileViews').doc(`${viewerKey}_${targetUid}_${dateKey}`);
    try {
      await viewRef.create({ viewerUid: viewerUid || null, anonymous: !viewerUid, profileUid: targetUid, createdAt: admin.firestore.Timestamp.now() });
    } catch (err) {
      if (err.code === 6 || err.code === 'already-exists') return res.json({ ok: true, counted: false });
      throw err;
    }

    await db.collection('users').doc(targetUid).set(
      { profileViewCount: admin.firestore.FieldValue.increment(1) },
      { merge: true }
    );
    return res.json({ ok: true, counted: true });
  } catch (err) {
    console.error('/api/profile/track-view error', err);
    return res.status(500).json({ error: 'Could not record profile view.' });
  }
});

app.patch('/api/account', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { name } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });
    if (String(name).trim().length > 120) return res.status(400).json({ error: 'Name too long' });
    await db.collection('users').doc(req.uid).set({ name: String(name).trim() }, { merge: true });
    seoForget('profile', req.uid);
    return res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /api/account error', err);
    return res.status(500).json({ error: 'Could not update your details.' });
  }
});

// Email preferences (currently just the twice-daily activity digest, Brevo
// template 9). Design goals:
//  - OFF costs nothing afterwards: it's a single field write, and the digest
//    cycle drops opted-out users before doing ANY per-user work (no user-doc
//    read, no view-total scan, no Brevo call, no send-delay).
//  - ON never "catches up": turning it back on stamps a resume time and
//    re-baselines lastDigestViewTotal to the CURRENT total, so the first digest
//    after resuming only reports activity from that moment on (no giant
//    "+5,000 views" headline, no backlog of things that happened while off).
//  - Repeat/no-op requests (already in that state) do nothing and cost nothing.
app.patch('/api/account/email-prefs', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { activityDigest } = req.body || {};
    if (typeof activityDigest !== 'boolean') return res.status(400).json({ error: 'activityDigest must be true or false' });

    const ref = db.collection('users').doc(req.uid);
    const snap = await ref.get();
    const cur = snap.exists ? snap.data() : {};
    const wasOn = !(cur.emailPrefs && cur.emailPrefs.activityDigest === false);
    if (activityDigest === wasOn) return res.json({ ok: true, activityDigest });

    if (!activityDigest) {
      await ref.set({
        emailPrefs: { activityDigest: false, activityDigestOffAt: admin.firestore.Timestamp.now() }
      }, { merge: true });
    } else {
      // One-time cost, only on the off -> on transition (never while it's off).
      const views = await currentTotalViews(req.uid);
      await ref.set({
        emailPrefs: { activityDigest: true, activityDigestResumedAt: admin.firestore.Timestamp.now() },
        lastDigestViewTotal: views
      }, { merge: true });
    }
    return res.json({ ok: true, activityDigest });
  } catch (err) {
    console.error('PATCH /api/account/email-prefs error', err);
    return res.status(500).json({ error: 'Could not update your email preferences.' });
  }
});

// Propagates a profile edit (name/photo/username) to every piece of content
// this user has already published. Posts, articles, and comments each store
// their own snapshot of authorName/authorPhoto/authorUsername taken at the
// moment they were created — a deliberate denormalization so read-heavy
// pages (article feed, post feed, comment threads) never need a join back
// to `users` on every render. The cost is that editing your profile doesn't
// change what already exists unless something goes back and rewrites those
// snapshots — which is exactly what this does. Called from profile.html
// right after the `users/{uid}` doc itself is saved.
app.post('/api/account/sync-author', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const userDoc = await db.collection('users').doc(req.uid).get();
    if (!userDoc.exists) return res.status(404).json({ error: 'Profile not found' });
    const u = userDoc.data() || {};

    const authorFields = {
      authorName: u.name || req.userName || 'MindShift Books User',
      authorPhoto: u.photo || '',
      authorUsername: u.username || ''
    };

    const BATCH_LIMIT = 400; // Firestore batch write cap is 500
    let updated = 0;

    async function patchCollection(collectionName, extraFields) {
      const snap = await db.collection(collectionName).where('authorUid', '==', req.uid).get();
      const fields = { ...authorFields, ...(extraFields || {}) };
      for (let i = 0; i < snap.docs.length; i += BATCH_LIMIT) {
        const chunk = snap.docs.slice(i, i + BATCH_LIMIT);
        const batch = db.batch();
        chunk.forEach(doc => batch.update(doc.ref, fields));
        await batch.commit();
        updated += chunk.length;
      }
    }

    await patchCollection('posts');
    await patchCollection('articles', { authorBio: u.bio || '' });
    await patchCollection('comments');

    return res.json({ ok: true, updated });
  } catch (err) {
    console.error('/api/account/sync-author error', err);
    return res.status(500).json({ error: 'Could not sync your profile to existing content.' });
  }
});

// Order history for the signed-in account — replaces email-based lookup.
app.get('/api/my-orders', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Order lookup unavailable' });
    const snap = await db.collection('my_order').where('uid', '==', req.uid).orderBy('paidAt', 'desc').get();
    const publicBase = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/$/, '') : derivePublicUrl(req);
    const rows = [];
    snap.forEach(doc => {
      const d = doc.data();
      const items = Array.isArray(d.items) ? d.items : [];
      rows.push({
        id: doc.id,
        reference: d.reference || doc.id,
        buyerName: d.buyerName || null,
        ngn_amount: d.ngn_amount || null,
        paidAt: d.paidAt ? (d.paidAt.toDate ? d.paidAt.toDate().toISOString() : d.paidAt) : null,
        items: items.map(it => {
          const product = it.productId && PRODUCTS[it.productId];
          return {
            productId: it.productId || null,
            title: (product && product.title) || it.title || null,
            coverUrl: (product && product.coverPath) ? `${publicBase}/${product.coverPath.replace(/^\/+/, '')}` : (it.coverUrl || null),
            pdfUrl: it.productId ? `/dl/${mintDownloadToken(it.productId)}` : (it.pdfUrl || null)
          };
        })
      });
    });
    return res.json({ count: rows.length, rows });
  } catch (err) {
    console.error('/api/my-orders error', err);
    return res.status(500).json({ error: 'Could not retrieve your orders. Please try again.' });
  }
});

// Wishlist — stored server-side per account (users/{uid}.wishlist: string[]).
// Signed-out visitors don't get a wishlist at all (see auth gate on the
// client); everything here requires a valid Firebase session.
app.get('/api/wishlist', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const doc = await db.collection('users').doc(req.uid).get();
    const ids = (doc.exists && Array.isArray(doc.data().wishlist)) ? doc.data().wishlist : [];
    return res.json({ ids });
  } catch (err) {
    console.error('/api/wishlist error', err);
    return res.status(500).json({ error: 'Could not load your wishlist.' });
  }
});

// Adds/removes a single book and returns the resulting state — uses
// arrayUnion/arrayRemove so two tabs toggling at once can't clobber each
// other the way a full-array overwrite could.
app.post('/api/wishlist/toggle', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const productId = req.body && req.body.productId;
    if (!productId || typeof productId !== 'string') return res.status(400).json({ error: 'productId required' });
    // Store books are keyed by product id; free eBooks are saved as "fe:<Gutenberg id>".
    const isFreeEbook = /^fe:\d{1,8}$/.test(productId);
    if (!isFreeEbook && !PRODUCTS[productId]) return res.status(404).json({ error: 'Unknown product' });

    const userRef = db.collection('users').doc(req.uid);
    const snap = await userRef.get();
    const current = (snap.exists && Array.isArray(snap.data().wishlist)) ? snap.data().wishlist : [];
    const inList = current.includes(productId);

    await userRef.set({
      wishlist: inList
        ? admin.firestore.FieldValue.arrayRemove(productId)
        : admin.firestore.FieldValue.arrayUnion(productId)
    }, { merge: true });

    return res.json({ ok: true, inWishlist: !inList });
  } catch (err) {
    console.error('/api/wishlist/toggle error', err);
    return res.status(500).json({ error: 'Could not update your wishlist. Please try again.' });
  }
});

// ── The 7-Day No Complaint Challenge (interactive, account-tied) ───────────
// Stored at challengeProgress/{uid}: { startedAt, days: { "1": {...}, ... },
// reflection }. Days unlock sequentially — day N requires day N-1 already
// saved, so progress can't be skipped, but a missed day never blocks you
// from resuming (no date/timezone logic at all).
const CHALLENGE_TOTAL_DAYS = 7;

app.get('/api/challenge/progress', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const doc = await db.collection('challengeProgress').doc(req.uid).get();
    if (!doc.exists) return res.json({ started: false, days: {}, reflection: null });
    const data = doc.data() || {};
    return res.json({
      started: true,
      startedAt: data.startedAt ? data.startedAt.toDate().toISOString() : null,
      days: data.days || {},
      reflection: data.reflection || null
    });
  } catch (err) {
    console.error('/api/challenge/progress error', err);
    return res.status(500).json({ error: 'Could not load your progress.' });
  }
});

app.post('/api/challenge/start', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const ref = db.collection('challengeProgress').doc(req.uid);
    const snap = await ref.get();
    if (!snap.exists) {
      await ref.set({ startedAt: admin.firestore.Timestamp.now(), days: {} });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/challenge/start error', err);
    return res.status(500).json({ error: 'Could not start the challenge.' });
  }
});

app.post('/api/challenge/day', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const day = Number(req.body && req.body.day);
    if (!Number.isInteger(day) || day < 1 || day > CHALLENGE_TOTAL_DAYS) {
      return res.status(400).json({ error: 'Invalid day.' });
    }
    const notes = typeof (req.body && req.body.notes) === 'string' ? req.body.notes.slice(0, 2000) : '';
    const mood = typeof (req.body && req.body.mood) === 'string' ? req.body.mood.slice(0, 20) : '';
    const tallyRaw = req.body && req.body.tally;
    const tally = (tallyRaw === null || tallyRaw === undefined || tallyRaw === '')
      ? null
      : Math.max(0, Math.min(999, Math.round(Number(tallyRaw)) || 0));

    const ref = db.collection('challengeProgress').doc(req.uid);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() : {};
    const existingDays = existing.days || {};

    if (day > 1 && !existingDays[String(day - 1)]) {
      return res.status(400).json({ error: 'Complete the previous day first.' });
    }

    // Explicit read-modify-write on the full days map — avoids any ambiguity
    // around dot-path field merging and guarantees the new day actually lands.
    const updatedDays = { ...existingDays };
    updatedDays[String(day)] = {
      notes, mood, tally,
      completedAt: admin.firestore.Timestamp.now()
    };

    await ref.set({
      startedAt: existing.startedAt || admin.firestore.Timestamp.now(),
      days: updatedDays
    }, { merge: true });

    console.log(`[CHALLENGE] uid=${req.uid} saved day=${day} totalDaysNow=${Object.keys(updatedDays).length}`);
    return res.json({ ok: true, days: updatedDays });
  } catch (err) {
    console.error('/api/challenge/day error', err);
    return res.status(500).json({ error: "Could not save today's entry." });
  }
});

app.post('/api/challenge/reflection', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const reflection = typeof (req.body && req.body.reflection) === 'string' ? req.body.reflection.slice(0, 4000) : '';
    const ref = db.collection('challengeProgress').doc(req.uid);
    await ref.set({ reflection, reflectionAt: admin.firestore.Timestamp.now() }, { merge: true });
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/challenge/reflection error', err);
    return res.status(500).json({ error: 'Could not save your reflection.' });
  }
});

// /api/pay - initialize Paystack for one or more products (cart checkout)
// Requires a signed-in account (browsing/preview stays public — only paying does not).
app.post('/api/pay', optionalUser, payLimiter, async (req, res) => {
  try {
    const { name, productId, productIds, applyVoucher } = req.body;
    // Signed-in buyers: req.uid is set. Guests: req.uid is undefined and the
    // order is recorded against the email they typed (see fulfillOrder).
    const authUid = req.uid || null;
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email required' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email address' });
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name required' });
    if (String(name).trim().length > 120) return res.status(400).json({ error: 'Name too long' });
    const buyerName = String(name).trim();

    // Guest whose email already belongs to a VERIFIED account: attach the order
    // to that account (no duplicate guest record). Unverified accounts are not
    // matched, so typing someone else's email can't link anything to them.
    let orderUid = authUid;
    if (!authUid) {
      try {
        const acct = await admin.auth().getUserByEmail(email);
        if (acct && acct.emailVerified) orderUid = acct.uid;
      } catch (e) { /* no account with this email -> true guest */ }
    }

    // Accept either a single productId (legacy) or an array productIds (cart)
    let ids = Array.isArray(productIds) ? productIds : (productId ? [productId] : []);
    ids = [...new Set(ids.filter(Boolean))]; // dedupe
    if (!ids.length) return res.status(400).json({ error: 'productId or productIds required' });

    await authorCatalog.ensure(ids);   // books published through MindShift Publishing
    const products = ids.map(id => PRODUCTS[id]).filter(Boolean);
    if (products.length !== ids.length) return res.status(400).json({ error: 'One or more productIds are invalid' });

    // Use fixed NGN price if set, otherwise convert from USD via FX rate
    const fxRate = await getExchangeRate();

    const items = products.map(p => {
      const ngn = p.priceNGN
        ? Math.round(Number(p.priceNGN))
        : Math.round(Number(p.priceUSD || 0) * Number(fxRate));
      return { id: p.id, usd: p.priceUSD || null, ngn };
    });
    const usdTotal = products.reduce((sum, p) => sum + Number(p.priceUSD || 0), 0);
    const ngnAmount = items.reduce((sum, it) => sum + it.ngn, 0);
    // Free author books go through the normal checkout at ₦0. A cart of ONLY free books has nothing to charge; a mixed cart
    // charges just the paid books (the free ones ride along in the same order at ₦0).
    const freeOnly = ngnAmount === 0 && products.length > 0 && products.every(p => p.isFree);
    if (freeOnly && !orderUid) return res.status(401).json({ error: 'Please sign in to get free books.', needsSignIn: true });

    // Profile-completion voucher — re-checked here, server-side, against the
    // buyer's own account. Never trust a client-supplied voucher amount;
    // the only thing the client controls is the on/off toggle.
    //
    // Minimum-purchase gate: the voucher only applies once the cart total is
    // at least as much as the voucher itself is worth. Without this, someone
    // could burn a ₦2,000 voucher on a ₦500 book — the voucher gets marked
    // used on ANY order it's applied to, so the unspent ₦1,500 would just be
    // lost rather than saved for later.
    let voucherAmount = 0;
    if (applyVoucher && db && authUid) {
      try {
        const userDoc = await db.collection('users').doc(authUid).get();
        const voucher = userDoc.exists ? userDoc.data().ebookVoucher : null;
        if (voucher && voucher.claimed && !voucher.used && Number(voucher.amount) > 0 && ngnAmount >= Number(voucher.amount)) {
          voucherAmount = Math.min(Number(voucher.amount), ngnAmount);
        }
      } catch (e) { console.warn('[PAY] voucher lookup failed (continuing without it):', e.message || e); }
    }
    const finalAmount = Math.max(0, ngnAmount - voucherAmount);

    // Affiliate attribution is product-specific and re-validated here, server-side: each claim must
    // match a real click on a link for THAT book, inside the attribution window, from an active
    // affiliate who isn't the buyer. Anything that fails is simply dropped (the order still goes through).
    const affAttribution = await affiliateAttr.validateAttribution(req.body.attribution, ids, { uid: orderUid, email });

    console.log(`[PAY] products=${ids.join(',')} usdTotal=${usdTotal} fxRate=${fxRate} => ngnAmount=${ngnAmount} voucherAmount=${voucherAmount} finalAmount=${finalAmount}`);

    // buyer_name travels inside Paystack's own metadata (set at initialize time)
    // rather than the inline-popup metadata, since that's the copy that's
    // actually still attached to the transaction when we verify it later.
    const metadata = { productIds: ids, items, usd_total: usdTotal, fx_rate: fxRate, ngn_charged: finalAmount, buyer_name: buyerName, uid: orderUid, guest: !orderUid, voucherApplied: voucherAmount > 0, voucherAmount, aff: affAttribution };

    // The voucher fully covers this order — nothing for Paystack to charge,
    // and Paystack can't process a ₦0 transaction anyway. Skip it entirely
    // and fulfill the order immediately: same download tokens, same order
    // record, same delivery email as a paid purchase, just ₦0 charged.
    if (finalAmount === 0 && (voucherAmount > 0 || freeOnly)) {
      const publicBase = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/$/, '') : derivePublicUrl(req);
      const freeRef = `FREE-${orderUid || authUid}-${Date.now()}`;
      const { record } = await fulfillOrder({
        reference: freeRef,
        email,
        buyerName,
        uid: orderUid || authUid,
        productIds: ids,
        ngnAmountPaid: 0,
        usdTotal,
        fxRate,
        metadataItems: items,
        publicBase,
        paymentMethodDisplay: freeOnly ? 'Free' : 'Free (Profile Voucher)',
        paidAtDate: Date.now(),
        voucherApplied: voucherAmount > 0,
        voucherAmount,
        affAttribution
      });
      return res.json({ free: true, freeOnly, status: 'success', reference: freeRef, amount: 0, voucherAmount, data: { reference: record.reference, buyerName: record.buyerName, items: record.items } });
    }

    if (!PAYSTACK_SECRET_KEY) {
      const fakeRef = `TEST_REF_${Date.now()}`;
      if (db) {
        await db.collection('transactions').doc(fakeRef).set({
          reference: fakeRef, email, amount: finalAmount, status: 'initialized',
          metadata,
          createdAt: admin.firestore.Timestamp.now()
        }).catch(()=>null);
      }
      affiliateAttr.recordCheckoutStarts({ reference: fakeRef, attributions: affAttribution, items });
      authorRoyalties.recordCheckoutStarts({ reference: fakeRef, items, email, buyerName });
      trending.recordCheckouts(items);
      return res.json({ authorization_url: null, reference: fakeRef, amount: finalAmount, voucherAmount });
    }

    const initResp = await fetch(`${PAYSTACK_BASE}/transaction/initialize`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        amount: toKobo(finalAmount),
        currency: 'NGN',
        metadata
      })
    });
    const initJson = await initResp.json().catch(()=>null);
    if (!initJson || initJson.status === false) return res.status(400).json({ error: initJson ? initJson.message : 'Paystack init failed', details: initJson });

    if (db) {
      await db.collection('transactions').doc(initJson.data.reference).set({
        reference: initJson.data.reference, email, amount: finalAmount, status: 'initialized', metadata: initJson.data.metadata||metadata, createdAt: admin.firestore.Timestamp.now()
      }).catch(()=>null);
    }
    affiliateAttr.recordCheckoutStarts({ reference: initJson.data.reference, attributions: affAttribution, items });
    authorRoyalties.recordCheckoutStarts({ reference: initJson.data.reference, items, email, buyerName });
    trending.recordCheckouts(items);
    return res.json({ authorization_url: initJson.data.authorization_url, reference: initJson.data.reference, amount: finalAmount, voucherAmount });
  } catch (err) {
    console.error('/api/pay error', err);
    return res.status(500).json({ error: 'Payment initialization failed. Please try again.' });
  }
});

// /api/verify - verify payment and record + email download link(s)
// ── Shared order fulfillment ──
// Used by /api/verify (after a real Paystack payment succeeds) AND by the
// free-checkout branch in /api/pay (when a profile-completion voucher covers
// the whole order, so there's nothing for Paystack to charge). Both paths
// need the exact same outcome — download tokens minted, the order recorded,
// affiliate commission credited, and the delivery email sent — so this is
// one function instead of two copies that could quietly drift apart.
async function fulfillOrder({ reference, email, buyerName, uid, productIds, ngnAmountPaid, usdTotal, fxRate, metadataItems, publicBase, paymentMethodDisplay, paidAtDate, voucherApplied, voucherAmount, affAttribution }) {
  await authorCatalog.ensure(productIds);
  const items = productIds.map(id => {
    const product = PRODUCTS[id];
    if (!product) return null;
    const token = mintDownloadToken(product.id);
    return {
      productId: product.id,
      title: product.title,
      token,
      pdfUrl: `${publicBase}/dl/${token}`,
      coverUrl: product.coverPath ? `${publicBase}/${product.coverPath.replace(/^\/+/, '')}` : (product.coverUrl || null),
      priceUSD: product.priceUSD
    };
  }).filter(Boolean);

  const emailNorm = String(email || '').trim().toLowerCase();
  const record = {
    reference,
    email: emailNorm,
    buyerName,
    uid: uid || null,
    isGuest: !uid,
    status: 'success',
    usd_total: usdTotal || 0,
    ngn_amount: ngnAmountPaid,
    fx_rate: fxRate || null,
    // priceNGN = what this book cost at checkout (metadata.items carries the exact per-item ngn charged).
    items: items.map(it => {
      const m = (Array.isArray(metadataItems) ? metadataItems : []).find(x => x && x.id === it.productId);
      const row = { productId: it.productId, title: it.title, pdfUrl: it.pdfUrl, coverUrl: it.coverUrl };
      if (m && Number.isFinite(Number(m.ngn))) row.priceNGN = Number(m.ngn);
      return row;
    }),
    paymentMethod: paymentMethodDisplay || null,
    paidAt: admin.firestore ? admin.firestore.Timestamp.now() : new Date()
  };
  if (voucherApplied) {
    record.voucherApplied = true;
    record.voucherAmount = voucherAmount || 0;
  }

  // Idempotency guard — a reference (Paystack or our own synthetic "FREE-"
  // one) can legitimately reach fulfillment more than once (inline popup
  // callback AND mobile-redirect fallback both call /api/verify; a refresh,
  // retry, or replay would too). Claim it with an atomic create-if-absent
  // write — same pattern already used for new-account creation. Everything
  // below that creates records, credits commission, marks the voucher used,
  // or sends email is skipped on every call after the first.
  let alreadyProcessed = false;
  if (db) {
    try {
      await db.collection('processedPayments').doc(reference).create({
        reference, claimedAt: admin.firestore.Timestamp.now()
      });
    } catch (claimErr) {
      if (claimErr.code === 6 /* ALREADY_EXISTS */ || /already exists/i.test(claimErr.message || '')) {
        alreadyProcessed = true;
      } else {
        throw claimErr;
      }
    }
  }

  // Affiliate commission is product-specific (see server/affiliate-attribution.js): it is created
  // below, only for books that were reached through that affiliate's own link for that book, and
  // only after the order is verified. The old "buyer was referred at sign-up -> commission on every
  // purchase" logic has been removed on purpose.
  const attributed = (Array.isArray(affAttribution) ? affAttribution : []).filter(a => a && a.productId && a.affiliateCode);
  if (attributed.length) {
    record.affiliateAttribution = attributed.map(a => ({ productId: a.productId, affiliateCode: a.affiliateCode, linkId: a.linkId }));
  }

  if (db && !alreadyProcessed) {
    await db.collection('my_order').add(record).catch(() => null);

    // Guest buyer: keep one record per email so we can follow up later and
    // move them to a normal user when they sign up with the same email.
    if (!uid && emailNorm) {
      try {
        const gRef = db.collection('guests').doc(emailNorm);
        const nowTs = admin.firestore.Timestamp.now();
        await db.runTransaction(async t => {
          const g = await t.get(gRef);
          const nextReminder = admin.firestore.Timestamp.fromMillis(nowTs.toMillis() + GUEST_REMINDER_DAYS[0] * 86400000);
          if (!g.exists) {
            t.set(gRef, { email: emailNorm, name: buyerName || null, status: 'guest', orderCount: 1, firstOrderAt: nowTs, lastOrderAt: nowTs, lastReference: reference, productIds: items.map(it => it.productId), convertedUid: null, convertedAt: null, unsubscribed: false, reminderStep: 0, nextReminderAt: nextReminder });
          } else {
            const upd = { name: buyerName || g.data().name || null, orderCount: admin.firestore.FieldValue.increment(1), lastOrderAt: nowTs, lastReference: reference, productIds: admin.firestore.FieldValue.arrayUnion(...items.map(it => it.productId)) };
            // A new purchase restarts the reminder sequence (unless they opted out or already converted).
            if (!g.data().unsubscribed && g.data().status === 'guest') { upd.reminderStep = 0; upd.reminderFailures = 0; upd.nextReminderAt = nextReminder; }
            t.update(gRef, upd);
          }
        });
      } catch (e) { console.error('[fulfillOrder] guest record upsert failed', { emailNorm, reference }, e); }
    }
    let createdCommissions = [];
    if (attributed.length) {
      // Pending commission per attributed book (idempotent: this whole block only runs once per reference).
      createdCommissions = await affiliateAttr.createCommissions({ reference, attributions: attributed, metadataItems, voucherApplied, voucherAmount })
        .then(r => { _adminReadCache.delete('affiliates:all'); return r || []; })
        .catch(err => { console.error('[fulfillOrder] FAILED to create affiliate commission', { reference }, err); return []; });
    }
    // Author royalty for books published through MindShift Publishing (after the affiliate commission, which comes out of it).
    await authorRoyalties.createRoyalties({ reference, metadataItems, voucherApplied, voucherAmount, commissions: createdCommissions, email, buyerName, uid })
      .catch(err => console.error('[fulfillOrder] FAILED to create author royalty', { reference }, err));
    trending.recordSales((metadataItems || []).map(i => i && i.id));   // counts toward "trending" (once per order — this block is guarded)
    await db.collection('transactions').doc(reference).set({
      reference, email, amount: ngnAmountPaid,
      status: 'success', paidAt: admin.firestore.Timestamp.now()
    }, { merge: true }).catch(() => null);

    // Consume the voucher only once fulfillment has actually gone through —
    // guarded by the same alreadyProcessed check, so a repeated/replayed
    // call can never mark it used twice.
    if (voucherApplied && uid) {
      await db.collection('users').doc(uid).set({
        ebookVoucher: { amount: voucherAmount || 0, claimed: true, used: true, usedAt: admin.firestore.Timestamp.now(), orderId: reference }
      }, { merge: true }).catch(err => console.error('[fulfillOrder] FAILED to mark voucher used', { uid, reference }, err));
    }
  }

  if (BREVO_API_KEY && email && items.length && !alreadyProcessed) {
    try {
      const bookNames = items.map(it => it.title).filter(Boolean).join(', ');
      // If your Brevo template only has one {{ params.download_link }} merge
      // tag, this concatenates "Title: url" pairs on separate lines so nothing
      // gets lost for multi-book orders. {{ params.items_html }} is the one the
      // new email template actually uses — a styled row per book with its own
      // download button, so it looks right whether it's 1 book or several.
      const downloadLinks = items.length === 1
        ? items[0].pdfUrl
        : items.map(it => `${it.title}: ${it.pdfUrl}`).join('\n');

      const paidAtDisplay = new Date(paidAtDate || Date.now())
        .toLocaleString('en-NG', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

      const itemsHtml = items.map((it, idx) => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0;">
          <tr>
            <td style="padding:14px 0;${idx > 0 ? 'border-top:1px solid #eef2f7;' : ''}">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  ${it.coverUrl ? `
                  <td style="width:44px;padding-right:12px;vertical-align:middle;">
                    <img src="${it.coverUrl}" width="44" alt="${it.title}" style="display:block;width:44px;border-radius:6px;border:1px solid #eef2f7;">
                  </td>` : ''}
                  <td style="vertical-align:middle;">
                    <div style="font-family:'Inter',Arial,sans-serif;font-weight:700;font-size:14.5px;color:#0f172a;">${it.title}</div>
                    <div style="font-family:'Inter',Arial,sans-serif;font-size:12px;color:#94a3b8;padding-top:2px;">PDF &middot; eBook</div>
                  </td>
                  <td align="right" style="white-space:nowrap;vertical-align:middle;">
                    <a href="${it.pdfUrl}" style="background-color:#4f46e5;background-image:linear-gradient(90deg,#4f46e5,#06b6d4);color:#ffffff;text-decoration:none;font-family:'Inter',Arial,sans-serif;font-weight:700;font-size:12.5px;padding:9px 16px;border-radius:999px;display:inline-block;">Download</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      `).join('');

      const amountPaidDisplay = voucherApplied && ngnAmountPaid === 0
        ? `Free (₦${Number(voucherAmount || 0).toLocaleString()} voucher)`
        : (ngnAmountPaid === 0 ? 'Free' : `₦${Number(ngnAmountPaid).toLocaleString()}`);

      const emailPayload = {
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email, name: buyerName || undefined }],
        templateId: BREVO_TEMPLATE_ID,
        params: {
          buyer_name: buyerName || 'there',
          book_name: bookNames || 'Mindshift Books purchase',
          download_link: downloadLinks,
          items_html: itemsHtml,
          amount_paid: amountPaidDisplay,
          payment_method: paymentMethodDisplay || 'Online payment',
          paid_at: paidAtDisplay,
          reference
        }
      };

      const emailRes = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'api-key': BREVO_API_KEY,
          'content-type': 'application/json'
        },
        body: JSON.stringify(emailPayload)
      });
      const txt = await emailRes.text().catch(()=>null);
      if (!emailRes.ok) console.error('Brevo email error', emailRes.status, txt);
    } catch (e) { console.warn('Brevo email send failed', e.message || e); }
  }

  return { items, record, alreadyProcessed };
}

app.post('/api/verify', payLimiter, async (req, res) => {
  try {
    const { reference, purchaserEmail } = req.body;
    if (!reference) return res.status(400).json({ error: 'Reference required' });
    // Sanitize reference — only alphanumeric and underscores/dashes
    if (!/^[a-zA-Z0-9_\-]+$/.test(reference)) return res.status(400).json({ error: 'Invalid reference format' });

    let verifyJson = null;
    if (!PAYSTACK_SECRET_KEY) {
      // Dev/test mode — no live key, simulate verification
      if (db) {
        const doc = await db.collection('transactions').doc(reference).get().catch(()=>null);
        const saved = doc && doc.exists ? doc.data() : {};
        verifyJson = { status: true, data: { reference, status: 'success', amount: saved.amount ? toKobo(saved.amount) : 0, customer: { email: purchaserEmail || saved.email || null }, metadata: saved.metadata || {} } };
      } else {
        verifyJson = { status: true, data: { reference, status: 'success', amount: 0, customer: { email: purchaserEmail || null }, metadata: {} } };
      }
    } else {
      const vresp = await fetch(`${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET', headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` } });
      verifyJson = await vresp.json().catch(()=>null);
    }

    if (!verifyJson || verifyJson.status !== true) return res.json({ status: 'failed', data: verifyJson });
    const tx = verifyJson.data;
    if (!tx || tx.status !== 'success') return res.json({ status: 'failed', data: verifyJson });

    // SECURITY: always use Paystack's verified email — never trust a client-supplied one
    const userEmail = (tx.customer && tx.customer.email) || null;
    if (!userEmail) return res.status(400).json({ error: 'Could not determine buyer email from payment provider' });

    const metadata = tx.metadata || {};
    const buyerName = (metadata.custom_fields && metadata.custom_fields.find(f => f.variable_name === 'buyer_name')?.value) || purchaserEmail && purchaserEmail.split('@')[0] || null;

    // Support both the new cart metadata (productIds array) and the old
    // single-product metadata (productId) for transactions already in flight.
    const productIds = Array.isArray(metadata.productIds) && metadata.productIds.length
      ? metadata.productIds
      : (metadata.productId ? [metadata.productId] : []);

    const publicBase = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/$/, '') : derivePublicUrl(req);
    const ngnAmountPaid = (tx.amount || 0) / 100;
    const usdTotal = metadata.usd_total || metadata.usd_price || 0;

    const channelLabels = {
      card: 'Card', bank: 'Bank Account', bank_transfer: 'Bank Transfer',
      ussd: 'USSD', qr: 'QR', mobile_money: 'Mobile Money', eft: 'EFT'
    };

    const { record, alreadyProcessed } = await fulfillOrder({
      reference: tx.reference,
      email: userEmail,
      buyerName,
      uid: metadata.uid || null,
      productIds,
      ngnAmountPaid,
      usdTotal,
      fxRate: metadata.fx_rate || null,
      metadataItems: metadata.items,
      publicBase,
      paymentMethodDisplay: channelLabels[tx.channel] || 'Online payment',
      paidAtDate: tx.paid_at || tx.paidAt || Date.now(),
      voucherApplied: !!metadata.voucherApplied,
      voucherAmount: metadata.voucherAmount || 0,
      affAttribution: Array.isArray(metadata.aff) ? metadata.aff : []
    });

    return res.json({ status: 'success', data: { reference: record.reference, buyerName: record.buyerName, items: record.items } });
  } catch (err) {
    console.error('/api/verify error', err);
    return res.status(500).json({ error: 'Payment verification failed. Please contact support.' });
  }
});


// ---------- Purchase receipt ("Thank you for your purchase") ----------
// /receipt?ref=<payment reference> shows the order after checkout. The reference is
// the only key, so the buyer's email is masked unless the viewer is signed in as the buyer.
app.get('/receipt', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'receipt.html'));
});

app.get('/api/receipt/:reference', payLimiter, async (req, res) => {
  try {
    const reference = String(req.params.reference || '');
    if (!/^[a-zA-Z0-9_\-]{6,100}$/.test(reference)) return res.status(400).json({ error: 'Invalid reference' });
    if (!db) return res.status(503).json({ error: 'Receipts are unavailable right now' });

    const snap = await db.collection('my_order').where('reference', '==', reference).limit(1).get();
    if (snap.empty) return res.status(404).json({ error: 'Receipt not found' });
    const o = snap.docs[0].data();

    // Full email only for the buyer themselves (matching account); everyone else sees it masked.
    let isBuyer = false;
    const authHeader = String(req.headers.authorization || '');
    if (authHeader.startsWith('Bearer ')) {
      try {
        const dec = await admin.auth().verifyIdToken(authHeader.slice(7));
        const viewerEmail = String(dec.email || '').trim().toLowerCase();
        isBuyer = (o.uid && o.uid === dec.uid) || (viewerEmail && viewerEmail === String(o.email || '').toLowerCase());
      } catch (e) { /* treat as not the buyer */ }
    }
    const email = String(o.email || '');
    const [local, domain] = email.split('@');
    const masked = domain ? `${local.slice(0, 2)}${'•'.repeat(Math.max(2, Math.min(6, local.length - 2)))}@${domain}` : '';

    let paidAt = null;
    try { paidAt = o.paidAt && o.paidAt.toDate ? o.paidAt.toDate().toISOString() : (o.paidAt ? new Date(o.paidAt).toISOString() : null); } catch (e) { paidAt = null; }

    return res.json({
      reference: o.reference,
      buyerName: o.buyerName || null,
      email: isBuyer ? email : masked,
      emailMasked: !isBuyer,
      paidAt,
      ngnAmount: Number(o.ngn_amount) || 0,
      voucherAmount: o.voucherApplied ? (Number(o.voucherAmount) || 0) : 0,
      paymentMethod: o.paymentMethod || null,
      items: (o.items || []).map(it => ({ productId: it.productId, title: it.title, coverUrl: it.coverUrl || null, downloadUrl: it.pdfUrl || null, priceNGN: Number.isFinite(Number(it.priceNGN)) ? Number(it.priceNGN) : null }))
    });
  } catch (err) {
    console.error('/api/receipt error', err);
    return res.status(500).json({ error: 'Could not load this receipt' });
  }
});

app.get('/challenge', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'challenge.html'));
});

app.get('/whoami', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'whoami.html'));
});

// Other pages — explicit clean routes (no .html in the URL)
// Wishlist + Saved are now tabs on one combined My Library page.
app.get('/wishlist', (req, res) => {
  res.redirect(301, '/library?tab=wishlist');
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/forgot-password', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'forgot-password.html'));
});

app.get('/reset-password', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'reset-password.html'));
});

app.get('/signup', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'signup.html'));
});

// Moves every unclaimed order placed with this email onto the account and marks
// the guest record converted. ONLY call for an email that is verified.
async function claimGuestOrders(uid, email) {
  const emailNorm = String(email || '').trim().toLowerCase();
  if (!db || !uid || !emailNorm) return 0;
  let claimed = 0;
  const legacySnap = await db.collection('my_order').where('email', '==', emailNorm).get();
  const toClaim = legacySnap.docs.filter(d => !d.data().uid);
  await Promise.all(toClaim.map(d => d.ref.update({ uid }).then(() => { claimed++; }).catch(() => null)));
  // Guest -> normal user (the future reminder emails check this to stop reminding converted users).
  try {
    const gRef = db.collection('guests').doc(emailNorm);
    const g = await gRef.get();
    if (g.exists && g.data().status !== 'converted') {
      await gRef.update({ status: 'converted', convertedUid: uid, convertedAt: admin.firestore.Timestamp.now(), nextReminderAt: admin.firestore.FieldValue.delete() });
    }
  } catch (e) { console.warn('[claimGuestOrders] guest conversion failed', e.message || e); }
  return claimed;
}

// ── Email verification by 6-digit code (email + password sign-ups) ──────────
// Mirrors the affiliate bank-details OTP: code is stored hashed, expires in 10
// minutes, 5 wrong tries burns it, 60s between sends, max 5 sends an hour.
const GUEST_REMINDER_DAYS = [1, 3, 6, 14];

// ── Guest reminder emails ───────────────────────────────────────────────────
// 4 emails (days 1, 3, 6, 14 after the last purchase), then it stops. One Brevo
// template (ID 12) — the server renders the body blocks per step, so the
// template stays a simple frame. Stops on: converted, unsubscribed, all 4
// sent, or 3 failed sends. A new purchase restarts it (see fulfillOrder).
// Only guests with nextReminderAt set are ever read (single-field range
// query, no composite index needed); the field is deleted when they stop.
const BREVO_GUEST_TEMPLATE_ID = Number(process.env.BREVO_GUEST_TEMPLATE_ID || 12);
const GUEST_REMINDER_MAX_PER_TICK = 100;
const GUEST_REMINDER_HOURS = { start: 9, end: 19 }; // Lagos time

function _unsubSecret() { return process.env.UNSUBSCRIBE_SECRET || crypto.createHash('sha256').update('unsub|' + (BREVO_API_KEY || 'dev')).digest('hex'); }
function guestUnsubToken(email) { return crypto.createHmac('sha256', _unsubSecret()).update(String(email).toLowerCase()).digest('hex').slice(0, 32); }
function guestUnsubLink(email) {
  return `${PUBLIC_SITE_URL}/unsubscribe?e=${Buffer.from(String(email).toLowerCase()).toString('base64url')}&t=${guestUnsubToken(email)}`;
}
function verifyUnsub(eB64, t) {
  try {
    const email = Buffer.from(String(eB64 || ''), 'base64url').toString('utf8').trim().toLowerCase();
    if (!email || !t || String(t).length !== 32) return null;
    const ok = crypto.timingSafeEqual(Buffer.from(guestUnsubToken(email)), Buffer.from(String(t)));
    return ok ? email : null;
  } catch (e) { return null; }
}

const _esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const _F = "font-family:'Inter',Arial,sans-serif;";
const _btn = (label, url) => `<a href="${_esc(url)}" style="background-color:#4f46e5;background-image:linear-gradient(90deg,#4f46e5,#06b6d4);color:#ffffff;text-decoration:none;${_F}font-weight:700;font-size:12.5px;padding:9px 16px;border-radius:999px;display:inline-block;">${_esc(label)}</a>`;

function _bookRow({ title, sub, cover, btnLabel, url }, idx) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:14px 0;${idx > 0 ? 'border-top:1px solid #eef2f7;' : ''}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    ${cover ? `<td style="width:44px;padding-right:12px;vertical-align:middle;"><img src="${_esc(cover)}" width="44" alt="" style="display:block;width:44px;border-radius:6px;border:1px solid #eef2f7;"></td>` : ''}
    <td style="vertical-align:middle;"><div style="${_F}font-weight:700;font-size:14.5px;color:#0f172a;">${_esc(title)}</div><div style="${_F}font-size:12px;color:#94a3b8;padding-top:2px;">${_esc(sub)}</div></td>
    <td align="right" style="white-space:nowrap;vertical-align:middle;">${_btn(btnLabel, url)}</td></tr></table></td></tr></table>`;
}
const _section = (title, inner) => `<div style="${_F}font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#94a3b8;padding:22px 0 4px;">${_esc(title)}</div>${inner}`;

const GUEST_GENRE_TO_ARTICLE_KEYWORD = {
  'Personal Development': 'mindset', 'Personal Finance': 'money', 'Business & Marketing': 'career',
  'Faith & Spirituality': 'purpose', 'Psychology': 'relationship', 'Self-Help & Productivity': 'productiv'
};

let _guestArticlesCache = { at: 0, items: [] };
async function getRecentPublishedArticles() {
  if (Date.now() - _guestArticlesCache.at < 6 * 60 * 60 * 1000 && _guestArticlesCache.items.length) return _guestArticlesCache.items;
  try {
    const snap = await db.collection('articles').where('status', '==', 'published').limit(40).get();
    const items = snap.docs.map(d => { const a = d.data(); return { id: d.id, title: a.title, brief: a.brief || '', cover: a.cover || null, cat: a.cat || '', readTime: a.readTime || '', ms: a.publishedAt && a.publishedAt.toMillis ? a.publishedAt.toMillis() : 0 }; })
      .filter(a => a.title).sort((x, y) => y.ms - x.ms).slice(0, 15);
    _guestArticlesCache = { at: Date.now(), items };
    return items;
  } catch (e) { console.warn('[guest-reminder] articles load failed', e.message || e); return _guestArticlesCache.items; }
}

function recommendBooksFor(ownedIds, max = 3) {
  const owned = new Set(ownedIds);
  const genres = new Set(ownedIds.map(id => PRODUCTS[id] && PRODUCTS[id].genre).filter(Boolean));
  return Object.values(PRODUCTS)
    .filter(p => p.category === 'ours' && !owned.has(p.id) && p.priceNGN)
    .map((p, i) => ({ p, score: (genres.has(p.genre) ? 2 : 0), i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max).map(x => x.p);
}

const _coverUrl = (p) => p && p.coverPath ? `${PUBLIC_SITE_URL}/${String(p.coverPath).replace(/^\/+/, '')}` : null;

const GUEST_PLATFORM_HTML = () => _section('More than a bookstore', `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${_F}font-size:13.5px;line-height:1.55;color:#475569;">
    <tr><td style="padding:6px 0;"><b style="color:#0f172a;">Articles &amp; insights</b> on mindset, money, faith, relationships and growth, written by creators and readers like you.</td></tr>
    <tr><td style="padding:6px 0;"><b style="color:#0f172a;">Creators to follow</b> and a community to discuss what you're reading.</td></tr>
    <tr><td style="padding:6px 0;"><b style="color:#0f172a;">Your own profile</b> to share your thoughts, post and grow.</td></tr>
  </table>`);

async function buildGuestReminder(g, step) {
  const first = String(g.name || 'there').trim().split(/\s+/)[0] || 'there';
  const owned = Array.isArray(g.productIds) ? g.productIds.filter(id => PRODUCTS[id]) : [];
  const ownedProducts = owned.map(id => PRODUCTS[id]);
  const signupUrl = `${PUBLIC_SITE_URL}/signup?email=${encodeURIComponent(g.email)}`;
  const downloadRows = () => ownedProducts.slice(0, 4).map((p, i) => _bookRow({ title: p.title, sub: 'PDF · eBook', cover: _coverUrl(p), btnLabel: 'Download', url: `${PUBLIC_SITE_URL}/dl/${mintDownloadToken(p.id)}` }, i)).join('');
  const bookNames = ownedProducts.map(p => p.title);
  const lastTitle = bookNames[bookNames.length - 1] || 'your book';
  const voucher = nairaFmt(NUDGE_VOUCHER_FALLBACK);

  const out = { step, headline: '', intro: '', blocks: '', cta_label: '', cta_link: '', subject: '' };

  if (step === 0) {
    out.subject = 'Your MindShift book is ready';
    out.headline = `Your book is ready, ${first}.`;
    out.intro = `Thanks for picking up ${_esc(lastTitle)}. Here are your download links again, so you never have to hunt for them. Create a free account with this same email and every book you buy lives in one organised library you can open anytime.`;
    out.blocks = _section('Your books', downloadRows()) + GUEST_PLATFORM_HTML();
    out.cta_label = 'Create your free account'; out.cta_link = signupUrl;
  } else if (step === 1) {
    out.subject = 'More to read, picked for you';
    out.headline = `More to read, ${first}`;
    out.intro = ownedProducts.length ? `Since you enjoyed ${_esc(lastTitle)}, these are the books we think you'll want next.` : 'A few books worth your time.';
    const recs = recommendBooksFor(owned, 3);
    out.blocks = recs.length ? _section('Recommended books', recs.map((p, i) => _bookRow({ title: p.title, sub: `${nairaFmt(p.priceNGN)}${p.genre ? ' · ' + p.genre : ''}`, cover: _coverUrl(p), btnLabel: 'View', url: `${PUBLIC_SITE_URL}/review?id=${encodeURIComponent(p.id)}` }, i)).join('')) : '';
    const articles = await getRecentPublishedArticles();
    const kw = ownedProducts.map(p => GUEST_GENRE_TO_ARTICLE_KEYWORD[p.genre]).filter(Boolean);
    const matched = articles.filter(a => kw.some(k => String(a.cat).toLowerCase().includes(k)));
    const picks = [...matched, ...articles.filter(a => !matched.includes(a))].slice(0, 2);
    if (picks.length) out.blocks += _section('Also on MindShift: worth a read', picks.map((a, i) => _bookRow({ title: a.title, sub: [a.readTime, a.cat].filter(Boolean).join(' · '), cover: null, btnLabel: 'Read', url: `${PUBLIC_SITE_URL}/article-read?id=${encodeURIComponent(a.id)}` }, i)).join(''));
    out.cta_label = 'Browse all books'; out.cta_link = `${PUBLIC_SITE_URL}/books`;
  } else if (step === 2) {
    out.subject = 'Your library on MindShift';
    out.headline = 'Keep every book in one place';
    out.intro = `Your account turns your purchases into a library you can organise and re-download anytime. Finish your profile and you unlock ${voucher} off your next book too.`;
    out.blocks = _section('Your books', downloadRows()) + GUEST_PLATFORM_HTML();
    out.cta_label = 'Create your free account'; out.cta_link = signupUrl;
  } else {
    out.subject = 'A last note about your account';
    out.headline = `One last thing, ${first}`;
    out.intro = 'Your books are safe and the download links above always work. Create your free account when you are ready and they will be waiting in your library. This is our last reminder.';
    out.blocks = _section('Your books', downloadRows());
    out.cta_label = 'Create your free account'; out.cta_link = signupUrl;
  }
  return out;
}

async function sendGuestReminderEmail(g, step) {
  if (!BREVO_API_KEY) return { ok: false, error: 'missing key' };
  try {
    const r = await buildGuestReminder(g, step);
    const unsub = guestUnsubLink(g.email);
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: g.email, name: g.name || undefined }],
        subject: r.subject,
        templateId: BREVO_GUEST_TEMPLATE_ID,
        tags: ['guest-reminder'],
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        params: { first_name: String(g.name || 'there').trim().split(/\s+/)[0] || 'there', preview_text: r.intro.replace(/&[a-z]+;/g, '').slice(0, 110), headline: r.headline, intro: r.intro, blocks_html: r.blocks, cta_label: r.cta_label, cta_link: r.cta_link, unsubscribe_link: unsub, step: step + 1 }
      })
    });
    if (!res.ok) { const txt = await res.text().catch(() => ''); return { ok: false, error: `Brevo ${res.status}: ${txt.slice(0, 160)}` }; }
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

let guestReminderRunning = false;
async function maybeRunGuestReminders() {
  if (!db || !BREVO_API_KEY || guestReminderRunning) return;
  guestReminderRunning = true;
  try {
    const hour = lagosNow().getUTCHours();
    if (hour < GUEST_REMINDER_HOURS.start || hour >= GUEST_REMINDER_HOURS.end) return;
    const snap = await db.collection('guests').where('nextReminderAt', '<=', admin.firestore.Timestamp.now()).limit(GUEST_REMINDER_MAX_PER_TICK).get();
    let sent = 0, failed = 0;
    for (const doc of snap.docs) {
      const g = doc.data();
      if (g.status !== 'guest' || g.unsubscribed || !g.email) { await doc.ref.update({ nextReminderAt: admin.firestore.FieldValue.delete() }).catch(() => null); continue; }
      const step = Number(g.reminderStep || 0);
      if (step >= GUEST_REMINDER_DAYS.length) { await doc.ref.update({ nextReminderAt: admin.firestore.FieldValue.delete() }).catch(() => null); continue; }
      const result = await sendGuestReminderEmail(g, step);
      if (result.ok) {
        sent++;
        const nextStep = step + 1;
        const upd = { reminderStep: nextStep, lastReminderAt: admin.firestore.Timestamp.now() };
        if (nextStep >= GUEST_REMINDER_DAYS.length) upd.nextReminderAt = admin.firestore.FieldValue.delete();
        else {
          const base = g.lastOrderAt && g.lastOrderAt.toMillis ? g.lastOrderAt.toMillis() : Date.now();
          // never bunch emails up after a long sleep: at least 2 days after this one
          upd.nextReminderAt = admin.firestore.Timestamp.fromMillis(Math.max(base + GUEST_REMINDER_DAYS[nextStep] * 86400000, Date.now() + 2 * 86400000));
        }
        await doc.ref.update(upd).catch(() => null);
      } else {
        failed++;
        console.error('[guest-reminder] send failed', doc.id, result.error);
        const fails = Number(g.reminderFailures || 0) + 1;
        await doc.ref.update(fails >= 3 ? { reminderFailures: fails, nextReminderAt: admin.firestore.FieldValue.delete() } : { reminderFailures: fails, nextReminderAt: admin.firestore.Timestamp.fromMillis(Date.now() + 6 * 3600000) }).catch(() => null);
      }
      await new Promise(r => setTimeout(r, 250));
    }
    if (sent || failed) console.log('[guest-reminder]', { sent, failed });
  } catch (err) {
    console.error('[guest-reminder] run failed', err);
  } finally { guestReminderRunning = false; }
}
if (db) {
  setTimeout(maybeRunGuestReminders, 60 * 1000);
  setInterval(maybeRunGuestReminders, 60 * 60 * 1000);
}

// One-click unsubscribe (also used by the List-Unsubscribe header).
async function handleGuestUnsubscribe(req, res) {
  try {
    const email = verifyUnsub((req.query && req.query.e) || (req.body && req.body.e), (req.query && req.query.t) || (req.body && req.body.t));
    if (!email) return res.status(400).json({ error: 'This unsubscribe link is not valid.' });
    if (db) await db.collection('guests').doc(email).set({ unsubscribed: true, unsubscribedAt: admin.firestore.Timestamp.now(), nextReminderAt: admin.firestore.FieldValue.delete() }, { merge: true });
    if (db) { const us = await db.collection('users').where('email', '==', email).get(); await Promise.all(us.docs.map(d => d.ref.set({ marketingOptOut: true }, { merge: true }))); }
    return res.json({ ok: true });
  } catch (err) {
    console.error('unsubscribe error', err);
    return res.status(500).json({ error: 'Could not unsubscribe. Please try again.' });
  }
}
app.post('/api/unsubscribe', handleGuestUnsubscribe);
app.post('/unsubscribe', handleGuestUnsubscribe);
app.get('/unsubscribe', (req, res) => { res.sendFile(path.join(__dirname, 'public', 'unsubscribe.html')); });

const BREVO_VERIFY_TEMPLATE_ID = Number(process.env.BREVO_VERIFY_TEMPLATE_ID || 11);
const VERIFY_TTL_MS = 10 * 60 * 1000;
const VERIFY_COOLDOWN_MS = 60 * 1000;
const VERIFY_MAX_SENDS_PER_HOUR = 5;
const VERIFY_MAX_ATTEMPTS = 5;

function maskEmailForDisplay(email) {
  const [user, domain] = String(email || '').split('@');
  if (!user || !domain) return email || '';
  const visible = user.slice(0, Math.min(2, user.length));
  return `${visible}${'*'.repeat(Math.max(1, user.length - visible.length))}@${domain}`;
}

async function sendVerifyEmail(email, name, code) {
  if (!BREVO_API_KEY || !email) return { ok: false, error: 'Email delivery is not configured.' };
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email, name: name || undefined }],
        templateId: BREVO_VERIFY_TEMPLATE_ID,
        params: { name: name || 'there', code }
      })
    });
    if (!r.ok) { console.error('Brevo verify email error', r.status, await r.text().catch(() => '')); return { ok: false, error: 'We could not send the code. Please try again.' }; }
    return { ok: true };
  } catch (e) { console.warn('Brevo verify email failed', e.message || e); return { ok: false, error: 'We could not send the code. Please try again.' }; }
}

app.post('/api/verify-email/send', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    if (!req.userEmail) return res.status(400).json({ error: 'No email is on file for this account.' });
    if (req.emailVerified) return res.json({ ok: true, alreadyVerified: true });

    const ref = db.collection('emailVerifications').doc(req.uid);
    const snap = await ref.get();
    const prev = snap.exists ? snap.data() : {};
    const nowMs = Date.now();

    const lastMs = prev.requestedAt && prev.requestedAt.toMillis ? prev.requestedAt.toMillis() : 0;
    const waitLeft = VERIFY_COOLDOWN_MS - (nowMs - lastMs);
    if (waitLeft > 0) return res.status(429).json({ error: `Please wait ${Math.ceil(waitLeft / 1000)}s before requesting another code.`, retryAfter: Math.ceil(waitLeft / 1000) });

    const windowStartMs = prev.windowStart && prev.windowStart.toMillis ? prev.windowStart.toMillis() : 0;
    const inWindow = nowMs - windowStartMs < 60 * 60 * 1000;
    const sendCount = inWindow ? (prev.sendCount || 0) : 0;
    if (sendCount >= VERIFY_MAX_SENDS_PER_HOUR) return res.status(429).json({ error: 'Too many codes requested. Please try again in a little while.' });

    const code = String(crypto.randomInt(100000, 999999));
    const hash = crypto.createHash('sha256').update(code).digest('hex');
    const sent = await sendVerifyEmail(req.userEmail, req.userName, code);
    if (!sent.ok) return res.status(502).json({ error: sent.error });

    await ref.set({
      hash,
      email: req.userEmail,
      expiresAt: admin.firestore.Timestamp.fromMillis(nowMs + VERIFY_TTL_MS),
      requestedAt: admin.firestore.Timestamp.fromMillis(nowMs),
      attempts: 0,
      sendCount: sendCount + 1,
      windowStart: inWindow ? prev.windowStart : admin.firestore.Timestamp.fromMillis(nowMs)
    });
    return res.json({ ok: true, sentTo: maskEmailForDisplay(req.userEmail), expiresInSeconds: VERIFY_TTL_MS / 1000, cooldownSeconds: VERIFY_COOLDOWN_MS / 1000 });
  } catch (err) {
    console.error('/api/verify-email/send error', err);
    return res.status(500).json({ error: 'Could not send a verification code. Please try again.' });
  }
});

app.post('/api/verify-email/confirm', requireUser, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const code = String((req.body && req.body.code) || '').trim();
    if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the 6-digit code from your email.' });
    if (req.emailVerified) return res.json({ ok: true, alreadyVerified: true });

    const ref = db.collection('emailVerifications').doc(req.uid);
    const snap = await ref.get();
    if (!snap.exists || !snap.data().hash) return res.status(400).json({ error: 'Request a verification code first.', code: 'no_code' });
    const v = snap.data();
    if (v.email !== req.userEmail) return res.status(400).json({ error: 'Request a new code for this email.', code: 'no_code' });
    const expiresMs = v.expiresAt && v.expiresAt.toMillis ? v.expiresAt.toMillis() : 0;
    if (Date.now() > expiresMs) return res.status(400).json({ error: 'That code has expired. Request a new one.', code: 'expired' });
    if ((v.attempts || 0) >= VERIFY_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.', code: 'locked' });

    const supplied = crypto.createHash('sha256').update(code).digest('hex');
    if (supplied !== v.hash) {
      await ref.update({ attempts: admin.firestore.FieldValue.increment(1) });
      const left = Math.max(0, VERIFY_MAX_ATTEMPTS - (v.attempts || 0) - 1);
      return res.status(400).json({ error: left > 0 ? `That code is incorrect. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many incorrect attempts. Request a new code.', code: left > 0 ? 'wrong' : 'locked', attemptsLeft: left });
    }

    await admin.auth().updateUser(req.uid, { emailVerified: true });
    await ref.delete().catch(() => null);
    const claimed = await claimGuestOrders(req.uid, req.userEmail).catch(e => { console.warn('claim after verify failed', e.message || e); return 0; });
    return res.json({ ok: true, claimedOrders: claimed });
  } catch (err) {
    console.error('/api/verify-email/confirm error', err);
    return res.status(500).json({ error: 'Could not verify that code. Please try again.' });
  }
});

app.get('/verify-email', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'verify-email.html'));
});

app.get('/welcome', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'welcome.html'));
});

// (The affiliate-subdomain rewrite/redirect middleware runs much earlier in
// the file — before the static file server — so it can catch "/" etc. before
// express.static serves the main site's index.html for it. See top of file.)

// (/affiliate, /affiliate/apply, /affiliate/dashboard, /affiliate/payout, /affiliate/readers are now
// served by the separate affiliate service; the middleware at the top 301s any old link there.)

app.get('/free-ebooks', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'free-ebooks.html'));
});

app.get('/support', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'support.html'));
});

app.get('/legal', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'legal.html'));
});

// ---------- Admin dashboard (branded login page + signed session cookie) ----------
// Both admin/login.html and admin/dashboard.html live OUTSIDE `public/`, so
// they're never reachable via the static file server — only through these
// auth-gated routes.
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many login attempts, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});

app.get('/admin/login', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).type('text/plain').send('Admin dashboard not configured. Set ADMIN_PASSWORD on the server.');
  if (hasValidAdminSession(req)) return res.redirect('/admin');
  res.sendFile(path.join(__dirname, 'admin', 'login.html'));
});

app.post('/admin/login', adminLoginLimiter, (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin dashboard not configured.' });
  const { username, password } = req.body || {};
  if (!checkAdminCredentials(username, password)) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }
  const token = mintAdminSession();
  res.setHeader('Set-Cookie', `ms_admin_d=${token}; Domain=${ADMIN_COOKIE_DOMAIN}; HttpOnly; Secure; SameSite=Lax; Max-Age=${ADMIN_SESSION_MAX_AGE}; Path=/`);
  return res.json({ ok: true });
});

app.get('/admin/logout', (req, res) => {
  // Clear both the new domain-wide cookie and any older host-only one.
  res.setHeader('Set-Cookie', [
    `ms_admin_d=; Domain=${ADMIN_COOKIE_DOMAIN}; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/`,
    'ms_admin=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/'
  ]);
  res.redirect('/admin/login');
});

app.get('/admin', requireAdminPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'admin', 'dashboard.html'));
});

// Every registered user with an email on file, unless they've opted out of
// marketing mail (marketingOptOut: true — not set by anything yet, but
// honored here in case it's ever added, same as affiliates' broadcastOptOut).
async function resolveCustomerRecipients() {
  const snap = await db.collection('users').get();
  const all = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
  return { recipients: all.filter(u => u.email && !u.marketingOptOut) };
}

// Same "press send, no composing" pattern as the affiliate promo kit above,
// but aimed at every registered customer (users collection) instead of
// affiliates. All copy — the discount, the advice, the CTA — lives in the
// Brevo template itself (template #7); only the recipient's name is
// personalized here, so this can be triggered again for a future discount
// just by editing the template in Brevo and pressing send, no code changes.
async function sendCustomerDiscountEmail(user) {
  if (!BREVO_API_KEY || !user.email) return { ok: false, error: 'Missing Brevo API key or recipient email.' };
  try {
    const emailRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': BREVO_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email: user.email, name: user.name || undefined }],
        templateId: BREVO_CUSTOMER_DISCOUNT_TEMPLATE_ID,
        params: {
          name: user.name || 'there',
          shopUrl: PUBLIC_SITE_URL
        }
      })
    });
    if (!emailRes.ok) {
      const txt = await emailRes.text().catch(() => null);
      return { ok: false, error: `Brevo ${emailRes.status}: ${(txt || '').slice(0, 160)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e.message || String(e)).slice(0, 160) };
  }
}

app.use('/api/admin', requireAdminApi);

// ── Creator outreach admin routes ───────────────────────────────────────────

// POST /api/admin/creators/import — pastes a CSV (Modash export, or an
// export of the original Creator CRM spreadsheet — either works, columns
// are matched by alias) and upserts every row. Doc id is derived from
// email (or handle if no email), so re-importing the same creator updates
// them in place instead of creating a duplicate.
app.post('/api/admin/creators/import', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const csv = String((req.body && req.body.csv) || '');
    if (!csv.trim()) return res.status(400).json({ error: 'No CSV data provided.' });
    const rows = parseCreatorCsv(csv);
    if (!rows.length) return res.status(400).json({ error: 'Could not read any rows from that CSV.' });

    const BATCH_LIMIT = 400; // Firestore batch write cap is 500
    let imported = 0, skipped = 0;
    for (let i = 0; i < rows.length; i += BATCH_LIMIT) {
      const chunk = rows.slice(i, i + BATCH_LIMIT);
      const batch = db.batch();
      chunk.forEach(row => {
        const handle = pickCreatorField(row, 'handle');
        if (!handle) { skipped++; return; }
        const email = pickCreatorField(row, 'email').toLowerCase();
        const followers = parseInt(pickCreatorField(row, 'followers'), 10) || 0;
        let engagementRate = parseFloat(pickCreatorField(row, 'engagementRate')) || 0;
        if (engagementRate > 1) engagementRate = engagementRate / 100; // tolerate "4.5" meaning 4.5%
        const daysSinceLastPostRaw = parseInt(pickCreatorField(row, 'daysSinceLastPost'), 10);
        const daysSinceLastPost = isNaN(daysSinceLastPostRaw) ? null : daysSinceLastPostRaw;
        const nicheFitRaw = pickCreatorField(row, 'nicheFit');
        const nicheFit = ['High', 'Medium', 'Low'].includes(nicheFitRaw) ? nicheFitRaw : 'Medium';
        const { score, tier } = computeCreatorScore({ followers, engagementRate, nicheFit, daysSinceLastPost });

        const docId = (email || handle).toLowerCase().replace(/[^a-z0-9._@-]/g, '_').slice(0, 200);
        const ref = db.collection('creators').doc(docId);
        batch.set(ref, {
          handle,
          platform: pickCreatorField(row, 'platform') || '',
          country: pickCreatorField(row, 'country') || '',
          followers, engagementRate, nicheFit, daysSinceLastPost, email,
          score, tier,
          status: 'Not Contacted', dateContacted: null, lastFollowUp: null, followUpCount: 0,
          replied: 'N', affiliateSignup: 'N', affiliateCode: '', salesGenerated: 0, notes: '',
          createdAt: admin.firestore.Timestamp.now()
        }, { merge: true });
        imported++;
      });
      await batch.commit();
    }
    return res.json({ ok: true, imported, skipped, total: rows.length });
  } catch (err) {
    console.error('/api/admin/creators/import error', err);
    return res.status(500).json({ error: 'Import failed.' });
  }
});

// POST /api/admin/creators/discover-youtube — searches YouTube by niche
// keyword and returns SCORED CANDIDATES ONLY, nothing is saved yet. The
// admin reviews/edits them on the Creators tab, then a separate call to
// /save-candidates actually writes the ones they keep.
// Marks discovery candidates as "seen" so a future search doesn't keep
// resurfacing the same people (stored in a plain `discoverySeen`
// collection, separate from the actual `creators` list — this tracks
// everyone shown, not just ones you Added). Pass includeSeen=true from the
// dashboard to deliberately look them up again anyway.
async function filterAndMarkSeen(candidates, includeSeen) {
  if (!db || !candidates.length) return candidates;
  const withKeys = candidates.filter(c => c.seenKey);

  let toReturn = candidates;
  if (!includeSeen && withKeys.length) {
    const seenChecks = await Promise.all(
      withKeys.map(c => db.collection('discoverySeen').doc(c.seenKey).get())
    );
    const seenKeys = new Set(withKeys.filter((c, i) => seenChecks[i].exists).map(c => c.seenKey));
    toReturn = candidates.filter(c => !c.seenKey || !seenKeys.has(c.seenKey));
  }

  // Mark everything actually being shown right now as seen, so it won't
  // resurface next time regardless of whether this call filtered anything.
  const batch = db.batch();
  toReturn.forEach(c => {
    if (c.seenKey) batch.set(db.collection('discoverySeen').doc(c.seenKey), { lastSeenAt: admin.firestore.Timestamp.now() }, { merge: true });
  });
  if (toReturn.some(c => c.seenKey)) await batch.commit();

  return toReturn;
}

app.post('/api/admin/creators/discover-youtube', async (req, res) => {
  try {
    const { niches, query, maxResults, regionCode, minFollowers, maxFollowers, minEngagementRate, emailOnly, includeSeen } = req.body || {};
    // Accepts either the new `niches` array (checkbox picks + optional
    // custom keyword) or the old single `query` string, so nothing breaks
    // if an older client is still calling this.
    const terms = Array.isArray(niches) && niches.length
      ? [...new Set(niches.map(n => String(n).trim()).filter(Boolean))]
      : (query && String(query).trim() ? [String(query).trim()] : []);
    if (!terms.length) return res.status(400).json({ error: 'Pick at least one niche, or enter a custom keyword.' });

    // Total requested results split evenly across however many niches were
    // picked, so ticking more boxes doesn't multiply YouTube quota use —
    // the total stays close to what was actually asked for.
    const totalRequested = Math.min(Math.max(Number(maxResults) || 15, 1), 50);
    const perTerm = Math.max(1, Math.ceil(totalRequested / terms.length));

    const seen = new Set();
    let candidates = [];
    for (const term of terms) {
      const results = await youtubeSearchChannels(term, perTerm, regionCode);
      for (const r of results) {
        if (r.seenKey && seen.has(r.seenKey)) continue; // same channel matched more than one niche — keep it once
        if (r.seenKey) seen.add(r.seenKey);
        candidates.push(r);
      }
    }

    let scored = candidates.map(c => ({ ...c, ...computeCreatorScore(c) }));

    const minF = Number(minFollowers);
    const maxF = Number(maxFollowers);
    const minEng = Number(minEngagementRate);
    const searchedCount = scored.length;
    if (!isNaN(minF) && minFollowers !== '') scored = scored.filter(c => c.followers >= minF);
    if (!isNaN(maxF) && maxFollowers !== '') scored = scored.filter(c => c.followers <= maxF);
    if (!isNaN(minEng) && minEngagementRate !== '') scored = scored.filter(c => (c.engagementRate * 100) >= minEng);
    if (emailOnly) scored = scored.filter(c => c.email); // only channels where an email was actually found in their description

    const beforeSeenFilter = scored.length;
    scored = await filterAndMarkSeen(scored, !!includeSeen);
    const skippedAsSeen = beforeSeenFilter - scored.length;

    scored.sort((a, b) => b.score - a.score);
    return res.json({ ok: true, candidates: scored, searchedCount, skippedAsSeen });
  } catch (err) {
    console.error('/api/admin/creators/discover-youtube error', err);
    return res.status(400).json({ error: err.message || 'YouTube discovery failed.' });
  }
});

// POST /api/admin/creators/enrich-instagram — takes a pasted list of
// Instagram handles (you still have to find these yourself — see the
// route's underlying function for why) and looks each one up via Business
// Discovery, returning scored candidates for review, same as YouTube above.
// POST /api/admin/creators/discover-x — searches X's real Recent Search
// API by keyword. Unlike Instagram/Facebook, this is a genuine search, not
// a lookup — but it costs real money per read (see X_BEARER_TOKEN comment),
// only covers the last 7 days, and defaults to a small batch size to keep
// spend predictable.
app.post('/api/admin/creators/discover-x', async (req, res) => {
  try {
    const { niches, query, maxResults, minFollowers, maxFollowers, minEngagementRate, emailOnly, includeSeen } = req.body || {};
    const terms = Array.isArray(niches) && niches.length
      ? [...new Set(niches.map(n => String(n).trim()).filter(Boolean))]
      : (query && String(query).trim() ? [String(query).trim()] : []);
    if (!terms.length) return res.status(400).json({ error: 'Pick at least one niche, or enter a custom keyword.' });

    // Same split-across-niches approach as YouTube — matters even more
    // here since every result costs real money either way.
    const totalRequested = Math.min(Math.max(Number(maxResults) || 10, 1), 100);
    const perTerm = Math.max(1, Math.ceil(totalRequested / terms.length));

    const seen = new Set();
    let candidates = [];
    for (const term of terms) {
      const results = await xSearchAuthors(term, perTerm);
      for (const r of results) {
        if (r.seenKey && seen.has(r.seenKey)) continue;
        if (r.seenKey) seen.add(r.seenKey);
        candidates.push(r);
      }
    }

    let scored = candidates.map(c => ({ ...c, ...computeCreatorScore(c) }));

    const minF = Number(minFollowers);
    const maxF = Number(maxFollowers);
    const minEng = Number(minEngagementRate);
    const searchedCount = scored.length;
    if (!isNaN(minF) && minFollowers !== '') scored = scored.filter(c => c.followers >= minF);
    if (!isNaN(maxF) && maxFollowers !== '') scored = scored.filter(c => c.followers <= maxF);
    if (!isNaN(minEng) && minEngagementRate !== '') scored = scored.filter(c => (c.engagementRate * 100) >= minEng);
    if (emailOnly) scored = scored.filter(c => c.email);

    const beforeSeenFilter = scored.length;
    scored = await filterAndMarkSeen(scored, !!includeSeen);
    const skippedAsSeen = beforeSeenFilter - scored.length;

    scored.sort((a, b) => b.score - a.score);
    return res.json({ ok: true, candidates: scored, searchedCount, skippedAsSeen });
  } catch (err) {
    console.error('/api/admin/creators/discover-x error', err);
    return res.status(400).json({ error: err.message || 'X discovery failed.' });
  }
});

app.post('/api/admin/creators/enrich-instagram', async (req, res) => {
  try {
    const { handles, includeSeen } = req.body || {};
    const list = String(handles || '').split(/[\n,]/).map(h => h.trim()).filter(Boolean).slice(0, 25); // cap per request — stay within Graph API rate limits
    if (!list.length) return res.status(400).json({ error: 'Paste at least one Instagram handle.' });
    let candidates = [];
    const errors = [];
    for (const h of list) {
      try {
        const c = await instagramBusinessDiscovery(h);
        candidates.push({ ...c, ...computeCreatorScore(c) });
      } catch (e) {
        errors.push({ handle: h, error: e.message });
      }
    }
    const beforeSeenFilter = candidates.length;
    candidates = await filterAndMarkSeen(candidates, !!includeSeen);
    const skippedAsSeen = beforeSeenFilter - candidates.length;

    candidates.sort((a, b) => b.score - a.score);
    return res.json({ ok: true, candidates, errors, skippedAsSeen });
  } catch (err) {
    console.error('/api/admin/creators/enrich-instagram error', err);
    return res.status(400).json({ error: err.message || 'Instagram enrichment failed.' });
  }
});

// POST /api/admin/creators/save-candidates — writes admin-approved
// candidates (from either discovery flow above, or anywhere else the same
// shape comes from) into the `creators` collection via the same upsert CSV
// import uses, so every source lands in one pipeline.
app.post('/api/admin/creators/save-candidates', async (req, res) => {
  try {
    const { candidates } = req.body || {};
    if (!Array.isArray(candidates) || !candidates.length) return res.status(400).json({ error: 'No candidates provided.' });
    const result = await upsertCreatorCandidates(candidates);
    return res.json({ ok: true, ...result });
  } catch (err) {
    console.error('/api/admin/creators/save-candidates error', err);
    return res.status(500).json({ error: err.message || 'Save failed.' });
  }
});

// Shared by both the daily/manual "send to everyone due" cycle and the new
// "send to just these" flow below — figures out what stage a single
// creator is due for from their current status, sends it, and updates
// their record the same way either path would.
async function sendOutreachForCreator(doc) {
  const creator = doc.data();
  if (!creator.email) return { ok: false, error: 'No email on file' };
  if (creator.replied === 'Y') return { ok: false, error: 'Already replied — skipped' };

  const now = admin.firestore.Timestamp.now();
  const followUpCount = Number(creator.followUpCount) || 0;
  let stage, updates;

  if (!creator.status || creator.status === 'Not Contacted') {
    stage = 'initial';
    updates = { status: 'Contacted', dateContacted: now };
  } else if (followUpCount >= CREATOR_MAX_FOLLOWUPS) {
    await doc.ref.update({ status: 'Declined' });
    return { ok: false, error: 'Already at max follow-ups — marked Declined' };
  } else {
    stage = followUpCount === 0 ? 'followup1' : 'followup2';
    updates = { status: followUpCount === 0 ? 'Follow-up 1' : 'Follow-up 2', lastFollowUp: now, followUpCount: followUpCount + 1 };
  }

  const result = await sendCreatorOutreachEmail(creator, stage);
  if (result.ok) {
    await doc.ref.update(updates);
    return { ok: true, stage };
  }
  await doc.ref.update({ notes: `Send failed: ${result.error}` });
  return { ok: false, error: result.error };
}

// POST /api/admin/creators/send-selected — targeted send to specific
// creators picked in the dashboard table, instead of waiting for the
// automatic tier/day-gap rules. Still figures out the right stage
// (initial vs. follow-up) per creator from their current status.
app.post('/api/admin/creators/send-selected', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No creators selected.' });
    let sent = 0, skipped = 0;
    for (const id of ids.slice(0, CREATOR_DAILY_SEND_CAP)) { // same cap as the automatic cycle, as a sanity ceiling
      const ref = db.collection('creators').doc(id);
      const doc = await ref.get();
      if (!doc.exists) { skipped++; continue; }
      const result = await sendOutreachForCreator(doc);
      if (result.ok) sent++; else skipped++;
      await new Promise(r => setTimeout(r, 300));
    }
    await logCreatorOutreachRun({ source: 'manual-selected', sent, skipped, total: ids.length });
    return res.json({ ok: true, sent, skipped, total: ids.length });
  } catch (err) {
    console.error('/api/admin/creators/send-selected error', err);
    return res.status(500).json({ error: 'Send failed.' });
  }
});

// DELETE /api/admin/creators/:id — removes one creator from the list entirely.
app.delete('/api/admin/creators/:id', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    await db.collection('creators').doc(req.params.id).delete();
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/admin/creators/:id delete error', err);
    return res.status(500).json({ error: 'Delete failed.' });
  }
});

// GET /api/admin/creators — full list for the dashboard table, highest score first.
app.get('/api/admin/creators', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const snap = await db.collection('creators').orderBy('score', 'desc').get();
    const creators = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return res.json({ ok: true, creators });
  } catch (err) {
    console.error('/api/admin/creators error', err);
    return res.status(500).json({ error: 'Could not load creators.' });
  }
});

// GET /api/admin/creators/summary — counts for the Creators tab's stat cards.
app.get('/api/admin/creators/summary', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const snap = await db.collection('creators').get();
    const all = snap.docs.map(d => d.data());
    const summary = {
      total: all.length,
      // Score bands instead of the old tier labels — matches the same
      // 65 / 40 cutoffs the dashboard uses to color-code scores elsewhere.
      strongFit: all.filter(c => (c.score || 0) >= 65).length,
      middling: all.filter(c => (c.score || 0) >= 40 && (c.score || 0) < 65).length,
      weakFit: all.filter(c => (c.score || 0) < 40).length,
      contacted: all.filter(c => c.status && c.status !== 'Not Contacted').length,
      replied: all.filter(c => c.replied === 'Y').length,
      signedUp: all.filter(c => c.affiliateSignup === 'Y').length,
      totalSales: all.reduce((sum, c) => sum + (Number(c.salesGenerated) || 0), 0)
    };
    return res.json({ ok: true, summary });
  } catch (err) {
    console.error('/api/admin/creators/summary error', err);
    return res.status(500).json({ error: 'Could not load summary.' });
  }
});

// POST /api/admin/creators/:id/update — the handful of fields the admin
// edits by hand: Replied, Affiliate Signup, Affiliate Code, Sales, Notes,
// and Niche Fit (which recalculates score/tier when changed).
app.post('/api/admin/creators/:id/update', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const ref = db.collection('creators').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Creator not found.' });
    const current = doc.data();

    const allowedFields = ['replied', 'affiliateSignup', 'affiliateCode', 'salesGenerated', 'notes', 'nicheFit', 'status'];
    const updates = {};
    allowedFields.forEach(field => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });
    if (updates.salesGenerated !== undefined) updates.salesGenerated = Number(updates.salesGenerated) || 0;

    if (updates.nicheFit !== undefined) {
      const { score, tier } = computeCreatorScore({ ...current, ...updates });
      updates.score = score;
      updates.tier = tier;
    }

    await ref.update(updates);
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/admin/creators/:id/update error', err);
    return res.status(500).json({ error: 'Update failed.' });
  }
});

// POST /api/admin/creators/send-outreach — manual trigger for the same
// cycle the daily cron runs, so the admin doesn't have to wait until
// tomorrow morning to see the first batch go out.
app.post('/api/admin/creators/send-outreach', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const result = await runDailyCreatorOutreachCycle();
    await logCreatorOutreachRun({ source: 'manual-full-cycle', ...result });
    return res.json({ ok: true, ...result });
  } catch (err) {
    console.error('/api/admin/creators/send-outreach error', err);
    return res.status(500).json({ error: 'Send failed.' });
  }
});

// GET /api/admin/creators/logs — powers the terminal-style activity log
// screen. Returns the most recent runs, newest first, whether they were
// the automatic daily cycle or a manual send from the dashboard.
app.get('/api/admin/creators/logs', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const snap = await db.collection('creatorOutreachLogs').orderBy('at', 'desc').limit(limit).get();
    const logs = snap.docs.map(d => {
      const data = d.data();
      return { ...data, at: data.at ? data.at.toDate().toISOString() : null };
    });
    return res.json({ ok: true, logs });
  } catch (err) {
    console.error('/api/admin/creators/logs error', err);
    return res.status(500).json({ error: 'Could not load logs.' });
  }
});

// GET /api/admin/summary?days=30 — pageviews, downloads, and purchases,
// each broken down per book, for the last N days.
// (AFFILIATE_ECOSYSTEM_PATHS is declared near the top, alongside AFFILIATE_HOST.)

// Mirrors the ARCHETYPES map in public/whoami.html, kept minimal (just the
// display label) since that's all the admin dashboard needs to show.
const WHOAMI_ARCHETYPE_LABELS = {
  sprinter: 'The Sprinter', underpaid: 'The Underpaid Expert', outgrower: 'The Outgrower',
  hustler: 'The Quiet Hustler', overthinker: 'The Overthinker', peoplepleaser: 'The People-Pleaser',
  perfectionist: 'The Perfectionist', comfortseeker: 'The Comfort Seeker'
};

// Simple in-memory cache for expensive admin read endpoints. These scan
// growing collections (raw analytics events, full affiliate list) on every
// call with no natural cap, which is what blew through the Firestore
// free-tier 50k reads/day quota (the whole /events collection was being
// re-scanned from scratch on every dashboard load/days-filter change).
// Caching here doesn't change what the query does, it just stops repeat
// admin page loads within the TTL window from re-paying for it. On a
// Firestore error (including a future quota exhaustion), serve the last
// good cached value if there is one instead of a blank/broken dashboard.
// _adminReadCache (the Map itself) now comes from ./server/shared.js, so
// ./server/affiliate.js can invalidate keys too — same object, one source.
// Summary is the expensive one (full events + my_order scan) — cached for
// 5h so normal dashboard reloads all day cost nothing. Force Refresh
// bypasses this on purpose when someone genuinely needs current numbers.
const SUMMARY_CACHE_TTL_MS = 5 * 60 * 60 * 1000;
async function cachedAdminRead(key, ttlMs, fetcher) {
  const hit = _adminReadCache.get(key);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.data;
  try {
    const data = await fetcher();
    _adminReadCache.set(key, { data, expiresAt: now + ttlMs });
    return data;
  } catch (err) {
    if (hit) {
      console.error(`cachedAdminRead(${key}) failed, serving stale cache:`, err.message || err);
      return hit.data;
    }
    throw err;
  }
}

// ---- Firestore free-tier quota watch (Cloud Monitoring, NOT Firestore) ----
// Pulling this number from Firestore itself would burn Firestore reads to
// find out how many Firestore reads you've burned — circular. Cloud
// Monitoring is a separate GCP service that watches Firestore from the
// outside, so checking it costs zero Firestore reads.
// Needs a service account JSON (Monitoring Viewer role) in the
// GCP_MONITORING_KEY_JSON env var — see setup notes.
let _monitoringClient = null;
let _monitoringProjectId = null;
function getMonitoringClient() {
  if (_monitoringClient) return _monitoringClient;
  const raw = process.env.GCP_MONITORING_KEY_JSON;
  if (!raw) return null;
  const credentials = JSON.parse(raw);
  _monitoringProjectId = credentials.project_id;
  _monitoringClient = new MetricServiceClient({ credentials, projectId: credentials.project_id });
  return _monitoringClient;
}

// Firestore's free-tier quota resets at midnight PACIFIC time, not local
// time — so "today" for quota purposes means since midnight in
// America/Los_Angeles, wherever the server itself is actually running.
function pacificMidnightUTC(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false,
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const elapsedMs = (Number(parts.hour) % 24) * 3600000 + Number(parts.minute) * 60000 + Number(parts.second) * 1000;
  return new Date(now.getTime() - elapsedMs);
}

async function fetchTodayFirestoreReads() {
  const client = getMonitoringClient();
  if (!client) throw new Error('Monitoring not configured — set GCP_MONITORING_KEY_JSON');
  const now = new Date();
  const start = pacificMidnightUTC(now);
  const alignmentSeconds = Math.max(60, Math.floor((now.getTime() - start.getTime()) / 1000));

  const [timeSeries] = await client.listTimeSeries({
    name: client.projectPath(_monitoringProjectId),
    filter: 'metric.type="firestore.googleapis.com/document/read_count" AND resource.type="firestore_instance"',
    interval: {
      startTime: { seconds: Math.floor(start.getTime() / 1000) },
      endTime: { seconds: Math.floor(now.getTime() / 1000) }
    },
    aggregation: {
      alignmentPeriod: { seconds: alignmentSeconds },
      perSeriesAligner: 'ALIGN_SUM',
      crossSeriesReducer: 'REDUCE_SUM'
    }
  });

  let total = 0;
  for (const series of timeSeries) {
    for (const point of series.points || []) {
      total += Number(point.value.int64Value || point.value.doubleValue || 0);
    }
  }
  return total;
}

// GET /api/admin/quota-status — today's Firestore read count vs the 50k/day
// free-tier limit, for the dashboard warning widget. Cached 5 min: this
// hits Cloud Monitoring, not Firestore, but no reason to hammer it on every
// dashboard render either.
app.get('/api/admin/quota-status', async (req, res) => {
  try {
    const reads = await cachedAdminRead('quota:reads', 5 * 60 * 1000, fetchTodayFirestoreReads);
    const limit = 50000;
    return res.json({ reads, limit, percent: Math.round((reads / limit) * 1000) / 10 });
  } catch (err) {
    console.error('/api/admin/quota-status error', err.message || err);
    return res.status(500).json({ error: 'Could not load quota status', detail: err.message });
  }
});

// GET /api/admin/push-users — who has switched on push notifications.
// Total devices comes from a count() query (about 1 read per 1,000 devices); the
// people list reads only the 100 newest device records plus those people's names.
// Cached for 30 minutes so opening the tab again can't eat the Firestore read
// quota. ?fresh=1 skips the cache, but no more than once every 5 minutes.
const PUSH_USERS_TTL_MS = 30 * 60 * 1000;
app.get('/api/admin/push-users', async (req, res) => {
  try {
    if (req.query.fresh === '1') {
      const hit = _adminReadCache.get('push-users');
      if (!hit || Date.now() - (hit.expiresAt - PUSH_USERS_TTL_MS) > 5 * 60 * 1000) _adminReadCache.delete('push-users');
    }
    const data = await cachedAdminRead('push-users', PUSH_USERS_TTL_MS, async () => {
      const col = db.collection('pushTokenOwner');
      const [cnt, snap] = await Promise.all([
        col.count().get(),
        col.orderBy('at', 'desc').limit(100).get()
      ]);
      const byUid = new Map();
      snap.docs.forEach(d => {
        const x = d.data() || {};
        if (!x.uid) return;
        const e = byUid.get(x.uid) || { uid: x.uid, devices: 0, enabledAt: 0 };
        e.devices += 1;
        e.enabledAt = Math.max(e.enabledAt, Number(x.at) || 0);
        byUid.set(x.uid, e);
      });
      const uids = [...byUid.keys()];
      const docs = uids.length
        ? await db.getAll(...uids.map(u => db.collection('users').doc(u)), { fieldMask: ['name', 'email'] })
        : [];
      const info = new Map(docs.map(d => [d.id, d.exists ? d.data() : {}]));
      const rows = uids.map(uid => ({
        uid,
        name: (info.get(uid) || {}).name || '',
        email: (info.get(uid) || {}).email || '',
        devices: byUid.get(uid).devices,
        enabledAt: byUid.get(uid).enabledAt
      })).sort((a, b) => b.enabledAt - a.enabledAt);
      return { totalDevices: cnt.data().count, rows };
    });
    return res.json(data);
  } catch (err) {
    console.error('/api/admin/push-users error', err.message || err);
    return res.status(500).json({ error: 'Could not load push data' });
  }
});

// GET /api/admin/users — every user and their details, 50 at a time.
//   ?cursor=<uid>  next page (users are ordered by document id, which always exists)
//   ?q=<text>      search by email, @username or name (prefix match, first 25 of each)
// Joined / last sign-in / verified / sign-in method come from Firebase Auth, which
// doesn't use Firestore reads. Each page reads about 50 user docs plus a small push
// lookup, and is cached for 10 minutes so paging back and forth stays cheap.
const ADMIN_USERS_FIELDS = ['name', 'email', 'username', 'photo', 'cover', 'bio', 'categories', 'tz', 'ebookVoucher', 'creatorBadge'];
app.get('/api/admin/users', async (req, res) => {
  try {
    const cursor = String(req.query.cursor || '');
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (cursor && !/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) return res.status(400).json({ error: 'Bad cursor.' });
    const PAGE = 50;

    const total = await cachedAdminRead('users:count', 30 * 60 * 1000, async () => {
      const c = await db.collection('users').count().get();
      return c.data().count;
    });

    const page = await cachedAdminRead(`users:page:${cursor}:${q.toLowerCase()}`, 10 * 60 * 1000, async () => {
      let docs = [];
      let nextCursor = null;
      if (q.length >= 2) {
        const lower = q.toLowerCase();
        const tries = [['email', lower], ['username', lower.replace(/^@/, '')], ['name', q]];
        const snaps = await Promise.all(tries.map(([f, v]) =>
          db.collection('users').where(f, '>=', v).where(f, '<=', v + '\uf8ff').select(...ADMIN_USERS_FIELDS).limit(25).get().catch(() => null)));
        const seen = new Set();
        snaps.forEach(s => s && s.docs.forEach(d => { if (!seen.has(d.id)) { seen.add(d.id); docs.push(d); } }));
      } else {
        let query = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).select(...ADMIN_USERS_FIELDS).limit(PAGE);
        if (cursor) query = query.startAfter(cursor);
        const snap = await query.get();
        docs = snap.docs;
        if (docs.length === PAGE) nextCursor = docs[docs.length - 1].id;
      }
      const uids = docs.map(d => d.id);

      // Firebase Auth details (no Firestore reads)
      const authBy = new Map();
      for (let i = 0; i < uids.length; i += 100) {
        try {
          const r = await admin.auth().getUsers(uids.slice(i, i + 100).map(uid => ({ uid })));
          r.users.forEach(u => authBy.set(u.uid, u));
        } catch (e) { console.warn('/api/admin/users auth lookup failed', e.message || e); }
      }
      // How many devices each person has push on for
      const pushBy = new Map();
      for (let i = 0; i < uids.length; i += 30) {
        try {
          const s = await db.collection('pushTokenOwner').where('uid', 'in', uids.slice(i, i + 30)).get();
          s.docs.forEach(d => { const u = (d.data() || {}).uid; if (u) pushBy.set(u, (pushBy.get(u) || 0) + 1); });
        } catch (e) { console.warn('/api/admin/users push lookup failed', e.message || e); }
      }

      const clip = (v, n) => String(v || '').slice(0, n);
      const rows = docs.map(d => {
        const u = d.data() || {};
        const a = authBy.get(d.id);
        const v = u.ebookVoucher || null;
        return {
          uid: d.id,
          name: clip(u.name, 80),
          username: clip(u.username, 40),
          email: clip(u.email || (a && a.email), 120),
          photo: clip(u.photo, 400),
          bio: clip(u.bio, 240),
          categories: Array.isArray(u.categories) ? u.categories.slice(0, 12).map(c => clip(c, 30)) : [],
          tz: clip(u.tz, 40),
          profileComplete: !!(u.photo && u.cover && u.bio && String(u.bio).trim() && Array.isArray(u.categories) && u.categories.length),
          voucher: v ? { claimed: !!v.claimed, used: !!v.used, amount: v.amount == null ? null : v.amount } : null,
          badge: u.creatorBadge && u.creatorBadge.status ? String(u.creatorBadge.status) : null,
          pushDevices: pushBy.get(d.id) || 0,
          joined: a && a.metadata ? a.metadata.creationTime || null : null,
          lastSignIn: a && a.metadata ? a.metadata.lastSignInTime || null : null,
          emailVerified: a ? !!a.emailVerified : null,
          providers: a ? (a.providerData || []).map(p => p.providerId) : [],
          disabled: a ? !!a.disabled : false
        };
      });
      return { rows, nextCursor };
    });
    return res.json({ total, rows: page.rows, nextCursor: page.nextCursor });
  } catch (err) {
    console.error('/api/admin/users error', err.message || err);
    return res.status(500).json({ error: 'Could not load users' });
  }
});

app.get('/api/admin/summary', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const cacheKey = `summary:${days}`;

    // ?force=1 — the dashboard's "Force Refresh" button. Bypasses the 5h
    // cache on purpose. Guarded server-side (not just by the client's own
    // 30s button cooldown) so a bypassed/duplicated client can't force a
    // real Firestore scan more than once every 30s for the same range —
    // multiple tabs or a direct API call included.
    if (req.query.force === '1') {
      const hit = _adminReadCache.get(cacheKey);
      const lastFetchedAt = hit ? hit.expiresAt - SUMMARY_CACHE_TTL_MS : 0;
      if (Date.now() - lastFetchedAt > 30 * 1000) {
        _adminReadCache.delete(cacheKey);
      }
    }

    const payload = await cachedAdminRead(cacheKey, SUMMARY_CACHE_TTL_MS, () => buildAdminSummary(days));
    // So the dashboard's countdown reflects the REAL age of the data (not
    // just "when did I get a response") — matters when a force-refresh
    // click gets silently declined by the 30s guard above and the client
    // is actually still looking at slightly-older cached numbers.
    const cacheEntry = _adminReadCache.get(cacheKey);
    const cachedAt = cacheEntry ? cacheEntry.expiresAt - SUMMARY_CACHE_TTL_MS : Date.now();
    return res.json({ ...payload, _meta: { cachedAt, ttlMs: SUMMARY_CACHE_TTL_MS } });
  } catch (err) {
    console.error('/api/admin/summary error', err);
    return res.status(500).json({ error: 'Could not load stats' });
  }
});

async function buildAdminSummary(days) {
    const since = admin.firestore.Timestamp.fromDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

    const eventsSnap = await db.collection('events').where('createdAt', '>=', since).get();

    const pageviewsByPath = {};
    const reviewViewsByProduct = {};
    const previewViewsByProduct = {};
    const downloadsByProduct = {};
    let totalPageviews = 0;
    let totalDownloads = 0;
    let affiliateEcosystemViews = 0;

    // "Who Am I" quiz funnel — page views come from pageviewsByPath['/whoami']
    // below (it's a normal 'page' event), these three are the steps after
    // that: got a result, downloaded the card, shared it. Archetype counts
    // are tallied off whoami_result only, since that's the one event that
    // fires exactly once per completed quiz.
    let whoamiResults = 0, whoamiDownloads = 0, whoamiShares = 0;
    const whoamiByArchetype = {};

    eventsSnap.forEach(doc => {
      const d = doc.data();
      if (d.type === 'download') {
        totalDownloads++;
        if (d.productId) downloadsByProduct[d.productId] = (downloadsByProduct[d.productId] || 0) + 1;
        return;
      }
      if (d.type === 'whoami_result') {
        whoamiResults++;
        if (d.archetype) whoamiByArchetype[d.archetype] = (whoamiByArchetype[d.archetype] || 0) + 1;
        return;
      }
      if (d.type === 'whoami_download') { whoamiDownloads++; return; }
      if (d.type === 'whoami_share') { whoamiShares++; return; }
      totalPageviews++;
      const p = d.path || 'unknown';
      pageviewsByPath[p] = (pageviewsByPath[p] || 0) + 1;
      if (AFFILIATE_ECOSYSTEM_PATHS.has(p)) affiliateEcosystemViews++;
      if (d.type === 'review' && d.productId) {
        reviewViewsByProduct[d.productId] = (reviewViewsByProduct[d.productId] || 0) + 1;
      }
      if (d.type === 'preview' && d.productId) {
        previewViewsByProduct[d.productId] = (previewViewsByProduct[d.productId] || 0) + 1;
      }
    });

    const ordersSnap = await db.collection('my_order').where('paidAt', '>=', since).get();
    const purchasesByProduct = {};
    let totalOrders = 0;
    let totalRevenueNgn = 0;
    ordersSnap.forEach(doc => {
      const d = doc.data();
      totalOrders++;
      totalRevenueNgn += Number(d.ngn_amount || 0);
      (d.items || []).forEach(it => {
        if (!it.productId) return;
        purchasesByProduct[it.productId] = (purchasesByProduct[it.productId] || 0) + 1;
      });
    });

    // Affiliates who joined within this same date range, plus the running
    // lifetime total — the stat card shows lifetime (it's a "how many have
    // signed up ever" number), but rangeDays is included in case that's
    // ever useful on the frontend too.
    const affiliatesCountSnap = await db.collection('affiliates').count().get();
    const totalAffiliates = affiliatesCountSnap.data().count;
    const newAffiliatesSnap = await db.collection('affiliates').where('createdAt', '>=', since).count().get();
    const newAffiliates = newAffiliatesSnap.data().count;

    // Every account ever created (users collection) — the platform's total
    // registered-user count, separate from the affiliate program.
    const usersCountSnap = await db.collection('users').count().get();
    const totalUsers = usersCountSnap.data().count;

    const withTitles = map => Object.entries(map)
      .map(([id, count]) => ({ productId: id, title: (PRODUCTS[id] && PRODUCTS[id].title) || id, count }))
      .sort((a, b) => b.count - a.count);

    return {
      rangeDays: days,
      totals: {
        pageviews: totalPageviews, downloads: totalDownloads, orders: totalOrders, revenueNgn: totalRevenueNgn,
        affiliateEcosystemViews, totalAffiliates, newAffiliates, totalUsers
      },
      topPages: Object.entries(pageviewsByPath).map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count).slice(0, 20),
      reviewViews: withTitles(reviewViewsByProduct),
      previewViews: withTitles(previewViewsByProduct),
      downloads: withTitles(downloadsByProduct),
      purchases: withTitles(purchasesByProduct),
      whoami: {
        views: pageviewsByPath['/whoami'] || 0,
        results: whoamiResults,
        downloads: whoamiDownloads,
        shares: whoamiShares,
        byArchetype: Object.entries(whoamiByArchetype)
          .map(([key, count]) => ({ title: WHOAMI_ARCHETYPE_LABELS[key] || key, count }))
          .sort((a, b) => b.count - a.count)
      }
    };
}

// GET /api/admin/founding-creators — every user who has ever qualified for
// the Founding Creator badge, i.e. finished the complete-profile checklist
// (photo + cover + bio + categories, 10 follows, 1 post/article, 10 likes)
// and so had the ₦2,000 ebook voucher + badge auto-granted by
// claim-profile-voucher. Two cheap indexed queries instead of scanning
// every user and recomputing the checklist live — foundingCreator.status
// and ebookVoucher.claimed are already the persisted result of that check.
// Almost every row will satisfy both queries (the badge is only ever
// granted alongside the voucher), but a user is still included if they
// only match one — e.g. a pre-badge voucher claim the migration hasn't
// reached yet.
app.get('/api/admin/founding-creators', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const rows = await cachedAdminRead('founding-creators:all', 3 * 60 * 1000, async () => {
      const [voucherSnap, fcSnap] = await Promise.all([
        db.collection('users').where('ebookVoucher.claimed', '==', true).get(),
        db.collection('users').where('creatorBadge.status', 'in', ['active', 'faded', 'lost']).get()
      ]);
      const byUid = new Map();
      voucherSnap.docs.forEach(d => byUid.set(d.id, d));
      fcSnap.docs.forEach(d => byUid.set(d.id, d));

      const toIso = ts => ts ? (ts.toDate ? ts.toDate().toISOString() : ts) : null;
      return Array.from(byUid.values()).map(d => {
        const u = d.data();
        const fc = u.creatorBadge || null;
        const voucher = u.ebookVoucher || null;
        // 'active' covers both a real tracked week (goal currently met) and
        // the one-time launch grace period (pendingStart) where there's
        // nothing to measure yet — split those two apart for the admin
        // view since "on track, not measured yet" isn't the same claim as
        // "met this week's target".
        const goalStatus = !fc ? 'not_tracked'
          : fc.status === 'active' ? (fc.pendingStart ? 'pending' : 'met')
          : fc.status; // 'faded' | 'lost'
        return {
          uid: d.id,
          name: u.name || 'Unnamed',
          email: u.email || '',
          username: u.username || '',
          photo: u.photo || '',
          profileQualified: !!(voucher && voucher.claimed), // completed the checklist that unlocks the badge + voucher
          voucherClaimed: !!(voucher && voucher.claimed),
          voucherUsed: !!(voucher && voucher.used),
          voucherAmount: voucher ? voucher.amount : null,
          goalStatus,
          badgeEarnedAt: toIso(fc && fc.earnedAt),
          voucherClaimedAt: toIso(voucher && voucher.claimedAt)
        };
      }).sort((a, b) => new Date(b.voucherClaimedAt || b.badgeEarnedAt || 0) - new Date(a.voucherClaimedAt || a.badgeEarnedAt || 0));
    });

    const summary = {
      total: rows.length,
      profileQualified: rows.filter(r => r.profileQualified).length,
      goalMet: rows.filter(r => r.goalStatus === 'met').length,
      goalNotMet: rows.filter(r => r.goalStatus === 'faded' || r.goalStatus === 'lost').length,
      voucherClaimed: rows.filter(r => r.voucherClaimed).length,
      voucherUsed: rows.filter(r => r.voucherUsed).length,
      voucherUnused: rows.filter(r => r.voucherClaimed && !r.voucherUsed).length
    };
    return res.json({ rows, summary });
  } catch (err) {
    console.error('/api/admin/founding-creators error', err);
    return res.status(500).json({ error: 'Could not load Creator data' });
  }
});

// ── Content moderation (articles + posts) ───────────────────────────────────
// GET    /api/admin/content?type=articles|posts|all
// DELETE /api/admin/content/:type/:id   (type is 'articles' or 'posts')
//
// Articles and posts now publish straight from the client the moment the
// author hits Publish/Post (see firestore.rules -- the author's own uid has
// to match authorUid, same trust boundary as everything else client-owned).
// There's no pending/review queue anymore, so this replaces the old
// submissions-based approve/reject flow: it's a live list of everything
// that's already public, with a single Delete action for taking down
// something that shouldn't be up (the old submissions collection is no
// longer written to by anything and is left alone in firestore.rules).
// Maps one articles/posts Firestore doc into the flat shape both
// /api/admin/content and /api/admin/content/mindshift-insights return —
// pulled into one place so the two stay in sync instead of drifting apart.
function mapContentDoc(d, kind) {
  const s = d.data();
  return {
    id: d.id,
    type: kind === 'articles' ? 'article' : 'post',
    authorUid: s.authorUid || null,
    authorName: s.authorName || '',
    authorPhoto: s.authorPhoto || '',
    authorUsername: s.authorUsername || '',
    title: s.title || '',
    brief: s.brief || '',
    body: s.body || '',
    text: s.text || '',
    images: Array.isArray(s.images) ? s.images : [],
    videoUrl: s.videoUrl || '',
    thumbnailUrl: s.thumbnailUrl || '',
    duration: s.duration || 0,
    cloudinaryPublicId: s.cloudinaryPublicId || '',
    cat: s.cat || '',
    cover: s.cover || '',
    status: s.status || '',
    createdAt: s.createdAt ? (s.createdAt.toDate ? s.createdAt.toDate().toISOString() : s.createdAt) : null
  };
}

app.get('/api/admin/content', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const type = String(req.query.type || 'all');
    const collections = type === 'all' ? ['articles', 'posts'] : [type];
    if (collections.some(c => c !== 'articles' && c !== 'posts')) {
      return res.status(400).json({ error: 'type must be articles, posts, or all' });
    }
    const snaps = await Promise.all(collections.map(c =>
      db.collection(c).orderBy('createdAt', 'desc').limit(300).get()
    ));
    const items = [];
    snaps.forEach((snap, i) => {
      const kind = collections[i]; // 'articles' | 'posts'
      snap.docs.forEach(d => items.push(mapContentDoc(d, kind)));
    });
    items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return res.json({ items: items.slice(0, 300) });
  } catch (err) {
    console.error('/api/admin/content error', err);
    return res.status(500).json({ error: 'Could not load content' });
  }
});

// GET /api/admin/content/mindshift-insights — everything published under
// the official MindShift Books account (authorUid: 'official'), in one
// dedicated place instead of mixed into the general content list, with
// totals and a per-item view/like/comment breakdown ranked by engagement.
// Reuses mapContentDoc so each returned item has the exact same shape
// /api/admin/content already produces — the admin dashboard's existing
// preview/edit overlay (openArticlePreview, mpOpenForEdit, maOpenForEdit)
// works on these items unmodified.
app.get('/api/admin/content/mindshift-insights', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const [articlesSnap, postsSnap] = await Promise.all([
      db.collection('articles').where('authorUid', '==', 'official').limit(300).get(),
      db.collection('posts').where('authorUid', '==', 'official').limit(300).get()
    ]);
    const items = [
      ...articlesSnap.docs.map(d => mapContentDoc(d, 'articles')),
      ...postsSnap.docs.map(d => mapContentDoc(d, 'posts'))
    ];
    if (!items.length) {
      return res.json({ totals: { views: 0, likes: 0, comments: 0, reposts: 0, count: 0 }, items: [] });
    }
    const metaRefs = items.map(it => db.collection(it.type === 'post' ? 'postMeta' : 'articleMeta').doc(it.id));
    const likeRefs = items.map(it => db.collection('articleLikes').doc(it.id));
    const repostRefs = items.map(it => db.collection('repostCounts').doc(it.id));
    const [metaSnaps, likeSnaps, repostSnaps] = await Promise.all([db.getAll(...metaRefs), db.getAll(...likeRefs), db.getAll(...repostRefs)]);

    let totalViews = 0, totalLikes = 0, totalComments = 0, totalReposts = 0;
    const ranked = items.map((it, i) => {
      const meta = metaSnaps[i].exists ? metaSnaps[i].data() : {};
      const like = likeSnaps[i].exists ? likeSnaps[i].data() : {};
      const repost = repostSnaps[i].exists ? repostSnaps[i].data() : {};
      const views = meta.viewCount || 0;
      const comments = meta.commentCount || 0;
      const likes = like.count || 0;
      const reposts = repost.count || 0;
      totalViews += views; totalLikes += likes; totalComments += comments; totalReposts += reposts;
      // Likes/comments/reposts are active engagement, so they're weighted
      // heavier than a passive view when ranking "best performing." A
      // repost is worth the most — it's a like/comment PLUS distribution.
      return { ...it, views, likes, comments, reposts, engagement: views + likes * 3 + comments * 3 + reposts * 4 };
    });
    ranked.sort((a, b) => b.engagement - a.engagement);

    return res.json({
      totals: { views: totalViews, likes: totalLikes, comments: totalComments, reposts: totalReposts, count: items.length },
      items: ranked
    });
  } catch (err) {
    console.error('/api/admin/content/mindshift-insights error', err);
    return res.status(500).json({ error: 'Could not load MindShift insights' });
  }
});

// GET /api/admin/notifications — activity on everything published as the
// official MindShift Books account (likes, follows, comments, reposts) —
// the same notification docs a normal user's bell reads, just queried
// server-side since 'official' has no client-side Firebase Auth login of
// its own to open a bell with. ?unreadOnly=1 + ?limit=N support the
// lightweight badge-count poll (refreshNotifBadge) without pulling the
// full list every time.
app.get('/api/admin/notifications', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    let q = db.collection('notifications').where('recipientUid', '==', 'official');
    if (req.query.unreadOnly) q = q.where('read', '==', false);
    const snap = await q.orderBy('lastAt', 'desc').limit(limit).get();
    const items = snap.docs.map(d => {
      const x = d.data();
      return {
        id: d.id, type: x.type || '', actorName: x.actorName || 'Someone',
        actorPhoto: x.actorPhoto || '', targetId: x.targetId || null,
        targetTitle: x.targetTitle || '', targetType: x.targetType || '',
        // Grouped types (like/follow/repost) carry these; ungrouped types
        // (comments, admin-sent notices) just won't have them, and the
        // dashboard's rendering already falls back to actorName alone.
        actorNames: Array.isArray(x.actorNames) ? x.actorNames : null,
        totalCount: x.totalCount || null,
        read: !!x.read, createdAt: (x.lastAt || x.createdAt) ? (x.lastAt || x.createdAt).toMillis() : null
      };
    });
    // unreadCount always reflects the true total, not just this page's
    // items, so the badge stays right even when the list itself is capped.
    const unreadSnap = await db.collection('notifications')
      .where('recipientUid', '==', 'official').where('read', '==', false).limit(500).get();
    return res.json({ items, unreadCount: unreadSnap.size });
  } catch (err) {
    console.error('/api/admin/notifications error', err);
    return res.status(500).json({ error: 'Could not load notifications' });
  }
});

// POST /api/admin/notifications/read-all — marks every unread notification
// on the official account as read, same as opening the bell panel does for
// a normal user.
app.post('/api/admin/notifications/read-all', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const snap = await db.collection('notifications')
      .where('recipientUid', '==', 'official').where('read', '==', false).limit(500).get();
    if (snap.empty) return res.json({ updated: 0 });
    const batch = db.batch();
    snap.docs.forEach(d => batch.update(d.ref, { read: true }));
    await batch.commit();
    return res.json({ updated: snap.size });
  } catch (err) {
    console.error('/api/admin/notifications/read-all error', err);
    return res.status(500).json({ error: 'Could not update notifications' });
  }
});

// ONE-TIME MIGRATION — run this once after deploying grouped notifications,
// then it's done forever. Notification docs created before this feature
// only have createdAt, not lastAt — and the notification list now sorts by
// lastAt, which makes Firestore silently EXCLUDE any doc missing that
// field from the results (not an error, just invisible). This backfills
// lastAt = createdAt on every existing doc that's missing it, so the old
// backlog reappears. Safe to call more than once — docs that already have
// lastAt are skipped. Admin-session-gated like everything else here; hit
// it once from a browser tab logged into /admin, or via curl with the
// admin session cookie.
app.post('/api/admin/notifications/backfill-lastat', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const snap = await db.collection('notifications').limit(2000).get();
    const missing = snap.docs.filter(d => !d.data().lastAt);
    if (!missing.length) return res.json({ updated: 0, scanned: snap.size, done: snap.size < 2000 });
    // Firestore batches cap at 500 writes each.
    let updated = 0;
    for (let i = 0; i < missing.length; i += 500) {
      const chunk = missing.slice(i, i + 500);
      const batch = db.batch();
      chunk.forEach(d => batch.update(d.ref, { lastAt: d.data().createdAt || admin.firestore.Timestamp.now() }));
      await batch.commit();
      updated += chunk.length;
    }
    // done:false means there may be more than 2000 total notification docs
    // and this only got the first page — rerun the same request again to
    // keep going (each run picks up wherever docs are still missing lastAt).
    return res.json({ updated, scanned: snap.size, done: snap.size < 2000 });
  } catch (err) {
    console.error('/api/admin/notifications/backfill-lastat error', err);
    return res.status(500).json({ error: 'Migration failed' });
  }
});


// article or post, shown in the admin preview overlay (apInsights). The
// dashboard has been calling this since it was built, but the route never
// existed server-side, so it silently always showed 0. Mirrors the exact
// collections public/content-insights.html already reads client-side for an
// author's own view of the same numbers: {article,post}Meta/{id} for
// views/comments, and articleLikes/{id} for likes (shared collection name
// for both content types — legacy naming, not a typo).
app.get('/api/admin/content/:type/:id/insights', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { type, id } = req.params;
    if (type !== 'articles' && type !== 'posts') {
      return res.status(400).json({ error: 'type must be articles or posts' });
    }
    const metaCol = type === 'posts' ? 'postMeta' : 'articleMeta';
    const [metaSnap, likeSnap, repostSnap] = await Promise.all([
      db.collection(metaCol).doc(id).get(),
      db.collection('articleLikes').doc(id).get(),
      db.collection('repostCounts').doc(id).get()
    ]);
    const views = metaSnap.exists ? (metaSnap.data().viewCount || 0) : 0;
    const comments = metaSnap.exists ? (metaSnap.data().commentCount || 0) : 0;
    const likes = likeSnap.exists ? (likeSnap.data().count || 0) : 0;
    const reposts = repostSnap.exists ? (repostSnap.data().count || 0) : 0;
    return res.json({ views, likes, comments, reposts });
  } catch (err) {
    console.error('/api/admin/content/:type/:id/insights error', err);
    return res.status(500).json({ error: 'Could not load insights' });
  }
});

app.delete('/api/admin/content/:type/:id', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { type, id } = req.params;
    if (type !== 'articles' && type !== 'posts') {
      return res.status(400).json({ error: 'type must be articles or posts' });
    }
    const ref = db.collection(type).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Not found' });
    const s = snap.data();
    await ref.delete();

    if (s.authorUid) {
      await addNotif({
        recipientUid: s.authorUid,
        type: type === 'articles' ? 'article_removed' : 'post_removed',
        actorUid: 'official',
        actorName: 'MindShift Books',
        actorPhoto: '',
        actorUsername: 'official',
        title: type === 'articles' ? 'Your article was removed' : 'Your post was removed',
        message: s.title || (s.text || '').slice(0, 120) || '',
        read: false,
        createdAt: admin.firestore.Timestamp.now(),
        lastAt: admin.firestore.Timestamp.now()
      }).catch(() => {});
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('/api/admin/content/:type/:id delete error', err);
    return res.status(500).json({ error: 'Could not delete' });
  }
});

// POST /api/admin/posts/upload-image — image upload for a post being
// published as the official MindShift Books account from the admin
// dashboard's Content tab. Mirrors /api/upload-image's validation, just
// without requiring a Firebase user token (admin session cookie covers auth
// here via the /api/admin requireAdminApi middleware above).
app.post('/api/admin/posts/upload-image', async (req, res) => {
  try {
    const dataUrl = String((req.body && req.body.dataUrl) || '');
    if (!extractImageBuffer(dataUrl)) {
      return res.status(400).json({ error: 'Expected a JPG, PNG, WEBP, or GIF image.' });
    }
    const approxBytes = dataUrl.length * 0.75;
    if (approxBytes > 6 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image too large — please choose one under 5MB.' });
    }
    const result = await uploadImageToCloudinary(dataUrl, 'mindshift-posts');
    if (!result.ok) return res.status(502).json({ error: result.error || 'Upload failed.' });
    return res.json({ ok: true, url: result.url });
  } catch (err) {
    console.error('/api/admin/posts/upload-image error', err);
    return res.status(500).json({ error: 'Could not upload image' });
  }
});

// POST /api/admin/posts/create — publishes a post as the official MindShift
// Books account. authorUid: 'official' is the same convention the rest of
// the app already uses (see articles with userId/authorUid 'official') to
// recognize the brand account, route taps to /mindshift-profile, and show
// the verified badge — so a post created here behaves exactly like one a
// regular user publishes from /create-post, just attributed to the brand.
app.post('/api/admin/posts/create', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const text = String((req.body && req.body.text) || '').trim();
    const images = Array.isArray(req.body && req.body.images)
      ? req.body.images.filter(u => typeof u === 'string' && u).slice(0, 5)
      : [];
    // Video fields mirror create-post.html's data model (see that file's
    // submitPost) — the admin composer uploads straight to Cloudinary via
    // /api/admin/video/upload-signature and only sends the resulting
    // reference here, same as a regular user's post.
    const videoUrl = String((req.body && req.body.videoUrl) || '').trim();
    const thumbnailUrl = String((req.body && req.body.thumbnailUrl) || '').trim();
    const duration = Number((req.body && req.body.duration) || 0) || 0;
    const cloudinaryPublicId = String((req.body && req.body.cloudinaryPublicId) || '').trim();
    const hasVideo = !!videoUrl;

    if (!text && !images.length && !hasVideo) {
      return res.status(400).json({ error: 'Write something, add a photo, or add a video first.' });
    }
    if (text.length > 2000) {
      return res.status(400).json({ error: 'Post text is too long (max 2000 characters).' });
    }
    const id = `post_official_${Date.now()}`;
    const now = admin.firestore.Timestamp.now();
    await db.collection('posts').doc(id).set({
      id,
      authorUid: 'official',
      authorName: 'MindShift Books',
      authorPhoto: '/MINDSHIFT.jpg',
      authorUsername: 'official',
      text,
      images,
      type: hasVideo ? 'video' : 'text',
      videoUrl, thumbnailUrl, duration, cloudinaryPublicId,
      status: 'published',
      likeCount: 0, commentCount: 0, saveCount: 0,
      createdAt: now,
      publishedAt: now
    });
    return res.json({ ok: true, id });
  } catch (err) {
    console.error('/api/admin/posts/create error', err);
    return res.status(500).json({ error: 'Could not publish post' });
  }
});

// POST /api/admin/content/:type/:id/update — edits an existing official
// article or post. Both admin/dashboard.html composers (maPublishBtn and
// mpPostBtn) already call this exact path when editing (see maEditId /
// mpEditId branches) — this endpoint just never existed server-side, so
// every "Save changes" on an existing article or post was silently 404ing.
// Added now rather than left alongside the video work above, since both
// composers post through this same edit path.
app.post('/api/admin/content/:type/:id/update', requireAdminApi, async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const { type, id } = req.params;
    if (type !== 'articles' && type !== 'posts') {
      return res.status(400).json({ error: 'type must be articles or posts' });
    }
    const ref = db.collection(type).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Not found' });

    const now = admin.firestore.Timestamp.now();

    if (type === 'articles') {
      const title = String((req.body && req.body.title) || '').trim();
      const brief = String((req.body && req.body.brief) || '').trim();
      const body = String((req.body && req.body.body) || '').trim();
      const cover = String((req.body && req.body.cover) || '').trim();
      const cat = String((req.body && req.body.cat) || '').trim();
      const subCat = String((req.body && req.body.subCat) || '').trim();
      if (!title) return res.status(400).json({ error: 'Please add a title' });
      if (!cat) return res.status(400).json({ error: 'Please select a category' });
      if (!brief) return res.status(400).json({ error: 'Please add a brief summary' });
      const plainLen = body.replace(/<[^>]*>/g, '').trim().length;
      if (plainLen < 100) return res.status(400).json({ error: 'Article body is too short (min 100 chars)' });
      const words = body.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      const readTime = `${Math.max(1, Math.ceil(words / 200))} min read`;
      await ref.update({ title, brief, body, cover, cat, subCat, readTime, updatedAt: now });
    } else {
      const text = String((req.body && req.body.text) || '').trim();
      const images = Array.isArray(req.body && req.body.images)
        ? req.body.images.filter(u => typeof u === 'string' && u).slice(0, 5)
        : [];
      const videoUrl = String((req.body && req.body.videoUrl) || '').trim();
      const thumbnailUrl = String((req.body && req.body.thumbnailUrl) || '').trim();
      const duration = Number((req.body && req.body.duration) || 0) || 0;
      const cloudinaryPublicId = String((req.body && req.body.cloudinaryPublicId) || '').trim();
      const hasVideo = !!videoUrl;
      if (!text && !images.length && !hasVideo) {
        return res.status(400).json({ error: 'Write something, add a photo, or add a video first.' });
      }
      if (text.length > 2000) {
        return res.status(400).json({ error: 'Post text is too long (max 2000 characters).' });
      }
      await ref.update({
        text, images, type: hasVideo ? 'video' : 'text',
        videoUrl, thumbnailUrl, duration, cloudinaryPublicId,
        updatedAt: now
      });
    }
    return res.json({ ok: true, id });
  } catch (err) {
    console.error('/api/admin/content/:type/:id/update error', err);
    return res.status(500).json({ error: 'Could not save changes' });
  }
});

// POST /api/admin/articles/upload-image — used for both the cover image and
// in-body images when publishing an article as MindShift Books from the
// admin dashboard's Content tab (mirrors /api/upload-image's validation).
app.post('/api/admin/articles/upload-image', async (req, res) => {
  try {
    const dataUrl = String((req.body && req.body.dataUrl) || '');
    if (!extractImageBuffer(dataUrl)) {
      return res.status(400).json({ error: 'Expected a JPG, PNG, WEBP, or GIF image.' });
    }
    const approxBytes = dataUrl.length * 0.75;
    if (approxBytes > 6 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image too large — please choose one under 5MB.' });
    }
    const result = await uploadImageToCloudinary(dataUrl, 'mindshift-articles');
    if (!result.ok) return res.status(502).json({ error: result.error || 'Upload failed.' });
    return res.json({ ok: true, url: result.url });
  } catch (err) {
    console.error('/api/admin/articles/upload-image error', err);
    return res.status(500).json({ error: 'Could not upload image' });
  }
});

// POST /api/admin/articles/create — publishes an article as the official
// MindShift Books account, same schema write.html writes to the 'articles'
// collection with a regular user's uid. authorUid: 'official' is what the
// rest of the app already keys off of (routing to /mindshift-profile,
// verified badge, mindshift-profile.html's own article query), so an
// article created here shows up everywhere exactly like one published by a
// signed-in user, just attributed to the brand.
app.post('/api/admin/articles/create', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const title = String((req.body && req.body.title) || '').trim();
    const brief = String((req.body && req.body.brief) || '').trim();
    const body = String((req.body && req.body.body) || '').trim();
    const cover = String((req.body && req.body.cover) || '').trim();
    const cat = String((req.body && req.body.cat) || '').trim();
    const subCat = String((req.body && req.body.subCat) || '').trim();

    if (!title) return res.status(400).json({ error: 'Please add a title' });
    if (!cat) return res.status(400).json({ error: 'Please select a category' });
    if (!brief) return res.status(400).json({ error: 'Please add a brief summary' });
    // Strip tags for a plain-text length check, same 100-char minimum write.html enforces.
    const plainLen = body.replace(/<[^>]*>/g, '').trim().length;
    if (plainLen < 100) return res.status(400).json({ error: 'Article body is too short (min 100 chars)' });

    const words = body.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    const readTime = `${Math.max(1, Math.ceil(words / 200))} min read`;

    const id = `art_official_${Date.now()}`;
    const now = admin.firestore.Timestamp.now();
    await db.collection('articles').doc(id).set({
      id,
      authorUid: 'official',
      authorName: 'MindShift Books',
      authorPhoto: '/MINDSHIFT.jpg',
      authorBio: '',
      authorUsername: 'official',
      title, brief, body, cat, subCat, cover,
      readTime,
      status: 'published',
      createdAt: now,
      publishedAt: now
    });
    return res.json({ ok: true, id });
  } catch (err) {
    console.error('/api/admin/articles/create error', err);
    return res.status(500).json({ error: 'Could not publish article' });
  }
});

// GET /api/admin/abandoned?days=30[&refresh=1]
// Checkouts people STARTED (a Paystack init is saved to `transactions` with
// status 'initialized' by /api/pay) but never paid for. Read-only: one
// createdAt-range query (no composite index), filtered in JS, cached 2 min.
app.get('/api/admin/abandoned', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const key = `abandoned:${days}`;
    if (req.query.refresh) _adminReadCache.delete(key);
    const GRACE_MS = 30 * 60 * 1000; // a checkout younger than this may still be paying
    const data = await cachedAdminRead(key, 2 * 60 * 1000, async () => {
      const since = admin.firestore.Timestamp.fromMillis(Date.now() - days * 86400000);
      const snap = await db.collection('transactions')
        .where('createdAt', '>=', since).orderBy('createdAt', 'desc').limit(600).get();
      const toMs = v => v ? (v.toMillis ? v.toMillis() : new Date(v).getTime()) : 0;
      const rows = snap.docs.map(d => {
        const t = d.data(), m = t.metadata || {};
        return {
          ref: String(t.reference || d.id),
          email: String(t.email || '').trim().toLowerCase(),
          amount: Number(t.amount) || 0,
          status: String(t.status || 'initialized'),
          created: toMs(t.createdAt),
          name: String(m.buyer_name || '').trim(),
          ids: Array.isArray(m.items) ? m.items.map(it => it && it.id).filter(Boolean) : []
        };
      }).filter(r => !r.ref.startsWith('TEST_REF_'));
      // latest successful payment per email, so someone who tried, then paid, isn't "lost"
      const lastPaid = new Map();
      rows.forEach(r => { if (r.status === 'success' && r.email) lastPaid.set(r.email, Math.max(lastPaid.get(r.email) || 0, r.created)); });
      const now = Date.now();
      const abandoned = []; let recovered = 0, inProgress = 0;
      rows.forEach(r => {
        if (r.status === 'success' || r.amount <= 0) return;
        if ((lastPaid.get(r.email) || 0) >= r.created) { recovered++; return; }
        if (r.status === 'initialized' && now - r.created < GRACE_MS) { inProgress++; return; }
        abandoned.push({
          reference: r.ref, name: r.name, email: r.email, amount: r.amount, status: r.status,
          createdAt: r.created ? new Date(r.created).toISOString() : null,
          books: r.ids.map(id => ({ id, title: (PRODUCTS[id] && PRODUCTS[id].title) || id }))
        });
      });
      return {
        days, abandoned, recovered, inProgress,
        totalValue: abandoned.reduce((s, a) => s + a.amount, 0),
        truncated: snap.size >= 600
      };
    });
    return res.json(data);
  } catch (err) {
    console.error('/api/admin/abandoned error', err);
    return res.status(500).json({ error: 'Could not load abandoned transactions' });
  }
});

// POST /api/upload-image — used by write.html (article cover + inline
// editor images) and profile.html (avatar/cover) via the shared
// MindshiftUploader widget. Reuses the same Cloudinary helper as the
// affiliate-broadcast uploader above, just under an "article-ecosystem"
// folder and gated behind requireUser instead of admin-only, since any
// signed-in reader can publish an article or set their own avatar.
// Its larger body-size allowance is granted by IMAGE_UPLOAD_PATHS above,
// not here (see the comment there for why a route-level override alone
// wouldn't work).
app.post('/api/upload-image',
  requireUser,
  async (req, res) => {
    try {
      const dataUrl = String((req.body && req.body.dataUrl) || '');
      if (!extractImageBuffer(dataUrl)) {
        return res.status(400).json({ error: 'Expected a JPG, PNG, WEBP, or GIF image.' });
      }
      // Rough size check on the base64 payload itself (base64 runs ~33%
      // larger than the source file) — catches an oversized image before
      // spending a Cloudinary call on something we're going to reject anyway.
      const approxBytes = dataUrl.length * 0.75;
      if (approxBytes > 6 * 1024 * 1024) {
        return res.status(400).json({ error: 'Image too large — please choose one under 5MB.' });
      }
      const result = await uploadImageToCloudinary(dataUrl, 'article-ecosystem');
      if (!result.ok) return res.status(502).json({ error: result.error || 'Upload failed.' });
      // deleteToken proves THIS user uploaded THIS image, so the same user can later
      // remove it (POST /api/delete-image) once an edit has replaced it. Nobody else can.
      return res.json({ ok: true, url: result.url, deleteToken: result.publicId ? imageDeleteToken(req.uid, result.publicId) : undefined });
    } catch (err) {
      console.error('/api/upload-image error', err);
      return res.status(500).json({ error: 'Could not upload image' });
    }
  }
);

// ── Cleanup of superseded uploads ───────────────────────────────────────────
// When someone edits a photo (crop/filters) the editor uploads the new version and the
// previous copy is left unused on Cloudinary. The upload response now carries a
// deleteToken = HMAC(uid + public_id); presenting it here lets the uploader — and only the
// uploader — delete that one image. Images uploaded before this existed have no token and
// are never touched, and only images in the folder(s) /api/upload-image writes to can be removed.
const IMAGE_DELETE_FOLDERS = ['article-ecosystem'];
function imageDeleteToken(uid, publicId) {
  return crypto.createHmac('sha256', String(CLOUDINARY_API_SECRET || ''))
    .update('delete-image|' + uid + '|' + publicId).digest('hex');
}
// https://res.cloudinary.com/<cloud>/image/upload/[transforms/]v123/folder/name.jpg -> "folder/name"
function publicIdFromCloudinaryUrl(url) {
  try {
    const u = new URL(String(url));
    if (u.hostname !== 'res.cloudinary.com') return '';
    const parts = u.pathname.split('/').filter(Boolean);           // [cloud, image, upload, ...rest]
    if (parts[0] !== CLOUDINARY_CLOUD_NAME || parts[1] !== 'image' || parts[2] !== 'upload') return '';
    let rest = parts.slice(3);
    const vi = rest.findIndex(p => /^v\d+$/.test(p));
    if (vi > -1) rest = rest.slice(vi + 1);
    if (!rest.length) return '';
    rest[rest.length - 1] = rest[rest.length - 1].replace(/\.[a-z0-9]+$/i, '');
    return decodeURIComponent(rest.join('/'));
  } catch (e) { return ''; }
}
app.post('/api/delete-image', requireUser, async (req, res) => {
  try {
    const { url, token } = req.body || {};
    const publicId = publicIdFromCloudinaryUrl(url);
    if (!publicId || !IMAGE_DELETE_FOLDERS.some(f => publicId.startsWith(f + '/'))) {
      return res.status(400).json({ error: 'Not a deletable image.' });
    }
    const expected = imageDeleteToken(req.uid, publicId);
    const given = String(token || '');
    const ok = given.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) return res.status(403).json({ error: 'Not your image.' });
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({ error: 'Image hosting is not configured.' });
    }
    const timestamp = Math.round(Date.now() / 1000);
    const signature = signCloudinaryParams({ invalidate: 'true', public_id: publicId, timestamp });
    const form = new URLSearchParams();
    form.set('public_id', publicId);
    form.set('invalidate', 'true');
    form.set('timestamp', String(timestamp));
    form.set('api_key', CLOUDINARY_API_KEY);
    form.set('signature', signature);
    const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/destroy`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const json = await r.json().catch(() => null);
    if (!r.ok || !json) return res.status(502).json({ error: 'Could not delete image.' });
    return res.json({ ok: true, result: json.result });   // 'ok' or 'not found' — both mean it's gone
  } catch (err) {
    console.error('/api/delete-image error', err);
    return res.status(500).json({ error: 'Could not delete image.' });
  }
});

// POST /api/admin/customer-broadcast/send — sends the fixed-content
// discount announcement (Brevo template 7) to every registered customer.
// Body: {} to send to everyone, or { testEmail: '...' } to send one test
// copy to any inbox first (leave testEmail blank to use the store's own).
// Same "no composer" idea as the promo kit above — the discount amount,
// the advice, all of it lives in the Brevo template. Pressing send here
// just triggers it; a future discount only needs the template edited.
app.post('/api/admin/customer-broadcast/send', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'Database unavailable' });

    const testEmail = String((req.body && req.body.testEmail) || '').trim();
    if (testEmail || (req.body && req.body.testEmail === '')) {
      const to = testEmail || BREVO_SENDER_EMAIL;
      const result = await sendCustomerDiscountEmail({ email: to, name: 'Test' });
      if (!result.ok) return res.status(502).json({ error: result.error || 'Send failed.' });
      return res.json({ ok: true, sent: 1, failed: 0, total: 1, sentTo: to });
    }

    const { recipients } = await resolveCustomerRecipients();
    if (!recipients.length) return res.json({ ok: true, sent: 0, failed: 0, total: 0 });

    const BATCH_SIZE = 5;
    let sent = 0;
    const failures = [];
    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      const batch = recipients.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(batch.map(u => sendCustomerDiscountEmail(u)));
      results.forEach((r, idx) => {
        if (r.ok) sent++; else failures.push({ email: batch[idx].email, error: r.error });
      });
      if (i + BATCH_SIZE < recipients.length) await new Promise(r => setTimeout(r, 400));
    }

    console.log(`Customer discount broadcast by ${ADMIN_USER}: ${sent}/${recipients.length} sent`);
    return res.json({ ok: true, sent, failed: failures.length, total: recipients.length, failures: failures.slice(0, 10) });
  } catch (err) {
    console.error('/api/admin/customer-broadcast/send error', err);
    return res.status(500).json({ error: 'Could not send customer broadcast' });
  }
});


// ── "We're back online" email to registered users (Brevo template 12, 2nd email) ──
// Template 12 now holds two emails: the guest reminders (untouched, see above) and
// this one, switched on by params.is_user_notice (only the footer differs).
// Registered users only (users collection) — guests are never read here.
// Runs by itself ~30s after boot, like ANNOUNCEMENTS above, and never sends twice:
//   - each user is "claimed" first with create() on emailSends/<id>_<uid>; if the doc
//     already exists they already got it (or another instance has it) so we skip.
//   - if the Brevo send fails the claim is deleted, so the next boot retries them.
//   - meta/emailBroadcast_<id>.done stops later boots from even scanning.
// Waits until MAINTENANCE_MODE is off (links would hit the maintenance page otherwise).
// To send another one later: change LIVE_NOTICE.id.
const LIVE_NOTICE = {
  id: 'back-online-2026-12',
  subject: 'MindShift Books is back online',
  preview_text: "We're back online and everything is running smoothly.",
  headline: "We're back, and better than ever \u{1F680}",
  intro: 'Thanks for your patience while we were down for maintenance. The upgrade is done, MindShift Books is live, and everything is working very well now.<br><br>Your library, downloads and checkout are all running smoothly. If you ran into any issue before, please try again.',
  cta_label: 'Visit MindShift Books'
};
function liveNoticeBlocks() {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;background-color:#f1f5f9;border-radius:12px;"><tr><td style="padding:18px 20px;${_F}">
    <div style="font-size:13px;font-weight:800;color:#4f46e5;letter-spacing:0.04em;text-transform:uppercase;padding-bottom:10px;">System status</div>
    <div style="font-size:14.5px;line-height:1.9;color:#0f172a;">&#9989; Store and checkout: <strong>Live</strong><br>&#9989; Book downloads: <strong>Working</strong><br>&#9989; Your account and library: <strong>Working</strong></div>
  </td></tr></table>`;
}
async function sendLiveNoticeEmail(email, name) {
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
        to: [{ email, name: name || undefined }],
        subject: LIVE_NOTICE.subject,
        templateId: BREVO_GUEST_TEMPLATE_ID,   // template 12
        tags: ['live-notice'],
        params: {
          is_user_notice: true,
          first_name: String(name || 'there').trim().split(/\s+/)[0] || 'there',
          preview_text: LIVE_NOTICE.preview_text,
          headline: LIVE_NOTICE.headline,
          intro: LIVE_NOTICE.intro,
          blocks_html: liveNoticeBlocks(),
          cta_label: LIVE_NOTICE.cta_label,
          cta_link: PUBLIC_SITE_URL
        }
      })
    });
    if (!res.ok) { const txt = await res.text().catch(() => ''); return { ok: false, error: `Brevo ${res.status}: ${txt.slice(0, 160)}` }; }
    return { ok: true };
  } catch (e) { return { ok: false, error: (e.message || String(e)).slice(0, 160) }; }
}

async function runLiveNoticeEmail() {
  if (!db || !BREVO_API_KEY) return;
  if (MAINTENANCE_MODE) { console.log('[live-notice] maintenance mode is on, skipping until the next boot'); return; }
  const stateRef = db.collection('meta').doc(`emailBroadcast_${LIVE_NOTICE.id}`);
  try {
    const state = await stateRef.get();
    if (state.exists && state.data().done) return;
    let sent = 0, already = 0, failed = 0, last = null;
    const PAGE = 200;
    for (;;) {
      let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        const u = doc.data();
        if (!u.email || u.marketingOptOut) continue;
        const claim = db.collection('emailSends').doc(`${LIVE_NOTICE.id}_${doc.id}`);
        try { await claim.create({ uid: doc.id, email: String(u.email).toLowerCase(), at: admin.firestore.Timestamp.now() }); }
        catch (e) { already++; continue; }   // already claimed/sent
        const r = await sendLiveNoticeEmail(u.email, u.name || u.displayName);
        if (r.ok) sent++;
        else { failed++; console.error('[live-notice] send failed', doc.id, r.error); await claim.delete().catch(() => null); }
        await new Promise(r2 => setTimeout(r2, 250));
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < PAGE) break;
    }
    if (!failed) await stateRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), sent, alreadyHad: already }, { merge: true });
    console.log('[live-notice]', { sent, already, failed });
  } catch (err) {
    console.error('[live-notice] run failed', err);   // not marked done: next boot continues
  }
}
if (db) setTimeout(() => { runLiveNoticeEmail(); }, 30 * 1000);


// ── MindShift Publishing announcement (Template 12, params.is_publishing). Sends ONCE. ──
// Does nothing until PUBLISHING_LINK is filled in (here or as env PUBLISHING_EMAIL_LINK).
const PUBLISHING_LINK = process.env.PUBLISHING_EMAIL_LINK || 'https://publish.mindshiftbooks.shop';
const PUBLISHING_ID = 'publishing-launch-2026-12-v3';   // new id = goes to everyone once more
const PUBLISHING_SEND_ALL = true;   // everyone who hasn't had it yet
async function runPublishingEmail() {
  if (!db || !BREVO_API_KEY || MAINTENANCE_MODE) return;
  if (!PUBLISHING_LINK) { console.log('[publishing-mail] no link set, not sending'); return; }
  const stateRef = db.collection('meta').doc(`emailBroadcast_${PUBLISHING_ID}`);
  try {
    const state = await stateRef.get();
    if (PUBLISHING_SEND_ALL && state.exists && state.data().done) return;
    let sent = 0, failed = 0, last = null;
    for (;;) {
      let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(200);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        const u = doc.data();
        if (!u.email || u.marketingOptOut) continue;
        const email = String(u.email).trim().toLowerCase();
        // Claimed by EMAIL, so two accounts on one address still get one email.
        const claim = db.collection('emailSends').doc(`${PUBLISHING_ID}_${Buffer.from(email).toString('base64url')}`);
        // Already had any version of this email (first send, resend or test)? Never send twice.
        const had = await db.collection('emailSends').where('email', '==', email).get();
        if (had.docs.some(d => d.id.startsWith('publishing-launch-2026-12'))) continue;
        try { await claim.create({ uid: doc.id, email, at: admin.firestore.Timestamp.now() }); } catch (e) { continue; }
        const unsub = guestUnsubLink(email);
        const res = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({
            sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
            to: [{ email: u.email }],
            subject: 'Have you written a book?',
            templateId: BREVO_GUEST_TEMPLATE_ID,
            tags: ['publishing-launch'],
            headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
            params: {
              is_publishing: true,    // publishing design, if the combined template is in Brevo
              is_user_notice: true,   // former layout with the picture, if the original is in Brevo
              blocks_html: `<img src="${PUBLIC_SITE_URL}/email-publishing.jpg" width="536" alt="MindShift Publishing" style="display:block;width:100%;height:auto;border-radius:12px;margin-top:14px;"><p style="font-size:12px;color:#94a3b8;margin:14px 0 0;"><a href="${unsub}" style="color:#94a3b8;">Unsubscribe</a></p>`,
              first_name: String(u.name || u.displayName || 'there').trim().split(/\s+/)[0] || 'there',
              preview_text: 'Publish your story. Reach readers. Build your audience.',
              headline: 'Have you written a book?',
              intro: "Got a book sitting on your laptop? MindShift Publishing is here to help you publish your story, reach readers and build your audience.",
              cta_label: 'See MindShift Publishing',
              cta_link: PUBLISHING_LINK,
              unsubscribe_link: unsub
            }
          })
        }).catch(() => null);
        if (res && res.ok) sent++;
        else { failed++; console.error('[publishing-mail] send failed', doc.id, res && res.status); await claim.delete().catch(() => null); }
        await new Promise(r => setTimeout(r, 250));
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < 200) break;
    }
    if (PUBLISHING_SEND_ALL && !failed) await stateRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), sent }, { merge: true });
    console.log('[publishing-mail]', { sent, failed });
  } catch (err) { console.error('[publishing-mail] run failed', err); }
}
if (db) setTimeout(() => { runPublishingEmail(); }, 30 * 1000);


// ── Christmas 2026 greeting (Template 12, former layout). Once per email address. ──
const XMAS_ID = 'christmas-2026';
const XMAS_STOP = Date.parse('2026-12-27T00:00:00+01:00');   // never send a late greeting
async function runChristmasEmail() {
  if (!db || !BREVO_API_KEY || MAINTENANCE_MODE || Date.now() >= XMAS_STOP) return;
  const stateRef = db.collection('meta').doc(`emailBroadcast_${XMAS_ID}`);
  try {
    const state = await stateRef.get();
    if (state.exists && state.data().done) return;
    let sent = 0, failed = 0, last = null;
    for (;;) {
      let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(200);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        const u = doc.data();
        if (!u.email || u.marketingOptOut) continue;
        const email = String(u.email).trim().toLowerCase();
        const claim = db.collection('emailSends').doc(`${XMAS_ID}_${Buffer.from(email).toString('base64url')}`);
        try { await claim.create({ uid: doc.id, email, at: admin.firestore.Timestamp.now() }); } catch (e) { continue; }
        const name = (String(u.name || u.displayName || '').trim().split(/\s+/)[0] || 'friend').replace(/[<>&"']/g, '');
        const unsub = guestUnsubLink(email);
        const res = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({
            sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
            to: [{ email: u.email }],
            subject: `Merry Christmas, ${name} 🎄`,
            templateId: BREVO_GUEST_TEMPLATE_ID,
            tags: ['christmas-2026'],
            headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
            params: {
              is_user_notice: true,
              preview_text: 'A little thank you from all of us at MindShift Books.',
              headline: `Merry Christmas, ${name}`,
              intro: "Thank you for reading, writing and growing with us this year. Every article you opened, every thought you shared and every book you picked up helped make MindShift Books what it is.",
              blocks_html: `<div style="margin-top:20px;padding:34px 24px;border-radius:18px;background-color:#0f2a5c;text-align:center;"><div style="font-size:40px;line-height:1;">🎄</div><div style="color:#ffffff;font-size:23px;font-weight:800;line-height:1.35;padding-top:14px;">May your Christmas be full of joy, peace and good company.</div><div style="color:#fbbf24;font-size:14px;font-weight:700;padding-top:14px;">With love, the MindShift Books family</div></div><p style="font-size:15px;line-height:1.7;color:#334155;margin:18px 0 0;">This season is a good time to slow down, breathe and be grateful for how far you have come. Maybe this year went the way you planned. Maybe it tested you. Either way, you are still here, still learning and still trying, and that is worth celebrating.</p><div style="font-size:18px;font-weight:800;color:#0f172a;margin:28px 0 14px;">A little of what grew this year</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:0 0 10px;"><div style="padding:16px 18px;border-radius:14px;background-color:#f1f5fd;font-size:14px;line-height:1.55;color:#475569;"><strong style="color:#0f172a;font-size:15px;">🎧 Audio articles</strong><br>Listen to articles while you work, travel or relax.</div></td></tr><tr><td style="padding:0 0 10px;"><div style="padding:16px 18px;border-radius:14px;background-color:#f1f5fd;font-size:14px;line-height:1.55;color:#475569;"><strong style="color:#0f172a;font-size:15px;">✍️ MindShift Publishing</strong><br>A home for writers who are ready to put their book out.</div></td></tr><tr><td style="padding:0 0 10px;"><div style="padding:16px 18px;border-radius:14px;background-color:#f1f5fd;font-size:14px;line-height:1.55;color:#475569;"><strong style="color:#0f172a;font-size:15px;">💬 A growing community</strong><br>Readers and writers sharing lessons, stories and encouragement.</div></td></tr></table><div style="font-size:18px;font-weight:800;color:#0f172a;margin:28px 0 14px;">Our wish for you in 2027</div><p style="font-size:15px;line-height:1.7;color:#334155;margin:18px 0 0;">Clarity for your decisions, courage for the things you keep postponing, peace in your home and progress you can see. May you finish what you start and enjoy the journey while you are at it.</p><p style="font-size:15px;line-height:1.7;color:#334155;margin:18px 0 0;">Take time to rest and be with the people you love. Merry Christmas, and a happy New Year in advance. 💙</p><p style="font-size:12px;margin:18px 0 0;"><a href="${unsub}" style="color:#94a3b8;">Unsubscribe</a></p>`,
              cta_label: 'Visit MindShift Books',
              cta_link: PUBLIC_SITE_URL
            }
          })
        }).catch(() => null);
        if (res && res.ok) sent++;
        else { failed++; console.error('[christmas-mail] send failed', doc.id, res && res.status); await claim.delete().catch(() => null); }
        await new Promise(r => setTimeout(r, 250));
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < 200) break;
    }
    if (!failed) await stateRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), sent }, { merge: true });
    console.log('[christmas-mail]', { sent, failed });
  } catch (err) { console.error('[christmas-mail] run failed', err); }
}
if (db) setTimeout(() => { runChristmasEmail(); }, 45 * 1000);


// ── New Year 2027 greeting (Template 12 with banner) ──────────────────────
// NEWYEAR_SEND_ALL = false: on boot, ONE test goes to NEWYEAR_TEST_EMAIL only.
//   Changed something and want a fresh test? Bump NEWYEAR_TEST_VERSION.
// NEWYEAR_SEND_ALL = true: on boot, every registered user gets it, once per email.
const NEWYEAR_SEND_ALL = true;
const NEWYEAR_TEST_EMAIL = 'ayotomiwaodusanya56@gmail.com';
const NEWYEAR_TEST_VERSION = 3;
const NEWYEAR_ID = 'new-year-2027';
const NEWYEAR_STOP = Date.parse('2027-01-10T00:00:00+01:00');   // never send a late greeting

async function sendNewYearEmail(email, rawName) {
  const name = (String(rawName || '').trim().split(/\s+/)[0] || 'friend').replace(/[<>&"']/g, '');
  const unsub = guestUnsubLink(email);
  const p = 'style="font-size:15px;line-height:1.75;color:#334155;margin:16px 0 0;"';
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
      replyTo: { email: BREVO_SENDER_EMAIL, name: BREVO_SENDER_NAME },
      to: [{ email }],
      subject: `${name}, happy new year`,
      templateId: BREVO_GUEST_TEMPLATE_ID,
      tags: [NEWYEAR_ID],
      headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      params: {
        is_user_notice: true,
        is_new_year: true,
        banner_url: `${PUBLIC_SITE_URL}/mindshift-new-year-2027.png`,
        preview_text: 'A short note from us as the year begins.',
        headline: `Happy New Year, ${name}`,
        intro: 'Welcome to 2027. Before the year gets busy, we wanted to say thank you for being part of MindShift Books.',
        blocks_html: `<p ${p}>A new year does not change everything overnight. What you do on ordinary days does. So pick one thing that matters to you, make it small enough to start this week, and keep showing up for it.</p><p ${p}>We hope 2027 brings you clear thinking, good health, peace at home and progress you can see.</p><p ${p}>What is the one thing you want to get done this year? Just reply to this email and tell us. We would love to hear it.</p><p ${p}>With warm wishes,<br>The MindShift Books team</p>`,
        cta_label: 'Visit MindShift Books',
        cta_link: PUBLIC_SITE_URL,
        unsubscribe_link: unsub
      }
    })
  }).catch(e => ({ ok: false, unknown: true, status: e.message }));
  if (!res.ok) console.error('[new-year] send failed', res.status, res.text ? await res.text().catch(() => '') : '');
  // null = no answer from Brevo, so it may have gone out: never retry that one.
  return res.unknown ? null : res.ok;
}

async function runNewYearEmail() {
  if (!db || !BREVO_API_KEY || MAINTENANCE_MODE || Date.now() >= NEWYEAR_STOP) return;
  const sends = db.collection('emailSends');
  try {
    if (!NEWYEAR_SEND_ALL) {
      const claim = sends.doc(`${NEWYEAR_ID}_test_${NEWYEAR_TEST_VERSION}`);
      try { await claim.create({ at: admin.firestore.Timestamp.now() }); } catch (e) { return console.log('[new-year] test already sent'); }
      const found = await db.collection('users').where('email', '==', NEWYEAR_TEST_EMAIL).limit(1).get();
      const u = found.empty ? {} : found.docs[0].data();
      if (await sendNewYearEmail(NEWYEAR_TEST_EMAIL, u.name || u.displayName || 'Tomiwa')) console.log('[new-year] test sent');
      else await claim.delete();
      return;
    }
    const stateRef = db.collection('meta').doc(`emailBroadcast_${NEWYEAR_ID}`);
    const state = await stateRef.get();
    if (state.exists && state.data().done) return;
    let sent = 0, failed = 0, last = null;
    for (;;) {
      let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(200);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        const u = doc.data();
        if (!u.email || u.marketingOptOut) continue;
        const email = String(u.email).trim().toLowerCase();
        if (email === NEWYEAR_TEST_EMAIL) continue;   // already has the test copy
        // The unsubscribe link saves to guests/<email>, so check there too.
        const g = await db.collection('guests').doc(email).get();
        if (g.exists && g.data().unsubscribed) continue;
        const claim = sends.doc(`${NEWYEAR_ID}_${Buffer.from(email).toString('base64url')}`);
        try { await claim.create({ uid: doc.id, email, at: admin.firestore.Timestamp.now() }); } catch (e) { continue; }
        const result = await sendNewYearEmail(email, u.name || u.displayName);
        if (result !== false) sent++;   // unknown keeps its claim, so no second copy
        else { failed++; await claim.delete().catch(() => null); }   // Brevo refused: safe to retry
        await new Promise(r => setTimeout(r, 250));
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < 200) break;
    }
    if (!failed) await stateRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), sent }, { merge: true });
    console.log('[new-year]', { sent, failed });
  } catch (err) { console.error('[new-year] run failed', err); }
}
if (db) setTimeout(() => { runNewYearEmail(); }, 60 * 1000);


// ── One-time in-app announcements (auto-send on deploy) ─────────────────────
// Add an entry to ANNOUNCEMENTS and redeploy: on boot the server drops one
// in-app notification (the same docs the bell reads) into EVERY user's
// notification list. Safe to redeploy again and again — it never sends twice:
//   1. meta/announcement_<id> is set to done once the whole broadcast finishes,
//      so later boots skip it instantly.
//   2. Each notification has a fixed doc id (announce_<id>_<uid>) and is written
//      with create(), so if a boot dies halfway (or two instances boot at the
//      same time) nobody ever gets it twice and the rest still get filled in.
// To send a NEW announcement later, add a new entry with a NEW id. Old ones
// stay in the list harmlessly (they're marked done). Remove an entry only after
// it has gone out.
const ANNOUNCEMENTS = [
  {
    id: 'comment-manager-launch-2026-09',
    title: 'Introducing Comment Manager ✨',
    message: 'A new creator tool — you can now manage all your comments from one place. Reply, pin and hide comments across your posts and articles.',
    ctaLabel: 'Open Comment Manager',
    ctaUrl: '/comment-manager'
  },
  {
    id: 'messages-launch-2026-10',
    title: 'Messages are here 💬',
    message: 'You can now message anyone on MindShift Books. Go say hi to a writer you love.',
    ctaLabel: 'Open Messages',
    ctaUrl: '/messages'
  },
  {
    id: 'whats-new-2026-10',
    title: 'New on MindShift Books 🎉',
    message: 'Messages with voice notes and photos, videos you can swipe through reel-style, a better search, and polls. See everything that just landed.',
    ctaLabel: 'See what\'s new',
    ctaUrl: '/whats-new'
  },
  {
    id: 'update-2026-10-20',
    title: 'Fresh updates on MindShift Books ✨',
    message: 'Paste a link in a post and it becomes a rich preview card. Tap any image to view it full screen, and share posts straight to a chat.',
    ctaLabel: 'See what\'s new',
    ctaUrl: '/whats-new'
  },
  {
    id: 'update-2026-11-18',
    title: 'Fresh updates on MindShift Books ✨',
    message: 'Link previews in your chats, a chat info screen with shared media and search, books picked for you in your feed, and smoother full-screen viewing.',
    ctaLabel: 'See what\'s new',
    ctaUrl: '/whats-new'
  },
  {
    id: 'update-2026-11-19',
    title: 'Fresh updates on MindShift Books ✨',
    message: 'Meet Student Resources, a new space for learners with study guides, books, tips and tools. Plus cleaner People to follow cards in your feed.',
    ctaLabel: 'See what\'s new',
    ctaUrl: '/whats-new'
  },
  {
    id: 'update-2026-11-26',
    title: 'Fresh updates on MindShift Books ✨',
    message: 'Download free eBooks and save them to your wishlist, with more books in a new Top Free list. You can also comment on videos without leaving them, and enjoy a clearer affiliate dashboard.',
    ctaLabel: 'See what\'s new',
    ctaUrl: '/whats-new'
  }
];

async function runAnnouncementBroadcast(a) {
  if (!db) return;
  const stateRef = db.collection('meta').doc(`announcement_${a.id}`);
  try {
    const state = await stateRef.get();
    if (state.exists && state.data().done) return;   // already fully sent

    let sent = 0, skipped = 0, last = null;
    const PAGE = 500;
    const writer = db.bulkWriter();
    // Existing notification => ALREADY_EXISTS (gRPC code 6): that user already has it, not an error.
    writer.onWriteError(err => { if (err.code === 6) { skipped++; return false; } return err.failedAttempts < 5; });

    for (;;) {
      let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).select().limit(PAGE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      const now = admin.firestore.Timestamp.now();
      for (const u of snap.docs) {
        writer.create(db.collection('notifications').doc(`announce_${a.id}_${u.id}`), {
          recipientUid: u.id,
          type: 'feature_announcement',
          actorUid: 'official', actorName: 'MindShift Books', actorPhoto: `${PUBLIC_SITE_URL}/MINDSHIFT.jpg`, actorUsername: 'official',
          title: a.title, message: a.message,
          ctaLabel: a.ctaLabel || '', ctaUrl: a.ctaUrl || '',
          announcementId: a.id,
          read: false, createdAt: now, lastAt: now
        }).then(() => { sent++; }).catch(() => {});
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < PAGE) break;
    }
    await writer.close();   // waits for every queued write to finish

    await stateRef.set({ done: true, doneAt: admin.firestore.Timestamp.now(), sent, alreadyHad: skipped }, { merge: true });
    console.log(`[announcements] "${a.id}" delivered: ${sent} new, ${skipped} already had it`);
  } catch (err) {
    // Not marked done, so the next boot picks up where this one stopped.
    console.error(`[announcements] "${a.id}" failed`, err);
  }
}

async function runAnnouncements() {
  for (const a of ANNOUNCEMENTS) await runAnnouncementBroadcast(a);
}

if (db) {
  // Small delay so boot/health checks finish first, then fire-and-forget.
  setTimeout(() => { runAnnouncements(); }, 15 * 1000);
}


// ══ MUTED CREATORS — Content Regulation v1 ═══════════════════════════════════════════════════════════
// A muted creator's content is left out of recommendation surfaces (For You, timelines, suggestions, reels) for people who don't
// follow them. Profiles, direct links, search and the Following feed are untouched.
// The list lives in server memory: page loads cost ZERO Firestore reads. Firestore is touched only to save a change (1 write + 1 log write
// per mute/unmute) and once at boot (1 read). Open pages get changes pushed instantly over Server-Sent Events from this server.
let MUTED = new Map();                 // uid -> { name, username, photo, reason, at, by }
let MUTED_AT = 0, MUTED_READY = false, _mutedLoading = null;
const MUTED_SSE = new Set();
const MUTED_SSE_MAX = 4000;            // past this, new pages fall back to polling instead of holding a connection
const MUTED_UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
function mutedPayload() { return { uids: Array.from(MUTED.keys()), at: MUTED_AT, ready: MUTED_READY }; }
function mutedBroadcast() {
  const msg = 'data: ' + JSON.stringify(mutedPayload()) + '\n\n';
  MUTED_SSE.forEach(r => { try { r.write(msg); } catch (e) { MUTED_SSE.delete(r); } });
}
async function loadMutedCreators() {
  if (!db) return;
  try {
    const snap = await db.collection('meta').doc('mutedCreators').get();
    const c = (snap.exists && snap.get('creators')) || {};
    MUTED = new Map(Object.entries(c));
    MUTED_AT = Number(snap.exists && snap.get('at')) || Date.now();
    MUTED_READY = true;
  } catch (e) { console.warn('[muted-creators] load failed', e && e.message || e); }   // stays not-ready: pages retry, nobody is "unmuted" by accident
}
async function persistMuted(action, uid, extra) {
  MUTED_AT = Date.now();
  await db.collection('meta').doc('mutedCreators').set({ creators: Object.fromEntries(MUTED), at: MUTED_AT });
  db.collection('moderationLog').add(Object.assign({ type: 'feed-mute', action, uid, at: admin.firestore.Timestamp.now(), by: 'admin' }, extra || {})).catch(() => {});
}
setTimeout(loadMutedCreators, 1500).unref();

app.get('/api/muted-creators', async (req, res) => {
  if (!MUTED_READY) {
    try { if (!_mutedLoading) _mutedLoading = loadMutedCreators().finally(() => { _mutedLoading = null; }); await Promise.race([_mutedLoading, new Promise(r => setTimeout(r, 6000))]); } catch (e) {}
  }
  res.set('Cache-Control', 'no-store');
  res.json(mutedPayload());
});
app.get('/api/muted-creators/stream', (req, res) => {
  if (MUTED_SSE.size >= MUTED_SSE_MAX) return res.status(503).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  if (res.flushHeaders) res.flushHeaders();
  res.write('retry: 4000\n\n');
  res.write('data: ' + JSON.stringify(mutedPayload()) + '\n\n');
  MUTED_SSE.add(res);
  const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (e) {} }, 25000);
  req.on('close', () => { clearInterval(hb); MUTED_SSE.delete(res); });
});

app.get('/api/admin/mute/list', requireAdminApi, async (req, res) => {
  if (!MUTED_READY) await loadMutedCreators();
  const rows = Array.from(MUTED.entries()).map(([uid, v]) => Object.assign({ uid }, v)).sort((a, b) => (b.at || 0) - (a.at || 0));
  res.set('Cache-Control', 'no-store');
  res.json({ ready: MUTED_READY, creators: rows });
});
app.get('/api/admin/mute/search', requireAdminApi, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return res.json({ users: [] });
    const lower = q.toLowerCase();
    const tries = [['username', lower.replace(/^@/, '')], ['name', q], ['email', lower]];
    const snaps = await Promise.all(tries.map(([f, v]) =>
      db.collection('users').where(f, '>=', v).where(f, '<=', v + '\uf8ff').select('name', 'username', 'photo', 'email').limit(15).get().catch(() => null)));
    const seen = new Set(), users = [];
    snaps.forEach(s => s && s.docs.forEach(d => {
      if (seen.has(d.id)) return; seen.add(d.id);
      const u = d.data() || {};
      users.push({ uid: d.id, name: String(u.name || '').slice(0, 80), username: String(u.username || '').slice(0, 40), photo: String(u.photo || ''), email: String(u.email || '').slice(0, 120), muted: MUTED.has(d.id) });
    }));
    res.json({ users: users.slice(0, 30) });
  } catch (e) { console.warn('/api/admin/mute/search failed', e && e.message || e); res.status(500).json({ error: 'Search failed.' }); }
});
app.post('/api/admin/mute/:uid', requireAdminApi, async (req, res) => {
  const uid = String(req.params.uid || '');
  if (!MUTED_UID_RE.test(uid) || uid === 'official') return res.status(400).json({ error: 'That account can’t be muted.' });
  if (!MUTED_READY) await loadMutedCreators();
  if (!MUTED_READY) return res.status(503).json({ error: 'Mute list isn’t loaded yet — try again in a moment.' });
  const prev = MUTED.get(uid);
  try {
    let u = {};
    try { const d = await db.collection('users').doc(uid).get(); u = d.exists ? (d.data() || {}) : {}; } catch (e) {}
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);
    MUTED.set(uid, { name: String(u.name || '').slice(0, 80), username: String(u.username || '').slice(0, 40), photo: String(u.photo || ''), reason, at: Date.now(), by: 'admin' });
    await persistMuted('mute', uid, { reason });
    mutedBroadcast();
    res.json({ ok: true, creator: Object.assign({ uid }, MUTED.get(uid)) });
  } catch (e) {
    if (prev) MUTED.set(uid, prev); else MUTED.delete(uid);
    console.warn('mute failed', e && e.message || e); res.status(500).json({ error: 'Couldn’t save the mute.' });
  }
});
app.post('/api/admin/unmute/:uid', requireAdminApi, async (req, res) => {
  const uid = String(req.params.uid || '');
  if (!MUTED_UID_RE.test(uid)) return res.status(400).json({ error: 'Bad uid.' });
  if (!MUTED_READY) await loadMutedCreators();
  if (!MUTED_READY) return res.status(503).json({ error: 'Mute list isn’t loaded yet — try again in a moment.' });
  const prev = MUTED.get(uid);
  if (!prev) return res.json({ ok: true });
  try {
    MUTED.delete(uid);
    await persistMuted('unmute', uid);
    mutedBroadcast();
    res.json({ ok: true });
  } catch (e) { MUTED.set(uid, prev); console.warn('unmute failed', e && e.message || e); res.status(500).json({ error: 'Couldn’t save the unmute.' }); }
});
// ══ end MUTED CREATORS ══════════════════════════════════════════════════════════════════════════════

// 404 handler — must be last, after all other routes
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});


// ── One-time rename: users/{uid}.foundingCreator  ->  users/{uid}.creatorBadge ───────────────────
// Copies the badge record to the new field name for every user who has one. The OLD field is left in
// place (so rolling back is just redeploying the previous version). Idempotent: only copies where the
// new field doesn't exist yet. Reads only badge holders (orderBy on the old field skips everyone else),
// so it costs about one read per badge holder. Guarded by meta/creatorBadgeFieldRename.
async function runCreatorBadgeFieldRename() {
  if (!db) return;
  const flagRef = db.collection('meta').doc('creatorBadgeFieldRename');
  const flag = await flagRef.get();
  if (flag.exists && flag.data().done) return;
  let scanned = 0, copied = 0, last = null;
  for (;;) {
    let q = db.collection('users').orderBy('foundingCreator.status').limit(300);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    const batch = db.batch();
    let inBatch = 0;
    snap.docs.forEach(d => {
      scanned++;
      const old = d.get('foundingCreator');
      if (old && d.get('creatorBadge') === undefined) { batch.update(d.ref, { creatorBadge: old }); inBatch++; }
    });
    if (inBatch) { await batch.commit(); copied += inBatch; }
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < 300) break;
  }
  await flagRef.set({ done: true, scanned, copied, at: admin.firestore.Timestamp.now() }, { merge: true });
  console.log(`[creator-badge] field rename done: scanned ${scanned}, copied ${copied}`);
}

// SPA fallback for index.html
app.get('*', (req, res, next) => {
  if (req.method === 'GET' && req.headers.accept && req.headers.accept.indexOf('text/html') !== -1) {
    const p = req.path || '';
    if (p.startsWith('/api') || p.startsWith('/files') || p.startsWith('/images') || p.startsWith('/dl/')) return next();
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  return next();
});

// Run the one-time field rename BEFORE taking traffic (capped at 90s so a slow/failed run can never keep
// the site down; it just retries on the next boot).
const creatorBadgeRename = runCreatorBadgeFieldRename().catch(err => console.error('[creator-badge] field rename failed, will retry next boot:', err));


Promise.race([creatorBadgeRename, new Promise(r => setTimeout(r, 90000))]).then(() => app.listen(PORT, () => {
  console.log(`MindShift Books server running on port ${PORT}`);
  console.log(`Serving static: ${path.join(__dirname,'public')} and ${path.join(__dirname,'files')}`);

  // Pre-warm the free-eBooks cache right after boot — see
  // ./server/bookstore.js's warmupFreeEbooksCache for what this actually
  // does and why (otherwise the first visitor to any category besides
  // "All" eats a slow live Gutendex round-trip).
  bookstoreRouter.warmupFreeEbooksCache();
  // ...and get every free eBook's download ready in the background (see warmupDownloads).
  if (bookstoreRouter.warmupDownloads) bookstoreRouter.warmupDownloads().catch(() => {});
}));
