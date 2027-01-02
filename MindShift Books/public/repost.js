// public/repost.js
//
// Single shared implementation of the Repost feature — the bottom-sheet
// drawer (plain repost / repost with caption), the actual Firestore writes,
// and the small "embedded card" renderer used everywhere a repost needs to
// show what it's reposting. Used by articles.html (feed), post-read.html,
// and article-read.html, same pattern as notifications.js: one copy, each
// page just imports it and wires its own Repost button to it.
//
// DATA MODEL
//   reposts/{id} — one doc per repost, either kind:
//     - reposterUid/reposterName/reposterPhoto/reposterUsername
//     - kind: 'plain' | 'quote'
//     - targetType: 'article' | 'post'   (the thing DIRECTLY reposted —
//       this can itself be another user's quote-repost post id; a repost
//       always points at what it directly reposted, never straight to the
//       root, so nesting is just a one-link-at-a-time chain — see the
//       Repost Card spec section for why)
//     - targetId
//     - targetSnapshot: {...denormalized preview, used for plain-repost
//       feed rendering so it never needs an extra read}
//     - quotePostId: string|null — for kind:'quote', the posts/{id} doc
//       that actually holds the caption + embed (so quote reposts ride on
//       all the existing post infrastructure: comments, likes, its own
//       read page — this doc is just the lightweight pointer used to list
//       "reposts by this user" later, e.g. on a profile tab)
//     - createdAt
//   Plain reposts use a DETERMINISTIC id (plain_<uid>_<type>_<id>) so
//   reposting/un-reposting is a simple setDoc/deleteDoc toggle, same
//   pattern as a like. Quote reposts use a random id — the same target can
//   be quote-reposted more than once with different captions.
//
//   posts/{id} — a quote repost is a completely normal post doc (same
//   fields as any other post: authorUid/authorName/authorPhoto, text is
//   the caption, publishedAt, commentsOff, hideLikeCount) plus:
//     - quotedFrom: { type:'article'|'post', id }
//     - quotedSnapshot: {...denormalized preview of the quoted content}
//
//   repostCounts/{targetId} — { count } — a denormalized counter,
//   incremented on whatever was directly reposted (same "point at what
//   you directly reposted" rule), mirroring the existing articleLikes/{id}
//   counter-doc pattern already used for likes.
//
// USAGE (inside a page's own <script type="module">):
//   import { initRepost } from '/repost.js';
//   const repost = initRepost({
//     db,
//     getCurrentUser: () => currentUser,
//     getMyProfile:   () => myProfile,
//     notif,   // the object returned by initNotificationUI()
//     fs: { doc, getDoc, setDoc, deleteDoc, addDoc, collection, updateDoc,
//           increment, serverTimestamp, query, where, orderBy, limit, getDocs },
//     openAuth: () => openAuth()   // page's existing "please sign in" sheet
//   });
//
//   // Repost button in an action bar:
//   <button onclick="window.MSBRepost.open({targetType:'post', targetId:p.id, snapshot:{...}, recipientUid:p.authorUid})">
//
//   // Feed / read-page embed of a quoted/reposted item:
//   repost.buildEmbedCardHtml(snapshot)

