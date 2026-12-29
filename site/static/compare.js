"use strict";
const CMP_MODE_LABEL = {expected: "Expected crit", always: "Always crit", never: "Never crit", random: "Locked RNG"};
const CMP_HIST_KEY = "czn.cmp.hist.v1";
const CMP_HIST_MAX = 25;
const CMP_PREVIEW_LIMIT = 5;
const _cmpVmLabel = () => window.__cznLiveBuild ? `Build ${window.__cznLiveBuild} VM` : "live VM";
const CMP_EDIT_SVG = `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.7-7.5Z"/></svg>`;
const CMP_WARN_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.9 14.5 13.3a.8.8 0 0 1-.7 1.2H2.2a.8.8 0 0 1-.7-1.2L8 1.9Z"/><line x1="8" y1="6.1" x2="8" y2="9.6"/><circle cx="8" cy="11.9" r=".55" fill="currentColor"/></svg>`;

const CMP = {
  entries: [], baselines: {}, selectedId: null, refId: "__base__", lastBase: null, lastSubstat: null,
  statusMsg: null, busy: false, busyMsg: "", abortCtrl: null,
  batchOpen: false, batchTab: "ego", egoSel: new Set([0, 1, 2, 3, 4, 5, 6]),
  partMatchOnly: true, partFilter: "", partSel: new Set(), partIncNone: false, partLv: "", partLim: "", partSeedSlotKey: "",
  queue: [], lastSlotCharKey: "", renamingId: null, histExpanded: false, seq: 1,
};

(function _loadCompareHist(){
  try{
    const saved = JSON.parse(sessionStorage.getItem(CMP_HIST_KEY) || "null");
    if(!saved) return;
    const arr = Array.isArray(saved) ? saved : (Array.isArray(saved.entries) ? saved.entries : []);
    if(!Array.isArray(saved) && saved.baselines && typeof saved.baselines === "object") CMP.baselines = saved.baselines;
    CMP.entries = arr.filter(x => x && typeof x === "object" && x.id && x.variant).slice(0, CMP_HIST_MAX);
    for(const e of CMP.entries){
      if(e.baseline && e.rotKey && !CMP.baselines[e.rotKey]) CMP.baselines[e.rotKey] = e.baseline;
      delete e.baseline;
      const n = parseInt(String(e.id).replace(/^cmp_/, ""), 10);
      if(Number.isFinite(n) && n >= CMP.seq) CMP.seq = n + 1;
    }
    if(CMP.entries.length) CMP.selectedId = CMP.entries[0].id;
  }catch(_){}
})();

function _saveCompareHist(){
  const keepKeys = new Set(CMP.entries.map(e => e.rotKey));
  if(CMP.lastBase?.rotKey) keepKeys.add(CMP.lastBase.rotKey);
  const prunedBases = {};
  for(const k of keepKeys) if(CMP.baselines[k]) prunedBases[k] = CMP.baselines[k];
  CMP.baselines = prunedBases;
  const save = (list) => sessionStorage.setItem(CMP_HIST_KEY, JSON.stringify({entries: list, baselines: prunedBases}));
  try{ save(CMP.entries.slice(0, CMP_HIST_MAX)); }
  catch(_){ try{ save(CMP.entries.slice(0, 10)); }catch(__){} }
}

const _cmpCritMode = () => ($("#cmpCrit") && $("#cmpCrit").value) || "expected";
const _cmpInfHp = () => !!($("#cmpInf") && $("#cmpInf").checked);
const _cmpCharMeta = id => (typeof META === "object" && META?.chars || []).find(x => x.id === String(id || "")) || null;
const _cmpPartnerMeta = id => (typeof META === "object" && META?.partners || []).find(x => x.id === String(id || "")) || null;
const _cmpResolvePartnerLimit = (prev, next, cur) => (typeof TEAMUI !== "undefined" && TEAMUI.resolvePartnerLimit)
  ? TEAMUI.resolvePartnerLimit(prev, next, cur) : 0;
const _cmpFmtNum = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "0"; };
const _cmpBaseOf = e => (e && e.rotKey && CMP.baselines[e.rotKey]) || null;

function _cmpHashStr(s){
  let h = 2166136261 >>> 0;
  for(let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
}
function _cmpRotKey(s, critMode, infHp){
  const st = s || S; if(!st || !st.replay) return "";
  const cfg = st.replay.config || {}, acts = Array.isArray(st.replay.actions) ? st.replay.actions : [];
  const cm = critMode || _cmpCritMode(), ih = infHp != null ? !!infHp : _cmpInfHp();
  return `${cfg.node || ""}|${cfg.seed ?? 0}|${acts.length}|${cm}|${ih ? 1 : 0}|${_cmpHashStr(JSON.stringify([cfg.node || "", cfg.seed ?? 0, !!cfg.preset, cfg.team || [], acts, cm, ih]))}`;
}
function _cmpPartnerOf(m){
  if(!m) return {id: "", level: 60, limit: 0};
  const p = m.partner, numOr = (v, fb) => (v != null && Number.isFinite(+v) ? +v : fb);
  if(p && typeof p === "object" && p.id) return {id: String(p.id).trim(), level: numOr(p.level, numOr(m.partner_level, 60)), limit: numOr(p.limit, numOr(m.partner_limit, 0))};
  if(typeof p === "string" && p.trim()) return {id: p.trim(), level: numOr(m.partner_level, 60), limit: numOr(m.partner_limit, 0)};
  return {id: "", level: 60, limit: 0};
}
function _cmpCanon(v){
  if(Array.isArray(v)) return v.map(_cmpCanon);
  if(v && typeof v === "object"){
    const out = {};
    for(const k of Object.keys(v).sort()) if(v[k] !== undefined) out[k] = _cmpCanon(v[k]);
    return out;
  }
  return v;
}
const _cmpEq = (a, b) => JSON.stringify(_cmpCanon(a)) === JSON.stringify(_cmpCanon(b));

function _cmpSlotCtx(s){
  const st = s || S, idx = +((($("#cmpSlot") && $("#cmpSlot").value) || 0));
  const baseTeam = (st?.replay?.config?.team) || team || [], t = baseTeam[idx] || {};
  const mName = (st?.members?.[idx]?.name) || _cmpCharMeta(t.char_id)?.name || `Slot ${idx + 1}`;
  return {st, idx, baseTeam, t, mName, isPreset: !!(st?.replay?.config?.preset)};
}

function summarizeTeamDiff(baseTeam, varTeam){
  const bArr = Array.isArray(baseTeam) ? baseTeam : [], vArr = Array.isArray(varTeam) ? varTeam : [];
  const parts = [], normPot = p => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => +v > 0).map(([k, v]) => [k, +v]));
  for(let i = 0; i < Math.max(bArr.length, vArr.length); i++){
    const b = bArr[i], v = vArr[i]; if(!b && !v) continue;
    const bCid = String(b?.char_id || ""), vCid = String(v?.char_id || "");
    const bName = _cmpCharMeta(bCid)?.name || S?.members?.[i]?.name || bCid || `Slot ${i + 1}`;
    const vName = _cmpCharMeta(vCid)?.name || vCid || `Slot ${i + 1}`;
    if(!b){ parts.push(`+${vName} E${v.limit | 0}`); continue; }
    if(!v){ parts.push(`−${bName}`); continue; }
    if(bCid !== vCid){ parts.push(`${bName} → ${vName} E${v.limit | 0}`); continue; }
    const diffs = [];
    if(Math.round(+(b.level ?? 1)) !== Math.round(+(v.level ?? 1))) diffs.push(`Lv${Math.round(+(b.level ?? 1))}→${Math.round(+(v.level ?? 1))}`);
    if(Math.round(+(b.limit ?? 0)) !== Math.round(+(v.limit ?? 0))) diffs.push(`E${Math.round(+(b.limit ?? 0))}→E${Math.round(+(v.limit ?? 0))}`);
    if(Math.round(+(b.friendship ?? 0)) !== Math.round(+(v.friendship ?? 0))) diffs.push(`Bond ${Math.round(+(b.friendship ?? 0))}→${Math.round(+(v.friendship ?? 0))}`);
    const bp = _cmpPartnerOf(b), vp = _cmpPartnerOf(v);
    if(bp.id !== vp.id) diffs.push(vp.id ? `Partner→${_cmpPartnerMeta(vp.id)?.name || vp.id} E${vp.limit}` : "Partner→None");
    else if(vp.id && (bp.level !== vp.level || bp.limit !== vp.limit)){
      const pb = [bp.level !== vp.level ? `Lv${bp.level}→${vp.level}` : "", bp.limit !== vp.limit ? `E${bp.limit}→E${vp.limit}` : ""].filter(Boolean).join(" ");
      diffs.push(`${_cmpPartnerMeta(vp.id)?.name || "Partner"} ${pb}`);
    }
    if(!_cmpEq(b.cards ? {c: b.cards} : {d: b.deck || [], n: b.copies || []}, v.cards ? {c: v.cards} : {d: v.deck || [], n: v.copies || []})) diffs.push("Deck");
    if(!_cmpEq(b.gear || [], v.gear || [])) diffs.push("Equip");
    if(!_cmpEq(b.fragments || [], v.fragments || [])) diffs.push("Frags");
    if(!_cmpEq(normPot(b.potential), normPot(v.potential))) diffs.push("Pot");
    if(String(b.corruption || "") !== String(v.corruption || "")) diffs.push("Mutation");
    if(diffs.length) parts.push(`${bName}: ${diffs.join(" · ")}`);
  }
  return parts.length ? parts.join(" | ") : "Identical build";
}

