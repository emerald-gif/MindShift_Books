// server/trending.js — "what's trending" for the whole store (your own books, featured books and authors' books).
//
//   score (last 7 days) = sales x 5  +  checkouts started x 2  +  page views x 1
//
// Cheap by design: every view / checkout / sale bumps one per-day counter document (bookDaily/{YYYY-MM-DD}), so the
// hourly refresh reads at most 7 documents. The result is written onto the PRODUCTS entries (trendingScore, trendingRank),
// which /api/products already returns, and the Books page uses it to rank each category shelf and fill "New Releases".
// On first run it seeds the counters from the last 7 days of orders, so it isn't empty on day one.
const crypto = require('crypto');
const DAY = 86400000;
const WINDOW_DAYS = 7;
const W = { sales: 5, checkouts: 2, views: 1 };
const lagosDay = (ms = Date.now()) => new Date(ms + 3600000).toISOString().slice(0, 10);

module.exports = function createTrending({ admin, db, PRODUCTS }) {
  const TS = admin.firestore.Timestamp, FV = admin.firestore.FieldValue, FP = admin.firestore.FieldPath;

  function bumpMany(ids, field, day) {
    if (!db) return Promise.resolve();
    const byBook = {}; let any = false;
    for (const id of new Set((ids || []).filter(Boolean).map(String))) { if (!PRODUCTS[id]) continue; byBook[id] = { [field]: FV.increment(1) }; any = true; }
    if (!any) return Promise.resolve();
    const d = day || lagosDay();
    return db.collection('bookDaily').doc(d).set({ date: d, byBook }, { merge: true }).catch(() => null);
  }
  const recordCheckouts = (items) => bumpMany((items || []).map(i => i && i.id), 'checkouts');
  const recordSales = (ids) => bumpMany(ids, 'sales');

  // One view per visitor per book per (Lagos) day. Resolves true only for the first view today.
  async function recordView(productId, req, clientVid) {
    if (!db || !PRODUCTS[productId]) return false;
    const vkey = (typeof clientVid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(clientVid))
      ? clientVid : crypto.createHash('sha1').update(String(req.ip || '') + '|' + String(req.get('user-agent') || '')).digest('hex').slice(0, 24);
    const day = lagosDay();
    try {
      await db.collection('bookViewKeys').doc(`${productId}_${vkey}_${day}`).create({ createdAt: TS.now(), expireAt: TS.fromMillis(Date.now() + 3 * DAY) });
    } catch (e) { return false; }                      // ALREADY_EXISTS = repeat visit today
    bumpMany([productId], 'views', day);
    return true;
  }

  // First run only: count the last 7 days of orders so trending has a head start.
  async function seedFromOrders() {
    const meta = db.collection('meta').doc('trending');
    if ((await meta.get()).exists) return;
    await meta.set({ seededAt: TS.now() });             // claim it first so a second instance doesn't double-seed
    const snap = await db.collection('transactions').where('createdAt', '>=', TS.fromMillis(Date.now() - WINDOW_DAYS * DAY)).orderBy('createdAt', 'desc').limit(2500).get();
    const days = {};
    snap.forEach(d => {
      const t = d.data(); if (String(t.reference || d.id).startsWith('TEST_REF_')) return;
      const ms = t.createdAt && t.createdAt.toMillis ? t.createdAt.toMillis() : Date.now();
      const items = (t.metadata && Array.isArray(t.metadata.items)) ? t.metadata.items : [];
      const day = days[lagosDay(ms)] || (days[lagosDay(ms)] = {});
      new Set(items.map(i => i && i.id).filter(id => id && PRODUCTS[id])).forEach(id => {
        const b = day[id] || (day[id] = {});
        b.checkouts = FV.increment(1); if (t.status === 'success') b.sales = FV.increment(1);
      });
    });
    for (const day of Object.keys(days)) await db.collection('bookDaily').doc(day).set({ date: day, byBook: days[day] }, { merge: true });
  }

  async function compute() {
    if (!db) return;
    try {
      const snap = await db.collection('bookDaily').where(FP.documentId(), '>=', lagosDay(Date.now() - (WINDOW_DAYS - 1) * DAY)).get();
      const score = {};
      snap.forEach(d => {
        const by = d.data().byBook || {};
        Object.keys(by).forEach(id => { const b = by[id]; score[id] = (score[id] || 0) + (b.sales || 0) * W.sales + (b.checkouts || 0) * W.checkouts + (b.views || 0) * W.views; });
      });
      const ranked = Object.keys(score).filter(id => PRODUCTS[id] && score[id] > 0).sort((a, b) => score[b] - score[a]);
      const rank = {}; ranked.forEach((id, i) => { rank[id] = i + 1; });
      Object.keys(PRODUCTS).forEach(id => { PRODUCTS[id].trendingScore = score[id] > 0 ? score[id] : 0; PRODUCTS[id].trendingRank = rank[id] || null; });
    } catch (e) { console.warn('[trending] refresh failed', e.message || e); }
  }
  function startJob() {
    seedFromOrders().catch(e => console.warn('[trending] seed failed', e.message || e)).then(compute);
    setInterval(compute, 60 * 60 * 1000).unref();
  }
  return { startJob, compute, recordView, recordCheckouts, recordSales };
};
