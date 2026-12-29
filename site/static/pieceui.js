// Memory Fragments screen: 3-column PC-first view (bxui.js):
//   left    team switcher, Equipment + Mutation icons, Build nav, unified Battle Start stats
//   middle  six fragment slots, Recommended / Keep sets / Advanced / Enter stats toolbar, Set bonuses
//   right   Overview when no slot is picked; Slot Editor when a slot is clicked (Set Picker popup, Rarity, +0–+5 level chips, Main stat, Substats & roll tuner)
// Build rules only warn. The data rules stay in index.html (fragAdd / fragDel / fragUps / rollTotals / fragRolls /
// mainVal / gearPreset / gearClear, D029 / B14 / U80).
"use strict";
const PIECEUI = (() => {
  const RAR = r => String(r || "legend").toLowerCase().replace(/^rarity_/, "");
  let host = null, sel = 0, subSel = 0, txt = {}, lastStats = null, recNote = "", setQ = "", setKind = "";
  let presetR = "legend", keepSets = true;
  let clearArmed = false, clearArmTimer = 0;
  function disarmClear(){
    clearArmed = false;
    if(clearArmTimer){ clearTimeout(clearArmTimer); clearArmTimer = 0; }
  }
  let advOpen = false, advSeededChar = "", advAutoSummary = "";
  let impOpen = false, impSheet = null, impSheetSeq = 0, impResult = null;
  const imp = { sets: ["", "", ""], vals: { atk: "", def: "", hp: "", cri: "", cri_dmg: "", elem: "", addi_dmg: "", dot_dmg: "", ep: "" } };
  function resetImp(){
    imp.sets = ["", "", ""];
    for(const k of Object.keys(imp.vals)) imp.vals[k] = "";
    impSheet = null; impResult = null;
  }
  function parseSetChoice(tok){
    if(!tok) return null;
    if(tok === "__broken__:2") return { id: "__broken__", pieces: 2 };
    const [id, pcs] = tok.split(":");
    return id ? { id, pieces: Math.max(2, Math.min(4, +pcs || 2)) } : null;
  }
  function impSetSummary(){
    const picks = [];
    let used = 0;
    for(let i = 0; i < 3 && used < 6; i++){
      const p = parseSetChoice(imp.sets[i]);
      if(!p) continue;
      if(used + p.pieces > 6) continue;
      picks.push(p);
      used += p.pieces;
    }
    return { picks, used };
  }
  async function refreshSheet(){
    if(!impOpen || typeof gearSheet !== "function") return;
    const seq = ++impSheetSeq;
    const s = await gearSheet();
    if(seq !== impSheetSeq || !s) return;
    impSheet = s;
    if(impOpen && host && host.querySelector(".sx-mid")) paintMid();
  }
  function seedImpSetsFromWorn(){
    const cnt = setCounts();
    const totalWorn = Object.values(cnt).reduce((a, b) => a + b, 0);
    const entries = Object.entries(cnt).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
    if(!totalWorn){ imp.sets = ["", "", ""]; return; }
    const out = [];
    let used = 0;
    // Active set bonuses first (max 1 bonus per set ID)
    for(const [id, n] of entries){
      const S = setOf(id); if(!S) continue;
      const minP = (S.tiers && S.tiers[0] && S.tiers[0].pieces) || 2;
      if(n >= 4 && minP === 4 && used <= 2){ out.push(`${id}:4`); used += 4; }
      else if(n >= 2 && minP === 2 && used <= 4){ out.push(`${id}:2`); used += 2; }
    }
    // Preserve worn 2pc of 4pc-only sets as explicit no-bonus entries when room allows
    for(const [id, n] of entries){
      const S = setOf(id); if(!S) continue;
      const minP = (S.tiers && S.tiers[0] && S.tiers[0].pieces) || 2;
      if(minP >= 4 && n >= 2 && n < 4 && used <= 4 && out.length < 3){ out.push(`${id}:2`); used += 2; }
    }
    // Any remaining worn pairs (e.g. 4x/6x of a 2pc set, or mixed off-set pieces) give no extra bonus
    while(used + 2 <= totalWorn && used <= 4 && out.length < 3){
      out.push("__broken__:2");
      used += 2;
    }
    imp.sets = [out[0] || "", out[1] || "", out[2] || ""];
  }
  const adv = { mode: "auto", scale: "atk", def_pct: 0, addi_pct: 0, dot_pct: 0, use_elem: true, can_crit: true, roll_quality: 100, target_cri: "" };
  function resetAdvManual(){
    adv.mode = "auto"; adv.scale = "atk"; adv.def_pct = 0; adv.addi_pct = 0; adv.dot_pct = 0;
    adv.use_elem = true; adv.can_crit = true; adv.target_cri = ""; advAutoSummary = ""; advSeededChar = "";
  }
  function seedAdvFromProfile(p){
    if(!p) return;
    advAutoSummary = p.auto_summary || p.summary || "";
    const dp = Math.max(0, Math.min(100, Math.round(Number(p.def_pct) || 0)));
    const ap = Math.max(0, Math.min(100, Math.round(Number(p.addi_pct) || 0)));
    const dtp = Math.max(0, Math.min(100 - ap, Math.round(Number(p.dot_pct) || 0)));
    adv.def_pct = dp;
    adv.scale = dp >= 100 ? "def" : (dp <= 0 ? "atk" : "mix");
    adv.addi_pct = ap;
    adv.dot_pct = dtp;
    adv.use_elem = p.use_elem !== false;
    adv.can_crit = p.can_crit !== false;
  }
  async function ensureAdvSeeded(){
    const m = member();
    const key = `${GEAR.i}|${m.char_id}|${(m.cards || []).length}`;
    if(advSeededChar === key) return;
    advSeededChar = key;
    if(typeof gearProfile !== "function") return;
    const p = await gearProfile();
    if(p && advSeededChar === key && adv.mode === "auto"){
      seedAdvFromProfile(p);
      if(advOpen && host && host.querySelector(".sx-mid")) paintMid();
    }
  }
  function parsedTargetCri(){
    const s = String(adv.target_cri ?? "").trim();
    if(s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  }
  function getAdvOpts(){
    return {
      roll_quality: adv.roll_quality,
      target_cri: parsedTargetCri(),
      manual: adv.mode === "auto" ? null : {
        mode: adv.mode,
        def_pct: adv.scale === "def" ? 100 : (adv.scale === "atk" ? 0 : adv.def_pct),
        addi_pct: adv.addi_pct,
        dot_pct: adv.dot_pct,
        use_elem: adv.use_elem,
        can_crit: adv.can_crit,
      },
    };
  }
  const member = () => team[GEAR.i];
  const F = () => GEAR.meta.fragments;
  const setOf = id => F().sets.find(x => x.id === id);
  const setNo = id => { const m = /(\d{3})$/.exec((setOf(id) || {}).icon || "") || /_(\d{3})$/.exec(id || ""); return m ? m[1] : ""; };
  const pieceIcon = (setId, slot) => setNo(setId) ? `piece/item_piece_set_${setNo(setId)}_${slot}.sct` : "";
  const setIcon = id => { const s = setOf(id); return s && s.icon ? s.icon + ".sct" : "img/icon_piece_set.sct"; };
  const slotName = k => txt["ui_piece_category_" + k] || `Slot ${k}`;
  const ROMAN = ["I", "II", "III", "IV", "V", "VI"];
  const log = (...a) => console.info("[piece]", ...a);
  const part = c => host.querySelector(c);
  const recs = () => { const st = F().setting || {}; return {sets: new Set((st.sets || []).flat()), subs: st.subs || [], mains: st.mains || {}}; };

  async function open(board){
    sel = 0; subSel = 0; lastStats = null; recNote = ""; setQ = "";
    disarmClear();
    resetAdvManual();
    resetImp();
    if(advOpen) ensureAdvSeeded();
    if(impOpen) refreshSheet();
    host = board; board.className = "sx bx"; board.innerHTML = `<div class="sx-nav bx-navcol"></div><div class="sx-mid"></div><div class="sx-det"></div>`;
    BX.clearOnClose(board, () => { disarmClear(); if(host === board) host = null; });
    if(!txt.ui_piece_category_1) try{ txt = await CSB.text(["ui_piece_category_1", "ui_piece_category_2", "ui_piece_category_3", "ui_piece_category_4",
      "ui_piece_category_5", "ui_piece_category_6", "ui_piece_reinforce_option", "ui_piece_making_set", "ui_stat"]); } catch(e){ txt = {}; }
    if(host === board) render();
  }
  function pick(k){ if(sel === k) sel = 0; else { sel = k; subSel = 0; } log("select slot", sel); render(); }
  function setCounts(){ const cnt = {}; (member().fragments || []).forEach(f => { if(f.set) cnt[f.set] = (cnt[f.set] || 0) + 1; }); return cnt; }

  const SHORT_STAT = {
    S_ATK_INC_ADD_OUT: "ATK", S_ATK_INC_RATE_OUT: "ATK%", S_DEF_INC_ADD_OUT: "DEF", S_DEF_INC_RATE_OUT: "DEF%",
    S_HP_INC_ADD_OUT: "HP", S_HP_INC_RATE_OUT: "HP%", S_CRI_INC_ADD: "CR", S_CRI_DMG_RATE_INC_ADD: "CD",
    S_CHARGING_POWER_INC_ADD: "EP", S_ADDI_ATK_DMG_RATE_INC_ADD: "Extra", S_DOT_ATK_DMG_RATE_INC_ADD: "DoT",
    S_RED_DMG_RATE_INC_ADD: "Passion", S_GREEN_DMG_RATE_INC_ADD: "Order", S_BLUE_DMG_RATE_INC_ADD: "Justice",
    S_PURPLE_DMG_RATE_INC_ADD: "Void", S_ORANGE_DMG_RATE_INC_ADD: "Instinct",
  };
  const shortStat = k => SHORT_STAT[k] || statLbl(k);

  // ---------- left ----------
  function paintNav(){
    const el = part(".bx-navcol");
    el.innerHTML = `<div class="sx-groups">${BX.nav("gear", GEAR.i)}
      ${BX.statsBlockHtml(lastStats, "Battle start")}</div>`;
    BX.wireNav(el, "gear", GEAR.i);
  }

  // ---------- middle ----------
  function tile(k){
    const f = fragOf(member(), k), on = sel === k ? " on" : "";
    if(!f) return `<button class="pc-slot empty${on}" data-k="${k}" title="${esc(slotName(k))}: empty — click to add"><span class="pc-ico"><b>${ROMAN[k - 1]}</b></span>
      <span class="pc-st"><small>${ROMAN[k - 1]} · ${esc(slotName(k))}</small><b class="mut">empty</b><span class="pc-sub">click to add a fragment</span></span></button>`;
    const S = setOf(f.set) || {name: f.set}, subs = (f.subs || []).filter(x => x.stat), r = RAR(f.rarity), R = recs();
    const mlab = (F().mains[k].find(o => o.stat === f.main) || {}).label || statLbl(f.main);
    return `<button class="pc-slot r-${r}${on}" data-k="${k}" title="${esc(slotName(k))}: ${esc(S.name)} · ${esc(RAR_LABEL[f.rarity] || f.rarity)} +${f.level}">
      <span class="pc-ico" style="background-image:url('${img(`rarity/bg_piece_item_rarity_${r}.sct`)}')"><i style="background-image:url('${img(pieceIcon(f.set, k))}')"></i><em>+${f.level}</em></span>
      <span class="pc-st"><small>${ROMAN[k - 1]} · ${esc(slotName(k))}</small><b><i class="pc-si" style="background-image:url('${img(setIcon(f.set))}')"></i>${esc(S.name)}</b>
        <span class="pc-main">${esc(mlab)}${(R.mains[k] || []).includes(f.main) ? " ★" : ""} <b>+${statVal(f.main, mainVal(k, f))}</b></span></span>
      <span class="pc-subs">${subs.map(x => { const tot = (x.rolls || [x.value]).reduce((a, b) => a + b, 0), n = (x.rolls || [0]).length;
        return `<span class="${R.subs.includes(x.stat) ? "rec" : ""}" title="${esc(statLbl(x.stat))} +${statVal(x.stat, tot)} (${n} roll${n === 1 ? "" : "s"})">${esc(shortStat(x.stat))}${n > 1 ? `<i>×${n}</i>` : ""} <b>+${statVal(x.stat, tot)}</b></span>`; }).join("") || `<span class="mut">no substats</span>`}</span></button>`;
  }
  function setBonuses(){
    const cnt = setCounts(), ids = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
    if(!ids.length) return `<div class="bx-note">No set bonus yet: pieces of the same set unlock its tiers.</div>`;
    return ids.map(id => { const S = setOf(id); if(!S) return ""; const n = cnt[id];
      return `<div class="pc-set"><div class="pc-sh"><i class="pc-si" style="background-image:url('${img(setIcon(id))}')"></i><b>${esc(S.name)}</b><small>${n} piece${n === 1 ? "" : "s"}</small></div>
        ${S.tiers.map(t => `<div class="pc-tier ${n >= t.pieces ? "on" : ""}"><em>${t.pieces}</em><span>${t.html || CSB.richText(t.text)}</span></div>`).join("")}</div>`; }).join("");
  }
  function advPanelHtml(){
    if(!advOpen) return "";
    const directPct = Math.max(0, 100 - adv.addi_pct - adv.dot_pct);
    const manualBody = adv.mode === "manual" ? `
      <div class="pc-advr">
        <span class="pc-advk">Scaling</span>
        <div class="sx-dchips">
          <button type="button" class="sx-chip ${adv.scale === "atk" ? "on" : ""}" data-sc="atk">ATK</button>
          <button type="button" class="sx-chip ${adv.scale === "def" ? "on" : ""}" data-sc="def">DEF</button>
          <button type="button" class="sx-chip ${adv.scale === "mix" ? "on" : ""}" data-sc="mix">Mix</button>
        </div>
        ${adv.scale === "mix" ? `<input type="range" id="pcAdvDef" min="0" max="100" step="5" value="${adv.def_pct}"><span class="pc-advv" id="pcAdvDefV">${adv.def_pct}% DEF / ${100 - adv.def_pct}% ATK</span>` : ""}
      </div>
      <div class="pc-advgrid">
        <label class="pc-advsl"><span>Extra Attack</span><input type="range" id="pcAdvAddi" min="0" max="100" step="5" value="${adv.addi_pct}"><b id="pcAdvAddiV">${adv.addi_pct}%</b></label>
        <label class="pc-advsl"><span>DoT</span><input type="range" id="pcAdvDot" min="0" max="100" step="5" value="${adv.dot_pct}"><b id="pcAdvDotV">${adv.dot_pct}%</b></label>
      </div>
      <div class="pc-advr pc-advmeta">
        <span class="mut" id="pcAdvDir">Direct damage: ${directPct}%</span>
        <label class="pc-advck"><input type="checkbox" id="pcAdvElem" ${adv.use_elem ? "checked" : ""}> Elemental</label>
        <label class="pc-advck"><input type="checkbox" id="pcAdvCrit" ${adv.can_crit ? "checked" : ""}> Can crit</label>
      </div>` : (adv.mode === "support"
        ? `<div class="pc-advinfo">Optimizes DEF%, EP Charge, and HP% while keeping healing sets.</div>`
        : `<div class="pc-advinfo">${advAutoSummary ? `Detected deck: ${esc(advAutoSummary)}` : "Automatically reads scaling and Extra / DoT ratios from the current deck."}</div>`);
    return `<div id="pcAdv" class="pc-adv">
      <div class="pc-advr">
        <span class="pc-advk">Target</span>
        <div class="sx-dchips">
          <button type="button" class="sx-chip ${adv.mode === "auto" ? "on" : ""}" data-md="auto">Auto (deck)</button>
          <button type="button" class="sx-chip ${adv.mode === "manual" ? "on" : ""}" data-md="manual">Manual</button>
          <button type="button" class="sx-chip ${adv.mode === "support" ? "on" : ""}" data-md="support">Support</button>
        </div>
      </div>
      ${manualBody}
      ${(adv.mode !== "support" && (adv.mode !== "manual" || adv.can_crit)) ? `<div class="pc-advr pc-advq">
        <span class="pc-advk">Crit target</span>
        <span class="pc-advnum"><input type="number" id="pcAdvCri" min="0" max="100" step="1" placeholder="Auto" value="${esc(adv.target_cri)}" title="Rough battle-start Crit Chance % to aim for (leave blank for Auto)"><span>%</span></span>
        <div class="sx-dchips">
          ${[["", "Auto"], ["50", "50%"], ["60", "60%"], ["70", "70%"]].map(([v, lbl]) => `<button type="button" class="sx-chip ${String(adv.target_cri).trim() === v ? "on" : ""}" data-tcri="${v}">${lbl}</button>`).join("")}
        </div>
      </div>` : ""}
      <div class="pc-advr pc-advq">
        <span class="pc-advk">Roll quality</span>
        <input type="range" id="pcAdvQual" min="0" max="100" step="1" value="${adv.roll_quality}" title="Substat roll quality from 0% (min roll) to 100% (max roll)">
        <b class="pc-advqv" id="pcAdvQualV">${adv.roll_quality}%</b>
        <div class="sx-dchips">
          ${[0, 50, 75, 100].map(q => `<button type="button" class="sx-chip ${adv.roll_quality === q ? "on" : ""}" data-q="${q}">${q}%</button>`).join("")}
        </div>
      </div>
      <div class="pc-advfoot">
        <span class="mut">Snaps rolls to valid game values from min (0%) to max (100%).</span>
        <span class="pc-advbtns">
          <button type="button" data-act="adv-reset">Reset</button>
          <button type="button" class="bx-pri" data-act="adv-apply">Optimize</button>
        </span>
      </div>
    </div>`;
  }
  function wireAdv(el){
    const box = el.querySelector("#pcAdv");
    if(!box) return;
    for(const b of box.querySelectorAll("[data-md]")) b.onclick = () => {
      adv.mode = b.dataset.md;
      paintMid();
    };
    for(const b of box.querySelectorAll("[data-sc]")) b.onclick = () => {
      adv.scale = b.dataset.sc;
      if(adv.scale === "atk") adv.def_pct = 0;
      else if(adv.scale === "def") adv.def_pct = 100;
      else if(adv.def_pct === 0 || adv.def_pct === 100) adv.def_pct = 50;
      paintMid();
    };
    const defSl = box.querySelector("#pcAdvDef");
    if(defSl) defSl.oninput = () => {
      adv.def_pct = +defSl.value;
      const v = box.querySelector("#pcAdvDefV");
      if(v) v.textContent = `${adv.def_pct}% DEF / ${100 - adv.def_pct}% ATK`;
    };
    const syncMix = (changed) => {
      const aEl = box.querySelector("#pcAdvAddi"), dEl = box.querySelector("#pcAdvDot");
      if(!aEl || !dEl) return;
      adv.addi_pct = +aEl.value;
      adv.dot_pct = +dEl.value;
      if(adv.addi_pct + adv.dot_pct > 100){
        if(changed === "addi"){ adv.dot_pct = 100 - adv.addi_pct; dEl.value = adv.dot_pct; }
        else { adv.addi_pct = 100 - adv.dot_pct; aEl.value = adv.addi_pct; }
      }
      const av = box.querySelector("#pcAdvAddiV"), dv = box.querySelector("#pcAdvDotV"), dir = box.querySelector("#pcAdvDir");
      if(av) av.textContent = `${adv.addi_pct}%`;
      if(dv) dv.textContent = `${adv.dot_pct}%`;
      if(dir) dir.textContent = `Direct damage: ${Math.max(0, 100 - adv.addi_pct - adv.dot_pct)}%`;
    };
    const aSl = box.querySelector("#pcAdvAddi"), dSl = box.querySelector("#pcAdvDot");
    if(aSl) aSl.oninput = () => syncMix("addi");
    if(dSl) dSl.oninput = () => syncMix("dot");
    const eCk = box.querySelector("#pcAdvElem"), cCk = box.querySelector("#pcAdvCrit");
    if(eCk) eCk.onchange = () => { adv.use_elem = eCk.checked; };
    if(cCk) cCk.onchange = () => { adv.can_crit = cCk.checked; paintMid(); };
    const syncAdvBtn = () => {
      const btn = el.querySelector('[data-act="adv"]');
      if(btn){ btn.textContent = advBtnLabel(); btn.classList.toggle("on", advOpen || advIsCustom()); }
    };
    const syncTC = (val, fromInput) => {
      const s = String(val ?? "").trim();
      adv.target_cri = s === "" ? "" : String(Math.max(0, Math.min(100, Math.round(Number(s) * 10) / 10)));
      const inp = box.querySelector("#pcAdvCri");
      if(inp && !fromInput) inp.value = adv.target_cri;
      for(const cb of box.querySelectorAll("[data-tcri]")) cb.classList.toggle("on", cb.dataset.tcri === String(adv.target_cri).trim());
      syncAdvBtn();
    };
    const cIn = box.querySelector("#pcAdvCri");
    if(cIn){
      cIn.oninput = () => { adv.target_cri = cIn.value; for(const cb of box.querySelectorAll("[data-tcri]")) cb.classList.toggle("on", cb.dataset.tcri === cIn.value.trim()); syncAdvBtn(); };
      cIn.onblur = () => { if(cIn.value.trim() !== "" && Number.isFinite(Number(cIn.value))) syncTC(cIn.value, false); };
      cIn.onkeydown = ev => { if(ev.key === "Enter"){ ev.preventDefault(); gearPreset(); } };
    }
    for(const cb of box.querySelectorAll("[data-tcri]")) cb.onclick = () => syncTC(cb.dataset.tcri, false);
    const syncQ = (q) => {
      adv.roll_quality = Math.max(0, Math.min(100, Math.round(q)));
      const qSl = box.querySelector("#pcAdvQual"), qV = box.querySelector("#pcAdvQualV");
      if(qSl) qSl.value = adv.roll_quality;
      if(qV) qV.textContent = `${adv.roll_quality}%`;
      for(const qb of box.querySelectorAll("[data-q]")) qb.classList.toggle("on", +qb.dataset.q === adv.roll_quality);
      syncAdvBtn();
    };
    const qSl = box.querySelector("#pcAdvQual");
    if(qSl) qSl.oninput = () => syncQ(+qSl.value);
    for(const qb of box.querySelectorAll("[data-q]")) qb.onclick = () => syncQ(+qb.dataset.q);
    box.querySelector('[data-act="adv-reset"]').onclick = () => {
      adv.roll_quality = 100;
      resetAdvManual();
      paintMid();
      ensureAdvSeeded();
    };
    box.querySelector('[data-act="adv-apply"]').onclick = () => gearPreset();
  }
  function setSelectOptions(curTok, maxPcs, isFirst, takenIds){
    const taken = takenIds || new Set();
    const sets = F().sets || [];
    const four = sets.filter(s => ((s.tiers && s.tiers[0] && s.tiers[0].pieces) || 2) >= 4);
    const two = sets.filter(s => ((s.tiers && s.tiers[0] && s.tiers[0].pieces) || 2) === 2);
    const opts = [`<option value="">${isFirst ? "Auto (recommended)" : "Auto / empty"}</option>`];
    if(maxPcs >= 4 && four.length){
      opts.push(`<optgroup label="4-piece sets">${four.map(s => {
        const v = `${s.id}:4`, dup = taken.has(s.id) && curTok !== v;
        return `<option value="${esc(v)}" ${curTok === v ? "selected" : ""} ${dup ? "disabled" : ""}>${esc(s.name)} (4pc${dup ? " · active" : ""})</option>`;
      }).join("")}</optgroup>`);
    }
    if(two.length){
      opts.push(`<optgroup label="2-piece sets (1 bonus per set)">${two.map(s => {
        const v = `${s.id}:2`, dup = taken.has(s.id) && curTok !== v;
        const t0 = s.tiers && s.tiers[0];
        const lbl = t0 ? statLbl(t0.link).replace(/%$/, "").replace(/Damage/i, "Dmg") : "";
        const tag = t0 && t0.type === "SET_TYPE_STAT" ? ` · +${statVal(t0.link, t0.value)} ${lbl}` : "";
        return `<option value="${esc(v)}" ${curTok === v ? "selected" : ""} ${dup ? "disabled" : ""}>${esc(s.name)} (2pc${esc(dup ? " · already picked" : tag)})</option>`;
      }).join("")}</optgroup>`);
    }
    opts.push(`<optgroup label="No set bonus"><option value="__broken__:2" ${curTok === "__broken__:2" ? "selected" : ""}>Off-set / broken (2pc, no bonus)</option>${four.map(s => {
      const v = `${s.id}:2`;
      return curTok === v ? `<option value="${esc(v)}" selected>${esc(s.name)} (2pc, no bonus)</option>` : "";
    }).join("")}</optgroup>`);
    return opts.join("");
  }
  function impPanelHtml(){
    if(!impOpen) return "";
    const m = member();
    const lim = typeof LIM === "function" ? LIM() : { level: 62, partner_level: 60, friendship: 40 };
    const pObj = m.partner && (META && META.partners || []).find(x => x.id === String(m.partner.id));
    const potTxt = typeof potLabel === "function" ? potLabel(m) : "none";
    const base = impSheet && impSheet.base;
    const elemLbl = (base && base.elem_label) ? `${base.elem_label} Dmg %` : "Element Dmg %";
    const { picks, used } = impSetSummary();
    const s0 = parseSetChoice(imp.sets[0]);
    const showS2 = Boolean(s0 && s0.pieces < 6);
    const s1 = showS2 ? parseSetChoice(imp.sets[1]) : null;
    const showS3 = Boolean(s0 && s1 && (s0.pieces + s1.pieces) <= 4);
    const pickCnt = {};
    for(const pk of picks){
      if(!pk.id || pk.id === "__broken__") continue;
      pickCnt[pk.id] = (pickCnt[pk.id] || 0) + pk.pieces;
    }
    const statBonusTags = [];
    for(const [sid, pcs] of Object.entries(pickCnt)){
      const S = setOf(sid); if(!S) continue;
      for(const t of (S.tiers || [])) if(pcs >= t.pieces && t.type === "SET_TYPE_STAT") statBonusTags.push(`${statLbl(t.link)} +${statVal(t.link, t.value)}`);
    }
    const takenExcept = idx => {
      const out = new Set();
      for(let j = 0; j < 3; j++){
        if(j === idx) continue;
        const pj = parseSetChoice(imp.sets[j]);
        if(pj && pj.id && pj.id !== "__broken__") out.add(pj.id);
      }
      return out;
    };
    const warns = (impSheet && impSheet.warnings) || [];
    const fields = [
      ["atk", "Attack", "1", base ? base.atk : ""],
      ["def", "Defense", "1", base ? base.def : ""],
      ["hp", "Health", "1", base ? base.hp : ""],
      ["cri", "Crit Chance %", "0.1", base ? base.cri : ""],
      ["cri_dmg", "Crit Damage %", "0.1", base ? base.cri_dmg : ""],
      ["elem", elemLbl, "0.1", base ? base.elem : ""],
      ["addi_dmg", "Extra Dmg %", "0.1", base ? base.addi_dmg : ""],
      ["dot_dmg", "DoT Dmg %", "0.1", base ? base.dot_dmg : ""],
      ["ep", "Ego Recovery", "1", base ? base.ep : ""],
    ];
    let msgHtml = "";
    if(impResult){
      if(impResult.error){
        msgHtml = `<div class="pc-imperr">${esc(impResult.error)}</div>`;
      } else if(impResult.exact){
        msgHtml = `<div class="pc-impok">${esc(impResult.summary || "Matched all entered stats.")}</div>`;
      } else {
        const items = (impResult.mismatches || []).map(mm =>
          `<li><b>${esc(mm.label)}</b>: entered ${mm.target}${mm.unit}, closest legal ${mm.achieved}${mm.unit} (${mm.diff > 0 ? "+" : ""}${mm.diff}${mm.unit}) — ${esc(mm.reason)}</li>`
        ).join("");
        msgHtml = `<div class="pc-imperr"><b>Could not reach exact stats — applied closest possible build:</b><ul>${items}</ul></div>`;
      }
    }
    const excludeNote = impSheet && (impSheet.has_gear || impSheet.has_in_battle_passive)
      ? " Equipment and in-battle partner passives are excluded from these values and still apply in battle."
      : "";
    return `<div id="pcImp" class="pc-adv pc-imp">
      <div class="pc-impbar">
        <label class="pc-impmini"><span>Lv</span><input type="number" id="pcImpLv" min="1" max="${lim.level}" value="${m.level || 1}"></label>
        <label class="pc-impmini"><span>Ego</span><select id="pcImpEgo">${[0,1,2,3,4,5,6].map(e => `<option value="${e}" ${(m.limit | 0) === e ? "selected" : ""}>E${e}</option>`).join("")}</select></label>
        <label class="pc-impmini" title="Friendship level (adds flat ATK / DEF / HP)"><span>Bond</span><input type="number" id="pcImpBond" min="0" max="${lim.friendship}" value="${m.friendship | 0}"><button type="button" class="pc-impmax" data-act="imp-bond-max" ${(m.friendship | 0) >= lim.friendship ? "disabled" : ""} title="Set Friendship to max (${lim.friendship})">Max</button></label>
        <span class="pc-impchip">
          <button type="button" data-act="imp-partner" title="Change partner">${pObj ? esc(pObj.name) : "+ Partner"}</button>
          ${pObj ? `<input type="number" id="pcImpPLv" min="1" max="${lim.partner_level}" value="${m.partner.level || 60}" title="Partner level"><select id="pcImpPEgo" title="Partner Ego">${[0,1,2,3,4].map(e => `<option value="${e}" ${(m.partner.limit | 0) === e ? "selected" : ""}>E${e}</option>`).join("")}</select>` : ""}
        </span>
        <button type="button" class="pc-impbtn" data-act="imp-pot" title="Edit Potential tree">Potentials: <b>${esc(potTxt)}</b></button>
      </div>
      ${warns.length ? `<div class="pc-impwarn">${warns.map(w => `<span>${esc(w)}</span>`).join(" · ")}</div>` : ""}
      <div class="pc-impsetrow">
        <span class="pc-advk" style="min-width:34px">Sets</span>
        <div class="pc-impsets">
          <select id="pcImpS0" title="First set (leave empty for recommended)">${setSelectOptions(imp.sets[0], 6, true, takenExcept(0))}</select>
          ${showS2 ? `<select id="pcImpS1" title="Second set (each set bonus applies once)">${setSelectOptions(imp.sets[1], 6 - s0.pieces, false, takenExcept(1))}</select>` : ""}
          ${showS3 ? `<select id="pcImpS2" title="Third set (each set bonus applies once)">${setSelectOptions(imp.sets[2], 6 - s0.pieces - s1.pieces, false, takenExcept(2))}</select>` : ""}
        </div>
        ${(m.fragments || []).length ? `<button type="button" class="sx-chip" data-act="imp-worn" title="Copy currently worn sets">Use worn</button>` : ""}
        <span class="mut pc-impsetmeta">${used ? `${used}/6` : "auto"}${statBonusTags.length ? ` · ${esc(statBonusTags.map(t => t.replace(/% \+/, " +")).join(", "))}` : ""}</span>
      </div>
      <div class="pc-impgrid">
        ${fields.map(([k, lbl, step, ph]) => `<label class="pc-impf"><span>${esc(lbl)}${base ? `<small>base ${ph}</small>` : ""}</span><input type="number" min="0" step="${step}" data-ik="${k}" placeholder="${ph !== "" ? esc(String(ph)) : "—"}" value="${esc(imp.vals[k])}"></label>`).join("")}
      </div>
      ${msgHtml}
      <div class="pc-advfoot">
        <span class="mut">Enter total stats from in-game Details → Stats (leave blank to auto-fill with least-impact stats).${esc(excludeNote)}</span>
        <span class="pc-advbtns">
          <button type="button" data-act="imp-clear">Clear</button>
          <button type="button" class="bx-pri" data-act="imp-apply">Generate fragments</button>
        </span>
      </div>
    </div>`;
  }
  function wireImp(el){
    const box = el.querySelector("#pcImp");
    if(!box) return;
    const m = member();
    const lim = typeof LIM === "function" ? LIM() : { level: 62, partner_level: 60, friendship: 40 };
    const onBuildEdit = () => {
      impResult = null;
      paintNav();
      gearStats(true);
      renderSlots();
      refreshSheet();
    };
    const lvEl = box.querySelector("#pcImpLv");
    if(lvEl) lvEl.onchange = () => { m.level = Math.max(1, Math.min(lim.level, Math.round(+lvEl.value || 1))); lvEl.value = m.level; onBuildEdit(); };
    const egoEl = box.querySelector("#pcImpEgo");
    if(egoEl) egoEl.onchange = () => { m.limit = Math.max(0, Math.min(6, Math.round(+egoEl.value || 0))); onBuildEdit(); };
    const bondEl = box.querySelector("#pcImpBond");
    if(bondEl) bondEl.onchange = () => { m.friendship = Math.max(0, Math.min(lim.friendship, Math.round(+bondEl.value || 0))); bondEl.value = m.friendship; const mb = box.querySelector('[data-act="imp-bond-max"]'); if(mb) mb.disabled = m.friendship >= lim.friendship; onBuildEdit(); };
    const bondMax = box.querySelector('[data-act="imp-bond-max"]');
    if(bondMax) bondMax.onclick = () => { m.friendship = lim.friendship; if(bondEl) bondEl.value = m.friendship; bondMax.disabled = true; onBuildEdit(); };
    const pLv = box.querySelector("#pcImpPLv");
    if(pLv && m.partner) pLv.onchange = () => { m.partner.level = Math.max(1, Math.min(lim.partner_level, Math.round(+pLv.value || 1))); pLv.value = m.partner.level; onBuildEdit(); };
    const pEgo = box.querySelector("#pcImpPEgo");
    if(pEgo && m.partner) pEgo.onchange = () => { m.partner.limit = Math.max(0, Math.min(4, Math.round(+pEgo.value || 0))); onBuildEdit(); };
    const pBtn = box.querySelector('[data-act="imp-partner"]');
    if(pBtn) pBtn.onclick = () => {
      if(typeof TEAMUI !== "undefined" && TEAMUI.pickPartner){
        TEAMUI.pickPartner(GEAR.i, () => { onBuildEdit(); paintMid(); });
      }
    };
    const potBtn = box.querySelector('[data-act="imp-pot"]');
    if(potBtn) potBtn.onclick = () => { if(typeof openPot === "function") openPot(GEAR.i); };
    for(let si = 0; si < 3; si++){
      const selEl = box.querySelector(`#pcImpS${si}`);
      if(selEl) selEl.onchange = () => {
        imp.sets[si] = selEl.value;
        const picked = parseSetChoice(imp.sets[si]);
        if(picked && picked.id && picked.id !== "__broken__"){
          for(let j = 0; j < 3; j++){
            if(j === si) continue;
            const pj = parseSetChoice(imp.sets[j]);
            if(pj && pj.id === picked.id) imp.sets[j] = "";
          }
        }
        if(si === 0){
          const p0 = parseSetChoice(imp.sets[0]);
          if(!p0){ imp.sets[1] = ""; imp.sets[2] = ""; }
          else if(p0.pieces >= 4) imp.sets[2] = "";
        } else if(si === 1 && !imp.sets[1]){
          imp.sets[2] = "";
        }
        impResult = null;
        paintMid();
      };
    }
    const wornBtn = box.querySelector('[data-act="imp-worn"]');
    if(wornBtn) wornBtn.onclick = () => { seedImpSetsFromWorn(); impResult = null; paintMid(); };
    for(const inp of box.querySelectorAll("[data-ik]")){
      inp.oninput = () => { imp.vals[inp.dataset.ik] = inp.value; };
      inp.onkeydown = ev => { if(ev.key === "Enter"){ ev.preventDefault(); if(typeof gearFit === "function") gearFit(); } };
    }
    box.querySelector('[data-act="imp-clear"]').onclick = () => {
      for(const k of Object.keys(imp.vals)) imp.vals[k] = "";
      imp.sets = ["", "", ""];
      impResult = null;
      paintMid();
    };
    box.querySelector('[data-act="imp-apply"]').onclick = () => { if(typeof gearFit === "function") gearFit(); };
  }
  function getImpPayload(){
    const { picks } = impSetSummary();
    const targets = {};
    for(const [k, v] of Object.entries(imp.vals)){
      const s = String(v ?? "").trim();
      if(s !== "" && Number.isFinite(Number(s))) targets[k] = Number(s);
    }
    return { sets: picks.length ? picks : null, targets };
  }
  function setImpResult(res){
    impResult = res || null;
    if(res && res.base) impSheet = Object.assign({}, impSheet || {}, { base: res.base, warnings: res.warnings || (impSheet && impSheet.warnings) || [] });
  }
  function advIsCustom(){ return adv.mode !== "auto" || adv.roll_quality !== 100 || parsedTargetCri() != null; }
  function advBtnLabel(){
    const tags = [];
    if(adv.mode === "manual") tags.push("Manual");
    else if(adv.mode === "support") tags.push("Support");
    const tc = parsedTargetCri();
    if(tc != null && adv.mode !== "support" && (adv.mode !== "manual" || adv.can_crit)) tags.push(`~${tc}% CR`);
    if(adv.roll_quality !== 100) tags.push(`${adv.roll_quality}%`);
    return tags.length ? `Advanced · ${tags.join(" ")}` : "Advanced";
  }
  function paintMid(){
    const el = part(".sx-mid"), m = member(), n = (m.fragments || []).length;
    const keep = (el.querySelector(".sx-list") || {}).scrollTop || 0;
    const advCls = (advOpen || advIsCustom()) ? " on" : "";
    const clrLbl = clearArmed ? "Confirm clear?" : "Clear all";
    const clrCls = clearArmed ? "bx-danger armed" : "bx-danger";
    el.innerHTML = `<div class="sx-midhead">
        <div class="pc-headtop">
          <div class="sx-htitle">Memory Fragments <small>${n} / 6</small></div>
          <span class="bx-hacts">
            <button data-act="io" title="Copy, paste, download, or import Memory Fragments (or copy from a teammate)">Import / Export</button>
            <button data-act="clear" class="${clrCls}" ${n ? "" : "disabled"} title="${clearArmed ? "Click again to remove all fragments from this combatant" : "Remove every fragment"}">${clrLbl}</button>
          </span>
        </div>
        <div class="pc-optbar">
          <button data-act="preset" class="bx-pri" title="Optimize main stats, substats, and sets using current settings">Recommended</button>
          <select id="gearPresetR" class="pc-rsel" title="Rarity used by Recommended"><option value="legend"${presetR === "legend" ? " selected" : ""}>Legendary</option><option value="rare"${presetR === "rare" ? " selected" : ""}>Rare</option><option value="uncommon"${presetR === "uncommon" ? " selected" : ""}>Uncommon</option></select>
          <label class="pc-keep" title="Keep currently equipped fragment sets when running Recommended"><input id="gearKeepSets" type="checkbox"${keepSets ? " checked" : ""}><span>Keep sets</span></label>
          <span class="pc-optsep" aria-hidden="true"></span>
          <button data-act="adv" class="pc-advbtn${advCls}" title="Choose manual optimization ratios, target Crit Chance, and substat roll quality (0–100%)">${esc(advBtnLabel())}</button>
          <button data-act="imp" class="pc-advbtn${impOpen ? " on" : ""}" title="Enter total stats from your in-game Details screen to auto-generate matching Memory Fragments">Enter stats</button>
        </div>
      </div>
      <div class="sx-list">${advPanelHtml()}${impPanelHtml()}${(recNote && !(impOpen && impResult)) ? `<div class="bx-note" id="pcRecNote" style="margin:0 0 8px">${esc(recNote)}</div>` : ""}<div class="pc-slots">${[1, 2, 3, 4, 5, 6].map(tile).join("")}</div>
        <div class="pc-cols one"><div><div class="sx-k">Set bonuses</div>${setBonuses()}</div></div></div>`;
    el.querySelector(".sx-list").scrollTop = keep;
    for(const b of el.querySelectorAll(".pc-slot")) b.onclick = () => { disarmClear(); pick(+b.dataset.k); };
    el.querySelector('[data-act="preset"]').onclick = () => { disarmClear(); gearPreset(); };
    const rSel = el.querySelector("#gearPresetR");
    if(rSel) rSel.onchange = () => { presetR = rSel.value; };
    const ksCb = el.querySelector("#gearKeepSets");
    if(ksCb) ksCb.onchange = () => { keepSets = ksCb.checked; };
    el.querySelector('[data-act="adv"]').onclick = () => {
      disarmClear();
      advOpen = !advOpen;
      if(advOpen) impOpen = false;
      paintMid();
      if(advOpen) ensureAdvSeeded();
    };
    el.querySelector('[data-act="imp"]').onclick = () => {
      disarmClear();
      impOpen = !impOpen;
      if(impOpen) advOpen = false;
      paintMid();
      if(impOpen) refreshSheet();
    };
    el.querySelector('[data-act="io"]').onclick = () => {
      disarmClear();
      if(typeof openFragIO === "function") openFragIO("export");
    };
    el.querySelector('[data-act="clear"]').onclick = () => {
      if(!n) return;
      if(!clearArmed){
        clearArmed = true;
        clearArmTimer = setTimeout(() => { disarmClear(); if(host && host.querySelector(".sx-mid")) paintMid(); }, 3200);
        paintMid();
        return;
      }
      disarmClear();
      sel = 0; recNote = ""; impResult = null; delete member().fragments; gearChanged();
    };
    wireAdv(el);
    wireImp(el);
  }

  // ---------- right ----------
  function paintDet(){
    const el = part(".sx-det"), keep = (el.querySelector(".bx-body") || {}).scrollTop || 0, was = el.dataset.sel;
    el.dataset.sel = sel;
    if(!sel) paintStats(el); else paintEditor(el);
    const b = el.querySelector(".bx-body"); if(b && was === String(sel)) b.scrollTop = keep;
  }
  function paintStats(el){
    const s = lastStats;
    const notes = s ? (s.notes || []).filter(n => !/Memory Fragments /.test(n)) : [];
    const unsup = s ? (s.unsupported || []) : [];
    const shRow = s && s.def_shield != null ? `<div class="bx-blk"><div class="sx-k">Derived</div><div class="bx-navstats"><span><small>Shield / Heal DEF</small><b>${esc(String(+(Number(s.def_shield) || 0).toFixed(1)))}</b></span></div></div>` : "";
    const notesBlk = notes.length || unsup.length
      ? `<div class="bx-blk"><div class="sx-k">Active stat effects</div>${notes.map(n => `<div class="bx-warn">${esc(n)}</div>`).join("")}${unsup.map(u => `<div class="bx-warn">not simulated: ${esc(u)}</div>`).join("")}</div>`
      : "";
    el.innerHTML = `<div class="bx-body"><div class="dk-ovhd"><b>Overview</b><span class="mut">Click a fragment slot to edit</span></div>
      ${s ? `${shRow}${notesBlk}<div class="bx-note">Full Battle Start stats are shown on the left. Set bonuses and equipment effects activate in battle.</div>` : `<div class="bx-empty">…</div>`}
      </div>`;
  }
  function openSetPopup(){
    const Fm = F(), m = member(), cur = fragOf(m, sel), R = recs(), cnt = setCounts();
    let d = document.getElementById("fragSetDlg");
    if(!d){
      d = document.createElement("dialog");
      d.id = "fragSetDlg";
      d.addEventListener("click", ev => { if(ev.target === d) d.close(); });
      d.addEventListener("close", () => {
        if(typeof hideTip === "function") hideTip();
        const tip = document.getElementById("tip");
        if(tip && d.contains(tip)){
          const gd = document.getElementById("gearDlg");
          (gd && gd.open ? gd : document.body).appendChild(tip);
        }
        d.innerHTML = "";
      });
      document.body.appendChild(d);
    }
    setQ = ""; setKind = "";
    const applySet = id => {
      const f = fragOf(member(), sel);
      if(f){ log("slot", sel, "set", f.set, "->", id); f.set = id; gearChanged(); }
      else { fragAdd(sel); const nf = fragOf(member(), sel); if(nf){ nf.set = id; log("slot", sel, "new piece set", id); gearChanged(); } }
      d.close();
    };
    const renderPop = (focus = false) => {
      const q = setQ.trim().toLowerCase();
      const list = Fm.sets.filter(S => {
        const minP = (S.tiers && S.tiers[0] && S.tiers[0].pieces) || 2;
        if(setKind === "4" && minP < 4) return false;
        if(setKind === "2" && minP !== 2) return false;
        if(!q) return true;
        return S.name.toLowerCase().includes(q) || S.tiers.some(t => stripMarkup(t.text).toLowerCase().includes(q));
      }).sort((a, b) => {
        const wa = cnt[a.id] ? 0 : 1, wb = cnt[b.id] ? 0 : 1;
        if(wa !== wb) return wa - wb;
        const ra = R.sets.has(a.id) ? 0 : 1, rb = R.sets.has(b.id) ? 0 : 1;
        return ra - rb;
      });
      const cards = list.map(S => {
        const on = cur && cur.set === S.id, worn = cnt[S.id] || 0, rec = R.sets.has(S.id);
        const pcs = S.tiers.map(t => `${t.pieces}pc`).join("/");
        const sum = S.tiers.map(t => `(${t.pieces}) ${esc(stripMarkup(t.text))}`).join(" · ");
        const tip = tipAttr([{title: `${S.name}${rec ? " ★ Recommended" : ""}`, desc: S.tiers.map(t => `<b>(${t.pieces})</b> ${t.html || CSB.richText(t.text)}`).join("<br>")}]);
        return `<button type="button" class="fset-card${on ? " on" : ""}${worn ? " worn" : ""}" data-set="${esc(S.id)}" ${tip}>
          <i class="fset-ic" style="background-image:url('${img(pieceIcon(S.id, sel))}')"></i>
          <div class="fset-t">
            <div class="fset-top"><b>${esc(S.name)}</b>${rec ? `<em class="fset-rec" title="Recommended">★</em>` : ""}<span class="fset-pc">${esc(pcs)}</span>${worn ? `<span class="fset-w">${worn} worn</span>` : ""}</div>
            <div class="fset-desc">${sum}</div>
          </div>
        </button>`;
      }).join("") || `<div class="bx-empty">Nothing matches.</div>`;
      const grid = d.querySelector(".fset-grid");
      if(grid){
        grid.innerHTML = cards;
        for(const b of grid.querySelectorAll("[data-set]")) b.onclick = () => applySet(b.dataset.set);
        return;
      }
      const tip = document.getElementById("tip");
      if(tip && d.contains(tip)) document.body.appendChild(tip);
      d.innerHTML = `<div class="bar"><h3>Choose Set <small class="mut">· ${ROMAN[sel - 1]} ${esc(slotName(sel))}</small></h3><button type="button" class="fset-close">Close</button></div>
        <div class="fset-fbar">
          <input class="bx-q fset-q" type="search" autocomplete="off" spellcheck="false" placeholder="Search ${Fm.sets.length} sets by name or bonus…" value="${esc(setQ)}">
          <div class="fset-chips">${[["", "All"], ["4", "4-piece"], ["2", "2-piece"]].map(([k, l]) => `<button type="button" class="sx-chip${setKind === k ? " on" : ""}" data-sk="${k}">${l}</button>`).join("")}</div>
        </div>
        <div class="fset-grid">${cards}</div>`;
      if(tip) d.appendChild(tip);
      d.querySelector(".fset-close").onclick = () => d.close();
      const qi = d.querySelector(".fset-q");
      qi.oninput = () => { setQ = qi.value; renderPop(false); };
      qi.onkeydown = ev => {
        if(ev.key === "Escape" && setQ){ ev.preventDefault(); ev.stopPropagation(); setQ = qi.value = ""; renderPop(false); }
        else if(ev.key === "Enter"){
          const items = d.querySelectorAll("[data-set]");
          if(items.length === 1){ ev.preventDefault(); applySet(items[0].dataset.set); }
        }
      };
      for(const cb of d.querySelectorAll("[data-sk]")) cb.onclick = () => {
        setKind = cb.dataset.sk;
        for(const x of d.querySelectorAll("[data-sk]")) x.classList.toggle("on", x.dataset.sk === setKind);
        renderPop(false);
      };
      for(const b of d.querySelectorAll("[data-set]")) b.onclick = () => applySet(b.dataset.set);
      if(focus) qi.focus({preventScroll: true});
    };
    if(!d.open) d.showModal();
    renderPop(true);
  }

  function paintEditor(el){
    const m = member(), Fm = F(), f = fragOf(m, sel), R = recs(), cnt = setCounts();
    const head = (sub, title, tags) => `<div class="sx-dhead pc-dh"><div class="sx-crumb"><span>${ROMAN[sel - 1]} · ${esc(slotName(sel))}</span><button type="button" class="pc-statback" data-act="back-stats" title="Return to Overview">‹ Overview</button></div><div class="sx-dtitle">${title}</div><div class="sx-dtags">${tags}</div>${sub}</div>`;
    if(!f){
      el.innerHTML = head("", "Empty slot", `<em>main stat: ${Fm.mains[sel].map(o => esc(o.label)).join(" / ")}</em>`)
        + `<div class="bx-body"><div class="bx-acts"><button data-act="add" class="bx-pri">Add fragment</button><button data-act="pick-set">Choose set…</button></div>
          <div class="bx-note">Add a fragment or pick a set directly to equip this slot.</div></div>`;
      el.querySelector('[data-act="add"]').onclick = () => fragAdd(sel);
      el.querySelector('[data-act="pick-set"]').onclick = () => openSetPopup();
      const bs0 = el.querySelector('[data-act="back-stats"]'); if(bs0) bs0.onclick = () => { sel = 0; render(); };
      return;
    }
    const S = setOf(f.set) || {name: f.set, tiers: []}, r = RAR(f.rarity), mx = maxLv(f.rarity);
    const u = fragUps(f), subs = (f.subs || []).filter(x => x.stat), used = [f.main].concat(subs.map(x => x.stat));
    if(subSel >= subs.length) subSel = Math.max(0, subs.length - 1);
    const subRows = [0, 1, 2, 3].map(j => { const x = subs[j], canNew = j === subs.length && (j < u.start || u.left > 0);
      if(x){ const tot = (x.rolls || [x.value]).reduce((a, b) => a + b, 0), nr = (x.rolls || [0]).length;
        return `<div class="pc-sub ${subSel === j ? "on" : ""}" data-j="${j}"><select class="pc-subsel" data-j="${j}" title="Change this substat">${[["", "— remove —"]].concat(Fm.subs.filter(o => o.stat === x.stat || !used.includes(o.stat)).map(o => [o.stat, o.label + (R.subs.includes(o.stat) ? " ★" : "")]))
          .map(([v, l]) => `<option value="${esc(v)}" ${v === x.stat ? "selected" : ""}>${esc(l)}</option>`).join("")}</select><span class="pc-rolls">${nr} roll${nr === 1 ? "" : "s"}</span><b>+${statVal(x.stat, tot)}</b></div>`; }
      if(canNew) return `<div class="pc-sub new"><select class="pc-subsel" data-j="${j}" title="Add a substat"><option value="">+ add a substat…</option>${Fm.subs.filter(o => !used.includes(o.stat)).map(o => `<option value="${esc(o.stat)}">${esc(o.label + (R.subs.includes(o.stat) ? " ★" : ""))}</option>`).join("")}</select></div>`;
      const need = Math.max(1, j - u.start + 1);
      return `<div class="pc-sub lock"><span>${esc((txt.ui_piece_reinforce_option || "Unlock upon upgrading {0}").replace("{0}", "+" + need))}</span></div>`; }).join("");
    const wornN = cnt[f.set] || 0;
    const setBtn = `<button type="button" class="pc-setpick" data-act="pick-set" title="Click to change fragment set">
      <i class="pc-pi" style="background-image:url('${img(pieceIcon(f.set, sel))}')"></i>
      <span><b>${esc(S.name)}</b><small>${S.tiers.map(t => t.pieces + "pc").join(" / ")}${wornN ? ` · ${wornN} worn` : ""}${R.sets.has(f.set) ? " · ★" : ""}</small></span>
      <em>Change…</em></button>`;
    el.innerHTML = head(`<i class="pc-big" style="background-image:url('${img(`rarity/bg_piece_item_rarity_${r}.sct`)}')"><i style="background-image:url('${img(pieceIcon(f.set, sel))}')"></i></i>`,
        esc(S.name), `<em>${esc(RAR_LABEL[f.rarity] || f.rarity)}</em><em>+${f.level} / ${mx}</em>`)
      + `<div class="bx-body">
        <div class="bx-blk"><div class="sx-k">Set</div>${setBtn}</div>
        <div class="bx-blk pc-row2"><div><div class="sx-k">Rarity</div><div class="sx-dchips pc-rar">${Fm.rarities.map(x => `<button class="sx-chip ${x.id === f.rarity ? "on" : ""}" data-r="${esc(x.id)}">${esc(RAR_LABEL[x.id] || x.id)}</button>`).join("")}</div></div>
          <div><div class="sx-k">Level</div><div class="sx-dchips pc-lvchips">${Array.from({length: mx + 1}, (_, lv) => `<button type="button" class="sx-chip${lv === f.level ? " on" : ""}" data-lv="${lv}" title="Upgrade level +${lv}">+${lv}</button>`).join("")}</div></div></div>
        <div class="bx-blk"><div class="sx-k">Main stat <small>${(R.mains[sel] || []).length ? "★ = recommended" : ""}</small></div>
          <div class="sx-dchips pc-mains">${Fm.mains[sel].map(o => `<button class="sx-chip ${o.stat === f.main ? "on" : ""}" data-m="${esc(o.stat)}">${esc(o.label)}${(R.mains[sel] || []).includes(o.stat) ? " ★" : ""}</button>`).join("")}</div>
          <div class="pc-mainv">${esc((Fm.mains[sel].find(o => o.stat === f.main) || {}).label || statLbl(f.main))} <b>+${statVal(f.main, mainVal(sel, f))}</b></div></div>
        <div class="bx-blk"><div class="sx-k">Substats <small>upgrades used ${u.used} / ${f.level}${u.left > 0 ? ` · <span class="pc-left">${u.left} left: ${u.n < 4 ? "add a substat" : "add a roll"}</span>` : ""}</small></div>${subRows}<div class="pc-tune"></div></div>
        <div class="bx-acts"><button data-act="del" class="bx-danger" title="Remove this slot's fragment">Remove fragment</button></div></div>`;
    for(const b of el.querySelectorAll("[data-lv]")) b.onclick = () => change(f, "level", +b.dataset.lv);
    for(const b of el.querySelectorAll("[data-r]")) b.onclick = () => change(f, "rarity", b.dataset.r);
    for(const b of el.querySelectorAll("[data-m]")) b.onclick = () => change(f, "main", b.dataset.m);
    for(const s of el.querySelectorAll(".pc-subsel")) { s.onclick = ev => ev.stopPropagation(); s.onchange = () => { const j = +s.dataset.j, v = s.value;
      if(!v && j >= subs.length) return; if(v && j >= subs.length) subSel = j; subChange(f, j, v); }; }
    for(const r2 of el.querySelectorAll(".pc-sub[data-j]")) r2.onclick = () => { subSel = +r2.dataset.j; render(); };
    el.querySelector('[data-act="pick-set"]').onclick = () => openSetPopup();
    el.querySelector('[data-act="del"]').onclick = () => fragDel(sel);
    const bs = el.querySelector('[data-act="back-stats"]'); if(bs) bs.onclick = () => { sel = 0; render(); };
    paintTuner(el.querySelector(".pc-tune"), f, subs[subSel], u);
  }
  // the selected substat's total (input + −/+ + slider over the totals the game's roll values make, U80) and rolls
  function paintTuner(box, f, x, u){
    if(!box || !x) return;
    const Fm = F(), o = Fm.subs.find(q2 => q2.stat === x.stat); if(!o) return;
    const rl = o.rolls[f.rarity], ul = o.ups[f.rarity], R = x.rolls || [];
    const T = rollTotals(rl, ul, R.length - 1), cur = T.near(R.reduce((a, b) => a + b, 0)), pc = Fm.pct.includes(x.stat);
    const canAdd = u.n >= 4 && u.left > 0;
    box.innerHTML = `<div class="pc-tl"><b>${esc(statLbl(x.stat))}</b><small>${R.length} roll${R.length === 1 ? "" : "s"}: ${R.map(v => statVal(x.stat, v)).join(" + ")}</small>
      <button class="rdel" ${R.length > 1 ? "" : "disabled"} title="Remove one upgrade roll">− roll</button>
      <button class="radd" ${canAdd ? "" : "disabled"} title="${canAdd ? `Add an upgrade roll (${statVal(x.stat, Math.min(...ul))}–${statVal(x.stat, Math.max(...ul))})` : u.n < 4 ? "Upgrades add a new substat first, until the piece has 4" : `No upgrades left at +${f.level}`}">+ roll</button></div>
      <div class="pc-ns" title="The game's roll values make ${T.list.length} possible totals for ${R.length} roll(s)"><button class="mi">−</button><input type="number" step="any" value="${+cur.toFixed(2)}"><button class="pl">+</button>${pc ? `<span class="u">%</span>` : ""}
      <input type="range" min="0" max="${T.list.length - 1}" value="${T.idx(cur)}"><span class="rng">${statVal(x.stat, T.list[0])}–${statVal(x.stat, T.list[T.list.length - 1])}</span></div>`;
    const inp = box.querySelector("input[type=number]"), rg = box.querySelector("input[type=range]");
    const setTo = (v, commit) => { const t = T.near(v); inp.value = +t.toFixed(2); rg.value = T.idx(t);
      if(commit){ const before = x.rolls.join(","); x.rolls = T.split(t); x.value = +t.toFixed(4);
        log("slot", sel, x.stat, "total", t, "rolls", before, "->", x.rolls.join(",")); gearChanged(); } };
    inp.onchange = () => setTo(+inp.value, true);
    rg.oninput = () => setTo(T.list[+rg.value], false);
    rg.onchange = () => setTo(T.list[+rg.value], true);
    box.querySelector(".mi").onclick = () => setTo(T.list[Math.max(0, T.idx(cur) - 1)], true);
    box.querySelector(".pl").onclick = () => setTo(T.list[Math.min(T.list.length - 1, T.idx(cur) + 1)], true);
    box.querySelector(".rdel").onclick = () => { x.rolls.pop(); const T2 = rollTotals(rl, ul, x.rolls.length - 1);
      x.rolls = T2.split(T2.near(x.rolls.reduce((a, b) => a + b, 0))); log("slot", sel, x.stat, "roll removed"); gearChanged(); };
    box.querySelector(".radd").onclick = () => { x.rolls.push(Math.max(...ul)); log("slot", sel, x.stat, "roll added"); gearChanged(); };
  }
  function change(f, k, v){
    const Fm = F();
    if(k === "level") v = Math.max(0, Math.min(maxLv(f.rarity), +v || 0));
    log("slot", f.slot, k, f[k], "->", v);
    f[k] = v;
    if(k === "rarity"){ f.level = Math.min(f.level, maxLv(f.rarity));
      const near = (list, a) => list.reduce((b, c) => Math.abs(c - a) < Math.abs(b - a) ? c : b, list[0]);
      (f.subs || []).forEach(x => { const o = Fm.subs.find(q2 => q2.stat === x.stat); if(!o || !x.rolls) return;
        x.rolls = x.rolls.map((a, i) => near(i ? o.ups[f.rarity] : o.rolls[f.rarity], a)); }); }
    if(k === "main") f.subs = (f.subs || []).filter(x => x.stat !== f.main);
    gearChanged();
  }
  function subChange(f, j, v){
    const Fm = F(); f.subs = (f.subs || []).filter(x => x.stat);
    log("slot", f.slot, "sub", j, (f.subs[j] || {}).stat || "-", "->", v || "removed");
    if(!v){ f.subs.splice(j, 1); }
    else { const o = Fm.subs.find(q2 => q2.stat === v), top = o ? Math.max(...o.rolls[f.rarity]) : 0;
      const keep = j < f.subs.length ? (f.subs[j].rolls || []).length - 1 : 0;   // a changed stat keeps its upgrade count
      const nx = {stat: v, rolls: [top].concat(o ? Array(Math.max(0, keep)).fill(Math.max(...o.ups[f.rarity])) : []), value: top};
      if(j < f.subs.length) f.subs[j] = nx; else f.subs.push(nx); }
    gearChanged();
  }

  function render(){
    if(!host || !GEAR.meta || !host.querySelector(".sx-mid")) return;
    (member().fragments || []).forEach(fragRolls);
    paintNav(); paintMid(); paintDet();
  }
  function stats(s){ lastStats = s; if(host && host.querySelector(".bx-navcol")) paintNav(); if(host && host.querySelector(".sx-det") && !sel) paintDet(); }
  function setRecNote(s, prof){
    recNote = s || "";
    if(prof && prof.auto_summary) advAutoSummary = prof.auto_summary;
    if(prof && prof.mode === "auto") seedAdvFromProfile(prof);
  }
  return {open, render, stats, setRecNote, getAdvOpts, getImpPayload, setImpResult, refreshSheet};
})();
