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

// ───────── Preferences (Settings → Notifications) ─────────
// pushPrefs/{uid} = { all: bool, cats: { likes:false, … } }. Missing = the defaults below. Written only by this server.
const DEFAULT_CATS = {
  messages: true, requests: true,                                   // Messages
  likes: true, comments: true, mentions: true, reposts: true, follows: true,   // Activity on my content
  content: true, rewards: true                                      // My content & creator
};
const TYPE_CAT = {
  follow: 'follows', article_like: 'likes', comment_like: 'likes', new_comment: 'comments', comment_reply: 'comments',
  mention: 'mentions', repost: 'reposts', repost_quote: 'reposts',
  article_approved: 'content', article_rejected: 'content',
  creator_badge_earned: 'rewards', founding_creator_earned: 'rewards', ebook_voucher_earned: 'rewards'
};
const ALWAYS_ON = new Set(['article_removed', 'post_removed']);
// Grouped bell entries (one per 3-hour window) where EVERY new person still gets their own push. Likes are not here:
// they stay one push per window. The phone collapses these into a single line because they share a tag.
const PUSH_EACH = new Set(['follow', 'repost', 'repost_quote']);   // takedown notices: no switch
const prefCache = new Map();                                      // uid -> { at, v }  (60 s; cleared when the person saves)

async function getPrefs(uid) {
  const hit = prefCache.get(uid);
  if (hit && Date.now() - hit.at < 60000) return hit.v;
  let v = { all: true, cats: { ...DEFAULT_CATS } };
  try {
    const d = await db.collection('pushPrefs').doc(uid).get();
    if (d.exists) {
      const x = d.data() || {};
      v.all = x.all !== false;
      for (const k of Object.keys(DEFAULT_CATS)) if (x.cats && typeof x.cats[k] === 'boolean') v.cats[k] = x.cats[k];
    }
  } catch (e) { /* defaults */ }
  prefCache.set(uid, { at: Date.now(), v });
  return v;
}
async function allowed(uid, cat) {
  if (!cat) return true;                                          // always-on types pass cat = null
  const p = await getPrefs(uid);
  return p.all && p.cats[cat] !== false;
}

router.get('/api/push/prefs', requireUser, async (req, res) => {
  try { res.json({ ok: true, ...(await getPrefs(req.uid)) }); }
  catch (e) { res.status(500).json({ error: 'Could not load your settings.' }); }
});
router.put('/api/push/prefs', requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const cur = await getPrefs(req.uid);
    const next = { all: typeof b.all === 'boolean' ? b.all : cur.all, cats: { ...cur.cats } };
    for (const k of Object.keys(DEFAULT_CATS)) if (b.cats && typeof b.cats[k] === 'boolean') next.cats[k] = b.cats[k];
    await db.collection('pushPrefs').doc(req.uid).set({ ...next, updatedAt: Date.now() });
    prefCache.set(req.uid, { at: Date.now(), v: next });
    res.json({ ok: true, ...next });
  } catch (e) { res.status(500).json({ error: 'Could not save your settings.' }); }
});

// Send one data push to every device a person has; drops dead tokens. Returns how many went out (or a reason).
async function deliver(rid, data) {
  const devs = await db.collection('pushDevices').doc(rid).collection('tokens').get();
  if (devs.empty) return { sent: 0, why: 'no-devices' };
  const tokens = devs.docs.map(d => d.data().token).filter(Boolean);
  const out = await admin.messaging().sendEachForMulticast({
    tokens, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } }
  });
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
  return { sent: out.successCount };
}

// The words for a bell notification. Same facts the bell shows; nothing the recipient couldn't already see.
function notifText(n) {
  const who = clip(n.actorName || 'Someone', 60);
  const kind = n.targetType === 'post' ? 'post' : 'article';
  const t = n.targetTitle ? ' “' + clip(n.targetTitle, 60) + '”' : '';
  const others = (n.totalCount || 1) - 1;                          // grouped entries: "Ben and 2 others …"
  const more = others > 0 && PUSH_EACH.has(n.type) ? 'and ' + others + (others === 1 ? ' other ' : ' others ') : '';
  switch (n.type) {
    case 'follow':        return { title: who, body: more + 'started following you' };
    case 'article_like':  return { title: who, body: 'liked your ' + kind + t };
    case 'comment_like':  return { title: who, body: 'liked your comment' };
    case 'new_comment':   return { title: who, body: 'commented on your ' + kind + t };
    case 'comment_reply': return { title: who, body: 'replied to your comment' };
    case 'mention':       return { title: who, body: 'mentioned you in ' + (n.targetType === 'article' ? 'an article' : n.targetType === 'comment' ? 'a comment' : n.targetType === 'repost' ? 'a repost' : 'a post') };
    case 'repost':        return { title: who, body: more + 'reposted your ' + kind + t };
    case 'repost_quote':  return { title: who, body: more + 'reposted your ' + kind + ' with a caption' };
    default:              return { title: clip(n.title || 'MindShift Books', 80), body: clip(n.message || '', 120) };
  }
}
function notifUrl(n) {
  switch (n.type) {
    case 'follow': return n.actorUid ? '/profile?uid=' + encodeURIComponent(n.actorUid) : '/';
    case 'article_like': case 'new_comment': case 'comment_like': case 'comment_reply': case 'repost': case 'repost_quote': case 'mention': {
      if (!n.targetId) return '/';
      const isPost = n.targetType === 'comment' ? n.parentType !== 'article' : (n.targetType === 'post' || n.targetType === 'repost');
      return (isPost ? '/post-read' : '/article-read') + '?id=' + encodeURIComponent(n.targetId);
    }
    case 'article_approved': return n.articleId ? '/article-read?id=' + encodeURIComponent(n.articleId) : '/profile';
    case 'creator_badge_earned': case 'founding_creator_earned': return '/creator';
    case 'ebook_voucher_earned': return '/books';
    default: return '/profile';
  }
}

