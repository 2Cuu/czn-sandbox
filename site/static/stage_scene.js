// Battlefield stage orchestration: STAGE state, scene/unit sync, camera projection, End Turn art, and rAF loop.
// Extracted from site/app.html so versioned static assets can be cached immutable by sw.js.

// ---------------- the stage ----------------
const STAGE = { view:null, over:null, face:null, lite:false, _loopStarted:false, cam:{x:-650, y:-500, w:1300, h:730}, units:{}, center:[0,0], field:null,
                busy:0, ready:null, readyFor:null, cardActor:null, cardFor:null, last:performance.now(),
                _stageEl:null, _boardEl:null, _stageDlg:null, _dialogs:null,
                warmedMotions:new Map(), warmedDeath:new Map(), warmedEpoch:-1, warmedOverEpoch:-1, dmPending:null, dmCache:null, earlyScene:null, earlyDm:null, sceneSig:null, deckSig:null, bgPreloadP:null, sceneBuilt:false, builtArt:false, cardFxWarmed:false,
                resetBgActor(a){
                  a.bl = null; a.visible = true; a.stopUntil = 0;
                  const t = a.baseTint;
                  if(t) a.skel.color.set(t[0], t[1], t[2], 1); else a.skel.color.set(1, 1, 1, 1);
                  if(a.baseAnim){
                    const cur = a.state.getCurrent(0);
                    if(!cur || !cur.animation || cur.animation.name !== a.baseAnim || cur.loop !== a.baseLoop){
                      a.skel.setToSetupPose();
                      a.state.setAnimation(0, a.baseAnim, a.baseLoop);
                    }
                  }
                } };

async function initArt(){
  try{
    const st = await (await fetch("api/art/status")).json();
    if(!st.ok) throw new Error(st.error || "game art unavailable");
    ART.build = st.build;
    STAGE._stageEl = $("#stage"); STAGE._boardEl = $("#board"); STAGE._stageDlg = document.getElementById("stageDlg");
    const wantLite = typeof STAGE_LITE !== "undefined" && STAGE_LITE.isEnabled();
    if(wantLite){
      STAGE.lite = true;
      STAGE.view = null; STAGE.over = null; STAGE.face = null;
      ART.ok = true;
      STAGE_LITE.mount();
      initEndTurnArt(true);
    } else {
      if(typeof spine === "undefined") throw new Error("WebGL animation runtime did not load");
      STAGE.lite = false;
      STAGE.view = new SpineView(STAGE._stageEl, {antialias:false, stencil:true});
      STAGE.over = new SpineView($("#overlay"), {antialias:false, stencil:false});
      STAGE.face = new SpineView($("#cardface"), {antialias:true, stencil:true});
      if(typeof PFX !== "undefined" && PFX.attachStage) PFX.attachStage(STAGE.view);
      ART.ok = true;
      if(typeof STAGE_LITE !== "undefined") STAGE_LITE.syncModeUI();
      FX.data("model_data/public_preset.srmd").then(d => { PRESET = d; if(typeof syncUnitSystemFx === "function") syncUnitSystemFx(); });
      initEndTurnArt(false);
    }
  }catch(e){ $("#artmsg").style.display = "block"; $("#artmsg").textContent = "Game art off: " + e.message + " — the lab works without it."; }
  if(typeof HAND !== "undefined" && HAND.setExternalLoop) HAND.setExternalLoop(true);
  if(!STAGE._loopStarted){ STAGE._loopStarted = true; requestAnimationFrame(frame); }
}

