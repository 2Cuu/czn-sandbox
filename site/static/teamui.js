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
  const PRESET_KEY = "czn.team_presets.v1", QUICK_SHOW = 5;
  const WARN_BYTES = 512 * 1024, HIGH_BYTES = 1536 * 1024;
  let saveOpen = false, armedAct = null, armedTimer = 0, flashInfo = null, flashTimer = 0, storageErr = "";
  const MGR = {q: "", grp: "__all__", sort: "recent", addOpen: false, editId: "", status: "", statusTimer: 0};

  const fmtBytes = b => b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(2)} MB` : b >= 1024 ? `${(b / 1024).toFixed(b >= 10240 ? 0 : 1)} KB` : `${b} B`;
  const loadPresets = () => {
    try{
      const arr = JSON.parse(localStorage.getItem(PRESET_KEY) || "[]");
      if(!Array.isArray(arr)) return [];
      return arr.filter(p => p && p.id && Array.isArray(p.team) && p.team.length).map(p => ({
        id: String(p.id),
        name: String(p.name || "Team").slice(0, 48),
        group: String(p.group || "").trim().slice(0, 28),
        pinned: Boolean(p.pinned),
        createdAt: Number(p.createdAt) || 0,
        updatedAt: Number(p.updatedAt || p.createdAt) || 0,
        lastUsedAt: Number(p.lastUsedAt) || 0,
        team: p.team,
      }));
    }catch(_){ return []; }
  };
  const storageInfo = list => {
    let raw = "";
    try{ raw = localStorage.getItem(PRESET_KEY) || ""; }catch(_){}
    const bytes = raw.length * 2; // UTF-16 storage footprint in localStorage (~5 MB quota)
    const level = bytes >= HIGH_BYTES ? "high" : bytes >= WARN_BYTES ? "warn" : "ok";
    return {count: (list || []).length, bytes, label: fmtBytes(bytes), level};
  };
  const savePresets = list => {
    try{
      localStorage.setItem(PRESET_KEY, JSON.stringify(list));
      storageErr = "";
      return true;
    }catch(e){
      storageErr = "Browser storage is full — delete unused saved teams to free space.";
      console.warn("[team] presets save failed:", e);
      return false;
    }
  };
  const sortPresets = (list, mode = "recent") => list.slice().sort((a, b) => {
    if(a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if(mode === "name") return a.name.localeCompare(b.name, undefined, {sensitivity: "base"});
    if(mode === "used") return (b.lastUsedAt || b.updatedAt) - (a.lastUsedAt || a.updatedAt) || a.name.localeCompare(b.name);
    if(mode === "newest") return b.createdAt - a.createdAt || a.name.localeCompare(b.name);
    if(mode === "group"){
      if(Boolean(a.group) !== Boolean(b.group)) return a.group ? -1 : 1;
      const g = a.group.localeCompare(b.group, undefined, {sensitivity: "base"});
      if(g) return g;
      return a.name.localeCompare(b.name, undefined, {sensitivity: "base"});
    }
    return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt;
  });
  const allGroups = list => [...new Set(list.map(p => p.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: "base"}));
  const defaultPresetName = () => (team || []).map(m => (charOf(m).name || String(m.char_id))).join(" · ").slice(0, 40) || "Team";
  const cloneTeam = () => {
    const raw = JSON.parse(JSON.stringify(team || []));
    return typeof _cleanSetupVal === "function" ? _cleanSetupVal(raw) : raw;
  };
  const disarmAct = () => { if(armedTimer){ clearTimeout(armedTimer); armedTimer = 0; } armedAct = null; };
  const armAct = (id, kind, rerender) => {
    disarmAct(); armedAct = {id, kind};
    armedTimer = setTimeout(() => { disarmAct(); rerender(); }, 3000);
    rerender();
  };
  const setFlash = (id, text) => {
    if(flashTimer) clearTimeout(flashTimer);
    flashInfo = {id, text};
    flashTimer = setTimeout(() => { flashInfo = null; flashTimer = 0; render(); }, 1500);
  };
  const setMgrStatus = text => {
    if(MGR.statusTimer) clearTimeout(MGR.statusTimer);
    MGR.status = text;
    MGR.statusTimer = setTimeout(() => {
      MGR.status = ""; MGR.statusTimer = 0;
      const el = document.querySelector("#teamsDlg .tmgr-st"); if(el) el.textContent = "";
    }, 2400);
  };
  const addPreset = (name, group = "", pinned = false) => {
    const now = Date.now(), cur = loadPresets();
    const id = "p_" + now.toString(36) + Math.random().toString(36).slice(2, 5);
    const entry = {
      id, name: String(name || "").trim().slice(0, 48) || defaultPresetName(),
      group: String(group || "").trim().slice(0, 28),
      pinned: Boolean(pinned), createdAt: now, updatedAt: now, lastUsedAt: 0, team: cloneTeam(),
    };
    cur.unshift(entry);
    return savePresets(cur) ? entry : null;
  };
  const togglePinPreset = id => {
    const cur = loadPresets(), p = cur.find(x => x.id === id);
    if(!p) return false;
    p.pinned = !p.pinned;
    return savePresets(cur);
  };
  const overwritePreset = id => {
    const cur = loadPresets(), p = cur.find(x => x.id === id);
    if(!p) return false;
    p.team = cloneTeam(); p.updatedAt = Date.now();
    return savePresets(cur);
  };
  const updatePresetMeta = (id, name, group) => {
    const cur = loadPresets(), p = cur.find(x => x.id === id);
    if(!p) return false;
    p.name = String(name || "").trim().slice(0, 48) || p.name;
    p.group = String(group || "").trim().slice(0, 28);
    return savePresets(cur);
  };
  const deletePreset = id => savePresets(loadPresets().filter(x => x.id !== id));
  const importPresets = (items, {replace = false} = {}) => {
    const clean = typeof _cleanSetupVal === "function" ? _cleanSetupVal : (x => x);
    const now = Date.now(), valid = [];
    for(const raw of (Array.isArray(items) ? items : [])){
      if(!raw || typeof raw !== "object" || !Array.isArray(raw.team) || !raw.team.length) continue;
      const t = clean(JSON.parse(JSON.stringify(raw.team))).filter(m => m && m.char_id);
      if(!t.length) continue;
      valid.push({
        id: String(raw.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || ("p_" + now.toString(36) + Math.random().toString(36).slice(2, 6)),
        name: String(raw.name || "").trim().slice(0, 48) || t.map(m => (charOf(m).name || String(m.char_id))).join(" · ").slice(0, 40) || "Team",
        group: String(raw.group || "").trim().slice(0, 28),
        pinned: Boolean(raw.pinned),
        createdAt: Number(raw.createdAt) || now,
        updatedAt: Number(raw.updatedAt || raw.createdAt) || now,
        lastUsedAt: Number(raw.lastUsedAt) || 0,
        team: t,
      });
    }
    if(!valid.length) return {ok: false, added: 0, total: loadPresets().length, error: "No valid teams found in import data."};
    let next;
    if(replace){
      const seen = new Set();
      next = valid.map(p => {
        while(seen.has(p.id)) p.id = "p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        seen.add(p.id);
        return p;
      });
    } else {
      const cur = loadPresets(), seen = new Set(cur.map(x => x.id));
      const merged = valid.map(p => {
        while(seen.has(p.id)) p.id = "p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        seen.add(p.id);
        return p;
      });
      next = merged.concat(cur);
    }
    if(!savePresets(next)) return {ok: false, added: 0, total: loadPresets().length, error: storageErr || "Could not save imported teams."};
    render();
    if(document.getElementById("teamsDlg")?.open) renderTeamsDlg(false);
    return {ok: true, added: valid.length, total: next.length};
  };
  const loadFullPreset = id => {
    const cur = loadPresets(), p = cur.find(x => x.id === id);
    if(!p) return null;
    p.lastUsedAt = Date.now(); savePresets(cur);
    team = JSON.parse(JSON.stringify(p.team));
    if(sel >= team.length) sel = 0;
    if(typeof setupSave === "function") setupSave();
    return p;
  };
  const importSingleMember = (presetId, memIdx, targetSlot) => {
    const cur = loadPresets(), p = cur.find(x => x.id === presetId);
    if(!p || !p.team || !p.team[memIdx] || !team || targetSlot < 0 || targetSlot >= team.length) return null;
    const src = JSON.parse(JSON.stringify(p.team[memIdx]));
    const cid = String(src.char_id);
    const other = team.findIndex((m, k) => k !== targetSlot && m && String(m.char_id) === cid);
    if(other >= 0){ team[other] = team[targetSlot]; }
    team[targetSlot] = src;
    sel = targetSlot;
    p.lastUsedAt = Date.now(); savePresets(cur);
    if(typeof setupSave === "function") setupSave();
    render();
    return {preset: p, member: src, swapped: other >= 0 ? other + 1 : 0};
  };
  const savedFragSources = () => sortPresets(loadPresets(), "recent").filter(p => (p.team || []).some(m => Array.isArray(m.fragments) && m.fragments.length > 0));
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
    d.querySelector(".tm-pt").onclick = ev => { ev.stopPropagation(); if(sel !== i){ sel = i; render(); } pickPartner(i); };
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
      b.onpointerdown = () => { stop(); apply(+inp.value + dv); t1 = setTimeout(() => { t2 = setInterval(() => { if(!inp.isConnected){ stop(); return; } const prev = +inp.value; apply(prev + dv); if(+inp.value === prev) stop(); }, 60); }, 380); };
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
      <div class="tsec"><div class="teq"></div></div>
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
    const teq = wrap.querySelector(".teq");
    if(teq && typeof BX !== "undefined" && BX.equipSplitHtml){
      teq.innerHTML = BX.equipSplitHtml(m);
      for(const b of teq.querySelectorAll("[data-eqopen]")) b.onclick = () => BX.openGearPopup(i, b.dataset.eqopen);
      if((m.gear || []).length && (!GEAR.meta || GEAR.metaChar !== String(m.char_id))){
        const cid = String(m.char_id);
        BX.ensureGearMeta(cid).then(meta => { if(meta && team && team[sel] && String(team[sel].char_id) === cid) render(); });
      }
    }
    const bb = wrap.querySelector(".tbuild");
    bb.innerHTML = [
      ["Deck", "openBuilder", epiLabel(m)],
      ["Fragments", "openGear", gearLabel(m)],
      ["Potentials", "openPot", potLabel(m)],
    ].map(([t, f, s]) => `<button class="tb" data-f="${f}" title="${esc(s ? `${t} — ${s}` : t)}"><b>${t}</b><small>${esc(s || "")}</small></button>`).join("");
    for(const b of bb.querySelectorAll(".tb")) b.onclick = () => window[b.dataset.f](i);
    return wrap;
  }
  function presetsBox(){
    const raw = loadPresets(), sorted = sortPresets(raw, "recent"), st = storageInfo(raw), grps = allGroups(raw);
    const shown = sorted.slice(0, QUICK_SHOW), moreN = Math.max(0, sorted.length - shown.length);
    const wrap = document.createElement("div");
    wrap.className = "tpres";
    const metaBdg = st.count ? `<small${st.level !== "ok" ? ` class="warn" title="Saved teams are using ${st.label} of browser storage"` : ""}>${st.count}${st.level !== "ok" ? ` · ⚠ ${st.label}` : ""}</small>` : "";
    const dlHtml = grps.length ? `<datalist id="tprGrpList">${grps.map(g => `<option value="${esc(g)}">`).join("")}</datalist>` : "";
    wrap.innerHTML = `<div class="tpr-hd"><span class="sx-k">Saved teams${metaBdg}</span>
        <span class="tpr-hbtns">
          <button type="button" class="tpr-add" title="Save your current 3-member build locally in this browser">${saveOpen ? "Cancel" : "+ Save"}</button>
          <button type="button" class="tpr-mgr" title="Open Saved Teams manager (search, groups, pin, rename, single-character mix &amp; match)">Manage</button>
        </span></div>`
      + (storageErr ? `<div class="tpr-warn">${esc(storageErr)}</div>` : "")
      + (saveOpen ? `<div class="tpr-form"><input type="text" class="tpr-in" maxlength="48" value="${esc(defaultPresetName())}" placeholder="Team name…"><input type="text" class="tpr-gin" maxlength="28" list="tprGrpList" placeholder="Group (optional)"><button type="button" class="primary tpr-go">Save</button></div>${dlHtml}` : "")
      + (shown.length ? `<div class="tpr-list">${shown.map(p => {
          const faces = (p.team || []).slice(0, 3).map(m =>
            `<i class="tpr-face" style="background-image:url('${img(`face/character/portrait_character_crop_${m.char_id}.sct`)}')"></i>`).join("");
          const isDel = armedAct && armedAct.id === p.id && armedAct.kind === "del";
          const isUpd = armedAct && armedAct.id === p.id && armedAct.kind === "upd";
          const fl = flashInfo && flashInfo.id === p.id ? `<em class="tpr-fl">${esc(flashInfo.text)}</em>` : "";
          const grpTag = p.group ? `<em class="tpr-grp">${esc(p.group)}</em>` : "";
          return `<div class="tpr-row${p.pinned ? " pin" : ""}" data-pid="${esc(p.id)}">
            <button type="button" class="tpr-act tpr-pin${p.pinned ? " on" : ""}" title="${p.pinned ? "Unpin team" : "Pin team to top"}">${p.pinned ? "★" : "☆"}</button>
            <button type="button" class="tpr-load" title="Load ${esc(p.name)}${p.group ? ` [${esc(p.group)}]` : ""} (click Apply &amp; Start to enter battle)">
              <span class="tpr-faces">${faces}</span><span class="tpr-nm">${esc(p.name)}</span>${grpTag}${fl}
            </button>
            <button type="button" class="tpr-act tpr-upd${isUpd ? " armed" : ""}" title="${isUpd ? "Click again to overwrite with current team" : "Overwrite with current team"}">${isUpd ? "Save?" : "↻"}</button>
            <button type="button" class="tpr-act tpr-del${isDel ? " armed" : ""}" title="${isDel ? "Click again to delete" : "Delete preset"}">${isDel ? "Del?" : "×"}</button>
          </div>`;
        }).join("")}</div>` : (!saveOpen ? `<div class="tpr-empty">Save full team builds locally — switch teams, organize into groups, or mix &amp; match single characters.</div>` : ""))
      + (moreN ? `<button type="button" class="tpr-more">Show all ${raw.length} saved teams · mix &amp; match ›</button>` : "");

    wrap.querySelector(".tpr-add").onclick = () => {
      disarmAct(); saveOpen = !saveOpen; render();
      if(saveOpen){ const inp = document.querySelector("#slots .tpr-in"); if(inp){ inp.focus(); inp.select(); } }
    };
    wrap.querySelector(".tpr-mgr").onclick = () => openPresets();
    const moreBtn = wrap.querySelector(".tpr-more");
    if(moreBtn) moreBtn.onclick = () => openPresets();
    const form = wrap.querySelector(".tpr-form");
    if(form){
      const inp = form.querySelector(".tpr-in"), gin = form.querySelector(".tpr-gin");
      const go = () => {
        const entry = addPreset(inp.value, gin ? gin.value : "");
        if(entry){ saveOpen = false; setFlash(entry.id, "Saved ✓"); }
        render();
      };
      form.querySelector(".tpr-go").onclick = go;
      for(const el of [inp, gin]) if(el) el.onkeydown = ev => {
        if(ev.key === "Enter"){ ev.preventDefault(); go(); }
        else if(ev.key === "Escape"){ ev.preventDefault(); saveOpen = false; render(); }
      };
    }
    for(const r of wrap.querySelectorAll(".tpr-row")){
      const pid = r.dataset.pid;
      r.querySelector(".tpr-pin").onclick = () => { disarmAct(); togglePinPreset(pid); render(); };
      r.querySelector(".tpr-load").onclick = () => {
        disarmAct(); saveOpen = false;
        const p = loadFullPreset(pid);
        if(p){ setFlash(pid, "Loaded ✓"); render(); }
      };
      r.querySelector(".tpr-upd").onclick = () => {
        if(!(armedAct && armedAct.id === pid && armedAct.kind === "upd")){ armAct(pid, "upd", render); return; }
        disarmAct();
        if(overwritePreset(pid)) setFlash(pid, "Updated ✓");
        render();
      };
      r.querySelector(".tpr-del").onclick = () => {
        if(!(armedAct && armedAct.id === pid && armedAct.kind === "del")){ armAct(pid, "del", render); return; }
        disarmAct(); deletePreset(pid); render();
      };
    }
    return wrap;
  }

  // ---------- Saved Teams Manager popup (#teamsDlg) ----------
  function ensureTeamsDlg(){
    let d = document.getElementById("teamsDlg");
    if(d) return d;
    d = document.createElement("dialog");
    d.id = "teamsDlg";
    d.addEventListener("click", ev => { if(ev.target === d) d.close(); });
    d.addEventListener("close", () => {
      disarmAct(); MGR.addOpen = false; MGR.editId = "";
      if(typeof hideTip === "function") hideTip();
      const tip = document.getElementById("tip");
      if(tip && d.contains(tip)) document.body.appendChild(tip);
      d.innerHTML = "";
    });
    document.body.appendChild(d);
    return d;
  }
  function openPresets(){
    const d = ensureTeamsDlg();
    MGR.addOpen = false; MGR.editId = ""; MGR.status = ""; disarmAct();
    if(!d.open) d.showModal();
    renderTeamsDlg(true);
  }
  function _memberBuildMeta(m){
    const parts = [`Lv${m.level || 60}`, `E${m.limit | 0}`];
    const p = partnerOf(m); if(p) parts.push(p.name);
    const eqN = (m.gear || []).length, frN = (m.fragments || []).length;
    if(eqN) parts.push(`${eqN}eq`);
    if(frN) parts.push(`${frN}f`);
    return parts.join(" · ");
  }
  function renderTeamsDlg(focusSearch = false){
    const d = document.getElementById("teamsDlg");
    if(!d || !d.open) return;
    const raw = loadPresets(), st = storageInfo(raw), grps = allGroups(raw);
    const pinN = raw.filter(p => p.pinned).length, ungrpN = raw.filter(p => !p.group).length;
    if(MGR.grp !== "__all__" && MGR.grp !== "__pin__" && MGR.grp !== "__none__" && !grps.includes(MGR.grp)) MGR.grp = "__all__";
    const gridScroll = d.querySelector(".tmgr-grid")?.scrollTop || 0;
    const activeIds = (team || []).map(m => String(m.char_id));

    const tip = document.getElementById("tip");
    if(tip && d.contains(tip)) document.body.appendChild(tip);

    const warnHtml = storageErr
      ? `<div class="tpr-warn">${esc(storageErr)}</div>`
      : (st.level !== "ok"
        ? `<div class="tpr-warn">Saved teams are using <b>${esc(st.label)}</b> of browser storage (~5 MB browser limit). ${st.level === "high" ? "Delete unused teams to avoid running out of space." : "Consider pruning old teams if you keep adding more."}</div>`
        : "");
    const activeBar = `<div class="tmgr-active"><span class="tmgr-albl">Active team</span><div class="tmgr-aslots">${(team || []).map((m, i) => {
      const c = charOf(m);
      return `<span class="tmgr-aslot"><b>${i + 1}</b><i class="tpr-face" style="background-image:url('${img(`face/character/portrait_character_crop_${m.char_id}.sct`)}')"></i><span>${esc(c.name || m.char_id)}</span></span>`;
    }).join("")}</div><span class="tmgr-st">${esc(MGR.status)}</span></div>`;

    const dlHtml = `<datalist id="tmgrGrpList">${grps.map(g => `<option value="${esc(g)}">`).join("")}</datalist>`;
    const addBar = MGR.addOpen ? `<div class="tmgr-addbar">
      <input type="text" class="bx-q tmgr-anm" maxlength="48" value="${esc(defaultPresetName())}" placeholder="Team name…">
      <input type="text" class="bx-q tmgr-agrp" maxlength="28" list="tmgrGrpList" placeholder="Group / folder (optional)">
      <label class="tmgr-apin"><input type="checkbox"> Pin</label>
      <button type="button" class="primary tmgr-ago">Save team</button>
      <button type="button" class="tmgr-acancel">Cancel</button>
    </div>` : "";

    const chips = [
      ["__all__", `All`, raw.length],
      ...(pinN ? [["__pin__", "★ Pinned", pinN]] : []),
      ...grps.map(g => [g, g, raw.filter(p => p.group === g).length]),
      ...(grps.length && ungrpN ? [["__none__", "Ungrouped", ungrpN]] : []),
    ];
    const grpRow = chips.length > 1 ? `<div class="tmgr-grps">${chips.map(([k, l, n]) =>
      `<button type="button" class="sx-chip${MGR.grp === k ? " on" : ""}" data-mg="${esc(k)}">${esc(l)} <small>${n}</small></button>`).join("")}</div>` : "";

    d.innerHTML = `<div class="bar">
        <h3>Saved Teams <small class="mut tmgr-sz${st.level !== "ok" ? " warn" : ""}">· ${st.count} team${st.count === 1 ? "" : "s"} · ${esc(st.label)}</small></h3>
        <div class="tmgr-hacts"><button type="button" class="primary tmgr-new">+ Save current</button><button type="button" class="tmgr-io" title="Export or import all saved teams as a code or .json backup">Import / Export</button><button type="button" class="tmgr-close">Close</button></div>
      </div>
      ${warnHtml}${activeBar}${addBar}${dlHtml}
      <div class="tmgr-bar">
        <input class="bx-q tmgr-q" type="search" autocomplete="off" spellcheck="false" placeholder="Search teams, groups, or combatants…" value="${esc(MGR.q)}">
        <label class="tmgr-sort"><span>Sort</span><select class="tmgr-ssel">
          <option value="recent"${MGR.sort === "recent" ? " selected" : ""}>Recent</option>
          <option value="used"${MGR.sort === "used" ? " selected" : ""}>Last used</option>
          <option value="newest"${MGR.sort === "newest" ? " selected" : ""}>Newest</option>
          <option value="name"${MGR.sort === "name" ? " selected" : ""}>Name A–Z</option>
          <option value="group"${MGR.sort === "group" ? " selected" : ""}>Group</option>
        </select></label>
      </div>
      ${grpRow}
      <div class="tmgr-grid"></div>`;
    if(tip) d.appendChild(tip);

    const grid = d.querySelector(".tmgr-grid");
    const paintCards = () => {
      const q = MGR.q.trim().toLowerCase();
      const list = sortPresets(loadPresets(), MGR.sort).filter(p => {
        if(MGR.grp === "__pin__" && !p.pinned) return false;
        else if(MGR.grp === "__none__" && p.group) return false;
        else if(MGR.grp !== "__all__" && MGR.grp !== "__pin__" && MGR.grp !== "__none__" && p.group !== MGR.grp) return false;
        if(!q) return true;
        if(p.name.toLowerCase().includes(q) || p.group.toLowerCase().includes(q)) return true;
        return (p.team || []).some(m => {
          const c = charOf(m), pt = partnerOf(m);
          return (c.name || "").toLowerCase().includes(q) || (pt && (pt.name || "").toLowerCase().includes(q));
        });
      });
      if(!list.length){
        grid.innerHTML = `<div class="bx-empty">${raw.length ? "No saved teams match your filter." : "No saved teams yet — click <b>+ Save current</b> above to save your active team."}</div>`;
        return;
      }
      grid.innerHTML = list.map(p => {
        const isEdit = MGR.editId === p.id;
        const isDel = armedAct && armedAct.id === p.id && armedAct.kind === "del";
        const isUpd = armedAct && armedAct.id === p.id && armedAct.kind === "upd";
        const memsHtml = (p.team || []).slice(0, 3).map((m, mi) => {
          const c = charOf(m), cid = String(m.char_id), curAt = activeIds.indexOf(cid);
          const slotBtns = (team || []).map((_, si) =>
            `<button type="button" class="tmgr-sbtn${curAt === si ? " cur" : ""}" data-imp="${mi}:${si}" title="Import ${esc(c.name || cid)}'s full build into active Slot ${si + 1}">${si + 1}</button>`
          ).join("");
          return `<div class="tmgr-mem">
            <i class="tmgr-mface" style="background-image:url('${img(`face/character/portrait_character_crop_${m.char_id}.sct`)}')"></i>
            <div class="tmgr-mt"><b>${esc(c.name || cid)}</b><small>${esc(_memberBuildMeta(m))}</small></div>
            <div class="tmgr-mimp"><span class="mut" title="Import this single character into active Slot 1, 2, or 3">→</span>${slotBtns}</div>
          </div>`;
        }).join("");
        const headHtml = isEdit
          ? `<div class="tmgr-editrow">
              <input type="text" class="bx-q tmgr-enm" maxlength="48" value="${esc(p.name)}" placeholder="Team name…">
              <input type="text" class="bx-q tmgr-egrp" maxlength="28" list="tmgrGrpList" value="${esc(p.group)}" placeholder="Group…">
              <button type="button" class="primary tmgr-esave">Save</button>
              <button type="button" class="tmgr-ecancel">Cancel</button>
            </div>`
          : `<div class="tmgr-chd">
              <button type="button" class="tmgr-pin${p.pinned ? " on" : ""}" data-act="pin" title="${p.pinned ? "Unpin" : "Pin to top"}">${p.pinned ? "★" : "☆"}</button>
              <div class="tmgr-ctitle"><b>${esc(p.name)}</b>${p.group ? `<em class="tpr-grp">${esc(p.group)}</em>` : ""}</div>
              <div class="tmgr-cacts">
                <button type="button" data-act="png" class="png" title="Export this team as a visual PNG card with embedded data">PNG</button>
                <button type="button" data-act="edit" title="Rename or change group">Edit</button>
                <button type="button" data-act="upd" class="${isUpd ? "armed" : ""}" title="${isUpd ? "Click again to overwrite with current team" : "Overwrite with current active team"}">${isUpd ? "Save?" : "↻"}</button>
                <button type="button" data-act="del" class="del${isDel ? " armed" : ""}" title="${isDel ? "Click again to delete" : "Delete team"}">${isDel ? "Del?" : "×"}</button>
                <button type="button" data-act="load" class="load" title="Load all 3 characters into active team">Load</button>
              </div>
            </div>`;
        return `<div class="tmgr-card${p.pinned ? " pin" : ""}" data-pid="${esc(p.id)}">${headHtml}<div class="tmgr-mems">${memsHtml}</div></div>`;
      }).join("");

      for(const card of grid.querySelectorAll(".tmgr-card")){
        const pid = card.dataset.pid;
        const editRow = card.querySelector(".tmgr-editrow");
        if(editRow){
          const nmIn = editRow.querySelector(".tmgr-enm"), gpIn = editRow.querySelector(".tmgr-egrp");
          const save = () => { updatePresetMeta(pid, nmIn.value, gpIn.value); MGR.editId = ""; render(); renderTeamsDlg(false); };
          editRow.querySelector(".tmgr-esave").onclick = save;
          editRow.querySelector(".tmgr-ecancel").onclick = () => { MGR.editId = ""; renderTeamsDlg(false); };
          for(const el of [nmIn, gpIn]) el.onkeydown = ev => {
            if(ev.key === "Enter"){ ev.preventDefault(); save(); }
            else if(ev.key === "Escape"){ ev.preventDefault(); ev.stopPropagation(); MGR.editId = ""; renderTeamsDlg(false); }
          };
          if(MGR._focusEdit){ MGR._focusEdit = false; nmIn.focus({preventScroll: true}); nmIn.select(); }
        }
        const pinB = card.querySelector('[data-act="pin"]');
        if(pinB) pinB.onclick = () => { disarmAct(); togglePinPreset(pid); render(); renderTeamsDlg(false); };
        const pngB = card.querySelector('[data-act="png"]');
        if(pngB) pngB.onclick = async () => {
          const item = loadPresets().find(x => x.id === pid);
          if(!item || typeof PNGCARD === "undefined") return;
          pngB.disabled = true; pngB.textContent = "…";
          try{
            await PNGCARD.exportSavedTeamsPng([item], null);
            setMgrStatus(`Exported "${item.name}" PNG card ✓`);
            const stEl = d.querySelector(".tmgr-st"); if(stEl) stEl.textContent = MGR.status;
          }catch(e){
            setMgrStatus("PNG export failed: " + (e && e.message || e));
            const stEl = d.querySelector(".tmgr-st"); if(stEl) stEl.textContent = MGR.status;
          }finally{
            pngB.disabled = false; pngB.textContent = "PNG";
          }
        };
        const edB = card.querySelector('[data-act="edit"]');
        if(edB) edB.onclick = () => { disarmAct(); MGR.editId = pid; MGR._focusEdit = true; renderTeamsDlg(false); };
        const upB = card.querySelector('[data-act="upd"]');
        if(upB) upB.onclick = () => {
          if(!(armedAct && armedAct.id === pid && armedAct.kind === "upd")){ armAct(pid, "upd", () => renderTeamsDlg(false)); return; }
          disarmAct();
          if(overwritePreset(pid)){ setMgrStatus("Preset updated with current team ✓"); render(); }
          renderTeamsDlg(false);
        };
        const dlB = card.querySelector('[data-act="del"]');
        if(dlB) dlB.onclick = () => {
          if(!(armedAct && armedAct.id === pid && armedAct.kind === "del")){ armAct(pid, "del", () => renderTeamsDlg(false)); return; }
          disarmAct(); deletePreset(pid); render(); renderTeamsDlg(false);
        };
        const ldB = card.querySelector('[data-act="load"]');
        if(ldB) ldB.onclick = () => {
          disarmAct();
          const p = loadFullPreset(pid);
          if(p){ setFlash(pid, "Loaded ✓"); render(); d.close(); }
        };
        for(const sb of card.querySelectorAll("[data-imp]")) sb.onclick = () => {
          const [mi, si] = sb.dataset.imp.split(":").map(Number);
          const res = importSingleMember(pid, mi, si);
          if(res){
            const c = charOf(res.member);
            setMgrStatus(`Slot ${si + 1} ← ${c.name || res.member.char_id}${res.swapped ? ` (swapped w/ Slot ${res.swapped})` : ""} ✓`);
            renderTeamsDlg(false);
          }
        };
      }
    };
    paintCards();
    if(gridScroll) grid.scrollTop = gridScroll;

    d.querySelector(".tmgr-close").onclick = () => d.close();
    d.querySelector(".tmgr-io").onclick = () => { if(typeof openSavedTeamsIO === "function") openSavedTeamsIO(); };
    d.querySelector(".tmgr-new").onclick = () => {
      disarmAct(); MGR.addOpen = !MGR.addOpen; renderTeamsDlg(false);
      if(MGR.addOpen){ const inp = d.querySelector(".tmgr-anm"); if(inp){ inp.focus(); inp.select(); } }
    };
    const addEl = d.querySelector(".tmgr-addbar");
    if(addEl){
      const nmIn = addEl.querySelector(".tmgr-anm"), gpIn = addEl.querySelector(".tmgr-agrp"), pinCb = addEl.querySelector(".tmgr-apin input");
      const go = () => {
        const entry = addPreset(nmIn.value, gpIn.value, pinCb.checked);
        if(entry){ MGR.addOpen = false; setMgrStatus(`Saved "${entry.name}" ✓`); render(); }
        renderTeamsDlg(false);
      };
      addEl.querySelector(".tmgr-ago").onclick = go;
      addEl.querySelector(".tmgr-acancel").onclick = () => { MGR.addOpen = false; renderTeamsDlg(false); };
      for(const el of [nmIn, gpIn]) el.onkeydown = ev => {
        if(ev.key === "Enter"){ ev.preventDefault(); go(); }
        else if(ev.key === "Escape"){ ev.preventDefault(); ev.stopPropagation(); MGR.addOpen = false; renderTeamsDlg(false); }
      };
    }
    const qInp = d.querySelector(".tmgr-q");
    qInp.oninput = () => { MGR.q = qInp.value; paintCards(); };
    qInp.onkeydown = ev => {
      if(ev.key === "Escape" && MGR.q){ ev.preventDefault(); ev.stopPropagation(); MGR.q = qInp.value = ""; paintCards(); }
      else if(ev.key === "Enter"){
        const cards = grid.querySelectorAll(".tmgr-card");
        if(cards.length === 1){ const ld = cards[0].querySelector('[data-act="load"]'); if(ld){ ev.preventDefault(); ld.click(); } }
      }
    };
    d.querySelector(".tmgr-ssel").onchange = ev => { MGR.sort = ev.target.value; paintCards(); };
    for(const gb of d.querySelectorAll("[data-mg]")) gb.onclick = () => { MGR.grp = gb.dataset.mg; renderTeamsDlg(false); };
    if(focusSearch && !MGR.addOpen) BX.autoFocus(qInp);
  }
  function render(){
    const host = document.getElementById("slots"); if(!host || !team || !META) return;
    if(sel >= team.length) sel = 0;
    const list = document.createElement("div"); list.className = "trow";
    team.forEach((m, i) => list.appendChild(row(m, i)));
    host.replaceChildren(list, detail(team[sel], sel), presetsBox());
  }
  // ---------- pickers (character / partner) ----------
  function picker(title, items, cur, onPick, opts = {}){
    let dl = document.getElementById("tpick");
    if(!dl){ dl = document.createElement("dialog"); dl.id = "tpick"; document.body.appendChild(dl);
      dl.addEventListener("click", e => { if(e.target === dl) dl.close(); });
      dl.addEventListener("close", () => { const tip = document.getElementById("tip"); if(tip && dl.contains(tip)) document.body.appendChild(tip); }); }
    const tip = document.getElementById("tip");
    if(tip && dl.contains(tip)) document.body.appendChild(tip);
    const hasMatch = Boolean(opts.matchLabel && items.some(it => it.offClass));
    const coarse = BX.isCoarse();
    dl.innerHTML = `<div class="tph"><b>${esc(title)}</b><input class="tpf" placeholder="Filter by name, class, rarity…">`
      + (hasMatch ? `<label class="tpmatch"><input type="checkbox" checked><span>${esc(opts.matchLabel)}</span></label>` : "")
      + `<button class="tpc"${coarse ? " autofocus" : ""}>Close</button></div><div class="tpg"></div>`;
    const g = dl.querySelector(".tpg"), f = dl.querySelector(".tpf"), mcb = dl.querySelector(".tpmatch input");
    g.innerHTML = items.map(it => `<button class="tpi${it.id === cur ? " on" : ""}${it.used ? " used" : ""}${it.offClass ? " offcls" : ""}" data-id="${esc(it.id)}" data-off="${it.offClass ? "1" : ""}" data-n="${esc((it.name + " " + (it.sub || "")).toLowerCase())}" title="${esc(it.name)}${it.offClass ? " (different class — passive inactive)" : ""}${it.used ? " (in slot " + it.used + " — swaps)" : ""}">
      ${it.face ? `<span class="tpface" style="background-image:url('${img(it.face)}')${it.face2 ? `, url('${img(it.face2)}')` : ""}"></span>` : `<span class="tpface none">—</span>`}
      ${it.icons || ""}<span class="tpn">${esc(it.name)}</span>${it.sub ? `<span class="tps">${esc(it.sub)}</span>` : ""}${it.used ? `<span class="tpu">slot ${it.used}</span>` : ""}</button>`).join("");
    const applyFilter = () => {
      const v = f.value.toLowerCase(), onlyMatch = Boolean(mcb && mcb.checked);
      for(const b of g.querySelectorAll(".tpi")){
        const okQ = !v || b.dataset.n.includes(v);
        const okM = !onlyMatch || b.dataset.off !== "1" || b.classList.contains("on");
        b.style.display = okQ && okM ? "" : "none";
      }
    };
    for(const b of g.querySelectorAll(".tpi")) b.onclick = () => { dl.close(); onPick(b.dataset.id); };
    dl.querySelector(".tpc").onclick = () => dl.close();
    f.oninput = applyFilter;
    f.onkeydown = ev => {
      if(ev.key === "Escape" && f.value){ ev.preventDefault(); ev.stopPropagation(); f.value = ""; applyFilter(); }
      else if(ev.key === "Enter"){
        const vis = [...g.querySelectorAll(".tpi")].filter(b => b.style.display !== "none");
        if(vis.length === 1){ ev.preventDefault(); vis[0].click(); }
      }
    };
    if(mcb) mcb.onchange = applyFilter;
    applyFilter();
    dl.showModal(); BX.autoFocus(f);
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
    const m = team[i], c = charOf(m);
    const pItems = (META.partners || []).map(p => {
      const at = team.findIndex((x, j) => j !== i && x.partner && String(x.partner.id) === p.id);
      const offClass = Boolean(p.class && c && c.cls && p.class !== c.cls);
      return {id: p.id, name: p.name, sub: `${p.rarity}${p.class ? " · " + (p.class_name || p.class) : ""}`, icons: p.class_icon ? `<span class="tpic"><i style="background-image:url('${img(`img/${p.class_icon}.sct`)}')"></i></span>` : "", face: `face/character/face_character_${p.id}.sct`, face2: `face/character/face_character_map_${p.id}.sct`, used: at >= 0 ? at + 1 : 0, offClass};
    }).sort((a, b) => (a.offClass ? 1 : 0) - (b.offClass ? 1 : 0));
    const items = [{id: "", name: "No partner"}].concat(pItems);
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
    }, {matchLabel: c && (c.cls_name || c.cls) ? `${c.cls_name || c.cls} only` : ""});
  }
  return {render, pickPartner, loadPresets, importPresets, storageInfo, savedFragSources, defaultCharLimit, defaultPartnerLimit, resolveCharLimit, resolvePartnerLimit, defaultPotential, get sel(){ return sel; }, set sel(v){ sel = v; }};
})();