function populateComparePartners(s, preserveChoice){
  const pSel = $("#cmpPartner"), {st, idx, t} = _cmpSlotCtx(s);
  if(!st || !pSel) return;
  const pt = _cmpPartnerOf(t), slotKey = `${idx}|${t.char_id || ""}|${pt.id || ""}`;
  const prevVal = preserveChoice && CMP.lastSlotCharKey === slotKey ? pSel.value : "";
  CMP.lastSlotCharKey = slotKey;
  const cMeta = _cmpCharMeta(t.char_id), curP = pt.id ? _cmpPartnerMeta(pt.id) : null;
  const keepLbl = curP ? `Keep current (${curP.name} · E${pt.limit})` : (pt.id ? `Keep current (${pt.id})` : "Keep current (No partner)");
  const matchP = [], otherP = [];
  for(const p of (typeof META === "object" && META?.partners || [])){
    (!p.class || !cMeta || p.class === cMeta.cls ? matchP : otherP).push(p);
  }
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""));
  matchP.sort(byName); otherP.sort(byName);
  const fmtOpt = (p, withCls) => {
    const tag = [p.rarity || "", withCls && p.class ? (p.class_name || p.class) : ""].filter(Boolean).join(" · ");
    return `<option value="${esc(p.id)}">${esc(p.name)}${tag ? ` (${esc(tag)})` : ""}</option>`;
  };
  pSel.innerHTML = `<option value="">${esc(keepLbl)}</option><option value="__none__">No partner (remove)</option>`
    + (matchP.length ? `<optgroup label="${esc(cMeta ? `Matching class (${cMeta.cls_name || cMeta.cls})` : "Partners")}">${matchP.map(p => fmtOpt(p, false)).join("")}</optgroup>` : "")
    + (otherP.length ? `<optgroup label="Other classes (passive inactive)">${otherP.map(p => fmtOpt(p, true)).join("")}</optgroup>` : "");
  pSel.value = prevVal && [...pSel.options].some(o => o.value === prevVal) ? prevVal : "";
}

function onCompareSlotChange(){ populateComparePartners(S, false); updateComparePlaceholders(S); if(CMP.batchOpen) renderCompareBatch(); }
const onComparePartnerChange = () => updateComparePlaceholders(S);
const onCompareSettingChange = () => renderComparePanel();

function syncCompareUI(s){
  if(!s) return;
  const selEl = $("#cmpSlot");
  if(selEl){
    const cur = selEl.value, mems = s.members || [];
    selEl.innerHTML = mems.map((m, idx) => `<option value="${idx}">${esc(m.name)} (E${m.limit ?? 0})</option>`).join("");
    if(cur !== "" && Number(cur) >= 0 && Number(cur) < mems.length) selEl.value = cur;
    populateComparePartners(s, true); updateComparePlaceholders(s);
  }
  const meta = $("#cmpRotMeta");
  if(meta){
    const acts = (s.replay && Array.isArray(s.replay.actions)) ? s.replay.actions : [];
    const dealt = Number(s.totals?.dealt || 0);
    const leftHtml = acts.length
      ? `<span class="cmp-ml"><span>${acts.length} recorded action${acts.length === 1 ? "" : "s"}</span><span class="sep">·</span><span>T${s.turn || 1}</span><span class="sep">·</span><span>${Math.round(dealt).toLocaleString("en-US")} dmg</span></span>`
      : `<span class="cmp-ml mut">No actions recorded yet — play cards to build a rotation.</span>`;
    meta.innerHTML = `${leftHtml}<button type="button" class="cmp-rep-btn" onclick="openReplayIO('export')" title="View, copy, download, or import Replay JSON">Replay…</button>`;
  }
  if(CMP.batchOpen) renderCompareBatch();
  if(CMP.entries.length || CMP.lastSubstat || CMP.statusMsg) renderComparePanel();
}

function updateComparePlaceholders(s){
  const {st, t} = _cmpSlotCtx(s); if(!st) return;
  const setPh = (id, v) => { const el = $(id); if(el) el.placeholder = v != null ? String(v) : "keep"; };
  setPh("#cmpLv", t.level); setPh("#cmpLim", t.limit != null ? t.limit : 0);
  const pt = _cmpPartnerOf(t), picked = $("#cmpPartner")?.value || "", lims = typeof LIM === "function" ? LIM() : {partner_level: 60};
  const enableP = picked !== "__none__" && Boolean(picked || pt.id);
  const phLv = !enableP ? "none" : String(picked ? (pt.id ? pt.level : (lims.partner_level || 60)) : pt.level);
  const phLim = !enableP ? "none" : String(picked ? _cmpResolvePartnerLimit(pt.id, picked, pt.id ? pt.limit : null) : pt.limit);
  for(const [id, ph] of [["#cmpPLv", phLv], ["#cmpPLim", phLim]]){
    const el = $(id); if(!el) continue;
    el.disabled = !enableP; if(!enableP) el.value = ""; el.placeholder = ph;
  }
  const hintEl = $("#cmpPartnerHint");
  if(hintEl){
    const cMeta = _cmpCharMeta(t.char_id), pMeta = picked && picked !== "__none__" ? _cmpPartnerMeta(picked) : null;
    const mismatch = Boolean(pMeta && cMeta && pMeta.class && pMeta.class !== cMeta.cls);
    hintEl.textContent = mismatch ? `Class mismatch: ${pMeta.name} needs ${pMeta.class_name || pMeta.class} (passive inactive on ${cMeta.name}).` : "";
    hintEl.hidden = !mismatch;
  }
}

function resetCompareInputs(){
  if($("#cmpPartner")) $("#cmpPartner").value = "";
  for(const id of ["#cmpLv", "#cmpLim", "#cmpPLv", "#cmpPLim"]) if($(id)) $(id).value = "";
  CMP.statusMsg = null; updateComparePlaceholders(S); renderComparePanel();
}

function _cmpFail(kind, text){ CMP.statusMsg = {kind, text}; renderComparePanel(); }
function _cmpSetBusy(busy, msg, abortCtrl){
  CMP.busy = !!busy; CMP.busyMsg = busy ? (msg || `Simulating rotation in ${_cmpVmLabel()}…`) : "";
  CMP.abortCtrl = busy ? (abortCtrl || null) : null;
  for(const el of document.querySelectorAll("#t-compare .cmp-acts button, #cmpBatch button[data-run]")) el.disabled = !!busy;
  renderComparePanel();
}
function cancelCompareRun(){
  if(CMP.abortCtrl){ try{ CMP.abortCtrl.abort(); }catch(_){} CMP.abortCtrl = null; }
  CMP.statusMsg = {kind: "warn", text: "Compare canceled."}; _cmpSetBusy(false);
}

function _cmpFmtDelta(d, pct, isNew){
  const dn = Number(d) || 0, pn = Number(pct) || 0, mag = Math.abs(dn);
  const cls = dn > 0.05 ? "up" : dn < -0.05 ? "dn" : "flat";
  const pctTag = isNew ? "new" : `${pn > 0.005 ? "+" : ""}${(Math.abs(pn) < 0.005 ? 0 : pn).toFixed(2)}%`;
  const numStr = mag < 0.05 ? "0" : mag < 10 ? dn.toFixed(1) : Math.round(dn).toLocaleString("en-US");
  return `<span class="cmp-d ${cls}">${dn > 0.05 ? "+" : ""}${numStr} <small>(${pctTag})</small></span>`;
}
function _cmpFmtPctOnly(baseVal, varVal){
  const b = Number(baseVal || 0), v = Number(varVal || 0), d = v - b;
  if(b <= 1e-4 && v > 1e-4) return `<span class="cmp-d up">new</span>`;
  const pct = b > 0 ? (d / b) * 100 : 0, show = Math.abs(pct) < 0.005 ? 0 : pct;
  return `<span class="cmp-d ${d > 0.05 ? "up" : d < -0.05 ? "dn" : "flat"}">${show > 0 ? "+" : ""}${show.toFixed(2)}%</span>`;
}

function _cmpBuildQuickVariant(baseTeam){
  const {idx: slot, mName} = _cmpSlotCtx(), varTeam = structuredClone(baseTeam);
  const lims = typeof LIM === "function" ? LIM() : {};
  const maxLv = lims.level || 62, maxLim = lims.limit || 6, maxPlv = lims.partner_level || 60, maxPlim = lims.partner_limit || 4;
  const val = id => ($(id) ? $(id).value : "").trim();
  const lv = val("#cmpLv"), lim = val("#cmpLim"), plv = val("#cmpPLv"), plim = val("#cmpPLim"), pPick = $("#cmpPartner")?.value || "";
  if(!varTeam[slot]) return {error: "Invalid combatant slot."};
  const changes = [], clamp = (s, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+s)));
  if(lv !== "" && Number.isFinite(+lv)){ varTeam[slot].level = clamp(lv, 1, maxLv); changes.push(`Lv ${varTeam[slot].level}`); }
  if(lim !== "" && Number.isFinite(+lim)){ varTeam[slot].limit = clamp(lim, 0, maxLim); changes.push(`E${varTeam[slot].limit}`); }
  const curP = _cmpPartnerOf(varTeam[slot]);
  if(pPick === "__none__"){
    varTeam[slot].partner = null; changes.push("No partner");
  } else if(pPick){
    const nextLv = plv !== "" && Number.isFinite(+plv) ? clamp(plv, 1, maxPlv) : (curP.id ? curP.level : maxPlv);
    const nextLim = plim !== "" && Number.isFinite(+plim) ? clamp(plim, 0, maxPlim) : _cmpResolvePartnerLimit(curP.id, pPick, curP.id ? curP.limit : null);
    varTeam[slot].partner = {id: pPick, level: nextLv, limit: nextLim};
    changes.push(`Partner → ${_cmpPartnerMeta(pPick)?.name || pPick} E${nextLim}${nextLv !== maxPlv ? ` Lv${nextLv}` : ""}`);
  } else if(plv !== "" || plim !== ""){
    if(!curP.id) return {error: `${mName} has no partner equipped — pick a Partner above or equip one in the Team tab first.`};
    const pNext = {id: curP.id, level: curP.level, limit: curP.limit};
    if(plv !== "" && Number.isFinite(+plv)){ pNext.level = clamp(plv, 1, maxPlv); changes.push(`P.Lv ${pNext.level}`); }
    if(plim !== "" && Number.isFinite(+plim)){ pNext.limit = clamp(plim, 0, maxPlim); changes.push(`P.E${pNext.limit}`); }
    varTeam[slot].partner = pNext;
  }
  delete varTeam[slot].partner_level; delete varTeam[slot].partner_limit;
  return {varTeam, label: changes.length ? `${mName}: ${changes.join(" · ")}` : `${mName}: Identical config`};
}

