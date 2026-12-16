// public/main.js
// Loads products from server (/api/products)

// ── bfcache guard ────────────────────────────────────────────────────
// Mobile browsers often restore a page from the back/forward cache on
// back/forward nav instead of reloading it — you get back the exact frozen
// DOM/JS state from the moment you left (mid-fetch, stuck skeletons, stale
// auth state). None of our data fetches or Firebase listeners re-fire on
// that kind of restore, so the page just sits there looking "static".
// Forcing a real reload when a persisted (bfcache) restore is detected
// makes every page re-run its scripts fresh, same as a normal page load.
window.addEventListener('pageshow', function (event) {
  if (event.persisted) {
    window.location.reload();
  }
});

// ── First-party page-view tracking (no third-party pixels/cookies) ─────────
// Fires once per page load to /api/track. No IP, no cookies, no cross-site
// identifiers — just type + path + which book (if any). Powers the admin
// dashboard's view counts.
(function trackPageView() {
  try {
    const path = location.pathname;
    const params = new URLSearchParams(location.search);
    let type = 'page';
    if (path === '/' || path === '/index') type = 'home';
    else if (path === '/review') type = 'review';

    const payload = JSON.stringify({
      type,
      path,
      productId: params.get('id') || null,
      ref: document.referrer || null
    });

    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/track', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
    }
  } catch (e) { /* analytics must never break the page */ }
})();

// FIREBASE CONFIG
const firebaseConfig = {
  apiKey: "AIzaSyDTn70s1_uIiSOR6lPLY_nKh8Ff1FViFCs",
  authDomain: "mindshiftbooks-c4451.firebaseapp.com",
  projectId: "mindshiftbooks-c4451",
  storageBucket: "mindshiftbooks-c4451.firebasestorage.app",
  messagingSenderId: "388697987853",
  appId: "1:388697987853:web:f023df9412c22285012e44",
  measurementId: "G-CHPJDQ4W08"
};
firebase.initializeApp(firebaseConfig);
// firebase.firestore() used to be initialized here too, but nothing in this
// file (or auth.js) ever queries it — the bookstore gets its data from
// /api/products, not a client-side Firestore read. Removed along with the
// firestore-compat.js script tag in books.html/all-books.html: it was a
// full extra SDK download+parse+exec sitting in front of fetchProducts()
// for zero benefit.

// Runtime config
let PAYSTACK_PUBLIC_KEY = null;
let PUBLIC_PDF_URL = null;
let PAYSTACK_READY = false;
let PRODUCTS = []; // fetched from server

// Wishlist state — declared here (ahead of fetchProducts()/renderProducts())
// on purpose. fetchProducts() below can call renderProducts() synchronously
// (see its cached-data branch) whenever there's a warm localStorage product
// cache, i.e. on basically any return visit — and renderProducts() reaches
// isInWishlist()/wishlistIds through productCardInner(). Since these are
// `let` bindings, declaring them further down the file used to leave them
// in the temporal dead zone during that synchronous call, throwing
// "Cannot access 'wishlistIds' before initialization" on exactly the
// return-visit case. The functions that use them are function declarations
// (fully hoisted), so only the variables themselves needed to move.
let wishlistIds = [];
let wishlistFetched = false; // true once fetchWishlist() has resolved at least once for the current session

async function initConfigAndPaystack() {
  try {
    const res = await fetch('/config');
    const cfg = await res.json();
    PAYSTACK_PUBLIC_KEY = cfg.paystackPublicKey || null;
    PUBLIC_PDF_URL = cfg.publicPdfUrl || null;

    if (!window.PaystackPop) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://js.paystack.co/v1/inline.js';
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('Failed to load Paystack inline script'));
        document.head.appendChild(s);
      });
    }
    PAYSTACK_READY = true;
  } catch (e) {
    console.warn('config init failed', e);
  }
}
initConfigAndPaystack();

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const open = sidebar.getAttribute('data-open') === 'true';
  sidebar.setAttribute('data-open', open ? 'false' : 'true');
  sidebar.style.left = open ? '-300px' : '0px';
  sidebar.setAttribute('aria-hidden', open ? 'true' : 'false');
}
function openMyOrders(){ window.location.href = '/my-order'; }
function openContact(){ showToast('Contact us: contact@mindshiftbooks.shop', 'info', 6000); }
function followYoutube(){ window.open('https://www.youtube.com/@MindShift_Books', '_blank'); }

// Fetch products from server
// ── Product list cache (stale-while-revalidate) ──────────────────────
const PRODUCTS_CACHE_KEY = 'ms_products_cache';
const PRODUCTS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function getCachedProducts() {
  try {
    const raw = localStorage.getItem(PRODUCTS_CACHE_KEY);
    if (!raw) return null;
    const { ts, data } = JSON.parse(raw);
    if (Date.now() - ts > PRODUCTS_CACHE_TTL) return null; // expired
    return data;
  } catch(e) { return null; }
}

function setCachedProducts(data) {
  try {
    localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
  } catch(e) {}
}

async function fetchProducts() {
  // 1. Show cached data immediately if available — no spinner
  const cached = getCachedProducts();
  if (cached && cached.length) {
    PRODUCTS = cached;
    window.MSB_PRODUCTS = PRODUCTS;
    window.dispatchEvent(new CustomEvent('msb-products-ready'));
    renderProducts();
  }

  // 2. Always fetch fresh in background
  try {
    const res = await fetch('/api/products');
    const j = await res.json();
    const fresh = (j && j.products) ? j.products : [];
    // Only re-render if data actually changed
    if (JSON.stringify(fresh) !== JSON.stringify(PRODUCTS)) {
      PRODUCTS = fresh;
      window.MSB_PRODUCTS = PRODUCTS;
      window.dispatchEvent(new CustomEvent('msb-products-ready'));
      renderProducts();
    }
    setCachedProducts(fresh);
  } catch (e) {
    // If fetch fails but we already rendered from cache, stay silent
    if (!PRODUCTS.length) {
      console.error('Failed to fetch products', e);
      const el = document.getElementById('productGrid');
      if (el) el.innerHTML = '<div style="padding:20px;">Failed to load products.</div>';
    }
  }
}

// safe escape for HTML content
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Displays a naira amount in the visitor's chosen currency (₦, or ≈ $ when
// they're viewing in dollars). Display only — checkout always charges in NGN.
// currency.js loads before this file; the fallback keeps pages working without it.
// opts: { exact: true } converts to the cent (for vouchers); { plain: true } drops the leading "≈ ".
function money(ngn, opts) {
  const n = Number(ngn) || 0;
  const usd = window.MSBCurrency && window.MSBCurrency.get() === 'USD';
  if (!n) return usd ? '$0.00' : '₦0';
  if (usd) return window.MSBCurrency.fmt(n, opts);
  return `₦${n.toLocaleString()}`;
}

// helper to format price — prefers NGN fixed price, falls back to USD
function formatPrice(p) {
  if (p.priceNGN) return money(p.priceNGN);
  if (p.priceUSD) return `$${Number(p.priceUSD).toFixed(2)}`;
  return '';
}

// ── Platform category tagging for the bookstore ─────────────────────
// Maps each book's server-side `genre` string (see server/bookstore.js)
// onto one of the platform-wide content categories defined in
// article-categories.js (window.MSB_CATEGORIES) so the same "Mindset /
// Money / Productivity…" pills used in onboarding and articles.html can
// also filter the bookstore. Book genres are a different, smaller
// vocabulary than article categories, so this is a many-to-one mapping —
// add a line here whenever a new genre shows up in bookstore.js.
const GENRE_TO_MSB_CAT = {
  'Personal Development': 'MINDSET',
  'Psychology': 'MINDSET',
  'Business & Marketing': 'CAREER',
  'Personal Finance': 'MONEY',
  'Faith & Spirituality': 'PURPOSE',
  'Self-Help & Productivity': 'PRODUCTIVITY'
};
function genreToMsbCat(genre) {
  if (GENRE_TO_MSB_CAT[genre]) return GENRE_TO_MSB_CAT[genre];
  // A book whose genre IS a platform category (exact label or code from
  // article-categories.js) maps straight to it, no line above needed.
  const hit = (window.MSB_CATEGORIES || []).find(c => c.label === genre || c.code === genre);
  return hit ? hit.code : null;
}
window.genreToMsbCat = genreToMsbCat;
// Small accent colors per category, used for the genre tag chip on cards.
const MSB_CAT_TAG_COLOR = {
  MINDSET: '#4f46e5', MONEY: '#059669', PRODUCTIVITY: '#d97706',
  RELATIONSHIPS: '#e11d48', HEALTH: '#0d9488', CAREER: '#0284c7',
  EDUCATION: '#7c3aed', PURPOSE: '#7c2d92', REFLECTIVE: '#475569', FICTION: '#be123c'
};
const MSB_CAT_CHIP_TEXT = {
  MINDSET: 'Mindset', MONEY: 'Money', PRODUCTIVITY: 'Productivity',
  RELATIONSHIPS: 'Relationships', HEALTH: 'Health', CAREER: 'Career',
  EDUCATION: 'Education', PURPOSE: 'Purpose', REFLECTIVE: 'Reflective', FICTION: 'Fiction'
};
function genreTagHtml(genre) {
  if (!genre) return '';
  const cat = genreToMsbCat(genre);
  const color = MSB_CAT_TAG_COLOR[cat] || '#475569';
  // Genres that are full platform category names are long; the chip shows the short form.
  const isPlatformLabel = (window.MSB_CATEGORIES || []).some(c => c.label === genre);
  const text = (isPlatformLabel && MSB_CAT_CHIP_TEXT[cat]) || genre;
  return `<span class="card-genre-tag" style="--tag-color:${color}">${escapeHtml(text)}</span>`;
}

// ── Category pill filtering (books.html only — bar is injected there) ──
// Hides/shows book cards whose mapped category doesn't match the active
// pill, and hides a whole swiper section if none of its cards match. The
// Free eBooks swiper is intentionally left alone: its items come from
// Gutendex subjects, a different vocabulary that doesn't map onto
// MSB_CATEGORIES, so it always stays visible regardless of the filter.
window.__msbActiveCat = 'ALL';
function applyMsbCategoryFilter(code) {
  window.__msbActiveCat = code || 'ALL';
  const active = window.__msbActiveCat;
  const cards = document.querySelectorAll('#ourBooksGrid .our-book-item, #ourBooksGrid2 .our-book-item, #featuredGrid1 .swiper-card, #featuredGrid2 .swiper-card, #featuredGrid3 .swiper-card, #categoryShelves .swiper-card');
  cards.forEach(card => {
    const match = active === 'ALL' || card.dataset.msbCat === active;
    card.style.display = match ? '' : 'none';
  });
  // Category shelves: filtered -> only that category's shelf. Unfiltered -> every shelf except the "thin" ones (a single book).
  document.querySelectorAll('#categoryShelves .cat-shelf').forEach(sec => {
    const thin = sec.dataset.thin === '1';
    sec.style.display = active === 'ALL' ? (thin ? 'none' : '') : (sec.dataset.cat === active ? '' : 'none');
    const t = sec.querySelector('.swiper-track'); if (t && window.updateSwiperArrows) window.updateSwiperArrows(t);
  });
  ['ourBooksSection', 'ourBooksSection2', 'featuredSection', 'featuredSection2', 'featuredSection3'].forEach(id => {
    const sec = document.getElementById(id);
    if (!sec) return;
    const track = sec.querySelector('.swiper-track, .product-grid');
    if (!track || !track.children.length) return; // still loading — leave as-is
    const anyVisible = Array.from(track.children).some(c => c.style.display !== 'none');
    sec.style.display = anyVisible ? '' : 'none';
    if (track.classList.contains('swiper-track') && window.updateSwiperArrows) window.updateSwiperArrows(track);
  });
}
window.applyMsbCategoryFilter = applyMsbCategoryFilter;

