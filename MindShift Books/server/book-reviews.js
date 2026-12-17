// Book reviews by real signed-in users. One Firestore doc per book, kept in memory,
// so viewing reviews costs 1 read per book per server restart, not 1 per visitor.
const express = require('express');
const { admin, db, requireUser } = require('./shared');
const router = express.Router();
const cache = new Map();
const validId = id => /^[\w-]{1,80}$/.test(id);
const ref = id => db.collection('bookReviews').doc(id);

function load(id) {
  if (!cache.has(id)) {
    const p = ref(id).get().then(d => (d.exists && d.data().items) || []);
    p.catch(() => cache.delete(id));
    cache.set(id, p);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
  }
  return cache.get(id);
}

router.get('/api/books/:id/reviews', async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ error: 'Book not found.' });
  try { res.json({ items: await load(req.params.id) }); }
  catch (e) { console.error('reviews load', e.message); res.status(500).json({ error: 'Could not load reviews.' }); }
});

router.post('/api/books/:id/reviews', express.json({ limit: '10kb' }), requireUser, async (req, res) => {
  const id = req.params.id;
  const rating = Number((req.body || {}).rating);
  const text = String((req.body || {}).text || '').trim().slice(0, 600);
  if (!validId(id) || !Number.isInteger(rating) || rating < 1 || rating > 5 || !text) return res.status(400).json({ error: 'Add a star rating and your review.' });
  try {
    const u = (await db.collection('users').doc(req.uid).get()).data() || {};
    const review = { uid: req.uid, name: String(u.name || req.userName || 'Reader').slice(0, 60), photo: u.photo || '', rating, text, date: new Date().toISOString() };
    const items = await db.runTransaction(async t => {
      const d = await t.get(ref(id));
      const rest = ((d.exists && d.data().items) || []).filter(r => r.uid !== req.uid); // one review per person
      const next = [review, ...rest].slice(0, 300);
      t.set(ref(id), { items: next, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      return next;
    });
    cache.set(id, Promise.resolve(items));
    res.json({ items });
  } catch (e) { console.error('review post', e.message); res.status(500).json({ error: 'Could not post your review. Please try again.' }); }
});

module.exports = router;
