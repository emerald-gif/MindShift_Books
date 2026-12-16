/* MindShift Books — full-screen reels viewer (feed, profile pages, post page).
   MSBReels.open(startId, cfg)
     cfg.lookup(id)  -> item {id, videoUrl, thumbnailUrl, text, author, avatar, authorUid, isMindshift, commentsOff}
     cfg.items       -> optional ready-made item list (skips scanning the page for .pcard-video-el)
     cfg.isLiked(id) -> boolean            (used when cfg.getState is absent; counts are mirrored from #lc-/#pcc- on the page)
     cfg.getState(id)-> {liked, likes, comments}   optional, for pages without feed cards
     cfg.onActive(id)-> optional, called when a reel becomes the visible one
     cfg.like / comment / link / openPost (id)    cfg.author(item)                                              */
(function(){
  if(window.MSBReels) return;

  var css = `
#msbReels{position:fixed;inset:0;z-index:99999;background:#000;display:none;color:#fff;
  font-family:inherit;-webkit-user-select:none;user-select:none}
#msbReels.open{display:block}
/* iOS Safari's floating toolbar sits below the fixed layer, so the page used to show through there.
   The black layer now reaches 160px past the bottom edge, and the page behind goes black and stops scrolling. */
html.msb-reels-open,html.msb-reels-open body{background:#000 !important;overflow:hidden !important;overscroll-behavior:none}
html.msb-reels-open body{background:transparent !important}
#msbReels{inset:auto;top:0;left:0;right:0;bottom:-160px}
#msbReels *{-webkit-tap-highlight-color:transparent}
#msbReels .rl-scroller{position:absolute;top:0;left:0;right:0;height:100vh;height:100dvh;overflow-y:scroll;scroll-snap-type:y mandatory;overscroll-behavior:contain;
  -webkit-overflow-scrolling:touch;scrollbar-width:none}
#msbReels .rl-scroller::-webkit-scrollbar{display:none}
#msbReels .rl-slide{position:relative;height:100vh;height:100dvh;width:100%;scroll-snap-align:start;scroll-snap-stop:always;background:#000;overflow:hidden}
#msbReels .rl-frame{position:relative;height:100%;max-width:520px;margin:0 auto;overflow:hidden}
#msbReels video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
#msbReels video.fill{object-fit:cover}
#msbReels .rl-tap{position:absolute;inset:0;z-index:1;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
#msbReels .rl-ff{position:absolute;top:calc(max(12px,env(safe-area-inset-top)) + 58px);left:50%;transform:translateX(-50%);z-index:6;display:none;align-items:center;gap:6px;padding:7px 14px;border-radius:99px;background:rgba(20,20,26,.6);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#fff;font-weight:800;font-size:13px;pointer-events:none}
#msbReels .rl-ff svg{width:14px;height:14px;fill:#fff}
#msbReels .rl-slide.ff .rl-ff{display:flex}
#msbReels .rl-mute{flex:none;width:34px;height:34px;margin-left:-6px;border:none;background:none;color:#fff;padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer;filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
#msbReels .rl-mute svg{width:22px;height:22px}
#msbReels .rl-mute:active{transform:scale(.9)}
/* menu sheet */
#msbReels .rl-mn-bg{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.35);opacity:0;pointer-events:none;transition:opacity .2s}
#msbReels .rl-mn{position:fixed;left:8px;right:8px;bottom:8px;max-height:calc(100dvh - 90px);overflow-y:auto;overscroll-behavior:contain;visibility:hidden;pointer-events:none;max-width:500px;margin:0 auto;z-index:41;background:var(--c-bg,#fff);color:var(--txt,#0f172a);border-radius:28px;padding:18px 18px max(10px,env(safe-area-inset-bottom));transform:translateY(calc(100% + 40px));transition:transform .3s cubic-bezier(.32,.72,0,1),visibility 0s .3s}
#msbReels.mn-open .rl-mn-bg{opacity:1;pointer-events:auto}
#msbReels.mn-open .rl-mn{transform:none;visibility:visible;pointer-events:auto;transition:transform .3s cubic-bezier(.32,.72,0,1),visibility 0s;box-shadow:0 -10px 40px rgba(0,0,0,.35)}
#msbReels.mn-open .rl-scroller{overflow-y:hidden;touch-action:none}
#msbReels .rl-mn-sp{display:flex;background:var(--c-surface,#f1f5f9);border-radius:99px;padding:3px;margin-bottom:8px}
#msbReels .rl-mn-sp button{flex:1;height:38px;border:none;background:none;border-radius:99px;font-weight:600;font-size:14px;font-family:inherit;color:inherit;cursor:pointer}
#msbReels .rl-mn-sp button.on{background:var(--c-bg,#fff);box-shadow:0 1px 4px rgba(0,0,0,.12)}
#msbReels .rl-mn-row{display:flex;align-items:center;gap:16px;width:100%;padding:14px 4px;border:none;background:none;color:inherit;font-weight:600;font-size:16px;font-family:inherit;text-align:left;cursor:pointer}
#msbReels .rl-mn-row svg{width:22px;height:22px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#msbReels .rl-mn-row span{flex:1}
#msbReels .rl-mn-tg{width:46px;height:28px;border-radius:99px;background:#cbd5e1;position:relative;transition:background .2s;flex:none}
#msbReels .rl-mn-tg::after{content:'';position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:transform .2s}
#msbReels .rl-mn-tg.on{background:#10b981}
#msbReels .rl-mn-tg.on::after{transform:translateX(18px)}
#msbReels .rl-pause{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) scale(.8);width:76px;height:76px;border-radius:50%;
  background:rgba(0,0,0,.5);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;
  z-index:2;pointer-events:none;opacity:0;transition:opacity .18s,transform .18s}
#msbReels .rl-slide.paused .rl-pause{opacity:1;transform:translate(-50%,-50%) scale(1)}
#msbReels .rl-pause svg{width:32px;height:32px;fill:#fff;margin-left:4px}
#msbReels .rl-spin{position:absolute;top:50%;left:50%;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;
  border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:rlspin .8s linear infinite;z-index:2;pointer-events:none;display:none}
#msbReels .rl-slide.buffering .rl-spin{display:block}
@keyframes rlspin{to{transform:rotate(360deg)}}
#msbReels .rl-err{position:absolute;top:50%;left:0;right:0;transform:translateY(-50%);text-align:center;font-size:14px;font-weight:600;
  color:rgba(255,255,255,.85);z-index:2;display:none;padding:0 30px;pointer-events:none}
#msbReels .rl-slide.failed .rl-err{display:block}
#msbReels .rl-burst{position:absolute;width:96px;height:96px;margin:-48px 0 0 -48px;z-index:3;pointer-events:none;
  animation:rlburst .8s ease-out forwards}
#msbReels .rl-burst svg{width:100%;height:100%;fill:#ef4444;stroke:#ef4444;stroke-width:1;filter:drop-shadow(0 4px 14px rgba(0,0,0,.45))}
@keyframes rlburst{0%{transform:scale(.3);opacity:0}25%{transform:scale(1.15);opacity:1}55%{transform:scale(1);opacity:1}100%{transform:scale(1.1) translateY(-30px);opacity:0}}

/* top bar */
#msbReels .rl-top{position:absolute;top:0;left:0;right:0;z-index:6;pointer-events:none;
  background:linear-gradient(to bottom,rgba(0,0,0,.55),transparent);height:96px}
#msbReels .rl-top-in{max-width:520px;margin:0 auto;padding:max(12px,env(safe-area-inset-top)) 12px 0;display:flex;align-items:center;gap:10px}
#msbReels .rl-chip{pointer-events:auto;min-width:42px;height:42px;border-radius:21px;padding:0 12px;border:none;color:#fff;cursor:pointer;
  background:rgba(20,20,26,.5);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;
  font-weight:800;font-size:14px;font-family:inherit}
#msbReels .rl-chip:active{transform:scale(.94)}
#msbReels .rl-chip svg{width:22px;height:22px}
#msbReels .rl-sp{flex:1}

/* right rail */
#msbReels .rl-rail{position:absolute;right:10px;bottom:calc(max(18px,env(safe-area-inset-bottom)) + 74px);z-index:4;
  display:flex;flex-direction:column;gap:14px;align-items:center}
#msbReels .rl-act{background:none;border:none;color:#fff;display:flex;flex-direction:column;align-items:center;gap:4px;
  font-size:12px;font-weight:700;cursor:pointer;font-family:inherit;text-shadow:0 1px 3px rgba(0,0,0,.6)}
#msbReels .rl-ic{width:48px;height:48px;border-radius:50%;background:rgba(20,20,26,.5);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  display:flex;align-items:center;justify-content:center;transition:transform .12s}
#msbReels .rl-act:active .rl-ic{transform:scale(.9)}
#msbReels .rl-ic svg{width:24px;height:24px;fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#msbReels .rl-act.liked .rl-ic svg{fill:#ef4444;stroke:#ef4444;animation:rlpop .3s ease}
@keyframes rlpop{0%{transform:scale(.7)}60%{transform:scale(1.3)}100%{transform:scale(1)}}
#msbReels .rl-act span{min-height:14px;line-height:14px}

/* bottom: author + caption + scrubber */
#msbReels .rl-info{position:absolute;left:0;right:76px;bottom:0;z-index:3;
  padding:90px 16px calc(max(18px,env(safe-area-inset-bottom)) + 44px);
  background:linear-gradient(to top,rgba(0,0,0,.78) 25%,transparent)}
/* end-of-videos screen */
#msbReels .rl-end{display:flex;align-items:center;justify-content:center;background:radial-gradient(60% 45% at 50% 38%,rgba(91,75,255,.28),#000 70%)}
#msbReels .rl-end-in{max-width:320px;padding:0 28px;text-align:center}
#msbReels .rl-end-ic{width:68px;height:68px;border-radius:50%;margin:0 auto 20px;display:grid;place-items:center;background:linear-gradient(135deg,#5b4bff,#14c8e8);box-shadow:0 16px 36px -12px rgba(91,75,255,.7)}
#msbReels .rl-end-ic svg{width:30px;height:30px;fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
#msbReels .rl-end h3{font-size:22px;font-weight:800;letter-spacing:-.02em;margin:0 0 8px}
#msbReels .rl-end p{font-size:14.5px;line-height:1.55;color:rgba(255,255,255,.7);margin:0 0 26px}
#msbReels .rl-end-btn{display:block;width:100%;border:0;border-radius:999px;padding:15px 20px;font:inherit;font-weight:800;font-size:15px;color:#fff;background:linear-gradient(100deg,#5b4bff,#14c8e8);cursor:pointer}
#msbReels .rl-end-link{display:block;width:100%;margin-top:10px;border:0;background:none;padding:12px;font:inherit;font-weight:700;font-size:14px;color:rgba(255,255,255,.75);cursor:pointer}
/* "Swipe up for the next video" — shown under the creator until the viewer has swiped (a few times, ever) */
#msbReels .rl-swipe{display:none;flex-direction:column;align-items:flex-start;gap:3px;margin-top:10px;font-size:14px;font-weight:600;color:rgba(255,255,255,.8);text-shadow:0 1px 3px rgba(0,0,0,.55);pointer-events:none}
#msbReels.hint-on .rl-slide.has-next .rl-swipe{display:flex}
#msbReels .rl-swipe svg{width:18px;height:18px;fill:none;stroke:#fff;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round;animation:rlup 1.5s ease-in-out infinite}
@keyframes rlup{0%,100%{transform:translateY(3px);opacity:.45}50%{transform:translateY(-4px);opacity:1}}
#msbReels .rl-info.expanded{background:linear-gradient(to top,rgba(0,0,0,.9) 65%,transparent)}
#msbReels .rl-author{display:inline-flex;align-items:center;gap:10px;font-weight:800;font-size:15px;cursor:pointer;max-width:100%}
#msbReels .rl-author img{width:38px;height:38px;border-radius:50%;object-fit:cover;background:#4f46e5;border:2px solid rgba(255,255,255,.85);flex:none}
#msbReels .rl-author span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#msbReels .rl-cap{margin-top:10px;font-size:14.5px;line-height:1.45;white-space:pre-wrap;word-break:break-word;max-height:2.9em;overflow:hidden}
#msbReels .rl-cap.has-more:not(.open){-webkit-mask-image:linear-gradient(to bottom,#000 35%,transparent 100%);mask-image:linear-gradient(to bottom,#000 35%,transparent 100%);cursor:pointer}
#msbReels .rl-cap.open{max-height:36vh;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch;padding-right:4px}
#msbReels .rl-more{display:none;margin-top:2px;background:none;border:none;color:#fff;font-weight:800;font-size:13px;padding:6px 0;cursor:pointer;font-family:inherit;opacity:.92}
#msbReels .rl-more.show{display:inline-block}

#msbReels .rl-scrub{position:absolute;left:0;right:0;bottom:0;z-index:5;padding:0 16px max(14px,env(safe-area-inset-bottom));
  height:calc(34px + max(14px,env(safe-area-inset-bottom)));display:flex;align-items:center;gap:10px;touch-action:none;cursor:pointer}
#msbReels .rl-track{position:relative;flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,.28);transition:height .12s}
#msbReels .rl-scrub.drag .rl-track{height:8px}
#msbReels .rl-fill{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:2px;background:#fff}
#msbReels .rl-knob{position:absolute;top:50%;left:0;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:#fff;
  box-shadow:0 1px 6px rgba(0,0,0,.5);transform:scale(.0);transition:transform .12s}
#msbReels .rl-scrub.drag .rl-knob,#msbReels .rl-slide.paused .rl-knob{transform:scale(1)}
#msbReels .rl-time{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;color:rgba(255,255,255,.9);min-width:74px;text-align:right;text-shadow:0 1px 3px rgba(0,0,0,.6)}

#msbReels .rl-hint{position:fixed;left:50%;bottom:calc(max(18px,env(safe-area-inset-bottom)) + 120px);transform:translateX(-50%);z-index:7;
  background:rgba(20,20,26,.7);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);padding:9px 16px;border-radius:99px;font-size:13px;font-weight:700;
  pointer-events:none;animation:rlhint 3s ease forwards;display:flex;gap:8px;align-items:center}
@keyframes rlhint{0%{opacity:0;transform:translate(-50%,10px)}12%{opacity:1;transform:translate(-50%,0)}80%{opacity:1}100%{opacity:0}}
body.msb-reels-open .toast{z-index:100001!important}
body.msb-reels-open .auth-sheet{z-index:100003!important}
body.msb-reels-open .overlay{z-index:100002!important}
body.msb-reels-open .rp-overlay{z-index:100004!important}
body.msb-reels-open .rp-sheet{z-index:100005!important}
#msbReels .rl-act.reposted .rl-ic svg{stroke:#10b981}
#msbReels .rl-act.reposted{color:#6ee7b7}

#msbReels .rl-arow{display:flex;align-items:center;gap:10px;min-width:0}
#msbReels .rl-arow .rl-author{min-width:0;flex:0 1 auto}
#msbReels .rl-follow{flex:none;height:30px;padding:0 15px;border-radius:99px;border:none;background:#fff;color:#0f172a;font-weight:800;font-size:13px;
  font-family:inherit;cursor:pointer;transition:background .15s,color .15s,transform .1s}
#msbReels .rl-follow:active{transform:scale(.94)}
#msbReels .rl-follow.on{background:rgba(255,255,255,.18);color:#fff;font-weight:700;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.5)}

/* first-time tips */
#msbReels .rl-tips{position:fixed;inset:0;z-index:25;display:flex;align-items:center;justify-content:center;padding:24px;
  background:rgba(0,0,0,.4);animation:rltipin .25s ease}
#msbReels .rl-tips.out{opacity:0;transition:opacity .2s}
@keyframes rltipin{from{opacity:0}to{opacity:1}}
#msbReels .rl-tip-card{width:100%;max-width:310px;background:rgba(24,24,32,.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:16px 16px 14px;animation:rltipcard .3s cubic-bezier(.2,.8,.2,1)}
@keyframes rltipcard{from{transform:translateY(14px) scale(.97)}to{transform:none}}
#msbReels .rl-tip-hd{font-size:15px;font-weight:800;margin-bottom:10px;text-align:center;letter-spacing:.2px}
#msbReels .rl-tip-row{display:flex;align-items:center;gap:12px;padding:7px 2px}
#msbReels .rl-tip-row i{width:38px;height:38px;border-radius:50%;background:rgba(255,255,255,.13);display:flex;align-items:center;justify-content:center;flex:none;font-style:normal}
#msbReels .rl-tip-row i svg{width:20px;height:20px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
#msbReels .rl-tip-row i svg.fillh{fill:#ef4444;stroke:#ef4444;animation:rlpop 1.4s ease infinite}
#msbReels .rl-tip-sp{font-size:12.5px;font-weight:800}
#msbReels .rl-tip-row span{font-size:14px;color:rgba(255,255,255,.82);line-height:1.3}
#msbReels .rl-tip-row b{color:#fff;font-weight:800}
#msbReels .rl-tip-ok{display:block;width:100%;margin-top:10px;padding:11px;border:none;border-radius:12px;background:#fff;color:#0f172a;font-weight:800;font-size:14px;font-family:inherit;cursor:pointer}

/* comments drawer: the video shrinks to the top and the drawer takes a fixed height at the bottom */
#msbReels{--rl-cmt-h:min(64dvh,600px)}
#msbReels .rl-mini{position:absolute;right:12px;bottom:12px;z-index:8;display:flex;gap:10px;opacity:0;pointer-events:none;transition:opacity .2s}
#msbReels.cmt-open .rl-slide.cmt-on .rl-mini{opacity:1;pointer-events:auto}
#msbReels .rl-mini button{width:40px;height:40px;border-radius:50%;border:none;background:rgba(20,20,26,.72);color:#fff;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer}
#msbReels .rl-mini button:active{transform:scale(.92)}
#msbReels .rl-mini svg{width:20px;height:20px}
#msbReels .rl-mini .rl-pp svg{fill:#fff}
#msbReels .rl-frame{transition:height .34s cubic-bezier(.22,1,.36,1)}
#msbReels.cmt-open .rl-slide.cmt-on .rl-frame{height:calc(var(--rl-vh,100dvh) - var(--rl-cmt-h))}
#msbReels.cmt-open .rl-slide.cmt-on video{object-fit:contain}
#msbReels .rl-rail,#msbReels .rl-info,#msbReels .rl-scrub{transition:opacity .22s}
#msbReels.cmt-open .rl-slide.cmt-on .rl-rail,#msbReels.cmt-open .rl-slide.cmt-on .rl-info,#msbReels.cmt-open .rl-slide.cmt-on .rl-scrub{opacity:0;pointer-events:none}
#msbReels.cmt-open .rl-scroller{overflow-y:hidden;touch-action:none}
#msbReels .rl-cmt{position:absolute;left:0;right:0;bottom:var(--rl-drb,160px);height:var(--rl-cmt-h);max-width:520px;margin:0 auto;z-index:30;
  display:flex;flex-direction:column;overflow:hidden;background:var(--c-bg,#fff);color:var(--txt,#0f172a);
  border-radius:20px 20px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.5);
  transform:translateY(105%);visibility:hidden;pointer-events:none;
  transition:transform .34s cubic-bezier(.22,1,.36,1),visibility 0s .34s;will-change:transform}
#msbReels.cmt-open .rl-cmt{transform:translateY(0);visibility:visible;pointer-events:auto;transition:transform .34s cubic-bezier(.22,1,.36,1),visibility 0s}
#msbReels .rl-cmt-head{flex:none;position:relative;padding:8px 14px 11px;text-align:center;touch-action:none;cursor:grab}
#msbReels .rl-cmt-grab{width:38px;height:4px;border-radius:2px;background:var(--c-line,#d1d5db);margin:0 auto 10px}
#msbReels .rl-cmt-title{font-size:15px;font-weight:800;letter-spacing:-.01em}
#msbReels .rl-cmt-title span{font-weight:600;color:var(--mute,#94a3b8);margin-left:4px}
#msbReels .rl-cmt-x{position:absolute;right:12px;top:14px;width:30px;height:30px;border:none;border-radius:50%;background:var(--c-surface,#f1f5f9);
  color:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
#msbReels .rl-cmt-x svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round}
#msbReels .rl-cmt-body{position:relative;flex:1;min-height:0;border-top:1px solid var(--border,#e5e7eb);-webkit-user-select:text;user-select:text}
#msbReels .rl-cmt-frame{position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;opacity:0;transition:opacity .2s}
#msbReels .rl-cmt-frame.ready{opacity:1}
#msbReels .rl-cmt-load{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none}
#msbReels .rl-cmt-load i{width:30px;height:30px;border-radius:50%;border:3px solid var(--c-line,#e5e7eb);border-top-color:#4f46e5;animation:rlspin .8s linear infinite}
#msbReels .rl-cmt-frame.ready + .rl-cmt-load{display:none}

/* Lighter controls: smaller, no heavy circles; creator first, caption second */
#msbReels .rl-chip{min-width:36px;height:36px;border-radius:18px;padding:0 9px}
#msbReels .rl-chip svg{width:20px;height:20px}
#msbReels .rl-rail{gap:12px;right:8px}
#msbReels .rl-ic{width:40px;height:36px;background:none;backdrop-filter:none;-webkit-backdrop-filter:none}
#msbReels .rl-ic svg{width:27px;height:27px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
#msbReels .rl-act{gap:1px;font-size:11.5px;font-weight:600}
#msbReels .rl-info{right:64px;padding-left:14px}
#msbReels .rl-author{font-size:14px;gap:8px}
#msbReels .rl-author img{width:32px;height:32px;border-width:1.5px}
#msbReels .rl-follow{height:26px;padding:0 12px;font-size:12px}
#msbReels .rl-cap{margin-top:8px;font-size:13px;line-height:1.45;color:rgba(255,255,255,.88)}
@media (prefers-reduced-motion:reduce){#msbReels .rl-frame,#msbReels .rl-cmt{transition:none}}
`;
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var I = {
    back:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    heart:'<svg viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>',
    comment:'<svg viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>',
    link:'<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>',
    open:'<svg viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    repost:'<svg viewBox="0 0 24 24"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 014-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>',
    share:'<svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
    play:'<svg viewBox="0 0 24 24"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    up:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>'
  };
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function fmt(t){ t = Math.max(0, Math.floor(t||0)); return Math.floor(t/60)+':'+String(t%60).padStart(2,'0'); }

  var cmtOpen = false, cmtPushed = false, cmtSkipPop = false, cmtId = null, cmtCounts = {}, cmtVV = false;
  var scrollerEl = null, loadingMore = false, exhausted = false, endFlashed = false, prevOv = ['',''], savedY = 0, muted = false, speed = 1, observer = null, pushed = false, syncTimer = null, cfg = null, activeId = null, items = [];
  var SPEEDS = [0.5, 1, 1.25, 1.5, 2], autoAdv = false;
  try{ autoAdv = localStorage.getItem('msb_reels_autoadv') === '1'; }catch(_){}

  var PAUSE = '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
      PLAY = '<svg viewBox="0 0 24 24"><polygon points="7 4 20 12 7 20 7 4"/></svg>';
  function muteIcon(){
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      (muted
        ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>'
        : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 010 7.07"/><path d="M19.07 4.93a10 10 0 010 14.14"/>') + '</svg>';
  }
  function speedLabel(){ return (speed===1?'1':String(speed))+'×'; }

  function slideHtml(p){
    return '<section class="rl-slide buffering" data-id="'+esc(p.id)+'"><div class="rl-frame">'+
      '<video src="'+esc(p.videoUrl)+'" poster="'+esc(p.thumbnailUrl||'')+'" loop playsinline webkit-playsinline preload="metadata"></video>'+
      '<div class="rl-spin"></div><div class="rl-err">Couldn\u2019t load this video</div>'+
      '<div class="rl-tap"></div><div class="rl-pause">'+I.play+'</div>'+
      '<div class="rl-ff">2\u00d7 <svg viewBox="0 0 24 24"><polygon points="3 5 12 12 3 19"/><polygon points="12 5 21 12 12 19"/></svg></div>'+
      '<div class="rl-rail">'+
        '<button class="rl-act" data-a="like" aria-label="Like"><div class="rl-ic">'+I.heart+'</div><span data-c="like"></span></button>'+
        (p.commentsOff ? '' : '<button class="rl-act" data-a="comment" aria-label="Comments"><div class="rl-ic">'+I.comment+'</div><span data-c="comment"></span></button>')+
        (cfg && cfg.repost ? '<button class="rl-act" data-a="repost" aria-label="Repost"><div class="rl-ic">'+I.repost+'</div><span data-c="repost"></span></button>' : '')+
        '<button class="rl-act" data-a="share" aria-label="Share"><div class="rl-ic">'+I.share+'</div><span>Share</span></button>'+
        '<button class="rl-act" data-a="open" aria-label="Open post"><div class="rl-ic">'+I.open+'</div><span>Post</span></button>'+
      '</div>'+
      '<div class="rl-info">'+
        '<div class="rl-arow"><div class="rl-author" data-a="author"><img src="'+esc(p.avatar||'logo.jpg')+'" alt="" onerror="this.style.background=\'linear-gradient(135deg,#4f46e5,#06b6d4)\'"><span>'+esc(p.author||'MindShift Books User')+'</span></div>'+
        (cfg && cfg.followState ? '<button class="rl-follow" data-a="follow" style="display:none"></button>' : '')+'</div>'+
        (p.text ? '<div class="rl-cap">'+esc(p.text)+'</div><button class="rl-more" data-a="more">more</button>' : '')+
        '<div class="rl-swipe"><span>Swipe up for the next video</span><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg></div>'+
      '</div>'+
      '<div class="rl-mini"><button class="rl-mute2" type="button" aria-label="Sound">'+muteIcon()+'</button><button class="rl-pp" type="button" aria-label="Play or pause">'+PAUSE+'</button></div>'+
      '<div class="rl-scrub" data-scrub><button class="rl-mute" type="button" aria-label="Sound">'+muteIcon()+'</button><div class="rl-track"><div class="rl-fill"></div><div class="rl-knob"></div></div><div class="rl-time">0:00 / 0:00</div></div>'+
    '</div></section>';
  }

  function stateOf(id){
    if(cfg.getState){ var s = cfg.getState(id) || {}; return { liked: !!s.liked, likes: s.likes==null?'':s.likes, comments: s.comments==null?'':s.comments, reposts: s.reposts==null?'':s.reposts, reposted: !!s.reposted }; }
    var a = document.getElementById('lc-'+id), b = document.getElementById('pcc-'+id), c = document.getElementById('rc-'+id), rb = document.getElementById('rb-'+id);
    return { liked: !!(cfg.isLiked && cfg.isLiked(id)), likes: a ? a.textContent : '', comments: b ? b.textContent : '',
             reposts: c ? c.textContent : '', reposted: !!(rb && rb.classList.contains('reposted')) };
  }
  function sync(slide){
    if(!slide || !cfg) return;
    var id = slide.getAttribute('data-id'), s = stateOf(id);
    if(cmtCounts[id] != null) s.comments = cmtCounts[id] > 0 ? cmtCounts[id] : '';
    var lb = slide.querySelector('[data-a="like"]');
    if(lb){ lb.classList.toggle('liked', s.liked); lb.querySelector('[data-c="like"]').textContent = s.likes; }
    var cc = slide.querySelector('[data-c="comment"]'); if(cc) cc.textContent = s.comments;
    var fb = slide.querySelector('[data-a="follow"]');
    if(fb && cfg.followState){
      var item = items.find(function(p){ return p.id === id; }), fs = item ? cfg.followState(item) : null;
      if(!fs){ fb.style.display = 'none'; }
      else {
        fb.style.display = '';
        var txt = fs === 'following' ? 'Following' : 'Follow';
        if(fb.textContent !== txt) fb.textContent = txt;
        fb.classList.toggle('on', fs === 'following');
      }
    }
    var rp = slide.querySelector('[data-a="repost"]');
    if(rp){ rp.classList.toggle('reposted', s.reposted); rp.querySelector('[data-c="repost"]').textContent = s.reposts; }
  }

  function applySpeed(){
    document.querySelectorAll('#msbReels video').forEach(function(v){ v.playbackRate = speed; });
    var sb = document.getElementById('rlSpeedBtn'); if(sb) sb.textContent = speedLabel();
  }
  function play(slide){
    var v = slide.querySelector('video');
    v.muted = muted; v.playbackRate = speed; v.loop = !autoAdv; slide.classList.remove('paused');
    var pr = v.play();
    if(pr && pr.catch) pr.catch(function(){
      // Browser refused sound-on autoplay — fall back to muted instead of a dead screen.
      muted = true; v.muted = true; v.play().catch(function(){});
      paintMute();
    });
  }
  function measureCaption(slide){
    var cap = slide.querySelector('.rl-cap'), more = slide.querySelector('.rl-more');
    if(!cap || !more) return;
    var over = cap.scrollHeight > cap.clientHeight + 2;
    cap.classList.toggle('has-more', over); more.classList.toggle('show', over);
  }
  function toggleCaption(slide){
    var cap = slide.querySelector('.rl-cap'), more = slide.querySelector('.rl-more'), info = slide.querySelector('.rl-info');
    var o = !cap.classList.contains('open');
    cap.classList.toggle('open', o); info.classList.toggle('expanded', o);
    more.textContent = o ? 'less' : 'more';
    if(!o) cap.scrollTop = 0;
  }
  function burst(slide, x, y){
    var frame = slide.querySelector('.rl-frame'), r = frame.getBoundingClientRect();
    var b = document.createElement('div'); b.className = 'rl-burst'; b.innerHTML = I.heart;
    b.style.left = (x - r.left)+'px'; b.style.top = (y - r.top)+'px';
    frame.appendChild(b); setTimeout(function(){ b.remove(); }, 850);
  }

  function wireSlide(slide){
    var v = slide.querySelector('video'), id = slide.getAttribute('data-id');
    var fill = slide.querySelector('.rl-fill'), knob = slide.querySelector('.rl-knob'), time = slide.querySelector('.rl-time');
    var scrub = slide.querySelector('[data-scrub]'), track = slide.querySelector('.rl-track');
    var dragging = false;
    function paint(){
      var d = v.duration || 0, p = d ? Math.min(1, v.currentTime / d) : 0;
      fill.style.width = (p*100)+'%'; knob.style.left = (p*100)+'%';
      time.textContent = fmt(v.currentTime)+' / '+fmt(d);
    }
    v.addEventListener('timeupdate', function(){ if(!dragging) paint(); });
    v.addEventListener('loadedmetadata', function(){
      paint();
      // Tall clips fill a tall phone screen; everything else is letterboxed so nothing is cropped.
      var vr = v.videoHeight / (v.videoWidth || 1), sr = innerHeight / innerWidth;
      v.classList.toggle('fill', innerWidth < 600 && vr >= 1.6 && Math.abs(sr - vr) < 0.3);
    });
    ['waiting','loadstart','seeking'].forEach(function(ev){ v.addEventListener(ev, function(){ slide.classList.add('buffering'); }); });
    ['playing','canplay','seeked','loadeddata'].forEach(function(ev){ v.addEventListener(ev, function(){ slide.classList.remove('buffering'); }); });
    v.addEventListener('error', function(){ slide.classList.remove('buffering'); slide.classList.add('failed'); });

    // Tap = pause/play, double-tap = like (with heart burst)
    var last = 0, timer = null, tap = slide.querySelector('.rl-tap');
    // Press and hold the right side = 2x while held
    var holdT = null, holding = false, skipClick = false;
    tap.addEventListener('pointerdown', function(e){
      skipClick = false; clearTimeout(holdT);
      var r = tap.getBoundingClientRect();
      if(cmtOpen || e.clientX - r.left < r.width * 0.55) return;
      holdT = setTimeout(function(){
        holding = true; skipClick = true; v.playbackRate = 2;
        if(v.paused){ v.play().catch(function(){}); slide.classList.remove('paused'); }
        slide.classList.add('ff');
      }, 350);
    });
    function endHold(){ clearTimeout(holdT); if(!holding) return; holding = false; v.playbackRate = speed; slide.classList.remove('ff'); }
    ['pointerup','pointercancel','pointerleave'].forEach(function(ev){ tap.addEventListener(ev, endHold); });
    tap.addEventListener('contextmenu', function(e){ e.preventDefault(); });
    tap.addEventListener('click', function(e){
      if(skipClick){ skipClick = false; return; }
      if(cmtOpen){ closeComments(); return; }
      var now = Date.now();
      if(now - last < 300){
        clearTimeout(timer); last = 0;
        burst(slide, e.clientX, e.clientY);
        if(!stateOf(id).liked){ cfg.like(id); setTimeout(function(){ sync(slide); }, 0); setTimeout(function(){ sync(slide); }, 250); }
        return;
      }
      last = now;
      timer = setTimeout(function(){
        if(v.paused){ v.play().catch(function(){}); slide.classList.remove('paused'); }
        else { v.pause(); slide.classList.add('paused'); }
      }, 300);
    });

    // Draggable seek bar
    function seekTo(clientX){
      var r = track.getBoundingClientRect(), p = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      if(v.duration){ v.currentTime = p * v.duration; }
      fill.style.width = (p*100)+'%'; knob.style.left = (p*100)+'%';
      time.textContent = fmt(p*(v.duration||0))+' / '+fmt(v.duration||0);
    }
    var cb = slide.querySelector('[data-a="comment"]');
    if(cb) cb.addEventListener('pointerdown', function(){ if(!cmtOpen) startCmtFrame(id); });
    var m2 = slide.querySelector('.rl-mute2'), pp = slide.querySelector('.rl-pp');
    [m2, pp].forEach(function(b){ b.addEventListener('pointerdown', function(e){ e.stopPropagation(); }); });
    m2.addEventListener('click', function(e){ e.stopPropagation(); toggleMute(); });
    pp.addEventListener('click', function(e){
      e.stopPropagation();
      if(v.paused){ v.play().catch(function(){}); slide.classList.remove('paused'); } else { v.pause(); slide.classList.add('paused'); }
    });
    v.addEventListener('play', function(){ pp.innerHTML = PAUSE; });
    v.addEventListener('pause', function(){ pp.innerHTML = PLAY; });
    var mb = slide.querySelector('.rl-mute');
    mb.addEventListener('pointerdown', function(e){ e.stopPropagation(); });
    mb.addEventListener('click', function(e){ e.stopPropagation(); toggleMute(); });
    v.addEventListener('ended', function(){
      if(!autoAdv || !scrollerEl) return;
      var nx = slide.nextElementSibling;
      if(nx && !nx.classList.contains('rl-end')) scrollerEl.scrollBy({ top: scrollerEl.clientHeight, behavior: 'smooth' });
      else { v.currentTime = 0; v.play().catch(function(){}); }
    });
    scrub.addEventListener('pointerdown', function(e){
      dragging = true; scrub.classList.add('drag'); try{ scrub.setPointerCapture(e.pointerId); }catch(_){}
      seekTo(e.clientX); e.stopPropagation();
    });
    scrub.addEventListener('pointermove', function(e){ if(dragging) seekTo(e.clientX); });
    function endDrag(){ if(!dragging) return; dragging = false; scrub.classList.remove('drag'); paint(); }
    scrub.addEventListener('pointerup', endDrag);
    scrub.addEventListener('pointercancel', endDrag);
    scrub.addEventListener('click', function(e){ e.stopPropagation(); });

    measureCaption(slide); sync(slide);
  }

  // ── Comments drawer ──
  // The comments are the post page's own comment section (/post-read?embed=1), so the drawer behaves exactly like
  // the post: same list, likes, replies, mentions, deleting, sign-in. The video shrinks into the space above it.
  function cmtEls(){ var ov = document.getElementById('msbReels'); return { ov: ov, dr: ov ? ov.querySelector('.rl-cmt') : null }; }
  function cmtTitle(id){
    var el = cmtEls().dr; if(!el) return;
    var n = cmtCounts[id]; el.querySelector('.rl-cmt-title').innerHTML = 'Comments' + (n > 0 ? '<span>'+n+'</span>' : '');
  }
  function cmtFrame(){ var o = document.getElementById('msbReels'); return o && o.querySelector('.rl-slide.cmt-on .rl-frame'); }
  function ensureDrawer(ov){
    var dr = ov.querySelector('.rl-cmt'); if(dr) return dr;
    dr = document.createElement('div'); dr.className = 'rl-cmt'; dr.setAttribute('role', 'dialog'); dr.setAttribute('aria-label', 'Comments');
    dr.innerHTML =
      '<div class="rl-cmt-head"><div class="rl-cmt-grab"></div><div class="rl-cmt-title">Comments</div>'+
        '<button class="rl-cmt-x" data-a="cmt-close" aria-label="Close comments"><svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>'+
      '<div class="rl-cmt-body"><iframe class="rl-cmt-frame" title="Comments"></iframe><div class="rl-cmt-load"><i></i></div></div>';
    ov.appendChild(dr);
    // drag the handle / title down to close
    var head = dr.querySelector('.rl-cmt-head'), startY = 0, dy = 0, t0 = 0, dragging = false;
    head.addEventListener('pointerdown', function(e){
      if(e.target.closest('.rl-cmt-x')) return;
      dragging = true; startY = e.clientY; dy = 0; t0 = Date.now(); dr.style.transition = 'none';
      var fr0 = cmtFrame(); if(fr0) fr0.style.transition = 'none';
      try{ head.setPointerCapture(e.pointerId); }catch(_){}
    });
    head.addEventListener('pointermove', function(e){
      if(!dragging) return; dy = Math.max(0, e.clientY - startY); dr.style.transform = 'translateY('+dy+'px)';
      var fr = cmtFrame(); if(fr) fr.style.height = 'calc(var(--rl-vh,100dvh) - var(--rl-cmt-h) + '+dy+'px)';
    });
    function end(){
      if(!dragging) return; dragging = false; dr.style.transition = '';
      var fr = cmtFrame(); if(fr){ fr.style.transition = ''; fr.style.height = ''; }
      var fast = dy / Math.max(1, Date.now() - t0) > 0.6;
      if(dy > 110 || (fast && dy > 30)){ closeComments(); }
      dr.style.transform = '';                    // closed → eases the rest of the way down; otherwise springs back open
    }
    head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
    return dr;
  }
  function startCmtFrame(id){
    var ov = document.getElementById('msbReels'); if(!ov) return;
    var frame = ensureDrawer(ov).querySelector('iframe');
    if(frame.getAttribute('data-id') === id) return;
    frame.classList.remove('ready'); frame.setAttribute('data-id', id);
    frame.onload = function(){ frame.classList.add('ready'); watchFrameFocus(frame); };
    frame.src = '/post-read?id=' + encodeURIComponent(id) + '&embed=1';
  }
  function openComments(id){
    var e = cmtEls(), ov = e.ov; if(!ov || cmtOpen) return;
    var slide = ov.querySelector('.rl-slide[data-id="'+id+'"]'); if(!slide) return;
    startCmtFrame(id);
    cmtTitle(id);
    slide.classList.add('cmt-on'); cmtId = id; cmtOpen = true;
    ov.classList.add('cmt-open');
    history.pushState({ msbCmt: 1 }, ''); cmtPushed = true;
    kbBase = window.visualViewport ? window.visualViewport.height : 0;      // screen height with no keyboard
    if(window.visualViewport && !cmtVV){
      cmtVV = true;
      // Keyboard open = the visible area got shorter than it was without the keyboard. (iOS also scrolls the page up
      // to show the box, so that scroll is ignored here; the player is pinned to whatever is visible instead.)
      // The video keeps ~40% of the visible space and the drawer sits right on top of the keyboard, like X.
      window.visualViewport.addEventListener('resize', fitKb); window.visualViewport.addEventListener('scroll', fitKb);
    }
  }
  var kbBase = 0;
  function fitKb(){
    var o = cmtEls().ov; if(!o || !cmtOpen || !window.visualViewport) return;
    var vv = window.visualViewport;
    if(vv.height > kbBase) kbBase = vv.height;
    if(kbBase - vv.height > 80){
      o.style.top = vv.offsetTop + 'px'; o.style.height = vv.height + 'px'; o.style.bottom = 'auto';
      o.style.setProperty('--rl-drb', '0px'); o.style.setProperty('--rl-vh', vv.height + 'px');
      o.style.setProperty('--rl-cmt-h', Math.max(200, Math.min(vv.height - Math.max(150, vv.height * 0.4), 600)) + 'px');
    } else resetKb(o);
  }
  // The comment box lives inside the drawer's frame: react the moment it's tapped (and again once the keyboard settles).
  function watchFrameFocus(frame){
    try{
      var d = frame.contentDocument; if(!d || d.__msbKb) return; d.__msbKb = 1;
      var kick = function(){ [60, 300, 650].forEach(function(t){ setTimeout(fitKb, t); }); };
      d.addEventListener('focusin', kick); d.addEventListener('focusout', kick);
    }catch(_){}
  }
  function resetKb(o){
    o.style.top = ''; o.style.height = ''; o.style.bottom = '';
    ['--rl-drb','--rl-vh','--rl-cmt-h','--rl-kb'].forEach(function(k){ o.style.removeProperty(k); });
  }
  // Slides the drawer back down; the video grows back to full screen as it goes.
  function hideComments(){
    var e = cmtEls(), ov = e.ov; if(!cmtOpen) return;
    cmtOpen = false;
    if(ov){
      ov.classList.remove('cmt-open'); resetKb(ov);
      var fr = ov.querySelector('.rl-cmt-frame'); try{ if(fr && fr.contentWindow) fr.contentWindow.blur(); if(document.activeElement && document.activeElement.blur) document.activeElement.blur(); }catch(_){}
      var id = cmtId; setTimeout(function(){ var o = document.getElementById('msbReels'); var sl = o && o.querySelector('.rl-slide[data-id="'+id+'"]'); if(sl && !cmtOpen) sl.classList.remove('cmt-on'); }, 420);
    }
  }
  function closeComments(){
    if(!cmtOpen) return;
    hideComments();
    if(cmtPushed){ cmtPushed = false; cmtSkipPop = true; history.back(); }
  }
  // The embedded comment section reports its count as people add / delete comments.
  window.addEventListener('message', function(ev){
    if(ev.origin !== location.origin) return;
    var d = ev.data; if(!d || d.type !== 'msb-cmt-count' || !d.id) return;
    cmtCounts[d.id] = d.count;
    document.querySelectorAll('#pcc-' + d.id).forEach(function(el){ el.textContent = d.count > 0 ? d.count : ''; });
    if(cmtId === d.id) cmtTitle(d.id);
  });

  function open(startId, config){
    cfg = config;
    if(cfg.items){ items = cfg.items.filter(function(p){ return p && p.videoUrl; }); }
    else {
      var seen = {}, ids = [];
      document.querySelectorAll('.pcard-video-el').forEach(function(el){
        var id = el.getAttribute('data-post-id');
        if(id && !seen[id]){ seen[id] = 1; ids.push(id); }
      });
      if(!seen[startId]) ids.unshift(startId);
      items = ids.map(function(id){ return cfg.lookup(id); }).filter(function(p){ return p && p.videoUrl; });
    }
    if(!items.length){ cfg.openPost(startId); return; }

    document.querySelectorAll('.pcard-video-el, #pvEl').forEach(function(v){ v.pause(); });
    var ov = document.getElementById('msbReels');
    if(!ov){ ov = document.createElement('div'); ov.id = 'msbReels'; document.body.appendChild(ov); }
    ov.innerHTML =
      '<div class="rl-top"><div class="rl-top-in">'+
        '<button class="rl-chip" data-a="close" aria-label="Back">'+I.back+'</button><div class="rl-sp"></div>'+
        '<button class="rl-chip" data-a="menu" aria-label="More options"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>'+
      '</div></div>'+
      '<div class="rl-scroller">'+items.map(slideHtml).join('')+'</div>'+
      '<div class="rl-mn-bg" data-a="menu-close"></div><div class="rl-mn" role="dialog" aria-label="Video options"></div>';
    ov.classList.add('open'); document.documentElement.classList.add('msb-reels-open');
    if(window.MSBEdge) MSBEdge.on(ov, '#000');
    prevOv = [document.documentElement.style.overflow, document.body.style.overflow];
    document.documentElement.style.overflow = 'hidden'; document.body.style.overflow = 'hidden';
    document.body.classList.add('msb-reels-open');

    loadingMore = false; exhausted = false; endFlashed = false;
    var scroller = ov.querySelector('.rl-scroller');
    scrollerEl = scroller;
    var startIdx = Math.max(0, items.findIndex(function(p){ return p.id === startId; }));
    scroller.scrollTop = startIdx * scroller.clientHeight;
    if(!cfg.loadMore) addEndSlide();

    // Swipe hint: on until the viewer swipes once this time; after 3 swipes (ever) it stops showing.
    var hintOn = true, firstSlide = true;
    try{ hintOn = (parseInt(localStorage.getItem('msb_reels_swipes'), 10) || 0) < 3; }catch(_){}
    ov.classList.toggle('hint-on', hintOn);
    function noteSwipe(){
      if(!hintOn) return; hintOn = false; ov.classList.remove('hint-on');
      try{ localStorage.setItem('msb_reels_swipes', String((parseInt(localStorage.getItem('msb_reels_swipes'), 10) || 0) + 1)); }catch(_){}
    }

    if(observer) observer.disconnect();
    observer = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        var slide = en.target, v = slide.querySelector('video');
        if(en.isIntersecting){
          if(!firstSlide) noteSwipe(); firstSlide = false;     // landing on a different video = a swipe
          if(slide.nextElementSibling && !slide.nextElementSibling.classList.contains('rl-end')) slide.classList.add('has-next');
          activeId = slide.getAttribute('data-id'); play(slide); sync(slide);
          if(cfg.onActive) cfg.onActive(activeId);
          var idx = Array.prototype.indexOf.call(scroller.children, slide);
          maybeLoadMore(idx);
          if(exhausted && idx === items.length - 1 && !endFlashed){ endFlashed = true; flash('You\u2019ve reached the end'); }
          var next = slide.nextElementSibling; if(next){ var nv = next.querySelector('video'); if(nv) nv.preload = 'auto'; }
        } else { v.pause(); try{ v.currentTime = 0; }catch(_){} slide.classList.remove('paused'); }
      });
    }, { root: scroller, threshold: 0.7 });
    scroller.querySelectorAll('.rl-slide:not(.rl-end)').forEach(function(slide){ wireSlide(slide); observer.observe(slide); });

    ov.onclick = function(e){
      var slide = e.target.closest('.rl-slide');
      var capEl = e.target.closest('.rl-cap.has-more:not(.open)');
      if(capEl && slide){ toggleCaption(slide); return; }
      var t = e.target.closest('[data-a]'); if(!t) return;
      var a = t.getAttribute('data-a'), id = slide ? slide.getAttribute('data-id') : null;
      var item = id ? items.find(function(p){ return p.id === id; }) : null;
      if(a === 'cmt-close'){ closeComments(); return; }
      if(a === 'close'){ if(cmtOpen) closeComments(); else close(); }
      else if(a === 'explore') exploreMore();
      else if(a === 'mute') toggleMute();
      else if(a === 'menu') openMenu();
      else if(a === 'menu-close') closeMenu();
      else if(a === 'sp'){ speed = parseFloat(t.getAttribute('data-v')) || 1; applySpeed(); renderMenu(); setTimeout(closeMenu, 180); }
      else if(a === 'autoadv'){
        autoAdv = !autoAdv; try{ localStorage.setItem('msb_reels_autoadv', autoAdv ? '1' : '0'); }catch(_){}
        ov.querySelectorAll('video').forEach(function(v){ v.loop = !autoAdv; }); renderMenu();
      }
      else if(a === 'mn-post'){ closeMenu(); if(activeId) cfg.openPost(activeId); }
      else if(a === 'mn-share'){ closeMenu(); openShare(items.find(function(p){ return p.id === activeId; })); }
      else if(a === 'mn-copy'){
        closeMenu(); if(!activeId) return;
        var u = (cfg && cfg.shareUrl) ? cfg.shareUrl(activeId) : (location.origin + '/post-read?id=' + activeId);
        if(navigator.clipboard) navigator.clipboard.writeText(u).then(function(){ flash('Link copied'); }, function(){ flash('Couldn\u2019t copy the link'); });
      }
      else if(a === 'more') toggleCaption(slide);
      else if(a === 'like'){ cfg.like(id); setTimeout(function(){ sync(slide); }, 0); setTimeout(function(){ sync(slide); }, 250); }
      else if(a === 'comment') openComments(id);
      else if(a === 'repost'){ cfg.repost(id); setTimeout(function(){ sync(slide); }, 600); setTimeout(function(){ sync(slide); }, 2500); }
      else if(a === 'share') openShare(item);
      else if(a === 'follow'){ cfg.toggleFollow(item); setTimeout(function(){ sync(slide); }, 0); setTimeout(function(){ sync(slide); }, 300); }
      else if(a === 'open') cfg.openPost(id);
      else if(a === 'author') cfg.author(item);
    };

    // Keep like/comment counts fresh (the page's own handlers update asynchronously).
    clearInterval(syncTimer);
    syncTimer = setInterval(function(){
      var s = activeId && ov.querySelector('.rl-slide[data-id="'+activeId+'"]'); if(s) sync(s);
    }, 400);

    showTips();      // first time only

    maybeLoadMore(startIdx);     // short list? start fetching more right away

    history.pushState({ msbReels: 1 }, ''); pushed = true;
  }



  // First-time quick tips: one small card, shows once per device, tap anywhere to dismiss.
  function showTips(){
    try{ if(localStorage.getItem('msb_reels_tips')) return; localStorage.setItem('msb_reels_tips', '1'); }catch(_){}
    var ov = document.getElementById('msbReels'); if(!ov) return;
    var rows = [
      ['<svg viewBox="0 0 24 24" class="fillh"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>', '<b>Double-tap</b> to like'],
      ['<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.5" fill="#fff" stroke="none"/><circle cx="12" cy="12" r="7" opacity=".55"/></svg>', '<b>Tap once</b> to pause or play'],
      ['<span class="rl-tip-sp">2\u00d7</span>', '<b>Hold the right side</b> for 2\u00d7 speed'],
      [muteIcon(), '<b>Sound</b> on / off, bottom left'],
      ['<svg viewBox="0 0 24 24"><polyline points="18 14 12 8 6 14"/><polyline points="18 20 12 14 6 20" opacity=".5"/></svg>', '<b>Swipe up</b> for the next video']
    ];
    var t = document.createElement('div'); t.className = 'rl-tips';
    t.innerHTML = '<div class="rl-tip-card"><div class="rl-tip-hd">Quick tips</div>' +
      rows.map(function(x){ return '<div class="rl-tip-row"><i>'+x[0]+'</i><span>'+x[1]+'</span></div>'; }).join('') +
      '<button class="rl-tip-ok" type="button">Got it</button></div>';
    ov.appendChild(t);
    var closed = false;
    function done(){ if(closed) return; closed = true; t.classList.add('out'); setTimeout(function(){ t.remove(); }, 220); }
    t.addEventListener('click', function(e){ e.stopPropagation(); done(); });
    setTimeout(done, 12000);
  }
  function flash(text, icon){
    var ov = document.getElementById('msbReels'); if(!ov) return;
    var h = document.createElement('div'); h.className = 'rl-hint'; h.innerHTML = (icon||'') + esc(text);
    ov.appendChild(h); setTimeout(function(){ h.remove(); }, 3100);
  }
  // Append freshly loaded videos to the end of the open scroller.
  function appendItems(list){
    var ov = document.getElementById('msbReels');
    if(!ov || !ov.classList.contains('open') || !scrollerEl) return;
    var have = {}; items.forEach(function(p){ have[p.id] = 1; });
    var fresh = list.filter(function(p){ return p && p.videoUrl && !have[p.id]; });
    if(!fresh.length) return;
    fresh.forEach(function(p){
      items.push(p);
      scrollerEl.insertAdjacentHTML('beforeend', slideHtml(p));
      var slide = scrollerEl.lastElementChild;
      wireSlide(slide); observer.observe(slide);
    });
    if(cfg.onAppend) cfg.onAppend(fresh);
  }
  // The last screen: shown once there are no more videos to scroll to, so the end is clear
  // (and there's somewhere to go next) instead of the player just stopping.
  function addEndSlide(){
    if(!scrollerEl || scrollerEl.querySelector('.rl-end')) return;
    var d = document.createElement('div');
    d.className = 'rl-slide rl-end';
    d.innerHTML = '<div class="rl-end-in"><div class="rl-end-ic"><svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg></div>'+
      '<h3>'+esc((cfg && cfg.endTitle) || 'You\u2019re all caught up')+'</h3>'+
      '<p>'+esc((cfg && cfg.endText) || 'You\u2019ve watched every video here. Explore more to keep going.')+'</p>'+
      '<button class="rl-end-btn" data-a="explore">Explore more videos</button>'+
      '<button class="rl-end-link" data-a="close">Back</button></div>';
    scrollerEl.appendChild(d);
    // the video before it stops playing once this screen is showing
    if('IntersectionObserver' in window){
      new IntersectionObserver(function(es){
        es.forEach(function(en){ if(en.isIntersecting) scrollerEl.querySelectorAll('video').forEach(function(v){ v.pause(); }); });
      }, { root: scrollerEl, threshold: 0.6 }).observe(d);
    }
  }
  // "Explore more videos": the page can supply cfg.exploreMore(ids) -> more items; otherwise the feed
  // page's endless player opens on fresh videos from everyone (profile pages go there via /home?reels=1).
  function exploreMore(){
    var c = cfg;
    function fallback(){
      close();
      setTimeout(function(){
        if(typeof window.openExploreReels === 'function') window.openExploreReels();   // on the feed page: straight into more videos
        else location.href = '/home?reels=1';                                           // elsewhere: feed page opens the player on more videos
      }, 60);
    }
    if(c && typeof c.exploreMore === 'function'){
      Promise.resolve(c.exploreMore(items.map(function(p){ return p.id; }))).then(function(list){
        if(!list || !list.length){ fallback(); return; }
        var e = scrollerEl && scrollerEl.querySelector('.rl-end'); if(e) e.remove();
        appendItems(list);
        if(scrollerEl) scrollerEl.scrollBy({ top: scrollerEl.clientHeight, behavior: 'smooth' });
      }).catch(fallback);
    } else fallback();
  }

  // Called when you're within 3 videos of the end: ask the page for more.
  function maybeLoadMore(idx){
    if(!cfg || !cfg.loadMore || loadingMore || exhausted) return;
    if(idx < items.length - 4) return;
    loadingMore = true;
    var cur = cfg;
    Promise.resolve(cfg.loadMore(items.map(function(p){ return p.id; }))).then(function(list){
      loadingMore = false;
      if(cur !== cfg) return;                       // reels were closed/reopened meanwhile
      if(!list || !list.length){ exhausted = true; addEndSlide(); return; }
      appendItems(list);
    }).catch(function(){ loadingMore = false; });
  }


  /* Share: the one app-wide drawer (share-drawer.js). */
  function openShare(item){
    if(!item) return;
    var url = (cfg && cfg.shareUrl) ? cfg.shareUrl(item.id) : (location.origin + '/post-read?id=' + item.id);
    if(!window.MSBShare){
      if(navigator.share) navigator.share({ title:'MindShift Books', text:item.text||'', url:url }).catch(function(){});
      else if(navigator.clipboard) navigator.clipboard.writeText(url).then(function(){ flash('Link copied'); });
      return;
    }
    MSBShare.open({
      url:url, text:item.text || 'Watch this on MindShift Books', thumb:item.thumbnailUrl, author:item.author,
      chat:{ kind:'post', id:item.id, snippet:item.text, image:item.thumbnailUrl, author:item.author, authorPhoto:item.avatar },
      onShare: cfg && cfg.onShare ? function(k){ cfg.onShare(item, k); } : null,
      onImage: cfg && cfg.shareImage ? function(){ cfg.shareImage(item); } : null
    });
  }

  function renderMenu(){
    var m = document.querySelector('#msbReels .rl-mn'); if(!m) return;
    var ic = function(p){ return '<svg viewBox="0 0 24 24">'+p+'</svg>'; };
    m.innerHTML =
      '<div class="rl-mn-sp">' + SPEEDS.map(function(x){ return '<button type="button" data-a="sp" data-v="'+x+'" class="'+(x===speed?'on':'')+'">'+x+'x</button>'; }).join('') + '</div>' +
      '<button class="rl-mn-row" type="button" data-a="autoadv">'+ic('<circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/>')+'<span>Auto-advance</span><i class="rl-mn-tg'+(autoAdv?' on':'')+'"></i></button>' +
      '<button class="rl-mn-row" type="button" data-a="mn-post">'+ic('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/><line x1="15" y1="9" x2="18" y2="9"/><line x1="15" y1="13" x2="18" y2="13"/>')+'<span>Go to Post</span></button>' +
      '<button class="rl-mn-row" type="button" data-a="mn-copy">'+ic('<path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>')+'<span>Copy link</span></button>' +
      '<button class="rl-mn-row" type="button" data-a="mn-share">'+ic('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>')+'<span>Share</span></button>';
  }
  function openMenu(){ var ov = document.getElementById('msbReels'); if(!ov) return; if(cmtOpen) closeComments(); renderMenu(); ov.classList.add('mn-open'); }
  function closeMenu(){ var ov = document.getElementById('msbReels'); if(ov) ov.classList.remove('mn-open'); }
  function paintMute(){ document.querySelectorAll('#msbReels .rl-mute, #msbReels .rl-mute2').forEach(function(b){ b.innerHTML = muteIcon(); }); }
  function toggleMute(){
    muted = !muted;
    document.querySelectorAll('#msbReels video').forEach(function(v){ v.muted = muted; });
    paintMute();
  }
  function teardown(){
    var ov = document.getElementById('msbReels');
    if(!ov || !ov.classList.contains('open')) return;
    if(observer){ observer.disconnect(); observer = null; }
    clearInterval(syncTimer); syncTimer = null; activeId = null; cmtOpen = false; cmtPushed = false; cmtSkipPop = false; cmtId = null;
    ov.querySelectorAll('video').forEach(function(v){ v.pause(); v.removeAttribute('src'); v.load(); });
    ov.classList.remove('open','mn-open'); document.documentElement.classList.remove('msb-reels-open'); ov.innerHTML = ''; ov.onclick = null;
    if(window.MSBEdge) MSBEdge.off();
    document.documentElement.style.overflow = prevOv[0]; document.body.style.overflow = prevOv[1];
    document.body.classList.remove('msb-reels-open');
    // Resume whichever feed videos are actually on screen (muted, like before).
    document.querySelectorAll('.pcard-video-el').forEach(function(v){
      var b = v.getBoundingClientRect(); if(!b.height) return;
      var vis = Math.max(0, Math.min(b.bottom, innerHeight) - Math.max(b.top, 0)) / b.height;
      if(vis >= 0.6) v.play().catch(function(){});
    });
  }
  function close(){
    if(pushed){ pushed = false; history.back(); }   // popstate performs the teardown
    else teardown();
  }
  window.addEventListener('popstate', function(){
    if(window.MSBShare && MSBShare.justClosed()) return;     // that back press only closed the share drawer
    if(cmtSkipPop){ cmtSkipPop = false; return; }                 // that back press was our own closing the drawer
    if(cmtOpen){ cmtPushed = false; hideComments(); return; }      // the phone's back gesture closes just the drawer
    pushed = false; teardown();
  });
  document.addEventListener('keydown', function(e){
    var ov = document.getElementById('msbReels'); if(!ov || !ov.classList.contains('open')) return;
    var sc = ov.querySelector('.rl-scroller');
    if(e.key === 'Escape'){ if(ov.classList.contains('mn-open')) closeMenu(); else if(cmtOpen) closeComments(); else if(!(window.MSBShare && MSBShare.isOpen())) close(); }
    else if(e.key === 'ArrowDown'){ sc.scrollBy({top: sc.clientHeight, behavior:'smooth'}); e.preventDefault(); }
    else if(e.key === 'ArrowUp'){ sc.scrollBy({top: -sc.clientHeight, behavior:'smooth'}); e.preventDefault(); }
  });

  // Leaving the tab or the browser pauses the video; coming back resumes it (only if it was playing).
  var bgPaused = null;
  function onHide(){
    var ov = document.getElementById('msbReels'); if(!ov || !ov.classList.contains('open')) return;
    ov.querySelectorAll('video').forEach(function(v){ if(!v.paused){ bgPaused = v; v.pause(); } });
  }
  document.addEventListener('visibilitychange', function(){
    if(document.hidden){ onHide(); return; }
    var v = bgPaused; bgPaused = null;
    var ov = document.getElementById('msbReels');
    if(v && ov && ov.classList.contains('open') && ov.contains(v)) v.play().catch(function(){});
  });
  window.addEventListener('pagehide', onHide);

  window.MSBReels = { open: open, close: close };
})();
