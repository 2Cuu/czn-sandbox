// B214 (U153): game sound for the lab -- a small WebAudio player for the install's FMOD banks (server: assets/audio.py,
// /api/audio/*). What plays when follows the game (EV-368):
//  * AnimationNode command start: character -> event:/character/<model>/<command>, enemy -> event:/monster/<model>/<command>
//    (only commands that have an event; FX.run calls SND.command)
//  * BattleStage.onUseSkill -> GameSoundHelper.playBattleVoice({voice_type:COMMAND, command, stop_other_voice}): the card's
//    motion picks char_u_voice_play (model + motion) or char_voice combatant_<attack|defense|buff|debuff> (cure -> defense);
//    VOICE_ARRAY_ORDER plays the lines in turn, RANDOM any, RANDOM_ONCE each once before repeating. Enemies: monster_voice_play.
//  * stage music: wave / boss_mode_stage_component.bgm_map_base, looped the way the game loops it (B216, EV-370).
// Browsers start sound only after a click or key press. Settings (on / volumes / voice language) are kept in this browser.
const SND = (() => {
  // Lite mode skips all audio: zero listeners, zero AudioContext, zero bank/vorbis fetches, no sound button.
  const isLiteBoot = () => {
    try{
      const p = new URLSearchParams(location.search).get("lite");
      if(p === "1") return true;
      if(p === "0") return false;
      return localStorage.getItem("czn_lite") === "1";
    }catch(_){ return false; }
  };
  if(isLiteBoot()){
    const noop = () => null, noopAsync = () => Promise.resolve(null);
    return {disabled:true, load:noopAsync, setBgmHold:noop, syncPhase:noop, command:noop, action:noop, effect:noop, play:noopAsync, syncSpeed:noop, stopBattleSfx:noop};
  }
  const KEY = "czn.audio";
  let cfg = {on:false, master:.35, music:.55, sfx:.45, voice:.5, lang:"", bgm:"", v:3};   // bgm: "" stage music | "off" | an event path
  try{
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    if(!saved.v && saved.master === .8 && saved.music === .4 && saved.sfx === .8 && saved.voice === .9){
      delete saved.master; delete saved.music; delete saved.sfx; delete saved.voice;
    } else if((!saved.v || saved.v < 3) && saved.music === .25){
      saved.music = .55;   // FMOD bgm/* buses (-11..-15 dB) are now applied directly
    }
    Object.assign(cfg, saved, {v:3});
    if(Object.keys(saved).length && saved.v !== 3) localStorage.setItem(KEY, JSON.stringify(cfg));
  }catch(_){}
  let ctx = null, scene = null, lastSceneKey = "", bgm = null, bgmStopping = null, bgmPath = null, bgmPhase = 0, bgmActivePhase = 0, bgmPhases = 1, bgmParams = null, bgmParamKey = "", bgmActiveParamKey = "", bgmTurn = 0, bgmLogLen = 0, bgmGen = 0, voiceGen = 0, sfxGen = 0, juke = null, loading = null, bgmState = "", bgmHeld = false;
  const bus = {}, evs = new Map(), bufs = new Map(), bufBytes = new Map(), keepBuf = new Set(), voiceUrl = new Map(), order = {}, voices = new Set(), activeEv = new Map();
  const MAX_PCM_BYTES = 48 * 1024 * 1024, TARGET_PCM_BYTES = 36 * 1024 * 1024;
  let totalBufBytes = 0;
  const instant = () => typeof INSTANT === "function" && INSTANT();
  const liveSrc = new Set();
  let effectsSet = null, unitEvents = null;

  function ensure(){
    if(ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext; if(!AC) return null;
    ctx = new AC();
    ctx.addEventListener("statechange", () => {
      if(ctx && ctx.state === "running" && cfg.on && !bgmHeld && scene && !bgm && bgmState !== "loading") music();
    });
    bus.master = ctx.createGain(); bus.master.connect(ctx.destination);
    for(const k of ["music", "sfx", "voice"]){ bus[k] = ctx.createGain(); bus[k].connect(bus.master); }
    apply(); return ctx;
  }
  function apply(){
    if(!ctx) return;
    bus.master.gain.value = cfg.on ? +cfg.master : 0;
    for(const k of ["music", "sfx", "voice"]) bus[k].gain.value = +cfg[k];
  }
  function save(){ try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch(_) {} apply(); }
  const ready = () => cfg.on && ensure() && ctx.state === "running";
  // pick === true only from the music picker: (re)start the music once (B217). B218 (U157): the click / key listeners
  // pass their event here, which counted as a pick and restarted the song on every click -- so only `true` counts.
  function unlock(pick){
    if(!cfg.on) return;
    const c = ensure(); if(!c) return;
    const go = () => { if(cfg.on && (pick === true || (!bgmHeld && scene && !bgm && bgmState !== "loading"))) music(); };
    if(c.state === "closed") return;
    if(c.state !== "running") c.resume().then(go, () => {}); else go();
  }
  addEventListener("pointerdown", () => unlock(), true); addEventListener("keydown", () => unlock(), true);

  // B217 (U156): a failed download / decode is not remembered -- the next play tries again (it used to stay silent until
  // a reload). Events the game leaves empty (404) are remembered as empty. The recipe is asked under "&f=2": B214-B216
  // let browsers keep it for a day, so songs tried before B216 kept their old one-clip recipe; the server now has the
  // browser re-check it on every use.
  const retry = (map, key) => v => { if(v == null){ map.delete(key); console.warn("[sound] couldn't load", key); } return v; };
  const deleteBuf = url => {
    bufs.delete(url);
    keepBuf.delete(url);
    const sz = bufBytes.get(url);
    if(sz){ totalBufBytes = Math.max(0, totalBufBytes - sz); bufBytes.delete(url); }
  };
  const trimBufs = pinned => {
    if(totalBufBytes <= MAX_PCM_BYTES && bufs.size <= 384) return;
    for(const bk of [...bufs.keys()]){
      if(!keepBuf.has(bk) && bk !== pinned){
        deleteBuf(bk);
        if(totalBufBytes <= TARGET_PCM_BYTES && bufs.size <= 320) return;
      }
    }
    // If still over byte budget (e.g. many long SFX/voices), evict oldest keepBuf entries too
    if(totalBufBytes > MAX_PCM_BYTES){
      for(const bk of [...keepBuf]){
        if(bk !== pinned){
          deleteBuf(bk);
          if(totalBufBytes <= TARGET_PCM_BYTES) break;
        }
      }
    }
  };
  const buffer = url => {
    if(!url) return Promise.resolve(null);
    if(bufs.has(url)){
      const hit = bufs.get(url);
      bufs.delete(url);
      bufs.set(url, hit);
      return hit;
    }
    trimBufs(url);
    const p = fetch(url).then(r => r.ok ? r.arrayBuffer() : null)
      .then(ab => ab && ensure() ? ctx.decodeAudioData(ab) : null)
      .then(dec => {
        if(dec && bufs.has(url)){
          const sz = Math.max(0, (dec.length || 0) * Math.max(1, dec.numberOfChannels || 1) * 4);
          const prev = bufBytes.get(url) || 0;
          totalBufBytes = Math.max(0, totalBufBytes - prev) + sz;
          bufBytes.set(url, sz);
          trimBufs(url);
        }
        return dec;
      })
      .catch(() => null).then(retry(bufs, url));
    bufs.set(url, p);
    return p;
  };
  const normParams = obj => {
    if(!obj || typeof obj !== "object") return "";
    const ks = Object.keys(obj).filter(k => Number.isFinite(Number(obj[k]))).sort();
    return ks.length ? JSON.stringify(Object.fromEntries(ks.map(k => [k, Number(obj[k])]))) : "";
  };
  const event = (path, phase = 0, params = null) => {
    const p = phase > 0 ? (phase | 0) : 0;
    const pk = normParams(params);
    const key = `${path}${p > 0 ? "#p" + p : ""}${pk ? "#" + pk : ""}`;
    if(!evs.has(key)){
      if(evs.size >= 512) evs.delete(evs.keys().next().value);
      evs.set(key, fetch("api/audio/event?path=" + encodeURIComponent(path) + (p > 0 ? "&phase=" + p : "") + (pk ? "&params=" + encodeURIComponent(pk) : "") + "&f=3")
        .then(r => r.ok ? r.json() : r.status === 404 ? {clips:[]} : null).catch(() => null).then(retry(evs, key)));
    }
    return evs.get(key);
  };
  // B216 (U155, EV-370): play one event the way FMOD runs it -- a timeline cursor from 0: ordinary clips sound for the part
  // of them the cursor passes; "loops" clips (the timeline's A list) start when reached and then loop their own sample
  // (music) or play once (effects); a hold point stops the cursor there. Music repeats ev.loop (the loop region, or the
  // jukebox form's body .. repeat point, whose passes keep their tails) forever, scheduled sample-accurately ahead.
  // One sample is picked per clip from a multi-instrument's playlist. Returns a handle with stop().
  async function play(path, busName = "sfx", opt = {}){
    const music = !!opt.loop, mySfx = sfxGen;
    if(!ready() || (!music && instant())) return null;
    const ev = await event(path, opt.phase || 0, opt.params || null); if(!ev || !ev.clips.length || !ready() || (!music && (instant() || mySfx !== sfxGen))) return null;
    const pick = ev.clips.map(c => (c.urls && c.urls.length) ? c.urls[Math.floor(Math.random() * c.urls.length)] : null);
    if(busName !== "music") pick.forEach(u => { if(!u) return; keepBuf.delete(u); keepBuf.add(u); if(keepBuf.size > 256){ const first = keepBuf.values().next().value; deleteBuf(first); } });
    const got = await Promise.all(pick.map(buffer));
    if(!ready() || !got.some(Boolean) || (!music && (instant() || mySfx !== sfxGen))) return null;
    const evGain = ev.gain != null && Number.isFinite(ev.gain) ? Math.max(0, Math.min(4, ev.gain)) : 1;
    const maxInst = !music && ev.max_instances > 0 ? ev.max_instances : 0;
    const ownGain = evGain !== 1 && ctx.createGain ? (() => { const g = ctx.createGain(); g.gain.value = evGain; g.connect(bus[busName]); return g; })() : null;
    const dst = ownGain || bus[busName];
    const dropGain = () => { if(ownGain){ try{ ownGain.disconnect(); }catch(_){} } };
    const q = maxInst ? (activeEv.get(path) || []) : null;
    if(q){
      for(let k = q.length - 1; k >= 0; k--) if(q[k].stopped || !q[k].nodes.size) q.splice(k, 1);
      while(q.length >= maxInst){ const old = q.shift(); if(old && old.stop) old.stop(); }
    }
    const h = {nodes:new Set(), timer:0, stopped:false, urls:pick, phases:ev.phases || 1,
      stop(){ this.stopped = true; clearTimeout(this.timer); this.nodes.forEach(n => { liveSrc.delete(n); try{ n.stop(); }catch(_){} }); this.nodes.clear();
        dropGain();
        if(q){ const idx = q.indexOf(this); if(idx >= 0) q.splice(idx, 1); if(!q.length) activeEv.delete(path); } }};
    if(q){ q.push(h); activeEv.set(path, q); }
    const started = new Set();
    const lenOf = (c, i) => c.length || (got[i] ? got[i].duration : 0);
    const loop = music && ev.loop && ev.loop.end - ev.loop.start > .5 ? ev.loop : null;
    const end = ev.hold != null ? ev.hold : Math.max(0, ...ev.clips.map((c, i) => c.start + lenOf(c, i)));
    const voice = (buf, when, off, dur, loopLen) => {
      if(h.stopped) return;
      const s = ctx.createBufferSource(); s.buffer = buf; s.connect(dst);
      if(loopLen){ s.loop = true; s.loopStart = off; s.loopEnd = Math.min(off + loopLen, buf.duration); }
      s.onended = () => { h.nodes.delete(s); liveSrc.delete(s); if(!h.nodes.size){ if(!music) dropGain(); if(q){ const idx = q.indexOf(h); if(idx >= 0) q.splice(idx, 1); if(!q.length) activeEv.delete(path); } } };
      h.nodes.add(s);
      if(!music) liveSrc.add(s);
      if(dur == null) s.start(when, off); else s.start(when, off, dur);
    };
    // one cursor pass over timeline [a, b), starting at audio time `when`
    // Match the real game: battle speed only scales animations, never FMOD SFX/voice playback rate or clip duration.
    const pass = (a, b, when, tails) => ev.clips.forEach((c, i) => {
      const buf = got[i]; if(!buf) return;
      const len = lenOf(c, i), cEnd = c.start + len;
      const trim = c.offset > 0 ? c.offset : 0;
      if(c.loops){
        if(started.has(i) || c.start < a || c.start >= b) return;
        started.add(i);
        if(music) voice(buf, when + c.start - a, trim, null, len);
        else voice(buf, when + c.start - a, trim, Math.min(len, Math.max(0, buf.duration - trim)), 0);
        return;
      }
      if(c.start >= b || cEnd <= a || (tails && a > 0 && c.start < a)) return;
      const s0 = Math.max(c.start, a), e0 = tails ? cEnd : Math.min(cEnd, b), off = trim + (s0 - c.start);
      if(e0 <= s0 || off >= buf.duration) return;
      voice(buf, when + (s0 - a), off, Math.min(e0 - s0, buf.duration - off), 0);
    });
    const t0 = ctx.currentTime + .05;
    if(!loop){ pass(0, Math.max(end, .001), t0, false); if(!h.nodes.size){ h.stop(); return null; } return h; }
    pass(0, loop.end, t0, loop.tails);
    const P = loop.end - loop.start; let next = t0 + loop.end;
    const tick = () => {
      if(h.stopped || !ctx) return;
      while(next - ctx.currentTime < 4){ pass(loop.start, loop.end, next, loop.tails); next += P; }
      h.timer = setTimeout(tick, 1000);
    };
    tick();
    return h;
  }
  const stopAll = h => { if(!h) return; if(h.stop) h.stop(); else h.forEach(n => { try{ n.stop(); }catch(_){} }); };

  // ---- battle hooks
  function unitOf(a){
    if(!scene || !a) return null;
    if(a.kind === "member"){ const u = scene.members[a.uid]; return u ? {u, root:"character"} : null; }
    if(a.kind === "monster"){
      const m = (typeof S !== "undefined" && S && S.monsters || []).find(x => x.uid === a.uid);
      const u = m && scene.monsters[m.monster_id];
      if(!u) return null;
      const lm = m.model_id && String(m.model_id);
      const pick = (lm && lm !== u.model && u.alt && u.alt[lm]) || u;
      return {u: pick, root:"monster"};
    }
    return null;
  }
  // Explicit directing nodes and linked battle system effects use the original event path (EV-454).
  function effect(path){
    if(instant() || !cfg.on || typeof path !== "string") return null;
    path = path.trim().replace(/^event:\//, "");
    if(!path || path.includes("..") || path.startsWith("/")) return null;
    if(path.startsWith("effect/") && effectsSet && !effectsSet.has(path)) return null;
    if((path.startsWith("character/") || path.startsWith("monster/")) && unitEvents && !unitEvents.has(path)) return null;
    return play(path, "sfx");
  }
  function syncSpeed(){
    if(instant()) stopBattleSfx();
  }
  function command(a, name){
    if(instant() || !cfg.on) return;
    const x = unitOf(a); if(!x || !x.u.set.has(name)) return;
    play(`${x.root}/${x.u.model}/${name}`, "sfx");
  }
  function pick(key, row){
    const L = row.lines || []; if(!L.length) return null;
    if(/ORDER/.test(row.type)){ const i = order[key] || 0; order[key] = (i + 1) % L.length; return L[i % L.length]; }
    if(/ONCE/.test(row.type)){ let bag = order[key]; if(!Array.isArray(bag) || !bag.length) bag = order[key] = L.slice();
      return bag.splice(Math.floor(Math.random() * bag.length), 1)[0]; }
    return L[Math.floor(Math.random() * L.length)];
  }
  async function sayLine(model, line){
    const gen = ++voiceGen;
    const k = model + "/" + line + "/" + cfg.lang;
    if(!voiceUrl.has(k)){
      if(voiceUrl.size >= 256) voiceUrl.delete(voiceUrl.keys().next().value);
      voiceUrl.set(k, fetch(`api/audio/voice?model=${encodeURIComponent(model)}&line=${encodeURIComponent(line)}${cfg.lang ? "&lang=" + encodeURIComponent(cfg.lang) : ""}`)
        .then(r => r.ok ? r.json().then(j => j && j.url) : r.status === 404 ? null : Promise.reject())
        .catch(() => { voiceUrl.delete(k); return null; }));
    }
    const url = await voiceUrl.get(k); if(gen !== voiceGen || !url || !ready()) return;
    const buf = await buffer(url); if(gen !== voiceGen || !buf || !ready()) return;
    voices.forEach(n => { liveSrc.delete(n); try{ n.stop(); }catch(_){} }); voices.clear();      // stop_other_voice
    if(instant()) return;
    const src = ctx.createBufferSource(); src.buffer = buf;
    src.connect(bus.voice); src.start();
    voices.add(src); liveSrc.add(src);
    src.onended = () => { voices.delete(src); liveSrc.delete(src); };
  }
  function action(a, motion){
    if(instant() || !cfg.on || !motion) return;
    const x = unitOf(a); if(!x) return;
    const V = scene.voice || {}, m = String(motion);
    if(x.root === "character"){
      let row = (V.u[x.u.model] || {})[m], key = x.u.model + ":" + m;
      if(!row){
        const base = (m.match(/(attack|defense|buff|debuff|cure)/) || [])[1]; if(!base) return;
        const cmd = base === "cure" ? "defense" : base;
        row = V.char["combatant_" + cmd]; key = x.u.model + ":" + cmd;
      }
      const line = row && pick(key, row); if(line) sayLine(x.u.model, line);
    } else {
      const row = (V.monster[x.u.model] || {})[m]; const line = row && pick(x.u.model + ":" + m, row);
      if(line && x.u.set.has("voice/" + line)) play(`monster/${x.u.model}/voice/${line}`, "voice");
    }
  }
  // the track that should play: the user's pick (jukebox / any game music), else the stage's own music
  const wantBgm = () => cfg.bgm === "off" ? null : (cfg.bgm || (scene && scene.bgm) || null);
  function syncBgmPhase(){
    if(cfg.bgm || !scene || typeof S === "undefined" || !S){ bgmPhase = 0; bgmParams = null; bgmParamKey = ""; return 0; }
    const t = Number(S.turn || 1), ll = Number(S.log_len ?? (S.log ? S.log.length : 0));
    const rewound = t < bgmTurn || ll < bgmLogLen;
    if(rewound){ bgmPhase = 0; bgmParams = null; bgmParamKey = ""; }
    bgmTurn = t; bgmLogLen = ll;
    const alive = (S.monsters || []).filter(m => m && m.alive);
    const bpMap = scene.bgmParams;
    if(bpMap && alive.length){
      const next = {};
      for(const m of alive){
        const base = scene.monsters && scene.monsters[m.monster_id] && scene.monsters[m.monster_id].model;
        const mid = String(m.model_id || base || "");
        const st = m.stance || "normal";
        const row = bpMap[mid] && bpMap[mid][st];
        if(row && typeof row === "object"){
          for(const [k, v] of Object.entries(row)){
            const n = Number(v);
            if(Number.isFinite(n)) next[k] = n;
          }
        }
      }
      const nk = normParams(next);
      bgmParams = nk ? next : null;
      bgmParamKey = nk;
    } else if(rewound){
      bgmParams = null; bgmParamKey = "";
    }
    if(bgmPhases > 1){
      if(bgmParamKey){
        bgmPhase = 0;
      } else {
        const morphed = alive.some(m => {
          if(!m.model_id) return false;
          const base = scene.monsters && scene.monsters[m.monster_id] && scene.monsters[m.monster_id].model;
          return base && String(m.model_id) !== String(base);
        });
        if(morphed) bgmPhase = Math.min(bgmPhases - 1, Math.max(bgmPhase, 1));
      }
    }
    return bgmPhase;
  }
  const wantPhase = () => cfg.bgm ? 0 : Math.min(Math.max(0, bgmPhases - 1), bgmPhase);
  const wantParamKey = () => cfg.bgm ? "" : bgmParamKey;
  const bgmNeedsSwap = () => bgmPhases > 1 && (wantPhase() !== bgmActivePhase || wantParamKey() !== bgmActiveParamKey);
  // B217 (U156): only the music now playing stays decoded (a 75 s track is ~29 MB decoded; trying every jukebox song
  // used to keep them all until the browser ran short). The browser's file cache keeps the files, so going back to a
  // song costs only a short decode. The panel says what the music is doing (loading / playing / couldn't load).
  const drop = (h, keep) => { if(h && h.urls) h.urls.forEach(u => { if(!keepBuf.has(u) && !(keep && keep.urls && keep.urls.includes(u))) deleteBuf(u); }); };
  async function music(){
    const g = ++bgmGen, prevPath = bgmPath, prevPhase = bgmActivePhase, prevPKey = bgmActiveParamKey, nextPath = wantBgm();
    if(nextPath !== prevPath){ bgmPhase = 0; bgmPhases = 1; bgmActiveParamKey = ""; syncBgmPhase(); }
    const nextPhase = nextPath && !cfg.bgm ? wantPhase() : 0;
    const nextPKey = nextPath && !cfg.bgm ? wantParamKey() : "";
    const nextParams = nextPKey ? bgmParams : null;
    const phaseSwap = Boolean(cfg.on && nextPath && nextPath === prevPath && (nextPhase !== prevPhase || nextPKey !== prevPKey) && bgm);
    if(bgmStopping){ stopAll(bgmStopping); drop(bgmStopping); bgmStopping = null; }
    const old = bgm;
    if(!phaseSwap){ stopAll(old); } else { bgmStopping = old; }
    bgm = null; bgmPath = nextPath; bgmActivePhase = nextPhase; bgmActiveParamKey = nextPKey;
    if(!cfg.on || !bgmPath){ drop(old); bgmState = ""; status(); return; }
    if(bgmHeld){ stopAll(bgmStopping); bgmStopping = null; drop(old); bgmState = "held"; status(); return; }
    if(!ready()){ stopAll(bgmStopping); bgmStopping = null; drop(old); bgmState = "wait"; status(); return; }
    bgmState = "loading"; status();
    const ns = await play(bgmPath, "music", {loop:true, phase:nextPhase, params:nextParams});
    if(g !== bgmGen || bgmHeld){ stopAll(ns); drop(ns, bgm); if(bgmHeld){ bgmState = "held"; status(); } return; }
    if(bgmStopping){ stopAll(bgmStopping); bgmStopping = null; }
    drop(old, ns);
    bgm = ns; bgmPhases = (ns && ns.phases) || 1; bgmState = ns ? "playing" : "failed"; status();
    if(ns && bgmPhases > 1){ syncBgmPhase(); if(bgmNeedsSwap()) music(); }
  }
  function status(){
    const el = document.getElementById("sndBgmSt"); if(!el) return;
    const n = bgmPath ? musicName(bgmPath) : "";
    el.textContent = !cfg.on ? "" : bgmState === "wait" ? "Click anywhere to start the sound." : bgmState === "loading" ? "Loading " + n + "…"
      : bgmState === "playing" ? "▸ " + n : bgmState === "failed" ? "Couldn't load " + n + " — pick it again to retry." : "";
  }
  function sceneKey(){
    if(typeof S === "undefined" || !S) return "";
    const n = (S.replay && S.replay.config && S.replay.config.node) || "";
    const ms = (S.members || []).map(m => m.char_id).join(",");
    const es = (S.monsters || []).map(m => m.monster_id).join(",");
    return n + "|" + ms + "|" + es;
  }
  let loadingKey = "", sceneSeq = 0;
  function load(){
    const k = sceneKey();
    if(k && k === lastSceneKey && scene){
      syncBgmPhase();
      if(wantBgm() !== bgmPath || bgmNeedsSwap() || (!bgm && bgmState !== "loading")) music();
      return Promise.resolve(scene);
    }
    if(loading && k && loadingKey === k) return loading;
    const seq = ++sceneSeq;
    loadingKey = k;
    return loading = loadScene(k, seq).finally(() => { if(seq === sceneSeq){ loading = null; loadingKey = ""; } });
  }
  async function loadScene(k, seq){
    let j = null;
    try{ const r = await fetch("api/audio/scene"); j = r.ok ? await r.json() : null; }catch(_){ j = null; }
    if(seq !== sceneSeq) return scene;
    if(!j){ scene = null; lastSceneKey = ""; paint(); return null; }
    effectsSet = Array.isArray(j.effects) ? new Set(j.effects.map(x => "effect/" + x)) : null;
    unitEvents = new Set();
    for(const g of [j.members, j.monsters]) Object.values(g).forEach(u => {
      u.set = new Set(u.events || []);
      const prefix = g === j.members ? "character" : "monster";
      for(const ev of u.events || []) unitEvents.add(`${prefix}/${u.model}/${ev}`);
      if(prefix === "monster" && u.alt){
        const altOut = {};
        for(const [pm, evsArr] of Object.entries(u.alt)){
          altOut[pm] = { model: pm, set: new Set(evsArr || []) };
          for(const ev of evsArr || []) unitEvents.add(`monster/${pm}/${ev}`);
        }
        u.alt = altOut;
      }
    });
    const sameKey = Boolean(k && k === lastSceneKey);
    scene = j; lastSceneKey = k || "";
    if(!sameKey){ bgmPhase = 0; bgmParams = null; bgmParamKey = ""; bgmTurn = 0; bgmLogLen = 0; for(const ok of Object.keys(order)) delete order[ok]; }
    if(cfg.lang && !(j.langs || []).includes(cfg.lang)) cfg.lang = "";
    syncBgmPhase();
    if(wantBgm() !== bgmPath || bgmNeedsSwap() || (!bgm && bgmState !== "loading")) music();
    paint();
    return scene;
  }

  // B215 (U153): the game's jukebox (music_box / music_box_album: albums, track names, order) + every other bgm event
  function jukebox(){
    if(!juke) juke = fetch("api/audio/jukebox").then(r => r.ok ? r.json() : null).catch(() => null)
      .then(j => { if(!j) juke = null; return j; });
    return juke;
  }
  function musicName(path){
    const j = juke && juke.done;
    if(!path) return "";
    for(const al of (j && j.albums) || []) for(const t of al.tracks) if(t.path === path) return t.name;
    for(const o of (j && j.other) || []) if(o.path === path) return o.name;
    return path.split("/").pop().replace(/_/g, " ");
  }

  function stopBgmNow(nextState = ""){
    bgmGen++;
    if(bgmStopping){ stopAll(bgmStopping); drop(bgmStopping); bgmStopping = null; }
    if(bgm){ stopAll(bgm); drop(bgm); bgm = null; }
    if(nextState === "held"){
      if(bgmState === "loading" || bgmState === "playing"){ bgmState = "held"; status(); }
    } else {
      bgmState = nextState; status();
    }
  }
  // ---- top-bar button + settings popover
  function paint(){
    const b = document.getElementById("sndbtn"); if(b){
      const ico = cfg.on
        ? `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6v4h3l3.5 3V3L5.5 6h-3z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5"/><path d="M13.5 3.8a6 6 0 0 1 0 8.4"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6v4h3l3.5 3V3L5.5 6h-3z"/><path d="M11.5 6l3 4m0-4l-3 4"/></svg>`;
      b.innerHTML = `${ico}<span>${cfg.on ? "Sound" : "Muted"}</span>`;
      b.classList.toggle("is-on", !!cfg.on);
    }
    const p = document.getElementById("sndpop"); if(!p || p.hidden) return;
    if(!scene && !loading) load().then(paint);
    if(!juke) jukebox().then(j => { if(j && juke){ juke.done = j; paint(); } });
    const langs = (scene && scene.langs) || [], J = juke && juke.done;
    const opt = (v, label) => `<option value="${esc(v)}" ${cfg.bgm === v ? "selected" : ""}>${esc(label)}</option>`;
    const musicSel = `<select id="sndBgm">${opt("", "Stage music" + (scene && scene.bgm ? " — " + musicName(scene.bgm) : ""))}${opt("off", "Off")}`
      + (J ? J.albums.map(al => `<optgroup label="${esc("Jukebox · " + al.name)}">` + al.tracks.map(t => opt(t.path, t.name + (t.sub ? " (" + t.sub + ")" : ""))).join("") + "</optgroup>").join("")
           + [...new Set(J.other.map(o => o.group))].map(g => `<optgroup label="${esc("Other game music · " + g)}">`
               + J.other.filter(o => o.group === g).map(o => opt(o.path, o.name)).join("") + "</optgroup>").join("")
         : (cfg.bgm && cfg.bgm !== "off" ? opt(cfg.bgm, musicName(cfg.bgm)) : "") + '<option disabled>loading the jukebox…</option>') + "</select>";
    const sl = (k, label) => `<label>${label}<input type="range" min="0" max="1" step="0.05" value="${cfg[k]}" data-k="${k}"><b>${Math.round(cfg[k] * 100)}</b></label>`;
    p.innerHTML = `<label class="row"><input type="checkbox" id="sndOn" ${cfg.on ? "checked" : ""}> Game sound</label>
      ${sl("master", "Master")}${sl("music", "Music")}${sl("sfx", "Effects")}${sl("voice", "Voices")}
      <label>Music${musicSel}</label><div id="sndBgmSt" class="mut st"></div>
      <label>Voice language<select id="sndLang"><option value="">${!scene ? "loading…" : langs.length ? "first installed (" + langs[0] + ")" : "none installed"}</option>${langs.map(l => `<option ${l === cfg.lang ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="mut">Read live from the game's sound banks. Voice packs the game didn't download stay silent.</div>`;
    p.querySelector("#sndOn").onchange = e => {
      cfg.on = e.target.checked; save();
      if(cfg.on) unlock();
      else { stopBgmNow(""); stopBattleSfx(); }
      paint();
    };
    p.querySelectorAll("input[type=range]").forEach(el => el.oninput = () => { cfg[el.dataset.k] = +el.value; el.nextElementSibling.textContent = Math.round(el.value * 100); save(); });
    p.querySelector("#sndLang").onchange = e => { cfg.lang = e.target.value; save(); };
    p.querySelector("#sndBgm").onchange = e => { cfg.bgm = e.target.value; save(); unlock(true); };
    status();
  }
  function mount(){
    const gb = document.getElementById("gamebtn"); if(!gb || document.getElementById("sndbtn")) return;
    const b = document.createElement("button"); b.id = "sndbtn"; b.title = "Game sound: on / off, volumes, voice language";
    gb.parentNode.insertBefore(b, gb);
    const p = document.createElement("div"); p.id = "sndpop"; p.hidden = true; document.body.appendChild(p);
    const st = document.createElement("style");
    st.textContent = `#sndpop{position:fixed;z-index:60;top:52px;right:12px;width:332px;max-width:calc(100vw - 16px);box-sizing:border-box;background:var(--panel);border:1px solid var(--line2,rgba(255,255,255,.14));border-radius:6px;padding:12px 14px;box-shadow:0 16px 48px rgba(0,0,0,.65);font-size:12px;color:var(--text)}
      #sndpop label{display:grid;grid-template-columns:96px minmax(0,1fr) 34px;align-items:center;gap:8px;margin:7px 0}
      #sndpop input[type=range]{width:100%;min-width:0;margin:0;box-sizing:border-box}
      #sndpop select{width:100%;min-width:0;box-sizing:border-box}
      #sndpop label.row{display:flex} #sndpop b{text-align:right;font-weight:600;color:var(--mut)} #sndpop select{grid-column:2 / 4}
      #sndpop .mut{color:var(--mut);font-size:11px;margin-top:6px}
      #sndpop .st{margin:-4px 0 6px 104px;min-height:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`;
    document.head.appendChild(st);
    b.onclick = e => { e.stopPropagation(); p.hidden = !p.hidden; const r = b.getBoundingClientRect(); p.style.top = (r.bottom + 6) + "px"; p.style.right = Math.max(8, innerWidth - r.right) + "px"; paint(); };
    document.addEventListener("pointerdown", e => { if(!p.hidden && !p.contains(e.target) && !b.contains(e.target)) p.hidden = true; });
    paint();
  }
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
  function setBgmHold(hold){
    const next = Boolean(hold);
    if(next === bgmHeld) return;
    bgmHeld = next;
    if(bgmHeld){
      stopBgmNow("held");
    } else if(cfg.on && scene && !bgm && bgmState !== "loading"){
      music();
    }
  }
  function stopBattleSfx(){
    sfxGen++;
    voiceGen++;
    voices.forEach(n => { liveSrc.delete(n); try{ n.stop(); }catch(_){} });
    voices.clear();
    liveSrc.forEach(n => { try{ n.stop(); }catch(_){} });
    liveSrc.clear();
    for(const q of [...activeEv.values()]){
      for(const h of [...q]) if(h && h.stop) h.stop();
    }
    activeEv.clear();
  }
  function syncPhase(){ if(!cfg.on || bgmHeld || cfg.bgm || !scene || bgmPhases <= 1) return; syncBgmPhase(); if(bgmNeedsSwap() && bgmPath === wantBgm()) music(); }
  return {load, setBgmHold, syncPhase, command, action, effect, play, syncSpeed, stopBattleSfx};
})();