// ── Toast notification system ────────────────────────────────────────
function showToast(msg, type = 'info', duration = 4000) {
  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    document.body.appendChild(container);
  }
  // Clean stroke icons (matching the SVG icon style used across the rest of
  // the site) inside a small gradient circle badge, instead of emoji inside
  // a flat white card — see the CSS comment above .toast for why this changed.
  const icons = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    error:   '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info:    '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
  };
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || icons.info}</span>
    <span class="toast-msg">${msg}</span>
    <button class="toast-close" onclick="this.closest('.toast').remove()" aria-label="Dismiss">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('hiding');
    setTimeout(() => toast.remove(), 260);
  }, duration);
}

// Heart icon markup used for every wishlist toggle button (card + review page)
function wishlistHeartSvg(filled) {
  return `<svg viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>`;
}

function wishlistToggleButton(productId, opts) {
  opts = opts || {};
  const inList = isInWishlist(productId);
  const cls = opts.cardOverlay ? 'wishlist-heart-btn' : 'btn wishlist-inline-btn';
  return `
    <button type="button" class="${cls}${inList ? ' active' : ''}" data-action="toggle-wishlist" data-product-id="${escapeHtml(productId || '')}" aria-pressed="${inList}" aria-label="${inList ? 'Remove from wishlist' : 'Add to wishlist'}">
      ${wishlistHeartSvg(inList)}
      ${opts.cardOverlay ? '' : `<span class="wishlist-inline-label">${inList ? 'In Wishlist' : 'Add to Wishlist'}</span>`}
    </button>
  `;
}

// Build the inner HTML for a single product card
// "Ends today" / "Ends tomorrow" / "Ends in 3 days" / "Ends 20 Dec" for a discount's end time (ms). '' when there is none.
function saleEndsText(ms) {
  ms = Number(ms); if (!ms) return '';
  const left = ms - Date.now(); if (left <= 0) return '';
  const days = Math.ceil(left / 86400000);
  if (left < 86400000) return 'Sale ends today';
  if (days === 1) return 'Sale ends tomorrow';
  if (days <= 7) return `Sale ends in ${days} days`;
  return 'Sale ends ' + new Date(ms).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
}
window.saleEndsText = saleEndsText;

// Price, crossed-out list price, "% OFF" and (when the author set one) when the sale ends. Wraps instead of squeezing.
function priceBlockHtml(p, shelf) {
  const price = formatPrice(p);
  const orig = p.originalPriceNGN ? money(p.originalPriceNGN) : null;
  const pct = (p.originalPriceNGN && p.priceNGN) ? Math.round((1 - p.priceNGN / p.originalPriceNGN) * 100) : null;
  const ends = saleEndsText(p.discountEndsAt);
  return `
    <div class="card-price-block${shelf ? ' card-price-block--shelf' : ''}">
      <div class="card-price">${price}</div>
      ${(orig || pct) ? `<div class="card-price-subrow">${orig ? `<span class="card-price-old">${orig}</span>` : ''}${pct ? `<span class="card-discount-badge">${pct}% OFF</span>` : ''}</div>` : ''}
      ${ends ? `<div class="card-price-ends">${escapeHtml(ends)}</div>` : ''}
    </div>`;
}

// Small "Trending" / "New" badge for the top-left of a cover. Trending (top 5 overall, last 7 days) wins over New.
function cardBadgeHtml(p) {
  if (p.trendingRank && p.trendingRank <= 5 && p.trendingScore > 0) return '<span class="card-badge card-badge--hot">Trending</span>';
  if (p.isNew) return '<span class="card-badge card-badge--new">New</span>';
  return '';
}

// A buyable book (yours, or an author's) drawn as a compact shelf card: price + add-to-cart instead of "Find on Amazon".
function shelfBuyCard(p) {
  return `
    <div class="card-cover-wrap" data-product-id="${escapeHtml(p.id || '')}" data-action="review" style="cursor:pointer;">
      <img src="${escapeHtml(p.coverMd || p.cover || '')}"${p.coverSm ? ` srcset="${escapeHtml(p.coverSm)} 360w, ${escapeHtml(p.coverMd || p.coverSm)} 720w" sizes="(min-width:700px) 220px, 46vw"` : ''} class="ebook-cover" alt="${escapeHtml(p.title || 'ebook')}" decoding="async" loading="lazy"/>
      ${cardBadgeHtml(p)}
      ${wishlistToggleButton(p.id, { cardOverlay: true })}
    </div>
    <div class="card-meta-row">${genreTagHtml(p.genre)}</div>
    <div class="title">${escapeHtml(p.title || '')}</div>
    <div class="card-author">${escapeHtml(p.author || '')}</div>
    ${priceBlockHtml(p, true)}
    <div class="card-actions button-group" style="width:100%;margin-top:auto;">
      <button class="btn review-btn" data-product-id="${escapeHtml(p.id || '')}" data-action="review">Details</button>
      ${cartToggleButton(p.id)}
    </div>
  `;
}

// mode: 'our' = the New Releases row, 'shelf' = a swiper shelf, anything else = grids/search.
function productCardInner(p, mode) {
  const buyable = p.category === 'ours' || p.source === 'author';
  const isFeatured = !buyable;
  if (buyable && (mode === 'shelf' || (mode !== 'our' && p.category !== 'ours'))) return shelfBuyCard(p);

  if (isFeatured) {
    // Recommended read — compact grid card with container
    return `
      <div class="card-cover-wrap" data-product-id="${escapeHtml(p.id || '')}" data-action="review" style="cursor:pointer;">
        <img src="${escapeHtml(p.coverMd || p.cover || '')}"${p.coverSm ? ` srcset="${escapeHtml(p.coverSm)} 360w, ${escapeHtml(p.coverMd || p.coverSm)} 720w" sizes="(min-width:700px) 220px, 46vw"` : ''} class="ebook-cover" alt="${escapeHtml(p.title || 'ebook')}" decoding="async" loading="lazy"/>
        ${cardBadgeHtml(p)}
        ${wishlistToggleButton(p.id, { cardOverlay: true })}
      </div>
      <div class="card-meta-row">
        ${genreTagHtml(p.genre)}
        ${p.pages ? `<span class="card-pages">${escapeHtml(String(p.pages))} pages</span>` : ''}
      </div>
      <div class="title">${escapeHtml(p.title || '')}</div>
      <div class="card-author">${escapeHtml(p.author || '')}</div>
      <div class="card-actions button-group" style="width:100%;margin-top:auto;">
        <button class="btn review-btn" data-product-id="${escapeHtml(p.id || '')}" data-action="review">Details</button>
        <a class="btn buy-btn find-on-amazon-btn" href="${escapeHtml(p.externalUrl || '#')}" target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" style="vertical-align:-2px;margin-right:4px;"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
          <span class="amz-label">Find on Amazon</span>
        </a>
      </div>
    `;
  }

  // Our book — no container, just cover + content below
  const price = formatPrice(p);
  const orig = p.originalPriceNGN ? money(p.originalPriceNGN) : null;
  const pct  = (p.originalPriceNGN && p.priceNGN) ? Math.round((1 - p.priceNGN / p.originalPriceNGN) * 100) : null;

  return `
    <div class="our-spotlight-head">
      <h3>What Readers Are Loving</h3>
    </div>
    <div class="card-cover-wrap" data-product-id="${escapeHtml(p.id || '')}" data-action="review" style="cursor:pointer;">
      <img src="${escapeHtml(p.coverMd || p.cover || '')}"${p.coverSm ? ` srcset="${escapeHtml(p.coverSm)} 360w, ${escapeHtml(p.coverMd || p.coverSm)} 720w" sizes="(min-width:700px) 240px, 60vw"` : ''} class="our-cover" alt="${escapeHtml(p.title || 'ebook')}" decoding="async" loading="lazy"/>
      ${cardBadgeHtml(p)}
        ${wishlistToggleButton(p.id, { cardOverlay: true })}
    </div>
    <div class="our-title" data-product-id="${escapeHtml(p.id || '')}" data-action="review" style="cursor:pointer;">${escapeHtml(p.title || '')}</div>
    ${priceBlockHtml(p, false)}
    <div class="our-actions">
      <button class="btn review-btn" data-product-id="${escapeHtml(p.id || '')}" data-action="review">Details</button>
      ${cartToggleButton(p.id)}
    </div>
  `;
}