async function buildScene(){
  if(!ART.ok) return;
  if(STAGE.lite && typeof STAGE_LITE !== "undefined"){
    const gen = STAGE.gen = (STAGE.gen || 0) + 1;
    const current = () => gen === STAGE.gen;
    try{
      const curSig = (typeof S !== "undefined" && S && S.scene_sig) || null;
      let scene;
      if(curSig && ART.scene && STAGE.sceneSig === curSig && STAGE.sceneBuilt){
        scene = ART.scene;
      } else if(STAGE.earlyScene && (!curSig || STAGE.earlyScene.sig === curSig)){
        const p = STAGE.earlyScene.p; STAGE.earlyScene = null;
        scene = await p;
      } else {
        STAGE.earlyScene = null;
        const sr = await fetch("api/art/scene");
        scene = await sr.json().catch(() => null);
        if(!sr.ok && !scene) throw new Error(`HTTP ${sr.status}`);
      }
      if(!current()) return;
      if(!scene || !scene.members) throw new Error((scene && (scene.error || scene.detail)) || "no scene data");
      ART.scene = scene; STAGE.field = scene.field || null; STAGE.sceneSig = curSig;
      STAGE.bgPreloadP = Promise.resolve();
      await STAGE_LITE.sync(scene, S, true);
      if(!current()) return;
      STAGE.sceneBuilt = true; STAGE.builtArt = ART.ok;
    }catch(e){ if(current()){ console.error(e); $("#artmsg").style.display = "block"; $("#artmsg").textContent = "Art error: " + e.message; } }
    finally { if(current()){ STAGE.loadingDeck = false; $("#loading").textContent = ""; updateLock(); } }
    return;
  }
  const gen = STAGE.gen = (STAGE.gen || 0) + 1;   // a newer build (new battle / undo) supersedes this one
  const fastTry = typeof likelySameScene === "function" && likelySameScene();
  if(!fastTry){ STAGE.loadingDeck = true; updateLock(); }
  const current = () => gen === STAGE.gen;
  if(typeof SND !== "undefined") SND.load();   // B214: sound for this battle (music, command sounds, voices) -- right away, not after the art
  try{
    STAGE.readyFor = null; STAGE.ready = null; STAGE.standbyP = null; STAGE.holder = null;
    const v = STAGE.view, canReuse = !!(ART.scene && v.gpuTextures);
    if(!canReuse){
      $("#loading").textContent = "loading art…";
      v.resetBattleAssets(); STAGE.over.resetBattleAssets(); PREFETCH_PRESET = false;
    }
    const curSig = (typeof S !== "undefined" && S && S.scene_sig) || null;
    let scene;
    if(curSig && canReuse && STAGE.sceneSig === curSig && STAGE.sceneBuilt){
      scene = ART.scene;
    } else if(STAGE.earlyScene && (!curSig || STAGE.earlyScene.sig === curSig)){
      const p = STAGE.earlyScene.p; STAGE.earlyScene = null;
      scene = await p;
    } else {
      STAGE.earlyScene = null;
      const sr = await fetch("api/art/scene");
      scene = await sr.json().catch(() => null);
      if(!sr.ok && !scene) throw new Error(`HTTP ${sr.status}`);
    }
    if(gen !== STAGE.gen) return;
    if(!scene || !scene.members) throw new Error((scene && (scene.error || scene.detail)) || "no scene data");
    const prevField = STAGE.field, f = scene.field;
    const fieldKey = x => x ? JSON.stringify([x.ground, x.props, x.slots, x.camera_scale, x.player_center, x.enemy_center, x.tones, x.shadow_length, x.shadow_angle]) : "";
    const sameField = !!(canReuse && prevField && fieldKey(prevField) === fieldKey(f)
      && (!f || !f.ground || v.actors.some(a => a.kind === "bg" && a.path === f.ground && !a.removed)));
    if(!sameField && !STAGE.loadingDeck){ STAGE.loadingDeck = true; updateLock(); }
    const nextModels = new Set([
      ...Object.values(scene.members || {}).map(m => m && m.model),
      ...Object.values(scene.monsters || {}).map(m => m && m.model),
    ].filter(Boolean));
    const hasOverlap = sameField || (canReuse && Object.values(STAGE.units || {}).some(a => a && a !== "loading" && !a.removed && nextModels.has(a.path)));
    if(canReuse && !hasOverlap){
      $("#loading").textContent = "loading art…";
      v.clear(); if(STAGE.over.clear) STAGE.over.clear();
      if(STAGE.face && STAGE.face.clear) STAGE.face.clear();
      // Immediately release old-battle textures when switching to an unrelated team/stage
      // so peak VRAM never holds two full battles simultaneously (zero mid-battle fetches).
      if(v.pruneBattleAssets) v.pruneBattleAssets((v.useGen || 0) + 1, 0);
      if(STAGE.over.pruneBattleAssets) STAGE.over.pruneBattleAssets((STAGE.over.useGen || 0) + 1, 0);
      if(STAGE.face && STAGE.face.pruneBattleAssets) STAGE.face.pruneBattleAssets((STAGE.face.useGen || 0) + 1, 0);
      if(typeof clearDocs === "function") clearDocs();
      if(typeof pruneCutinCaches === "function") pruneCutinCaches(scene);
      PREFETCH_PRESET = false;
    }
    if(v.useGen != null) v.useGen++;
    if(STAGE.over && STAGE.over.useGen != null) STAGE.over.useGen++;
    if(STAGE.face && STAGE.face.useGen != null) STAGE.face.useGen++;
    if(canReuse && hasOverlap && STAGE.over.clear) STAGE.over.clear();
    ART.scene = scene; STAGE.field = f;
    v.shadows = f ? {length:f.shadow_length > 0 ? f.shadow_length : 0.2, angle:f.shadow_angle != null ? f.shadow_angle : 35} : {length:0.2, angle:35};
    let startProps = null;

    if(sameField){
      v.actors.forEach(a => {
        if(a.kind === "bg" && !a.removed){
          STAGE.resetBgActor(a);
          if(v.touchActorAssets) v.touchActorAssets(a);
        }
      });
      if(typeof S !== "undefined" && S){
        const tones = (f && f.tones) || {}, want = new Set();
        const resetActor = (a, x, y, z, scale, slotScale, tint, skin) => {
          if(a.dir){ a.dir.cmdGen++; a.dir.actGen = 0; a.dir.effects = {}; a.dir.cmdLoops = []; }
          if(a._sysFxLoops){ for(const fx of Object.values(a._sysFxLoops)) if(fx && fx.alive && !fx.stopping) fx.stop(); a._sysFxLoops = null; }
          if(a._auraLoops){ for(const k of Object.keys(a._auraLoops)) if(typeof FX !== "undefined" && FX.stopEffectById) FX.stopEffectById(a, k, 0); a._auraLoops = null; }
          a._sysFxOnce = null; a._fxMap = null;
          a.dead = false; a.down = false; a.busy = false; a.outcome = null; a.visible = true; a.removeLater = false;
          a.tick = null; a.cc = null; a.ccHidden = false; a.pathOff = null; a.bl = null; a.stopUntil = 0;
          a.shadowK = 1; a.clip = null; a.screen = false;
          a.skel.x = x; a.skel.y = y; a.skel.scaleX = scale; a.skel.scaleY = scale;
          a.z = z; a.baseZ = z; a.baseTint = tint ? tint.slice() : null; a.slotScale = slotScale; a.home = {x, y, sx:scale, sy:scale};
          a.skel.getRootBone().rotation = 0;
          if(tint) a.skel.color.set(tint[0], tint[1], tint[2], 1); else a.skel.color.set(1, 1, 1, 1);
          if(a.state.clearTracks) a.state.clearTracks();
          a.skel.setToSetupPose();
          const wantSkin = skin || "default";
          if((a.skin || "default") !== wantSkin) applySkin(a, wantSkin);
          a.skel.updateWorldTransform();
        };
        for(const [i, m] of partyOrder(S.members || []).entries()){
          want.add(m.uid);
          const a = STAGE.units[m.uid], art = scene.members[m.uid];
          if(a && a !== "loading" && !a.removed && a.kind === "member" && art && a.path === art.model && a.dir && a.dir.id === art.id){
            const p = memberPos(i), zoom = art.ignore_cam ? 1 : camZoom(), sc = (art.scale || 1) * p.scale * zoom;
            resetActor(a, p.x, p.y, p.z, sc, (p.slot || 1) * zoom, soften(tone(tones.char_tone), .6));
            idleOf(a);
            if(v.touchActorAssets) v.touchActorAssets(a);
          } else if(a && a !== "loading"){ v.remove(a); delete STAGE.units[m.uid]; }
        }
        const alive = S.monsters || [];
        for(const [i, m] of alive.entries()){
          want.add(m.uid);
          const baseArt = scene.monsters[m.monster_id];
          const art = (baseArt && m.model_id && baseArt.alt_models && baseArt.alt_models[m.model_id]) || baseArt;
          const a = STAGE.units[m.uid];
          if(a && a !== "loading" && !a.removed && a.kind === "monster" && art && a.path === art.model && a.dir && a.dir.id === art.id
             && (a.parts || []).length === (art.parts || []).length){
            const p = monsterPos(i, alive.length, m.slot, art, m.stance), zoom = art.ignore_cam ? 1 : camZoom(), sc = (art.scale || 1) * p.scale * zoom;
            const down = !!(m.half_dead === "half_death" && m.hp <= 0);
            resetActor(a, p.x, p.y, p.z, sc, (p.slot || 1) * zoom, soften(tone(tones.mon_tone), .6), m.skin || "default");
            for(const pa of a.parts || []){
              resetActor(pa, p.x, p.y, p.z, sc, (p.slot || 1) * zoom, null, null);
              if(pa.data && pa.data.findAnimation("normal_idle")) pa.state.setAnimation(0, "normal_idle", true);
            }
            applyMonsterMeta(a, p, art, m.stance || "normal");
            if(a.cmdset && a.cmdset !== (m.cmdset || null)){ await FX.attach(a, art.id, "monster"); if(!current()) return; a.cmdset = null; }
            if(m.cmdset){ await pushCmdSet(a, m.cmdset); if(!current()) return; }
            if(down) halfDeathPose(a, true, true);
            else idleOf(a);
            if(!m.alive && !m.half_dead && !PENDING_KILL.has(m.uid)){ a.visible = false; a.dead = true; }
            if(v.touchActorAssets) v.touchActorAssets(a);
          } else if(a && a !== "loading"){ v.remove(a); delete STAGE.units[m.uid]; }
        }
        for(const [uid, a] of Object.entries(STAGE.units)){
          if(!want.has(uid)){ if(a && a !== "loading") v.remove(a); delete STAGE.units[uid]; }
        }
        const liveSet = new Set(Object.values(STAGE.units).filter(x => x && x !== "loading"));
        v.actors.slice().forEach(x => { if(x.kind !== "bg" && !liveSet.has(x) && (!x.master || !liveSet.has(x.master))) v.remove(x); });
      }
    } else {
      $("#loading").textContent = "loading art…";
      v.clear(); STAGE.units = {};
      if(typeof warmStagePrefetch === "function") warmStagePrefetch(scene, f, v, gen, current, {skipProps: true});
      let C = [0, 0], bones = {};
      if(f && f.ground){
        // B79 (U101 "missing part of floor shows on refresh, then disappears as other stuff loads"): GameMap.initCoordinates
        // puts ground_source under the ground node at setLocalZOrder(-5000) and initializeModelProp adds every prop to the
        // same node at its own zorder (EV-221) -- so the far sky / backdrop props (zorder < -5000) sit BEHIND the floor and
        // only the nearer ones (-3800 .. -2000, 2100+) cover it. At -1e9 the backdrops painted over the floor once loaded
        const g = await v.actor(f.ground, {z:-5000, loop:true, kind:"bg", guard:current});
        if(!current() || !g) return;
        const cc = g.skel.findBone("coord_center"); if(cc){ C = [cc.worldX, cc.worldY]; STAGE.cc = cc; }
        g.skel.bones.forEach(b => bones[b.data.name] = b);
      }
      STAGE.center = C; if(!f || !f.ground) STAGE.cc = null;
      if(!current()) return;
      startProps = f ? (() => Promise.all(f.props.map(p => { const b = bones[p.bone];
          const x = b ? b.worldX + b.a * p.x + b.b * p.y : C[0] + p.x, y = b ? b.worldY + b.c * p.x + b.d * p.y : C[1] + p.y;
          const k = b ? Math.hypot(b.a, b.c) : 1;
          return v.actor(p.src, {x, y, z:p.z, scale:(p.scale || 1) * k, rot:-(p.rot || 0), additive:p.additive, loop:true, randomStart:true, kind:"bg", guard:current})
            .catch(e => console.warn("prop", p.src, e)); }))) : null;
    }
    if(gen !== STAGE.gen) return;
    if(typeof bootNotify === "function") bootNotify("units", "Loading combatant & enemy rigs…");
    const loadedUnits = await syncUnits(true);
    if(!current()) return;
    layoutCamera();
    const nextDeckSig = (typeof deckSignature === "function") ? deckSignature() : "";
    const overEp = STAGE.over ? STAGE.over.assetEpoch : 0;
    const skipPreload = !!(fastTry && nextDeckSig && STAGE.deckSig === nextDeckSig && STAGE.warmedEpoch === v.assetEpoch && STAGE.warmedOverEpoch === overEp);
    if(skipPreload && typeof FX !== "undefined" && FX.touchPreload){
      for(const touched of STAGE.warmedMotions.values()) if(Array.isArray(touched)) for(const [tv, tk] of touched) FX.touchPreload(tv, tk);
      for(const touched of STAGE.warmedDeath.values()) if(Array.isArray(touched)) for(const [tv, tk] of touched) FX.touchPreload(tv, tk);
    }
    STAGE.sceneSig = curSig; STAGE.deckSig = nextDeckSig;
    // Tier 2 warm: during initial boot (`!_bootReadySent`, loading screen still covering the viewport),
    // run at full speed with live bootNotify progress and await before reveal so the stage never stutters
    // for seconds after the loading screen hides. On later in-app battle swaps, run non-blocking with
    // throttled concurrency and frame yields so interactions stay smooth.
    const blockWarm = !_bootReadySent;
    const bgYield = () => new Promise(r => setTimeout(r, 16));
    const warmPreset = () => {
      if(typeof PRESET === "undefined" || !PRESET || typeof FX === "undefined" || !FX.preload) return Promise.resolve();
      const anyUnit = Array.isArray(loadedUnits) ? loadedUnits.find(a => a && a.dir && !a.removed) : null;
      if(!anyUnit) return Promise.resolve();
      const pNames = ["system_eff_buff", "system_eff_debuff", "system_eff_heal", "system_eff_damaged", "system_eff_crack_impact", "curse_impact", "curse_impact_multi"]
        .filter(nm => PRESET.command && PRESET.command[nm]);
      if(!pNames.length) return Promise.resolve();
      PREFETCH_PRESET = true;
      return FX.preload(anyUnit, pNames, {overView:() => STAGE.over || null, camView:STAGE.view, srmd:PRESET, preloadCap:false, quiet:true}).catch(() => {});
    };
    STAGE.bgPreloadP = (async () => {
      try {
        if(!current()) return;
        if(blockWarm){
          const propsP = typeof startProps === "function" ? startProps().catch(() => {}) : Promise.resolve();
          if(!skipPreload){
            await preloadDeckMotions(current, false, {allField: true, sig: nextDeckSig, lock: false}).catch(() => {});
            if(!current()) return;
          }
          if(typeof bootNotify === "function") bootNotify("standby", "Preloading standby, cut-ins & effects…");
          const extras = [propsP, warmPreset()];
          if(typeof preloadCardFx === "function" && !STAGE.cardFxWarmed){
            STAGE.cardFxWarmed = true;
            extras.push(Promise.resolve(preloadCardFx()).catch(() => {}));
          }
          if(typeof preloadCutins === "function") extras.push(Promise.resolve(preloadCutins()).catch(() => {}));
          if(typeof warmStandby === "function") extras.push(Promise.resolve(warmStandby()).catch(() => {}));
          await Promise.all(extras);
          if(!current()) return;
        } else {
          await bgYield();
          if(!current()) return;
          if(typeof startProps === "function") await startProps().catch(() => {});
          if(!current()) return;
          if(!skipPreload){
            // Priority pass: opening hand & ready Ego skill animations first
            await preloadDeckMotions(current, true, {priorityOnly: true, sig: nextDeckSig}).catch(() => {});
            if(!current()) return;
            await bgYield();
          }
          await warmPreset();
          if(!current()) return;
          if(!skipPreload){
            await bgYield();
            await preloadDeckMotions(current, true, {allField: true, sig: nextDeckSig}).catch(() => {});
          }
          if(!current()) return;
          await bgYield();
          if(typeof preloadCardFx === "function" && !STAGE.cardFxWarmed){
            STAGE.cardFxWarmed = true;
            await Promise.resolve(preloadCardFx()).catch(() => {});
          }
          if(!current()) return;
          await bgYield();
          if(typeof preloadCutins === "function") await Promise.resolve(preloadCutins()).catch(() => {});
          if(!current()) return;
          await bgYield();
          if(typeof warmStandby === "function") await Promise.resolve(warmStandby()).catch(() => {});
          if(!current()) return;
        }
        if(Array.isArray(loadedUnits)) loadedUnits.forEach(a => { if(a) a._prefetched = true; });
        if(v.pruneBattleAssets){
          // Evict only stale assets from previous unloaded battles (usedGen < current useGen);
          // 100% of current-battle actors, motions, presets, cut-ins & standby stay hot in VRAM.
          v.pruneBattleAssets(v.useGen, 0);
          if(STAGE.over && STAGE.over.pruneBattleAssets) STAGE.over.pruneBattleAssets(STAGE.over.useGen, 0);
          if(STAGE.face && STAGE.face.pruneBattleAssets) STAGE.face.pruneBattleAssets(STAGE.face.useGen || 0, 0);
        }
      } catch (_) {}
    })();
    STAGE.loadingDeck = false; $("#loading").textContent = ""; updateLock();
    STAGE.sceneBuilt = true; STAGE.builtArt = ART.ok;
  }catch(e){ if(current()){ console.error(e); $("#artmsg").style.display = "block"; $("#artmsg").textContent = "Art error: " + e.message; } }
  finally { if(current()){ STAGE.loadingDeck = false; $("#loading").textContent = ""; updateLock(); } }
}

