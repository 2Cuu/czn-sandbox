// fx.js — the game's battle presentation, driven by its own data (F11, D020).
//
//  * model_data/<id>.srmd|.brmd  per-model command graphs: ENTRY → nodes (ANI, EFFECT, HIT, STOP, SHAKE…),
//    each node starts at parent start + delay (ms); children of a HIT start when the hit lands (EV-031).
//  * model_data/<id>.srcs + character_command.srcs  card motion → ready / play_ready / loop|play / end.
//  * effect/<name>.cfx      plist: primitives (spine skeletons from effect/<source>.scsp or particles).
//  * effect/<name>.particle plist: cocos2d-style emitters; colour comes from colorBlends (t,a,r,g,b stops).
//  * camera/cm_shake_*.scsp camera shakes are tiny spine rigs: bone "cam" offsets the camera.
// Everything is read on demand from the user's install through /api/art/data and /api/art/spine.
"use strict";
const FX = (() => {
  const fxDbg = () => { try { return localStorage.czn_fxlog === "1"; } catch(_) { return false; } };
  // Bound decoded directing data and permit retries after transient errors. Definitively missing files stay
  // negatively cached, as many game commands intentionally name optional resources.
  const cache = new Map(), dataFailures = new Set(), DATA_CACHE_LIMIT = 2048;
  function data(path){
    if(cache.has(path)){
      const value = cache.get(path); cache.delete(path); cache.set(path, value); return value;
    }
    const pending = fetch(`api/art/data?path=${encodeURIComponent(path)}&b=${ART.build || 0}`)
      .then(r => { if(r.ok) return r.json(); if(r.status === 404) return null; throw new Error(`HTTP ${r.status}`); })
      .then(v => { dataFailures.delete(path); return v; })
      .catch(() => { if(cache.get(path) === pending) cache.delete(path); dataFailures.add(path); if(dataFailures.size > DATA_CACHE_LIMIT) dataFailures.delete(dataFailures.values().next().value); return null; });
    cache.set(path, pending);
    if(cache.size > DATA_CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return pending;
  }

  async function preloadDataBatch(paths){
    const todo = [], resolvers = new Map();
    for(const p of paths || []){
      if(!p || cache.has(p) || resolvers.has(p)) continue;
      let res, rej;
      const pend = new Promise((a, b) => { res = a; rej = b; });
      cache.set(p, pend);
      if(cache.size > DATA_CACHE_LIMIT) cache.delete(cache.keys().next().value);
      todo.push(p);
      resolvers.set(p, {pend, res, rej});
    }
    if(!todo.length) return;
    const chunk = 128;
    for(let i = 0; i < todo.length; i += chunk){
      const batch = todo.slice(i, i + chunk);
      try{
        const r = await fetch(`api/art/data-batch?b=${ART.build || 0}`, {
          method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({paths:batch})
        });
        if(!r || !r.ok) throw new Error("batch HTTP " + (r && r.status));
        const j = await r.json(), items = j && j.items;
        if(!items || typeof items !== "object") throw new Error("bad batch reply");
        for(const p of batch){
          const h = resolvers.get(p), has = Object.prototype.hasOwnProperty.call(items, p);
          if(has){
            const val = items[p];
            if(val !== null) dataFailures.delete(p);
            h.res(val);
          } else {
            if(cache.get(p) === h.pend) cache.delete(p);
            data(p).then(h.res, h.rej);
          }
        }
      }catch(_){
        await Promise.all(batch.map(p => {
          const h = resolvers.get(p);
          if(cache.get(p) === h.pend) cache.delete(p);
          return data(p).then(h.res, h.rej);
        }));
      }
    }
  }

  // ---------------- game clock (slow motion aware) ----------------
  const clock = {t:0, unscaled:0, slow:null, frozen:0};   // frozen > 0: a cut-in is playing, the battle stands still (EV-042)
  // AninodeComponentUnited.checkBlockAction (#27): cutscene tokens pause their owning unit command's token timeline
  const BLOCK_ACTION = new Set(["CUTIN", "WEBP", "MP4", "SECOND_ILLUST", "STORY"]);
  let timers = [], abortGen = 0, curCmd = null, timerSeq = 0;
  const activeAborts = new Set();
  const after = (ms, fn, opts) => {
    const cmd = opts && opts.cmd !== undefined ? opts.cmd : curCmd;
    const prio = opts && opts.prio != null ? opts.prio : 1;
    timers.push({at:clock.t + Math.max(0, ms), fn, cmd, prio, seq:++timerSeq});
  };
  const wait = (ms, opts) => new Promise(r => {
    let settled = false;
    const done = () => { if(settled) return; settled = true; activeAborts.delete(done); r(); };
    activeAborts.add(done);
    after(ms, done, opts);
  });
  function blockCmd(cmd){
    if(!cmd) return () => {};
    let released = false;
    if(cmd.blocked === 0) cmd.pauseAt = clock.t;
    cmd.blocked++;
    return () => {
      if(released) return;
      released = true;
      cmd.blocked = Math.max(0, cmd.blocked - 1);
      if(cmd.blocked === 0){
        const delta = Math.max(0, clock.t - cmd.pauseAt);
        if(delta > 0){
          for(let i = 0; i < timers.length; i++){
            if(timers[i].cmd === cmd) timers[i].at += delta;
          }
        }
      }
    };
  }
  function bezier(spec){                       // "x1,y1,x2,y2" cubic-bezier easing like CSS
    const v = String(spec || "0,0,1,1").split(",").map(Number);
    if(v.length < 4 || v.some(isNaN)) return t => t;
    const [x1, y1, x2, y2] = v;
    const B = (a, b, t) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
    return x => { if(x <= 0) return 0; if(x >= 1) return 1; let lo = 0, hi = 1, t = x;
      for(let i = 0; i < 24; i++){ t = (lo + hi) / 2; if(B(x1, x2, t) < x) lo = t; else hi = t; } return B(y1, y2, t); };
  }
  function slowFactor(){
    const s = clock.slow; if(!s) return 1;
    const e = clock.unscaled - s.t0;
    if(e < s.a) return 1 + (s.speed - 1) * s.ca(e / s.a);
    if(e < s.a + s.b) return s.speed;
    if(e < s.a + s.b + s.c) return s.speed + (1 - s.speed) * s.cc((e - s.a - s.b) / s.c);
    clock.slow = null; return 1;
  }
  function stepSlice(dtReal){
    if(clock.frozen > 0) return 0;
    const dt = dtReal * slowFactor();
    // The slow envelope must advance independently of its own output: at speed 0 a
    // scaled-clock envelope cannot ever leave the zero-speed phase. Cut-ins still pause both.
    clock.unscaled += dtReal * 1000;
    const startT = clock.t, targetT = startT + dt * 1000;
    // Fire due timers in exact chronological order (chaining delay=0 children in the same tick without frame-overshoot drift)
    for(let guard = 0; guard < 256 && timers.length && clock.frozen <= 0; guard++){
      let best = -1, bt = null;
      for(let i = 0; i < timers.length; i++){
        const x = timers[i];
        if(x.at > targetT || (x.cmd && x.cmd.blocked > 0)) continue;
        if(!bt || x.at < bt.at || (x.at === bt.at && (x.prio < bt.prio || (x.prio === bt.prio && x.seq < bt.seq)))){
          bt = x; best = i;
        }
      }
      if(best < 0) break;
      timers.splice(best, 1);
      if(bt.at > clock.t) clock.t = bt.at;
      try{ bt.fn(); }catch(e){ console.error(e); }
    }
    if(clock.frozen <= 0) clock.t = targetT;
    const usedDt = Math.max(0, (clock.t - startT) / 1000);
    if(effects.length) for(const e of effects.slice()) e.tick(usedDt);
    camTick(usedDt);
    ppTick(usedDt);
    moveTick();
    pathTick(usedDt);
    return usedDt;
  }
  // returns the scaled dt (seconds) every view should use this frame; sub-steps large boosted dt (2x/3x) so short beats don't skip
  function step(dtReal){
    if(clock.frozen > 0) return 0;
    if(!(dtReal > 0.0334)) return stepSlice(dtReal);
    const slices = Math.min(6, Math.ceil(dtReal / 0.0334));
    const sub = dtReal / slices;
    let total = 0;
    for(let i = 0; i < slices; i++){
      total += stepSlice(sub);
      if(clock.frozen > 0) break;
    }
    return total;
  }

  // ---------------- camera: shakes (spine rigs), zoom, move ----------------
  const cam = {x:0, y:0, zoom:1, rot:0, shakes:[], tweens:{}};
  async function shake(name, view){
    if(!view) return;
    const myAbort = abortGen;
    try{
      const a = await view.actor("camera/" + name, {anim:"animation", loop:false, z:-1e12});
      a.visible = false; a.camShake = true;   // updated by step(), never drawn
      view.remove(a);
      if(myAbort !== abortGen) return;
      cam.shakes.push(a);
    }catch(e){ /* missing rig: no shake */ }
  }
  function tween(key, from, to, ms, curve){ cam.tweens[key] = {from, to, t0:clock.t, ms:Math.max(1, ms), ease:bezier(curve)}; }
  function camTick(dt){
    let sx = 0, sy = 0;
    if(cam.shakes.length){
      for(const a of cam.shakes.slice()){
        a.state.update(dt); a.state.apply(a.skel); a.skel.updateWorldTransform();
        const b = a.skel.findBone("cam"); if(b){ sx += b.worldX; sy += b.worldY; }
        const e = a.state.getCurrent(0); if(!e || e.isComplete()) cam.shakes = cam.shakes.filter(x => x !== a);
      }
    }
    cam.sx = sx; cam.sy = sy;
    camSpineTick(dt);
    for(const k in cam.tweens){
      const tw = cam.tweens[k];
      const u = Math.min(1, (clock.t - tw.t0) / tw.ms), v = tw.from + (tw.to - tw.from) * tw.ease(u);
      cam[k] = v; if(u >= 1) delete cam.tweens[k];
    }
  }
  // end of a TRANSPARENT cut-in (playCutin after the camera command, EV-233): GAME_CAMERA.stopAll, focus_root back to
  // the default map scale, applyOriginCameraSource, ground rotation / position 0, camera_root position / rotation 0 --
  // at once, no easing
  function camReset(){
    cam.tweens = {}; cam.x = cam.y = 0; cam.zoom = 1; cam.rot = 0;
    cam.sx = cam.sy = 0;
    if(cam.spine){ const r = cam.spine; r.restore = true; r.done(); }
    cam.cx = cam.cy = 0; cam.px = cam.py = 0; cam.ps = 1; cam.pr = 0;
  }
  // AninodeComponentUnited.playCutin (#120), TRANSPARENT mode: selected when use_cutin_cam is true OR
  // (CUTIN.delay == 0 && CUTIN.from_guid == ENTRY.guid). Emits ON_PLAY_CUTIN_BY_COMMAND (UI slides out) and runs
  // model_data/<id>_camera.srmd:cutin (CAM_SPINE / CAM_MOVE / CAM_ZOOM + WEBP) while the parent unit's command
  // timeline stays blocked until it finishes; then camReset(). Falls back to CURTAIN cutin if no camera srmd exists.
  function isTransparentCutin(cmd, n, entryGuids){
    if(!cmd || !n || n.etty !== "CUTIN") return false;
    if(cmd.use_cutin_cam === true || cmd.use_cutin_cam === "True" || cmd.use_cutin_cam === "true") return true;
    return num(n.delay, 0) === 0 && !!(entryGuids && entryGuids.has(n.from_guid));
  }
  async function cutinCam(a, n, ctx){
    const myAbort = abortGen;
    if(ctx.cutinUi && !ctx.cutinUi(a)) return;
    const releaseUnboost = ctx.unboost ? ctx.unboost() : null;
    try{
      const id = a && a.dir && a.dir.id, path = `model_data/${id}_camera.srmd`;
      const camData = id ? await Promise.resolve(data(path)).catch(() => null) : null;
      if(myAbort !== abortGen) return;
      if(!camData || !camData.command || !camData.command.cutin){
        const p = ctx.cutin ? ctx.cutin(a, n) : null;
        if(p){
          clock.frozen++;
          try{ await p; } finally { if(myAbort === abortGen) clock.frozen = Math.max(0, clock.frozen - 1); }
        }
        return;
      }
      const c2 = Object.assign({}, ctx, {srmd:camData, isCamCutin:true});
      await preload(a, ["cutin"], Object.assign({}, c2, {quiet:true}));
      if(myAbort !== abortGen) return;
      fxlog("CUTIN TRANSPARENT", path, "cutin");
      await run(a, "cutin", c2);
      if(myAbort !== abortGen) return;
      camReset();
      fxlog("CUTIN TRANSPARENT end: camera reset");
    } finally {
      if(releaseUnboost) releaseUnboost();
    }
  }
  function camRelax(ms){ ["x", "y", "rot"].forEach(k => cam[k] && tween(k, cam[k], 0, ms || 300)); if(cam.zoom !== 1) tween("zoom", cam.zoom, 1, ms || 300); }
  // apply shakes/zoom/move to a camera rect {x,y,w,h}
  function camApply(c){
    // CAM_SPINE NODE mode drives PATH_NODE, the OUTERMOST parent of the board: SystemNode (system_node.lift.txt)
    // path_node > focus_node > camera_root > camera_node > shake_root > content_node, path_node resting at the design
    // centre (aninode_component_animation updateNodeAni: setPosition(bone + centre), setScale(bone)). So the bone
    // moves the WORLD by (px, py) and a scale s magnifies it s× about the screen centre: the visible rect shrinks by
    // s and slides by -p/s (B42 / U83, EV-185 -- it was applied as a camera: wrong way round and zoomed OUT, which
    // threw Anika's Buffalo Dive into a corner). CLASSIC mode moves the map's camera_cnt bone (the world, like a shake)
    const ps = cam.ps || 1, z = (cam.zoom || 1) * ps, w = c.w / z, h = c.h / z;
    return {x:c.x + (c.w - w) / 2 + cam.x - (cam.px || 0) / ps - (cam.sx || 0) - (cam.cx || 0),
            y:c.y + (c.h - h) / 2 + cam.y - (cam.py || 0) / ps - (cam.sy || 0) - (cam.cy || 0), w, h};
  }
  // ---------------- CAM_SPINE (CamSpineComponent.playCamSpine / updateNodeAni / updateClassic, EV-150) ----------------
  // camera_path/<file>.scsp. With a "node" bone (NODE_ANI type) it plays animation_name || "node" and every frame the
  // camera's PATH_NODE takes the bone node's (world) position / scale / rotation, reset to the centre when the animation
  // ends. Without one (CLASSIC) GAME_CAMERA.spineCameraAction: each frame (updateSpine) the map's camera_cnt and
  // zoom_cnt bones copy the rig's; at the end they go back to 0 only when the token has restoration
  // (endSpineShake). The token stays DURING until left_time (the animation's length) runs out.
  function camSpine(n, view){
    if(!view || !n.file_name) return 0;
    const myAbort = abortGen;
    return new Promise(res => {
      let settled = false;
      const finish = () => { if(settled) return; settled = true; activeAborts.delete(finish); res(); };
      activeAborts.add(finish);
      view.actor("camera_path/" + n.file_name, {anim:n.animation_name || "node", loop:false, z:-1e12}).then(r => {
        r.visible = false; view.remove(r);
        if(settled || myAbort !== abortGen){ finish(); return; }
        if(cam.spine && cam.spine.done) cam.spine.done();
        const node = r.skel.findBone("node");
        if(!node && n.animation_name && !r.data.findAnimation(n.animation_name)) unsupported(n, "CAM_SPINE animation " + n.animation_name);
        const e = r.state.getCurrent(0);
        r.left = e ? e.animation.duration * 1000 : 0; r.mode = node ? "NODE" : "CLASSIC"; r.restore = !!n.restoration;
        r.done = () => { if(cam.spine !== r) return; cam.spine = null;
          if(r.mode === "NODE"){ cam.px = cam.py = 0; cam.ps = 1; cam.pr = 0; }
          else if(r.restore){ cam.cx = cam.cy = 0; cam.ps = 1; } finish(); };
        cam.spine = r;
        fxlog("CAM_SPINE", n.file_name, r.mode, "ms", Math.round(r.left), "restoration", r.restore);
        camSpineTick(0);
      }, () => { if(myAbort === abortGen) unsupported(n, "CAM_SPINE rig missing " + n.file_name); finish(); });
    });
  }
  // GameMap.playLoopCamAnimation (onUseSkill after an exclusive skill, EV-154): the map's camera_source restarts its
  // 'cam_loop' track, which drives camera_cnt again -- whatever a CLASSIC CAM_SPINE without restoration left there is
  // overwritten. We have no map cam_loop (the loop pose is 0): reset now, or when a still-running rig ends (U67 B27)
  // The skill's CAM_MOVE / CAM_ZOOM end pose is eased home here too: perform()'s closing camRelax is skipped when a
  // newer action takes the unit over right at play complete (EV-153 lets the queue move on then), which left the
  // camera zoomed in until the next card moved it (U67 B27)
  function camLoop(){
    if(cam.x || cam.y || (cam.zoom || 1) !== 1) fxlog("playLoopCamAnimation: camera eased home from", Math.round(cam.x || 0), Math.round(cam.y || 0), "zoom", cam.zoom);
    camRelax(250);
    if(cam.spine){ cam.spine.restore = true; fxlog("playLoopCamAnimation: rig offset back to the loop pose when the rig ends"); return; }
    cam.cx = cam.cy = 0;
  }
  function camSpineTick(dt){
    const r = cam.spine; if(!r) return;
    r.state.update(dt); r.state.apply(r.skel); r.skel.updateWorldTransform();
    r.left -= dt * 1000;
    if(r.mode === "NODE"){
      // updateNodeAni reads the rig's BONE NODE (getBoneNode('node') with setInheritScale / setInheritRotation true):
      // its position / scale / rotation are the bone's skeleton-space WORLD values, so the parent `shake` bone's keyed
      // jitter (Anika: up to 108 px at 0.4 s) moves the board too -- local b.x / b.y dropped it (B43 / U84, EV-186)
      const b = r.skel.findBone("node"), k = r.skel, kx = k.scaleX || 1, ky = k.scaleY || 1;
      cam.px = (b.worldX - k.x) / kx; cam.py = (b.worldY - k.y) / ky;
      cam.ps = (b.getWorldScaleX ? b.getWorldScaleX() : b.scaleX || 1) / Math.abs(kx) || 1;
      cam.pr = b.getWorldRotationX ? b.getWorldRotationX() : b.rotation;
      r.logT = (r.logT || 0) - dt * 1000;
      if(r.logT <= 0){ r.logT = 250;   // detailed log (item 11): the path node pose a few times a second
        fxlog("CAM_SPINE node", "x", Math.round(cam.px), "y", Math.round(cam.py), "scale", cam.ps.toFixed(3), "rot", (cam.pr || 0).toFixed(1),
              "(local", Math.round(b.x), Math.round(b.y) + ")", "left", Math.round(r.left), "ms"); }
      // path rotation: updateNodeAni path_node.setRotation(bone node getRotation()) -- the board turns about the screen
      // centre by the bone's (spine, counter-clockwise) angle; index.html draw() applies cam.pr (B42 / EV-185)
    } else {
      const cc = r.skel.findBone("camera_cnt"), zc = r.skel.findBone("zoom_cnt"), k = r.skel, kx = k.scaleX || 1, ky = k.scaleY || 1;
      if(cc){
        const wx = (cc.worldX - k.x) / kx, wy = (cc.worldY - k.y) / ky;
        cam.cx = (cc.x || cc.y) ? cc.x : wx;
        cam.cy = (cc.x || cc.y) ? cc.y : wy;
      } else { cam.cx = 0; cam.cy = 0; }
      if(zc){
        const zs = zc.getWorldScaleX ? zc.getWorldScaleX() / Math.abs(kx) : (zc.scaleX || 1);
        if(isFinite(zs) && zs > 0.05 && Math.abs(zs - 1) > 1e-3) cam.ps = zs;
      }
    }
    if(r.left < 0) r.done();
  }

  // ---------------- particles (cocos2d ParticleSystem semantics) ----------------
  const rnd = () => Math.random() * 2 - 1;
  const parseVec = (s, d) => { if(s === "" || s == null) return [d, d];
    s = String(s); if(s.includes("~")){ const [a, b] = s.split("~").map(Number); const v = a + Math.random() * (b - a); return [v, v]; }
    const p = s.split(",").map(Number); return p.length > 1 ? [p[0], p[1]] : [p[0], p[0]]; };
  const num = (s, d) => {
    if(typeof s === "string" && /[\uff10-\uff19]/.test(s)) s = s.replace(/[\uff10-\uff19]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const v = parseFloat(s); return isNaN(v) ? d : v;
  };
  const QUAD = [0, 1, 2, 2, 3, 0];
  const QUAD_CORNERS = [[-1, -1, 0, 1], [1, -1, 1, 1], [1, 1, 1, 0], [-1, 1, 0, 0]];
  const VERTS = new Float32Array(48);
  const _colOut = [1, 1, 1, 1];
  const _placeOut = {x:0, y:0, sx:1, sy:1, rot:0};

  class Emitter {
    constructor(def, tex){
      this.d = def; this.tex = tex; this.p = []; this.elapsed = 0; this.acc = 0; this.cycle = 0;
      this.wait = Math.max(0, (def.startDelay || 0) + (def.startDelayVar || 0) * Math.random());
      this.active = true;
      this.grads = (def.colorBlends || []).filter(Boolean).map(s => s.split(";").filter(Boolean).map(x => x.split(",").map(Number)));
      const pma = true;   // the game's particle textures are premultiplied (rgb == alpha, EV-031)
      this.src = def.blendFuncSource || 770; this.dst = def.blendFuncDestination || 1;
      this.mulRGB = pma && this.src === 1;   // cocos opacityModifyRGB for (ONE, ONE_MINUS_SRC_ALPHA)
      this.repeat = def.repeat == null ? 1 : def.repeat;
    }
    get done(){ return !this.active && !this.p.length; }
    stop(){ this.active = false; }
    spawn(M){
      const d = this.d, life = Math.max(0.01, d.particleLifespan + d.particleLifespanVariance * rnd());
      const ss = Math.max(0, d.startParticleSize + d.startParticleSizeVariance * rnd());
      const es = d.finishParticleSize === -1 ? ss : Math.max(0, d.finishParticleSize + d.finishParticleSizeVariance * rnd());
      const p = {life, ttl:life, x:d.sourcePositionVariancex * rnd(), y:d.sourcePositionVariancey * rnd(), size:ss, ds:(es - ss) / life,
        rot:d.rotationStart + d.rotationStartVariance * rnd(), spin:(d.rotationDir || 0) + (d.rotationDirVariance || 0) * rnd(),
        g:this.grads.length ? this.grads[Math.floor(Math.random() * this.grads.length)] : null, M:M.slice(),
        c0:[d.startColorRed + d.startColorVarianceRed * rnd(), d.startColorGreen + d.startColorVarianceGreen * rnd(), d.startColorBlue + d.startColorVarianceBlue * rnd(), d.startColorAlpha + d.startColorVarianceAlpha * rnd()],
        c1:[d.finishColorRed + d.finishColorVarianceRed * rnd(), d.finishColorGreen + d.finishColorVarianceGreen * rnd(), d.finishColorBlue + d.finishColorVarianceBlue * rnd(), d.finishColorAlpha + d.finishColorVarianceAlpha * rnd()]};
      const ang = (d.angle + d.angleVariance * rnd()) * Math.PI / 180;
      if(d.emitterType === 1){
        p.radius = d.maxRadius + d.maxRadiusVariance * rnd(); const end = d.minRadius + d.minRadiusVariance * rnd();
        p.dr = (end - p.radius) / life; p.ang = ang; p.dps = (d.rotatePerSecond + d.rotatePerSecondVariance * rnd()) * Math.PI / 180;
        p.ox = p.x; p.oy = p.y;
      } else {
        const sp = d.speed + d.speedVariance * rnd();
        p.vx = Math.cos(ang) * sp; p.vy = Math.sin(ang) * sp; p.px = 0; p.py = 0;
        p.ra = d.radialAcceleration + d.radialAccelVariance * rnd(); p.ta = d.tangentialAcceleration + d.tangentialAccelVariance * rnd();
      }
      this.p.push(p);
    }
    update(dt, M){
      const d = this.d;
      if(this.wait > 0){ this.wait -= dt; if(this.wait > 0) return; }
      if(this.active && d.emissionRate > 0){
        const rate = 1 / d.emissionRate;
        if(this.p.length < d.maxParticles) this.acc += dt;
        while(this.p.length < d.maxParticles && this.acc > rate){ this.spawn(M); this.acc -= rate; }
        this.elapsed += dt;
        if(d.duration !== -1 && this.elapsed > d.duration){
          this.cycle++;
          if(this.repeat === 0 || this.cycle < this.repeat){ this.elapsed = 0; this.acc = 0; this.wait = d.interval || 0; }
          else this.active = false;
        }
      }
      const list = this.p;
      let w = 0;
      for(let i = 0; i < list.length; i++){
        const p = list[i];
        p.ttl -= dt; if(p.ttl <= 0) continue;
        if(d.emitterType === 1){
          p.ang += p.dps * dt; p.radius += p.dr * dt;
          p.x = p.ox - Math.cos(p.ang) * p.radius; p.y = p.oy - Math.sin(p.ang) * p.radius;
        } else {
          let rx = p.px, ry = p.py; const l = Math.hypot(rx, ry); if(l > 0){ rx /= l; ry /= l; } else { rx = 0; ry = 0; }
          const tx = -ry * p.ta, ty = rx * p.ta;
          p.vx += (rx * p.ra + tx + d.gravityx) * dt; p.vy += (ry * p.ra + ty + d.gravityy) * dt;
          p.px += p.vx * dt; p.py += p.vy * dt;
        }
        p.size = Math.max(0, p.size + p.ds * dt); p.rot += p.spin * dt;
        list[w++] = p;
      }
      list.length = w;
    }
    color(p, out){
      const t = 1 - p.ttl / p.life;
      if(p.g && p.g.length){
        const g = p.g; let i = 0; while(i < g.length - 1 && g[i + 1][0] < t) i++;
        const a = g[i], b = g[Math.min(i + 1, g.length - 1)], k = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
        out[0] = a[2] + (b[2] - a[2]) * k;
        out[1] = a[3] + (b[3] - a[3]) * k;
        out[2] = a[4] + (b[4] - a[4]) * k;
        out[3] = a[1] + (b[1] - a[1]) * k;
        return out;
      }
      const c0 = p.c0, c1 = p.c1;
      out[0] = c0[0] + (c1[0] - c0[0]) * t;
      out[1] = c0[1] + (c1[1] - c0[1]) * t;
      out[2] = c0[2] + (c1[2] - c0[2]) * t;
      out[3] = c0[3] + (c1[3] - c0[3]) * t;
      return out;
    }
    draw(batcher, Mnow, relative, opacity){
      if(!this.tex || !this.p.length) return;
      batcher.setBlendMode(this.src, this.dst);
      const tex = this.tex, list = this.p;
      for(let pi = 0; pi < list.length; pi++){
        const p = list[pi];
        const M = relative ? Mnow : p.M;
        const lx = this.d.emitterType === 1 ? p.x : p.x + p.px, ly = this.d.emitterType === 1 ? p.y : p.y + p.py;
        const wx = M[0] * lx + M[2] * ly + M[4], wy = M[1] * lx + M[3] * ly + M[5];
        const k = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])), h = p.size * k / 2;
        if(h <= 0.01) continue;
        const r = -p.rot * Math.PI / 180 + Math.atan2(M[1], M[0]), cs = Math.cos(r) * h, sn = Math.sin(r) * h;
        this.color(p, _colOut);
        let cr = _colOut[0], cg = _colOut[1], cb = _colOut[2], ca = Math.max(0, Math.min(1, _colOut[3] * opacity));
        if(this.mulRGB){ cr *= ca; cg *= ca; cb *= ca; }
        for(let i = 0; i < 4; i++){
          const c = QUAD_CORNERS[i], o = i * 12;
          VERTS[o] = wx + c[0] * cs - c[1] * sn; VERTS[o + 1] = wy + c[0] * sn + c[1] * cs;
          VERTS[o + 2] = cr; VERTS[o + 3] = cg; VERTS[o + 4] = cb; VERTS[o + 5] = ca;
          VERTS[o + 6] = c[2]; VERTS[o + 7] = c[3]; VERTS[o + 8] = 0; VERTS[o + 9] = 0; VERTS[o + 10] = 0; VERTS[o + 11] = 0;
        }
        batcher.draw(tex, VERTS, QUAD);
      }
    }
  }
  function glTex(view, path){
    return (view && typeof view.glTex === "function") ? view.glTex(path).catch(() => null) : Promise.resolve(null);
  }
  function parsePrimMeta(d){
    let rgb = null;
    if(d.color){
      const cp = String(d.color).split(",").map(Number);
      if(cp.length >= 3 && cp.every(isFinite)) rgb = [cp[0] > 1 ? cp[0] / 255 : cp[0], cp[1] > 1 ? cp[1] / 255 : cp[1], cp[2] > 1 ? cp[2] / 255 : cp[2]];
    }
    const at = String(d.attach || "").split("?")[0];
    const slash = at.indexOf("/");
    return {
      rgb,
      attSrc: slash >= 0 ? at.slice(0, slash) : null,
      attBone: slash >= 0 ? at.slice(slash + 1) : null,
      ox: num(d.x, 0), oy: num(d.y, 0), rot: num(d.rotate, 0), z: num(d.z, 0) * 0.01,
      fx: (d.flipX === true || d.flipX === "1" || d.flipX === "True") ? -1 : 1,
      fy: (d.flipY === true || d.flipY === "1" || d.flipY === "True") ? -1 : 1,
    };
  }

  // ---------------- effects (.cfx) ----------------
  const effects = [];
  class Effect {
    // anchor(): {x, y, sx, sy, rot}; o: {view, z, loop, id, owner, opacity}
    constructor(name, anchor, o){
      this.name = name; this.anchor = anchor; this.o = o; this.view = o.view; this.prims = []; this.t = 0; this.stopping = false; this._fade = null;
      this.alive = true;
      this.sfx = (typeof SND !== "undefined" && SND.effect && !o.noSfx && name) ? SND.effect("effect/" + name) : null;
      this.ready = this.load();
      effects.push(this);
    }
    async load(){
      const cfx = await data(`effect/${this.name}.cfx`);
      if(!this.alive) return;
      if(!cfx || !cfx.primitive){
        // some directing nodes name a bare spine effect without a .cfx
        await this.addSpine({source:this.name, format:"spine", loop:this.o.loop ? 1 : 0}, 0);
        return;
      }
      const activePrims = cfx.primitive.filter(d => !(d.disable === true || d.disable === "True"));
      // Only promote spine primitives without explicit loop flags when a looping .cfx has no explicit looping spine
      // (so mixed intro+loop effects like 3000535_shield play their one-shot intro once while looping their idle layer).
      this._hasExplicitSpineLoop = activePrims.some(d => d.format !== "particle" && (String(d.loop) === "1" || d.loop === true || d.loop === "True"));
      await Promise.all(cfx.primitive.map((d, i) => d.disable === true || d.disable === "True" ? null :
        d.format === "particle" ? this.addParticle(d, i) : this.addSpine(d, i)));
    }
    // the effect's own length in ms (CompositiveEffect2D.getDuration() x 1000, used by playEffectByCommand when a
    // directing EFFECT node has duration <= 0, EV-148): the latest primitive end = its delay + lifeTime, or for a spine
    // primitive one pass of its animation sequence / timeScale, for a particle primitive its emitters' duration +
    // particle life; endless emitters (duration -1) without a lifeTime do not count (UNK-093: native code, inferred)
    get length(){
      let L = 0;
      for(const pr of this.prims){
        let e = 0;
        if(pr.life > 0) e = pr.life;
        else if(pr.kind === "spine"){
          const ts = Math.max(0.01, num(pr.d.timeScale, 1));
          for(const nm of pr.seq){ if(nm === "end") break; const an = pr.a.data.findAnimation(nm); if(an) e += an.duration * 1000 / ts; }
        } else (pr.ems || []).forEach(em => { const d = em.d; if(d.duration > 0) e = Math.max(e, (d.duration + d.particleLifespan + (d.particleLifespanVariance || 0)) * 1000); });
        L = Math.max(L, pr.delay + e);
      }
      return L;
    }
    async addSpine(d, i){
      try{
        const a = await this.view.actor("effect/" + d.source, {loop:false});
        if(!this.alive || this.stopping){ this.view.remove(a); return; }
        a.visible = false; a.fxOwner = this; a.screen = !!this.o.screen;
        if(this.o.innerTarget){ a.innerTarget = this.o.innerTarget; a.alphaThreshold = this.o.alphaThreshold ?? 0.08; }
        const seq = String(d.ani || "").split(",").map(s => s.trim()).filter(s => s && a.data.findAnimation(s));
        const first = a.data.findAnimation("animation") ? "animation" : (a.data.animations[0] && a.data.animations[0].name);
        const explicitLoop = String(d.loop) === "1" || d.loop === true || d.loop === "True";
        const loop = explicitLoop || (!!this.o.loop && !this._hasExplicitSpineLoop);
        const pr = {kind:"spine", d, m:parsePrimMeta(d), a, i, seq:seq.length ? seq : (first ? [first] : []), loop, delay:num(d.delay, 0),
                    life:num(d.lifeTime, 0), sc:parseVec(d.scale, 1), op:num(d.opacity, 1), started:false, done:false};
        a.state.timeScale = num(d.timeScale, 1);
        this.prims.push(pr);
      }catch(e){ /* missing source: skip primitive */ }
    }
    async addParticle(d, i){
      const pd = await data(`effect/${d.source}.particle`);
      if(!pd || !this.alive || this.stopping) return;
      const ems = [];
      for(const e of pd.emitters || []){
        if(e.disable) continue;
        const tex = await glTex(this.view, e.textureFileName);
        if(!this.alive || this.stopping) return;
        ems.push(new Emitter(e, tex));
      }
      if(!this.alive || this.stopping) return;
      const pr = {kind:"particle", d, m:parsePrimMeta(d), i, ems, delay:num(d.delay, 0), life:num(d.lifeTime, 0), sc:parseVec(d.scale, 1),
                  op:num(d.opacity, 1), started:false, done:false, M:[1, 0, 0, 1, 0, 0]};
      pr.draw = {z:0, visible:true, custom:(view, batcher) => { if(pr.started && !pr.done) pr.ems.forEach(em => em.draw(batcher, pr.M, pr.rel, pr.op * (this.o.opacity ?? 1) * this.boundAlpha())); }};
      pr.draw.screen = !!this.o.screen;
      if(this.o.innerTarget){ pr.draw.innerTarget = this.o.innerTarget; pr.draw.alphaThreshold = this.o.alphaThreshold ?? 0.08; }
      pr.rel = pd.emitters && pd.emitters.some(e => e.positionType === 1);
      this.prims.push(pr); this.view.actors.push(pr.draw);
      // prewarm emitters run one lifespan ahead
      pr.ems.forEach(em => { if(em.d.prewarm){ const T = Math.min(2, em.d.particleLifespan + em.d.particleLifespanVariance); for(let t = 0; t < T; t += 1 / 30) em.update(1 / 30, pr.M); } });
    }
    place(pr, A){
      const m = pr.m;
      let rot = (A.rot || 0) - m.rot * Math.sign(A.sx || 1);
      let bx = A.x, by = A.y, hsx = A.sx, hsy = A.sy;
      if(m.attSrc !== null){
        const host = this.prims.find(q => q.kind === "spine" && q.d.source === m.attSrc);
        const b = host && host.a.skel.findBone(m.attBone);
        if(b){
          bx = b.worldX; by = b.worldY;
          if(b.getWorldRotationX) rot = b.getWorldRotationX() - m.rot * Math.sign(A.sx || 1);
          if(b.getWorldScaleX && b.getWorldScaleY){ hsx = Math.sign(A.sx || 1) * Math.abs(b.getWorldScaleX()); hsy = Math.abs(b.getWorldScaleY()); }
        }
      }
      const r0 = (m.attSrc !== null ? rot : (A.rot || 0)) * Math.PI / 180, c = Math.cos(r0), s = Math.sin(r0);
      const lx = m.ox * hsx, ly = m.oy * hsy;
      _placeOut.x = bx + c * lx - s * ly;
      _placeOut.y = by + s * lx + c * ly;
      _placeOut.sx = hsx * pr.sc[0] * m.fx;
      _placeOut.sy = hsy * pr.sc[1] * m.fy;
      _placeOut.rot = rot;
      return _placeOut;
    }
    tick(dt){
      if(!this.alive) return;
      this.t += dt * 1000;
      if(this._fade){
        const u = Math.min(1, (clock.t - this._fade.t0) / Math.max(1, this._fade.ms));
        this.o.opacity = this._fade.base * (1 - u);
        if(u >= 1){ this._fade = null; this.kill(); return; }
      }
      const A = this.anchor(); if(!A){ this.kill(); return; }
      const baseZ = this.o.z || 0;
      let live = 0, spineCount = 0, spineAlive = 0;
      for(let pi = 0; pi < this.prims.length; pi++){
        const pr = this.prims[pi];
        if(pr.kind === "spine") spineCount++;
        if(pr.done) continue;
        live++;
        if(!pr.started && this.t >= pr.delay && !this.stopping){
          pr.started = true; pr.t0 = this.t;
          if(pr.kind === "spine"){
            const a = pr.a; a.visible = true;
            if(pr.seq.length){
              const s = pr.seq, many = s.length > 1;
              a.state.setAnimation(0, s[0], !many && pr.loop);
              for(let j = 1; j < s.length; j++){ if(s[j] === "end") break; a.state.addAnimation(0, s[j], (j === s.length - 1 && pr.loop) || s[j] === "loop" || s[j] === "idle", 0); }
            }
          }
        }
        if(!pr.started){ if(pr.kind === "spine") spineAlive++; continue; }
        const P = this.place(pr, A);
        if(pr.kind === "spine"){
          const a = pr.a, sk = a.skel;
          sk.x = P.x; sk.y = P.y; sk.scaleX = P.sx; sk.scaleY = P.sy;
          sk.getRootBone().rotation = P.rot;
          if(pr.m.rgb){ sk.color.r = pr.m.rgb[0]; sk.color.g = pr.m.rgb[1]; sk.color.b = pr.m.rgb[2]; }
          sk.color.a = pr.op * (this.o.opacity ?? 1) * this.boundAlpha();
          a.z = baseZ + pr.m.z;
          const e = a.state.getCurrent(0);
          if(pr.life && this.t - pr.t0 >= pr.life) this.endPrim(pr);
          else if(!e || (e.isComplete() && !e.loop && !a.state.tracks[0].next)) this.endPrim(pr);
          else spineAlive++;
        } else {
          const r = P.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), M = pr.M;
          M[0] = c * P.sx; M[1] = s * P.sx; M[2] = -s * P.sy; M[3] = c * P.sy; M[4] = P.x; M[5] = P.y;
          pr.draw.z = baseZ + pr.m.z;
          if(pr.life && this.t - pr.t0 >= pr.life) for(let ei = 0; ei < pr.ems.length; ei++) pr.ems[ei].stop();
          let allDone = true;
          for(let ei = 0; ei < pr.ems.length; ei++){ pr.ems[ei].update(dt, M); if(!pr.ems[ei].done) allDone = false; }
          if(allDone) this.endPrim(pr);
        }
      }
      // once every spine primitive has finished, endless emitters stop and their particles die out (the
      // effect's life is its spine animation); particle-only effects live until DELETE or their own end
      if(spineCount && !spineAlive && !this.o.loop && !this.o.presetLoop){
        for(let pi = 0; pi < this.prims.length; pi++){
          const q = this.prims[pi];
          if(q.kind === "particle" && !q.done) for(let ei = 0; ei < q.ems.length; ei++) q.ems[ei].stop();
        }
      }
      // a stopping effect waits until its started prims finish; unstarted ones never start
      if(this.stopping) for(const pr of this.prims) if(!pr.started && !pr.done) this.endPrim(pr);
      if(!live && (this.stopping || (this.prims.length && this.t > 50))) this.kill(this.stopping || !!this.o.loop || !!this.o.presetLoop);
      else if(!this.prims.length && this.t > 3000) this.kill();   // nothing loaded
    }
    boundAlpha(){ const b = this.o.bound; return b && b.bl && typeof blendNow === "function" ? blendNow(b).o : 1; }
    endPrim(pr){
      pr.done = true;
      if(pr.kind === "spine") this.view.remove(pr.a);
      else this.view.actors = this.view.actors.filter(x => x !== pr.draw);
    }
    fadeStop(ms = 500){
      if(!this.alive || this.stopping) return;
      if(this.sfx){ const p = this.sfx; this.sfx = null; Promise.resolve(p).then(h => { if(h && h.stop) h.stop(); }); }
      if(!(ms > 0)){ this.stop(); return; }
      if(!this._fade) this._fade = {t0:clock.t, ms, base:this.o.opacity ?? 1};
    }
    // DELETE: loops end ("…,end" plays its end), particles stop emitting and fade out naturally
    stop(){
      if(this.stopping) return; this.stopping = true; this._fade = null;
      if(this.sfx){ const p = this.sfx; this.sfx = null; Promise.resolve(p).then(h => { if(h && h.stop) h.stop(); }); }
      for(const pr of this.prims){
        if(pr.done) continue;
        if(pr.kind === "particle") pr.ems.forEach(em => em.stop());
        else if(pr.started){
          const endName = pr.seq.includes("end") ? "end" : null;
          if(endName) pr.a.state.setAnimation(0, endName, false); else this.endPrim(pr);
        }
      }
    }
    kill(stopSfx = true){
      if(!this.alive) return; this.alive = false;
      if(this.sfx){
        const p = this.sfx; this.sfx = null;
        if(stopSfx) Promise.resolve(p).then(h => { if(h && h.stop) h.stop(); });
      }
      this.prims.forEach(pr => { if(!pr.done) this.endPrim(pr); });
      const i = effects.indexOf(this); if(i >= 0) effects.splice(i, 1);
    }
  }

  // anchors: follow a unit's bone (ATTACH) or freeze where it was (POSITION)
  function boneAnchor(a, bone, mode, off, scale, rot, opts){
    const inhScale = !(opts && opts.inheritScale === false);
    const inhRot = !!(opts && opts.inheritRot);
    const read = () => {
      if(!a || !a.skel || a.removed) return null;
      const sk = a.skel, b = bone && sk.findBone(bone);
      const skS = Math.abs(sk.scaleY) || 1;
      const bScale = (inhScale && b && b.getWorldScaleY) ? Math.abs(b.getWorldScaleY()) : (inhScale ? skS : 1);
      const k = bScale * scale, flip = sk.scaleX < 0 ? -1 : 1;
      const x = (b ? b.worldX : sk.x) + off[0] * skS * flip, y = (b ? b.worldY : sk.y) + off[1] * skS;
      const brot = (inhRot && b && b.getWorldRotationX) ? b.getWorldRotationX() : 0;
      return {x, y, sx:k * flip, sy:k, rot: rot + brot};
    };
    if(mode === "POSITION"){ const p = read(); return () => p; }
    return read;
  }

  // ---------------- directing data per unit ----------------
  const DEFAULT_SETS = {member:"model_data/character_command.srcs", monster:null, ready:null};
  const COMMON_SRMD = {member:"model_data/character_common.srmd", monster:"model_data/monster_common.srmd", ready:null};
  async function attach(a, modelId, kind){
    const isReady = kind === "ready";
    const [srmd, srcs, defs, pub, common] = await Promise.all([
      data(isReady ? `model_data/${modelId}_battle_ready.brmd` : `model_data/${modelId}.srmd`),
      isReady ? null : data(`model_data/${modelId}.srcs`),
      DEFAULT_SETS[kind] ? data(DEFAULT_SETS[kind]) : null,
      isReady ? null : data("model_data/public_preset.srmd"),
      COMMON_SRMD[kind] ? data(COMMON_SRMD[kind]) : null]);
    const sets = Object.assign({}, defs && defs.command_sets, srcs && srcs.command_sets);
    const loops = Object.assign({}, defs && defs.loop_groups, srcs && srcs.loop_groups);
    const ownCmds = new Set(Object.keys((srmd && srmd.command) || {}));
    const cmd = Object.assign({}, pub && pub.command, common && common.command, srmd && srmd.command);
    const mergedSrmd = Object.assign({}, srmd, {command: cmd});
    a.dir = {id:modelId, kind, srmd:mergedSrmd, ownCmds, sets, loops, effects:{}, cmdGen:0};
    return a.dir;
  }

  // ---------------- command player ----------------
  const NODE_LISTS = srmdCmd => Object.values(srmdCmd).filter(Array.isArray).flat().filter(n => n && typeof n === "object" && n.etty);
  const seen = new Set();

  // run(a, name, ctx) → Promise resolved when the command's blocking animations/END are done.
  // ctx: {targets:[actors], strength:"WEAK|STRONG|FINISH", onHit(node), idle(a), view, side(a) }
  // ---------------- preload (the game loads a command's resources before it plays: addNewResourceScheduler) ----
  // First plays used to start the timeline while effect rigs / textures were still downloading, so pieces started
  // late, overlapped the next ones and were cut off. Every EFFECT a command uses (its .cfx, spine rigs, particle
  // textures) is now loaded before the command starts (capped at 8 s of real time).
  const preloaded = {}, preloadState = {}, preloadUsed = {}, preloadDeps = {};
  function touchKey(view, key){
    const g = (view && view.useGen) || 0;
    preloadUsed[key] = g;
    const dep = preloadDeps[key];
    if(dep && view){
      for(const r of dep.rigs) view.touchDoc && view.touchDoc(r);
      for(const t of dep.tex) view.texUsed && view.texUsed.set(t, g);
    }
  }
  function resetViewPreloads(view){
    const prefix = view.canvas.id + ":";
    for(const k of Object.keys(preloaded)) if(k.startsWith(prefix)) delete preloaded[k];
    for(const k of Object.keys(preloadState)) if(k.startsWith(prefix)) delete preloadState[k];
    for(const k of Object.keys(preloadUsed)) if(k.startsWith(prefix)) delete preloadUsed[k];
    for(const k of Object.keys(preloadDeps)) if(k.startsWith(prefix)) delete preloadDeps[k];
  }
  function pruneViewPreloads(view, minGen){
    const prefix = view.canvas.id + ":", removed = [];
    for(const k of Object.keys(preloaded)){
      if(k.startsWith(prefix) && (preloadUsed[k] || 0) < minGen){
        delete preloaded[k]; delete preloadState[k]; delete preloadUsed[k]; delete preloadDeps[k];
        removed.push(k);
      }
    }
    return removed;
  }
  function preloadEffect(view, name){
    const k = view.canvas.id + ":" + name;
    touchKey(view, k);
    if(!preloaded[k]) preloadState[k] = "loading";
    if(preloaded[k]) return preloaded[k];
    const epoch = view.assetEpoch;
    const pending = (async () => {
      const cfxPath = `effect/${name}.cfx`, cfx = await data(cfxPath);
      if(epoch !== view.assetEpoch) throw Error("stale effect");
      if(dataFailures.has(cfxPath)) throw new Error("effect data unavailable");
      const prims = cfx && cfx.primitive ? cfx.primitive : [{source:name, format:"spine"}];
      const dep = {rigs:[], tex:[]};
      await Promise.all(prims.map(async d => {
        if(d.disable === true || d.disable === "True") return;
        if(d.format === "particle"){
          const particlePath = `effect/${d.source}.particle`, pd = await data(particlePath);
          if(epoch !== view.assetEpoch) throw Error("stale particle");
          if(dataFailures.has(particlePath)) throw new Error("particle data unavailable");
          if(pd) await Promise.all((pd.emitters || []).map(async e => {
            if(e.disable) return;
            dep.tex.push(e.textureFileName);
            if(!await glTex(view, e.textureFileName)) throw new Error("particle texture unavailable");
          }));
        } else {
          const rig = "effect/" + d.source;
          dep.rigs.push(rig);
          await view.skeletonData(rig);
        }
      }));
      if(preloaded[k] === pending){ preloadDeps[k] = dep; touchKey(view, k); preloadState[k] = "ok"; }
    })().catch(() => {
      // A failed texture/rig is not a completed preload. Retry on the next use.
      if(preloaded[k] === pending){ delete preloaded[k]; delete preloadDeps[k]; preloadState[k] = "missing"; }
    });
    return preloaded[k] = pending;
  }
  // rigs a command needs besides its effects (B32 / EV-160): CAM_SPINE camera_path/<file> (board view), NODE_ANI
  // node/<file> (the standby view for target STANDBY, else the board), and for STANDBY_ACTION the command it runs on the
  // battle-ready model (<id>_battle_ready.brmd: its effects + rigs, on the standby view). They used to load only when the
  // token started: Hugo's Fixer's Approach portrait path (hugo_1043_ug_node2, 2100 ms) began ~200 ms late, so the
  // command's END node (2250 ms) released the standby before its last frames -- the missing end impact frames (U69)
  function preloadRig(view, path){
    const k = view.canvas.id + ":" + path;
    touchKey(view, k);
    if(preloaded[k]) return preloaded[k];
    preloadDeps[k] = {rigs:[path], tex:[]};
    preloadState[k] = "loading";
    const pending = view.skeletonData(path).then(() => { if(preloaded[k] === pending){ touchKey(view, k); preloadState[k] = "ok"; } }, () => {
      if(preloaded[k] === pending){ delete preloaded[k]; delete preloadDeps[k]; preloadState[k] = "missing"; }
    });
    return preloaded[k] = pending;
  }
  async function collectCommandDeps(a, src, names, ctx = {}, view = null){
    const v = view || (a && a.view) || ctx.view;
    const assets = [], webps = new Set(), masks = new Set(), cfxPaths = new Set(), brmdPaths = new Set();
    const over = ctx.overView ? ctx.overView() : null, camV = ctx.camView || v;
    const seenCmds = new Set();
    const walk = async (s, list, onStandby) => {
      for(const name of list){
        if(!name) continue;
        const wk = (onStandby ? "s:" : "m:") + name;
        if(seenCmds.has(wk)) continue;
        seenCmds.add(wk);
        const cmd = s && s.command && s.command[name]; if(!cmd) continue;
        if(cmd.close_combat === true || cmd.close_combat === "True" || cmd.close_combat === "true"){
          for(const f of ["close_combat_step_player_move", "close_combat_step_target_arrive", "close_combat_step_target_move", "close_combat_step_player_arrive"]){
            if(v) assets.push({v, f});
            cfxPaths.add(`effect/${f}.cfx`);
          }
        }
        const nodes = NODE_LISTS(cmd);
        const entryGuids = new Set(nodes.filter(x => x.etty === "ENTRY").map(x => x.guid));
        for(const n of nodes){
          if((n.etty === "EFFECT" || n.etty === "EFFECT_EVENT") && n.file_name){
            const overlayEffect = n.type === "FRONT" || n.type === "FATAL_SCREEN";
            if(v) assets.push({v:(onStandby || overlayEffect) && over ? over : v, f:n.file_name});
            cfxPaths.add(`effect/${n.file_name}.cfx`);
          }
          else if(n.etty === "SHAKE" && n.file_name && camV) assets.push({v:camV, rig:"camera/" + n.file_name});
          else if(n.etty === "CAM_SPINE" && n.file_name && camV) assets.push({v:camV, rig:"camera_path/" + n.file_name});
          else if(n.etty === "NODE_ANI" && n.file_name){
            const tv = (n.target === "STANDBY" || onStandby) && over ? over : camV;
            if(tv) assets.push({v:tv, rig:"node/" + n.file_name});
          }
          else if(n.etty === "WEBP" && n.file_name) webps.add(String(n.file_name));
          else if(n.etty === "CUTIN" && isTransparentCutin(cmd, n, entryGuids) && a && a.dir && a.dir.id){
            const cp = `model_data/${a.dir.id}_camera.srmd`;
            brmdPaths.add(cp);
            if(!ctx.shallow){
              const camData = await data(cp).catch(() => null);
              if(camData && camData.command && camData.command.cutin) await walk(camData, ["cutin"], false);
            }
          }
          else if((n.etty === "RADIAL_RGB_BLUR" || n.etty === "SPEED_BLUR") && n.mask) masks.add("mask/" + n.mask + ".sct");
          else if(n.etty === "PRESET" && n.preset_name){
            const pname = String(n.preset_name);
            if(s && s.command && s.command[pname]) await walk(s, [pname], onStandby);
          }
          else if(n.etty === "STANDBY_ACTION" && n.type && !onStandby && a && a.dir && a.dir.id){
            const bp = `model_data/${a.dir.id}_battle_ready.brmd`;
            brmdPaths.add(bp);
            if(!ctx.shallow){
              const brmd = await data(bp).catch(() => null);
              if(brmd) await walk(brmd, [String(n.type).toLowerCase()], true);
            }
          }
        }
      }
    };
    await walk(src, names, false);
    return {assets, webps, masks, cfxPaths, brmdPaths};
  }
  async function commandAssets(a, src, names, ctx, view){
    const deps = await collectCommandDeps(a, src, names, ctx, view);
    if(typeof preloadWebp === "function") for(const wn of deps.webps) preloadWebp(wn);
    if(typeof PFX !== "undefined" && PFX.preloadMask) for(const mp of deps.masks) PFX.preloadMask(mp);
    return deps.assets;
  }
  async function preload(a, names, ctx = {}){
    const view = (a && a.view) || ctx.view; if(!view || !a || !a.dir) return;
    const epoch = view.assetEpoch;
    const assets = await commandAssets(a, ctx.srmd || a.dir.srmd, names, ctx, view);
    if(epoch !== view.assetEpoch || a.removed) return;
    if(!assets.length) return {failed: [], touched: []};
    const touched = assets.map(x => [x.v, x.v.canvas.id + ":" + (x.f || x.rig)]);
    if(touched.every(([tv, tk]) => { touchKey(tv, tk); return preloadState[tk] === "ok"; })){
      return {failed: [], touched};
    }
    const files = [...new Set(assets.filter(x => x.f).map(x => x.f))];
    const t0 = performance.now();
    // U65: waiting up to 8 s here froze every action whose effects were not cached yet (350-700 ms per action even
    // locally, longer over the network). The game loads a battle's resources when the stage loads, so prefetch()
    // now warms every command of every unit at battle load and an action waits at most PRELOAD_CAP ms for stragglers
    // (an effect that is still loading starts as soon as its rig arrives)
    let capped = false;
    const loading = Promise.all(assets.map(x => x.f ? preloadEffect(x.v, x.f) : preloadRig(x.v, x.rig)));
    if(ctx.preloadCap === false) await loading;
    else await Promise.race([loading,
      new Promise(r => setTimeout(() => { capped = true; r(); }, ctx.preloadCap != null ? ctx.preloadCap : PRELOAD_CAP))]);
    const ms = Math.round(performance.now() - t0);
    const rigs = assets.filter(x => x.rig);
    if(!ctx.quiet && (ms > 50 || capped)) console.info(`FX: preloaded ${files.length} effects${rigs.length ? " + " + rigs.length + " rigs" : ""} for ${names.join(",")} in ${ms} ms${capped ? " (capped, rest loads in background: "
      + assets.filter(x => preloadState[x.v.canvas.id + ":" + (x.f || x.rig)] !== "ok").map(x => x.f || x.rig).join(",") + ")" : ""}`);
    return {failed:assets.filter(x => preloadState[x.v.canvas.id + ":" + (x.f || x.rig)] !== "ok").map(x => x.f || x.rig), touched};
  }
  const PRELOAD_CAP = 1200;
  // background prefetch of ALL of a unit's commands right after the battle loads (the game's stage resource load):
  // card / attack motions first, then ultimates / egos, then everything else; ctx.srmd = a shared srmd (public_preset)
  function prefetch(a, rx = null, srmd = null, vctx = null){
    if(!a || !a.dir) return Promise.resolve();
    const src = srmd || a.dir.srmd, rank = n => /^(attack|u\d)/.test(n) ? 0 : /^(ux|ug)_/.test(n) ? 1 : 2;
    const names = Object.keys(src.command || {}).filter(n => !rx || rx.test(n)).sort((x, y) => rank(x) - rank(y));
    const t0 = performance.now();
    const idle = () => new Promise(r => setTimeout(r, 40));
    return names.reduce((p, n) => p.then(idle).then(() => a.removed ? null : preload(a, [n], Object.assign({}, vctx || {}, {srmd:src, preloadCap:2000, quiet:true}))), Promise.resolve())
      .then(() => names.length && console.info(`FX: prefetched ${names.length} commands for ${a.uid || a.kind}${srmd ? " (shared)" : ""}${rx ? " " + rx : ""} in ${Math.round(performance.now() - t0)} ms`))
      .catch(() => {});
  }

  function run(a, name, ctx = {}){
    if(!a || !a.dir) return Promise.resolve();
    const myAbort = abortGen;
    // ctx.srmd: run a shared command (public_preset.srmd) on this unit without interrupting its own command
    const src = ctx.srmd || a.dir.srmd;
    const cmd = src.command && src.command[name];
    const gen = ctx.srmd ? a.dir.cmdGen : ++a.dir.cmdGen;
    if(!cmd){
      const anim = a.data.findAnimation(name); if(!anim) return Promise.resolve();
      // AnimationNode.checkLoopAnimation: idle / groggy / loop animations loop (a bare 'idle' used to freeze on its last frame)
      const loops = /(^|_)(idle|groggy|loop)(_|\d|$)/.test(name);
      a.state.setAnimation(0, name, loops);
      return loops ? Promise.resolve() : wait(anim.duration * 1000);
    }
    // B214 (EV-368): AnimationNode command start plays event:/character|monster/<model>/<command> when it exists
    if(!ctx.srmd && typeof SND !== "undefined") SND.command(a, name);
    const nodes = NODE_LISTS(cmd), kids = {};
    // HIT / DAMAGE (EV-147): when a command has DAMAGE nodes (chained from its HIT, weighted by `value`), the hit's damage
    // is split into those pieces at their times and the HIT itself shows nothing; without DAMAGE nodes the HIT is the hit
    const dmgN = nodes.filter(n => n.etty === "DAMAGE");
    if(dmgN.length && !cmd._parts){ const tot = dmgN.reduce((s, n) => s + Math.max(0, num(n.value, 1)), 0) || 1; let c = 0;
      dmgN.forEach((n, i) => { const w = Math.max(0, num(n.value, 1)); n._part = {i, n:dmgN.length, c0:c / tot, c1:(c + w) / tot}; c += w; });
      cmd._parts = dmgN.length; }
    const hasHitOrDmg = dmgN.length > 0 || nodes.some(n => n.etty === "HIT" && n.name === "action");
    nodes.forEach(n => { if(n.etty === "HIT") n._split = dmgN.length > 0; else if(n.etty === "HIT_EX") n._hasHitOrDmg = hasHitOrDmg; });
    // AninodeComponentUnited.playCutin (#120): CUTIN runs in TRANSPARENT mode (<id>_camera.srmd:cutin) when
    // use_cutin_cam is true OR (delay == 0 && from_guid == ENTRY.guid); otherwise CURTAIN mode.
    const entryGuids = new Set(nodes.filter(n => n.etty === "ENTRY").map(n => n.guid));
    nodes.forEach(n => { if(n.etty === "CUTIN") n._cam = isTransparentCutin(cmd, n, entryGuids); });
    // roots: the game starts a command from its ENTRY list (AnimationNode), so an ENTRY is a root even when its
    // from_guid points at a node that is not in the command (20 commands, e.g. Luke ux_attack: nothing used to play);
    // any other node whose parent is missing is never triggered, as in the game (EV-147)
    const guids = new Set(nodes.map(n => n.guid));
    nodes.forEach(n => { const p = n.etty === "ENTRY" || !n.from_guid ? "root" : n.from_guid; (kids[p] = kids[p] || []).push(n);
      if(p !== "root" && !guids.has(p) && fxDbg()) console.info("FX: orphan node never triggered", name, n.etty); });
    // live token scheduler (AninodeComponentUnited.tickUpdate / playTokenStartState / playTokenDuringState, EV-148):
    // a node whose sequence is ON_COMPLETED (0) waits until its parent has ENDED, any other waits until its parent
    // has STARTED; then its own delay runs; then it starts (exec) and ends by its type's rule (nodeEnd). The command
    // is over when every token has ended (pending_token empty) or an END node starts (procEnd).
    const log = fxDbg(), T0 = clock.t;
    if(log) console.info(`FX: command ${name} START on ${a.uid || a.kind || "?"} @${Math.round(T0)}${ctx.srmd ? " (shared)" : ""}`);
    // basic events (AnimationNode.waitForBasicEvents, EV-151): the command's HIT / HIT_EX / DAMAGE tokens named
    // "action" that can ever start (reachable from its roots). BattleStage.onUseSkill waits only for these before the
    // action is over and the next queued one starts; the rest of the command (motion tail, effects) plays on
    const reach = new Set(), stack = [];
    (kids.root || []).forEach(r => { if(r.etty === "ENTRY") stack.push(...(kids[r.guid] || [])); else stack.push(r); });
    while(stack.length){ const n = stack.pop(); if(reach.has(n)) continue; reach.add(n); stack.push(...(kids[n.guid] || [])); }
    const isBasic = n => ((n.etty === "HIT" || n.etty === "DAMAGE") && n.name === "action")
      || (n.etty === "HIT_EX" && (n.name === "action" || (ctx.hasHitEx && n.play_action && n.play_action !== "False" && n.play_action !== "false")));
    let basicLeft = [...reach].filter(isBasic).length, resBasic;
    const basic = new Promise(r => resBasic = r);
    // command complete (AnimationNode.waitForCommand closure, EV-152): the unit's command queue moves on (next command,
    // or idle) when its ANI tokens have ended, its CONTROL_ANI tokens have started and its "exclusive" tokens
    // (getExclusiveTokens: BG_ANI, CAM_*, MOVE, CHANGE_MODEL, DAMAGE, COLOR_BLEND, BG_BLEND, SHADOW, PRESET, EVENT, HIT,
    // SECOND_ILLUST, MP4, STANDBY_*, WEBP) with (DAMAGE || wait_until_end != false) && !force_end have ended. EFFECT /
    // EFFECT_EVENT tokens are waited only with flag_skip_left_effect. Effects, cut-ins, sounds and shakes play on in
    // the background (a new command cancels only ANI tokens and loop effects). Used to wait for every token, so e.g.
    // Hugo's 1.8 s dog effect held his play motion back and every chained attack froze until its effects faded (U65)
    const off = v => v === false || v === "False" || v === "false";
    const waitFx = cmd.flag_skip_left_effect === true || cmd.flag_skip_left_effect === "True";
    const isBlock = n => n.etty === "ANI" || n.etty === "CONTROL_ANI" || (EXCLUSIVE.has(n.etty) && (n.etty === "DAMAGE" || !off(n.wait_until_end))
      && !n.force_end) || (waitFx && (n.etty === "EFFECT" || n.etty === "EFFECT_EVENT"));
    let blockLeft = [...reach].filter(isBlock).length, resMotion;
    const motion = new Promise(r => resMotion = r);
    const motionDone = why => { if(resMotion){ if(log) console.info(`FX: command ${name} complete (${why}) after ${Math.round(clock.t - T0)} ms @${Math.round(clock.t)}`);
      const r = resMotion; resMotion = null; r(); } };
    const unblocked = new Set();
    const blockOff = n => { if(isBlock(n) && reach.has(n) && !unblocked.has(n)){ unblocked.add(n); if(--blockLeft <= 0) motionDone("motion over"); } };
    const basicDone = why => { if(resBasic){ if(log) console.info(`FX: command ${name} basic events done (${why}) after ${Math.round(clock.t - T0)} ms`);
      const r = resBasic; resBasic = null; r(); } };
    const cmdState = {blocked:0, pauseAt:0};
    const inCmd = fn => { const prev = curCmd; curCmd = cmdState; try{ return fn(); } finally { curCmd = prev; } };
    const p = new Promise(resolve => {
      let finished = false, open = 0;
      const aniOn = new Map();          // ANI tokens of this command that are playing (token -> its end())
      const onAbort = () => finish("aborted");
      activeAborts.add(onAbort);
      const finish = why => { if(finished) return; finished = true; activeAborts.delete(onAbort); basicDone("command over"); motionDone("command over");
        if(log) console.info(`FX: command ${name} done (${why}) after ${Math.round(clock.t - T0)} ms @${Math.round(clock.t)}`);
        if(a.dir.cmdLoops){ a.dir.cmdLoops.filter(x => x.gen === gen).forEach(x => x.fx.stop()); a.dir.cmdLoops = a.dir.cmdLoops.filter(x => x.gen !== gen); }
        resolve(); };
      const ended = n => inCmd(() => {
        if(finished || myAbort !== abortGen) return;
        open--;
        if(isBasic(n) && --basicLeft <= 0) basicDone("last action hit ended");
        if(n.etty !== "CONTROL_ANI") blockOff(n);
        if(log) console.info(`FX: ${name} ${n.etty}${n.file_name ? " " + n.file_name : n.animation_name ? " " + n.animation_name : ""} end @${Math.round(clock.t - T0)}`);
        (kids[n.guid] || []).forEach(c => { if(num(c.sequence, 0) === 0) wake(c); });
        if(open <= 0) finish("all tokens ended"); });
      const wake = n => {
        if(finished || myAbort !== abortGen) return;
        open++;
        const prio = (!ctx.isCamCutin && BLOCK_ACTION.has(n.etty)) ? 0 : 1;
        after(num(n.delay, 0), () => begin(n), {cmd:cmdState, prio});
      };
      const begin = n => inCmd(() => {
        if(finished || myAbort !== abortGen){ open--; return; }
        if(n.etty === "END"){ finish("END node"); return; }
        if(log) console.info(`FX: ${name} ${n.etty}${n.file_name ? " " + n.file_name : n.animation_name ? " " + n.animation_name : ""} start @${Math.round(clock.t - T0)}`);
        let done = false; const end = () => { if(!done){ done = true; aniOn.delete(n); ended(n); } };
        // B92 (EV-235): UnitedComponent.playTokenStartState ANI first sets every other ANI token still DURING to END
        // (closure: node_state DURING -> END), so their ON_COMPLETED children start now, then playReservedAnimation
        if(n.etty === "ANI"){ [...aniOn.values()].forEach(f => f()); aniOn.set(n, end); }
        const r = (n.etty === "ANI" && a.dir.cmdGen !== gen) ? null : exec(a, n, ctx, kids, gen);
        if(finished || myAbort !== abortGen) return;
        // AninodeComponentUnited.findBlockActionToken (#28/#29): on a unit command (not a camera cutin), a blocking
        // token (CUTIN / WEBP / MP4 / SECOND_ILLUST / STORY) pauses this command's remaining timers until it ends.
        if(!ctx.isCamCutin && BLOCK_ACTION.has(n.etty) && r && typeof r.then === "function"){
          const unblock = blockCmd(cmdState);
          r.then(unblock, unblock);
        }
        if(n.etty === "CONTROL_ANI") blockOff(n);
        (kids[n.guid] || []).forEach(c => { if(num(c.sequence, 0) !== 0) wake(c); });
        const h = nodeEnd(n, r);
        if(h && typeof h.then === "function") h.then(end, end); else if(h > 0) after(h, end, {cmd:cmdState}); else end();
      });
      // an ENTRY ends at once (its children start); any other root runs itself
      inCmd(() => {
        (kids.root || []).forEach(r => { if(r.etty === "ENTRY") (kids[r.guid] || []).forEach(wake); else wake(r); });
      });
      if(open <= 0) finish("empty");
      if(basicLeft <= 0) after(0, () => basicDone("no action hit"), {cmd:cmdState});
      if(blockLeft <= 0) after(0, () => motionDone("nothing to wait for"), {cmd:cmdState});   // waitForBasicEvents polls from the next frame
      // safety cap: a token whose end never comes (missing art, a promise that never settles) cannot hang the battle
      after(30000, () => { if(!finished){ console.warn(`FX: command ${name} capped at 30 s with ${open} open token(s)`); finish("cap"); } }, {cmd:null});
    });
    // the returned promise is the command's completion (what the unit's command queue awaits); .all = every token
    // ended (effects included); .basic = its action hits are done (what onUseSkill awaits)
    motion.basic = basic; motion.all = p;
    return motion;
  }
  const EXCLUSIVE = new Set(["BG_ANI", "CAM_SPINE", "CAM_MOVE", "CAM_ZOOM", "CAM_ROTATE", "CAM_TRACK", "MOVE", "CHANGE_MODEL", "DAMAGE",
    "COLOR_BLEND", "BG_BLEND", "SHADOW", "PRESET", "EVENT", "HIT", "SECOND_ILLUST", "MP4", "STANDBY_ACTION", "STANDBY_ON", "STANDBY_OFF", "WEBP"]);

  // when a started token ENDS (playTokenDuringState per type, EV-148). Returns ms, a promise, or 0 (at once).
  //   ANI / DAMAGE / EFFECT_EVENT / SHADOW / CONTROL_EFF / DIM: play_time > duration
  //   EFFECT: duration, or when duration <= 0 the effect's own length (playEffectByCommand <- getDuration)
  //   CUTIN / WEBP / PRESET: when their promise settles   SLOW: start + play + end durations
  //   BG_BLEND: play_time > interval    HIT / HIT_EX: motion_delay
  //   CAM_SPINE: the rig's animation length   STANDBY_ON / ACTION / OFF: their async functions
  //   MOVE / CAM_MOVE / CAM_ZOOM / CAM_ROTATE / CAM_TRACK: duration (EV-183)
  //   SHAKE, NODE_ANI, EVENT, IDLE, CONTROL_ANI, SETTING, COLOR_BLEND, STOP, ...: at once
  function nodeEnd(n, r){
    // B92 (EV-235): AnimationComponent.playReservedAnimation overwrites an ANI token's duration with the started spine
    // entry's length: duration = endtime * 1000 - 16.66667 (one frame). The srmd value is not used when the animation
    // exists (Anika's ux_all_attack_1: srmd 2833 ms, spine 800 ms -> 783 ms)
    if(n.etty === "ANI" && r && r.aniMs != null) return Math.max(0, r.aniMs);
    switch(n.etty){
      case "ANI": case "DAMAGE": case "EFFECT_EVENT": case "SHADOW": case "CONTROL_EFF": case "DIM": return Math.max(0, num(n.duration, 0));
      case "EFFECT": {
        const d = num(n.duration, 0); if(d > 0) return d;
        const list = (Array.isArray(r) ? r : [r]).filter(Boolean); if(!list.length) return 0;
        const myAbort = abortGen, myCmd = curCmd;
        return Promise.all(list.map(fx => fx.ready.then(() => fx.length, () => 0))).then(ls => {
          if(myAbort !== abortGen) return 0;
          const L = Math.max(0, ...ls); return L > 0 ? wait(L, {cmd:myCmd}) : 0; });
      }
      case "CUTIN": case "WEBP": case "PRESET": case "CAM_SPINE": case "STANDBY_ON": case "STANDBY_ACTION": case "STANDBY_OFF":
        return r && typeof r.then === "function" ? r : 0;
      case "SLOW": return num(n.start_duration, 0) + num(n.play_duration, 0) + num(n.end_duration, 0);
      case "BG_BLEND": return Math.max(0, num(n.interval, 0));
      case "HIT": return typeof r === "number" ? r : Math.max(0, num(n.motion_delay, 0));
      case "HIT_EX": return typeof r === "number" ? r : 0;
      // EV-183: camMove / camZoom / camRotate / camTrack set END only once play_time > duration, and
      // EntityMoveController.update ends a MOVE once play_time >= duration -- so ON_COMPLETED children wait for them.
      // Ending them at once collapsed chains: Nia's ego camera (-900 cut -> -1500 over 667 ms -> hold 1920 ms -> back)
      // reached "back to normal" in 150 ms and never showed her speakers / the enemies at CENTER + 1500 (U81)
      case "MOVE": case "CAM_MOVE": case "CAM_ZOOM": case "CAM_ROTATE": case "CAM_TRACK": return Math.max(0, num(n.duration, 0));
      // B86: the ShaderComponent functions set END when their last phase is over (start + duration + end)
      case "RGB_SHIFT": case "SPEED_BLUR": case "RADIAL_RGB_BLUR": case "SCREEN_GRAY_SCALE": case "SCREEN_NOISE": case "FATAL_GLITCH":
      case "BATTLE_WIN_NOISE":
        return Math.max(0, num(n.start_duration, 0)) + Math.max(0, num(n.duration, 0)) + Math.max(0, num(n.end_duration, 0));
      default: return 0;
    }
  }

  // AninodeComponentUnited.resolveRange / resolveOffsetXY (EV-152): an EFFECT's offset_xy (per axis), rotation and
  // scale may be "a~b" = a + random x (b - a), drawn when the token is made. Number("-50~50") is NaN, so effects with
  // a range were placed at NaN and never showed -- e.g. Heidemarie's Blade sword striking the enemy
  // (heidemarie_30093_eff_attack_play1_target, offset "-50~50,0"; U65 "Effulgent Blade lacks the sword hitting")
  function range(v, d){
    if(typeof v === "number") return v;
    const p = String(v == null ? "" : v).split("~");
    if(p.length === 1){ const x = Number(p[0]); return p[0] !== "" && isFinite(x) ? x : d; }
    const x = Number(p[0]), y = Number(p[1]);
    if(isFinite(x) && isFinite(y)) return x + Math.random() * (y - x);
    return isFinite(x) ? x : isFinite(y) ? y : d;
  }
  function spawn(a, n, ctx, host){
    let view = (host || a).view || ctx.view; if(!view) return null;
    const off = String(n.offset_xy || "0,0").split(",").map(v => range(v, 0));
    while(off.length < 2) off.push(0);
    const inhScale = n.inherit_scale !== false && n.inherit_scale !== "False";
    const inhRot = n.inherit_rotation === true || n.inherit_rotation === "True" || n.follow_bone_rotation === true;
    const scale = range(n.scale, 1);
    const rot = -range(n.rotation, 0);
    let anchor, baseZ, screen = false;
    const t = n.type || "SELF";
    if(t === "SELF" || t === "TARGET"){
      const h = host || a;
      anchor = boneAnchor(h, n.bone || null, n.bone_type || "ATTACH", off, scale, rot, {inheritScale: inhScale, inheritRot: inhRot});
      baseZ = (h.z || 0) + (num(n.zorder, 0) < 0 ? -0.5 : 0.5);
    } else if(t === "SCREEN" || t === "FRONT" || t === "FATAL_SCREEN"){
      // screen layers outside the camera rig (SystemNode n_screen_effect / _82_ScreenEffect n_front_effect /
      // _147_FatalScreen): design-screen centre + offset_xy, data scale, own zorder; camera zoom/move never applies
      const S = ctx.screen ? ctx.screen() : null; if(!S) return null;
      anchor = () => ({x:S.x + off[0], y:S.y + off[1], sx:scale, sy:scale, rot});
      baseZ = {SCREEN:1e8, FRONT:2e8, FATAL_SCREEN:3e8}[t] + num(n.zorder, 0);
      screen = true;
      // scene layers (EV-150 / EV-160): SCREEN (n_screen_effect) is in _10_Contents with the map and units, below every
      // UI layer; FRONT (_82_ScreenEffect) is ABOVE the battle HUD (BattleStageUI on _50_UIHUDBottom) and the standby
      // model (_81_Standby) but below the top HUD (_90) and the hand (_126_HandCard); FATAL_SCREEN is _147. So FRONT /
      // FATAL_SCREEN go on the overlay view (#overlay canvas, above the HUD panels, below hand / AP / end turn), not the
      // board -- drawn on the board, the HUD coming back at SLIDE_IN_UI covered Kyrken's Apostle's screen effect (U69 / B33)
      if((t === "FRONT" || t === "FATAL_SCREEN") && ctx.overView){ const ov = ctx.overView(); if(ov) view = ov; }
    } else {
      // map canvas (game_map.ground, origin = map centre): CENTER at the origin, OUR/FOR_CENTER at the map's side
      // centre nodes; + offset_xy; scale x the owner's slot scale unless ignore_map_camera_scale_flag
      const c = ctx.point ? ctx.point(t, a, n) : null; if(!c) return null;
      const ign = n.ignore_map_camera_scale_flag === true || n.ignore_map_camera_scale_flag === "True";
      const k = ign ? 1 : (a.slotScale || 1);
      anchor = () => ({x:c.x + off[0], y:c.y + off[1], sx:scale * k, sy:scale * k, rot});
      baseZ = (t === "CENTER" ? (a.z || 0) : ((a.kind || (a.dir && a.dir.kind)) === "monster" ? -1200 : 1200)) + num(n.zorder, 0) + 0.5;
    }
    if(!screen && num(n.global_z, 0) > 0) baseZ = 1e7 + num(n.global_z, 0);   // map global_z layer: above every unit
    const isInner = n.inner_effect_flag === true || n.inner_effect_flag === "True" || !!n._inner;
    const innerTgt = isInner && (t === "SELF" || t === "TARGET") ? (host || a) : null;
    const fx = new Effect(n.file_name, anchor, {view, z:baseZ, loop:!!n.loop, presetLoop:!!ctx.presetLoop, owner:host || a, screen, noSfx:!!n._noSfx,
      inner:isInner, innerTarget:innerTgt, alphaThreshold:num(n.alpha_threshold, 20) / 255,
      // a unit's fade (dimEntity) carries its LOOP effects (changeOpacityLoopEffects: auras, idle particles); one-shot
      // skill effects stay visible -- Heidemarie's ego hides her at 867 ms while her _01 effect plays on (U64: in game the
      // first part is visible; the native CompositiveEffect2D's cascade opacity is not readable, UNK-094)
      bound:(t === "SELF" || t === "TARGET") && (n.loop || ctx.presetLoop) ? (host || a) : null});
    return fx;
  }

  // ---------------- MOVE (EntityMoveController.runMoveEvent / moveEntity, EV-145) ----------------
  // our_target_type / for_target_type pick who moves (not only the owner: FORMATION moves a whole side). Destination:
  //   SELF / NONE  the unit's own slot (axis 0,0) + offset_xy      TARGET  the target's bone (x of its 'target' bone)
  //   (offset in world axes, NOT mirrored for monsters -- EV-183 corrects EV-145)
  //   CENTER  coord_center (screen centre)      OUR_CENTER / FOR_CENTER  centre of that side's slots
  // offset_xy is in world axes x slot scale; from_bone makes that bone land on the
  // spot; position / scale run from where the unit is now along the bezier `curve` over `duration` (0 = a cut).
  let moves = [];
  function moveTick(){
    if(!moves.length && !shadowFades.length) return;
    for(const m of moves){
      const u = m.ms > 0 ? Math.min(1, (clock.t - m.t0) / m.ms) : 1, e = m.ease(u), sk = m.a.skel;
      if(m.a.removed){ m.done = true; continue; }
      sk.x = m.x0 + (m.x1 - m.x0) * e; sk.y = m.y0 + (m.y1 - m.y0) * e;
      const s = m.s0 + (m.s1 - m.s0) * e, h = m.a.home;
      sk.scaleX = h.sx * s; sk.scaleY = h.sy * s;
      if(u >= 1) m.done = true;
    }
    moves = moves.filter(m => !m.done);
    for(const f of shadowFades){ const u = f.ms > 0 ? Math.min(1, (clock.t - f.t0) / f.ms) : 1; f.a.shadowK = f.k0 + (f.k1 - f.k0) * u; if(u >= 1) f.done = true; }
    shadowFades = shadowFades.filter(f => !f.done);
  }
  function moveTo(a, x1, y1, s1, ms, ease){
    const sk = a.skel, h = a.home;
    moves = moves.filter(m => m.a !== a);
    moves.push({a, x0:sk.x, y0:sk.y, s0:Math.abs(sk.scaleY / (h.sy || 1)), x1, y1, s1, t0:clock.t, ms:Math.max(0, ms), ease});
    if(ms <= 0) moveTick();
  }
  function moveNode(a, n, ctx){
    const list = ctx.pick ? ctx.pick(a, n.our_target_type, n.for_target_type, ctx.targets || []).filter(u => u && u.home && !u.dead) : [];
    if(!list.length) return;
    const off = String(n.offset_xy || "0,0").split(",").map(Number), ease = bezier(n.curve);
    const s1 = n.scale == null || n.scale === "" ? 1 : num(n.scale, 1), ms = num(n.duration, 0);
    const formation = n.our_target_type === "FORMATION" || n.for_target_type === "FORMATION";
    const fc = formation ? {x:list.reduce((s, u) => s + u.home.x, 0) / list.length, y:list.reduce((s, u) => s + u.home.y, 0) / list.length} : null;
    const T = (ctx.targets || []).find(t => t && t.skel && !list.includes(t)) || (ctx.targets || [])[0];
    for(const u of list){
      // offset_xy is in WORLD axes, never mirrored by facing (EV-183: moveEntity adds offset / (parent x aninode
      // scale); facing lives on animation_component.n_flip, which the move never reads). Data agrees: members moving to
      // a TARGET use x < 0 (14/20, none > 0), monsters x > 0 (123/175) -- and Nia's ego sends the enemy FORMATION to
      // CENTER + (1500, 200), where her speakers (CENTER effects at +1500) and the camera are. Mirroring flung them left.
      const h = u.home, k = Math.abs(h.sy), face = 1;
      let bx = h.x, by = h.y;
      const dt = n.dest_type || "NONE";
      if(dt === "TARGET" && T && T !== u){
        const b = n.bone && T.skel.findBone(n.bone), tb = T.skel.findBone("target");
        bx = b ? b.worldX : tb ? tb.worldX : T.skel.x; by = b ? b.worldY : (T.home ? T.home.y : T.skel.y);
      } else if(dt === "CENTER" || dt === "OUR_CENTER" || dt === "FOR_CENTER"){
        const c = ctx.ground ? ctx.ground(dt, a) : null; if(c){ bx = c.x; by = c.y; }
      } else if(dt === "EFFECT"){
        const eid = n.effect_id || n.dest_effect_id;
        const fx = eid && a.dir && a.dir.effects && a.dir.effects[eid];
        const ap = fx && fx.anchor ? fx.anchor() : null;
        if(ap){ bx = ap.x; by = ap.y; }
      }
      if(fc){ bx = (dt === "NONE" || dt === "SELF" ? fc.x : bx) + (h.x - fc.x) * s1; by = (dt === "NONE" || dt === "SELF" ? fc.y : by) + (h.y - fc.y) * s1; }
      // map-point destinations (CENTER / OUR_CENTER / FOR_CENTER) take the offset in map units like CENTER effects do
      // (spawn: c + offset_xy); scaling it by each unit's own slot scale tore a FORMATION apart (Nia's ego: the back-row
      // enemy stopped ~375 px short of the speakers). Unit-relative destinations keep the slot scale (EV-183).
      const ko = dt === "CENTER" || dt === "OUR_CENTER" || dt === "FOR_CENTER" ? 1 : k;
      let x1 = bx + off[0] * ko * face, y1 = by + off[1] * ko;
      if(n.from_bone){ const fb = u.skel.findBone(n.from_bone); if(fb){ x1 -= fb.worldX - u.skel.x; y1 -= fb.worldY - u.skel.y; } }
      moveTo(u, x1, y1, s1, ms, ease);
    }
  }
  // ---------------- NODE_ANI (NodeAniComponent.pathWork, EV-150) ----------------
  // node/<file>.scsp is a path rig (camera.atlas, never drawn) that plays "animation" once. It is placed at the pivot
  // (setNodeAniPivotForActor: SELF / TARGET = that unit's slot + bone, otherwise the map origin; + offset) and each
  // target rides its "node" bone with inherited scale / rotation (FORMATION keeps the units' spread around their
  // centre). STANDBY moves the battle-ready model relative to its standby spot. When play time passes the rig's end
  // time the units go back to their slots (onEndNodeAnimation). The token itself ends at once.
  let paths = [];
  async function nodeAni(a, n, ctx){
    const myAbort = abortGen;
    const tgt = n.target || "TARGET", T = ctx.targets || [];
    let list;
    if(tgt === "STANDBY"){ const sb = a.isReady ? a : ctx.standbyOf ? await Promise.resolve(ctx.standbyOf(a)) : null; list = [sb || null]; }
    else if(tgt === "SELF") list = [a];
    else if(tgt === "TARGET") list = T.slice();
    else if(tgt === "ENEMY_ALL" && ctx.enemies) list = ctx.enemies(a);
    else { unsupported(n, "NODE_ANI target " + tgt); return; }
    if(myAbort !== abortGen) return;
    list = list.filter(u => u && u.skel && !u.dead && !u.removed);
    if(!list.length || !n.file_name) return;
    const view = list[0].isReady ? list[0].view : (ctx.camView || a.view);
    view.actor("node/" + n.file_name, {anim:"animation", loop:false, z:-1e12}).then(r => {
      r.visible = false; view.remove(r);
      if(myAbort !== abortGen) return;
      const e = r.state.getCurrent(0), off = String(n.offset_xy || "0,0").split(",").map(Number);
      const standby = !!list[0].isReady, pv = n.pivot || "NONE";
      let o = {x:0, y:0};
      if(!standby){
        const at = u => { const b = n.bone && u.skel.findBone(n.bone), h = u.home || {x:u.skel.x, y:u.skel.y};
          return b ? {x:h.x + b.worldX - u.skel.x, y:h.y + b.worldY - u.skel.y} : {x:h.x, y:h.y}; };
        if(pv === "SELF") o = at(a);
        else if(pv === "TARGET" && T.find(u => u && u.skel)) o = at(T.find(u => u && u.skel));
        else { const c = ctx.point ? ctx.point("CENTER", a) : null; if(c) o = {x:c.x, y:c.y}; }
        if(pv !== "NONE" && pv !== "SELF" && pv !== "TARGET" && pv !== "CENTER") unsupported(n, "NODE_ANI pivot " + pv);
      }
      o.x += off[0] || 0; o.y += off[1] || 0;
      const formation = !!(n.formation || n.array_formation) && list.length > 1;
      const c = formation ? {x:list.reduce((s, u) => s + u.home.x, 0) / list.length, y:list.reduce((s, u) => s + u.home.y, 0) / list.length} : null;
      moves = moves.filter(m => !list.includes(m.a));
      paths = paths.filter(p => { const keep = !p.list.some(u => list.includes(u)); if(!keep) p.list = p.list.filter(u => !list.includes(u)); return keep || p.list.length; });
      const p = {r, list, o, c, standby, scale:n.scale == null || n.scale === "" ? 1 : num(n.scale, 1), left:e ? e.animation.duration * 1000 : 0,
                 rot0:new Map(list.map(u => [u, u.skel.getRootBone().rotation])), restore:n.restoration !== false};
      paths.push(p);
      fxlog("NODE_ANI", n.file_name, tgt, pv, "ms", Math.round(p.left), "->", list.map(u => u.uid || (u.isReady ? "standby:" + u.owner : u.kind)).join(","));
      pathTick(0);
    }, () => unsupported(n, "NODE_ANI rig missing " + n.file_name));
  }
  function pathTick(dt){
    if(!paths.length) return;
    for(const p of paths){
      const r = p.r; r.state.update(dt); r.state.apply(r.skel); r.skel.updateWorldTransform();
      p.left -= dt * 1000;
      const b = r.skel.findBone("node"); if(!b){ p.left = -1; }
      const end = p.left < 0;
      for(const u of p.list){
        if(u.removed) continue;
        const sk = u.skel, root = sk.getRootBone();
        if(end){
          if(p.standby) u.pathOff = null;
          else if(p.restore && u.home){ sk.x = u.home.x; sk.y = u.home.y; sk.scaleX = u.home.sx; sk.scaleY = u.home.sy; root.rotation = p.rot0.get(u) || 0; }
          continue;
        }
        const s = b.getWorldScaleX() * p.scale, rot = b.getWorldRotationX();
        if(p.standby){ u.pathOff = {x:b.worldX + p.o.x, y:b.worldY + p.o.y, s, r:rot}; continue; }
        const h = u.home || {x:sk.x, y:sk.y, sx:sk.scaleX, sy:sk.scaleY};
        const dx = p.c ? (h.x - p.c.x) * s : 0, dy = p.c ? (h.y - p.c.y) * s : 0;
        sk.x = p.o.x + b.worldX + dx; sk.y = p.o.y + b.worldY + dy;
        sk.scaleX = h.sx * s; sk.scaleY = h.sy * s; root.rotation = (p.rot0.get(u) || 0) + rot;
      }
    }
    paths = paths.filter(p => p.left >= 0);
  }
  // after an action every displaced unit walks back to its slot (resetSupporterPresetResidue / restoration)
  function restoreUnits(ms){
    const seen = new Set(moves.map(m => m.a));
    for(const v of new Set(effects.map(e => e.view).concat(typeof STAGE !== "undefined" && STAGE.view ? [STAGE.view] : []))){
      if(!v) continue;
      for(const a of v.actors){
        if(!a.home || a.removed) continue;
        if(a.cc && !a.cc.back && clearCloseCombat(a)) fxlog("CLOSE_COMBAT", a.uid || "?", "still at its target after the actions: brought back (safety)");
        else if(a.cc) continue;               // its return is playing
        const sk = a.skel, off = Math.abs(sk.x - a.home.x) + Math.abs(sk.y - a.home.y) + Math.abs(sk.scaleY - a.home.sy) * 100;
        if(off > 0.5 || seen.has(a)) moveTo(a, a.home.x, a.home.y, 1, ms || 0, t => t);
        if((a.shadowK ?? 1) < 1) shadowFades.push({a, k0:a.shadowK, k1:1, t0:clock.t, ms:ms || 0});
      }
    }
  }
  // ---------------- close combat (EntityObject.procCloseCombat / procEndCloseCombat, EV-161 / B34) ----------------
  // A play / loop command with `close_combat: true` takes the striker to its target before it plays
  // (BattleStage.onUseSkill: play_ready -> `await readyCloseCombat(striker, play)` -> animationCommand(play)); a play
  // command without it sends a striker that is still at the enemy home first. It is a blink, not a walk:
  // fadeOutBySystem()/fadeInBySystem() without a duration are setOpacity(0 / 255), and four ground effects sell the step
  // (playIndependantEffect at the slot position, slot z - 1, slot scale, never mirrored):
  //   go      close_combat_step_player_move   at home, before the jump     arrive  close_combat_step_target_arrive
  //   leave   close_combat_step_target_move   leaving the enemy            home    close_combat_step_player_arrive
  // 1 target: attachToTarget -- the striker stands at the target + close_combat_offset ("x,y" in slot units, default
  // -156,-35) -- an enemy striker stands on the target itself (offset 0) with z = target z + 10000; a target on the
  // striker's own side (game: target x < -250) is not approached. 2+ targets: AREA_ATTACK at the targets' centre + offset.
  // Frames: waitForNextScaledFrame / waitForNextFrame = 1 frame of the (speed-scaled) FX clock.
  const CC_FX = {go:"close_combat_step_player_move", arrive:"close_combat_step_target_arrive",
                 leave:"close_combat_step_target_move", home:"close_combat_step_player_arrive"};
  const frames = n => wait(n * 1000 / 60);
  const isMonsterUnit = u => (u.kind || (u.dir && u.dir.kind)) === "monster";
  const ccLog = (...x) => { if(typeof fxlog === "function") fxlog("CLOSE_COMBAT", ...x); };
  function closeCombatCmd(a, name){
    const c = a && a.dir && a.dir.srmd && a.dir.srmd.command && a.dir.srmd.command[name];
    return c && (c.close_combat === true || c.close_combat === "True" || c.close_combat === "true") ? c : null;
  }
  function ccStep(a, which, at){
    const k = Math.abs(a.home ? a.home.sy : a.skel.scaleY), p = {x:at.x, y:at.y, sx:k, sy:k, rot:0};
    try{ new Effect(CC_FX[which], () => p, {view:a.view, z:(a.z || 0) - 0.01}); }catch(e){ console.error(e); }
  }
  const uidOf = u => u ? (u.uid || u.kind || "?") : "-";
  // readyCloseCombat: before a play / loop command
  async function readyCloseCombat(a, name, targets){
    if(!a || !a.skel || !a.home) return;
    const myAbort = abortGen;
    if(a.cc && a.cc.back){ await a.cc.back; if(myAbort !== abortGen || a.removed) return; }   // still coming back from the last one
    const cmd = closeCombatCmd(a, name);
    if(!cmd){ if(a.cc) await endCloseCombat(a, "play command " + name + " is not close combat"); return; }
    const T = (targets || []).filter(t => t && t.skel && t.home && !t.dead && !t.removed && t !== a);
    if(!T.length){ ccLog(uidOf(a), name, "no live target: stays"); if(a.cc) await endCloseCombat(a, "no target"); return; }
    const area = T.length > 1, mon = isMonsterUnit(a);
    if(!area && isMonsterUnit(T[0]) === mon){ ccLog(uidOf(a), name, "target", uidOf(T[0]), "is on the striker's side (x < -250): no move");
      if(a.cc) await endCloseCombat(a, "own-side target"); return; }
    const same = a.cc && a.cc.style === (area ? "AREA" : "CLOSE") && a.cc.targets.length === T.length && T.every(t => a.cc.targets.includes(t));
    if(same){ ccLog(uidOf(a), name, "already at", T.map(uidOf).join(","), ": stays"); return; }
    let off = String(cmd.close_combat_offset || "-156,-35").split(",").map(Number);
    if(off.length < 2 || off.some(isNaN)) off = [-156, -35];
    if(mon) off = [0, 0];                     // ENEMY: setPosition(0, 0) on the target
    const startOnly = cmd.close_combat_opt === "START_ONLY";
    const h = a.home, face = h.sx < 0 ? -1 : 1, hop = !!a.cc;
    const from = {x:a.skel.x, y:a.skel.y}, slotAt = hop && a.cc.style === "CLOSE" ? a.cc.slotAt : {x:h.x, y:h.y};
    if(!hop) a.cc = {z0:a.z};
    a.cc.style = area ? "AREA" : "CLOSE"; a.cc.targets = T;
    let x, y, slot, z = a.cc.z0;
    if(area){
      // (getCenterPositionOfTargets - own slot) / (parent x aninode scale) + offset: the offset is in the striker's slot units
      const cx = T.reduce((s, t) => s + t.skel.x, 0) / T.length, cy = T.reduce((s, t) => s + t.skel.y, 0) / T.length, k = Math.abs(h.sy);
      x = cx + off[0] * k * face; y = cy + off[1] * k; slot = {x:h.x, y:h.y};
    } else {
      // attachToTarget: the striker's slot follows the target's slot; offset + the target's own displacement, target slot units
      const t = T[0], k = Math.abs(t.home.sy);
      x = t.skel.x + off[0] * k * face; y = t.skel.y + off[1] * k; slot = {x:t.home.x, y:t.home.y};
      z = mon ? (t.z || 0) + 10000 : (t.z || 0) + 0.5;   // player striker drawn in front of its target (UNK-103)
    }
    ccLog(uidOf(a), name, hop ? "hops" : "moves", area ? "AREA_ATTACK" : "CLOSE_COMBAT", "->", T.map(uidOf).join(","),
          "offset", off.join(","), "from", Math.round(from.x) + "," + Math.round(from.y), "to", Math.round(x) + "," + Math.round(y), startOnly ? "START_ONLY" : "");
    ccStep(a, hop ? "leave" : "go", slotAt);      // playStartMoveEffect at home (a hop leaves from the target: start-return)
    await frames(1);                          // waitForNextScaledFrame
    if(myAbort !== abortGen || a.removed || !a.cc) return;
    a.ccHidden = true;                        // fadeOutBySystem() = setOpacity(0); the shadow goes with it
    await frames(1);                          // waitForNextFrame
    if(myAbort !== abortGen || a.removed || !a.cc) return;
    moveTo(a, x, y, 1, 0, t => t); a.z = z; a.cc.slotAt = slot;
    await frames(startOnly ? 1 : 3);
    if(myAbort !== abortGen || a.removed || !a.cc) return;
    // closure: START_ONLY waitForNextFrame(10) -> fade in; otherwise 1 frame -> playEndMoveEffect -> fade in + shadow on.
    // procCloseCombat returns here, so the play command starts while the striker is still invisible for that frame
    const show = startOnly ? frames(10).then(() => { if(myAbort === abortGen && a.cc) a.ccHidden = false; })
      : frames(1).then(() => { if(myAbort !== abortGen || !a.cc) return; ccStep(a, "arrive", a.cc.slotAt); a.ccHidden = false; });
    a.cc.shown = show;
  }
  // procEndCloseCombat: back to the slot (BattleStage.onFinishUseSkill starts it, does not wait, sleeps 65 ms and plays
  // the end command). Times from the code: 4 frames hidden, then it shows at slot + (76.5, 5.5) and runMoveAction slides
  // it to the slot in 0.1 s on [0, 0, 0.2, 0.7], then timeSleep(100) and the state is NONE
  function endCloseCombat(a, why){
    if(!a || !a.cc) return Promise.resolve();
    if(a.cc.back) return a.cc.back;
    const myAbort = abortGen;
    const cc = a.cc, h = a.home, face = h.sx < 0 ? -1 : 1, k = Math.abs(h.sy);
    ccLog(uidOf(a), "returns to its slot (" + why + ")", "from", Math.round(a.skel.x) + "," + Math.round(a.skel.y));
    cc.back = (async () => {
      ccStep(a, "leave", cc.slotAt || {x:a.skel.x, y:a.skel.y});    // playStartReturnEffect (z = slot z)
      moves = moves.filter(m => m.a !== a);   // stopAllActions
      a.ccHidden = true;                      // fadeOutBySystem; RANGE_COMBAT
      await frames(1); if(myAbort !== abortGen || a.cc !== cc || a.removed) return;
      await frames(1); if(myAbort !== abortGen || a.cc !== cc || a.removed) return;
      await frames(1); if(myAbort !== abortGen || a.cc !== cc || a.removed) return;   // shadowOffBySystem between
      await frames(1); if(myAbort !== abortGen || a.cc !== cc || a.removed) return;   // detachFromTarget, then
      moveTo(a, h.x + 76.5 * k * face, h.y + 5.5 * k, 1, 0, t => t); a.z = cc.z0;
      frames(1).then(() => { if(myAbort === abortGen && a.cc === cc) a.ccHidden = false; });   // .then(fadeIn + shadowOn)
      if(!isMonsterUnit(a)) ccStep(a, "home", {x:h.x, y:h.y});        // playEndReturnEffect (players)
      moveTo(a, h.x, h.y, 1, 100, bezier("0,0,0.2,0.7"));
      await wait(100);
      if(myAbort !== abortGen) return;
      if(a.cc === cc){ a.cc = null; a.ccHidden = false; }               // finishCloseCombatState: NONE
      ccLog(uidOf(a), "back on its slot");
    })();
    return cc.back;
  }
  // safety for an action cut short: never leave a unit invisible or parked at an enemy
  function clearCloseCombat(a){ if(!a || !a.cc) return false; const z0 = a.cc.z0; a.cc = null; a.ccHidden = false; a.z = z0; return true; }

  // SHADOW (opacity 0..255 over duration) / SETTING type SHADOW: unit shadows fade out and back (ANINODE_SETTING_TYPE
  // NONE -1, SHADOW 0, MIRROR 1, HUD 2 — framework/animation_node_structs.js)
  let shadowFades = [];
  function shadowNode(a, n, ctx, k1){
    const list = ctx.pick ? ctx.pick(a, n.our_target_type || "ALL", n.for_target_type || "ALL", ctx.targets || []) : [];
    list.forEach(u => { if(u) shadowFades.push({a:u, k0:u.shadowK ?? 1, k1, t0:clock.t, ms:num(n.duration, 0)}); });
  }
  // ---------------- B86 (EV-228): screen filters (ShaderComponent, aninode_component_shader.js) ----------------
  // Each kind keeps ONE pass (post_process_pool[name], PostProcessEffects.apply* in node_effects.js). A node ramps the
  // pass's main value from where it stands (0 for a new pass) to `force` over start_duration (start_curve), holds it
  // for `duration`, then goes to end_value x force over end_duration (end_curve); end_value <= 0 removes the pass,
  // otherwise it stays at that value for the next node of the same kind. Per kind (uniform = value):
  //   RGB_SHIFT u_force; degrees 0 / 120 / 240, centre (.5, .5), centre power 0
  //   SPEED_BLUR u_force = v x 10, u_sample = sampling, u_direction = (cos, sin)(direction)
  //   RADIAL_RGB_BLUR u_force = v x 0.01, u_force2 = force2 / 10, u_sample = sampling, u_position(2) = the target's
  //     "target" bone (+ offset_xy) on screen, mask/<mask>.sct (mask_size_w x _h) limits it to a glow around that spot
  //   SCREEN_GRAY_SCALE u_amount 0 -> 1 -> end_value     SCREEN_NOISE (sprite_fatal_noise_0) u_ratio, u_borderSize = sampling
  //   FATAL_GLITCH u_ratio     BATTLE_WIN_NOISE (sprite_win_noise) u_force, u_sample = sampling, u_force2, u_time = ms
  const PP_KIND = {
    RGB_SHIFT:{pool:"RGB_SHIFT", prog:"sprite_rgb_shift"}, SPEED_BLUR:{pool:"SPEED_BLUR", prog:"sprite_speed_blur"},
    RADIAL_RGB_BLUR:{pool:"RADIAL_RGB_BLUR", prog:"sprite_radial_rgb_blur"},
    SCREEN_GRAY_SCALE:{pool:"SCREEN_GRAY_SCALE", prog:"sprite_screen_gray_scale"},
    SCREEN_NOISE:{pool:"SCREEN_NOISE", prog:"sprite_fatal_noise_0"}, FATAL_GLITCH:{pool:"FATAL_GLITCH", prog:"sprite_fatal_effect_glitch"},
    BATTLE_WIN_NOISE:{pool:"WIN_NOISE", prog:"sprite_win_noise"},
  };
  let ppRuns = [];
  function ppEnvelope(n, peak, from){
    const sd = Math.max(0, num(n.start_duration, 0)), d = Math.max(0, num(n.duration, 0)), ed = Math.max(0, num(n.end_duration, 0));
    const es = bezier(n.start_curve), ee = bezier(n.end_curve), endV = num(n.end_value, 0) * peak;
    return t => t < sd ? from + (peak - from) * es(t / sd) : t < sd + d ? peak
      : t < sd + d + ed ? peak + (endV - peak) * ee((t - sd - d) / ed) : endV;
  }
  function ppView(r){ return (r.ctx.designView && r.ctx.designView()) || {w:1280, h:720}; }
  // getTargetPosition: SELF / TARGET -> the unit's slot + its "target" bone, + pos (offset_xy), / the screen size
  function ppTarget(r){
    const n = r.n, u = n.target_type === "SELF" ? r.a : (r.T || []).find(x => x && x.skel);
    if(!u || !u.skel || !r.ctx.screenUV) return [0.5, 0.5];
    const b = u.skel.findBone("target"), uv = r.ctx.screenUV(b ? b.worldX : u.skel.x, b ? b.worldY : u.skel.y), D = ppView(r);
    const off = String(n.offset_xy || "").split(",").map(Number);
    if(off.length >= 2 && !off.some(isNaN)){ uv[0] += off[0] / D.w; uv[1] += off[1] / D.h; }
    return uv;
  }
  function screenFilter(a, n, ctx){
    const K = PP_KIND[n.etty]; if(!K || typeof PFX === "undefined") return;
    const prev = PFX.get(K.pool) || {}, gray = n.etty === "SCREEN_GRAY_SCALE";
    const r = {a, n, ctx, T:ctx.targets || [], K, t0:clock.t,
      total:Math.max(0, num(n.start_duration, 0)) + Math.max(0, num(n.duration, 0)) + Math.max(0, num(n.end_duration, 0)),
      main:ppEnvelope(n, gray ? 1 : num(n.force, 1), prev.v ?? 0),
      f2:ppEnvelope(n, num(n.force2, 0), prev.v2 ?? 0), samp:ppEnvelope(n, num(n.sampling, 0), prev.vs ?? 0)};
    const mk = n.etty === "RADIAL_RGB_BLUR" || n.etty === "SPEED_BLUR" ? (n.mask ? "mask/" + n.mask + ".sct" : null) : undefined;
    r.p = PFX.set(K.pool, K.prog, null, (n.etty === "RADIAL_RGB_BLUR" || n.etty === "SPEED_BLUR") ? mk : undefined);
    r.p.run = r; ppRuns.push(r); ppApply(r, 0, 0);
    fxlog(n.etty, "force", n.force, "ms", r.total, n.mask ? "mask " + n.mask : "");
  }
  function ppApply(r, t, dt){
    const n = r.n, p = r.p, u = p.u, v = r.main(t), D = ppView(r);
    p.v = v; p.v2 = r.f2(t); p.vs = r.samp(t);
    switch(n.etty){
      case "RGB_SHIFT": Object.assign(u, {u_resolution:[D.w, D.h], u_force:v, u_red_degree:0, u_green_degree:120, u_blue_degree:240,
        u_center:[0.5, 0.5], u_center_power:0, u_time:(u.u_time || 0) + dt}); break;
      case "SPEED_BLUR": { const rad = num(n.direction, 0) * Math.PI / 180;
        Object.assign(u, {u_force:v * 10, u_sample:num(n.sampling, 1), u_direction:[Math.cos(rad), Math.sin(rad)], u_resolution:[D.w, D.h],
          u_position2:ppTarget(r)}); break; }
      case "RADIAL_RGB_BLUR": { const at = ppTarget(r);
        Object.assign(u, {u_force:v * 0.01, u_force2:p.v2 / 10, u_sample:num(n.sampling, 6), u_texSize:[D.w, D.h], u_position:at, u_position2:at,
          u_texSize2:[num(n.mask_size_w, 1), num(n.mask_size_h, 1)]}); break; }
      case "SCREEN_GRAY_SCALE": u.u_amount = v; break;
      case "SCREEN_NOISE": Object.assign(u, {u_ratio:v, u_borderSize:p.vs, u_textureSize:[D.w, D.h], u_time:((u.u_time || 0) + dt) % 1000}); break;
      case "FATAL_GLITCH": Object.assign(u, {u_ratio:v, u_textureSize:[D.w, D.h], u_time:(u.u_time || 0) + dt}); break;
      case "BATTLE_WIN_NOISE": Object.assign(u, {u_force:v, u_sample:p.vs, u_force2:p.v2, u_time:t, u_resolution:[D.w, D.h],
        u_size_range:[15, 30], u_count_range:[2, 2]}); break;
    }
  }
  function ppTick(dt){
    if(!ppRuns.length) return;
    for(const r of ppRuns.slice()){
      const live = typeof PFX !== "undefined" && PFX.get(r.K.pool);
      if(!live || live.run !== r){ ppRuns = ppRuns.filter(x => x !== r); continue; }   // a newer node runs this pass now
      const t = clock.t - r.t0;
      ppApply(r, Math.min(t, r.total), dt);
      if(t >= r.total){ ppRuns = ppRuns.filter(x => x !== r); if(num(r.n.end_value, 0) <= 0) PFX.remove(r.K.pool); }
    }
  }
  function ppClear(){ ppRuns = []; if(typeof PFX !== "undefined") PFX.clear(); }
  // B239 (U162): Undo / New battle drop everything still queued or playing. Incrementing abortGen invalidates
  // every in-flight async continuation (cut-ins, WebPs, preloads, camera rigs, close-combat steps, command graphs),
  // and activeAborts settles all waiting run()/wait()/camSpine() promises cleanly so nothing hangs or leaks.
  function abortAll(){
    abortGen++;
    timers = [];
    const aborts = [...activeAborts];
    activeAborts.clear();
    for(const fn of aborts){ try{ fn(); }catch(e){ console.error(e); } }
    for(const e of effects.slice()) e.kill();
    moves = []; paths = []; shadowFades = [];
    cam.shakes = []; clock.slow = null; clock.frozen = 0;
    camReset(); ppClear();
  }

  const unsupportedSeen = new Set();
  function unsupported(n, what){
    const key = what || n.etty;
    if(!unsupportedSeen.has(key)){ unsupportedSeen.add(key); console.info("FX: not rendered yet (B17):", key); }
  }

  const fxGroups = new WeakMap();
  function regEffect(store, id, uniqKey, fx){
    if(!store || !fx) return;
    if(id || uniqKey) store[uniqKey || id] = fx;
    if(id && uniqKey && id !== uniqKey) store[id] = fx;
    if(!id) return;
    let g = fxGroups.get(store);
    if(!g) fxGroups.set(store, g = new Map());
    let list = g.get(id);
    if(!list) g.set(id, list = []);
    list.push({fx, uniqKey});
  }
  function stopEffectById(a, id, fadeMs = 0){
    const store = a && a.dir && a.dir.effects;
    if(!store || !id) return;
    const g = fxGroups.get(store), list = g && g.get(id), seen = new Set();
    const drop = fx => {
      if(!fx || seen.has(fx)) return;
      seen.add(fx);
      if(fadeMs > 0 && fx.fadeStop) fx.fadeStop(fadeMs);
      else if(fx.stop) fx.stop();
    };
    if(list){
      for(const item of list){
        drop(item.fx);
        if(item.uniqKey && store[item.uniqKey] === item.fx) delete store[item.uniqKey];
      }
      g.delete(id);
    }
    if(store[id]){ drop(store[id]); delete store[id]; }
  }
  function exec(a, n, ctx, kids, gen){
    const T = ctx.targets || [];
    switch(n.etty){
      case "ANI": {
        const anim = a.data.findAnimation(n.animation_name);
        if(!anim) break;
        // B92 (EV-235, replaces D033): playReservedAnimation -> AnimationComponent.setAnimation REPLACES track 0 (a loop
        // over a running one-shot too); only a loop request for the loop already playing keeps its entry. The token
        // then lasts the entry's real length minus one frame (nodeEnd)
        const cur = a.state.getCurrent(0);
        const e = (n.loop && cur && cur.loop && cur.animation && cur.animation.name === n.animation_name) ? cur
          : a.state.setAnimation(0, n.animation_name, !!n.loop);
        const ms = (e && e.animationEnd > 0 ? e.animationEnd : anim.duration) * 1000 - 16.66667;
        if(typeof fxlog === "function" && Math.abs(ms - num(n.duration, 0)) > 50)
          fxlog(`ANI ${n.animation_name}: lasts ${Math.round(ms)} ms (spine length; srmd says ${Math.round(num(n.duration, 0))})`);
        return {aniMs:ms};
      }
      case "EFFECT": case "EFFECT_EVENT": {
        if(!n.file_name) break;
        const id = n.id && n.id !== "." ? n.id : null;
        const isUniq = n.unique === true || n.unique === "True";
        const isSynchro = n.synchro === true || n.synchro === "True";
        const isInner = n.inner_effect_flag === true || n.inner_effect_flag === "True" || !!n._inner;
        const uniqKey = (id ? id + ":" : "__file:") + n.file_name + ":" + (n.type || "SELF") + (n.bone ? ":" + n.bone : "") + (isInner ? ":in" : "");
        // lifetime: a positive duration ends the effect after that many ms; a looping effect without an id can
        // never be deleted by CONTROL_EFF, so it ends with its command (UNK-038)
        const life = fx => { if(!fx) return; const d = num(n.duration, 0);
          if(d > 0) after(d, () => fx.stop());
          if(n.loop && !id && !ctx.presetLoop) (a.dir.cmdLoops = a.dir.cmdLoops || []).push({fx, gen}); };
        const spawnOn = (host, store) => {
          const prev = isUniq && store ? store[uniqKey] : null;
          if(prev && prev.alive && !prev.stopping){
            if(isSynchro) prev.stop();
            else return null;
          }
          const fx = spawn(a, n, ctx, host);
          life(fx);
          if(fx && store && (id || isUniq)) regEffect(store, id, isUniq ? uniqKey : id, fx);
          return fx;
        };
        if(n.type === "TARGET") return T.map(t => spawnOn(t, (t && (t._fxMap = t._fxMap || (t.dir ? t.dir.effects : {}))) || null));
        return spawnOn(null, a.dir.effects);
      }
      case "CONTROL_EFF": {
        if(n.type === "DELETE" || n.type === "END") stopEffectById(a, n.effect_id, Math.max(0, num(n.duration, 0)));
        break;
      }
      case "HIT": case "DAMAGE": {
        if(ctx.onHit && !(n.etty === "HIT" && n._split)) ctx.onHit(n, n.etty === "DAMAGE" ? n._part : null);
        // Single-pass extra hits without a playable HIT_EX node (exclusive skills with ug_hit_count,
        // and single-play monster m_attack/s_attack skills): fire remaining volleys after the last action HIT.
        if(n.etty === "HIT" && n.name === "action"){
          ctx._actionHitSeen = (ctx._actionHitSeen || 0) + 1;
          if(!ctx.hasHitEx && ctx.extraHits > 0 && ctx.onHit && ctx._actionHitSeen >= (ctx.actionHits || 1)){
            const k = ctx.extraHits; ctx.extraHits = 0;
            const gap = Math.max(0, num(ctx.extraGap, 90));
            for(let j = 1; j <= k; j++) after(gap * j, () => ctx.onHit(null, null));
            return Math.max(num(n.motion_delay, 0), gap * k);
          }
        }
        break;   // its children (target effects, shakes…) are started by run() like any other node's
      }
      case "HIT_EX": {
        // .srmd HIT_EX nodes define {delay, interval, play_action, motion_delay} with no static hit_count;
        // the runtime delivers the remaining multi-hit volleys (ctx.extraHits) paced by interval.
        const pa = n.play_action;
        if(!pa || pa === "False" || pa === "false") return 0;
        const extra = Math.max(0, ctx.extraHits | 0);
        ctx.extraHits = 0;
        const count = n._hasHitOrDmg ? extra : (1 + extra);
        if(count <= 0) return 0;
        const iv = Math.max(0, num(n.interval, 100));
        const md = Math.max(0, num(n.motion_delay, 0));
        const fire = () => {
          if(ctx.onHit) ctx.onHit(n, null);
          else if(ctx.react) T.forEach(t => ctx.react(t, "hit"));
        };
        for(let j = 0; j < count; j++){
          const t = md + iv * j;
          if(t > 0) after(t, fire); else fire();
        }
        return md + iv * Math.max(0, count - 1);
      }
      case "CONTROL_ANI": {
        const anim = String(n.anim_name || "").trim();
        if(!anim) break;
        const list = n.type === "SELF" ? [a]
          : n.type === "ENEMY_ALL" ? (ctx.enemies ? ctx.enemies(a) : T)
          : n.type === "OUR_WITHOUT_SELF" ? (ctx.pick ? ctx.pick(a, "OUR_WITHOUT_SELF", "NONE", T) : [])
          : T;
        list.forEach(t => ctx.react ? ctx.react(t, anim) : null);
        break;
      }
      case "SHAKE": shake(n.file_name, ctx.camView || a.view); break;
      case "STOP": {
        if((n.strong_type || "WEAK") !== (ctx.strength || "WEAK")) break;
        const until = clock.t + num(n.duration, 0);
        [a, ...T].forEach(u => { if(u) u.stopUntil = Math.max(u.stopUntil || 0, until); });
        break;
      }
      case "SLOW": {
        if(n.strong_type && n.strong_type !== (ctx.strength || "WEAK")) break;
        clock.slow = {t0:clock.unscaled, speed:num(n.speed, 1), a:num(n.start_duration, 0), b:num(n.play_duration, 0), c:num(n.end_duration, 0),
                      ca:bezier(n.start_curve), cc:bezier(n.end_curve)};
        break;
      }
      case "CAM_ZOOM": tween("zoom", cam.zoom, num(n.zoom, 1), num(n.duration, 0), n.curve); break;
      case "CAM_MOVE": {
        // AninodeComponentUnited.camMove (EV-146): camera_node tweens to dest = (x, y) - focus, focus = SELF its
        // current spot (+ bone), TARGET the target's slot (+ bone), FOR/OUR_CENTER the map's side centre node,
        // CENTER/NONE the map origin. The screen centre then shows focus - (x, y); x is never mirrored.
        const F = ctx.camFocus ? ctx.camFocus(a, n, T) : {x:0, y:0};
        tween("x", cam.x, F.x - num(n.x, 0), num(n.duration, 0), n.curve);
        tween("y", cam.y, F.y - num(n.y, 0), num(n.duration, 0), n.curve);
        break;
      }
      // camRotate (EV-146 rig, B86): camera_node.setRotation tweens to `rotate` (cocos degrees, clockwise) over duration;
      // the pivot is camera_node's origin = the design screen's corner. index.html SpineView.draw applies cam.rot.
      case "CAM_ROTATE": tween("rot", cam.rot || 0, num(n.rotate, 0), num(n.duration, 0), n.curve); break;
      case "RGB_SHIFT": case "SPEED_BLUR": case "RADIAL_RGB_BLUR": case "SCREEN_GRAY_SCALE": case "SCREEN_NOISE": case "FATAL_GLITCH":
      case "BATTLE_WIN_NOISE":
        screenFilter(a, n, ctx); break;
      case "FATAL_TEXT": unsupported(n, "FATAL_TEXT (the map's Fatal-strike text, encounter only)"); break;
      case "HOLOGRAM": {
        if(a && a.skel && a.skel.color){
          const prev = {r:a.skel.color.r, g:a.skel.color.g, b:a.skel.color.b, a:a.skel.color.a};
          a.skel.color.set(0.55, 0.85, 1.0, Math.min(prev.a, 0.72));
          const dur = Math.max(0, num(n.duration, 300));
          if(dur > 0){
            let restored = false;
            const restore = () => {
              if(restored) return;
              restored = true;
              activeAborts.delete(restore);
              if(a && a.skel && a.skel.color) a.skel.color.set(prev.r, prev.g, prev.b, prev.a);
            };
            activeAborts.add(restore);
            after(dur, restore);
          }
        }
        break;
      }
      case "PRESET": {
        const pname = n.preset_name || n.command_name || n.file_name || n.name;
        const psrmd = (typeof PRESET !== "undefined" && PRESET && PRESET.command && PRESET.command[pname]) ? PRESET
          : (a.dir && a.dir.srmd && a.dir.srmd.command && a.dir.srmd.command[pname] ? a.dir.srmd : null);
        if(pname && psrmd) return run(a, pname, Object.assign({}, ctx, {srmd: psrmd}));
        break;
      }
      case "DIM": {
        if(ctx.bgBlend) ctx.bgBlend(Object.assign({color:"0,0,0", opacity:160, duration:num(n.duration, 250)}, n));
        break;
      }
      case "CAM_TRACK": {
        const F = ctx.camFocus ? ctx.camFocus(a, Object.assign({pivot: n.target || n.pivot || "TARGET"}, n), T) : {x:0, y:0};
        tween("x", cam.x, F.x - num(n.x, 0), num(n.duration, 200), n.curve);
        tween("y", cam.y, F.y - num(n.y, 0), num(n.duration, 200), n.curve);
        break;
      }
      case "BG_ANI": {
        if(ctx.bgAni) ctx.bgAni(a, n);
        else if(n.anim_name && typeof STAGE !== "undefined" && STAGE.view && Array.isArray(STAGE.view.actors)){
          const gPath = STAGE.field && typeof STAGE.field.ground === "string" ? STAGE.field.ground : "";
          const bg = STAGE.view.actors.find(x => x.kind === "bg" && !x.removed && (!gPath || x.path === gPath) && x.data && x.data.findAnimation(n.anim_name))
            || STAGE.view.actors.find(x => x.kind === "bg" && !x.removed && x.data && x.data.findAnimation(n.anim_name));
          if(bg) bg.state.setAnimation(0, n.anim_name, !!n.loop);
        }
        break;
      }
      case "CHANGE_MODEL": {
        if(ctx.changeModel) return ctx.changeModel(a, n);
        if(n.skin && a && a.skel && a.data && a.data.findSkin){
          const sk = a.data.findSkin(n.skin); if(sk){ a.skel.setSkin(sk); a.skel.setSlotsToSetupPose(); }
        }
        break;
      }
      case "SECOND_ILLUST": case "MP4": {
        if(n.file_name && ctx.webp) return ctx.webp(a, n);
        break;
      }
      case "IDLE": {
        const list = n.type === "TARGET" ? T : n.type === "SELF" ? [a] : [];
        list.forEach(u => ctx.idle && ctx.idle(u));
        break;
      }
      case "CUTIN": {
        if(n._cam) return cutinCam(a, n, ctx);
        // AninodeComponentUnited.playCutin (CURTAIN mode): full-screen cut-in, global time scale 0 until
        // play time − 67 ms, then the command resumes (EV-042)
        const p = ctx.cutin ? ctx.cutin(a, n) : null;
        if(p){
          const myAb = abortGen;
          clock.frozen++;
          const done = () => { if(myAb === abortGen) clock.frozen = Math.max(0, clock.frozen - 1); };
          p.then(done, done);
        }
        return p;
      }
      case "BG_BLEND": if(ctx.bgBlend) ctx.bgBlend(n); break;
      case "COLOR_BLEND": if(ctx.colorBlend) ctx.colorBlend(a, n, T); break;
      case "SOUND_PLAY": { if(typeof SND !== "undefined") SND.effect(n.sound_event); break; }
      case "MOVE": moveNode(a, n, ctx); break;
      case "NODE_ANI": nodeAni(a, n, ctx); break;
      case "CAM_SPINE": return camSpine(n, ctx.camView || a.view);
      // AninodeComponentUnited.playWebp (B87, EV-233): an animated WebP on the cut-in layer, every battle unit hidden
      // until its play time is over; the token ends then
      case "WEBP": return ctx.webp ? ctx.webp(a, n) : (unsupported(n, "WEBP"), 0);
      // AninodeComponentUnited.standbyOn / standbyAction / standbyOff (EV-150): ON emits CALL_STANDBY (the owner's
      // battle-ready model comes up at its standby spot) and sleeps duration; ACTION plays the command
      // type.toLowerCase() on that model (playCommand ABSOLUTE) and ends with it; OFF emits END_STANDBY and the
      // model disappears over duration
      case "STANDBY_ON": return ctx.standbyOn ? ctx.standbyOn(a, n) : (unsupported(n, "STANDBY_ON"), 0);
      case "STANDBY_ACTION": {
        if(!ctx.standbyOf || !n.type){ unsupported(n, "STANDBY_ACTION"); return 0; }
        const cmd = String(n.type).toLowerCase(), myAb = abortGen;
        return Promise.resolve(ctx.standbyOf(a)).then(sb => {
          if(myAb !== abortGen) return;
          if(!sb || sb.removed){ unsupported(n, "STANDBY_ACTION without a standby model"); return; }
          fxlog("STANDBY_ACTION", sb.owner || "ready", cmd);
          return run(sb, cmd, Object.assign({}, ctx, {standbyOf:() => sb}));
        });
      }
      case "STANDBY_OFF": return ctx.standbyOff ? ctx.standbyOff(a, n) : 0;
      case "SHADOW": shadowNode(a, n, ctx, Math.max(0, Math.min(1, num(n.opacity, 255) / 255))); break;
      case "SETTING": {
        const on = n.on !== false && n.on !== "False" && n.on !== 0, ty = num(n.type, -1);
        if(ty === 2){ if(ctx.hud) ctx.hud(on); }
        else if(ty === 1){ if(a && a.skel){ const mag = Math.abs(a.skel.scaleX || 1); a.skel.scaleX = (on ? -1 : 1) * mag; } }
        else if(ty === 0) shadowNode(a, Object.assign({}, n, {duration:num(n.duration, 0)}), ctx, on ? 1 : 0);
        else unsupported(n, "SETTING type " + ty);
        break;
      }
      default:
        if(!seen.has(n.etty)){ seen.add(n.etty); console.info("FX: node type not rendered yet (B17):", n.etty); }
    }
  }

  // card motion → the command names the game plays (character_command.srcs + <id>.srcs)
  // AnimationNode.getLoopCommand(list) -> BattleHelper.getLoopCommand (battle_helper / animation_node, EV-202): loop_idx
  // starts at -1 -> a random member; past the end -> 0; returns list[loop_idx] and moves it on. B112 (EV-255): loop_idx is a
  // property of BattleHelper itself (`this` there = the BattleHelper singleton) -- ONE index for every unit and every loop
  // group, kept for the whole battle (was: one per unit)
  let LOOP_IDX = -1;
  function loopCommand(a, list){
    if(LOOP_IDX === -1) LOOP_IDX = Math.floor(Math.random() * list.length);
    if(LOOP_IDX >= list.length) LOOP_IDX = 0;
    return list[LOOP_IDX++];
  }
  function motionPlan(a, motion){
    const d = a.dir; if(!d) return null;
    const set = d.sets[motion];
    const has = n => !!(n && (d.srmd.command[n] || a.data.findAnimation(n)));
    if(set){
      // onUseSkill: a play command containing "ug" uses the normal_attack loop group even when its set names none
      const lk = set.loop || (set.play && /ug/.test(set.play) ? "normal_attack" : "");
      const loop = lk && d.loops[lk] ? d.loops[lk].members.filter(has) : [];
      return {ready:has(set.ready) ? set.ready : null, playReady:set.play_ready_flag && has(set.play_ready) ? set.play_ready : null,
              play:has(set.play) ? set.play : null, loop, random:!!set.random_play, end:has(set.end) ? set.end : null};
    }
    // no set: <motion>_ready, <motion>_play | _play1/_play2, <motion>_end, or a single command <motion>
    const loop = [motion + "_play1", motion + "_play2"].filter(has);
    // B73 (UNK-133): a monster whose pattern names a command set file the archive does not have (Colossus' arms:
    // 3000389_stance1.srcs) -- the motion's command by the naming every monster .srcs uses: m_attack_02_1 ->
    // <stance>_m_attack_02 (else normal_m_attack_02)
    if(!loop.length && !has(motion) && !has(motion + "_play") && /_\d+$/.test(motion)){
      const base = motion.replace(/_\d+$/, ""), st = a.stance || "normal";
      const cmd = [st + "_" + base, "normal_" + base].find(has);
      if(cmd) return {ready:null, playReady:null, play:cmd, loop:[], random:false, end:null};
    }
    return {ready:has(motion + "_ready") ? motion + "_ready" : null, playReady:null,
            play:has(motion + "_play") ? motion + "_play" : (!loop.length && has(motion) ? motion : null), loop, random:false,
            end:has(motion + "_end") ? motion + "_end" : null};
  }

  // plays a whole action. hits = how many separate volleys to show; ctx.onHit pops them.
  // returns a promise for the whole motion with .basic: when the play's action hits are over (EV-151) -- the queue
  // moves on then (onUseSkill: waitForBasicEvents, then the end command is queued and the action returns)
  // AnimationNode.isExclusiveDirection / isExclusiveCommandSet (EV-153): a skill whose ready or play command has a
  // BG_ANI, a BG_BLEND or COLOR_BLEND to opacity 0, a CAM_MOVE / CAM_ROTATE / CAM_ZOOM / CAM_SPINE, a NODE_ANI or a
  // CHANGE_MODEL is "exclusive": onUseSkillPreProcess waits for the striker (up to 1 s), slides the battle UI out and
  // the UI comes back when the play command completes. Enemies / props: only their death / fatal commands
  const EXCL_DIR = new Set(["BG_ANI", "CAM_MOVE", "CAM_ROTATE", "CAM_ZOOM", "CAM_SPINE", "NODE_ANI", "CHANGE_MODEL"]);
  function exclusiveDirection(a, name){
    const src = a && a.dir && a.dir.srmd, cmd = src && src.command && src.command[name]; if(!cmd) return null;
    if((a.kind || (a.dir && a.dir.kind)) === "monster" && !/death|fatal/.test(name)) return null;
    for(const n of NODE_LISTS(cmd)){
      if(EXCL_DIR.has(n.etty)) return n.etty;
      if((n.etty === "BG_BLEND" || n.etty === "COLOR_BLEND") && num(n.opacity, 1) == 0) return n.etty + " opacity 0";
    }
    return null;
  }
  function hideUiSet(a, motion){
    const set = a && a.dir && a.dir.sets && a.dir.sets[motion];
    return !!(set && set.hide_battle_ui);
  }
  // BattleHelper.isUnboostCommandSet (game/ingame/battle/battle_helper.js #60):
  // 1) Explicit boolean `unboost` in the .srcs command set overrides rarity (2 boss ults = true; 4 quick 5* ug_* = false)
  // 2) RARITY_SSR (5*): ug_* and ux_*   3) RARITY_SR (4*): ux_* only   4) everything else: false
  function isUnboostSet(a, motion, rarity){
    if(!motion) return false;
    const set = a && a.dir && a.dir.sets && a.dir.sets[motion];
    if(set && typeof set.unboost === "boolean") return set.unboost;
    if(rarity === "RARITY_SSR") return /^(?:ug|ux)_/.test(motion);
    if(rarity === "RARITY_SR") return /^ux_/.test(motion);
    return false;
  }
  function exclusiveSet(a, motion){
    if(hideUiSet(a, motion)) return motion + ": hide_battle_ui";
    const plan = motionPlan(a, motion); if(!plan) return null;
    for(const name of [plan.ready, plan.playReady, plan.play || plan.loop[0]].filter(Boolean)){
      const why = exclusiveDirection(a, name); if(why) return name + ": " + why; }
    return null;
  }
  function perform(a, motion, ctx, volleys){
    let resB; const basic = new Promise(r => resB = r);
    // actGen counts ACTIONS on this unit (cmdGen counts every command, including the idle / sub commands a skill's own
    // IDLE or STANDBY_ACTION nodes start). Only a newer action may cut this one short (B33 / EV-160)
    if(a && a.dir) a.dir.actGen = (a.dir.actGen || 0) + 1;
    const ag = a && a.dir ? a.dir.actGen : 0;
    let resP; const play = new Promise(r => resP = r);
    const done = performAll(a, motion, ctx, volleys, () => resB(), ag, () => resP()).finally(() => { resP(); resB(); });
    // .play = the play command has COMPLETED (onUseSkill: `await animationCommand(play)` -> SLIDE_IN_UI for an exclusive
    // skill); .basic = its action hits are done too (waitForBasicEvents: the action is over, the next one may start);
    // the promise itself = the whole motion incl. the end command (EV-153 / EV-160)
    done.basic = basic; done.play = play;
    return done;
  }
  async function performAll(a, motion, ctx, volleys, onBasic, ag = 0, onPlay = () => {}){
    const myAbort = abortGen;
    const plan = motionPlan(a, motion);
    // B214 (EV-368): BattleStage.onUseSkill -> GameSoundHelper.playBattleVoice (the card's motion picks the voice line)
    if(plan && typeof SND !== "undefined") SND.action(a, motion);
    if(!plan){ return; }
    const seq = [], playAt = new Map();      // seq index of a play / loop command -> its volley index
    if(plan.ready && !ctx.skipReady) seq.push(plan.ready);
    if(plan.playReady) seq.push(plan.playReady);
    if(plan.play){
      // Skill hit-count calculation (EV-188): hit_count = the play command's HIT
      // nodes named "action" (getHitActionCount, min 1); loop_count = ceil(damage actions of the action block / hit_count);
      // an exclusive skill (isExclusiveCommandSet) plays ONCE and carries ug_hit_count = loop_count - 1 extra hits.
      // onUseSkill then plays the play command loop_count times (ENEMY_HP_HUD_ACTION "hit i of n" each pass). Was: one
      // pass, so a 4-hit Rampage Trigger (1 action HIT) animated one hit and showed the other three after the motion
      const src = ctx.srmd || (a.dir && a.dir.srmd), pc = src && src.command && src.command[plan.play];
      const hitN = Math.max(1, ((pc && pc.hit) || []).filter(h => h && h.name === "action").length);
      const excl = !!exclusiveSet(a, motion);
      const hasHitEx = ((pc && pc.hit_ex) || []).some(h => h && h.play_action && h.play_action !== "False" && h.play_action !== "false");
      const isMon = (a.kind || (a.dir && a.dir.kind)) === "monster";
      // Monster m_attack / s_attack commands without a Loop group play once and deliver all hits inside that single motion
      // (e.g. Chaos Core Gaze of the Abyss 6x / Discord Fracturing 5x via HIT_EX, God Diallos / Slash Ghoul 2x).
      const singleMonSpecial = isMon && !plan.loop.length && /(?:^|_)(?:m|s)_attack/.test(plan.play || "");
      const singlePass = excl || hasHitEx || singleMonSpecial;
      const need = Math.ceil(Math.max(1, volleys) / hitN);
      // no cap in the game: Rising Dragon Spire c_1027_uni1_rsp5 adds a hit per Passion card used this turn (20+ passes,
      // user U87); 99 only guards against a runaway loop
      const loops = singlePass ? 1 : Math.max(1, Math.min(99, need));
      ctx.extraHits = singlePass ? Math.max(0, volleys - hitN) : 0;
      ctx.hasHitEx = hasHitEx;
      ctx.extraGap = excl ? 90 : 120;
      ctx.actionHits = hitN;
      ctx._actionHitSeen = 0;
      // B61 (B51, U90, EV-202): BattleStage.onUseSkill with a command set that has a Loop group (r10: getCommandSetMember
      // Loop != "", or a play command containing "ug" -> normal_attack): every pass but the last plays
      // aninode.getLoopCommand(loop group) -- attack_play1 / attack_play2 ... in turn from a random first one, the index
      // kept on the unit -- and only the LAST pass plays the set's play command. Was: the play command every pass, so a
      // 21-hit Rising Dragon Spire (u2_attack: loop normal_attack, play u2_attack_play) showed its finisher 21 times
      const lp = !singlePass && loops > 1 && plan.loop.length ? plan.loop : null;
      const used = [];
      for(let i = 0; i < loops; i++){
        const cmd = lp && i < loops - 1 ? loopCommand(a, lp) : plan.play;
        playAt.set(seq.length, loops > 1 ? i * hitN : -1); seq.push(cmd); used.push(cmd);
      }
      if((loops > 1 || ctx.extraHits) && typeof fxlog === "function")
        fxlog(`HITS ${motion} on ${uidOf(a)}: ${volleys} hit(s), ${hitN} action HIT node(s) in ${plan.play} -> ` +
              (singlePass ? `${hasHitEx ? "HIT_EX" : excl ? "exclusive" : "monster-single"}: 1 pass + ${ctx.extraHits} extra hit(s)`
                          : `${loops} pass(es) (calcSkillHitCount)${lp ? `: ${used.join(" ")}` : ""}`));
    }
    else if(plan.loop.length){
      // calcSkillHitCount loop_count passes here too (getLoopCommand picks each pass's command); was capped at 8, so
      // hits 9+ popped after the motion (U87)
      const n = Math.max(1, Math.min(99, volleys));
      // B112 (U124, EV-255): a set with no play command but a loop group (character_command attack: loop normal_attack,
      // random_play; Heidemarie u5_attack = Crimson Blade: loop u5_attack) -- getPlayCommandInfo peeks
      // aninode.getLoopCommand(loop, only_reference) as the play command and onUseSkill plays getLoopCommand(loop) each
      // pass (a play command containing "attack_play" -> the loop command), so EVERY pass takes the next member: Blade
      // after Blade alternates attack_play1 / attack_play2. getLoopMainCommand also sends random_play sets here. Was: a
      // random member (attack) or always member 0 (u5_attack) per action -- "same animation every blade" (U124)
      for(let i = 0; i < n; i++){ playAt.set(seq.length, i); seq.push(loopCommand(a, plan.loop)); }
    }
    // EV-167 (UNK-102): a striker WITH a formation (party combatant: getFormation() != FORMATION_NONE, onUseSkill s7
    // false) gets its end command only from waitForLeftMotions().then -> playEndMotion -> onFinishUseSkill -> doEndMotion.
    // playEndMotion skips onFinishUseSkill (no end motion, no close-combat return, no idle) while the same unit has
    // another card use left in this sequence (findNextCardActions) or its own motion chain attack is the next pending
    // action (isNextPendingChainAttackOf) -- index.html decides that and passes ctx.skipEnd
    const formed = !!ctx.formation, skipEnd = !!ctx.skipEnd;
    const useEnd = !!plan.end && !skipEnd;
    if(useEnd) seq.push(plan.end);
    if(skipEnd && fxDbg()) console.info(`FX: ${motion} on ${uidOf(a)}: end ${plan.end || "(none)"} skipped -- ${ctx.skipEnd}`);
    // onUseSkillPreProcess: a striker still at an enemy goes home first when this skill's play is not close combat
    const firstPlay = [...playAt.keys()].map(k => seq[k])[0];
    if(a.cc && !a.cc.back && !(firstPlay && closeCombatCmd(a, firstPlay))){ endCloseCombat(a, "next skill " + motion + " is not close combat"); await frames(1); if(myAbort !== abortGen) return; }
    await preload(a, seq, ctx);
    if(myAbort !== abortGen) return;
    // findCurrentActionTargets: the volley's own targets for a loop hit (a random-target hit approaches that enemy)
    const targetsAt = vi => (vi >= 0 && ctx.volleyTargets && ctx.volleyTargets(vi)) || ctx.targets || [];
    // the action's last play command (before the end) carries the basic events; a motion with only ready/end uses its last
    const bi = useEnd && seq.length > 1 ? seq.length - 2 : seq.length - 1;
    let bp = null;
    for(let k = 0; k < seq.length; k++){
      if(myAbort !== abortGen) return;
      const name = seq[k];
      // onUseSkill queues the end command only after waitForBasicEvents (EV-151 / EV-160): an action hit placed after
      // the play motion (Kyrken's Apostle: HIT "action" at 3200 ms, play complete at ~1.75 s) holds the end and the queue
      // FORMATION_NONE (enemies, summons): onUseSkill's s7 branch queues the end after waitForBasicEvents. A formation
      // striker: the play command has completed (awaited below at k == bi); waitForLeftMotions polls from the next
      // frame until no main-preset ANI token is left, then doEndMotion queues the end IMMEDIATE -- it does not wait for
      // the action hits (those still hold the queue: bp -> onBasic)
      if(k > bi && bp){
        if(formed){ await frames(1); if(myAbort !== abortGen) return; if(fxDbg()) console.info(`FX: ${motion} on ${uidOf(a)}: play complete -> end ${name} (formation striker, doEndMotion)`); }
        else{ try{ await bp; }catch(e){} if(myAbort !== abortGen) return; }
      }
      if(name === plan.end && ctx.beforeEnd) ctx.beforeEnd();
      // onFinishUseSkill: checkCloseCombat(play) && not RANGE_COMBAT -> procEndCloseCombat (not awaited), timeSleep(65),
      // then the end motion
      if(name === plan.end && k > bi && a.cc){ endCloseCombat(a, "action over"); await wait(65); if(myAbort !== abortGen) return; }
      // onUseSkill: `await readyCloseCombat(striker, play)` right before each play / loop command
      if(playAt.has(k)){ try{ await readyCloseCombat(a, name, targetsAt(playAt.get(k))); }catch(e){ console.error(e); } if(myAbort !== abortGen) return; }
      const pr = run(a, name, ctx);
      // BattleStage.onUseSkill (EV-153): `await animationCommand(play)` -- the play command must COMPLETE (its motion
      // and hits; EntityAnimationModule keeps a command queued until then and waitForPlayCommand waits for that) --
      // then waitForBasicEvents; only then is the action over and the next queued one starts
      if(k === bi){ bp = Promise.all([pr, pr.basic || pr]); bp.then(onBasic, onBasic); pr.then(onPlay, onPlay); }
      else if(k > bi && !formed) onBasic();
      await pr;
      if(myAbort !== abortGen) return;
      // a newer ACTION took this unit over while the tail played: stop here. Was `cmdGen !== g`, which every command
      // bumps -- Rossweisse's Kyrken's Apostle (ug_buff) starts an idle command from its own IDLE node at 450 ms, so the
      // action was released at play complete (1.75 s) without waiting for its action hit at 3.2 s; her Shard triggers
      // then fired while the cinematic still played (U69 / B33, EV-160)
      if(a.dir && ag && a.dir.actGen !== ag){
        if(fxDbg()) console.info(`FX: action ${motion} on ${a.uid || "?"} taken over by a newer action after ${name}`);
        onPlay(); onBasic(); return; }
    }
    if(myAbort !== abortGen) return;
    // the action lasts to max(play complete, last action hit) (EV-153 (c)); before, performAll returned at play complete
    // and perform()'s finally released .basic with it -- the 3.2 s hit of Kyrken's Apostle was never waited for (B33)
    // a formation striker without an end command still returns at play complete (onFinishUseSkill runs then)
    const over = a.dir && ag && a.dir.actGen !== ag;
    if(formed && !skipEnd && a.cc && !over) endCloseCombat(a, "action over (play complete)");
    if(bp){ try{ await bp; }catch(e){} if(myAbort !== abortGen) return; }
    // no end command: the return still starts when the action is over; the motion lasts until it is back
    // skipEnd: playEndMotion skipped onFinishUseSkill -- the striker stays (the next skill's preprocess returns it)
    if(a.cc && !skipEnd && !(a.dir && ag && a.dir.actGen !== ag)) endCloseCombat(a, "action over");
    if(a.cc && a.cc.back){ try{ await a.cc.back; }catch(e){} if(myAbort !== abortGen) return; }
    camRelax(250);
  }

  async function preloadNamedEffect(view, name){
    await preloadEffect(view, name);
    return preloadState[view.canvas.id + ":" + name] === "ok";
  }
  return {data, preloadDataBatch, collectCommandDeps, run, perform, camLoop, preload, preloadNamedEffect, touchPreload: touchKey, prefetch, resetViewPreloads, pruneViewPreloads, motionPlan, exclusiveSet, hideUiSet, isUnboostSet, isTransparentCutin, attach, Effect, effects, stopEffectById, step, clock, wait, after, cam, camApply, boneAnchor, abortAll, restoreUnits};
})();