// Cart icon markup used for the round add/remove-from-cart button on cards
function cartIconSvg() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>`;
}

function cartToggleButton(productId) {
  const inCart = getCart().includes(productId);
  return `
    <button type="button" class="cart-icon-btn${inCart ? ' active' : ''}" data-action="toggle-cart" data-product-id="${escapeHtml(productId || '')}" aria-pressed="${inCart}" aria-label="${inCart ? 'Remove from cart' : 'Add to cart'}">
      ${cartIconSvg()}
    </button>
  `;
}

// Render a list of products into a given grid element
function renderGrid(grid, list, emptyMessage) {
  if (!grid) return;
  grid.innerHTML = '';
  if (!list.length) {
    grid.innerHTML = `<div class="center" style="grid-column:1/-1;padding:24px;"><div class="muted">${emptyMessage || 'No books available.'}</div></div>`;
    return;
  }
  const isOurBooks = grid.id === 'ourBooksGrid' || grid.id === 'ourBooksGrid2';
  const isSwiper = grid.classList.contains('swiper-track');
  list.forEach(p => {
    const card = document.createElement('div');
    card.className = isOurBooks ? 'our-book-item' : (isSwiper ? 'swiper-card' : 'product-card');
    card.dataset.msbCat = genreToMsbCat(p.genre) || '';
    card.innerHTML = productCardInner(p, isOurBooks ? 'our' : (isSwiper ? 'shelf' : 'grid'));
    grid.appendChild(card);
  });
  if (isSwiper) updateSwiperArrows(grid);
}

// ── "Recommended Reads" swiper controls (works across every swiper-wrap on the page) ──
function updateSwiperArrows(track) {
  const wrap = track.closest('.swiper-wrap');
  if (!wrap) return;
  const prevBtn = wrap.querySelector('[data-swiper-prev]');
  const nextBtn = wrap.querySelector('[data-swiper-next]');
  if (!prevBtn || !nextBtn) return;
  const maxScroll = track.scrollWidth - track.clientWidth - 2;
  prevBtn.classList.toggle('is-hidden', track.scrollLeft <= 4);
  nextBtn.classList.toggle('is-hidden', track.scrollLeft >= maxScroll);
}

// Wires one swiper (arrows + scroll) — also used for the category shelves, which are built after page load.
function wireSwiperWrap(wrap) {
  if (!wrap || wrap.dataset.wired) return;
  const track = wrap.querySelector('.swiper-track');
  const prevBtn = wrap.querySelector('[data-swiper-prev]');
  const nextBtn = wrap.querySelector('[data-swiper-next]');
  if (!track || !prevBtn || !nextBtn) return;
  wrap.dataset.wired = '1';

  const stepSize = () => {
    const card = track.querySelector('.swiper-card, .our-book-item');
    if (!card) return track.clientWidth;
    const style = getComputedStyle(track);
    const gap = parseFloat(style.columnGap || style.gap || '12');
    return card.getBoundingClientRect().width + gap;
  };

  nextBtn.addEventListener('click', () => {
    track.scrollBy({ left: stepSize() * 2, behavior: 'smooth' });
  });
  prevBtn.addEventListener('click', () => {
    track.scrollBy({ left: -stepSize() * 2, behavior: 'smooth' });
  });
  track.addEventListener('scroll', () => updateSwiperArrows(track), { passive: true });
  window.addEventListener('resize', () => updateSwiperArrows(track));
}
window.wireSwiperWrap = wireSwiperWrap;
document.addEventListener('DOMContentLoaded', () => { document.querySelectorAll('.swiper-wrap').forEach(wireSwiperWrap); });

// Keeps the free-eBook wishlist hearts (saved as "fe:<id>") in step with the
// account's wishlist — runs after render and whenever the wishlist changes.
function syncFeHearts() {
  document.querySelectorAll('.fe-top-heart, .fe-row-heart, .fe-card-heart, .fe-wish-btn').forEach(btn => {
    const on = isInWishlist(btn.getAttribute('data-product-id'));
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Remove from wishlist' : 'Add to wishlist');
    const lbl = btn.querySelector('.fe-wish-label');
    if (lbl) lbl.textContent = on ? 'In your Wishlist' : 'Save to Wishlist';
  });
}
window.syncFeHearts = syncFeHearts;
window.addEventListener('msb-wishlist-changed', syncFeHearts);
document.addEventListener('DOMContentLoaded', syncFeHearts);

// ── "Free eBooks" swiper on the homepage — pulls the current top/trending
// titles (Gutendex's default ordering is by download_count, so "all,
// startIndex 0" already surfaces the most-read public-domain books first).
// Cards link straight to /read/:id (our own on-domain reader) since there's
// no detail drawer on this page — that lives on /free-ebooks.

// "Top Free" layout (Apple-Books style): columns of 3 ranked rows —
// small cover, rank number, title, author. Columns swipe sideways.
function topFreeHtml(items) {
  var list = (items || []).slice(0, 15), cols = '';
  for (var i = 0; i < list.length; i += 3) {
    var rows = '';
    list.slice(i, i + 3).forEach(function (b, k) {
      rows += '<div class="fe-top-row" role="button" tabindex="0" data-fe-detail="' + escapeHtml(b.id) + '" data-fe-title="' + escapeHtml(b.title) + '">' +
        '<img class="fe-top-cover" src="' + escapeHtml(b.cover || '') + '" alt="" loading="lazy" onerror="this.onerror=null;this.src=\'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==\'">' +
        '<span class="fe-top-rank">' + (i + k + 1) + '</span>' +
        '<div class="fe-top-info"><div class="fe-top-title">' + escapeHtml(b.title) + '</div>' +
        '<div class="fe-top-author">' + escapeHtml(b.author || '') + '</div>' +
        '<div class="fe-top-meta"><span class="fe-top-free">FREE</span>' + (b.tag ? '<span class="fe-top-tag">' + escapeHtml(b.tag) + '</span>' : '') + '</div></div>' +
        '<button type="button" class="fe-top-heart" data-action="toggle-wishlist" data-product-id="fe:' + escapeHtml(b.id) + '" aria-pressed="false" aria-label="Add to wishlist"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg></button></div>';
    });
    cols += '<div class="fe-top-col">' + rows + '</div>';
  }
  return cols;
}

async function loadFreeEbooksSwiper() {
  const track = document.getElementById('freeEbooksGrid');
  const section = document.getElementById('freeEbooksSection');
  if (!track) return;
  // The inline loader at the top of index.html already fetches this as
  // early as possible (before this script even runs) — skip if it succeeded.
  if (window.__feHomeSwiper && window.__feHomeSwiper.done) return;

  // Same timeout-then-fallback pattern as the inline loader in index.html —
  // a rotated topic's cache is only warm once someone's requested it this
  // hour, so give it a short window before falling back to the default
  // topic (startIndex=0), which stays warm from constant traffic elsewhere.
  function fetchJson(url, timeoutMs) {
    const controller = ('AbortController' in window) ? new AbortController() : null;
    const opts = controller ? { signal: controller.signal } : {};
    const req = fetch(url, opts).then(res => { if (!res.ok) throw new Error('fetch failed'); return res.json(); });
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => { if (controller) controller.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    return Promise.race([req, timeout]).then(
      data => { clearTimeout(timeoutId); return data; },
      err => { clearTimeout(timeoutId); throw err; }
    );
  }

  try {
    const hourBucket = Math.floor(Date.now() / (60 * 60 * 1000)) % 11;
    const startIndex = hourBucket * 20;
    let data;
    try {
      data = await fetchJson('/api/free-ebooks?category=all&startIndex=' + startIndex, 1500);
    } catch (e) {
      data = await fetchJson('/api/free-ebooks?category=all&startIndex=0', 5000);
    }
    const items = (data.items || []).slice(0, 15);
    if (!items.length) {
      if (section) section.style.display = 'none';
      return;
    }
    track.innerHTML = topFreeHtml(items);
    syncFeHearts();
    if (typeof updateSwiperArrows === 'function') updateSwiperArrows(track);
  } catch (e) {
    console.error('Failed to load free eBooks swiper', e);
    if (section) section.style.display = 'none';
  }
}
document.addEventListener('DOMContentLoaded', loadFreeEbooksSwiper);

// ── Free eBook detail drawer — shared by the homepage swiper and, in its
// own copy, by /free-ebooks.html. Opens on any [data-fe-detail] click.
// Signed-out visitors get a sign-up/log-in prompt in the same sheet instead
// of the book's description and a Read button they can't use yet. ──
(function wireFreeEbookDrawer() {
  const modal = document.getElementById('feModal');
  if (!modal) return; // not on this page
  const modalClose = document.getElementById('feModalClose');
  const modalTop = document.getElementById('feModalTop');
  const modalCover = document.getElementById('feModalCover');
  const modalTitle = document.getElementById('feModalTitle');
  const modalAuthor = document.getElementById('feModalAuthor');
  const modalMeta = document.getElementById('feModalMeta');
  const modalDesc = document.getElementById('feModalDesc');
  const modalActions = document.getElementById('feModalActions');
  const modalNote = document.getElementById('feModalNote');
  const modalReadBtn = document.getElementById('feModalReadBtn');
  const modalWishBtn = document.getElementById('feModalWishBtn');
  const modalDlBtn = document.getElementById('feModalDownloadBtn');
  const authPrompt = document.getElementById('feAuthPrompt');
  const authTitle = document.getElementById('feAuthTitle');
  const authSignupBtn = document.getElementById('feAuthSignupBtn');
  const authLoginBtn = document.getElementById('feAuthLoginBtn');

  function placeholderCover(title) {
    return `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="200"><rect width="140" height="200" rx="8" fill="#e2e8f0"/><text x="70" y="104" font-family="sans-serif" font-size="12" fill="#94a3b8" text-anchor="middle">No Cover</text></svg>`
    )}`;
  }
  function stripHtml(str) {
    if (!str) return '';
    return String(str).replace(/<[^>]*>/g, '');
  }

  function showAuthPrompt(title) {
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    // Hide the book-detail parts, show the sign-in prompt in the same sheet.
    if (modalTop) modalTop.style.display = 'none';
    modalDesc.style.display = 'none';
    if (modalActions) modalActions.style.display = 'none';
    if (modalNote) modalNote.style.display = 'none';
    authTitle.textContent = title ? `Sign in to read "${title}"` : 'Sign in to read this eBook';
    const returnTo = encodeURIComponent(window.location.pathname);
    authSignupBtn.href = '/signup?returnTo=' + returnTo;
    authLoginBtn.href = '/login?returnTo=' + returnTo;
    authPrompt.classList.add('show');
  }

  async function openDetail(id, title) {
    // If Firebase's cached-session check hasn't resolved yet (possible on a
    // fast click right after page load), wait for it rather than flashing
    // the sign-in prompt at someone who's actually already signed in.
    let user = null;
    if (window.MSBAuth) {
      user = window.MSBAuth.isAuthStateKnown()
        ? window.MSBAuth.getUser()
        : await new Promise(resolve => window.MSBAuth.onAuthReady(resolve));
    }
    if (!user) { showAuthPrompt(title); return; }

    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (modalTop) modalTop.style.display = '';
    modalDesc.style.display = '';
    if (modalActions) modalActions.style.display = '';
    if (modalNote) modalNote.style.display = '';
    authPrompt.classList.remove('show');

    modalTitle.textContent = 'Loading…';
    modalAuthor.textContent = '';
    modalMeta.innerHTML = '';
    modalDesc.textContent = 'Loading description…';
    modalDesc.classList.add('loading');
    modalCover.src = placeholderCover('');
    modalReadBtn.href = '#';
    if (modalDlBtn) modalDlBtn.href = '#';
    if (modalWishBtn) { modalWishBtn.setAttribute('data-product-id', ''); syncFeHearts(); }

    try {
      // Books loaded live in the browser (free-ebooks page) are already
      // known client-side — no server lookup needed for those.
      let b = (window.__feLive && window.__feLive[id]) || null;
      if (!b) {
        const res = await fetch('/api/free-ebooks/' + encodeURIComponent(id));
        const j = await res.json();
        b = j.book;
      }
      if (!b) throw new Error('not found');
      modalCover.src = b.cover || placeholderCover(b.title);
      modalTitle.textContent = b.title;
      modalAuthor.textContent = (b.authors && b.authors.length) ? b.authors.join(', ') : 'Unknown Author';
      const metaBits = [];
      if (b.categories && b.categories.length) metaBits.push(b.categories[0]);
      if (b.pageCount) metaBits.push(b.pageCount + ' pages');
      if (b.publishedDate) metaBits.push(b.publishedDate.slice(0, 4));
      modalMeta.innerHTML = metaBits.map(m => `<span>${escapeHtml(m)}</span>`).join('');
      modalDesc.textContent = stripHtml(b.description) || 'No description available for this title.';
      modalDesc.classList.remove('loading');
      modalReadBtn.href = b.readLink || '#';
      if (modalDlBtn) modalDlBtn.href = '/download/' + encodeURIComponent(b.id);
      if (modalWishBtn) { modalWishBtn.setAttribute('data-product-id', 'fe:' + b.id); syncFeHearts(); }
      // Quietly get the file ready on the server now (HEAD sends no data), so Download is instant.
      if (modalDlBtn) fetch(modalDlBtn.getAttribute('href'), { method: 'HEAD' }).catch(() => {});
    } catch (e) {
      modalDesc.textContent = 'Could not load this book right now. Please try again.';
      modalDesc.classList.remove('loading');
    }
  }

  function closeDetail() {
    modal.classList.remove('open');
    document.body.style.overflow = '';
  }

  document.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-action="toggle-wishlist"]')) return; // heart tap, not a row tap
    const btn = ev.target.closest('[data-fe-detail]');
    if (btn) { openDetail(btn.getAttribute('data-fe-detail'), btn.getAttribute('data-fe-title')); return; }
    if (ev.target.closest('#feModalClose')) { closeDetail(); return; }
    if (ev.target === modal) { closeDetail(); return; }
  });
  if (modalClose) modalClose.addEventListener('click', closeDetail);

  // Download button: shows "Preparing…" while the server gets/brands the book
  // (first download of a title takes a few seconds), then saves the file.
  // Shows a retry message instead of failing silently.
  if (modalDlBtn) {
    const dlLabel = modalDlBtn.querySelector('.fe-dl-label');
    const setLabel = (t) => { if (dlLabel) dlLabel.textContent = t; };
    modalDlBtn.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const url = modalDlBtn.getAttribute('href');
      if (!url || url === '#' || modalDlBtn.dataset.busy) return;
      modalDlBtn.dataset.busy = '1';
      modalDlBtn.style.opacity = '0.7';
      setLabel('Preparing…');
      try {
        const ctrl = ('AbortController' in window) ? new AbortController() : null;
        const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, 60000);
        const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : {});
        clearTimeout(timer);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const blob = await resp.blob();
        let name = 'MindShift_Books_eBook.epub';
        const cd = resp.headers.get('Content-Disposition') || '';
        const m = cd.match(/filename="([^"]+)"/);
        if (m) name = m[1];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 15000);
        setLabel('Downloaded ✓');
        setTimeout(() => setLabel('Download'), 2500);
      } catch (e) {
        setLabel('Couldn’t download — tap to retry');
        setTimeout(() => setLabel('Download'), 3500);
      } finally {
        delete modalDlBtn.dataset.busy;
        modalDlBtn.style.opacity = '';
      }
    });
  }
})();