// The game sorts the party by class formation: left→right REAR, MIDDLE, FRONT (BattleHelper.formationSort, EV-030).
function partyOrder(members){
  const rank = m => { const a = ART.scene && ART.scene.members[m.uid]; return a && a.formation != null ? a.formation : 1; };
  return members.map((m, i) => [m, i]).sort((x, y) => (rank(y[0]) - rank(x[0])) || (x[1] - y[1])).map(x => x[0]);
}
// Local offsets are relative to bone coord_center of the ground rig; its parent 'scene' bone scales by 0.8.
function local(x, y){
  const b = STAGE.cc; if(!b) return {x:STAGE.center[0] + x, y:STAGE.center[1] + y, k:1};
  return {x:b.worldX + b.a * x + b.b * y, y:b.worldY + b.c * x + b.d * y, k:Math.hypot(b.a, b.c)};
}
function sideNode(ours){
  const f = STAGE.field, c = f && (ours ? f.player_center : f.enemy_center);
  return c ? local(c[0], c[1]) : null;
}
function memberPos(i){
  const f = STAGE.field, s = f && f.slots && f.slots["char_" + i];
  if(s){ const p = local(s.x, s.y); return {x:p.x, y:p.y, z:s.z, scale:(s.scale || 1) * p.k, slot:s.scale || 1}; }
  const pc = f ? f.player_center : [-330, -150], p = local(pc[0] + (i - 1) * 125, pc[1] - [35, 65, 45][i % 3]);
  return {x:p.x, y:p.y, z:1000 + [0, 200, 100][i % 3], scale:p.k};
}
// Monster slots come from battletemplate/<battle_id> (coord row y00..y05 + coord_dx), per wave (EV-030).
// B72 (EV-207): GameMap.applyMapDocument map_camera_zoom = the arena's camera_scale (0.7 in boss arenas); attachBySlotInfo
// multiplies every actor's slot scale by it unless the model's setting has ignore_map_camera_scale_flag
function camZoom(){ const f = STAGE.field; return f && f.camera_scale > 0 ? f.camera_scale : 1; }
// BattleUnitLayout.isUnitTouched: touch radius around the model's TARGET bone by model_setting.scale_grade
// (MONSTER_SIZE SMALL 100 / MIDDLE 170 / LARGE 220, anything else 75), world px; the closest centre wins
const TOUCH_R = {SMALL: 100, MIDDLE: 170, LARGE: 220};
function stancePosOff(posOff, stance){
  const o = posOff && posOff[stance || "normal"];
  return o && typeof o === "object" ? {x: Number(o.x) || 0, y: Number(o.y) || 0} : {x: 0, y: 0};
}
function setMonsterStance(a, nextStance){
  const prev = a.stance || "normal", next = nextStance || "normal";
  if(prev === next) return;
  a.stance = next;
  if(a.posOffset){
    const o0 = stancePosOff(a.posOffset, prev), o1 = stancePosOff(a.posOffset, next);
    if(o0.x !== o1.x || o0.y !== o1.y){
      const p0 = local(o0.x, o0.y), p1 = local(o1.x, o1.y), dx = p1.x - p0.x, dy = p1.y - p0.y;
      if(a.home){ a.home.x += dx; a.home.y += dy; }
      if(a.skel && !a.busy){ a.skel.x += dx; a.skel.y += dy; }
      for(const pa of a.parts || []){
        if(pa.home){ pa.home.x += dx; pa.home.y += dy; }
        if(pa.skel && !a.busy){ pa.skel.x += dx; pa.skel.y += dy; }
      }
    }
  }
}
function monsterPos(i, n, slot, art, stance){
  // battletemplate slots carry the battle slot id; a summon / sparse wave uses its own slot, not its list index
  const f = STAGE.field, row = f && f.monster_slots && f.monster_slots[(S.wave || 1) - 1];
  const po = stancePosOff(art && art.position_stance_offset, stance);
  const s = row && ((slot != null && (row.find(r => r && r.id != null && +String(r.id).replace(/^\D+/, "") === +slot) || row[slot])) || row[i]);
  if(s){ const p = local(s.x + po.x, s.y + po.y); return {x:p.x, y:p.y, z:s.z, scale:(s.scale || 1) * p.k, slot:s.scale || 1, row:s}; }
  if(row && row.length && slot != null){   // a slot the template doesn't list (lab-forced summon): step past its last slot
    const last = row[row.length - 1], k = slot - row.length + 1, p = local(last.x + 150 * k + po.x, last.y + 60 * (k % 2 ? 1 : -1) + po.y);
    return {x:p.x, y:p.y, z:(last.z || -1000) - 100 * k, scale:(last.scale || 1) * p.k};
  }
  const ec = f ? f.enemy_center : [275, -125], spread = n >= 3 ? 210 : 250;
  const p = local(ec[0] + (i - (n - 1) / 2) * spread + po.x, ec[1] - (i % 2) * 18 + po.y);
  return {x:p.x, y:p.y, z:-1000 - (i % 2) * 200, scale:p.k};
}

