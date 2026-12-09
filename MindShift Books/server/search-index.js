// server/search-index.js
// ─────────────────────────────────────────────────
// A small, text-only copy of the newest published articles and posts, for the in-app search.
//
// WHY: search runs in the browser. If every phone queried Firestore for a few hundred recent documents, each visitor would
// cost ~hundreds of reads (and article documents carry the whole article body, so it would also be slow and heavy).
// Instead the SERVER reads Firestore once, keeps a body-free copy in memory, and shares it with everyone.
//
// COST CEILING: at most 2 Firestore queries (2 × SEARCH_INDEX_LIMIT reads) per refresh, one refresh per 10 minutes at most,
// per running server instance. With the default 150 that is 300 reads per 10 minutes, about 43,000 a day at the very most,
// whether 10 people or 100,000 people search. Browsers also cache the response for 5 minutes.
//
// Safe by design: any failure serves the last good copy; if there never was one, the app just searches what it already loaded.
// ─────────────────────────────────────────────────
const LIMIT = Math.min(300, Math.max(30, parseInt(process.env.SEARCH_INDEX_LIMIT, 10) || 150));
const TTL_MS = 10 * 60 * 1000;
const RETRY_AFTER_FAIL_MS = 30 * 1000;      // after a failed refresh, wait before touching Firestore again

const seconds = t => !t ? 0 : typeof t.seconds === 'number' ? t.seconds : typeof t._seconds === 'number' ? t._seconds : t.toMillis ? Math.floor(t.toMillis() / 1000) : 0;

module.exports = function registerSearchIndex(app, { db }) {
  let index = null, builtAt = 0, loading = null, failedAt = 0;

  async function build() {
    const [as, ps] = await Promise.all([
      db.collection('articles').where('status', '==', 'published').orderBy('publishedAt', 'desc').limit(LIMIT).get(),
      db.collection('posts').where('status', '==', 'published').orderBy('publishedAt', 'desc').limit(LIMIT).get()
    ]);
    const articles = as.docs.map(d => {
      const x = d.data();
      return {
        id: d.id, cat: x.cat || '', title: x.title || '', brief: String(x.brief || '').slice(0, 300),
        cover: x.cover || x.img || '', readTime: x.readTime || x.read || '', publishedAt: { seconds: seconds(x.publishedAt || x.createdAt) },
        authorName: x.authorName || '', authorPhoto: x.authorPhoto || '', authorUid: x.authorUid || x.userId || null,
        commentsOff: !!x.commentsOff, hideLikeCount: !!x.hideLikeCount
      };
    });
    const posts = ps.docs.map(d => {
      const x = d.data();
      return {
        id: d.id, text: String(x.text || '').slice(0, 600), images: Array.isArray(x.images) ? x.images.slice(0, 5) : [],
        videoUrl: x.videoUrl || '', thumbnailUrl: x.thumbnailUrl || '', duration: x.duration || 0,
        publishedAt: { seconds: seconds(x.publishedAt || x.createdAt) },
        authorName: x.authorName || '', authorPhoto: x.authorPhoto || '', authorUid: x.authorUid || null,
        commentsOff: !!x.commentsOff, hideLikeCount: !!x.hideLikeCount
      };
    });
    return { at: Date.now(), articles, posts };
  }

  function refresh() {
    if (!loading) {
      loading = build()
        .then(v => { index = v; builtAt = Date.now(); failedAt = 0; return v; })
        .catch(e => { failedAt = Date.now(); console.error('[search-index] refresh failed:', e && e.message); throw e; })
        .finally(() => { loading = null; });
    }
    return loading;
  }

  app.get('/api/search-index', async (req, res) => {
    const fresh = index && Date.now() - builtAt < TTL_MS;
    const coolingDown = failedAt && Date.now() - failedAt < RETRY_AFTER_FAIL_MS;
    if (!fresh && !coolingDown) {
      if (!index) { try { await refresh(); } catch (e) {} }          // very first request waits for the data
      else refresh().catch(() => {});                                   // otherwise serve the older copy now, refresh in the background
    }
    if (!index) { res.set('Cache-Control', 'no-store'); return res.status(503).json({ articles: [], posts: [], error: 'unavailable' }); }
    res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json(index);
  });

  return { _debug: () => ({ builtAt, hasIndex: !!index }) };
};
