'use strict';
/*
 * Scheduled posts.
 *
 *  POST   /api/posts/schedule              save a post to go live later   { text, mentions, images, video, linkPreview, poll, publishAt(ms) }
 *  GET    /api/posts/scheduled             the signed-in person's waiting posts (and any that failed)
 *  DELETE /api/posts/scheduled/:id         cancel one
 *  POST   /api/posts/scheduled/:id/publish-now
 *
 * A scheduled post lives in its own collection (`scheduledPosts`) so it can never show up in a feed by accident.
 * Every 30 seconds a timer moves the ones that are due into `posts` (same fields the composer writes), then
 * sends the @mention notifications the composer would have sent. Server-only collection: the browser never touches
 * it directly, so no Firestore rule changes are needed.
 */

const MIN_LEAD_MS = 2 * 60 * 1000;                 // at least 2 minutes ahead
const MAX_LEAD_MS = 365 * 24 * 60 * 60 * 1000;     // at most a year ahead
const MAX_PENDING = 25;                            // per person
const MAX_TEXT = 2000;
const MAX_IMAGES = 5;
const POLL_OPT_LEN = 60;
const TICK_MS = 30 * 1000;
const CLAIM_STALE_MS = 5 * 60 * 1000;              // a "publishing" claim older than this is assumed dead and retried
const MAX_ATTEMPTS = 5;