async function ensureMonsterArt(scene, monsterId){
  let base = scene.monsters[monsterId];
  if(base !== undefined) return base;
  const P = scene._monP || (scene._monP = {});
  P[monsterId] = P[monsterId] || fetch("api/art/monster?id=" + encodeURIComponent(monsterId)).then(r => r.ok ? r.json() : null).catch(() => null);
  base = await P[monsterId];
  if(base) scene.monsters[monsterId] = base; else delete P[monsterId];
  return base;
}
function applyMonsterMeta(a, p, art, stance){
  // B72: battletemplate slot (offset_x / offset_y move HP bar) and touch radius (scale_grade)
  a.slotRow = p.row || null; a.touchR = TOUCH_R[art.scale_grade] || 75; a.scaleGrade = art.scale_grade || ""; a.grade = art.grade || "";
  a.hpbarOffset = art.hpbar_stance_offset || null;
  a.posOffset = art.position_stance_offset || null;
  a.stance = stance; a.cmdsets = art.cmdsets || []; a.hdAct = !!art.half_death_act;
}
function attachMonsterParts(v, a, m, art, p, zoom, stance, isOk){
  a.slotScale = (p.slot || 1) * zoom;
  a.parts = [];                     // B85: srmd parts (Luscus' head + weapon arm), see SpineView.draw
  const anim = `${stance}_idle`;
  const partsP = Promise.all((art.parts || []).map(async pt => {
    try{
      const pa = await v.actor(pt.model, {kind:"part", x:p.x, y:p.y, z:p.z, scale:(art.scale || 1) * p.scale * zoom, anim, guard:isOk});
      if(!pa || !isOk()){ if(pa) v.remove(pa); return false; }
      pa.master = a; pa.partZ = pt.z || 0; pa.uid = m.uid + "#" + pt.model; a.parts.push(pa);
      if(a.removed) v.remove(pa);
      return true;
    }catch(e){ console.warn("[scene] part", pt.model, "failed:", e); return true; }
  }));
  applyMonsterMeta(a, p, art, stance);
  return partsP;
}
function monsterArtFor(scene, monsterId, modelId){
  const base = scene && scene.monsters && scene.monsters[monsterId];
  if(!base) return base;
  if(modelId && base.alt_models && base.alt_models[modelId]) return base.alt_models[modelId];
  return base;
}
async function swapMonsterModel(uid, d){
  const v = STAGE.view, scene = ART.scene;
  if(!v || !scene || !S) return;
  const alive = S.monsters.filter(m => m.alive || m.half_dead || PENDING_KILL.has(m.uid));
  const idx = alive.findIndex(m => m.uid === uid);
  const m = idx >= 0 ? alive[idx] : S.monsters.find(x => x.uid === uid);
  if(!m) return;
  await ensureMonsterArt(scene, m.monster_id);
  const art = monsterArtFor(scene, m.monster_id, d.model_id || m.model_id);
  if(!art || !art.model) return;
  const cur = STAGE.units[uid];
  const newStance = d.stance || m.stance || "normal";
  const newSkin = d.skin || m.skin || "default";
  const newCmdset = d.cmdset != null ? d.cmdset : m.cmdset;
  if(cur && cur !== "loading" && cur.path === art.model){
    setMonsterStance(cur, newStance);
    if(newCmdset && cur.cmdset !== newCmdset) await pushCmdSet(cur, newCmdset);
    if(newSkin !== (cur.skin || "default")) applySkin(cur, newSkin);
    idleOf(cur);
    return;
  }
  const dg = DIRECT_GEN, sg = STAGE.gen;
  const ok = () => dg === DIRECT_GEN && sg === STAGE.gen && STAGE.view === v;
  const skelP = v.skeletonData(art.model).catch(() => null);
  const oldStance = d.stance_from || (cur && cur !== "loading" && cur.stance) || "normal";
  const toCmd = `${oldStance}_model_transform_to_${newStance}`;
  if(cur && cur !== "loading" && !cur.removed && !INSTANT() && cur.dir && cur.dir.srmd && cur.dir.srmd.command && cur.dir.srmd.command[toCmd]){
    cur.busy = true;
    try{ await FX.run(cur, toCmd, dctx()); }catch(e){ console.warn("[scene] transform out failed:", e); }
    if(ok()) cur.busy = false;
  }
  await skelP;
  if(!ok()) return;
  const tones = (STAGE.field && STAGE.field.tones) || {};
  const p = monsterPos(Math.max(0, idx), Math.max(1, alive.length), m.slot, art, newStance), zoom = art.ignore_cam ? 1 : camZoom();
  const a = await v.actor(art.model, {uid:m.uid, kind:"monster", x:p.x, y:p.y, z:p.z, scale:(art.scale || 1) * p.scale * zoom,
    anim:`${newStance}_idle`, tint:soften(tone(tones.mon_tone), .6), skin:newSkin, guard:ok});
  if(!a || !ok()){ if(a) v.remove(a); return; }
  const partsP = attachMonsterParts(v, a, m, art, p, zoom, newStance, ok);
  const [dir, partOk] = await Promise.all([FX.attach(a, art.id, "monster"), partsP]);
  if(partOk.some(x => !x) || !ok()){ v.remove(a); return; }
  a.deathFx = dir.srmd.death_effect_name; a.deathBone = dir.srmd.death_effect_bone || "target";
  if(newCmdset) await pushCmdSet(a, newCmdset);
  if(!ok()){ v.remove(a); return; }
  const prev = STAGE.units[uid];
  if(prev && prev !== "loading" && prev !== a) v.remove(prev);
  STAGE.units[uid] = a;
  syncUnitSystemFx();
  const endCmd = `${newStance}_model_transform_end`;
  if(!INSTANT() && dir.srmd && dir.srmd.command && dir.srmd.command[endCmd]){
    a.busy = true;
    try{ await FX.run(a, endCmd, dctx()); }catch(e){ console.warn("[scene] transform in failed:", e); }
    if(ok()) a.busy = false;
  }
  if(ok() && !a.removed && !a.dead) idleOf(a);
}
async function syncUnits(first){
  if(!ART.ok || !ART.scene || !S) return;
  if(STAGE.lite && typeof STAGE_LITE !== "undefined") return STAGE_LITE.sync(ART.scene, S, !!first);
  const scene = ART.scene, gen = STAGE.gen, stale = () => ART.scene !== scene || STAGE.gen !== gen;   // a rebuild started meanwhile
  const v = STAGE.view, f = STAGE.field || {}, tones = f.tones || {};
  const want = new Set(), jobs = [], loaded = [];
  const hasIdleFx = (dir, cn) => { const c = dir && dir.srmd && dir.srmd.command && dir.srmd.command[cn]; return !!(c && ((c.effect && c.effect.length) || (c.effect_event && c.effect_event.length))); };
  for(const [i, m] of partyOrder(S.members).entries()){
    want.add(m.uid);
    const curM = STAGE.units[m.uid];
    if(curM){
      if(curM !== "loading"){
        const wasCol = !!curM.collapsed, wantCol = !!m.collapsed;
        curM.collapsed = wantCol;
        if(!S.result && (curM.outcome || /^(victory|death)(_ready)?$/.test(actorTrackAnim(curM)))){
          curM.outcome = null;
          if(!curM.busy) idleOf(curM);
        } else if(wasCol !== wantCol && !curM.busy && !curM.outcome){
          idleOf(curM);
        }
      }
      continue;
    }
    const art = scene.members[m.uid]; if(!art || !art.model) continue;
    STAGE.units[m.uid] = "loading";
    // U153: every unit loads at the same time (was one after another, ~2-3 s each) and one model that fails no
    // longer stops the others
    jobs.push((async () => { try{
        const p = memberPos(i), zoom = art.ignore_cam ? 1 : camZoom();
        // the game's resting pose is "idle"; "b_idle" (weapon out) is only used while a card is held
        const a = await v.actor(art.model, {uid:m.uid, kind:"member", x:p.x, y:p.y, z:p.z, scale:(art.scale || 1) * p.scale * zoom,
          anim:"idle", tint:soften(tone(tones.char_tone), .6), randomStart:true, guard:() => !stale()});
        if(!a || stale()) return null;
        a.slotScale = (p.slot || 1) * zoom;
        await FX.attach(a, art.id, "member");
        // U65: warm ALL of the unit's command effects (the game loads them with the stage), one unit after another, plus the
        // shared public_preset effects (buff / debuff / heal) once
        loaded.push(a);
        if(stale()){ v.remove(a); return null; }
        a.collapsed = !!m.collapsed;
        STAGE.units[m.uid] = a;
        if(a.collapsed || hasIdleFx(a.dir, "idle")) idleOf(a);
    }catch(e){ console.warn("[scene] member", m.uid, art.model, "failed:", e); if(!stale() && STAGE.units[m.uid] === "loading") delete STAGE.units[m.uid]; } })());
  }
  const alive = S.monsters;
  for(const [i, m] of alive.entries()){
    want.add(m.uid);
    const cur = STAGE.units[m.uid];
    const wantArt = monsterArtFor(scene, m.monster_id, m.model_id);
    const down = !!(m.half_dead === "half_death" && m.hp <= 0);
    // Data-driven phase model change (monster_pattern.change_link_model_define_id): swap actor if model changed
    let swapped = false;
    if(cur && cur !== "loading" && wantArt && wantArt.model && cur.path !== wantArt.model){
      v.remove(cur); delete STAGE.units[m.uid]; swapped = true;
    } else if(cur && cur !== "loading"){
      if(m.cmdset && cur.cmdset !== m.cmdset) pushCmdSet(cur, m.cmdset);
      if((m.stance || "normal") !== (cur.stance || "normal")){ setMonsterStance(cur, m.stance || "normal"); if(!cur.busy && !cur.down) idleOf(cur); }
      const wantBroken = !!m.broken;
      if(wantBroken !== !!cur.broken){ cur.broken = wantBroken; if(!cur.busy && !cur.down && !cur.dead) idleOf(cur); }
      if(down !== !!cur.down) halfDeathPose(cur, down);
      if((m.skin || "default") !== (cur.skin || "default")) applySkin(cur, m.skin);   // B223: phase change skin
    }
    if(STAGE.units[m.uid]) continue;
    STAGE.units[m.uid] = "loading";
    jobs.push((async () => { try{
      if(scene.monsters[m.monster_id] === undefined){
        await ensureMonsterArt(scene, m.monster_id);
        if(stale()) return null;
      }
      const art = monsterArtFor(scene, m.monster_id, m.model_id);
      if(!art || !art.model){ if(STAGE.units[m.uid] === "loading") delete STAGE.units[m.uid]; return null; }
        const p = monsterPos(i, alive.length, m.slot, art, m.stance), zoom = art.ignore_cam ? 1 : camZoom();
        const stAnim = (m.stance || "normal") + "_idle";
        const a = await v.actor(art.model, {uid:m.uid, kind:"monster", x:p.x, y:p.y, z:p.z, scale:(art.scale || 1) * p.scale * zoom,
          anim:stAnim, tint:soften(tone(tones.mon_tone), .6), randomStart:true, skin:m.skin, guard:() => !stale()});
        if(!a || stale()){ if(a) v.remove(a); return null; }
        const partsP = attachMonsterParts(v, a, m, art, p, zoom, m.stance || "normal", () => !stale());
        const [dir, partOk] = await Promise.all([FX.attach(a, art.id, "monster"), partsP]);
        if(partOk.some(ok => !ok) || stale()){ v.remove(a); return null; }
        loaded.push(a);
        if(stale()){ v.remove(a); return null; }
        a.deathFx = dir.srmd.death_effect_name; a.deathBone = dir.srmd.death_effect_bone || "target";
        if(m.cmdset) await pushCmdSet(a, m.cmdset);
        if(stale()){ v.remove(a); return null; }
        a.broken = !!m.broken;
        STAGE.units[m.uid] = a;
        const en = stanceName(a, "enter");
        if(down) halfDeathPose(a, true, true);
        else if(!first && !swapped && dir.srmd.command[en]){
          const dg = typeof DIRECT_GEN !== "undefined" ? DIRECT_GEN : 0;
          FX.run(a, en, dctx()).then(() => { if((typeof DIRECT_GEN === "undefined" || dg === DIRECT_GEN) && !stale() && !a.removed && !a.dead && !a.busy && !a.down) idleOf(a); });
        }
        else if(a.broken || a.stance !== "normal" || swapped || hasIdleFx(dir, stAnim)) idleOf(a);
        // comatose (EV-125) stays on the field hidden; a unit whose death is still queued in this step stays alive until its
        // kill event plays (B41: a wave killed as it enters)
        if(!m.alive && !m.half_dead && !PENDING_KILL.has(m.uid)){ a.visible = false; a.dead = true; }
    }catch(e){ console.warn("[scene] monster", m.uid, m.monster_id, "failed:", e); if(!stale() && STAGE.units[m.uid] === "loading") delete STAGE.units[m.uid]; } })());
  }
  await Promise.all(jobs);
  if(stale()) return;
  // U65: then warm ALL of each unit's command effects, one unit after another (after every model is up, so they
  // do not hold the browser's few connections while the units are still loading)
  if(loaded.length && !first) setTimeout(() => loaded.reduce((p, a) => p.then(() => a.removed ? null : prefetchUnit(a)), Promise.resolve()), 300);
  for(const [uid, a] of Object.entries(STAGE.units)){
    if(!want.has(uid) && a && a !== "loading"){
      if(a.dead && a.visible !== false) a.removeLater = true; else v.remove(a);   // let the death finish
      delete STAGE.units[uid];
    }
  }
  syncUnitSystemFx();
  return loaded;
}