function _cmpPartnerHintsForTeam(baseTeam, varTeam, allSlots, slot){
  const hints = [];
  if(typeof META !== "object" || !META) return hints;
  for(const i of (allSlots ? varTeam.map((_, k) => k) : [slot])){
    const vm = varTeam[i], bm = baseTeam[i]; if(!vm) continue;
    const vp = _cmpPartnerOf(vm), bp = _cmpPartnerOf(bm);
    if(!vp.id || (vp.id === bp.id && vp.limit === bp.limit)) continue;
    const pMeta = _cmpPartnerMeta(vp.id), cMeta = _cmpCharMeta(vm.char_id);
    if(pMeta && cMeta && pMeta.class && pMeta.class !== cMeta.cls){
      hints.push(`${pMeta.name}'s passive requires a ${pMeta.class_name || pMeta.class} — Partner passive has no effect on ${cMeta.name}.`);
    }
  }
  return hints;
}

function _cmpRecordEntry({label, mode, variantConfig, base, outcome, critMode, infiniteHp, actionsCount, rotKey, extraHints}){
  const entry = {
    id: `cmp_${CMP.seq++}`, label: label || "Variant", customLabel: null, mode: mode || "quick",
    rotKey, critMode, infiniteHp: !!infiniteHp, actionsCount, variantConfig,
    variant: outcome.variant, divergences: outcome.divergences || [], baseline_divergences: outcome.baseline_divergences || [],
    extraHints: extraHints || [], at: new Date().toISOString(),
  };
  if(base && rotKey) CMP.baselines[rotKey] = base;
  CMP.lastBase = {rotKey, critMode, infiniteHp: !!infiniteHp, actionsCount, data: base};
  const vKey = JSON.stringify(_cmpCanon(variantConfig));
  const dupIdx = CMP.entries.findIndex(e => e.rotKey === rotKey && JSON.stringify(_cmpCanon(e.variantConfig)) === vKey);
  if(dupIdx >= 0){ entry.id = CMP.entries[dupIdx].id; entry.customLabel = CMP.entries[dupIdx].customLabel; CMP.entries.splice(dupIdx, 1); }
  CMP.entries.unshift(entry);
  if(CMP.entries.length > CMP_HIST_MAX) CMP.entries.length = CMP_HIST_MAX;
  _saveCompareHist();
  const snapOf = o => ({
    total_damage: Number(o?.total_damage || 0), non_crit_damage: o?.non_crit_damage, all_crit_damage: o?.all_crit_damage,
    actions_run: o?.actions_run, member_crit_rates: o?.member_crit_rates, member_base_crit_rates: o?.member_base_crit_rates,
  });
  window.__cznLastCompare = {
    at: entry.at, mode: entry.mode, changes: [entry.customLabel || entry.label], crit_mode: critMode,
    infinite_hp: !!infiniteHp, actions_count: actionsCount, baseline: snapOf(base), variant: snapOf(outcome.variant),
    delta: outcome.delta, delta_pct: outcome.delta_pct, divergences: entry.divergences, baseline_divergences: entry.baseline_divergences,
  };
  return entry;
}

async function _cmpPost(url, payload, ac){
  const r = await fetch(url, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload), ...(ac ? {signal: ac.signal} : {})});
  const j = await r.json().catch(() => ({}));
  if(!r.ok) throw new Error(j.detail || j.error || String(r.status));
  return j;
}

function _cmpRequireActs(msg){
  const acts = S && Array.isArray(S.replay?.actions) ? S.replay.actions : [];
  if(!acts.length){ _cmpFail("empty", msg || "Play at least one card first so there is a rotation to replay and compare."); return null; }
  return acts;
}

async function runCompareRotation(useSetupTab){
  const acts = _cmpRequireActs(); if(!acts) return;
  const {idx: slot, baseTeam, isPreset} = _cmpSlotCtx(), crit_mode = _cmpCritMode(), infinite_hp = _cmpInfHp();
  if(isPreset && !useSetupTab) return _cmpFail("warn", "This battle uses a fixed stage preset team — use Compare Team Tab to compare your own team against the preset.");
  let varTeam, label;
  if(useSetupTab){ varTeam = structuredClone(team || baseTeam); label = isPreset ? "Team tab vs preset" : summarizeTeamDiff(baseTeam, varTeam); }
  else { const built = _cmpBuildQuickVariant(baseTeam); if(built.error) return _cmpFail("warn", built.error); varTeam = built.varTeam; label = built.label; }
  const variantConfig = isPreset ? {team: varTeam, preset: false} : {team: varTeam};
  const extraHints = _cmpPartnerHintsForTeam(baseTeam, varTeam, useSetupTab, slot), rotKey = _cmpRotKey(S, crit_mode, infinite_hp);
  CMP.statusMsg = null;
  const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
  _cmpSetBusy(true, useSetupTab ? `Replaying Team tab build in ${_cmpVmLabel()}…` : `Replaying variant in ${_cmpVmLabel()}…`, ac);
  try{
    const j = await _cmpPost("api/compare_rotation", {variant_config: variantConfig, actions: acts, crit_mode, infinite_hp}, ac);
    CMP.selectedId = _cmpRecordEntry({label, mode: useSetupTab ? "team_tab" : "quick", variantConfig, base: j.baseline, outcome: j, critMode: j.crit_mode, infiniteHp: j.infinite_hp, actionsCount: j.actions_count ?? acts.length, rotKey, extraHints}).id;
  }catch(e){ if(e?.name !== "AbortError") CMP.statusMsg = {kind: "err", text: "Compare failed: " + (e.message || String(e))}; }
  finally{ _cmpSetBusy(false); }
}

async function _runCompareBatchItems(items, busyLabel){
  const acts = items.length ? _cmpRequireActs() : null; if(!acts) return;
  const {baseTeam} = _cmpSlotCtx(), crit_mode = _cmpCritMode(), infinite_hp = _cmpInfHp(), rotKey = _cmpRotKey(S, crit_mode, infinite_hp);
  CMP.statusMsg = null;
  const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
  let lastAdded = null, bestAdded = null;
  try{
    for(let off = 0; off < items.length; off += 32){
      const slice = items.slice(off, off + 32);
      const prog = items.length > 32 ? ` (${Math.min(items.length, off + slice.length)}/${items.length})` : "";
      _cmpSetBusy(true, `${busyLabel || `Running ${items.length} variants`}${prog}…`, ac);
      const j = await _cmpPost("api/compare_rotation/batch", {
        actions: acts, crit_mode, infinite_hp,
        variants: slice.map((it, idx) => ({id: it.id || `b_${off + idx}`, label: it.label, variant_config: it.variantConfig})),
      }, ac);
      for(let i = 0; i < (j.results || []).length; i++){
        const src = slice[i], vTeam = src.variantConfig?.team;
        const entry = _cmpRecordEntry({
          label: src.label, mode: src.mode || "batch", variantConfig: src.variantConfig, base: j.baseline, outcome: j.results[i],
          critMode: j.crit_mode, infiniteHp: j.infinite_hp, actionsCount: j.actions_count ?? acts.length, rotKey,
          extraHints: vTeam ? _cmpPartnerHintsForTeam(baseTeam, vTeam, true, 0) : [],
        });
        if(src.customLabel) entry.customLabel = src.customLabel;
        lastAdded = entry;
        if(!bestAdded || Number(entry.variant?.total_damage || 0) > Number(bestAdded.variant?.total_damage || 0)) bestAdded = entry;
      }
      _saveCompareHist();
    }
    if(bestAdded || lastAdded) CMP.selectedId = (bestAdded || lastAdded).id;
  }catch(e){ if(e?.name !== "AbortError") CMP.statusMsg = {kind: "err", text: "Batch compare failed: " + (e.message || String(e))}; }
  finally{ _cmpSetBusy(false); }
}