// Render product grids from PRODUCTS (from server), split into "Our Books" and "Featured" sections
// Fixed swiper order for the "New Release" row on the homepage. Kept to a
// curated 3 books rather than every "ours" title — to rotate the lineup,
// just edit this list (any id from the 'ours' PRODUCTS entries works).
const OUR_BOOKS_SWIPER_ORDER = [
  'becoming-a-social-media-manager',
  'broke-confused-and-trying',
  'when-god-feels-silent'
];

// Second "Our Books" row ("More From Us"), directly below the first —
// holds whichever 'ours' titles aren't in the curated row above, so
// nothing drops out of the storefront just because it's not in the top 3.
const OUR_BOOKS_SWIPER_ORDER_2 = [
  'escape-your-environment-or-become-it',
  'the-discipline-advantage',
  'getting-clients-without-ads',
  'the-money-mindset-gap'
];

// ── Category shelves + New Releases (books page) ─────────────────────────────
// One swiper per category (the general MindShift categories), holding every book that maps to it — yours, featured
// and authors' — trending first. The "New Releases" row = your curated new titles, then authors' books published in the
// last 30 days, then the top 3 trending books overall, so a hot older book also shows up there.
function buildNewReleases(curated) {
  const seen = new Set(), out = [];
  const add = p => { if (p && !seen.has(p.id)) { seen.add(p.id); out.push(p); } };
  curated.forEach(add);
  PRODUCTS.filter(p => p.source === 'author' && p.isNew).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)).forEach(add);
  PRODUCTS.filter(p => p.trendingRank && p.trendingRank <= 3 && p.trendingScore > 0).sort((a, b) => a.trendingRank - b.trendingRank).forEach(add);
  return out.slice(0, 12);
}

function renderCategoryShelves(container) {
  const cats = window.MSB_CATEGORIES || [];
  const buckets = {};
  PRODUCTS.forEach(p => { const code = genreToMsbCat(p.genre) || 'OTHER'; (buckets[code] = buckets[code] || []).push(p); });
  const byTrend = (a, b) =>
    (b.trendingScore || 0) - (a.trendingScore || 0) ||
    (b.publishedAt || 0) - (a.publishedAt || 0) ||
    ((a.category === 'ours' ? 0 : 1) - (b.category === 'ours' ? 0 : 1)) ||
    String(a.title || '').localeCompare(String(b.title || ''));
  const order = code => { const i = cats.findIndex(c => c.code === code); return i < 0 ? 99 : i; };
  const shelves = Object.keys(buckets).map(code => {
    const list = buckets[code].slice().sort(byTrend);
    const meta = cats.find(c => c.code === code);
    return { code, label: meta ? meta.label : 'More Great Reads', emoji: meta ? meta.emoji : '📚', list,
             heat: list.slice(0, 3).reduce((t, p) => t + (p.trendingScore || 0), 0) };
  }).sort((a, b) => (a.code === 'OTHER') - (b.code === 'OTHER') || b.heat - a.heat || b.list.length - a.list.length || order(a.code) - order(b.code));

  const arrow = (dir, d) => `<button type="button" class="swiper-arrow swiper-arrow--${dir}" data-swiper-${dir} aria-label="${dir === 'next' ? 'Next' : 'Previous'} books"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><polyline points="${d}"></polyline></svg></button>`;
  container.innerHTML = shelves.map(s => `
    <section class="hero cat-shelf" data-cat="${escapeHtml(s.code)}" data-thin="${s.list.length < 2 ? '1' : '0'}" style="margin-top:28px">
      <div class="section-head"><div class="section-label-row">
        <h2>${s.emoji} ${escapeHtml(s.label)}</h2>
        ${s.code !== 'OTHER' ? `<button type="button" class="section-view-all cat-viewall" data-cat="${escapeHtml(s.code)}">View all <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg></button>` : ''}
      </div></div>
      <div class="swiper-wrap"><div class="swiper-track" aria-live="polite"></div>${arrow('next', '9 18 15 12 9 6')}${arrow('prev', '15 18 9 12 15 6')}</div>
    </section>`).join('');
  container.querySelectorAll('.cat-shelf').forEach((sec, i) => {
    renderGrid(sec.querySelector('.swiper-track'), shelves[i].list, 'No books yet.');
    wireSwiperWrap(sec.querySelector('.swiper-wrap'));
  });
  if (!container.dataset.wired) {
    container.dataset.wired = '1';
    container.addEventListener('click', (e) => {
      const b = e.target.closest('.cat-viewall'); if (!b) return;
      if (window.msbSelectCategory) window.msbSelectCategory(b.dataset.cat); else if (window.applyMsbCategoryFilter) window.applyMsbCategoryFilter(b.dataset.cat);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
}

function renderProducts() {
  const ourGrid = document.getElementById('ourBooksGrid');
  const ourGrid2 = document.getElementById('ourBooksGrid2');
  const featuredGrids = [
    document.getElementById('featuredGrid1'),
    document.getElementById('featuredGrid2'),
    document.getElementById('featuredGrid3')
  ];
  const ourSection = document.getElementById('ourBooksSection');
  const ourSection2 = document.getElementById('ourBooksSection2');
  const featuredSections = [
    document.getElementById('featuredSection'),
    document.getElementById('featuredSection2'),
    document.getElementById('featuredSection3')
  ];
  const searchSection = document.getElementById('searchResultsSection');

  if (searchSection) searchSection.style.display = 'none';

  const ourBooksById = {};
  PRODUCTS.filter(p => p.category === 'ours').forEach(p => { ourBooksById[p.id] = p; });

  const ourSwiperBooks = OUR_BOOKS_SWIPER_ORDER.map(id => ourBooksById[id]).filter(Boolean);
  const ourSwiperBooks2 = OUR_BOOKS_SWIPER_ORDER_2.map(id => ourBooksById[id]).filter(Boolean);

  const featuredBooks = PRODUCTS.filter(p => p.category !== 'ours');

  // split the featured books into 3 even groups (3 books each, when there are 9)
  const groupCount = featuredSections.length;
  const groupSize = Math.ceil(featuredBooks.length / groupCount) || 1;
  const groups = [];
  for (let i = 0; i < groupCount; i++) {
    groups.push(featuredBooks.slice(i * groupSize, (i + 1) * groupSize));
  }

  const shelvesEl = document.getElementById('categoryShelves');
  const newReleases = shelvesEl ? buildNewReleases(ourSwiperBooks) : ourSwiperBooks;
  if (ourSection) ourSection.style.display = newReleases.length ? '' : 'none';
  renderGrid(ourGrid, newReleases, 'No books yet — check back soon.');

  if (ourSection2) ourSection2.style.display = ourSwiperBooks2.length ? '' : 'none';
  renderGrid(ourGrid2, ourSwiperBooks2, 'No books yet — check back soon.');

  if (shelvesEl) {
    renderCategoryShelves(shelvesEl);                       // category shelves replace the three generic featured rows
    featuredSections.forEach(section => { if (section) section.style.display = 'none'; });
  } else {
    featuredSections.forEach((section, i) => {
      if (!section) return;
      section.style.display = groups[i].length ? '' : 'none';
      renderGrid(featuredGrids[i], groups[i], 'No books available.');
    });
  }

  if (window.applyMsbCategoryFilter) window.applyMsbCategoryFilter(window.__msbActiveCat || 'ALL');

  updateAuthCtaVisibility();
}

// ── Signed-out CTA banner (before FAQ) ────────────────────────────────
// Shown only once Firebase auth has resolved AND confirms nobody is signed
// in. Hidden again while search results are on screen so it doesn't
// interrupt the search flow.
let msbIsSignedIn = null; // null = auth not resolved yet
let msbSearchActive = false;

function updateAuthCtaVisibility() {
  const shouldShow = (msbIsSignedIn === false && !msbSearchActive);
  const section = document.getElementById('authCtaSection');
  if (section) section.style.display = shouldShow ? '' : 'none';
  const sidebarCta = document.getElementById('sidebarAuthCta');
  if (sidebarCta) sidebarCta.style.display = (msbIsSignedIn === false) ? '' : 'none';
}

(function wireAuthCta() {
  // main.js loads before auth.js, so window.MSBAuth isn't ready yet at this
  // exact point — but 'msb-auth-changed' is a plain event, so attaching the
  // listener now is safe; it'll catch the event whenever auth.js resolves
  // sign-in state later. This listener stays live for the whole session so
  // later sign-in/sign-out (without a page reload) still updates the banner.
  window.addEventListener('msb-auth-changed', (ev) => {
    msbIsSignedIn = !!(ev.detail && ev.detail.user);
    updateAuthCtaVisibility();
  });

  // Defensive check in case window.MSBAuth is already available (e.g. if
  // script load order ever changes) — gives an earlier first read.
  if (window.MSBAuth && typeof window.MSBAuth.onAuthReady === 'function') {
    window.MSBAuth.onAuthReady(user => {
      if (msbIsSignedIn === null) { msbIsSignedIn = !!user; updateAuthCtaVisibility(); }
    });
  }

  // Fallback: if auth.js/Firebase never loads (blocked script, network
  // issue, ad blocker) the event above may never fire and the banner would
  // stay hidden forever. Treat "still unknown after a few seconds" as
  // signed-out so guests still see the nice sign-up prompt instead of
  // nothing at all. A genuine 'msb-auth-changed' event, if it does still
  // arrive later, will correct this via the listener above.
  setTimeout(() => {
    if (msbIsSignedIn === null) { msbIsSignedIn = false; updateAuthCtaVisibility(); }
  }, 4000);
})();

// initial load
fetchProducts();

// Delegated click handler for product buttons (avoids inline onclick and quoting issues)
document.addEventListener('click', function (ev) {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-action');
  const productId = btn.getAttribute('data-product-id');
  if (action === 'review') openReview(productId);
  if (action === 'add-to-cart') addToCart(productId);
  if (action === 'buy-now') buyNow(productId);
  if (action === 'remove-from-cart') removeFromCart(productId);
  if (action === 'toggle-cart') toggleCart(productId);
  if (action === 'toggle-wishlist') toggleWishlist(productId);
  if (action === 'copy-book-link') copyBookLink(btn, productId);
  if (action === 'share-book') shareBook(btn, productId);
});

// ── Book page: copy the book's link in one tap, or open the phone's share sheet ──
// Short link, Selar-style: https://mindshiftbooks.shop/<code>. A book with no code yet falls back to /b/<full-id>.
function bookLinkFor(productId, btn) {
  let code = btn && btn.getAttribute ? btn.getAttribute('data-short') : '';
  if (!code && window.MSB_PRODUCTS) {
    const p = window.MSB_PRODUCTS.find(x => x && x.id === productId);
    code = p && p.shortCode;
  }
  return code ? location.origin + '/' + encodeURIComponent(code)
              : location.origin + '/b/' + encodeURIComponent(productId || '');
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (e) { return false; }
}
async function copyBookLink(btn, productId) {
  const ok = await copyText(bookLinkFor(productId, btn));
  if (!ok) { showToast('Couldn\u2019t copy. Press and hold the address bar to copy the link.', 'error'); return; }
  const label = btn.querySelector('.bk2-share-label');
  if (label) { const old = label.textContent; label.textContent = 'Link copied'; btn.classList.add('done'); setTimeout(() => { label.textContent = old; btn.classList.remove('done'); }, 1800); }
  showToast('Link copied \u2713', 'success', 2200);
}
async function shareBook(btn, productId) {
  const url = bookLinkFor(productId, btn);
  const title = btn.getAttribute('data-title') || document.title;
  if (navigator.share) {
    try { await navigator.share({ title, text: title + ' on MindShift Books', url }); } catch (e) { /* closed the sheet */ }
    return;
  }
  copyBookLink(btn, productId);   // browsers without a share sheet: copy instead
}

// Review navigation
function openReview(productId){
  if (!productId) return;
  window.location.href = `/review?id=${encodeURIComponent(productId)}`;
}

// ====================================================================
// CART (localStorage-backed) — replaces the old single-book buy modal
// ====================================================================

const CART_KEY = 'msb_cart';

function getCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY));
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    return [];
  }
}