function stageCssSize(){
  if(STAGE.view) return STAGE.view.cssSize();
  if(typeof HAND !== "undefined" && HAND.state && HAND.state.bw > 0 && HAND.state.bh > 0) return [HAND.state.bw, HAND.state.bh];
  const b = STAGE._boardEl || (STAGE._boardEl = $("#board"));
  if(b && b.clientWidth > 0 && b.clientHeight > 0) return [b.clientWidth, b.clientHeight];
  const c = STAGE._stageEl || (STAGE._stageEl = $("#stage"));
  return c ? [c.clientWidth, c.clientHeight] : [1280, 720];
}
function layoutCamera(){
  const [sw, sh] = stageCssSize(), aspect = Math.max(.6, sw / Math.max(1, sh));
  const C = STAGE.center;
  // The game shows the 1280x720 design view (wider screens up to 1580) centred on the map origin (game_map
  // field_root at the design centre, SystemNode focus_node / camera_root, EV-146) and letterboxes the rest:
  // narrower boards get bars top and bottom, wider than 1580 bars at the sides. No offset: the map origin is
  // the screen centre.
  const dw = Math.min(1580, Math.max(1280, 720 * aspect)), h = Math.max(720, dw / aspect), w = h * aspect;
  // B75 (U99 "part of floor missing"): no permanent bars on the lab board -- the map reaches past the 720-high
  // design view -- except during full-screen cutscenes / cut-ins so 16:9 art stays cleanly framed with the panel open
  const hasScr = v => !!(v && v.actors.some(a => a.screen && a.visible !== false && !a.removed));
  const B = STAGE._boardEl || (STAGE._boardEl = $("#board"));
  const cutBars = (B && B.classList.contains("cutting")) || (EXCL.n > 0 && (hasScr(STAGE.view) || hasScr(STAGE.over)));
  STAGE.cam = {x:C[0] - w / 2, y:C[1] - h / 2, w, h, design:{w:dw, h:720}, bars:cutBars};
}
function toScreen(x, y){
  const [sw, sh] = stageCssSize(), cam = STAGE.cam;
  return [(x - cam.x) / cam.w * sw, (1 - (y - cam.y) / cam.h) * sh];
}
function unitBox(uid){
  if(STAGE.lite && typeof STAGE_LITE !== "undefined") return STAGE_LITE.unitBox(uid);
  const a = STAGE.units[uid], [sw, sh] = stageCssSize();
  if(a && a !== "loading"){
    const cam = STAGE.cam, px = sw / cam.w, py = sh / cam.h;
    const sc = Math.abs(a.skel.scaleY), w = (a.data.width || 200) * sc, h = (a.data.height || 300) * sc;
    const x0 = (a.skel.x - w * .32 - cam.x) * px, y0 = (1 - (a.skel.y + h * .92 - cam.y) / cam.h) * sh;
    const x1 = (a.skel.x + w * .32 - cam.x) * px, y1 = (1 - (a.skel.y - cam.y) / cam.h) * sh;
    const o = a._box || (a._box = {});
    o.x = x0; o.y = y0; o.w = x1 - x0; o.h = y1 - y0; o.cx = (x0 + x1) / 2; o.top = y0; o.bottom = y1;
    // B72 (EV-207): the model's own bones. TARGET = aim / touch centre (getTargetBonePosition); hpbar + the slot's
    // offset_x / offset_y x the model scale = the HP bar (EntityEnemy.updateHudPosition)
    const tb = a.skel.findBone("target"), hb = a.skel.findBone("hpbar");
    if(tb){ o.tx = (tb.worldX - cam.x) * px; o.ty = (1 - (tb.worldY - cam.y) / cam.h) * sh; o.R = (a.touchR || 75) * px; }
    else { o.tx = undefined; o.ty = undefined; o.R = undefined; }
    if(hb){
      const r = a.slotRow || {}, ho = (a.hpbarOffset && a.hpbarOffset[a.stance || "normal"]) || {};
      o.hx = (hb.worldX + ((r.offset_x || 0) + (ho.x || 0)) * sc - cam.x) * px;
      o.hy = (1 - (hb.worldY + ((r.offset_y || 0) + (ho.y || 0)) * sc - cam.y) / cam.h) * sh;
    } else { o.hx = undefined; o.hy = undefined; }
    return o;
  }
  // no art: fixed anchors so the HUD still works
  const mons = hudMonsters(), isM = mons.some(m => m.uid === uid);
  const list = isM ? mons : (S ? S.members : []), i = Math.max(0, list.findIndex(m => m.uid === uid)), n = list.length || 1;
  const cx = isM ? sw * (0.62 + 0.26 * (n > 1 ? i / (n - 1) : .5)) : sw * (0.15 + 0.09 * i);
  const top = sh * .28, bottom = sh * .68;
  return {x:cx - 60, y:top, w:120, h:bottom - top, cx, top, bottom};
}

