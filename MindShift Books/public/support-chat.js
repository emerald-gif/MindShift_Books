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

  // Used only if the Help Center cannot be loaded (offline, blocked)
  var FALLBACK_KB = [
    { id: 'faq-contact', q: 'How do I contact support?', cat: 'General', a: 'Email <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>. We typically reply within a day.' },
    { id: 'faq-refund', q: 'Can I get a refund?', cat: 'General', a: 'Since each purchase unlocks an instant digital download, refund requests are reviewed case by case. Email <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a> with your order details. Refund requests are answered within 2 business days.' },
    { id: 'faq-no-email', q: 'I paid but never got the email. What do I do?', cat: 'My Library', a: 'First, check your spam or promotions folder. Still not there? Sign in and open <a href="/settings#orders">Order History in Settings</a> to download your book, or talk to an agent and we will sort it out.' }
  ];

  function loadKb() {
    try {
      var c = JSON.parse(sessionStorage.getItem(KB_KEY) || 'null');
      if (c && Array.isArray(c.items) && c.items.length && Date.now() - c.at < 3600 * 1000) return Promise.resolve(c.items);
    } catch (e) {}
    function parse(text) {
      var doc = new DOMParser().parseFromString(text, 'text/html'), items = [];
      doc.querySelectorAll('[data-cat]').forEach(function (cat) {
        var h = cat.querySelector('h2'), catName = h ? h.textContent.trim() : '';
        cat.querySelectorAll('[data-faq]').forEach(function (it) {
          var q = it.querySelector('.faq-question'), a = it.querySelector('.faq-answer-inner');
          if (q && a) items.push({ id: it.id, q: q.textContent.replace(/\s+/g, ' ').trim(), a: cleanHtml(a.innerHTML), cat: catName });
        });
      });
      return items;
    }
    return fetch('/support', { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw 0; return r.text(); })
      .catch(function () { return fetch('/support.html').then(function (r) { if (!r.ok) throw 0; return r.text(); }); })
      .then(function (t) {
        var items = parse(t); if (!items.length) throw 0;
        try { sessionStorage.setItem(KB_KEY, JSON.stringify({ at: Date.now(), items: items })); } catch (e) {}
        return items;
      }).catch(function () { return FALLBACK_KB; });
  }

  /* ───────────────────────── plug point 1: the brain ───────────────────────── */
  // Everyday words people use, mapped to the words the Help Center uses
  var SYN = {
    paid: 'payment pay', pay: 'payment', payed: 'payment', charged: 'payment', charge: 'payment', debited: 'payment', debit: 'payment',
    bought: 'buy purchase order', purchase: 'buy order', purchased: 'buy order', receipt: '=order past find', faded: 'miss week badge', inactive: 'miss week badge', lost: 'removed back badge', cancel: 'refund', money: 'refund payment', refunded: 'refund',
    reset: 'password forgot', passcode: 'password', login: 'log sign', signin: 'log sign', signup: 'sign up', register: 'sign up', registration: 'sign up',
    download: 'download pdf', downloads: 'download pdf', pdf: 'pdf download', epub: 'format', ebook: 'book', ebooks: 'book', file: 'format pdf',
    earn: 'earn commission', earnings: 'earn commission paid', withdraw: 'paid payout', payout: 'paid', payouts: 'paid', referral: 'affiliate link',
    delete: 'delete data account', deactivate: 'delete account', remove: 'delete', hacked: 'safe', scam: 'safe', secure: 'safe', safe: 'safe', trust: 'safe',
    verified: 'badge', verification: 'badge', bluetick: 'badge', unblock: 'block', mute: 'block', dm: 'message', inbox: 'message',
    night: 'dark mode', dark: 'dark mode', naira: 'currency price dollar', usd: 'currency dollar', dollars: 'currency dollar', dollar: 'currency',
    laptop: 'computer desktop', pc: 'computer desktop', desktop: 'computer', followers: 'audience grow', views: 'insights', likes: 'insights',
    email: 'email', notif: 'notifications', notification: 'notifications', alerts: 'notifications', ad: 'ads', ads: 'ads'
  };
  var KEEP = { become: 1, start: 1, join: 1, stop: 1, learn: 1, change: 1, switch: 1, turn: 1, use: 1 };   // everyday words that do matter for support questions
  // The most common problems: matched by meaning first, so they never get lost in word matching
  var RULES = [
    { id: 'faq-no-email', re: /((paid|payment|bought|purchas\w*|ordered).{0,40}(never|didn'?t|did not|not|haven'?t|no|without).{0,25}(get|got|receiv\w*|email|book|pdf|download|link|access))|((never|didn'?t|did not|haven'?t|not|can'?t|cannot).{0,15}(get|got|receiv\w*|find|see).{0,25}(my )?(book|pdf|email|download|link))|((where|how).{0,14}(is|are|do i (get|find)|can i (get|find)).{0,10}my (book|pdf|download|purchase))/i },
    { id: 'faq-refund', re: /\b(money back|cancel (my )?(order|purchase)|return (the|my) (book|order))\b/i }
  ];
  var GREET = /^(hi|hii+|hello|hey+|hiya|yo|hola|good (morning|afternoon|evening)|howdy|sup|what'?s up)\b[\s!.,?]*$/i;
  var THANKS = /\b(thanks|thank you|thank u|thx|appreciate|cheers)\b/i;
  var BYE = /^(bye|goodbye|see you|that'?s all|that is all|nothing else|no thanks|i'?m good|all good|ok(ay)? thanks?)[\s!.]*$/i;
  var AGENT = /\b(agent|human|representative|operator|real person|live person|live chat)\b|\b(talk|speak|chat|connect|transfer|escalate|get|need|want|request|contact|reach)\b.{0,24}\b(person|someone|somebody|staff|team|support team|customer (care|service))\b/i;
  var URGENT = /\b(scam|scammed|fraud|stolen|hacked|charged (me )?twice|double[- ]?charged?|lost (my )?money|money (gone|taken|deducted)|deducted|unauthori[sz]ed)\b/i;

  var Brain = {
    kb: [], vocab: null, ready: false,
    init: function (kb) {
      this.kb = kb;
      this.vocab = Search.buildVocab({ articles: kb.map(function (k) { return { title: k.q, brief: textOf(k.a), author: k.cat }; }) });
      this.items = kb.map(function (k) { return { title: k.q, extra: k.cat, text: textOf(k.a), _kb: k }; });
      this.ready = true;
    },
    expand: function (text) {          // add Help Center words for everyday words (and near-misspellings of them)
      var extra = [], keys = Object.keys(SYN), readReceipts = /read receipt/i.test(text);
      Search.tokenize(text).forEach(function (w) {
        if (SYN[w]) {
          if (SYN[w].charAt(0) === '=') { if (!readReceipts) { text = text.replace(new RegExp('\\b' + w + 's?\\b', 'ig'), ' '); extra.push(SYN[w].slice(1)); } return; }
          extra.push(SYN[w]); return;
        }
        if (w.length >= 5) for (var i = 0; i < keys.length; i++) if (keys[i].length >= 5 && Search.editDistance(w, keys[i], 1) <= 1) { extra.push(SYN[keys[i]]); break; }
      });
      return text + ' ' + extra.join(' ');
    },
    rank: function (text) {
      var qa = Search.analyze(this.expand(text), this.vocab);
      // "book", "videos"... are topic words here, not content filters
      qa.toks.forEach(function (w) { if ((Search.INTENT_OF[w] || Search.READ_WORDS.has(w) || KEEP[w]) && !qa.core.some(function (t) { return t.w === w; })) qa.core.push({ w: w, stem: Search.stem(w) }); });
      qa.expand = new Set(); qa.cats = new Set();       // exact meaning only: no loose "related" matches for support answers
      return Search.rank(this.items, function (i) { return i; }, qa).filter(function (r) { return r.direct; });
    },
    // returns the reply object described at the top of this file
    reply: function (text, ctx) {
      var t = text.trim(), lower = t.toLowerCase();
      if (GREET.test(t)) return { parts: [{ html: 'Hi' + (ctx.name ? ' ' + esc(ctx.name.split(' ')[0]) : '') + '! What can I help you with today?' }], chips: starterChips(), confidence: 'high' };
      if (BYE.test(t)) return { parts: [{ html: 'Happy to help! Come back any time. 👋' }], chips: [], confidence: 'high' };
      if (AGENT.test(lower)) return { parts: [], chips: [], confidence: 'high', handoff: true };
      if (THANKS.test(lower) && t.split(/\s+/).length <= 6) return { parts: [{ html: 'You’re welcome! Is there anything else I can help with?' }], chips: [], confidence: 'high' };
      if (URGENT.test(lower)) {
        return { parts: [{ html: 'I’m sorry, that sounds stressful. Payment and account problems need a person to look at your details, so I’d like to pass this to a MindShift agent.' }],
          chips: [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'Not now', action: 'dismiss' }], confidence: 'high', offerAgent: true };
      }
      for (var ri = 0; ri < RULES.length; ri++) {
        if (RULES[ri].re.test(t)) {
          var hit = this.kb.filter(function (x) { return x.id === RULES[ri].id; })[0];
          if (hit) return { parts: [{ html: hit.a }], chips: feedbackChips(true), confidence: 'high', faq: hit.id, offerAgent: true };
        }
      }
      var r = this.rank(t), top = r[0], second = r[1];
      var ratio = top && second ? top.score / second.score : Infinity;
      if (top && ((top.score >= 2.8 && ratio >= 1.25) || (top.score >= 1.8 && ratio >= 1.5))) {
        var k = top.rec._kb, sure = top.score >= 2.8 && ratio >= 1.25;
        var lead = sure ? '' : '<em>I think you’re asking: ' + esc(k.q) + '</em><br>';
        var sensitive = /refund|no-email|contact|delete|aff-get-paid|aff-update-bank|badge-winback/.test(k.id);
        return { parts: [{ html: lead + k.a }], chips: feedbackChips(sensitive), confidence: sure ? 'high' : 'medium', faq: k.id, offerAgent: sensitive };
      }
      if (r.length) {
        return { parts: [{ html: 'I’m not completely sure what you mean. Did you mean one of these?' }],
          chips: r.slice(0, 3).map(function (x) { return { label: x.rec._kb.q, send: x.rec._kb.q }; }).concat([{ label: 'Talk to an agent', action: 'agent' }]), confidence: 'low' };
      }
      return { parts: [{ html: 'I couldn’t find an answer to that in our Help Center. You can rephrase it, pick a popular question, or ask for a MindShift agent.' }],
        chips: starterChips().slice(0, 4).concat([{ label: 'Talk to an agent', action: 'agent', primary: true }]), confidence: 'none', offerAgent: true };
    }
  };
  function starterChips() {
    return [
      { label: 'Where is my book?', send: 'I paid but never got my book' }, { label: 'Refunds', send: 'Can I get a refund?' },
      { label: 'Become an affiliate', send: 'How do I become an affiliate?' }, { label: 'Payment methods', send: 'What payment methods can I use?' },
      { label: 'Forgot password', send: 'I forgot my password' }, { label: 'Write an article', send: 'How do I write an article?' },
      { label: 'Creator badge', send: 'What is the Creator badge?' }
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
  var state = { messages: [], mode: 'bot', email: '', issue: '', misses: 0, at: Date.now() };
  var user = { email: '', name: '' };
  var busy = false, queue = Promise.resolve(), lastShownId = 0, idSeq = 1;

  function save() { try { state.at = Date.now(); localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} }
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (s && s.messages && s.messages.length && Date.now() - s.at < DAY) { state = s; idSeq = state.messages.reduce(function (m, x) { return Math.max(m, x.id); }, 0) + 1; lastShownId = idSeq; return true; }
    } catch (e) {}
    return false;
  }
  function push(role, html, chips) {
    var m = { id: idSeq++, role: role, html: html, chips: chips || null, ts: Date.now() };
    state.messages.push(m); save(); render(); return m;
  }

  /* ───────────────────────── drawing ───────────────────────── */
  var log = $('log');
  function render() {
    var last = state.messages[state.messages.length - 1], html = '', prevRole = null;
    state.messages.forEach(function (m, i) {
      if (m.role === 'sys') { html += '<div class="sys">' + m.html + '</div>'; prevRole = 'sys'; return; }
      var first = prevRole !== m.role, isNew = m.id >= lastShownId;
      html += '<div class="row ' + m.role + (first ? ' first' : '') + (isNew ? ' in' : '') + '">' +
        (m.role === 'bot' ? '<img class="av' + (first ? '' : ' ghost') + '" src="/MINDSHIFT.jpg" alt="">' : '') +
        '<div class="bub">' + (m.role === 'user' ? esc(m.html).replace(/\n/g, '<br>') : m.html) + '</div></div>';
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
    clearChips(); push('user', t);
    if (state.mode === 'ask_email') return takeEmail(t);
    if (state.mode === 'ask_issue') return takeIssue(t);
    return botTurn(t);
  }
  function botTurn(t) {
    var r = Brain.reply(t, { name: user.name });
    if (r.handoff) return startHandoff();
    if (r.confidence === 'none' || r.confidence === 'low') state.misses++; else state.misses = 0;
    if (state.misses >= 2 && r.confidence !== 'high') {
      state.misses = 0;
      return say(r.parts, null).then(function () {
        return say([{ html: 'I’m not getting this right. Would you like a MindShift agent to take over?' }], [{ label: 'Yes, talk to an agent', action: 'agent', primary: true }, { label: 'No, I’ll rephrase', action: 'dismiss' }]);
      });
    }
    if (state.mode === 'requested' && r.confidence !== 'none') r.chips = (r.chips || []).filter(function (c) { return c.action !== 'agent'; });
    return say(r.parts, r.chips);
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
    var transcript = state.messages.filter(function (m) { return m.role !== 'sys'; }).map(function (m) { return { who: m.role, text: textOf(m.role === 'user' ? esc(m.html) : m.html) }; });
    var res = Handoff.request({ email: state.email, name: user.name, issue: state.issue, transcript: transcript });
    state.mode = 'requested'; save();
    push('sys', 'Agent requested');
    return say([{ html: res.ok ? 'Done. I’ve opened your email app with everything filled in. <strong>Just press Send</strong> and a MindShift agent will reply to ' + esc(state.email) + '.' : 'Something went wrong. Please email ' + SUPPORT_EMAIL + ' directly.' },
      { html: 'If nothing opened, tap <strong>Copy message</strong> and email it to <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>. I can still answer quick questions here.' }],
      [{ label: 'Open email again', action: 'openmail', primary: true }, { label: 'Copy message', action: 'copy' }]);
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
      case 'agent': push('user', 'I’d like to talk to an agent'); return startHandoff();
      case 'useemail': push('user', user.email); state.email = user.email; return askIssue();
      case 'useissue': push('user', c.data); state.issue = c.data; return confirmHandoff();
      case 'confirmsend': push('user', 'Send it'); return sendHandoff();
      case 'edithandoff': state.mode = 'ask_email'; save(); return say([{ html: 'No problem. What email address should they reply to?' }], user.email ? [{ label: 'Use ' + user.email, action: 'useemail' }] : null);
      case 'newrequest': state.mode = 'bot'; save(); return startHandoff();
      case 'openmail': if (Handoff.last) { var a = document.createElement('a'); a.href = Handoff.last.href; document.body.appendChild(a); a.click(); a.remove(); } return Promise.resolve();
      case 'copy': return copyText(Handoff.last ? 'To: ' + SUPPORT_EMAIL + '\nSubject: ' + Handoff.last.subject + '\n\n' + Handoff.last.body : '').then(function () { push('sys', 'Message copied'); });
      case 'helpful': try { var f = JSON.parse(localStorage.getItem('msb_support_feedback') || '[]'); f.push({ at: Date.now(), ok: 1 }); localStorage.setItem('msb_support_feedback', JSON.stringify(f.slice(-100))); } catch (e) {}
        push('user', 'That helped'); return say([{ html: 'Glad I could help! Anything else?' }], null);
      case 'nothelpful': push('user', 'Not quite'); return say([{ html: 'Sorry about that. You can rephrase your question, or I can pass you to a MindShift agent.' }], [{ label: 'Talk to an agent', action: 'agent', primary: true }, { label: 'I’ll rephrase', action: 'dismiss' }]);
      case 'dismiss': return say([{ html: 'Okay. Go ahead and type your question.' }], null);
    }
    return Promise.resolve();
  }
  function enqueue(fn) { queue = queue.then(fn).catch(function (e) { console.error(e); busy = false; render(); }); return queue; }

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
  $('newBtn').addEventListener('click', function () { sheet(true); });
  $('sheetBack').addEventListener('click', function () { sheet(false); });
  $('sheetNo').addEventListener('click', function () { sheet(false); });
  $('sheetYes').addEventListener('click', function () { sheet(false); try { localStorage.removeItem(STORE_KEY); } catch (e) {} state = { messages: [], mode: 'bot', email: '', issue: '', misses: 0, at: Date.now() }; idSeq = 1; lastShownId = 0; greet(); });

  // keep the composer above the phone keyboard
  function fit() {
    var h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--h', h + 'px'); window.scrollTo(0, 0); scrollDown();
  }
  if (window.visualViewport) { visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }
  window.addEventListener('resize', fit); fit();

  // signed-in visitors: know their email and name
  try {
    if (window.MSBAuth && MSBAuth.onAuthReady) MSBAuth.onAuthReady(function (u) { if (u) { user.email = u.email || ''; user.name = u.displayName || ''; } });
  } catch (e) {}

  function greet() {
    state.messages = []; render();
    enqueue(function () {
      return say([{ html: 'Hi! I’m the MindShift support assistant. Ask me about your account, books, payments, writing or the affiliate program.' },
        { html: 'I answer from our Help Center. If I can’t help, I’ll connect you with a person.' }], starterChips());
    });
  }

  loadKb().then(function (kb) {
    Brain.init(kb);
    if (load()) { render(); $('app').classList.add('ready'); } else { $('app').classList.add('ready'); greet(); }
    var q = new URLSearchParams(location.search).get('q');           // e.g. /support-chat?q=refund opens with that question
    if (q) enqueue(function () { return handle(q); });
  });
  window.MSBSupport = { Brain: Brain, Handoff: Handoff };          // so a later version can swap these in
})();