async function rerunCompareHistory(){
  const items = CMP.entries.filter(e => e.variantConfig).slice().reverse().map(e => ({label: e.label, customLabel: e.customLabel, mode: e.mode, variantConfig: e.variantConfig}));
  if(items.length) await _runCompareBatchItems(items, `Re-running ${items.length} saved build${items.length === 1 ? "" : "s"}`);
}
function clearCompareHistory(){
  CMP.entries = []; CMP.baselines = {}; CMP.selectedId = null; CMP.refId = "__base__"; CMP.lastBase = null; CMP.renamingId = null; CMP.histExpanded = false; _lastMatrixRows = null;
  _saveCompareHist(); renderComparePanel();
}
const toggleCompareHistExpanded = () => { CMP.histExpanded = !CMP.histExpanded; renderComparePanel(); };
const selectCompareEntry = id => { CMP.selectedId = id; renderComparePanel(); };
const toggleCompareRef = id => { CMP.refId = CMP.refId === id ? "__base__" : id; renderComparePanel(); };
function removeCompareEntry(id){
  CMP.entries = CMP.entries.filter(e => e.id !== id);
  if(CMP.refId === id) CMP.refId = "__base__";
  if(CMP.selectedId === id) CMP.selectedId = CMP.entries[0]?.id || null;
  if(CMP.renamingId === id) CMP.renamingId = null;
  _saveCompareHist(); renderComparePanel();
}
function startRenameCompare(id){
  CMP.renamingId = id; renderComparePanel();
  const inp = document.querySelector(`.cmp-ren-in[data-id="${id}"]`);
  if(inp){ inp.focus(); inp.select(); }
}
function commitRenameCompare(id, val){
  if(CMP.renamingId !== id) return;
  const e = CMP.entries.find(x => x.id === id);
  if(e){ const s = String(val || "").trim(); e.customLabel = s && s !== e.label ? s : null; _saveCompareHist(); }
  CMP.renamingId = null; renderComparePanel();
}

function _cmpDiffMaps(refObj, targetObj){
  const out = {};
  for(const k of new Set([...Object.keys(refObj || {}), ...Object.keys(targetObj || {})])){
    const bv = Number(refObj?.[k] || 0), vv = Number(targetObj?.[k] || 0), d = vv - bv;
    out[k] = {base: bv, variant: vv, delta: Math.round(d * 100) / 100, delta_pct: bv > 0 ? Math.round((d / bv) * 10000) / 100 : 0};
  }
  return out;
}
function _cmpActiveBaseline(curRotKey){
  return (CMP.lastBase?.rotKey === curRotKey && CMP.lastBase.data) || CMP.baselines[curRotKey] || _cmpBaseOf(CMP.entries[0]) || null;
}

const _cmpDivKey = d => `${d.index ?? d.step ?? ""}|${d.reason || d.error || ""}`;
const _cmpAlignBits = d => {
  if(!d || !(d.orig_total > 0) || !d.alignment || d.alignment.mode === "exact") return null;
  const bits = [`${d.orig_matched ?? d.actions_run}/${d.orig_total} recorded actions matched`];
  if(d.deferred > 0) bits.push(`${d.deferred} reordered`);
  if(d.filler_plays > 0) bits.push(`${d.filler_plays} filler play${d.filler_plays === 1 ? "" : "s"}`);
  if(d.synth_ends > 0) bits.push(`${d.synth_ends} turn${d.synth_ends === 1 ? "" : "s"} synced`);
  const m = d.alignment.mode;
  return {mode: m[0].toUpperCase() + m.slice(1), conf: d.alignment.confidence || "", bits, summary: `${m[0].toUpperCase() + m.slice(1)} (${d.orig_matched ?? d.actions_run}/${d.orig_total})`};
};
function _cmpInexactInfo(entry, refData, refName){
  const isBase = entry === "__base__", varData = isBase ? refData : entry?.variant;
  if(!varData) return null;
  const divs = isBase ? [] : (entry.divergences || []), bDivs = isBase ? (refData?.divergences || []) : (entry.baseline_divergences || []);
  const bKeys = new Set(bDivs.map(_cmpDivKey));
  const varOnlyDivs = divs.filter(d => !bKeys.has(_cmpDivKey(d)));
  const sharedDivs = isBase ? bDivs : divs.filter(d => bKeys.has(_cmpDivKey(d)));
  const vAl = _cmpAlignBits(varData);
  const rAl = !isBase ? _cmpAlignBits(refData) : null;
  const critMode = isBase ? (CMP.lastBase?.critMode || _cmpCritMode()) : entry.critMode;
  const infHp = isBase ? !!(CMP.lastBase?.infiniteHp) : !!entry.infiniteHp;
  const delta = refData ? (Number(varData.total_damage || 0) - Number(refData.total_damage || 0)) : 0;
  const clipped = !isBase && refData && critMode === "expected" && !infHp && delta < -0.05
    && (varData.non_crit_damage ?? 0) >= (refData.non_crit_damage ?? 0)
    && (varData.all_crit_damage ?? 0) >= (refData.all_crit_damage ?? 0)
    && (refData.result === "win" || varData.result === "win");
  if(!vAl && !rAl && !varOnlyDivs.length && !clipped) return {exact: true, varOnlyDivs, sharedDivs};
  const reasons = [];
  if(vAl) reasons.push(`${vAl.mode} replay (${vAl.conf} confidence): ${vAl.bits.join(" · ")}`);
  if(rAl) reasons.push(`${refName || "Reference"} was also non-exact: ${rAl.mode.toLowerCase()} (${rAl.bits[0]})`);
  if(varOnlyDivs.length && !vAl) reasons.push(`${varOnlyDivs.length} recorded action${varOnlyDivs.length === 1 ? "" : "s"} diverged in this variant`);
  if(clipped) reasons.push("Earlier crit kill clipped overkill — enable Inf HP to compare full rotation damage.");
  const headTag = vAl ? vAl.summary : (varOnlyDivs.length ? `${varOnlyDivs.length} diverged` : (clipped ? "overkill clipped" : `${refName || "Ref"} ${rAl.summary}`));
  return {
    exact: false, headTag, reasons, varOnlyDivs, sharedDivs,
    shortTip: `Not an exact replay (${headTag}): ${reasons.join(" · ")}`,
  };
}