// ---------------- End Turn button: the game's button art + effect/turn_end_button (on / off / off_to_on / on_to_off) ----------------
const ET = {view:null, a:null, on:null};
async function initEndTurnArt(liteOnly = false){
  const b = $("#endturn"), u = n => img(`img/${n}.sct`);
  b.classList.remove("fx");
  if(liteOnly || STAGE.lite){
    ET.view = null; ET.a = null; ET.on = null;
    b.innerHTML = `<img class="bt" src="${u("btn_turn_over_touch")}"><img class="btd" src="${u("btn_turn_over_touch_dis")}">`
                + `<img class="btp" src="${u("btn_turn_over_touch_p")}">`;
    b.classList.add("art");
    return;
  }
  b.innerHTML = `<img class="bt" src="${u("btn_turn_over_touch")}"><img class="btd" src="${u("btn_turn_over_touch_dis")}">`
              + `<img class="btp" src="${u("btn_turn_over_touch_p")}"><canvas id="etfx"></canvas>`;
  b.classList.add("art");
  try{
    ET.view = new SpineView($("#etfx"), {antialias:false, stencil:false});
    ET.a = await ET.view.actor("effect/turn_end_button", {anim:"off", loop:true});
    ET.on = false;
    b.classList.add("fx");
  }catch(e){ console.error(e); ET.view = null; }
}
function endTurnReady(){ return !!S && !S.result && !busy(); }
function drawEndTurn(dt){
  if(!ET.view || !ET.a) return;
  const on = endTurnReady();
  if(on !== ET.on){
    ET.on = on;
    ET.a.state.setAnimation(0, on ? "off_to_on" : "on_to_off", false);
    ET.a.state.addAnimation(0, on ? "on" : "off", true, 0);
  }
  // world units = pixels of the 156 px touch button the effect is laid out on; the canvas is 1.5x the button
  const [ew, eh] = ET.view.cssSize(), k = (ew / 1.5) / 156 || 1, w = ew / k, h = eh / k;
  ET.view.draw({x:-w / 2, y:-h / 2, w, h}, dt);
}

