"use strict";
const CMP_MODE_LABEL = {expected: "Expected crit", always: "Always crit", never: "Never crit", random: "Locked RNG"};
const _cmpVmLabel = () => window.__cznLiveBuild ? `Build ${window.__cznLiveBuild} VM` : "live VM";
// Replay JSON import & Same-Rotation Build Damage Comparator (local VM engine).
async function importReplay(){
  const raw = prompt("Paste Replay JSON ({config, actions}):");
  if(!raw) return;
  try{
    const parsed = JSON.parse(raw);
    const r = await fetch("api/replay/import", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(parsed)});
    if(!r.ok){ const e = await r.json().catch(() => ({})); alert("Import failed: " + (e.detail || e.error || r.status)); return; }
    const j = await r.json();
    lastLog = 0; render(j, false, true); await buildScene(); refreshSceneUI(S);
  }catch(e){ alert("Invalid Replay JSON: " + e.message); }
}

function syncCompareUI(s){
  if(!s) return;
  const selEl = $("#cmpSlot");
  if(selEl){
    const cur = selEl.value;
    const mems = s.members || [];
    selEl.innerHTML = mems.map((m, idx) => `<option value="${idx}">${esc(m.name)} (E${m.limit ?? 0})</option>`).join("");
    if(cur !== "" && Number(cur) >= 0 && Number(cur) < mems.length) selEl.value = cur;
    updateComparePlaceholders(s);
  }
  const meta = $("#cmpRotMeta");
  if(meta){
    const acts = (s.replay && Array.isArray(s.replay.actions)) ? s.replay.actions : [];
    const dealt = Number((s.totals && s.totals.dealt) || 0);
    meta.innerHTML = acts.length
      ? `<span>${acts.length} recorded action${acts.length === 1 ? "" : "s"}</span><span class="sep">·</span><span>T${s.turn || 1}</span><span class="sep">·</span><span>${Math.round(dealt).toLocaleString("en-US")} dmg</span>`
      : `<span class="mut">No actions recorded yet — play cards on the board to build a rotation.</span>`;
  }
}

function updateComparePlaceholders(s){
  const st = s || S;
  if(!st) return;
  const idx = +((($("#cmpSlot") && $("#cmpSlot").value) || 0));
  const cfgTeam = (st.replay && st.replay.config && st.replay.config.team) || team || [];
  const t = cfgTeam[idx] || {};
  const setPh = (id, v) => { const el = $(id); if(el) el.placeholder = v != null ? String(v) : "keep"; };
  setPh("#cmpLv", t.level);
  setPh("#cmpLim", t.limit != null ? t.limit : 0);
  const pObj = (t.partner && typeof t.partner === "object" && t.partner.id) ? t.partner : null;
  const pStr = (typeof t.partner === "string" && t.partner.trim()) ? t.partner.trim() : null;
  const hasPartner = !!(pObj || pStr);
  const plvEl = $("#cmpPLv"), plimEl = $("#cmpPLim");
  if(plvEl){
    plvEl.disabled = !hasPartner;
    if(!hasPartner){ plvEl.value = ""; plvEl.placeholder = "none"; }
    else setPh("#cmpPLv", pObj && pObj.level != null ? pObj.level : (t.partner_level != null ? t.partner_level : 60));
  }
  if(plimEl){
    plimEl.disabled = !hasPartner;
    if(!hasPartner){ plimEl.value = ""; plimEl.placeholder = "none"; }
    else setPh("#cmpPLim", pObj && pObj.limit != null ? pObj.limit : (t.partner_limit != null ? t.partner_limit : 0));
  }
}

function resetCompareInputs(){
  for(const id of ["#cmpLv", "#cmpLim", "#cmpPLv", "#cmpPLim"]){
    const el = $(id); if(el) el.value = "";
  }
  const out = $("#cmpOut");
  if(out) out.innerHTML = "";
}

function _cmpSetBusy(busy, msg){
  for(const el of document.querySelectorAll("#t-compare .cmp-acts button")) el.disabled = !!busy;
  const out = $("#cmpOut");
  if(out && busy){
    out.innerHTML = `<div class="cmp-loading"><span class="cmp-spin"></span>${esc(msg || `Simulating rotation in ${_cmpVmLabel()}…`)}</div>`;
  }
}

