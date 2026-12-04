// server/push.js
// Browser push notifications (Firebase Cloud Messaging) — messages first.
//
//   GET  /api/push/config      → { enabled, vapidKey }          (public key; the client needs it to subscribe)
//   POST /api/push/register    { token }                         save this browser/device for the signed-in user
//   POST /api/push/unregister  { token }                         forget this browser/device
//   POST /api/push/message     { cid, mid }                      "I just sent message <mid> in chat <cid>" → push the other person
//
// Why the client pings /message instead of a Firestore trigger: messages are written straight to Firestore from the
// browser and this app runs on Render (no Cloud Functions). The server never trusts the ping — it re-reads the real
// message, checks the caller is its sender and that it is fresh, then pushes only to the OTHER person in the chat.
//
// Storage (written only by this server, so the deny-all Firestore base rule needs no change):
//   pushDevices/{uid}/tokens/{sha1(token)}   { token, ua, createdAt, lastSeen }       one doc per browser/device
//   pushTokenOwner/{sha1(token)}             { uid }                                   so a shared browser follows whoever signed in last
//
// Cost per message: 1 read (the message) + 1 query (the recipient's devices). Nothing else. No listeners.
//
// Setup: set PUSH_VAPID_KEY in Render (Firebase console → Project settings → Cloud Messaging → Web Push certificates →
// Generate key pair → copy the "Key pair"). Without it this whole feature stays quietly switched off.
const express = require('express');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const { admin, db, requireUser, PUBLIC_SITE_URL } = require('./shared');

const router = express.Router();
const VAPID_KEY = process.env.PUSH_VAPID_KEY || '';
const MAX_DEVICES = 10;                     // per person; the oldest is dropped beyond this
const FRESH_MS = 3 * 60 * 1000;             // a message older than this is never pushed (stops replays)
const TOKEN_RE = /^[A-Za-z0-9_\-:.]{50,4096}$/;
const CID_RE = /^[A-Za-z0-9_\-]{3,200}$/;
const MID_RE = /^[A-Za-z0-9_\-]{5,100}$/;

// Its own limit, mounted BEFORE the shared 100-per-15-minutes /api limiter — every message sent pings /message, and a
// chatty person would otherwise use up the allowance every other /api route (checkout, comments…) depends on.
const pushLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 600,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true, legacyHeaders: false
});

const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex');
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const abs = u => /^https:\/\//i.test(u || '') ? u : PUBLIC_SITE_URL.replace(/\/$/, '') + (u && u[0] === '/' ? u : '/MINDSHIFT.jpg');

const sentMids = new Map();                 // mid -> time. A retry/double-tap can never push the same message twice.
function seen(mid) {
  const now = Date.now();
  if (sentMids.size > 5000) for (const [k, t] of sentMids) if (now - t > FRESH_MS) sentMids.delete(k);
  if (sentMids.has(mid)) return true;
  sentMids.set(mid, now); return false;
}

router.use('/api/push', express.json({ limit: '20kb' }), pushLimiter);

router.get('/api/push/config', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ enabled: !!VAPID_KEY, vapidKey: VAPID_KEY || null });
});

