/* MindShift Books — one-time "listen to this article" drawer on the article page. */
(function(){
  var KEY = 'msb_listen_promo_v3', ART = '/listen-promo.webp', shown = false;
  var CSS = '.lp-ov{position:fixed;inset:0;z-index:9000;background:rgba(8,10,20,.48);display:flex;align-items:flex-end;justify-content:center;opacity:0;transition:opacity .25s}'
  + '.lp-ov.on{opacity:1}'
  + '.lp{position:relative;width:100%;max-width:440px;max-height:94vh;overflow-y:auto;border-radius:32px 32px 0 0;background:#f8faff;padding:26px 0 calc(22px + env(safe-area-inset-bottom,0px));transform:translateY(100%);transition:transform .38s cubic-bezier(.2,.8,.2,1)}'
  + '.lp-ov.on .lp{transform:none}'
  + '.lp-grab{position:absolute;z-index:1;top:10px;left:50%;width:44px;height:5px;margin-left:-22px;border-radius:5px;background:#97a3c4}'
  + '.lp-art img{display:block;width:100%;height:auto;aspect-ratio:4/3;-webkit-mask-image:linear-gradient(transparent,#000 16%,#000 80%,transparent);mask-image:linear-gradient(transparent,#000 16%,#000 80%,transparent)}'
  + '.lp button{border:0;cursor:pointer;font:inherit;border-radius:999px}'
  + '.lp-x{position:absolute;z-index:1;top:18px;right:16px;width:40px;height:40px;display:grid;place-items:center;background:#d5e2fd;color:#04123f}'
  + '.lp-go{display:flex;align-items:center;justify-content:center;gap:10px;width:calc(100% - 40px);margin:8px 20px 0;padding:17px;font-weight:700!important;font-size:17px!important;background:#1747d6;color:#fff}'
  + '.lp button:focus-visible{outline:2px solid #1747d6;outline-offset:2px}'
  + '@media(min-width:700px){.lp-ov{align-items:center}.lp{border-radius:32px}}'
  + '@media(prefers-reduced-motion:reduce){.lp,.lp-ov{transition:none}}';

  function seen(){ try{ return !!(localStorage.getItem(KEY) || localStorage.getItem('msb_listen_promo_used_v2')); }catch(_){ return false; } }
  function mark(k){ try{ localStorage.setItem(k, '1'); }catch(_){} }

  var pre = new Image(); if(!seen()) pre.src = ART;

  function open(){
    if(!window.MSBListen || MSBListen.isActive() || document.hidden) { shown = false; return; }
    mark(KEY);
    if(!document.getElementById('lpCss')){ var s = document.createElement('style'); s.id = 'lpCss'; s.textContent = CSS; document.head.appendChild(s); }
    var last = document.activeElement, overflow = document.body.style.overflow;
    var ov = document.createElement('div'); ov.className = 'lp-ov';
    ov.innerHTML = '<div class="lp" role="dialog" aria-modal="true" aria-label="Audio articles"><div class="lp-grab"></div>'
      + '<button type="button" class="lp-x" aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg></button>'
      + '<div class="lp-art"><img alt="Audio articles. Listen to articles instead of reading them."></div>'
      + '<button type="button" class="lp-go"><svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M4 2.5v13l11-6.5z"/></svg>Try it now</button></div>';
    var box = ov.firstChild, img = ov.querySelector('img');
    img.onerror = function(){ img.remove(); };
    img.src = ART;

    function close(){
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      ov.classList.remove('on'); setTimeout(function(){ ov.remove(); }, 400);
      if(last && last.focus) last.focus();
    }
    function onKey(e){ if(e.key === 'Escape') close(); }
    ov.onclick = function(e){ if(e.target === ov) close(); };
    ov.querySelector('.lp-x').onclick = close;
    // Must start inside the tap itself, or iPhone blocks the sound.
    ov.querySelector('.lp-go').onclick = function(){ window.startListen(); MSBListen.open(true); close(); };
    var y0 = null;
    box.addEventListener('touchstart', function(e){ y0 = box.scrollTop <= 0 ? e.touches[0].clientY : null; }, {passive:true});
    box.addEventListener('touchend', function(e){ if(y0 !== null && e.changedTouches[0].clientY - y0 > 80) close(); }, {passive:true});

    document.body.appendChild(ov); document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    void ov.offsetWidth; ov.classList.add('on');
    box.tabIndex = -1; box.style.outline = 'none'; box.focus({preventScroll:true});
  }

  document.addEventListener('msbls:state', function(e){ if(e.detail && e.detail.active) mark('msb_listen_promo_used_v2'); });

  // Returns true when the drawer is going to show, so other first-visit hints can wait.
  window.MSBListenPromo = { maybe: function(a){
    if(shown) return true;
    if(!a || seen() || /[?&](comment|embed)=/.test(location.search) || !document.querySelector('#artContent .art-body')) return false;
    shown = true;
    setTimeout(function(){ if(pre.complete) open(); else pre.onload = pre.onerror = open; }, 300);
    return true;
  } };
})();