function _renderCompareDetail(entry, refData, refName){
  const isBaseView = entry === "__base__", baseData = refData, varData = isBaseView ? baseData : entry.variant;
  if(!varData || !baseData) return "";
  const bTot = Number(baseData.total_damage || 0), vTot = Number(varData.total_damage || 0), delta = vTot - bTot;
  const dpct = bTot > 0 ? (delta / bTot) * 100 : 0, dpctShow = Math.abs(dpct) < 0.005 ? 0 : dpct;
  const dCls = delta > 0.05 ? "up" : delta < -0.05 ? "dn" : "flat";
  const pctStr = (bTot <= 1e-4 && vTot > 1e-4) ? "new" : `${dpctShow > 0 ? "+" : ""}${dpctShow.toFixed(2)}%`;
  const deltaStr = Math.abs(delta) < 0.05 ? "0" : (Math.abs(delta) < 10 ? delta.toFixed(1) : _cmpFmtNum(delta));
  const critMode = isBaseView ? (CMP.lastBase?.critMode || _cmpCritMode()) : entry.critMode;
  const infHp = isBaseView ? !!(CMP.lastBase?.infiniteHp) : !!entry.infiniteHp;
  const nActs = isBaseView ? (CMP.lastBase?.actionsCount ?? 0) : entry.actionsCount;
  const tagLine = [isBaseView ? "Baseline" : (entry.customLabel || entry.label), CMP_MODE_LABEL[critMode] || critMode, `${nActs} action${nActs === 1 ? "" : "s"}`];
  if(infHp) tagLine.push("Inf HP");
  if(baseData.kill_turn || varData.kill_turn) tagLine.push(`Kill T${baseData.kill_turn ?? "—"} → T${varData.kill_turn ?? "—"}`);

  const byMemberDiff = _cmpDiffMaps(baseData.by_member, varData.by_member), byCardDiff = _cmpDiffMaps(baseData.by_card, varData.by_card);
  const memEntries = Object.entries(byMemberDiff).sort((a, b) => Math.abs(b[1].delta) - Math.abs(a[1].delta) || b[1].variant - a[1].variant);
  const maxMem = Math.max(1, ...memEntries.map(([, d]) => Math.max(d.base, d.variant)));
  const memHtml = memEntries.length ? `<div class="cmp-sec"><h5>By combatant</h5>${memEntries.map(([name, d]) =>
    `<div class="cmp-row"><div class="cmp-rh"><span class="cmp-rn">${esc(name)}</span><span class="cmp-rv">${_cmpFmtNum(d.base)} → <b>${_cmpFmtNum(d.variant)}</b></span>${_cmpFmtDelta(d.delta, d.delta_pct, d.base <= 1e-4 && d.variant > 1e-4)}</div>`
    + `<div class="cmp-bars"><i class="b-base" style="width:${Math.min(100, d.base / maxMem * 100).toFixed(1)}%"></i><i class="b-var ${d.delta > 0.05 ? "up" : d.delta < -0.05 ? "dn" : "flat"}" style="width:${Math.min(100, d.variant / maxMem * 100).toFixed(1)}%"></i></div></div>`
  ).join("")}</div>` : "";

  const cardEntries = Object.entries(byCardDiff).filter(([, d]) => Math.max(d.base, d.variant) > 0).sort((a, b) => Math.abs(b[1].delta) - Math.abs(a[1].delta) || b[1].variant - a[1].variant);
  const cardHtml = cardEntries.length ? `<details class="cmp-det" open><summary>By card <span>${cardEntries.length}</span></summary><div class="cmp-ctbl">${cardEntries.map(([name, d]) =>
    `<div class="cmp-cr"><span class="cn" title="${esc(name)}">${esc(name)}</span><span class="cv">${_cmpFmtNum(d.base)} → ${_cmpFmtNum(d.variant)}</span>${_cmpFmtDelta(d.delta, d.delta_pct, d.base <= 1e-4 && d.variant > 1e-4)}</div>`
  ).join("")}</div></details>` : "";

  const inex = _cmpInexactInfo(entry, baseData, refName) || {exact: true, varOnlyDivs: [], sharedDivs: []};
  const divFmt = d => (d.step === 0 || d.action === "start_pick") ? (d.reason || "Start-of-battle choice auto-picked") : `Step #${d.step ?? (d.index != null ? d.index + 1 : "?")}: ${d.reason || d.error || "action skipped"}`;
  const renderDivBox = (list, label, cls) => !list.length ? "" : (list.length === 1
    ? `<div class="${cls}">1 ${label} — ${esc(divFmt(list[0]))}</div>`
    : `<details class="${cls} cmp-divs"><summary>${list.length} ${label} (${esc(divFmt(list[0]))})</summary><ul>${list.map(d => `<li>${esc(divFmt(d))}</li>`).join("")}</ul></details>`);

  let inexactBanner = "";
  if(!inex.exact){
    const divDetail = inex.varOnlyDivs.length === 1
      ? `<div class="cmp-inexact-sub">${esc(divFmt(inex.varOnlyDivs[0]))}</div>`
      : (inex.varOnlyDivs.length > 1
        ? `<details class="cmp-divs cmp-inexact-sub"><summary>${inex.varOnlyDivs.length} diverged actions (${esc(divFmt(inex.varOnlyDivs[0]))})</summary><ul>${inex.varOnlyDivs.map(d => `<li>${esc(divFmt(d))}</li>`).join("")}</ul></details>`
        : "");
    inexactBanner = `<div class="cmp-warn cmp-inexact" role="alert"><div class="cmp-inexact-h">${CMP_WARN_SVG}<b>Comparison not 100% exact</b><span>${esc(inex.headTag)}</span></div>`
      + inex.reasons.map(r => `<div class="cmp-inexact-r">${esc(r)}</div>`).join("") + divDetail + `</div>`;
  }
  const extraHints = isBaseView ? [] : [...(entry.extraHints || [])];
  const divHtml = renderDivBox(inex.sharedDivs, infHp ? "shared replay difference(s) (e.g. Inf HP skipped a wave)" : "shared replay difference(s)", "cmp-note")
    + extraHints.map(h => `<div class="cmp-warn">${esc(h)}</div>`).join("");

  let critNote = "";
  if(critMode === "expected" && baseData.member_crit_rates && varData.member_crit_rates){
    const parts = Object.keys(byMemberDiff).map(nm => {
      const bc = baseData.member_crit_rates[nm], vc = varData.member_crit_rates[nm];
      if(bc == null && vc == null) return "";
      const bp = Math.round(Number(bc || 0) * 1000) / 10, vp = Math.round(Number(vc || 0) * 1000) / 10;
      return Math.abs(vp - bp) > 0.05 ? `${nm} ${bp}% → ${vp}%` : `${nm} ${bp}%`;
    }).filter(Boolean);
    if(parts.length) critNote = `<div class="cmp-note">Effective crit: ${esc(parts.join(" · "))}</div>`;
  }
  const rangeNote = (critMode === "expected" && baseData.non_crit_damage != null && baseData.all_crit_damage != null)
    ? `<div class="cmp-note">Non-crit: ${_cmpFmtNum(baseData.non_crit_damage)} → ${_cmpFmtNum(varData.non_crit_damage)} · All-crit: ${_cmpFmtNum(baseData.all_crit_damage)} → ${_cmpFmtNum(varData.all_crit_damage)}</div>${critNote}` : critNote;

  return `<div class="cmp-card">
    <div class="cmp-tags">${tagLine.map(t => `<span>${esc(t)}</span>`).join("")}</div>
    <div class="kpi-strip cmp-kpi">
      <div class="kpi-cell"><div class="kl">${esc(refName || "Baseline")}</div><div class="kv">${_cmpFmtNum(bTot)}</div></div>
      <div class="kpi-cell"><div class="kl">${isBaseView ? "Baseline" : "Selected"}</div><div class="kv">${_cmpFmtNum(vTot)}</div></div>
      <div class="kpi-cell is-delta ${dCls}"><div class="kl">Delta</div><div class="kv">${delta > 0.05 ? "+" : ""}${deltaStr}</div><div class="ks">${pctStr}</div></div>
    </div>${inexactBanner}${rangeNote}${divHtml}${memHtml}${cardHtml}</div>`;
}

function renderComparePanel(){
  const out = $("#cmpOut"); if(!out) return;
  const curRotKey = _cmpRotKey(S), chunks = [];
  if(CMP.busy) chunks.push(`<div class="cmp-loading"><span class="cmp-spin"></span><span style="flex:1">${esc(CMP.busyMsg)}</span>${CMP.abortCtrl ? `<button type="button" class="cmp-cancel" onclick="cancelCompareRun()">Cancel</button>` : ""}</div>`);
  if(CMP.statusMsg) chunks.push(`<div class="${CMP.statusMsg.kind === "err" ? "cmp-err" : CMP.statusMsg.kind === "warn" ? "cmp-warn" : "cmp-empty"}">${esc(CMP.statusMsg.text)}</div>`);

  if(CMP.entries.length){
    const active = CMP.entries.filter(e => e.rotKey === curRotKey), stale = CMP.entries.filter(e => e.rotKey !== curRotKey);
    const baseData = _cmpActiveBaseline(curRotKey);
    const refEntry = (CMP.refId && CMP.refId !== "__base__") ? active.find(e => e.id === CMP.refId) : null;
    const refDmg = Number((refEntry ? refEntry.variant : baseData)?.total_damage || 0);
    const rankedActive = active.slice().sort((a, b) => Number(b.variant?.total_damage || 0) - Number(a.variant?.total_damage || 0));
    const maxDmg = Math.max(1, Number(baseData?.total_damage || 0), ...CMP.entries.map(e => Number(e.variant?.total_damage || 0)));

    const renderRow = (rowObj, rankLabel, isOld) => {
      const isBase = rowObj === "__base__", id = isBase ? "__base__" : rowObj.id;
      const dmg = Number(isBase ? baseData?.total_damage : rowObj.variant?.total_damage) || 0;
      const isSel = CMP.selectedId === id, isRef = !isOld && (refEntry ? refEntry.id : "__base__") === id;
      const lbl = isBase ? "Baseline (current fight)" : (rowObj.customLabel || rowObj.label);
      const rowRef = isBase ? baseData : (!isOld && refEntry ? refEntry.variant : _cmpBaseOf(rowObj));
      const rowInex = _cmpInexactInfo(rowObj, rowRef, !isOld && refEntry ? (refEntry.customLabel || refEntry.label) : "Baseline");
      const warnIcon = rowInex && !rowInex.exact ? `<span class="cmp-approx" title="${esc(rowInex.shortTip)}">${CMP_WARN_SVG}</span>` : "";
      const deltaCell = isRef ? `<span class="cmp-ref-pill">REF</span>` : (isOld ? `<span class="cmp-old-pill" title="Recorded on an earlier rotation or Crit/Inf HP setting">old</span>` : _cmpFmtPctOnly(refDmg, dmg));
      const labelHtml = (!isBase && CMP.renamingId === id)
        ? `<input class="cmp-ren-in" data-id="${esc(id)}" value="${esc(lbl)}" onclick="event.stopPropagation()" onkeydown="if(event.key==='Enter'){event.preventDefault();commitRenameCompare('${esc(id)}',this.value);}else if(event.key==='Escape'){CMP.renamingId=null;renderComparePanel();}" onblur="commitRenameCompare('${esc(id)}',this.value)">`
        : `<span class="cmp-hnm" title="${esc(lbl)}" ${isBase ? "" : `ondblclick="event.stopPropagation();startRenameCompare('${esc(id)}')"`}>${warnIcon}${esc(lbl)}</span>`;
      return `<div class="cmp-hrow${isSel ? " on" : ""}${isRef ? " is-ref" : ""}${isOld ? " is-old" : ""}" onclick="selectCompareEntry('${esc(id)}')">
        <span class="cmp-hbar" style="width:${Math.min(100, dmg / maxDmg * 100).toFixed(1)}%"></span>
        <span class="cmp-hrk">${esc(rankLabel)}</span>${labelHtml}<span class="cmp-hdmg">${_cmpFmtNum(dmg)}</span><span class="cmp-hdel">${deltaCell}</span>
        <span class="cmp-hacts" onclick="event.stopPropagation()">
          ${!isOld ? `<button type="button" class="cmp-vs${isRef ? " on" : ""}" onclick="toggleCompareRef('${esc(id)}')" title="${isRef ? "Unpin reference (reset to Baseline)" : "Pin as delta reference (vs)"}">vs</button>` : ""}
          ${!isBase ? `<button type="button" class="cmp-ic" onclick="startRenameCompare('${esc(id)}')" title="Rename">${CMP_EDIT_SVG}</button><button type="button" class="cmp-ic" onclick="removeCompareEntry('${esc(id)}')" title="Remove">×</button>` : ""}
        </span></div>`;
    };

    const totalEntries = rankedActive.length + stale.length, needCollapse = totalEntries > CMP_PREVIEW_LIMIT, isExpanded = CMP.histExpanded || !needCollapse;
    const rowsHtml = [];
    if(baseData && active.length) rowsHtml.push(renderRow("__base__", "BASE", false));
    let hiddenCount = 0;
    if(isExpanded){
      rankedActive.forEach((e, idx) => rowsHtml.push(renderRow(e, `#${idx + 1}`, false)));
      if(stale.length){
        if(rowsHtml.length) rowsHtml.push(`<div class="cmp-hdiv">Previous rotation / settings (${stale.length})</div>`);
        stale.forEach(e => rowsHtml.push(renderRow(e, "—", true)));
      }
    } else {
      const shownIds = new Set(), picked = rankedActive.slice(0, CMP_PREVIEW_LIMIT).map((e, i) => [e, i]);
      picked.forEach(([e]) => shownIds.add(e.id));
      for(const mustId of [CMP.refId, CMP.selectedId]){
        if(!mustId || mustId === "__base__" || shownIds.has(mustId)) continue;
        const aIdx = rankedActive.findIndex(e => e.id === mustId);
        if(aIdx >= 0){ picked.push([rankedActive[aIdx], aIdx]); shownIds.add(mustId); }
      }
      picked.sort((a, b) => a[1] - b[1]).forEach(([e, idx]) => rowsHtml.push(renderRow(e, `#${idx + 1}`, false)));
      if(!picked.length && stale.length){
        rowsHtml.push(`<div class="cmp-hdiv">Previous rotation / settings (${stale.length})</div>`);
        stale.slice(0, CMP_PREVIEW_LIMIT).forEach(e => { rowsHtml.push(renderRow(e, "—", true)); shownIds.add(e.id); });
      }
      hiddenCount = Math.max(0, totalEntries - shownIds.size);
    }

    const moreBtnHtml = needCollapse ? `<button type="button" class="cmp-hmore" onclick="toggleCompareHistExpanded()">${isExpanded ? `Show top ${CMP_PREVIEW_LIMIT} ▴` : `Show all ${totalEntries} comparisons${hiddenCount ? ` (+${hiddenCount} more)` : ""} ▾`}</button>` : "";
    chunks.push(`<div class="cmp-hist"><div class="cmp-hhd"><span>Comparisons <small>(${CMP.entries.length})</small></span><span class="cmp-hbtns">
      <button type="button" onclick="openCompareMatrix()" title="Open wide side-by-side comparison matrix with Markdown &amp; CSV export">Expand ⤢</button>
      <button type="button" class="${stale.length ? "cmp-hl" : ""}" onclick="rerunCompareHistory()" ${CMP.busy ? "disabled" : ""} title="Re-run all ${CMP.entries.length} saved setups on the current rotation &amp; settings">Re-run${stale.length ? ` (${stale.length})` : " all"}</button>
      <button type="button" onclick="clearCompareHistory()" title="Clear comparison history">Clear</button>
    </span></div><div class="cmp-hlist${isExpanded && needCollapse ? " is-exp" : ""}">${rowsHtml.join("")}</div>${moreBtnHtml}</div>`);

    const selEntry = CMP.selectedId === "__base__" ? "__base__" : (CMP.entries.find(e => e.id === CMP.selectedId) || CMP.entries[0]);
    if(selEntry){
      const sameRotRef = selEntry !== "__base__" && refEntry && refEntry.rotKey === selEntry.rotKey;
      const detailRef = selEntry === "__base__" ? baseData : (sameRotRef ? refEntry.variant : _cmpBaseOf(selEntry));
      chunks.push(_renderCompareDetail(selEntry, detailRef, sameRotRef ? (refEntry.customLabel || refEntry.label) : "Baseline"));
    }
  }
  if(CMP.lastSubstat) chunks.push(_renderSubstatCard(CMP.lastSubstat));
  out.innerHTML = chunks.join("");
}

