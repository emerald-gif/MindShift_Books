/* MindShift Books — "Listen to this article".
   Free version: uses the phone's built-in voice (speechSynthesis). Short chime, then a spoken intro (title + author),
   then the article. A mini player pill sits at the bottom; tapping it opens the full-screen player.

   MSBListen.start({ key, title, author, avatar, cover, bodyEl })   — call from a tap (iPhone needs that)
   MSBListen.stop()
*/
(function(){
  if(window.MSBListen) return;
  var synth = window.speechSynthesis;
  var CPS = 15;                              // spoken characters per second at 1x (used for the time estimates)
  var RATES = [0.8, 1, 1.25, 1.5, 2];
  var S = { active:false, playing:false, chunks:[], starts:[], total:0, idx:0, off:0, rate:1, token:0, meta:{}, voice:null, chimeT:null, full:false };
  var el = {}, ctx = null, built = false;

  /* ---------- text ---------- */
  var BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|TR|SECTION|ARTICLE|UL|OL|FIGCAPTION)$/;
  function extract(root){
    var out = [];
    (function walk(n){
      if(n.nodeType === 3){ out.push(n.nodeValue); return; }
      if(n.nodeType !== 1) return;
      var t = n.tagName;
      if(/^(SCRIPT|STYLE|IFRAME|SVG|BUTTON|NOSCRIPT|IMG|VIDEO|AUDIO|CANVAS|FIGURE)$/.test(t) || n.hasAttribute('data-no-listen') || /book-embed/.test(n.className||'')) return;
      if(t === 'BR'){ out.push('\n'); return; }
      var blk = BLOCK.test(t); if(blk) out.push('\n');
      for(var c = n.firstChild; c; c = c.nextSibling) walk(c);
      if(blk) out.push('\n');
    })(root);
    return out.join('').replace(/https?:\/\/\S+/g, ' link ').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }
  function chunkText(t){
    var out = [];
    t.split(/\n+/).forEach(function(p){
      p = p.trim(); if(!p) return;
      var sents = p.match(/[^.!?\u2026]+(?:[.!?\u2026]+["'\u201d\u2019)\]]*|$)\s*/g) || [p];
      var cur = '';
      sents.forEach(function(s){
        if(cur && (cur + s).length > 200){ out.push(cur.trim()); cur = ''; }
        while(s.length > 240){
          var cut = s.lastIndexOf(' ', 220); if(cut < 80) cut = 220;
          out.push((cur + s.slice(0, cut)).trim()); cur = ''; s = s.slice(cut);
        }
        cur += s;
      });
      if(cur.trim()) out.push(cur.trim());
    });
    return out;
  }

  /* ---------- voice ---------- */
  function pickVoice(){
    var vs = synth.getVoices ? synth.getVoices() : []; if(!vs.length) return;
    var best = null, bs = -1;
    vs.forEach(function(v){
      var l = (v.lang || '').replace('_', '-').toLowerCase(), s = 0;
      if(l.indexOf('en') !== 0) return;
      if(l === 'en-ng') s += 6;
      if(l === 'en-us' || l === 'en-gb') s += 3;
      if(/premium|enhanced|natural|neural/i.test(v.name)) s += 5;
      if(/samantha|daniel|google (us|uk) english|aaron|arthur/i.test(v.name)) s += 2;
      if(v.localService) s += 1;
      if(s > bs){ bs = s; best = v; }
    });
    S.voice = best;
  }
  if(synth){ pickVoice(); if(synth.addEventListener) synth.addEventListener('voiceschanged', pickVoice); }

  /* ---------- chime ---------- */
  function chime(cb){
    try{
      var AC = window.AudioContext || window.webkitAudioContext; if(!AC){ cb(); return; }
      ctx = ctx || new AC(); if(ctx.resume) ctx.resume();
      var t = ctx.currentTime;
      [[659.25, 0], [880, 0.17], [1318.5, 0.34]].forEach(function(n){
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t + n[1]);
        g.gain.exponentialRampToValueAtTime(0.2, t + n[1] + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, t + n[1] + 0.9);
        o.connect(g); g.connect(ctx.destination); o.start(t + n[1]); o.stop(t + n[1] + 1);
      });
      S.chimeT = setTimeout(function(){ S.chimeT = null; cb(); }, 1150);
    }catch(e){ cb(); }
  }

  /* ---------- speaking ---------- */
  function rateVal(){ return RATES[S.rate]; }
  function posChars(){ return (S.starts[S.idx] || 0) + S.off; }
  function speakFrom(i, off){
    if(i >= S.chunks.length){ finish(); return; }
    var tok = ++S.token; S.idx = i; S.off = off || 0;
    var base = S.off, txt = S.chunks[i].slice(base);
    if(!txt.trim()){ speakFrom(i + 1, 0); return; }
    try{ synth.cancel(); }catch(_){}
    setTimeout(function(){
      if(tok !== S.token) return;
      var u = new SpeechSynthesisUtterance(txt);
      u.rate = rateVal();
      if(S.voice){ u.voice = S.voice; u.lang = S.voice.lang; }
      u.onboundary = function(e){ if(tok !== S.token) return; S.off = base + (e.charIndex || 0); paint(); };
      u.onend = function(){ if(tok !== S.token) return; speakFrom(i + 1, 0); };
      u.onerror = function(e){ if(tok !== S.token) return; if(e && (e.error === 'interrupted' || e.error === 'canceled')) return; speakFrom(i + 1, 0); };
      synth.speak(u); paint();
    }, 50);
  }
  function play(){ S.playing = true; speakFrom(S.idx, S.off); paint(); }
  function pause(){
    S.playing = false; S.token++;
    if(S.chimeT){ clearTimeout(S.chimeT); S.chimeT = null; S.idx = 0; S.off = 0; }
    try{ synth.cancel(); }catch(_){}
    paint();
  }
  function finish(){ S.playing = false; S.idx = 0; S.off = 0; S.token++; paint(); }
  function findChunk(pos){
    var lo = 0, hi = S.starts.length - 1;
    while(lo < hi){ var mid = (lo + hi + 1) >> 1; if(S.starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function seekTo(pos){
    pos = Math.max(0, Math.min(S.total - 1, pos));
    var i = findChunk(pos); S.idx = i; S.off = 0;
    if(S.playing) speakFrom(i, 0); else paint();
  }
  function seekBy(secs){ seekTo(posChars() + secs * CPS * rateVal()); }
  function setRate(){
    S.rate = (S.rate + 1) % RATES.length;
    if(S.playing) speakFrom(S.idx, S.off); else paint();
  }

  /* ---------- UI ---------- */
  function fmt(s){ s = Math.max(0, Math.round(s)); var m = Math.floor(s / 60), r = s % 60; return m + ':' + (r < 10 ? '0' : '') + r; }
  var ICON = {
    play:  '<svg viewBox="0 0 24 24"><polygon points="7 4 20 12 7 20 7 4" fill="currentColor" stroke="none"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4.2" height="16" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.8" y="4" width="4.2" height="16" rx="1.2" fill="currentColor" stroke="none"/></svg>',
    close: '<svg viewBox="0 0 24 24"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
    down:  '<svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>',
    back:  '<svg viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/><text x="12.6" y="15.2" text-anchor="middle" font-size="7.2" font-weight="800" fill="currentColor" stroke="none">10</text></svg>',
    fwd:   '<svg viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.13-9.36L23 10"/><text x="11.4" y="15.2" text-anchor="middle" font-size="7.2" font-weight="800" fill="currentColor" stroke="none">30</text></svg>'
  };
  function css(){
    var c = document.createElement('style');
    c.textContent =
'.msbls-mini{position:fixed;left:50%;bottom:calc(14px + env(safe-area-inset-bottom,0px));transform:translate(-50%,24px);width:min(92vw,440px);z-index:95;display:flex;align-items:center;gap:12px;padding:8px 10px 8px 8px;border-radius:999px;background:var(--c-bg,#fff);color:var(--txt,#0f172a);border:1px solid var(--border,#e2e8f0);box-shadow:0 8px 30px rgba(15,23,42,.18);opacity:0;pointer-events:none;transition:transform .3s cubic-bezier(.32,.72,0,1),opacity .2s;cursor:pointer;overflow:hidden;-webkit-tap-highlight-color:transparent}' +
'.msbls-mini.on{opacity:1;pointer-events:auto;transform:translate(-50%,0)}' +
/* while the player is up, the engagement pill rides above it */
'html.msbls-on .action-bar.ab-float{bottom:calc(88px + env(safe-area-inset-bottom,0px)) !important}' +
'.msbls-thumb{width:46px;height:46px;border-radius:50%;object-fit:cover;flex:none;background:linear-gradient(135deg,#4f46e5,#06b6d4)}' +
'.msbls-meta{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}' +
'.msbls-meta b{font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
'.msbls-by{display:flex;align-items:center;min-width:0}' +
'.msbls-by span{font-size:12.5px;color:var(--sub,#6b7280);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}' +
'.msbls-by .msb-cb,.msbls-who .msb-cb{margin-left:4px}' +
'.msbls-ib{flex:none;width:40px;height:40px;border:0;background:none;color:inherit;display:flex;align-items:center;justify-content:center;border-radius:50%;cursor:pointer;padding:0;-webkit-tap-highlight-color:transparent}' +
'.msbls-ib svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}' +
'.msbls-ib:active{transform:scale(.9)}' +
'.msbls-hair{position:absolute;left:0;bottom:0;height:3px;width:0;background:var(--g,linear-gradient(90deg,#4f46e5,#06b6d4))}' +
/* full screen */
'.msbls-full{position:fixed;inset:0;z-index:2100;color:#fff;background:#1b1520;display:flex;flex-direction:column;transform:translateY(100%);visibility:hidden;transition:transform .4s cubic-bezier(.32,.72,0,1),visibility 0s .4s;overflow:hidden;font-family:inherit;touch-action:none;-webkit-user-select:none;user-select:none;will-change:transform}' +
'.msbls-full.on{transform:none;visibility:visible;transition:transform .4s cubic-bezier(.32,.72,0,1),visibility 0s}' +
'.msbls-bg{position:absolute;inset:-70px;background-size:cover;background-position:center;filter:blur(60px) saturate(1.7) brightness(.82);transform:scale(1.25)}' +
'.msbls-shade{position:absolute;inset:0;background:radial-gradient(120% 70% at 50% 0%,rgba(255,255,255,.10),transparent 60%),linear-gradient(180deg,rgba(0,0,0,.22),rgba(0,0,0,.04) 38%,rgba(0,0,0,.62))}' +
'.msbls-in{position:relative;flex:1;display:flex;flex-direction:column;padding:max(8px,env(safe-area-inset-top)) 22px max(24px,env(safe-area-inset-bottom));min-height:0}' +
'.msbls-grab{width:38px;height:5px;border-radius:3px;background:rgba(255,255,255,.4);margin:6px auto 0;flex:none}' +
'.msbls-top{display:flex;justify-content:space-between;align-items:center;height:58px;flex:none}' +
'.msbls-top .msbls-ib{width:44px;height:44px;background:rgba(255,255,255,.18);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);color:#fff}' +
'.msbls-top em{font-style:normal;font-size:11px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;opacity:.75}' +
'.msbls-top i{width:44px}' +
'.msbls-art{flex:1;display:flex;align-items:center;justify-content:center;min-height:0;padding:6px 0}' +
'.msbls-art img{pointer-events:none;-webkit-user-drag:none;-webkit-touch-callout:none;width:min(86vw,390px);max-height:100%;aspect-ratio:16/10;object-fit:cover;border-radius:26px;border:1px solid rgba(255,255,255,.18);box-shadow:0 26px 60px -10px rgba(0,0,0,.55),0 8px 20px rgba(0,0,0,.25);background:rgba(255,255,255,.08);background-clip:padding-box;transition:transform .5s cubic-bezier(.32,.72,0,1)}' +
'.msbls-full.paused .msbls-art img{transform:scale(.9)}' +
'.msbls-ctl{display:flex;align-items:center;justify-content:center;gap:38px;margin:10px 0 28px;flex:none}' +
'.msbls-ctl button{border:0;background:none;color:#fff;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;-webkit-tap-highlight-color:transparent}' +
'.msbls-ctl .sk svg{width:52px;height:52px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;opacity:.95}' +
'.msbls-ctl .pp{width:88px;height:88px;border-radius:50%;background:rgba(255,255,255,.26);border:1px solid rgba(255,255,255,.22);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 10px 28px rgba(0,0,0,.25)}' +
'.msbls-ctl .pp svg{width:34px;height:34px}' +
'.msbls-ctl button:active{transform:scale(.92)}' +
'.msbls-who{display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px;opacity:.95;flex:none}' +
'.msbls-who img{pointer-events:none;-webkit-user-drag:none;width:32px;height:32px;border-radius:50%;object-fit:cover;background:rgba(255,255,255,.1);background-clip:padding-box;border:1px solid rgba(255,255,255,.25)}' +
'.msbls-title{font-size:21px;font-weight:800;letter-spacing:-.01em;line-height:1.25;margin:10px 0 16px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;flex:none}' +
'.msbls-track{position:relative;height:30px;display:flex;align-items:center;touch-action:none;cursor:pointer;flex:none}' +
'.msbls-track::before{content:"";position:absolute;left:0;right:0;height:6px;border-radius:3px;background:rgba(255,255,255,.28)}' +
'.msbls-fill{position:absolute;left:0;height:6px;border-radius:3px;background:#fff;width:0}' +
'.msbls-knob{position:absolute;top:50%;left:0;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.35)}' +
'.msbls-times{display:flex;justify-content:space-between;font-size:13px;opacity:.85;margin-top:0;font-variant-numeric:tabular-nums;flex:none}' +
'.msbls-row{display:flex;justify-content:space-between;align-items:center;margin-top:20px;flex:none}' +
'.msbls-pill{min-width:60px;height:48px;padding:0 18px;border-radius:24px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.14);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#fff;font-weight:800;font-size:16px;cursor:pointer;font-family:inherit}' +
'.msbls-row .msbls-ib{width:48px;height:48px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.14);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#fff}' +
'@media (max-height:700px){.msbls-ctl{margin:4px 0 16px}.msbls-ctl .pp{width:74px;height:74px}.msbls-title{font-size:18px;margin:6px 0 8px}.msbls-row{margin-top:10px}}' +
'.msbls-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#111;color:#fff;font-size:13px;font-weight:600;padding:10px 18px;border-radius:99px;z-index:2300;white-space:nowrap}';
    document.head.appendChild(c);
  }
  function build(){
    if(built) return; built = true; css();
    var m = document.createElement('div'); m.className = 'msbls-mini'; m.setAttribute('role', 'group'); m.setAttribute('aria-label', 'Audio player');
    m.innerHTML = '<img class="msbls-thumb" alt=""><div class="msbls-meta"><b></b><div class="msbls-by"><span></span></div></div>' +
      '<button class="msbls-ib msbls-mpp" type="button" aria-label="Play or pause"></button>' +
      '<button class="msbls-ib msbls-mx" type="button" aria-label="Close player">' + ICON.close + '</button><div class="msbls-hair"></div>';
    var f = document.createElement('div'); f.className = 'msbls-full';
    f.innerHTML = '<div class="msbls-bg"></div><div class="msbls-shade"></div><div class="msbls-in">' +
      '<div class="msbls-grab"></div><div class="msbls-top"><button class="msbls-ib msbls-min" type="button" aria-label="Minimise">' + ICON.down + '</button><em>Now listening</em><i></i></div>' +
      '<div class="msbls-art"><img alt=""></div>' +
      '<div class="msbls-ctl"><button class="sk msbls-b10" type="button" aria-label="Back 10 seconds">' + ICON.back + '</button>' +
      '<button class="pp msbls-fpp" type="button" aria-label="Play or pause"></button>' +
      '<button class="sk msbls-f30" type="button" aria-label="Forward 30 seconds">' + ICON.fwd + '</button></div>' +
      '<div class="msbls-who"><img alt=""><span></span></div><div class="msbls-title"></div>' +
      '<div class="msbls-track"><div class="msbls-fill"></div><div class="msbls-knob"></div></div><div class="msbls-times"><span class="msbls-el">0:00</span><span class="msbls-tt">0:00</span></div>' +
      '<div class="msbls-row"><button class="msbls-pill msbls-spd" type="button" aria-label="Playback speed">1x</button>' +
      '<button class="msbls-ib msbls-stop" type="button" aria-label="Stop and close">' + ICON.close + '</button></div></div>';
    document.body.appendChild(m); document.body.appendChild(f);
    el.mini = m; el.full = f;
    var q = function(r, s){ return r.querySelector(s); };
    el.thumb = q(m, '.msbls-thumb'); el.mtitle = q(m, '.msbls-meta b'); el.mauthor = q(m, '.msbls-by span');
    el.mpp = q(m, '.msbls-mpp'); el.hair = q(m, '.msbls-hair');
    el.bg = q(f, '.msbls-bg'); el.art = q(f, '.msbls-art img'); el.fpp = q(f, '.msbls-fpp');
    el.av = q(f, '.msbls-who img'); el.who = q(f, '.msbls-who span'); el.ftitle = q(f, '.msbls-title');
    el.track = q(f, '.msbls-track'); el.fill = q(f, '.msbls-fill'); el.knob = q(f, '.msbls-knob'); el.el = q(f, '.msbls-el'); el.tt = q(f, '.msbls-tt'); el.spd = q(f, '.msbls-spd');

    var toggle = function(){ if(S.playing) pause(); else{ if(S.idx >= S.chunks.length) S.idx = 0; play(); } };
    el.mpp.onclick = function(e){ e.stopPropagation(); toggle(); };
    q(m, '.msbls-mx').onclick = function(e){ e.stopPropagation(); stop(); };
    m.onclick = function(){ openFull(); };
    el.fpp.onclick = toggle;
    q(f, '.msbls-b10').onclick = function(){ seekBy(-10); };
    q(f, '.msbls-f30').onclick = function(){ seekBy(30); };
    q(f, '.msbls-min').onclick = closeFull;
    q(f, '.msbls-stop').onclick = stop;
    el.spd.onclick = setRate;
    // drag / tap the bar to seek
    var drag = false;
    function at(e){ var r = el.track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); }
    el.track.addEventListener('pointerdown', function(e){ drag = true; try{ el.track.setPointerCapture(e.pointerId); }catch(_){} var p = at(e) * 100; el.fill.style.width = p + '%'; el.knob.style.left = p + '%'; });
    el.track.addEventListener('pointermove', function(e){ if(drag){ var p = at(e) * 100; el.fill.style.width = p + '%'; el.knob.style.left = p + '%'; } });
    el.track.addEventListener('pointerup', function(e){ if(!drag) return; drag = false; seekTo(at(e) * S.total); });
    el.track.addEventListener('pointercancel', function(){ drag = false; paint(); });
    el._dragging = function(){ return drag; };

    // iPhone stops speech when the app/tab goes to the background — keep the buttons honest
    document.addEventListener('visibilitychange', function(){ if(document.hidden && S.playing) pause(); });
    // swipe the full player down to close it (it follows your finger)
    var sy = 0, armed = false, moving = false, dyy = 0, t0 = 0;
    f.addEventListener('pointerdown', function(e){ if(e.target.closest('.msbls-track')) return; armed = true; moving = false; sy = e.clientY; dyy = 0; t0 = Date.now(); });
    f.addEventListener('pointermove', function(e){
      if(!armed) return; var d = e.clientY - sy;
      if(!moving && d > 8){ moving = true; try{ f.setPointerCapture(e.pointerId); }catch(_){} f.style.transition = 'none'; }
      if(moving){ dyy = Math.max(0, d); f.style.transform = 'translateY(' + dyy + 'px)'; }
    });
    function endSwipe(){
      if(!armed) return; armed = false;
      if(!moving) return; moving = false; f.style.transition = '';
      var fast = dyy / Math.max(1, Date.now() - t0) > 0.6;
      f.style.transform = '';
      if(dyy > 140 || (fast && dyy > 80)) closeFull();
    }
    f.addEventListener('pointerup', endSwipe); f.addEventListener('pointercancel', endSwipe);
    window.addEventListener('pagehide', function(){ try{ synth.cancel(); }catch(_){} });
  }
  var lastSig = '';
  function announce(){            // lets a page button (e.g. the headphones in the header) mirror the state
    var sig = S.active + '|' + S.playing; if(sig === lastSig) return; lastSig = sig;
    try{ document.dispatchEvent(new CustomEvent('msbls:state', { detail: { active: S.active, playing: S.playing } })); }catch(_){}
  }
  function paint(){
    announce();
    if(!built || !S.active) return;
    var rv = rateVal(), tot = S.total / (CPS * rv), el_ = posChars() / (CPS * rv), pct = S.total ? Math.min(100, posChars() / S.total * 100) : 0;
    var ic = S.playing ? ICON.pause : ICON.play;
    if(el.mpp.getAttribute('data-s') !== String(S.playing)){ el.mpp.innerHTML = ic; el.fpp.innerHTML = ic; el.mpp.setAttribute('data-s', S.playing); }
    el.hair.style.width = pct + '%';
    if(!el._dragging()){ el.fill.style.width = pct + '%'; el.knob.style.left = pct + '%'; }
    el.full.classList.toggle('paused', !S.playing);
    el.el.textContent = fmt(el_); el.tt.textContent = fmt(tot);
    el.spd.textContent = (rv === 1 ? '1' : String(rv)) + 'x';
  }
  var barPrev = null;
  function setBar(c){ var m = document.querySelector('meta[name="theme-color"]'); if(!m || !c) return; if(barPrev === null) barPrev = m.getAttribute('content'); m.setAttribute('content', c); }
  function restoreBar(){ if(barPrev === null) return; var m = document.querySelector('meta[name="theme-color"]'); if(m) m.setAttribute('content', barPrev); barPrev = null; }
  // dominant colour of the cover (top strip), darkened — used for the phone's top bar. Silently skipped if the image can't be read.
  function tintFrom(url){
    S.tint = null; if(!url) return;
    try{
      var im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = function(){ try{
        var c = document.createElement('canvas'); c.width = 8; c.height = 8; var x = c.getContext('2d'); x.drawImage(im, 0, 0, 8, 8);
        var d = x.getImageData(0, 0, 8, 2).data, r = 0, g = 0, b = 0, n = d.length / 4;
        for(var i = 0; i < d.length; i += 4){ r += d[i]; g += d[i+1]; b += d[i+2]; }
        S.tint = 'rgb(' + Math.round(r / n * .5) + ',' + Math.round(g / n * .5) + ',' + Math.round(b / n * .5) + ')';
        if(el.full) el.full.style.background = S.tint; if(S.full) setBar(S.tint);
      }catch(_){} };
      im.src = url;
    }catch(_){}
  }
  function openFull(){ if(!built) return; S.full = true; el.full.classList.add('on'); document.documentElement.style.overflow = 'hidden'; setBar(S.tint || '#1b1520'); paint(); }
  function closeFull(){ S.full = false; el.full.classList.remove('on'); document.documentElement.style.overflow = ''; restoreBar(); }
  function toast(msg){
    var t = document.createElement('div'); t.className = 'msbls-toast'; t.textContent = msg;
    if(!built) css(); document.body.appendChild(t); setTimeout(function(){ t.remove(); }, 2400);
  }
  function stop(){
    S.token++; S.playing = false; S.active = false;
    if(S.chimeT){ clearTimeout(S.chimeT); S.chimeT = null; }
    try{ synth && synth.cancel(); }catch(_){}
    document.documentElement.classList.remove('msbls-on');
    if(built){ closeFull(); el.mini.classList.remove('on'); }
    announce();
  }

  /* ---------- public ---------- */
  function start(o){
    if(!synth || !window.SpeechSynthesisUtterance){ toast('Listening isn\u2019t supported on this browser'); return; }
    if(S.active && S.meta.key && S.meta.key === o.key){ build(); openFull(); return; }
    var body = o.bodyEl ? extract(o.bodyEl) : (o.text || '');
    if(!body || body.length < 20){ toast('Nothing to read yet'); return; }
    stop(); build();
    var intro = o.title + '.' + (o.author ? ' By ' + o.author + '.' : '');
    S.chunks = chunkText(intro + '\n' + body);
    S.starts = []; var n = 0; S.chunks.forEach(function(c){ S.starts.push(n); n += c.length + 1; }); S.total = n;
    S.idx = 0; S.off = 0; S.meta = o; S.active = true; S.rate = 1;
    [[el.thumb, o.cover || o.avatar], [el.art, o.cover || o.avatar], [el.av, o.avatar || o.cover]].forEach(function(p){
      var im = p[0]; im.style.visibility = 'visible'; im.onerror = function(){ im.style.visibility = 'hidden'; };
      if(p[1]) im.src = p[1]; else { im.removeAttribute('src'); im.style.visibility = 'hidden'; }
    });
    el.bg.style.backgroundImage = (o.cover || o.avatar) ? 'url("' + (o.cover || o.avatar).replace(/"/g, '%22') + '")' : 'none';
    [el.mauthor, el.who].forEach(function(n){ if(o.authorUid) n.setAttribute('data-badge-uid', o.authorUid); else n.removeAttribute('data-badge-uid'); });
    el.mtitle.textContent = o.title; el.mauthor.textContent = o.author || ''; el.who.textContent = o.author || ''; el.ftitle.textContent = o.title;
    el.mpp.removeAttribute('data-s');
    if(window.MSBCreatorBadge) MSBCreatorBadge.refresh(document);
    tintFrom(o.cover || o.avatar); if(el.full) el.full.style.background = '';
    pickVoice();
    // iPhone only lets speech start from a tap: "unlock" it now with a silent word, then chime, then begin.
    try{ var u0 = new SpeechSynthesisUtterance(' '); u0.volume = 0; synth.speak(u0); }catch(_){}
    S.playing = true; el.mini.classList.add('on'); document.documentElement.classList.add('msbls-on'); paint();
    var tok = S.token;
    chime(function(){ if(tok !== S.token || !S.playing) return; speakFrom(0, 0); });
  }
  window.MSBListen = { start: start, stop: stop, open: function(){ if(S.active){ build(); openFull(); } }, isActive: function(){ return S.active; }, _state: S };
})();
