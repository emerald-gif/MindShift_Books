// server/affiliate-attribution.js
// Product-specific affiliate attribution for the main storefront.
//
//   Affiliate + Product + Qualifying Purchase = Commission
//
// What lives here (the affiliate *dashboard* lives in the separate affiliate service):
//   • GET  /api/affiliate/catalog   eligible books + commission info (read by the affiliate service)
//   • POST /api/aff/click           records a click on an affiliate+book link, returns a clickId
//   • validateAttribution()         server-side check of what the browser claims at checkout
//   • recordCheckoutStarts()        abandoned-checkout tracking (no customer details stored)
//   • createCommissions()           one Pending commission per attributed book, at fulfilment
//   • settleDueCommissions()        Pending -> Confirmed once the hold period has passed
//   • reverseCommissionsForOrder()  refund / cancel adjustments
//
// Firestore collections (all shared with the affiliate service):
//   affiliateLinks/{linkId}            one per affiliate + book (created by the affiliate service)
//   affiliateClicks/{clickId}          one per counted click
//   affiliateClickKeys/{...}           once-per-visitor-per-link-per-day claim (also stores the clickId)
//   affiliateVisitors/{linkId}_{vid}   first-time-visitor claim (for the "unique visitors" metric)
//   affiliateDaily/{code}_{YYYY-MM-DD} per-day, per-book counters that power the analytics screen
//   affiliateCheckouts/{...}           checkouts that started on an affiliate link
//   affiliateCommissions/{...}         commission ledger: pending | confirmed | cancelled | refunded
//   affiliateProducts/{productId}      optional admin override: { enabled, commissionRate }
//   settings/affiliate                 optional config: { attributionWindowDays, commissionHoldDays, defaultCommissionRate }
//
// Doc ids for commissions/checkouts start with "<affiliateCode>_<inverted timestamp>" so an
// affiliate's newest records can be listed with a plain document-id range query — no composite
// Firestore index needed.

const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const activityMail = require('./activity-mail');   // template 15: affiliate activity emails (respects each affiliate's notification settings)

const DAY_MS = 86400000;
const LAGOS_OFFSET_MS = 3600000; // Nigeria is UTC+1 all year

const DEFAULTS = {
  attributionWindowDays: 30,   // how long a click keeps crediting purchases of the SAME book
  commissionHoldDays: 7,       // Pending -> Confirmed delay (covers refund requests)
  defaultCommissionRate: 0.15  // used when a book has no admin-set rate
};

