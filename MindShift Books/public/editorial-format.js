/* Auto format: restructures an article without rewriting any words. */
(function(){
  const BLOCK = /^(P|DIV|H1|H2|H3|H4|UL|OL|BLOCKQUOTE|HR|IMG|PRE|TABLE|FIGURE|SECTION|ARTICLE)$/;
  const KEEP = /\b(msb-book-embed|pull-quote|key-box|callout)\b/;
  const el = (tag, cls, html) => { const n = document.createElement(tag); if(cls) n.className = cls; if(html != null) n.innerHTML = html; return n; };
  const txt = n => (n.textContent || '').replace(/\s+/g,' ').trim();
  const words = s => s.split(/\s+/).filter(Boolean).length;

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
      if(n.tagName === 'BLOCKQUOTE'){ flush(); out.push(el('div','pull-quote', n.innerHTML)); return; }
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

  window.msbAutoFormat = function(html){
    const src = new DOMParser().parseFromString(html, 'text/html').body;
    src.querySelectorAll('script,style,meta,link,iframe,.toc').forEach(n => n.remove());
    src.querySelectorAll('*').forEach(n => {
      if(n.closest('.msb-book-embed')) return;
      [...n.attributes].forEach(a => { if(a.name === 'style' || a.name.startsWith('on') || (a.name === 'class' && !/^(pull-quote|key-box|key-box-title|mention|callout)$/.test(a.value))) n.removeAttribute(a.name); });
    });
    src.querySelectorAll('span,font').forEach(n => n.replaceWith(...n.childNodes));

    const out = el('div'); let list = null, box = null;
    collect(src, []).forEach(b => {
      if(b.tagName !== 'P' || b.querySelector('img')){ out.append(b); list = box = null; return; }
      const t = txt(b); let m;
      if(/^([-*_•]\s*){3,}$/.test(t)){ out.append(el('hr')); list = box = null; return; }
      if((m = t.match(/^(#{1,4})\s+/))){ strip(b, /^\s*#+\s+/); out.append(el(m[1].length > 2 ? 'h3' : 'h2', '', b.innerHTML)); list = box = null; return; }
      const bullet = /^[-*•]\s+/.test(t), number = /^\d{1,2}[.)]\s+/.test(t);
      if(bullet || number){
        const tag = bullet ? 'UL' : 'OL';
        if(!list || list.tagName !== tag){ list = el(tag); if(number) list.start = parseInt(t, 10); (box || out).append(list); }
        list.append(el('li','', strip(b, bullet ? /^\s*[-*•]\s+/ : /^\s*\d{1,2}[.)]\s+/).innerHTML));
        return;
      }
      list = box = null;
      if(/^(key (takeaways?|points?|lessons?)|takeaways?|remember|action steps?|the lesson|in summary|summary)\s*:?$/i.test(t)){
        box = el('div','key-box'); const h = el('div','key-box-title'); h.textContent = t.replace(/:$/,''); box.append(h); out.append(box); return;
      }
      if(/^>\s*/.test(t)){ out.append(el('div','pull-quote', strip(b, /^\s*>\s*/).innerHTML)); return; }
      if(/^["“][^"“”]{20,}["”](\s*[—–-]\s*[^.]{2,40})?$/.test(t)){ out.append(el('div','pull-quote', b.innerHTML)); return; }
      if(/^(step|part|law|rule|lesson|chapter|stage)\s+(\d+|one|two|three|four|five)\b/i.test(t) && words(t) <= 12){ out.append(el('h3','', b.innerHTML)); return; }
      if(words(t) <= 9 && t.length <= 70 && /^[A-Z0-9“"]/.test(t) && !/[.!,;:…”"]$/.test(t) && !b.querySelector('a')){ out.append(el('h2','', b.innerHTML)); return; }
      if(/^(tip|note|warning|important|pro tip|try this)\s*:/i.test(t)){ b.className = 'callout'; out.append(b); return; }
      const label = b.firstChild && b.firstChild.nodeType === 3 && b.firstChild.data.match(/^\s*([A-Z][^.!?:"“]{2,28}:)(?=\s+\S)/);
      if(label && words(label[1]) <= 4){ const s = el('strong'); s.textContent = label[1]; b.firstChild.data = b.firstChild.data.slice(label[0].length); b.prepend(s); }
      split(b).forEach(p => out.append(p));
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

    // Opening paragraph and a few standout one-liners
    const paras = [...out.children].filter(n => n.tagName === 'P' && txt(n));
    if(paras[0]) paras[0].className = words(txt(paras[0])) >= 25 && /^[A-Za-z]/.test(txt(paras[0])) ? 'lead dropcap' : 'lead';
    let last = -9, used = 0;
    paras.forEach((p,i) => {
      const t = txt(p), n = words(t);
      if(i > 1 && used < 3 && i - last > 4 && n >= 4 && n <= 11 && /[.!]$/.test(t) && !p.querySelector('a,img')){ p.className = 'punch'; last = i; used++; }
    });
    // Google-style headings, plus a contents card when there are 3 or more sections
    const heads = [...out.children].filter(n => n.tagName === 'H2');
    heads.forEach(h => h.className = 'g');
    if(heads.length >= 3 && paras[0]){
      const toc = el('div','toc', '<h3>In this article</h3>'), ol = el('ol');
      heads.forEach(h => { const li = el('li'); li.textContent = txt(h); ol.append(li); });
      toc.append(ol); heads[0].before(toc);
      // keep the sign-up preview split from cutting through the card
      const second = paras[1]; if(second && (toc.compareDocumentPosition(second) & 4)) second.after(toc);
    }
    return out.innerHTML;
  };
})();
