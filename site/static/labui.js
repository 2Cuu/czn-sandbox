"use strict";
// Sandbox / Lab tab enemy/status override & card-fetcher UI helpers.
let LAB_STATUSES = null;
let LAB_STATUSES_P = null;

function updateLabMonPlaceholders(s){
  const st = s || S;
  const lm = $("#labMon");
  if(!st || !lm) return;
  const m = (st.monsters || []).find(x => x.uid === lm.value);
  const fmtPh = v => { const n = Number(v); return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : String(v); };
  const setPh = (id, v, fb) => { const el = $(id); if(el) el.placeholder = (m && v != null) ? fmtPh(v) : fb; };
  setPh("#labMonHp", m && m.hp, "HP");
  setPh("#labMonSh", m && m.shield, "0");
  setPh("#labMonTen", m && m.tenacity, "0");
  setPh("#labMonCd", m && typeof m.countdown === "number" && m.countdown >= 0 ? m.countdown : null, "—");
}

function applyLabMon(){
  const target = $("#labMon") && $("#labMon").value; if(!target) return;
  const payload = {type: "lab_mon", target};
  const hp = $("#labMonHp").value.trim(), sh = $("#labMonSh").value.trim(), ten = $("#labMonTen").value.trim(), cd = $("#labMonCd").value.trim();
  if(hp !== "" && Number.isFinite(+hp)) payload.hp = +hp;
  if(sh !== "" && Number.isFinite(+sh)) payload.shield = +sh;
  if(ten !== "" && Number.isFinite(+ten)) payload.tenacity = +ten;
  if(cd !== "" && Number.isFinite(+cd)) payload.countdown = +cd;
  if(Object.keys(payload).length <= 2) return;
  act(payload);
}

function _parseLabCsId(raw){
  const s = String(raw || "").trim();
  if(!s) return "";
  // Accept "cs00_0004 — Vulnerable" or "Vulnerable [cs00_0004]" or raw cs_id
  const br = s.match(/\[([A-Za-z0-9_]+)\]\s*$/);
  if(br) return br[1];
  const sp = s.split(/\s+[—–-]\s+/)[0].trim();
  if(LAB_STATUSES && !LAB_STATUSES.some(x => x.id === sp)){
    const byName = LAB_STATUSES.find(x => x.name.toLowerCase() === s.toLowerCase());
    if(byName) return byName.id;
  }
  return sp;
}

function _labCsRow(cid){
  return Array.isArray(LAB_STATUSES) ? LAB_STATUSES.find(x => x && x.id === cid) || null : null;
}
function _isSignedLabCs(cid){
  const r = _labCsRow(cid);
  return r ? Boolean(r.signed ?? (String(r.kind || "").toUpperCase() === "CS_BUFF_DEBUFF")) : false;
}

function _syncLabCsChips(){
  const box = $("#labCsPresets"); if(!box) return;
  const rawV = Number($("#labCsVal")?.value);
  const neg = Number.isFinite(rawV) && rawV < 0;
  for(const b of box.querySelectorAll("[data-cs]")){
    const cid = b.dataset.cs;
    if(!_isSignedLabCs(cid)) continue;
    const nm = b.dataset.name || cid;
    b.textContent = `${neg ? "−" : "+"} ${nm}`;
    b.classList.toggle("deb", neg);
    b.classList.toggle("buf", !neg);
    b.title = neg
      ? `Apply ${Math.trunc(rawV)} ${nm} (${cid}) to selected target (game caps still apply)`
      : `Apply +stack of ${nm} (${cid}) to selected target (negative values allowed; game caps still apply)`;
  }
}

function applyLabCs(modeOrRemove, overrideId){
  const target = $("#labCsWho") && $("#labCsWho").value;
  const cs_id = overrideId || _parseLabCsId($("#labCsId") && $("#labCsId").value);
  if(!target || !cs_id) return;
  const mode = modeOrRemove === true || modeOrRemove === "remove" ? "remove" : (modeOrRemove === "set" ? "set" : "add");
  const rawStr = ($("#labCsVal")?.value ?? "").trim();
  const parsed = rawStr === "" ? 1 : Number(rawStr);
  const allowNeg = LAB_STATUSES === null || _isSignedLabCs(cs_id);
  if(mode === "remove"){
    act({type: "lab_cs", target, cs_id, value: 1, remove: true});
    return;
  }
  let val = Number.isFinite(parsed) ? Math.trunc(parsed) : 1;
  if(val === 0){
    if(mode === "set") act({type: "lab_cs", target, cs_id, value: 0, mode: "set", remove: true});
    return;
  }
  if(val < 0 && !allowNeg) val = Math.max(1, Math.abs(val));
  const payload = {type: "lab_cs", target, cs_id, value: val, remove: false};
  if(mode === "set") payload.mode = "set";
  act(payload);
}