function saveCart(cartIds) {
  localStorage.setItem(CART_KEY, JSON.stringify(cartIds));
  updateCartBadge();
  window.dispatchEvent(new CustomEvent('msb-cart-changed', { detail: { ids: cartIds } }));
}

function updateCartBadge() {
  const badge = document.getElementById('cartBadge');
  if (!badge) return;
  const count = getCart().length;
  if (count > 0) {
    badge.textContent = String(count);
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

function addToCart(productId) {
  if (!productId) return;
  const cart = getCart();
  if (cart.includes(productId)) {
    showToast('This book is already in your cart.', 'warning');
    return;
  }
  cart.push(productId);
  saveCart(cart);
  showToast('Added to cart.', 'success');
}

// "Buy now": make sure the book is in the cart, then open the cart straight away (no toast, no extra tap).
function buyNow(productId) {
  if (!productId) return;
  const cart = getCart();
  if (!cart.includes(productId)) { cart.push(productId); saveCart(cart); }
  openCartOverlay();
}

function removeFromCart(productId) {
  const cart = getCart().filter(id => id !== productId);
  saveCart(cart);
  renderCartOverlay();
}

// Round cart-icon button on cards: tap to add, tap again to remove —
// no separate "Details" click needed to get it in the cart.
function toggleCart(productId) {
  if (!productId) return;
  const cart = getCart();
  const inCart = cart.includes(productId);
  if (inCart) {
    saveCart(cart.filter(id => id !== productId));
    showToast('Removed from cart.', 'info', 2000);
  } else {
    cart.push(productId);
    saveCart(cart);
    showToast('Added to cart.', 'success');
  }
}

// ====================================================================
// WISHLIST (server-side, per account) — signed-out visitors get the sign-in
// drawer instead (below); nothing is stored for them. Kept in memory as
// wishlistIds, populated by fetchWishlist() on sign-in and cleared on
// sign-out (see the msb-auth-changed listener near the bottom of this file).
// wishlistIds/wishlistFetched themselves are declared near the top of this
// file — see the comment there for why.
// ====================================================================

function getWishlist() {
  return wishlistIds;
}

function isInWishlist(productId) {
  return wishlistIds.includes(productId);
}

function updateWishlistBadge() {
  const badge = document.getElementById('wishlistBadge');
  if (!badge) return;
  const count = wishlistIds.length;
  if (count > 0) {
    badge.textContent = String(count);
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

function setWishlistIds(ids) {
  wishlistIds = Array.isArray(ids) ? ids : [];
  updateWishlistBadge();
  window.dispatchEvent(new CustomEvent('msb-wishlist-changed', { detail: { ids: wishlistIds } }));
}

// Pulls the signed-in account's saved books from the server. Called after
// every sign-in (and on load if already signed in); clears the list on
// sign-out since there's nothing local to fall back on anymore.
async function fetchWishlist() {
  const user = window.MSBAuth && window.MSBAuth.getUser();
  if (!user) { wishlistFetched = true; setWishlistIds([]); return; }
  try {
    const token = await window.MSBAuth.getIdToken();
    const res = await fetch('/api/wishlist', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('wishlist fetch failed');
    const data = await res.json();
    setWishlistIds(data.ids);
  } catch (e) {
    setWishlistIds([]); // fail quiet — hearts just show unsaved until next load
  } finally {
    wishlistFetched = true;
  }
}

// Adds/removes a book on the server and returns the new state (true = now in
// wishlist). Updates the local cache optimistically so the heart flips
// instantly, and rolls back if the request fails.
async function toggleWishlist(productId) {
  if (!productId) return false;
  const user = window.MSBAuth && window.MSBAuth.getUser();
  if (!user) { openWishlistAuthDrawer(); return false; }

  const wasIn = isInWishlist(productId);
  setWishlistIds(wasIn ? wishlistIds.filter(id => id !== productId) : [...wishlistIds, productId]);

  try {
    const token = await window.MSBAuth.getIdToken();
    const res = await fetch('/api/wishlist/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ productId })
    });
    if (!res.ok) throw new Error('wishlist toggle failed');
    const data = await res.json();
    if (data.inWishlist) {
      openWishlistConfirmDrawer();
    } else {
      showToast('Removed from your wishlist.', 'info', 2500);
    }
    return data.inWishlist;
  } catch (e) {
    setWishlistIds(wasIn ? [...wishlistIds, productId] : wishlistIds.filter(id => id !== productId)); // roll back
    showToast("Couldn't update your wishlist — please try again.", 'error', 3000);
    return wasIn;
  }
}

function openWishlist() { window.location.href = '/library?tab=wishlist'; }

// ---------------- Wishlist sign-in drawer ----------------
// Lightweight bottom-sheet nudge shown when a signed-out visitor taps a
// wishlist heart. Saving books requires an account (the wishlist lives on
// the server, tied to the shopper) — this is the light-touch prompt that
// asks them to sign in or create one, injected once and reused on every
// page that loads main.js.
function ensureWishlistAuthDrawer() {
  if (document.getElementById('wishlistAuthBackdrop')) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="wishlist-drawer-backdrop" id="wishlistAuthBackdrop" aria-hidden="true">
      <div class="wishlist-drawer" role="dialog" aria-modal="true" aria-labelledby="wishlistDrawerTitle">
        <button type="button" class="wishlist-drawer-close" id="wishlistDrawerCloseBtn" aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
        <div class="cart-auth-gate">
          <div class="cart-auth-gate-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="22" height="22"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </div>
          <h3 id="wishlistDrawerTitle">Sign in to save books</h3>
          <p>Create a free account or sign in to start your wishlist.</p>
          <div class="cart-auth-gate-actions">
            <button type="button" class="btn buy-btn" id="wishlistDrawerSignUpBtn">Create Account</button>
            <button type="button" class="cart-auth-secondary" id="wishlistDrawerSignInBtn">Sign In</button>
          </div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap.firstElementChild);

  const backdrop = document.getElementById('wishlistAuthBackdrop');
  document.getElementById('wishlistDrawerCloseBtn')?.addEventListener('click', closeWishlistAuthDrawer);
  backdrop?.addEventListener('click', (e) => { if (e.target === backdrop) closeWishlistAuthDrawer(); });
  document.getElementById('wishlistDrawerSignInBtn')?.addEventListener('click', () => goToWishlistAuth('/login'));
  document.getElementById('wishlistDrawerSignUpBtn')?.addEventListener('click', () => goToWishlistAuth('/signup'));
}

function goToWishlistAuth(path) {
  window.location.href = path + '?returnTo=' + encodeURIComponent(window.location.pathname + window.location.search);
}

function openWishlistAuthDrawer() {
  ensureWishlistAuthDrawer();
  const backdrop = document.getElementById('wishlistAuthBackdrop');
  if (!backdrop) return;
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeWishlistAuthDrawer() {
  const backdrop = document.getElementById('wishlistAuthBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

// ---------------- Wishlist "added" confirmation drawer ----------------
// Shown right after a book is successfully added to the wishlist (not on
// removal — that's a quieter, no-need-to-celebrate action, still just a
// toast). Reuses the exact same .wishlist-drawer / .wishlist-drawer-backdrop
// CSS as the sign-in nudge above — same bottom-sheet, just a checkmark
// instead of the heart and a link into My Library instead of sign-in
// buttons, so the two feel like one family of drawer, not two different
// components.
function ensureWishlistConfirmDrawer() {
  if (document.getElementById('wishlistConfirmBackdrop')) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="wishlist-drawer-backdrop" id="wishlistConfirmBackdrop" aria-hidden="true">
      <div class="wishlist-drawer" role="dialog" aria-modal="true" aria-labelledby="wishlistConfirmTitle">
        <button type="button" class="wishlist-drawer-close" id="wishlistConfirmCloseBtn" aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
        <div class="cart-auth-gate">
          <div class="cart-auth-gate-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="22" height="22"><polyline points="20 6 9 17 4 12"></polyline></svg>
          </div>
          <h3 id="wishlistConfirmTitle">Added to your Wishlist</h3>
          <p>Find it any time in My Library, alongside your saved articles and the books you own.</p>
          <div class="cart-auth-gate-actions">
            <button type="button" class="btn buy-btn" id="wishlistConfirmViewBtn">View My Library</button>
            <button type="button" class="cart-auth-secondary" id="wishlistConfirmKeepBtn">Keep Browsing</button>
          </div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap.firstElementChild);

  const backdrop = document.getElementById('wishlistConfirmBackdrop');
  document.getElementById('wishlistConfirmCloseBtn')?.addEventListener('click', closeWishlistConfirmDrawer);
  backdrop?.addEventListener('click', (e) => { if (e.target === backdrop) closeWishlistConfirmDrawer(); });
  document.getElementById('wishlistConfirmKeepBtn')?.addEventListener('click', closeWishlistConfirmDrawer);
  document.getElementById('wishlistConfirmViewBtn')?.addEventListener('click', () => {
    window.location.href = '/library?tab=wishlist';
  });
}

function openWishlistConfirmDrawer() {
  ensureWishlistConfirmDrawer();
  const backdrop = document.getElementById('wishlistConfirmBackdrop');
  if (!backdrop) return;
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  clearTimeout(window.__wishlistConfirmTimer);
  window.__wishlistConfirmTimer = setTimeout(closeWishlistConfirmDrawer, 4000);
}

function closeWishlistConfirmDrawer() {
  clearTimeout(window.__wishlistConfirmTimer);
  const backdrop = document.getElementById('wishlistConfirmBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

// ── Profile-completion voucher (v2 reward) ──────────────────────────────────
// A one-time ₦2,000 credit users unlock by finishing their profile checklist
// (see /complete-profile). Fetched from the server (never trust a
// client-writable field for anything with cash value) and re-fetched on
// every auth change, same pattern as the wishlist below.
let userVoucher = null;   // { amount, claimed, used, ... } or null if none/used
let applyVoucherFlag = true; // the cart toggle's current state, defaults on

async function fetchVoucherStatus() {
  const user = window.MSBAuth && window.MSBAuth.getUser();
  if (!user) { userVoucher = null; updateVoucherBanner(); return; }
  try {
    const idToken = await window.MSBAuth.getIdToken();
    const res = await fetch('/api/rewards/voucher-status', {
      headers: { Authorization: `Bearer ${idToken}` }
    });
    const data = await res.json();
    userVoucher = (data && data.voucher && data.voucher.claimed && !data.voucher.used) ? data.voucher : null;
  } catch (e) {
    console.warn('fetchVoucherStatus failed (non-fatal):', e);
    userVoucher = null;
  }
  updateVoucherBanner();
  // If the cart's already open, refresh it so the voucher row appears without needing a reopen
  const overlay = document.getElementById('cartOverlay');
  if (overlay && overlay.classList.contains('show')) renderCartOverlay();
}

function updateVoucherBanner() {
  const el = document.getElementById('voucherBanner');
  if (!el) return; // only present on books.html
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('msb_voucher_banner_dismissed') === '1'; } catch (e) {}
  el.style.display = (userVoucher && !dismissed) ? 'flex' : 'none';
  const textEl = document.getElementById('voucherBannerText');
  if (textEl && userVoucher) {
    textEl.innerHTML = `<strong>${money(userVoucher.amount, { exact: true })} voucher</strong><small>Applied automatically at checkout</small>`;
  }
}

window.addEventListener('msb-auth-changed', fetchVoucherStatus);
(function wireVoucherAuthFallback() {
  if (window.MSBAuth && typeof window.MSBAuth.onAuthReady === 'function') {
    window.MSBAuth.onAuthReady(fetchVoucherStatus);
  } else {
    setTimeout(wireVoucherAuthFallback, 50);
  }
})();

// Fetch (or clear) the wishlist every time sign-in state changes.
window.addEventListener('msb-auth-changed', fetchWishlist);

// Belt-and-suspenders (same pattern used on wishlist.html/account.html):
// Firebase's first onAuthStateChanged resolution can fire before this
// listener is attached, in which case the event above already fired and
// won't come again — leaving wishlistFetched stuck at false forever and
// the wishlist page stuck on its loading skeleton. onAuthReady() is safe
// either way: it fires now if auth already resolved, or later if it
// hasn't. Guarded by wishlistFetched so it can't double-fire alongside a
// normal 'msb-auth-changed' event.
function wireWishlistAuthFallback() {
  if (window.MSBAuth && typeof window.MSBAuth.onAuthReady === 'function') {
    window.MSBAuth.onAuthReady(() => { if (!wishlistFetched) fetchWishlist(); });
  } else {
    // auth.js (which defines window.MSBAuth) loads after main.js, so on a
    // normal page load it isn't defined yet here — retry shortly.
    setTimeout(wireWishlistAuthFallback, 50);
  }
}
wireWishlistAuthFallback();

// Keep every heart button for a given book (card overlay + review-page
// button, possibly several on one page) in sync after a toggle.
window.addEventListener('msb-wishlist-changed', () => {
  document.querySelectorAll('[data-action="toggle-wishlist"]').forEach(btn => {
    const id = btn.getAttribute('data-product-id');
    const inList = isInWishlist(id);
    btn.classList.toggle('active', inList);
    btn.setAttribute('aria-pressed', String(inList));
    btn.setAttribute('aria-label', inList ? 'Remove from wishlist' : 'Add to wishlist');
    const svg = btn.querySelector('svg');
    if (svg) svg.setAttribute('fill', inList ? 'currentColor' : 'none');
    const label = btn.querySelector('.wishlist-inline-label');
    if (label) label.textContent = inList ? 'In Wishlist' : 'Add to Wishlist';
  });
});

// Keep every round cart-icon button for a given book in sync after a
// toggle, so a book added/removed anywhere shows the same blue state
// wherever its card appears on the page.
window.addEventListener('msb-cart-changed', () => {
  document.querySelectorAll('[data-action="toggle-cart"]').forEach(btn => {
    const id = btn.getAttribute('data-product-id');
    const inCart = getCart().includes(id);
    btn.classList.toggle('active', inCart);
    btn.setAttribute('aria-pressed', String(inCart));
    btn.setAttribute('aria-label', inCart ? 'Remove from cart' : 'Add to cart');
  });
});

// Build the rows + total inside the cart overlay
function renderCartOverlay() {
  const list = document.getElementById('cartItemsList');
  const totalEl = document.getElementById('cartTotalPrice');
  const summary = document.getElementById('cartSummary');
  const countEl = document.getElementById('cartItemCount');
  if (!list || !totalEl) return;

  const cartIds = getCart();
  const items = cartIds.map(id => PRODUCTS.find(p => p.id === id)).filter(Boolean);

  // drop any stale ids that no longer match a real product — but only once
  // PRODUCTS has actually loaded, otherwise we'd wipe a valid cart on a slow load
  if (PRODUCTS.length && items.length !== cartIds.length) {
    saveCart(items.map(p => p.id));
  }

  if (!items.length) {
    if (summary) summary.style.display = 'none';
    if (countEl) countEl.textContent = '';
    const voucherRow = document.getElementById('cartVoucherRow');
    if (voucherRow) voucherRow.style.display = 'none';

    if (cartIds.length && !PRODUCTS.length) {
      list.innerHTML = `<div class="muted" style="padding:40px 10px;text-align:center;">Loading your cart…</div>`;
    } else {
      list.innerHTML = `
        <div class="cart-empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="48" height="48"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
          <h3>Your cart is empty</h3>
          <p>Browse the catalog and tap "Add to Cart" on any book you like.</p>
          <button type="button" class="btn buy-btn" id="cartEmptyBrowseBtn">Browse Books</button>
        </div>
      `;
      document.getElementById('cartEmptyBrowseBtn')?.addEventListener('click', closeCartOverlay);
    }
    totalEl.textContent = '₦0';
    return;
  }

  if (summary) summary.style.display = '';
  if (countEl) countEl.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

  list.innerHTML = items.map(p => `
    <div class="cart-item">
      <img src="${escapeHtml(p.cover || '')}" alt="${escapeHtml(p.title || '')}"/>
      <div class="cart-item-info">
        <div class="cart-item-title">${escapeHtml(p.title || '')}</div>
        <div class="cart-item-price">${formatPrice(p)}</div>
      </div>
      <button class="cart-item-remove" data-action="remove-from-cart" data-product-id="${escapeHtml(p.id || '')}" aria-label="Remove from cart">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>
      </button>
    </div>
  `).join('');

  const total = items.reduce((sum, p) => sum + Number(p.priceNGN || p.priceUSD || 0), 0);
  const hasNGN = items.some(p => p.priceNGN);

  // Voucher toggle row — only rendered at all when there's something to
  // apply, AND the cart total is at least the voucher's own value (mirrors
  // the same minimum-purchase gate server.js enforces at checkout — the
  // voucher gets marked "used" on whatever order it's applied to, so
  // letting it apply below its own value would burn the unspent balance
  // for nothing). Below that threshold, a hint row explains how much more
  // is needed instead of showing a toggle that checkout would reject.
  const voucherRow = document.getElementById('cartVoucherRow');
  const voucherHint = document.getElementById('cartVoucherHint');
  if (voucherRow) {
    const voucherAmt = Number(userVoucher?.amount) || 0;
    if (userVoucher && hasNGN && total >= voucherAmt) {
      voucherRow.style.display = 'flex';
      if (voucherHint) voucherHint.style.display = 'none';
      document.getElementById('cartVoucherLabel').textContent = `Apply ${money(voucherAmt, { exact: true })} voucher`;
      const toggle = document.getElementById('cartVoucherToggle');
      if (toggle && toggle.checked !== applyVoucherFlag) toggle.checked = applyVoucherFlag;
      const discount = applyVoucherFlag ? Math.min(voucherAmt, total) : 0;
      document.getElementById('cartVoucherAmount').textContent = `−${money(discount, { exact: true, plain: true })}`;
      totalEl.textContent = money(Math.max(0, total - discount));
      return;
    }
    voucherRow.style.display = 'none';
    if (voucherHint) {
      if (userVoucher && hasNGN && total < voucherAmt) {
        voucherHint.style.display = 'flex';
        document.getElementById('cartVoucherHintText').textContent =
          `Add ${money(voucherAmt - total, { exact: true })} more to your cart to use your ${money(voucherAmt, { exact: true })} voucher`;
      } else {
        voucherHint.style.display = 'none';
      }
    }
  }

  totalEl.textContent = hasNGN ? money(total) : `$${total.toFixed(2)}`;
}

// Shows the recipient chip + Proceed to Payment for signed-in users, or the
// sign-in/sign-up gate for signed-out users. Books are always sent to the
// signed-in account's own email — nothing to type, nothing to get wrong.
//
// The avatar shown here used to always be a plain initial-letter circle —
// there was no client-side access to the actual profile photo, since it
// lives in the user's Firestore doc (`photo`), not on the Firebase Auth
// user object (profile.html only ever calls updateProfile() for
// displayName, never photoURL, so auth.currentUser.photoURL is never set).
// Now: the letter shows immediately (so the chip never looks broken/empty),
// then the real photo is fetched from /api/account and swapped in once it
// arrives, if the user has one. Cached per uid so reopening the cart later
// in the same session doesn't refetch every time.
let _cachedRecipientPhoto = { uid: null, photo: undefined }; // undefined = not fetched yet; null = fetched, no photo
async function fetchRecipientPhoto(uid) {
  if (_cachedRecipientPhoto.uid === uid && _cachedRecipientPhoto.photo !== undefined) {
    return _cachedRecipientPhoto.photo;
  }
  try {
    const token = await window.MSBAuth.getIdToken();
    const res = await fetch('/api/account', { headers: { Authorization: `Bearer ${token}` } });
    const data = res.ok ? await res.json() : null;
    const photo = (data && data.photo) || null;
    _cachedRecipientPhoto = { uid, photo };
    return photo;
  } catch (e) {
    return null; // stay on the letter avatar — never block checkout over this
  }
}

function updateCartCheckoutGate() {
  const signedInBlock = document.getElementById('cartCheckoutSignedIn');
  const signedOutBlock = document.getElementById('cartCheckoutSignedOut');
  if (!signedInBlock || !signedOutBlock) return;

  const user = window.MSBAuth && window.MSBAuth.getUser();
  if (user) {
    signedOutBlock.style.display = 'none';
    signedInBlock.style.display = '';
    const email = user.email || '';
    const name = user.displayName || (email ? email.split('@')[0] : 'Your account');
    const nameEl = document.getElementById('cartRecipientName');
    const emailEl = document.getElementById('cartRecipientEmail');
    const avatarEl = document.getElementById('cartRecipientAvatar');
    if (nameEl) nameEl.textContent = name;
    if (emailEl) emailEl.textContent = email;
    if (avatarEl) {
      avatarEl.style.background = ''; // reset in case a previous account's photo left this cleared
      avatarEl.textContent = (name.trim()[0] || '?').toUpperCase(); // instant fallback
      const requestUid = user.uid;
      fetchRecipientPhoto(requestUid).then(photo => {
        // Bail if the cart's been reopened/switched accounts since this fired
        if (!photo || !document.getElementById('cartRecipientAvatar') || (window.MSBAuth.getUser() || {}).uid !== requestUid) return;
        avatarEl.textContent = '';
        avatarEl.style.background = 'none';
        avatarEl.innerHTML = `<img src="${escapeHtml(photo)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">`;
      });
    }
  } else {
    signedInBlock.style.display = 'none';
    signedOutBlock.style.display = '';
  }
}

function openCartOverlay() {
  renderCartOverlay();
  const overlay = document.getElementById('cartOverlay');
  if (!overlay) return;
  overlay.classList.add('show');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  updateCartCheckoutGate();
}

// Keep the cart's checkout section in sync if auth state changes while the
// cart happens to be open (e.g. signs out in another tab, or resumes after
// coming back from /login).
window.addEventListener('msb-auth-changed', () => {
  const overlay = document.getElementById('cartOverlay');
  if (overlay && overlay.classList.contains('show')) updateCartCheckoutGate();
});

function closeCartOverlay() {
  const overlay = document.getElementById('cartOverlay');
  if (!overlay) return;
  overlay.classList.remove('show');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

// Called by auth.js once, right after sign-in, if the person had tapped
// "Proceed to Payment" while signed out. Picks the cart flow back up exactly
// where they left off.
window.msbResumeCheckout = function () {
  if (getCart().length > 0) {
    openCartOverlay();
    proceedCartToPayment();
  }
};

// ------------------ CART CHECKOUT (one payment for the whole cart) ------------------

async function proceedCartToPayment(guestInfo) {
  // guestInfo = { name, email } when buying without an account; the click-handler
  // passes an Event instead, which has no .email, so it counts as a normal checkout.
  const isGuest = !!(guestInfo && typeof guestInfo.email === 'string' && guestInfo.email);
  // Viewing in dollars? USD checkout isn't available yet — show the friendly
  // message (with a one-tap switch to ₦) instead of starting a payment.
  if (window.MSBCurrency && !window.MSBCurrency.guardCheckout()) return;

  // Browsing and cart-building stay open to everyone — only this step (an
  // actual purchase) requires a signed-in account. requireSignIn() redirects
  // to /login and remembers to resume checkout automatically after sign-in
  // (see msbResumeCheckout below). In normal use this button isn't even
  // visible when signed out (see updateCartCheckoutGate), but this stays as
  // a safety net for the msbResumeCheckout() auto-resume path.
  if (!isGuest && (!window.MSBAuth || !window.MSBAuth.requireSignIn())) {
    return;
  }

  const user = isGuest ? null : window.MSBAuth.getUser();
  const email = (isGuest ? guestInfo.email : (user && user.email || '')).trim().toLowerCase();
  const name  = (isGuest ? guestInfo.name : (user && user.displayName || (email ? email.split('@')[0] : ''))).trim();
  const cartIds = getCart();

  if (!cartIds.length) {
    showToast('Your cart is empty.', 'warning');
    return;
  }
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    showToast(isGuest ? 'Please enter a valid email address.' : 'We could not read your account email. Please sign in again.', 'error');
    return;
  }

  const btn = document.getElementById(isGuest ? 'cartGuestPayBtn' : 'cartProceedBtn');
  const idleLabel = isGuest ? 'Continue as Guest' : 'Proceed to Payment';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Preparing...';
  }

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (!isGuest) headers.Authorization = `Bearer ${await window.MSBAuth.getIdToken()}`;
    const resp = await fetch('/api/pay', {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, name, productIds: cartIds, applyVoucher: !isGuest && !!(userVoucher && applyVoucherFlag), attribution: (window.MSBAffiliate ? window.MSBAffiliate.getAttribution(cartIds) : []) })
    });

    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Payment initialization failed');

    // Voucher covered the whole order — nothing to charge, so there's no
    // Paystack step at all. The order's already been fulfilled server-side
    // by the time this response comes back.
    if (data.free) {
      saveCart([]);
      closeCartOverlay();
      showToast('Your voucher covered it all! 🎉 Your book will be emailed to you shortly.', 'success', 6000);
      fetchVoucherStatus(); // it's used now — refreshes the banner/toggle for next time
      window.location.href = data.reference ? '/receipt?ref=' + encodeURIComponent(data.reference) : '/books?paid=1';
      return;
    }

    const { reference, amount } = data;

    const timeoutAt = Date.now() + 5000;
    while (!PAYSTACK_READY && Date.now() < timeoutAt)
      await new Promise(r => setTimeout(r, 100));

    if (!window.PaystackPop) throw new Error('Paystack not available');
    if (!PAYSTACK_PUBLIC_KEY) throw new Error('Missing Paystack public key');

    const handler = PaystackPop.setup({
      key: PAYSTACK_PUBLIC_KEY,
      email: email,
      amount: Math.round(Number(amount) * 100),
      currency: 'NGN',
      ref: reference,
      callback_url: window.location.origin + '/books',
      metadata: {
        custom_fields: [
          {
            display_name: 'Buyer name',
            variable_name: 'buyer_name',
            value: name || ''
          }
        ],
        productIds: cartIds
      },
      callback: function(response) {
        verifyCartPayment(response.reference, email);
      },
      onClose: function() {
        if (btn) {
          btn.disabled = false;
          btn.textContent = idleLabel;
        }
        showToast('Payment was closed. Try again when ready.', 'info');
      }
    });

    handler.openIframe();

  } catch (err) {
    console.error(err);
    showToast(err.message || 'Payment failed. Please try again.', 'error');

  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = idleLabel;
    }
  }
}

// Guest checkout: validates the name/email typed into the cart, then runs the
// same payment flow without an account.
function proceedCartAsGuest() {
  const name = (document.getElementById('cartGuestName')?.value || '').trim();
  const email = (document.getElementById('cartGuestEmail')?.value || '').trim();
  if (!name) { showToast('Please enter your name.', 'warning'); return; }
  if (!/^\S+@\S+\.\S+$/.test(email)) { showToast('Please enter a valid email address.', 'warning'); return; }
  proceedCartToPayment({ name, email });
}

async function verifyCartPayment(reference, purchaserEmail) {
  try {
    const res = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, purchaserEmail })
    });

    const data = await res.json();

    if (res.ok && data.status === 'success') {
      saveCart([]); // clear cart now that the order went through
      closeCartOverlay();
      showToast('Payment successful! 🎉 Your book will be emailed to you shortly.', 'success', 6000);
      fetchVoucherStatus(); // refreshes the banner/toggle in case this order used the voucher
      window.location.href = '/receipt?ref=' + encodeURIComponent(reference);
    } else {
      console.warn('verify failed', data);
      showToast('Verification failed. Please contact support.', 'error');
    }

  } catch (e) {
    console.error(e);
    showToast('Verification request failed. Please try again.', 'error');
  }
}