function lagosDay(ms = Date.now()) {
  return new Date(ms + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}
function invertedTs(ms = Date.now()) {
  return String(9999999999999 - ms).padStart(13, '0');
}
function num(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

module.exports = function createAffiliateAttribution({ admin, db, PRODUCTS, getExchangeRate, requireAdminApi, publicBaseUrl, notify }) {
  const ngn = (n) => '₦' + Math.round(n).toLocaleString('en-NG');
  const router = express.Router();
  const FV = admin.firestore.FieldValue;
  const TS = admin.firestore.Timestamp;
  const BASE = (publicBaseUrl || process.env.PUBLIC_URL || 'https://mindshiftbooks.shop').replace(/\/$/, '');

  // ── Settings (configurable, never hard-coded) ────────────────────────────
  // Precedence: Firestore settings/affiliate > env var > default.
  let settingsCache = { at: 0, value: null };
  async function getSettings() {
    if (settingsCache.value && Date.now() - settingsCache.at < 60000) return settingsCache.value;
    let remote = {};
    try {
      const snap = await db.collection('settings').doc('affiliate').get();
      if (snap.exists) remote = snap.data() || {};
    } catch (e) { /* fall back to env/defaults */ }
    const value = {
      attributionWindowDays: num(remote.attributionWindowDays ?? process.env.AFFILIATE_ATTRIBUTION_WINDOW_DAYS, 1, 365, DEFAULTS.attributionWindowDays),
      commissionHoldDays: num(remote.commissionHoldDays ?? process.env.AFFILIATE_COMMISSION_HOLD_DAYS, 0, 90, DEFAULTS.commissionHoldDays),
      defaultCommissionRate: num(remote.defaultCommissionRate ?? process.env.AFFILIATE_DEFAULT_COMMISSION_RATE, 0.01, 0.9, DEFAULTS.defaultCommissionRate)
    };
    settingsCache = { at: Date.now(), value };
    return value;
  }

  // ── Product eligibility + commission rate ────────────────────────────────
  // Admin controls (later) write affiliateProducts/{productId}. Until a book has an override,
  // MindShift's own ("ours") books are eligible at the default rate; other-author "featured"
  // books are sold off-site and never eligible.
  let overridesCache = { at: 0, map: {} };
  async function getOverrides() {
    if (Date.now() - overridesCache.at < 60000) return overridesCache.map;
    const map = {};
    try {
      const snap = await db.collection('affiliateProducts').get();
      snap.forEach(d => { map[d.id] = d.data() || {}; });
    } catch (e) { /* no overrides */ }
    overridesCache = { at: Date.now(), map };
    return map;
  }
  // Books published by authors (authorBooks/{id}). Their commission is set by the AUTHOR (no platform default),
  // and an author can also invite one specific affiliate on special terms (affiliateInvites).
  // What a buyer pays for an author's book right now (same rule as the store: an active discount applies).
  function sellingPrice(b) {
    const list = Math.round(Number(b.priceNGN) || 0), pct = Number(b.discountPercent) || 0;
    const ends = b.discountEndsAt && b.discountEndsAt.toMillis ? b.discountEndsAt.toMillis() : null;
    return list && pct > 0 && pct < 100 && !(ends && Date.now() >= ends) ? Math.max(100, Math.round(list * (100 - pct) / 100)) : list;
  }
  async function getAuthorProductConfig(productId) {
    if (!/^[A-Za-z0-9_-]{6,60}$/.test(String(productId || ''))) return null;
    const snap = await db.collection('authorBooks').doc(productId).get();
    if (!snap.exists) return null;
    const b = snap.data();
    if (b.status !== 'published') return null;
    const rate = num(b.affiliateRate, 0.01, 0.9, 0);
    return {
      source: 'author', authorUid: b.authorUid,
      product: { id: productId, title: b.title, author: b.authorName || 'MindShift Publishing', genre: b.categoryLabel || 'Books', priceNGN: sellingPrice(b), coverPath: null, coverUrl: b.coverUrl || null },
      enabled: b.affiliateEnabled === true && rate > 0,
      rate
    };
  }
  // What THIS link earns. An accepted invite on the link wins (special terms, works even if the book isn't
  // open to everyone); otherwise the book must be open to all affiliates at its public rate.
  async function resolveLinkTerms(link, cfg) {
    if (!cfg) return null;
    let terms = null;
    if (cfg.source === 'author' && link.inviteId) {
      const inv = await db.collection('affiliateInvites').doc(link.inviteId).get();
      const i = inv.exists ? inv.data() : null;
      if (i && i.status === 'accepted' && i.productId === link.productId && i.affiliateCode === link.affiliateCode) {
        terms = { rate: num(i.commissionRate, 0.01, 0.9, 0), invited: true };
      }
    }
    if (!terms && cfg.enabled) terms = { rate: cfg.rate, invited: false };
    if (!terms || !(terms.rate > 0)) return null;
    if (cfg.source === 'author') {
      // Never pay out more than the author's own royalty share.
      let royaltyRate = 0.90;
      try { const s = await db.collection('settings').doc('publishing').get(); if (s.exists) royaltyRate = num(s.data().authorRoyaltyRate, 0.1, 0.95, 0.90); } catch (e) {}
      terms.rate = Math.min(terms.rate, royaltyRate);
    }
    return terms;
  }
  async function getProductConfig(productId) {
    const product = PRODUCTS[productId];
    if (!product || product.source === 'author') return getAuthorProductConfig(productId);
    if (product.category !== 'ours') return null;
    const [settings, overrides] = await Promise.all([getSettings(), getOverrides()]);
    const o = overrides[productId] || {};
    return {
      product,
      enabled: o.enabled !== false,
      rate: num(o.commissionRate, 0.01, 0.9, settings.defaultCommissionRate)
    };
  }
  async function priceNgn(product) {
    if (product.priceNGN) return Math.round(Number(product.priceNGN));
    if (product.priceUSD) return Math.round(Number(product.priceUSD) * Number(await getExchangeRate()));
    return 0;
  }

  // ── GET /api/affiliate/catalog ───────────────────────────────────────────
  // Public product data only (what the store page already shows) + commission terms.
  router.get('/api/affiliate/catalog', async (req, res) => {
    try {
      const settings = await getSettings();
      const all = req.query.all === '1';   // admin view: include books switched off
      const out = [];
      for (const id of Object.keys(PRODUCTS)) {
        if (!all && PRODUCTS[id].source === 'author') continue;   // listed once, from the query below
        const cfg = await getProductConfig(id);
        if (!cfg || (!cfg.enabled && !all)) continue;
        const p = cfg.product;
        const price = await priceNgn(p);
        if (!price) continue;
        out.push({
          id: p.id,
          title: p.title,
          author: p.author || 'MindShift Books',
          category: p.genre || 'Books',
          priceNGN: price,
          enabled: cfg.enabled,
          commissionRate: cfg.rate,
          commissionPerSale: Math.round(price * cfg.rate),
          // Small resized WebP from the site's image optimizer (the originals are 1MB+).
          coverUrl: p.coverPath ? `${BASE}/_img?src=${encodeURIComponent('/' + String(p.coverPath).replace(/^\/+/, ''))}&w=240` : null,
          bookUrl: `${BASE}/review?id=${encodeURIComponent(p.id)}`
        });
      }
      if (!all) {
        const ab = await db.collection('authorBooks').where('status', '==', 'published').where('affiliateEnabled', '==', true).limit(300).get();
        ab.forEach(d => {
          const b = d.data();
          const rate = num(b.affiliateRate, 0.01, 0.9, 0), price = sellingPrice(b);
          if (!rate || !price) return;
          out.push({
            id: d.id, title: b.title, author: b.authorName || 'MindShift Publishing', category: b.categoryLabel || 'Books',
            priceNGN: price, enabled: true, commissionRate: rate, commissionPerSale: Math.round(price * rate),
            coverUrl: b.coverUrl || null, bookUrl: `${BASE}/review?id=${encodeURIComponent(d.id)}`, source: 'author'
          });
        });
      }
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ products: out, attributionWindowDays: settings.attributionWindowDays, holdDays: settings.commissionHoldDays, defaultCommissionRate: settings.defaultCommissionRate });
    } catch (err) {
      console.error('/api/affiliate/catalog error', err);
      res.status(500).json({ error: 'Could not load the catalog.' });
    }
  });

  // ── POST /api/aff/click ──────────────────────────────────────────────────
  // Called by the storefront (auth.js) when a visitor lands with ?aff=<linkId>.
  const clickLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false, message: { ok: false } });
  router.post('/api/aff/click', clickLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { linkId, vid } = req.body || {};
      if (!/^[A-Za-z0-9_-]{6,32}$/.test(String(linkId || ''))) return res.json({ ok: false });

      const linkSnap = await db.collection('affiliateLinks').doc(linkId).get();
      if (!linkSnap.exists) return res.json({ ok: false });
      const link = linkSnap.data();
      const affSnap = await db.collection('affiliates').doc(link.affiliateCode).get();
      if (!affSnap.exists || (affSnap.data().status || 'active') !== 'active') return res.json({ ok: false });
      const cfg = await getProductConfig(link.productId);
      if (!(await resolveLinkTerms(link, cfg))) return res.json({ ok: false });
      const settings = await getSettings();

      const visitor = (typeof vid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(vid))
        ? vid
        : crypto.createHash('sha1').update(String(req.ip || '') + '|' + String(req.get('user-agent') || '')).digest('hex').slice(0, 24);
      const day = lagosDay();
      const now = TS.now();

      // One counted click per visitor, per link, per (Lagos) day. The claim doc also remembers the
      // clickId so a reload or second tab gets the same id back instead of inflating the numbers.
      const keyRef = db.collection('affiliateClickKeys').doc(`${linkId}_${visitor}_${day}`);
      const clickRef = db.collection('affiliateClicks').doc();
      let clickId = clickRef.id;
      let counted = true;
      try {
        await keyRef.create({ clickId, linkId, code: link.affiliateCode, createdAt: now, expireAt: TS.fromMillis(Date.now() + 3 * DAY_MS) });
      } catch (e) {
        if (e.code === 6 || /already exists/i.test(e.message || '')) {
          counted = false;
          const existing = await keyRef.get();
          clickId = (existing.exists && existing.data().clickId) || clickId;
        } else { throw e; }
      }

      if (counted) {
        let isNewVisitor = false;
        try {
          await db.collection('affiliateVisitors').doc(`${linkId}_${visitor}`).create({ linkId, createdAt: now });
          isNewVisitor = true;
        } catch (e) { /* already seen this visitor on this link */ }

        const batch = db.batch();
        batch.set(clickRef, {
          clickId, linkId, affiliateCode: link.affiliateCode, productId: link.productId,
          vid: visitor, createdAt: now
        });
        batch.set(db.collection('affiliateDaily').doc(`${link.affiliateCode}_${day}`), {
          code: link.affiliateCode, date: day,
          byProduct: { [link.productId]: { clicks: FV.increment(1), uniques: FV.increment(isNewVisitor ? 1 : 0) } }
        }, { merge: true });
        batch.update(linkSnap.ref, { clicks: FV.increment(1) });
        // Legacy counter the admin Affiliates tab still reads.
        batch.update(affSnap.ref, { clicks: FV.increment(1) });
        await batch.commit();
      }

      return res.json({ ok: true, clickId, productId: link.productId, windowDays: settings.attributionWindowDays });
    } catch (err) {
      console.error('/api/aff/click error', err);
      return res.json({ ok: false });
    }
  });

  // ── Checkout-time validation ─────────────────────────────────────────────
  // The browser says "these clicks led to this cart". Nothing is trusted: each claim is checked
  // against the click + link records, the same book, the attribution window and the affiliate's status.
  async function validateAttribution(raw, productIds, buyer) {
    const out = [];
    if (!db || !Array.isArray(raw) || !raw.length) return out;
    try {
      const settings = await getSettings();
      const windowMs = settings.attributionWindowDays * DAY_MS;
      const allowed = new Set(productIds);
      const seen = new Set();
      for (const a of raw.slice(0, 20)) {
        if (!a || typeof a !== 'object') continue;
        const { productId, linkId, clickId } = a;
        if (!allowed.has(productId) || seen.has(productId)) continue;     // RULE 1/3: only the book that was linked
        if (!/^[A-Za-z0-9_-]{6,32}$/.test(String(linkId || '')) || !/^[A-Za-z0-9]{10,40}$/.test(String(clickId || ''))) continue;

        const clickSnap = await db.collection('affiliateClicks').doc(clickId).get();
        if (!clickSnap.exists) continue;
        const click = clickSnap.data();
        if (click.linkId !== linkId || click.productId !== productId) continue;
        const clickMs = click.createdAt && click.createdAt.toMillis ? click.createdAt.toMillis() : 0;
        if (!clickMs || Date.now() - clickMs > windowMs) continue;        // RULE 5: configurable window

        const affSnap = await db.collection('affiliates').doc(click.affiliateCode).get();
        if (!affSnap.exists) continue;
        const aff = affSnap.data();
        if ((aff.status || 'active') !== 'active') continue;
        // Affiliates don't earn on their own purchases.
        if (buyer && ((buyer.uid && aff.uid === buyer.uid) || (buyer.email && aff.email && String(aff.email).toLowerCase() === buyer.email))) continue;
        const cfg = await getProductConfig(productId);
        const linkSnap = await db.collection('affiliateLinks').doc(linkId).get();
        if (!linkSnap.exists || linkSnap.data().affiliateCode !== click.affiliateCode) continue;
        if (!(await resolveLinkTerms(linkSnap.data(), cfg))) continue;

        seen.add(productId);
        out.push({ productId, linkId, clickId, affiliateCode: click.affiliateCode });
      }
    } catch (e) {
      console.warn('[affiliate] validateAttribution failed (continuing without attribution):', e.message || e);
    }
    return out;
  }

  // ── Abandoned-checkout tracking ──────────────────────────────────────────
  // Stores product + amount + affiliate only. No email, phone, name or payment details.
  async function recordCheckoutStarts({ reference, attributions, items }) {
    if (!db || !reference || !Array.isArray(attributions) || !attributions.length) return;
    try {
      const now = Date.now();
      const batch = db.batch();
      attributions.forEach((a, i) => {
        const item = (items || []).find(x => x.id === a.productId);
        const id = `${a.affiliateCode}_${invertedTs(now)}_${crypto.randomBytes(3).toString('hex')}${i}`;
        batch.set(db.collection('affiliateCheckouts').doc(id), {
          checkoutId: id, reference, affiliateCode: a.affiliateCode, productId: a.productId,
          linkId: a.linkId, clickId: a.clickId, amount: item ? item.ngn : 0,
          status: 'started', startedAt: TS.fromMillis(now)
        });
      });
      await batch.commit();
    } catch (e) { console.warn('[affiliate] recordCheckoutStarts failed', e.message || e); }
  }

  // ── Commission creation (called from fulfillOrder, once per paid order) ──
  // One Pending commission per attributed book, computed from what was actually paid for that book
  // (a voucher is shared out across the cart in proportion to each book's price).
  async function createCommissions({ reference, attributions, metadataItems, voucherApplied, voucherAmount }) {
    const created = [];
    if (!db || !Array.isArray(attributions) || !attributions.length) return created;
    try {
      // The checkout is no longer "abandoned" — it converted.
      try {
        const cs = await db.collection('affiliateCheckouts').where('reference', '==', reference).get();
        if (!cs.empty) {
          const b = db.batch();
          cs.forEach(d => b.update(d.ref, { status: 'completed', completedAt: TS.now() }));
          await b.commit();
        }
      } catch (e) { /* non-fatal */ }

      const settings = await getSettings();
      const items = Array.isArray(metadataItems) ? metadataItems : [];
      const cartTotal = items.reduce((s, it) => s + Number(it.ngn || 0), 0);
      const voucher = voucherApplied ? Number(voucherAmount || 0) : 0;
      const nowMs = Date.now();

      for (const a of attributions) {
        const item = items.find(it => it && it.id === a.productId);
        const cfg = await getProductConfig(a.productId);
        if (!item || !cfg) continue;
        const linkDoc = await db.collection('affiliateLinks').doc(a.linkId).get();
        const terms = linkDoc.exists ? await resolveLinkTerms(linkDoc.data(), cfg) : null;
        if (!terms) continue;
        const gross = Number(item.ngn || 0);
        const share = cartTotal > 0 ? voucher * (gross / cartTotal) : 0;
        const net = Math.max(0, gross - share);
        const amount = Math.round(net * terms.rate);
        if (amount <= 0) continue;

        const affRef = db.collection('affiliates').doc(a.affiliateCode);
        const affSnap = await affRef.get();
        if (!affSnap.exists || (affSnap.data().status || 'active') !== 'active') continue;

        const commissionId = `${a.affiliateCode}_${invertedTs(nowMs)}_${crypto.randomBytes(3).toString('hex')}`;
        const day = lagosDay(nowMs);
        const batch = db.batch();
        batch.set(db.collection('affiliateCommissions').doc(commissionId), {
          commissionId,
          affiliateCode: a.affiliateCode,
          productId: a.productId,
          bookTitle: cfg.product.title,
          linkId: a.linkId,
          clickId: a.clickId,
          orderReference: reference,     // orderId
          paymentId: reference,          // Paystack reference confirms the payment
          saleAmount: Math.round(net),
          rate: terms.rate,
          amount,
          status: 'pending',
          day,
          createdAt: TS.fromMillis(nowMs),
          availableAt: TS.fromMillis(nowMs + settings.commissionHoldDays * DAY_MS),
          model: 'product_v2',
          source: cfg.source || 'ours',
          invited: !!terms.invited
        });
        batch.update(affRef, { sales: FV.increment(1), pendingCommission: FV.increment(amount) });
        batch.set(db.collection('affiliateDaily').doc(`${a.affiliateCode}_${day}`), {
          code: a.affiliateCode, date: day,
          byProduct: { [a.productId]: { sales: FV.increment(1), commission: FV.increment(amount) } }
        }, { merge: true });
        batch.update(db.collection('affiliateLinks').doc(a.linkId), { sales: FV.increment(1) });
        await batch.commit();
        created.push({ commissionId, productId: a.productId, affiliateCode: a.affiliateCode, amount });
        activityMail.emailEvent({ app: 'affiliate', id: a.affiliateCode, kind: 'sale', params: { title: cfg.product.title, commission: amount, rate: terms.rate, holdText: activityMail.holdText(settings.commissionHoldDays) } });
        if (notify && affSnap.data().uid) notify({ uid: affSnap.data().uid, app: 'affiliate', kind: 'sale', title: `New sale: ${cfg.product.title}`, body: `You earned ${ngn(amount)} commission${terms.invited ? ' (your special rate)' : ''}. It shows as Pending until it’s confirmed.`, link: '#sales' });
      }
    } catch (e) {
      console.error('[affiliate] createCommissions FAILED', { reference }, e);
    }
    return created;
  }

  // ── Pending -> Confirmed ─────────────────────────────────────────────────
  // Once the hold period has passed, a commission moves into the affiliate's `earned` balance, which
  // is what the weekly payout run already pays out from. Transactional, so running twice is harmless.
  async function settleDueCommissions() {
    if (!db) return { settled: 0 };
    let settled = 0;
    try {
      const snap = await db.collection('affiliateCommissions').where('status', '==', 'pending').limit(500).get();
      const nowMs = Date.now();
      const due = snap.docs.filter(d => {
        const c = d.data();
        const t = c.availableAt;
        return !c.flagged && t && t.toMillis && t.toMillis() <= nowMs;   // disputed (flagged) ones wait for an admin
      });
      // A suspended affiliate's pending commissions are held (not auto-confirmed) until an admin
      // reactivates them or reverses the commissions by hand.
      const statusByCode = {}, uidByCode = {}, confirmedBy = {};
      for (const code of new Set(due.map(d => d.data().affiliateCode))) {
        const a = await db.collection('affiliates').doc(code).get();
        statusByCode[code] = a.exists ? (a.data().status || 'active') : 'missing';
        uidByCode[code] = a.exists ? a.data().uid : null;
      }
      for (const doc of due) {
        if (statusByCode[doc.data().affiliateCode] !== 'active') continue;
        try {
          await db.runTransaction(async t => {
            const cs = await t.get(doc.ref);
            if (!cs.exists || cs.data().status !== 'pending') return;
            const c = cs.data();
            t.update(doc.ref, { status: 'confirmed', confirmedAt: TS.now() });
            t.update(db.collection('affiliates').doc(c.affiliateCode), {
              earned: FV.increment(c.amount),
              pendingCommission: FV.increment(-c.amount)
            });
            settled += 1;
            const cb = confirmedBy[c.affiliateCode] || (confirmedBy[c.affiliateCode] = { n: 0, amount: 0 }); cb.n += 1; cb.amount += c.amount;
          });
        } catch (e) { console.warn('[affiliate] settle failed for', doc.id, e.message || e); }
      }
      for (const code of Object.keys(confirmedBy)) activityMail.emailEvent({ app: 'affiliate', id: code, kind: 'available', params: { amount: confirmedBy[code].amount, count: confirmedBy[code].n } });
      if (notify) for (const code of Object.keys(confirmedBy)) if (uidByCode[code]) notify({ uid: uidByCode[code], app: 'affiliate', kind: 'available', title: `${ngn(confirmedBy[code].amount)} is now available`, body: `${confirmedBy[code].n} commission${confirmedBy[code].n === 1 ? ' was' : 's were'} confirmed and added to your available balance.`, link: '#wallet' });
    } catch (e) { console.warn('[affiliate] settleDueCommissions failed', e.message || e); }
    return { settled };
  }
  function startSettlementJob() {
    const run = () => settleDueCommissions().then(r => { if (r.settled) console.log(`[affiliate] confirmed ${r.settled} commission(s)`); });
    setTimeout(run, 45 * 1000).unref();
    setInterval(run, 30 * 60 * 1000).unref();
  }

  // ── Refunds / cancellations (RULE 6) ─────────────────────────────────────
  // Reverses the commission(s) of an order. A Pending one just disappears from pending; a Confirmed
  // one is taken back out of `earned` (if it was already paid out, the balance goes negative and
  // nets off the affiliate's next earnings).
  async function reverseCommissionsForOrder(reference, newStatus, productId, reason) {
    if (!db) return { reversed: 0 };
    if (!['refunded', 'cancelled'].includes(newStatus)) throw new Error('status must be refunded or cancelled');
    const snap = await db.collection('affiliateCommissions').where('orderReference', '==', reference).get();
    let reversed = 0; const reversedRows = [];
    for (const doc of snap.docs) {
      if (productId && doc.data().productId !== productId) continue;
      await db.runTransaction(async t => {
        const cs = await t.get(doc.ref);
        if (!cs.exists) return;
        const c = cs.data();
        if (c.status === 'refunded' || c.status === 'cancelled') return;
        const wasConfirmed = c.status === 'confirmed';
        t.update(doc.ref, { status: newStatus, reversedAt: TS.now(), reversedFrom: c.status });
        t.update(db.collection('affiliates').doc(c.affiliateCode), wasConfirmed
          ? { earned: FV.increment(-c.amount), sales: FV.increment(-1) }
          : { pendingCommission: FV.increment(-c.amount), sales: FV.increment(-1) });
        t.set(db.collection('affiliateDaily').doc(`${c.affiliateCode}_${c.day || lagosDay()}`), {
          byProduct: { [c.productId]: { sales: FV.increment(-1), commission: FV.increment(-c.amount) } }
        }, { merge: true });
        reversed += 1;
        reversedRows.push(c);
      });
    }
    for (const c of reversedRows) activityMail.emailEvent({ app: 'affiliate', id: c.affiliateCode, kind: 'refund', params: { title: c.bookTitle, amount: c.amount, status: newStatus, reason } });
    if (notify) for (const c of reversedRows) {
      const a = await db.collection('affiliates').doc(c.affiliateCode).get();
      if (a.exists && a.data().uid) notify({ uid: a.data().uid, app: 'affiliate', kind: 'refund', title: `Sale ${newStatus}: ${c.bookTitle || 'a book'}`, body: `Your ${ngn(c.amount)} commission on this order was reversed.${reason ? ' Reason: ' + reason : ''}`, link: '#sales' });
    }
    return { reversed };
  }

  // Minimal admin hook so refunds can be applied today; the full admin UI comes later.
  if (requireAdminApi) {
    router.post('/api/admin/affiliate/commissions/reverse', requireAdminApi, async (req, res) => {
      try {
        const { reference, status, productId, reason } = req.body || {};
        if (!reference) return res.status(400).json({ error: 'reference is required' });
        const r = await reverseCommissionsForOrder(String(reference), String(status || 'refunded'), productId || null, reason ? String(reason).slice(0, 300) : undefined);
        res.json({ ok: true, ...r });
      } catch (e) {
        res.status(400).json({ error: e.message || 'Could not reverse commission' });
      }
    });
  }

  return {
    router, getSettings, getProductConfig,
    validateAttribution, recordCheckoutStarts, createCommissions,
    settleDueCommissions, startSettlementJob, reverseCommissionsForOrder
  };
};
