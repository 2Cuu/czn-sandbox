// Shared builder navigation, uniform Equipment & Mutation icon slots, live stats strip, engraving picker,
// and unified Equipment & Core of Mutation popup (all 3 gear slots + Mutation visible on the left,
// icon + full effect picker on the right).
"use strict";
const BX = (() => {
  const SECS = [["deck", "Deck & cards", "openBuilder", "bld"], ["gear", "Fragments", "openGear", "gearDlg"],
    ["pot", "Potentials", "openPot", "potDlg"]];
  const EQT = [["EQUIP_WEAPON", "Weapon", "ATK", "weapon", "weapons"], ["EQUIP_ARMOR", "Armor", "DEF", "armor", "armor"], ["EQUIP_ACC", "Accessory", "HP", "acc", "accessories"]];
  const RARN = {common: "Common", uncommon: "Uncommon", rare: "Rare", unique: "Unique", legend: "Legendary"};
  const RAR_ORD = ["legend", "unique", "rare", "uncommon", "common"];

  const charOf = m => (META && META.chars || []).find(c => c.id === String(m.char_id)) || {};
  const label = (sec, m) => { try{ return sec === "deck" ? epiLabel(m) : sec === "gear" ? gearLabel(m) : potLabel(m); } catch(e){ return ""; } };
  const portrait = id => img(`face/character/portrait_character_crop_${id}.sct`);
  const pips = (n, max) => `<span class="bx-pips" title="Ego Manifestation E${n}">${Array.from({length: max}, (_, k) => `<i class="${k < n ? "on" : ""}"></i>`).join("")}</span>`;

  let _gMetaRef = null, _gById = null;
  const gItem = id => {
    const gm = GEAR.meta;
    if(!gm) return undefined;
    if(_gMetaRef !== gm){ _gMetaRef = gm; _gById = new Map((gm.gear || []).map(x => [x.id, x])); }
    return _gById.get(id);
  };
  const gearOf = (m, ty) => {
    const list = (m && m.gear) || [];
    if(GEAR.meta){
      const cur = list.find(g => (gItem(g.id) || {}).type === ty);
      return {cur, it: cur && gItem(cur.id)};
    }
    return {cur: null, it: null};
  };
  const gIcon = it => it && it.icon ? (/^item\//.test(it.icon) ? it.icon : "item/" + it.icon) + ".sct" : "";
  const rarOf = it => String((it && it.rarity) || "").toLowerCase().replace(/^rarity_/, "");
  const gStyle = it => { const r = rarOf(it);
    return `background-image:url('${img(gIcon(it))}')${RARN[r] ? `,url('${img(`rarity/bg_icon_relic_rarity_${r}.sct`)}')` : ""}`; };
  const corSets = () => (typeof META !== "undefined" && META && Array.isArray(META.corruptions)) ? META.corruptions : [];
  const corFind = id => {
    if(!id) return null;
    for(const grp of corSets()){ const lv = (grp.levels || []).find(x => x.id === id); if(lv) return {grp, lv}; }
    return null;
  };
  const corIcon = () => typeof img === "function" ? img("item/currency_corruption_core.sct") : "";

  let _gearFetchP = null, _gearFetchChar = "";
  async function ensureGearMeta(cid, current = () => true){
    cid = String(cid);
    if(GEAR.meta && GEAR.metaChar === cid){ GEAR.error = null; return GEAR.meta; }
    GEAR.error = null;
    if(_gearFetchP && _gearFetchChar === cid) return _gearFetchP;
    _gearFetchChar = cid;
    _gearFetchP = fetch("api/gear/meta?char=" + encodeURIComponent(cid))
      .then(r => { if(!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(meta => { if(current()){ GEAR.meta = meta; GEAR.metaChar = cid; GEAR.error = null; } return meta; })
      .catch(e => { if(current()) GEAR.error = e.message || "Could not load equipment"; return null; })
      .finally(() => { if(_gearFetchChar === cid) _gearFetchP = null; });
    return _gearFetchP;
  }

  // ---------- 4 uniform icon-only Equipment + Mutation slots (used in Team tab & builder left rail) ----------
  function equipSlotBtnsHtml(m){
    return EQT.map(([ty, nm, stn, icName]) => {
      const {cur, it} = gearOf(m, ty), n = cur ? (cur.star || 5) : 0, sd = it && it.stars[n - 1];
      const engN = (cur && cur.engrave || []).length, ham = (cur && cur.hammer || []).length;
      const tip = it && sd ? tipAttr([{
        title: `${it.name} (${n}★ ${nm} · +${sd.main} ${stn})`,
        desc: (sd.html || esc(sd.text || ""))
          + (engN ? `<br><span class="hl">${engN} engraving${engN === 1 ? "" : "s"}</span>` : "")
          + (ham ? `<br><span class="hl">God's Hammer attached</span>` : "")
      }]) : `title="${nm}: empty — click to equip"`;
      const extraPip = (engN || ham) ? `<i class="bx-eqpip" aria-hidden="true"></i>` : "";
      return `<button type="button" class="bx-eqico${it ? " on r-" + rarOf(it) : ""}" data-eqopen="${ty}" ${tip} aria-label="${nm}${it ? ": " + esc(it.name) : " (empty)"}">
        <span class="bx-gi r-${it ? rarOf(it) : "none"}" style="${it ? gStyle(it) : `background-image:url('${img(`img/icon_comm/icon_comm_equip_${icName}.sct`)}')`}"></span>
        ${n ? `<em class="bx-eqbdg">${n}★</em>` : ""}${extraPip}
      </button>`;
    }).join("");
  }
  function mutationSlotBtnHtml(m){
    const cf = corFind(m && m.corruption), ic = corIcon();
    const mutTip = cf ? tipAttr([{title: `${cf.lv.name} (Core of Mutation)`, desc: cf.lv.html || esc(cf.lv.desc)}]) : `title="Core of Mutation: none — click to equip"`;
    const mutBdg = cf && cf.grp.levels.length > 1 ? `<em class="bx-eqbdg mut">Lv${cf.lv.level}</em>` : (cf ? `<em class="bx-eqbdg mut">On</em>` : "");
    return `<button type="button" class="bx-eqico bx-eqmut${m && m.corruption ? " on" : ""}" data-eqopen="MUTATION" ${mutTip} aria-label="Core of Mutation${cf ? ": " + esc(cf.lv.name) : " (none)"}">
      ${ic ? `<span class="bx-gi dk-muti" style="background-image:url('${ic}')"></span>` : `<span class="bx-gi dk-muti">✦</span>`}${mutBdg}
    </button>`;
  }
  function equipIconsHtml(m){
    return `<div class="bx-eqicons">${equipSlotBtnsHtml(m)}<span class="bx-eqsep" aria-hidden="true"></span>${mutationSlotBtnHtml(m)}</div>`;
  }
  function equipSplitHtml(m){
    return `<div class="teq-split">
      <div class="teq-grp"><div class="sx-k">Equipment</div><div class="teq-row eq3">${equipSlotBtnsHtml(m)}</div></div>
      <div class="teq-grp mut"><div class="sx-k">Mutation</div><div class="teq-row eq1">${mutationSlotBtnHtml(m)}</div></div>
    </div>`;
  }

  // ---------- left column ----------
  function nav(sec, i){
    const mem = team.map((m, j) => { const c = charOf(m);
      return `<button class="bx-mem ${j === i ? "on" : ""}" data-j="${j}" title="${esc(c.name || m.char_id)}: open this member's ${esc((SECS.find(s => s[0] === sec) || [])[1] || "")}">
        <span class="bx-por" style="background-image:url('${portrait(m.char_id)}')"></span>
        <span class="bx-mt"><b>${esc(c.name || String(m.char_id))}</b><small>LV ${m.level || 60} · ${esc(c.cls_name || c.cls || "")}</small>${pips(m.limit | 0, 6)}</span>
        <span class="bx-no">${j + 1}</span></button>`; }).join("");
    const m = team[i];
    const secs = SECS.map(([id, t]) =>
      `<button class="bx-sec ${id === sec ? "on" : ""}" data-sec="${id}"><b>${t}</b><small>${esc(label(id, m))}</small></button>`
    ).join("");
    return `<div class="sx-sec">Team</div><div class="bx-mems">${mem}</div>`
      + `<div class="sx-sec">Equipment</div>${equipIconsHtml(m)}`
      + `<div class="sx-sec">Build</div><div class="bx-secs">${secs}</div>`;
  }
  function wireNav(host, sec, i){
    for(const b of host.querySelectorAll(".bx-mem")) b.onclick = () => { const j = +b.dataset.j; if(j !== i) go(sec, j); };
    for(const b of host.querySelectorAll(".bx-sec")) b.onclick = () => { if(b.dataset.sec !== sec) go(b.dataset.sec, i); };
    for(const b of host.querySelectorAll("[data-eqopen]")) b.onclick = () => openGearPopup(i, b.dataset.eqopen);
  }
  function go(sec, j){
    const s = SECS.find(x => x[0] === sec); if(!s) return;
    for(const [, , , d] of SECS){ const el = document.getElementById(d); if(el && el.open && d !== s[3]) el.close(); }
    console.info("[bx] go", sec, "member", j);
    window[s[2]](j);
  }

  const STAT_LABELS = {
    S_ATK_INC_ADD_OUT: "ATK", S_ATK_INC_ADD_IN: "ATK", S_ATK_INC_RATE_OUT: "ATK%", S_ATK_INC_RATE_IN: "ATK%",
    S_DEF_INC_ADD_OUT: "DEF", S_DEF_INC_ADD_IN: "DEF", S_DEF_INC_RATE_OUT: "DEF%", S_DEF_INC_RATE_IN: "DEF%",
    S_HP_INC_ADD_OUT: "HP", S_HP_INC_ADD_IN: "HP", S_HP_INC_RATE_OUT: "HP%", S_HP_INC_RATE_IN: "HP%",
    S_HP_MAX_UP_PCT: "Max HP%",
    S_CRI: "Crit", S_CRI_INC_ADD: "Crit", S_CRI_INC_ADD_IN: "Crit",
    S_CRI_DMG_RATE: "Crit Dmg", S_CRI_DMG_RATE_INC_ADD: "Crit Dmg",
    S_CHARGING_POWER: "EP Charge", S_CHARGING_POWER_INC_ADD: "EP Charge",
    S_ADDI_ATK_DMG_RATE: "Extra Dmg", S_ADDI_ATK_DMG_RATE_INC_ADD: "Extra Dmg",
    S_DOT_ATK_DMG_RATE: "DoT Dmg", S_DOT_ATK_DMG_RATE_INC_ADD: "DoT Dmg",
    S_RED_DMG_RATE: "Passion Dmg", S_RED_DMG_RATE_INC_ADD: "Passion Dmg",
    S_GREEN_DMG_RATE: "Order Dmg", S_GREEN_DMG_RATE_INC_ADD: "Order Dmg",
    S_BLUE_DMG_RATE: "Justice Dmg", S_BLUE_DMG_RATE_INC_ADD: "Justice Dmg",
    S_PURPLE_DMG_RATE: "Void Dmg", S_PURPLE_DMG_RATE_INC_ADD: "Void Dmg",
    S_ORANGE_DMG_RATE: "Instinct Dmg", S_ORANGE_DMG_RATE_INC_ADD: "Instinct Dmg",
  };
  const statLabel = k => STAT_LABELS[k] || String(k || "").replace(/^S_/, "").replace(/_(INC_ADD|INC_RATE|RATE|ADD|OUT|IN)\b/g, "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());

  function statsBlockHtml(st, title = "Battle start", extraHtml = ""){
    if(!st) return `<div class="sx-sec">${esc(title)}</div><div class="bx-navstats mut">…</div>`;
    const fmtN = v => Math.round(Number(v) || 0).toLocaleString("en-US");
    const fmtP = v => `${+(Number(v) || 0).toFixed(1)}%`;
    const cells = [
      ["ATK", fmtN(st.atk)],
      ["DEF", fmtN(st.def)],
      ["HP", fmtN(st.hp)],
      ["Crit", fmtP(st.crit)],
      ["Crit Dmg", fmtP(st.crit_dmg)],
      ["EP Chg", fmtP(st.ep_charge ?? 0)],
    ];
    for(const [k, v] of Object.entries(st.extra || {})){
      if(Number(v)) cells.push([statLabel(k), `+${+(Number(v)).toFixed(1)}%`]);
    }
    return `<div class="sx-sec">${esc(title)}</div><div class="bx-navstats">${cells.map(([k, v]) => `<span><small>${esc(k)}</small><b>${esc(v)}</b></span>`).join("")}</div>${extraHtml || ""}`;
  }

  // ---------- unified Equipment & Core of Mutation popup (#equipDlg) ----------
  // Left: ALL 3 equip slots (Weapon, Armor, Accessory) + Core of Mutation visible together at a glance.
  // Right: Uniform icon-tile picker for whichever slot is selected on the left.
  const EQ = {i: 0, slot: "EQUIP_WEAPON", q: "", rar: "", planet: "", engOpen: false, mutQ: "", mutKind: "", prevTipParent: null, seq: 0};

  function notifyGearChanged(){
    if(typeof renderSlots === "function") renderSlots();
    if(typeof setupSave === "function") setupSave();
    if(document.getElementById("bld")?.open && typeof DECKUI !== "undefined" && DECKUI.onGearChanged) DECKUI.onGearChanged();
    if(document.getElementById("gearDlg")?.open && typeof gearChanged === "function") gearChanged();
    if(document.getElementById("potDlg")?.open){
      if(typeof POTUI !== "undefined" && POTUI.render) POTUI.render();
      if(typeof potStats === "function") potStats();
    }
  }

  function ensureEquipDlg(){
    let d = document.getElementById("equipDlg");
    if(d) return d;
    d = document.createElement("dialog");
    d.id = "equipDlg";
    d.addEventListener("click", ev => { if(ev.target === d) d.close(); });
    d.addEventListener("close", () => {
      EQ.seq++; EQ.engOpen = false;
      if(typeof hideTip === "function") hideTip();
      const tip = document.getElementById("tip");
      if(tip && d.contains(tip)){
        const prev = EQ.prevTipParent;
        if(prev && prev.isConnected && (prev === document.body || prev.open)) prev.appendChild(tip);
        else document.body.appendChild(tip);
      }
      EQ.prevTipParent = null;
      d.innerHTML = "";
    });
    document.body.appendChild(d);
    return d;
  }

  async function openGearPopup(slotIdx, initSlot = "EQUIP_WEAPON"){
    const m = team && team[slotIdx]; if(!m) return;
    const d = ensureEquipDlg();
    EQ.i = slotIdx;
    EQ.slot = initSlot || "EQUIP_WEAPON";
    EQ.q = ""; EQ.rar = ""; EQ.engOpen = false; EQ.mutQ = ""; EQ.mutKind = "";
    const seq = ++EQ.seq;
    const tip = document.getElementById("tip");
    if(!d.open){
      EQ.prevTipParent = tip ? tip.parentElement : null;
      d.innerHTML = `<div class="bar"><h3 id="eqTitle">Equipment</h3><button type="button" class="primary eq-done">Done</button></div><div class="bx-empty">Loading equipment…</div>`;
      d.querySelector(".eq-done").onclick = () => d.close();
      d.showModal();
      if(tip) d.appendChild(tip);
    }
    await Promise.all([ensureGearMeta(m.char_id, () => EQ.seq === seq && d.open), SEA.load()]);
    if(EQ.seq !== seq || !d.open) return;
    renderEquipPopup(true);
  }

  function renderEquipPopup(focusSearch = false){
    const d = document.getElementById("equipDlg"), m = team && team[EQ.i];
    if(!d || !d.open || !m) return;
    const c = charOf(m);
    const leftScroll = d.querySelector(".eq-worn")?.scrollTop || 0;
    const rightScroll = d.querySelector(".eq-grid, .cor-grid")?.scrollTop || 0;

    const tip = document.getElementById("tip");
    if(tip && d.contains(tip)) document.body.appendChild(tip);
    d.innerHTML = `<div class="bar"><h3 id="eqTitle">Equipment <small class="mut">· ${esc(c.name || m.char_id)}</small></h3><button type="button" class="primary eq-done">Done</button></div>
      <div class="eq-split"><div class="eq-worn"></div><div class="eq-pickcol"></div></div>`;
    d.querySelector(".eq-done").onclick = () => d.close();
    if(tip) d.appendChild(tip);

    paintWornPane(d, d.querySelector(".eq-worn"), m);
    if(EQ.slot === "MUTATION") paintMutationPicker(d.querySelector(".eq-pickcol"), m, focusSearch);
    else paintItemPicker(d.querySelector(".eq-pickcol"), m, EQ.slot, focusSearch);

    const wEl = d.querySelector(".eq-worn"); if(wEl && leftScroll) wEl.scrollTop = leftScroll;
    const gEl = d.querySelector(".eq-grid, .cor-grid"); if(gEl && !focusSearch && rightScroll) gEl.scrollTop = rightScroll;
  }

  function paintWornPane(d, host, m){
    const eqCards = EQT.map(([ty, nm, stn, icName]) => {
      const {cur, it} = gearOf(m, ty), on = EQ.slot === ty;
      const n = cur ? (cur.star || 5) : 0, sd = it && it.stars[n - 1], r = it ? rarOf(it) : "none";
      const starsHtml = it ? `<span class="bx-stars">${[1, 2, 3, 4, 5].map(k => `<s data-s="${k}" class="${k <= n ? "on" : ""}" title="${k} star${k > 1 ? "s" : ""}">★</s>`).join("")}</span>` : "";
      const engN = (cur && cur.engrave || []).length, hamN = (cur && cur.hammer || []).length;
      const offPlanet = Boolean(EQ.planet && it && !(Array.isArray(it.planets) && it.planets.includes(EQ.planet)));
      const badges = ((!on && (engN || hamN)) || offPlanet) ? `<div class="eq-wtags">${!on && engN ? `<span>${engN} eng</span>` : ""}${!on && hamN ? `<span>Hammer</span>` : ""}${offPlanet ? `<span class="eq-woff" title="Not obtainable on the selected planet">not on planet</span>` : ""}</div>` : "";
      return `<div class="eq-wslot${on ? " on" : ""}${it ? "" : " empty"}" data-wslot="${ty}">
        <div class="eq-whd">
          <i class="bx-gi r-${r}" style="${it ? gStyle(it) : `background-image:url('${img(`img/icon_comm/icon_comm_equip_${icName}.sct`)}')`}"></i>
          <div class="eq-wt">
            <div class="eq-wk"><span>${nm}</span>${sd ? `<b>+${sd.main} ${stn}</b>` : ""}${starsHtml}</div>
            <div class="eq-wnm">${it ? esc(it.name) : `Empty — click to pick`}</div>
          </div>
          ${it ? `<button type="button" class="eq-wx" data-un="${ty}" title="Unequip ${nm}">×</button>` : ""}
        </div>
        ${it && sd ? `<div class="eq-wdesc desc">${sd.html || esc(sd.text || "")}${on && typeof gearNbNote === "function" ? gearNbNote(sd.nb) : ""}</div>` : ""}
        ${badges}
        ${on && it && cur ? eqExtrasHtml(cur, it, m) : ""}
      </div>`;
    }).join("");

    const cf = corFind(m.corruption), ic = corIcon(), mutOn = EQ.slot === "MUTATION";
    const mutPills = cf && cf.grp.levels.length > 1
      ? `<div class="cor-pills">${cf.grp.levels.map(l => `<button type="button" class="cor-lv${l.id === m.corruption ? " on" : ""}" data-cor="${esc(l.id)}">Lv.${l.level}</button>`).join("")}</div>` : "";
    const mutCard = `<div class="eq-wslot eq-wmut${mutOn ? " on" : ""}${cf ? "" : " empty"}" data-wslot="MUTATION">
      <div class="eq-whd">
        ${ic ? `<i class="bx-gi dk-muti" style="background-image:url('${ic}')"></i>` : `<i class="bx-gi dk-muti">✦</i>`}
        <div class="eq-wt">
          <div class="eq-wk"><span>Core of Mutation</span>${cf ? `<em class="cor-tag">${cf.lv.kind === "stat" ? "Stat" : "Effect"}</em>` : ""}</div>
          <div class="eq-wnm">${cf ? (cf.lv.html_name || esc(cf.lv.name)) : (m.corruption ? esc(m.corruption) : "None — click to pick")}</div>
        </div>
        ${m.corruption ? `<button type="button" class="eq-wx" data-un="MUTATION" title="Remove Core of Mutation">×</button>` : ""}
      </div>
      ${cf ? `<div class="eq-wdesc desc">${cf.lv.html || esc(cf.lv.desc)}</div>${mutPills}` : ""}
    </div>`;

    host.innerHTML = eqCards + mutCard;

    for(const card of host.querySelectorAll("[data-wslot]")){
      const ty = card.dataset.wslot;
      card.onclick = ev => {
        if(ev.target.closest("button, select, input, [data-s], .sea-pk")) return;
        if(EQ.slot !== ty){ EQ.slot = ty; EQ.q = ""; EQ.rar = ""; EQ.engOpen = false; renderEquipPopup(true); }
      };
      for(const s of card.querySelectorAll("[data-s]")) s.onclick = ev => {
        ev.stopPropagation();
        const {cur} = gearOf(m, ty);
        if(cur){ cur.star = +s.dataset.s; console.info("[bx] gear", ty, "star", cur.star); notifyGearChanged(); renderEquipPopup(false); }
      };
    }
    for(const x of host.querySelectorAll("[data-un]")) x.onclick = ev => {
      ev.stopPropagation();
      const ty = x.dataset.un;
      if(ty === "MUTATION"){ delete m.corruption; console.info("[bx] corruption clear"); }
      else { m.gear = (m.gear || []).filter(g => (gItem(g.id) || {}).type !== ty); console.info("[bx] gear", ty, "removed"); }
      EQ.engOpen = false; notifyGearChanged(); renderEquipPopup(false);
    };
    for(const b of host.querySelectorAll(".eq-wmut [data-cor]")) b.onclick = ev => {
      ev.stopPropagation();
      m.corruption = b.dataset.cor;
      notifyGearChanged(); renderEquipPopup(false);
    };
    const eb = host.querySelector("[data-engadd]");
    if(eb) eb.onclick = ev => {
      ev.stopPropagation(); EQ.engOpen = !EQ.engOpen; renderEquipPopup(false);
      if(EQ.engOpen){
        const el = d.querySelector(".bx-engl"), q = el && el.querySelector(".bx-q");
        if(q) q.focus({preventScroll: true});
        if(el && el.scrollIntoView) el.scrollIntoView({block: "nearest"});
      }
    };
    const engBox = host.querySelector(".bx-engl");
    if(engBox && SEA.meta){
      const {cur} = gearOf(m, EQ.slot), s = m.season, used = {};
      for(const eid of (cur && cur.engrave || [])) used[eid] = (used[eid] || 0) + 1;
      engPick(engBox, SEA.meta.gear_engraves.filter(o => s == null || o.season === s), {
        used, showSeason: s == null,
        onClose: () => { EQ.engOpen = false; renderEquipPopup(false); },
        onPick: id => {
          if(cur && id){ cur.engrave = (cur.engrave || []).concat([id]); console.info("[bx] gear", EQ.slot, "engrave", id); }
          EQ.engOpen = false; notifyGearChanged(); renderEquipPopup(false);
        },
      });
    }
    for(const x of host.querySelectorAll("[data-engx]")) x.onclick = ev => {
      ev.stopPropagation();
      const {cur} = gearOf(m, EQ.slot); if(!cur) return;
      cur.engrave = (cur.engrave || []).filter((_, k) => k !== +x.dataset.engx);
      if(!cur.engrave.length) delete cur.engrave;
      notifyGearChanged(); renderEquipPopup(false);
    };
    const hs = host.querySelector("[data-ham]");
    if(hs) hs.onchange = () => {
      const {cur} = gearOf(m, EQ.slot); if(!cur) return;
      if(hs.value) cur.hammer = [hs.value]; else delete cur.hammer;
      console.info("[bx] gear", EQ.slot, "hammer", hs.value || "-");
      notifyGearChanged(); renderEquipPopup(false);
    };
  }

  function paintItemPicker(host, m, ty, focusSearch){
    if(!GEAR.meta){
      host.innerHTML = `<div class="bx-empty">${GEAR.error ? `Could not load equipment (${esc(GEAR.error)}).` : "Loading equipment…"}</div>`;
      return;
    }
    const [, nm, stn, , pl] = EQT.find(x => x[0] === ty) || EQT[0];
    const {it} = gearOf(m, ty);
    const planets = Array.isArray(GEAR.meta.planets) ? GEAR.meta.planets : [];
    if(EQ.planet && !planets.some(p => p.id === EQ.planet)) EQ.planet = "";
    const poolBase = GEAR.meta.gear.filter(x => {
      if(x.type !== ty) return false;
      if(EQ.planet) return Array.isArray(x.planets) && x.planets.includes(EQ.planet);
      return GEAR.chaos || !x.chaos || (it && it.id === x.id);
    });
    const presentRars = RAR_ORD.filter(r => poolBase.some(x => rarOf(x) === r));
    if(EQ.rar && !presentRars.includes(EQ.rar)) EQ.rar = "";
    const seasonP = planets.filter(p => p.season != null).slice().sort((a, b) => b.season - a.season);
    const baseP = planets.filter(p => p.season == null);
    const pOptsHtml = planets.length ? `<select class="eq-psel${EQ.planet ? " on" : ""}" title="Filter to equipment obtainable on a specific Chaos planet (Save Data legal)">
        <option value="">All planets</option>
        ${seasonP.length ? `<optgroup label="Seasonal Chaos">${seasonP.map(p => `<option value="${esc(p.id)}"${EQ.planet === p.id ? " selected" : ""}>S${p.season} · ${esc(p.name)}</option>`).join("")}</optgroup>` : ""}
        ${baseP.length ? `<optgroup label="Standard Chaos">${baseP.map(p => `<option value="${esc(p.id)}"${EQ.planet === p.id ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>` : ""}
      </select>` : "";

    host.innerHTML = `<div class="eq-fbar">
        <span class="eq-ftitle">${nm}</span>
        <input class="bx-q eq-q" type="search" autocomplete="off" spellcheck="false" placeholder="Search ${poolBase.length} ${pl} by name or effect…" value="${esc(EQ.q)}">
        ${pOptsHtml}
        <label class="eq-chaos${EQ.planet ? " dim" : ""}" title="${EQ.planet ? "Clear planet filter to show run-only equipment" : "Show roguelike / mode-only equipment"}"><input type="checkbox" ${GEAR.chaos ? "checked" : ""} ${EQ.planet ? "disabled" : ""}> Run-only</label>
      </div>
      ${presentRars.length > 1 ? `<div class="eq-rars"><button type="button" class="sx-chip${!EQ.rar ? " on" : ""}" data-er="">All</button>${presentRars.map(r => `<button type="button" class="sx-chip${EQ.rar === r ? " on" : ""}" data-er="${r}">${RARN[r]}</button>`).join("")}</div>` : ""}
      <div class="eq-grid"></div>`;

    const grid = host.querySelector(".eq-grid"), qInp = host.querySelector(".eq-q");
    const equip = id => {
      const prev = gearOf(m, ty).cur;
      if(prev && prev.id === id) return;
      m.gear = (m.gear || []).filter(x => (gItem(x.id) || {}).type !== ty);
      m.gear.push({id, star: 5});
      EQ.engOpen = false;
      console.info("[bx] gear", ty, "->", id);
      notifyGearChanged();
      renderEquipPopup(false);
    };

    const renderGrid = () => {
      const qs = EQ.q.trim().toLowerCase();
      const list = poolBase.filter(x => {
        if(EQ.rar && rarOf(x) !== EQ.rar) return false;
        if(!qs) return true;
        return x.name.toLowerCase().includes(qs) || stripMarkup((x.stars[4] || {}).text || "").toLowerCase().includes(qs);
      });
      grid.innerHTML = list.map(x => {
        const r = rarOf(x), sd5 = x.stars[4] || x.stars[0] || {}, isOn = it && it.id === x.id;
        const descHtml = sd5.html || esc(sd5.text || "");
        return `<button type="button" class="eq-tile${isOn ? " on" : ""}" data-id="${esc(x.id)}">
          <span class="bx-gi r-${r}" style="${gStyle(x)}"></span>
          <span class="eq-tbody">
            <span class="eq-thead">
              <b class="eq-tname">${esc(x.name)}</b>
              ${x.chaos ? `<em class="eq-trun">Run</em>` : ""}
              ${sd5.main ? `<em class="eq-tstat">+${sd5.main} ${stn}</em>` : ""}
              ${isOn ? `<em class="eq-tchk" aria-hidden="true">✓</em>` : ""}
            </span>
            ${descHtml ? `<span class="eq-tdesc desc">${descHtml}</span>` : ""}
          </span>
        </button>`;
      }).join("") || `<div class="bx-empty">Nothing matches.</div>`;
      for(const b of grid.querySelectorAll(".eq-tile")) b.onclick = () => equip(b.dataset.id);
    };
    renderGrid();

    qInp.oninput = () => { EQ.q = qInp.value; renderGrid(); };
    qInp.onkeydown = ev => {
      if(ev.key === "Escape" && EQ.q){ ev.preventDefault(); ev.stopPropagation(); EQ.q = qInp.value = ""; renderGrid(); }
      else if(ev.key === "Enter"){ const f = grid.querySelector(".eq-tile"); if(f){ ev.preventDefault(); equip(f.dataset.id); } }
    };
    host.querySelector(".eq-chaos input").onchange = ev => { GEAR.chaos = ev.target.checked; renderEquipPopup(false); };
    const pSel = host.querySelector(".eq-psel");
    if(pSel) pSel.onchange = () => { EQ.planet = pSel.value; renderEquipPopup(false); };
    for(const rb of host.querySelectorAll("[data-er]")) rb.onclick = () => { EQ.rar = rb.dataset.er; renderEquipPopup(false); };
    if(focusSearch) qInp.focus({preventScroll: true});
  }

  function paintMutationPicker(host, m, focusSearch){
    const sets = corSets(), curId = m.corruption || "";
    const setCor = id => {
      if(id) m.corruption = id; else delete m.corruption;
      console.info("[bx] corruption", id || "clear");
      notifyGearChanged();
      renderEquipPopup(false);
    };
    host.innerHTML = `<div class="eq-fbar">
        <span class="eq-ftitle">Mutation</span>
        <input class="bx-q cor-q" type="search" autocomplete="off" spellcheck="false" value="${esc(EQ.mutQ)}" placeholder="Search ${sets.length} mutations by name or effect…">
      </div>
      <div class="eq-rars">${[["", "All"], ["stat", "Stat"], ["effect", "Effect"]].map(([k, l]) =>
        `<button type="button" class="sx-chip${EQ.mutKind === k ? " on" : ""}" data-mk="${k}">${l}</button>`).join("")}</div>
      <div class="cor-grid"></div>`;

    const grid = host.querySelector(".cor-grid"), qi = host.querySelector(".cor-q");
    const renderList = () => {
      const q = EQ.mutQ.trim().toLowerCase();
      const shown = sets.filter(g => (!EQ.mutKind || g.kind === EQ.mutKind) && (!q || g.name.toLowerCase().includes(q)
        || (g.levels || []).some(l => (l.name || "").toLowerCase().includes(q) || stripMarkup(l.html || l.desc || "").toLowerCase().includes(q))));
      if(!shown.length){ grid.innerHTML = `<div class="bx-empty">No matching mutations.</div>`; return; }
      grid.innerHTML = shown.map(g => {
        const active = g.levels.find(l => l.id === curId) || null, defLv = active || g.levels[g.levels.length - 1];
        const lvs = g.levels.length > 1
          ? g.levels.map(l => `<button type="button" class="cor-lv${l.id === curId ? " on" : ""}" data-cor="${esc(l.id)}" title="${esc(stripMarkup(l.html || l.desc || ""))}">Lv.${l.level}</button>`).join("")
          : `<button type="button" class="cor-lv${defLv.id === curId ? " on" : ""}" data-cor="${esc(defLv.id)}">${defLv.id === curId ? "Equipped" : "Equip"}</button>`;
        return `<div class="cor-grp${active ? " on" : ""}" data-set="${esc(g.set)}">
          <div class="cor-gtop"><span class="cor-gnm">${g.html_name || esc(g.name)}</span><span class="cor-tag">${g.kind === "stat" ? "Stat" : "Effect"}</span></div>
          <div class="cor-desc desc">${defLv.html || esc(defLv.desc)}</div>
          <div class="cor-pills">${lvs}</div>
        </div>`;
      }).join("");
      const bySet = new Map(shown.map(g => [g.set, g]));
      for(const row of grid.querySelectorAll(".cor-grp")){
        const g = bySet.get(row.dataset.set), descEl = row.querySelector(".cor-desc");
        const active = g && g.levels.find(l => l.id === curId), defLv = active || (g && g.levels[g.levels.length - 1]);
        row.onclick = ev => { if(!ev.target.closest("[data-cor]") && defLv) setCor(active ? "" : defLv.id); };
        row.onmouseleave = () => { if(defLv && descEl) descEl.innerHTML = defLv.html || esc(defLv.desc); };
        for(const b of row.querySelectorAll("[data-cor]")){
          const lv = g && g.levels.find(l => l.id === b.dataset.cor);
          b.onmouseenter = b.onfocus = () => { if(lv && descEl) descEl.innerHTML = lv.html || esc(lv.desc); };
          b.onclick = ev => { ev.stopPropagation(); setCor(b.dataset.cor === curId ? "" : b.dataset.cor); };
        }
      }
    };
    renderList();
    qi.oninput = () => { EQ.mutQ = qi.value; renderList(); };
    qi.onkeydown = ev => { if(ev.key === "Escape" && EQ.mutQ){ ev.preventDefault(); ev.stopPropagation(); EQ.mutQ = qi.value = ""; renderList(); } };
    for(const b of host.querySelectorAll("[data-mk]")) b.onclick = () => { EQ.mutKind = b.dataset.mk; renderEquipPopup(false); };
    if(focusSearch) qi.focus({preventScroll: true});
  }

  function eqExtrasHtml(cur, it, m){
    const S = window.SEA && SEA.meta; if(!S) return "";
    const s = m ? m.season : null, eo = S.gear_engraves, eng = cur.engrave || [], ham = cur.hammer || [];
    const offer = eo.filter(o => s == null || o.season === s), showEng = offer.length || eng.length, showHam = s == null || s === 2 || ham.length;
    if(!showEng && !showHam) return "";
    const off = sea => s != null && sea != null && sea !== s ? ` <i class="dk-rule">Season ${sea}</i>` : "";
    const chips = eng.map((id, k) => { const o = eo.find(x => x.id === id);
      return `<span class="bx-chipx" data-kind="${esc(o ? o.kind : "")}" title="${esc(o ? `${o.type}: ${o.text} (${o.id})` : id)}">${o && o.icon ? `<img class="sea-ic" src="${img(o.icon)}" alt="">` : ""}<em>${esc(o ? o.type : "?")}</em><span class="bx-chipt">${esc(o ? o.text : id)}${off(o && o.season)}</span><button data-engx="${k}" title="Remove this engraving">×</button></span>`; }).join("");
    const same = GEAR.meta.gear.filter(x => x.type === it.type && x.id !== it.id && (!x.chaos || ham.includes(x.id)));
    const kinds = [...new Set(offer.map(o => o.type))].join(" / ");
    return `<div class="bx-eqx">${showEng ? `<div class="bx-eqxk">Engravings <small>${kinds ? esc(kinds) : ""}</small></div>${chips}
      ${offer.length ? `<button type="button" class="bx-engadd" data-engadd>${EQ.engOpen ? "Close picker" : "+ Add engraving…"}</button>${EQ.engOpen ? `<div class="bx-engl"></div>` : ""}` : ""}` : ""}
      ${showHam ? `<div class="bx-eqxk">God's Hammer <small>${it.hammer ? "adds another item's effect" : "<i class='dk-rule'>not allowed in-game here</i>"}${off(2)}</small></div>
      <select data-ham title="God's Hammer"><option value="">None</option>${same.map(x => `<option value="${esc(x.id)}" ${ham[0] === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}</div>`;
  }

  // ---------- shared engraving picker (gear & Persona cards) ----------
  const CAT_WORDS = {CARD_ATK: "attack atk", CARD_SKILL: "skill", CARD_UPGRADE: "upgrade"};
  function hlText(str, terms){
    const lead = /^([^:.,]{1,28}:)\s*/.exec(str);
    const body = lead ? str.slice(lead[0].length) : str;
    const mark = s => {
      if(!terms.length) return esc(s);
      const re = new RegExp(terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
      let out = "", last = 0, m;
      while((m = re.exec(s))){
        if(m.index > last) out += esc(s.slice(last, m.index));
        out += `<mark class="sea-hl">${esc(m[0])}</mark>`;
        last = m.index + m[0].length;
        if(!m[0].length) re.lastIndex++;
      }
      return out + esc(s.slice(last));
    };
    return (lead ? `<b class="sea-lead">${mark(lead[1])}</b> ` : "") + mark(body);
  }
  function engPick(box, opts, o){
    const kinds = [...new Set(opts.map(x => x.kind))];
    const hasFit = opts.some(x => x.fits === false);
    const indexed = opts.map(x => {
      const vis = [x.text || "", x.type || "", x.kind || "", (x.classes || []).join(" "),
        (x.cats || []).map(c => CAT_WORDS[c] || c).join(" "),
        x.season != null ? `s${x.season} season ${x.season}` : ""].join(" ").toLowerCase();
      const id = (x.id || "").toLowerCase();
      return {x, vis, hay: id ? `${vis} ${id}` : vis};
    });
    const validK = v => v === "all" || kinds.includes(v);
    let k = box.dataset.k && validK(box.dataset.k) ? box.dataset.k : (o.kind && kinds.includes(o.kind) ? o.kind : (kinds.length > 1 ? "all" : kinds[0]));
    let q = "", fitOnly = false, hi = -1;
    const used = o.used || {};
    box.classList.add("sea-pk");
    box.innerHTML = `<div class="sea-pkh"><input class="bx-q" type="search" autocomplete="off" spellcheck="false" placeholder="search ${opts.length} engravings…">`
      + (hasFit ? `<label class="sea-fit" title="Hide engravings for other card types"><input type="checkbox"> Fits only</label>` : "")
      + (o.cur ? `<button class="bx-un sea-clr" data-pick="" title="Clear this slot">Clear</button>` : "")
      + `</div><div class="sea-tabs"></div><div class="sea-list"></div>`;
    const inp = box.querySelector(".bx-q"), tabsEl = box.querySelector(".sea-tabs"), listEl = box.querySelector(".sea-list");
    const fitCb = box.querySelector(".sea-fit input"), clrBtn = box.querySelector(".sea-clr");
    if(clrBtn) clrBtn.onclick = ev => { ev.stopPropagation(); o.onPick(""); };

    const termsOf = s => s.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const poolMatch = terms => indexed.filter(({x, hay}) => (!fitOnly || x.fits !== false) && (!terms.length || terms.every(t => hay.includes(t))));
    const sortOpts = (arr, terms) => arr.slice().sort((a, b) => {
      const fa = a.x.fits === false ? 1 : 0, fb = b.x.fits === false ? 1 : 0;
      if(fa !== fb) return fa - fb;
      if(terms.length){
        const va = terms.every(t => a.vis.includes(t)) ? 0 : 1, vb = terms.every(t => b.vis.includes(t)) ? 0 : 1;
        if(va !== vb) return va - vb;
      }
      return 0;
    }).map(e => e.x);
    const syncHi = () => {
      const items = listEl.querySelectorAll(".sea-opt");
      items.forEach((b, i) => b.classList.toggle("kb", i === hi));
      if(hi >= 0 && items[hi]) items[hi].scrollIntoView({block: "nearest"});
    };
    const render = () => {
      const terms = termsOf(q), baseTotal = fitOnly ? opts.filter(x => x.fits !== false).length : opts.length, pool = poolMatch(terms);
      inp.placeholder = `search ${baseTotal} engravings…`;
      if(kinds.length > 1){
        const allTab = `<button class="sea-tab ${k === "all" ? "on" : ""}" data-k="all">All <small>${pool.length}</small></button>`;
        const kTabs = kinds.map(x => {
          const f = opts.find(y => y.kind === x) || {}, n = pool.filter(e => e.x.kind === x).length;
          return `<button class="sea-tab ${x === k ? "on" : ""}${terms.length && !n ? " zero" : ""}" data-k="${esc(x)}" data-kind="${esc(x)}">${f.icon ? `<img class="sea-ic" src="${img(f.icon)}" alt="">` : ""}${esc(f.type || x)} <small>${n}</small></button>`;
        }).join("");
        tabsEl.innerHTML = allTab + kTabs; tabsEl.style.display = "";
      } else { tabsEl.innerHTML = ""; tabsEl.style.display = "none"; }
      const list = sortOpts(k === "all" ? pool : pool.filter(e => e.x.kind === k), terms);
      hi = terms.length && list.length ? 0 : -1;
      if(list.length){
        listEl.innerHTML = list.map((x, i) => {
          const isCur = o.cur && x.id === o.cur, cnt = used[x.id] || 0, meta = [];
          if(k === "all" && kinds.length > 1 && x.type) meta.push(`<em class="sea-tag" data-kind="${esc(x.kind)}">${esc(x.type)}</em>`);
          if(x.classes && x.classes.length) meta.push(`<span>${esc(x.classes.map(c => c[0].toUpperCase() + c.slice(1)).join(" / "))}</span>`);
          if(o.showSeason && x.season != null) meta.push(`<span>S${x.season}</span>`);
          if(x.fits === false) meta.push(`<i class="dk-rule">off-type</i>`);
          if(cnt > 0) meta.push(`<b class="sea-cnt">×${cnt} on item</b>`);
          if(isCur) meta.push(`<b class="sea-cur">active</b>`);
          return `<button class="sea-opt${isCur ? " on" : ""}${x.fits === false ? " dim" : ""}${i === hi ? " kb" : ""}" data-pick="${esc(x.id)}" data-kind="${esc(x.kind)}" title="${esc(x.id)}">`
            + (x.icon ? `<img class="sea-ic" src="${img(x.icon)}" alt="">` : "")
            + `<span class="sea-txt"><span class="sea-body">${hlText(x.text || x.id, terms)}</span>${meta.length ? `<small class="sea-meta">${meta.join(" · ")}</small>` : ""}</span></button>`;
        }).join("");
      } else if(k !== "all" && pool.length){
        const f = opts.find(y => y.kind === k) || {};
        listEl.innerHTML = `<div class="sea-empty">No matches in ${esc(f.type || k)} · <button class="sea-showall" type="button">show ${pool.length} in All</button></div>`;
        const sa = listEl.querySelector(".sea-showall");
        if(sa) sa.onclick = ev => { ev.stopPropagation(); k = box.dataset.k = "all"; render(); inp.focus({preventScroll: true}); };
      } else if(fitOnly && terms.length && indexed.some(({hay}) => terms.every(t => hay.includes(t)))){
        listEl.innerHTML = `<div class="sea-empty">No fitting matches · <button class="sea-showall" type="button">include off-type</button></div>`;
        const sa = listEl.querySelector(".sea-showall");
        if(sa) sa.onclick = ev => { ev.stopPropagation(); fitOnly = false; if(fitCb) fitCb.checked = false; render(); inp.focus({preventScroll: true}); };
      } else listEl.innerHTML = `<div class="bx-empty">nothing matches</div>`;
      for(const b of tabsEl.querySelectorAll(".sea-tab[data-k]")) b.onclick = ev => {
        ev.stopPropagation(); k = box.dataset.k = b.dataset.k; render(); inp.focus({preventScroll: true});
      };
      for(const b of listEl.querySelectorAll("[data-pick]")) b.onclick = ev => { ev.stopPropagation(); o.onPick(b.dataset.pick); };
    };
    render();
    inp.onclick = ev => ev.stopPropagation();
    inp.oninput = () => { q = inp.value; render(); };
    inp.onkeydown = ev => {
      const items = listEl.querySelectorAll(".sea-opt");
      if(ev.key === "Escape"){ ev.preventDefault(); ev.stopPropagation(); if(q){ q = inp.value = ""; render(); } else if(o.onClose) o.onClose(); }
      else if(ev.key === "ArrowDown" && items.length){ ev.preventDefault(); hi = (hi + 1) % items.length; syncHi(); }
      else if(ev.key === "ArrowUp" && items.length){ ev.preventDefault(); hi = hi <= 0 ? items.length - 1 : hi - 1; syncHi(); }
      else if(ev.key === "Enter"){ const target = (hi >= 0 && items[hi]) || items[0]; if(target){ ev.preventDefault(); ev.stopPropagation(); o.onPick(target.dataset.pick); } }
    };
    if(fitCb) fitCb.onchange = () => { fitOnly = fitCb.checked; render(); inp.focus({preventScroll: true}); };
  }

  function stepper(val, min, max, set, title){
    const d = document.createElement("span"); d.className = "bx-step"; if(title) d.title = title;
    d.innerHTML = `<button class="mi" ${val <= min ? "disabled" : ""}>−</button><input type="number" min="${min}" max="${max}" value="${val}"><button class="pl" ${val >= max ? "disabled" : ""}>+</button>`;
    const inp = d.querySelector("input"), ap = v => set(Math.max(min, Math.min(max, Math.round(+v || 0))));
    inp.onchange = () => ap(inp.value); d.querySelector(".mi").onclick = () => ap(val - 1); d.querySelector(".pl").onclick = () => ap(val + 1);
    return d;
  }
  function clearOnClose(board, onClose){
    const dlg = board && board.closest && board.closest("dialog");
    if(!dlg || dlg._bxCleanBound) return;
    dlg._bxCleanBound = true;
    dlg.addEventListener("close", () => {
      const tip = document.getElementById("tip");
      if(tip && board.contains(tip)) document.body.appendChild(tip);
      board.innerHTML = "";
      if(onClose) onClose();
    });
  }
  return {nav, wireNav, stepper, pips, charOf, engPick, clearOnClose, statLabel, statsBlockHtml, ensureGearMeta, equipIconsHtml, equipSplitHtml, openGearPopup};
})();

// Old-season extras meta (Persona engravings, Desire keywords, gear engravings, Forbidden pairs), /api/seasons/meta
window.SEA = window.SEA || {meta: null, _p: null, async load(){
  if(this.meta) return this.meta;
  if(!this._p) this._p = fetch("api/seasons/meta").then(r => r.ok ? r.json() : null)
    .then(j => { if(j) this.meta = j; return this.meta; })
    .catch(e => { console.warn("[sea] meta", e); return null; })
    .finally(() => { this._p = null; });
  return this._p; }};
document.head.insertAdjacentHTML("beforeend", `<style>
.bx-eqx{margin:6px 0 0;padding:6px 0 0;border-top:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;gap:5px}
.bx-eqxk{font-size:10.5px;font-weight:600;color:#9aa4b8;letter-spacing:.02em}.bx-eqxk small{font-weight:400;color:#6f788c;margin-left:4px}
.bx-eqx select{background:#0b0d11;color:#e6eaf2;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 8px;font-size:12px;max-width:100%;outline:none}
.bx-eqx select:focus{border-color:var(--acc,#f2741f)}
.bx-chipx{display:flex;align-items:flex-start;gap:6px;font-size:11.5px;line-height:1.35;background:#10131b;border:1px solid rgba(255,255,255,.10);border-left:2.5px solid #6f88b8;border-radius:6px;padding:4px 6px;color:#dce2ee}
.bx-chipx[data-kind="lux"]{border-color:rgba(232,197,107,.22);border-left:2.5px solid #e8c56b;background:rgba(232,197,107,.06)}
.bx-chipx[data-kind="umbra"]{border-color:rgba(179,140,255,.22);border-left:2.5px solid #b38cff;background:rgba(179,140,255,.06)}
.bx-chipx[data-kind="arena"]{border-color:rgba(242,116,31,.22);border-left:2.5px solid #f2741f;background:rgba(242,116,31,.06)}
.bx-chipx em{font-style:normal;font-size:10.5px;font-weight:600;color:#9bb3db;white-space:nowrap;margin-top:1px}
.bx-chipx[data-kind="lux"] em{color:#f0d27d}
.bx-chipx[data-kind="umbra"] em{color:#c9adff}
.bx-chipx[data-kind="arena"] em{color:#f79a52}
.bx-chipt{flex:1;min-width:0}
.bx-chipx button{margin-left:auto;background:none;border:0;color:#8e96a8;font-size:14px;line-height:1;padding:0 3px;cursor:pointer;flex:0 0 auto;border-radius:4px}
.bx-chipx button:hover{color:#ff8a8a;background:rgba(255,110,110,.12)}
.dk-sea select,.dk-sea input[type="number"]{background:#0b0d11;color:#e6eaf2;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 6px;font-size:12px}
.dk-sea select{max-width:260px}.dk-sea input[type="number"]{width:58px}
.sea-ic{width:19px;height:19px;object-fit:contain;flex:0 0 auto;vertical-align:middle}
.bx-chipx .sea-ic{width:15px;height:15px;margin-top:1px}
.bx-engadd{align-self:flex-start;background:#171b24;color:#d6dce8;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:3px 9px;font-size:11.5px;cursor:pointer;transition:border-color .12s,background .12s}
.bx-engadd:hover{border-color:rgba(242,116,31,.55);background:#1d2230;color:#fff}
.sea-pk{margin-top:4px;padding:7px;background:#0d1017;border:1px solid rgba(255,255,255,.11);border-radius:7px;display:flex;flex-direction:column;gap:5px}
.sea-pkh{display:flex;gap:6px;align-items:center;min-width:0}
.sea-pkh .bx-q{flex:1 1 0;min-width:0;width:auto;padding:5px 8px;font-size:12px}
.sea-fit{font-size:11px;white-space:nowrap;color:#a3acc0;flex-shrink:0;display:inline-flex;align-items:center;gap:4px;cursor:pointer;user-select:none}
.sea-fit input{margin:0;width:auto;accent-color:var(--acc,#f2741f);cursor:pointer}
.sea-clr{flex-shrink:0;white-space:nowrap;padding:4px 8px;font-size:11px;border-radius:6px;background:#1a151b;border:1px solid rgba(255,130,130,.28);color:#ff9c9c;cursor:pointer}
.sea-clr:hover{border-color:#ff8a8a;background:#26191f}
.sea-tabs{display:flex;flex-wrap:wrap;gap:4px}
.sea-tab{display:inline-flex;align-items:center;gap:5px;background:#141821;color:#a8b1c4;border:1px solid rgba(255,255,255,.09);border-radius:6px;padding:3px 8px;font-size:11.5px;cursor:pointer;transition:border-color .1s,background .1s,color .1s}
.sea-tab:hover{color:#edf1f7;border-color:rgba(255,255,255,.22);background:#1a1f2c}
.sea-tab.on{background:rgba(242,116,31,.16);color:#fff;border-color:rgba(242,116,31,.65)}
.sea-tab[data-kind="lux"].on{background:rgba(232,197,107,.15);border-color:rgba(232,197,107,.65);color:#fff6d6}
.sea-tab[data-kind="umbra"].on{background:rgba(179,140,255,.16);border-color:rgba(179,140,255,.65);color:#f1e8ff}
.sea-tab[data-kind="arena"].on{background:rgba(242,116,31,.16);border-color:rgba(242,116,31,.65);color:#ffebd9}
.sea-tab.zero:not(.on){opacity:.45}
.sea-tab .sea-ic{width:14px;height:14px}
.sea-tab small{font-variant-numeric:tabular-nums;opacity:.68;font-size:10.5px}
.sea-list{display:flex;flex-direction:column;gap:3px;max-height:210px;overflow-y:auto;scrollbar-width:thin;padding-right:2px}
.sea-opt{display:flex;align-items:flex-start;gap:7px;text-align:left;background:#121620;color:#e0e5ef;border:1px solid rgba(255,255,255,.06);border-radius:6px;padding:5px 7px;font-size:12px;line-height:1.35;cursor:pointer;transition:border-color .08s,background .08s}
.sea-opt .sea-ic{margin-top:1px}
.sea-opt:hover,.sea-opt.kb{border-color:rgba(242,116,31,.52);background:#181d2a}
.sea-opt[data-kind="lux"]:hover,.sea-opt[data-kind="lux"].kb{border-color:rgba(232,197,107,.55);background:rgba(232,197,107,.08)}
.sea-opt[data-kind="umbra"]:hover,.sea-opt[data-kind="umbra"].kb{border-color:rgba(179,140,255,.55);background:rgba(179,140,255,.09)}
.sea-opt.on{border-color:var(--acc,#f2741f);background:rgba(242,116,31,.14)}
.sea-opt[data-kind="lux"].on{border-color:#e8c56b;background:rgba(232,197,107,.14)}
.sea-opt[data-kind="umbra"].on{border-color:#b38cff;background:rgba(179,140,255,.15)}
.sea-opt.dim{opacity:.62}.sea-opt.dim:hover{opacity:.95}
.sea-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sea-body{display:block}
.sea-lead{font-weight:600;color:#f5f7fb}
.sea-opt[data-kind="lux"] .sea-lead{color:#f3d684}
.sea-opt[data-kind="umbra"] .sea-lead{color:#d1b8ff}
.sea-hl{background:rgba(242,174,66,.28);color:#fff;border-radius:2px;padding:0 1px}
.sea-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:10.5px;color:#7f8a9f;line-height:1.25}
.sea-tag{font-style:normal;font-weight:600;color:#9aa6be}
.sea-tag[data-kind="lux"]{color:#e8c56b}.sea-tag[data-kind="umbra"]{color:#c2a3ff}.sea-tag[data-kind="arena"]{color:#f59852}
.sea-cnt{color:#c9d4ea;font-weight:600}.sea-cur{color:#ffcf7a;font-weight:600}
.sea-empty{padding:12px 8px;text-align:center;font-size:12px;color:#8590a5}
.sea-showall{background:none;border:0;color:#f7a25a;font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;padding:0}
.sea-showall:hover{color:#ffc48c}
.dk-season{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:6px;font-size:12px;color:#9fb3d1}
.dk-season .sx-chip{padding:2px 9px;font-size:12px}
.sea-lu{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;color:#c9d6ea;margin:2px 0 7px}
.sea-lu span{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:5px;background:#11141b;border:1px solid rgba(255,255,255,.08)}
.sea-lu b{font-variant-numeric:tabular-nums}.sea-lu b.bad{color:#ff8a7a}
.sea-lu small{color:#768196;font-size:11px}
.sea-slot-row{display:flex;align-items:stretch;gap:4px;margin:3px 0}
.sea-slot{flex:1;min-width:0;display:flex;align-items:flex-start;gap:8px;width:100%;text-align:left;background:#11141b;color:#e0e5ef;border:1px solid rgba(255,255,255,.09);border-radius:7px;padding:6px 9px;font-size:12px;line-height:1.38;cursor:pointer;transition:border-color .1s,background .1s}
.sea-slot:hover{border-color:rgba(255,255,255,.22);background:#171b26}
.sea-slot[data-kind="lux"]{border-left:2.5px solid #e8c56b}
.sea-slot[data-kind="umbra"]{border-left:2.5px solid #b38cff}
.sea-slot.open{border-color:var(--acc,#f2741f);background:#171c28}
.sea-slot[data-kind="lux"].open{border-color:#e8c56b}
.sea-slot[data-kind="umbra"].open{border-color:#b38cff}
.sea-slot.empty{color:#7c869a}
.sea-slot b{white-space:nowrap;color:#8e98ad;font-weight:600;font-size:11.5px;margin-top:1px}
.sea-slot .sea-ic{width:17px;height:17px;margin-top:1px}
.sea-slotx{background:#11141b;border:1px solid rgba(255,255,255,.09);border-radius:7px;color:#8e96a8;font-size:15px;padding:0 8px;cursor:pointer;flex:0 0 auto}
.sea-slotx:hover{color:#ff8a8a;border-color:rgba(255,120,120,.38);background:#22161b}
.des-row{display:flex;align-items:center;gap:8px;margin:3px 0}.des-row .nm{flex:1;display:flex;align-items:center;gap:6px;font-size:12px}
.des-row .nm small{color:#7d8ca5}
.des-step{display:flex;align-items:center;gap:2px}.des-step button{width:24px;height:22px;background:#121a28;color:#cfe0ff;border:1px solid #2a3a52;border-radius:4px;cursor:pointer}
.des-step button:disabled{opacity:.35;cursor:default}.des-step b{width:22px;text-align:center;font-size:13px}
.des-lv{font-size:12px;color:#c9d6ea;margin-top:4px}
</style>`);