// ====== Cart UI wiring ======
function goToCartAuth(path) {
  // Same handoff mechanism as requireSignIn() — remembers a checkout was in
  // progress so msbResumeCheckout() reopens the cart and picks up right
  // where they left off once they're signed in.
  try { sessionStorage.setItem('msb_resume_action', 'checkout'); } catch (e) {}
  window.location.href = path + '?returnTo=' + encodeURIComponent('/');
}

function _wireCartButtons() {
  document.getElementById('cartIcon')?.addEventListener('click', openCartOverlay);
  document.getElementById('cartCloseBtn')?.addEventListener('click', closeCartOverlay);
  document.getElementById('cartProceedBtn')?.addEventListener('click', () => proceedCartToPayment());
  document.getElementById('cartGuestPayBtn')?.addEventListener('click', proceedCartAsGuest);
  document.getElementById('cartSignInBtn')?.addEventListener('click', () => goToCartAuth('/login'));
  document.getElementById('cartSignUpBtn')?.addEventListener('click', () => goToCartAuth('/signup'));
  document.getElementById('cartSwitchAccountBtn')?.addEventListener('click', () => {
    window.MSBAuth && window.MSBAuth.signOut();
  });
  document.getElementById('cartVoucherToggle')?.addEventListener('change', (e) => {
    applyVoucherFlag = e.target.checked;
    renderCartOverlay(); // recompute the displayed total — the real charge is always decided server-side at /api/pay
  });
  updateCartBadge();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _wireCartButtons);
} else {
  _wireCartButtons();
}

