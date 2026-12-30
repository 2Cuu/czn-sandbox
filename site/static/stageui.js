// stageui.js -- B56b stage select, PC-first (U92 "stage select should be PC-first and organised"; U90 / U91: a sandbox
// for testing builds, darker than the game, not a 1:1 copy of its UI). Replaces the B24 copy of the game's
// wnd/attach_battle_content window (git history up to 856d9d4).
//   left    search box + every group in one list: Battle Missions (Normal / Hard / Abyss), Story (Main / Characters /
//           Events, B47), the six Simulation contents (game icons) and the B57 Game Modes (Spiral Tower, Hyperspace,
//           Monster Arena, Trials: roster.challenge_menu, keys tw: hs: ea: tr: em:), each with its stage count
//   middle  the group's stages: story groups as chapter sections in order (jump chips on top, a click on a chapter
//           head folds it); battle missions in map-path order B1, B1-1, B1-2, B2 ... B6, Promotion (roster.py
//           mission_code_key), side missions indented; simulations one row per stage with its difficulty chips.
//           A search lists matches from every group (code, enemies, chapter, group, key).
//   right   the picked stage: art header, Recommended / enemy LV, weakness, difficulty (simulations), each wave's /
//           boss phase's enemies with HP, ATK and DEF (/api/stage_preview), Enter.
// Keys: / focuses the search, Up / Down move, Left / Right change the difficulty, Enter starts, double-click starts.
// Art (api/art/img): img/icon_* content icons, face/mob/face/* enemy faces, face/mob/portrait_boss_crop_<model>,
// img/icon_monster_<ego>, banner/battle_content/banner_battle_content_<x> (btn_thumbnail; not every btn_img *_main
// exists, e.g. boss) and background/bg_story* headers.
// Data: /api/meta nodes (roster.story_stages: code, name, sub = enemies, lv = tier recommend_level, side, boss)
// + sims (roster.simulation_menu, levels[].lv), /api/stage_preview (stages.py).
"use strict";
const STAGEUI = (() => {
  let M = null, onPick = null, board = null, E = null, cur = "";
  // B143: the Hyperspace singularity picked per basin team, appended to the stage key as ":s<N>" on Enter
  const SING_KEY = "czn.hs_sing", singRe = /^(hs:.+:[12]):s([0-3])$/;
  // B144: the Monster Arena card loadout (2 per member) per arena season, appended as ":ac=NN.NN.-.-.-.-" on Enter
  const AC_KEY = "czn.ea_cards", arRe = /^(ea:[^:]+):ac=([0-9.\-]+)$/;
  let AC = {}; try { AC = JSON.parse(localStorage.getItem(AC_KEY) || "{}") || {}; } catch(e) { AC = {}; }
  // B221: the Nebula Distortion difficulty modifiers picked per boss (and separate Singularity pool when present), appended as ":m=1.3.9" on Enter
  const NDM_KEY = "czn.nd_mods", ndRe = /^(nd:[^:]+):m=([0-9.]*)$/;
  let NDM = {}; try { NDM = JSON.parse(localStorage.getItem(NDM_KEY) || "{}") || {}; } catch(e) { NDM = {}; }
  const ndDef = k => (/^nd:(.+)_\d+$/.exec(k || "") || [])[1] || "";
  const ndIsSing = k => {
    if(!/^nd:/.test(k || "") || !M) return false;
    const [, g] = simGroupOf(k);
    if(!g || !g.nd_mods_sing || !g.nd_mods_sing.length) return false;
    const l = g.levels && g.levels.find(x => x.id === k);
    return !!(l && l.difficulty === g.nd_sing_level);
  };
  const ndSlot = k => ndDef(k) + (ndIsSing(k) ? ":sing" : "");
  const ndOf = k => (NDM[ndSlot(k)] || []).filter(x => Number.isInteger(x) && x >= 1);
  const setNd = (k, a) => { NDM[ndSlot(k)] = [...new Set(a)].sort((x, y) => x - y); try { localStorage.setItem(NDM_KEY, JSON.stringify(NDM)); } catch(e) {} };
  const ndFrom = k => { const m = ndRe.exec(k || ""); if(!m) return k; setNd(m[1], m[2].split(".").filter(Boolean).map(Number)); return m[1]; };
  // B261: the Great Rift Rearguard's bonus turns (left over from the Vanguard, 0-3), appended as ":b=N" on Enter
  const GRB_KEY = "czn.gr_bonus", grRe = /^((?:gr|gh):[^:]+:2):b=([0-9])$/;
  let grModeFilter = "all";   // "all" | "challenge" | "hunt"
  let GRB = 3; try { const _g = localStorage.getItem(GRB_KEY); if(_g !== null && _g !== "" && Number.isFinite(+_g)) GRB = Math.max(0, Math.min(3, Math.floor(+_g))); } catch(e) { GRB = 3; }
  const setGrb = n => { GRB = n; try { localStorage.setItem(GRB_KEY, String(n)); } catch(e) {} };
  const grFrom = k => { const m = grRe.exec(k || ""); if(!m) return k; setGrb(+m[2]); return m[1]; };
  let SING = {}; try { SING = JSON.parse(localStorage.getItem(SING_KEY) || "{}") || {}; } catch(e) { SING = {}; }
  const singOf = k => +(SING[k] || 0);
  const setSing = (k, i) => { SING[k] = i; try { localStorage.setItem(SING_KEY, JSON.stringify(SING)); } catch(e) {} };
  const singFrom = k => { const m = singRe.exec(k || ""); if(m) setSing(m[1], +m[2]); return m ? m[1] : k; };
  const acOf = s => { const a = (AC[s] || []).slice(0, 6); while(a.length < 6) a.push(null); return a; };
  const setAc = (s, a) => { AC[s] = a; try { localStorage.setItem(AC_KEY, JSON.stringify(AC)); } catch(e) {} };
  const acSeason = k => { if(!/^ea:/.test(k || "") || !M) return ""; const g = simGroupOf(k)[1]; return (g && g.arena_season) || ""; };
  const acFrom = k => { const m = arRe.exec(k || ""); if(!m) return k; const s = acSeason(m[1]);
    if(s) setAc(s, m[2].split(".").slice(0, 6).map(x => x && x !== "-" ? x : null)); return m[1]; };
  const keyFrom = k => grFrom(ndFrom(acFrom(singFrom(k))));
  const fullKey = k => { if(/^hs:/.test(k || "") && singOf(k)) return `${k}:s${singOf(k)}`;
    if(/^nd:/.test(k || "")){ const a = ndOf(k); return a.length ? `${k}:m=${a.join(".")}` : k; }
    if(/^(?:gr|gh):[^:]+:2$/.test(k || "")) return GRB ? `${k}:b=${GRB}` : k;
    const s = acSeason(k), a = s ? acOf(s) : []; return a.some(Boolean) ? `${k}:ac=${a.map(x => x || "-").join(".")}` : k; };
  let KEYS = false, sel = {group: "", key: ""}, query = "", folded = new Set(), PREV = {}, flat = [];
  const log = (...a) => console.info("[stage]", ...a);
  const sct = p => !p || p === "none" ? "" : (/\.sct$/.test(p) ? p : p + ".sct");
  const iconPath = p => { p = sct(p); return !p ? "" : (/\//.test(p) ? p : "img/" + p); };
  function add(parent, tag, cls, html){ const e = document.createElement(tag); if(cls) e.className = cls; if(html != null) e.innerHTML = html; parent.appendChild(e); return e; }

  const STORY = [
    {d: "Normal", sec: "Battle Missions", title: "Normal", art: "background/bg_story_mode_normal.sct"},
    {d: "Hard", sec: "Battle Missions", title: "Hard", art: "background/bg_story_mode_hard.sct"},
    {d: "Abyss", sec: "Battle Missions", title: "Abyss", art: "background/bg_story_mode_hard.sct"},
    {d: "Main Story", sec: "Story", title: "Main", fight: true, art: "background/bg_story.sct"},
    {d: "Character Stories", sec: "Story", title: "Characters", fight: true, art: "background/bg_story.sct"},
    {d: "Event Stories", sec: "Story", title: "Events", fight: true, art: "background/bg_story.sct"}];
  const ICON = {content_growth: "img/icon_growth.sct", content_promotion_combatant: "img/icon_job_combatant.sct",
    content_promotion_supporter: "img/icon_job_supporter.sct", content_ego: "img/icon_ego.sct",
    content_piece: "img/icon_comm/icon_comm_piece.sct", content_boss: "img/icon_boss.sct"};


  // ---------- B26 custom fight (user 2026-11-01: "pick any enemies") ----------
  // Builder in the middle column: enemy level, arena, 1-10 waves of 1-5 enemies picked from every monster row
  // (/api/custom/meta); the key cu:lv=<n>;bg=<battlefield>;w=<ids>|<ids> is a normal stage key (stages.custom_stage), so
  // the right column previews it like any stage and Enter starts it. Last builder state + recent fights in localStorage.
  const CU_STATE = "czn.custom", CU_RECENT = "czn.custom.recent";
  const CU = {meta: null, loading: null, waves: [[]], lv: 60, bg: "", active: 0, q: "", grade: "all", msg: "", adv: false};
  try{ const s = JSON.parse(localStorage.getItem(CU_STATE) || "null"); if(s && Array.isArray(s.waves)) Object.assign(CU, {waves: s.waves.length ? s.waves : [[]], lv: s.lv || 60, bg: s.bg || "", adv: !!s.adv}); }catch(_){}
  // B85 advanced: an enemy entry is "<monster id>" or "<id>~hp=..~atk=..~def=..~ten=..~weak=red.blue|all|none"
  const tokId = t => String(t).split("~")[0];
  function tokMods(t){ const o = {}; for(const p of String(t).split("~").slice(1)){ const i = p.indexOf("="); if(i > 0) o[p.slice(0, i)] = p.slice(i + 1); } return o; }
  function tokMake(id, o){ return [id, ...["hp", "atk", "def", "ten", "weak", "kw"].filter(k => o[k] !== undefined && o[k] !== "").map(k => `${k}=${o[k]}`)].join("~"); }
  const cuRecent = () => { try{ return JSON.parse(localStorage.getItem(CU_RECENT) || "[]").filter(k => /^cu:/.test(k)); }catch(_){ return []; } };
  function cuKey(st = CU){
    const w = st.waves.filter(x => x.length); if(!w.length) return "";
    return `cu:lv=${st.lv}${st.bg ? ";bg=" + st.bg : ""};w=${w.map(x => x.join(",")).join("|")}`;
  }
  function cuParse(key){
    const kv = {}; for(const p of String(key).replace(/^cu:/, "").split(";")){ const i = p.indexOf("="); if(i > 0) kv[p.slice(0, i)] = p.slice(i + 1); }
    const waves = (kv.w || "").split("|").map(w => w.split(",").filter(Boolean)).filter(w => w.length);
    return {waves: waves.length ? waves : [[]], lv: +kv.lv || 60, bg: kv.bg || ""};
  }
  const cuMon = t => { const id = tokId(t); return (CU.meta && CU.meta.byId[id]) || {id, name: id, grade: "", face: ""}; };
  function cuNames(key){
    const p = cuParse(key), names = [];
    for(const w of p.waves) for(const id of w){ const n = cuMon(id).name; if(!names.includes(n)) names.push(n); }
    return names;
  }
  function cuLoadMeta(){
    if(CU.meta) return Promise.resolve(CU.meta);
    if(!CU.loading) CU.loading = fetch("api/custom/meta").then(r => {
      if(!r.ok) throw Error(`Could not load monsters (HTTP ${r.status})`); return r.json();
    }).then(m => {
      m.byId = {}; for(const x of m.monsters) m.byId[x.id] = x; CU.meta = m;
      if(!CU.bg) CU.bg = m.default_bg; CU.lv = Math.max(1, Math.min(m.max_level, CU.lv)); return m;
    }).catch(e => { CU.loading = null; throw e; });
    return CU.loading;
  }
  function cuSave(){ try { localStorage.setItem(CU_STATE, JSON.stringify({waves: CU.waves, lv: CU.lv, bg: CU.bg, adv: CU.adv})); } catch(_) {} }
  function cuChanged(){
    CU.waves = CU.waves.length ? CU.waves : [[]]; CU.active = Math.max(0, Math.min(CU.waves.length - 1, CU.active));
    cuSave(); sel = {group: "custom", key: cuKey()}; renderCuHead(); renderDetail();
    const c = E.groups.querySelector('.sx-grp[data-id="custom"] .sx-gc'); if(c) c.textContent = String(CU.waves.reduce((a, w) => a + w.length, 0));
  }
  function cuAdd(id){
    const w = CU.waves[CU.active]; const mx = (CU.meta && CU.meta.max_enemies) || 5;
    if(w.length >= mx){ CU.msg = `Wave ${CU.active + 1} is full (${mx} enemies): add a wave or remove one`; renderCuHead(); return; }
    CU.msg = ""; w.push(id); log("custom add", id, "wave", CU.active + 1); cuChanged();
  }
  function renderCustom(){
    if(board) board.classList.add("sx-custom");
    E.head.innerHTML = `<div class="sx-htitle">Sandbox · Custom fight<small>pick any enemies</small></div><div class="sx-load">Loading monsters…</div>`;
    E.list.innerHTML = "";
    const head = E.head, current = () => E && E.head === head && sel.group === "custom" && !query;
    cuLoadMeta().then(() => { if(!current()) return; renderCuHead(); renderCuList(); renderDetail(); })
      .catch(e => { if(current()) head.innerHTML = `<div class="sx-err">${esc(String(e))}<br>Select Custom fight to retry.</div>`; });
  }
  function renderCuHead(){
    const m = CU.meta; if(!m) return;
    const H = E.head; H.innerHTML = ""; H.classList.add("cu-head");
    add(H, "div", "sx-htitle", `Sandbox · Custom fight<small>pick any enemies · click a wave, then click enemies below</small>`);
    const ctl = add(H, "div", "cu-ctl");
    const lv = add(ctl, "label", "cu-lv", `<span class="sx-k">Enemy level</span>`);
    const rg = add(lv, "input"); rg.type = "range"; rg.min = 1; rg.max = m.max_level; rg.value = CU.lv;
    const nb = add(lv, "input", "cu-num"); nb.type = "number"; nb.min = 1; nb.max = m.max_level; nb.value = CU.lv;
    const setLv = v => { v = Math.max(1, Math.min(m.max_level, Math.round(+v || 1))); if(v === CU.lv) return; CU.lv = v; rg.value = nb.value = v; cuSave(); sel.key = cuKey(); renderDetail(); };
    rg.oninput = () => { nb.value = rg.value; }; rg.onchange = () => setLv(rg.value); nb.onchange = () => setLv(nb.value);
    const ar = add(ctl, "label", "cu-ar", `<span class="sx-k">Arena</span>`);
    const sl = add(ar, "select");
    sl.innerHTML = m.arenas.map(a => `<option value="${esc(a)}"${a === CU.bg ? " selected" : ""}>${esc(a.replace(/^[bes]_/, "").replace(/_/g, " "))}</option>`).join("");
    sl.onchange = () => { CU.bg = sl.value; cuSave(); sel.key = cuKey(); renderDetail(); };
    const av = add(ctl, "label", "cu-adv", `<input type="checkbox"${CU.adv ? " checked" : ""}><span>Advanced</span>`);
    av.title = "Edit each enemy: HP, ATK, DEF, Tenacity, weakness and keywords";
    av.querySelector("input").onchange = ev => { CU.adv = ev.target.checked; cuSave(); renderCuHead(); };
    const ws = add(H, "div", "cu-waves");
    CU.waves.forEach((w, wi) => {
      const box = add(ws, "div", "cu-wave" + (wi === CU.active ? " on" : ""));
      box.onclick = () => { if(CU.active !== wi){ CU.active = wi; renderCuHead(); } };
      const hd = add(box, "div", "cu-wh", `<b>Wave ${wi + 1}</b><small>${w.length}/${m.max_enemies}</small>`);
      if(CU.waves.length > 1){ const x = add(hd, "button", "cu-x", "Remove wave"); x.title = "Remove this wave";
        x.onclick = ev => { ev.stopPropagation(); CU.waves.splice(wi, 1); if(CU.active >= CU.waves.length) CU.active = CU.waves.length - 1; cuChanged(); }; }
      const row = add(box, "div", "cu-slots");
      w.forEach((id, i) => { const mo = cuMon(id);
        const md = id.includes("~");
        const c = add(row, "button", "cu-mob g-" + (mo.grade || "x") + (md ? " mod" : ""), `<span class="cu-face" style="background-image:url('${img(mo.face)}')"></span><span>${esc(mo.name)}<small>${esc(tokId(id))}${md ? " · edited" : ""}</small></span><i>×</i>`);
        c.title = `${mo.name} (${id}) — click to remove`;
        c.onclick = ev => { ev.stopPropagation(); w.splice(i, 1); cuChanged(); }; });
      for(let i = w.length; i < m.max_enemies; i++) add(row, "span", "cu-empty", wi === CU.active && i === w.length ? "+ pick below" : "");
      if(CU.adv && w.length) cuEditor(box, w, wi);
    });
    const bar = add(H, "div", "cu-bar");
    if(CU.waves.length < m.max_waves){ const b = add(bar, "button", "sx-jc", "+ Add wave");
      b.onclick = () => { CU.waves.push([]); CU.active = CU.waves.length - 1; cuChanged(); }; }
    const cl = add(bar, "button", "sx-jc", "Clear"); cl.onclick = () => { CU.waves = [[]]; CU.active = 0; cuChanged(); };
    const rec = cuRecent();
    if(rec.length){ const r = add(bar, "select", "cu-rec"); r.title = "Recent custom fights";
      r.innerHTML = `<option value="">Recent fights…</option>` + rec.map(k => `<option value="${esc(k)}">${esc(cuParse(k).waves.length + "w · LV " + cuParse(k).lv + " · " + cuNames(k).join(", ").slice(0, 70))}</option>`).join("");
      r.onchange = () => { if(!r.value) return; Object.assign(CU, cuParse(r.value), {active: 0}); cuChanged(); }; }
    if(CU.msg) add(bar, "span", "cu-msg", esc(CU.msg));
  }
  // B85 (U107) advanced editor: one row per enemy; empty fields keep the level's numbers (shown as the placeholder)
  const KW_TYPE_LABELS = {
    COMMON: "Common", UNIQUE: "Unique", SPECIAL: "Special",
    DISASTER_COMMON: "Disaster", DISASTER_UNIQUE: "Disaster Unique", NONE: "Other", "": "Other",
  };
  const kwTypeLabel = t => KW_TYPE_LABELS[t || ""] || String(t).replace(/_/g, " ").toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  const kwCleanDesc = s => stripMarkup(String(s || "").replace(/<br\s*\/?>/gi, " · ")).replace(/\s+/g, " ").trim();
  const kwStatChips = k => {
    if(!k || !Array.isArray(k.pct)) return [];
    const labels = ["HP", "ATK", "DEF"], out = [];
    for(let i = 0; i < 3; i++){
      const v = Math.round(Number(k.pct[i]));
      if(Number.isFinite(v) && v > 0 && v !== 100) out.push(`${labels[i]} ${v}%`);
    }
    return out;
  };
  const kwTip = k => {
    const desc = kwCleanDesc(k.desc);
    const stats = kwStatChips(k).join(" · ");
    return `${k.name} (${kwTypeLabel(k.type)})${stats ? ` · ${stats}` : ""}${desc ? `\n${desc}` : ""}`;
  };
  const kwDescHtml = s => kwCleanDesc(s).split(/(\b\d+(?:\.\d+)?%?)/g)
    .map((part, i) => (i & 1 ? `<b>${esc(part)}</b>` : esc(part))).join("");
  const KW_DLG = {q: "", type: "all"};
  function ensureKwDlg(){
    let d = document.getElementById("kwDlg");
    if(d) return d;
    d = document.createElement("dialog");
    d.id = "kwDlg";
    d.addEventListener("click", ev => { if(ev.target === d) d.close(); });
    d.addEventListener("close", () => {
      const tip = document.getElementById("tip");
      if(tip && d.contains(tip)) document.body.appendChild(tip);
      d.innerHTML = "";
    });
    document.body.appendChild(d);
    return d;
  }
  function openKwPicker(wi, idx){
    const m = CU.meta; if(!m || !CU.waves[wi] || !CU.waves[wi][idx]) return;
    const d = ensureKwDlg();
    KW_DLG.q = ""; KW_DLG.type = "all";
    const items = (m.keywords || []).map(k => {
      const type = k.type || "NONE", typeLbl = kwTypeLabel(type), clean = kwCleanDesc(k.desc);
      return {
        k, type, typeLbl,
        stats: kwStatChips(k),
        descHtml: clean ? kwDescHtml(clean) : "<i>Stat boost only</i>",
        hay: `${k.name} ${clean} ${typeLbl} ${k.id}`.toLowerCase(),
      };
    });
    const typeCounts = new Map();
    for(const it of items) typeCounts.set(it.type, (typeCounts.get(it.type) || 0) + 1);
    const typeOrder = ["COMMON", "UNIQUE", "SPECIAL", "DISASTER_COMMON", "DISASTER_UNIQUE", "NONE"].filter(t => typeCounts.has(t));
    for(const t of typeCounts.keys()) if(!typeOrder.includes(t)) typeOrder.push(t);

    const readCur = () => {
      const tok = CU.waves[wi] && CU.waves[wi][idx];
      const o = tok ? tokMods(tok) : {};
      return {tok, o, kl: o.kw ? o.kw.split(".").filter(Boolean) : []};
    };
    const writeKl = next => {
      const tok = CU.waves[wi] && CU.waves[wi][idx]; if(!tok) return;
      const o = tokMods(tok);
      if(next.length) o.kw = next.join("."); else delete o.kw;
      CU.waves[wi][idx] = tokMake(tokId(tok), o);
      cuChanged();
    };
    const mo = cuMon(CU.waves[wi][idx]);
    const tip = document.getElementById("tip");
    if(tip && d.contains(tip)) document.body.appendChild(tip);
    d.innerHTML = `<div class="kwd-hd">
        <span class="cu-face" style="background-image:url('${img(mo.face)}')"></span>
        <div class="kwd-title"><b>Keywords · ${esc(mo.name)}</b><small class="kwd-cnt"></small></div>
        <button type="button" class="kwd-clr">Clear all</button>
        <button type="button" class="primary kwd-done">Done</button>
      </div>
      <div class="kwd-bar">
        <input type="search" class="kwd-q" placeholder="Search ${items.length} keywords by name or effect…" spellcheck="false">
        <div class="kwd-types"></div>
      </div>
      <div class="kwd-grid"></div>`;
    const qInp = d.querySelector(".kwd-q"), typesEl = d.querySelector(".kwd-types"), grid = d.querySelector(".kwd-grid");
    const cntEl = d.querySelector(".kwd-cnt"), clrBtn = d.querySelector(".kwd-clr");

    const paint = (keepScroll = false) => {
      const {kl} = readCur(), selSet = new Set(kl);
      cntEl.textContent = kl.length ? `${kl.length} selected · click to toggle` : "Click any keyword to add (multi-select)";
      clrBtn.disabled = !kl.length;
      if(KW_DLG.type === "__sel__" && !kl.length) KW_DLG.type = "all";
      const tabs = [["all", `All (${items.length})`]];
      if(kl.length) tabs.push(["__sel__", `Selected (${kl.length})`]);
      for(const t of typeOrder) tabs.push([t, `${kwTypeLabel(t)} (${typeCounts.get(t)})`]);
      typesEl.innerHTML = tabs.map(([v, lbl]) => `<button type="button" class="sx-chip${KW_DLG.type === v ? " on" : ""}" data-kt="${esc(v)}">${esc(lbl)}</button>`).join("");
      for(const b of typesEl.querySelectorAll("[data-kt]")) b.onclick = () => { KW_DLG.type = b.dataset.kt; paint(false); };

      const words = KW_DLG.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = items.filter(it => {
        if(KW_DLG.type === "__sel__" && !selSet.has(it.k.id)) return false;
        else if(KW_DLG.type !== "all" && KW_DLG.type !== "__sel__" && it.type !== KW_DLG.type) return false;
        return !words.length || words.every(w => it.hay.includes(w));
      }).sort((a, b) => (selSet.has(b.k.id) ? 1 : 0) - (selSet.has(a.k.id) ? 1 : 0));

      const scrollTop = keepScroll ? grid.scrollTop : 0;
      if(!hits.length){
        grid.innerHTML = `<div class="sx-empty">No keywords match “${esc(KW_DLG.q)}”.</div>`;
        return;
      }
      grid.innerHTML = hits.map(it => {
        const on = selSet.has(it.k.id);
        return `<button type="button" class="kwd-card${on ? " on" : ""}" data-kid="${esc(it.k.id)}">
          <div class="kwd-chd">
            <span class="kwd-cn">${on ? "✓ " : "✦ "}${esc(it.k.name)}</span>
            <span class="kwd-tag">${esc(it.typeLbl)}</span>
            ${it.stats.map(s => `<span class="kwd-st">${esc(s)}</span>`).join("")}
          </div>
          <div class="kwd-cdesc">${it.descHtml}</div>
        </button>`;
      }).join("");
      grid.scrollTop = scrollTop;
      for(const card of grid.querySelectorAll(".kwd-card")){
        card.onclick = () => {
          const kid = card.dataset.kid, curKl = readCur().kl;
          const next = curKl.includes(kid) ? curKl.filter(x => x !== kid) : [...curKl, kid];
          writeKl(next);
          paint(true);
        };
      }
    };
    qInp.oninput = () => { KW_DLG.q = qInp.value; paint(false); };
    qInp.onkeydown = ev => {
      if(ev.key === "Escape" && qInp.value){ ev.preventDefault(); ev.stopPropagation(); qInp.value = ""; KW_DLG.q = ""; paint(false); }
      else if(ev.key === "Enter"){
        const cards = grid.querySelectorAll(".kwd-card");
        if(cards.length === 1){ ev.preventDefault(); cards[0].click(); }
      }
    };
    clrBtn.onclick = () => { writeKl([]); paint(false); };
    d.querySelector(".kwd-done").onclick = () => d.close();
    if(!d.open) d.showModal();
    paint(false);
    qInp.focus({preventScroll: true});
  }
  function cuEditor(box, w, wi){
    const m = CU.meta, base = cuKey({waves: CU.waves.map(x => x.map(tokId)), lv: CU.lv, bg: CU.bg});
    const tb = add(box, "div", "cu-edit");
    tb.onclick = ev => ev.stopPropagation();
    const fields = [
      ["hp", "HP", "Override max HP"],
      ["atk", "ATK", "Override ATK"],
      ["def", "DEF", "Override DEF (scales incoming damage reduction using the game's DEF curve)"],
      ["ten", "Tenacity", "Tenacity (break gauge)"],
    ];
    const kwm = {}; for(const k of m.keywords || []) kwm[k.id] = k;
    w.forEach((tok, i) => {
      const mo = cuMon(tok), o = tokMods(tok), card = add(tb, "div", "cu-ecard");
      const top = add(card, "div", "cu-etop");
      const en = add(top, "span", "cu-en", `<span class="cu-face" style="background-image:url('${img(mo.face)}')"></span><span class="cu-ename">${esc(mo.name)}</span>`);
      en.title = `${mo.name} (${tokId(tok)})`;
      const set = (k, v) => { if(v === undefined || v === "") delete o[k]; else o[k] = v; w[i] = tokMake(tokId(tok), o); cuChanged(); };
      const stats = add(top, "div", "cu-estats");
      const inputs = {};
      for(const [k, lbl, tip] of fields){
        const fl = add(stats, "label", "cu-fld"); fl.title = tip;
        add(fl, "span", "sx-k", lbl);
        const inp = add(fl, "input", "cu-num"); inp.type = "number"; inp.min = k === "hp" ? 1 : 0; inp.step = "any";
        inp.value = o[k] ?? ""; inp.dataset.k = k; inputs[k] = inp;
        inp.onchange = () => { const v = inp.value.trim(); if(v !== "" && !(+v >= (k === "hp" ? 1 : 0))){ inp.value = o[k] ?? ""; return; } set(k, v === "" ? undefined : String(+v)); };
      }
      const wrow = add(card, "div", "cu-emeta");
      add(wrow, "span", "sx-k cu-mlbl", "Weakness");
      const wk = add(wrow, "span", "cu-weak"), cur = o.weak;
      const chip = (label, on, title, fn, icon) => { const b = add(wk, "button", "cu-wc" + (on ? " on" : ""), icon ? `<span class="sx-ego" style="background-image:url('${img(icon)}')"></span>` : label);
        b.title = title; b.onclick = ev => { ev.stopPropagation(); fn(); }; };
      chip("Default", cur === undefined, "The monster's own weakness", () => set("weak", undefined));
      chip("None", cur === "none", "Weak to nothing", () => set("weak", "none"));
      chip("All", cur === "all", "Weak to every ego", () => set("weak", "all"));
      const list = cur && cur !== "all" && cur !== "none" ? cur.split(".") : [];
      for(const e of m.egos || []){
        const on = list.includes(e.id.toLowerCase());
        chip(e.name, on, `Weak to ${e.name}` + (on ? " (click to remove)" : ""), () => {
          const nx = on ? list.filter(x => x !== e.id.toLowerCase()) : [...list, e.id.toLowerCase()];
          set("weak", nx.length ? nx.join(".") : "none"); }, `img/icon_monster_${e.res}.sct`);
      }
      // Searchable keyword picker + visible inline effect summary for selected keywords
      const krow = add(card, "div", "cu-emeta"), kl = o.kw ? o.kw.split(".").filter(Boolean) : [];
      add(krow, "span", "sx-k cu-mlbl", "Keywords").title = "Enemy keywords: stat boost + passive/trigger effect";
      const kwr = add(krow, "span", "cu-kw");
      for(const id of kl){ const k = kwm[id] || {id, name: id, type: "", desc: ""};
        const b = add(kwr, "button", "cu-wc on", `✦ ${esc(k.name)} <i>×</i>`); b.title = kwTip(k) + "\nClick to remove";
        b.onclick = ev => { ev.stopPropagation(); const nx = kl.filter(x => x !== id); set("kw", nx.length ? nx.join(".") : undefined); }; }
      const kbtn = add(kwr, "button", "cu-kwbtn", kl.length ? `+ Edit (${kl.length})` : "+ Keywords");
      kbtn.title = "Search and toggle enemy keywords with full effect descriptions";
      kbtn.onclick = ev => { ev.stopPropagation(); openKwPicker(wi, i); };
      if(kl.length){
        const det = add(card, "div", "cu-kwlist");
        for(const id of kl){
          const k = kwm[id] || {id, name: id, type: "", desc: ""};
          const st = kwStatChips(k).join(" · "), desc = kwCleanDesc(k.desc);
          add(det, "div", "cu-kwrow", `<span class="cu-kwn">✦ ${esc(k.name)}</span>${st ? `<span class="cu-kwst">${esc(st)}</span>` : ""}<span class="cu-kwd">${desc ? kwDescHtml(k.desc) : "Stat boost only"}</span>`);
        }
      }
      // the level's numbers as placeholders (preview of the same fight without edits)
      preview(base).then(p => { const pw = CU.waves.slice(0, wi).filter(x => x.length).length, u = p && p.waves && p.waves[pw] && p.waves[pw][i]; if(!u) return;
        inputs.hp.placeholder = u.hp; inputs.atk.placeholder = Math.round(u.atk); inputs.def.placeholder = Math.round(u.def ?? 0); inputs.ten.placeholder = u.ten ?? "";
        if(cur === undefined){ const d = wk.querySelector(".cu-wc"); if(d) d.title = "The monster's own weakness: " + ((u.weak_all || []).map(x => x.ego).join(", ") || "none"); } });
    });
  }
  let cuFaceObserver = null;
  function stopCuFaces(){ if(cuFaceObserver){ cuFaceObserver.disconnect(); cuFaceObserver = null; } }
  function watchCuFaces(box){
    stopCuFaces();
    const faces = [...box.querySelectorAll('.cu-face[data-src], .sx-simrow .sx-art[data-src], .sx-grcard .sx-art[data-src]')];
    const load = el => { const url = el.dataset.src; if(url){ el.style.backgroundImage = `url(${JSON.stringify(url)})`; delete el.dataset.src; } };
    if(typeof IntersectionObserver === "undefined"){ faces.forEach(load); return; }
    const observer = new IntersectionObserver(entries => {
      if(cuFaceObserver !== observer) return;
      for(const entry of entries) if(entry.isIntersecting){ load(entry.target); observer.unobserve(entry.target); }
    }, {root:E.list, rootMargin:"250px"});
    cuFaceObserver = observer; faces.forEach(el => observer.observe(el));
  }
  function renderCuList(){
    const m = CU.meta; if(!m) return;
    E.list.innerHTML = "";
    const top = add(E.list, "div", "cu-find");
    const q = add(top, "input", "cu-q"); q.type = "search"; q.placeholder = "Find an enemy (name, id, faction group)…"; q.value = CU.q; q.spellcheck = false;
    const chips = add(top, "div", "cu-grades");
    const grades = [["all", "All"], ["normal", "Normal"], ["elite", "Elite"], ["boss", "Boss"], ["other", "Other"]];
    for(const [g, t] of grades){ const b = add(chips, "button", "sx-chip" + (CU.grade === g ? " on" : ""), t);
      b.onclick = () => { CU.grade = g; renderCuList(); }; }
    const box = add(E.list, "div", "cu-list");
    const draw = () => {
      const words = CU.q.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = m.monsters.filter(x => (CU.grade === "all" || (CU.grade === "other" ? !["normal", "elite", "boss"].includes(x.grade) : x.grade === CU.grade))
        && words.every(w => (x.name + " " + x.id + " " + x.group + " " + x.grade).toLowerCase().includes(w)));
      stopCuFaces(); box.innerHTML = ""; const LIM = 300;
      for(const x of hits.slice(0, LIM)){
        const r = add(box, "div", "sx-row cu-pick");
        r.innerHTML = `<span class="cu-face" data-src="${esc(img(x.face))}"></span>` +
          `<span class="sx-name">${esc(x.name)}<small>${esc(x.id)} · ${esc(x.group)} · HP ${x.hp_pct}% · ATK ${x.atk_pct}% · DEF ${x.def_pct ?? "?"}%</small></span>` +
          `<span class="sx-tags">${x.grade && x.grade !== "normal" ? `<em class="${x.grade === "boss" ? "t-boss" : "t-sub"}">${esc(x.grade)}</em>` : ""}` +
          `${x.ego_res ? `<span class="sx-ego" title="weak to ${esc(x.ego_res)}" style="background-image:url('${img(`img/icon_monster_${x.ego_res}.sct`)}')"></span>` : ""}</span>`;
        r.title = `Add ${x.name} (${x.id}) to wave ${CU.active + 1}`;
        r.onclick = () => cuAdd(x.id);
      }
      add(box, "div", "sx-load", hits.length > LIM ? `${LIM} of ${hits.length} shown — type to narrow down` : `${hits.length} enem${hits.length === 1 ? "y" : "ies"}`);
      watchCuFaces(box);
    };
    q.oninput = () => { CU.q = q.value.trim(); draw(); };
    q.onkeydown = ev => {
      if(ev.key === "Enter"){ const picks = box.querySelectorAll(".cu-pick"); if(picks.length === 1){ ev.preventDefault(); picks[0].click(); } }
      else if(ev.key === "Escape" && q.value){ ev.preventDefault(); ev.stopPropagation(); q.value = ""; CU.q = ""; draw(); }
    };
    draw();
  }

  // ---------- model ----------
  function groups(){
    const out = [];
    for(const g of STORY){ const nodes = M.nodes.filter(n => n.difficulty === g.d); if(!nodes.length) continue;
      out.push({id: "story:" + g.d, story: g.d, sec: g.sec, title: g.title, full: `${g.sec} · ${g.title}`, fight: !!g.fight,
        art: g.art, icon: "", count: nodes.length}); }
    for(const c of M.sims || []){ const sec = c.sec || "Simulation";
      const pairCount = c.id === "ch_gr" ? new Set(c.groups.map(g => g.gr_pair || g.id)).size : 0;
      out.push({id: c.id, sim: c, sec, title: c.title, full: `${sec} · ${c.title}`,
        sub: c.sub_title, icon: ICON[c.id] || "", art: sct(c.thumb), count: pairCount || c.groups.length, pairUnit: pairCount > 0}); }
    out.push({id: "custom", custom: true, sec: "Sandbox", title: "Custom fight", full: "Sandbox · Custom fight", sub: "Pick any enemies",
      icon: "", art: "background/bg_story_mode_hard.sct", count: CU.waves.reduce((a, w) => a + w.length, 0)});
    return out;
  }
  const groupOf = id => groups().find(g => g.id === id);
  function chapters(diff){
    const out = [];
    for(const n of M.nodes){ if(n.difficulty !== diff) continue;
      // chapter id, not part/order: every trauma chapter is part 99 / order 99 (B47)
      const k = n.chapter || (n.part * 100 + n.chapter_order); let ch = out.find(c => c.k === k);
      if(!ch){ ch = {k, name: n.chapter_name, ui: n.ui_chapter, nodes: []}; out.push(ch); }
      ch.nodes.push(n); }
    return out;
  }
  const chapTitle = (G, ch, i) => G.fight ? ch.name : `Chapter ${ch.ui || i + 1}${ch.name && !/^Chapter /.test(ch.name) ? " · " + ch.name : ""}`;
  let SIMIDX = null, SIMSRC = null;     // level key -> [content, group] (558 challenge keys: no linear scans per row)
  const simGroupOf = key => {
    if(SIMSRC !== M.sims){ SIMSRC = M.sims; SIMIDX = new Map();
      for(const c of M.sims || []) for(const g of c.groups) for(const l of g.levels) SIMIDX.set(l.id, [c, g]); }
    return SIMIDX.get(key) || [null, null]; };
  const lvText = l => l.label || String(l.difficulty);
  const lvName = c => (c && c.lv_name) || "Difficulty";
  function locate(key){
    if(!key || !M) return null;
    key = keyFrom(key);
    if(/^cu:/.test(key)){ Object.assign(CU, cuParse(key), {active: 0}); return {group: "custom", key}; }
    { const [c] = simGroupOf(key); if(c) return {group: c.id, key}; }
    const n = M.nodes.find(x => x.id === key); return n ? {group: "story:" + n.difficulty, key} : null;
  }
  const isPromo = n => n.kind === "story" && n.name && n.name !== "Battle Missions";
  function label(key, meta){
    const sm = singRe.exec(key || "");
    if(sm) return label0(sm[1], meta) + (+sm[2] ? ` · Singularity ${sm[2]}` : "");
    const am = arRe.exec(key || "");
    if(am) return label0(am[1], meta) + ` · ${am[2].split(".").filter(x => x && x !== "-").length} arena cards`;
    const nm = ndRe.exec(key || "");
    if(nm){ const n = nm[2].split(".").filter(Boolean).length; return label0(nm[1], meta) + ` · ${n} modifier${n === 1 ? "" : "s"}`; }
    const gm = grRe.exec(key || "");
    if(gm) return label0(gm[1], meta) + ` · +${gm[2]} turn${gm[2] === "1" ? "" : "s"}`;
    return label0(key, meta);
  }
  function label0(key, meta){
    if(meta) M = meta;
    if(!key || !M) return key || "—";
    if(/^cu:/.test(key)){ const p = cuParse(key), n = CU.meta ? cuNames(key) : [];
      return `Custom · LV ${p.lv} · ${n.length ? n.slice(0, 3).join(", ") + (n.length > 3 ? "…" : "") : p.waves.length + " wave" + (p.waves.length > 1 ? "s" : "")}`; }
    { const [c, g] = simGroupOf(key), l = g && g.levels.find(x => x.id === key);
      if(l) return c.sec ? `${c.title} · ${g.section && c.id !== "ch_trials" ? g.section + " · " : ""}${g.title}${g.levels.length > 1 ? " · " + lvText(l) : ""}`
                         : `${c.title} · ${g.title} · Lv ${l.difficulty}`; }
    const n = M.nodes.find(x => x.id === key); if(!n) return key;
    const code = (n.code || "").toUpperCase();
    if(n.kind === "story_fight") return `Story · ${n.chapter_name} · ${code}${n.name ? " " + n.name : ""}`;
    return `${n.difficulty === "Normal" ? "" : n.difficulty + " · "}Ch ${n.ui_chapter} · ${code}${isPromo(n) ? " " + n.name : ""}`;
  }

  // ---------- build ----------
  function build(){
    board.innerHTML = ""; board.className = "sx";
    E = {};
    const nav = add(board, "nav", "sx-nav");
    const sw = add(nav, "div", "sx-search");
    E.search = add(sw, "input"); E.search.type = "search"; E.search.placeholder = "Search  ( / )";
    E.search.title = "Stage code (B4-2), enemy, chapter or content name; several words narrow it down";
    E.search.spellcheck = false;
    E.search.oninput = () => {
      query = E.search.value.trim();
      if(board) board.classList.toggle("sx-msearch", Boolean(query));
      renderList();
    };
    E.search.onkeydown = ev => {
      if(ev.key === "Escape" && E.search.value){ ev.preventDefault(); ev.stopPropagation(); E.search.value = ""; query = ""; if(board) board.classList.remove("sx-msearch"); renderList(); }
      else if(ev.key === "ArrowDown"){ ev.preventDefault(); move(1); E.search.blur(); }
      else if(ev.key === "Enter"){
        ev.preventDefault();
        if(query){ if(flat.length === 1){ pick(flat[0]); enter(); } }
        else if(flat.length && !flat.some(f => f.key === sel.key)) pick(flat[0]);
        else enter();
      }
    };
    E.groups = add(nav, "div", "sx-groups");
    E.mid = add(board, "section", "sx-mid");
    E.midNav = add(E.mid, "div", "sx-mnav");
    const mbModes = add(E.midNav, "button", "sx-mback-btn", "‹ Modes");
    mbModes.type = "button";
    mbModes.onclick = () => {
      if(query){ query = ""; E.search.value = ""; if(board) board.classList.remove("sx-msearch"); renderList(false); }
      setMobStep("nav");
    };
    E.midNavTitle = add(E.midNav, "span", "sx-mback-t", "");
    E.head = add(E.mid, "div", "sx-midhead");
    E.list = add(E.mid, "div", "sx-list");
    E.det = add(board, "aside", "sx-det");
    E.mobFoot = add(board, "div", "sx-mfoot");
    E.mobLbl = add(E.mobFoot, "div", "sx-mflbl", "Select a stage");
    E.mobDetBtn = add(E.mobFoot, "button", "sx-mfdet", "Details");
    E.mobDetBtn.type = "button";
    E.mobDetBtn.onclick = () => { if(sel.key) setMobStep("det"); };
    E.mobGoBtn = add(E.mobFoot, "button", "sx-mfgo primary", "Enter battle");
    E.mobGoBtn.type = "button";
    E.mobGoBtn.onclick = enter;
    // on the document (capture): a click re-renders the list, so the focused button can vanish and the keys then come
    // from <body>, outside the dialog
    if(!KEYS){ KEYS = true; document.addEventListener("keydown", onKey, true); }
  }
  function setMobStep(step){
    if(!board) return;
    board.dataset.mstep = step;
    if(step !== "nav") board.classList.remove("sx-msearch");
  }
  function syncMobFoot(){
    if(!E || !E.mobFoot) return;
    const has = Boolean(sel.key);
    E.mobLbl.textContent = has ? label(sel.key) : (sel.group === "custom" ? "Add enemies to start custom fight" : "Select a stage");
    E.mobDetBtn.disabled = !has;
    E.mobDetBtn.textContent = sel.group === "custom" ? "Preview" : "Details";
    E.mobGoBtn.disabled = !has;
    if(E.midNavTitle){
      const G = groupOf(sel.group);
      E.midNavTitle.textContent = query ? `Search “${query}”` : (G ? G.full : "");
    }
  }
  function onKey(ev){
    const dlg = board && board.closest("dialog");
    if(!E || !board.isConnected || (dlg && !dlg.open)) return;
    if(document.getElementById("kwDlg")?.open) return;
    if(ev.ctrlKey && ev.key.toLowerCase() === "z") return;
    const inSearch = document.activeElement === E.search;
    const ae = document.activeElement;
    if(ae && ae !== E.search && board.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) return;   // B26 builder fields
    if(ev.key === "/" && !inSearch){ ev.preventDefault(); E.search.focus(); E.search.select(); return; }
    if((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f"){ ev.preventDefault(); E.search.focus(); E.search.select(); return; }
    if(inSearch) return;
    if(ev.key === "ArrowDown" || ev.key === "ArrowUp"){ ev.preventDefault(); ev.stopPropagation(); move(ev.key === "ArrowDown" ? 1 : -1); }
    else if(ev.key === "ArrowLeft" || ev.key === "ArrowRight"){ ev.preventDefault(); ev.stopPropagation(); stepDiff(ev.key === "ArrowRight" ? 1 : -1); }
    else if(ev.key === "Enter" && !(ev.target && ev.target.tagName === "BUTTON")){ ev.preventDefault(); ev.stopPropagation(); enter(); }
  }

  async function open(b, meta, current, pick){
    M = meta; onPick = pick; board = b; cur = keyFrom(current || "");
    const dlg = b && b.closest && b.closest("dialog");
    if(dlg && !dlg._sxCleanBound){
      dlg._sxCleanBound = true;
      dlg.addEventListener("close", () => {
        if(typeof hideTip === "function") hideTip();
        const tip = document.getElementById("tip");
        if(tip && dlg.contains(tip)) document.body.appendChild(tip);
        stopCuFaces();
        if(board) board.innerHTML = "";
        E = null;
        flat = [];
      });
    }
    build();
    const at = locate(cur) || {group: "story:Normal", key: ""};
    if(/^gh:/.test(at.key) && grModeFilter === "challenge") grModeFilter = "all";
    if(/^gr:/.test(at.key) && grModeFilter === "hunt") grModeFilter = "all";
    sel = {group: at.group, key: at.key}; query = "";
    render(true);
    setMobStep("nav");
    if(board) board.classList.remove("sx-msearch");
    if(!sel.key) E.search.focus();
  }

  // ---------- render ----------
  function render(scroll){ renderNav(); renderList(scroll); renderDetail(); }
  function renderNav(){
    E.groups.innerHTML = ""; let sec = "", grid = null;
    for(const G of groups()){
      if(G.sec !== sec){
        sec = G.sec;
        add(E.groups, "div", "sx-sec", esc(sec));
        grid = add(E.groups, "div", "sx-secgrid");
        grid.dataset.sec = sec.toLowerCase().replace(/\s+/g, "-");
      }
      const b = add(grid, "button", "sx-grp" + (G.id === sel.group && !query ? " on" : "") + (G.custom ? " is-custom" : ""));
      b.dataset.id = G.id; b.title = G.full + (G.sub ? " — " + G.sub : "");
      b.innerHTML = `<span class="sx-gi"${G.icon ? ` style="background-image:url('${img(G.icon)}')"` : ""}>${G.icon ? "" : G.sec === "Story" ? "S" : "◆"}</span>` +
        `<span class="sx-gt"><b>${esc(G.title)}</b>${G.sub ? `<small>${esc(G.sub)}</small>` : ""}</span><span class="sx-gc">${G.count}</span>`;
      b.onclick = () => { if(query){ query = ""; E.search.value = ""; if(board) board.classList.remove("sx-msearch"); }
        if(sel.group !== G.id){ sel = {group: G.id, key: firstKey(G)}; log("group", G.id); }
        setMobStep("mid");
        render(true);
      };
    }
  }
  function firstKey(G){
    if(G.custom) return cuKey();
    if(G.sim){ const g = G.sim.groups[0]; return g ? g.levels[G.sim.sec ? 0 : g.levels.length - 1].id : ""; }
    const n = M.nodes.find(x => x.difficulty === G.story); return n ? n.id : "";
  }
  function row(parent, n, G, opts = {}){
    const r = add(parent, "div", "sx-row" + (n.id === sel.key ? " on" : "") + (n.side ? " side" : ""));
    r.dataset.key = n.id; r.tabIndex = -1;
    const code = (n.code || "").toUpperCase(), promo = isPromo(n);
    const title = n.kind === "story_fight" ? (n.name || n.sub || "") : (n.sub || n.name || "");
    const tags = [];
    if(promo) tags.push(`<em class="t-promo">${esc(n.name.replace(/ Missions?$/, ""))}</em>`);
    if(n.boss) tags.push(`<em class="t-boss">Boss</em>`);
    if(n.kind === "story_fight" && n.sub) tags.push(`<em>${esc(n.sub)}</em>`);
    if(n.id === cur) tags.push(`<em class="t-cur">current</em>`);
    const where = opts.where ? `<small>${esc(opts.where)}</small>` : "";
    r.innerHTML = `<span class="sx-code">${n.side ? "<i>└</i>" : ""}${esc(code)}</span>` +
      `<span class="sx-name">${esc(title)}${where}</span><span class="sx-tags">${tags.join("")}</span>` +
      `<span class="sx-lv">${n.lv ? "LV " + n.lv : ""}</span>`;
    r.title = `${label(n.id)} — ${n.id}`;
    r.onclick = () => pick({key: n.id, group: G.id});
    r.ondblclick = () => { pick({key: n.id, group: G.id}); enter(); };
    flat.push({key: n.id, group: G.id});
    return r;
  }
  function simRow(parent, c, g, G, opts = {}){
    const boss = g.stage_type === "STAGE_TYPE_BOSS", m0 = g.monsters[g.lead_idx ?? 0] || g.monsters[0] || {};
    const bossArt = g.boss_art || (boss && m0.model ? `face/mob/portrait_boss_crop_${m0.portrait || m0.model}.sct` : "");
    const on = g.levels.some(l => l.id === sel.key);
    const r = add(parent, "div", "sx-row sx-simrow" + (on ? " on" : ""));
    const key = on ? sel.key : g.levels[c.sec ? 0 : g.levels.length - 1].id;
    r.dataset.key = key; r.dataset.group = g.id; r.tabIndex = -1;
    const face = !bossArt && !iconPath(g.icon) && !G.icon && m0.face;
    const art = bossArt || iconPath(g.icon) || G.icon || (face || "");
    const enemies = g.monsters.map(m => m.name).filter((x, i, a) => a.indexOf(x) === i).join(", ");
    r.innerHTML = `<span class="sx-art${bossArt ? " boss" : face ? " face" : ""}" data-src="${esc(img(art))}"></span>` +
      `<span class="sx-name">${esc(g.title)}${boss || (c.id === "ch_nd" && bossArt) ? ' <em class="t-boss">Boss</em>' : ""}${g.sub ? ` <em class="t-sub">${esc(g.sub)}</em>` : ""}${g.rule && !opts.secRule ? ' <em class="t-rule" title="' + esc(g.rule) + '">rule</em>' : ""}` +
      `<small>${esc(opts.where ? opts.where + " · " : "")}${esc(enemies)}</small></span>` +
      `<span class="sx-chips"></span>` + (g.levels.length === 1 ? `<span class="sx-lv">${g.levels[0].lv ? "LV " + g.levels[0].lv : ""}</span>` : "");
    const chips = r.querySelector(".sx-chips");
    for(const l of g.levels.length > 1 ? g.levels : []){
      const b = add(chips, "button", "sx-chip" + (l.id === sel.key ? " on" : "") + (l.id === cur ? " cur" : ""), esc(lvText(l)));
      b.title = `${c.sec ? lvText(l) : "Difficulty " + l.difficulty}${l.lv ? " · Recommended LV " + l.lv : ""}`;
      b.onclick = ev => { ev.stopPropagation(); pick({key: l.id, group: G.id}); };
      b.ondblclick = ev => { ev.stopPropagation(); pick({key: l.id, group: G.id}); enter(); };
    }
    r.title = `${c.title} · ${g.title}` + (g.levels.length > 1 ? `: ${g.levels.length} × ${lvName(c).toLowerCase()}` : "") + (g.rule ? `\nRule: ${g.rule}` : "");
    r.onclick = () => pick({key, group: G.id});
    r.ondblclick = () => { pick({key, group: G.id}); enter(); };
    flat.push({key, group: G.id});
    return r;
  }
  function renderList(scroll){
    stopCuFaces();
    E.list.innerHTML = ""; E.head.innerHTML = ""; flat = [];
    for(const b of E.groups.querySelectorAll(".sx-grp")) b.classList.toggle("on", !query && b.dataset.id === sel.group);
    E.head.classList.remove("cu-head");
    if(board) board.classList.remove("sx-custom");
    if(query){ renderSearch(); watchCuFaces(E.list); return; }
    const G = groupOf(sel.group) || groups()[0];
    if(G.custom) return renderCustom();
    add(E.head, "div", "sx-htitle", `${esc(G.full)}<small>${G.count} ${G.pairUnit ? "bosses" : G.sim ? "stages" : G.fight ? "fights" : "stages"}</small>`);
    if(G.story){
      const chs = chapters(G.story);
      const jump = add(E.head, "div", "sx-jump");
      chs.forEach((ch, i) => {
        const b = add(jump, "button", "sx-jc", esc(G.fight ? shortName(ch.name) : String(ch.ui || i + 1)));
        b.title = `${chapTitle(G, ch, i)} (${ch.nodes.length})`;
        b.onclick = () => { folded.delete(G.id + "|" + ch.k); renderList(); const h = E.list.querySelector(`[data-ch="${CSS.escape(String(ch.k))}"]`); if(h) h.scrollIntoView({block: "start"}); };
        if(ch.nodes.some(n => n.id === sel.key)) b.classList.add("on");
      });
      chs.forEach((ch, i) => {
        const fk = G.id + "|" + ch.k, isF = folded.has(fk);
        const sec = add(E.list, "div", "sx-chap" + (isF ? " folded" : ""));
        const lvs = ch.nodes.map(n => n.lv).filter(Boolean);
        const h = add(sec, "button", "sx-chh", `<b>${isF ? "▸" : "▾"}</b><span>${esc(chapTitle(G, ch, i))}</span>` +
          `<small>${ch.nodes.length} ${G.fight ? "fights" : "stages"}${lvs.length ? ` · LV ${Math.min(...lvs)}–${Math.max(...lvs)}` : ""}</small>`);
        h.dataset.ch = String(ch.k);
        h.onclick = () => { if(folded.has(fk)) folded.delete(fk); else folded.add(fk); const st = E.list.scrollTop; renderList(); E.list.scrollTop = st; };
        if(!isF) for(const n of ch.nodes) row(sec, n, G);
      });
    } else if(G.id === "ch_gr" && G.sim.groups.some(g => g.gr_pair)){
      renderGreatRiftList(G);
    } else if(G.sim.groups.some(g => g.section)){
      // B57 challenges: sections (tower, hyperspace season, arena season, trials) like story chapters
      const secs = []; for(const g of G.sim.groups){ let s = secs[secs.length - 1]; if(!s || s.name !== g.section){ s = {name: g.section || "", gs: []}; secs.push(s); } s.gs.push(g); }
      if(secs.length > 1){ const jump = add(E.head, "div", "sx-jump");
        secs.forEach((s, i) => { const b = add(jump, "button", "sx-jc", esc(secShort(s.name)));
          b.title = `${s.name} (${s.gs.length})`;
          if(s.gs.some(g => g.levels.some(l => l.id === sel.key))) b.classList.add("on");
          b.onclick = () => { folded.delete(G.id + "|" + s.name); renderList(); const h = E.list.querySelector(`[data-ch="${CSS.escape("s" + i)}"]`); if(h) h.scrollIntoView({block: "start"}); }; }); }
      secs.forEach((s, i) => {
        const fk = G.id + "|" + s.name, isF = folded.has(fk);
        const box = add(E.list, "div", "sx-chap" + (isF ? " folded" : ""));
        const lvs = s.gs.flatMap(g => g.levels.map(l => l.lv)).filter(Boolean), rule = s.gs.every(g => g.rule && g.rule === s.gs[0].rule) ? s.gs[0].rule : "";
        const h = add(box, "button", "sx-chh", `<b>${isF ? "▸" : "▾"}</b><span>${esc(s.name)}</span>` +
          `<small>${s.gs.length} ${s.gs.length === 1 ? "entry" : "entries"}${lvs.length ? ` · LV ${Math.min(...lvs)}–${Math.max(...lvs)}` : ""}</small>`);
        h.dataset.ch = "s" + i; if(rule) h.title = "Rule: " + rule;
        h.onclick = () => { if(folded.has(fk)) folded.delete(fk); else folded.add(fk); const st = E.list.scrollTop; renderList(); E.list.scrollTop = st; };
        if(rule && !isF) add(box, "div", "sx-rule", `<b>Rule</b> ${esc(rule)}`);
        if(!isF) for(const g of s.gs) simRow(box, G.sim, g, G, {secRule: !!rule});
      });
    } else {
      for(const g of G.sim.groups) simRow(E.list, G.sim, g, G);
    }
    watchCuFaces(E.list);
    if(scroll) requestAnimationFrame(() => { const on = E.list.querySelector(".sx-row.on"); if(on) on.scrollIntoView({block: "center"}); });
  }
  // jump-chip label of a Game Modes section: "Twilight Season 18 (…)" -> "Season 18", "Twilight (Hilde, Fei)" -> "Hilde, Fei",
  // "Twilight 001 (dates)" -> "Twilight 1", "Season 2 · side battles" -> "S2 side"
  function renderGreatRiftList(G){
    const all = G.sim.groups;
    const isHunt = g => g.gr_mode === "hunt" || /^gh_/.test(g.id);
    const chGs = all.filter(g => !isHunt(g));
    const huGs = all.filter(isHunt);
    const chPairs = new Set(chGs.map(g => g.gr_pair || g.id)).size;
    const huPairs = new Set(huGs.map(g => g.gr_pair || g.id)).size;

    // Mode segmented bar (All | Challenge / Ranked | Hunt (Easier))
    const bar = add(E.head, "div", "sx-grbar");
    const segs = [
      ["all", "All", chPairs + huPairs],
      ["challenge", "Challenge", chPairs],
      ...(huPairs ? [["hunt", "Hunt (Easier)", huPairs]] : []),
    ];
    for(const [id, lbl, cnt] of segs){
      const b = add(bar, "button", "sx-grseg" + (grModeFilter === id ? " on" : "") + (id === "hunt" ? " hunt" : ""),
        `${esc(lbl)}<small>${cnt}</small>`);
      b.onclick = () => { grModeFilter = id; renderList(false); };
    }

    const toSecs = list => {
      const out = [];
      for(const g of list){
        let s = out[out.length - 1];
        if(!s || s.name !== g.section){ s = {name: g.section || "", mode: isHunt(g) ? "hunt" : "challenge", gs: []}; out.push(s); }
        s.gs.push(g);
      }
      return out;
    };
    const showCh = grModeFilter !== "hunt";
    const showHu = grModeFilter !== "challenge" && huGs.length > 0;
    const chSecs = showCh ? toSecs(chGs) : [];
    const huSecs = showHu ? toSecs(huGs) : [];
    const allSecs = [...chSecs, ...huSecs];

    // Distinct jump chips (never duplicate "Season 5" between Challenge and Hunt)
    if(allSecs.length > 1){
      const jump = add(E.head, "div", "sx-jump sx-grjump");
      chSecs.forEach((s, i) => {
        const b = add(jump, "button", "sx-jc", esc(secShort(s.name)));
        b.title = `Challenge · ${s.name}`;
        if(s.gs.some(g => g.levels.some(l => l.id === sel.key))) b.classList.add("on");
        b.onclick = () => { folded.delete(G.id + "|" + s.name); renderList(); const h = E.list.querySelector(`[data-ch="${CSS.escape("grc" + i)}"]`); if(h) h.scrollIntoView({block: "start"}); };
      });
      if(chSecs.length && huSecs.length) add(jump, "span", "sx-jsep");
      huSecs.forEach((s, i) => {
        const b = add(jump, "button", "sx-jc sx-jc-hunt", esc(secShort(s.name)));
        b.title = `Hunt (Easier) · ${s.name}`;
        if(s.gs.some(g => g.levels.some(l => l.id === sel.key))) b.classList.add("on");
        b.onclick = () => { folded.delete(G.id + "|" + s.name); renderList(); const h = E.list.querySelector(`[data-ch="${CSS.escape("grh" + i)}"]`); if(h) h.scrollIntoView({block: "start"}); };
      });
    }

    const pairGroups = gs => {
      const map = new Map(), list = [];
      for(const g of gs){
        const pk = g.gr_pair || g.id;
        let p = map.get(pk);
        if(!p){ p = {key: pk, p1: null, p2: null, mode: isHunt(g) ? "hunt" : "challenge", rank: g.gr_rank || 1, boss: g.gr_boss || g.title}; map.set(pk, p); list.push(p); }
        if(g.gr_phase === 2) p.p2 = g; else p.p1 = g;
      }
      return list;
    };

    const renderPhaseTile = (wrap, g, phNum) => {
      if(!g){ add(wrap, "div", "sx-grph empty", "—"); return; }
      const on = g.levels.some(l => l.id === sel.key);
      const isCur = g.levels.some(l => l.id === cur);
      const key = on ? sel.key : g.levels[0].id;
      const tile = add(wrap, "div", "sx-grph sx-row" + (on ? " on" : "") + (isCur ? " cur" : ""));
      tile.dataset.key = key; tile.dataset.group = g.id; tile.tabIndex = -1;
      const phLabel = phNum === 1 ? "I · Vanguard" : "II · Rearguard";
      const meta = phNum === 1
        ? `${g.gr_turns || 10}T · Defeat boss`
        : `${g.gr_turns || 5}${g.gr_add_max ? "+" + g.gr_add_max : ""}T · ${g.gr_limitless ? "∞ HP score" : "Killable"}`;
      tile.innerHTML =
        `<div class="sx-grpht">` +
          `<span class="sx-phb p${phNum}">${phLabel}</span>` +
          (g.gr_gimmick ? `<em class="sx-phgim">${esc(g.gr_gimmick)}</em>` : "") +
        `</div>` +
        `<div class="sx-grphm">${esc(meta)}</div>` +
        `<div class="sx-grphc"></div>`;
      const chips = tile.querySelector(".sx-grphc");
      if(g.levels.length > 1){
        for(const l of g.levels){
          const b = add(chips, "button", "sx-chip" + (l.id === sel.key ? " on" : "") + (l.id === cur ? " cur" : ""), esc(lvText(l)));
          b.title = `${lvText(l)}${l.lv ? " · Recommended LV " + l.lv : ""}`;
          b.onclick = ev => { ev.stopPropagation(); pick({key: l.id, group: G.id}); };
          b.ondblclick = ev => { ev.stopPropagation(); pick({key: l.id, group: G.id}); enter(); };
        }
      } else if(g.levels.length === 1){
        const l0 = g.levels[0];
        const b = add(chips, "button", "sx-chip sx-chip-solo" + (l0.id === sel.key ? " on" : "") + (l0.id === cur ? " cur" : "") + (isHunt(g) ? " hunt" : ""),
          `${esc(lvText(l0))}${l0.lv ? " · LV " + l0.lv : ""}`);
        b.onclick = ev => { ev.stopPropagation(); pick({key: l0.id, group: G.id}); };
        b.ondblclick = ev => { ev.stopPropagation(); pick({key: l0.id, group: G.id}); enter(); };
      }
      tile.title = `${g.title}` + (g.desc ? `\n${g.desc}` : "");
      tile.onclick = () => pick({key, group: G.id});
      tile.ondblclick = () => { pick({key, group: G.id}); enter(); };
      flat.push({key, group: G.id});
    };

    const renderSecBlock = (s, chId) => {
      const fk = G.id + "|" + s.name, isF = folded.has(fk);
      const box = add(E.list, "div", "sx-chap sx-grchap" + (s.mode === "hunt" ? " is-hunt" : "") + (isF ? " folded" : ""));
      const pairs = pairGroups(s.gs);
      const lvs = s.gs.flatMap(g => g.levels.map(l => l.lv)).filter(Boolean);
      const lvSpan = lvs.length ? (Math.min(...lvs) === Math.max(...lvs) ? `LV ${lvs[0]}` : `LV ${Math.min(...lvs)}–${Math.max(...lvs)}`) : "";
      const cleanSec = s.name.replace(/ · current$/, "").replace(/ · Hunt$/, "");
      const isCurSec = / · current$/.test(s.name);
      const h = add(box, "button", "sx-chh",
        `<b>${isF ? "▸" : "▾"}</b><span>${esc(cleanSec)}` +
        (isCurSec ? ` <em class="sx-sbadge cur">Current</em>` : "") +
        (s.mode === "hunt" ? ` <em class="sx-sbadge hunt">Hunt</em>` : "") +
        `</span><small>${pairs.length} ${pairs.length === 1 ? "boss" : "bosses"}${lvSpan ? " · " + lvSpan : ""}</small>`);
      h.dataset.ch = chId;
      h.onclick = () => { if(folded.has(fk)) folded.delete(fk); else folded.add(fk); const st = E.list.scrollTop; renderList(); E.list.scrollTop = st; };
      if(isF) return;
      const sharedRules = s.gs[0]?.gr_team_rules || [];
      if(sharedRules.length && s.gs.every(g => (g.gr_team_rules || []).join("|") === sharedRules.join("|"))){
        add(box, "div", "sx-rule sx-grrule", `<b>Season buff</b> ${esc(sharedRules.join(" · "))}`);
      }
      const grid = add(box, "div", "sx-grgrid");
      for(const p of pairs){
        const ref = p.p1 || p.p2;
        const m0 = (ref && ref.monsters && (ref.monsters[ref.lead_idx ?? 0] || ref.monsters[0])) || {};
        const art = (ref && ref.boss_art) || (m0.model ? `face/mob/portrait_boss_crop_${m0.portrait || m0.model}.sct` : (ref?.icon ? iconPath(ref.icon) : G.icon || ""));
        const hasSel = [p.p1, p.p2].some(g => g && g.levels.some(l => l.id === sel.key));
        const card = add(grid, "div", "sx-grcard" + (p.mode === "hunt" ? " is-hunt" : "") + (hasSel ? " has-on" : ""));
        const top = add(card, "div", "sx-grtop");
        const pLvs = [p.p1, p.p2].filter(Boolean).flatMap(g => g.levels.map(l => l.lv)).filter(Boolean);
        const lvTxt = pLvs.length ? (Math.min(...pLvs) === Math.max(...pLvs) ? `LV ${pLvs[0]}` : `LV ${Math.min(...pLvs)}–${Math.max(...pLvs)}`) : "";
        const rankTxt = p.mode === "hunt" ? `Hunt ${p.rank}` : `Rank ${p.rank}`;
        top.innerHTML =
          `<span class="sx-art boss" data-src="${esc(img(art))}"></span>` +
          `<div class="sx-grinfo">` +
            `<div class="sx-grname">${esc(p.boss)} <em class="t-boss">Boss</em> <em class="t-sub${p.mode === "hunt" ? " t-hunt" : ""}">${esc(rankTxt)}</em></div>` +
            `<div class="sx-grsub">${esc(lvTxt)}${p.p1 && p.p2 ? " · Vanguard + Rearguard" : ""}</div>` +
          `</div>`;
        const phases = add(card, "div", "sx-grphases");
        renderPhaseTile(phases, p.p1, 1);
        renderPhaseTile(phases, p.p2, 2);
      }
    };

    if(showCh){
      if(showHu){
        add(E.list, "div", "sx-grdiv", `<span><i></i>Challenge / Ranked</span><small>Seasons 1–5 · Vanguard + Rearguard</small>`);
      }
      chSecs.forEach((s, i) => renderSecBlock(s, "grc" + i));
    }
    if(showHu){
      add(E.list, "div", "sx-grdiv is-hunt", `<span><i></i>Great Rift · Hunt</span><small>Easier seasonal version · killable Rearguard</small>`);
      huSecs.forEach((s, i) => renderSecBlock(s, "grh" + i));
    }
  }
  const secShort = n => { n = String(n || "");
    if(/ · side battles$/.test(n)) return n.replace(/^Season (\d+).*/, "S$1 side");
    if(/ · Hunt$/.test(n)) return n.replace(/^Season (\d+).*/, "S$1 Hunt");
    if(/^Season (\d+) · /.test(n)) return n.replace(/^Season (\d+).*/, "S$1");
    const par = (n.match(/\(([^)]*)\)/) || [])[1] || ""; let t = n.replace(/\s*\(.*$/, "").replace(/^Twilight\s*/, "");
    if(/^\d+$/.test(t)) t = "Twilight " + Number(t); return shortName(t || par || n); };
  const shortName = s => { s = String(s || ""); const a = s.split(" · "); return (a[0].length <= 18 ? a[0] : a[0].slice(0, 17) + "…"); };
  function renderSearch(){
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = s => { s = s.toLowerCase(); return words.every(w => s.includes(w)); };
    let total = 0; const LIMIT = 250;
    for(const G of groups()){
      const box = document.createElement("div"); let n0 = 0;
      if(G.story){
        const chs = chapters(G.story);
        chs.forEach((ch, i) => { const ct = chapTitle(G, ch, i);
          for(const n of ch.nodes){
            if(total >= LIMIT) break;
            if(!hit([G.full, ct, n.code, n.name, n.sub, n.id, n.lv ? "lv" + n.lv : ""].join(" "))) continue;
            row(box, n, G, {where: ct}); n0++; total++; } });
      } else {
        for(const g of (G.sim ? G.sim.groups : [])){
          if(total >= LIMIT) break;
          if(!hit([G.full, G.sub || "", g.title, g.id, g.key, g.section || "", g.sub || "", ...g.monsters.map(m => m.name)].join(" "))) continue;
          simRow(box, G.sim, g, G, {where: g.section && G.sim.id !== "ch_trials" ? g.section : G.title}); n0++; total++; }
      }
      if(n0){ add(E.list, "div", "sx-chh sx-rh", `<span>${esc(G.full)}</span><small>${n0}</small>`); E.list.appendChild(box); }
    }
    add(E.head, "div", "sx-htitle", `Search “${esc(query)}”<small>${total >= LIMIT ? LIMIT + "+" : total} match${total === 1 ? "" : "es"}</small>`);
    if(!total) add(E.list, "div", "sx-empty", "Nothing matches. Try a stage code (B4-2), an enemy name or a chapter.");
  }
  function pick(it){
    if(!it) return;
    sel = {group: it.group, key: it.key}; log("pick", it.key);
    const st = E.list.scrollTop; renderList(false); E.list.scrollTop = st;
    renderDetail();
  }
  function move(d){
    if(!flat.length) return;
    const i = flat.findIndex(f => f.key === sel.key);
    pick(flat[Math.max(0, Math.min(flat.length - 1, i < 0 ? 0 : i + d))]);
    const r = E.list.querySelector(".sx-row.on"); if(r) r.scrollIntoView({block: "nearest"});
  }
  function stepDiff(d){
    const [, g] = simGroupOf(sel.key); if(!g) return;
    if(g.levels.length > 1){
      const i = g.levels.findIndex(l => l.id === sel.key), nx = g.levels[Math.max(0, Math.min(g.levels.length - 1, i + d))];
      if(nx && nx.id !== sel.key) pick({key: nx.id, group: sel.group});
      return;
    }
    const pm = /^((?:gr|gh):[^:]+):([12])$/.exec(sel.key || "");
    if(pm){
      const np = d > 0 ? "2" : "1";
      if(np !== pm[2]){
        const cand = `${pm[1]}:${np}`;
        if(simGroupOf(cand)[1]) pick({key: cand, group: sel.group});
      }
    }
  }

  // ---------- detail ----------
  async function preview(key){
    if(!PREV[key]){
      const pending = fetch("api/stage_preview?key=" + encodeURIComponent(key)).then(r => {
        if(!r.ok) throw Error(`Could not load stage preview (HTTP ${r.status})`); return r.json();
      }).then(data => {
        if(data && data.error && PREV[key] === pending) delete PREV[key];
        return data;
      }).catch(e => { if(PREV[key] === pending) delete PREV[key]; return {error: String(e)}; });
      PREV[key] = pending;
    }
    return PREV[key];
  }
  function addMobBack(D, txt){
    const mback = add(D, "div", "sx-mback");
    const mbb = add(mback, "button", "sx-mback-btn", "‹ Stages");
    mbb.type = "button";
    mbb.onclick = () => setMobStep("mid");
    const mbm = add(mback, "button", "sx-mback-modes", "Modes");
    mbm.type = "button";
    mbm.onclick = () => setMobStep("nav");
    add(mback, "span", "sx-mback-t", txt ? esc(txt) : "");
  }
  async function renderDetail(){
    const key = sel.key, D = E.det;
    syncMobFoot();
    if(sel.group === "custom" && !key){ D.innerHTML = ""; addMobBack(D, "Custom fight"); add(D, "div", "sx-empty", `Pick enemies in the middle.<br><small>Click a wave, then click enemies to add them (up to 5 a wave).</small>`); return; }
    if(!key){ D.innerHTML = ""; addMobBack(D, ""); add(D, "div", "sx-empty", `Pick a stage in the list.<br><small>Search with /, move with ↑ ↓, start with Enter.</small>`); return; }
    const G = groupOf(sel.group) || groups()[0];
    let title = "", crumb = "", art = G.art, levels = null, lvRow = null, tags = [];
    let SC = null, SG = null;
    if(/^cu:/.test(key)){
      const p = cuParse(key); crumb = "Sandbox · Custom fight"; art = G.art || "background/bg_story_mode_hard.sct";
      title = CU.meta ? cuNames(key).join(", ") : "Custom fight"; tags.push(`LV ${p.lv}`); if(p.bg) tags.push(p.bg.replace(/^[bes]_/, "").replace(/_/g, " "));
    } else if(simGroupOf(key)[0]){
      const [c, g] = simGroupOf(key); SC = c; SG = g; levels = g.levels.length > 1 ? g.levels : null; lvRow = g.levels.find(l => l.id === key);
      title = g.title; art = sct(c.thumb) || art;
      crumb = c.sec ? `${c.sec} · ${c.title}${g.section ? " · " + g.section : ""}` : `Simulation · ${c.title}${c.sub_title ? " · " + c.sub_title : ""}`;
      if(g.stage_type === "STAGE_TYPE_BOSS" || (c.id === "ch_nd" && g.boss_art)) tags.push("Boss");
      if(c.sec && g.sub) tags.push(g.sub);
    } else {
      const n = M.nodes.find(x => x.id === key) || {};
      const chs = chapters(n.difficulty), ci = chs.findIndex(ch => ch.nodes.includes(n));
      const SG = groupOf("story:" + n.difficulty) || G;
      crumb = `${SG.full} · ${ci >= 0 ? chapTitle(SG, chs[ci], ci) : n.chapter_name || ""}`;
      title = `${(n.code || "").toUpperCase()}  ${n.kind === "story_fight" ? n.name || "" : n.sub || ""}`;
      if(isPromo(n)) tags.push(n.name); if(n.side) tags.push("Side mission"); if(n.boss) tags.push("Boss");
      if(n.kind === "story_fight" && n.sub) tags.push(n.sub);
    }
    D.innerHTML = "";
    addMobBack(D, label(key));
    const hd = add(D, "div", "sx-dhead");
    if(art) hd.style.backgroundImage = `linear-gradient(180deg,#0b0d15 0%,#0b0d1580 40%,#0b0d15f2 100%), url("${img(art)}")`;
    add(hd, "div", "sx-crumb", esc(crumb));
    add(hd, "div", "sx-dtitle", esc(title));
    if(tags.length || key === cur) add(hd, "div", "sx-dtags", tags.map(t => `<em>${esc(t)}</em>`).join("") + (key === cur ? `<em class="t-cur">current stage</em>` : ""));
    if(SG && SG.gr_pair && SC && SC.id === "ch_gr"){
      const sibs = SC.groups.filter(x => x.gr_pair === SG.gr_pair).sort((a, b) => (a.gr_phase || 0) - (b.gr_phase || 0));
      if(sibs.length === 2){
        const pv = add(D, "div", "sx-grsw" + (SG.gr_mode === "hunt" ? " is-hunt" : ""));
        const curDiff = lvRow ? lvRow.difficulty : 1;
        for(const sg of sibs){
          const targetLv = sg.levels.find(l => l.difficulty === curDiff) || sg.levels[0];
          const isOn = sg.id === SG.id;
          const b = add(pv, "button", "sx-grswb" + (isOn ? " on" : ""),
            `<b>${sg.gr_phase === 1 ? "I · Vanguard" : "II · Rearguard"}</b>` +
            `<small>${sg.gr_phase === 1 ? (sg.gr_turns || 10) + "T · Defeat" : (sg.gr_turns || 5) + (sg.gr_add_max ? "+" + sg.gr_add_max : "") + "T · " + (sg.gr_limitless ? "∞ HP" : "Killable")}</small>`);
          b.onclick = () => { if(!isOn && targetLv) pick({key: targetLv.id, group: sel.group}); };
        }
      }
    }
    if(levels){
      const dv = add(D, "div", "sx-diff");
      add(dv, "span", "sx-k", esc(lvName(SC)));
      const prev = add(dv, "button", "sx-step", "‹"); prev.title = "Previous (←)"; prev.onclick = () => stepDiff(-1);
      const strip = add(dv, "div", "sx-dchips");
      for(const l of levels){
        const b = add(strip, "button", "sx-chip" + (l.id === key ? " on" : "") + (l.id === cur ? " cur" : ""), `${esc(lvText(l))}${l.lv ? `<small>LV ${l.lv}</small>` : ""}`);
        b.title = SC && SC.sec ? `${lvText(l)} (monster tier ${l.tier})` : `Difficulty ${l.difficulty} (monster tier ${l.tier}, power step ${l.ps})`;
        b.onclick = () => pick({key: l.id, group: sel.group}); b.ondblclick = () => { pick({key: l.id, group: sel.group}); enter(); };
      }
      const next = add(dv, "button", "sx-step", "›"); next.title = "Next (→)"; next.onclick = () => stepDiff(1);
    }
    const pre = add(D, "div", "sx-sing sx-preset"); pre.hidden = true;
    const stats = add(D, "div", "sx-stats", `<div><span class="sx-k">Recommended</span><b>…</b></div><div><span class="sx-k">Enemy level</span><b>…</b></div>` +
      `<div><span class="sx-k">Waves</span><b>…</b></div><div class="sx-weak"><span class="sx-k">Weak to</span><b>…</b></div>`);
    // Interactive stage controls first (modifiers, bonus turns, singularity, arena cards), then full waves & enemies,
    // with long rules/scoring/flavor text tucked in the collapsible details block at the bottom
    if(SG && SG.gr_bonus && /^(?:gr|gh):[^:]+:2$/.test(key)) grPicker(D, SG);
    if(SG && SG.nd_mods && SG.nd_mods.length && /^nd:/.test(key)) ndPicker(D, SG, key);
    if(SG && SG.sing && SG.sing.length && /^hs:/.test(key)){
      const sv = add(D, "div", "sx-sing"), on = singOf(key);
      add(sv, "span", "sx-k", "Singularity <small>(pick one per team)</small>");
      for(const o of [{i: 0, desc: "None"}, ...SG.sing]){
        const b = add(sv, "button", "sx-schip" + (o.i === on ? " on" : ""), o.i ? `<b>${o.i}</b><span>${esc(o.desc)}</span>` : `<b>–</b><span>None</span>`);
        b.title = o.i ? `${o.desc}${o.cond ? "\nCondition: " + o.cond : ""}` : "No singularity";
        b.onclick = () => { setSing(key, o.i); renderDetail(); };
      }
    }
    if(SG && SG.arena_season && SC.arena && SC.arena[SG.arena_season] && /^ea:/.test(key)) arenaPicker(D, SC.arena[SG.arena_season], SG);
    const body = add(D, "div", "sx-waves", `<div class="sx-load">Loading enemies…</div>`);
    const infoBox = add(D, "div", "sx-infoarea");
    const foot = add(D, "div", "sx-foot");
    const go = add(foot, "button", "sx-go primary", `Enter battle <kbd>Enter</kbd>`); go.onclick = enter; go.title = "Start a battle on this stage";
    add(foot, "span", "sx-key", esc(fullKey(key)));
    const p = await preview(/^nd:/.test(key) ? fullKey(key) : key); if(key !== sel.key || !D.contains(body)) return;
    if(p.error){ body.innerHTML = `<div class="sx-err">${esc(p.error)}<br>Select this stage again to retry.</div>`; return; }
    if(p.preset) presetSwitch(pre, p.preset);
    const b = stats.querySelectorAll("b");
    b[0].textContent = p.recommend_level ? "LV " + p.recommend_level : (lvRow && lvRow.lv ? "LV " + lvRow.lv : "—");
    b[1].textContent = p.monster_level ? "LV " + p.monster_level : "—";
    const grTurns = g => g.phase === 2 ? g.max_turn - g.turn_bonus + Math.min(GRB, g.turn_add_max) : g.max_turn;
    b[2].textContent = p.gr ? `${p.gr.phase === 1 ? "Vanguard" : "Rearguard"} · ${grTurns(p.gr)}T` : p.fso ? (p.boss?.type === "LIMITLESS" ? "Boss · ∞ HP" : (p.boss && p.boss.max > 1 ? `Boss · ${p.boss.max} phases` : "Boss · Killable")) : p.boss ? `Boss · ${p.boss.max} phases` : String(p.waves.length);
    b[3].innerHTML = p.weak.length ? p.weak.map(w => `<span class="sx-ego" title="${esc(w.res)}" style="background-image:url('${img(`img/icon_monster_${w.res}.sct`)}')"></span>`).join("") : "—";
    body.innerHTML = p.waves.map((wv, i) => `<div class="sx-wave"><div class="sx-wh">${p.boss ? "Boss" : "Wave " + (i + 1)}<small>${wv.length} enem${wv.length === 1 ? "y" : "ies"}</small></div>` +
        wv.map(u => {
          const dr = u.dmg_decrease_rate != null ? Math.round((1 - Number(u.dmg_decrease_rate)) * 1000) / 10 : null;
          const defTip = dr != null ? `DEF ${u.def ?? "?"} · ${dr}% DMG reduction` : `DEF ${u.def ?? "?"}`;
          return `<div class="sx-mob" title="${esc(u.id || "")}"><span class="sx-face" style="background-image:url('${img(u.face)}')">` +
            (u.faction ? `<i style="background-image:url('${img(u.faction)}')"></i>` : "") + `</span>` +
            `<span class="sx-mn">${esc(u.name)}${u.phase ? ` <em>phase ${u.phase}</em>` : ""}${(u.keywords || []).map(k => ` <em class="sx-kw">✦ ${esc(k)}</em>`).join("")}</span>` +
            `<span class="sx-num"><small>HP</small>${u.limitless ? "∞" : u.hp ?? "?"}</span><span class="sx-num"><small>ATK</small>${u.atk ?? "?"}</span><span class="sx-num" title="${esc(defTip)}"><small>DEF</small>${u.def ?? "?"}</span></div>`;
        }).join("") + `</div>`).join("");

    // Rules, scoring formulas, and flavor text neatly tucked below waves & modifiers
    const n0 = x => Math.round(x || 0).toLocaleString("en-US");
    const infoParts = [];
    if(SG && SG.rule) infoParts.push(`<div class="sx-rule"><b>${SC.id === "ch_trials" ? "Note" : "Rule"}</b> ${esc(SG.rule)}</div>`);
    if(p.tower && p.tower.rules.length) infoParts.push(`<div class="sx-note"><b>Spiral Tower rules</b><br>${p.tower.rules.map(esc).join("<br>")}</div>`);
    if(p.gr){
      const g = p.gr;
      infoParts.push(`<div class="sx-note"><b>${/^gh:/.test(key) ? "Great Rift Hunt" : "Great Rift"} ${esc(g.season_label)} · ${/^gh:/.test(key) ? "hunt" : "rank"} ${g.rank} · ${g.phase === 1 ? "Vanguard" : "Rearguard"}</b>${g.boss_title ? " — " + esc(g.boss_title) : ""}<br>`
        + (g.phase === 1 ? `Defeat within <b>${g.max_turn} turns</b>${g.kill_count > 1 ? ` (${g.kill_count}×)` : ""}; unused turns carry to Rearguard (max +${g.turn_add_max}).`
          : `<b>${grTurns(g)} turns</b> (5 + ${Math.min(GRB, g.turn_add_max)} bonus). ` + (g.score_inflection > 1 ? `Full score to ${n0(g.score_inflection)}, tapers to ${n0(g.score_cap)}` : `Tapers toward ${n0(g.score_cap)}`)
            + (g.shield_rev > 0 ? `; Shield block ×${g.shield_rev}${g.perfect_rev > 0 ? ` (+×${g.perfect_rev} full block)` : ""}` : "")
            + (g.heal_rev > 0 ? `; Healing ×${g.heal_rev}` : ""))
        + ` · ×${Number((1 + g.difficulty_bonus).toFixed(4))} diff bonus` + (g.card_cap >= 0 ? ` · card cap ${n0(g.card_cap)}` : "")
        + (g.tip ? `<br><i>${esc(stripMarkup(g.tip))}</i>` : "")
        + (g.rules.length ? `<br>${g.rules.map(esc).join("<br>")}` : "") + `</div>`);
    } else if(p.fso){
      const f = p.fso, fLim = p.boss?.type === "LIMITLESS";
      infoParts.push(`<div class="sx-note"><b>${fLim ? "Infinite HP" : "Killable boss"}</b> · <b>${f.max_turn || "?"} turns</b> · full score to ${Math.round(f.score_inflection).toLocaleString("en-US")}, cap ${Math.round(f.score_cap).toLocaleString("en-US")}, ×${Number((1 + f.difficulty_bonus).toFixed(4))}`
        + (f.card_cap >= 0 ? `, card cap ${f.card_cap.toLocaleString("en-US")}` : "")
        + ((f.stars && f.stars.length) ? `. Stars: ${f.stars.map(x => x.toLocaleString("en-US")).join(" / ")}.` : ".") + (f.rules.length ? `<br>${f.rules.map(esc).join("<br>")}` : "") + `</div>`);
    } else if(p.boss){
      infoParts.push(`<div class="sx-note">Boss with ${p.boss.max} phases (${esc(p.boss.type.toLowerCase())}).</div>`);
    }
    if(SG && SG.desc) infoParts.push(`<div class="sx-ddesc">${esc(SG.desc)}</div>`);
    if(infoParts.length){
      const lbl = (p.gr || p.fso) ? "Rules, scoring & details" : (SG && SG.rule ? "Stage rules & details" : "Stage details");
      infoBox.innerHTML = `<details class="sx-infodet"><summary>${esc(lbl)}</summary><div class="sx-infobody">${infoParts.join("")}</div></details>`;
    }
  }
  function grPicker(D, SG){
    const sv = add(D, "div", "sx-sing sx-grb");
    add(sv, "span", "sx-k", `Bonus turns <small>(from Vanguard, max +${SG.gr_bonus})</small>`);
    const row = add(sv, "div", "sx-grb-row");
    const curB = Math.max(0, Math.min(GRB, SG.gr_bonus));
    for(let i = 0; i <= SG.gr_bonus; i++){
      const b = add(row, "button", "sx-chip" + (i === curB ? " on" : ""), i ? `+${i}T` : "0");
      b.title = i ? `Vanguard cleared on turn ${10 - i}${i === SG.gr_bonus ? " or earlier" : ""} (+${i} turns)` : "No bonus turns";
      b.onclick = () => { setGrb(i); renderDetail(); };
    }
  }
  function ndPicker(D, SG, key){
    const isSing = ndIsSing(key);
    const mods = isSing ? SG.nd_mods_sing : SG.nd_mods;
    const valid = new Set(mods.map(o => o.i));
    const on = new Set(ndOf(key).filter(i => valid.has(i))), all = mods.length;
    const score = mods.filter(o => on.has(o.i)).reduce((a, o) => a + (o.score || 0), 0);
    const sv = add(D, "div", "sx-sing sx-ndm");
    const hd = add(sv, "div", "sx-ndm-hd");
    add(hd, "span", "sx-k", `Difficulty modifiers${isSing ? " (Singularity)" : ""} <small>${on.size}/${all} · +${score.toLocaleString("en-US")}</small>`);
    const tg = add(hd, "button", "sx-chip", on.size === all ? "Clear all" : "Pick all");
    tg.onclick = () => { setNd(key, on.size === all ? [] : mods.map(o => o.i)); renderDetail(); };
    for(const o of mods){
      const b = add(sv, "button", "sx-schip" + (on.has(o.i) ? " on" : ""), `<b>${o.i}</b><span>${esc(o.desc)}</span>`);
      b.title = `${o.desc}\nScore +${(o.score || 0).toLocaleString("en-US")}` + (o.target === "boss" ? "\n(the status sits on the boss)" : "");
      b.onclick = () => { on.has(o.i) ? on.delete(o.i) : on.add(o.i); setNd(key, [...on]); renderDetail(); };
    }
  }
  // B147 / B148 (U138): stages with the game's own team (savedata_experience: Trials, story fights; simulate_battle
  // scripted fights) -- one switch for all of them (the lab's "Preset team" box), saved with the setup.
  function presetSwitch(box, P){
    const cb = document.getElementById("preset"); if(!cb) return;
    box.hidden = false; box.innerHTML = "";
    const who = P.members.map(m => m ? `${esc(m.name)} <small>Lv ${m.level}</small>` : `<small>your slot</small>`);
    while(P.fill && who.length < 3 && !P.scripted) who.push(`<small>your slot</small>`);
    const desc = P.scripted ? `Scripted fight: fixed ${P.deck}-card deck${P.order ? " in a fixed draw order" : ""}` + (P.no_stress ? ", no stress" : "")
      : who.join(" · ");
    add(box, "span", "sx-k", `Team <small>(${P.scripted ? "scripted story fight" : P.type === "STORY_TEAM" ? "story team" : P.type === "LIST" ? "preset list (first 3)" : "the game gives this stage a team"})</small>`);
    const opts = [{v: false, t: "My team", d: "Your own team and decks"}, {v: true, t: "Preset team", d: desc + (P.cs.length ? ` · ${P.cs.length} stage buff${P.cs.length > 1 ? "s" : ""}` : "")}];
    for(const o of opts){
      const b = add(box, "button", "sx-schip" + (cb.checked === o.v ? " on" : ""), `<b>${o.v ? "★" : "–"}</b><span>${o.t}<br><small>${o.d}</small></span>`);
      b.title = o.v ? "Play the game's preset team for this stage (cards, Epiphanies, fragments, gear, partner, stage buffs)" : "Play your own team";
      b.onclick = () => { cb.checked = o.v; presetSwitch(box, P); };
    }
  }
  // B144 Monster Arena main battle: 2 arena cards per member (page_arena_main_battle_strategy, 3 member slots x 2;
  // event_arena_card.link_card_id joins that member's deck); a strategy's set bonus is on while at least set_N_count
  // of its strategy_1..4 cards are picked (event_arena_logic.returnStrategyInfo). Stored per season, like the game.
  function arenaPicker(D, A, G){
    const s = G.arena_season, slots = acOf(s), byN = new Map(A.cards.map(c => [c.n, c]));
    const strat = id => A.strategies.filter(x => x.cards.includes(id)).map(x => x.title);
    const tm = (typeof team !== "undefined" && Array.isArray(team)) ? team : [];
    const who = i => { const ch = tm[i] && (M.chars || []).find(c => c.id === String(tm[i].char_id)); return ch ? ch.name : `Member ${i + 1}`; };
    const sv = add(D, "div", "sx-arena");
    add(sv, "span", "sx-k", "Arena cards <small>(2 per member, added to that member's deck; picked cards count toward strategy sets)</small>");
    const opt = v => `<option value="">— none —</option>` + A.cards.map(c => `<option value="${esc(c.n)}"${c.n === v ? " selected" : ""}>` +
      `${esc(c.name)} · ${esc(+c.cost === -1 ? "X" : +c.cost < 0 ? "—" : c.cost)} AP · ${esc(strat(c.id).join(" / ") || "no strategy")}</option>`).join("");
    for(let m = 0; m < 3; m++){
      const row = add(sv, "div", "sx-arow");
      add(row, "span", "sx-an", esc(who(m)));
      for(let j = 0; j < 2; j++){
        const i = m * 2 + j, el = add(row, "select", "sx-asel");
        el.innerHTML = opt(slots[i]);
        el.title = slots[i] && byN.get(slots[i]) ? `${byN.get(slots[i]).name} (${byN.get(slots[i]).card})` : "Empty slot";
        el.onchange = () => { const a = acOf(s); a[i] = el.value || null; setAc(s, a); renderDetail(); };
      }
    }
    const ids = slots.filter(Boolean).map(n => (byN.get(n) || {}).id).filter(Boolean), got = new Set(ids), on = [];
    for(const x of A.strategies){ const n = x.cards.filter(id => got.has(id)).length;
      for(const st of x.sets) if(n >= st.count) on.push(`<b>${esc(x.title)}</b> ${esc(st.desc)}`); }
    const dup = ids.length !== got.size ? `<div class="sx-awarn">The same card is picked twice: the game does not allow that (kept here).</div>` : "";
    add(sv, "div", "sx-aset", (on.length ? on.join("<br>") : `<i>No strategy set reached (most need 2 cards of one strategy).</i>`) + dup);
    const bar = add(sv, "div", "sx-abar"), rec = A.strategies.find(x => x.id === G.arena_recommend);
    if(rec){
      const b = add(bar, "button", "", `Recommended: ${esc(rec.title)}`);
      b.title = "Fill the slots with this tournament's recommended strategy cards";
      b.onclick = () => { const ns = rec.cards.map(id => (A.cards.find(c => c.id === id) || {}).n).filter(Boolean);
        setAc(s, [...ns, null, null, null, null, null, null].slice(0, 6)); renderDetail(); };
    }
    const clr = add(bar, "button", "", "Clear"); clr.onclick = () => { setAc(s, [null, null, null, null, null, null]); renderDetail(); };
  }
  function enter(){
    if(!sel.key) return;
    if(/^cu:/.test(sel.key)){ try { const r = [sel.key, ...cuRecent().filter(k => k !== sel.key)].slice(0, 10); localStorage.setItem(CU_RECENT, JSON.stringify(r)); } catch(_) {} }
    const k = fullKey(sel.key);
    log("enter", k);
    if(onPick) onPick(k);
  }
  return {open, label};
})();
