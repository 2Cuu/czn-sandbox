// hand.js -- the battle hand, laid out, moved and played the way the game does it (U76 / B35, EV-171).
//
// Layout notes (all layout files are read live from the local install):
//  * wnd/game_hud_hand.csb  card_root/<n>/card[i]: the slot of card i in a hand of n (pos, scale .32-.36, rotation
//    -10..10); n_use/card_use: where a targeted card waits (640,186) x0.4.  CardLayoutSkill.calc: setup = slot, z = i+10.
//  * Card layout updateLayout (every frame): dt = min(dt, .02); per x / y / scale / rotation
//    d = target - cur; |d| > 2 px (.01 for scale / rotation) -> cur += d * dt * speed (never past the target), else
//    snap. speed 20 (setSpeed 30 after a draw), boost 2 while another card is selected.
//  * Card selection layout: _pick -> (660, 360) x0.78 rot 0 on top; _pickOther -> setup y-10; selectOther -> setup
//    y-90 boost 2; selected -> card_use; controllCard (free drag) -> (touch x, touch y-20) x0.6 rot 0; use -> ScaleTo
//    0.1 in 0.1 s; idle cards sit 70 lower on the enemy turn.
//  * Deck hand touch handling: onTouchBegin / onTouchMoved / onTouchEnd / doPickCard / doSelectCard + game_ui_config:
//    press = pick (the card comes up big in the middle, its tooltip beside it, the damage preview runs); sliding 70 px
//    sideways picks the card under the finger instead; raised 20 px and above CARD_SELECT_BOTTOM_LINE (120 from the
//    bottom) = select (not enough AP -> "Not enough AP." and it drops back); a targeted card goes to card_use and the
//    aim line follows the pointer, an untargeted one follows the pointer; back below the line = unselect; release =
//    use (on an enemy for a targeted card) or back to the hand. A plain tap does nothing else.
//  * playDrawPhaseAction / func: drawn cards leave the bottom-left corner every 68 ms at x0.15 and ease (quartic out,
//    slot.x/1280/2 s; rotation / scale 0.2 s) to their slot 70 lower, then glide up after 250 ms.
//    procMakeCards / readyDraw: created cards drop from above (slot + 800 -> slot + 350 in 0.067 s quintic out) and glide.
//  * GameCardSelectHandUI (wnd/game_card_select_hand.csb): the in-hand picker -- see openPicker below.
"use strict";
const HAND = (() => {
  const SELECT_LINE = 120, CANCEL_LINE = 92, SHIFT_Y = 20, SWITCH_X = 70;
  const PICK_T = {x: 660, y: 360, s: 0.78, r: 0};
  const FREE_S = 0.6;
  const ST = {IDLE: 0, PICK: 3, SEL_T: 4, SEL_F: 5, ENTRY: 20, USE: 21, ROW: 22, GONE: 23, USING: 24};
  const SMALL = 122, BIG = 210;            // .gcard base widths in CSS px; drawn at 436 x layout scale design px
  const H = {slots: null, use: {x: 640, y: 186, s: 0.4, r: 0}, cards: new Map(), order: [], pick: null, sel: null,
             touch: null, ptr: {x: 640, y: 0}, lowered: false, raf: 0, last: 0, ext: false, dirty: false,
             bw: 0, bh: 0, _obs: null, _resized: false, _board: null, picker: null, layer: null, loaded: null};
  const now = () => performance.now();
  const qOut = k => 1 - Math.pow(1 - k, 4), quOut = k => 1 - Math.pow(1 - k, 5), cOut = k => 1 - Math.pow(1 - k, 3);
  const qIn = k => k * k * k * k;
  function log(...a){ if(typeof fxlog === "function") fxlog("HAND", ...a); }

  // ---------------- layout ----------------
  function loadLayout(){
    if(H.loaded) return H.loaded;
    H.loaded = (async () => {
      try{
        const d = await CSB.load("wnd/game_hud_hand.csb"); if(!d || !d.root) throw new Error("no csb");
        const kid = (n, name) => (n && n.children || []).find(c => c.name === name);
        const root = kid(d.root, "card_root"), slots = {};
        const rs = root.scale ? root.scale[0] : 1, [rx, ry] = root.pos || [0, 0];
        for(const g of root.children || []){
          const n = +g.name; if(!n) continue;
          slots[n] = (g.children || []).filter(c => c.name === "card").map(c => ({x: rx + c.pos[0] * rs, y: ry + c.pos[1] * rs, s: c.scale[0] * rs, r: (c.rot || [0])[0] || 0}));
        }
        const nu = kid(d.root, "n_use"), cu = kid(nu, "card_use");
        if(nu && cu) H.use = {x: nu.pos[0] + cu.pos[0] * nu.scale[0], y: nu.pos[1] + cu.pos[1] * nu.scale[1], s: cu.scale[0] * nu.scale[0], r: (cu.rot || [0])[0] || 0};
        H.slots = slots; log("layout from wnd/game_hud_hand.csb:", Object.keys(slots).length, "hand sizes; card_use", JSON.stringify(H.use));
      }catch(e){ console.warn("hand layout: game csb unavailable, using a plain fan", e); H.slots = null; }
      retarget();
    })();
    return H.loaded;
  }
  function slotsFor(n){
    if(H.slots){
      if(H.slots[n]) return H.slots[n];
      const keys = Object.keys(H.slots).map(Number).filter(k => k > 0 && H.slots[k]?.length >= k);
      const mx = keys.length ? Math.max(...keys) : 0;
      if(mx > 0 && n > mx){ const a = H.slots[mx][0], b = H.slots[mx][mx - 1];      // more cards than authored: spread evenly
        return Array.from({length: n}, (_, i) => { const t = n > 1 ? i / (n - 1) : .5; return {x: a.x + (b.x - a.x) * t, y: a.y + (40 - a.y) * Math.sin(Math.PI * t), s: a.s, r: a.r + (b.r - a.r) * t}; }); }
    }
    // no game files: a plain fan of the same size
    return Array.from({length: n}, (_, i) => { const t = n > 1 ? i / (n - 1) : .5, span = Math.min(626, 90 * (n - 1));
      return {x: 640 - span / 2 + span * t, y: 40 - 28 * Math.pow(2 * t - 1, 2) * (n > 2 ? 1 : 0), s: n <= 4 ? 0.36 : 0.32, r: (t - .5) * Math.min(20, 3 * n)}; });
  }
  function ensureBoardSize(){
    const B = H._board || (H._board = $("#board"));
    if(!B) return null;
    if(!H._obs && typeof ResizeObserver !== "undefined"){
      H._obs = new ResizeObserver(entries => {
        const cr = entries[0] && entries[0].contentRect;
        if(!cr) return;
        const w = Math.round(cr.width), h = Math.round(cr.height);
        if(w > 0 && h > 0 && (w !== H.bw || h !== H.bh)){ H.bw = w; H.bh = h; H._resized = true; H.dirty = true; }
      });
      H._obs.observe(B);
    }
    if(!H.bw || !H.bh){ H.bw = B.clientWidth; H.bh = B.clientHeight; if(H.bw && H.bh) H._resized = true; }
    return B;
  }
  function scaleOf(bw, bh){
    if(typeof CSB !== "undefined" && CSB.hudScale) return CSB.hudScale(bw, bh);
    return (bh || 720) / 720;
  }
  function geo(){
    ensureBoardSize();
    const bw = H.bw || 1280, bh = H.bh || 720, k = scaleOf(bw, bh);
    return {bw, bh, k, X: x => bw / 2 + (x - 640) * k, Y: y => bh - y * k, left: 640 - bw / 2 / k};
  }
  function cardTransform(uid){
    const o = H.cards.get(uid);
    if(!o || !o.el || !o.el.isConnected) return null;
    ensureBoardSize();
    const bw = H.bw, bh = H.bh;
    if(!bw || !bh) return null;
    const k = scaleOf(bw, bh), s = o.cur.s, w = 436 * s * k, h = w * 1.52;
    const big = o.big != null ? o.big : s > 0.38;
    const base = big ? BIG : SMALL, f = w / base;
    return {
      x: bw / 2 + (o.cur.x - 640) * k,
      y: o.cur.y * k,
      w, h,
      artW: (base - 6) * f,
      artH: (base * 1.52 - 6) * f,
      rot: o.cur.r,
      s, big, bw, bh,
    };
  }
  function toDesign(ev){
    const B = $("#board").getBoundingClientRect(), k = scaleOf(B.width, B.height);
    return {x: 640 + (ev.clientX - B.left - B.width / 2) / k, y: (B.bottom - ev.clientY) / k};
  }
  // where a pile icon sits, in design coordinates
  function pileAt(sel){
    const el = typeof sel === "string" ? document.querySelector(sel) : sel; if(!el) return {x: 60, y: 200};
    const r = el.getBoundingClientRect(), B = $("#board").getBoundingClientRect(), k = scaleOf(B.width, B.height);
    return {x: 640 + (r.left + r.width / 2 - B.left - B.width / 2) / k, y: (B.bottom - (r.top + r.height / 2)) / k};
  }
  // Axis-aligned horizontal half-width of a 436x663 card rotated by rDeg degrees (in design px)
  function rotHalfW(s, rDeg){
    const rad = Math.abs(rDeg || 0) * Math.PI / 180;
    return (218 * Math.cos(rad) + 331.5 * Math.sin(rad)) * s;
  }
  // Safe horizontal lane between left Ego bar and right End Turn button (in design px) so hand cards never overlap them.
  function safeLane(g){
    const bw = g.bw, k = g.k;
    const hasGhud = document.body && document.body.classList.contains("ghud-on");
    // Left Ego skills footprint in CSS px: ~218*k with native GHUD, or compact #egobar fallback
    const leftPx = (hasGhud ? 218 * k : Math.min(188, bw * 0.30)) + 10;
    // Right End Turn button footprint in CSS px (matches #endturn.art calc(124px * var(--hud-k, 1)) clamped 58..124)
    const etW = Math.max(58, Math.min(124, 124 * k));
    const etPad = Math.max(6, Math.min(14, 14 * k));
    const rightPx = etW + etPad + 16;
    const safeL = 640 + (leftPx - bw / 2) / k;
    const safeR = 640 + (bw - rightPx - bw / 2) / k;
    return {L: safeL, R: safeR, W: safeR - safeL, cx: (safeL + safeR) / 2};
  }
  function fitFan(n){
    const raw = slotsFor(n);
    if(!raw.length) return [];
    const g = geo();
    const lane = safeLane(g);
    const s0 = raw[0].s || 0.32;
    const cw0 = 436 * s0;
    let natL = Infinity, natR = -Infinity;
    for(const sl of raw){
      const hw = rotHalfW(sl.s || s0, sl.r);
      if(sl.x - hw < natL) natL = sl.x - hw;
      if(sl.x + hw > natR) natR = sl.x + hw;
    }
    // Wide screens: exact native game fan unchanged when rotated edges clear both Ego & End Turn
    if(natL >= lane.L && natR <= lane.R) return raw;
    const safeW = Math.max(120, lane.W);
    // Keep cards readable while preventing left/right rotated-edge collision with Ego bar & End Turn
    const minS = g.bw < 520 ? 0.24 : 0.22;
    const targetCardW = n <= 1 ? Math.min(cw0, safeW * 0.85) : Math.min(cw0, Math.max(436 * minS, safeW / Math.min(n, 4.2)));
    const sEff = Math.min(s0, Math.max(minS, targetCardW / 436));
    const maxEdgeRot = Math.max(Math.abs(raw[0].r || 0), Math.abs(raw[n - 1].r || 0));
    const natSpan = n > 1 ? Math.max(1, raw[n - 1].x - raw[0].x) : 0;
    // Two-pass exact fit accounting for compressed edge tilt
    let edgeW = 2 * rotHalfW(sEff, maxEdgeRot * 0.72);
    let availSpan = Math.max(0, safeW - edgeW);
    let useSpan = Math.min(natSpan, availSpan);
    let ratio = natSpan > 0 ? Math.min(1, useSpan / natSpan) : 1;
    const tiltK = ratio * (ratio < 0.9 ? 0.68 : 0.85);
    edgeW = 2 * rotHalfW(sEff, maxEdgeRot * tiltK);
    availSpan = Math.max(0, safeW - edgeW);
    useSpan = Math.min(natSpan, availSpan);
    ratio = natSpan > 0 ? Math.min(1, useSpan / natSpan) : 1;
    const yLift = ratio < 0.85 ? (1 - ratio) * 16 : 0;
    return raw.map((sl, i) => {
      const t = n > 1 ? (i / (n - 1) - 0.5) : 0;
      return {
        x: lane.cx + t * useSpan,
        y: sl.y + yLift,
        s: Math.min(sl.s || s0, sEff),
        r: (sl.r || 0) * ratio * (ratio < 0.9 ? 0.68 : 0.85),
      };
    });
  }
  function pickTarget(g){
    const maxSw = (g.bw * 0.58) / (436 * g.k);
    const maxSh = (g.bh * 0.66) / (436 * 1.52 * g.k);
    const s = Math.max(0.38, Math.min(PICK_T.s, maxSw, maxSh));
    const x = g.bw < 720 ? 640 : PICK_T.x;
    const maxY = (g.bh / g.k) - (436 * 1.52 * s) * 0.54;
    const y = Math.min(PICK_T.y, Math.max(150, maxY));
    return {x, y, s, r: 0, z: 10000};
  }

  // ---------------- per-card state ----------------
  function make(c){
    const el = document.createElement("div"); el.className = "hcd"; el.dataset.uid = c.uid;
    H.layer.appendChild(el);
    const o = {uid: c.uid, el, c, html: "", tipk: null, cur: {x: 640, y: -200, s: .32, r: 0}, tgt: {x: 640, y: -200, s: .32, r: 0, z: 10},
               st: ST.IDLE, speed: 20, boost: 1, tw: null, wait: 0, big: null};
    H.cards.set(c.uid, o); fill(o, c); return o;
  }
  function fill(o, c){
    o.c = c;
    const html = cardHtml(c, false), key = html.replace(/ data-tip="\d+"/, "");
    if(key === o.html) return;
    o.html = key; o.el.innerHTML = html;
    const g = o.el.querySelector(".gcard");
    if(g && g.dataset.tip){ o.tipk = g.dataset.tip; g.removeAttribute("data-tip"); g.removeAttribute("data-tipm"); }   // the game shows it on press
  }
  function setupOf(i, n, fitted){ const arr = fitted || fitFan(n), s = arr[i] || {x: 640, y: 40, s: .32, r: 0}; return {x: s.x, y: s.y, s: s.s, r: s.r, z: i + 10}; }
  function handList(){ return H.order.filter(u => { const o = H.cards.get(u); return o && o.st !== ST.ROW && o.st !== ST.USING && o.st !== ST.GONE && o.st !== ST.USE; }); }
  function retarget(){
    const list = handList(), n = list.length;
    const g = geo(), fitted = fitFan(n);
    list.forEach((u, i) => {
      const o = H.cards.get(u); let t = setupOf(i, n, fitted);
      if(o.st === ST.PICK) t = pickTarget(g);
      else if(o.st === ST.SEL_T) t = Object.assign({}, H.use, {z: 10000});
      else if(o.st === ST.SEL_F) t = {x: H.ptr.x, y: H.ptr.y - 20, s: FREE_S, r: 0, z: 10000};
      else {
        if(H.sel != null) t.y -= 90; else if(H.pick != null) t.y -= 10;
        if(H.lowered && !H.picker) t.y -= 70;
      }
      o.boost = H.sel != null && o.st === ST.IDLE ? 2 : 1;
      o.tgt = t;
    });
    if(H.picker) layoutRow();
    kick();
  }
  function setExternalLoop(on){
    H.ext = !!on;
    if(H.ext && H.raf){ cancelAnimationFrame(H.raf); H.raf = 0; H.dirty = true; }
    else if(!H.ext && H.dirty) kick();
  }
  function kick(){
    if(H.ext){ if(!H.dirty) H.last = now(); H.dirty = true; return; }
    if(!H.raf){ H.last = now(); H.raf = requestAnimationFrame(frame); }
  }
  const SNAP_PROPS = [["x", .35], ["y", .35], ["s", .002], ["r", .02]];
  function step(t){
    const B = ensureBoardSize(); if(!B) return false;
    const resized = H._resized;
    if(resized){
      H._resized = false;
      const k = scaleOf(H.bw, H.bh);
      B.style.setProperty("--hud-k", k.toFixed(4));
      if(H.picker && H.picker.win && typeof CSB !== "undefined") CSB.fit(H.picker.win.stage, B);
      retarget();
      H.dirty = true;
    }
    if(!H.dirty) return false;
    const g = geo();
    const ts = t != null ? t : now();
    const dt = H.last ? Math.min(0.02, Math.max(0, (ts - H.last) / 1000)) : 0;
    H.last = ts;
    let moving = false, updated = resized;
    for(const o of H.cards.values()){
      if(o.wait){ if(ts < o.wait){ moving = true; continue; } o.wait = 0; o.el.style.visibility = ""; if(o.onstart){ const f = o.onstart; o.onstart = null; f(o, ts); } updated = true; }
      if(o.tw){
        const tw = o.tw;
        for(const tr of tw.tracks){ const k = Math.min(1, Math.max(0, (ts - tw.t0) / tr.dur)), e = tr.ease(k);
          for(const p of tr.props) o.cur[p] = tr.from[p] + (tr.to[p] - tr.from[p]) * e; }
        if(ts - tw.t0 >= tw.end){ o.tw = null; if(tw.then) tw.then(o); }
        moving = true; updated = true;
      } else if(o.st !== ST.GONE){
        const sp = o.speed * o.boost, alpha = dt > 0 ? 1 - Math.exp(-sp * dt) : 0;
        for(let pi = 0; pi < 4; pi++){
          const p = SNAP_PROPS[pi][0], th = SNAP_PROPS[pi][1];
          const d = o.tgt[p] - o.cur[p];
          if(Math.abs(d) > th){ const dv = d * alpha; o.cur[p] = Math.abs(dv) >= Math.abs(d) ? o.tgt[p] : o.cur[p] + dv; moving = true; updated = true; }
          else if(o.cur[p] !== o.tgt[p]){ o.cur[p] = o.tgt[p]; updated = true; }
        }
      }
      apply(o, g);
    }
    H.dirty = moving;
    if(!moving) H.last = 0;
    if(!H.ext && sel && !sel.ego && sel.needs_target && typeof drawAim === "function") drawAim(0);
    return updated || moving;
  }
  function frame(t){
    H.raf = 0;
    H.dirty = true;
    const active = step(t);
    if(H.dirty && !H.ext) H.raf = requestAnimationFrame(frame);
    return active;
  }
  function apply(o, g){
    const big = o.cur.s > 0.38;
    if(big !== o.big){ o.big = big; o.el.classList.toggle("big", big); }
    const base = big ? BIG : SMALL, f = 436 * o.cur.s * g.k / base;
    const X = g.X(o.cur.x), Y = g.Y(o.cur.y);
    const tf = `translate(${(X - base / 2).toFixed(1)}px,${(Y - base * 0.76).toFixed(1)}px) rotate(${o.cur.r.toFixed(2)}deg) scale(${f.toFixed(4)})`;
    if(tf !== o._lastTf){ o._lastTf = tf; o.el.style.transform = tf; }
    const z = o.tw && o.tw.z != null ? o.tw.z : o.tgt.z;
    if(z !== o._lastZ){ o._lastZ = z; o.el.style.zIndex = z; }
  }
  function snapAll(){ for(const o of H.cards.values()){ if(o.tw || o.wait) continue; Object.assign(o.cur, {x: o.tgt.x, y: o.tgt.y, s: o.tgt.s, r: o.tgt.r}); apply(o, geo()); } }

  // ---------------- sync with a new battle state ----------------
  // prev: the previous state (null = no animation), s: the new one, entries: the log lines this step added
  function sync(prev, s, entries){
    if(!H.layer) H.layer = $("#hand");
    loadLayout();
    const anim = !!prev && !INSTANT() && entries && entries.length;
    const inHand = new Set(s.hand.map(c => c.uid));
    const played = new Set((entries || []).filter(e => e.kind === "card" && e.data).map(e => +e.data.card));
    // the current selection belongs to the UI: a finished / refused action drops it
    if(H.sel != null && (!sel || sel.ego || sel.uid !== H.sel)){ const o = H.cards.get(H.sel); if(o && o.st !== ST.USE) o.st = ST.IDLE; H.sel = null; }
    // cards that left the hand
    const toEx = prev && s.piles.exhaust > prev.piles.exhaust;
    let gone = 0;
    if(!anim) document.querySelectorAll("#board > .htrail").forEach(el => el.remove());
    for(const [u, o] of [...H.cards]){
      if(inHand.has(u)) continue;
      if(!anim){ o.tw = null; o.wait = 0; o.onstart = null; o.el.remove(); H.cards.delete(u); continue; }
      if(o.st === ST.GONE) continue;
      if(o.st === ST.ROW || o.st === ST.USING){ o.st = ST.IDLE; }
      if(played.has(u)) useOut(o);
      else flyOut(o, toEx ? "#piles .pileb.small" : ($("#pgravei") || "#gpile"), gone++);
    }
    if(H.pick != null && !inHand.has(H.pick)){ H.pick = null; unpinTip(); }
    liftLayer();
    // arrivals follow the log: each drawn card in turn (68 ms apart, playDrawPhaseAction), a card-triggered effect
    // pauses the stream (the game resolves each draw before the next)
    const at = {}; let t = 0;
    for(const e of entries || []){
      const u = e.data && e.data.card != null ? +e.data.card : null;
      if((e.kind === "draw" || e.kind === "create") && u != null && !(u in at)){ at[u] = t; t += 68; }
      else if(e.kind === "trigger" && u != null && inHand.has(u)){ t = Math.max(t, (at[u] ?? 0) + 380); t += 420; }
    }
    const fresh = [];
    for(const c of s.hand){
      let o = H.cards.get(c.uid);
      if(!o){ o = make(c); fresh.push(o); }
      else {
        fill(o, c);
        if(!anim && (o.st === ST.USE || o.st === ST.GONE || o.st === ST.ENTRY || o.tw || o.wait)){
          o.tw = null; o.wait = 0; o.onstart = null; o.el.style.visibility = "";
          if(o.st === ST.USE || o.st === ST.GONE || o.st === ST.ENTRY) o.st = ST.IDLE;
          fresh.push(o);
        }
      }
      o.el.classList.toggle("na", !c.playable);
    }
    H.order = s.hand.map(c => c.uid);
    // reorder DOM so later cards paint over earlier ones at equal z
    retarget();
    const g = geo(), n = handList().length;
    let k = 0;
    for(const o of fresh){
      if(!anim){ Object.assign(o.cur, {x: o.tgt.x, y: o.tgt.y, s: o.tgt.s, r: o.tgt.r}); apply(o, g); continue; }
      const i = handList().indexOf(o.uid), sl = setupOf(i, n), delay = at[o.uid] ?? 68 * k++;
      o.st = ST.ENTRY; o.el.style.visibility = "hidden"; o.wait = now() + TS(delay);
      if(o.c.created){
        // procMakeCards / readyDraw: from above, 0.067 s quintic out to slot + 350, then the glide brings it down
        Object.assign(o.cur, {x: sl.x + Math.sin(sl.r * Math.PI / 180) * 80, y: sl.y - 70 + 800, s: sl.s, r: sl.r});
        o.onstart = (o, t0) => { o.tw = {t0, end: TS(67), z: sl.z, tracks: [{props: ["x", "y"], from: {...o.cur}, to: {x: sl.x, y: sl.y - 70 + 350}, dur: TS(67), ease: quOut}], then: o => { o.st = ST.IDLE; o.speed = 20; setTimeout(() => o.speed = 30, TS(374)); retarget(); }}; };
      } else {
        // playDrawPhaseAction: off the bottom-left corner at x0.15, quartic out to slot - 70, glide up after 250 ms
        Object.assign(o.cur, {x: g.left - 50, y: -50, s: 0.15, r: 0});
        const mv = Math.max(60, sl.x / 1280 / 2 * 1000);
        o.onstart = (o, t0) => { o.tw = {t0, end: TS(250), z: sl.z, tracks: [
            {props: ["x", "y"], from: {...o.cur}, to: {x: sl.x, y: sl.y - 70}, dur: TS(mv), ease: qOut},
            {props: ["r"], from: {...o.cur}, to: {r: sl.r}, dur: TS(200), ease: qOut},
            {props: ["s"], from: {...o.cur}, to: {s: sl.s}, dur: TS(200), ease: qOut}],
          then: o => { o.st = ST.IDLE; o.speed = 20; retarget(); setTimeout(() => { o.speed = 30; }, TS(250)); }}; };
      }
      apply(o, g);
    }
    if(H.picker) refreshPicker(s);
    kick();
  }
  // the played card: ScaleTo 0.1 in 0.1 s where it is (CardLayoutSkill.use), then a light trail to its pile
  function useOut(o){
    o.st = ST.USE; o.wait = 0;
    const t0 = now(), from = {...o.cur};
    o.tw = {t0, end: TS(100), z: 10000, tracks: [{props: ["s"], from, to: {s: 0.1}, dur: TS(100), ease: k => k}], then: o => {
      trail(o, $("#pgravei") || "#gpile"); o.el.remove(); H.cards.delete(o.uid); liftLayer(); }};
    kick();
  }
  function flyOut(o, dest, i){
    o.st = ST.GONE; const to = pileAt(dest), from = {...o.cur};
    o.tw = {t0: now() + TS(70 * i), end: TS(420), z: 5, tracks: [{props: ["x", "y", "s", "r"], from, to: {x: to.x, y: to.y, s: 0.08, r: 20}, dur: TS(420), ease: qIn}],
            then: o => { o.el.remove(); H.cards.delete(o.uid); }};
    kick();
  }
  function trail(o, dest){
    if(INSTANT() || !document.body.animate) return;
    const g = geo(), to = pileAt(dest), B = $("#board");
    const d = document.createElement("div"); d.className = "htrail";
    d.style.left = g.X(o.cur.x) + "px"; d.style.top = g.Y(o.cur.y) + "px"; B.appendChild(d);
    const dx = (to.x - o.cur.x) * g.k, dy = -(to.y - o.cur.y) * g.k;
    d.animate([{transform: "translate(-50%,-50%) scale(1)", opacity: 1}, {transform: `translate(calc(-50% + ${dx * .5}px), calc(-50% + ${dy * .5 - 60 * g.k}px)) scale(.8)`, opacity: .9, offset: .5},
               {transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.4)`, opacity: 0}], {duration: TS(320), easing: "ease-in"}).onfinish = () => d.remove();
  }

  // ---------------- touch (pointer) handling ----------------
  function topCardAt(ev, except){
    for(const el of document.elementsFromPoint(ev.clientX, ev.clientY)){
      const w = el.closest && el.closest(".hcd"); if(!w) continue;
      const u = +w.dataset.uid, o = H.cards.get(u);
      if(o && u !== except && (o.st === ST.IDLE || o.st === ST.PICK)) return u;
    }
    return null;
  }
  function hasUsing(){ for(const o of H.cards.values()) if(o.st === ST.USE) return true; return false; }
  function liftLayer(){ const w = $("#handwrap"); if(!w) return; w.classList.toggle("lift", H.pick != null); w.classList.toggle("lift2", H.sel != null || hasUsing()); }
  function doPick(u){
    if(H.pick === u) return;
    if(H.pick != null){ const p = H.cards.get(H.pick); if(p) p.st = ST.IDLE; }
    const o = H.cards.get(u); if(!o) return;
    H.pick = u; o.st = ST.PICK; o.speed = 20;
    log("pick", o.c.name, "uid", u);
    retarget(); liftLayer();
    pinTip(o);
    PV.hover = o.c; updatePV();
    if(typeof boostCardMotion === "function") boostCardMotion(o.c);
  }
  function releasePick(){
    if(H.pick == null) return;
    const o = H.cards.get(H.pick); if(o && o.st === ST.PICK) o.st = ST.IDLE;
    H.pick = null; unpinTip(); PV.hover = null; updatePV(); retarget(); liftLayer(); if(H.sel == null) clearAim();
  }
  function doSelect(fromKey, ev){
    const u = H.pick ?? fromKey; const o = H.cards.get(u); if(!o) return false;
    const c = S.hand.find(x => x.uid === u);
    if(!c || !c.playable){
      // doSelectCard: battle_toast_not_enough_cost / ui_notice_use_unplayable_card, then the card drops back
      if(c) toast(c.unplayable ? `${c.name} is Unplayable` : "Not enough AP.");
      releasePick(); return false;
    }
    unpinTip();
    H.pick = null; H.sel = u; o.st = c.needs_target ? ST.SEL_T : (fromKey != null ? ST.SEL_T : ST.SEL_F);
    sel = c; DR.active = fromKey == null;
    AIM.uid = null; AIM.disp = null; AIM.autoLock = false; AIM.autoOrigin = null;
    if(c.needs_target){
      if(ev && typeof updateAimPointer === "function"){
        updateAimPointer(ev.clientX, ev.clientY, true);
      } else if(fromKey != null && typeof initAimForSelect === "function"){
        initAimForSelect(c);
      }
    }
    log("select", c.name, c.needs_target ? "(target)" : "(free)", fromKey != null ? "keyboard" : "drag");
    if(typeof onSelectChange === "function") onSelectChange(false); else render(S, false);
    liftLayer();
    return true;
  }
  function cancelSelect(){
    if(H.sel == null) return;
    const o = H.cards.get(H.sel); H.sel = null; sel = null; DR.active = false;
    if(o && (o.st === ST.SEL_T || o.st === ST.SEL_F)) o.st = ST.IDLE;
    // B56 (U92): the card is back in the hand -> no damage preview, aim line, crosshair or ground ring stays behind
    PV.hover = null;
    clearAim();
    if(typeof onSelectChange === "function") onSelectChange(false); else { render(S, false); updatePV(); }
    liftLayer();
  }
  function clearAim(){
    if(typeof clearAimFx === "function") clearAimFx();
    else if(typeof drawAim === "function"){ AIM.uid = null; AIM.key = "x"; drawAim(0); }
  }
  function toast(msg){ const e = $("#err"); if(e) e.textContent = msg; const t = $("#htoast"); if(t){ t.textContent = msg; t.classList.remove("on"); void t.offsetWidth; t.classList.add("on"); } }

  function onDown(ev){
    const w = ev.target.closest && ev.target.closest(".hcd"); if(!w || ev.button !== 0) return;
    if(H.touch && ev.pointerId != null && H.touch.id !== ev.pointerId) return;
    const u = +w.dataset.uid, o = H.cards.get(u); if(!o) return;
    ev.preventDefault(); ev.stopPropagation();
    if(H.picker){ pickerTap(u); return; }
    if(!S || S.result || busy() || (o.st === ST.ENTRY && o.wait)) return;
    if(H.sel != null){ cancelSelect(); }
    if(sel && sel.ego){ sel = null; clearAim(); if(typeof onSelectChange === "function") onSelectChange(true); else render(S, false); }
    const p = toDesign(ev);
    H.touch = {id: ev.pointerId, ps: p, start: p}; H.ptr = p;
    doPick(u);
  }
  function onMove(ev){
    if(!H.touch) return;
    if(ev.pointerId != null && H.touch.id != null && ev.pointerId !== H.touch.id) return;
    const p = toDesign(ev); H.ptr = p; const ps = H.touch.ps;
    // Once a card is selected, track smoothly everywhere above the cancel hysteresis line without
    // accidentally dropping selection while aiming at low enemies near SELECT_LINE.
    if(H.sel != null){
      if(p.y <= CANCEL_LINE){
        cancelSelect();
        const u = topCardAt(ev, null);
        if(u != null) doPick(u);
        H.touch.ps = p;
        return;
      }
      const o = H.cards.get(H.sel);
      if(o && o.st === ST.SEL_F){
        o.tgt = {x: p.x, y: p.y - 20, s: FREE_S, r: 0, z: 10000};
        kick();
      } else if(sel && sel.needs_target){
        if(typeof updateAimPointer === "function") updateAimPointer(ev.clientX, ev.clientY, true);
        else { const t = hitUnder(ev.clientX, ev.clientY); if(t !== AIM.uid){ AIM.uid = t; AIM.key = ""; updatePV(); } }
        if(typeof drawAim === "function") drawAim(0);
      }
      return;
    }
    const left = ps.x - SWITCH_X >= p.x, right = ps.x + SWITCH_X <= p.x, up = ps.y + SHIFT_Y <= p.y;
    if(!up){
      if((left || right) && H.pick != null){ const u = topCardAt(ev, H.pick); if(u != null){ doPick(u); H.touch.ps = p; } }
      return;
    }
    if(p.y <= SELECT_LINE) return;
    if(H.pick != null){
      if(!doSelect(null, ev)){ H.touch = null; return; }
      const o = H.cards.get(H.sel);
      if(o && o.st === ST.SEL_F){ o.tgt = {x: p.x, y: p.y - 20, s: FREE_S, r: 0, z: 10000}; kick(); }
      else if(sel && sel.needs_target && typeof drawAim === "function") drawAim(0);
    }
  }
  function onUp(ev){
    if(!H.touch) return;
    if(ev.pointerId != null && H.touch.id != null && ev.pointerId !== H.touch.id) return;
    H.touch = null; DR.active = false;
    DR.justDragged = true; setTimeout(() => DR.justDragged = false, 0);
    if(H.sel != null && sel && !sel.ego){
      const p = toDesign(ev);
      if(sel.needs_target){
        const t = ev.type === "pointercancel" ? null : hitUnder(ev.clientX, ev.clientY);
        if(t && canT(t)){ log("use on", t); playSel(t); return; }
      } else if(ev.type !== "pointercancel" && p.y > SELECT_LINE){
        log("use (free)"); playSel(null); return;
      }
      cancelSelect(); return;
    }
    releasePick();
  }
  // number keys 1..9, 0 = the Nth card (1st press selects & previews; 2nd press plays if untargeted or only 1 valid target)
  function key(i){
    if(!S || S.result || busy() || H.picker) return false;
    const u = H.order[i]; if(u == null) return false;
    if(H.sel === u){
      if(!sel.needs_target){ playSel(null); return true; }
      const vt = typeof validTargetsOf === "function" ? validTargetsOf(sel) : [];
      if(vt.length === 1){ log("use (key, single target)", vt[0]); playSel(vt[0]); return true; }
      return true;
    }
    if(H.sel != null) cancelSelect();
    if(sel && sel.ego){ sel = null; clearAim(); if(typeof onSelectChange === "function") onSelectChange(true); else render(S, false); }
    releasePick(); return doSelect(u);
  }
  function cancel(){ H.touch = null; if(H.sel != null) cancelSelect(); releasePick(); }

  // the card tooltip beside the picked card (showCardTooltip; the card sits right of centre, the tip to its right)
  function pinTip(o){
    if(!o.tipk || typeof showTip !== "function") return;
    const g = o.el.querySelector(".gcard"); if(!g) return;
    g.dataset.tip = o.tipk; g.dataset.tipm = "card"; showTip(g); g.removeAttribute("data-tip"); g.removeAttribute("data-tipm");
    TIP.pin = true;
    const G = geo(), pt = pickTarget(G), B = $("#board").getBoundingClientRect(), box = $("#tip");
    const w = 436 * pt.s * G.k, h = w * 1.52, bw = box.offsetWidth, bh = box.offsetHeight;
    let x = B.left + G.X(pt.x) + w / 2 + 14, y = B.top + G.Y(pt.y) - h / 2;
    if(x + bw > innerWidth - 4) x = B.left + G.X(pt.x) - w / 2 - 14 - bw;
    if(x < 4){ x = Math.max(4, (innerWidth - bw) / 2); y = Math.max(4, B.top + G.Y(pt.y) - h / 2 - bh - 10); }
    box.style.left = Math.max(4, x) + "px"; box.style.top = Math.max(4, Math.min(innerHeight - bh - 4, y)) + "px";
  }
  function unpinTip(){ if(TIP.pin){ TIP.pin = false; hideTip(); } }

  // ---------------- in-hand picker (UI_INTERRUPT_ALL_HAND, GameCardSelectHandUI) ----------------
  // wnd/game_card_select_hand.csb: dim + pattern band, header (interrupt icon, TEXT('interrupt_msg_' + skill type
  // [+ '_max' when the minimum is 0]), "selected / max" at opacity 153 until the minimum is met), the confirm button
  // (disabled until selected >= min). Tapping a candidate in the hand moves it up into the band (`card` node, x0.5,
  // centred, 15 px apart -- alignCards, 0.1 s cubic out); tapping it there sends it back. With the band full a new
  // pick replaces the last one. Cards that are not candidates are dimmed and refuse with "This card cannot be targeted."
  async function openPicker(p, s){
    if(H.picker && H.picker.key === pkey(p)){ refreshPicker(s); return; }
    closePicker(false);
    const P = H.picker = {key: pkey(p), p, chosen: [], using: p.action && p.action.type === "play" ? p.action.uid : null,
                          cand: new Set((p.options || []).map(o => o.uid)), win: null, el: null, hidden: false};
    cancel();
    const host = document.createElement("div"); host.id = "hpick"; P.el = host; $("#board").appendChild(host);
    document.body.classList.add("hpicking");      // the confirm button takes the end-turn button's place
    try{
      const win = await CSB.build("wnd/game_card_select_hand.csb"); if(H.picker !== P) return;
      P.win = win; host.appendChild(win.stage); CSB.fit(win.stage, $("#board"));
      const t = win.find("title"); if(t) t.innerHTML = `<span class="hptw">${CSB.richText(p.title || p.prompt || "Select")}</span>`;
      const ic = win.find("interrupt_icon"); if(ic){ if(p.icon) CSB.paint(ic, p.icon, null); else ic.style.display = "none"; }
      // GameCardSelectHandUI.setTitle: icon.x = -(title text width)/2 - 3, title.x = icon width / 2
      const place = () => { const tw = t && t.querySelector(".hptw"); if(!tw) return; const w = tw.offsetWidth, iw = ic && ic.style.display !== "none" ? 60 : 0;
        if(ic) ic.style.translate = `${(-w / 2 - 3).toFixed(1)}px 0`; t.style.translate = `${iw / 2}px 0`; };
      place(); if(document.fonts) document.fonts.ready.then(place);
      const ok = win.find("btn_confirm"); if(ok){ ok.onclick = ev => { ev.stopPropagation(); confirmPicker(); }; }
      const hide = win.find("n_btn_hide"); if(hide){ hide.style.pointerEvents = "auto"; hide.style.cursor = "pointer"; hide.title = "Hide / show the picker";
        // the csb carries a Korean placeholder ("숨기기"); the game swaps in its localised text at runtime
        const lab = () => { for(const e of hide.querySelectorAll(".csb-Text")) e.textContent = P.hidden ? "Show" : "Hide"; };
        win.ready.then(lab);
        hide.onclick = ev => { ev.stopPropagation(); P.hidden = !P.hidden; host.classList.toggle("peek", P.hidden); lab(); }; }
      win.ready.then(() => { if(H.picker === P) CSB.fit(win.stage, $("#board")); });
    }catch(e){
      console.warn("picker csb", e);
      host.innerHTML = `<div class="hp-fallback"><b>${esc(p.prompt || "Select")}</b> <button id="hpOk">Confirm</button></div>`;
      $("#hpOk").onclick = confirmPicker;
    }
    log("picker open (in hand):", p.skill_type, "count", p.count, "min", p.min, "candidates", [...P.cand].join(","));
    refreshPicker(s || S);
  }
  const pkey = p => JSON.stringify([p.action, p.prompt, (p.options || []).map(o => o.uid)]);
  function refreshPicker(s){
    const P = H.picker; if(!P) return;
    for(const o of H.cards.values()){
      const isC = P.cand.has(o.uid);
      o.el.classList.toggle("hpdim", !isC && o.uid !== P.using);
      if(o.uid === P.using && o.st !== ST.USING){ o.st = ST.USING; }
    }
    P.chosen = P.chosen.filter(u => H.cards.has(u));
    for(const u of P.chosen){ const o = H.cards.get(u); if(o) o.st = ST.ROW; }
    const n = P.p.count || 1, mn = P.p.min ?? n;
    if(P.win){
      const cnt = P.win.find("text_selected_count");
      if(cnt){ cnt.textContent = `${P.chosen.length} / ${n}`; cnt.style.opacity = P.chosen.length >= mn ? "1" : (153 / 255).toFixed(3); }
      CSB.setButton(P.win.find("btn_confirm"), P.chosen.length >= Math.min(mn, P.cand.size) ? "normal" : "disabled");
    }
    const mand = P.p.action && (P.p.action.type === "start_pick" || P.p.action.type === "end");
    $("#hint").textContent = `${P.p.title ? stripMarkup(P.p.title) : P.p.prompt} — tap cards in your hand${mn === 0 ? " (or Confirm with 0)" : ""} · ${mand ? "Esc to hide/show" : "Esc to cancel"}`;
    retarget();
  }
  function layoutRow(){
    const P = H.picker; if(!P) return;
    // the card being used waits at the left while the player picks (EV-170: procUseCard keeps its action_card_use)
    const uo = P.using != null && H.cards.get(P.using);
    if(uo) uo.tgt = {x: Math.max(0, geo().left) + 150, y: 420, s: 0.36, r: 0, z: 30};      // UNK-111: spot approximated
    const m = P.chosen.length; if(!m) return;
    const cw = 436 * 0.5, gap = 15, avail = 1280 - 80;
    let step = cw + gap; if(m * cw + (m - 1) * gap > avail) step = Math.max(cw - 44 * 3, (avail - cw) / (m - 1));
    P.chosen.forEach((u, i) => { const o = H.cards.get(u); if(!o) return;
      o.tgt = {x: 640 + (i - (m - 1) / 2) * step, y: 375, s: 0.5, r: 0, z: 200 + i}; o.speed = 20; o.boost = 1.6; });
  }
  function pickerTap(u){
    const P = H.picker; if(!P) return;
    const o = H.cards.get(u); if(!o || u === P.using) return;
    const i = P.chosen.indexOf(u);
    if(i >= 0){ P.chosen.splice(i, 1); o.st = ST.IDLE; log("picker: back to hand", o.c.name); }
    else {
      if(!P.cand.has(u)){ toast("This card cannot be targeted."); return; }
      const n = P.p.count || 1;
      if(P.chosen.length >= n){ const last = P.chosen.pop(), lo = H.cards.get(last); if(lo) lo.st = ST.IDLE; }
      P.chosen.push(u); o.st = ST.ROW; log("picker: chose", o.c.name);
    }
    refreshPicker(S);
  }
  function confirmPicker(){
    const P = H.picker; if(!P) return;
    const n = P.p.count || 1, mn = P.p.min ?? n;
    if(P.chosen.length < Math.min(mn, P.cand.size)) return;
    const a = Object.assign({}, P.p.action); a.picks = (a.picks || []).concat([P.chosen.slice()]);
    log("picker confirm:", P.chosen.join(","));
    closePicker(false); act(a);
  }
  function closePicker(restore){
    const P = H.picker; if(!P) return;
    H.picker = null; if(P.el) P.el.remove(); document.body.classList.remove("hpicking");
    for(const o of H.cards.values()){ o.el.classList.remove("hpdim"); if(o.st === ST.ROW || o.st === ST.USING) o.st = ST.IDLE; }
    if(restore && typeof pickCancel === "function"){ PICK.cancelled = true; const at = P.p && P.p.action && P.p.action.type; if(at && at !== "start_pick" && at !== "end" && typeof act === "function") act({type:"cancel_pending"}); }
    retarget();
  }
  function setLowered(v){ if(H.lowered === !!v) return; H.lowered = !!v; retarget(); }
  function el(uid){ const o = H.cards.get(uid); return o ? o.el.querySelector(".gcard") : null; }
  function resize(){
    const B = H._board || (H._board = $("#board"));
    if(B){
      H.bw = B.clientWidth; H.bh = B.clientHeight; H._resized = false;
      if(H.bw && H.bh) B.style.setProperty("--hud-k", scaleOf(H.bw, H.bh).toFixed(4));
    }
    if(H.picker && H.picker.win) CSB.fit(H.picker.win.stage, B);
    retarget(); snapAll(); kick();
  }

  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
  window.addEventListener("blur", () => { if(H.touch) cancel(); });
  function togglePeek(){
    const P = H.picker; if(!P || !P.el) return;
    P.hidden = !P.hidden; P.el.classList.toggle("peek", P.hidden);
    if(P.win){ const hide = P.win.find("n_btn_hide"); if(hide) for(const e of hide.querySelectorAll(".csb-Text")) e.textContent = P.hidden ? "Show" : "Hide"; }
  }
  return {sync, retarget, resize, step, setExternalLoop, key, cancel, el, cardTransform, openPicker, closePicker, togglePeek, setLowered,
          get picker(){ return H.picker; }, get state(){ return H; }, ST};
})();