let cssInjected = false;
let sheetInjected = false;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function trunc(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function injectStylesOnce() {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.rp-overlay{position:fixed;inset:0;z-index:99997;background:rgba(15,23,42,.5);opacity:0;pointer-events:none;transition:opacity .25s}
.rp-overlay.on{opacity:1;pointer-events:auto}
.rp-sheet{position:fixed;left:0;right:0;bottom:0;z-index:99998;background:var(--c-bg,#fff);border-radius:24px 24px 0 0;padding:10px 20px 34px;transform:translateY(100%);transition:transform .3s cubic-bezier(.32,0,.15,1);max-height:82vh;overflow-y:auto;box-sizing:border-box}
.rp-sheet.on{transform:none}
.rp-sheet .sheet-bar{width:36px;height:4px;border-radius:99px;background:var(--c-surface,#e5e7eb);margin:0 auto 14px}
.rp-close{position:absolute;top:14px;right:16px;width:30px;height:30px;border-radius:50%;border:none;background:var(--c-surface,#f4f4f6);color:var(--c-sub2,#6b7280);display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
.rp-close svg{width:15px;height:15px}
.rp-sheet h4{font-size:15px;font-weight:800;text-align:center;margin:0 0 16px;color:var(--c-ink,#0f172a)}
.rp-opt{display:flex;align-items:center;gap:12px;width:100%;padding:13px 12px;border:none;background:none;text-align:left;cursor:pointer;border-radius:14px;transition:background .15s;font-family:inherit}
.rp-opt:active{background:var(--c-surface,#f4f4f6)}
.rp-opt-ico{width:38px;height:38px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:50%}
.rp-opt-ico svg{width:18px;height:18px}
.rp-opt-ico-plain{background:var(--c-warn-bg,#fff1e0);color:#ea8a1f}
.rp-opt-ico-quote{background:var(--c-tonal,#eef2ff);color:var(--c-ind,#4f46e5)}
.rp-opt-txt{display:flex;flex-direction:column;gap:2px}
.rp-opt-txt b{font-size:14px;font-weight:700;color:var(--c-ink,#0f172a)}
.rp-opt-txt small{font-size:12px;color:var(--c-mute,#9ca3af);font-weight:500}
.rp-caption{width:100%;min-height:90px;border:1.5px solid var(--c-line,#e5e7eb);border-radius:14px;padding:12px 14px;font-size:14px;font-family:inherit;resize:none;margin-bottom:12px;box-sizing:border-box;color:var(--c-ink,#0f172a)}
.rp-caption:focus{outline:none;border-color:#4f46e5}
.rp-submit{width:100%;display:flex;align-items:center;justify-content:center;gap:8px;padding:14px;border-radius:14px;border:none;background:linear-gradient(135deg,#4f46e5,#06b6d4);color:#fff;font-size:14.5px;font-weight:800;cursor:pointer;font-family:inherit}
.rp-submit:disabled{opacity:.55;cursor:wait}
.rp-back{text-align:center;margin-top:12px;font-size:13px;color:var(--c-mute,#9ca3af);cursor:pointer;font-weight:600}
.rp-embed{border:1.5px solid var(--c-line,#e5e7eb);border-radius:14px;overflow:hidden;cursor:pointer;background:var(--c-bg,#fff);margin:4px 0 2px}
.rp-embed-author{display:flex;align-items:center;gap:8px;padding:10px 12px 6px}
.rp-embed-author img{width:22px;height:22px;border-radius:50%;object-fit:cover;flex-shrink:0}
.rp-embed-author span{font-size:12.5px;font-weight:700;color:var(--c-ink,#0f172a)}
.rp-embed-title{font-size:13.5px;font-weight:700;color:var(--c-ink,#0f172a);padding:0 12px 8px;line-height:1.4}
.rp-embed-text{font-size:13px;color:var(--c-sub,#374151);padding:0 12px 10px;line-height:1.5;white-space:pre-wrap}
.rp-embed-img{width:100%;max-height:220px;overflow:hidden;background:var(--c-surface,#f4f4f6)}
.rp-embed-img img{width:100%;height:100%;object-fit:cover;display:block;max-height:220px}
.rp-embed-more{font-size:11.5px;color:var(--c-mute,#9ca3af);padding:0 12px 10px;font-weight:600}
.rp-label{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;color:var(--c-sub2,#6b7280);margin-bottom:6px}
.rp-label svg{width:14px;height:14px}
.rp-sheet.rp-full{top:0;height:100%;height:100dvh;max-height:none;border-radius:0;padding:0 16px 40px}
.rp-full .sheet-bar,.rp-full>.rp-close{display:none}
.rp-head{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;background:var(--c-bg,#fff);padding:calc(env(safe-area-inset-top,0px) + 10px) 0 10px}
.rp-x{border:none;background:none;padding:6px 6px 6px 0;color:var(--c-ink,#0f172a);cursor:pointer;display:flex}
.rp-x svg{width:24px;height:24px}
.rp-head .rp-submit{width:auto;padding:9px 22px;border-radius:99px}
.rp-compose{display:flex;gap:12px;padding-top:6px}
.rp-me{width:40px;height:40px;border-radius:50%;object-fit:cover;flex-shrink:0}
.rp-body{flex:1;min-width:0}
.rp-body .rp-caption{border:none;background:transparent;padding:8px 0;font-size:17px;min-height:64px;margin:0}
@media (min-width:700px){.rp-sheet.rp-full{left:50%;right:auto;width:600px;margin-left:-300px}}
.rp-full .rp-embed-img,.rp-full .rp-embed-img img{max-height:320px}
.rp-full .rp-embed-img img{object-fit:contain}
body:has(.rp-sheet.on) .toast{z-index:100006!important}
/* a plain full screen, not a drawer: undo the shared drawer look (drawer-wow.css) */
.rp-sheet.rp-full,.rp-sheet.rp-full.on{border-radius:0!important;border:0!important;box-shadow:none!important;background-image:none!important;transition:none!important;animation:rpFade .16s ease-out}
@keyframes rpFade{from{opacity:0}to{opacity:1}}
.rp-overlay.on:has(+ .rp-full){background:var(--c-bg,#fff);transition:none;-webkit-backdrop-filter:none;backdrop-filter:none}
.act-repost.reposted{color:var(--c-ok-txt,#059669)}
.act-repost.reposted svg{fill:#059669;stroke:#059669}
`;
  document.head.appendChild(style);
}

function injectSheetOnce() {
  if (sheetInjected) return;
  sheetInjected = true;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
<div class="rp-overlay" id="rpOverlay"></div>
<div class="rp-sheet" id="rpSheet">
  <div class="sheet-bar"></div>
  <button type="button" class="rp-close" id="rpCloseBtn" aria-label="Close">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
  </button>
  <div id="rpChoiceView">
    <h4>Repost</h4>
    <button type="button" class="rp-opt" id="rpPlainBtn">
      <span class="rp-opt-ico rp-opt-ico-plain">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>
      </span>
      <span class="rp-opt-txt"><b id="rpPlainLabel">Repost</b><small id="rpPlainSub">Instantly share to your followers</small></span>
    </button>
    <button type="button" class="rp-opt" id="rpQuoteBtn">
      <span class="rp-opt-ico rp-opt-ico-quote">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
      </span>
      <span class="rp-opt-txt"><b>Repost with caption</b><small>Add your own thoughts first</small></span>
    </button>
  </div>
  <div id="rpQuoteView" style="display:none">
    <div class="rp-head">
      <button type="button" class="rp-x" id="rpBackBtn" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <button type="button" class="rp-submit" id="rpQuoteSubmitBtn">Post</button>
    </div>
    <div class="rp-compose">
      <img class="rp-me" id="rpMyPhoto" data-author-photo alt="">
      <div class="rp-body">
        <textarea class="rp-caption" id="rpCaptionInput" placeholder="Add a comment" maxlength="500"></textarea>
        <div id="rpQuotePreview"></div>
      </div>
    </div>
  </div>
</div>`;
  // Two top-level siblings now (overlay + sheet) — append everything wrap
  // holds, not just the first child.
  while (wrap.firstChild) document.body.appendChild(wrap.firstChild);
}

import { retryRead } from '/resilient.js';
import { sendMentionNotifications } from '/notifications.js';
import { createMentionPicker } from '/mention-picker.js';

export function initRepost({ db, fs, getCurrentUser, getMyProfile, notif, openAuth, showToast }) {
  injectStylesOnce();
  injectSheetOnce();
  const { doc, getDoc, setDoc, deleteDoc, addDoc, collection, updateDoc, increment, serverTimestamp } = fs;
  const toast = (msg) => { if (typeof showToast === 'function') showToast(msg); };

  let _target = null; // { targetType, targetId, snapshot, recipientUid, onSuccess }

  // @mentions in the caption of a repost-with-caption: suggestion list while typing, verified on post.
  const mentionPicker = createMentionPicker({ db, getCurrentUser, panel: true });
  mentionPicker.attach(document.getElementById('rpCaptionInput'));

  function plainId(uid, targetType, targetId) { return `plain_${uid}_${targetType}_${targetId}`; }

  function openOverlay() {
    showChoiceView();
    document.getElementById('rpOverlay').classList.add('on');
    document.getElementById('rpSheet').classList.add('on');
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    mentionPicker.hide();
    document.getElementById('rpOverlay').classList.remove('on');
    document.getElementById('rpSheet').classList.remove('on');
    document.body.style.overflow = '';
    // reset after the slide-down, so the full screen doesn't shrink while leaving
    setTimeout(() => { if (!document.getElementById('rpSheet').classList.contains('on')) showChoiceView(); }, 320);
  }
  function showChoiceView() {
    document.getElementById('rpSheet').classList.remove('rp-full');
    document.getElementById('rpChoiceView').style.display = 'block';
    document.getElementById('rpQuoteView').style.display = 'none';
    const input = document.getElementById('rpCaptionInput');
    if (input) input.value = '';
  }
  function showQuoteView() {
    document.getElementById('rpSheet').classList.add('rp-full');
    const me = getMyProfile ? getMyProfile() : null;
    document.getElementById('rpMyPhoto').src = me?.photo || getCurrentUser()?.photoURL || '/MINDSHIFT.jpg';
    document.getElementById('rpChoiceView').style.display = 'none';
    document.getElementById('rpQuoteView').style.display = 'block';
    document.getElementById('rpQuotePreview').innerHTML = buildEmbedCardHtml(_target?.snapshot);
    document.getElementById('rpCaptionInput').focus();
  }

  // Strict version: THROWS if the read fails. Used by submitPlain() — treating
  // a failed read as "not reposted yet" made it re-create the repost and bump
  // the repost count a second time (count inflation), or skip an undo.
  async function isRepostedStrict(targetType, targetId) {
    const u = getCurrentUser();
    if (!u) return false;
    const snap = await retryRead(() => getDoc(doc(db, 'reposts', plainId(u.uid, targetType, targetId))), { tries: 2 });
    return snap.exists();
  }
  // Display-only version (label on the sheet): a failed read just falls back to false.
  async function isReposted(targetType, targetId) {
    try { return await isRepostedStrict(targetType, targetId); }
    catch (e) { return false; }
  }

  async function getRepostCount(targetId) {
    try {
      const snap = await retryRead(() => getDoc(doc(db, 'repostCounts', targetId)), { tries: 2 });
      return snap.exists() ? (snap.data().count || 0) : 0;
    } catch (e) { return 0; }
  }

  async function bumpRepostCount(targetId, delta) {
    try { await setDoc(doc(db, 'repostCounts', targetId), { count: increment(delta) }, { merge: true }); } catch (e) {}
  }

  async function submitPlain() {
    const u = getCurrentUser();
    if (!u) { closeSheet(); openAuth && openAuth(); return; }
    if (!_target) return;
    const { targetType, targetId, snapshot, recipientUid, onSuccess } = _target;
    const id = plainId(u.uid, targetType, targetId);
    const btn = document.getElementById('rpPlainBtn');
    if (btn) btn.style.opacity = '.6';
    try {
      const already = await isRepostedStrict(targetType, targetId);
      if (already) {
        await deleteDoc(doc(db, 'reposts', id));
        await bumpRepostCount(targetId, -1);
        toast('Repost removed');
        onSuccess && onSuccess({ kind: 'plain', reposted: false });
      } else {
        const mp = getMyProfile ? getMyProfile() : null;
        await setDoc(doc(db, 'reposts', id), {
          reposterUid: u.uid, reposterName: mp?.name || u.displayName || 'Someone',
          reposterPhoto: mp?.photo || u.photoURL || '', reposterUsername: mp?.username || '',
          kind: 'plain', targetType, targetId, targetSnapshot: snapshot || null,
          createdAt: serverTimestamp()
        });
        await bumpRepostCount(targetId, 1);
        notif && notif.notifyRepost && notif.notifyRepost({ recipientUid, targetId, targetTitle: snapshot?.title || snapshot?.text || '', targetType, kind: 'plain' });
        toast('Reposted to your followers');
        onSuccess && onSuccess({ kind: 'plain', reposted: true });
      }
    } catch (e) { toast('Could not repost — try again.'); }
    if (btn) btn.style.opacity = '';
    closeSheet();
  }

  async function submitQuote() {
    const u = getCurrentUser();
    if (!u) { closeSheet(); openAuth && openAuth(); return; }
    if (!_target) return;
    const caption = (document.getElementById('rpCaptionInput').value || '').trim();
    if (!caption) { toast('Add a caption first'); return; }
    const { targetType, targetId, snapshot, recipientUid, onSuccess } = _target;
    const submitBtn = document.getElementById('rpQuoteSubmitBtn');
    submitBtn.disabled = true; submitBtn.textContent = 'Posting…';
    try {
      const mp = getMyProfile ? getMyProfile() : null;
      let mentions = [];
      try { mentions = await mentionPicker.resolve(caption); } catch (e) { mentions = []; }
      const postRef = await addDoc(collection(db, 'posts'), {
        text: caption, mentions, images: [], videoUrl: '', thumbnailUrl: '', duration: 0,
        authorUid: u.uid, authorName: mp?.name || u.displayName || 'Someone',
        authorPhoto: mp?.photo || u.photoURL || '', authorUsername: mp?.username || '',
        commentsOff: false, hideLikeCount: false,
        quotedFrom: { type: targetType, id: targetId },
        quotedSnapshot: snapshot || null,
        status: 'published', publishedAt: serverTimestamp(), createdAt: serverTimestamp()
      });
      await setDoc(doc(db, 'reposts', `quote_${postRef.id}`), {
        reposterUid: u.uid, reposterName: mp?.name || u.displayName || 'Someone',
        reposterPhoto: mp?.photo || u.photoURL || '', reposterUsername: mp?.username || '',
        kind: 'quote', targetType, targetId, quotePostId: postRef.id,
        createdAt: serverTimestamp()
      });
      await bumpRepostCount(targetId, 1);
      notif && notif.notifyRepost && notif.notifyRepost({ recipientUid, targetId, targetTitle: snapshot?.title || snapshot?.text || '', targetType, kind: 'quote' });
      // "[User] mentioned you in a repost". Whoever's content was reposted already gets the "reposted your
      // post with a caption" notification above, so they are skipped here. Waits briefly (max 4s) so the
      // redirect below doesn't cut the request off, but never blocks or fails the repost itself.
      if (mentions.length) {
        try {
          await Promise.race([
            sendMentionNotifications({ db, fs, currentUser: u, profile: mp, mentions, targetId: postRef.id, targetType: 'repost', snippet: caption, skipUids: recipientUid ? [recipientUid] : [] }),
            new Promise(r => setTimeout(r, 4000))
          ]);
        } catch (e) { console.warn('repost mention notify failed:', e); }
      }
      toast('Posted');
      onSuccess && onSuccess({ kind: 'quote', reposted: true, postId: postRef.id });
      closeSheet();
      location.href = `/post-read?id=${postRef.id}`;
    } catch (e) {
      toast('Could not post — try again.');
      submitBtn.disabled = false; submitBtn.textContent = 'Post';
    }
  }

  document.getElementById('rpPlainBtn').addEventListener('click', submitPlain);
  document.getElementById('rpQuoteBtn').addEventListener('click', showQuoteView);
  document.getElementById('rpOverlay').addEventListener('click', closeSheet);
  document.getElementById('rpCloseBtn').addEventListener('click', closeSheet);
  document.getElementById('rpBackBtn').addEventListener('click', closeSheet);
  document.getElementById('rpQuoteSubmitBtn').addEventListener('click', submitQuote);

  // targetType/snapshot.type describe what's being embedded; navigation
  // needs to know which read page owns that id.
  function goToEmbedded(snap) {
    if (!snap || !snap.id) return;
    location.href = (snap.type === 'article' ? '/article-read?id=' : '/post-read?id=') + snap.id;
  }
  window._msbRepostGoEmbed = goToEmbedded; // used by the onclick strings below (inline handlers can't close over `snap` otherwise)

  // The one place every "here's what's being reposted/quoted" card is
  // built — feed cards, the read-page embed, and the quote-composer
  // preview all call this. Deliberately shallow: it never recurses into
  // whatever the embedded item itself might be quoting (see spec — a card
  // shows at most one embedded card, however deep the real chain is).
  function buildEmbedCardHtml(snap) {
    if (!snap) return `<div class="rp-embed" style="padding:14px;color:var(--c-mute,#9ca3af);font-size:12.5px">Original post unavailable</div>`;
    const idx = (window._msbRepostSnaps = window._msbRepostSnaps || []).push(snap) - 1;
    const clickAttr = `onclick="event.stopPropagation();window._msbRepostGoEmbed(window._msbRepostSnaps[${idx}])"`;
    const authorRow = `<div class="rp-embed-author"><img src="${esc(snap.avatar || 'logo.jpg')}" alt="" onerror="this.style.background='linear-gradient(135deg,#4f46e5,#06b6d4)'"><span>${esc(snap.author || 'MindShift Books')}</span></div>`;
    if (snap.type === 'article') {
      return `<div class="rp-embed" ${clickAttr}>
        ${authorRow}
        <div class="rp-embed-title">${esc(trunc(snap.title || '', 120))}</div>
        ${snap.img ? `<div class="rp-embed-img"><img src="${esc(snap.img)}" alt="" loading="lazy"></div>` : ''}
      </div>`;
    }
    const media = snap.img ? `<div class="rp-embed-img"><img src="${esc(snap.img)}" alt="" loading="lazy"></div>` : '';
    return `<div class="rp-embed" ${clickAttr}>
      ${authorRow}
      ${snap.text ? `<div class="rp-embed-text">${esc(trunc(snap.text, 220))}</div>` : ''}
      ${media}
      ${snap.poll && window.MSBPoll ? window.MSBPoll.html({ id: snap.id, poll: snap.poll }) : ''}
    </div>`;
  }

  function open({ targetType, targetId, snapshot, recipientUid, onSuccess }) {
    const u = getCurrentUser();
    if (!u) { openAuth && openAuth(); return; }
    _target = { targetType, targetId, snapshot, recipientUid, onSuccess };
    showChoiceView();
    isReposted(targetType, targetId).then(already => {
      const label = document.getElementById('rpPlainLabel');
      const sub = document.getElementById('rpPlainSub');
      if (label) label.textContent = already ? 'Remove repost' : 'Repost';
      if (sub) sub.textContent = already ? "You've already reposted this" : 'Instantly share to your followers';
    });
    openOverlay();
  }

  const api = { open, close: closeSheet, buildEmbedCardHtml, isReposted, getRepostCount };
  window.MSBRepost = api;
  return api;
}