module.exports = function registerScheduledPosts(app, { db, admin, requireUser, pushNotif }) {
  const FV = admin.firestore.FieldValue;
  const TS = admin.firestore.Timestamp;
  const col = () => db.collection('scheduledPosts');

  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const isUrl = (u) => typeof u === 'string' && /^https:\/\/[^\s]{4,2000}$/i.test(u);
  const ms = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : (typeof t === 'number' ? t : 0));

  function cleanMentions(list) {
    const out = [], seen = new Set();
    (Array.isArray(list) ? list : []).slice(0, 10).forEach((m) => {
      const uid = m && typeof m.uid === 'string' ? m.uid.slice(0, 128) : '';
      const username = m && typeof m.username === 'string' ? m.username.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30) : '';
      if (!uid || !username || seen.has(uid)) return;
      seen.add(uid); out.push({ uid, username });
    });
    return out;
  }

  // Everything the browser sends is re-checked here; nothing is trusted.
  function buildFromBody(b) {
    const text = str(b.text, MAX_TEXT);
    const images = (Array.isArray(b.images) ? b.images : []).filter(isUrl).slice(0, MAX_IMAGES);
    const v = b.video && typeof b.video === 'object' ? b.video : null;
    const hasVideo = !!(v && isUrl(v.url));
    let poll = null;
    if (b.poll && typeof b.poll === 'object') {
      const opts = (Array.isArray(b.poll.options) ? b.poll.options : [])
        .map((o) => str(o && o.text, POLL_OPT_LEN)).filter(Boolean).slice(0, 4);
      const days = Math.min(7, Math.max(1, parseInt(b.poll.days, 10) || 1));
      if (opts.length < 2 || !text) return { error: 'A poll needs a question and at least 2 options.' };
      if (new Set(opts.map((o) => o.toLowerCase())).size < opts.length) return { error: 'Poll options must be different.' };
      poll = { options: opts.map((t) => ({ text: t })), days };
    }
    if (!text && !images.length && !hasVideo && !poll) return { error: 'Write something, add a photo, or add a video first.' };

    let linkPreview = null;
    if (!poll && !images.length && !hasVideo && b.linkPreview && typeof b.linkPreview === 'object') {
      try {
        const lp = b.linkPreview;
        if (isUrl(lp.url) && JSON.stringify(lp).length < 4000) linkPreview = JSON.parse(JSON.stringify(lp));
      } catch (e) { linkPreview = null; }
    }
    return {
      doc: {
        text,
        mentions: cleanMentions(b.mentions),
        images,
        type: hasVideo ? 'video' : 'text',
        videoUrl: hasVideo ? v.url : '',
        thumbnailUrl: hasVideo && isUrl(v.thumbnailUrl) ? v.thumbnailUrl : '',
        duration: hasVideo ? Math.max(0, Number(v.duration) || 0) : 0,
        cloudinaryPublicId: hasVideo ? str(v.publicId, 300) : '',
        linkPreview,
        poll
      }
    };
  }

  const toApi = (d) => {
    const x = d.data() || {};
    return {
      id: d.id,
      status: x.status || 'pending',
      publishAt: ms(x.publishAt) || ms(x.publishAtOriginal),
      text: x.text || '',
      images: (x.images || []).length,
      hasVideo: !!x.videoUrl,
      hasPoll: !!x.poll,
      error: x.status === 'failed' ? 'Could not be published' : ''
    };
  };

  // A scheduled repost-with-comment: the original must exist, and who wrote it comes from the database, not the browser.
  async function buildQuote(q) {
    const type = q && q.type === 'article' ? 'article' : 'post';
    const id = q && typeof q.id === 'string' && !q.id.includes('/') ? q.id.slice(0, 200) : '';
    if (!id) return null;
    const snap = await db.collection(type === 'article' ? 'articles' : 'posts').doc(id).get();
    if (!snap.exists) return null;
    const owner = String(snap.data().authorUid || snap.data().userId || '');
    const raw = q.snapshot && typeof q.snapshot === 'object' ? q.snapshot : {};
    const card = {};
    ['author', 'avatar', 'text', 'title', 'img'].forEach((k) => { if (typeof raw[k] === 'string') card[k] = raw[k].slice(0, 2000); });
    if (raw.poll && typeof raw.poll === 'object' && JSON.stringify(raw.poll).length < 2000) card.poll = JSON.parse(JSON.stringify(raw.poll));
    return { quotedFrom: { type, id }, quotedSnapshot: { ...card, type, id, authorUid: owner }, quotedOwnerUid: owner };
  }

  // ── routes ──
  app.post('/api/posts/schedule', requireUser, async (req, res) => {
    try {
      const b = req.body || {};
      const publishAt = Number(b.publishAt);
      const now = Date.now();
      if (!Number.isFinite(publishAt) || publishAt < now + MIN_LEAD_MS) return res.status(400).json({ error: 'Pick a time at least a few minutes from now.' });
      if (publishAt > now + MAX_LEAD_MS) return res.status(400).json({ error: 'You can schedule up to a year ahead.' });

      const built = buildFromBody(b);
      if (built.error) return res.status(400).json({ error: built.error });

      let quote = {};
      if (b.quote) {
        quote = await buildQuote(b.quote);
        if (!quote) return res.status(400).json({ error: 'The post you are reposting is no longer available.' });
        built.doc.linkPreview = null;
      }

      const mine = await col().where('authorUid', '==', req.uid).get();
      const waiting = mine.docs.filter((d) => (d.data().status || 'pending') !== 'failed').length;
      if (waiting >= MAX_PENDING) return res.status(429).json({ error: `You can have up to ${MAX_PENDING} scheduled posts at a time.` });

      const id = `sched_${req.uid}_${now}`;
      await col().doc(id).set({
        ...built.doc, ...quote,
        id, authorUid: req.uid, status: 'pending', attempts: 0,
        publishAt: TS.fromMillis(publishAt),
        createdAt: FV.serverTimestamp()
      });
      res.json({ ok: true, id, publishAt });
    } catch (e) {
      console.error('[scheduled-posts] schedule failed:', e && e.message || e);
      res.status(500).json({ error: 'Could not schedule the post. Try again.' });
    }
  });

  app.get('/api/posts/scheduled', requireUser, async (req, res) => {
    try {
      const snap = await col().where('authorUid', '==', req.uid).get();
      const items = snap.docs.map(toApi).sort((a, b) => a.publishAt - b.publishAt);
      res.json({ ok: true, items });
    } catch (e) {
      console.error('[scheduled-posts] list failed:', e && e.message || e);
      res.status(500).json({ error: 'Could not load your scheduled posts.' });
    }
  });

  app.delete('/api/posts/scheduled/:id', requireUser, async (req, res) => {
    try {
      const ref = col().doc(String(req.params.id || ''));
      const s = await ref.get();
      if (!s.exists || s.data().authorUid !== req.uid) return res.status(404).json({ error: 'Not found.' });
      if (s.data().status === 'publishing' && Date.now() - ms(s.data().claimedAt) < CLAIM_STALE_MS) {
        return res.status(409).json({ error: 'This post is going live right now.' });
      }
      await ref.delete();
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: 'Could not cancel it. Try again.' });
    }
  });

  app.post('/api/posts/scheduled/:id/publish-now', requireUser, async (req, res) => {
    try {
      const ref = col().doc(String(req.params.id || ''));
      const s = await ref.get();
      if (!s.exists || s.data().authorUid !== req.uid) return res.status(404).json({ error: 'Not found.' });
      const postId = await publishOne(ref);
      if (!postId) return res.status(409).json({ error: 'This post is already being published.' });
      res.json({ ok: true, postId });
    } catch (e) {
      console.error('[scheduled-posts] publish-now failed:', e && e.message || e);
      res.status(500).json({ error: 'Could not publish it. Try again.' });
    }
  });

  // ── publishing ──
  let lastMs = 0;
  const newPostId = (uid) => { lastMs = Math.max(Date.now(), lastMs + 1); return `post_${uid}_${lastMs}`; };

  // Claim, publish, delete. Returns the new post id, or null if someone else already has it.
  async function publishOne(ref) {
    const claimed = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return null;
      const d = s.data();
      const st = d.status || 'pending';
      if (st === 'publishing' && Date.now() - ms(d.claimedAt) < CLAIM_STALE_MS) return null;
      if (st === 'failed') return null;
      tx.update(ref, { status: 'publishing', claimedAt: TS.now(), attempts: (d.attempts || 0) + 1 });
      return { ...d, attempts: (d.attempts || 0) + 1 };
    });
    if (!claimed) return null;

    try {
      const uSnap = await db.collection('users').doc(claimed.authorUid).get();
      if (!uSnap.exists) throw new Error('author profile missing');
      const u = uSnap.data() || {};
      let authorName = u.name || '';
      let authorPhoto = u.photo || '';
      if (!authorName || !authorPhoto) {
        try { const a = await admin.auth().getUser(claimed.authorUid); authorName = authorName || a.displayName || (a.email || '').split('@')[0] || ''; authorPhoto = authorPhoto || a.photoURL || ''; } catch (e) { /* fine */ }
      }
      const postId = newPostId(claimed.authorUid);
      const post = {
        id: postId, authorUid: claimed.authorUid,
        authorName: authorName || 'MindShift Books User',
        authorPhoto: authorPhoto || '',
        authorUsername: u.username || '',
        text: claimed.text || '',
        mentions: claimed.mentions || [],
        images: claimed.images || [],
        type: claimed.type || 'text',
        videoUrl: claimed.videoUrl || '', thumbnailUrl: claimed.thumbnailUrl || '',
        duration: claimed.duration || 0, cloudinaryPublicId: claimed.cloudinaryPublicId || '',
        ...(claimed.linkPreview ? { linkPreview: claimed.linkPreview } : {}),
        // a poll's clock starts when the post goes live, not when it was scheduled
        ...(claimed.poll ? { poll: { options: claimed.poll.options, days: claimed.poll.days, endsAt: Date.now() + claimed.poll.days * 86400000 } } : {}),
        status: 'published',
        likeCount: 0, commentCount: 0, saveCount: 0,
        scheduled: true,
        createdAt: FV.serverTimestamp(),
        publishedAt: FV.serverTimestamp()
      };
      if (claimed.quotedFrom) {
        Object.assign(post, { quotedFrom: claimed.quotedFrom, quotedSnapshot: claimed.quotedSnapshot || null, commentsOff: false, hideLikeCount: false });
        // all three together, so a retry can never leave a half-made or doubled repost
        const batch = db.batch();
        batch.set(db.collection('posts').doc(postId), post);
        batch.set(db.collection('reposts').doc(`quote_${postId}`), {
          reposterUid: post.authorUid, reposterName: post.authorName, reposterPhoto: post.authorPhoto,
          reposterUsername: post.authorUsername, kind: 'quote',
          targetType: claimed.quotedFrom.type, targetId: claimed.quotedFrom.id, quotePostId: postId,
          createdAt: FV.serverTimestamp()
        });
        batch.set(db.collection('repostCounts').doc(claimed.quotedFrom.id), { count: FV.increment(1) }, { merge: true });
        await batch.commit();
      } else {
        await db.collection('posts').doc(postId).set(post);
      }
      await ref.delete();
      const owner = claimed.quotedFrom ? claimed.quotedOwnerUid : '';
      if (owner) await notifyQuote(post, claimed.quotedFrom, owner);
      await notifyMentions(post, u, owner);
      return postId;
    } catch (e) {
      console.error('[scheduled-posts] publish failed for', ref.id, e && e.message || e);
      const attempts = claimed.attempts || 1;
      try {
        if (attempts >= MAX_ATTEMPTS) {
          // stop retrying: keep it visible to its owner as "failed" and take it out of the due query
          await ref.update({ status: 'failed', publishAtOriginal: claimed.publishAt, publishAt: FV.delete(), failedAt: TS.now() });
        } else {
          await ref.update({ status: 'pending' });
        }
      } catch (e2) { /* next tick retries */ }
      return null;
    }
  }

  // Same bell notification the composer writes for an @mention (+ push). The brand account isn't a person: skipped.
  async function notifyQuote(post, from, owner) {
    if (owner === post.authorUid || owner === 'official') return;
    const nid = `repost_quote_${from.id}_${post.id}`;
    const obj = {
      recipientUid: owner, type: 'repost_quote', actorUid: post.authorUid,
      actorName: post.authorName, actorPhoto: post.authorPhoto, actorUsername: post.authorUsername || '',
      targetId: from.id, targetTitle: String((post.quotedSnapshot && (post.quotedSnapshot.title || post.quotedSnapshot.text)) || '').slice(0, 80),
      targetType: from.type, read: false, createdAt: FV.serverTimestamp(), lastAt: FV.serverTimestamp()
    };
    try {
      await db.collection('notifications').doc(nid).set(obj);
      if (typeof pushNotif === 'function') pushNotif(nid, obj);
    } catch (e) { console.warn('[scheduled-posts] repost notification failed', e && e.message); }
  }

  async function notifyMentions(post, author, skipUid) {
    const title = String(post.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    await Promise.all((post.mentions || []).slice(0, 10).map(async (m) => {
      if (!m || !m.uid || m.uid === post.authorUid || m.uid === 'official' || m.uid === skipUid) return;
      const nid = `mention_post_${post.id}_${m.uid}`;
      try {
        const ref = db.collection('notifications').doc(nid);
        if ((await ref.get()).exists) return;
        const obj = {
          recipientUid: m.uid, type: 'mention', actorUid: post.authorUid,
          actorName: post.authorName, actorPhoto: post.authorPhoto, actorUsername: post.authorUsername || '',
          targetId: post.id, targetTitle: title, targetType: 'post',
          read: false, createdAt: FV.serverTimestamp(), lastAt: FV.serverTimestamp()
        };
        await ref.set(obj);
        if (typeof pushNotif === 'function') pushNotif(nid, obj);
      } catch (e) { console.warn('[scheduled-posts] mention notification failed for', m.uid, e && e.message); }
    }));
  }

  let running = false;
  async function tick() {
    if (running) return 0;
    running = true;
    let published = 0;
    try {
      // single-field range query: needs no composite index. Failed posts have no publishAt, so they never match.
      const snap = await col().where('publishAt', '<=', TS.now()).orderBy('publishAt').limit(40).get();
      for (const d of snap.docs) {
        const st = d.data().status || 'pending';
        if (st === 'failed') continue;
        if (await publishOne(d.ref)) published++;
      }
    } catch (e) {
      console.error('[scheduled-posts] tick failed:', e && e.message || e);
    } finally {
      running = false;
    }
    return published;
  }

  // Optional outside "alarm clock": a free cron service (cron-job.org, UptimeRobot …) calls this every minute or two.
  // It wakes a sleeping server and publishes whatever is due right away. Turned on by setting SCHEDULER_KEY on Render.
  app.all('/api/cron/scheduled-posts', async (req, res) => {
    const want = String(process.env.SCHEDULER_KEY || '');
    if (!want) return res.status(404).end();
    const got = String(req.query.key || req.headers['x-cron-key'] || '');
    const a = Buffer.from(got), b = Buffer.from(want);
    if (a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) return res.status(403).end();
    const published = await tick();
    res.json({ ok: true, published });
  });

  setInterval(tick, TICK_MS).unref();
  setTimeout(tick, 15 * 1000).unref();
};