function quickLabCs(csId){
  const inp = $("#labCsId");
  if(inp) inp.value = csId;
  applyLabCs("add", csId);
}

let _labCsOptsHtml = "";
function _isLabTabOpen(){
  const t = $("#t-lab");
  return Boolean(t && t.classList.contains("on"));
}
function _syncLabCsDatalist(){
  const dl = $("#labCsList"); if(!dl) return;
  if(!_isLabTabOpen()){ if(dl.childElementCount) dl.innerHTML = ""; return; }
  if(_labCsOptsHtml && !dl.childElementCount) dl.innerHTML = _labCsOptsHtml;
}

function ensureLabStatuses(){
  if(LAB_STATUSES !== null){ _syncLabCsDatalist(); return Promise.resolve(LAB_STATUSES); }
  if(LAB_STATUSES_P) return LAB_STATUSES_P;
  LAB_STATUSES_P = fetch("api/statuses")
    .then(r => r.ok ? r.json() : [])
    .then(rows => {
      LAB_STATUSES = Array.isArray(rows) ? rows : [];
      // Keep datalist snappy: cap at 450 distinct named entries (all common statuses + first unique skills)
      const seenNm = new Set();
      const opts = [];
      for(const x of LAB_STATUSES){
        if(!x || !x.id) continue;
        const k = x.common ? x.id : x.name.toLowerCase();
        if(!x.common && seenNm.has(k)) continue;
        seenNm.add(k);
        const lbl = x.timed ? `${x.name} (1-turn)` : x.name;
        opts.push(`<option value="${esc(x.id)}">${esc(lbl)}</option>`);
        if(opts.length >= 450) break;
      }
      _labCsOptsHtml = opts.join("");
      _syncLabCsDatalist();
      const box = $("#labCsPresets");
      if(box && LAB_STATUSES.length){
        const wants = ["Morale", "Fortitude", "Resolve", "Vulnerable", "Weaken", "Impair", "Mark", "Agony", "Vulnerability", "Evasion"];
        const chips = [];
        const picked = new Set();
        const addChip = (hit) => {
          if(!hit || picked.has(hit.name.toLowerCase())) return;
          picked.add(hit.name.toLowerCase());
          const isDebuff = /DEBUFF/i.test(hit.kind);
          chips.push(`<button type="button" class="lab-st-chip ${isDebuff ? "deb" : "buf"}" data-cs="${esc(hit.id)}" data-name="${esc(hit.name)}" title="Apply +stack of ${esc(hit.name)} (${esc(hit.id)}) to selected target">+ ${esc(hit.name)}</button>`);
        };
        for(const w of wants){
          const wl = w.toLowerCase();
          const hit = LAB_STATUSES.find(x => x.id.startsWith("cs00_") && x.name.toLowerCase() === wl)
            || LAB_STATUSES.find(x => x.common && x.name.toLowerCase() === wl)
            || LAB_STATUSES.find(x => x.name.toLowerCase() === wl);
          if(hit) addChip(hit);
          if(chips.length >= 6) break;
        }
        box.innerHTML = chips.join("");
        for(const b of box.querySelectorAll("[data-cs]")) b.onclick = () => quickLabCs(b.dataset.cs);
        _syncLabCsChips();
      }
      return LAB_STATUSES;
    })
    .catch(() => { LAB_STATUSES_P = null; return []; });
  return LAB_STATUSES_P;
}

