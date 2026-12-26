// B58 (U93; was B36-6d's copy of the game's Save Data window): the Deck screen as the lab's own dark, PC-first page in
// the stage select's style (three columns, bxui.js):
//   left    the team (switch member) and the three build screens (BX.nav)
//   middle  the deck as card faces (cardHtml) under a header with the deck numbers: cards, Faint Memory (points / cap
//           as a bar), Duplicates n / savedata_copy_max_count, Removals n / savedata_remove_max_count; "+ Add card" and
//           "+ Own card back" tiles close the grid
//   right   tabs: Card (the selected card large, its version chips Base / Epiphany 1-5 / Potential, Neutral and Divine
//           Epiphany, Duplicate, Remove / Put back), Equipment (BX.gear), Character (stats, Ego skill, E levels, the
//           Faint Memory lines, warnings and notes)
// Build rules only warn (U90 / U91, B54): over-limit numbers turn red, nothing is blocked -- Epiphanies outside the
// game's rules (Neutral on a Signature version, Divine without a first Epiphany, ones the game never offers) included. The data rules stay in index.html
// (bldSet, hasEpi, openEpi, openPool, openCode, bldReset, /api/builder/check); removeCard splices cards directly.
"use strict";
const DECKUI = (() => {
  let host = null, tab = "card", selIdx = null, mode = null, gst = {open: ""}, engOpen = -1, corOpen = false, corQ = "", corScroll = 0;
  const corSets = () => (typeof META !== "undefined" && META && Array.isArray(META.corruptions)) ? META.corruptions : [];
  const corFind = id => {
    if(!id) return null;
    for(const grp of corSets()){ const lv = (grp.levels || []).find(x => x.id === id); if(lv) return {grp, lv}; }
    return null;
  };
  const corIcon = () => typeof img === "function" ? img("item/currency_corruption_core.sct") : "";
  function setCorruption(id){
    const m = member(); if(!m) return;
    if(id) m.corruption = id; else delete m.corruption;
    log("corruption", id || "clear");
    changed();
  }
  const log = (...a) => console.info("[deck]", ...a);
  const member = () => team[BLD.i];
  const chkOk = () => BLD.chk && !BLD.chk.error ? BLD.chk : null;
  const vOf = i => { const chk = chkOk(), e = (member().cards || [])[i]; if(!chk || !e) return null;
    return e.removed ? (chk.removed || []).find(x => x.index === i) : chk.cards.find(x => x.index === i); };

  async function open(board, current = () => true){
    selIdx = null; mode = null; tab = "card"; gst = {open: ""}; corOpen = false; corQ = ""; corScroll = 0;
    host = board; board.className = "sx bx"; board.innerHTML = `<div class="sx-nav bx-navcol"></div><div class="sx-mid"></div><div class="sx-det"></div>`;
    BX.clearOnClose(board, () => { if(host === board) host = null; });
    await Promise.all([ensureGear(current), SEA.load()]); if(current()) render();
  }
  async function ensureGear(current){
    const cid = String(member().char_id);
    if(GEAR.meta && GEAR.metaChar === cid){ GEAR.error = null; return; }
    GEAR.error = null;
    try{
      const r = await fetch("api/gear/meta?char=" + encodeURIComponent(cid));
      if(!r.ok) throw new Error(`HTTP ${r.status}`);
      const meta = await r.json();
      if(current() && String(member().char_id) === cid){ GEAR.meta = meta; GEAR.metaChar = cid; GEAR.error = null; }
    }catch(e){
      if(current() && String(member().char_id) === cid) GEAR.error = e.message || "Could not load equipment";
    }
  }
  const part = c => host.querySelector(c);

  // ---------- left ----------
  function paintNav(){
    const el = part(".bx-navcol"); el.innerHTML = `<div class="sx-groups">${BX.nav("deck", BLD.i)}
      <div class="bx-help">Click a card, then edit it on the right. E-level upgrades apply on their own. <b>New battle</b> uses the deck.</div></div>`;
    BX.wireNav(el, "deck", BLD.i);
  }

  // ---------- middle ----------
  function paintMid(){
    const el = part(".sx-mid"), m = member(), chk = chkOk(), info = BLD.info;
    const live = (m.cards || []).filter(e => !e.removed);
    const over = (a, b) => a > b ? " bad" : "";
    const pts = chk ? chk.points : 0, cap = chk ? chk.cap : 180;
    const head = `<div class="sx-midhead"><div class="sx-htitle">${esc(info.name)} <small>Deck · LV ${info.level} · E${info.limit}${info.partner ? " · " + esc(info.partner) : ""}</small></div>
      <div class="bx-nums">
        <span class="bx-num" data-k="cards"><small>Cards</small><b>${live.length}</b></span>
        <span class="bx-num bx-fm${chk ? over(pts, cap) : ""}" data-k="points" title="Faint Memory: what the edits cost in a run (the game's savedata point rules)"><small>Faint Memory</small><b>${chk ? pts : "…"} <i>/ ${cap}</i></b>
          <span class="bx-bar"><i style="width:${Math.min(100, 100 * pts / (cap || 1))}%"></i></span></span>
        <span class="bx-num${chk ? over(chk.copies, chk.max_copies ?? 3) : ""}" data-k="copies"><small>Duplicates</small><b>${chk ? chk.copies : "…"} <i>/ ${chk ? chk.max_copies ?? 3 : 3}</i></b></span>
        <span class="bx-num${chk ? over(chk.removals, chk.max_removals ?? 5) : ""}" data-k="removals"><small>Removals</small><b>${chk ? chk.removals : "…"} <i>/ ${chk ? chk.max_removals ?? 5 : 5}</i></b></span>
        ${(() => { const cf = corFind(m.corruption), ic = corIcon();
          const lbl = cf ? cf.lv.name : (m.corruption || "None");
          const tip = cf ? `Core of Mutation: ${cf.lv.name} — click to change` : "Core of Mutation: None — click to equip";
          return `<button class="bx-num dk-corchip${m.corruption ? " on" : ""}" data-k="corruption" title="${esc(tip)}"><small>${ic ? `<img class="cor-ic-sm" src="${ic}" alt="">` : ""}Mutation</small><b>${esc(lbl)}</b></button>`; })()}
        ${chk && (chk.warnings.length || chk.notes.length) ? `<button class="bx-num bx-warnbtn" data-k="issues" title="Open the Character tab for the details">${chk.warnings.length + chk.notes.length} note${chk.warnings.length + chk.notes.length === 1 ? "" : "s"}</button>` : ""}
        ${BLD.chk && BLD.chk.error ? `<span class="bx-num bad"><small>deck check failed</small><b>!</b></span>` : ""}
      </div>${seasonBar(m)}</div>`;
    const cells = (m.cards || []).map((e, i) => {
      if(!e || e.removed) return "";
      const v = vOf(i), on = selIdx === i ? " on" : "";
      if(!v) return `<div class="dk-cell gone${on}" data-i="${i}"><div class="dk-ph">${esc(e.id)}<br><span>${chk ? "left out (see notes)" : "…"}</span></div></div>`;
      const sig = /_rsp(\d)$/.exec(e.id || ""), pot = /_pot$/.test(e.id || "");
      const cv = Object.assign({art: {}}, v, {uid: "dk" + i, owner_name: v.own ? "" : "added", playable: true, base_cost: v.cost});
      const marks = [sig ? `<b class="m-sig" title="Signature Epiphany ${sig[1]}">E${sig[1]}</b>` : "", pot ? `<b class="m-sig" title="Potential version">P</b>` : "",
        e.neutral ? `<b class="m-neu" title="Neutral Epiphany">◆</b>` : "", e.divine ? `<b class="m-div" title="Divine Epiphany">✦</b>` : "", (e.support || []).length ? `<b class="m-sup" title="Partner support Epiphany">★</b>` : "",
        e.dup ? `<b class="m-sig" title="Duplicate: made with Dupe, counts toward the duplicate limit (B136)">D</b>` : "",
        (e.engrave || []).length ? `<b class="m-sup" title="Persona engravings: ${esc((e.engrave || []).join(", "))}">◈${e.engrave.length}</b>` : "",
        e.desire && Object.keys(e.desire).length ? `<b class="m-neu" title="Desire: ${esc(Object.entries(e.desire).map(([t, n]) => n + " " + ((SEA.meta && SEA.meta.desire.find(d => d.id === t)) || {name: t}).name).join(", "))}">Lv${Object.values(e.desire).reduce((a, x) => a + (+x || 0), 0)}</b>` : "",
        v.season != null && member().season != null && v.season !== member().season ? `<b class="m-off" title="Season ${v.season} card; the deck is set to ${member().season === 0 ? "no season" : "Season " + member().season} (allowed, warns)">S${v.season}</b>` : ""].join("");
      const tip = tipAttr([{title: v.name, div: typeof cardDivineInfo === "function" ? cardDivineInfo(cv, false) : null, desc: (typeof formatCardDesc === "function" ? formatCardDesc(cv) : (v.desc || "")) + (v.talents && v.talents.length ? `<div class="tg">${v.talents.map(esc).join(" · ")}</div>` : "")}, ...(v.tips || []).filter(t => t && t.title !== v.name)], "card");
      // B69 (U96): Dupe / Remove right on the card
      const cacts = `<button data-cact="dup" title="Add another copy of this card (same version and Epiphanies)">Dupe</button><button data-cact="rm" class="x" title="Remove this card from the deck">Remove</button>`;
      return `<div class="dk-cell${v.own ? "" : " added"}${on}" data-i="${i}" ${tip}>${cardHtml(cv, true)}<div class="dk-marks">${marks}</div><div class="dk-cacts">${cacts}</div></div>`;
    }).join("");
    const miss = missingOwn();
    const tiles = `<button class="dk-tile" data-act="pool" title="Add a Neutral, Monster, Forbidden, … card"><b>+</b>Add card</button>`
      + (miss.length ? `<button class="dk-tile" data-act="unique" title="Put one of the character's own cards that is not in the deck back"><b>+</b>Own card back <small>${miss.length} missing</small></button>` : "");
    const keep = (el.querySelector(".dk-grid") || {}).scrollTop || 0;
    el.innerHTML = head + `<div class="sx-list dk-grid">${cells}${tiles}</div>`;
    el.querySelector(".dk-grid").scrollTop = keep;
    for(const c of el.querySelectorAll(".dk-cell")) c.onclick = () => { const i = +c.dataset.i; selIdx = selIdx === i ? null : i; mode = null; tab = "card"; engOpen = -1; log("select card", selIdx); render(); };
    for(const bt of el.querySelectorAll("[data-cact]")) bt.onclick = ev => { ev.stopPropagation();
      const i = +bt.closest(".dk-cell").dataset.i, a = bt.dataset.cact; log("card button", a, i);
      if(a === "dup"){ if(selIdx != null && selIdx > i) selIdx++; bldSet(c => c.splice(i + 1, 0, Object.assign(structuredClone(c[i]), {dup: true}))); }
      else if(a === "rm"){ selIdx = null; mode = null; removeCard(i); } };
    el.querySelector('[data-act="pool"]').onclick = () => openPool();
    const u = el.querySelector('[data-act="unique"]'); if(u) u.onclick = () => { mode = {kind: "unique"}; tab = "card"; render(); };
    const w = el.querySelector(".bx-warnbtn"); if(w) w.onclick = () => { tab = "char"; render(); };
    const cc = el.querySelector(".dk-corchip"); if(cc) cc.onclick = () => {
      tab = "gear"; corOpen = true; render();
      const box = part(".cor-box"); if(box && box.scrollIntoView) box.scrollIntoView({block: "nearest"});
      const qi = part(".cor-q"); if(qi) qi.focus();
    };
    for(const b of el.querySelectorAll("[data-season]")) b.onclick = () => { const v = b.dataset.season;
      if(v === "any") delete m.season; else m.season = +v; log("season", m.season); bldSet(() => {}); };
  }
  // B225 (U158): the deck's season -- Any (no filter, the sandbox default) / None (no season cards) / Season 1..N.
  // It filters the Add-card pool and the season editors; anything off-season stays playable and only warns.
  function seasonBar(m){
    const S = SEA.meta; if(!S || !S.seasons) return "";
    const cur = m.season == null ? "any" : String(m.season);
    const tip = {any: "No season filter: every season card and mechanic is offered (sandbox)", 0: "No season cards",
      1: "Forbidden cards", 2: "God's Hammer and arena gear engravings", 3: "Persona cards, Lux / Umbra engravings (cap 5 each)",
      4: "Desire cards and the team Desire bonuses", 5: "Memory cards with their grades",
      6: "Dish cards (Course order & Full Course)"};
    const opts = [["any", "Any"]].concat(S.seasons.map(s => [String(s.id), s.id === 0 ? "None" : "S" + s.id]));
    return `<div class="dk-season"><span>Season</span>${opts.map(([v, t]) => { const nm = (S.seasons.find(s => String(s.id) === v) || {}).name;
      const desc = tip[v] || "";
      return `<button class="sx-chip ${cur === v ? "on" : ""}" data-season="${v}" title="${esc(nm ? (desc ? nm + ": " + desc : nm) : desc)}">${t}</button>`; }).join("")}</div>`;
  }

  // ---------- right ----------
  function paintDet(){
    const el = part(".sx-det"), chk = chkOk(), issues = chk ? chk.warnings.length + chk.notes.length : 0;
    const keep = (el.querySelector(".bx-body") || {}).scrollTop || 0;
    el.innerHTML = `<div class="bx-tabs">${[["card", "Card"], ["gear", "Equipment"], ["char", "Character"]].map(([k, t]) =>
      `<button data-tab="${k}" class="${tab === k ? "on" : ""}">${t}${k === "char" && issues ? ` <em class="bx-badge">${issues}</em>` : ""}${k === "gear" ? ` <small>${(member().gear || []).length}/3</small>${member().corruption ? `<i class="cor-dot" title="Core of Mutation equipped"></i>` : ""}` : ""}</button>`).join("")}</div><div class="bx-body"></div>`;
    for(const b of el.querySelectorAll("[data-tab]")) b.onclick = () => { tab = b.dataset.tab; mode = null; log("tab", tab); render(); };
    const body = el.querySelector(".bx-body");
    if(tab === "gear") paintGear(body); else if(tab === "char") paintChar(body); else if(mode && mode.kind === "unique") paintUnique(body); else paintCard(body);
    if(tab !== "card" || !mode) body.scrollTop = keep;
  }
  // B68 (U95, EV-205): partner support Epiphanies in their own dedicated collapsible subsection (scales as new partners
  // are added). Equipped items sort first, then the currently assigned partner, then alphabetically by partner name.
  let supOpen = null, supQ = "";
  function cleanSupText(raw){
    let txt = String(raw || "").trim();
    if(!txt) return "";
    // Trim repetitive boilerplate header "In Safe Zones, grant a support Epiphany to ... [<name>]: "
    txt = txt.replace(/^In Safe Zones,\s*grant a support Epiphany[^\[]*\[[^\]]+\]:\s*/i, "");
    // Format internal game trigger tokens (e.g. ^TRIGGER_EGO_PURE^ -> "Ego Pure:") & unwrap $Keyword$
    txt = txt
      .replace(/\^([A-Z0-9_]+)\^/g, (_, tok) => {
        const clean = tok.replace(/^(?:TRIGGER|KEYWORD|TAG|BUFF|STATE)_/, "").replace(/_/g, " ").toLowerCase();
        return clean ? clean.replace(/\b\w/g, ch => ch.toUpperCase()) + ":" : "";
      })
      .replace(/\s+%/g, "%");
    txt = typeof stripMarkup === "function" ? stripMarkup(txt) : txt.replace(/\$([^$#]*?)(?:#\d+)?\$/g, "$1");
    return txt.replace(/\s{2,}/g, " ").trim();
  }
  function supSection(e, v){
    const chk = chkOk(), all = chk && chk.support_options || [], have = e.support || [];
    const mythic = v.own && v.rarity === "RARITY_UNIQUE";
    const vis = all.filter(o => mythic || have.includes(o.id));
    if(!vis.length) return "";
    const curPartner = chk && chk.partner != null ? String(chk.partner) : "";
    const sorted = vis.slice().sort((a, b) => {
      const ao = have.includes(a.id) ? 0 : 1, bo = have.includes(b.id) ? 0 : 1;
      if(ao !== bo) return ao - bo;
      const ap = curPartner && String(a.partner) === curPartner ? 0 : 1;
      const bp = curPartner && String(b.partner) === curPartner ? 0 : 1;
      if(ap !== bp) return ap - bp;
      return String(a.partner_name || "").localeCompare(String(b.partner_name || "")) || String(a.passive || "").localeCompare(String(b.passive || ""));
    });
    const eqCount = sorted.filter(o => have.includes(o.id)).length;
    const isOpen = supOpen !== null ? supOpen : (eqCount > 0 || sorted.length <= 6);
    const showSearch = sorted.length >= 5;
    const q = showSearch ? supQ.trim().toLowerCase() : "";
    const list = q ? sorted.filter(o =>
      String(o.partner_name || "").toLowerCase().includes(q)
      || String(o.passive || "").toLowerCase().includes(q)
      || cleanSupText(o.info || o.text).toLowerCase().includes(q)
    ) : sorted;
    const rows = list.map(o => {
      const on = have.includes(o.id);
      const isCur = curPartner && String(o.partner) === curPartner;
      const rule = [!isCur ? `needs ${esc(o.partner_name)} as partner` : "", mythic ? "" : "Mythic card only"].filter(Boolean).join(" · ");
      const desc = cleanSupText(o.info || o.text);
      return `<div class="dk-epi dk-sup${on ? " on" : ""}${isCur ? " cur" : ""}"><span><b>★ ${esc(o.passive || "Partner Epiphany")} <small>(${esc(o.partner_name)})</small>${isCur ? ` <em class="dk-sup-tag">assigned</em>` : ""}</b>
        <small>${esc(desc)}${rule ? ` <i class="dk-rule">the game: ${rule}${on ? "" : " (allowed here)"}</i>` : ""}</small></span>
        <button data-sup="${esc(o.id)}" class="${on ? "on" : ""}" title="${on ? "Remove" : "Add"} ${esc(o.partner_name)}'s support Epiphany">${on ? "× Remove" : "Add"}</button></div>`;
    }).join("") || `<div class="bx-empty">no partner epiphanies match</div>`;
    return `<div class="bx-blk dk-sup-blk${isOpen ? " open" : ""}">
      <div class="sx-k dk-sup-hd" data-sup-toggle role="button" tabindex="0" aria-expanded="${isOpen}">
        <span>★ Partner Epiphanies <small>${sorted.length} available</small>${eqCount ? ` <em class="dk-sup-cnt">${eqCount} active</em>` : ""}</span>
        <button type="button" class="dk-sup-tog" tabindex="-1">${isOpen ? "▾ Hide" : "▸ Show"}</button>
      </div>
      ${isOpen ? `${showSearch ? `<div class="dk-sup-bar"><input class="dk-sup-q" type="search" autocomplete="off" spellcheck="false" placeholder="filter ${sorted.length} partner epiphanies…" value="${esc(supQ)}"></div>` : ""}
      <div class="dk-sup-list">${rows}</div>` : ""}
    </div>`;
  }
  function paintCard(body){
    const m = member(), info = BLD.info, e = selIdx != null ? (m.cards || [])[selIdx] : null;
    if(!e || e.removed){ body.innerHTML = `<div class="bx-empty">Click a card in the deck to edit it.<br><small>Versions, Neutral and Divine Epiphanies, duplicates and removals are set here.</small></div>`; return; }
    const v = vOf(selIdx);
    if(!v){ body.innerHTML = `<div class="bx-empty">${esc(e.id)} is not in the checked deck (see the Character tab notes).</div>
      <div class="bx-acts"><button data-act="rm" class="bx-danger">Remove from the deck</button></div>`;
      body.querySelector('[data-act="rm"]').onclick = () => { const i = selIdx; bldSet(c => c.splice(i, 1)); selIdx = null; }; return; }
    const slot = v.own ? info.slots.find(sl => sl.base === v.base) : null, sig = slot && e.id !== slot.base;
    const cv = Object.assign({art: {}}, v, {uid: "dkp", owner_name: v.own ? "" : "added", playable: true, base_cost: v.cost});
    const opt = slot && (slot.options.find(o => o.id === e.id) || slot.options[0]);
    // B54 (U91): Epiphanies outside the game's rules can be set -- the deck check lists them as warnings
    const ruleNeu = sig, ruleDiv = !hasEpi(e);
    body.innerHTML = `<div class="dk-prev">${cardHtml(cv, true)}<div class="dk-pt"><div class="sx-dtitle">${esc(v.name)}</div>
        <div class="sx-dtags">${v.own ? "<em>own card</em>" : "<em>added</em>"}${v.course_no != null ? `<em class="t-promo">Course ${v.course_no}</em>` : ""}${sig ? `<em class="t-promo">${esc(opt.label)}</em>` : ""}${e.neutral ? "<em>◆ Neutral</em>" : ""}${e.divine ? "<em>✦ Divine</em>" : ""}${(e.support || []).length ? "<em>★ Partner</em>" : ""}</div>
        <div class="dk-desc desc">${typeof formatCardDesc === "function" ? formatCardDesc(cv) : (v.desc || "")}</div>${v.talents && v.talents.length ? `<div class="dk-tal">${v.talents.map(esc).join(" · ")}</div>` : ""}</div></div>
      ${slot && slot.options.length > 1 ? `<div class="bx-blk"><div class="sx-k">Version <small>Signature Epiphany</small></div>
        <div class="sx-dchips dk-vers">${slot.options.map(o => `<button class="sx-chip dk-ver ${o.id === e.id ? "on" : ""}" data-id="${esc(o.id)}" title="${esc(stripMarkup(o.desc || ""))}">${esc(o.label)}</button>`).join("")}</div>
        </div>` : ""}
      <div class="bx-blk"><div class="sx-k">Epiphanies</div>
        <div class="dk-epi"><span><b>◆ Neutral Epiphany</b><small>${e.neutral ? "set: " + esc(e.neutral) + (ruleNeu ? ` <i class="dk-rule">the game allows a Signature or a Neutral one, not both</i>` : "") : ruleNeu ? `<i class="dk-rule">a Signature version is chosen: the game gives no Neutral one (allowed here)</i>` : "the game rolls one; here you pick it"}</small></span>
          <button data-act="neutral">${e.neutral ? "Change" : "Choose…"}</button>${e.neutral ? `<button data-act="neutral-x" title="Remove the Neutral Epiphany">×</button>` : ""}</div>
        <div class="dk-epi"><span><b>✦ Divine Epiphany</b><small>${(() => { const dm = e.divine && typeof cardDivineInfo === "function" ? cardDivineInfo(cv, false) : null; const dLbl = dm ? `<span class="dk-div-line">${typeof ART !== "undefined" && ART.ok ? `<img class="god-itxt" src="${img(dm.itxt || godItxtPath(dm.god))}" alt="">` : "✦"}<b>${esc(dm.title || dm.god_name)}</b>${dm.plain ? " — " + esc(dm.plain) : ""}</span>` : (e.divine ? "set: " + esc(e.divine) : ""); return e.divine ? dLbl + (ruleDiv ? ` <i class="dk-rule">the game needs a Signature or Neutral Epiphany first</i>` : "") : !ruleDiv ? "pick one of the gods' Epiphanies" : `<i class="dk-rule">the game needs a Signature or Neutral Epiphany first (allowed here)</i>`; })()}</small></span>
          <button data-act="divine">${e.divine ? "Change" : "Choose…"}</button>${e.divine ? `<button data-act="divine-x" title="Remove the Divine Epiphany">×</button>` : ""}</div></div>${supSection(e, v)}${seaRows(e, v)}
      <div class="bx-acts"><button data-act="dup" title="Add another copy of this card (same version and Epiphanies)">Duplicate</button>
        <button data-act="rm" class="bx-danger" title="Remove this card from the deck">Remove card</button></div>`;
    const A = (k, f) => { const b = body.querySelector(`[data-act="${k}"]`); if(b) b.onclick = f; };
    for(const b of body.querySelectorAll(".dk-ver")) b.onclick = () => { const i = selIdx, id = b.dataset.id;
      bldSet(c => { c[i].id = id; }); log("version", i, id); };
    const bindSupButtons = root => {
      for(const b of root.querySelectorAll("[data-sup]")) b.onclick = () => { const i = selIdx, id = b.dataset.sup;
        bldSet(c => { const s = (c[i].support || []).filter(x => x !== id); if(s.length === (c[i].support || []).length) s.push(id);
          if(s.length) c[i].support = s; else delete c[i].support; }); log("support epiphany", i, id); };
    };
    bindSupButtons(body);
    const stog = body.querySelector("[data-sup-toggle]");
    if(stog){
      const flip = () => { const blk = body.querySelector(".dk-sup-blk"); supOpen = !(blk && blk.classList.contains("open")); paintCard(body); };
      stog.onclick = flip;
      stog.onkeydown = ev => { if(ev.key === "Enter" || ev.key === " "){ ev.preventDefault(); flip(); } };
    }
    const sq = body.querySelector(".dk-sup-q");
    if(sq) sq.oninput = () => {
      supQ = sq.value;
      const tmp = document.createElement("div"); tmp.innerHTML = supSection(e, v);
      const nextList = tmp.querySelector(".dk-sup-list"), curList = body.querySelector(".dk-sup-list");
      if(nextList && curList){ curList.innerHTML = nextList.innerHTML; bindSupButtons(curList); }
    };
    A("neutral", () => openEpi(selIdx, "neutral"));
    A("divine", () => openEpi(selIdx, "divine"));
    A("neutral-x", () => { const i = selIdx; bldSet(c => { delete c[i].neutral; }); });
    A("divine-x", () => { const i = selIdx; bldSet(c => { delete c[i].divine; }); });
    A("dup", () => { const i = selIdx; selIdx = i + 1; bldSet(c => c.splice(i + 1, 0, Object.assign(structuredClone(c[i]), {dup: true}))); log("duplicate", i); });
    A("rm", () => { const i = selIdx; selIdx = null; removeCard(i); log("remove", i); });
    for(const b of body.querySelectorAll("[data-slot]")) b.onclick = () => {
      const k = +b.dataset.slot, opening = engOpen !== k;
      engOpen = opening ? k : -1;
      render();
      if(opening){
        const openPk = host && host.querySelector(`.sea-pick[data-pk="${k}"]`);
        const q = openPk && openPk.querySelector(".bx-q");
        if(q) q.focus({preventScroll: true});
        if(openPk && openPk.scrollIntoView) openPk.scrollIntoView({block: "nearest"});
      }
    };
    for(const b of body.querySelectorAll("[data-slot-x]")) b.onclick = ev => {
      ev.stopPropagation();
      const k = +b.dataset.slotX, i = selIdx;
      if(engOpen === k) engOpen = -1;
      bldSet(c => { const a = (c[i].engrave || []).slice(); a.splice(k, 1); const z = a.filter(Boolean);
        if(z.length) c[i].engrave = z; else delete c[i].engrave; });
      log("engrave", i, k, "-");
    };
    const pk = body.querySelector(".sea-pick");
    if(pk){ const k = +pk.dataset.pk, cur = (e.engrave || [])[k] || "", fits = o => !o.cats.length || o.cats.includes(v.category);
      const kind = (SEA.meta.engraves.find(o => o.id === cur) || {}).kind;
      BX.engPick(pk, SEA.meta.engraves.map(o => Object.assign({}, o, {fits: fits(o)})), {
        cur, kind,
        onClose: () => { engOpen = -1; render(); },
        onPick: id => { const i = selIdx; engOpen = -1;
          bldSet(c => { const a = (c[i].engrave || []).slice(); a[k] = id; const z = a.filter(Boolean);
            if(z.length) c[i].engrave = z; else delete c[i].engrave; }); log("engrave", i, k, id || "-"); }
      }); }
    for(const b of body.querySelectorAll("[data-dstep]")) b.onclick = () => { const i = selIdx, dc = v.desire_card, t = b.dataset.dstep, dd = +b.dataset.dd;
      const cur = Object.keys(e.desire || {}).length ? Object.assign({}, e.desire) : {[dc.native]: dc.level};
      cur[t] = Math.max(t === dc.native ? 1 : 0, Math.min(dc.max, (+cur[t] || 0) + dd));
      for(const x of Object.keys(cur)) if(!cur[x]) delete cur[x];
      const tot = Object.values(cur).reduce((a, x) => a + x, 0);
      if(tot < 1 || tot > dc.max) return;
      bldSet(c => { c[i].desire = cur; c[i].id = dc.base + tot; }); log("desire", i, JSON.stringify(cur), "level", tot); };
    for(const b of body.querySelectorAll("[data-grade]")) b.onclick = () => { const i = selIdx, id = b.dataset.grade;
      bldSet(c => { c[i].id = id; }); log("card grade/rarity", i, id); };
    for(const s of body.querySelectorAll("[data-des]")) s.onchange = () => { const i = selIdx, t = s.dataset.des;
      const n = Math.max(0, Math.min(99, parseInt(s.value, 10) || 0));
      bldSet(c => { c[i].desire = Object.assign({}, c[i].desire, {[t]: n}); }); log("desire", i, t, n); };
    A("des-x", () => { const i = selIdx; bldSet(c => { delete c[i].desire; }); });
    for(const b of body.querySelectorAll("[data-taboo]")) b.onclick = () => { const i = selIdx, id = b.dataset.taboo;
      bldSet(c => { c[i].id = id; }); log("forbidden", i, id); };
  }
  // B149 (U138 D, EV-298): Persona engravings (eidolon_reward_ids), Desire level (desire_talent_counts), Forbidden
  // sealed / unsealed (taboo_penalty). Saved in the team spec card entry; rules only warn (U91).
  function seaRows(e, v){
    const S = SEA.meta; if(!S || e.removed) return "";
    let h = "";
    const slots = S.slots[e.id], eng = e.engrave || [], season = member().season, chk = chkOk();
    const offS = (n, what) => season != null && season !== n ? ` <i class="dk-rule">${what} are Season ${n}; deck season is ${season === 0 ? "None" : season}</i>` : "";
    if(slots || eng.length){
      // B225 (U158): icon picker (the game's Lux / Umbra slot icons) + this combatant's Lux / Umbra against the cap
      const n = Math.max(slots || 2, eng.length);
      const lu = chk && chk.lux_umbra, cap = (lu && lu.cap) || S.cap || 5, ic = k => (S.engraves.find(o => o.kind === k) || {}).icon;
      const luTxt = lu ? `<div class="sea-lu">${["lux", "umbra"].map(k => `<span>${ic(k) ? `<img class="sea-ic" src="${CSB.imgUrl(ic(k))}" alt="">` : ""}${k === "lux" ? "Lux" : "Umbra"} <b class="${lu[k] > cap ? "bad" : ""}">${lu[k]}</b> / ${cap}</span>`).join("")}
        <small title="Persona engravings and gear (items, Lux / Umbra engravings) of this combatant; each type counts up to ${cap} in battle, the two together may go over">cards + gear · max ${cap} each</small></div>` : "";
      h += `<div class="bx-blk dk-sea"><div class="sx-k">Persona engravings <small>${slots ? `${slots} slots · the card's name follows the engraving types` : `<i class="dk-rule">not a Persona card: the game has no slots here (allowed)</i>`}${offS(3, "engravings")}</small></div>${luTxt}`
        + Array.from({length: n}, (_, k) => { const id = eng[k], o = S.engraves.find(x => x.id === id);
          return `<div class="sea-slot-row"><button class="sea-slot${engOpen === k ? " open" : ""}${id ? "" : " empty"}" data-slot="${k}" data-kind="${esc(o ? o.kind : "")}">${o && o.icon ? `<img class="sea-ic" src="${CSB.imgUrl(o.icon)}" alt="">` : `<span class="sea-ic"></span>`}<b>Slot ${k + 1}</b><span>${o ? esc(o.text) : id ? esc(id) : "empty · pick engraving"}</span></button>${id ? `<button class="sea-slotx" data-slot-x="${k}" title="Remove slot ${k + 1} engraving">×</button>` : ""}</div>`
            + (engOpen === k ? `<div class="sea-pick" data-pk="${k}"></div>` : ""); }).join("") + `</div>`;
    }
    const tal = v.talent_ids || [], cur = e.desire || {};
    const dc = v.desire_card;
    const des = dc ? [] : S.desire.filter(d => tal.includes(d.id) || cur[d.id] != null);
    if(dc){
      // B225 (U158): a levelled Desire card -- 0-3 per Desire type, its own type at least 1, total 1-3; the card's
      // level follows the total (the game's lv1 / lv2 / lv3 cards). No counts saved = level x its own type.
      const cnt = Object.keys(cur).length ? cur : {[dc.native]: dc.level}, tot = Object.values(cnt).reduce((a, x) => a + (+x || 0), 0);
      h += `<div class="bx-blk dk-sea"><div class="sx-k">Desire <small>own type ≥ 1 · total 1–${dc.max} = card level${offS(4, "Desire cards")}</small></div>`
        + S.desire.map(d => { const n = +cnt[d.id] || 0, own = d.id === dc.native, min = own ? 1 : 0;
          return `<div class="des-row"><span class="nm">${d.icon ? `<img class="sea-ic" src="${CSB.imgUrl(d.icon)}" alt="">` : ""}${esc(d.name)}${own ? " <small>card's own type</small>" : ""}</span>
            <span class="des-step"><button data-dstep="${d.id}" data-dd="-1" ${n <= min ? "disabled" : ""}>−</button><b>${n}</b><button data-dstep="${d.id}" data-dd="1" ${tot >= dc.max ? "disabled" : ""}>+</button></span></div>`; }).join("")
        + `<div class="des-lv">Card level <b>${tot}</b> · counts toward the team's Desire bonuses</div></div>`;
    }
    if(des.length){
      h += `<div class="bx-blk dk-sea"><div class="sx-k">Desire level <small>counts toward the team's Desire bonuses at 3 / 5 / 7</small></div>`
        + des.map(d => { const def = tal.filter(x => x === d.id).length, val = cur[d.id] != null ? cur[d.id] : def;
          return `<div class="dk-epi"><span><b>◆ ${esc(d.name)}</b><small>${cur[d.id] != null ? `set to ${cur[d.id]}` : `card default ${def}`}</small></span><input type="number" min="0" max="99" step="1" data-des="${d.id}" value="${val}"></div>`; }).join("")
        + (Object.keys(cur).length ? `<div class="bx-acts"><button data-act="des-x" title="Back to the card's own count">Reset level</button></div>` : "") + `</div>`;
    }
    if(v.grades && v.grades.length > 1){
      // B225 (U158): Multi-grade / multi-rarity season cards (Memory grades, Dish rarities, future season_power cards).
      const RN = {RARITY_COMMON: "Common", RARITY_UNCOMMON: "Uncommon", RARITY_RARE: "Rare", RARITY_LEGEND: "Legendary", RARITY_UNIQUE: "Mythic"};
      const isMem = v.grade_kind === "memory" || (!v.grade_kind && v.season === 5);
      const isDish = v.grade_kind === "dish";
      const heading = isMem ? "Memory grade" : (isDish ? "Dish rarity" : "Card rarity");
      const what = isMem ? "Memory cards" : (isDish ? "Dish cards" : "season cards");
      const sub = isMem
        ? "the run upgrades it; the picker shows the top grade by default"
        : "the picker shows the highest rarity by default";
      const chipLbl = g => isMem ? `${g.grade} · ${RN[g.rarity] || esc(g.rarity)}` : (RN[g.rarity] || esc(g.rarity));
      h += `<div class="bx-blk dk-sea"><div class="sx-k">${heading} <small>${sub}${v.season != null ? offS(v.season, what) : ""}</small></div>
        <div class="sx-dchips">${v.grades.map(g => `<button class="sx-chip ${g.id === e.id ? "on" : ""}" data-grade="${esc(g.id)}">${chipLbl(g)}</button>`).join("")}</div></div>`;
    }
    const tp = S.taboo.find(p => p.sealed === e.id || p.open === e.id);
    if(tp){
      h += `<div class="bx-blk dk-sea"><div class="sx-k">Forbidden card <small>sealed = the Curse you carry, unsealed = its reward card</small></div>
        <div class="sx-dchips">${[[tp.sealed, "Sealed (Curse)"], [tp.open, "Unsealed"]].map(([id, lb]) => `<button class="sx-chip ${id === e.id ? "on" : ""}" data-taboo="${esc(id)}">${lb}</button>`).join("")}</div></div>`;
    }
    return h;
  }
  function missingOwn(){
    const m = member(), chk = chkOk(), info = BLD.info;
    const present = new Set(chk ? chk.cards.map(v => v.base) : (m.cards || []).filter(e => !e.removed).map(e => e.id));
    return info.slots.filter(sl => !present.has(sl.base) && !(m.cards || []).some(e => !e.removed && (e.id === sl.base || sl.options.some(o => o.id === e.id))));
  }
  function paintUnique(body){
    const miss = missingOwn();
    body.innerHTML = `<button class="bx-back">‹ Back</button><div class="sx-k" style="margin:8px 0 4px">Own cards not in the deck</div>`
      + (miss.map(sl => { const o = sl.options[0] || {}; return `<button class="bx-row dk-uni" data-base="${esc(sl.base)}"><b>${esc(o.name || sl.base)}</b><small class="desc">${o.desc || ""}</small></button>`; }).join("")
        || `<div class="bx-empty">Every own card is in the deck.</div>`);
    body.querySelector(".bx-back").onclick = () => { mode = null; render(); };
    for(const b of body.querySelectorAll(".dk-uni")) b.onclick = () => {
      const base = b.dataset.base, sl = miss.find(s => s.base === base);
      const ids = new Set([base, ...((sl && sl.options) || []).map(o => o.id)]);
      mode = null;
      bldSet(c => {
        for(let j = c.length - 1; j >= 0; j--) if(c[j] && c[j].removed && ids.has(c[j].id)) c.splice(j, 1);
        c.push({id: base});
      });
      log("restore", base);
    };
  }
  function removeCard(i){
    bldSet(c => { if(i >= 0 && i < c.length) c.splice(i, 1); });
  }
  function paintCorruption(box){
    const m = member(), sets = corSets(), curId = m.corruption || "", cur = corFind(curId), ic = corIcon();
    const pills = cur && cur.grp.levels.length > 1
      ? `<div class="cor-pills">${cur.grp.levels.map(l => `<button type="button" class="cor-lv${l.id === curId ? " on" : ""}" data-cor="${esc(l.id)}" title="${esc(l.name)}">Lv.${l.level}</button>`).join("")}</div>` : "";
    const slotBody = cur
      ? `<div class="cor-meta"><div class="cor-ttl">${cur.lv.html_name || esc(cur.lv.name)}<span class="cor-tag">${cur.lv.kind === "stat" ? "Stat" : "Effect"}</span></div><div class="cor-desc desc">${cur.lv.html || esc(cur.lv.desc)}</div>${pills}</div>
         <button type="button" class="cor-clr" title="Remove Core of Mutation">×</button>`
      : (curId
        ? `<div class="cor-meta"><div class="cor-ttl">${esc(curId)}</div><div class="cor-desc">Unknown mutation id</div></div><button type="button" class="cor-clr" title="Remove Core of Mutation">×</button>`
        : `<div class="cor-meta"><div class="cor-empty">None equipped <small>· click to pick from ${sets.length} options</small></div></div>`);
    box.innerHTML = `<div class="sx-k cor-head">Core of Mutation <small>Save Data · 1 per character</small></div>
      <div class="cor-slot${curId ? " on" : ""}${corOpen ? " open" : ""}" role="button" tabindex="0" title="${corOpen ? "Click to collapse picker" : "Click to pick a Core of Mutation"}">
        ${ic ? `<img class="cor-ic" src="${ic}" alt="">` : `<span class="cor-ic cor-ic-fb">✦</span>`}${slotBody}
      </div>
      ${corOpen ? `<div class="cor-pick">
        <div class="cor-bar"><input class="cor-q" type="search" value="${esc(corQ)}" placeholder="Search ${sets.length} mutations by name or effect…">${curId ? `<button type="button" class="cor-clrtxt">× Clear</button>` : ""}</div>
        <div class="cor-list"></div>
      </div>` : ""}`;
    const slotEl = box.querySelector(".cor-slot");
    slotEl.onclick = ev => {
      if(ev.target.closest(".cor-clr") || ev.target.closest("[data-cor]")) return;
      corOpen = !corOpen; paintCorruption(box);
      if(corOpen){ const qi = box.querySelector(".cor-q"); if(qi) qi.focus(); }
    };
    slotEl.onkeydown = ev => { if(ev.key === "Enter" || ev.key === " "){ ev.preventDefault(); slotEl.click(); } };
    const clr = box.querySelector(".cor-clr");
    if(clr) clr.onclick = ev => { ev.stopPropagation(); setCorruption(""); };
    for(const b of slotEl.querySelectorAll("[data-cor]")) b.onclick = ev => { ev.stopPropagation(); setCorruption(b.dataset.cor); };
    if(!corOpen) return;
    const clrTxt = box.querySelector(".cor-clrtxt");
    if(clrTxt) clrTxt.onclick = () => setCorruption("");
    const listEl = box.querySelector(".cor-list");
    const renderList = () => {
      const q = corQ.trim().toLowerCase();
      const shown = q ? sets.filter(g => g.name.toLowerCase().includes(q)
        || (g.levels || []).some(l => (l.name || "").toLowerCase().includes(q) || stripMarkup(l.html || l.desc || "").toLowerCase().includes(q))) : sets;
      if(!shown.length){ listEl.innerHTML = `<div class="bx-note">No matching mutations.</div>`; return; }
      listEl.innerHTML = shown.map(g => {
        const active = g.levels.find(l => l.id === curId) || null;
        const defLv = active || g.levels[g.levels.length - 1];
        const lvs = g.levels.length > 1
          ? g.levels.map(l => `<button type="button" class="cor-lv${l.id === curId ? " on" : ""}" data-cor="${esc(l.id)}" data-set="${esc(g.set)}" title="${esc(stripMarkup(l.html || l.desc || ""))}">Lv.${l.level}</button>`).join("")
          : `<button type="button" class="cor-lv${defLv.id === curId ? " on" : ""}" data-cor="${esc(defLv.id)}" data-set="${esc(g.set)}">${defLv.id === curId ? "Equipped" : "Equip"}</button>`;
        return `<div class="cor-grp${active ? " on" : ""}" data-set="${esc(g.set)}" data-def="${esc(defLv.id)}">
          <div class="cor-gtop"><span class="cor-gnm">${g.html_name || esc(g.name)}</span><span class="cor-tag">${g.kind === "stat" ? "Stat" : "Effect"}</span></div>
          <div class="cor-desc desc">${defLv.html || esc(defLv.desc)}</div>
          <div class="cor-pills">${lvs}</div>
        </div>`;
      }).join("");
      const bySet = new Map(shown.map(g => [g.set, g]));
      for(const row of listEl.querySelectorAll(".cor-grp")){
        const g = bySet.get(row.dataset.set);
        const descEl = row.querySelector(".cor-desc");
        const active = g && g.levels.find(l => l.id === curId);
        const defLv = active || (g && g.levels[g.levels.length - 1]);
        row.onclick = ev => { if(!ev.target.closest("[data-cor]") && defLv) setCorruption(active ? "" : defLv.id); };
        row.onmouseleave = () => { if(defLv && descEl) descEl.innerHTML = defLv.html || esc(defLv.desc); };
        for(const b of row.querySelectorAll("[data-cor]")){
          const lv = g && g.levels.find(l => l.id === b.dataset.cor);
          b.onmouseenter = () => { if(lv && descEl) descEl.innerHTML = lv.html || esc(lv.desc); };
          b.onfocus = () => { if(lv && descEl) descEl.innerHTML = lv.html || esc(lv.desc); };
          b.onclick = ev => { ev.stopPropagation(); setCorruption(b.dataset.cor === curId ? "" : b.dataset.cor); };
        }
      }
    };
    renderList();
    if(corScroll) listEl.scrollTop = corScroll;
    listEl.onscroll = () => { corScroll = listEl.scrollTop; };
    const qi = box.querySelector(".cor-q");
    if(qi) qi.oninput = () => { corQ = qi.value; corScroll = 0; renderList(); };
  }
  function paintGear(body){
    body.innerHTML = `<div class="sx-k" style="margin-bottom:6px">Equipment <small>click a slot to pick, stars set the upgrade</small></div><div class="bx-gear"></div>
      <div class="bx-note">Equipment also shows on the Fragments &amp; gear screen. Its battle effects become statuses in the fight.</div>
      <div class="cor-box"></div>`;
    BX.gear(body.querySelector(".bx-gear"), member(), gst, changed);
    paintCorruption(body.querySelector(".cor-box"));
  }
  function changed(){ renderSlots(); render(); refreshDeckStats(); if(typeof bldCheck === "function") bldCheck(); }
  function paintChar(body){
    const info = BLD.info, chk = chkOk(), st = info.stats, m = member(), cf = corFind(m.corruption), ic = corIcon();
    const ego = info.ego_skill ? `<div class="bx-blk"><div class="sx-k">Ego skill</div><div class="bx-row static"><b>${esc(info.ego_skill.name)} <span class="dk-c">${info.ego_skill.cost}</span></b><small class="desc">${info.ego_skill.desc}</small></div></div>` : "";
    const elv = info.limit_breaks.map(b => `<div class="dk-e ${b.level <= info.limit ? "on" : ""}"><b>E${b.level}</b><span><b>${esc(b.title)}</b> <span class="desc">${b.desc}</span></span></div>`).join("");
    const corCard = m.corruption ? `<div class="bx-blk"><div class="sx-k">Core of Mutation <button type="button" class="cor-editlink">change</button></div>
      <div class="cor-sum">${ic ? `<img class="cor-ic" src="${ic}" alt="">` : ""}<div class="cor-meta"><b>${cf ? (cf.lv.html_name || esc(cf.lv.name)) : esc(m.corruption)}</b>${cf ? `<div class="cor-desc desc">${cf.lv.html || esc(cf.lv.desc)}</div>` : ""}</div></div></div>` : "";
    body.innerHTML = `<div class="bx-blk"><div class="sx-k">Battle start stats ${info.gear_in ? `<small>with fragments, equipment${m.corruption ? " &amp; mutation" : ""}</small>` : ""}</div>
        <div class="bx-stats"><span>ATK<b>${Math.round(st.atk)}</b></span><span>DEF<b>${Math.round(st.def)}</b></span><span>HP<b>${Math.round(st.hp)}</b></span>
        <span>Crit<b>${+(+st.crit).toFixed(2)}%</b></span><span>Crit Dmg<b>${+(+st.crit_dmg).toFixed(2)}%</b></span><span>Friendship<b>${info.friendship}</b></span></div></div>
      ${corCard}
      ${chk ? `<div class="bx-blk"><div class="sx-k">Faint Memory ${chk.points} / ${chk.cap}</div>${chk.lines.map(l => `<div class="bx-line"><span>${esc(l.what)}: ${esc(l.card)}</span><b>${l.points}</b></div>`).join("") || `<div class="bx-note">nothing costs points</div>`}
        ${chk.warnings.map(x => `<div class="bx-warn">${esc(x)}</div>`).join("")}${chk.notes.map(x => `<div class="bx-bad">${esc(x)}</div>`).join("")}</div>`
        : BLD.chk && BLD.chk.error ? `<div class="bx-bad">deck check failed: ${esc(BLD.chk.error)}</div>` : `<div class="bx-note">checking the deck…</div>`}
      ${ego}<div class="bx-blk"><div class="sx-k">Ego Manifestation <small>E${info.limit} active</small></div>${elv}</div>`;
    const ed = body.querySelector(".cor-editlink");
    if(ed) ed.onclick = () => { tab = "gear"; corOpen = true; render(); };
  }
  let _statSeq = 0;
  async function refreshDeckStats(){
    const seq = ++_statSeq, m = member();
    if(!m || !BLD.info) return;
    const cid = String(m.char_id);
    const tList = typeof team !== "undefined" && Array.isArray(team) ? team : null;
    const anyTeamGear = !!(tList && tList.some(x => x && ((x.gear || []).length)));
    const hasMod = !!(m.fragments || []).length || !!(m.gear || []).length || anyTeamGear || !!Object.keys(m.potential || {}).length || !!m.corruption;
    if(!hasMod && !BLD.info.gear_in) return;
    const payload = Object.assign({}, m, {char_id: cid}, tList ? {team: tList, slot: BLD.i} : {});
    const g = await api("api/gear/stats", payload);
    if(seq !== _statSeq || !BLD.info || String((member() || {}).char_id) !== cid) return;
    if(g){ BLD.info = Object.assign({}, BLD.info, {stats: Object.assign({}, BLD.info.stats, {atk: g.atk, def: g.def, hp: g.hp, crit: g.crit, crit_dmg: g.crit_dmg}), gear_in: hasMod}); if(tab === "char") render(); }
  }

  function render(){
    if(!host || !BLD.info || !host.querySelector(".sx-mid")) return;
    if(selIdx != null && selIdx >= (member().cards || []).length) selIdx = null;
    paintNav(); paintMid(); paintDet();
  }
  return {open, render, get sel(){ return selIdx; }, select(i){ selIdx = i; mode = null; tab = "card"; render(); }};
})();