function _renderSubstatCard(j){
  const list = Array.isArray(j.ranked) ? j.ranked : [];
  const active = list.filter(x => Math.abs(Number(x.delta) || 0) > 1e-4), inert = active.length ? list.filter(x => Math.abs(Number(x.delta) || 0) <= 1e-4) : [];
  const shown = active.length ? active : list, topDelta = Math.max(0.001, ...shown.map(x => Math.max(0, Number(x.delta) || 0)));
  const rows = shown.map((x, idx) => {
    const d = Number(x.delta) || 0, rel = d > 0 && topDelta > 0.01 ? Math.round(d / topDelta * 100) : 0;
    const wi = x.inexact ? `<span class="cmp-approx" title="This substat roll did not replay 100% identically to baseline">${CMP_WARN_SVG}</span>` : "";
    return `<div class="cmp-subr ${idx === 0 && d > 0 ? "is-best" : ""}"><span class="cmp-bar" style="width:${d > 0 ? Math.min(100, d / topDelta * 100).toFixed(1) : "0"}%"></span>`
      + `<span class="sr-rk">${idx + 1}</span><span class="sr-nm">${wi}${esc(x.label)}</span><span class="sr-rel">${d > 0 ? `${rel}%` : "—"}</span>${_cmpFmtDelta(d, x.delta_pct)}</div>`;
  }).join("");
  const inexRolls = Array.isArray(j.inexact_rolls) ? j.inexact_rolls : [];
  const subWarn = (j.baseline_inexact || inexRolls.length)
    ? `<div class="cmp-warn cmp-inexact" role="alert"><div class="cmp-inexact-h">${CMP_WARN_SVG}<b>Not 100% exact</b></div><div class="cmp-inexact-r">${esc([j.baseline_inexact ? "Baseline replay was approximate" : "", inexRolls.length ? `Replay diverged on: ${inexRolls.join(", ")}` : ""].filter(Boolean).join(" · "))}</div></div>`
    : "";
  return `<div class="cmp-card"><div class="cmp-tags" style="align-items:center"><span>${esc(j.member_name)} · +1 Substat Roll</span><span>${esc(CMP_MODE_LABEL[j.crit_mode] || j.crit_mode)}</span><span>Base ${_cmpFmtNum(j.baseline_damage)}</span>`
    + `<button type="button" class="cmp-ic" style="margin-left:auto" onclick="CMP.lastSubstat=null;renderComparePanel()" title="Close substat ranking">×</button></div>`
    + `${subWarn}<div class="cmp-sublist">${rows}</div>${inert.length ? `<div class="cmp-note">No effect on this rotation: ${esc(inert.map(x => x.label).join(" · "))}</div>` : ""}`
    + `<div class="cmp-note">Each row adds +1 Legendary max Memory Fragment roll; % compares against the top gain (100%).</div></div>`;
}

async function runSubstatRank(){
  const acts = _cmpRequireActs("Play at least one card first so +1 substat rolls can be ranked on your rotation."); if(!acts) return;
  const {idx: slot_index, mName} = _cmpSlotCtx(), crit_mode = _cmpCritMode(), infinite_hp = _cmpInfHp();
  const nRolls = (typeof LIM === "function" && LIM().substat_rolls) || 8;
  CMP.statusMsg = null;
  const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
  _cmpSetBusy(true, `Ranking ${nRolls} substat rolls for ${mName} (${(nRolls + 1) * (crit_mode === "expected" ? 2 : 1)} VM runs)…`, ac);
  try{
    const j = await _cmpPost("api/compare_rotation/substats", {slot_index, actions: acts, crit_mode, infinite_hp}, ac);
    CMP.lastSubstat = {...j, member_name: j.member_name || mName};
  }catch(e){ if(e?.name !== "AbortError") CMP.statusMsg = {kind: "err", text: "Substat ranking failed: " + (e.message || String(e))}; }
  finally{ _cmpSetBusy(false); }
}

// ---- Batch Sweep / Custom Queue Drawer ----
function toggleCompareBatch(){
  CMP.batchOpen = !CMP.batchOpen;
  if($("#cmpBatch")) $("#cmpBatch").hidden = !CMP.batchOpen;
  const btn = $("#cmpBatchToggle");
  if(btn){ btn.textContent = CMP.batchOpen ? "Batch ▴" : "Batch ▾"; btn.classList.toggle("on", CMP.batchOpen); }
  if(CMP.batchOpen) renderCompareBatch();
}
const setCompareBatchTab = tab => { CMP.batchTab = tab; renderCompareBatch(); };
const toggleBatchEgo = e => { if(CMP.egoSel.has(e)) CMP.egoSel.delete(e); else CMP.egoSel.add(e); renderCompareBatch(); };
const presetBatchEgo = arr => { CMP.egoSel = new Set(arr); renderCompareBatch(); };
const toggleBatchPartner = (id, on) => { if(on) CMP.partSel.add(id); else CMP.partSel.delete(id); renderCompareBatch(); };
function selectAllBatchPartners(on){
  for(const p of _cmpBatchPartnersForSlot().list) if(on) CMP.partSel.add(p.id); else CMP.partSel.delete(p.id);
  renderCompareBatch();
}