router.post('/api/push/register', requireUser, async (req, res) => {
  try {
    const token = String((req.body || {}).token || '');
    if (!TOKEN_RE.test(token)) return res.status(400).json({ error: 'Bad token.' });
    const id = sha(token);
    const now = Date.now();
    const ownerRef = db.collection('pushTokenOwner').doc(id);
    const mine = db.collection('pushDevices').doc(req.uid).collection('tokens');

    // A shared browser: if this token used to belong to someone else, take it off them.
    const owner = await ownerRef.get();
    if (owner.exists && owner.data().uid && owner.data().uid !== req.uid) {
      await db.collection('pushDevices').doc(owner.data().uid).collection('tokens').doc(id).delete().catch(() => {});
    }
    const ref = mine.doc(id);
    const had = await ref.get();
    await ref.set({
      token, ua: clip(req.headers['user-agent'], 160), lastSeen: now,
      createdAt: had.exists ? (had.data().createdAt || now) : now
    }, { merge: true });
    if (!owner.exists || owner.data().uid !== req.uid) await ownerRef.set({ uid: req.uid, at: now });

    if (!had.exists) {                                         // keep each person to MAX_DEVICES browsers
      const all = await mine.get();
      if (all.size > MAX_DEVICES) {
        const extra = all.docs.sort((a, b) => (a.data().lastSeen || 0) - (b.data().lastSeen || 0)).slice(0, all.size - MAX_DEVICES);
        await Promise.all(extra.map(d => Promise.all([d.ref.delete(), db.collection('pushTokenOwner').doc(d.id).delete()])));
      }
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('/api/push/register', e);
    res.status(500).json({ error: 'Could not save this device.' });
  }
});

router.post('/api/push/unregister', requireUser, async (req, res) => {
  try {
    const token = String((req.body || {}).token || '');
    if (!TOKEN_RE.test(token)) return res.status(400).json({ error: 'Bad token.' });
    const id = sha(token);
    await db.collection('pushDevices').doc(req.uid).collection('tokens').doc(id).delete().catch(() => {});
    const o = await db.collection('pushTokenOwner').doc(id).get();
    if (o.exists && o.data().uid === req.uid) await o.ref.delete();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Could not remove this device.' }); }
});

// What the notification says. Only what the recipient would see in the chat list anyway (name + a short preview).
function previewOf(m) {
  const t = m.type;
  if (t === 'voice') return '🎤 Voice message';
  if (t === 'image') return '📷 Photo';
  if (t === 'video') return '🎥 Video';
  if (t === 'share') return m.sk === 'article' ? '🔗 Shared an article' : '🔗 Shared a post';
  return clip(String(m.text || '').replace(/[\u200B]/g, '').trim(), 110) || 'Sent you a message';
}

router.post('/api/push/message', requireUser, async (req, res) => {
  try {
    if (!VAPID_KEY) return res.json({ ok: true, sent: 0, why: 'off' });
    const { cid, mid } = req.body || {};
    if (!CID_RE.test(String(cid || '')) || !MID_RE.test(String(mid || ''))) return res.status(400).json({ error: 'Bad request.' });
    const parts = String(cid).split('_');
    if (parts.length !== 2 || !parts.includes(req.uid)) return res.status(403).json({ error: 'Not your chat.' });
    const rid = parts[0] === req.uid ? parts[1] : parts[0];
    if (rid === req.uid) return res.json({ ok: true, sent: 0 });
    if (seen(mid)) return res.json({ ok: true, sent: 0, why: 'dup' });

    const snap = await db.collection('conversations').doc(cid).collection('messages').doc(mid).get();
    if (!snap.exists) { sentMids.delete(mid); return res.status(404).json({ error: 'No such message.' }); }
    const m = snap.data() || {};
    if (m.senderUid !== req.uid) return res.status(403).json({ error: 'Not your message.' });
    const at = m.createdAt && m.createdAt.toMillis ? m.createdAt.toMillis() : 0;
    if (!at || Date.now() - at > FRESH_MS) return res.json({ ok: true, sent: 0, why: 'old' });
    if (m.deleted || m.gone) return res.json({ ok: true, sent: 0, why: 'gone' });

    const devs = await db.collection('pushDevices').doc(rid).collection('tokens').get();
    if (devs.empty) return res.json({ ok: true, sent: 0, why: 'no-devices' });

    // Sender's display name + photo: the token's own name if present, otherwise one small read of their profile.
    let name = req.userName, photo = '';
    try {
      const u = await db.collection('users').doc(req.uid).get();
      if (u.exists) { const d = u.data() || {}; name = d.name || d.displayName || name; photo = d.photo || d.photoURL || ''; }
    } catch (e) { /* the notification still goes out with whatever name we have */ }
    name = clip(name || 'Someone', 60);

    const data = {
      type: 'message', title: name, body: previewOf(m),
      icon: abs(photo || '/MINDSHIFT.jpg'),
      url: '/messages?with=' + encodeURIComponent(req.uid),
      tag: 'msg_' + cid, cid: String(cid), senderUid: req.uid, recipientUid: rid, mid: String(mid)
    };
    const tokens = devs.docs.map(d => d.data().token).filter(Boolean);
    const out = await admin.messaging().sendEachForMulticast({
      tokens, data,
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });

    // Browsers that have revoked permission / uninstalled: drop them so we stop trying.
    const dead = [];
    out.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') dead.push(tokens[i]);
    });
    if (dead.length) {
      await Promise.all(dead.map(t => {
        const id = sha(t);
        return Promise.all([
          db.collection('pushDevices').doc(rid).collection('tokens').doc(id).delete().catch(() => {}),
          db.collection('pushTokenOwner').doc(id).delete().catch(() => {})
        ]);
      }));
    }
    res.json({ ok: true, sent: out.successCount });
  } catch (e) {
    console.error('/api/push/message', e && e.message || e);
    res.status(500).json({ error: 'Could not send the notification.' });
  }
});

module.exports = router;