// Direct buy links: /books?buy=<productId>[,<productId>] drops the book(s) into the cart and opens it, so a social post, a bio link
// or a feed card is one tap from checkout. /books?cart=open just opens the cart. Unknown ids are ignored.
(function directBuyLink() {
  try {
    const params = new URLSearchParams(window.location.search);
    const buy = params.get('buy');
    const openOnly = params.get('cart') === 'open';
    if (!buy && !openOnly) return;
    params.delete('buy'); params.delete('cart');
    const qs = params.toString();
    window.history.replaceState({}, document.title, window.location.pathname + (qs ? '?' + qs : ''));
    const ids = (buy || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 6);
    const run = () => {
      const known = new Set((window.MSB_PRODUCTS || []).map(p => p.id));
      const cart = getCart(); let changed = false;
      ids.forEach(id => { if (known.has(id) && !cart.includes(id)) { cart.push(id); changed = true; } });
      if (changed) saveCart(cart);
      openCartOverlay();
    };
    if (window.MSB_PRODUCTS && window.MSB_PRODUCTS.length) setTimeout(run, 300);
    else window.addEventListener('msb-products-ready', () => setTimeout(run, 150), { once: true });
  } catch (e) {}
})();

// After a successful payment we land on the bookstore (/books?paid=1) — confirm it there.
(function showPaidToast() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('paid') !== '1') return;
    params.delete('paid');
    const qs = params.toString();
    window.history.replaceState({}, document.title, window.location.pathname + (qs ? '?' + qs : ''));
    setTimeout(() => showToast('Payment successful! 🎉 Your book is being emailed to you now.', 'success', 7000), 400);
  } catch (e) {}
})();

// ── Paystack redirect mode handler ──────────────────────────────────────────
// On mobile, Paystack sometimes redirects to this page instead of calling the
// inline popup callback. We detect that here and trigger verify automatically.
(async function handlePaystackRedirect() {
  const params = new URLSearchParams(window.location.search);
  const reference = params.get('reference') || params.get('trxref');
  if (!reference) return;

  // Clean the URL immediately so a page refresh doesn't re-trigger this
  const cleanUrl = window.location.pathname;
  window.history.replaceState({}, document.title, cleanUrl);

  showToast('Confirming your payment…', 'info', 8000);

  try {
    const res = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference })
    });

    const data = await res.json();

    if (res.ok && data.status === 'success') {
      saveCart([]);
      window.location.replace('/receipt?ref=' + encodeURIComponent(reference)); // thank-you + receipt page
      return;
    } else {
      showToast('Payment received but confirmation had an issue. Please check your email or visit My Orders.', 'error', 10000);
    }
  } catch (e) {
    console.error('Redirect verify error:', e);
    showToast('Could not confirm payment automatically. Please check My Orders or contact support.', 'error', 10000);
  }
})();
      
/* ===========================
SEARCH + SUGGESTIONS
=========================== */