function _cmpBatchPartnersForSlot(){
  const {idx, t} = _cmpSlotCtx(), cMeta = _cmpCharMeta(t.char_id), q = String(CMP.partFilter || "").trim().toLowerCase();
  const list = (typeof META === "object" && META?.partners || []).filter(p =>
    (!CMP.partMatchOnly || !cMeta || !p.class || p.class === cMeta.cls)
    && (!q || `${p.name || ""} ${p.rarity || ""} ${p.class_name || p.class || ""}`.toLowerCase().includes(q))
  ).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  return {list, cMeta, t, idx};
}
const _cmpBatchPartnerListHtml = (list, cMeta) => list.length ? list.map(p => {
  const on = CMP.partSel.has(p.id), mis = cMeta && p.class && p.class !== cMeta.cls;
  return `<label class="cmp-bpitem${on ? " on" : ""}" title="${esc(p.name)} · ${esc(p.rarity || "")}${p.class ? " · " + esc(p.class_name || p.class) : ""}">`
    + `<input type="checkbox" ${on ? "checked" : ""} onchange="toggleBatchPartner('${esc(p.id)}', this.checked)">`
    + `<span class="cmp-bpn">${esc(p.name)}</span><small>${esc(p.rarity || "")}${mis ? ` <em class="cmp-mis" title="Class mismatch">!</em>` : ""}</small></label>`;
}).join("") : `<div class="mut" style="font-size:11px;padding:6px">No partners match filter.</div>`;

function onBatchPartnerFilter(val){
  CMP.partFilter = val;
  const {list, cMeta} = _cmpBatchPartnersForSlot();
  if($("#cmpBatchPList")) $("#cmpBatchPList").innerHTML = _cmpBatchPartnerListHtml(list, cMeta);
  const selCount = [...CMP.partSel].filter(id => list.some(p => p.id === id)).length + (CMP.partIncNone ? 1 : 0);
  const runBtn = $("#cmpBatchPRun");
  if(runBtn){ runBtn.textContent = `Run Sweep (${selCount})`; runBtn.disabled = CMP.busy || !selCount; }
}

function onBatchPartnerFilterKey(ev){
  if(ev.key === "Escape" && CMP.partFilter){ ev.preventDefault(); ev.stopPropagation(); onBatchPartnerFilter(""); const inp = $("#cmpPartFilter"); if(inp) inp.value = ""; }
  else if(ev.key === "Enter"){
    const {list} = _cmpBatchPartnersForSlot();
    if(list.length === 1){
      ev.preventDefault();
      const id = list[0].id;
      toggleBatchPartner(id, !CMP.partSel.has(id));
      const inp = $("#cmpPartFilter");
      if(inp){ inp.focus({preventScroll: true}); const n = inp.value.length; inp.setSelectionRange(n, n); }
    }
  }
}

function renderCompareBatch(){
  const box = $("#cmpBatch"); if(!box || !CMP.batchOpen) return;
  const {idx, mName} = _cmpSlotCtx();
  let body = "";
  if(CMP.batchTab === "ego"){
    const limMax = (typeof LIM === "function" ? LIM().limit : 6) ?? 6;
    const chips = Array.from({length: limMax + 1}, (_, e) => `<button type="button" class="sx-chip${CMP.egoSel.has(e) ? " on" : ""}" onclick="toggleBatchEgo(${e})">E${e}</button>`).join("");
    body = `<div class="cmp-bnote">Sweep Ego Manifestation for <b>${esc(mName)}</b> (baseline runs once):</div><div class="cmp-bchips">${chips}</div>`
      + `<div class="cmp-bfoot"><span class="cmp-bquick"><button type="button" onclick="presetBatchEgo([0,1,2,3,4,5,6])">All</button><button type="button" onclick="presetBatchEgo([0,2,4,6])">E0/2/4/6</button></span>`
      + `<button type="button" class="primary" data-run="1" ${CMP.busy || !CMP.egoSel.size ? "disabled" : ""} onclick="runBatchEgoSweep()">Run Ego Sweep (${CMP.egoSel.size})</button></div>`;
  } else if(CMP.batchTab === "partner"){
    const {list, cMeta, t} = _cmpBatchPartnersForSlot(), seedKey = `${idx}|${t.char_id || ""}`;
    if(CMP.partSeedSlotKey !== seedKey){ CMP.partSeedSlotKey = seedKey; CMP.partSel = new Set(list.slice(0, 8).map(p => p.id)); }
    const selCount = [...CMP.partSel].filter(id => list.some(p => p.id === id)).length + (CMP.partIncNone ? 1 : 0);
    body = `<div class="cmp-bprow"><input id="cmpPartFilter" type="search" placeholder="Filter partners…" value="${esc(CMP.partFilter)}" oninput="onBatchPartnerFilter(this.value)" onkeydown="onBatchPartnerFilterKey(event)">`
      + `<label class="cmp-chk-inline"><input type="checkbox" ${CMP.partMatchOnly ? "checked" : ""} onchange="CMP.partMatchOnly=this.checked;renderCompareBatch()"><span>Matching class</span></label></div>`
      + `<div class="cmp-bprow2"><label class="cmp-chk-inline"><input type="checkbox" ${CMP.partIncNone ? "checked" : ""} onchange="CMP.partIncNone=this.checked;renderCompareBatch()"><span>+ No partner</span></label>`
      + `<label class="cmp-bpmini"><span>Lv</span><input type="number" min="1" max="80" placeholder="60" value="${esc(CMP.partLv)}" oninput="CMP.partLv=this.value"></label>`
      + `<label class="cmp-bpmini"><span>Ego</span><input type="number" min="0" max="4" placeholder="auto" value="${esc(CMP.partLim)}" oninput="CMP.partLim=this.value" title="Blank = rarity default (SSR E0, SR/R E4)"></label>`
      + `<span class="cmp-bquick" style="margin-left:auto"><button type="button" onclick="selectAllBatchPartners(true)">All</button><button type="button" onclick="selectAllBatchPartners(false)">None</button></span></div>`
      + `<div id="cmpBatchPList" class="cmp-bplist">${_cmpBatchPartnerListHtml(list, cMeta)}</div>`
      + `<div class="cmp-bfoot"><span class="mut" style="font-size:10.5px">Blank Ego uses rarity defaults (SSR E0 · SR/R E4)</span>`
      + `<button id="cmpBatchPRun" type="button" class="primary" data-run="1" ${CMP.busy || !selCount ? "disabled" : ""} onclick="runBatchPartnerSweep()">Run Sweep (${selCount})</button></div>`;
  } else {
    const qHtml = CMP.queue.length
      ? `<div class="cmp-bqlist">${CMP.queue.map((q, i) => `<div class="cmp-bqitem"><span>${esc(q.label)}</span><button type="button" class="cmp-ic" onclick="CMP.queue.splice(${i},1);renderCompareBatch()" title="Remove">×</button></div>`).join("")}</div>`
      : `<div class="mut" style="font-size:11px;padding:4px 0">Stage Quick overrides or Team Tab builds, then run them all in one batch.</div>`;
    body = `<div class="cmp-bquick" style="display:flex;gap:5px"><button type="button" onclick="stageQuickToQueue()">+ Stage Quick</button><button type="button" onclick="stageTeamToQueue()">+ Stage Team Tab</button>`
      + `${CMP.queue.length ? `<button type="button" style="margin-left:auto" onclick="CMP.queue=[];renderCompareBatch()">Clear</button>` : ""}</div>${qHtml}`
      + `<div class="cmp-bfoot"><span class="mut" style="font-size:10.5px">${CMP.queue.length} queued</span>`
      + `<button type="button" class="primary" data-run="1" ${CMP.busy || !CMP.queue.length ? "disabled" : ""} onclick="runBatchQueue()">Run Queue (${CMP.queue.length})</button></div>`;
  }
  box.innerHTML = `<div class="cmp-btabs">${[["ego", "Ego Sweep"], ["partner", "Partner Sweep"], ["queue", `Queue${CMP.queue.length ? ` (${CMP.queue.length})` : ""}`]].map(([k, l]) =>
    `<button type="button" class="sx-chip${CMP.batchTab === k ? " on" : ""}" onclick="setCompareBatchTab('${k}')">${l}</button>`).join("")}</div>${body}`;
}

async function runBatchEgoSweep(){
  if(!S) return;
  const {idx: slot, baseTeam, mName, isPreset} = _cmpSlotCtx();
  if(isPreset) return _cmpFail("warn", "Ego Sweep uses your team — disable Preset team or use Compare Team Tab.");
  const levels = [...CMP.egoSel].sort((a, b) => a - b);
  if(!baseTeam[slot] || !levels.length) return;
  await _runCompareBatchItems(levels.map(e => {
    const vt = structuredClone(baseTeam); vt[slot].limit = e;
    return {label: `${mName}: E${e}`, mode: "batch", variantConfig: {team: vt}};
  }), `Ego sweep (${mName} E${levels[0]}–E${levels[levels.length - 1]})`);
}

async function runBatchPartnerSweep(){
  if(!S) return;
  const {baseTeam, mName, isPreset} = _cmpSlotCtx(), {list, idx} = _cmpBatchPartnersForSlot();
  if(isPreset) return _cmpFail("warn", "Partner Sweep uses your team — disable Preset team or use Compare Team Tab.");
  if(!baseTeam[idx]) return;
  const lims = typeof LIM === "function" ? LIM() : {partner_level: 60, partner_limit: 4};
  const maxPlv = lims.partner_level || 60, maxPlim = lims.partner_limit || 4, baseP = _cmpPartnerOf(baseTeam[idx]);
  const lvIn = String(CMP.partLv || "").trim(), limIn = String(CMP.partLim || "").trim(), items = [];
  const mkTeam = pObj => { const vt = structuredClone(baseTeam); vt[idx].partner = pObj; delete vt[idx].partner_level; delete vt[idx].partner_limit; return {team: vt}; };
  if(CMP.partIncNone) items.push({label: `${mName}: No partner`, mode: "batch", variantConfig: mkTeam(null)});
  for(const p of list){
    if(!CMP.partSel.has(p.id)) continue;
    const pLv = lvIn !== "" && Number.isFinite(+lvIn) ? Math.max(1, Math.min(maxPlv, Math.round(+lvIn))) : (baseP.id ? baseP.level : maxPlv);
    const pLim = limIn !== "" && Number.isFinite(+limIn) ? Math.max(0, Math.min(maxPlim, Math.round(+limIn))) : _cmpResolvePartnerLimit("", p.id, null);
    items.push({label: `${mName}: ${p.name} E${pLim}`, mode: "batch", variantConfig: mkTeam({id: p.id, level: pLv, limit: pLim})});
  }
  if(items.length) await _runCompareBatchItems(items, `Partner sweep (${items.length} builds)`);
}

