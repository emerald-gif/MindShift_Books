/* MindShift Books — "Listen to this article".
   Plays a short podcast-style jingle (made in code), then a natural-voice recording of the article — recorded once on the
   server (server/listen-audio.js) and shared with everyone. If there's no recording and none can be made, it falls back to
   the phone's own voice. A mini player pill sits at the bottom; tapping it opens the full-screen player.

   MSBListen.start({ key, title, author, avatar, cover, bodyEl })   — call from a tap (iPhone needs that)
   MSBListen.stop()
*/
(function(){
  if(window.MSBListen) return;
  var synth = window.speechSynthesis;
  var CPS = 15;                              // spoken characters per second at 1x (used for the time estimates)
  var RATES = [0.8, 1, 1.25, 1.5, 2];
  var S = { active:false, playing:false, chunks:[], gaps:[], starts:[], total:0, idx:0, off:0, rate:1, token:0, meta:{}, voice:null, full:false,
            mode:'pending', phase:'jingle', srv:null, genState:'none', lookupDone:false, jingleDone:false, genT:null };
  var el = {}, built = false, A = null;      // A = the one <audio> element (jingle + natural-voice recording)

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
      if(/^H[1-6]$/.test(t)){ var hx = (n.textContent || '').trim(); if(hx) out.push('\n' + (/[.!?\u2026:]$/.test(hx) ? hx : hx + '.') + '\n'); return; }
      var blk = BLOCK.test(t); if(blk) out.push('\n');
      for(var c = n.firstChild; c; c = c.nextSibling) walk(c);
      if(blk) out.push('\n');
    })(root);
    return out.join('').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/&/g, ' and ').replace(/https?:\/\/\S+/g, ' link ').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }
  function chunkText(t){
    var out = [], gaps = [];
    t.split(/\n+/).forEach(function(p){
      p = p.trim(); if(!p) return;
      var sents = p.match(/[^.!?\u2026]+(?:[.!?\u2026]+["'\u201d\u2019)\]]*|$)\s*/g) || [p];
      var cur = '';
      sents.forEach(function(s){
        if(cur && (cur + s).length > 200){ out.push(cur.trim()); gaps.push(0); cur = ''; }
        while(s.length > 240){
          var cut = s.lastIndexOf(' ', 220); if(cut < 80) cut = 220;
          out.push((cur + s.slice(0, cut)).trim()); gaps.push(0); cur = ''; s = s.slice(cut);
        }
        cur += s;
      });
      if(cur.trim()){ out.push(cur.trim()); gaps.push(480); }     // end of a paragraph: take a breath
    });
    return { chunks: out, gaps: gaps };
  }

  /* ---------- voice ---------- */
  function pickVoice(){
    if(!synth) return;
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

  /* ---------- intro jingle (made in code — no file needed) ---------- */
  var jingleURL = null;
  function makeJingle(){
    if(jingleURL) return jingleURL;
    var sr = 32000, dur = 4.2, n = Math.floor(sr * dur), o = new Float32Array(n), TAU = Math.PI * 2;
    function env(t, a, d){ return t < 0 ? 0 : (t < a ? t / a : Math.exp(-(t - a) / d)); }
    function tone(t0, f, len, amp, kind, dec){                    // a plucked / bell-ish note
      var i0 = Math.floor(t0 * sr), i1 = Math.min(n, Math.floor((t0 + len) * sr));
      for(var i = i0; i < i1; i++){
        var t = i / sr - t0, e = env(t, 0.008, dec) * amp, ph = TAU * f * t, v;
        if(kind === 'bell') v = Math.sin(ph) + 0.45 * Math.sin(ph * 2.76) * Math.exp(-t * 4) + 0.25 * Math.sin(ph * 5.4) * Math.exp(-t * 7);
        else v = Math.sin(ph) * 0.8 + Math.sin(ph * 2) * 0.18 + Math.sin(ph * 3) * 0.06;
        o[i] += v * e;
      }
    }
    function pad(t0, f, len, amp){                                // slow warm pad note
      var i0 = Math.floor(t0 * sr), i1 = Math.min(n, Math.floor((t0 + len) * sr));
      for(var i = i0; i < i1; i++){
        var t = i / sr - t0, e = Math.min(1, t / 0.6) * Math.min(1, (len - t) / 0.7) * amp;
        o[i] += (Math.sin(TAU * f * t) + 0.5 * Math.sin(TAU * f * 1.003 * t) + 0.25 * Math.sin(TAU * f * 2 * t)) * e;
      }
    }
    function kick(t0, amp){
      var i0 = Math.floor(t0 * sr), i1 = Math.min(n, i0 + Math.floor(0.22 * sr)), ph = 0;
      for(var i = i0; i < i1; i++){ var t = i / sr - t0; ph += TAU * (46 + 90 * Math.exp(-t * 30)) / sr; o[i] += Math.sin(ph) * Math.exp(-t * 16) * amp; }
    }
    // riser: filtered noise swelling in
    var lp = 0, seed = 7;
    for(var i = 0; i < Math.floor(0.95 * sr); i++){
      seed = (seed * 1664525 + 1013904223) >>> 0; var w = (seed / 4294967296) * 2 - 1, t = i / sr;
      lp += (w - lp) * (0.02 + 0.5 * (t / 0.95)); o[i] += lp * Math.pow(t / 0.95, 2) * 0.28;
    }
    // chords: Cmaj9 → Gadd → Cmaj
    [[130.81, 0.25, 2.2], [196, 0.25, 2.2], [329.63, 0.25, 2.2], [493.88, 0.25, 2.2]].forEach(function(x){ pad(x[1], x[0], x[2], 0.07); });
    [[98, 2.3, 1.9], [196, 2.3, 1.9], [293.66, 2.3, 1.9], [392, 2.3, 1.9]].forEach(function(x){ pad(x[1], x[0], x[2], 0.06); });
    tone(0.9, 65.41, 1.5, 0.34, 'pluck', 0.9); tone(2.35, 49, 1.8, 0.34, 'pluck', 1.1);     // bass C2 → G1
    // pulse
    [0.95, 1.45, 1.95, 2.45].forEach(function(t, k){ kick(t, k === 3 ? 0.42 : 0.3); });
    // rising arpeggio: C E G B D … then a bell resolve
    var arp = [523.25, 659.25, 783.99, 987.77, 1174.66, 987.77, 783.99, 1046.5];
    arp.forEach(function(f, k){ tone(0.95 + k * 0.25, f, 0.9, 0.13, 'pluck', 0.28); });
    tone(2.95, 1046.5, 1.6, 0.2, 'bell', 0.7); tone(2.95, 1567.98, 1.4, 0.1, 'bell', 0.6); tone(3.0, 523.25, 1.4, 0.14, 'bell', 0.8);
    // echo for space
    var d1 = Math.floor(0.26 * sr), d2 = Math.floor(0.39 * sr);
    for(var j = n - 1; j >= 0; j--){ var v = o[j]; if(j >= d1) v += o[j - d1] * 0.34; if(j >= d2) v += o[j - d2] * 0.2; o[j] = v; }
    // normalise, fade the tail
    var pk = 0; for(var k2 = 0; k2 < n; k2++){ var a2 = Math.abs(o[k2]); if(a2 > pk) pk = a2; }
    var g = pk ? 0.8 / pk : 1, fadeN = Math.floor(0.5 * sr), pcm = new Int16Array(n);
    for(var m = 0; m < n; m++){ var f2 = m > n - fadeN ? (n - m) / fadeN : 1; pcm[m] = Math.max(-1, Math.min(1, o[m] * g * f2)) * 32767; }
    var buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    function ws(off, str){ for(var q = 0; q < str.length; q++) dv.setUint8(off + q, str.charCodeAt(q)); }
    ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE'); ws(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); ws(36, 'data'); dv.setUint32(40, n * 2, true);
    for(var z = 0; z < n; z++) dv.setInt16(44 + z * 2, pcm[z], true);
    jingleURL = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    return jingleURL;
  }

  /* ---------- the audio element ---------- */
  function ensureAudio(){
    if(A) return A;
    A = new Audio(); A.preload = 'auto'; A.setAttribute('playsinline', ''); A.style.display = 'none';
    try{ document.body.appendChild(A); }catch(_){}
    A.addEventListener('timeupdate', function(){ if(S.mode === 'audio') paint(); });
    A.addEventListener('durationchange', function(){ paint(); });
    A.addEventListener('ended', function(){
      if(S.phase === 'jingle'){ S.jingleDone = true; maybeBegin(); return; }
      if(S.mode === 'audio'){ S.playing = false; A.currentTime = 0; paint(); }
    });
    A.addEventListener('play', function(){ if(S.active && !S.playing){ S.playing = true; paint(); } });          // e.g. lock-screen play
    A.addEventListener('pause', function(){ if(S.active && S.playing && !A.ended){ S.playing = false; paint(); } }); // e.g. lock-screen pause
    A.addEventListener('error', function(){
      if(S.mode === 'audio' && S.active){ toast('Switched to your phone\u2019s voice'); var at = Math.max(0, S.total * (A.currentTime / (A.duration || 1))); startVoiceMode(at); }
    });
    return A;
  }
  function mediaSession(){
    try{
      if(!('mediaSession' in navigator)) return;
      var abs = function(u){ try{ return u ? new URL(u, location.href).href : ''; }catch(_){ return ''; } };
      var cv = abs(S.meta.cover || S.meta.avatar);
      navigator.mediaSession.metadata = new MediaMetadata({ title: S.meta.title || '', artist: S.meta.author || 'MindShift Books', album: 'MindShift Books', artwork: cv ? [{ src: cv, sizes: '512x512' }] : [] });
      var h = function(k, fn){ try{ navigator.mediaSession.setActionHandler(k, fn); }catch(_){} };
      h('play', function(){ play(); }); h('pause', function(){ pause(); });
      h('seekbackward', function(){ seekBy(-10); }); h('seekforward', function(){ seekBy(30); });
      h('seekto', function(d){ if(S.mode === 'audio' && d && typeof d.seekTime === 'number'){ A.currentTime = d.seekTime; paint(); } });
      h('stop', function(){ stop(); });
    }catch(_){}
  }

  /* ---------- flow: jingle → natural recording (or phone voice as the backup) ---------- */
  function maybeBegin(){
    if(S.mode !== 'pending' || !S.jingleDone || !S.active) return;
    if(S.srv){ startAudioMode(); return; }
    if(!S.lookupDone || S.genState === 'working'){ S.phase = 'prep'; paint(); return; }   // called again when the lookup/recording finishes
    startVoiceMode(0);
  }
  function startAudioMode(){
    S.mode = 'audio'; S.phase = 'main';
    if(S.genT){ clearTimeout(S.genT); S.genT = null; }
    A.src = S.srv.url; A.playbackRate = RATES[S.rate] || 1;
    if(S.playing) A.play().catch(function(){ S.playing = false; paint(); });
    mediaSession(); paint();
  }
  function startVoiceMode(atChars){
    if(S.genT){ clearTimeout(S.genT); S.genT = null; }
    try{ if(A){ A.pause(); } }catch(_){}
    if(!synth || !window.SpeechSynthesisUtterance){ toast('Audio isn\u2019t available on this phone'); stop(); return; }
    S.mode = 'voice'; S.phase = 'main';
    var i = atChars ? findChunk(atChars) : 0; S.idx = i; S.off = 0;
    if(S.playing) speakFrom(i, 0); else paint();
  }
  function lookup(o){
    var tok = S.token, id = o.articleId;
    var done = function(){ if(tok !== S.token) return; S.lookupDone = true; maybeBegin(); };
    if(!id || !window.fetch){ S.genState = 'none'; done(); return; }
    fetch('/api/listen/' + encodeURIComponent(id)).then(function(r){ return r.json(); }).then(function(j){
      if(tok !== S.token) return;
      if(j && j.ready && j.url){ S.srv = { url: j.url }; S.genState = 'done'; done(); return; }
      if(j && j.available && o.getToken){
        S.genState = 'working'; S.lookupDone = true;
        S.genT = setTimeout(function(){ if(tok === S.token && S.genState === 'working'){ S.genState = 'done'; maybeBegin(); } }, 45000);   // never wait forever
        o.getToken().then(function(tk){
          if(!tk) throw new Error('no token');
          return fetch('/api/listen/' + encodeURIComponent(id), { method: 'POST', headers: { Authorization: 'Bearer ' + tk } }).then(function(r){ return r.json(); });
        }).then(function(g){
          if(tok !== S.token || S.genState !== 'working') return;
          if(g && g.ok && g.url) S.srv = { url: g.url };
          S.genState = 'done'; maybeBegin();
        }).catch(function(){ if(tok !== S.token) return; S.genState = 'done'; maybeBegin(); });
        return;
      }
      S.genState = 'none'; done();
    }).catch(function(){ if(tok !== S.token) return; S.genState = 'none'; done(); });
  }

  /* ---------- phone-voice engine (the backup) ---------- */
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
      var next = function(){ if(tok !== S.token) return; setTimeout(function(){ if(tok !== S.token) return; speakFrom(i + 1, 0); }, S.gaps[i] || 0); };
      u.onend = next;
      u.onerror = function(e){ if(tok !== S.token) return; if(e && (e.error === 'interrupted' || e.error === 'canceled')) return; next(); };
      synth.speak(u); paint();
    }, 50);
  }
  function finish(){ S.playing = false; S.idx = 0; S.off = 0; S.token++; paint(); }
  function findChunk(pos){
    var lo = 0, hi = S.starts.length - 1;
    while(lo < hi){ var mid = (lo + hi + 1) >> 1; if(S.starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo;
  }

  /* ---------- controls (work for both engines) ---------- */
  function play(){
    S.playing = true;
    if(S.mode === 'voice'){ speakFrom(S.idx, S.off); }
    else if(S.mode === 'audio'){ A.play().catch(function(){ S.playing = false; paint(); }); }
    else if(S.phase === 'jingle' && A){ A.play().catch(function(){}); }
    paint();
  }
  function pause(){
    S.playing = false;
    if(S.mode === 'voice'){ S.token++; try{ synth.cancel(); }catch(_){} }
    else if(A){ A.pause(); }
    paint();
  }
  function seekFrac(f){
    f = Math.max(0, Math.min(0.999, f));
    if(S.mode === 'audio'){ if(isFinite(A.duration)){ A.currentTime = f * A.duration; paint(); } }
    else if(S.mode === 'voice'){ var i = findChunk(f * S.total); S.idx = i; S.off = 0; if(S.playing) speakFrom(i, 0); else paint(); }
  }
  function seekBy(secs){
    if(S.mode === 'audio'){ if(isFinite(A.duration)){ A.currentTime = Math.max(0, Math.min(A.duration - 0.2, A.currentTime + secs)); paint(); } }
    else if(S.mode === 'voice'){ seekFrac((posChars() + secs * CPS * rateVal()) / S.total); }
  }
  function setRate(){
    S.rate = (S.rate + 1) % RATES.length;
    if(S.mode === 'audio'){ A.playbackRate = RATES[S.rate]; paint(); }
    else if(S.mode === 'voice'){ if(S.playing) speakFrom(S.idx, S.off); else paint(); }
    else paint();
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
'.msbls-hint{display:none;align-items:center;gap:4px;font-size:12.5px;font-weight:700;color:#4f46e5;white-space:nowrap}' +
'.msbls-hint svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;animation:msbls-up 1.2s ease-in-out infinite}' +
'.msbls-mini.hinting .msbls-hint{display:flex}' +
'.msbls-mini.hinting .msbls-by{display:none}' +
'@keyframes msbls-up{0%,100%{transform:translateY(2px)}50%{transform:translateY(-2px)}}' +
'@media (prefers-reduced-motion:reduce){.msbls-hint svg{animation:none}}' +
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
'.msbls-who .msbls-av{pointer-events:none;-webkit-user-drag:none;width:32px;height:32px;border-radius:50%;object-fit:cover;background:rgba(255,255,255,.1);background-clip:padding-box;border:1px solid rgba(255,255,255,.25)}' +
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
    m.innerHTML = '<img class="msbls-thumb" alt=""><div class="msbls-meta"><b></b><div class="msbls-by"><span></span></div>' +
      '<div class="msbls-hint">Tap to open player <svg viewBox="0 0 24 24"><polyline points="6 15 12 9 18 15"/></svg></div></div>' +
      '<button class="msbls-ib msbls-mpp" type="button" aria-label="Play or pause"></button>' +
      '<button class="msbls-ib msbls-mx" type="button" aria-label="Close player">' + ICON.close + '</button><div class="msbls-hair"></div>';
    var f = document.createElement('div'); f.className = 'msbls-full';
    f.innerHTML = '<div class="msbls-bg"></div><div class="msbls-shade"></div><div class="msbls-in">' +
      '<div class="msbls-grab"></div><div class="msbls-top"><button class="msbls-ib msbls-min" type="button" aria-label="Minimise">' + ICON.down + '</button><em>Now listening</em><i></i></div>' +
      '<div class="msbls-art"><img alt=""></div>' +
      '<div class="msbls-ctl"><button class="sk msbls-b10" type="button" aria-label="Back 10 seconds">' + ICON.back + '</button>' +
      '<button class="pp msbls-fpp" type="button" aria-label="Play or pause"></button>' +
      '<button class="sk msbls-f30" type="button" aria-label="Forward 30 seconds">' + ICON.fwd + '</button></div>' +
      '<div class="msbls-who"><img class="msbls-av" alt=""><span></span></div><div class="msbls-title"></div>' +
      '<div class="msbls-track"><div class="msbls-fill"></div><div class="msbls-knob"></div></div><div class="msbls-times"><span class="msbls-el">0:00</span><span class="msbls-tt">0:00</span></div>' +
      '<div class="msbls-row"><button class="msbls-pill msbls-spd" type="button" aria-label="Playback speed">1x</button>' +
      '<button class="msbls-ib msbls-stop" type="button" aria-label="Stop and close">' + ICON.close + '</button></div></div>';
    document.body.appendChild(m); document.body.appendChild(f);
    el.mini = m; el.full = f;
    var q = function(r, s){ return r.querySelector(s); };
    el.thumb = q(m, '.msbls-thumb'); el.mtitle = q(m, '.msbls-meta b'); el.mauthor = q(m, '.msbls-by span');
    el.mpp = q(m, '.msbls-mpp'); el.hair = q(m, '.msbls-hair');
    el.bg = q(f, '.msbls-bg'); el.art = q(f, '.msbls-art img'); el.fpp = q(f, '.msbls-fpp');
    el.av = q(f, '.msbls-av'); el.who = q(f, '.msbls-who span'); el.ftitle = q(f, '.msbls-title');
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
    el.track.addEventListener('pointerup', function(e){ if(!drag) return; drag = false; seekFrac(at(e)); });
    el.track.addEventListener('pointercancel', function(){ drag = false; paint(); });
    el._dragging = function(){ return drag; };

    // iPhone stops speech when the app/tab goes to the background — keep the buttons honest
    document.addEventListener('visibilitychange', function(){ if(document.hidden && S.playing && S.mode === 'voice') pause(); });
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
    var rv = rateVal(), pos, tot, pct;
    if(S.mode === 'audio'){ var d = A.duration; tot = (isFinite(d) && d > 0) ? d : S.total / CPS; pos = A.currentTime || 0; pct = tot ? Math.min(100, pos / tot * 100) : 0; }
    else if(S.mode === 'voice'){ tot = S.total / (CPS * rv); pos = posChars() / (CPS * rv); pct = S.total ? Math.min(100, posChars() / S.total * 100) : 0; }
    else { tot = S.total / (CPS * rv); pos = 0; pct = 0; }
    var ic = S.playing ? ICON.pause : ICON.play;
    if(el.mpp.getAttribute('data-s') !== String(S.playing)){ el.mpp.innerHTML = ic; el.fpp.innerHTML = ic; el.mpp.setAttribute('data-s', S.playing); }
    el.hair.style.width = pct + '%';
    if(!el._dragging()){ el.fill.style.width = pct + '%'; el.knob.style.left = pct + '%'; }
    el.full.classList.toggle('paused', !S.playing);
    el.el.textContent = S.phase === 'prep' ? 'Preparing audio\u2026' : fmt(pos); el.tt.textContent = fmt(tot);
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
  var SEEN = 'msbls-opened';
  function seenFull(){ try{ return localStorage.getItem(SEEN) === '1'; }catch(_){ return false; } }
  function openFull(auto){ if(!built) return; S.full = true; if(auto){ el.mini.classList.add('hinting'); } else { el.mini.classList.remove('hinting'); try{ localStorage.setItem(SEEN, '1'); }catch(_){} } el.full.classList.add('on'); document.documentElement.style.overflow = 'hidden'; setBar(S.tint || '#1b1520'); paint(); }
  function closeFull(){ S.full = false; el.full.classList.remove('on'); document.documentElement.style.overflow = ''; restoreBar(); }
  function toast(msg){
    var t = document.createElement('div'); t.className = 'msbls-toast'; t.textContent = msg;
    if(!built) css(); document.body.appendChild(t); setTimeout(function(){ t.remove(); }, 2400);
  }
  function stop(){
    S.token++; S.playing = false; S.active = false;
    if(S.genT){ clearTimeout(S.genT); S.genT = null; }
    try{ synth && synth.cancel(); }catch(_){}
    try{ if(A){ A.pause(); A.removeAttribute('src'); A.load(); } }catch(_){}
    try{ if('mediaSession' in navigator){ navigator.mediaSession.metadata = null; } }catch(_){}
    document.documentElement.classList.remove('msbls-on');
    if(built){ closeFull(); el.mini.classList.remove('on'); }
    announce();
  }

  /* ---------- public ---------- */
  function start(o){
    if(!(window.Audio) && (!synth || !window.SpeechSynthesisUtterance)){ toast('Listening isn\u2019t supported on this browser'); return; }
    if(S.active && S.meta.key && S.meta.key === o.key){ build(); openFull(); return; }
    var body = o.bodyEl ? extract(o.bodyEl) : (o.text || '');
    if(!body || body.length < 20){ toast('Nothing to read yet'); return; }
    stop(); build();
    var intro = o.title + '.' + (o.author ? ' By ' + o.author + '.' : '');
    var ck = chunkText(intro + '\n' + body); S.chunks = ck.chunks; S.gaps = ck.gaps;
    S.starts = []; var n = 0; S.chunks.forEach(function(c){ S.starts.push(n); n += c.length + 1; }); S.total = n;
    S.idx = 0; S.off = 0; S.meta = o; S.active = true; S.rate = 1;
    S.mode = 'pending'; S.phase = 'jingle'; S.srv = null; S.genState = 'none'; S.lookupDone = false; S.jingleDone = false;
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
    // iPhone only lets sound start from a tap: unlock the speech engine with a silent word, and start the jingle on the audio element right now.
    try{ var u0 = new SpeechSynthesisUtterance(' '); u0.volume = 0; synth.speak(u0); }catch(_){}
    S.playing = true; el.mini.classList.add('on'); el.mini.classList.toggle('hinting', !seenFull()); document.documentElement.classList.add('msbls-on'); paint();
    var au = ensureAudio(); au.playbackRate = 1;
    try{ au.src = makeJingle(); var pr = au.play(); if(pr && pr.catch) pr.catch(function(){ S.jingleDone = true; maybeBegin(); }); }
    catch(_){ S.jingleDone = true; }
    lookup(o);                    // meanwhile: is a natural recording ready? (or can we make one?)
  }
  window.MSBListen = { start: start, stop: stop, open: function(auto){ if(S.active){ build(); openFull(auto === true); } }, isActive: function(){ return S.active; }, _state: S };
})();
