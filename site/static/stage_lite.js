// Lite Stage Mode: low-CPU/VRAM static portrait stage with crisp CSS animations.
// Selected before loading game data so WebGL2 Spine, PostFX, atlases, and audio banks never load.
"use strict";
const STAGE_LITE = (() => {
  const L = {el: null, units: new Map(), boxes: new Map(), bw: 0, bh: 0, aimUid: null, holderUid: null, layoutSig: "", _s: null, _vh: null, _pk: -1, preloaded: new Set()};
  const PULSE_CLS = ["sl-lunge-r", "sl-lunge-l", "sl-cast", "sl-hit", "sl-heal", "sl-shield"];

  function isEnabled(){
    try{
      const p = new URLSearchParams(location.search).get("lite");
      return p === "1" ? true : p === "0" ? false : localStorage.getItem("czn_lite") === "1";
    }catch(_){ return false; }
  }
  function ensureHost(){
    if(L.el?.isConnected) return L.el;
    const board = document.getElementById("board"); if(!board) return null;
    let el = document.getElementById("stagelite");
    if(!el){
      el = document.createElement("div"); el.id = "stagelite"; el.setAttribute("aria-hidden", "true");
      el.innerHTML = `<div class="sl-bg"><div class="sl-grid"></div><div class="sl-glow"></div></div><div class="sl-units"></div>`;
      const st = document.getElementById("stage");
      if(st && st.parentNode === board) st.after(el); else board.prepend(el);
    }
    return (L.el = el);
  }
  function syncModeUI(){
    const on = typeof STAGE !== "undefined" && !!STAGE.lite;
    const b = document.getElementById("liteBadge"), n = document.getElementById("liteModeNote");
    if(b) b.hidden = !on;
    if(n) n.hidden = !on;
  }
  function mount(){ ensureHost(); document.body.classList.add("lite-mode"); L.layoutSig = ""; syncModeUI(); }
  function preloadImg(url){
    if(!url || L.preloaded.has(url)) return Promise.resolve();
    if(L.preloaded.size > 160) L.preloaded.clear();
    L.preloaded.add(url);
    return new Promise(r => { const im = new Image(); im.decoding = "async"; im.onload = im.onerror = r; im.src = url; });
  }
  const toUrl = p => (typeof ART !== "undefined" && ART.ok && p && typeof img === "function") ? img(p) : "";
  const mobArt = (scene, m) => { const b = scene?.monsters?.[m.monster_id]; return (b && m.model_id && b.alt_models?.[m.model_id]) || b || {}; };

  function makeUnitEl(kind, uid, name, src, fb, ego, grade, scaleGrade){
    const el = document.createElement("div"), isBoss = grade === "GRADE_BOSS", isElite = grade === "GRADE_ELITE";
    el.className = `sl-unit sl-${kind}${isBoss ? " is-boss" : isElite ? " is-elite" : ""}${scaleGrade === "LARGE" ? " is-large" : scaleGrade === "SMALL" ? " is-small" : ""}`;
    el.dataset.uid = uid;
    el.style.setProperty("--ec", (typeof EGO_COLOR !== "undefined" && EGO_COLOR[ego]) || "#c9cbd6");
    el.innerHTML = `<div class="sl-shd"></div><div class="sl-card"><div class="sl-frame">`
      + `<div class="sl-ini">${esc(typeof ini === "function" ? ini(name) : (name || "?").slice(0, 2).toUpperCase())}</div>`
      + (src ? `<img class="sl-pic" src="${esc(src)}" alt="" draggable="false"${fb ? ` data-fb="${esc(fb)}"` : ""}>` : "")
      + `<div class="sl-flash"></div>${isBoss ? `<span class="sl-tag boss">BOSS</span>` : isElite ? `<span class="sl-tag elite">ELITE</span>` : ""}`
      + `${kind === "ally" ? `<span class="sl-edot"></span>` : ""}</div><div class="sl-nm">${esc(name || "")}</div></div>`;
    const pic = el.querySelector(".sl-pic");
    if(pic) pic.onerror = () => { if(pic.dataset.fb && pic.src !== pic.dataset.fb){ pic.src = pic.dataset.fb; pic.dataset.fb = ""; } else pic.remove(); };
    return el;
  }

  async function sync(scene, s, preload = false){
    const layer = ensureHost()?.querySelector(".sl-units"); if(!layer || !s) return;
    const want = new Set(), preloads = [];
    const members = typeof partyOrder === "function" ? partyOrder(s.members || []) : (s.members || []);
    const monsters = typeof hudMonsters === "function" ? hudMonsters() : (s.monsters || []);

    const upsert = (uid, kind, name, src, fb, ego, grade, sg) => {
      want.add(uid);
      if(preload && src) preloads.push(preloadImg(src));
      let rec = L.units.get(uid);
      if(!rec || rec.kind !== kind || rec.imgSrc !== src || rec.grade !== grade){
        rec?.el?.remove();
        const el = makeUnitEl(kind, uid, name, src, fb, ego, grade, sg);
        layer.appendChild(el);
        rec = {el, kind, uid, imgSrc: src, grade, scaleGrade: sg};
        L.units.set(uid, rec);
      }
      return rec;
    };

    for(const m of members){
      const art = scene?.members?.[m.uid];
      const rec = upsert(m.uid, "ally", m.name, toUrl(art?.portrait || art?.face || art?.wide || `face/character/portrait_character_crop_${m.char_id}.sct`), "", art?.ego || "basic", "", "");
      rec.el.classList.toggle("is-col", !!m.collapsed);
      rec.el.classList.toggle("is-hold", L.holderUid === m.uid);
      rec.el.classList.remove("is-dead");
    }
    for(const m of monsters){
      const art = mobArt(scene, m), src = toUrl(art.portrait || art.face), fb = art.face && art.portrait && art.face !== art.portrait ? toUrl(art.face) : "";
      const rec = upsert(m.uid, "mob", m.name, src, fb, "", m.grade || art.grade || "", art.scale_grade || "");
      rec.el.classList.toggle("is-broken", !!m.broken || (m.tenacity_max > 0 && m.tenacity <= 0));
      rec.el.classList.toggle("is-down", !!(m.half_dead === "half_death" && m.hp <= 0));
      rec.el.classList.toggle("is-dead", !m.alive && !m.half_dead && !(typeof PENDING_KILL !== "undefined" && PENDING_KILL.has(m.uid)));
      rec.el.classList.toggle("is-aim", L.aimUid === m.uid);
    }
    for(const [uid, rec] of [...L.units]) if(!want.has(uid)){ rec.el?.remove(); L.units.delete(uid); L.boxes.delete(uid); }
    L._s = null; L.layoutSig = ""; layout(true);
    if(typeof markHudDirty === "function") markHudDirty();
    if(preloads.length) await Promise.all(preloads);
  }

  function layout(force = false){
    if(typeof S === "undefined" || !S) return false;
    const hst = typeof HAND !== "undefined" ? HAND.state : null;
    let bw = hst?.bw || 0, bh = hst?.bh || 0;
    if(!bw || !bh){
      const board = document.getElementById("board"); if(!board) return false;
      bw = board.clientWidth || 1280; bh = board.clientHeight || 720;
    }
    const vh = typeof VHUD !== "undefined" ? VHUD : null;
    const pkSet = typeof PENDING_KILL !== "undefined" ? PENDING_KILL : null;
    const pk = pkSet ? pkSet.size : 0;
    if(!force && bw === L.bw && bh === L.bh && L._s === S && L._vh === vh && L._pk === pk) return false;
    const members = typeof partyOrder === "function" ? partyOrder(S.members || []) : (S.members || []);
    const monsters = typeof hudMonsters === "function" ? hudMonsters() : (S.monsters || []);
    const sig = `${bw}x${bh}|${members.map(m => m.uid).join(",")}|${monsters.map(m => `${m.uid}:${m.alive ? 1 : 0}:${m.half_dead ? 1 : 0}:${pkSet?.has(m.uid) ? 1 : 0}`).join(",")}`;
    L._s = S; L._vh = vh; L._pk = pk;
    if(!force && sig === L.layoutSig) return false;
    L.layoutSig = sig; L.bw = bw; L.bh = bh;

    const compact = bw < 680, narrow = bw < 920;
    const topPad = Math.max(96, Math.min(160, bh * (compact ? 0.21 : 0.22))), botPad = Math.max(150, Math.min(255, bh * (compact ? 0.31 : 0.34)));
    const midY = topPad + Math.max(60, (bh - topPad - botPad) * 0.56);
    const baseH = Math.round(Math.max(74, Math.min(156, Math.min(bh * 0.24, bw * (compact ? 0.175 : 0.125))))), baseW = Math.round(baseH * 0.80);

    const place = (uid, cx, cy, w, h, z, minR) => {
      const x = cx - w / 2, y = cy - h / 2;
      L.boxes.set(uid, {x, y, w, h, cx, top: y, bottom: y + h, tx: cx, ty: cy, hx: cx, hy: y - 4, R: Math.max(w * 0.64, minR)});
      const el = L.units.get(uid)?.el;
      if(el){ el.style.width = w + "px"; el.style.height = h + "px"; el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; el.style.zIndex = String(z); }
    };

    const mn = Math.max(1, members.length), wAlly = Math.round(baseW * 0.94), hAlly = Math.round(baseH * 0.94);
    const allySpan = Math.min(bw * (compact ? 0.28 : 0.25), (mn - 1) * (baseW * 1.12));
    const allyCx = Math.max((compact ? 14 : 74) + allySpan / 2 + wAlly / 2, bw * (compact ? 0.22 : narrow ? 0.24 : 0.25));
    const stagger = compact ? [0, 14, 4] : [-8, 18, 4];
    members.forEach((m, i) => place(m.uid, allyCx + (mn > 1 ? i / (mn - 1) - 0.5 : 0) * allySpan, midY + stagger[i % 3], wAlly, hAlly, 10 + i, 48));

    const alive = monsters.filter(m => m.alive || m.half_dead || (typeof PENDING_KILL !== "undefined" && PENDING_KILL.has(m.uid)));
    const en = Math.max(1, alive.length), mobL = bw * (compact ? 0.46 : 0.52), mobR = bw * (compact ? 0.93 : 0.91), mobCx = (mobL + mobR) / 2;
    alive.forEach((m, i) => {
      const rec = L.units.get(m.uid), isBoss = m.grade === "GRADE_BOSS" || rec?.grade === "GRADE_BOSS";
      const mult = (isBoss ? 1.24 : rec?.scaleGrade === "LARGE" ? 1.14 : rec?.scaleGrade === "SMALL" ? 0.88 : 1) * (en >= 4 ? 0.84 : en === 3 ? 0.93 : 1);
      const w = Math.round(baseW * mult), h = Math.round(baseH * mult), step = en > 1 ? Math.min(Math.max(120, mobR - mobL) / en, w * 1.48) : 0;
      const yOff = en >= 3 ? (i % 2 === 0 ? -12 : 14) : en === 2 ? (i === 0 ? -8 : 10) : -6;
      place(m.uid, en > 1 ? mobCx - step * (en - 1) / 2 + i * step : mobCx, midY + yOff, w, h, 20 + (i % 2 ? 2 : 0) + (isBoss ? 1 : 0), 52);
    });
    if(typeof markHudDirty === "function") markHudDirty();
    return true;
  }

  function unitBox(uid){
    if(!L.boxes.has(uid)) layout(false);
    const b = L.boxes.get(uid); if(b) return b;
    const cx = (L.bw || 1280) * 0.72, top = (L.bh || 720) * 0.34;
    return {x: cx - 50, y: top, w: 100, h: 120, cx, top, bottom: top + 120, tx: cx, ty: top + 60, hx: cx, hy: top - 4, R: 62};
  }
  function pulse(uid, cls, durMs = 280){
    if(typeof INSTANT === "function" && INSTANT()) return;
    if(uid === "party"){ for(const r of L.units.values()) if(r.kind === "ally") pulse(r.uid, cls, durMs); return; }
    const rec = L.units.get(uid); if(!rec?.el || rec.el.classList.contains("is-dead")) return;
    rec.el.classList.remove(...PULSE_CLS); void rec.el.offsetWidth; rec.el.classList.add(cls);
    clearTimeout(rec._pt);
    rec._pt = setTimeout(() => rec.el.classList.remove(cls), Math.max(80, typeof TS === "function" ? TS(durMs) : durMs));
  }
  function die(uid){
    if(typeof PENDING_KILL !== "undefined") PENDING_KILL.delete(uid);
    if(typeof vhudMarkKill === "function") vhudMarkKill(uid);
    L._s = null;
    const rec = uid !== "party" && L.units.get(uid); if(!rec?.el) return;
    if(typeof INSTANT === "function" && INSTANT()){ rec.el.classList.add("is-dead"); return; }
    rec.el.classList.add("sl-die"); clearTimeout(rec._dt);
    rec._dt = setTimeout(() => { rec.el?.classList.remove("sl-die"); rec.el?.classList.add("is-dead"); }, Math.max(80, typeof TS === "function" ? TS(260) : 260));
  }
  const setFlag = (field, cls, uid) => {
    if(L[field] === uid) return;
    if(L[field]) L.units.get(L[field])?.el?.classList.remove(cls);
    L[field] = uid || null;
    if(L[field]) L.units.get(L[field])?.el?.classList.add(cls);
  };
  const setHolder = uid => setFlag("holderUid", "is-hold", uid);
  const setAim = uid => setFlag("aimUid", "is-aim", uid);
  const tick = () => { const moved = layout(false); setAim((typeof sel !== "undefined" && sel?.needs_target && typeof AIM !== "undefined") ? AIM.uid : null); return moved; };
  function stop(){
    for(const r of L.units.values()){ clearTimeout(r._pt); clearTimeout(r._dt); r.el?.classList.remove(...PULSE_CLS, "sl-die", "is-hold", "is-aim"); }
    L.holderUid = L.aimUid = null; L._s = null;
    if(typeof S !== "undefined" && S && typeof ART !== "undefined" && ART.scene) sync(ART.scene, S, false);
  }
  const wait = ms => { const t = typeof TS === "function" ? TS(ms) : ms; return t <= 0 ? Promise.resolve() : new Promise(r => setTimeout(r, t)); };

  async function runAction(a, rest, myGen){
    if(myGen !== DIRECT_GEN) return;
    if(a.kind === "misc"){
      const evs = a.events || [];
      for(let i = 0; i < evs.length; i++){
        if(myGen !== DIRECT_GEN) return;
        const e = evs[i];
        if(e.kind === "damage"){ showVolley({targets: new Set([e.data?.target]), events: [e]}); await wait(70); }
        else if(e.kind === "kill"){ die(e.data?.target); await wait(160); }
        else if(e.kind === "wave" && /appears|begins/.test(e.text || "")){
          await wait(240); if(myGen !== DIRECT_GEN) return;
          await sync(ART.scene, S, false); if(myGen !== DIRECT_GEN) return;
          if(typeof vhudRevealWave === "function") vhudRevealWave(e.data?.wave, evs.slice(i + 1).concat((rest || []).flatMap(x => x.events || [])));
        } else showEvents([e]);
      }
      return;
    }
    const d = a.head?.data || {}, {vs, other} = volleys(a.events || []), isMon = a.kind === "monster";
    const owner = isMon ? d.unit : (a.kind === "trig" ? d.by : d.owner);
    if(owner) pulse(owner, vs.length ? (isMon ? "sl-lunge-l" : "sl-lunge-r") : "sl-cast", 240);
    await wait(vs.length ? 80 : 60); if(myGen !== DIRECT_GEN) return;
    if(other.length) showEvents(other, {});
    const capVs = vs.length > 16 ? [...vs.slice(0, 6), ...vs.slice(-2)] : vs;
    for(let vi = 0; vi < vs.length; vi++){
      if(myGen !== DIRECT_GEN) return;
      showVolley(vs[vi]);
      if(vs.length <= 16 && vi < vs.length - 1) await wait(90);
      else if(vs.length > 16 && capVs.includes(vs[vi])) await wait(25);
    }
    await wait(isMon ? 140 : 60);
  }
  function animate(acts){
    const blocking = Boolean(S?.result || acts.some(a => a.kind === "monster" || (a.events || []).some(e => /^(turn|wave|result)$/.test(e.kind))));
    if(blocking){ if(LOCK.anim === 0) LOCK.since = performance.now(); LOCK.anim++; updateLock(); }
    const gen = DIRECT_GEN;
    directing = directing.then(async () => {
      for(let k = 0; k < acts.length; k++){
        if(gen !== DIRECT_GEN) return;
        if(LOCK.anim > 0) LOCK.since = performance.now();
        if(INSTANT()){
          if(VHUD) flushVisualHud(true);
          for(const e of [acts[k].head, ...(acts[k].events || [])]) if(e?.kind === "kill" && e.data?.target) die(e.data.target);
        } else await runAction(acts[k], acts.slice(k + 1), gen);
      }
    }).catch(e => console.error("[stage_lite animate]", e))
      .finally(() => { if(blocking && gen === DIRECT_GEN){ LOCK.anim = Math.max(0, LOCK.anim - 1); updateLock(); } });
  }

  return {isEnabled, mount, sync, layout, unitBox, pulse, die, setHolder, setAim, tick, stop, animate, syncModeUI, get units(){ return L.units; }};
})();
