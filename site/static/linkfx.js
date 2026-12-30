// linkfx.js -- B110 (U124, EV-254): Linked cards in hand are joined by a flowing blue line, the way the game draws it.
//
// Layout notes (the texture and both GLSL programs are read live from the local install -- nothing bundled):
//  * BattleCardDeckUI.refreshCardConnectEffect (every frame / hand arrange): off while a card is picked or selected
//    (and in Chaos acceleration); cards = hand cards in CardUIState IDLE, not Inviolable, with TALENT_CONNECT /
//    TALENT_CONNECT_INFINITE / connect_passive; >= 2 -> CardConnectEffect.activate(cards), else deactivate
//    (lines and card effects gone at once). Rebuilt only when the card list changes (card_connect_signature).
//  * CardConnectEffect: MAX_LINE_OPACITY 210, LINE_FADE_SPEED 900 / s towards the target (activate sets the target
//    to 210; deactivate resets both to 210). updateLine every frame -> buildConnections: anchor = the card button's
//    top centre (convertToWorldSpace(w / 2, h)) 5 px lower; sorted by x; one line per neighbour pair;
//    lift = max(45, min(85, 0.12 * distance)); control y = max(start.y, end.y) + lift, control1.x = start.x,
//    control2.x = end.x. syncConnectedEffects: effect/card_connected.cfx (looping) on each card's n_front_fx.
//  * SpriteLine DEFAULT_STYLE: ui_trail/line_connect_1.sct (1028 x 260) squeezed to inner_height 52 (u_half_thickness
//    = 52 x 0.5 x layer 1.0), additive (GL_SRC_ALPHA, GL_ONE), colour (120, 210, 255), sprite opacity = line opacity,
//    z_order -50001 (behind every card), u_flow_speed = -0.1575 x layer 0.72, u_flow_force 0.012,
//    u_tint_color (0.38, 0.72, 1.35), u_tint_strength = color_power 1.2, u_time = elapsed;
//    u_alpha_mul = style.alpha, which the card effect never sets -> 1 here (UNK-147).
//    Program: system/program/sprite_card_connect_curve.vert / .frag (cubic bezier strip, two flow samples).
"use strict";
const LINKFX = (() => {
  const MAX_OP = 210, FADE = 900, LIFT_MIN = 45, LIFT_MAX = 85, DIST_K = 0.12;
  const HALF = 52 * 0.5 * 1.0, SPEED = -0.1575 * 0.72, FORCE = 0.012, TINT = [0.38, 0.72, 1.35], TINT_K = 1.2;
  const COLOR = [120 / 255, 210 / 255, 255 / 255];
  const SEG = 48;                     // strip columns along the curve
  const CARD_W = 436, CARD_H = 436 * 1.52;   // hand card in native px (hand.js: 436 x layout scale; frame 1 : 1.52)
  const TEX = "ui_trail/line_connect_1.sct", PROG = "sprite_card_connect_curve", CFX_NAME = "card_connected";
  const L = {view: null, actor: null, canvas: null, gl: null, p: null, u: {}, buf: null, tex: null, failed: false, loading: null,
             sig: "off", uids: [], active: false, op: MAX_OP, target: MAX_OP, elapsed: 0, clear: false, c2d: false, fx: new Map()};
  const log = (...a) => { if(typeof fxlog === "function") fxlog("LINK", ...a); };
  const hostCanvas = () => (L.canvas && L.canvas.isConnected) ? L.canvas : (L.canvas = document.getElementById("cardglow"));

  // ---------------- which cards (refreshCardConnectEffect) ----------------
  function sync(s){
    const H = HAND.state, ST = HAND.ST, hand = s && s.hand;
    let uids = null;
    if(hand && !s.result && H.pick == null && H.sel == null){
      for(let i = 0; i < hand.length; i++){
        const c = hand[i];
        if(!c.linked) continue;
        const o = H.cards.get(c.uid);
        if(o && o.st === ST.IDLE){
          if(!uids) uids = [c.uid];
          else uids.push(c.uid);
        }
      }
    }
    const sig = uids && uids.length >= 2 ? uids.join(",") : "off";
    if(sig === L.sig){
      if(L.active){
        for(const fx of L.fx.values()){ if(!fx.alive){ syncFx(); break; } }
      }
      return;
    }
    L.sig = sig;
    if(sig === "off"){ deactivate(); return; }
    L.uids = uids; L.active = true; L.target = MAX_OP;
    syncFx();
    log("on", sig);
  }
  function deactivate(){
    if(!L.active && !L.fx.size) return;
    L.active = false; L.uids = []; L.op = L.target = MAX_OP; L.clear = true;
    syncFx();
    log("off");
  }
  // effect/card_connected.cfx on each linked card, at the card's own scale (child of the card_ui, like the outline)
  function syncFx(){
    const want = new Set(L.active ? L.uids : []);
    for(const [uid, fx] of L.fx) if(!want.has(uid) || !fx.alive){ if(fx.alive) fx.stop(); L.fx.delete(uid); }
    const v = typeof cardFxView === "function" ? cardFxView() : null;
    if(!v || typeof FX === "undefined") return;
    for(const uid of want){
      if(L.fx.has(uid)) continue;
      const fx = new FX.Effect(CFX_NAME, () => {
        const b = glowBox(uid); if(!b) return null;
        const sc = b.w / CARD_W; return {x: b.x, y: b.y, sx: sc, sy: sc, rot: -b.rot};
      }, {view: v, z: 0, loop: true});
      fx.handUid = uid;                    // B113: drawn at the card's hand depth (cards in front cover it)
      L.fx.set(uid, fx); CFX.fx.push(fx);
    }
  }

  // ---------------- geometry (buildConnections / getCardAnchor), game design px, y up ----------------
  function anchor(uid){
    const o = HAND.state.cards.get(uid); if(!o || !o.el || !o.el.isConnected) return null;
    const c = o.cur, h = CARD_H * c.s, r = c.r * Math.PI / 180;      // CSS rotate(+) = clockwise
    return {x: c.x + Math.sin(r) * h / 2, y: c.y + Math.cos(r) * h / 2 - 5};
  }
  function connections(){
    const pts = L.uids.map(anchor).filter(Boolean).sort((a, b) => a.x - b.x), out = [];
    for(let i = 1; i < pts.length; i++){
      const s = pts[i - 1], e = pts[i];
      const lift = Math.max(LIFT_MIN, Math.min(LIFT_MAX, DIST_K * Math.hypot(e.x - s.x, e.y - s.y)));
      const cy = Math.max(s.y, e.y) + lift;
      out.push({s, c1: {x: s.x, y: cy}, c2: {x: e.x, y: cy}, e});
    }
    return out;
  }

  // ---------------- WebGL: shares #cardglow (GLOW.view) context at z = -50001 ----------------
  function ensureActor(view){
    if(!view) return;
    if(!L.actor) L.actor = {z: -50001, visible: true, custom: (v, batcher) => renderInView(v, batcher)};
    if(view.actors.indexOf(L.actor) < 0) view.actors.push(L.actor);
  }
  function attachView(view){
    if(!view || !view.gl) return;
    if(L.view !== view){
      L.view = view; L.gl = null; L.p = null; L.buf = null; L.tex = null; L.failed = false;
      const prevLost = view.onContextLost, prevRest = view.onContextRestored;
      view.onContextLost = () => {
        if(prevLost) prevLost();
        L.gl = null; L.p = null; L.buf = null; L.tex = null; log("context lost");
      };
      view.onContextRestored = () => {
        if(prevRest) prevRest();
        L.failed = false; log("context restored");
      };
    }
    ensureActor(view);
  }
  function init(view){
    if(L.gl || L.failed || L.loading || !view || !view.gl || view.gpuLost || view.gl.isContextLost()) return;
    L.loading = (async () => {
      try{
        const bq = (typeof ART !== "undefined" && ART.build) ? "&b=" + encodeURIComponent(ART.build) : "";
        const get = k => fetch(`api/art/shader?name=${PROG}&kind=${k}${bq}`).then(r => r.ok ? r.text() : Promise.reject(new Error(`${PROG}.${k}: ${r.status}`)));
        const [vs, fs] = (await Promise.all([get("vert"), get("frag")])).map(t => t.replace(/^\uFEFF/, ""));
        const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("texture " + TEX));
                                                     i.src = "api/art/img?path=" + encodeURIComponent(TEX) + bq; });
        const gl = view.gl;
        if(!gl || view.gpuLost || gl.isContextLost()) return;
        const p = linkGlProgram(gl, vs, fs, "linkfx", [[0, "a_texCoord"], [1, "a_position"], [2, "a_color"]]);
        for(const n of ["u_MVPMatrix", "u_curve_height", "u_curve_power", "u_curve_side", "u_use_bezier", "u_origin", "u_control1",
                        "u_control2", "u_end_point", "u_half_thickness", "u_texture", "u_time", "u_flow_speed", "u_flow_force",
                        "u_tint_color", "u_tint_strength", "u_alpha_mul"]) L.u[n] = gl.getUniformLocation(p, n);
        // strip: (SEG + 1) columns x 2 rows, a_texCoord = (t along the curve, v across); the shader places every vertex
        const uv = new Float32Array((SEG + 1) * 4);
        for(let i = 0; i <= SEG; i++){ const t = i / SEG; uv.set([t, 0, t, 1], i * 4); }
        L.buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, L.buf); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        L.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, L.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        L.p = p; L.gl = gl; log("ready (shared #cardglow)");
      }catch(e){ L.failed = true; console.warn("[linkfx] linked-card lines unavailable:", e); }
      L.loading = null;
    })();
  }
  const _mvpArr = new Float32Array(16);
  function renderInView(view, batcher){
    if(use2d() || !L.active || !L.gl || L.gl !== view.gl || !L.p) return;
    const lines = connections();
    if(!lines.length) return;
    const [bw, bh] = view.cssSize();
    if(!bw || !bh) return;
    const gl = view.gl, k = (typeof CSB !== "undefined" && CSB.hudScale) ? CSB.hudScale(bw, bh) : (bh / 720), u = L.u;
    batcher.end();
    if(gl.bindVertexArray) gl.bindVertexArray(null);
    gl.useProgram(L.p);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
    _mvpArr[0] = 2 * k / bw; _mvpArr[5] = 2 * k / bh; _mvpArr[10] = 1;
    _mvpArr[12] = -1280 * k / bw; _mvpArr[13] = -1; _mvpArr[15] = 1;
    gl.uniformMatrix4fv(u.u_MVPMatrix, false, _mvpArr);
    gl.uniform1f(u.u_use_bezier, 1); gl.uniform1f(u.u_curve_height, 0); gl.uniform1f(u.u_curve_power, 2); gl.uniform1f(u.u_curve_side, 0);
    gl.uniform1f(u.u_half_thickness, HALF); gl.uniform1f(u.u_time, L.elapsed); gl.uniform1f(u.u_flow_speed, SPEED);
    gl.uniform1f(u.u_flow_force, FORCE); gl.uniform3f(u.u_tint_color, TINT[0], TINT[1], TINT[2]);
    gl.uniform1f(u.u_tint_strength, TINT_K); gl.uniform1f(u.u_alpha_mul, 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, L.tex); gl.uniform1i(u.u_texture, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, L.buf); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disableVertexAttribArray(1); gl.vertexAttrib4f(1, 0, 0, 0, 1);
    gl.disableVertexAttribArray(2); gl.vertexAttrib4f(2, COLOR[0], COLOR[1], COLOR[2], L.op / 255);
    for(const l of lines){
      gl.uniform2f(u.u_origin, l.s.x, l.s.y); gl.uniform2f(u.u_control1, l.c1.x, l.c1.y);
      gl.uniform2f(u.u_control2, l.c2.x, l.c2.y); gl.uniform2f(u.u_end_point, l.e.x, l.e.y);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2);
    }
    gl.disableVertexAttribArray(0); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    view.shader.bind();
    view.shader.setUniformi(spine.webgl.Shader.SAMPLER, 0);
    view.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, view.mvp.values);
    batcher.begin(view.shader);
  }

  // B146 (U138 A12): plain 2D fallback when WebGL / the game's shader is unavailable on this PC -- same curve and
  // colours, a glow strip with light flowing along it (an approximation of line_connect_1, not the game's texture)
  function cv2(){
    let c = document.getElementById("cardlink2d");
    if(!c){ const g = hostCanvas(); if(!g) return null; c = document.createElement("canvas"); c.id = "cardlink2d"; g.before(c); }
    return c;
  }
  function render2d(lines){
    const c = cv2(); if(!c) return;
    const bw = HAND.state.bw || (document.getElementById("board")?.clientWidth || 0);
    const bh = HAND.state.bh || (document.getElementById("board")?.clientHeight || 0);
    if(!bw || !bh) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(bw * dpr)), Hh = Math.max(1, Math.round(bh * dpr));
    if(c.width !== W || c.height !== Hh){ c.width = W; c.height = Hh; }
    const g = c.getContext("2d"); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, Hh);
    if(!lines.length) return;
    const k = ((typeof CSB !== "undefined" && CSB.hudScale) ? CSB.hudScale(bw, bh) : (bh / 720)) * dpr, X = x => (bw / 2) * dpr + (x - 640) * k, Y = y => Hh - y * k, a = L.op / 255;
    g.globalCompositeOperation = "lighter"; g.lineCap = "round";
    const path = l => { g.beginPath(); g.moveTo(X(l.s.x), Y(l.s.y)); g.bezierCurveTo(X(l.c1.x), Y(l.c1.y), X(l.c2.x), Y(l.c2.y), X(l.e.x), Y(l.e.y)); };
    for(const l of lines){
      g.setLineDash([]);
      for(const [w, col, al] of [[26, "120,210,255", 0.10], [12, "120,210,255", 0.28], [5, "150,225,255", 0.65], [1.8, "235,250,255", 0.95]]){
        path(l); g.lineWidth = w * k; g.strokeStyle = `rgba(${col},${al * a})`; g.stroke();
      }
      path(l); g.setLineDash([34 * k, 60 * k]); g.lineDashOffset = L.elapsed * 160 * k;   // flow left -> right
      g.lineWidth = 7 * k; g.strokeStyle = `rgba(200,240,255,${0.55 * a})`; g.stroke();
      path(l); g.setLineDash([10 * k, 84 * k]); g.lineDashOffset = L.elapsed * 160 * k - 12 * k;
      g.lineWidth = 3 * k; g.strokeStyle = `rgba(255,255,255,${0.9 * a})`; g.stroke();
    }
  }
  let _link2dPref = null;
  const readLink2d = () => { try { return localStorage.czn_link2d === "1"; } catch(_) { return false; } };
  if(typeof window !== "undefined") window.addEventListener("storage", e => { if(!e || !e.key || e.key === "czn_link2d") _link2dPref = readLink2d(); });
  const use2d = () => { if(L.failed || (typeof STAGE !== "undefined" && STAGE.lite)) return true; if(_link2dPref === null) _link2dPref = readLink2d(); return _link2dPref; };

  function needsDraw(){ return !use2d() && (L.active || L.clear); }

  // every frame (CardConnectEffect.update + refreshCardConnectEffect); runs before drawGlow so shared #cardglow renders it
  function draw(dt){
    if(typeof HAND === "undefined" || !hostCanvas()) return;
    sync(typeof S !== "undefined" ? S : null);
    if(!L.active && !L.clear) return;
    const two = use2d();
    if(L.c2d && (!two || !L.active)){ render2d([]); L.c2d = false; }
    if(!two){
      const gv = typeof glowView === "function" ? glowView() : null;
      if(gv){ attachView(gv); if(!L.gl) init(gv); }
      if(!L.active){ L.clear = false; return; }
      L.elapsed += dt;
      const step = FADE * dt;
      L.op = L.op < L.target ? Math.min(L.target, L.op + step) : Math.max(L.target, L.op - step);
      L.clear = true;
      return;
    }
    if(!L.active){ render2d([]); L.clear = false; return; }
    L.elapsed += dt;
    const step = FADE * dt;
    L.op = L.op < L.target ? Math.min(L.target, L.op + step) : Math.max(L.target, L.op - step);
    render2d(connections());
    L.c2d = true;
    L.clear = true;
  }
  return {draw, attachView, needsDraw};
})();