let LAB_CARDS = [];
let LAB_CARDS_KEY = "";
let LAB_CARDS_SEQ = 0;
function labOwnerKey(m){ return `${m.uid}|${m.char_id ?? ""}|${m.name ?? ""}`; }
function filterLabCards(){
  const selEl = $("#labCard"); if(!selEl) return;
  if(!_isLabTabOpen()){ if(selEl.childElementCount) selEl.innerHTML = ""; return; }
  const q = (($("#labCardFilter") && $("#labCardFilter").value) || "").trim().toLowerCase();
  const cur = selEl.value;
  const filtered = q ? LAB_CARDS.filter(c => (c.name + " " + c.id).toLowerCase().includes(q)) : LAB_CARDS;
  selEl.innerHTML = filtered.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (${+c.cost === -1 ? "X" : +c.cost < 0 ? "—" : c.cost}) · ${esc(c.id)}</option>`).join("");
  if(cur && filtered.some(c => c.id === cur)) selEl.value = cur;
}
if(typeof document !== "undefined"){
  document.addEventListener("click", ev => {
    const btn = ev.target && ev.target.closest && ev.target.closest(".tabs button[data-t]");
    if(!btn) return;
    queueMicrotask(() => { _syncLabCsDatalist(); filterLabCards(); });
  });
}

let _lastLabReplayRef = null;
function syncLabReplay(s){
  const el = $("#replayMeta");
  if(!el || !s) return;
  if(s.replay === _lastLabReplayRef && el.textContent) return;
  _lastLabReplayRef = s.replay;
  const acts = (s.replay && Array.isArray(s.replay.actions)) ? s.replay.actions.length : 0;
  el.textContent = `${acts} action${acts === 1 ? "" : "s"} · T${s.turn || 1}`;
}

function renderLab(s){
  $("#cov").innerHTML = s.unsupported.length ? s.unsupported.map(u => `<div style="color:var(--warn)">• ${esc(u)}</div>`).join("") : "All effects used so far are modelled";
  const labTab = $("#t-lab");
  if(labTab && labTab.classList.contains("on")) syncLabReplay(s);
  else _lastLabReplayRef = null;
  const own = $("#labOwner"); const cur = own.value;
  const mems = s.members || [];
  own.innerHTML = mems.map(m => `<option value="${esc(m.uid)}" data-key="${esc(labOwnerKey(m))}">${esc(m.name)}</option>`).join("");
  { const sw = $("#labStressWho"), cw = sw.value; sw.innerHTML = s.members.map(m => `<option value="${esc(m.uid)}">${esc(m.name)}</option>`).join(""); if(cw && s.members.some(m => m.uid === cw)) sw.value = cw; }
  if($("#labMon")){
    const lm = $("#labMon"), cm = lm.value;
    const mons = s.monsters || [];
    lm.innerHTML = mons.length
      ? mons.map(m => `<option value="${m.uid}">${esc(m.name)} (${Number(m.hp||0).toLocaleString()}/${Number(m.max_hp||0).toLocaleString()})</option>`).join("")
      : `<option value="">No enemies</option>`;
    if(cm && mons.some(m => m.uid === cm)) lm.value = cm;
    updateLabMonPlaceholders(s);
  }
  if($("#labCsWho")){
    const lc = $("#labCsWho"), cc = lc.value;
    const opts = [{uid: "party", name: "Party"}, ...(s.members || []), ...(s.monsters || [])];
    lc.innerHTML = opts.map(u => `<option value="${esc(u.uid)}">${esc(u.name)}</option>`).join("");
    if(cc && opts.some(u => u.uid === cc)) lc.value = cc;
  }
  if($("#labCritLive") && s.crit_mode){
    const cl = $("#labCritLive");
    if([...cl.options].some(o => o.value === s.crit_mode)) cl.value = s.crit_mode;
  }
  if($("#labImmortal")) $("#labImmortal").checked = !!s.immortal;
  if(cur && mems.some(m => m.uid === cur)) own.value = cur;
  const selOpt = own.selectedOptions && own.selectedOptions[0];
  const ownerKey = selOpt ? (selOpt.dataset.key || own.value) : "";
  if(!ownerKey){
    LAB_CARDS_SEQ++;
    LAB_CARDS = [];
    LAB_CARDS_KEY = "";
    if($("#labCard")) $("#labCard").innerHTML = "";
  }else if(ownerKey !== LAB_CARDS_KEY){
    loadCards(ownerKey);
  }
  if(typeof syncCompareUI === "function") syncCompareUI(s);
  if(LAB_STATUSES === null) ensureLabStatuses();
}

async function loadCards(expectedKey){
  const own = $("#labOwner"), cardSel = $("#labCard");
  const o = own ? own.value : "";
  if(!o){
    LAB_CARDS_SEQ++;
    LAB_CARDS = [];
    LAB_CARDS_KEY = "";
    if(cardSel) cardSel.innerHTML = "";
    return;
  }
  const selOpt = own.selectedOptions && own.selectedOptions[0];
  const key = expectedKey || (selOpt && selOpt.dataset.key) || o;
  const seq = ++LAB_CARDS_SEQ;
  LAB_CARDS_KEY = key;
  LAB_CARDS = [];
  if(cardSel) cardSel.innerHTML = `<option value="">Loading…</option>`;
  try{
    const r = await fetch("api/cards?owner=" + encodeURIComponent(o));
    if(!r.ok) throw new Error(`HTTP ${r.status}`);
    const cards = await r.json();
    if(seq !== LAB_CARDS_SEQ || own.value !== o) return;
    LAB_CARDS = Array.isArray(cards) ? cards : [];
    filterLabCards();
  }catch(e){
    if(seq !== LAB_CARDS_SEQ) return;
    LAB_CARDS = [];
    LAB_CARDS_KEY = "";
    if(cardSel) cardSel.innerHTML = "";
    $("#err").textContent = "Could not load character cards: " + (e.message || e);
  }
}

function giveCard(){ if(!$("#labCard").value) return; act({type:"fetch", card_id:$("#labCard").value, owner:$("#labOwner").value}); }

function _flashBtn(btn, label, ms = 1400){
  if(!btn) return;
  const old = btn.dataset.orig || btn.textContent;
  btn.dataset.orig = old;
  btn.textContent = label;
  clearTimeout(btn._ct);
  btn._ct = setTimeout(() => { btn.textContent = old; }, ms);
}

async function copyReplay(btn){
  if(!S || !S.replay) return;
  const raw = JSON.stringify(S.replay, null, 1);
  _flashBtn(btn, await _writeClipboardText(raw) ? `Copied (${(raw.length / 1024).toFixed(1)} KB)` : "Copy failed");
}

function downloadReplay(btn){
  if(!S || !S.replay) return;
  ioDownloadText(JSON.stringify(S.replay, null, 1), `czn-replay-T${S.turn || 1}-${new Date().toISOString().slice(0, 10)}.json`);
  _flashBtn(btn, "Saved", 1200);
}

async function downloadReplayPng(btn){
  if(!S || !S.replay || typeof PNGCARD === "undefined") return;
  if(btn) btn.disabled = true;
  try{
    await PNGCARD.exportReplayPng(null);
    _flashBtn(btn, "Saved ✓", 1400);
  }catch(e){
    if(typeof PNGCARD !== "undefined") PNGCARD.showToast("PNG export failed: " + (e && e.message || e), {error: true});
  }finally{
    if(btn) btn.disabled = false;
  }
}

async function _writeClipboardText(text){
  if(navigator.clipboard && typeof navigator.clipboard.writeText === "function"){
    try{
      await navigator.clipboard.writeText(text);
      return true;
    }catch(_){}
  }
  try{
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    ta.remove();
    return !!ok;
  }catch(_){
    return false;
  }
}

let _cachedWebGLRenderer = null;
function _detectWebGLRenderer(){
  if(_cachedWebGLRenderer !== null) return _cachedWebGLRenderer;
  let gl = null;
  try{
    const c = document.createElement("canvas");
    gl = c.getContext("webgl2") || c.getContext("webgl");
    if(!gl) return (_cachedWebGLRenderer = "unavailable");
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return (_cachedWebGLRenderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "") : String(gl.getParameter(gl.RENDERER) || ""));
  }catch(_){
    return (_cachedWebGLRenderer = "unknown");
  }finally{
    try{ gl?.getExtension("WEBGL_lose_context")?.loseContext(); }catch(_){}
  }
}

function _scrubLocalPaths(val){
  const scrubStr = (s) => s
    .replace(/file:\/\/\/[^\s"'`)]+/gi, "file:///<redacted>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\\Users\\)[^\\"'`\r\n]+(?=\\)/gi, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\/Users\/)[^\/"'`\r\n]+(?=\/)/gi, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\\Users\\)[^\\\s"'`]+/gi, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\/Users\/)[^\/\s"'`]+/gi, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:\\Program Files(?: \(x86\))?(?:\\[^\s"'`]+)?/gi, "<redacted-path>")
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:\/Program Files(?: \(x86\))?(?:\/[^\s"'`]+)?/gi, "<redacted-path>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\\(?!(?:Users\\<redacted>))[^\s"'`]+)/g, "<redacted-path>")
    .replace(/(?<![A-Za-z0-9])([A-Za-z]:\/(?!\/)(?!(?:Users\/<redacted>))[^\s"'`]+)/g, "<redacted-path>")
    .replace(/\\\\[A-Za-z0-9_.-]+\\[^\s"'`]+/g, "<redacted-path>")
    .replace(/(?<![A-Za-z0-9_.-])(\/(?:Users|home|Volumes|mnt)\/)(?:[^\/\s"'`]+(?: [^\/\s"'`]+){0,3})(?=\/)/g, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9_.-])(\/run\/media\/)(?:[^\/\s"'`]+(?: [^\/\s"'`]+){0,3})(?=\/)/g, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9_.-])(\/(?:Users|home|Volumes|mnt)\/)[^\/\s"'`]+/g, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9_.-])(\/run\/media\/)[^\/\s"'`]+/g, "$1<redacted>")
    .replace(/(?<![A-Za-z0-9_./-])\/(?:tmp|var\/tmp|private\/var)\/[^\s"'`)]+/g, "<redacted-path>");
  const walk = (v, seen) => {
    if(typeof v === "string") return scrubStr(v);
    if(Array.isArray(v)){
      if(seen.has(v)) return "[Circular]";
      seen.add(v);
      try{ return v.map(x => walk(x, seen)); }finally{ seen.delete(v); }
    }
    if(v && typeof v === "object"){
      if(seen.has(v)) return "[Circular]";
      seen.add(v);
      try{
        const out = {};
        for(const [k, x] of Object.entries(v)){
          const sk = scrubStr(k);
          const sv = walk(x, seen);
          if(sk === "__proto__") Object.defineProperty(out, sk, {value: sv, writable: true, enumerable: true, configurable: true});
          else out[sk] = sv;
        }
        return out;
      }finally{ seen.delete(v); }
    }
    return v;
  };
  return walk(val, new WeakSet());
}

function openFeedback(){
  const d = $("#feedbackDlg");
  if(d && !d.open) d.showModal();
}

async function copyFeedbackContact(text, btn){
  if(!text) return;
  const oldLabel = btn ? btn.textContent : "";
  const ok = await _writeClipboardText(text);
  if(btn){
    btn.textContent = ok ? "Copied" : "Failed";
    setTimeout(() => { btn.textContent = oldLabel; }, 1800);
  }
}

async function _buildBugReport(){
  const noteEl = $("#labReportNote");
  const userNote = noteEl ? noteEl.value.trim() : "";
  const metaBuild = document.querySelector('meta[name="czn-build"]')?.content
    || document.getElementById("czn-vm-badge")?.textContent
    || "unknown";
  const fetchJson = async (url, init = {}, ms = 2500) => {
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    const tm = ac ? setTimeout(() => ac.abort(), ms) : null;
    try{
      const r = await fetch(url, ac ? {...init, signal: ac.signal} : init);
      return r.ok ? await r.json() : null;
    }catch(_){
      return null;
    }finally{
      if(tm) clearTimeout(tm);
    }
  };
  const [versionInfo, vmStatus, statsSnap] = await Promise.all([
    fetchJson("version.json", {cache: "no-store"}),
    fetchJson("api/vm/status", {cache: "no-store"}),
    fetchJson("api/stats"),
  ]);

  const st = (typeof S === "object" && S) ? S : {};
  const rep = st.replay || {};
  const cfg = rep.config || {};
  const acts = Array.isArray(rep.actions) ? rep.actions : [];
  const buildVer = (versionInfo && versionInfo.version) || metaBuild;
  const swActive = !!(navigator.serviceWorker && navigator.serviceWorker.controller);

  const summarizeSt = (list) => (list || []).map(x => ({
    id: x.cs_id,
    name: x.name,
    value: x.value,
  }));

  const summary = {
    report_schema: "czn-sandbox-bug-report/v1",
    generated_at_utc: new Date().toISOString(),
    build: {
      site_version: buildVer,
      gamecore_build: vmStatus?.build ?? null,
      expected_build: vmStatus?.expectedBuild ?? null,
      build_mismatch: vmStatus?.buildMismatch ?? null,
      decoded_modules: vmStatus?.decodedModules ?? null,
      condition_user_stacks: vmStatus?.conditionUserStacks ?? null,
      vm_ready: vmStatus?.ready ?? null,
      data_id: rep.data_id ?? null,
      sw_controlled: swActive,
      vm_diagnostics: vmStatus?.diagnostics ?? null,
    },
    environment: {
      url: location.origin + location.pathname,
      user_agent: navigator.userAgent,
      platform: navigator.platform || "",
      language: navigator.language || "",
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: window.devicePixelRatio || 1,
      webgl: _detectWebGLRenderer(),
    },
    battle: {
      node: cfg.node || null,
      seed: cfg.seed ?? null,
      turn: st.turn ?? null,
      wave: st.wave ?? null,
      result: st.result ?? null,
      crit_mode: st.crit_mode ?? cfg.crit_mode ?? null,
      ap: st.ap ?? null,
      ep: st.ep ?? null,
      stress_on: st.stress_on ?? null,
      rage_on: st.rage_on ?? null,
      dummy: st.dummy ?? null,
      active_error: st.error || ($("#err") ? $("#err").textContent.trim() : "") || null,
      pending: st.pending ? {
        kind: st.pending.kind,
        ui: st.pending.ui,
        skill_type: st.pending.skill_type,
        count: st.pending.count,
        min: st.pending.min,
        options_count: (st.pending.options || []).length,
      } : null,
      party: st.party ? {
        hp: st.party.hp,
        max_hp: st.party.max_hp,
        shield: st.party.shield,
        def: st.party.def,
        statuses: summarizeSt(st.party.statuses),
      } : null,
      members: (st.members || []).map((m, i) => {
        const tc = (cfg.team && cfg.team[i]) || {};
        return {
          uid: m.uid,
          char_id: m.char_id,
          name: m.name,
          level: tc.level ?? null,
          limit: tc.limit ?? m.limit ?? 0,
          partner: tc.partner || null,
          atk: m.atk,
          def: m.def,
          cri: m.cri,
          cri_dmg: m.cri_dmg,
          stress: m.stress,
          statuses: summarizeSt(m.statuses),
        };
      }),
      enemies: (st.monsters || []).map(mo => ({
        uid: mo.uid,
        monster_id: mo.monster_id,
        name: mo.name,
        hp: mo.hp,
        max_hp: mo.max_hp,
        shield: mo.shield,
        atk: mo.atk,
        def: mo.def,
        tenacity: mo.tenacity,
        tenacity_max: mo.tenacity_max,
        countdown: mo.countdown,
        statuses: summarizeSt(mo.statuses),
      })),
      hand: (st.hand || []).map(h => ({
        uid: h.uid,
        card_id: h.card_id,
        name: h.name,
        owner: h.owner,
        cost: h.cost,
        playable: !!h.playable,
      })),
      piles: st.piles || null,
      totals: st.totals || null,
      actions_count: acts.length,
      unsupported: Array.isArray(st.unsupported) ? st.unsupported.slice(0, 30) : [],
    },
    last_compare: window.__cznLastCompare || null,
    stats_summary: statsSnap ? {
      source: statsSnap.source,
      turn: statsSnap.turn,
      party_hp: `${statsSnap.party?.hp}/${statsSnap.party?.max_hp}`,
      incoming_buffs: statsSnap.party?.incoming?.buffs || [],
      members: (statsSnap.members || []).map(m => ({
        name: m.name,
        limit: m.limit,
        atk: m.atk,
        def: m.def,
        hp: m.hp,
        crit: m.crit,
        crit_dmg: m.crit_dmg,
        damage: m.damage,
        vs_card: m.vs_card,
      })),
    } : null,
    recent_log: (st.log || []).filter(e => e && !(e.data && e.data.log_hidden) && String(e.text || "").trim()).slice(-60).map(e => `[T${e.turn ?? "?"} ${e.kind || ""}] ${e.text || ""}`),
    console_errors: Array.isArray(window.__cznErrLog) ? window.__cznErrLog.slice(-50) : [],
    replay: {
      data_id: rep.data_id ?? null,
      config: cfg,
      actions: acts,
    },
  };

  const teamLine = (summary.battle.members || [])
    .map(m => `${m.name} Lv${m.level ?? "?"} E${m.limit ?? 0}${m.partner && m.partner.id ? ` (+P:${m.partner.id} Lv${m.partner.level ?? "?"} E${m.partner.limit ?? 0})` : ""}`)
    .join(", ") || "none";
  const errCount = summary.console_errors.length;
  const md = [
    `## CZN Sandbox Bug Report`,
    `- **Build:** \`${buildVer}\` (Game build \`${vmStatus?.build ?? "?"}\`, data \`${rep.data_id ?? "?"}\`)`,
    `- **Stage:** \`${cfg.node || "none"}\` · **Seed:** \`${cfg.seed ?? "?"}\` · **Turn:** ${st.turn ?? "?"} · **Actions:** ${acts.length} · **Crit mode:** \`${summary.battle.crit_mode || "?"}\``,
    `- **Party HP:** ${st.party ? `${st.party.hp} / ${st.party.max_hp} (Shield ${st.party.shield || 0})` : "n/a"}`,
    `- **Team:** ${teamLine}`,
    `- **Errors captured:** ${errCount}${summary.battle.active_error ? ` · **Active error:** ${_scrubLocalPaths(String(summary.battle.active_error))}` : ""}`,
    userNote ? `- **Description:** ${_scrubLocalPaths(userNote)}` : `- **Description:** _(describe what happened vs expected)_`,
    ``,
    `<details><summary>Diagnostic JSON (config, replay, live stats, recent log, errors)</summary>`,
    ``,
    "```json",
    JSON.stringify(_scrubLocalPaths(summary), null, 2),
    "```",
    `</details>`,
  ].join("\n");

  const kb = (new Blob([md]).size / 1024).toFixed(1);
  return {md, kb, actsCount: acts.length, logCount: summary.recent_log.length, errCount};
}

async function copyBugReport(btn){
  const statusEl = $("#labReportSt");
  const oldLabel = btn ? btn.textContent : "";
  if(btn){ btn.disabled = true; btn.textContent = "Collecting…"; }
  if(statusEl) statusEl.textContent = "";
  try{
    const {md, kb, actsCount, logCount, errCount} = await _buildBugReport();
    const copied = await _writeClipboardText(md);
    if(copied){
      if(btn) btn.textContent = `Copied (${kb} KB)`;
      if(statusEl) statusEl.textContent = `Copied ${kb} KB (${actsCount} actions, ${logCount} log lines, ${errCount} errors). Paste into Discord, Email, or a GitHub issue.`;
    } else {
      let fb = $("#labReportFallback");
      const host = $("#feedbackRepBody") || (btn && btn.closest(".lab-sec"));
      if(!fb && host){
        fb = document.createElement("textarea");
        fb.id = "labReportFallback";
        fb.readOnly = true;
        fb.style.cssText = "width:100%;height:110px;margin-top:6px;font-family:var(--mono,monospace);font-size:10.5px";
        host.appendChild(fb);
      }
      if(fb){ fb.value = md; fb.style.display = "block"; fb.focus(); fb.select(); }
      if(btn) btn.textContent = "Select & Copy ↓";
      if(statusEl) statusEl.textContent = `Clipboard blocked by browser — report (${kb} KB) selected below, press Ctrl+C and paste into Discord, Email, or GitHub.`;
    }
    setTimeout(() => { if(btn) btn.textContent = oldLabel; }, 2400);
  }catch(e){
    if(btn) btn.textContent = "Copy failed";
    if(statusEl) statusEl.textContent = `Could not build report: ${e?.message || e}`;
    setTimeout(() => { if(btn) btn.textContent = oldLabel; }, 2400);
  }finally{
    if(btn) btn.disabled = false;
  }
}

async function downloadBugReport(btn){
  const statusEl = $("#labReportSt");
  const oldLabel = btn ? btn.textContent : "";
  if(btn){ btn.disabled = true; btn.textContent = "Preparing…"; }
  try{
    const {md, kb, actsCount, logCount, errCount} = await _buildBugReport();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    ioDownloadText(md, `czn-sandbox-report-${stamp}.txt`, "text/plain;charset=utf-8");
    if(btn) btn.textContent = `Saved (${kb} KB)`;
    if(statusEl) statusEl.textContent = `Saved ${kb} KB (${actsCount} actions, ${logCount} log lines, ${errCount} errors). Attach this file to a Discord DM, Email, or GitHub issue.`;
    setTimeout(() => { if(btn) btn.textContent = oldLabel; }, 2400);
  }catch(e){
    if(btn) btn.textContent = "Save failed";
    if(statusEl) statusEl.textContent = `Could not build report: ${e?.message || e}`;
    setTimeout(() => { if(btn) btn.textContent = oldLabel; }, 2400);
  }finally{
    if(btn) btn.disabled = false;
  }
}
