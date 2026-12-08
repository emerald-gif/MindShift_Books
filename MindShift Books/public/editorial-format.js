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
      [...n.attributes].forEach(a => { if(a.name === 'style' || a.name.startsWith('on') || (a.name === 'class' && !/^(pull-quote|key-box|key-box-title|mention|callout|checks)$/.test(a.value))) n.removeAttribute(a.name); });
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
        const li = el('li','', b.innerHTML), m2 = !li.children.length && txt(li).match(/^(.{8,90}?[.:])\s+(.+)$/);
        if(m2){ const s = el('strong'), e = el('em'); s.textContent = m2[1]; e.textContent = m2[2]; li.replaceChildren(s, ' ', e); }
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
      if(/^(key (takeaways?|points?|lessons?)|takeaways?|remember|action steps?|the lesson|in summary|summary)\s*:?$/i.test(t)){
        box = el('div','key-box'); const h = el('div','key-box-title'); h.textContent = t.replace(/:$/,''); box.append(h); out.append(box); return;
      }
      if(/^>\s*/.test(t)){ out.append(el('div','pull-quote', strip(b, /^\s*>\s*/).innerHTML)); return; }
      if(/^["“][^"“”]{20,}["”](\s*[—–-]\s*[^.]{2,40})?$/.test(t)){ out.append(el('div','pull-quote', b.innerHTML)); return; }
      if(/^(step|part|law|rule|lesson|chapter|stage|exercise|day|habit)\s+(\d+|one|two|three|four|five)\b/i.test(t) && words(t) <= 12){ out.append(el('h3','', b.innerHTML)); return; }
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

    // Bold the "Label:" at the start of list items
    out.querySelectorAll('ul:not(.checks) > li, ol > li').forEach(li => {
      const n = li.firstChild, m = n && n.nodeType === 3 && n.data.match(/^\s*([^.!?:]{3,45}:)(?=\s+\S)/);
      if(m){ const s = el('strong'); s.textContent = m[1]; n.data = n.data.slice(m[0].length); li.prepend(s); }
    });
    const heads = [...out.children].filter(n => n.tagName === 'H2');
    // A divider before each new section
    heads.forEach(h => { const p = h.previousElementSibling; if(p && !/^(HR|H2)$/.test(p.tagName)) h.before(el('hr')); });
    return out.innerHTML;
  };
})();