// Push for a notification doc that already exists. `n` = its data, `nid` = its id. Honors the person's switches.
async function pushForNotification(nid, n) {
  const rid = n.recipientUid;
  if (!rid || rid === 'official') return { sent: 0, why: 'recipient' };
  const always = ALWAYS_ON.has(n.type);
  const cat = TYPE_CAT[n.type];
  if (!always && !cat) return { sent: 0, why: 'type' };
  if (!always && !(await allowed(rid, cat))) return { sent: 0, why: 'off' };
  if (always) { const p = await getPrefs(rid); if (!p.all) return { sent: 0, why: 'off' }; }
  const tx = notifText(n);
  const data = {
    type: String(n.type), title: tx.title, body: tx.body,
    icon: abs(n.actorPhoto || '/MINDSHIFT.jpg'), url: notifUrl(n),
    tag: 'n_' + nid, recipientUid: String(rid)
  };
  return deliver(rid, data);
}

// For server.js: push a notification it just wrote (badge, voucher, removal …). Never throws.
async function pushNotif(nid, n) {
  try { if (!VAPID_KEY) return; await pushForNotification(nid, n); }
  catch (e) { console.error('pushNotif', e && e.message || e); }
}

const NID_RE = /^[A-Za-z0-9_\-:.]{5,200}$/;
// The browser wrote a bell notification and says so. The server re-reads it and trusts nothing the browser claims.
router.post('/api/push/notify', requireUser, async (req, res) => {
  try {
    if (!VAPID_KEY) return res.json({ ok: true, sent: 0, why: 'off' });
    const nid = String((req.body || {}).nid || '');
    if (!NID_RE.test(nid)) return res.status(400).json({ error: 'Bad request.' });
    const snap = await db.collection('notifications').doc(nid).get();
    if (!snap.exists) { return res.status(404).json({ error: 'No such notification.' }); }
    const n = snap.data() || {};
    if (n.actorUid !== req.uid) return res.status(403).json({ error: 'Not yours.' });
    if (n.recipientUid === req.uid) return res.json({ ok: true, sent: 0 });
    const ms = t => (t && t.toMillis ? t.toMillis() : 0);
    const created = ms(n.createdAt), last = ms(n.lastAt);
    if (!created || Date.now() - Math.max(created, last) > FRESH_MS) return res.json({ ok: true, sent: 0, why: 'old' });
    // A grouped bell entry that was only UPDATED (another person in the same window): follows and reposts still push
    // for the new person; likes stay silent — one buzz per window.
    const updated = Math.abs(last - created) > 2000;
    if (updated && !PUSH_EACH.has(n.type)) return res.json({ ok: true, sent: 0, why: 'grouped' });
    if (seen('n_' + nid + '_' + last)) return res.json({ ok: true, sent: 0, why: 'dup' });
    const r = await pushForNotification(nid, n);
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error('/api/push/notify', e && e.message || e);
    res.status(500).json({ error: 'Could not send the notification.' });
  }
});

// What the notification says. Only what the recipient would see in the chat list anyway (name + a short preview).
function previewOf(m) {
  const t = m.type;
  if (m.once === true) return t === 'voice' ? '🔒 View-once voice message' : t === 'video' ? '🔒 View-once video' : '🔒 View-once photo';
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

    // Is this a message REQUEST? (recipient hasn't accepted the thread and doesn't follow the sender)
    let isReq = false;
    try {
      const th = await db.collection('inbox').doc(rid).collection('threads').doc(req.uid).get();
      if (!(th.exists && th.data().accepted)) {
        const f = await db.collection('follows').doc(rid + '_' + req.uid).get();
        isReq = !f.exists;
      }
    } catch (e) { /* treat as a normal message */ }
    if (!(await allowed(rid, isReq ? 'requests' : 'messages'))) return res.json({ ok: true, sent: 0, why: 'off' });

    // Sender's display name + photo: the token's own name if present, otherwise one small read of their profile.
    let name = req.userName, photo = '';
    try {
      const u = await db.collection('users').doc(req.uid).get();
      if (u.exists) { const d = u.data() || {}; name = d.name || d.displayName || name; photo = d.photo || d.photoURL || ''; }
    } catch (e) { /* the notification still goes out with whatever name we have */ }
    name = clip(name || 'Someone', 60);

    const data = {
      type: 'message', title: name, body: isReq ? 'sent you a message request' : previewOf(m),
      icon: abs(photo || '/MINDSHIFT.jpg'),
      url: '/messages?with=' + encodeURIComponent(req.uid),
      tag: 'msg_' + cid, cid: String(cid), senderUid: req.uid, recipientUid: rid, mid: String(mid)
    };
    const out = await deliver(rid, data);
    res.json({ ok: true, sent: out.sent });
  } catch (e) {
    console.error('/api/push/message', e && e.message || e);
    res.status(500).json({ error: 'Could not send the notification.' });
  }
});

router.pushNotif = pushNotif;
module.exports = router;