function _cmpFmtNum(v){
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "0";
}

function _cmpFmtDelta(d, pct, isNew){
  const dn = Number(d) || 0, pn = Number(pct) || 0;
  const sgn = dn > 0.05 ? "+" : "";
  const cls = dn > 0.05 ? "up" : dn < -0.05 ? "dn" : "flat";
  const pctTag = isNew ? "new" : `${pn > 0.005 ? "+" : ""}${(Math.abs(pn) < 0.005 ? 0 : pn).toFixed(2)}%`;
  const mag = Math.abs(dn);
  const numStr = mag < 0.05 ? "0" : mag < 10 ? dn.toFixed(1) : Math.round(dn).toLocaleString("en-US");
  return `<span class="cmp-d ${cls}">${sgn}${numStr} <small>(${pctTag})</small></span>`;
}

async function runCompareRotation(useSetupTab){
  const out = $("#cmpOut"); if(!out || !S) return;
  const acts = (S.replay && Array.isArray(S.replay.actions)) ? S.replay.actions : [];
  if(!acts.length){
    out.innerHTML = `<div class="cmp-empty">Play at least one card first so there is a rotation to replay and compare.</div>`;
    return;
  }
  const slot = +($("#cmpSlot").value || 0);
  const crit_mode = ($("#cmpCrit") && $("#cmpCrit").value) || "expected";
  const infinite_hp = !!($("#cmpInf") && $("#cmpInf").checked);
  const lv = ($("#cmpLv") ? $("#cmpLv").value : "").trim();
  const lim = ($("#cmpLim") ? $("#cmpLim").value : "").trim();
  const plv = ($("#cmpPLv") ? $("#cmpPLv").value : "").trim();
  const plim = ($("#cmpPLim") ? $("#cmpPLim").value : "").trim();
  const isPresetBattle = !!(S.replay && S.replay.config && S.replay.config.preset);
  if(isPresetBattle && !useSetupTab){
    out.innerHTML = `<div class="cmp-warn">This battle uses a fixed stage preset team — use <b>Compare vs Team tab</b> to compare your own team against the preset.</div>`;
    return;
  }
  const baseTeam = (S.replay && S.replay.config && S.replay.config.team) || team || [];
  const varTeam = JSON.parse(JSON.stringify(useSetupTab ? (team || baseTeam) : baseTeam));
  const changes = [];
  if(!useSetupTab && varTeam[slot]){
    const mName = (S.members && S.members[slot] && S.members[slot].name) || `Slot ${slot + 1}`;
    if(lv !== "" && Number.isFinite(+lv)){ const maxLv = typeof LIM === "function" ? (LIM().level || 60) : 60; varTeam[slot].level = Math.max(1, Math.min(maxLv, Math.round(+lv))); changes.push(`${mName} Lv ${varTeam[slot].level}`); }
    if(lim !== "" && Number.isFinite(+lim)){ varTeam[slot].limit = Math.max(0, Math.min(6, Math.round(+lim))); changes.push(`E${varTeam[slot].limit}`); }
    if(plv !== "" || plim !== ""){
      const curP = varTeam[slot].partner;
      let pNext = null;
      if(curP && typeof curP === "object" && curP.id){
        pNext = {...curP};
      } else if(typeof curP === "string" && curP.trim()){
        const curPlv = varTeam[slot].partner_level != null && Number.isFinite(+varTeam[slot].partner_level) ? +varTeam[slot].partner_level : 60;
        const curPlim = varTeam[slot].partner_limit != null && Number.isFinite(+varTeam[slot].partner_limit) ? +varTeam[slot].partner_limit : 0;
        pNext = {id: curP.trim(), level: curPlv, limit: curPlim};
      }
      if(pNext){
        if(plv !== "" && Number.isFinite(+plv)){ const maxPlv = typeof LIM === "function" ? (LIM().partner_level || 60) : 60; pNext.level = Math.max(1, Math.min(maxPlv, Math.round(+plv))); changes.push(`P.Lv ${pNext.level}`); }
        if(plim !== "" && Number.isFinite(+plim)){ pNext.limit = Math.max(0, Math.min(4, Math.round(+plim))); changes.push(`P.E${pNext.limit}`); }
        varTeam[slot].partner = pNext;
      } else {
        out.innerHTML = `<div class="cmp-warn">${esc(mName)} has no partner equipped — equip a partner in the Team tab first to compare partner level/ego.</div>`;
        return;
      }
      delete varTeam[slot].partner_level;
      delete varTeam[slot].partner_limit;
    }
  } else if(useSetupTab){
    changes.push("Team tab build");
  }

  _cmpSetBusy(true, useSetupTab ? `Replaying Team tab build in ${_cmpVmLabel()}…` : `Replaying variant in ${_cmpVmLabel()}…`);
  try{
    const r = await fetch("api/compare_rotation", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({variant_config: isPresetBattle ? {team: varTeam, preset: false} : {team: varTeam}, actions: acts, crit_mode, infinite_hp})
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok){
      out.innerHTML = `<div class="cmp-err">Compare failed: ${esc(j.detail || j.error || String(r.status))}</div>`;
      return;
    }
    const bTot = Number(j.baseline?.total_damage || 0);
    const vTot = Number(j.variant?.total_damage || 0);
    const delta = j.delta != null ? Number(j.delta) : (vTot - bTot);
    const dpct = Number(j.delta_pct || 0);
    const dpctShow = Math.abs(dpct) < 0.005 ? 0 : dpct;
    const isNewTot = bTot <= 1e-4 && vTot > 1e-4;
    const dCls = delta > 0.05 ? "up" : delta < -0.05 ? "dn" : "flat";
    const sgn = delta > 0.05 ? "+" : "";
    const psgn = dpctShow > 0 ? "+" : "";
    const pctStr = isNewTot ? "new" : `${psgn}${dpctShow.toFixed(2)}%`;
    const deltaStr = Math.abs(delta) < 0.05 ? "0" : (Math.abs(delta) < 10 ? delta.toFixed(1) : _cmpFmtNum(delta));
    const modeLabel = CMP_MODE_LABEL[j.crit_mode] || j.crit_mode;
    const nActs = j.actions_count ?? acts.length;
    const tagLine = [changes.length ? changes.join(" · ") : "Identical config", modeLabel, `${nActs} action${nActs === 1 ? "" : "s"}`];
    if(j.infinite_hp) tagLine.push("Inf HP");
    if(j.baseline?.kill_turn || j.variant?.kill_turn){
      tagLine.push(`Kill T${j.baseline?.kill_turn ?? "—"} → T${j.variant?.kill_turn ?? "—"}`);
    }

    const memEntries = Object.entries(j.by_member_diff || {}).sort((a, b) => Math.abs(b[1].delta || 0) - Math.abs(a[1].delta || 0));
    const maxMem = Math.max(1, ...memEntries.map(([, d]) => Math.max(Number(d.base ?? d.baseline ?? 0), Number(d.variant ?? 0))));
    const memHtml = memEntries.length ? `<div class="cmp-sec"><h5>By combatant</h5>${memEntries.map(([name, d]) => {
      const bv = Number(d.base ?? d.baseline ?? 0);
      const vv = Number(d.variant ?? 0);
      const bw = Math.min(100, (bv / maxMem) * 100).toFixed(1);
      const vw = Math.min(100, (vv / maxMem) * 100).toFixed(1);
      const barCls = (d.delta || 0) > 0.05 ? "up" : (d.delta || 0) < -0.05 ? "dn" : "flat";
      return `<div class="cmp-row">
        <div class="cmp-rh"><span class="cmp-rn">${esc(name)}</span><span class="cmp-rv">${_cmpFmtNum(bv)} → <b>${_cmpFmtNum(vv)}</b></span>${_cmpFmtDelta(d.delta, d.delta_pct, bv <= 1e-4 && vv > 1e-4)}</div>
        <div class="cmp-bars"><i class="b-base" style="width:${bw}%"></i><i class="b-var ${barCls}" style="width:${vw}%"></i></div>
      </div>`;
    }).join("")}</div>` : "";

    const cardEntries = Object.entries(j.by_card_diff || {})
      .filter(([, d]) => Math.max(Number(d.base ?? d.baseline ?? 0), Number(d.variant ?? 0)) > 0)
      .sort((a, b) => Math.abs(b[1].delta || 0) - Math.abs(a[1].delta || 0) || Number(b[1].variant || 0) - Number(a[1].variant || 0));
    const cardHtml = cardEntries.length ? `<details class="cmp-det" open><summary>By card <span>${cardEntries.length}</span></summary>
      <div class="cmp-ctbl">${cardEntries.map(([name, d]) => {
        const bv = Number(d.base ?? d.baseline ?? 0);
        const vv = Number(d.variant ?? 0);
        return `<div class="cmp-cr"><span class="cn" title="${esc(name)}">${esc(name)}</span><span class="cv">${_cmpFmtNum(bv)} → ${_cmpFmtNum(vv)}</span>${_cmpFmtDelta(d.delta, d.delta_pct, bv <= 1e-4 && vv > 1e-4)}</div>`;
      }).join("")}</div></details>` : "";

    const divs = Array.isArray(j.divergences) ? j.divergences : [];
    const bDivs = Array.isArray(j.baseline_divergences) ? j.baseline_divergences : [];
    const divKey = (d) => `${d.index ?? d.step ?? ""}|${d.reason || d.error || ""}`;
    const bDivKeys = new Set(bDivs.map(divKey));
    const varOnlyDivs = divs.filter(d => !bDivKeys.has(divKey(d)));
    const sharedDivs = divs.filter(d => bDivKeys.has(divKey(d)));
    const divFmt = (d) => {
      if(d.step === 0 || d.action === "start_pick") return d.reason || "Start-of-battle choice auto-picked";
      const step = d.step != null ? d.step : (d.index != null ? d.index + 1 : "?");
      const why = d.reason || d.error || "action skipped";
      return `Step #${step}: ${why}`;
    };
    const renderDivBox = (list, label, cls) => !list.length ? "" : (list.length === 1
      ? `<div class="${cls}">1 ${label} — ${esc(divFmt(list[0]))}</div>`
      : `<details class="${cls} cmp-divs"><summary>${list.length} ${label} (${esc(divFmt(list[0]))})</summary><ul>${list.map(d => `<li>${esc(divFmt(d))}</li>`).join("")}</ul></details>`);
    const extraHints = [];
    if(typeof META === "object" && META){
      const pIdOf = (m) => m?.partner && typeof m.partner === "object" ? String(m.partner.id || "") : (typeof m?.partner === "string" ? m.partner.trim() : "");
      const pLimOf = (m) => m?.partner && typeof m.partner === "object" ? Number(m.partner.limit ?? 0) : Number(m?.partner_limit ?? 0);
      const idxs = useSetupTab ? varTeam.map((_, i) => i) : (plim !== "" ? [slot] : []);
      for(const i of idxs){
        const vm = varTeam[i], bm = baseTeam[i];
        const pid = pIdOf(vm);
        if(!pid) continue;
        if(useSetupTab && pid === pIdOf(bm) && pLimOf(vm) === pLimOf(bm)) continue;
        const pMeta = (META.partners || []).find(x => x.id === pid);
        const cMeta = (META.chars || []).find(x => x.id === String(vm.char_id));
        if(pMeta && cMeta && pMeta.class && pMeta.class !== cMeta.cls){
          extraHints.push(`${pMeta.name}'s passive requires a ${pMeta.class_name || pMeta.class} — Partner Ego has no effect on ${cMeta.name}.`);
        }
      }
    }
    if(j.crit_mode === "expected" && !j.infinite_hp && delta < -0.05
      && (j.variant?.non_crit_damage ?? 0) >= (j.baseline?.non_crit_damage ?? 0)
      && (j.variant?.all_crit_damage ?? 0) >= (j.baseline?.all_crit_damage ?? 0)
      && (j.baseline?.result === "win" || j.variant?.result === "win")){
      extraHints.push("Both non-crit and all-crit rose, but an earlier crit kill clipped overkill — enable Inf HP to compare full rotation damage.");
    }
    const va = j.variant;
    if(va && va.orig_total > 0 && va.alignment && va.alignment.mode !== "exact"){
      const bits = [`${va.orig_matched ?? va.actions_run}/${va.orig_total} recorded actions matched`];
      if(va.deferred > 0) bits.push(`${va.deferred} reordered`);
      if(va.filler_plays > 0) bits.push(`${va.filler_plays} filler play${va.filler_plays === 1 ? "" : "s"}`);
      if(va.synth_ends > 0) bits.push(`${va.synth_ends} turn${va.synth_ends === 1 ? "" : "s"} synced`);
      const label = va.alignment.mode === "reordered" ? "Reordered replay" : (va.alignment.mode === "adapted" ? "Adapted replay" : "Partial replay");
      extraHints.unshift(`${label} (${va.alignment.confidence} confidence): ${bits.join(" · ")}`);
    }
    const hintHtml = extraHints.map(h => `<div class="cmp-note">${esc(h)}</div>`).join("");
    const sharedLabel = j.infinite_hp ? "shared replay difference(s) in both baseline & variant (e.g. Inf HP skipped a wave)" : "shared replay difference(s) in both baseline & variant";
    const divHtml = renderDivBox(varOnlyDivs, varOnlyDivs.length === 1 ? "action diverged in variant" : "actions diverged in variant", "cmp-warn")
      + renderDivBox(sharedDivs, sharedLabel, "cmp-note")
      + hintHtml;

    let critNote = "";
    if(j.crit_mode === "expected" && j.baseline?.member_crit_rates && j.variant?.member_crit_rates){
      const activeMems = Object.keys(j.by_member_diff || {});
      const parts = [];
      for(const nm of activeMems){
        const bc = j.baseline.member_crit_rates[nm];
        const vc = j.variant.member_crit_rates[nm];
        if(bc == null && vc == null) continue;
        const bp = Math.round(Number(bc || 0) * 1000) / 10;
        const vp = Math.round(Number(vc || 0) * 1000) / 10;
        parts.push(Math.abs(vp - bp) > 0.05 ? `${nm} ${bp}% → ${vp}%` : `${nm} ${bp}%`);
      }
      if(parts.length) critNote = `<div class="cmp-note">Effective crit: ${esc(parts.join(" · "))}</div>`;
    }

    const rangeNote = (j.crit_mode === "expected" && j.baseline?.non_crit_damage != null && j.baseline?.all_crit_damage != null)
      ? `<div class="cmp-note">Non-crit: ${_cmpFmtNum(j.baseline.non_crit_damage)} → ${_cmpFmtNum(j.variant?.non_crit_damage)} · All-crit: ${_cmpFmtNum(j.baseline.all_crit_damage)} → ${_cmpFmtNum(j.variant?.all_crit_damage)}</div>${critNote}`
      : critNote;

    window.__cznLastCompare = {
      at: new Date().toISOString(),
      mode: useSetupTab ? "team_tab" : "quick",
      changes,
      crit_mode: j.crit_mode,
      infinite_hp: !!j.infinite_hp,
      actions_count: j.actions_count ?? acts.length,
      baseline: {
        total_damage: bTot,
        non_crit_damage: j.baseline?.non_crit_damage,
        all_crit_damage: j.baseline?.all_crit_damage,
        actions_run: j.baseline?.actions_run,
        member_crit_rates: j.baseline?.member_crit_rates,
        member_base_crit_rates: j.baseline?.member_base_crit_rates,
      },
      variant: {
        total_damage: vTot,
        non_crit_damage: j.variant?.non_crit_damage,
        all_crit_damage: j.variant?.all_crit_damage,
        actions_run: j.variant?.actions_run,
        member_crit_rates: j.variant?.member_crit_rates,
        member_base_crit_rates: j.variant?.member_base_crit_rates,
      },
      delta,
      delta_pct: dpct,
      divergences: divs,
      baseline_divergences: bDivs,
    };

    out.innerHTML = `<div class="cmp-card">
      <div class="cmp-tags">${tagLine.map(t => `<span>${esc(t)}</span>`).join("")}</div>
      <div class="kpi-strip cmp-kpi">
        <div class="kpi-cell"><div class="kl">Baseline</div><div class="kv">${_cmpFmtNum(bTot)}</div></div>
        <div class="kpi-cell"><div class="kl">Variant</div><div class="kv">${_cmpFmtNum(vTot)}</div></div>
        <div class="kpi-cell is-delta ${dCls}"><div class="kl">Delta</div><div class="kv">${sgn}${deltaStr}</div><div class="ks">${pctStr}</div></div>
      </div>
      ${rangeNote}${divHtml}${memHtml}${cardHtml}
    </div>`;
  }catch(e){
    out.innerHTML = `<div class="cmp-err">Compare error: ${esc(e.message || String(e))}</div>`;
  }finally{
    _cmpSetBusy(false);
  }
}

