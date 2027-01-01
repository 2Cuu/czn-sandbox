// ghud.js -- the battle HUD built from the game's own layout wnd/game_hud_bottom.csb (B35c, EV-173; user U77).
//
// The whole layout is built by csbui.js on a 1280x720 stage over the board (its LEFT / RIGHT groups stick to the board
// edges, CSB.fit); everything the lab does not drive is hidden (the layout file shows every widget at once). What it
// shows and how each layout node is wired at runtime (layouts read live from the local install):
//   n_draw_pile / n_discard_pile  pile buttons + counts (BattleUITopDeckUI); click = the lab's pile viewer
//   n_turn                        turn number (battle_stage_ui.js setTurnCount)
//   n_hand_count                  "<palegray>05</>/<gray>10</>", red #FF5878 once the hand is full (refreshHandCount)
//   n_energy(_bg)                 AP: the number (AP % 10) on hud_energy_bg; at 0 the grey n_empty digit and
//                                 hud_energy_bg_off (BattleUIEnergyUI.checkEmpty / setEnergyBG)
//   n_tactic_gauge                Ego Points: n_tp_gauge_1..7 filled in that order, a full cell n_on, the partial one
//                                 n_charge + gauge_charge.setPercent (BattleUIEpSkillStageUI.setGaugeWitoutAction);
//                                 text_tp_value = whole points
//   n_btn_skill_1..3 (btn_tp_skill.csb)  ego / partner skill slots (BattleUIEpSkillSlotUI): icon
//                                 tp_skill/battle_icon_tp_skill_<id>, side strip img/hud_skill_ego_<ego>, cost on
//                                 hud_bg_tp (hud_bg_tp_dis when not usable, _negative red when raised, _positive green
//                                 when lowered), dim + icon_tp_skill_type_awaken_dis when not usable, glow_usable when
//                                 it is; while a skill is selected its slot shows n_btn = the Cancel button
//                                 (TEXT ui_common_cancel)
// The lab keeps its own logic: clicks go to clickEgo / showPile, hover drives the damage preview and tooltips.
// A lab-only extra: the Exhausted / Used piles (the game has no HUD button for them) sit next to the draw pile.
"use strict";
const GHUD = (() => {
  const G = {win: null, ok: false, building: null, slots: [], gauges: [], tp: {}, txt: {}, last: null, temp: null};
  // [path from the stage] of the nodes the lab drives; everything else in the layout is hidden
  const KEEP = [["bottom", "bg"], ["bottom", "LEFT", "dim_tp"], ["bottom", "LEFT", "n_draw_pile"], ["bottom", "LEFT", "n_turn"],
                ["bottom", "LEFT", "n_tp_skill"], ["bottom", "RIGHT", "n_skew"], ["bottom", "CENTER", "n_energy_bg"],
                ["bottom", "CENTER", "n_energy"], ["bottom", "CENTER", "n_hand_count"]];
  const DROP = ["n_skill_info", "n_skill_info_center", "n_key_shortcut", "icon_draw_spark", "n_pos_sel", "gauge_inc", "n_preview"];
  const COL = {palegray: "#e4e4e4", gray: "#aaaaaa", full: "#ff5878", negative: "#ff5878", positive: "#599b58"};  // GameUIColor
  const child = (el, name) => el ? [...el.children].find(c => c.dataset.name === name) || null : null;
  const at = (root, path) => path.reduce((el, n) => child(el, n), root);
  const sub = (el, name) => el ? el.querySelector(`[data-name="${CSS.escape(name)}"]`) : null;
  const show = (el, on) => { if(el) el.style.display = on ? "" : "none"; };

  function prune(stage){
    const keep = KEEP.map(p => at(stage, p)).filter(Boolean);
    const walk = el => { for(const c of [...el.children]){
      if(keep.includes(c)) continue;
      if(keep.some(k => c.contains(k))) walk(c); else c.style.display = "none"; } };
    walk(stage);
    for(const n of DROP) for(const el of stage.querySelectorAll(`[data-name="${n}"]`)) el.style.display = "none";
  }
  function setText(el, html){ if(el) el.innerHTML = html; }
  function slotParts(r){
    return {root: r, empty: sub(r, "n_empty"), skill: sub(r, "n_skill"), btn: sub(r, "n_btn"), icon: sub(r, "*icon_tp_skill"),
            deco: sub(r, "deco_ego"), dim: sub(r, "dim"), glow: sub(r, "glow_usable"), awaken: sub(r, "icon_type_awaken"),
            cost: sub(r, "text_tp_value"), bgtp: sub(r, "bg_tp"), touch: sub(r, "btn_touch"), cancel: sub(r, "btn_skill_cancel"),
            use: sub(r, "text_use"), glowBtn: sub(r, "glow_btn"), close: sub(r, "btn_close_info")};
  }
  async function init(){
    if(G.building) return G.building;
    G.building = (async () => {
      const host = document.getElementById("ghud"); if(!host || typeof CSB === "undefined") return false;
      CSB.fontOf("font/number.ttf"); CSB.fontOf("font/number_notice.ttf");      // the AP digit and the pile counts
      let win;
      try{ win = await CSB.build("wnd/game_hud_bottom.csb"); await win.ready; }
      catch(e){ console.warn("[ghud] game HUD layout unavailable, keeping the lab HUD:", e); return false; }
      host.innerHTML = ""; host.appendChild(win.stage); G.win = win; prune(win.stage);
      const st = win.stage;
      // piles
      G.draw = at(st, ["bottom", "LEFT", "n_draw_pile"]); G.disc = sub(at(st, ["bottom", "RIGHT", "n_skew"]), "n_discard_pile");
      for(const [pile, k, tip] of [[G.draw, "draw", "Draw pile"], [G.disc, "graveyard", "Graveyard (discard pile)"]]){
        const b = child(pile, "btn"); if(!b) continue;
        b.title = tip; b.onclick = ev => { ev.stopPropagation(); if(typeof showPile === "function") showPile(k); };
        b.onpointerdown = () => CSB.setButton(b, "pressed"); b.onpointerup = b.onpointerleave = () => CSB.setButton(b, "normal");
      }
      // lab-only Exhausted / Used piles beside the draw pile (game icons img/icon_exhausted, img/icon_discard)
      const extra = document.createElement("div"); extra.className = "gx-piles";
      extra.innerHTML = `<div class="gx-pile" data-k="exhaust" title="Exhausted"><img src="${CSB.imgUrl("img/icon_exhausted.sct")}" draggable="false"><b></b></div>
        <div class="gx-pile" data-k="used" title="Used this turn — not drawable or reshuffled; goes to the graveyard at turn end"><img src="${CSB.imgUrl("img/icon_discard.sct")}" draggable="false"><b></b></div>`;
      for(const el of extra.querySelectorAll(".gx-pile")) el.onclick = ev => { ev.stopPropagation(); if(typeof showPile === "function") showPile(el.dataset.k); };
      if(G.draw) G.draw.appendChild(extra); G.extra = extra;
      // turn, AP, hand count
      G.turn = sub(at(st, ["bottom", "LEFT", "n_turn"]), "text_turn_count");
      const en = at(st, ["bottom", "CENTER", "n_energy"]);
      G.enNormal = child(en, "n_normal"); G.enEmpty = child(en, "n_empty");
      G.enText = sub(G.enNormal, "text_energy_count"); G.enTextEmpty = sub(G.enEmpty, "text_energy_count_empty");
      if(G.enText){ G.enText.innerHTML = `<div class="gx-ap"></div>`; G.apEl = G.enText.firstChild; }
      if(G.enTextEmpty){ G.enTextEmpty.innerHTML = `<div class="gx-ap empty">0</div>`; G.enTextEmpty.style.width = "0"; }
      G.enBg = [...st.querySelectorAll('[data-name="*energy_bg"]')];
      G.hand = sub(at(st, ["bottom", "CENTER", "n_hand_count"]), "text_count");
      // TP gauge
      const tg = sub(at(st, ["bottom", "LEFT", "n_tp_skill"]), "n_tactic_gauge");
      G.gauges = Array.from({length: 7}, (_, i) => { const g = child(tg, "n_tp_gauge_" + (i + 1));
        return g && {root: g, on: sub(g, "n_on"), charge: sub(g, "n_charge"), bar: sub(g, "gauge_charge"), bg: sub(g, "bg_gauge")}; });
      const cnt = sub(tg, "n_tp_count"); G.tp = {value: sub(cnt, "text_tp_value"), light: sub(cnt, "light_tp_on")};
      if(cnt){ cnt.title = "Ego Points"; cnt.style.pointerEvents = "auto"; }
      // ego skill slots
      const ts = at(st, ["bottom", "LEFT", "n_tp_skill"]);
      G.slots = [1, 2, 3].map(i => { const r = child(ts, "n_btn_skill_" + i); return r ? slotParts(r) : null; });
      // a 4th, temporary slot (Mental Breakdown recovery, EV-037/038: the game's tempSlot) above the three
      const s1 = child(ts, "n_btn_skill_1");
      if(s1){ const t = s1.cloneNode(true); t.dataset.name = "n_btn_skill_temp"; t.style.bottom = (parseFloat(s1.style.bottom) + 65) + "px";
              ts.appendChild(t); G.temp = slotParts(t); show(t, false); }
      // localized labels
      try{ const ur = await fetch("api/ui_text?keys=ui_common_cancel"); G.txt = ur.ok ? await ur.json() : {}; }catch(e){ G.txt = {}; }
      // battle_stage_ui.js: game_hud_bottom goes on scene layer _50_UIHUDBottom, but its CENTER group (energy + hand
      // count) is ejectFromParent()-ed onto _128_HandCardEffect -- above the hand cards (_126_HandCard). Same here: a
      // second stage in #ghudc (z above #handwrap) holding only CENTER.
      const center = at(st, ["bottom", "CENTER"]), host2 = document.getElementById("ghudc");
      if(center && host2){
        const st2 = document.createElement("div"); st2.className = st.className; st2.style.cssText = st.style.cssText;
        if(st.dataset.csb) st2.dataset.csb = st.dataset.csb;
        const bot = center.parentElement, b2 = document.createElement("div");
        b2.className = bot.className; b2.style.cssText = bot.style.cssText; b2.dataset.name = "bottom";
        st2.appendChild(b2); b2.appendChild(center); host2.innerHTML = ""; host2.appendChild(st2); G.stage2 = st2;
      }
      G.ok = true; document.body.classList.add("ghud-on");
      fit(); if(G.last) update(G.last);
      console.info("[ghud] game HUD built: wnd/game_hud_bottom.csb (piles, turn, AP, hand count, TP gauge, 3 ego slots)");
      return true;
    })();
    return G.building;
  }
  function fit(){ const b = document.getElementById("board"); if(G.win) CSB.fit(G.win.stage, b); if(G.stage2) CSB.fit(G.stage2, b); }

  // ---- values ----
  function setGauge(ep, epMax, spend){
    const pts = Math.round(ep * 100), mx = Math.round(epMax);
    G.gauges.forEach((g, i) => { if(!g) return;
      show(g.root, i < mx);
      const v = Math.max(0, Math.min(100, pts - i * 100));
      // cells this skill would spend (hover / selected): the full ones from the top end of the filled run
      const spent = spend > 0 && i >= Math.ceil(ep - spend - 1e-9) && i < Math.ceil(ep - 1e-9);
      show(g.on, v >= 100); show(g.charge, v > 0 && v < 100);
      if(g.bar && v > 0 && v < 100) CSB.setPercent(g.bar, v);
      if(g.on) g.on.style.filter = spent ? "hue-rotate(185deg) saturate(1.6) brightness(1.1)" : "";
    });
    if(G.tp.value) setText(G.tp.value, String(Math.floor(ep + 1e-9)));
  }
  function setSlot(p, e, s, selSlot, hoverSlot){
    if(!p) return;
    show(p.root, !!e);
    if(!e) return;
    if(e.empty){ show(p.empty, true); show(p.skill, false); show(p.btn, false); p.root.title = "Empty slot"; return; }
    show(p.empty, false);
    const usable = !e.blocked && (s.ep || 0) / 100 + 1e-9 >= e.cost && !s.result, selected = selSlot === e.slot;
    show(p.skill, !selected); show(p.btn, selected);
    if(p.icon && e.face){ const u = `url("${CSB.imgUrl(e.face)}")`; if(p.icon.style.backgroundImage !== u){ p.icon.style.backgroundImage = u; p.icon.style.backgroundSize = "100% 100%"; } }
    const ego = (e.art && e.art.ego) || "basic";
    if(p.deco && p.deco.dataset.ego !== ego){ p.deco.dataset.ego = ego; CSB.paint(p.deco, `img/hud_skill_ego_${ego}.sct`, null); }
    show(p.dim, !usable); show(p.glow, usable);
    if(p.awaken){ show(p.awaken, e.kind !== "partner"); CSB.paint(p.awaken, usable ? "img/icon_tp_skill_type_awaken.sct" : "img/icon_tp_skill_type_awaken_dis.sct", null); }
    const base = e.base_cost ?? e.cost, raised = e.cost > base + 1e-9, lowered = e.cost < base - 1e-9;
    if(p.bgtp) CSB.paint(p.bgtp, raised ? "img/hud_bg_tp_negative.sct" : lowered ? "img/hud_bg_tp_positive.sct" : usable ? "img/hud_bg_tp.sct" : "img/hud_bg_tp_dis.sct", null);
    if(p.cost){ setText(p.cost, String(Math.round(e.cost * 10) / 10)); p.cost.style.color = raised ? COL.negative : lowered ? COL.positive : usable ? "#fff" : "#9a9a9a"; }
    if(p.use) setText(p.use, CSB.richText(G.txt.ui_common_cancel || "Cancel"));
    show(p.glowBtn, selected);
    p.root.classList.toggle("gx-hover", hoverSlot === e.slot);
    p.root.dataset.s = e.slot;
  }
  function update(s, opts = {}){
    G.last = s; if(!G.ok || !s) return;
    if(G.draw) setText(child(G.draw, "text_count"), String(s.piles.draw));
    if(G.disc) setText(child(G.disc, "text_count"), String(s.piles.graveyard));
    if(G.extra){ const [ex, us] = G.extra.querySelectorAll(".gx-pile b"); ex.textContent = s.piles.exhaust; us.textContent = s.piles.used; }
    if(G.turn) setText(G.turn, String(s.turn));      // B78: the turn limit shows top right as turns left (#fsobox), like the game
    const ap = s.ap || 0, empty = ap <= 0;
    show(G.enNormal, !empty); show(G.enEmpty, empty);
    if(G.apEl){ G.apEl.textContent = String(Math.max(0, ap)); G.apEl.style.fontSize = ap >= 10 ? "0.78em" : ""; }
    for(const el of G.enBg) CSB.paint(el, empty ? "img/hud_energy_bg_off.sct" : "img/hud_energy_bg.sct", null);
    if(G.hand){ const n = s.hand.length, mx = s.hand_max || 10, pad = v => String(v).padStart(2, "0");
      setText(G.hand, `<span style="color:${n >= mx ? COL.full : COL.palegray}">${pad(n)}</span>/<span style="color:${COL.gray}">${pad(mx)}</span>`); }
    const slots = s.ep_slots || [], selSlot = opts.selSlot ?? null, hoverSlot = opts.hoverSlot ?? null;
    const focus = slots.find(e => !e.empty && (e.slot === hoverSlot || e.slot === selSlot));
    setGauge((s.ep || 0) / 100, (s.ep_max || 700) / 100, focus ? focus.cost : 0);
    G.slots.forEach((p, i) => setSlot(p, slots[i] || {empty: true, slot: i}, s, selSlot, hoverSlot));
    setSlot(G.temp, slots[3] || null, s, selSlot, hoverSlot);
  }
  // the slot element for a given ego slot (for clicks / hover / the held-card position)
  function slotEl(i){ const p = i === 3 ? G.temp : G.slots[i]; return p ? p.root : null; }
  function bindSlots(onClick, onEnter, onLeave){
    for(const [i, p] of [...G.slots.entries(), [3, G.temp]]){ if(!p) continue;
      for(const el of [p.touch, p.cancel, p.close].filter(Boolean)){
        el.style.pointerEvents = "auto"; el.style.cursor = "pointer";
        el.onclick = ev => { ev.stopPropagation(); onClick(i); };
        el.onmouseenter = () => onEnter(i, el); el.onmouseleave = () => onLeave(i, el);
      }
    }
  }
  return {init, fit, update, slotEl, bindSlots, get ok(){ return G.ok; }};
})();
