// server/author-catalog.js
// Makes books published through MindShift Publishing (authorBooks/{id}, status 'published') sellable by the
// existing store. They are loaded into the same PRODUCTS map the store already uses, so the cart, checkout,
// book page, library, order emails and affiliate links all work for them with no special cases.
//
//  - Entries are tagged  source:'author'  and shown under "Featured Books by Other Authors" (category:'featured').
//  - The PDF lives in Cloudinary as a PRIVATE (authenticated) raw file. /dl/:token streams it through this server
//    using a short-lived signed URL, so the Cloudinary link is never exposed to buyers.
//  - Loaded at startup, refreshed every minute, and on demand (ensure) when an unknown id is requested.
const express = require('express');
const crypto = require('crypto');
const fetch = require('node-fetch');

const ID_RE = /^[A-Za-z0-9]{20}$/;
const CLOUD = process.env.CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;

module.exports = function createAuthorCatalog({ admin, db, PRODUCTS, validateDownloadToken, shortCodes }) {
  const router = express.Router();
  const own = new Set();            // ids this module has put into PRODUCTS
  const miss = new Map();           // id -> time of last "not found" (stops bogus ids hammering Firestore)

  // A discount is on while a percentage is set and its end time (if the author gave one) hasn't passed.
  function discountOf(b) {
    const pct = Number(b.discountPercent);
    if (!(pct >= 1 && pct <= 90)) return null;
    const endsAt = b.discountEndsAt && b.discountEndsAt.toMillis ? b.discountEndsAt.toMillis() : null;
    if (endsAt && Date.now() >= endsAt) return null;
    return { pct, endsAt };
  }
  function toProduct(id, b) {
    const free = b.isFree === true;   // a free book: reader pays ₦0 (still goes through checkout), no discount, no royalty
    const list = free ? 0 : Math.round(Number(b.priceNGN)), d = free ? null : discountOf(b);
    // priceNGN is what the reader pays (checkout, royalties and affiliate commissions all follow it); originalPriceNGN is the crossed-out list price.
    return {
      id, source: 'author', category: 'featured',
      title: b.title, priceUSD: null, isFree: free, priceNGN: d ? Math.max(100, Math.round(list * (100 - d.pct) / 100)) : list, originalPriceNGN: d ? list : null,
      discountPercent: d ? d.pct : null, discountEndsAt: d ? d.endsAt : null,
      coverPath: null, coverUrl: b.coverUrl || null, pdfPath: null, authorFile: { publicId: b.manuscript.publicId }, ownPreview: (b.preview && b.preview.publicId) || null,
      // Preview button only if the author uploaded one or asked us to create it
      preview: (b.preview && b.preview.publicId) || b.previewAuto === true ? { pdf: '/api/author-preview/' + id, badge: '📖 Free Preview' } : null,
      author: b.authorName || 'MindShift Publishing', authorUid: b.authorUid, publishedAt: b.publishedAt && b.publishedAt.toMillis ? b.publishedAt.toMillis() : null, description: b.description || '',
      genre: b.categoryLabel || null, language: b.language || 'English', pages: null, _at: Date.now(),
      // Search: the author's keywords + topics + category all find the book in the store search
      keywords: [...(b.keywords || []), ...(b.subcategories || [])].slice(0, 12)
    };
  }
  // Selar-style short link  mindshiftbooks.shop/<code>. Deterministic from the book id (7 chars, always contains a digit so it
  // can never shadow a real page like /account), made unique against every code already in use, and saved on the book.
  function codeFor(id, salt) {
    const h = crypto.createHash('sha1').update('msb-book:' + id + (salt ? ':' + salt : '')).digest();
    let code = BigInt('0x' + h.toString('hex').slice(0, 12)).toString(36).slice(0, 7).padStart(7, 'x');
    if (!/\d/.test(code)) code = code.slice(0, 6) + String(h[0] % 10);
    return code;
  }
  function assignCode(id, existing) {
    const free = (c) => { const owner = shortCodes && shortCodes.lookup ? shortCodes.lookup(c) : null; return !owner || owner === id; };
    if (existing && /^[a-z0-9]{6,8}$/.test(existing) && free(existing)) return existing;
    for (let salt = 0; salt < 20; salt++) { const c = codeFor(id, salt); if (free(c)) return c; }
    return codeFor(id, Date.now());
  }
// When a discount has an end time, refresh that book the moment it passes so the old price returns right away.
  const expiryTimers = new Map();
  function scheduleExpiry(id, endsAt) {
    clearTimeout(expiryTimers.get(id)); expiryTimers.delete(id);
    const ms = endsAt ? endsAt - Date.now() + 1500 : 0;
    if (ms > 0 && ms < 2147000000) {
      const t = setTimeout(() => { expiryTimers.delete(id); if (PRODUCTS[id]) PRODUCTS[id]._at = 0; ensure([id]); }, ms);
      if (t.unref) t.unref(); expiryTimers.set(id, t);
    }
  }
  function put(id, b, ref) {
    if (PRODUCTS[id] && PRODUCTS[id].source !== 'author') return false;   // never touch the store's own books
    const sellable = b && b.status === 'published' && b.manuscript && b.manuscript.publicId && (Number(b.priceNGN) > 0 || b.isFree === true);
    if (sellable) {
      const code = assignCode(id, b.shortCode);
      if (shortCodes && shortCodes.register) shortCodes.register(code, id);
      PRODUCTS[id] = { ...toProduct(id, b), shortCode: code }; own.add(id);
      scheduleExpiry(id, PRODUCTS[id].discountEndsAt);
      if (ref && b.shortCode !== code) ref.update({ shortCode: code }).catch(() => null);   // remember it so the link never changes
      return true;
    }
    if (own.has(id)) {
      if (PRODUCTS[id] && PRODUCTS[id].shortCode && shortCodes && shortCodes.unregister) shortCodes.unregister(PRODUCTS[id].shortCode);
      delete PRODUCTS[id]; own.delete(id);
    }
    return false;
  }

  async function sync() {
    if (!db) return;
    try {
      const snap = await db.collection('authorBooks').where('status', '==', 'published').limit(1000).get();
      const seen = new Set();
      snap.forEach(d => { if (put(d.id, d.data(), d.ref)) seen.add(d.id); });
      for (const id of [...own]) if (!seen.has(id)) {   // unpublished / removed
        if (PRODUCTS[id] && PRODUCTS[id].shortCode && shortCodes && shortCodes.unregister) shortCodes.unregister(PRODUCTS[id].shortCode);
        delete PRODUCTS[id]; own.delete(id);
      }
    } catch (e) { console.warn('[author-catalog] sync failed', e.message || e); }
  }
  // The author's published books, for the Books tab on their profile. Served from memory: no Firestore read per visit.
  let firstSync = null;
  router.get('/api/author-books/:uid', async (req, res) => {
    if (!firstSync) firstSync = sync();          // only matters in the first seconds after a restart
    await firstSync;
    const books = [...own].map(id => PRODUCTS[id])
      .filter(p => p && p.authorUid === req.params.uid)
      .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))
      .map(p => ({ id: p.id, title: p.title, coverUrl: p.coverUrl, priceNGN: p.priceNGN, isFree: !!p.isFree, originalPriceNGN: p.originalPriceNGN }));
    res.json({ books });
  });

  // Free preview: the author's own file if they uploaded one, otherwise the first pages (20% of the book, at most 8), cut here.
  // Each preview is made once, saved in Cloudinary, and readers are sent straight there.
  const saved = new Map();          // source publicId -> public URL of its preview
  const jobs = new Map();           // source publicId -> work in progress
  async function buildPreview(publicId, asUploaded) {
    const { PDFDocument, PDFName } = require('pdf-lib');
    const upstream = await fetch(signedDownloadUrl(publicId));
    if (!upstream.ok) throw new Error('download ' + upstream.status);
    const file = await upstream.buffer();
    if (asUploaded) return file;    // the author chose these pages
    const src = await PDFDocument.load(file);
    const total = src.getPageCount();
    if (total < 5) return null;     // too short to give pages away
    const count = Math.max(1, Math.min(8, Math.floor(total * 0.2)));
    // links inside a page can drag other (paid) pages into the copy, so remove them first
    for (let i = 0; i < count; i++) src.getPage(i).node.delete(PDFName.of('Annots'));
    const out = await PDFDocument.create();
    (await out.copyPages(src, [...Array(count).keys()])).forEach(pg => out.addPage(pg));
    return Buffer.from(await out.save());
  }
  // A new book or preview upload has a new publicId, so it gets a new preview name automatically.
  const previewId = (source) => 'mindshift-previews/' + crypto.createHash('sha1').update(source + API_SECRET).digest('hex').slice(0, 24) + '.pdf';
  const previewUrl = (source) => `https://res.cloudinary.com/${CLOUD}/raw/upload/${previewId(source)}`;
  const exists = async (url) => { try { return (await fetch(url, { method: 'HEAD' })).ok; } catch (e) { return false; } };

  async function savePreview(source, pdf) {
    const params = { public_id: previewId(source), timestamp: Math.round(Date.now() / 1000) };
    const toSign = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&') + API_SECRET;
    const body = new URLSearchParams({ ...params, api_key: API_KEY, signature: crypto.createHash('sha1').update(toSign).digest('hex'), file: 'data:application/pdf;base64,' + pdf.toString('base64') });
    const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD}/raw/upload`, { method: 'POST', body });
    if (!r.ok) throw new Error('upload ' + r.status);
  }

  // Resolves to { url } once saved, { pdf } if Cloudinary won't serve it, or null if the book is too short.
  async function preparePreview(source, asUploaded) {
    const url = previewUrl(source);
    if (await exists(url)) { saved.set(source, url); return { url }; }     // made before a restart
    const pdf = await buildPreview(source, asUploaded);
    if (!pdf) return null;
    try {
      await savePreview(source, pdf);
      if (await exists(url)) { saved.set(source, url); return { url }; }
      console.warn('[author-catalog] preview saved but not publicly readable. Check PDF delivery in Cloudinary security settings.');
    } catch (e) { console.warn('[author-catalog] preview save failed', e.message || e); }
    return { pdf };
  }
  router.get('/api/author-preview/:id', async (req, res) => {
    try {
      await ensure([req.params.id]);
      const p = PRODUCTS[req.params.id];
      if (!p || p.source !== 'author' || !p.preview) return res.status(404).end();
      const source = p.ownPreview || p.authorFile.publicId;
      if (saved.has(source)) return res.redirect(302, saved.get(source));
      if (!jobs.has(source)) jobs.set(source, preparePreview(source, !!p.ownPreview).finally(() => jobs.delete(source)));
      const out = await jobs.get(source);
      if (!out) return res.status(404).end();
      if (out.url) return res.redirect(302, out.url);
      res.type('application/pdf').send(out.pdf);
    } catch (e) {
      console.error('[author-catalog] preview failed', req.params.id, e.message || e);
      res.status(502).end();
    }
  });

  // The preview page may be opened before the 1-minute sync has loaded the book.
  router.get('/preview', async (req, res, next) => { await ensure([String(req.query.id || '')]); next(); });

  function startSyncJob() {
    setTimeout(() => { if (!firstSync) firstSync = sync(); }, 3000).unref();
    setInterval(sync, 60 * 1000).unref();
  }

  // Load specific ids right now (used before checkout, the book page and downloads).
  async function ensure(ids) {
    if (!db) return;
    for (const id of [].concat(ids || [])) {
      if (!ID_RE.test(String(id))) continue;
      const cur = PRODUCTS[id];
      if (cur && cur.source !== 'author') continue;
      const discountPassed = !!(cur && cur.discountEndsAt && Date.now() >= cur.discountEndsAt);
      if (cur && !discountPassed && Date.now() - (cur._at || 0) < 30000) continue;
      if (!cur && miss.get(id) && Date.now() - miss.get(id) < 30000) continue;
      try {
        const snap = await db.collection('authorBooks').doc(id).get();
        if (!snap.exists || !put(id, snap.data(), snap.ref)) { if (!cur) miss.set(id, Date.now()); }
      } catch (e) { console.warn('[author-catalog] ensure failed', id, e.message || e); }
    }
  }

  // A short link that isn't in memory yet (e.g. the first seconds after a restart) -> look it up by the code saved on the book.
  const codeMiss = new Map();
  async function resolveCode(raw) {
    const code = String(raw || '').toLowerCase();
    if (!db || !/^[a-z0-9]{6,8}$/.test(code) || !/\d/.test(code)) return null;       // our codes always contain a digit
    const known = shortCodes && shortCodes.lookup ? shortCodes.lookup(code) : null; if (known) return known;
    if (codeMiss.get(code) && Date.now() - codeMiss.get(code) < 10 * 60 * 1000) return null;
    try {
      const snap = await db.collection('authorBooks').where('shortCode', '==', code).limit(1).get();
      if (!snap.empty) { const d = snap.docs[0]; if (put(d.id, d.data(), d.ref)) return d.id; }
    } catch (e) { console.warn('[author-catalog] resolveCode failed', e.message || e); }
    codeMiss.set(code, Date.now());
    return null;
  }

  // Signed, 5-minute Cloudinary download URL for a private raw file.
  function signedDownloadUrl(publicId) {
    const ts = Math.round(Date.now() / 1000);
    const params = { expires_at: ts + 300, public_id: publicId, timestamp: ts, type: 'authenticated' };
    const toSign = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&') + API_SECRET;
    const signature = crypto.createHash('sha1').update(toSign).digest('hex');
    const q = new URLSearchParams({ ...params, signature, api_key: API_KEY });
    return `https://api.cloudinary.com/v1_1/${CLOUD}/raw/download?${q.toString()}`;
  }

  // Streams a private manuscript to `res` (used for buyer downloads and the admin's review preview).
  async function manuscriptBuffer(publicId) {
    if (!CLOUD || !API_KEY || !API_SECRET) throw new Error('File storage is not configured.');
    const upstream = await fetch(signedDownloadUrl(publicId));
    if (!upstream.ok) throw new Error('Cloudinary download failed ' + upstream.status);
    return upstream.buffer ? upstream.buffer() : Buffer.from(await upstream.arrayBuffer());
  }

  async function streamManuscript(publicId, res, filename, disposition) {
    if (!CLOUD || !API_KEY || !API_SECRET) return res.status(500).type('text/plain').send('File storage is not configured.');
    const upstream = await fetch(signedDownloadUrl(publicId));
    if (!upstream.ok) { console.error('[author-catalog] Cloudinary download failed', upstream.status); return res.status(502).type('text/plain').send('File unavailable.'); }
    res.setHeader('Content-Disposition', `${disposition || 'attachment'}; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    upstream.body.on('error', () => res.destroy());
    upstream.body.pipe(res);
  }

  // Intercepts /dl/:token for author books; everything else falls through to the store's own handler.
  router.get('/dl/:token', async (req, res, next) => {
    try {
      const productId = validateDownloadToken(req.params.token);
      if (!productId || !ID_RE.test(productId) || (PRODUCTS[productId] && PRODUCTS[productId].source !== 'author')) return next();
      await ensure([productId]);
      const product = PRODUCTS[productId];
      if (!product || product.source !== 'author') return next();       // unpublished since purchase -> store's 404
      if (!CLOUD || !API_KEY || !API_SECRET) return res.status(500).type('text/plain').send('File unavailable. Please contact support.');
      const upstream = await fetch(signedDownloadUrl(product.authorFile.publicId));
      if (!upstream.ok) {
        console.error('[author-catalog] Cloudinary download failed', upstream.status, productId);
        return res.status(502).type('text/plain').send('File unavailable. Please contact support.');
      }
      if (db) db.collection('events').add({ type: 'download', productId, createdAt: admin.firestore.Timestamp.now() }).catch(() => null);
      const fname = (String(product.title).replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'book') + '.pdf';
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      upstream.body.on('error', () => res.destroy());
      upstream.body.pipe(res);
    } catch (e) {
      console.error('[author-catalog] /dl error', e);
      if (!res.headersSent) res.status(500).type('text/plain').send('Could not serve file.');
    }
  });

  // The author's public profile for the book page.
  const profiles = new Map();   // uid -> { at, value }
  async function authorProfile(uid) {
    if (!db || !uid) return null;
    const key = uid, hit = profiles.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
    let value = null;
    try {
      const us = await db.collection('users').doc(uid).get();
      const u = us.exists ? us.data() : {};
      let name = String(u.name || u.displayName || '').trim(), photo = u.photo || '';
      if (!name || !photo) {
        try { const r = await admin.auth().getUser(uid); name = name || r.displayName || ''; photo = photo || r.photoURL || ''; } catch (e) {}
      }
      name = name.slice(0, 60);
      if (name) {
        value = { name, photo, bio: u.bio || '', link: u.username ? '/profile/@' + encodeURIComponent(u.username) : '/profile?uid=' + encodeURIComponent(uid) };
      }
    } catch (e) { console.warn('[author-catalog] profile failed', uid, e.message || e); return null; }
    profiles.set(key, { at: Date.now(), value });
    return value;
  }

  // Load an author book before the book-detail API answers (the page may be opened before the 1-minute sync).
  router.get('/api/product/:id', async (req, res, next) => {
    await ensure([req.params.id]);
    const p = PRODUCTS[req.params.id];
    if (p && p.source === 'author') p.authorProfile = await authorProfile(p.authorUid);
    next();
  });

  return { router, ensure, sync, startSyncJob, streamManuscript, manuscriptBuffer, resolveCode, codeFor };
};