async function runSubstatRank(){
  const out = $("#cmpOut"); if(!out || !S) return;
  const acts = (S.replay && Array.isArray(S.replay.actions)) ? S.replay.actions : [];
  if(!acts.length){
    out.innerHTML = `<div class="cmp-empty">Play at least one card first so +1 substat rolls can be ranked on your rotation.</div>`;
    return;
  }
  const slot_index = +($("#cmpSlot").value || 0);
  const crit_mode = ($("#cmpCrit") && $("#cmpCrit").value) || "expected";
  const infinite_hp = !!($("#cmpInf") && $("#cmpInf").checked);
  const mName = (S.members && S.members[slot_index] && S.members[slot_index].name) || `Slot ${slot_index + 1}`;
  const estRuns = crit_mode === "expected" ? 18 : 9;
  _cmpSetBusy(true, `Ranking 8 substat rolls for ${mName} (${estRuns} VM runs)…`);
  try{
    const r = await fetch("api/compare_rotation/substats", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({slot_index, actions: acts, crit_mode, infinite_hp})
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok){
      out.innerHTML = `<div class="cmp-err">Substat ranking failed: ${esc(j.detail || j.error || String(r.status))}</div>`;
      return;
    }
    const list = Array.isArray(j.ranked) ? j.ranked : [];
    const active = list.filter(x => Math.abs(Number(x.delta) || 0) > 1e-4);
    const inert = active.length ? list.filter(x => Math.abs(Number(x.delta) || 0) <= 1e-4) : [];
    const shown = active.length ? active : list;
    const topDelta = Math.max(0.001, ...shown.map(x => Math.max(0, Number(x.delta) || 0)));
    const modeLabel = CMP_MODE_LABEL[j.crit_mode] || j.crit_mode;
    const rows = shown.map((x, idx) => {
      const d = Number(x.delta) || 0;
      const pct = Number(x.delta_pct) || 0;
      const w = d > 0 ? Math.min(100, (d / topDelta) * 100).toFixed(1) : "0";
      const rel = d > 0 && topDelta > 0.01 ? Math.round((d / topDelta) * 100) : 0;
      const isBest = idx === 0 && d > 0;
      return `<div class="cmp-subr ${isBest ? "is-best" : ""}">
        <span class="cmp-bar" style="width:${w}%"></span>
        <span class="sr-rk">${idx + 1}</span>
        <span class="sr-nm">${esc(x.label)}</span>
        <span class="sr-rel">${d > 0 ? `${rel}%` : "—"}</span>
        ${_cmpFmtDelta(d, pct)}
      </div>`;
    }).join("");
    const inertNote = inert.length
      ? `<div class="cmp-note">No effect on this rotation: ${esc(inert.map(x => x.label).join(" · "))}</div>`
      : "";
    out.innerHTML = `<div class="cmp-card">
      <div class="cmp-tags"><span>${esc(j.member_name || mName)} · +1 Substat Roll</span><span>${esc(modeLabel)}</span><span>Base ${_cmpFmtNum(j.baseline_damage)}</span></div>
      <div class="cmp-sublist">${rows}</div>
      ${inertNote}
      <div class="cmp-note">Each row adds +1 Legendary max Memory Fragment roll; % compares against the top gain (100%).</div>
    </div>`;
  }catch(e){
    out.innerHTML = `<div class="cmp-err">Substat ranking error: ${esc(e.message || String(e))}</div>`;
  }finally{
    _cmpSetBusy(false);
  }
}
