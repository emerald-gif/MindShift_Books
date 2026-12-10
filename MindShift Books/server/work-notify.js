// server/work-notify.js — in-app notifications for the two work dashboards (MindShift Publishing and the Affiliate dashboard).
// One shared collection, workNotifications/{uid}_{invertedTime}_{rand}: the id prefix lets a person's newest notices be listed
// with a plain document-id range query (no Firestore index). `app` is 'author' or 'affiliate'. Kept separate from the
// social-app `notifications` collection so the two never interfere. Never throws: a failed notice must not break a sale.
const crypto = require('crypto');
module.exports = function createWorkNotify({ admin, db }) {
  const TS = admin.firestore.Timestamp;
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
  return async function notify({ uid, app, kind, title, body, link }) {
    if (!db || !uid || !app || !title) return;
    try {
      const inv = String(9999999999999 - Date.now()).padStart(13, '0');
      await db.collection('workNotifications').doc(`${uid}_${inv}_${crypto.randomBytes(3).toString('hex')}`).set({
        uid, app, kind: kind || 'info', title: clip(title, 120), body: clip(body, 240), link: link || null, read: false,
        createdAt: TS.now(), expireAt: TS.fromMillis(Date.now() + 90 * 86400000)
      });
    } catch (e) { console.warn('[notify] failed', e.message || e); }
  };
};
