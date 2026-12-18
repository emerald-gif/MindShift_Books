/* MindShift Support chat, version 1.
   Plain JavaScript logic: no AI and no server needed. It answers from the Help Center (the same FAQ that is on /support),
   so the chat can never say something different from the page.

   TWO PLUG POINTS for the next versions (everything else stays as it is):

   1. Brain.reply(text, ctx)  → answers a message.
      Version 1 matches the FAQ. For AI, replace it with a call to your server that returns the same shape:
      { parts: [{ html }], chips: [{ label, send | action }], confidence: 'high' | 'low' | 'none', offerAgent: boolean }

   2. Handoff.request(payload) → passes the person to a human.
      Version 1 opens an email with the chat filled in. For live agents, replace it with a POST to your agent inbox.
      payload = { email, name, issue, transcript: [{ who, text }] }  →  return { ok, method }                        */
(function () {
  'use strict';

  var SUPPORT_EMAIL = 'contact@mindshiftbooks.shop';
  var STORE_KEY = 'msb_support_chat_v1';
  var KB_KEY = 'msb_support_kb_v1';
  var DAY = 24 * 3600 * 1000;
  var $ = function (id) { return document.getElementById(id); };
  var Search = window.MSBSearch;

  /* ───────────────────────── knowledge: the Help Center FAQ ───────────────────────── */
  // On support.mindshiftbooks.shop, links to the rest of the site must go to the main domain
  var onSupportHost = location.hostname.indexOf('support.') === 0;
  var mainOrigin = location.protocol + '//' + location.hostname.replace(/^support\./, '') + (location.port ? ':' + location.port : '');
  function siteHref(h) { return onSupportHost && /^\/(?!\/)/.test(h) && !/^\/(support|support-chat|chat)(\/|\?|#|$)/.test(h) ? mainOrigin + h : h; }
  function cleanHtml(html) {
    var t = document.createElement('template'); t.innerHTML = html;
    var out = document.createElement('div');
    (function walk(src, dst) {
      src.childNodes.forEach(function (n) {
        if (n.nodeType === 3) { dst.append(n.textContent); return; }
        if (n.nodeType !== 1) return;
        var tag = n.tagName.toLowerCase();
        if (tag === 'a') {
          var href = n.getAttribute('href') || '';
          if (/^(\/|#|mailto:|https:\/\/)/.test(href)) {
            var a = document.createElement('a'); a.href = siteHref(href);
            if (/^https:/.test(href)) { a.target = '_blank'; a.rel = 'noopener'; }
            walk(n, a); dst.append(a);
          } else walk(n, dst);
          return;
        }
        if (tag === 'strong' || tag === 'b') { var s = document.createElement('strong'); walk(n, s); dst.append(s); return; }
        if (tag === 'em' || tag === 'i') { var e = document.createElement('em'); walk(n, e); dst.append(e); return; }
        if (tag === 'br') { dst.append(document.createElement('br')); return; }
        if (tag === 'ul' || tag === 'ol' || tag === 'li') { var l = document.createElement(tag); walk(n, l); dst.append(l); return; }
        walk(n, dst);
      });
    })(t.content, out);
    return out.innerHTML.replace(/\s+/g, ' ').trim();
  }
  function textOf(html) { var d = document.createElement('div'); d.innerHTML = html; return (d.textContent || '').replace(/\s+/g, ' ').trim(); }
  function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

  /* ───────── what the assistant knows ─────────
     1) the Help Center FAQ (/support)   2) the Terms & Privacy page (/legal), split into small passages
     3) a built-in guide to the site and its newer features (below)
     Anything it learns from the pages updates automatically when the pages change. */
  function L(path, label) { return '<a href="' + path + '">' + label + '</a>'; }
  var MAIL = '<a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>';
  function g(id, q, cat, keys, a) { return { id: id, q: q, cat: cat, keys: keys, a: a, src: 'guide' }; }
  var STATIC_KB = [
    g('g-library', 'Where do I find my library?', 'Finding things', 'library my books saved wishlist wishlisted owned bought downloaded shelf', 'Your library holds everything you have saved, wishlisted and bought, in one place: ' + L('/library', 'open My Library') + '.'),
    g('g-orders', 'Where is my order history and receipts?', 'Finding things', 'order history receipt receipts invoice purchase purchases past bought redownload', 'Open ' + L('/settings#orders', 'Order History in Settings') + '. Every book you have bought is listed there, and you can download it again any time.'),
    g('g-settings', 'Where are my account settings?', 'Finding things', 'settings account preferences username change email password theme privacy', 'Your account and preferences live in ' + L('/settings', 'Settings') + '. You can also change your username there.'),
    g('g-profile', 'Where do I change my profile photo, name or bio?', 'Finding things', 'profile photo picture avatar name bio edit change display', 'Open ' + L('/profile', 'your profile') + ' to edit your photo, name and bio.'),
    g('g-publish', 'Where do I publish and sell my own eBook?', 'Publishing', 'publish publishing sell ebook book author royalty royalties upload manuscript pdf cover preview', 'Go to <a href="https://publish.mindshiftbooks.shop">MindShift Publishing</a> and sign in with your MindShift Books account. Add your book details, cover and PDF, set a price, then send it for review. Authors earn a share of every sale and are paid on Mondays once the balance reaches ₦5,000.'),
    g('g-write', 'Where do I write an article?', 'Finding things', 'write article publish post create editor draft blog', 'Open ' + L('/write', 'Write an Article') + ': add a title, cover image and category, write your piece and publish. Your article goes live immediately with your name and profile, with no review wait. New to the editor? Read the ' + L('/article-guide', 'Writing Guide') + '.'),
    g('g-autoformat', 'How does Auto format work in the article editor?', 'Writing', 'auto format formatting format bold italic italics checklist checklists headings style sparkle button tidy', 'In the article editor, tap the <strong>sparkle button</strong> in the toolbar, pick a look (Classic or Surprise me) and tap <strong>Format my article</strong>. It tidies headings, bolds key points and turns steps into checklists, without changing your words. You can undo it straight away, and <em>Customize</em> lets you change text size, spacing and dividers.'),
    g('g-guide', 'Where is the writing guide?', 'Writing', 'writing guide tutorial editor help how to write tips tools shortcuts', 'The ' + L('/article-guide', 'Writing Guide') + ' is a quick tour of every formatting tool, shortcut and smart feature in the editor, and how it turns into a published article.'),
    g('g-post', 'Where do I create a quick post?', 'Writing', 'create post share update community quick short', 'Open ' + L('/create-post', 'Create a Post') + ' to share a quick update with the MindShift Books community.'),
    g('g-search', 'How does search work?', 'Finding things', 'search find look lookup typo spelling videos books people articles', 'Open search and type anything: a topic, a book, a person, or a whole sentence like “help me stop procrastinating”. It understands typos, and typing a word like <em>videos</em> or <em>books</em> shows just that kind of content.'),
    g('g-books', 'Where can I browse and buy books?', 'Finding things', 'books store shop catalog catalogue browse buy ebooks titles', 'Browse the ' + L('/books', 'store') + ' or the ' + L('/all-books', 'full catalog') + '. Books are PDF eBooks delivered instantly by email.'),
    g('g-free', 'Where are the free eBooks?', 'Finding things', 'free ebooks classics read free no cost', L('/free-ebooks', 'Free eBooks') + ' has classic titles on mindset, money, productivity and purpose that you can read free on the site.'),
    g('g-student', 'Do you have student resources?', 'Finding things', 'student students resources study learn school university exam', L('/student-resources', 'Student Resources') + ' has material to help you learn, grow and stay ahead.'),
    g('g-challenge', 'What is the 7-Day No Complaint Challenge?', 'Finding things', 'challenge 7 day seven complaint complaining mindset habit streak', L('/challenge', 'The 7-Day No Complaint Challenge') + ' is something you can do right on the site: log each day, track your progress and see how your mindset shifts over the week. Your progress saves to your account.'),
    g('g-whatsnew', 'What is new on MindShift Books?', 'Finding things', 'new latest updates features changes release launched', 'See everything that just landed on ' + L('/whats-new', 'What’s New') + '.'),
    g('g-creator', 'Where is Creator Studio?', 'Finding things', 'creator studio weekly goal lessons stats', L('/creator', 'Creator Studio') + ' shows your weekly goal, your numbers, your top content and short lessons. Your numbers are in ' + L('/insights', 'Insights') + '.'),
    g('g-messages', 'Where are my messages?', 'Finding things', 'messages inbox dm chat conversations requests', 'Your conversations are in ' + L('/messages', 'Messages') + ', and you can change who can message you and what others see in ' + L('/message-settings', 'Message settings') + '.'),
    g('g-comments', 'How do I manage comments on my content?', 'Finding things', 'comments comment manage moderate delete reply', 'Use the ' + L('/comment-manager', 'Comment Manager') + ' to review the comments on your content.'),
    g('g-follow', 'How do I find people to follow?', 'Finding things', 'follow people authors suggestions discover creators friends', L('/suggestions', 'Suggestions') + ' lists real people to follow on MindShift Books.'),
    g('g-affdash', 'Where is my affiliate dashboard and payout page?', 'Finding things', 'affiliate dashboard payout balance earnings link track', 'Your links and earnings are on the ' + L('/affiliate/dashboard', 'affiliate dashboard') + ', and your balance and payout schedule are on the ' + L('/affiliate/payout', 'payout page') + '.'),
    g('g-legal', 'Where are your terms and privacy policy?', 'Policies & privacy', 'terms privacy policy conditions legal tos rules agreement cookies data rights', 'Our ' + L('/legal', 'Terms and Privacy') + ' are on one page. Jump straight to ' + L('/legal#privacy', 'privacy') + ', ' + L('/legal#storage', 'cookies') + ', ' + L('/legal#rights', 'your rights and choices') + ', ' + L('/legal#buying', 'buying books') + ', ' + L('/legal#affiliate', 'the affiliate terms') + ' or ' + L('/legal#community', 'the community rules') + '.'),
    g('g-cantlogin', 'I can’t log in', 'Getting Started', 'cant cannot login log sign in locked password wrong incorrect access account stuck', 'Try these: use the same way you signed up (email and password, Google or Facebook), check for typing mistakes, and use ' + L('/forgot-password', 'Forgot password') + ' if you can’t remember it. After too many attempts you may need to wait a few minutes. Still stuck? Tap <strong>Agent</strong> and tell us the email you used.'),
    g('g-troubleshoot', 'A page or the site is not loading or not working', 'Support', 'not working broken error bug glitch crash slow loading load blank white screen stuck freezing site page problem', 'Try these quick fixes: refresh the page, check your internet connection, update your browser, and sign out and back in. If it still doesn’t work, tap <strong>Agent</strong> and tell us what you see and what phone or computer you’re using.'),
    g('g-support', 'How does this support chat work?', 'Support', 'support chat assistant bot help automated agent human person', 'I’m an automated assistant. I answer from our Help Center and Terms, and you can ask me in your own words. If I can’t sort something out, tap <strong>Agent</strong> and a MindShift agent will take over by email.')
  ];

  function fetchText(url, ms) {
    var ctl = window.AbortController ? new AbortController() : null, t = ctl && setTimeout(function () { ctl.abort(); }, ms || 6000);
    return fetch(url, { credentials: 'same-origin', signal: ctl ? ctl.signal : undefined }).then(function (r) { if (t) clearTimeout(t); if (!r.ok) throw 0; return r.text(); });
  }
  function parseFaq(text) {
    var doc = new DOMParser().parseFromString(text, 'text/html'), items = [];
    doc.querySelectorAll('[data-cat]').forEach(function (cat) {
      var h = cat.querySelector('h2'), catName = h ? h.textContent.trim() : '';
      cat.querySelectorAll('[data-faq]').forEach(function (it) {
        var q = it.querySelector('.faq-question'), a = it.querySelector('.faq-answer-inner');
        if (q && a) items.push({ id: it.id, q: q.textContent.replace(/\s+/g, ' ').trim(), a: cleanHtml(a.innerHTML), cat: catName, src: 'faq' });
      });
    });
    return items;
  }
  // Terms & Privacy: every paragraph and bullet becomes a small answerable passage that links back to its section
  function parseLegal(text) {
    var doc = new DOMParser().parseFromString(text, 'text/html'), out = [];
    doc.querySelectorAll('.legal-card[id]').forEach(function (card) {
      var h = card.querySelector('h2'); if (!h) return;
      var title = h.textContent.replace(/\s+/g, ' ').trim(), id = card.id;
      card.querySelectorAll(':scope > p, :scope > ul > li').forEach(function (n, i) {
        var st = n.querySelector('strong'), label = st && n.firstElementChild === st ? st.textContent.replace(/[.:\s]+$/, '').trim() : '';
        var a = cleanHtml(n.innerHTML); if (textOf(a).length < 45) return;
        out.push({ id: 'legal-' + id + '-' + i, q: label ? title + ': ' + label : title, cat: 'Policies & privacy', src: 'legal',
          a: a + '<br><span class="mut">From our ' + L('/legal#' + id, esc(title)) + ' section.</span>' });
      });
    });
    return out;
  }
  function loadKb() {
    try {
      var c = JSON.parse(sessionStorage.getItem(KB_KEY) || 'null');
      if (c && Array.isArray(c.items) && c.items.length && Date.now() - c.at < 3600 * 1000) return Promise.resolve(c.items);
    } catch (e) {}
    var faq = fetchText('/support').catch(function () { return fetchText('/support.html'); }).then(parseFaq).catch(function () { return []; });
    var legal = fetchText('/legal').catch(function () { return fetchText('/legal.html'); }).then(parseLegal).catch(function () { return []; });
    return Promise.all([faq, legal]).then(function (r) {
      var items = r[0].concat(STATIC_KB, r[1]);
      if (r[0].length) { try { sessionStorage.setItem(KB_KEY, JSON.stringify({ at: Date.now(), items: items })); } catch (e) {} }   // only cache a complete load
      return items;
    });
  }
  var TOPICS = [   // short label -> Help Center category
    ['Buying & payment', 'Buying Books & Payment'], ['My library', 'My Library'], ['Getting started', 'Getting Started'], ['Affiliate program', 'Affiliate Program'],
    ['Writing & articles', 'Articles & Community'], ['Creators & badges', 'Creators & Badges'], ['Messages & safety', 'Messages & Safety'], ['Settings & privacy', 'Settings & Privacy']
  ];

  /* ───────────────────────── plug point 1: the brain ───────────────────────── */
  // Everyday words people use, mapped to the words the Help Center uses
  var SYN = {
    paid: 'payment pay', pay: 'payment', payed: 'payment', charged: 'payment', charge: 'payment', debited: 'payment', debit: 'payment', card: 'payment',
    bought: 'buy purchase order', purchase: 'buy order', purchased: 'buy order', receipt: '=order past find', faded: 'miss week badge', inactive: 'miss week badge', lost: 'removed back badge', cancel: 'refund', money: 'refund payment', refunded: 'refund',
    reset: 'password forgot', passcode: 'password', login: 'log sign', signin: 'log sign', signup: 'sign up', register: 'sign up', registration: 'sign up',
    download: 'download pdf', downloads: 'download pdf', pdf: 'pdf download', epub: 'format', ebook: 'book', ebooks: 'book', file: 'format pdf',
    earn: 'earn commission', earnings: 'earn commission paid', withdraw: 'paid payout', payout: 'paid', payouts: 'paid', referral: 'affiliate link', affiliates: 'affiliate',
    delete: 'delete data account', deactivate: 'delete account', remove: 'delete', hacked: 'safe', scam: 'safe', secure: 'safe', safe: 'safe', trust: 'safe', legit: 'safe',
    verified: 'badge', verification: 'badge', bluetick: 'badge', unblock: 'block', mute: 'block', dm: 'message', inbox: 'message', text: 'message',
    night: 'dark mode', dark: 'dark mode', naira: 'currency price dollar', usd: 'currency dollar', dollars: 'currency dollar', dollar: 'currency', price: 'currency price',
    laptop: 'computer desktop', pc: 'computer desktop', desktop: 'computer', app: 'computer desktop phone', android: 'phone computer', iphone: 'phone computer',
    followers: 'audience grow', views: 'insights', likes: 'insights', grow: 'audience grow', fans: 'audience followers',
    email: 'email', notif: 'notifications', notification: 'notifications', alerts: 'notifications', ad: 'ads', ads: 'ads',
    privacy: 'privacy data', cookies: 'cookies storage', gdpr: 'rights data privacy', terms: 'terms', rules: 'community rules', ban: 'moderation rules', banned: 'moderation rules', suspended: 'moderation rules',
    copyright: 'intellectual property content', plagiarism: 'intellectual property content', ip: 'intellectual property', children: 'children age', kids: 'children age', age: 'children age', minor: 'children age',
    report: 'report moderation', abuse: 'report block safe', harassment: 'report block safe', spam: 'report block', fake: 'report safe',
    copyrighted: 'copyright', owns: 'own content rights', ownership: 'own content rights', own: 'own content rights', policy: 'terms privacy', policies: 'terms privacy', underage: 'children age', kids: 'children age', wahala: 'problem'
  };
  var KEEP = { become: 1, start: 1, join: 1, stop: 1, learn: 1, change: 1, switch: 1, turn: 1 };
  var NOISE = /\b(take|bring|tell|see|view|open|site|website|page|thing|things|stuff|abeg|sef|una|dey|na)\b/ig;   // words that never say what the question is about
  var NAV = /^\s*(where|take me|show me|open|go to|how (do|can) i (find|get to|see))\b/i;   // everyday words that do matter for support questions
  // The most common problems: matched by meaning first, so they never get lost in word matching
  var RULES = [
    { id: 'faq-no-email', re: /((paid|payment|bought|purchas\w*|ordered).{0,40}(never|didn'?t|did not|not|haven'?t|no|without).{0,25}(get|got|receiv\w*|email|book|pdf|download|link|access))|((never|didn'?t|did not|haven'?t|not|can'?t|cannot).{0,15}(get|got|receiv\w*|find|see).{0,25}(my )?(book|pdf|email|download|link))|(\bwhere\b.{0,6}\b(is|are)\b.{0,10}my (book|pdf|download|purchase))/i },
    { id: 'g-cantlogin', re: /\b(can'?t|cannot|unable to|won'?t|not able to|trouble|problem|issue|struggling).{0,14}(log ?in|sign ?in|access my account|get into my account|get in)\b/i },
    { id: 'faq-get-pdf', re: /\b(how|where|wetin).{0,24}(get|download|access|collect|receive|find|open|read).{0,14}(my )?(book|ebook|pdf|purchase)s?\b/i },
    { id: 'faq-refund', re: /\b(money back|cancel (my )?(order|purchase)|return (the|my) (book|order))\b/i }
  ];
  var GREET = /^(hi|hii+|hello|hey+|hiya|yo|hola|good (morning|afternoon|evening)|howdy|sup|what'?s up|how far)\b[\s!.,?]*$/i;
  var RATE = /^(rate|rating|feedback|leave (a )?(review|feedback|rating)|give (a )?(review|feedback|rating)|i (want|would like|wanna) to (rate|review|leave (a )?(review|feedback))|can i (rate|review|leave feedback)( you| this| the chat| support)?|rate (this|the|your) (chat|support|service|assistant|bot))[\s?!.]*$/i;
  var THANKS = /\b(thanks|thank you|thank u|thx|appreciate|cheers|tnx)\b/i;
  var BYE = /^(bye|goodbye|see you|that'?s all|that is all|nothing else|no thanks|i'?m good|all good|ok(ay)? thanks?)[\s!.]*$/i;
  var AGENT = /\b(agent|human|representative|operator|real person|live person|live chat)\b|\b(talk|speak|chat|connect|transfer|escalate|get|need|want|request|contact|reach)\b.{0,24}\b(person|someone|somebody|staff|team|support team|customer (care|service))\b/i;
  var URGENT = /\b(scam|scammed|fraud|stolen|hacked|charged (me )?twice|double[- ]?charged?|lost (my )?money|money (gone|taken|deducted)|deducted|unauthori[sz]ed)\b/i;
  var WHO = /\b(who|what) are you\b|\byour name\b|\bare you (a |an )?(bot|human|real|ai|robot|person|machine)\b|\bam i (talking|speaking|chatting) (to|with)\b/i;
  var CAN = /^(help|menu|options|topics|start|what can you (do|help)|how can you help|what do you (do|know)|what (can|do) i (ask|do)|commands)[\s?!.]*$/i;
  var HOWRU = /\bhow are you\b|\bhow'?s it going\b|\bhow do you do\b/i;
  var PRAISE = /\b(good|great|nice|awesome|amazing|excellent|brilliant|perfect|love)\b.{0,12}\b(job|bot|help|answer|service|chat|assistant)\b|\byou('?re| are) (great|awesome|amazing|helpful|the best|good|smart)\b/i;
  var ANNOYED = /\b(stupid|useless|dumb|idiot|rubbish|trash|hate you|worst|nonsense|waste of time|not helpful|you don'?t understand|you dont understand|is this even working)\b/i;
  var YESNO = /^(yes|yeah|yep|yup|sure|ok|okay|alright|fine|no|nope|nah|nothing|maybe|hmm+|hmm|oh|i see|cool|nice|great)[\s.!]*$/i;
  var VAGUE = /^(i (have|got|am having|'?m having|got a) (a |an |some )?(problem|issue|trouble|question|complaint)s?|(i )?need (some )?help( please)?|something('?s| is) (wrong|off|broken|not right)|(it|this|that|the (site|app|page|website)) (is not|isn'?t|is n'?t|does not|doesn'?t|won'?t|is) (working|work|loading|load|opening|open)|not working|doesn'?t work|isn'?t working|broken|help me( please)?|please help|i('?m| am) (stuck|confused|lost))[\s!.?]*(with .{0,30}|on .{0,30}|again)?[\s!.?]*$/i;
  var OFFTOPIC = /\b(weather|joke|funny|riddle|song|lyrics|football|soccer|match score|president|election|politic\w*|bitcoin|crypto price|stock price|horoscope|recipe|translate|capital of|solve|calculate|what is \d|\d+\s*[+*\/x-]\s*\d+|tell me a story|sing|poem|movie|netflix|girlfriend|boyfriend|date me|marry me)\b/i;
  function pidgin(t) { return t.replace(/\bhow i go( take)?\b/ig, 'how do i').replace(/\bwetin\b/ig, 'what').replace(/\bwahala\b/ig, 'problem').replace(/\b(abeg|sef|una)\b/ig, ' '); }
  var _lastPick = {};
  function pick(key, arr) { var i, n = 0; do { i = Math.floor(Math.random() * arr.length); } while (arr.length > 1 && i === _lastPick[key] && ++n < 5); _lastPick[key] = i; return arr[i]; }

  var Brain = {
    kb: [], vocab: null, ready: false,
    init: function (kb) {
      this.kb = kb;
      this.vocab = Search.buildVocab({ articles: kb.map(function (k) { return { title: k.q, brief: textOf(k.a) + ' ' + (k.keys || ''), author: k.cat }; }) });
      this.items = kb.map(function (k) { return { title: k.q, extra: k.cat + ' ' + (k.keys || ''), text: textOf(k.a), _kb: k }; });
      this.ready = true;
    },
    expand: function (text) {          // add Help Center words for everyday words (and near-misspellings of them)
      var extra = [], keys = Object.keys(SYN), readReceipts = /read receipt/i.test(text);
      text = pidgin(text).replace(NOISE, ' ');   // Nigerian Pidgin + filler
      var orig = {}; Search.tokenize(text).forEach(function (w) { orig[w] = 1; });
      Search.tokenize(text).forEach(function (w) {
        if (SYN[w] != null) {
          if (SYN[w].charAt(0) === '=') { if (!readReceipts) { text = text.replace(new RegExp('\\b' + w + 's?\\b', 'ig'), ' '); extra.push(SYN[w].slice(1)); } return; }
          extra.push(SYN[w]); return;
        }
        if (w.length >= 5) for (var i = 0; i < keys.length; i++) if (keys[i].length >= 5 && Search.editDistance(w, keys[i], 1) <= 1) { extra.push(SYN[keys[i]]); break; }
      });
      var added = extra.join(' '), opt = {};
      Search.tokenize(added).forEach(function (w) { if (!orig[w]) opt[w] = 1; });     // helper words: may help a match, never required
      this._opt = opt;
      return text + ' ' + added;
    },
    // loose = also allow related ideas (lets "I can't focus" reach "grow my audience"-style neighbours); exact = words only
    rank: function (text, loose) {
      var qa = Search.analyze(this.expand(text), this.vocab), opt = this._opt || {};
      qa.core.forEach(function (t) { if (opt[t.w]) t.opt = true; });
      qa.toks.forEach(function (w) { if ((Search.INTENT_OF[w] || Search.READ_WORDS.has(w) || KEEP[w]) && !qa.core.some(function (t) { return t.w === w; })) qa.core.push({ w: w, stem: Search.stem(w) }); });
      if (!loose) { qa.expand = new Set(); qa.cats = new Set(); }
      var r = Search.rank(this.items, function (i) { return i; }, qa);
      // The answer whose TITLE is what was asked beats a long answer that merely mentions the words
      var req = qa.core.filter(function (t) { return !t.opt; }), nav = NAV.test(text);
      r.forEach(function (x) {
        var k = x.rec._kb, ts = k._ts || (k._ts = Search.tokenize(k.q).filter(function (w) { return w.length > 2; }).map(Search.stem));
        var hit = req.filter(function (t) { return ts.indexOf(t.stem) >= 0 || (t.fstem && ts.indexOf(t.fstem) >= 0); }).length, cov = req.length ? hit / req.length : 0;
        x.score += 3 * cov + (cov === 1 ? 1.5 : 0) - 0.12 * Math.max(0, ts.length - 7) + (nav && k.src === 'guide' ? 1.5 : 0);
        if (k.src === 'legal') x.score *= 0.85;                                           // Terms passages rank just below Help Center answers
      });
      r = r.filter(function (x) { return loose || x.direct; }).sort(function (a, b) { return b.score - a.score; });
      return r;
    },
    byId: function (id) { return this.kb.filter(function (x) { return x.id === id; })[0]; },
    // One answer for one question. level: high / medium / low / none
    answerFor: function (t) {
      t = pidgin(t);
      for (var ri = 0; ri < RULES.length; ri++) if (RULES[ri].re.test(t)) { var hit = this.byId(RULES[ri].id); if (hit) return { level: 'high', kb: hit, alts: [], sensitive: true }; }
      var r = this.rank(t, false), top = r[0], second = r[1];
      var ratio = top && second ? top.score / second.score : Infinity;
      var alts = r.slice(1, 4).filter(function (x) { return x.rec._kb.id !== (top && top.rec._kb.id) && x.score >= 0.8; }).map(function (x) { return x.rec._kb; });
      if (top && ((top.score >= 2.8 && ratio >= 1.25) || (top.score >= 1.8 && ratio >= 1.5))) {
        var k = top.rec._kb;
        return { level: top.score >= 2.8 && ratio >= 1.25 ? 'high' : 'medium', kb: k, alts: alts, sensitive: /refund|no-email|contact|delete|aff-get-paid|aff-update-bank|badge-winback/.test(k.id) };
      }
      if (top && top.score >= 1.2) return { level: top.score >= 1.6 ? 'medium' : 'low', kb: top.rec._kb, alts: alts, sensitive: false };   // a weak match is a guess: confirm it, don't present it as the answer
      var loose = this.rank(t, true);          // nothing exact: widen to related ideas, still never a dead end
      if (loose.length && loose[0].score >= 0.7) return { level: 'low', kb: loose[0].rec._kb, alts: loose.slice(1, 4).filter(function (x) { return x.score >= 0.6; }).map(function (x) { return x.rec._kb; }), sensitive: false };
      return { level: 'none', kb: null, alts: [] };
    },
    topicMenu: function (intro) {
      return { parts: [{ html: intro }], chips: TOPICS.map(function (t) { return { label: t[0], action: 'cat', data: t[1] }; }).concat([{ label: 'Talk to an agent', action: 'agent', primary: true }]), confidence: 'none', offerAgent: true };
    },
    // returns the reply object described at the top of this file. It ALWAYS returns something useful.
    reply: function (text, ctx) {
      var t = text.trim(), lower = t.toLowerCase(), first = ctx.name ? ' ' + esc(ctx.name.split(' ')[0]) : '';
      if (!/[a-z0-9]/i.test(t)) return { parts: [{ html: pick('emoji', ['😊 Tell me what you need help with, or pick a topic.', '😊 I’m here! What can I help you with?']) }], chips: starterChips(), confidence: 'high' };
      if (/[\u0400-\u04ff\u0590-\u06ff\u0900-\u097f\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t) || /\b(hola|gracias|como estas|buenos dias|bonjour|merci|comment (ca|ça) va|salut|obrigad[oa]|bom dia|tudo bem|ciao|danke|hallo)\b/i.test(t)) return { parts: [{ html: 'I can only chat in English right now. If you’d prefer to talk to a person, tap <strong>Agent</strong> at the top, or email ' + MAIL + '.' }], chips: [{ label: 'Talk to an agent', action: 'agent', primary: true }], confidence: 'none', offerAgent: true };
      if (GREET.test(t)) return { parts: [{ html: 'Hi' + first + '! What can I help you with today?' }], chips: starterChips(), confidence: 'high' };
      if (BYE.test(t)) return { endOfChat: true, parts: [{ html: pick('bye', ['Happy to help! Come back any time. 👋', 'Take care! I’m here whenever you need me. 👋']) }], chips: [], confidence: 'high' };
      if (AGENT.test(lower)) return { parts: [], chips: [], confidence: 'high', handoff: true };
      if (RATE.test(t)) return { parts: [], chips: [], confidence: 'high', rate: true };
      if (WHO.test(lower)) return { parts: [{ html: 'I’m the MindShift support assistant, an automated helper. I answer questions about MindShift Books from our Help Center and Terms, and I’m not a person. If you need one, I can connect you with a MindShift agent.' }], chips: [{ label: 'What can you help with?', send: 'what can you do' }, { label: 'Talk to an agent', action: 'agent' }], confidence: 'high' };
      if (CAN.test(t)) return this.topicMenu('I can help with questions about your account, buying and downloading books, writing and publishing, creator badges, the affiliate program, messages, safety and privacy. Pick a topic, or just ask in your own words:');
      if (HOWRU.test(lower)) return { parts: [{ html: 'Doing well, thanks for asking! What can I help you with?' }], chips: starterChips(), confidence: 'high' };
      if (PRAISE.test(lower)) return { endOfChat: true, parts: [{ html: pick('praise', ['Thank you, that means a lot! Anything else I can help with?', 'Glad to hear it! Is there anything else you’d like to know?']) }], chips: [], confidence: 'high' };
      if (THANKS.test(lower) && t.split(/\s+/).length <= 6) return { endOfChat: true, parts: [{ html: pick('thanks', ['You’re welcome! Is there anything else I can help with?', 'Anytime! Anything else on your mind?']) }], chips: [], confidence: 'high' };
      if (URGENT.test(lower)) {
        return { parts: [{ html: 'I’m sorry, that sounds stressful. Payment and account problems need a person to look at your details, so I’d like to pass this to a MindShift agent.' }],
          chips: [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'Not now', action: 'dismiss' }], confidence: 'high', offerAgent: true };
      }
      if (ANNOYED.test(lower)) return { parts: [{ html: 'I’m sorry I haven’t been much help. Let me get a real person for you.' }], chips: [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'Try again', action: 'dismiss' }], confidence: 'none', offerAgent: true };
      if (YESNO.test(t)) {
        if (ctx.hadChips) return { parts: [{ html: 'Tap one of the options above, or just type your question. 👆' }], chips: [], confidence: 'high' };
        return { parts: [{ html: /^(no|nope|nah|nothing)/i.test(t) ? 'No problem. I’m here whenever you need me.' : 'Great! What would you like to know?' }], chips: /^(no|nope|nah|nothing)/i.test(t) ? [] : starterChips(), confidence: 'high' };
      }
      if (VAGUE.test(t) && t.split(/\s+/).length <= 9) return { parts: [{ html: pick('vague', ['I’m sorry about that, let’s sort it out. What kind of problem is it? Tap the closest one, or describe it in a sentence:', 'Sorry you’re having trouble. What’s going on? Pick the closest one, or tell me in your own words:']) }],
        chips: [{ label: 'I can’t log in', send: 'I can’t log in' }, { label: 'I didn’t get my book', send: 'I paid but never got my book' }, { label: 'Payment problem', send: 'I was charged but something went wrong' }, { label: 'A page won’t load', send: 'a page is not loading' }, { label: 'Something else', action: 'agent' }], confidence: 'medium' };
      var _top = OFFTOPIC.test(lower) ? this.rank(t, false)[0] : null;
      if (OFFTOPIC.test(lower) && (!_top || _top.score < 3.2)) return this.topicMenu('That one’s outside what I can help with, since I’m here for MindShift Books questions. Here’s what I can help with:');

      // Real questions. If the message holds more than one question, answer the first two.
      var segs = t.slice(0, 600).split(/\?+\s+|\n+|\s+and also\s+|\s+also,?\s+/i).map(function (x) { return x.trim(); }).filter(function (x) { return Search.tokenize(x).length >= 3; });
      if (segs.length < 2) segs = [t.slice(0, 600)];
      var answers = [], seen = {}, self = this;
      segs.slice(0, 3).forEach(function (sg) { var a = self.answerFor(sg); if (a.kb && !seen[a.kb.id]) { seen[a.kb.id] = 1; answers.push(a); } });
      if (!answers.length) return this.topicMenu(pick('none', ['I’m not sure I have that one yet. Which of these is closest to what you need?', 'I don’t have an exact answer for that. Pick the topic that fits best, or ask for a MindShift agent.', 'That’s a tricky one for me. Choose a topic and I’ll narrow it down, or I can bring in a person.']));
      answers = answers.slice(0, 2);
      if (answers[0].level === 'low') {
        var b0 = answers[0], q0 = b0.kb.q;
        var alt0 = (b0.alts || []).slice(0, 2).map(function (k) { return { label: k.q.length > 60 ? k.q.slice(0, 58) + '…' : k.q, send: k.q }; });
        return { parts: [{ html: 'I’m not sure I understood that. Did you mean <strong>' + esc(q0) + '</strong>?' }],
          chips: [{ label: 'Yes, show me', send: q0, primary: true }].concat(alt0, [{ label: 'Pick a topic', action: 'topics' }, { label: 'Talk to an agent', action: 'agent' }]),
          confidence: 'low', offerAgent: true };
      }
      var parts = [], best = answers[0], conf = best.level === 'high' ? 'high' : best.level === 'medium' ? 'medium' : 'low';
      answers.forEach(function (a, i) {
        var lead = a.level === 'high' ? '' : '<em>' + (a.level === 'medium' ? 'Closest match: ' : 'This looks closest: ') + esc(a.kb.q) + '</em><br>';
        parts.push({ html: lead + a.kb.a });
      });
      var chips = feedbackChips(best.sensitive || conf !== 'high');
      var alts = (best.alts || []).slice(0, conf === 'high' ? 0 : 2).map(function (k) { return { label: k.q.length > 60 ? k.q.slice(0, 58) + '…' : k.q, send: k.q }; });
      return { parts: parts, chips: alts.length ? alts.concat(chips) : chips, confidence: conf, faq: best.kb.id, offerAgent: best.sensitive || conf !== 'high' };
    }
  };
  function starterChips() {
    return [
      { label: 'Where is my book?', send: 'I paid but never got my book' }, { label: 'Refunds', send: 'Can I get a refund?' },
      { label: 'Become an affiliate', send: 'How do I become an affiliate?' }, { label: 'Payment methods', send: 'What payment methods can I use?' },
      { label: 'Forgot password', send: 'I forgot my password' }, { label: 'Write an article', send: 'How do I write an article?' },
      { label: 'More topics', action: 'topics' }
    ];
  }
  function feedbackChips(showAgent) {
    var c = [{ label: 'That helped', action: 'helpful', primary: true }, { label: 'Not quite', action: 'nothelpful' }];
    if (showAgent) c.push({ label: 'Talk to an agent', action: 'agent' });
    return c;
  }

  /* ───────────────────────── plug point 2: handing over to a person ───────────────────────── */
  var Handoff = {
    request: function (p) {
      var lines = p.transcript.slice(-14).map(function (m) { return (m.who === 'user' ? 'Me' : 'Support assistant') + ': ' + m.text; });
      var body = 'Hi MindShift team,\n\n' + p.issue + '\n\nReply to: ' + p.email + (p.name ? '\nName: ' + p.name : '') + '\n\n— Chat so far —\n' + lines.join('\n');
      if (body.length > 1700) body = body.slice(0, 1700) + '…';
      var subject = 'Support request from ' + (p.name || p.email);
      var href = 'mailto:' + SUPPORT_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
      Handoff.last = { subject: subject, body: body, href: href };
      var a = document.createElement('a'); a.href = href; document.body.appendChild(a); a.click(); a.remove();
      return { ok: true, method: 'email' };
    },
    last: null
  };

  /* ───────────────────────── chat state ───────────────────────── */
  function uid() { var a = new Uint8Array(10); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach(function (_, i) { a[i] = Math.floor(Math.random() * 256); }); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function newState() { return { messages: [], mode: 'bot', email: '', issue: '', misses: 0, at: Date.now(), chatId: uid(), rated: null, ratePrompted: false, stats: { u: 0, answers: 0, helpful: 0, notHelpful: 0, faqs: [] } }; }
  var state = newState();
  var user = { email: '', name: '', photo: '', uid: '', signedIn: false };
  function firstName() { var n = (user.name || '').trim(); return n ? n.split(/\s+/)[0] : ''; }
  function loginUrl() {
    var main = location.protocol + '//' + location.hostname.replace(/^support\./, '') + (location.port ? ':' + location.port : '');
    return main + '/login?returnTo=' + encodeURIComponent(location.href);
  }
  // Your own profile picture next to your messages (first of each run, like the bot's logo). Nothing is shown when signed out.
  function meAvatar(first) {
    if (!user.signedIn) return '';
    var ini = ((firstName() || user.email || '?').charAt(0) || '?').toUpperCase(), ghost = first ? '' : ' ghost';
    if (user.photo) return '<img class="av me' + ghost + '" src="' + esc(user.photo) + '" alt="" referrerpolicy="no-referrer" data-i="' + esc(ini) + '" onerror="var s=document.createElement(\'span\');s.className=\'av me init' + ghost + '\';s.textContent=this.dataset.i;this.replaceWith(s)">';
    return '<span class="av me init' + ghost + '">' + esc(ini) + '</span>';
  }
  var busy = false, queue = Promise.resolve(), lastShownId = 0, idSeq = 1;

  function save() { try { state.at = Date.now(); localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} }
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (s && s.messages && s.messages.length && Date.now() - s.at < DAY) { state = Object.assign(newState(), s); state.stats = Object.assign(newState().stats, s.stats || {}); idSeq = state.messages.reduce(function (m, x) { return Math.max(m, x.id); }, 0) + 1; lastShownId = idSeq; return true; }
    } catch (e) {}
    return false;
  }
  function push(role, html, chips, extra) {
    var m = Object.assign({ id: idSeq++, role: role, html: html, chips: chips || null, ts: Date.now() }, extra || {});
    state.messages.push(m); save(); render(); return m;
  }

  /* ───────────────────────── drawing ───────────────────────── */
  var log = $('log');
  function render() {
    var last = state.messages[state.messages.length - 1], html = '', prevRole = null;
    state.messages.forEach(function (m, i) {
      if (m.role === 'sys') { html += '<div class="sys">' + m.html + '</div>'; prevRole = 'sys'; return; }
      if (m.kind === 'rate') { html += rateHtml(m); prevRole = 'card'; return; }
      var first = prevRole !== m.role, isNew = m.id >= lastShownId;
      html += '<div class="row ' + m.role + (first ? ' first' : '') + (isNew ? ' in' : '') + '">' +
        (m.role === 'bot' ? '<img class="av' + (first ? '' : ' ghost') + '" src="/MINDSHIFT.jpg" alt="">' : '') +
        '<div class="bub">' + (m.role === 'user' ? esc(m.html).replace(/\n/g, '<br>') : m.html) + '</div>' +
        (m.role === 'user' ? meAvatar(first) : '') + '</div>';
      prevRole = m.role;
    });
    if (last && last.chips && last.chips.length) {
      html += '<div class="chips">' + last.chips.map(function (c, i) {
        return '<button type="button" class="chip' + (c.primary ? ' pri' : '') + '" data-i="' + i + '">' + esc(c.label) + '</button>';
      }).join('') + '</div>';
    }
    if (busy) html += '<div class="row bot first in"><img class="av" src="/MINDSHIFT.jpg" alt=""><div class="bub typing"><i></i><i></i><i></i></div></div>';
    log.innerHTML = html; lastShownId = idSeq;
    scrollDown();
    $('status').textContent = state.mode === 'requested' ? 'Agent requested · reply by email' : 'Automated · Help Center';
    $('statusDot').className = 'dot' + (state.mode === 'requested' ? ' wait' : '');
  }
  function scrollDown() { requestAnimationFrame(function () { log.scrollTop = log.scrollHeight; }); }

  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function wait(ms) { return new Promise(function (r) { setTimeout(r, reduce ? 0 : ms); }); }
  // Bot "types" for a moment, then speaks. parts: [{html}], chips go on the last one.
  function say(parts, chips) {
    return parts.reduce(function (p, part, i) {
      return p.then(function () {
        busy = true; render();
        var len = textOf(part.html).length;
        return wait(Math.min(1100, 380 + len * 5)).then(function () {
          busy = false; push('bot', part.html, i === parts.length - 1 ? chips : null);
        });
      });
    }, Promise.resolve());
  }
  function clearChips() { var l = state.messages[state.messages.length - 1]; if (l && l.chips) { l.chips = null; save(); } }

  /* ───────────────────────── conversation flow ───────────────────────── */
  function handle(text) {
    var t = text.trim(); if (!t) return Promise.resolve();
    var lastM = state.messages[state.messages.length - 1], hadChips = !!(lastM && lastM.chips && lastM.chips.length);
    clearChips(); push('user', t); state.stats.u++;
    if (state.mode === 'ask_email') return takeEmail(t);
    if (state.mode === 'ask_issue') return takeIssue(t);
    return botTurn(t, hadChips);
  }
  // Whatever goes wrong, the person always gets a reply and a way forward
  function fallbackReply() {
    return { parts: [{ html: 'Sorry, something went wrong on my side. You can try again, or email ' + MAIL + ' and a person will help.' }], chips: [{ label: 'Talk to an agent', action: 'agent', primary: true }], confidence: 'none' };
  }
  /* ── questions about the person's OWN account (answered with their real numbers) and content coaching ── */
  var ACCOUNT_Q = /\b(account|badge|creator)\b.{0,15}\b(condition|status|standing|state|doing|looking|progress)\b|\bhow (am i|i am) doing\b|\bhow('?s| is| are) my (account|badge|week|progress|stats|numbers|performance|content|posts)\b|\b(do|did|have) i (still )?(have|lose|lost|keep|get) (my |the )?(creator )?badge\b|\bis my (creator )?badge (active|removed|gone|inactive|back|faded)\b|\bmy (weekly )?(targets?|stats|numbers)\b/;
  var COACH_Q = /\bwhat (kind of |type of )?(content|posts?|articles?) (should|do|can) i\b|\bwhat should i (post|write|share)\b|\b(get|getting|become|be) better (in|at|with|on) my (content|writing|posts?)\b|\bimprove my (content|posts?|writing|articles?)\b|\bgrow my (audience|followers|views|reach|account)\b|\b(content|posting|writing) (tips|ideas|strategy|advice)\b|\bgo viral\b|\bhelp me (with|on) (my )?content\b/;
  function mainOrigin() { return location.protocol + '//' + location.hostname.replace(/^support\./, '') + (location.port ? ':' + location.port : ''); }
  function fmtDay(iso) { try { return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) { return ''; } }
  function ownChips() { return [{ label: 'Open Creator Studio', action: 'go', data: '/creator', primary: true }, { label: 'Talk to an agent', action: 'agent' }]; }
  function answered() { state.stats.answers++; state.misses = 0; save(); }
  function accountStatus() {
    answered();
    if (!user.signedIn) return say([{ html: 'I can only look at your account once you’re signed in.' }], [{ label: 'Sign in', action: 'signin', primary: true }, { label: 'Talk to an agent', action: 'agent' }]);
    return authHeader().then(function (h) {
      if (!h.Authorization) throw new Error('no token');
      return fetch('/api/founding-creator/status', { headers: h, credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    }).then(function (d) {
      var n = firstName(), hello = (n ? esc(n) + ', here’s' : 'Here’s') + ' where your account stands.';
      if (!d.earned) return say([{ html: hello }, { html: 'You don’t have the <strong>Creator badge</strong> yet. Finish setting up your profile to unlock it, and Creator Studio will start tracking your weekly targets.' }],
        [{ label: 'Open Creator Studio', action: 'go', data: '/creator', primary: true }, { label: 'Edit my profile', action: 'go', data: '/profile' }, { label: 'Talk to an agent', action: 'agent' }]);
      if (d.status === 'pending') return say([{ html: hello }, { html: 'Your Creator badge is earned. Weekly tracking starts on <strong>' + esc(fmtDay(d.trackingStartsAt)) + '</strong>.' }], ownChips());
      var T = d.target || {}, P = d.progress || {}, L = d.lifetime || {};
      function line(label, v, t) { v = v || 0; return label + ': <strong>' + v + '/' + (t == null ? '?' : t) + '</strong>' + (t != null && v >= t ? ' ✓' : ''); }
      var status = d.status === 'active' ? 'Your Creator badge is <strong>active</strong>.'
        : d.status === 'faded' ? 'Your Creator badge is <strong>inactive</strong> (greyed out). Hit this week’s targets to turn it back on. If you miss again, it’s removed.'
        : d.status === 'lost' ? 'Your Creator badge was <strong>removed</strong>, but you can win it back by hitting all three targets in a full week.' : 'Your badge status is ' + esc(String(d.status || 'unknown')) + '.';
      var week = (d.status === 'lost' && d.winBackStartsAt) ? 'Your win-back week starts <strong>' + esc(fmtDay(d.winBackStartsAt)) + '</strong>. Nothing counts before then.'
        : '<strong>This week</strong> (ends ' + esc(fmtDay(d.weekEndsAt)) + ')<br>' + line('Posts and articles', P.content, T.content) + '<br>' + line('Views', P.views, T.views) + '<br>' + line('Engagement', P.engagement, T.engagement);
      var overall = 'Overall: ' + (L.content || 0) + ' posts and articles, ' + (L.views || 0) + ' views, ' + (L.engagement || 0) + ' engagement.';
      return say([{ html: hello }, { html: status }, { html: week }, { html: '<em>' + esc(overall) + '</em>' }], ownChips());
    }).catch(function () {
      return say([{ html: 'I couldn’t load your account details just now. Please try again in a moment, or open Creator Studio to see them.' }], ownChips());
    });
  }
  function coachReply() {
    answered();
    var n = firstName();
    return say([{ html: (n ? esc(n) + ', ' : '') + 'I’m a help assistant, not a content coach, but here’s what works on MindShift Books:' },
      { html: '• <strong>Post a little every week.</strong> Creator Studio shows your weekly targets, and hitting them keeps your Creator badge active.<br>' +
        '• <strong>Learn from your numbers.</strong> Insights shows your top posts and best days. Do more of what works and post just before your busiest days.<br>' +
        '• <strong>Reply to comments.</strong> Conversations build engagement, and the Comments Manager shows what’s waiting.<br>' +
        '• <strong>Start strong.</strong> A clear first line and a cover image help people stop and read.' }],
      [{ label: 'Open Insights', action: 'go', data: '/insights', primary: true }, { label: 'Open Creator Studio', action: 'go', data: '/creator' }, { label: 'Talk to an agent', action: 'agent' }]);
  }
  function botTurn(t, hadChips) {
    var lowT = t.toLowerCase();
    if (ACCOUNT_Q.test(lowT)) return accountStatus();
    if (COACH_Q.test(lowT)) return coachReply();
    var r;
    try { r = Brain.ready ? Brain.reply(t, { name: user.name, hadChips: hadChips }) : fallbackReply(); } catch (e) { console.error(e); r = fallbackReply(); }
    return Promise.resolve(r).catch(function () { return fallbackReply(); }).then(function (r) {
      if (r.handoff) return startHandoff();
      if (r.rate) return state.rated ? say([{ html: 'You’ve already rated this chat, thank you! 💙' }], null) : promptRating('Sure! How would you rate this support chat?', true);
      if (r.faq) { state.stats.answers++; if (state.stats.faqs.indexOf(r.faq) < 0 && state.stats.faqs.length < 10) state.stats.faqs.push(r.faq); save(); }
      if (r.confidence === 'none' || r.confidence === 'low') state.misses++; else state.misses = 0;
      if (state.misses >= 2 && r.confidence !== 'high') {
        state.misses = 0;
        return say(r.parts, null).then(function () {
          return say([{ html: 'I’m not getting this right. Would you like a MindShift agent to take over?' }], [{ label: 'Yes, talk to an agent', action: 'agent', primary: true }, { label: 'No, I’ll rephrase', action: 'dismiss' }]);
        });
      }
      if (state.mode === 'requested' && r.confidence !== 'none') r.chips = (r.chips || []).filter(function (c) { return c.action !== 'agent'; });
      return say(r.parts, r.chips).then(function () {
        if (r.endOfChat && state.stats.answers >= 1) return promptRating('Before you go, how would you rate this support chat?');
      });
    });
  }
  function topicChips() {
    return TOPICS.map(function (t) { return { label: t[0], action: 'cat', data: t[1] }; }).concat([{ label: 'Talk to an agent', action: 'agent', primary: true }]);
  }

  // ----- talking to a person -----
  function startHandoff() {
    if (state.mode === 'requested') {
      return say([{ html: 'Your request is already with the team, and they reply by email. If you’d like to add something, send it to <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>.' }],
        [{ label: 'Start a new request', action: 'newrequest' }]);
    }
    state.mode = 'ask_email'; save();
    var chips = user.email ? [{ label: 'Use ' + user.email, action: 'useemail', primary: true }] : null;
    return say([{ html: 'Of course. I’ll pass this to a MindShift agent. They reply by email, usually within a day (up to 2 business days for refunds).' },
      { html: 'What email address should they reply to?' }], chips);
  }
  function takeEmail(t) {
    var m = t.match(/[^\s@]+@[^\s@]+\.[^\s@]{2,}/);
    if (!m) return say([{ html: 'That doesn’t look like an email address. Could you type it again? For example, name@gmail.com' }], user.email ? [{ label: 'Use ' + user.email, action: 'useemail', primary: true }] : null);
    state.email = m[0]; return askIssue();
  }
  function askIssue() {
    state.mode = 'ask_issue'; save();
    var lastQ = null;
    for (var i = state.messages.length - 1; i >= 0; i--) { var x = state.messages[i]; if (x.role === 'user' && !AGENT.test(x.html) && !/@/.test(x.html) && x.html.length > 12) { lastQ = x.html; break; } }
    var chips = lastQ ? [{ label: 'Use my earlier message', action: 'useissue', primary: true, data: lastQ }] : null;
    return say([{ html: 'Thanks. In a sentence or two, what do you need help with?' }], chips);
  }
  function takeIssue(t) { state.issue = t; return confirmHandoff(); }
  function confirmHandoff() {
    state.mode = 'confirm'; save();
    return say([{ html: '<strong>Here’s what I’ll send to the team</strong><br>Reply to: ' + esc(state.email) + '<br>Issue: ' + esc(state.issue) + '<br><span class="mut">Your chat so far is included so you don’t need to repeat yourself.</span>' }],
      [{ label: 'Send to an agent', action: 'confirmsend', primary: true }, { label: 'Change something', action: 'edithandoff' }]);
  }
  function sendHandoff() {
    var transcript = state.messages.filter(function (m) { return m.role !== 'sys' && !m.kind; }).map(function (m) { return { who: m.role, text: textOf(m.role === 'user' ? esc(m.html) : m.html) }; });
    var res = Handoff.request({ email: state.email, name: user.name, issue: state.issue, transcript: transcript });
    state.mode = 'requested'; save();
    push('sys', 'Agent requested');
    return say([{ html: res.ok ? 'Done. I’ve opened your email app with everything filled in. <strong>Just press Send</strong> and a MindShift agent will reply to ' + esc(state.email) + '.' : 'Something went wrong. Please email ' + SUPPORT_EMAIL + ' directly.' },
      { html: 'If nothing opened, tap <strong>Copy message</strong> and email it to <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>. I can still answer quick questions here.' }],
      [{ label: 'Open email again', action: 'openmail', primary: true }, { label: 'Copy message', action: 'copy' }]).then(function () {
      return promptRating('While you wait: how was your experience with this chat so far?');
    });
  }
  function copyText(s) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(s);
    return new Promise(function (res) { var ta = document.createElement('textarea'); ta.value = s; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); res(); });
  }

  // ----- chips -----
  function onChip(c) {
    var last = state.messages[state.messages.length - 1];
    if (c.send) { return handle(c.send); }
    clearChips(); render();
    switch (c.action) {
      case 'signin': location.href = loginUrl(); return Promise.resolve();
      case 'go': location.href = mainOrigin() + c.data; return Promise.resolve();
      case 'agent': push('user', 'I’d like to talk to an agent'); return startHandoff();
      case 'useemail': push('user', user.email); state.email = user.email; return askIssue();
      case 'useissue': push('user', c.data); state.issue = c.data; return confirmHandoff();
      case 'confirmsend': push('user', 'Send it'); return sendHandoff();
      case 'edithandoff': state.mode = 'ask_email'; save(); return say([{ html: 'No problem. What email address should they reply to?' }], user.email ? [{ label: 'Use ' + user.email, action: 'useemail' }] : null);
      case 'newrequest': state.mode = 'bot'; save(); return startHandoff();
      case 'openmail': if (Handoff.last) { var a = document.createElement('a'); a.href = Handoff.last.href; document.body.appendChild(a); a.click(); a.remove(); } return Promise.resolve();
      case 'copy': return copyText(Handoff.last ? 'To: ' + SUPPORT_EMAIL + '\nSubject: ' + Handoff.last.subject + '\n\n' + Handoff.last.body : '').then(function () { push('sys', 'Message copied'); });
      case 'helpful': try { var f = JSON.parse(localStorage.getItem('msb_support_feedback') || '[]'); f.push({ at: Date.now(), ok: 1 }); localStorage.setItem('msb_support_feedback', JSON.stringify(f.slice(-100))); } catch (e) {}
        push('user', 'That helped'); state.stats.helpful++; save();
        if (state.rated || state.ratePrompted) return say([{ html: 'Glad I could help! Anything else?' }], null);
        return promptRating('Glad I could help! How would you rate this support chat?');
      case 'nothelpful': push('user', 'Not quite'); state.stats.notHelpful++; save(); return say([{ html: 'Sorry about that. You can rephrase your question, or I can pass you to a MindShift agent.' }], [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'I’ll rephrase', action: 'dismiss' }]);
      case 'dismiss': return say([{ html: 'Okay. Go ahead and type your question.' }], null);
      case 'topics': return say([{ html: 'Pick a topic, or just type your question:' }], topicChips());
      case 'cat': {
        push('user', c.label);
        var qs = Brain.kb.filter(function (k) { return k.src === 'faq' && k.cat === c.data; }).slice(0, 7);
        if (!qs.length) return say([{ html: 'Pick a topic, or just type your question:' }], topicChips());
        return say([{ html: 'Here are common questions about <strong>' + esc(c.label.toLowerCase()) + '</strong>. Tap one, or type your own.' }],
          qs.map(function (k) { return { label: k.q.length > 60 ? k.q.slice(0, 58) + '…' : k.q, send: k.q }; }).concat([{ label: 'More topics', action: 'topics' }]));
      }
    }
    return Promise.resolve();
  }
  function enqueue(fn) { queue = queue.then(fn).catch(function (e) { console.error(e); busy = false; render(); }); return queue; }

  /* ───────────────────────── reviews ───────────────────────── */
  // PLUG POINT 3: where a review goes. Version 1 posts to our own server, which validates it and saves it to Firestore
  // (collection supportReviews, one record per chat). See server/support-reviews.js. The admin list is GET /api/admin/support-reviews.
  function authHeader() {
    return new Promise(function (res) {
      try {
        var u = window.firebase && firebase.auth && firebase.auth().currentUser; if (!u) return res({});
        var t = setTimeout(function () { res({}); }, 1500);
        u.getIdToken().then(function (tok) { clearTimeout(t); res({ Authorization: 'Bearer ' + tok }); }).catch(function () { clearTimeout(t); res({}); });
      } catch (e) { res({}); }
    });
  }
  var Reviews = {
    send: function (p) {
      return authHeader().then(function (h) {
        return fetch('/api/support/review', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: JSON.stringify(p), keepalive: true, credentials: 'same-origin' });
      }).then(function (r) { if (r.ok) return { ok: true }; if (r.status >= 500 || r.status === 429) throw new Error('retry'); return { ok: false }; });
    }
  };
  // If the network drops, the review waits on the device and is sent the next time the chat opens
  var QUEUE_KEY = 'msb_support_review_queue';
  function queueReview(p) { try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]').filter(function (x) { return x.chatId !== p.chatId; }); q.push(p); localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-10))); } catch (e) {} }
  function flushReviews() { try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); if (!q.length) return; localStorage.removeItem(QUEUE_KEY); q.forEach(function (p) { Reviews.send(p).catch(function () { queueReview(p); }); }); } catch (e) {} }
  function submitReview(p) { return Reviews.send(p).catch(function () { queueReview(p); return { ok: false, queued: true }; }); }
  function reviewPayload(m) {
    var st = state.stats;
    return { chatId: state.chatId, rating: m.stars, reasons: m.reasons.slice(), comment: m.text || '', helpful: st.helpful, notHelpful: st.notHelpful, userMessages: st.u,
      agentRequested: state.mode === 'requested', mode: state.mode === 'requested' ? 'agent_requested' : 'bot', topics: st.faqs.slice(0, 10), lang: (navigator.language || '').slice(0, 20) };
  }

  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg>';
  var R_LOW = [['didnt_answer', 'Didn’t answer my question'], ['wrong_answer', 'Wrong answer'], ['confusing', 'Confusing'], ['wanted_person', 'I wanted a person'], ['too_slow', 'Too slow']];
  var R_HIGH = [['quick', 'Quick'], ['clear', 'Clear answer'], ['found_answer', 'Found what I needed'], ['easy', 'Easy to use']];
  function starRow(n, live) {
    var h = '';
    for (var i = 1; i <= 5; i++) h += live ? '<button type="button" class="star' + (i <= n ? ' on' : '') + '" role="radio" aria-checked="' + (i === n) + '" aria-label="' + i + ' out of 5" data-v="' + i + '">' + STAR + '</button>'
      : '<span class="star' + (i <= n ? ' on' : '') + '">' + STAR + '</span>';
    return h;
  }
  function rateHtml(m) {
    if (m.stage === 'skipped') return '';
    if (m.stage === 'done') return '<div class="ratebox done" data-id="' + m.id + '"><div class="stars" aria-hidden="true">' + starRow(m.stars, false) + '</div><div class="rt">Thank you! Your feedback helps us make support better. 💙</div></div>';
    var h = '<div class="ratebox" data-id="' + m.id + '"><div class="rt">' + (m.stage === 'stars' ? 'Tap a star to rate' : 'Thanks for rating! Want to tell us more? <span class="opt">(optional)</span>') + '</div>' +
      '<div class="stars" role="radiogroup" aria-label="Rating out of 5">' + starRow(m.stars, true) + '</div>';
    if (m.stage === 'stars') return h + '<button type="button" class="rate-link" data-act="notnow">Not now</button></div>';
    var list = m.stars >= 4 ? R_HIGH : R_LOW;
    return h + '<div class="reasons">' + list.map(function (r) { return '<button type="button" class="rchip' + (m.reasons.indexOf(r[0]) >= 0 ? ' sel' : '') + '" data-reason="' + r[0] + '">' + r[1] + '</button>'; }).join('') + '</div>' +
      '<textarea class="rate-text" rows="2" maxlength="500" placeholder="' + (m.stars >= 4 ? 'Anything you’d like to add?' : 'What could we do better?') + '" aria-label="Your feedback">' + esc(m.text || '') + '</textarea>' +
      '<div class="rate-acts"><button type="button" class="rate-send" data-act="send">Send</button></div></div>';
  }
  // Ask once per chat, at a natural ending. force = the person asked (or tapped "Rate this chat").
  function promptRating(lead, force) {
    if (state.rated) return Promise.resolve();
    if (state.ratePrompted && !force) return Promise.resolve();
    state.ratePrompted = true; save();
    return say([{ html: lead || 'How would you rate this support chat?' }], null).then(function () {
      push('bot', '', null, { kind: 'rate', stage: 'stars', stars: 0, reasons: [], text: '' });
    });
  }
  function cardMsg(el) { var b = el.closest('.ratebox'), id = b ? +b.dataset.id : 0; return state.messages.filter(function (x) { return x.id === id; })[0]; }
  log.addEventListener('click', function (e) {
    var star = e.target.closest('.star[data-v]');
    if (star) {
      var m = cardMsg(star); if (!m) return; var v = +star.dataset.v;
      if ((v >= 4) !== (m.stars >= 4)) m.reasons = [];
      m.stars = v; m.stage = 'detail'; state.rated = v; save(); render();
      submitReview(reviewPayload(m));                    // saved straight away, so a tap-and-leave still counts
      return;
    }
    var rc = e.target.closest('.rchip');
    if (rc) { var mm = cardMsg(rc); if (!mm) return; var k = rc.dataset.reason, i = mm.reasons.indexOf(k); if (i >= 0) mm.reasons.splice(i, 1); else mm.reasons.push(k); rc.classList.toggle('sel', i < 0); save(); return; }
    var act = e.target.closest('[data-act]');
    if (!act) return;
    var card = cardMsg(act); if (!card) return;
    if (act.dataset.act === 'notnow') { card.stage = 'skipped'; save(); render(); return; }
    if (act.dataset.act === 'send') {
      var ta = log.querySelector('.ratebox[data-id="' + card.id + '"] .rate-text'); if (ta) card.text = ta.value.slice(0, 500);
      card.stage = 'done'; save(); render();
      submitReview(reviewPayload(card));
      if (card.stars <= 2 && state.mode !== 'requested') enqueue(function () { return say([{ html: 'I’m sorry we fell short. Would you like a MindShift agent to take a look?' }], [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'No thanks', action: 'dismiss' }]); });
    }
  });
  log.addEventListener('input', function (e) { if (e.target.classList && e.target.classList.contains('rate-text')) { var m = cardMsg(e.target); if (m) m.text = e.target.value.slice(0, 500); } });
  log.addEventListener('focusout', function (e) { if (e.target.classList && e.target.classList.contains('rate-text')) save(); });

  /* ───────────────────────── wiring ───────────────────────── */
  var ta = $('msg'), sendBtn = $('send');
  function autosize() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 130) + 'px'; sendBtn.disabled = !ta.value.trim(); }
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  $('form').addEventListener('submit', function (e) { e.preventDefault(); submit(); });
  function submit() { var v = ta.value; if (!v.trim()) return; ta.value = ''; autosize(); enqueue(function () { return handle(v); }); }
  log.addEventListener('click', function (e) {
    var b = e.target.closest('.chip'); if (!b) return;
    var last = state.messages[state.messages.length - 1]; var c = last && last.chips && last.chips[+b.dataset.i]; if (!c) return;
    enqueue(function () { return onChip(c); });
  });
  $('agentBtn').addEventListener('click', function () { enqueue(function () { clearChips(); push('user', 'I’d like to talk to an agent'); return startHandoff(); }); });

  // start a fresh chat (with an in-page confirmation)
  function sheet(on) { $('sheet').classList.toggle('on', on); $('sheetBack').classList.toggle('on', on); }
  $('newBtn').addEventListener('click', function () { $('sheetRate').hidden = !(state.stats.u >= 2 && !state.rated); sheet(true); });
  $('sheetRate').addEventListener('click', function () { sheet(false); enqueue(function () { return promptRating('How would you rate this support chat?', true); }); });
  $('sheetBack').addEventListener('click', function () { sheet(false); });
  $('sheetNo').addEventListener('click', function () { sheet(false); });
  $('sheetYes').addEventListener('click', function () { sheet(false); try { localStorage.removeItem(STORE_KEY); } catch (e) {} state = newState(); idSeq = 1; lastShownId = 0; greet(); });

  // keep the composer above the phone keyboard
  function fit() {
    var h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--h', h + 'px'); window.scrollTo(0, 0); scrollDown();
  }
  if (window.visualViewport) { visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }
  window.addEventListener('resize', fit); fit();

  // signed-in visitors: know who they are (profile name + picture), so the chat can be personal
  var PROFILE_KEY = 'msb_support_profile', identityDone, identityReady = new Promise(function (r) { identityDone = r; });
  function applyProfile(p) {
    if (!p) return;
    if (p.name) user.name = p.name;
    if (p.photo) user.photo = p.photo;
    try { if (document.getElementById('app').classList.contains('ready')) render(); } catch (e) {}
  }
  function loadProfile(u) {
    try {
      var c = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (c && c.uid === u.uid && Date.now() - c.t < 12 * 3600 * 1000) { applyProfile(c); return Promise.resolve(); }
    } catch (e) {}
    return authHeader().then(function (h) {
      if (!h.Authorization) return;
      return fetch('/api/account', { headers: h, credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d) return;
        var p = { uid: u.uid, name: d.name || '', photo: d.photo || '', t: Date.now() };
        try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) {}
        applyProfile(p);
      });
    }).catch(function () {});
  }
  try {
    if (window.MSBAuth && MSBAuth.onAuthReady) MSBAuth.onAuthReady(function (u) {
      if (!u) { identityDone(); return; }
      user.signedIn = true; user.uid = u.uid; user.email = u.email || ''; user.name = u.displayName || ''; user.photo = u.photoURL || '';
      try { if (document.getElementById('app').classList.contains('ready')) render(); } catch (e) {}
      // profile name/picture win over the sign-in provider's (e.g. Google's)
      Promise.race([loadProfile(u), new Promise(function (r) { setTimeout(r, 1500); })]).then(identityDone, identityDone);
    }); else identityDone();
  } catch (e) { identityDone(); }

  function greet() {
    state.messages = []; render();
    enqueue(function () {
      // give sign-in a moment to resolve so the very first message already knows who it's talking to
      return Promise.race([identityReady, new Promise(function (r) { setTimeout(r, 2500); })]).then(function () {
        var n = firstName();
        var hi = (n ? 'Hi ' + esc(n) + '! ' : 'Hi! ') + 'I’m the MindShift support assistant. Ask me about your account, books, payments, writing or the affiliate program.';
        var parts = [{ html: hi }, { html: 'I answer from our Help Center. If I can’t help, I’ll connect you with a person.' }];
        var chips = starterChips();
        if (!user.signedIn) {
          parts.push({ html: 'You’re not signed in. <strong>Sign in</strong> so I know who I’m talking to, and so a person can help you faster if you need one.' });
          chips = [{ label: 'Sign in', action: 'signin', primary: true }].concat(chips);
        }
        return say(parts, chips);
      });
    });
  }

  loadKb().then(function (kb) {
    try { Brain.init(kb); } catch (e) { console.error(e); }
    if (load()) { render(); $('app').classList.add('ready'); } else { $('app').classList.add('ready'); greet(); }
    var q = new URLSearchParams(location.search).get('q');           // e.g. /support-chat?q=refund opens with that question
    if (q) enqueue(function () { return handle(q); });
  });
  setTimeout(flushReviews, 1500);
  window.MSBSupport = { Brain: Brain, Handoff: Handoff, Reviews: Reviews };          // so a later version can swap these in
})();
