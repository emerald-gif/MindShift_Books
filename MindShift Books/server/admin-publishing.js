// server/admin-publishing.js — admin API for MindShift Publishing (the "Publishing" tab of the admin dashboard).
// Review and publish author books, manage authors, tune the royalty terms. Author payouts are paid in the
// existing Payouts tab (they're kind:'author' rows in the shared `payouts` collection).
const express = require('express');

const BOOK_STATUSES = ['draft', 'review', 'published', 'unpublished'];
const tsIso = t => (t && t.toDate ? t.toDate().toISOString() : null);
const tsMs = t => (t && t.toMillis ? t.toMillis() : 0);

const activityMail = require('./activity-mail');   // template 16: publishing activity emails

module.exports = function createAdminPublishing({ admin, db, requireAdminApi, authorCatalog, notify }) {
  const router = express.Router();
  const TS = admin.firestore.Timestamp;
  const wrap = (fn, msg) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error('[admin-publishing]', req.method, req.path, e); if (!res.headersSent) res.status(500).json({ error: msg || 'Something went wrong.' }); }
  };
  router.use('/api/admin/publishing', requireAdminApi);

  const bookRow = (id, b) => ({
    id, title: b.title, subtitle: b.subtitle || '', authorName: b.authorName, authorUid: b.authorUid, category: b.categoryLabel, subcategories: b.subcategories || [],
    priceNGN: b.priceNGN, isFree: b.isFree === true, discountPercent: b.discountPercent || null, discountEndsAt: b.discountEndsAt && b.discountEndsAt.toMillis ? b.discountEndsAt.toMillis() : null, status: b.status || 'draft', sales: b.sales || 0, coverUrl: b.coverUrl || null, hasPdf: !!(b.manuscript && b.manuscript.publicId),
    pdfName: b.manuscript ? b.manuscript.name || null : null, pdfKB: b.manuscript && b.manuscript.bytes ? Math.round(b.manuscript.bytes / 1024) : null,
    affiliateEnabled: b.affiliateEnabled === true, affiliatePercent: b.affiliateRate ? Math.round(b.affiliateRate * 1000) / 10 : null,
    reviewNote: b.reviewNote || null, description: b.description || '', language: b.language || 'English', keywords: b.keywords || [], copyrightConfirmed: !!(b.copyright && b.copyright.confirmed), createdAt: tsIso(b.createdAt), submittedAt: tsIso(b.submittedAt)
  });

  // ── Overview ──
  router.get('/api/admin/publishing/overview', wrap(async (req, res) => {
    const count = async (q) => (await q.count().get()).data().count;
    const [draft, review, published, unpublished, authorsN, authorsSnap, payoutsSnap] = await Promise.all([
      ...BOOK_STATUSES.map(s => count(db.collection('authorBooks').where('status', '==', s))),
      count(db.collection('authors')),
      db.collection('authors').limit(1000).get(),
      db.collection('payouts').where('kind', '==', 'author').where('status', '==', 'pending').limit(200).get()
    ]);
    let earned = 0, paidOut = 0, pendingRoyalty = 0, sales = 0;
    authorsSnap.forEach(d => { const a = d.data(); earned += a.earned || 0; paidOut += a.paidOut || 0; pendingRoyalty += Math.max(0, a.pendingRoyalty || 0); sales += a.sales || 0; });
    let payoutsDue = 0; payoutsSnap.forEach(d => { payoutsDue += d.data().amount || 0; });
    res.json({
      books: { draft, review, published, unpublished }, authors: authorsN, sales,
      royalties: { earned, paidOut, pending: pendingRoyalty, owed: Math.max(0, earned - paidOut) },
      payoutsPending: { count: payoutsSnap.size, amount: payoutsDue }
    });
  }, 'Could not load the publishing overview.'));

  // ── Books ──
  router.get('/api/admin/publishing/books', wrap(async (req, res) => {
    const status = String(req.query.status || '');
    let q = db.collection('authorBooks');
    if (BOOK_STATUSES.includes(status)) q = q.where('status', '==', status);
    const snap = await q.limit(300).get();
    const books = snap.docs.map(d => ({ sort: tsMs(d.data().submittedAt) || tsMs(d.data().createdAt), row: bookRow(d.id, d.data()) })).sort((a, b) => b.sort - a.sort).map(x => x.row);
    res.json({ books });
  }, 'Could not load books.'));

  router.post('/api/admin/publishing/books/:id/status', wrap(async (req, res) => {
    const status = String((req.body || {}).status || '');
    if (!BOOK_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
    const ref = db.collection('authorBooks').doc(String(req.params.id || ''));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Book not found.' });
    const b = snap.data();
    const upd = { status, updatedAt: TS.now(), reviewedAt: TS.now() };
    if (status === 'published') {
      // The author took it out of review / off sale themselves (possibly after this admin page was loaded): it stays off until they send it again.
      if (b.authorHold === true) return res.status(409).json({ error: 'The author took this book out of review or off sale. It can be published again once they send it for review. Refresh the list.' });
      if (!(b.manuscript && b.manuscript.publicId)) return res.status(400).json({ error: 'This book has no PDF yet.' });
      if (!b.coverUrl) return res.status(400).json({ error: 'This book has no cover yet.' });
      if (!(Number(b.priceNGN) > 0) && b.isFree !== true) return res.status(400).json({ error: 'This book has no price (and is not marked free).' });
      if (!(b.copyright && b.copyright.confirmed)) return res.status(400).json({ error: 'The author has not confirmed the copyright statement.' });
      upd.publishedAt = b.publishedAt || TS.now(); upd.reviewNote = null;
    }
    if (status === 'draft') upd.reviewNote = String((req.body || {}).note || '').trim().slice(0, 500) || null;   // sent back to the author
    await ref.update(upd);
    await authorCatalog.sync();   // go on / off sale in the store right away
    if (notify && b.authorUid && status !== (b.status || 'draft')) {
      if (status === 'published') notify({ uid: b.authorUid, app: 'author', kind: 'book', title: `Your book is on sale: ${b.title}`, body: 'MindShift approved it. Readers can buy it now.', link: '#books' });
      else if (status === 'draft') notify({ uid: b.authorUid, app: 'author', kind: 'alert', title: `Changes needed: ${b.title || 'your book'}`, body: upd.reviewNote || 'MindShift sent your book back. Open it to see what to change.', link: '#books/' + snap.id });
      else if (status === 'unpublished') notify({ uid: b.authorUid, app: 'author', kind: 'alert', title: `Taken off sale: ${b.title}`, body: 'Your book is no longer on sale. Contact support if you have questions.', link: '#books' });
    }
    if (b.authorUid && status !== (b.status || 'draft')) {
      const mail = (kind, params) => activityMail.emailEvent({ app: 'author', id: b.authorUid, kind, params });
      if (status === 'published') mail('bookPublished', { title: b.title });
      else if (status === 'draft') mail('changesNeeded', { title: b.title, note: upd.reviewNote });
      else if (status === 'unpublished') mail('bookTakenDown', { title: b.title });
    }
    res.json({ ok: true });
  }, 'Could not update that book.'));

  // Preview the manuscript while reviewing (opens in a new tab).
  router.get('/api/admin/publishing/books/:id/file', wrap(async (req, res) => {
    const snap = await db.collection('authorBooks').doc(String(req.params.id || '')).get();
    const m = snap.exists ? snap.data().manuscript : null;
    if (!m || !m.publicId) return res.status(404).type('text/plain').send('No PDF uploaded.');
    await authorCatalog.streamManuscript(m.publicId, res, (String(snap.data().title).replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_') || 'book') + '.pdf', 'inline');
  }, 'Could not open the file.'));

  // Rule-based book check. Saved on the book, so each uploaded file is only read once.
  router.post('/api/admin/publishing/books/:id/check', wrap(async (req, res) => {
    const ref = db.collection('authorBooks').doc(String(req.params.id || ''));
    const snap = await ref.get();
    const b = snap.exists ? snap.data() : null;
    if (!b || !b.manuscript || !b.manuscript.publicId) return res.status(404).json({ error: 'No PDF uploaded.' });
    const file = b.manuscript.publicId + '|' + (b.manuscript.bytes || 0) + '|' + b.title;
    if (b.bookCheck && b.bookCheck.file === file) return res.json(b.bookCheck);
    const result = { ...(await require('./book-check').checkBook(await authorCatalog.manuscriptBuffer(b.manuscript.publicId), b.title)), file };
    await ref.update({ bookCheck: result });
    res.json(result);
  }, 'Could not check that book.'));

  // ── Authors ──
  router.get('/api/admin/publishing/authors', wrap(async (req, res) => {
    const snap = await db.collection('authors').limit(500).get();
    const authors = snap.docs.map(d => { const a = d.data(); return {
      uid: d.id, penName: a.penName, name: a.name, email: a.email, phone: a.phone || null, status: a.status || 'active', sales: a.sales || 0,
      earned: a.earned || 0, paidOut: a.paidOut || 0, pendingRoyalty: Math.max(0, a.pendingRoyalty || 0), queuedPayout: Math.max(0, a.pendingPayout || 0),
      hasBank: !!(a.bank && a.bank.accountNumber), createdAt: tsIso(a.createdAt)
    }; }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ authors });
  }, 'Could not load authors.'));

  router.post('/api/admin/publishing/authors/:uid/status', wrap(async (req, res) => {
    const status = String((req.body || {}).status || '');
    if (!['active', 'suspended'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
    const ref = db.collection('authors').doc(String(req.params.uid || ''));
    if (!(await ref.get()).exists) return res.status(404).json({ error: 'Author not found.' });
    await ref.update({ status });
    if (notify) notify({ uid: String(req.params.uid), app: 'author', kind: 'alert', title: status === 'suspended' ? 'Your author account is suspended' : 'Your author account is active again', body: status === 'suspended' ? 'Payouts are paused. Contact support for help.' : 'Payouts and publishing are back to normal.', link: '#overview' });
    res.json({ ok: true });
  }, 'Could not update that author.'));

  // ── Settings (settings/publishing) ──
  router.get('/api/admin/publishing/settings', wrap(async (req, res) => {
    const s = await db.collection('settings').doc('publishing').get();
    const d = s.exists ? s.data() : {};
    res.json({ royaltyPercent: Math.round((Number(d.authorRoyaltyRate) || 0.90) * 1000) / 10, holdDays: Number.isFinite(Number(d.royaltyHoldDays)) ? Number(d.royaltyHoldDays) : 1 });
  }, 'Could not load settings.'));
  router.post('/api/admin/publishing/settings', wrap(async (req, res) => {
    const pct = Number((req.body || {}).royaltyPercent), hold = Number((req.body || {}).holdDays);
    if (!Number.isFinite(pct) || pct < 10 || pct > 95) return res.status(400).json({ error: 'Author share must be between 10% and 95%.' });
    if (!Number.isFinite(hold) || hold < 0 || hold > 90) return res.status(400).json({ error: 'Hold must be between 0 and 90 days.' });
    await db.collection('settings').doc('publishing').set({ authorRoyaltyRate: Math.round(pct * 10) / 1000, royaltyHoldDays: Math.round(hold), updatedAt: TS.now() }, { merge: true });
    res.json({ ok: true });   // other services pick it up within a minute
  }, 'Could not save settings.'));

  return router;
};
