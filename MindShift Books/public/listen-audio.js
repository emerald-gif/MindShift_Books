// server/listen-audio.js
// "Listen to this article" — natural voice, made ONCE per article and kept for everyone.
//
//   GET  /api/listen/:id   (public)         -> { ok, available, ready, url?, chars? }
//        "ready" = the audio already exists (so listening costs nothing).
//        "available" = this server is set up to make audio at all (Azure key present, monthly budget not used up).
//   POST /api/listen/:id   (signed-in only) -> makes the audio if it doesn't exist yet (takes ~5–25 s), then { ok, ready:true, url }
//
// Cost control (so the bill can't surprise you):
//   • audio is made once per article text; every later listener just plays the saved file
//   • only signed-in people can trigger a new recording, max 8 per hour each
//   • a monthly character budget (TTS_MONTHLY_CHAR_CAP — kept inside the free allowance)
//     — once it's used up, new recordings stop and the app falls back to the phone's own voice; saved audio keeps playing
//   • articles over MAX_CHARS are not recorded
//
// Three voice providers (pick ONE in Render → Environment):
//
//  C) Deepgram  — NO credit card needed ($200 free credit on sign-up, doesn't expire ≈ 700+ articles)
//   TTS_PROVIDER=deepgram
//   DEEPGRAM_API_KEY      from console.deepgram.com → API Keys
//   DEEPGRAM_TTS_MODEL    optional, default aura-2-thalia-en (female). Male: aura-2-apollo-en, aura-2-orion-en, aura-2-arcas-en
//   TTS_MONTHLY_CHAR_CAP  optional (default 500 000 characters ≈ $15 of credit a month)
//
//  A) Google (no new account — uses the Google Cloud project your Firebase already lives in)
//   TTS_PROVIDER=google
//   GOOGLE_TTS_VOICE      optional, default en-GB-Neural2-B   (other good ones: en-GB-Neural2-A, en-US-Neural2-F, en-US-Neural2-D, en-IN-Neural2-A)
//   TTS_MONTHLY_CHAR_CAP  optional (default 900 000; Google's free allowance for these voices is 1 000 000/month)
//   One-time: Google Cloud console → APIs & Services → Library → "Cloud Text-to-Speech API" → Enable.
//
//  B) Azure (has Nigerian-English voices)
//   AZURE_SPEECH_KEY      key from an Azure "Speech" resource (Free F0 tier = 500 000 characters/month free)
//   AZURE_SPEECH_REGION   e.g. westeurope / eastus  (the region you picked for that resource)
//   AZURE_TTS_VOICE       optional, default en-NG-EzinneNeural (Nigerian English, female). en-NG-AbeoNeural = male.
//   TTS_MONTHLY_CHAR_CAP  optional (default 450 000 = inside Azure's free 500 000)
// Audio files are stored on Cloudinary (already configured for the site) in the folder "mindshift-listen".
//
// Anything going wrong answers { ok:false } or available:false — the page then just uses the phone voice as before.
const crypto = require('crypto');
const fetch = require('node-fetch');
const rateLimit = require('express-rate-limit');

const ID_RE = /^[A-Za-z0-9_.\-]{1,100}$/;
const MAX_CHARS = 40000;                    // ≈ 40+ minutes of audio — longer than that isn't recorded
const ENGINE_VERSION = 'v1';                // bump to re-record everything after changing how text is prepared
const FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

