/* MindShift smart search
   Understands typos ("discpline"), natural sentences ("I need something to help me stop procrastinating"),
   content words ("videos", "books", "people") and related ideas (procrastination -> discipline, habits, focus).
   Pure functions, no DOM: the search screen feeds it the content and renders what it returns. */
(function (root) {
  'use strict';

  /* ── words that carry no topic ── */
  const STOP = new Set(('a an and are as at be been being but by can could did do does doing for from had has have having he her him his how i if in into is it its just me my of off on or our out she so than that the their them then there these they this those to up us was we were what whats when where which who whom why will with would you your yours about over under again some any more most very really also too own same such only both each few other another much many didn doesn don isn aren wasn weren haven hasn hadn couldn wouldn shouldn won ll ve re').split(' '));
  // words that describe the request, not the topic ("I need something to help me...")
  const FILLER = new Set(('need needs needed want wants wanted looking look looks find finding show showing give get getting something anything everything stuff thing things help helps helping please best good great top new latest recommend recommended recommendation suggestion suggestions suggest tips tip way ways learn learning know let lets stop start starting try trying go going make makes making use using like feel feeling feels bit lot kind kinda sort become becoming becomes better being').split(' '));

  /* ── "videos", "books"... : the person is naming a kind of content ── */
  const INTENT_WORDS = {
    video:   'video videos vid vids reel reels clip clips watch watching',
    article: 'article articles blog blogs essay essays writeup writeups',
    book:    'book books ebook ebooks novel novels pdf pdfs',
    person:  'people person author authors writer writers creator creators account accounts profile profiles user users member members',
    post:    'post posts thread threads discussion discussions'
  };
  const INTENT_OF = {};
  Object.keys(INTENT_WORDS).forEach(k => INTENT_WORDS[k].split(' ').forEach(w => { INTENT_OF[w] = k; }));
  const READ_WORDS = new Set(['read', 'reading', 'reads']);           // "something to read": articles or books
  const INTENT_TAB = { video: 'videos', article: 'articles', book: 'books', person: 'accounts', post: 'posts' };

  /* ── related ideas: what people mean when they type these words ── */
  const CONCEPTS = [
    { id: 'procrastination', label: 'procrastination', cats: ['PRODUCTIVITY', 'MINDSET'],
      trig: 'procrastinate procrastinating procrastination delay delaying putoff lazy laziness idle unmotivated',
      expand: 'procrastination discipline habit habits focus productivity time management motivation consistency action goal goals routine' },
    { id: 'discipline', label: 'discipline', cats: ['PRODUCTIVITY', 'MINDSET'],
      trig: 'discipline disciplined consistency consistent willpower selfcontrol commitment',
      expand: 'discipline habit habits consistency focus routine productivity willpower mindset' },
    { id: 'focus', label: 'focus', cats: ['PRODUCTIVITY'],
      trig: 'focus focused concentrate concentration distracted distraction productive productivity organize organized schedule planning goals',
      expand: 'focus productivity habits time management goals routine planning' },
    { id: 'money', label: 'money', cats: ['MONEY', 'CAREER'],
      trig: 'money finance finances financial rich wealth wealthy invest investing investment saving savings budget debt income salary broke cash poor millionaire profit',
      expand: 'money finance wealth invest investing savings budget income financial rich business' },
    { id: 'business', label: 'business', cats: ['CAREER', 'MONEY'],
      trig: 'business entrepreneur entrepreneurship startup hustle brand marketing sales customer freelance freelancing',
      expand: 'business entrepreneur entrepreneurship startup money career leadership' },
    { id: 'career', label: 'career', cats: ['CAREER'],
      trig: 'career job jobs work interview resume cv boss promotion leader leadership manager workplace',
      expand: 'career job work leadership professional growth interview' },
    { id: 'confidence', label: 'confidence', cats: ['MINDSET'],
      trig: 'confidence confident esteem shy insecure insecurity worth selflove',
      expand: 'confidence self esteem mindset growth belief' },
    { id: 'anxiety', label: 'anxiety and stress', cats: ['HEALTH', 'RELATIONSHIPS', 'MINDSET'],
      trig: 'anxiety anxious stress stressed worry worried overthink overthinking panic calm burnout overwhelmed depressed sad lonely loneliness',
      expand: 'anxiety stress overthinking emotional wellbeing mental wellness calm healing' },
    { id: 'relationships', label: 'relationships', cats: ['RELATIONSHIPS'],
      trig: 'love relationship relationships dating marriage partner friend friendship breakup heartbreak couple family communication',
      expand: 'relationships love dating marriage friendship communication emotional' },
    { id: 'health', label: 'health', cats: ['HEALTH'],
      trig: 'health healthy sleep fitness exercise workout diet nutrition wellness energy body weight',
      expand: 'health wellness sleep fitness nutrition lifestyle self care' },
    { id: 'learning', label: 'learning', cats: ['EDUCATION'],
      trig: 'study studying exam exams school student students university college memorize memory',
      expand: 'study learning education exam academic skills' },
    { id: 'purpose', label: 'purpose', cats: ['PURPOSE'],
      trig: 'purpose meaning faith god prayer spiritual spirituality calling direction destiny values philosophy',
      expand: 'purpose meaning faith spiritual philosophy values direction life' },
    { id: 'inspiration', label: 'inspiration', cats: ['REFLECTIVE', 'MINDSET'],
      trig: 'inspire inspired inspiration inspirational motivate motivation motivated motivational quote quotes poem poetry reflect reflection memoir',
      expand: 'inspiration motivation reflection motivational life lessons' },
    { id: 'fiction', label: 'fiction', cats: ['FICTION'],
      trig: 'fiction story stories romance fantasy character plot',
      expand: 'fiction story stories novel romance' },
    { id: 'mindset', label: 'mindset', cats: ['MINDSET'],
      trig: 'mindset growth belief beliefs positive resilience resilient fear courage mental change habit habits',
      expand: 'mindset growth belief resilience personal development habits' }
  ];

  /* ── small language helpers ── */
  function tokenize(s) {
    return String(s || '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').split(' ').filter(w => w.length > 1);
  }
  // Light stemmer: procrastinating / procrastination / procrastinate all become "procrastin".
  const SUFFIXES = ['ations', 'ation', 'ating', 'ators', 'ator', 'ates', 'ated', 'ate', 'ments', 'ment', 'ings', 'ing', 'edly', 'ied', 'ies', 'ed', 'es', 'ers', 'er', 'ly', 's'];
  function stem(w) {
    w = String(w || '').toLowerCase();
    if (w.length <= 3) return w;
    if (/^e-?books?$/.test(w)) return 'book';                // ebook(s) and book(s) are the same thing
    for (let i = 0; i < SUFFIXES.length; i++) {
      const s = SUFFIXES[i];
      if (w.length - s.length >= 4 && w.endsWith(s)) { w = w.slice(0, -s.length); break; }
    }
    if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
    if (w.length > 4 && w.endsWith('y')) w = w.slice(0, -1) + 'i';
    return w;
  }
  // Edit distance that counts a swapped pair of letters as one slip (so "discipilne" is close to "discipline").
  function editDistance(a, b, max) {
    if (a === b) return 0;
    const al = a.length, bl = b.length;
    if (Math.abs(al - bl) > max) return max + 1;
    let prev2 = null, prev = new Array(bl + 1), cur = new Array(bl + 1);
    for (let j = 0; j <= bl; j++) prev[j] = j;
    for (let i = 1; i <= al; i++) {
      cur[0] = i; let rowMin = cur[0];
      for (let j = 1; j <= bl; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prev2 && i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v; if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      prev2 = prev; prev = cur; cur = new Array(bl + 1);
    }
    return prev[bl];
  }
  const maxTypos = len => len <= 3 ? 0 : len <= 8 ? 1 : 2;
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* ── vocabulary: every word the app actually contains, so we can say "did you mean" ── */
  function Vocab() { this.freq = new Map(); this.stems = new Set(); this.words = []; }
  Vocab.prototype.add = function (text, weight) {
    const toks = tokenize(text);
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (w.length < 3 || STOP.has(w)) continue;
      if (!this.freq.has(w)) this.words.push(w);
      this.freq.set(w, (this.freq.get(w) || 0) + (weight || 1));
      this.stems.add(stem(w));
    }
  };
  Vocab.prototype.knows = function (w) { return this.freq.has(w) || this.stems.has(stem(w)); };
  Vocab.prototype.hasPrefix = function (p) {
    if (p.length < 3) return false;
    for (let i = 0; i < this.words.length; i++) if (this.words[i].startsWith(p)) return true;
    return false;
  };
  Vocab.prototype.closest = function (w) {
    const max = maxTypos(w.length); let best = null, bd = max + 1, bf = -1;
    for (let i = 0; i < this.words.length; i++) {
      const c = this.words[i];
      if (Math.abs(c.length - w.length) > max) continue;
      let d = editDistance(w, c, max);
      if (d > max) continue;
      if (c.charAt(0) !== w.charAt(0)) d += 0.5;       // a wrong first letter is a less likely typo
      const f = this.freq.get(c);
      if (d < bd || (d === bd && f > bf)) { best = c; bd = d; bf = f; }
    }
    return best;
  };

  const CONCEPT_STEMS = (function () {
    const m = {};
    CONCEPTS.forEach(c => c.trig.split(' ').forEach(w => { m[stem(w)] = m[stem(w)] || []; m[stem(w)].push(c); }));
    return m;
  })();
  const CONCEPT_EXPAND = CONCEPTS.map(c => ({ c, expand: c.expand.split(' ').map(stem) }));

  function buildVocab(parts) {
    const v = new Vocab(); parts = parts || {};
    CONCEPTS.forEach(c => { v.add(c.trig, 2); v.add(c.expand, 2); });
    (parts.categories || []).forEach(c => { v.add(c.label, 3); (c.sub || []).forEach(s => v.add(s, 3)); });
    (parts.articles || []).forEach(a => { v.add(a.title, 3); v.add(a.brief, 1); v.add(a.author, 2); });
    (parts.posts || []).forEach(p => { v.add(p.text, 1); v.add(p.author, 2); });
    (parts.books || []).forEach(b => { v.add(b.title, 3); v.add(b.author, 2); v.add(b.genre, 2); });
    (parts.people || []).forEach(u => { v.add(u.name || u.displayName, 3); v.add(u.jobTitle, 1); });
    return v;
  }

  const FUZZY_WORDS = Object.keys(INTENT_OF).concat(Array.from(FILLER)).filter(w => w.length >= 5);
  function fuzzyRequestWord(w) {            // "bookz" -> books, "somethng" -> something
    if (w.length < 5) return null;
    for (let i = 0; i < FUZZY_WORDS.length; i++) {
      const c = FUZZY_WORDS[i];
      if (Math.abs(c.length - w.length) <= 1 && editDistance(w, c, 1) <= 1) return c;
    }
    return null;
  }

  /* ── turn what was typed into what was meant ── */
  function analyze(raw, vocab) {
    const norm = String(raw || '').toLowerCase().trim();
    const toks = tokenize(norm), intents = new Set(), core = [];
    toks.forEach((w, i) => {
      if (INTENT_OF[w]) { intents.add(INTENT_OF[w]); return; }
      if (READ_WORDS.has(w)) { intents.add('article'); intents.add('book'); return; }
      if (STOP.has(w) || FILLER.has(w)) return;
      if (vocab && !vocab.knows(w)) {            // a misspelt "books"/"something": understand it as that word
        const f = fuzzyRequestWord(w);
        if (f) { if (INTENT_OF[f]) intents.add(INTENT_OF[f]); return; }
      }
      core.push({ w: w, stem: stem(w), last: i === toks.length - 1 });
    });
    let corrected = false;
    if (vocab) core.forEach(t => {
      if (t.w.length < 4 || /^\d+$/.test(t.w)) return;
      if (vocab.knows(t.w) || CONCEPT_STEMS[t.stem] || (t.last && vocab.hasPrefix(t.w))) return;
      const c = vocab.closest(t.w);
      if (c) { t.fixed = c; t.fstem = stem(c); corrected = true; }
    });
    const didYouMean = corrected
      ? toks.map(w => { const t = core.find(x => x.w === w && x.fixed); return t ? t.fixed : w; }).join(' ')
      : null;

    const conceptSet = new Map();
    core.forEach(t => { (CONCEPT_STEMS[t.fstem || t.stem] || CONCEPT_STEMS[t.stem] || []).forEach(c => conceptSet.set(c.id, c)); });
    const concepts = Array.from(conceptSet.values());
    const expand = new Set(), cats = new Set();
    concepts.forEach(c => {
      c.cats.forEach(x => cats.add(x));
      const ce = CONCEPT_EXPAND.find(e => e.c === c); ce.expand.forEach(s => expand.add(s));
    });
    core.forEach(t => { expand.delete(t.stem); if (t.fstem) expand.delete(t.fstem); });

    const hl = [];
    core.forEach(t => [t.w, t.fixed].forEach(w => {
      if (!w || w.length < 3) return;
      hl.push(w.length >= 7 ? w.slice(0, -3) : w.length >= 5 ? w.slice(0, -1) : w);
    }));
    return {
      raw: norm, toks: toks, core: core, intents: intents, concepts: concepts, expand: expand, cats: cats,
      corrected: corrected, didYouMean: didYouMean, hlTerms: hl,
      browse: core.length === 0 && intents.size > 0,
      tab: intents.size ? INTENT_TAB[Array.from(intents)[0]] : null
    };
  }

  /* ── score one thing (article, post, book, person) against a query ──
     item shape: { title, brief, text, author, extra, cat, cats }  (any can be missing) */
  const _prep = new WeakMap();
  function fieldOf(text, weight) {
    const words = tokenize(text), st = new Set();
    words.forEach(w => st.add(stem(w)));
    return { w: weight, words: words, stems: st, text: String(text || '').toLowerCase() };
  }
  function prep(it) {
    let p = _prep.get(it);
    if (!p) {
      p = [fieldOf(it.title, 3), fieldOf(it.extra, 1.2), fieldOf(it.author, 1.5), fieldOf(it.brief, 1), fieldOf(it.text, 1)].filter(f => f.words.length);
      _prep.set(it, p);
    }
    return p;
  }
  function scoreItem(it, qa) {
    const F = prep(it); let total = 0, matched = 0;
    qa.core.forEach(t => {
      const cands = [{ w: t.w, s: t.stem, m: 1 }];
      if (t.fixed) cands.push({ w: t.fixed, s: t.fstem, m: 0.95 });
      let best = 0;
      F.forEach(f => cands.forEach(c => {
        let m = 0;
        if (f.stems.has(c.s)) m = 1;
        else if (c.w.length >= 3 && f.words.some(x => x.startsWith(c.w))) m = 0.8;
        else if (c.w.length >= 5 && f.words.some(x => Math.abs(x.length - c.w.length) <= 1 && editDistance(c.w, x, 1) <= 1)) m = 0.55;
        if (m) best = Math.max(best, f.w * m * c.m);
      }));
      if (best > 0) { matched++; total += best; }
    });
    // words flagged opt (added helper synonyms) can raise a match but are never required for one
    const required = qa.core.filter(t => !t.opt).length || qa.core.length;
    const need = qa.core.length ? Math.max(1, Math.ceil(required * 0.5)) : 0;
    let direct = 0;
    if (qa.core.length && matched >= need) direct = total * (0.6 + 0.4 * Math.min(1, matched / required));
    // whole phrase found as typed
    if (direct && qa.raw.length >= 4) {
      if (F.some(f => f.w === 3 && f.text.includes(qa.raw))) direct += 3;
      else if (F.some(f => f.text.includes(qa.raw))) direct += 1.5;
    }
    // related ideas: neighbours of what was typed (procrastination -> discipline, habits, focus)
    let related = 0;
    if (qa.expand.size) F.forEach(f => qa.expand.forEach(s => { if (f.stems.has(s)) related = Math.max(related, f.w * 0.4); }));
    const itemCats = it.cats || (it.cat ? [it.cat] : []);
    if (qa.cats.size && itemCats.some(c => qa.cats.has(c))) related += 0.7;
    return { score: direct + related, direct: direct > 0 };
  }
  // Rank a list. toItem maps your record to the item shape. Returns records, best first.
  function rank(list, toItem, qa, tieBreak) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const r = scoreItem(toItem(list[i]), qa);
      if (r.score >= 0.6) out.push({ rec: list[i], score: r.score, direct: r.direct });
    }
    out.sort((a, b) => (b.score - a.score) || (tieBreak ? tieBreak(b.rec) - tieBreak(a.rec) : 0));
    return out;
  }
  // Categories that fit what was typed, best first (for the "Related topics" chips).
  function relatedCategories(qa, categories) {
    const out = [];
    (categories || []).forEach(c => {
      let s = qa.cats.has(c.code) ? 2 : 0;
      const bag = [c.label].concat(c.sub || []).map(x => ({ words: tokenize(x), stems: new Set(tokenize(x).map(stem)) }));
      qa.core.forEach(t => bag.forEach(b => {
        const ws = [t.w, t.fixed].filter(Boolean);
        if (ws.some(w => b.stems.has(stem(w)) || b.words.some(x => x.startsWith(w) && w.length >= 3))) s += 1;
      }));
      if (s > 0) out.push({ code: c.code, score: s });
    });
    return out.sort((a, b) => b.score - a.score).slice(0, 6);
  }
  // One regex that marks every matched word (and skips HTML entities like &amp;).
  function highlightRegex(qa) {
    const terms = Array.from(new Set(qa.hlTerms)).filter(Boolean);
    if (!terms.length) return null;
    return new RegExp('&[#\\w]+;|\\b(?:' + terms.map(escRe).join('|') + ')[\\w\\u00c0-\\u024f]*', 'gi');
  }

  root.MSBSearch = {
    analyze: analyze, buildVocab: buildVocab, scoreItem: scoreItem, rank: rank,
    relatedCategories: relatedCategories, highlightRegex: highlightRegex,
    tokenize: tokenize, stem: stem, editDistance: editDistance, CONCEPTS: CONCEPTS, INTENT_OF: INTENT_OF, READ_WORDS: READ_WORDS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MSBSearch;
})(typeof window !== 'undefined' ? window : globalThis);