function showSuggestions() {
  const q = (document.getElementById('searchInput').value || '').trim().toLowerCase();
  const box = document.getElementById('suggestionsBox');

  if (!box) return;
  if (!q) { box.style.display = 'none'; box.innerHTML = ''; return; }

  const matches = PRODUCTS.filter(p =>
    (p.title || '').toLowerCase().includes(q) || (p.id || '').toLowerCase().includes(q)
  ).slice(0, 8);

  if (!matches.length) { box.style.display = 'none'; box.innerHTML = ''; return; }

  box.innerHTML = matches.map(m => {
    return `<div class="item" role="option" data-product-id="${escapeHtml(m.id || '')}">` +
             `<div class="label">${escapeHtml(m.title)}</div>` +
             `<div class="meta">${formatPrice(m)}</div>` +
           `</div>`;
  }).join('');

  box.style.display = 'block';
  box.setAttribute('aria-hidden', 'false');
}

// suggestion click -> set input & filter
document.getElementById('suggestionsBox')?.addEventListener('click', function(ev){
  const item = ev.target.closest('.item');
  if (!item) return;
  const id = item.getAttribute('data-product-id');
  if (!id) return;
  const product = PRODUCTS.find(p => p.id === id);
  if (!product) return;
  document.getElementById('searchInput').value = product.title;
  // hide suggestions
  const box = document.getElementById('suggestionsBox');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; box.setAttribute('aria-hidden','true'); }
  performSearch();
});

// performSearch: filters across all products and shows results in the search section
// ════════════════════════════════════════════════════════════════════
// FULL-SCREEN SEARCH — replaces the old inline dropdown. Tapping the
// search bar on any page that includes this file takes over the whole
// screen: big input, live results with covers as you type, recent
// searches, and quick category chips when the box is empty.
// ════════════════════════════════════════════════════════════════════
const RECENT_SEARCH_KEY = 'msb_recent_searches';

function getRecentSearches() {
  try { return JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]'); } catch (e) { return []; }
}
function addRecentSearch(term) {
  term = (term || '').trim();
  if (!term) return;
  let list = getRecentSearches().filter(t => t.toLowerCase() !== term.toLowerCase());
  list.unshift(term);
  list = list.slice(0, 8);
  try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(list)); } catch (e) {}
}
function clearRecentSearches() {
  try { localStorage.removeItem(RECENT_SEARCH_KEY); } catch (e) {}
  renderSearchIdle();
}

function searchResultCard(p) {
  const price = formatPrice(p);
  return `
    <button type="button" class="src-row" data-product-id="${escapeHtml(p.id || '')}">
      <img src="${escapeHtml(p.cover || '')}" alt="" class="src-row-cover" loading="lazy">
      <span class="src-row-body">
        <span class="src-row-title">${escapeHtml(p.title || '')}</span>
        <span class="src-row-sub">${escapeHtml(p.author || 'MindShift Books')}${p.genre ? ' · ' + escapeHtml(p.genre) : ''}</span>
      </span>
      ${price ? `<span class="src-row-price">${price}</span>` : ''}
    </button>`;
}

function ensureSearchOverlay() {
  if (document.getElementById('searchOverlay')) return;

  const cats = (window.MSB_CATEGORIES || []).slice(0, 8);
  const chipHtml = cats.map(c =>
    `<button type="button" class="src-chip" data-term="${escapeHtml(c.label.split('&')[0].trim())}"><span class="src-chip-icon">${window.msbCatIconSvg ? window.msbCatIconSvg(c.code) : ''}</span>${escapeHtml(c.label.split('&')[0].trim())}</button>`
  ).join('');

  const ov = document.createElement('div');
  ov.id = 'searchOverlay';
  ov.className = 'search-overlay';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', 'Search books');
  ov.innerHTML = `
    <div class="src-bar">
      <button type="button" class="src-back" id="srcBack" aria-label="Close search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
      </button>
      <div class="src-input-wrap">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input id="srcInput" type="text" placeholder="Search by title, author, topic…" autocomplete="off" enterkeyhint="search">
        <button type="button" class="src-clear" id="srcClear" aria-label="Clear" style="display:none;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
    </div>
    <div class="src-body" id="srcBody"></div>
  `;
  document.body.appendChild(ov);

  const input = ov.querySelector('#srcInput');
  const clearBtn = ov.querySelector('#srcClear');
  const body = ov.querySelector('#srcBody');

  function runSearch(term) {
    const q = term.toLowerCase();
    const filtered = (window.MSB_PRODUCTS || PRODUCTS).filter(p =>
      (p.title || '').toLowerCase().includes(q) ||
      (p.author || '').toLowerCase().includes(q) ||
      (p.genre || '').toLowerCase().includes(q) ||
      (p.keywords || []).some(k => String(k).toLowerCase().includes(q))
    );
    if (!filtered.length) {
      body.innerHTML = `
        <div class="src-empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="42" height="42"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <p>No books found for "<strong>${escapeHtml(term)}</strong>"</p>
        </div>`;
      return;
    }
    body.innerHTML = `<div class="src-results">${filtered.map(searchResultCard).join('')}</div>`;
  }

  function renderIdleBody() {
    const recent = getRecentSearches();
    body.innerHTML = `
      ${recent.length ? `
        <div class="src-section-head">
          <span>Recent</span>
          <button type="button" class="src-clear-recent" id="srcClearRecent">Clear</button>
        </div>
        <div class="src-chip-row">${recent.map(t => `<button type="button" class="src-chip src-chip--recent" data-term="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}</div>
      ` : ''}
      <div class="src-section-head"><span>Browse a topic</span></div>
      <div class="src-chip-row">${chipHtml}</div>
    `;
    body.querySelector('#srcClearRecent')?.addEventListener('click', clearRecentSearches);
  }
  window.renderSearchIdle = renderIdleBody;

  input.addEventListener('input', () => {
    const v = input.value;
    clearBtn.style.display = v ? 'flex' : 'none';
    if (!v.trim()) { renderIdleBody(); return; }
    runSearch(v.trim());
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && input.value.trim()) addRecentSearch(input.value.trim());
  });
  clearBtn.addEventListener('click', () => { input.value = ''; clearBtn.style.display = 'none'; renderIdleBody(); input.focus(); });

  body.addEventListener('click', e => {
    const chip = e.target.closest('.src-chip');
    if (chip) { input.value = chip.dataset.term; clearBtn.style.display = 'flex'; runSearch(chip.dataset.term); return; }
    const row = e.target.closest('.src-row');
    if (row) {
      addRecentSearch(input.value.trim());
      openReview(row.dataset.productId);
    }
  });

  function close() {
    ov.classList.remove('show');
    document.body.classList.remove('src-lock');
    setTimeout(() => { input.value = ''; clearBtn.style.display = 'none'; }, 250);
  }
  ov.querySelector('#srcBack').addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && ov.classList.contains('show')) close(); });
  window.closeSearchOverlay = close;
}

function openSearchOverlay() {
  ensureSearchOverlay();
  const ov = document.getElementById('searchOverlay');
  document.body.classList.add('src-lock');
  ov.classList.add('show');
  if (typeof window.renderSearchIdle === 'function') window.renderSearchIdle();
  requestAnimationFrame(() => setTimeout(() => document.getElementById('srcInput')?.focus(), 220));
}
window.openSearchOverlay = openSearchOverlay;

function performSearch() {
  const query = (document.getElementById('searchInput').value || '').trim().toLowerCase();
  const ourSection = document.getElementById('ourBooksSection');
  const featuredSections = [
    document.getElementById('featuredSection'),
    document.getElementById('featuredSection2'),
    document.getElementById('featuredSection3')
  ];
  const searchSection = document.getElementById('searchResultsSection');
  const searchGrid = document.getElementById('searchGrid');

  if (!query) { msbSearchActive = false; renderProducts(); return; }

  const filtered = PRODUCTS.filter(p =>
    (p.title || '').toLowerCase().includes(query) || (p.id || '').toLowerCase().includes(query)
  );

  msbSearchActive = true;
  if (ourSection) ourSection.style.display = 'none';
  featuredSections.forEach(s => { if (s) s.style.display = 'none'; });
  if (searchSection) searchSection.style.display = '';
  updateAuthCtaVisibility();

  if (!searchGrid) return;
  if (!filtered.length) {
    searchGrid.innerHTML = `<div style="padding:20px;grid-column:1/-1">No books found for "<strong>${escapeHtml(query)}</strong>"</div>`;
    return;
  }

  renderGrid(searchGrid, filtered);

  const box = document.getElementById('suggestionsBox');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; box.setAttribute('aria-hidden', 'true'); }
}

// close suggestions / close sidebar on outside click
document.addEventListener('click', function (ev) {
  const box = document.getElementById('suggestionsBox');
  const wrapper = document.querySelector('.search-wrapper');
  if (box && wrapper) {
    if (!wrapper.contains(ev.target)) {
      box.style.display = 'none';
      box.innerHTML = '';
    }
  }

  // sidebar close on outside click
  const sidebar = document.getElementById('sidebar');
  const hamburger = document.getElementById('sidebarToggle') || document.querySelector('.hamburger');
  if (sidebar && sidebar.getAttribute('data-open') === 'true') {
    if (!sidebar.contains(ev.target) && hamburger && !hamburger.contains(ev.target)) {
      sidebar.setAttribute('data-open', 'false');
      sidebar.style.left = '-300px';
      sidebar.setAttribute('aria-hidden', 'true');
    }
  }
});

// close sidebar / cart overlay on ESC
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const sidebar = document.getElementById('sidebar');
    if (sidebar && sidebar.getAttribute('data-open') === 'true') {
      sidebar.setAttribute('data-open', 'false');
      sidebar.style.left = '-300px';
      sidebar.setAttribute('aria-hidden', 'true');
    }
    const cartOverlay = document.getElementById('cartOverlay');
    if (cartOverlay && cartOverlay.classList.contains('show')) closeCartOverlay();
    const wishlistDrawer = document.getElementById('wishlistAuthBackdrop');
    if (wishlistDrawer && wishlistDrawer.classList.contains('show')) closeWishlistAuthDrawer();
  }
});

// expose to window
window.toggleSidebar = toggleSidebar;
window.openMyOrders = openMyOrders;
window.openContact = openContact;
window.followYoutube = followYoutube;
window.openCartOverlay = openCartOverlay;
window.closeCartOverlay = closeCartOverlay;
window.proceedCartToPayment = proceedCartToPayment;
window.openReview = openReview;
window.showSuggestions = showSuggestions;
window.performSearch = performSearch;
window.openSearchOverlay = openSearchOverlay;
window.openWishlist = openWishlist;
window.toggleWishlist = toggleWishlist;
window.isInWishlist = isInWishlist;
window.getWishlist = getWishlist;
window.wishlistToggleButton = wishlistToggleButton;
window.openWishlistAuthDrawer = openWishlistAuthDrawer;
window.closeWishlistAuthDrawer = closeWishlistAuthDrawer;
window.fetchWishlist = fetchWishlist;
window.isWishlistFetched = () => wishlistFetched;

// ── Currency switch (₦ ⇄ $) — repaint prices already on screen ───────────────
if (window.MSBCurrency) {
  window.MSBCurrency.onChange(function () {
    try { renderProducts(); } catch (e) {}
    try { renderCartOverlay(); } catch (e) {}
    try { updateVoucherBanner(); } catch (e) {}
  });
}