function anyDialogOpen(){
  if(!STAGE._dialogs) STAGE._dialogs = document.getElementsByTagName("dialog");
  const ds = STAGE._dialogs;
  for(let i = 0; i < ds.length; i++) if(ds[i].open) return true;
  return false;
}
function frame(now){
  if(document.hidden){ STAGE.last = now; requestAnimationFrame(frame); return; }
  const stageDlg = STAGE._stageDlg || (STAGE._stageDlg = document.getElementById("stageDlg"));
  const stageDlgOpen = !!(stageDlg && stageDlg.open);
  const handMoved = !stageDlgOpen && typeof HAND !== "undefined" && HAND.step ? HAND.step(now) : false;
  const gap = now - (STAGE.last || 0);
  const modalOpen = !busy() && anyDialogOpen();
  if(STAGE.last && gap < (modalOpen ? 100 : 15.2)){
    // On high-refresh (>60 Hz) displays throttle heavy #stage redraw to ~60fps,
    // while keeping card-attached canvases locked to hand transforms every rAF (0px lag).
    if(!modalOpen && ART.ok && STAGE.view && !stageDlgOpen && (handMoved || STAGE.cardActor || STAGE.faceClear || sel)){
      if(sel && sel.needs_target && typeof drawAim === "function") drawAim(0);
      drawCardFace(0);
      drawCardFx(0);
      if(typeof LINKFX !== "undefined") LINKFX.draw(0);
      drawGlow(0);
    } else if(!modalOpen && (!ART.ok || STAGE.lite) && sel && sel.needs_target && typeof drawAim === "function"){
      drawAim(0);
    }
    requestAnimationFrame(frame);
    return;
  }
  const dt0 = Math.min(0.05, gap / 1000); STAGE.last = now;
  const scaledDt = dt0 * (INSTANT() ? 1 : SPEED());
  const dt = STAGE.lite ? scaledDt : FX.step(scaledDt);   // game clock: slow motion, timers, effects, camera shakes (B7 speed)
  // The stage picker covers the battlefield; keep the game clock moving but do not redraw its GPU canvases.
  if(stageDlgOpen){ requestAnimationFrame(frame); return; }
  let liteMoved = false;
  if(STAGE.lite){
    if(typeof STAGE_LITE !== "undefined") liteMoved = !!STAGE_LITE.tick();
    if(typeof LINKFX !== "undefined") LINKFX.draw(dt);
  } else if(ART.ok && STAGE.view){
    layoutCamera();
    const pfxStaged = typeof PFX !== "undefined" && PFX.beginStage && PFX.beginStage(STAGE.view);
    try { STAGE.view.draw(FX.camApply(STAGE.cam), dt, STAGE.cam); }
    finally { if(pfxStaged) PFX.endStage(STAGE.view); }
    drawOverlay(dt);
    drawCardFace(dt);
    drawEndTurn(scaledDt);
    drawCardFx(dt);
    if(typeof LINKFX !== "undefined") LINKFX.draw(dt);   // B110 Linked card lines (shared #cardglow or 2D fallback)
    drawGlow(dt);
  }
  if(typeof drawAim === "function") drawAim(dt0);
  if(!STAGE.lite || liteMoved || typeof HUD_METRICS_DIRTY === "undefined" || HUD_METRICS_DIRTY) placeHud();
  requestAnimationFrame(frame);
}
