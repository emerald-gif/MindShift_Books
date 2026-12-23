/* MindShift Books — one-time "listen to this article" drawer on the article page. */
(function(){
  var KEY = 'msb_listen_promo_v1', ART = '/listen-promo.jpg?v=2', shown = false;
  var CSS = '.lp-ov{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.5);display:flex;align-items:flex-end;justify-content:center;padding:12px 12px calc(12px + env(safe-area-inset-bottom,0px));box-sizing:border-box;opacity:0;transition:opacity .25s}'
  + '.lp-ov.on{opacity:1}'
  + '.lp{width:100%;max-width:400px;max-height:100%;overflow-y:auto;box-sizing:border-box;padding:12px;border-radius:24px;background:#17171c;color:#fff;transform:translateY(110%);transition:transform .35s cubic-bezier(.2,.8,.2,1)}'
  + '.lp-ov.on .lp{transform:none}'
  + '.lp-grab{display:none}'
  + '.lp-art{height:168px;border-radius:14px;overflow:hidden;background:#2a2a33}'
  + '.lp-art img{width:100%;height:100%;object-fit:cover;display:block}'
  + '.lp-body{padding:14px 6px 0}'
  + '.lp h2{margin:0 0 4px;font-size:20px;line-height:1.3;font-weight:700;color:#fff}'
  + '.lp p{margin:0 0 16px;font-size:14px;color:#b9b9c6}'
  + '.lp button{display:block;width:100%;border:0;cursor:pointer;font:inherit;border-radius:999px}'
  + '.lp-go{padding:14px;font-weight:700!important;font-size:15px!important;background:#fff;color:#121212}'
  + '.lp-no{margin-top:2px;padding:11px;background:none;color:#b9b9c6;font-size:14px!important}'
  + '.lp button:focus-visible{outline:2px solid #67e8f9;outline-offset:2px}'
  + '@media(min-width:700px){.lp-ov{align-items:center}}'
  + '@media(prefers-reduced-motion:reduce){.lp,.lp-ov{transition:none}}';

  function seen(){ try{ return !!(localStorage.getItem(KEY) || localStorage.getItem('msb_listen_promo_used')); }catch(_){ return false; } }
  function mark(k){ try{ localStorage.setItem(k, '1'); }catch(_){} }

  function open(){
    if(!window.MSBListen || MSBListen.isActive() || document.hidden) { shown = false; return; }
    mark(KEY);
    if(!document.getElementById('lpCss')){ var s = document.createElement('style'); s.id = 'lpCss'; s.textContent = CSS; document.head.appendChild(s); }
    var last = document.activeElement, overflow = document.body.style.overflow;
    var ov = document.createElement('div'); ov.className = 'lp-ov';
    ov.innerHTML = '<div class="lp" role="dialog" aria-modal="true" aria-labelledby="lpTitle"><div class="lp-grab"></div>'
      + '<div class="lp-art"><img alt=""></div><div class="lp-body">'
      + '<h2 id="lpTitle">Listen to this article</h2><p>Press play, hands free.</p>'
      + '<button type="button" class="lp-go">Try it now</button><button type="button" class="lp-no">Not now</button></div></div>';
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
    ov.querySelector('.lp-no').onclick = close;
    // Must start inside the tap itself, or iPhone blocks the sound.
    ov.querySelector('.lp-go').onclick = function(){ window.startListen(); MSBListen.open(); close(); };
    var y0 = null;
    box.addEventListener('touchstart', function(e){ y0 = box.scrollTop <= 0 ? e.touches[0].clientY : null; }, {passive:true});
    box.addEventListener('touchend', function(e){ if(y0 !== null && e.changedTouches[0].clientY - y0 > 80) close(); }, {passive:true});

    document.body.appendChild(ov); document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    void ov.offsetWidth; ov.classList.add('on');
    ov.querySelector('.lp-go').focus({preventScroll:true});
  }

  document.addEventListener('msbls:state', function(e){ if(e.detail && e.detail.active) mark('msb_listen_promo_used'); });

  // Returns true when the drawer is going to show, so other first-visit hints can wait.
  window.MSBListenPromo = { maybe: function(a){
    if(shown) return true;
    if(!a || seen() || /[?&](comment|embed)=/.test(location.search) || !document.querySelector('#artContent .art-body')) return false;
    shown = true;
    setTimeout(function(){ open(); }, 1200);
    return true;
  } };
})();
