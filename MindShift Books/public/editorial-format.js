/* Auto format: restructures an article without rewriting any words. */
(function(){
  const BLOCK = /^(P|DIV|H1|H2|H3|H4|UL|OL|BLOCKQUOTE|HR|IMG|PRE|TABLE|FIGURE|SECTION|ARTICLE)$/;
  const KEEP = /\b(msb-book-embed|pull-quote|key-box|callout)\b/;
  const el = (tag, cls, html) => { const n = document.createElement(tag); if(cls) n.className = cls; if(html != null) n.innerHTML = html; return n; };
  const txt = n => (n.textContent || '').replace(/\s+/g,' ').trim();
  const words = s => s.split(/\s+/).filter(Boolean).length;

  /* ── options ── */
  const LOOKS = ['circle','box','card','num'];
  const BASE = { emphasis:'balanced', checklist:'auto', look:'circle', divider:'auto', textSize:'normal', headSize:'normal', spacing:'normal', dropcap:false, quotes:true, keyBoxes:true, split:true };
  const PRESETS = {
    default: Object.assign({}, BASE),
    mix:     Object.assign({}, BASE, { look:'vary', divider:'mix', shuffle:true })
  };
  window.msbFormatPresets = PRESETS;
  let O = PRESETS.default;

  // Picks a checklist look. 'vary' cycles from a random start so neighbours never match and no two runs feel the same.
  function picker(o){
    const start = Math.floor(Math.random() * LOOKS.length); let i = 0;
    return () => LOOKS.includes(o.look) ? o.look : (o.look === 'vary' ? LOOKS[(start + i++) % LOOKS.length] : 'circle');
  }

  /* ── checklists: the system decides when a list is really a checklist ── */
  const VERBS = /^(?:be|do|don'?t|never|always|stop|start|keep|make|take|set|write|read|avoid|build|create|focus|use|try|learn|find|ask|say|get|give|plan|track|review|practice|limit|remove|cut|add|choose|decide|list|define|identify|schedule|spend|save|invest|pay|wake|sleep|drink|eat|walk|exercise|journal|meditate|call|send|follow|stay|put|check|ensure|remember|prioritize|delete|turn|open|join|sign|apply|prepare|celebrate|reflect|notice|commit|replace|reduce|increase|surround|speak|listen|trust|forgive|pray|study|work|move|share|invite|thank|reach|let|go|bring|look|watch|test|upgrade|automate|batch|block|name|pick|ship|launch|post|publish|offer|sell)\b/i;
  const STRICT = /(check-?\s?list|action (steps?|items?|plan)|to-?do list|next steps|your plan)/i;
  const CUE = /(steps?\b|how to|make sure|before you|things to|ways to|daily|weekly|routine|habits|do this|try this|start (with|here)|quick wins|what to do|rules|principles|tips|ask yourself|ready to)/i;
  function prevLabel(list){
    const p = list.previousElementSibling;
    if(p) return p.tagName === 'HR' ? null : p;
    const box = list.parentElement;
    return box && box.classList.contains('key-box') ? box.querySelector('.key-box-title') : null;
  }
  function styleCheck(li){
    if(li.children.length) return;
    const m = txt(li).match(/^(.{8,90}?[.:])\s+(.+)$/);
    if(!m) return;
    const s = el('strong'); s.textContent = m[1];
    li.replaceChildren(s, ' ');
    if(words(m[2]) <= 30){ const e = el('em'); e.textContent = m[2]; li.append(e); } else li.append(m[2]);
  }
  function wantsChecks(list){
    const items = [...list.children].filter(c => c.tagName === 'LI');
    if(items.length < 3 || items.length > 12 || list.querySelector('ul,ol')) return false;
    if(items.some(li => words(txt(li)) > 28)) return false;
    const pv = prevLabel(list), cue = pv ? txt(pv).slice(-160) : '';
    if(list.tagName === 'OL' && !STRICT.test(cue)) return false;
    if(STRICT.test(cue)) return true;
    const imp = items.filter(li => VERBS.test(txt(li))).length / items.length;
    if(CUE.test(cue) && imp >= .34) return true;
    const box = list.parentElement, title = box && box.classList.contains('key-box') ? txt(box.querySelector('.key-box-title') || '') : '';
    if(title && /action|steps?|remember|do\b/i.test(title) && imp >= .5) return true;
    return imp >= .75 && items.length >= 4;
  }
  function toChecks(list, pick){
    let ul = list;
    if(list.tagName === 'OL'){ ul = el('ul'); while(list.firstChild) ul.append(list.firstChild); list.replaceWith(ul); }
    ul.className = 'checks ck-' + pick();
    [...ul.children].forEach(styleCheck);
    return ul;
  }
  // Turn every list that reads like a checklist into one. Returns how many it made.
  window.msbAutoChecks = function(root, opts){
    const o = Object.assign({}, PRESETS.default, opts || {}), pick = picker(o); let n = 0;
    root.querySelectorAll('ul:not(.checks), ol').forEach(l => { if(wantsChecks(l)){ toChecks(l, pick); n++; } });
    return n;
  };

  /* ── bold & italics: wraps existing words, never rewrites them ── */
  const SKIP = 'strong,b,em,i,a,code,pre,h1,h2,h3,h4,.mention,.msb-book-embed,.key-box-title,figure,table,ul.checks';
  function tnodes(root){
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), a = []; let n;
    while((n = w.nextNode())) if(n.data.trim() && !n.parentElement.closest(SKIP)) a.push(n);
    return a;
  }
  // g = capture group to wrap (0 = whole match; 2 = the sentence after a leading boundary group)
  function wrapRe(root, re, tag, cap, g){
    let used = 0;
    for(const n of tnodes(root)){
      if(used >= cap) break;
      const s = n.data, frag = document.createDocumentFragment(); let last = 0, m, hit = false;
      re.lastIndex = 0;
      while(used < cap && (m = re.exec(s))){
        const t = g ? m[g] : m[0], a = m.index + (g === 2 ? m[1].length : 0);
        if(!t){ re.lastIndex++; continue; }
        frag.append(s.slice(last, a)); const x = el(tag); x.textContent = t; frag.append(x);
        last = a + t.length; used++; hit = true;
      }
      if(hit){ frag.append(s.slice(last)); n.replaceWith(frag); }
    }
    return used;
  }
  const RE_SIGNAL = /(^|[.!?][\"”’)]*\s+)((?:the (?:truth|key|lesson|secret|reality|real problem|bottom line|point) is|here'?s the (?:thing|truth|catch)|remember[,:]?)\s[^.!?\n]{6,150}[.!?])/gi;
  const RE_QUESTION = /(^|[.!?][\"”’)]*\s+)([A-Z“\"][^.!?\n]{8,90}\?)/g;
  const RE_FIGURE = /(?:[$€£₦]\s?\d[\d,.]*(?:\s?(?:k|m|bn|million|billion|thousand)\b)?|\b\d[\d,.]*\s?%)/g;
  const RE_QUOTED = /[“\"][^”\"\n]{3,45}[”\"]/g;
  const RE_LEAD = /^\s*([^.!?\n]{20,170}[.!?])(?=\s+\S)/;
  function emphasize(out, o){
    if(o.emphasis === 'light' || o.emphasis === 'off') return;
    const rich = o.emphasis === 'rich', capFig = rich ? 16 : 8; let figs = 0;
    [...out.children].filter(n => n.tagName === 'P').forEach(p => {
      const prev = p.previousElementSibling;
      if(rich && prev && prev.tagName === 'H2' && !p.children.length && p.firstChild && p.firstChild.nodeType === 3){
        const m = p.firstChild.data.match(RE_LEAD);
        if(m && words(m[1]) <= 24){ const s = el('strong'); s.textContent = m[1]; p.firstChild.data = p.firstChild.data.slice(m[0].length); p.prepend(s); }
      }
      wrapRe(p, RE_SIGNAL, 'strong', 1, 2);
      wrapRe(p, RE_QUESTION, 'em', 1, 2);
      figs += wrapRe(p, RE_FIGURE, 'strong', Math.min(1, capFig - figs), 0);
      if(rich) wrapRe(p, RE_QUOTED, 'em', 2, 0);
    });
  }

  // Remove the first `count` characters of visible text, keeping inline tags.
  function trimStart(node, count){
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let t; while(count > 0 && (t = w.nextNode())){ const k = Math.min(count, t.data.length); t.data = t.data.slice(k); count -= k; }
  }
  const strip = (p, re) => { const m = p.textContent.match(re); if(m) trimStart(p, m[0].length); return p; };

  // Flatten pasted markup into a list of clean blocks.
  function collect(root, out){
    let line = el('p');
    const flush = () => { if(txt(line) || line.querySelector('img')) out.push(line); line = el('p'); };
    [...root.childNodes].forEach(n => {
      if(n.nodeType === 3){ n.data.split(/\n+/).forEach((s,i) => { if(i) flush(); line.append(s); }); return; }
      if(n.nodeType !== 1) return;
      if(n.tagName === 'BR') return flush();
      if(KEEP.test(n.className) || /^(UL|OL|HR|IMG|PRE|TABLE|FIGURE)$/.test(n.tagName)){ flush(); out.push(n); return; }
      if(/^H[1-4]$/.test(n.tagName)){ flush(); out.push(el(/^H[12]$/.test(n.tagName) ? 'h2' : 'h3', '', n.innerHTML)); return; }
      if(n.tagName === 'BLOCKQUOTE'){ flush(); out.push(O.quotes ? el('div','pull-quote', n.innerHTML) : el('blockquote','', n.innerHTML)); return; }
      if(BLOCK.test(n.tagName) || [...n.children].some(c => BLOCK.test(c.tagName) || c.tagName === 'BR')){ flush(); collect(n, out); return; }
      line.append(n.cloneNode(true));
    });
    flush();
    return out;
  }

  // Break a long plain-text paragraph at sentence ends.
  function split(p){
    if(p.children.length || words(txt(p)) <= 90) return [p];
    const parts = txt(p).match(/.+?(?:[.!?]+["”’)]*(?=\s+["“A-Z0-9])|$)/g) || [txt(p)];
    const out = []; let buf = '';
    parts.forEach(s => { buf += s; if(words(buf) >= 50){ out.push(buf); buf = ''; } });
    if(buf.trim()) out.push(buf);
    return out.map(s => { const n = el('p'); n.textContent = s.trim(); return n; });
  }

  window.msbAutoFormat = function(html, opts){
    O = Object.assign({}, PRESETS.default, opts || {});
    if(O.shuffle) O.emphasis = Math.random() < .5 ? 'balanced' : 'rich';
    const pick = picker(O); let made = 0;
    const src = new DOMParser().parseFromString(html, 'text/html').body;
    src.querySelectorAll('script,style,meta,link,iframe,.toc').forEach(n => n.remove());
    src.querySelectorAll('*').forEach(n => {
      if(n.closest('.msb-book-embed')) return;
      [...n.attributes].forEach(a => { if(a.name === 'style' || a.name.startsWith('on') || (a.name === 'class' && !/^(pull-quote|key-box|key-box-title|mention|callout|checks(\s+ck-\w+)?)$/.test(a.value))) n.removeAttribute(a.name); });
    });
    src.querySelectorAll('span,font').forEach(n => n.replaceWith(...n.childNodes));

    const out = el('div'); let list = null, box = null;
    const blocks = collect(src, []);
    // Short lines that follow a line ending in ":" become bullet points
    const plain = b => b && b.tagName === 'P' && !b.className && !b.querySelector('img') && words(txt(b)) <= 25 && !/:$/.test(txt(b));
    blocks.forEach((b,i) => {
      if(b.tagName !== 'P' || !/:$/.test(txt(b))) return;
      const ends = x => /[.!?;,]$/.test(txt(x));
      let j = i + 1; while(plain(blocks[j]) && ends(blocks[j]) === ends(blocks[i + 1])) j++;
      // a trailing heading-like line (not a verb-led item) after mostly action items starts a new section, not a list item
      const isHead = x => words(txt(x)) <= 6 && /^[A-Z]/.test(txt(x)) && !VERBS.test(txt(x));
      const impShare = arr => arr.filter(x => VERBS.test(txt(x))).length / (arr.length || 1);
      while(j - i > 3 && isHead(blocks[j - 1]) && impShare(blocks.slice(i + 1, j - 1)) >= .5) j--;
      if(j - i > 2) blocks.slice(i + 1, j).forEach(x => { if(!/^([-*•✓✔✅>#\[]|\d{1,2}[.)])/.test(txt(x))) x.prepend('- '); });
    });
    blocks.forEach(b => {
      if(b.tagName !== 'P' || b.querySelector('img')){ out.append(b); list = box = null; return; }
      const t = txt(b); let m;
      if(/^([-*_•]\s*){3,}$/.test(t)){ out.append(el('hr')); list = box = null; return; }
      if((m = t.match(/^(#{1,4})\s+/))){ strip(b, /^\s*#+\s+/); out.append(el(m[1].length > 2 ? 'h3' : 'h2', '', b.innerHTML)); list = box = null; return; }
      if(/^(✓|✔️?|✅|\[[x ]?\])\s*/i.test(t)){
        strip(b, /^\s*(✓|✔️?|✅|\[[x ]?\])\s*/i);
        if(!list || list.className !== 'checks'){ list = el('ul','checks'); (box || out).append(list); }
        const li = el('li','', b.innerHTML); styleCheck(li);
        list.append(li); return;
      }
      const bullet = /^[-*•]\s+/.test(t), number = /^\d{1,2}[.)]\s+/.test(t);
      if(bullet || number){
        const tag = bullet ? 'UL' : 'OL';
        if(!list || list.tagName !== tag){ list = el(tag); if(number) list.start = parseInt(t, 10); (box || out).append(list); }
        list.append(el('li','', strip(b, bullet ? /^\s*[-*•]\s+/ : /^\s*\d{1,2}[.)]\s+/).innerHTML));
        return;
      }
      list = box = null;
      if(O.keyBoxes && /^(key (takeaways?|points?|lessons?)|takeaways?|remember|action steps?|the lesson|in summary|summary)\s*:?$/i.test(t)){
        box = el('div','key-box'); const h = el('div','key-box-title'); h.textContent = t.replace(/:$/,''); box.append(h); out.append(box); return;
      }
      if(O.quotes && /^>\s*/.test(t)){ out.append(el('div','pull-quote', strip(b, /^\s*>\s*/).innerHTML)); return; }
      if(O.quotes && /^["“][^"“”]{20,}["”](\s*[—–-]\s*[^.]{2,40})?$/.test(t)){ out.append(el('div','pull-quote', b.innerHTML)); return; }
      if(/^(step|part|law|rule|lesson|chapter|stage|exercise|day|habit)\s+(\d+|one|two|three|four|five)\b/i.test(t) && words(t) <= 12){ out.append(el('h3','', b.innerHTML)); return; }
      if(words(t) <= 9 && t.length <= 70 && /^[A-Z0-9“"]/.test(t) && !/[.!,;:…”"]$/.test(t) && !b.querySelector('a')){ out.append(el('h2','', b.innerHTML)); return; }
      if(/^(tip|note|warning|important|pro tip|try this)\s*:/i.test(t)){ b.className = 'callout'; out.append(b); return; }
      const label = b.firstChild && b.firstChild.nodeType === 3 && b.firstChild.data.match(/^\s*([A-Z][^.!?:"“]{2,28}:)(?=\s+\S)/);
      if(label && words(label[1]) <= 4){ const s = el('strong'); s.textContent = label[1]; b.firstChild.data = b.firstChild.data.slice(label[0].length); b.prepend(s); }
      (O.split ? split(b) : [b]).forEach(p => out.append(p));
    });

    // Markdown-style **bold** and *italic*
    const w = document.createTreeWalker(out, NodeFilter.SHOW_TEXT), nodes = [];
    while(w.nextNode()) if(/\*[^*\n]+\*/.test(w.currentNode.data) && !w.currentNode.parentElement.closest('code,pre')) nodes.push(w.currentNode);
    nodes.forEach(n => {
      const safe = n.data.replace(/&/g,'&amp;').replace(/</g,'&lt;');
      const t = document.createElement('template');
      t.innerHTML = safe.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/(^|\W)\*([^*\s][^*]*)\*(?=\W|$)/g,'$1<em>$2</em>');
      n.replaceWith(t.content);
    });

    emphasize(out, O);
    if(O.checklist !== 'off') out.querySelectorAll('ul:not(.checks), ol').forEach(l => { if(wantsChecks(l)){ toChecks(l, pick); made++; } });
    out.querySelectorAll('ul.checks').forEach(u => { if(!/\bck-/.test(u.className)) u.className = 'checks ck-' + pick(); });

    // Bold the "Label:" at the start of list items
    out.querySelectorAll('ul:not(.checks) > li, ol > li').forEach(li => {
      const n = li.firstChild, m = n && n.nodeType === 3 && n.data.match(/^\s*([^.!?:]{3,45}:)(?=\s+\S)/);
      if(m){ const s = el('strong'); s.textContent = m[1]; n.data = n.data.slice(m[0].length); li.prepend(s); }
    });
    const heads = [...out.children].filter(n => n.tagName === 'H2');

    // Section dividers. Auto / Surprise only divide after a real, longer section; a picked style goes before every heading.
    let dv = O.dividers === false ? 'none' : (O.divider || 'auto');
    const gated = dv === 'auto' || dv === 'mix';
    if(dv === 'auto') dv = 'short';
    if(dv === 'mix') dv = ['line','short','dots'][Math.floor(Math.random() * 3)];
    out.querySelectorAll('hr').forEach(h => h.remove());   // Auto format owns dividers: old ones are rebuilt from the chosen setting
    if(dv !== 'none'){
      let run = 0;
      [...out.children].forEach(n => {
        if(n.tagName === 'H2'){
          const pv = n.previousElementSibling;
          if(pv && !/^(HR|H2)$/.test(pv.tagName) && (!gated || run >= 4)){ const h = el('hr'); if(dv !== 'short') h.className = 'dv-' + dv; n.before(h); }
          run = 0;
        } else if(n.tagName === 'HR') run = 0;
        else if(n.tagName !== 'H3') run++;
      });
    }

    // Big first letter
    if(O.dropcap){
      const f = [...out.children].find(n => n.tagName === 'P' && !n.className && words(txt(n)) >= 12 && /^[A-Za-z]/.test(txt(n)));
      if(f) f.className = 'lead dropcap';
    }
    // Sizes and spacing travel with the article as classes (nothing wraps the content, so PDF export keeps working)
    const tc = { small:'af-t-s', big:'af-t-l' }[O.textSize], hc = { small:'af-h-s', big:'af-h-l' }[O.headSize], sc = { tight:'af-sp-t', roomy:'af-sp-r' }[O.spacing];
    out.querySelectorAll('p, ul:not(.checks) li, ol li').forEach(n => { if(tc) n.classList.add(tc); if(sc) n.classList.add(sc); });
    out.querySelectorAll('h2, h3').forEach(n => { if(hc) n.classList.add(hc); if(sc) n.classList.add(sc); });
    window.msbAutoFormat.stats = { checklists: out.querySelectorAll('ul.checks').length, headings: heads.length };
    return out.innerHTML;
  };
})();
