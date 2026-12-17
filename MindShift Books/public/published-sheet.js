/* The soft "it's live" sheet shown after publishing an article or a post. */
(function(){
  var CSS =
  '.pbs{position:fixed;inset:0;z-index:2400;display:flex;align-items:flex-end;justify-content:center;padding:12px 12px calc(12px + env(safe-area-inset-bottom,0px));background:rgba(30,27,56,.34);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);opacity:0;transition:opacity .25s;font-family:inherit}' +
  '.pbs.on{opacity:1}' +
  '.pbs-card{width:100%;max-width:420px;max-height:100%;overflow-y:auto;background:var(--c-bg,#fff);color:var(--txt,#0f172a);border-radius:32px;padding:30px 22px 14px;text-align:center;box-shadow:0 24px 60px -18px rgba(30,27,75,.35);transform:translateY(40px);transition:transform .4s cubic-bezier(.32,.72,0,1)}' +
  '.pbs.on .pbs-card{transform:none}' +
  '.pbs-ok{width:68px;height:68px;margin:0 auto 18px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#6366f1,#22c1dc);color:#fff;box-shadow:0 0 0 10px rgba(99,102,241,.10),0 0 0 22px rgba(99,102,241,.05)}' +
  '.pbs-ok svg{width:30px;height:30px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:30;stroke-dashoffset:30;transition:stroke-dashoffset .5s .2s ease-out}' +
  '.pbs.on .pbs-ok svg{stroke-dashoffset:0}' +
  '.pbs h3{margin:8px 0 6px;font-size:22px;font-weight:800;letter-spacing:-.01em}' +
  '.pbs-sub{margin:0 auto 24px;max-width:300px;font-size:14px;line-height:1.55;color:var(--sub,#6b7280)}' +
  '.pbs button{display:block;width:100%;border:0;border-radius:99px;font-family:inherit;font-size:15px;font-weight:800;cursor:pointer;padding:15px;-webkit-tap-highlight-color:transparent}' +
  '.pbs button:active{transform:scale(.98)}' +
  '.pbs-main{background:linear-gradient(135deg,#4f46e5,#06b6d4);color:#fff;box-shadow:0 10px 22px -8px rgba(79,70,229,.55)}' +
  '.pbs .pbs-done{background:none;color:var(--sub,#6b7280);margin-top:8px;font-weight:700}' +
  '@media (min-width:720px){.pbs{align-items:center}}' +
  '@media (prefers-reduced-motion:reduce){.pbs,.pbs-card,.pbs-ok svg{transition:none}}';

  function add(parent, tag, cls, text){
    var n = document.createElement(tag); if(cls) n.className = cls; if(text) n.textContent = text;
    parent.appendChild(n); return n;
  }
  // o: { heading, message, url, viewLabel, onDone }  — url is left out for scheduled posts
  function show(o){
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var wrap = add(document.body, 'div', 'pbs');
    var card = add(wrap, 'div', 'pbs-card');
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', o.heading);
    add(card, 'div', 'pbs-ok').innerHTML = '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>';
    add(card, 'h3', '', o.heading);
    add(card, 'p', 'pbs-sub', o.message);
    function close(){ wrap.remove(); st.remove(); if(o.onDone) o.onDone(); }
    function main(text, fn){ var b = add(card, 'button', 'pbs-main', text); b.type = 'button'; b.onclick = fn; return b; }
    if(o.url){
      main(o.viewLabel || 'View', function(){ location.href = o.url; }).focus();
      var done = add(card, 'button', 'pbs-done', 'Done'); done.type = 'button'; done.onclick = close;
    } else {
      main('Done', close).focus();
    }
    void wrap.offsetWidth; wrap.classList.add('on');
  }
  window.MSBPublished = { show: show };
})();
