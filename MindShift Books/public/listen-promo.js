/* MindShift Books — one-time "listen to this article" drawer on the article page. */
(function(){
  var KEY = 'msb_listen_promo_v1', ART = '/listen-promo.jpg', shown = false;
  var CSS = '.lp-ov{position:fixed;inset:0;z-index:9000;background:rgba(6,8,20,.62);display:flex;align-items:flex-end;justify-content:center;opacity:0;transition:opacity .25s}'
  + '.lp-ov.on{opacity:1}'
  + '.lp{position:relative;overflow:hidden;width:100%;max-width:440px;max-height:92vh;overflow-y:auto;border-radius:28px 28px 0 0;background:#11142a;color:#fff;padding:12px 24px calc(20px + env(safe-area-inset-bottom,0px));text-align:center;transform:translateY(100%);transition:transform .38s cubic-bezier(.2,.8,.2,1);box-sizing:border-box}'
  + '.lp-ov.on .lp{transform:none}'
  + '.lp-bg{position:absolute;inset:-60px -60px 35%;background-size:cover;background-position:center;filter:blur(46px) saturate(1.5);opacity:.5;-webkit-mask-image:linear-gradient(#000 40%,transparent);mask-image:linear-gradient(#000 40%,transparent)}'
  + '.lp>*:not(.lp-bg){position:relative}'
  + '.lp-grab{width:38px;height:4px;border-radius:4px;background:rgba(255,255,255,.35);margin:0 auto 18px}'
  + '.lp-art{width:min(78%,290px,38vh);aspect-ratio:1;margin:0 auto 20px;border-radius:18px;overflow:hidden;background:linear-gradient(135deg,#4f46e5,#06b6d4);box-shadow:0 24px 48px -12px rgba(0,0,0,.65),0 0 0 1px rgba(255,255,255,.12)}'
  + '.lp-art img{width:100%;height:100%;object-fit:cover;display:block}'
  + '.lp-eq{position:absolute!important;left:12px;bottom:12px;display:flex;align-items:flex-end;gap:3px;height:16px;padding:8px 10px;border-radius:12px;background:rgba(10,12,28,.72)}'
  + '.lp-eq i{width:3px;height:100%;border-radius:3px;background:#67e8f9;transform-origin:bottom;animation:lpEq .9s ease-in-out infinite alternate}'
  + '.lp-eq i:nth-child(2){animation-delay:-.6s}.lp-eq i:nth-child(3){animation-delay:-.3s}.lp-eq i:nth-child(4){animation-delay:-.75s}'
  + '@keyframes lpEq{from{transform:scaleY(.25)}to{transform:scaleY(1)}}'
  + '.lp-wrap{position:relative;width:max-content;max-width:100%;margin:0 auto}.lp-wrap .lp-art{width:min(70vw,290px,38vh)}'
  + '.lp h2{margin:0 0 8px;font-size:22px;line-height:1.25;font-weight:800;color:#fff}'
  + '.lp p{margin:0 0 20px;font-size:14px;line-height:1.5;color:rgba(255,255,255,.72);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}'
  + '.lp button{display:block;width:100%;border:0;cursor:pointer;font:inherit;border-radius:999px}'
  + '.lp-go{padding:15px;font-weight:800!important;font-size:16px!important;color:#fff;background:linear-gradient(90deg,#4f46e5,#0891b2)}'
  + '.lp-no{margin-top:6px;padding:12px;background:none;color:rgba(255,255,255,.65);font-size:14px!important}'
  + '.lp button:focus-visible{outline:2px solid #67e8f9;outline-offset:2px}'
  + '@media(min-width:700px){.lp-ov{align-items:center}.lp{border-radius:28px}}'
  + '@media(prefers-reduced-motion:reduce){.lp,.lp-ov{transition:none}.lp-eq i{animation:none}}';

  function seen(){ try{ return !!(localStorage.getItem(KEY) || localStorage.getItem('msb_listen_promo_used')); }catch(_){ return false; } }
  function mark(k){ try{ localStorage.setItem(k, '1'); }catch(_){} }

  function open(){
    if(!window.MSBListen || MSBListen.isActive() || document.hidden) { shown = false; return; }
    mark(KEY);
    if(!document.getElementById('lpCss')){ var s = document.createElement('style'); s.id = 'lpCss'; s.textContent = CSS; document.head.appendChild(s); }
    var last = document.activeElement, overflow = document.body.style.overflow;
    var ov = document.createElement('div'); ov.className = 'lp-ov';
    ov.innerHTML = '<div class="lp" role="dialog" aria-modal="true" aria-labelledby="lpTitle"><div class="lp-bg"></div><div class="lp-grab"></div>'
      + '<div class="lp-wrap"><div class="lp-art"><img alt="Audio articles on MindShift Books"></div></div>'
      + '<h2 id="lpTitle">Now you can listen to articles</h2><p>Press play and let MindShift read to you, hands free.</p>'
      + '<button type="button" class="lp-go">Try it now</button><button type="button" class="lp-no">Not now</button></div>';
    var box = ov.firstChild, img = ov.querySelector('img');
    img.onerror = function(){ img.remove(); };
    img.src = ART;
    ov.querySelector('.lp-bg').style.backgroundImage = 'url("' + ART + '")';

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