module.exports = function listenAudio(app, { db, admin, requireUser }) {
  const KEY = process.env.AZURE_SPEECH_KEY || '';
  const REGION = process.env.AZURE_SPEECH_REGION || '';
  const DG_KEY = process.env.DEEPGRAM_API_KEY || '';
  const PROVIDER = (process.env.TTS_PROVIDER || (KEY && REGION ? 'azure' : DG_KEY ? 'deepgram' : '')).toLowerCase();   // 'azure' | 'google' | 'deepgram' | '' (off)
  const VOICE = PROVIDER === 'google' ? (process.env.GOOGLE_TTS_VOICE || 'en-GB-Neural2-B')
              : PROVIDER === 'deepgram' ? (process.env.DEEPGRAM_TTS_MODEL || 'aura-2-thalia-en')
              : (process.env.AZURE_TTS_VOICE || 'en-NG-EzinneNeural');
  const CAP = Number(process.env.TTS_MONTHLY_CHAR_CAP || (PROVIDER === 'google' ? 900000 : PROVIDER === 'deepgram' ? 500000 : 450000));
  const MAX_BYTES = PROVIDER === 'google' ? 4300 : 9000;          // Google refuses requests over 5 000 bytes; Azure's limit is far higher
  const CLOUD = process.env.CLOUDINARY_CLOUD_NAME, CKEY = process.env.CLOUDINARY_API_KEY, CSECRET = process.env.CLOUDINARY_API_SECRET;
  const providerReady = () => PROVIDER === 'google' || (PROVIDER === 'azure' && KEY && REGION) || (PROVIDER === 'deepgram' && DG_KEY);
  const configured = () => !!(providerReady() && CLOUD && CKEY && CSECRET && db);

  const readCache = new Map();              // id -> { t, v }   (60 s memory so a popular article isn't a Firestore read per tap)
  const inflight = new Map();               // id -> Promise    (two people tapping at once share one recording)

  /* ---------- text → clean paragraphs ---------- */
  function decode(s) {
    return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;/g, ' — ').replace(/&hellip;/g, '…')
      .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch (_) { return ''; } });
  }
  // → [{ t: 'text', h: true|false }]   h = heading (gets a longer pause)
  function toBlocks(html) {
    let s = String(html || '');
    s = s.replace(/<(script|style|figure|iframe|svg|button|noscript)[\s\S]*?<\/\1>/gi, ' ')
         .replace(/<img[^>]*>/gi, ' ')
         .replace(/<br\s*\/?>/gi, '\n')
         .replace(/<li[^>]*>/gi, '\n• ')
         .replace(/<\/(p|div|li|ul|ol|blockquote|section|article|tr)>/gi, '\n')
         .replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t) => '\n§H§' + t + '\n')
         .replace(/<[^>]+>/g, ' ');
    s = decode(s)
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')   // emoji
      .replace(/[ \t\u00a0]+/g, ' ');
    return s.split('\n').map(x => x.trim()).filter(Boolean).map(x => {
      const h = x.startsWith('§H§');
      let t = (h ? x.slice(3) : x).replace(/^•\s*/, '').trim();
      return { t, h };
    }).filter(b => b.t.length > 0);
  }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Blocks → SSML pieces that fit one request (by bytes). Real paragraph / heading pauses and sentence marks —
  // this is what makes it sound like a reader instead of a robot.
  function toSsmlChunks(intro, blocks) {
    const bytes = (x) => Buffer.byteLength(x, 'utf8');
    const slow = PROVIDER === 'google' ? '95%' : '-4%';
    const pieces = [];
    let cur = '';
    const push = (xml) => { if (cur && bytes(cur) + bytes(xml) > MAX_BYTES) { pieces.push(cur); cur = ''; } cur += xml; };
    push(`<p>${esc(intro)}</p><break time="700ms"/>`);
    for (const b of blocks) {
      const sentences = (b.t.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || [b.t]).map(x => x.trim()).filter(Boolean);
      // group sentences so one group never exceeds the request size
      const groups = []; let g = [], gb = 0;
      for (const x of sentences) { const xb = bytes(x) + 8; if (g.length && gb + xb > MAX_BYTES - 400) { groups.push(g); g = []; gb = 0; } g.push(x); gb += xb; }
      if (g.length) groups.push(g);
      groups.forEach((grp, i) => {
        const body = grp.map(x => `<s>${esc(x)}</s>`).join('');
        const last = i === groups.length - 1;
        if (b.h) push(`<break time="500ms"/><prosody rate="${slow}">${body}</prosody>${last ? '<break time="650ms"/>' : ''}`);
        else push(`<p>${body}</p>${last ? '<break time="420ms"/>' : ''}`);
      });
    }
    if (cur) pieces.push(cur);
    return pieces;
  }

  /* ---------- Google ---------- */
  let gTok = null, gTokExp = 0;
  async function googleToken() {
    if (gTok && Date.now() < gTokExp - 60000) return gTok;
    const t = await admin.app().options.credential.getAccessToken();       // the same service account the server already uses
    gTok = t.access_token; gTokExp = Date.now() + (Number(t.expires_in) || 3000) * 1000;
    return gTok;
  }
  async function synthGoogle(inner) {
    const lang = VOICE.split('-').slice(0, 2).join('-');
    const r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + (await googleToken()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: { ssml: `<speak>${inner}</speak>` }, voice: { languageCode: lang, name: VOICE },
                             audioConfig: { audioEncoding: 'MP3', sampleRateHertz: 24000, speakingRate: 0.97 } }),
      timeout: 60000
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.audioContent) throw new Error('Google TTS ' + r.status + ' ' + ((j && j.error && j.error.message) || '').slice(0, 140));
    return Buffer.from(j.audioContent, 'base64');
  }

  /* ---------- Deepgram ----------
     Deepgram takes plain text only (max 2 000 characters a request, no pause tags), so each paragraph is spoken on its own
     and we join the pieces with real silence of the right length (built from the first piece's own MP3 settings). */
  const DG_MAX = 1900;
  const T_BR1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320], T_BR2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  const T_SR = { 3: [44100,48000,32000], 2: [22050,24000,16000], 0: [11025,12000,8000] };
  function stripTags(b) {                                                    // ID3v2 at the start, ID3v1 at the end
    let o = 0, e = b.length;
    if (b.length > 10 && b.toString('latin1', 0, 3) === 'ID3') o = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127));
    if (e - o > 128 && b.toString('latin1', e - 128, e - 125) === 'TAG') e -= 128;
    return b.slice(o, e);
  }
  function firstFrame(b) {                                                   // → silent-frame template, or null
    for (let i = 0; i + 4 < Math.min(b.length, 4000); i++) {
      if (b[i] !== 0xFF || (b[i + 1] & 0xE0) !== 0xE0) continue;
      const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3;
      if (layer !== 1 || ver === 1 || bri === 0 || bri === 15 || sri === 3) continue;                   // Layer III only
      const kbps = (ver === 3 ? T_BR1 : T_BR2)[bri], sr = T_SR[ver][sri];
      const len = ver === 3 ? Math.floor(144 * kbps * 1000 / sr) : Math.floor(72 * kbps * 1000 / sr);   // no padding
      const f = Buffer.alloc(len, 0); b.copy(f, 0, i, i + 4);
      f[1] |= 1; f[2] &= ~2;                                                                            // "no CRC", "no padding"
      return { frame: f, samples: ver === 3 ? 1152 : 576, sr };
    }
    return null;
  }
  function silence(tpl, ms) {
    if (!tpl || ms <= 0) return Buffer.alloc(0);
    const n = Math.max(1, Math.round(ms / 1000 * tpl.sr / tpl.samples));
    return Buffer.concat(Array(n).fill(tpl.frame));
  }
  async function synthDeepgram(text) {
    const r = await fetch(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(VOICE)}&encoding=mp3&bit_rate=48000`, {
      method: 'POST', headers: { Authorization: 'Token ' + DG_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), timeout: 60000
    });
    if (!r.ok) throw new Error('Deepgram ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 140));
    return r.buffer();
  }
  // article → [{ text, gap }]  (gap = pause in ms after it)
  function deepgramSegments(intro, blocks) {
    const segs = [{ text: intro, gap: 750 }];
    for (const b of blocks) {
      const sentences = (b.t.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || [b.t]).map(x => x.trim()).filter(Boolean);
      const groups = []; let g = '';
      for (const x of sentences) {
        if (x.length > DG_MAX) { if (g) { groups.push(g); g = ''; } for (let i = 0; i < x.length; i += DG_MAX - 100) groups.push(x.slice(i, i + DG_MAX - 100)); continue; }
        if (g && g.length + 1 + x.length > DG_MAX) { groups.push(g); g = ''; }
        g = g ? g + ' ' + x : x;
      }
      if (g) groups.push(g);
      groups.forEach((t, i) => segs.push({ text: t, gap: i < groups.length - 1 ? 60 : (b.h ? 700 : 450) }));
      if (b.h && segs.length > 1) segs[segs.length - groups.length - 1].gap = Math.max(segs[segs.length - groups.length - 1].gap, 600);   // breathe before a heading
    }
    return segs;
  }
  async function makeDeepgram(p) {
    const segs = deepgramSegments(p.intro, p.blocks), out = new Array(segs.length);
    let next = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {                // 3 at a time: quick, and kind to the rate limit
      while (next < segs.length) { const i = next++; out[i] = stripTags(await synthDeepgram(segs[i].text)); }
    }));
    const tpl = firstFrame(out[0]), parts = [];
    out.forEach((b, i) => { parts.push(b); parts.push(silence(tpl, segs[i].gap)); });
    return Buffer.concat(parts);
  }

  /* ---------- Azure ---------- */
  async function synth(inner) {
    if (PROVIDER === 'google') return synthGoogle(inner);
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-NG"><voice name="${VOICE}"><prosody rate="-3%">${inner}</prosody></voice></speak>`;
    const r = await fetch(`https://${REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': FORMAT,
        'User-Agent': 'mindshift-listen'
      },
      body: ssml,
      timeout: 60000
    });
    if (!r.ok) throw new Error('Azure TTS ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 120));
    return r.buffer();
  }

  /* ---------- storage (Cloudinary, as "video" resource = audio) ---------- */
  async function upload(buf, publicId) {
    const timestamp = Math.round(Date.now() / 1000), folder = 'mindshift-listen';
    const sig = crypto.createHash('sha1').update(`folder=${folder}&public_id=${publicId}&timestamp=${timestamp}${CSECRET}`).digest('hex');
    const form = new URLSearchParams();
    form.set('file', 'data:audio/mpeg;base64,' + buf.toString('base64'));
    form.set('api_key', CKEY); form.set('timestamp', String(timestamp)); form.set('folder', folder);
    form.set('public_id', publicId); form.set('signature', sig);
    const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD}/video/upload`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), timeout: 90000
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.secure_url) throw new Error('Cloudinary ' + r.status + ' ' + ((j && j.error && j.error.message) || ''));
    return j.secure_url;
  }

  /* ---------- monthly budget ---------- */
  const monthKey = () => new Date().toISOString().slice(0, 7);
  async function budgetLeft() {
    const s = await db.collection('ttsUsage').doc(monthKey()).get();
    return CAP - ((s.exists && s.data().chars) || 0);
  }
  async function spend(n) {
    await db.collection('ttsUsage').doc(monthKey()).set({ chars: admin.firestore.FieldValue.increment(n), updatedAt: Date.now() }, { merge: true });
  }

  /* ---------- article → audio ---------- */
  async function loadArticle(id) {
    const s = await db.collection('articles').doc(id).get();
    if (!s.exists) return null;
    const a = s.data() || {};
    if (a.status && a.status !== 'published') return null;
    return a;
  }
  function prep(a) {
    const title = String(a.title || '').trim(), author = String(a.author || '').trim();
    const intro = `MindShift Books presents. ${title}.${author ? ' Written by ' + author + '.' : ''}`;
    const blocks = toBlocks(a.content || a.body || a.html || '');
    const chars = intro.length + blocks.reduce((n, b) => n + b.t.length, 0);
    const hash = crypto.createHash('sha1').update([ENGINE_VERSION, VOICE, intro, blocks.map(b => (b.h ? '#' : '') + b.t).join('\n')].join('|')).digest('hex').slice(0, 16);
    return { intro, blocks, chars, hash };
  }
  async function cached(id, hash) {
    const hit = readCache.get(id);
    if (hit && Date.now() - hit.t < 60000 && (!hash || hit.v.hash === hash)) return hit.v;
    const s = await db.collection('articleAudio').doc(id).get();
    const v = s.exists ? s.data() : null;
    readCache.set(id, { t: Date.now(), v: v || {} });
    return v;
  }

  async function make(id) {
    const a = await loadArticle(id);
    if (!a) return { error: 'not_found' };
    const p = prep(a);
    if (p.chars < 40) return { error: 'too_short' };
    if (p.chars > MAX_CHARS) return { error: 'too_long' };
    const have = await cached(id, p.hash);
    if (have && have.hash === p.hash && have.url) return { url: have.url, chars: have.chars };     // someone else made it first
    if ((await budgetLeft()) < p.chars) return { error: 'budget' };
    let mp3;
    if (PROVIDER === 'deepgram') mp3 = await makeDeepgram(p);
    else {
      const parts = toSsmlChunks(p.intro, p.blocks);
      const bufs = [];
      for (const part of parts) bufs.push(await synth(part));                                          // in order; 24 kHz mono mp3 frames join cleanly
      mp3 = Buffer.concat(bufs);
    }
    const url = await upload(mp3, `${id}_${p.hash.slice(0, 8)}`);
    await spend(p.chars);
    const doc = { hash: p.hash, url, chars: p.chars, bytes: mp3.length, voice: VOICE, createdAt: Date.now() };
    await db.collection('articleAudio').doc(id).set(doc);
    readCache.set(id, { t: Date.now(), v: doc });
    return { url, chars: p.chars };
  }

  /* ---------- routes ---------- */
  app.get('/api/listen/:id', async (req, res) => {
    try {
      const id = req.params.id;
      if (!ID_RE.test(id)) return res.status(400).json({ ok: false });
      const ok = configured();
      if (!ok) return res.json({ ok: true, available: false, ready: false });
      const have = await cached(id);
      // (a changed article is re-recorded next time someone signed-in taps Listen; until then the old recording stays playable)
      if (have && have.url) return res.json({ ok: true, available: true, ready: true, url: have.url, chars: have.chars });
      let left = 0; try { left = await budgetLeft(); } catch (_) {}
      res.json({ ok: true, available: left > 0, ready: false });
    } catch (e) {
      console.error('listen GET failed:', e.message);
      res.json({ ok: true, available: false, ready: false });
    }
  });

  const makeLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 8, keyGenerator: (req) => req.uid || req.ip, standardHeaders: true, legacyHeaders: false,
    message: { ok: false, error: 'rate' } });

  app.post('/api/listen/:id', requireUser, makeLimiter, async (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return res.status(400).json({ ok: false });
    if (!configured()) return res.json({ ok: false, error: 'not_configured' });
    try {
      if (!inflight.has(id)) inflight.set(id, make(id).finally(() => inflight.delete(id)));
      const r = await inflight.get(id);
      if (r.url) return res.json({ ok: true, ready: true, url: r.url, chars: r.chars });
      return res.json({ ok: false, error: r.error || 'failed' });
    } catch (e) {
      console.error('listen POST failed:', e.message);
      return res.json({ ok: false, error: 'failed' });
    }
  });
};
