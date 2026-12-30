// B39 (U80 "copy enemy hp, break bar and weakness icon from game"): each enemy's bars are the game's own
// wnd/game_mob_hp.csb, driven live from the local install layout:
//   HP          n_hp_bar/n_default: progress_bar (+ progress_bar_dec trailing behind) = hp / max, hp_label = hp;
//               shield > 0 -> n_progress_bg_shield (blue frame) + n_shield (icon + text_shield_count)
//   break bar   setEgoField(cur, max) L2193: n_ego_field only when max > 0, percent cur / max, max - 1 rulers evenly
//               spaced (refreshRulers colours the ones inside the fill); setEgos L2373: progress_bar_ego_field texture
//               img/hud_progress_<ego res>
//   broken      updateEgoBreakGauge L751: ego_cur 0 -> n_vulnerable (the big bar) instead of n_default;
//               switchToEgoBreak -> icon_monster_ego.setBreak (n_ego_break on, n_monster_ego off)
//   weakness    icon_monster_ego.js setData: icon_ego / icon_ego_on = img/icon_monster_<res>, glow_ego_on =
//               img/glow_monster_<res>, icon_ego_eff / icon_ego_off = img/icon_<res>; setOn (glow) / setOff
//               -- the lab lights it while a held card's ego matches the weakness (the engine's own test)
// The lab keeps its own intent / countdown art (right above the bar) and status chips (under it): one compact column per
// enemy, scaled together so neighbours never overlap (B59, U94 / B48; placeHud --fit).
const MOBHUD = (() => {
  // B72 (EV-207): BattleUnitLayout.loadMonster picks the csb by grade: GRADE_BOSS game_mob_hp_boss (204 px bar, hp_infinity
  // "∞" text), else game_mob_hp; box = the bars' area in design px, csb origin at (OX, OY from top)
  const KIND = {
    mob:  {csb: "wnd/game_mob_hp.csb", BW: 236, BH: 78, OX: 118, OY: 46, trim: [27, 47, 34]},
    boss: {csb: "wnd/game_mob_hp_boss.csb", BW: 300, BH: 84, OX: 150, OY: 50, trim: [27, 38, 38]}};
  const kindOf = uid => {
    const a = typeof STAGE !== "undefined" && STAGE.units && STAGE.units[uid];
    if(a && a.grade) return a.grade === "GRADE_BOSS" ? KIND.boss : KIND.mob;
    const m = typeof S !== "undefined" && S && (S.monsters || []).find(x => x.uid === uid);
    return m && m.grade === "GRADE_BOSS" ? KIND.boss : KIND.mob;
  };
  const HIDE = ["n_warning", "n_buff", "n_notice_top", "n_notice_btm", "n_key_shortcut", "icon_warning", "n_mark",
    "n_mark_over", "n_marker", "bounding_box", "progress_bar_pain", "progress_bar_inc", "progress_bar_multi_1", "progress_bar_multi_2",
    "progress_bar_vulnerable_pain", "progress_bar_vulnerable_inc", "progress_bar_vulnerable_multi_1",
    "progress_bar_vulnerable_multi_2", "preview_glow", "icon_shield_preview", "icon_shield_broken",
    "progress_bar_ego_field_inc", "progress_bar_ego_field_dec", "n_fx_back", "n_fx_front"];
  const cache = new Map();                          // uid -> {box, w, last}
  const q = (root, name) => {
    if(!root) return null;
    let m = root._q;
    if(!m) m = root._q = new Map();
    let el = m.get(name);
    if(el === undefined){ el = root.querySelector(`[data-name="${name}"]`) || null; m.set(name, el); }
    return el;
  };
  const show = (el, on) => { if(el) el.style.display = on ? "" : "none"; };
  const k = () => { const b = document.getElementById("board"); return Math.max(.8, Math.min(1.5, (b ? b.clientHeight : 720) / 720)); };
  let building = new Map();
  async function make(uid){
    const K = kindOf(uid), {BW, BH, OX, OY} = K;
    const box = document.createElement("div"); box.className = "mhp-in";
    Object.assign(box.style, {position: "absolute", left: "0", top: "0", width: BW + "px", height: BH + "px", transformOrigin: "0 0"});
    const w = await CSB.build(K.csb); await w.ready;
    const st = w.stage; st.style.left = OX + "px"; st.style.top = (OY - w.H) + "px";
    box.appendChild(st);
    for(const n of HIDE) for(const el of st.querySelectorAll(`[data-name="${n}"]`)) el.style.display = "none";
    const e = {box, w, st, rulers: [], last: {}, K};
    const ruler = q(st, "ruler"); if(ruler){ ruler.style.display = "none"; e.ruler = ruler; }
    for(const n of ["progress_bar_dec", "progress_bar_vulnerable_dec"]){ const el = q(st, n); if(el) el.style.transition = "clip-path .45s ease-out .25s"; }
    for(const n of ["progress_bar", "progress_bar_vulnerable", "progress_bar_ego_field"]){ const el = q(st, n); if(el) el.style.transition = "clip-path .12s linear"; }
    cache.set(uid, e); return e;
  }
  function rulers(e, max, cur){
    const bar = q(e.st, "progress_bar_ego_field"); if(!bar || !e.ruler) return;
    const n = Math.max(0, Math.round(max) - 1);
    while(e.rulers.length > n) e.rulers.pop().remove();
    while(e.rulers.length < n){ const r = e.ruler.cloneNode(true); r.style.display = ""; e.ruler.parentNode.appendChild(r); e.rulers.push(r); }
    const bw = parseFloat(bar.style.width) || 126, bl = parseFloat(bar.style.left) || -bw / 2;
    e.rulers.forEach((r, i) => { r.style.left = (bl + bw * (i + 1) / max - 1) + "px";
      r.style.backgroundColor = cur > i + 1 ? "rgba(0,0,0,.55)" : "#fff"; });   // refreshRulers: inside the fill = dark
  }
  function drive(e, m, ctx){
    // B71: a LIMITLESS boss (Full-Scale Offensive) keeps a full bar like the target dummy and shows ∞
    const st = e.st, inf = !!m.limitless, dummy = ctx.dummy || inf, max = Math.max(1, m.max_hp), hp = dummy ? max : Math.max(0, m.hp);
    const pct = hp / max * 100, broken = !!m.broken || (m.tenacity_max > 0 && m.tenacity <= 0);
    show(q(st, "n_default"), !broken); show(q(st, "n_vulnerable"), broken);
    // damage preview (applyPV -> preview()): the main bar drops to what is left, the trailing bar marks the loss
    // B78 (U100 screenshots, battle_enemy_hud damageStart / startLimitlessRefill / setHPLabel): a LIMITLESS boss previews
    // a hit as an all-white bar with "-N" in place of the ∞ (damage_overlay), and a real hit drops its bars to 0
    // (_limitless_anim_ratio = 0, the grey back shows) and refills them 0 -> 100 % in 0.5 s
    const ipv = inf && e.pv > 0;
    const lost = ipv ? max : !dummy && e.pv > 0 ? Math.min(hp, e.pv) : 0;
    const [mainN, decN] = broken ? ["progress_bar_vulnerable", "progress_bar_vulnerable_dec"] : ["progress_bar", "progress_bar_dec"];
    const dt = +m.damage_taken || 0;
    if(inf && e.last.dt != null && dt > e.last.dt){
      clearTimeout(e.refill); e.refilling = true;
      for(const n of [mainN, decN]){ const el = q(st, n); if(el){ el.style.transition = "none"; CSB.setPercent(el, 0); } }
      e.refill = setTimeout(() => { e.refilling = false;
        for(const n of [mainN, decN]){ const el = q(st, n); if(el){ el.style.transition = "clip-path .5s linear"; CSB.setPercent(el, 100); } } }, 450);
    }
    e.last.dt = dt;
    if(!(e.refilling && !ipv)){
      CSB.setPercent(q(st, mainN), (hp - lost) / max * 100); CSB.setPercent(q(st, decN), pct);
      const dec = q(st, decN); if(dec){ dec.classList.toggle("mh-pv", lost > 0); if(lost > 0) dec.style.transition = "none"; else dec.style.transition = "clip-path .45s ease-out .25s"; }
    }
    const lab = q(st, "hp_label"), hinf = q(st, "hp_infinity");
    // the boss csb's own "∞" text (hp_infinity) for a LIMITLESS boss (B72); else hp_label
    if(hinf){ show(hinf, inf && !ipv); if(lab) show(lab, !inf || ipv); }
    if(lab){ lab.textContent = ipv ? `-${e.pv}` : inf ? "∞" : dummy ? String(m.damage_taken || 0) : String(m.hp);   // dummy (U81): total damage taken
      lab.classList.toggle("mh-ipv", ipv); }
    const sh = m.shield > 0;
    show(q(st, "n_progress_bg_shield"), sh); show(q(st, "n_shield"), sh);
    const sc = q(st, "text_shield_count"); if(sc) sc.textContent = sh ? String(m.shield) : "";
    // break bar (Tenacity = the game's ego field)
    const ef = q(st, "n_ego_field"), tm = +m.tenacity_max || 0;
    show(ef, tm > 0);
    const w0 = (m.weak || [])[0], res = w0 && w0.res;
    if(tm > 0){
      const bar = q(st, "progress_bar_ego_field");
      if(bar && res && e.last.res !== res) CSB.paint(bar, `img/hud_progress_${res}.sct`, null);
      CSB.setPercent(bar, Math.max(0, Math.min(1, (+m.tenacity || 0) / tm)) * 100);
      rulers(e, tm, +m.tenacity || 0);
    }
    // weakness icon (nested icon_monster_ego.csb)
    const ne = q(st, "n_ego"); show(ne, !!res);
    if(res && e.last.res !== res){
      for(const [n, p] of [["icon_ego", `img/icon_monster_${res}.sct`], ["icon_ego_on", `img/icon_monster_${res}.sct`], ["glow_ego_on", `img/glow_monster_${res}.sct`]]){
        const el = q(ne, n); if(el) CSB.paint(el, p, null); }
      const offPath = res === "ego_all" ? "img/icon_monster_ego_all.sct" : `img/icon_${res}.sct`;
      const offH = q(ne, "icon_ego_off"); const offC = offH && offH.querySelector('[data-name="*icon_ego"]'); if(offC) CSB.paint(offC, offPath, null);
      show(q(ne, "icon_ego_eff"), false);
      const ib = ne && ne.querySelector('[data-name="n_ego_break"]'); if(ib) ib.style.display = "none";
    }
    if(res){
      show(q(ne, "n_ego_break"), broken); show(q(ne, "n_monster_ego"), !broken);
      const on = !broken && ctx.held && (ctx.held === "EGO_ALL" || (m.weak || []).some(w => w.ego === ctx.held || w.ego === "EGO_ALL"));
      show(q(ne, "icon_ego_eff"), false);
      for(const n of ["icon_ego_on", "glow_ego_on"]) show(q(ne, n), on);
      const g = q(ne, "glow_ego_on"); if(g) g.classList.toggle("mh-pulse", !!on);
      const io = q(ne, "icon_ego_on"); if(io) io.classList.toggle("mh-pulse", !!on);
    }
    e.last.res = res;
    e.box.title = dummy ? `${m.name} · ${inf ? "infinite HP (cannot die)" : "target dummy"} · total damage taken ${m.damage_taken || 0}` : `${m.name} · HP ${m.hp}/${m.max_hp}${m.shield ? ` · Shield ${m.shield}` : ""}${tm ? ` · Tenacity ${+(+m.tenacity).toFixed(2)}/${tm}${broken ? " (BROKEN)" : ""}` : ""}${(m.weak || []).length ? ` · Weak: ${(m.weak || []).map(w => w.name).join(", ")}` : ""}`;
  }
  // The csbs live in one persistent layer (#mobhp) so their bars can animate; #hud (rebuilt by renderHud) only holds
  // .mhp placeholders that reserve the space in each enemy's flex row; place() lays each csb over its placeholder.
  function layer(){
    let L = document.getElementById("mobhp");
    if(!L){ L = document.createElement("div"); L.id = "mobhp"; const b = document.getElementById("board"); if(b) b.appendChild(L); }
    return L;
  }
  let lastCtx = {};
  function sync(monsters, ctx){
    lastCtx = ctx || {};
    const kk = k(), L = layer(), live = new Set();
    for(const m of monsters || []){
      const ph = document.querySelector(`#hud .mhp[data-uid="${m.uid}"]`); if(!ph) continue;
      live.add(m.uid);
      // B59 (U94, B48): the placeholder keeps the box size but its empty edges (design px: top 27, left 34, right 47 --
      // the visible bars + weakness icon span x 34..189, y 27..81) are given back so the cluster is only as wide as the bar
      let e = cache.get(m.uid);
      if(e && e.K !== kindOf(m.uid)){ if(e.refill){ clearTimeout(e.refill); e.refill = 0; } e.box.remove(); cache.delete(m.uid); e = null; }   // the unit's art (grade) arrived
      const K = e ? e.K : kindOf(m.uid);
      ph.style.width = (K.BW * kk) + "px"; ph.style.height = (K.BH * kk) + "px";
      ph.style.margin = `${(-K.trim[0] * kk).toFixed(1)}px ${(-K.trim[1] * kk).toFixed(1)}px 0 ${(-K.trim[2] * kk).toFixed(1)}px`;
      if(!e){ if(!building.has(m.uid)) building.set(m.uid, make(m.uid).then(() => { building.delete(m.uid); if(typeof renderHud === "function" && S) renderHud(); })
                                                         .catch(err => { building.delete(m.uid); console.warn("[mobhud] build", err); }));
              continue; }
      if(e.box.parentNode !== L) L.appendChild(e.box);
      e.m = m; try{ drive(e, m, lastCtx); }catch(err){ console.warn("[mobhud] drive", m.uid, err); }
    }
    for(const [uid, e] of [...cache]){
      if(!live.has(uid)){
        if(e.refill){ clearTimeout(e.refill); e.refill = 0; }
        if(e.box && e.box.parentNode) e.box.remove();
        cache.delete(uid);
      } else {
        if(e.vis !== true){ e.box.style.display = ""; e.vis = true; }
      }
    }
    if(typeof markHudDirty === "function") markHudDirty();
    place();
  }
  function setBoxPos(e, left, top, width){
    if(e.vis !== true){ e.box.style.display = ""; e.vis = true; }
    if(width > 0){
      const sc = (width / e.K.BW).toFixed(4);
      if(e.sc !== sc){ e.sc = sc; e.box.style.transform = `scale(${sc})`; }
    }
    const lx = left.toFixed(1) + "px", ly = top.toFixed(1) + "px";
    if(e.lx !== lx){ e.lx = lx; e.box.style.left = lx; }
    if(e.ly !== ly){ e.ly = ly; e.box.style.top = ly; }
  }
  function placeFast(posByUid){
    for(const [uid, e] of cache){
      const p = posByUid.get(uid);
      if(!p){ if(e.vis !== false){ e.box.style.display = "none"; e.vis = false; } continue; }
      setBoxPos(e, p[0], p[1], p[2]);
    }
  }
  function place(){
    const L = document.getElementById("mobhp"); if(!L) return;
    const lr = L.getBoundingClientRect();
    const rects = [];
    for(const [uid, e] of cache){
      const ph = document.querySelector(`#hud .mhp[data-uid="${uid}"]`);
      rects.push([e, ph ? ph.getBoundingClientRect() : null]);
    }
    for(const [e, r] of rects){
      if(!r){ if(e.vis !== false){ e.box.style.display = "none"; e.vis = false; } continue; }
      setBoxPos(e, r.left - lr.left, r.top - lr.top, r.width);
    }
  }
  function preview(uid, lost){
    const e = cache.get(uid); if(!e) return;
    const v = lost > 0 ? lost : 0; if((e.pv || 0) === v) return;
    e.pv = v; if(e.m) try{ drive(e, e.m, lastCtx); }catch(err){ console.warn("[mobhud] preview", err); }
  }
  return {sync, place, placeFast, preview, kindOf: uid => { const e = cache.get(uid); return e ? e.K : kindOf(uid); }};
})();
