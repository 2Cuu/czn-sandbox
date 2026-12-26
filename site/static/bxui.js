// B58 (U93, U90 / U91 / U92; B52, B53): shared parts of the three builder screens (deck, fragments, potentials), drawn
// as the lab's own dark, PC-first HTML in the style of the stage select (B56b, .sx) -- no game window layouts any more.
//   nav     left column: the team (portrait, LV, E) to switch member, and the three screens with their summaries;
//           BX.go(section, i) moves between them without going back to the side panel
//   gear    the equipment block (weapon / armor / accessory) with an inline picker, used by the deck screen (B70: not the fragment screen)
// Game art (portraits, item / piece / node icons) still comes from the install through CSB.imgUrl; the data rules stay
// in index.html (bldSet, fragAdd, potSet, ...).
"use strict";
const BX = (() => {
  const SECS = [["deck", "Deck & epiphanies", "openBuilder", "bld"], ["gear", "Fragments", "openGear", "gearDlg"],
    ["pot", "Potentials", "openPot", "potDlg"]];
  const charOf = m => (META && META.chars || []).find(c => c.id === String(m.char_id)) || {};
  const label = (sec, m) => { try{ return sec === "deck" ? epiLabel(m) : sec === "gear" ? gearLabel(m) : potLabel(m); } catch(e){ return ""; } };
  const portrait = id => img(`face/character/portrait_character_crop_${id}.sct`);
  const pips = (n, max) => `<span class="bx-pips" title="Ego Manifestation E${n}">${Array.from({length: max}, (_, k) => `<i class="${k < n ? "on" : ""}"></i>`).join("")}</span>`;

  // ---------- left column ----------
  function nav(sec, i){
    const mem = team.map((m, j) => { const c = charOf(m);
      return `<button class="bx-mem ${j === i ? "on" : ""}" data-j="${j}" title="${esc(c.name || m.char_id)}: open this member's ${esc((SECS.find(s => s[0] === sec) || [])[1] || "")}">
        <span class="bx-por" style="background-image:url('${portrait(m.char_id)}')"></span>
        <span class="bx-mt"><b>${esc(c.name || String(m.char_id))}</b><small>LV ${m.level || 60} · ${esc(c.cls_name || c.cls || "")}</small>${pips(m.limit | 0, 6)}</span>
        <span class="bx-no">${j + 1}</span></button>`; }).join("");
    const m = team[i];
    const secs = SECS.map(([id, t]) => `<button class="bx-sec ${id === sec ? "on" : ""}" data-sec="${id}"><b>${t}</b><small>${esc(label(id, m))}</small></button>`).join("");
    return `<div class="sx-sec">Team</div><div class="bx-mems">${mem}</div><div class="sx-sec">Build</div><div class="bx-secs">${secs}</div>`;
  }
  function wireNav(host, sec, i){
    for(const b of host.querySelectorAll(".bx-mem")) b.onclick = () => { const j = +b.dataset.j; if(j !== i) go(sec, j); };
    for(const b of host.querySelectorAll(".bx-sec")) b.onclick = () => { if(b.dataset.sec !== sec) go(b.dataset.sec, i); };
  }
  function go(sec, j){
    const s = SECS.find(x => x[0] === sec); if(!s) return;
    for(const [, , , d] of SECS){ const el = document.getElementById(d); if(el && el.open && d !== s[3]) el.close(); }
    console.info("[bx] go", sec, "member", j);
    window[s[2]](j);
  }

  // ---------- equipment block ----------
  const EQT = [["EQUIP_WEAPON", "Weapon", "ATK", "weapon"], ["EQUIP_ARMOR", "Armor", "DEF", "armor"], ["EQUIP_ACC", "Accessory", "HP", "acc"]];
  let _gMetaRef = null, _gById = null;
  const gItem = id => {
    const gm = GEAR.meta;
    if(!gm) return undefined;
    if(_gMetaRef !== gm){ _gMetaRef = gm; _gById = new Map((gm.gear || []).map(x => [x.id, x])); }
    return _gById.get(id);
  };
  const gearOf = (m, ty) => { const cur = (m.gear || []).find(g => (gItem(g.id) || {}).type === ty); return {cur, it: cur && gItem(cur.id)}; };
  const gIcon = it => it && it.icon ? (/^item\//.test(it.icon) ? it.icon : "item/" + it.icon) + ".sct" : "";
  // B59 (U94): the game's rarity colours for equipment -- common grey, rare blue, unique purple, legend orange -- drawn
  // with the game's own relic rarity plate (rarity/bg_icon_relic_rarity_<r>) behind the item icon
  const RARN = {common: "Common", uncommon: "Uncommon", rare: "Rare", unique: "Unique", legend: "Legendary"};
  const rarOf = it => String((it && it.rarity) || "").toLowerCase().replace(/^rarity_/, "");
  const gStyle = it => { const r = rarOf(it);
    return `background-image:url('${img(gIcon(it))}')${RARN[r] ? `,url('${img(`rarity/bg_icon_relic_rarity_${r}.sct`)}')` : ""}`; };
  const stars = (n, on) => `<span class="bx-stars">${[1, 2, 3, 4, 5].map(k => `<s data-s="${k}" class="${k <= n ? "on" : ""}" title="${k} star${k > 1 ? "s" : ""}">★</s>`).join("")}</span>`;
  // st: {open: type or "", } kept by the caller; onChange after every edit
  function gear(host, m, st, onChange){
    if(!GEAR.meta){
      if(GEAR.error){
        host.innerHTML = `<div class="bx-empty">Could not load equipment (${esc(GEAR.error)}). <button type="button" data-eqretry>Retry</button></div>`;
        const bt = host.querySelector("[data-eqretry]");
        if(bt) bt.onclick = async () => {
          host.innerHTML = `<div class="bx-empty">loading equipment…</div>`;
          const cid = String(m.char_id);
          try{
            const r = await fetch("api/gear/meta?char=" + encodeURIComponent(cid));
            if(!r.ok) throw new Error(`HTTP ${r.status}`);
            GEAR.meta = await r.json(); GEAR.metaChar = cid; GEAR.error = null;
            gear(host, m, st, onChange);
          }catch(e){ GEAR.error = e.message || "Could not load equipment"; gear(host, m, st, onChange); }
        };
      } else host.innerHTML = `<div class="bx-empty">loading equipment…</div>`;
      return;
    }
    host.innerHTML = EQT.map(([ty, nm, stn, t]) => { const {cur, it} = gearOf(m, ty), n = cur ? (cur.star || 5) : 0, sd = it && it.stars[n - 1];
      return `<div class="bx-eq ${st.open === ty ? "open" : ""} ${it ? "" : "none"}" data-ty="${ty}">
        <div class="bx-eqr" title="${it ? "Click to change" : "Click to equip"}"><i class="bx-gi r-${it ? rarOf(it) : "none"}" style="${it ? gStyle(it) : `background-image:url('${img(`img/icon_comm/icon_comm_equip_${t}.sct`)}')`}"></i>
          <span class="bx-eqn"><small>${nm}${sd ? ` · +${sd.main} ${stn}` : ""}</small><b>${it ? esc(it.name) : `no ${nm.toLowerCase()}`}</b></span>
          ${it ? stars(n) : `<span class="bx-plus">+</span>`}</div>
        ${it && sd ? `<div class="bx-eqd">${sd.html || esc(sd.text || "")}${typeof gearNbNote === "function" ? gearNbNote(sd.nb) : ""}</div>` : ""}
        ${it ? eqExtras(cur, it, m, st) : ""}
        ${st.open === ty ? `<div class="bx-pick"></div>` : ""}</div>`; }).join("");
    for(const row of host.querySelectorAll(".bx-eq")){
      const ty = row.dataset.ty;
      row.querySelector(".bx-eqr").onclick = ev => {
        if(ev.target.dataset.s) return;
        const opening = st.open !== ty;
        st.open = opening ? ty : "";
        gear(host, m, st, onChange);
        if(opening){
          const openRow = host.querySelector(`.bx-eq[data-ty="${ty}"]`);
          const q = openRow && openRow.querySelector(".bx-q");
          if(q){ q.focus({preventScroll: true}); q.select(); }
          if(openRow && openRow.scrollIntoView) openRow.scrollIntoView({block: "nearest"});
        }
      };
      for(const s of row.querySelectorAll(".bx-eqr [data-s]")) s.onclick = ev => { ev.stopPropagation(); const {cur} = gearOf(m, ty);
        if(cur){ cur.star = +s.dataset.s; console.info("[bx] gear", ty, "star", cur.star); onChange(); } };
      const pk = row.querySelector(".bx-pick"); if(pk) picker(pk, m, ty, st, onChange, host);
      const eb = row.querySelector("[data-engadd]"); if(eb) eb.onclick = ev => {
        ev.stopPropagation();
        const opening = st.eng !== ty;
        st.eng = opening ? ty : "";
        gear(host, m, st, onChange);
        if(opening){
          const openEl = host.querySelector(`.bx-eq[data-ty="${ty}"] .bx-engl`);
          const q = openEl && openEl.querySelector(".bx-q");
          if(q) q.focus({preventScroll: true});
          if(openEl && openEl.scrollIntoView) openEl.scrollIntoView({block: "nearest"});
        }
      };
      const el = row.querySelector(".bx-engl"); if(el){ const S = SEA.meta, s = m.season, {cur: curG} = gearOf(m, ty);
        const used = {}; for(const eid of (curG && curG.engrave) || []) used[eid] = (used[eid] || 0) + 1;
        engPick(el, S.gear_engraves.filter(o => s == null || o.season === s), {
          used, showSeason: s == null,
          onClose: () => { st.eng = ""; gear(host, m, st, onChange); },
          onPick: id => { const {cur} = gearOf(m, ty);
            if(cur && id){ cur.engrave = (cur.engrave || []).concat([id]); console.info("[bx] gear", ty, "engrave", id); } st.eng = ""; onChange(); }
        }); }
      for(const x of row.querySelectorAll("[data-engx]")) x.onclick = ev => { ev.stopPropagation(); const {cur} = gearOf(m, ty);
        if(!cur) return; cur.engrave = (cur.engrave || []).filter((_, k) => k !== +x.dataset.engx); if(!cur.engrave.length) delete cur.engrave; onChange(); };
      const hs = row.querySelector("[data-ham]"); if(hs) hs.onchange = () => { const {cur} = gearOf(m, ty); if(!cur) return;
        if(hs.value) cur.hammer = [hs.value]; else delete cur.hammer; console.info("[bx] gear", ty, "hammer", hs.value || "-"); onChange(); };
    }
  }
  // B149 (U138 D, EV-298): Save Data equipment reinforce_res_ids (gear engravings: Fervor / Lux / Umbra) and
  // hammer_relic_res_ids (God's Hammer: another item's effect on this one, UNK-158). Rules only warn (U91).
  // B225 (U158): the deck's season decides what is offered -- Season 2: arena engravings + God's Hammer, Season 3:
  // Lux / Umbra engravings (with the game's icons), other seasons: nothing new; what is already set stays (warning).
  function eqExtras(cur, it, m, st){
    const S = window.SEA && SEA.meta; if(!S) return "";
    const s = m ? m.season : null, eo = S.gear_engraves, eng = cur.engrave || [], ham = cur.hammer || [];
    const offer = eo.filter(o => s == null || o.season === s), showEng = offer.length || eng.length, showHam = s == null || s === 2 || ham.length;
    if(!showEng && !showHam) return "";
    const off = sea => s != null && sea != null && sea !== s ? ` <i class="dk-rule">Season ${sea}</i>` : "";
    const chips = eng.map((id, k) => { const o = eo.find(x => x.id === id);
      return `<span class="bx-chipx" data-kind="${esc(o ? o.kind : "")}" title="${esc(o ? `${o.type}: ${o.text} (${o.id})` : id)}">${o && o.icon ? `<img class="sea-ic" src="${img(o.icon)}" alt="">` : ""}<em>${esc(o ? o.type : "?")}</em><span class="bx-chipt">${esc(o ? o.text : id)}${off(o && o.season)}</span><button data-engx="${k}" title="Remove this engraving">×</button></span>`; }).join("");
    const same = GEAR.meta.gear.filter(x => x.type === it.type && x.id !== it.id && (!x.chaos || ham.includes(x.id)));
    const kinds = [...new Set(offer.map(o => o.type))].join(" / ");
    return `<div class="bx-eqx">${showEng ? `<div class="bx-eqxk">Engravings <small>${kinds ? esc(kinds) + " · " : ""}${s == null ? "Season 2 arena, Season 3 Lux / Umbra" : `deck season ${s}`}</small></div>${chips}
      ${offer.length ? `<button class="bx-engadd" data-engadd>${st && st.eng === it.type ? "Close" : "+ add engraving…"}</button>${st && st.eng === it.type ? `<div class="bx-engl"></div>` : ""}` : ""}` : ""}
      ${showHam ? `<div class="bx-eqxk">God's Hammer <small>${it.hammer ? "adds another item's effect at this item's stars" : "<i class='dk-rule'>the game does not allow it on this item (allowed here)</i>"}${off(2)}</small></div>
      <select data-ham title="God's Hammer"><option value="">none</option>${same.map(x => `<option value="${esc(x.id)}" ${ham[0] === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}</div>`;
  }
  // B225 (U158): shared engraving picker (gear & Persona cards) with search, type tabs, and keyboard nav.
  //   opts: [{id, kind, type, icon, text, fits?, classes?, cats?, season?}]
  //   o: {cur?, kind?, used?, showSeason?, onPick(id or ""), onClose?()}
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
      const vis = [
        x.text || "", x.type || "", x.kind || "",
        (x.classes || []).join(" "),
        (x.cats || []).map(c => CAT_WORDS[c] || c).join(" "),
        x.season != null ? `s${x.season} season ${x.season}` : "",
      ].join(" ").toLowerCase();
      const id = (x.id || "").toLowerCase();
      return {x, vis, hay: id ? `${vis} ${id}` : vis};
    });
    const validK = v => v === "all" || kinds.includes(v);
    let k = box.dataset.k && validK(box.dataset.k)
      ? box.dataset.k
      : (o.kind && kinds.includes(o.kind) ? o.kind : (kinds.length > 1 ? "all" : kinds[0]));
    let q = "", fitOnly = false, hi = -1;
    const used = o.used || {};
    box.classList.add("sea-pk");
    box.innerHTML = `<div class="sea-pkh">`
      + `<input class="bx-q" type="search" autocomplete="off" spellcheck="false" placeholder="search ${opts.length} engravings…">`
      + (hasFit ? `<label class="sea-fit" title="Hide engravings for other card types"><input type="checkbox"> Fits only</label>` : "")
      + (o.cur ? `<button class="bx-un sea-clr" data-pick="" title="Clear this slot">Clear</button>` : "")
      + `</div><div class="sea-tabs"></div><div class="sea-list"></div>`;
    const inp = box.querySelector(".bx-q");
    const tabsEl = box.querySelector(".sea-tabs");
    const listEl = box.querySelector(".sea-list");
    const fitCb = box.querySelector(".sea-fit input");
    const clrBtn = box.querySelector(".sea-clr");
    if(clrBtn) clrBtn.onclick = ev => { ev.stopPropagation(); o.onPick(""); };

    const termsOf = s => s.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const poolMatch = terms => indexed.filter(({x, hay}) => (!fitOnly || x.fits !== false) && (!terms.length || terms.every(t => hay.includes(t))));
    const sortOpts = (arr, terms) => arr.slice().sort((a, b) => {
      const fa = a.x.fits === false ? 1 : 0, fb = b.x.fits === false ? 1 : 0;
      if(fa !== fb) return fa - fb;
      if(terms.length){
        const va = terms.every(t => a.vis.includes(t)) ? 0 : 1;
        const vb = terms.every(t => b.vis.includes(t)) ? 0 : 1;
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
      const terms = termsOf(q);
      const baseTotal = fitOnly ? opts.filter(x => x.fits !== false).length : opts.length;
      const pool = poolMatch(terms);
      inp.placeholder = `search ${baseTotal} engravings…`;
      if(kinds.length > 1){
        const allTab = `<button class="sea-tab ${k === "all" ? "on" : ""}" data-k="all">All <small>${pool.length}</small></button>`;
        const kTabs = kinds.map(x => {
          const f = opts.find(y => y.kind === x) || {};
          const n = pool.filter(e => e.x.kind === x).length;
          return `<button class="sea-tab ${x === k ? "on" : ""}${terms.length && !n ? " zero" : ""}" data-k="${esc(x)}" data-kind="${esc(x)}">${f.icon ? `<img class="sea-ic" src="${img(f.icon)}" alt="">` : ""}${esc(f.type || x)} <small>${n}</small></button>`;
        }).join("");
        tabsEl.innerHTML = allTab + kTabs;
        tabsEl.style.display = "";
      } else {
        tabsEl.innerHTML = "";
        tabsEl.style.display = "none";
      }
      const list = sortOpts(k === "all" ? pool : pool.filter(e => e.x.kind === k), terms);
      hi = terms.length && list.length ? 0 : -1;
      if(list.length){
        listEl.innerHTML = list.map((x, i) => {
          const isCur = o.cur && x.id === o.cur;
          const cnt = used[x.id] || 0;
          const meta = [];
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
      } else {
        listEl.innerHTML = `<div class="bx-empty">nothing matches</div>`;
      }
      for(const b of tabsEl.querySelectorAll(".sea-tab[data-k]")) b.onclick = ev => {
        ev.stopPropagation(); k = box.dataset.k = b.dataset.k; render(); inp.focus({preventScroll: true});
      };
      for(const b of listEl.querySelectorAll("[data-pick]")) b.onclick = ev => {
        ev.stopPropagation(); o.onPick(b.dataset.pick);
      };
    };
    render();
    inp.onclick = ev => ev.stopPropagation();
    inp.oninput = () => { q = inp.value; render(); };
    inp.onkeydown = ev => {
      const items = listEl.querySelectorAll(".sea-opt");
      if(ev.key === "Escape"){
        ev.preventDefault(); ev.stopPropagation();
        if(q){ q = inp.value = ""; render(); }
        else if(o.onClose) o.onClose();
      } else if(ev.key === "ArrowDown" && items.length){
        ev.preventDefault(); hi = (hi + 1) % items.length; syncHi();
      } else if(ev.key === "ArrowUp" && items.length){
        ev.preventDefault(); hi = hi <= 0 ? items.length - 1 : hi - 1; syncHi();
      } else if(ev.key === "Enter"){
        const target = (hi >= 0 && items[hi]) || items[0];
        if(target){ ev.preventDefault(); ev.stopPropagation(); o.onPick(target.dataset.pick); }
      }
    };
    if(fitCb) fitCb.onchange = () => { fitOnly = fitCb.checked; render(); inp.focus({preventScroll: true}); };
  }
  function picker(box, m, ty, st, onChange, host){
    const {it} = gearOf(m, ty);
    const matches = () => {
      const qs = (GEAR.q[ty] || "").trim().toLowerCase();
      return GEAR.meta.gear.filter(x => x.type === ty && (GEAR.chaos || !x.chaos || (it && it.id === x.id)) && (!qs || x.name.toLowerCase().includes(qs)));
    };
    const equip = id => {
      m.gear = (m.gear || []).filter(x => (gItem(x.id) || {}).type !== ty);
      m.gear.push({id, star: 5});
      st.open = "";
      console.info("[bx] gear", ty, "->", id);
      onChange();
    };
    box.innerHTML = `<div class="bx-pkh"><input class="bx-q" type="search" autocomplete="off" spellcheck="false" placeholder="search items…" value="${esc(GEAR.q[ty] || "")}">
      <label title="Show roguelike / mode-only equipment that cannot be saved in builds (Chaos Assault, Co-op Harmonization / Mutation / Distortion / Bloom, Story / Tutorial)"><input type="checkbox" ${GEAR.chaos ? "checked" : ""}> Run-only</label>
      ${it ? `<button class="bx-un" title="Take it off">Unequip</button>` : ""}</div>
      <div class="bx-pkl"></div>`;
    const inp = box.querySelector(".bx-q"), pkl = box.querySelector(".bx-pkl");
    const renderList = () => {
      const list = matches();
      const total = GEAR.meta.gear.filter(x => x.type === ty && (GEAR.chaos || !x.chaos || (it && it.id === x.id))).length;
      inp.placeholder = `search ${total} items…`;
      pkl.innerHTML = list.map(x => `<button class="bx-g ${it && it.id === x.id ? "on" : ""}" data-id="${esc(x.id)}" title="${esc(stripMarkup((x.stars[4] || {}).text || ""))}">
        <i class="bx-gi r-${rarOf(x)}" style="${gStyle(x)}"></i><span><b>${esc(x.name)}</b><small><em class="rr r-${rarOf(x)}">${RARN[rarOf(x)] || esc(rarOf(x))}</em>${x.chaos ? ` · ${esc(x.chaos_kind || "chaos")}` : ""}</small></span></button>`).join("")
        || `<div class="bx-empty">nothing matches</div>`;
      for(const g of pkl.querySelectorAll(".bx-g")) g.onclick = () => equip(g.dataset.id);
    };
    renderList();
    inp.oninput = () => { GEAR.q[ty] = inp.value; renderList(); };
    inp.onkeydown = ev => {
      if(ev.key === "Escape"){ ev.preventDefault(); ev.stopPropagation(); st.open = ""; gear(host, m, st, onChange); }
      else if(ev.key === "Enter"){ const first = pkl.querySelector(".bx-g"); if(first){ ev.preventDefault(); equip(first.dataset.id); } }
    };
    box.querySelector("input[type=checkbox]").onchange = e => { GEAR.chaos = e.target.checked; renderList(); inp.focus({preventScroll: true}); };
    const un = box.querySelector(".bx-un"); if(un) un.onclick = () => { m.gear = (m.gear || []).filter(g => (gItem(g.id) || {}).type !== ty); st.open = ""; console.info("[bx] gear", ty, "removed"); onChange(); };
  }
  // small helpers the screens share
  function stepper(val, min, max, set, title){
    const d = document.createElement("span"); d.className = "bx-step"; if(title) d.title = title;
    d.innerHTML = `<button class="mi" ${val <= min ? "disabled" : ""}>−</button><input type="number" min="${min}" max="${max}" value="${val}"><button class="pl" ${val >= max ? "disabled" : ""}>+</button>`;
    const inp = d.querySelector("input"), ap = v => set(Math.max(min, Math.min(max, Math.round(+v || 0))));
    inp.onchange = () => ap(inp.value); d.querySelector(".mi").onclick = () => ap(val - 1); d.querySelector(".pl").onclick = () => ap(val + 1);
    return d;
  }
  // Release heavy modal DOM subtrees on close while keeping JS caches warm for instant reopen.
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
  return {nav, wireNav, gear, stepper, pips, charOf, engPick, clearOnClose};
})();

// B149: old-season extras meta (Persona engravings, Desire keywords, gear engravings, Forbidden pairs), /api/seasons/meta
window.SEA = window.SEA || {meta: null, _p: null, async load(){
  if(this.meta) return this.meta;
  if(!this._p) this._p = fetch("api/seasons/meta").then(r => r.ok ? r.json() : null)
    .then(j => { if(j) this.meta = j; return this.meta; })
    .catch(e => { console.warn("[sea] meta", e); return null; })
    .finally(() => { this._p = null; });
  return this._p; }};
document.head.insertAdjacentHTML("beforeend", `<style>
.bx-eqx{margin:4px 0 0;padding:7px 9px;border-top:1px solid rgba(255,255,255,.075);display:flex;flex-direction:column;gap:5px}
.bx-eqxk{font-size:11px;font-weight:600;color:#9aa4b8;letter-spacing:.02em}.bx-eqxk small{font-weight:400;color:#6f788c;margin-left:4px}
.bx-eqx select{background:#0b0d11;color:#e6eaf2;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:5px 8px;font-size:12px;max-width:100%;outline:none}
.bx-eqx select:focus{border-color:var(--acc,#f2741f)}
.bx-chipx{display:flex;align-items:flex-start;gap:7px;font-size:12px;line-height:1.38;background:#10131b;border:1px solid rgba(255,255,255,.10);border-left:2.5px solid #6f88b8;border-radius:6px;padding:5px 7px;color:#dce2ee}
.bx-chipx[data-kind="lux"]{border-color:rgba(232,197,107,.22);border-left:2.5px solid #e8c56b;background:rgba(232,197,107,.06)}
.bx-chipx[data-kind="umbra"]{border-color:rgba(179,140,255,.22);border-left:2.5px solid #b38cff;background:rgba(179,140,255,.06)}
.bx-chipx[data-kind="arena"]{border-color:rgba(242,116,31,.22);border-left:2.5px solid #f2741f;background:rgba(242,116,31,.06)}
.bx-chipx em{font-style:normal;font-size:11px;font-weight:600;color:#9bb3db;white-space:nowrap;margin-top:1px}
.bx-chipx[data-kind="lux"] em{color:#f0d27d}
.bx-chipx[data-kind="umbra"] em{color:#c9adff}
.bx-chipx[data-kind="arena"] em{color:#f79a52}
.bx-chipt{flex:1;min-width:0}
.bx-chipx button{margin-left:auto;background:none;border:0;color:#8e96a8;font-size:15px;line-height:1;padding:0 3px;cursor:pointer;flex:0 0 auto;border-radius:4px}
.bx-chipx button:hover{color:#ff8a8a;background:rgba(255,110,110,.12)}
.dk-sea select,.dk-sea input[type="number"]{background:#0b0d11;color:#e6eaf2;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 6px;font-size:12px}
.dk-sea select{max-width:260px}.dk-sea input[type="number"]{width:58px}
/* B225: season selector, shared engraving picker with search & icons, Desire steppers, Memory grades */
.sea-ic{width:19px;height:19px;object-fit:contain;flex:0 0 auto;vertical-align:middle}
.bx-chipx .sea-ic{width:16px;height:16px;margin-top:1px}
.bx-engadd{align-self:flex-start;background:#171b24;color:#d6dce8;border:1px solid rgba(255,255,255,.12);border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;transition:border-color .12s,background .12s}
.bx-engadd:hover{border-color:rgba(242,116,31,.55);background:#1d2230;color:#fff}
.sea-pk{margin-top:4px;padding:8px;background:#0d1017;border:1px solid rgba(255,255,255,.11);border-radius:8px;display:flex;flex-direction:column;gap:6px}
.sea-pkh{display:flex;gap:6px;align-items:center;min-width:0}
.sea-pkh .bx-q{flex:1 1 0;min-width:0;width:auto;padding:6px 9px;font-size:12.5px}
.sea-fit{font-size:11.5px;white-space:nowrap;color:#a3acc0;flex-shrink:0;display:inline-flex;align-items:center;gap:4px;cursor:pointer;user-select:none}
.sea-fit input{margin:0;width:auto;accent-color:var(--acc,#f2741f);cursor:pointer}
.sea-clr{flex-shrink:0;white-space:nowrap;padding:5px 9px;font-size:11.5px;border-radius:6px;background:#1a151b;border:1px solid rgba(255,130,130,.28);color:#ff9c9c;cursor:pointer}
.sea-clr:hover{border-color:#ff8a8a;background:#26191f}
.sea-tabs{display:flex;flex-wrap:wrap;gap:4px}
.sea-tab{display:inline-flex;align-items:center;gap:5px;background:#141821;color:#a8b1c4;border:1px solid rgba(255,255,255,.09);border-radius:6px;padding:3px 9px;font-size:12px;cursor:pointer;transition:border-color .1s,background .1s,color .1s}
.sea-tab:hover{color:#edf1f7;border-color:rgba(255,255,255,.22);background:#1a1f2c}
.sea-tab.on{background:rgba(242,116,31,.16);color:#fff;border-color:rgba(242,116,31,.65)}
.sea-tab[data-kind="lux"].on{background:rgba(232,197,107,.15);border-color:rgba(232,197,107,.65);color:#fff6d6}
.sea-tab[data-kind="umbra"].on{background:rgba(179,140,255,.16);border-color:rgba(179,140,255,.65);color:#f1e8ff}
.sea-tab[data-kind="arena"].on{background:rgba(242,116,31,.16);border-color:rgba(242,116,31,.65);color:#ffebd9}
.sea-tab.zero:not(.on){opacity:.45}
.sea-tab .sea-ic{width:15px;height:15px}
.sea-tab small{font-variant-numeric:tabular-nums;opacity:.68;font-size:11px}
.sea-list{display:flex;flex-direction:column;gap:3px;max-height:280px;overflow-y:auto;scrollbar-width:thin;padding-right:2px}
.sea-opt{display:flex;align-items:flex-start;gap:8px;text-align:left;background:#121620;color:#e0e5ef;border:1px solid rgba(255,255,255,.06);border-radius:6px;padding:6px 8px;font-size:12.5px;line-height:1.38;cursor:pointer;transition:border-color .08s,background .08s}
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
.sea-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:11px;color:#7f8a9f;line-height:1.25}
.sea-tag{font-style:normal;font-weight:600;color:#9aa6be}
.sea-tag[data-kind="lux"]{color:#e8c56b}.sea-tag[data-kind="umbra"]{color:#c2a3ff}.sea-tag[data-kind="arena"]{color:#f59852}
.sea-cnt{color:#c9d4ea;font-weight:600}.sea-cur{color:#ffcf7a;font-weight:600}
.sea-empty{padding:14px 8px;text-align:center;font-size:12px;color:#8590a5}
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
/* Core of Mutation (savedata_edit_corruption) */
.dk-corchip{cursor:pointer;text-align:left;max-width:210px;border-color:#2b3650;background:#101522}
.dk-corchip:hover{border-color:#8d62c8;background:#18142b}
.dk-corchip.on{border-color:#a56eff;background:rgba(155,95,255,.14)}
.dk-corchip small{display:flex;align-items:center;gap:4px}
.dk-corchip b{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#c8b6e8}
.dk-corchip.on b{color:#eadcff}
.cor-ic-sm{width:13px;height:13px;object-fit:contain;vertical-align:middle}
.cor-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#b884ff;margin-left:4px;vertical-align:middle;box-shadow:0 0 6px rgba(184,132,255,.8)}
.cor-box{margin-top:14px;padding-top:12px;border-top:1px solid rgba(155,120,220,.22)}
.cor-head{margin-bottom:6px}
.cor-slot{display:flex;align-items:flex-start;gap:9px;background:#0e131e;border:1px solid #2b344d;border-radius:6px;padding:8px 9px;cursor:pointer;transition:border-color .12s,background .12s}
.cor-slot:hover,.cor-slot.open{border-color:#9364d8;background:#151226}
.cor-slot.on{border-color:#a56eff;background:rgba(148,92,240,.11)}
.cor-ic{width:30px;height:30px;object-fit:contain;flex:0 0 auto;border-radius:5px;background:rgba(140,85,230,.12);padding:2px}
.cor-ic-fb{display:flex;align-items:center;justify-content:center;color:#c596ff;font-size:16px}
.cor-meta{flex:1;min-width:0}
.cor-ttl{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:#efe5ff;line-height:1.3;flex-wrap:wrap}
.cor-empty{font-size:12px;color:#9fb3d1;padding:6px 0}.cor-empty small{color:#6f819c}
.cor-tag{font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;padding:1px 5px;border-radius:3px;background:rgba(176,120,255,.16);color:#cfa8ff;border:1px solid rgba(176,120,255,.3)}
.cor-desc{font-size:11.5px;color:#b9c7dc;line-height:1.38;margin-top:3px}
.cor-desc .cc{color:#e0b8ff;font-weight:600}.cor-desc .kw{color:#9ad8ff}
.cor-clr{background:none;border:0;color:#ff9494;font-size:16px;line-height:1;padding:0 3px;cursor:pointer;flex:0 0 auto;opacity:.8}.cor-clr:hover{opacity:1}
.cor-pick{margin-top:7px;display:flex;flex-direction:column;gap:6px}
.cor-bar{display:flex;gap:6px;align-items:center}
.cor-q{flex:1;min-width:0;background:#0b1019;color:#e4ecfa;border:1px solid #303a56;border-radius:5px;padding:5px 8px;font-size:12px}
.cor-q:focus{outline:none;border-color:#a56eff}
.cor-clrtxt{background:#1c1426;color:#ff9a9a;border:1px solid #4d2c42;border-radius:5px;padding:4px 8px;font-size:11.5px;cursor:pointer;white-space:nowrap}
.cor-clrtxt:hover{border-color:#ff8a8a}
.cor-list{display:flex;flex-direction:column;gap:4px;max-height:340px;overflow-y:auto;scrollbar-width:thin;padding-right:2px}
.cor-grp{background:#0d121c;border:1px solid #222c42;border-radius:5px;padding:6px 8px;cursor:pointer;transition:border-color .1s,background .1s}
.cor-grp:hover{border-color:#68489c;background:#131325}
.cor-grp.on{border-color:#a56eff;background:rgba(148,92,240,.13)}
.cor-gtop{display:flex;align-items:center;justify-content:space-between;gap:6px}
.cor-gnm{font-size:12px;font-weight:600;color:#e0e7f5}.cor-grp.on .cor-gnm{color:#f2e9ff}
.cor-pills{display:flex;flex-wrap:wrap;gap:3px;margin-top:5px}
.cor-lv{background:#141a2b;color:#b8c7e0;border:1px solid #2d3a58;border-radius:3px;padding:1px 6px;font-size:11px;cursor:pointer;line-height:1.45}
.cor-lv:hover{border-color:#a56eff;color:#fff;background:#211b3a}
.cor-lv.on{background:#6d3cc4;border-color:#c69eff;color:#fff;font-weight:600}
.cor-sum{display:flex;align-items:flex-start;gap:8px;background:rgba(148,92,240,.09);border:1px solid rgba(165,110,255,.35);border-radius:5px;padding:6px 8px;font-size:12px}
.cor-sum b{color:#efe5ff}
.cor-editlink{margin-left:auto;background:none;border:0;color:#c39aff;font-size:11px;cursor:pointer;padding:0 2px;text-decoration:underline;float:right}
</style>`);
