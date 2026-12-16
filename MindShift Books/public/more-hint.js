// One-time hints under header buttons, plus "New" tags on new menu rows.
(function(){
  const get = k => { try { return localStorage.getItem(k); } catch(e) { return null; } };
  const set = k => { try { localStorage.setItem(k, '1'); } catch(e) {} };

  const css = document.createElement('style');
  css.textContent = `
.more-hint{position:fixed;z-index:120;background:#111827;color:#fff;font:600 12.5px/1.3 'Inter',sans-serif;padding:9px 12px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.22);animation:mhIn .25s ease;cursor:pointer}
.more-hint::before{content:'';position:absolute;top:-5px;right:var(--ax,12px);width:10px;height:10px;background:inherit;transform:rotate(45deg)}
.new-tag{margin-left:auto;font-size:10.5px;font-weight:800;color:#fff;background:linear-gradient(135deg,#4f46e5,#06b6d4);padding:3px 8px;border-radius:99px}
@keyframes mhIn{from{opacity:0;transform:translateY(-4px)}}`;
  document.head.appendChild(css);

  document.querySelectorAll('[data-new]').forEach(row => {
    const tag = document.createElement('span');
    tag.className = 'new-tag'; tag.textContent = 'New';
    row.appendChild(tag);
  });

  window.showMoreHint = function(key, text, id = 'hdrManageBtn'){
    const btn = document.getElementById(id);
    if (!btn || get(key) || new URLSearchParams(location.search).has('embed')) return;
    setTimeout(() => {
      const r = btn.getBoundingClientRect();
      if (!r.width || r.bottom <= 0 || document.querySelector('.share-sheet.on,.auth-sheet.on')) return;
      const tip = document.createElement('div');
      tip.className = 'more-hint'; tip.setAttribute('role', 'status'); tip.textContent = text;
      document.body.appendChild(tip);
      // Keep the arrow on the button's centre, even if the header shifts
      const place = () => {
        if (!tip.isConnected) return;
        const r = btn.getBoundingClientRect(), w = document.documentElement.clientWidth;
        const mid = r.left + r.width / 2;
        const right = Math.max(8, w - mid - 24);
        tip.style.top = (r.bottom + 6) + 'px';
        tip.style.right = right + 'px';
        tip.style.setProperty('--ax', (w - right - mid - 5) + 'px');
        requestAnimationFrame(place);
      };
      place();
      set(key);
      const close = () => tip.remove();
      tip.onclick = close;
      btn.addEventListener('click', close, { once: true });
      addEventListener('scroll', close, { once: true, passive: true });
      setTimeout(close, 5000);
    }, 800);
  };
})();
