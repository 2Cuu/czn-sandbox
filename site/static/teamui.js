// B58 (U93, U90 / U91; was B36-6's copy of the game's team-slot card wnd/character_info_slot_combatant): the Team tab
// as the lab's own dark list in the stage select's style. Per member one row: portrait (face/character/
// portrait_character_crop_<id>), ego / class icons (img/bg_|icon_<ego_type.title>, img/<base_class_define.class_icon>),
// name, class, rarity, LV, the E level as six pips and the partner's face (face_character_<id>; U146: not the chibi map icon). The picked
// member opens below: Level / Ego / Friendship steppers, the partner (level, E, passives, skill) and the three build
// screens (Deck + equipment, Fragments, Potentials), each with its summary. Pickers are a searchable dark grid.
// Limits come from the data (LIM()); nothing is blocked (U90).
"use strict";
const TEAMUI = (() => {
  let sel = 0;
  const charOf = m => BX.charOf(m);
  const partnerOf = m => m.partner && (META.partners || []).find(x => x.id === String(m.partner.id));
  const charMeta = x => (x && typeof x === "object") ? x : ((META && META.chars) || []).find(c => c.id === String(x || ""));
  const partnerMeta = x => (x && typeof x === "object") ? x : ((META && META.partners) || []).find(p => p.id === String(x || ""));
  const defaultCharLimit = x => { const c = charMeta(x); return c && String(c.rarity || "").toUpperCase() === "SR" ? ((typeof LIM === "function" ? LIM().limit : 6) ?? 6) : 0; };
  const defaultPartnerLimit = x => { const p = partnerMeta(x), r = p ? String(p.rarity || "").toUpperCase() : ""; return (r === "SR" || r === "R") ? ((typeof LIM === "function" ? LIM().partner_limit : 4) ?? 4) : 0; };
  function _resolveLimit(p, n, cur, maxL, defFn){
    return (p && n && p.rarity && p.rarity === n.rarity && cur != null && cur !== "" && Number.isFinite(+cur))
      ? Math.max(0, Math.min(maxL, Math.round(+cur)))
      : defFn(n);
  }
  const resolveCharLimit = (prev, next, cur) => _resolveLimit(charMeta(prev), charMeta(next), cur, (typeof LIM === "function" ? LIM().limit : 6) ?? 6, defaultCharLimit);
  const resolvePartnerLimit = (prev, next, cur) => _resolveLimit(partnerMeta(prev), partnerMeta(next), cur, (typeof LIM === "function" ? LIM().partner_limit : 4) ?? 4, defaultPartnerLimit);
  const defaultPotential = x => { const c = charMeta(x); return (c && c.max_potential && typeof c.max_potential === "object") ? Object.assign({}, c.max_potential) : {}; };
  const icons = c => (c.ego_title ? `<span class="ti" title="${esc(c.ego_title.replace(/^ego_/, ""))}" style="background-image:url('${img(`img/bg_${c.ego_title}.sct`)}')"><i style="background-image:url('${img(`img/icon_${c.ego_title}.sct`)}')"></i></span>` : "")
    + (c.cls_icon ? `<span class="ti job" title="${esc(c.cls_name || "")}"><i style="background-image:url('${img(`img/${c.cls_icon}.sct`)}')"></i></span>` : "");

  function row(m, i){
    const c = charOf(m), p = partnerOf(m), on = i === sel;
    const d = document.createElement("div"); d.className = "tm" + (on ? " on" : ""); d.dataset.i = i;
    d.title = on ? `${c.name || ""}: click again to change the character` : `${c.name || ""}: click to edit`;
    d.innerHTML = `<span class="tm-no">${i + 1}</span><span class="tm-por" style="background-image:url('${img(`face/character/portrait_character_crop_${c.id || m.char_id}.sct`)}')"></span>
      <span class="tm-t"><b>${esc(c.name || String(m.char_id))}</b><small>${icons(c)}${esc(c.cls_name || c.cls || "")} · <span class="r-${esc(c.rarity || "")}">${esc(c.rarity || "")}</span></small>${BX.pips(m.limit | 0, 6)}</span>
      <span class="tm-lv"><small>LV</small><b>${esc(Number.isFinite(+m.level) && +m.level > 0 ? Math.round(+m.level) : 1)}</b></span>
      <button class="tm-pt ${p ? "" : "none"}" title="${p ? `Partner: ${esc(p.name)} — click to change` : "Add a partner"}" ${p ? `style="background-image:url('${img(`face/character/face_character_${p.id}.sct`)}'), url('${img(`face/character/face_character_map_${p.id}.sct`)}')"` : ""}>${p ? "" : "+"}</button>`;
    d.onclick = ev => { if(ev.target.closest(".tm-pt")) return; if(sel === i) pickChar(i); else { sel = i; render(); } };
    d.querySelector(".tm-pt").onclick = ev => { ev.stopPropagation(); sel = i; pickPartner(i); };
    return d;
  }
  // ---------- selected member detail ----------
  function stepper(label, val, min, max, set, tip, opts){
    const mn = Number.isFinite(+min) ? +min : 0, mx = Number.isFinite(+max) ? +max : mn;
    const nv = Number.isFinite(+val) ? Math.round(+val) : mn;
    const d = document.createElement("div"); d.className = "tstep"; d.title = tip || "";
    const headRight = opts && opts.maxBtn
      ? `<button type="button" class="tmax-btn" ${nv >= mx ? "disabled" : ""} title="Set ${esc(label)} to max (${esc(mx)})">Max ${esc(mx)}</button>`
      : `<span class="tmax">/ ${esc(mx)}</span>`;
    d.innerHTML = `<div class="tstep-h"><span class="tl">${esc(label)}</span>${headRight}</div><div class="tstep-c"><button class="mi" aria-label="less">−</button><input type="number" min="${esc(mn)}" max="${esc(mx)}" value="${esc(nv)}"><button class="pl" aria-label="more">+</button></div>`;
    const inp = d.querySelector("input");
    const maxBtn = d.querySelector(".tmax-btn");
    const syncMaxBtn = v => { if(maxBtn) maxBtn.disabled = v >= mx; };
    const apply = v => { v = Math.max(mn, Math.min(mx, Math.round(+v || 0))); inp.value = v; syncMaxBtn(v); set(v); };
    inp.onchange = () => apply(inp.value);
    if(maxBtn) maxBtn.onclick = () => { apply(mx); render(); };
    for(const [cls, dv] of [[".mi", -1], [".pl", 1]]){
      const b = d.querySelector(cls); let t1 = 0, t2 = 0;
      const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = t2 = 0; };
      b.onpointerdown = () => { stop(); apply(+inp.value + dv); t1 = setTimeout(() => { t2 = setInterval(() => { if(!inp.isConnected){ stop(); return; } apply(+inp.value + dv); }, 60); }, 380); };
      b.onpointerup = b.onpointerleave = b.onpointercancel = () => { if(t1 || t2){ stop(); render(); } };
      b.onclick = ev => { if(ev.detail === 0){ apply(+inp.value + dv); render(); } };
    }
    return d;
  }
  function detail(m, i){
    const c = charOf(m), p = partnerOf(m), wrap = document.createElement("div"); wrap.className = "tdet";
    const lims = LIM(), maxLim = lims.limit ?? 6, maxPLim = lims.partner_limit ?? 4;
    wrap.innerHTML = `<div class="thead"><span class="tm-por sm" style="background-image:url('${img(`face/character/portrait_character_crop_${c.id || m.char_id}.sct`)}')"></span>
      <div><b>${esc(c.name || "?")}</b><div class="mut">${icons(c)}<span>Slot ${i + 1} · ${esc(c.cls_name || c.cls || "")} · ${esc(c.rarity || "")}</span></div></div>
      <button class="tchg" title="Pick another combatant for this slot">Change</button></div>
      <div class="tsteps tsteps-3"></div>
      <div class="tsec"><div class="sx-k">Partner</div><div class="tpart"></div></div>
      <div class="tsec"><div class="sx-k">Build</div><div class="tbuild"></div></div>`;
    wrap.querySelector(".tchg").onclick = () => pickChar(i);
    const ss = wrap.querySelector(".tsteps");
    ss.append(stepper("Level", m.level, 1, lims.level, v => { m.level = v; }, "Combatant level (1–60 base; 61–62 from Proficiency Lv.1–2)"),
      stepper("Ego", Math.max(0, Math.min(maxLim, m.limit | 0)), 0, maxLim, v => { m.limit = v; }, `Ego Manifestation (E0–E${maxLim})`),
      stepper("Friend", m.friendship | 0, 0, lims.friendship, v => { m.friendship = v; }, "Friendship level — adds stats", {maxBtn: true}));
    for(const inp of ss.querySelectorAll("input")) inp.addEventListener("change", () => render());
    const pp = wrap.querySelector(".tpart");
    if(p){
      const lv = Math.max(0, Math.min(maxPLim, m.partner.limit | 0)), ok = !p.class || p.class === c.cls;
      const p1 = p.passives?.["1"]?.[lv] ?? "", p2 = p.passives?.["2"]?.[lv] ?? "";
      pp.innerHTML = `<div class="tprow"><span class="tface" title="Change partner" style="background-image:url('${img(`face/character/face_character_${p.id}.sct`)}'), url('${img(`face/character/face_character_map_${p.id}.sct`)}')"></span>
        <div class="tpn"><b>${esc(p.name)}</b> <span class="mut">${esc(p.rarity || "")}${p.class ? " · " + esc(p.class_name || p.class) : ""}</span>
        <div class="mut" style="font-size:10.5px">Skill: <b>${esc(p.skill)}</b> (${p.skill_cost} EP)</div></div>
        <button class="tx" title="Remove the partner">×</button></div><div class="tsteps tsteps-2"></div>
        <div class="tpas" title="Click to expand or collapse partner passives" style="opacity:${ok ? 1 : .45}">${esc(stripMarkup(p1))}${p2 ? `<br>${esc(stripMarkup(p2))}` : ""}${ok ? "" : ` <i>(needs a ${esc(p.class_name || p.class)})</i>`}</div>`;
      pp.querySelector(".tface").onclick = () => pickPartner(i);
      pp.querySelector(".tx").onclick = () => { m.partner = null; render(); };
      const tpasEl = pp.querySelector(".tpas");
      if(tpasEl) tpasEl.onclick = () => tpasEl.classList.toggle("open");
      const ps = pp.querySelector(".tsteps");
      ps.append(stepper("Level", m.partner.level, 1, lims.partner_level, v => { m.partner.level = v; }),
        stepper("Ego", lv, 0, maxPLim, v => { m.partner.limit = v; }, `Partner Ego Manifestation (E0–E${maxPLim}) — changes the passive`));
      for(const inp of ps.querySelectorAll("input")) inp.addEventListener("change", () => render());
    } else { pp.innerHTML = `<button class="tadd">+ Add partner</button>`; pp.querySelector(".tadd").onclick = () => pickPartner(i); }
    const bb = wrap.querySelector(".tbuild");
    bb.innerHTML = [["Deck & epiphanies", "openBuilder", epiLabel(m)], ["Fragments", "openGear", gearLabel(m)], ["Potentials", "openPot", potLabel(m)]]
      .map(([t, f, s]) => `<button class="tb" data-f="${f}" title="${esc(s ? `${t} — ${s}` : t)}"><b>${t}</b><small>${esc(s || "")}</small><span class="tgo">›</span></button>`).join("");
    for(const b of bb.querySelectorAll(".tb")) b.onclick = () => window[b.dataset.f](i);
    return wrap;
  }
  function render(){
    const host = document.getElementById("slots"); if(!host || !team || !META) return;
    if(sel >= team.length) sel = 0;
    const list = document.createElement("div"); list.className = "trow";
    team.forEach((m, i) => list.appendChild(row(m, i)));
    host.replaceChildren(list, detail(team[sel], sel));
  }
  // ---------- pickers (character / partner) ----------
  function picker(title, items, cur, onPick){
    let dl = document.getElementById("tpick");
    if(!dl){ dl = document.createElement("dialog"); dl.id = "tpick"; document.body.appendChild(dl);
      dl.addEventListener("click", e => { if(e.target === dl) dl.close(); }); }
    dl.innerHTML = `<div class="tph"><b>${esc(title)}</b><input class="tpf" placeholder="Filter by name, class, rarity…"><button class="tpc">Close</button></div><div class="tpg"></div>`;
    const g = dl.querySelector(".tpg");
    g.innerHTML = items.map(it => `<button class="tpi${it.id === cur ? " on" : ""}${it.used ? " used" : ""}" data-id="${esc(it.id)}" data-n="${esc((it.name + " " + (it.sub || "")).toLowerCase())}" title="${esc(it.name)}${it.used ? " (in slot " + it.used + " — swaps)" : ""}">
      ${it.face ? `<span class="tpface" style="background-image:url('${img(it.face)}')${it.face2 ? `, url('${img(it.face2)}')` : ""}"></span>` : `<span class="tpface none">—</span>`}
      ${it.icons || ""}<span class="tpn">${esc(it.name)}</span>${it.sub ? `<span class="tps">${esc(it.sub)}</span>` : ""}${it.used ? `<span class="tpu">slot ${it.used}</span>` : ""}</button>`).join("");
    for(const b of g.querySelectorAll(".tpi")) b.onclick = () => { dl.close(); onPick(b.dataset.id); };
    dl.querySelector(".tpc").onclick = () => dl.close();
    const f = dl.querySelector(".tpf"); f.oninput = () => { const v = f.value.toLowerCase(); for(const b of g.querySelectorAll(".tpi")) b.style.display = !v || b.dataset.n.includes(v) ? "" : "none"; };
    dl.showModal(); f.focus();
  }
  const miniIcons = c => `<span class="tpic">${c.ego_title ? `<i style="background-image:url('${img(`img/icon_${c.ego_title}.sct`)}')"></i>` : ""}${c.cls_icon ? `<i style="background-image:url('${img(`img/${c.cls_icon}.sct`)}')"></i>` : ""}</span>`;
  function pickChar(i){
    const items = (META.chars || []).map(c => { const at = team.findIndex((m, j) => j !== i && String(m.char_id) === c.id);
      return {id: c.id, name: c.name, sub: `${c.rarity} · ${c.cls_name || c.cls}`, face: `face/character/face_character_${c.id}.sct`, face2: `face/character/face_character_map_${c.id}.sct`, icons: miniIcons(c), used: at >= 0 ? at + 1 : 0}; });
    picker(`Slot ${i + 1} — combatant`, items, String(team[i].char_id), id => {
      const j = team.findIndex((m, k) => k !== i && String(m.char_id) === id);
      if(j >= 0){ const t = team[i]; team[i] = team[j]; team[j] = t; console.info("[team] swap slots", i + 1, j + 1); }   // the game swaps when the member is already in the team
      else if(id !== String(team[i].char_id)){
        const t = team[i], prevId = String(t.char_id);
        t.char_id = id;
        t.level = 60;
        t.limit = resolveCharLimit(prevId, id, t.limit);
        t.potential = defaultPotential(id);
        t.deck = []; t.copies = []; delete t.cards;
        console.info("[team] slot", i + 1, "->", id, "Lv", t.level, "E" + t.limit);
      }
      sel = i; render();
    });
  }
  function pickPartner(i, onDone){
    const m = team[i], items = [{id: "", name: "No partner"}].concat((META.partners || []).map(p => {
      const at = team.findIndex((x, j) => j !== i && x.partner && String(x.partner.id) === p.id);
      return {id: p.id, name: p.name, sub: `${p.rarity}${p.class ? " · " + (p.class_name || p.class) : ""}`, icons: p.class_icon ? `<span class="tpic"><i style="background-image:url('${img(`img/${p.class_icon}.sct`)}')"></i></span>` : "", face: `face/character/face_character_${p.id}.sct`, face2: `face/character/face_character_map_${p.id}.sct`, used: at >= 0 ? at + 1 : 0}; }));
    picker(`Slot ${i + 1} — partner`, items, m.partner ? String(m.partner.id) : "", id => {
      if(!id){ m.partner = null; render(); if(onDone) onDone(); return; }
      const j = team.findIndex((x, k) => k !== i && x.partner && String(x.partner.id) === id);
      if(j >= 0){ const t = team[j].partner; team[j].partner = m.partner; m.partner = t; }
      else {
        const prevP = m.partner || null, prevId = prevP && prevP.id ? String(prevP.id) : "";
        const nextLv = prevP && Number.isFinite(+prevP.level) && +prevP.level > 0 ? Math.round(+prevP.level) : (LIM().partner_level || 60);
        const nextLim = resolvePartnerLimit(prevId, id, prevP ? prevP.limit : null);
        m.partner = {id, level: nextLv, limit: nextLim};
      }
      console.info("[team] slot", i + 1, "partner ->", id, m.partner ? `E${m.partner.limit}` : "none"); render(); if(onDone) onDone();
    });
  }
  return {render, pickChar, pickPartner, defaultCharLimit, defaultPartnerLimit, resolveCharLimit, resolvePartnerLimit, defaultPotential, get sel(){ return sel; }, set sel(v){ sel = v; }};
})();