function stageQuickToQueue(){
  if(!S) return;
  const built = _cmpBuildQuickVariant(_cmpSlotCtx().baseTeam);
  if(built.error) return _cmpFail("warn", built.error);
  CMP.queue.push({label: built.label, mode: "batch", variantConfig: {team: built.varTeam}}); renderCompareBatch();
}
function stageTeamToQueue(){
  if(!S) return;
  const {baseTeam, isPreset} = _cmpSlotCtx(), varTeam = structuredClone(team || baseTeam);
  CMP.queue.push({label: isPreset ? "Team tab vs preset" : summarizeTeamDiff(baseTeam, varTeam), mode: "batch", variantConfig: isPreset ? {team: varTeam, preset: false} : {team: varTeam}});
  renderCompareBatch();
}
const runBatchQueue = () => CMP.queue.length ? _runCompareBatchItems(CMP.queue.slice(), `Running queue (${CMP.queue.length} builds)`) : null;

// ---- Wide Side-by-Side Comparison Matrix Dialog ----
let _lastMatrixRows = null;
function _buildMatrixData(){
  const curRotKey = _cmpRotKey(S), active = CMP.entries.filter(e => e.rotKey === curRotKey), useList = active.length ? active : CMP.entries;
  const baseData = active.length ? _cmpActiveBaseline(curRotKey) : _cmpBaseOf(useList[0]);
  const refEntry = (CMP.refId && CMP.refId !== "__base__") ? useList.find(e => e.id === CMP.refId) : null;
  const refData = refEntry ? refEntry.variant : baseData;
  const refDmg = Number(refData?.total_damage || 0);
  const critMode = useList[0]?.critMode || _cmpCritMode(), memberSet = new Set();
  const collect = d => { for(const k of Object.keys(d?.by_member || {})) memberSet.add(k); };
  collect(baseData); useList.forEach(e => collect(e.variant));
  const rows = baseData ? [{rank: "BASE", label: "Baseline", isBase: true, isRef: !refEntry, data: baseData, entry: "__base__"}] : [];
  useList.slice().sort((a, b) => Number(b.variant?.total_damage || 0) - Number(a.variant?.total_damage || 0)).forEach((e, idx) =>
    rows.push({rank: `#${idx + 1}`, label: e.customLabel || e.label, isBase: false, isRef: refEntry && refEntry.id === e.id, data: e.variant, entry: e}));
  const showKillTurn = rows.some(r => r.data?.kill_turn != null);
  return {rows, memNames: [...memberSet], refData, refDmg, refName: refEntry ? (refEntry.customLabel || refEntry.label) : "Baseline", critMode, showCritRange: critMode === "expected", showKillTurn, isStaleFallback: !active.length && CMP.entries.length > 0, actionsCount: useList[0]?.actionsCount ?? 0};
}

const _cmpAlignTxt = d => !d?.alignment || d.alignment.mode === "exact" ? "Exact" : `${d.alignment.mode[0].toUpperCase() + d.alignment.mode.slice(1)} (${d.orig_matched ?? d.actions_run}/${d.orig_total ?? "?"})`;

function openCompareMatrix(){
  const dlg = $("#cmpMatrixDlg"), body = $("#cmpMatrixBody");
  if(!dlg || !body || !CMP.entries.length) return;
  const mx = _lastMatrixRows = _buildMatrixData(), modeLbl = CMP_MODE_LABEL[mx.critMode] || mx.critMode;
  if($("#cmpMatrixTitle")) $("#cmpMatrixTitle").textContent = `Compare Matrix — ${mx.rows.length} setups · ${modeLbl} · ${mx.actionsCount} actions`;
  if($("#cmpMatrixMsg")) $("#cmpMatrixMsg").textContent = mx.isStaleFallback ? "Showing previous rotation runs" : "";
  const bestDmg = Math.max(0, ...mx.rows.map(r => Number(r.data?.total_damage || 0)));
  const headCols = ["<th>#</th>", "<th>Setup</th>", `<th class="n">${esc(modeLbl)}</th>`, `<th class="n">Δ vs ${esc(mx.refName)}</th>`,
    ...(mx.showCritRange ? [`<th class="n">Non-Crit</th>`, `<th class="n">All-Crit</th>`] : []),
    ...mx.memNames.map(n => `<th class="n">${esc(n)}</th>`),
    ...(mx.showKillTurn ? [`<th class="n" title="Turn the fight was cleared (— if enemies were not defeated)">Kill T</th>`] : []),
    `<th>Alignment</th>`].join("");
  const bodyRows = mx.rows.map(r => {
    const d = r.data || {}, tot = Number(d.total_damage || 0);
    const deltaHtml = r.isRef ? `<span class="cmp-ref-pill">REF</span>` : _cmpFmtDelta(tot - mx.refDmg, mx.refDmg > 0 ? (tot - mx.refDmg) / mx.refDmg * 100 : 0, mx.refDmg <= 1e-4 && tot > 1e-4);
    const alignTxt = _cmpAlignTxt(d);
    const inx = r.isBase ? _cmpInexactInfo("__base__", d, "Baseline") : _cmpInexactInfo(r.entry, r.isRef ? null : mx.refData, mx.refName);
    const alignCell = inx && !inx.exact
      ? `<span class="cmp-mx-warn" title="${esc(inx.shortTip)}">${CMP_WARN_SVG} ${esc(inx.headTag || alignTxt)}</span>`
      : esc(alignTxt);
    return `<tr class="${r.isBase ? "is-base" : ""}${r.isRef ? " is-ref" : ""}${tot > 0 && Math.abs(tot - bestDmg) < 0.05 ? " is-best" : ""}">`
      + `<td class="mono">${esc(r.rank)}</td><td>${esc(r.label)}</td><td class="n"><b>${_cmpFmtNum(tot)}</b></td><td class="n">${deltaHtml}</td>`
      + (mx.showCritRange ? `<td class="n">${_cmpFmtNum(d.non_crit_damage)}</td><td class="n">${_cmpFmtNum(d.all_crit_damage)}</td>` : "")
      + mx.memNames.map(nm => `<td class="n">${_cmpFmtNum(d.by_member?.[nm] || 0)}</td>`).join("")
      + (mx.showKillTurn ? `<td class="n">${d.kill_turn ? `T${d.kill_turn}` : "—"}</td>` : "") + `<td>${alignCell}</td></tr>`;
  }).join("");
  body.innerHTML = `<table class="cmp-mx-tbl"><thead><tr>${headCols}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  if(!dlg.open) dlg.showModal();
}

function _matrixTableArrays(mx){
  const headers = ["Rank", "Setup", CMP_MODE_LABEL[mx.critMode] || mx.critMode, `Delta vs ${mx.refName}`, "Delta %", ...(mx.showCritRange ? ["Non-Crit", "All-Crit"] : []), ...mx.memNames, ...(mx.showKillTurn ? ["Kill Turn"] : []), "Alignment"];
  const rows = mx.rows.map(r => {
    const d = r.data || {}, tot = Number(d.total_damage || 0), diff = tot - mx.refDmg, pct = mx.refDmg > 0 ? diff / mx.refDmg * 100 : 0;
    return [r.rank, r.label, String(Math.round(tot)), r.isRef ? "REF" : `${diff > 0 ? "+" : ""}${Math.round(diff)}`, r.isRef ? "0.00%" : `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`,
      ...(mx.showCritRange ? [String(Math.round(Number(d.non_crit_damage || 0))), String(Math.round(Number(d.all_crit_damage || 0)))] : []),
      ...mx.memNames.map(nm => String(Math.round(Number(d.by_member?.[nm] || 0)))), ...(mx.showKillTurn ? [d.kill_turn ? `T${d.kill_turn}` : "—"] : []), _cmpAlignTxt(d)];
  });
  return {headers, rows};
}

function copyCompareMatrixMd(){
  const {headers, rows} = _matrixTableArrays(_lastMatrixRows || _buildMatrixData()), escMd = s => String(s ?? "").replace(/\|/g, "\\|");
  const md = [`| ${headers.map(escMd).join(" | ")} |`, `| ${headers.map((_, i) => (i >= 2 && i < headers.length - 1 ? "---:" : "---")).join(" | ")} |`, ...rows.map(r => `| ${r.map(escMd).join(" | ")} |`)].join("\n");
  ioCopyFrom(md, $("#cmpMatrixMsg"), "Copied Markdown.");
}

function downloadCompareMatrixCsv(){
  const {headers, rows} = _matrixTableArrays(_lastMatrixRows || _buildMatrixData());
  const escCsv = s => { const v = String(s ?? ""); return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  ioDownloadText([headers, ...rows].map(r => r.map(escCsv).join(",")).join("\n") + "\n", `czn-compare-matrix-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
  const msg = $("#cmpMatrixMsg"); if(msg){ msg.style.color = "#87e0a8"; msg.textContent = "Downloaded .csv."; }
}
