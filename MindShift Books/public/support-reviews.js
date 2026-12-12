// server/support-reviews.js
// ─────────────────────────────────────────────────
// Ratings and feedback from the support chat (/support-chat), saved to Firestore so they can be tracked in the admin dashboard.
//
//   POST /api/support/review          public (guests and signed-in people). Saves or updates one review per chat.
//   GET  /api/admin/support-reviews   admin only (same admin session as the rest of /api/admin). Lists reviews + a summary.
//
// Collection: supportReviews/{chatId}. The chat makes up a random chatId, so re-sending the same chat's review UPDATES it
// (someone who changes their mind doesn't create a duplicate). The browser never writes to Firestore: the server validates
// and writes with the Admin SDK, so no Firestore security rules need to change (keep the collection closed to clients).
//
// What is stored: the rating, the reasons they tapped, their optional comment, and light facts about the chat (how many
// messages, whether an agent was requested, which Help Center answers were shown). The chat itself is NOT stored.
//
//   Document shape:  { rating 1-5, reasons[], comment, helpful, notHelpful, userMessages, agentRequested, mode, topics[],
//                      uid|null, host, lang, ua, status: 'new', source: 'support-chat', createdAt, updatedAt }
//   (status is for the admin side to triage: 'new' -> 'reviewed' -> 'actioned')
// ─────────────────────────────────────────────────
const REASONS = new Set([
  // when the rating is low
  'didnt_answer', 'wrong_answer', 'confusing', 'wanted_person', 'too_slow',
  // when the rating is high
  'quick', 'clear', 'found_answer', 'easy',
  'other'
]);
const CHAT_ID = /^[a-zA-Z0-9_-]{8,64}$/;
const FAQ_ID = /^[a-zA-Z0-9_-]{1,60}$/;

// Spam guard for this one endpoint: 10 reviews per hour per address (on top of the server's general API limit).
const WINDOW_MS = 60 * 60 * 1000, MAX_PER_WINDOW = 10;

const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const count = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(n, 500) : 0; };

module.exports = function registerSupportReviews(app, { db, admin, optionalUser, requireAdminApi }) {
  const hits = new Map();   // ip -> timestamps (memory only; resets on restart, which is fine for a spam guard)
  function tooMany(ip) {
    const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
    if (arr.length >= MAX_PER_WINDOW) { hits.set(ip, arr); return true; }
    arr.push(now); hits.set(ip, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < WINDOW_MS)) hits.delete(k);
    return false;
  }

  app.post('/api/support/review', optionalUser, async (req, res) => {
    try {
      if (tooMany(req.ip || 'unknown')) return res.status(429).json({ error: 'Too many reviews. Please try again later.' });
      const b = req.body || {};
      const chatId = String(b.chatId || '');
      const rating = Math.floor(Number(b.rating));
      if (!CHAT_ID.test(chatId)) return res.status(400).json({ error: 'Invalid chat.' });
      if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Rating must be 1 to 5.' });

      const reasons = (Array.isArray(b.reasons) ? b.reasons : []).map(r => String(r)).filter(r => REASONS.has(r)).slice(0, 6);
      const topics = (Array.isArray(b.topics) ? b.topics : []).map(t => String(t)).filter(t => FAQ_ID.test(t)).slice(0, 10);
      const ref = db.collection('supportReviews').doc(chatId);
      const existing = await ref.get();
      const now = admin.firestore.FieldValue.serverTimestamp();
      const doc = {
        rating,
        reasons,
        comment: clean(b.comment, 500),
        helpful: count(b.helpful),
        notHelpful: count(b.notHelpful),
        userMessages: count(b.userMessages),
        agentRequested: !!b.agentRequested,
        mode: b.mode === 'agent_requested' ? 'agent_requested' : 'bot',
        topics,
        uid: req.uid || null,
        host: clean(req.hostname, 80),
        lang: clean(b.lang, 20),
        ua: clean(req.get('user-agent'), 160),
        source: 'support-chat',
        updatedAt: now
      };
      if (!existing.exists) { doc.createdAt = now; doc.status = 'new'; }
      await ref.set(doc, { merge: true });
      return res.json({ ok: true });
    } catch (e) {
      console.error('[support-review] save failed:', e && e.message);
      return res.status(500).json({ error: 'Could not save your review.' });
    }
  });

  // For the admin dashboard (to be built): newest first, plus totals so a first version needs no extra maths.
  app.get('/api/admin/support-reviews', requireAdminApi, async (req, res) => {
    try {
      const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
      const snap = await db.collection('supportReviews').orderBy('updatedAt', 'desc').limit(limit).get();
      const reviews = snap.docs.map(d => {
        const x = d.data(), ms = t => (t && t.toMillis ? t.toMillis() : null);
        return Object.assign({ id: d.id }, x, { createdAt: ms(x.createdAt), updatedAt: ms(x.updatedAt) });
      });
      const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }; let sum = 0;
      reviews.forEach(r => { if (dist[r.rating] != null) { dist[r.rating]++; sum += r.rating; } });
      res.json({ count: reviews.length, average: reviews.length ? Math.round((sum / reviews.length) * 100) / 100 : null, distribution: dist, reviews });
    } catch (e) {
      console.error('[support-review] admin list failed:', e && e.message);
      res.status(500).json({ error: 'Could not load reviews.' });
    }
  });
};
