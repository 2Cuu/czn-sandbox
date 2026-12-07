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
  const gItem = id => GEAR.meta && GEAR.meta.gear.find(x => x.id === id);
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
      const eb = row.querySelector("[data-engadd]"); if(eb) eb.onclick = ev => { ev.stopPropagation(); st.eng = st.eng === ty ? "" : ty; gear(host, m, st, onChange); };
      const el = row.querySelector(".bx-engl"); if(el){ const S = SEA.meta, s = m.season;
        engPick(el, S.gear_engraves.filter(o => s == null || o.season === s), {kinds: s == null ? null : undefined, onPick: id => { const {cur} = gearOf(m, ty);
          if(cur && id){ cur.engrave = (cur.engrave || []).concat([id]); console.info("[bx] gear", ty, "engrave", id); } st.eng = ""; onChange(); }}); }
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
      return `<span class="bx-chipx" title="${esc(o ? o.text : id)}">${o && o.icon ? `<img class="sea-ic" src="${img(o.icon)}" alt="">` : ""}<em>${esc(o ? o.type : "?")}</em> ${esc(o ? o.text : id)}${off(o && o.season)}<button data-engx="${k}" title="Remove this engraving">×</button></span>`; }).join("");
    const same = GEAR.meta.gear.filter(x => x.type === it.type && x.id !== it.id && (!x.chaos || ham.includes(x.id)));
    const kinds = [...new Set(offer.map(o => o.type))].join(" / ");
    return `<div class="bx-eqx">${showEng ? `<div class="bx-eqxk">Engravings <small>${kinds ? esc(kinds) + " · " : ""}${s == null ? "Season 2 arena, Season 3 Lux / Umbra" : `deck season ${s}`}</small></div>${chips}
      ${offer.length ? `<button class="bx-engadd" data-engadd>${st && st.eng === it.type ? "Close" : "+ add engraving…"}</button>${st && st.eng === it.type ? `<div class="bx-engl"></div>` : ""}` : ""}` : ""}
      ${showHam ? `<div class="bx-eqxk">God's Hammer <small>${it.hammer ? "adds another item's effect at this item's stars" : "<i class='dk-rule'>the game does not allow it on this item (allowed here)</i>"}${off(2)}</small></div>
      <select data-ham title="God's Hammer"><option value="">none</option>${same.map(x => `<option value="${esc(x.id)}" ${ham[0] === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}</div>`;
  }
  // B225 (U158): engraving list with the game's Lux / Umbra (and arena) icons -- tabs per type, click = pick.
  //   opts: [{id, kind, type, icon, text, fits?}], o.cur = the set id, o.onPick(id or "")
  function engPick(box, opts, o){
    const kinds = [...new Set(opts.map(x => x.kind))];
    let k = box.dataset.k && kinds.includes(box.dataset.k) ? box.dataset.k : (o.kind && kinds.includes(o.kind) ? o.kind : kinds[0]);
    const paint = () => {
      const ty = kinds.map(x => { const f = opts.find(y => y.kind === x) || {};
        return `<button class="sea-tab ${x === k ? "on" : ""}" data-k="${esc(x)}">${f.icon ? `<img class="sea-ic" src="${img(f.icon)}" alt="">` : ""}${esc(f.type || x)} <small>${opts.filter(y => y.kind === x).length}</small></button>`; }).join("");
      box.innerHTML = `<div class="sea-tabs">${ty}${o.cur != null ? `<button class="sea-tab sea-none" data-pick="">— empty —</button>` : ""}</div><div class="sea-list">`
        + opts.filter(x => x.kind === k).map(x => `<button class="sea-opt ${x.id === o.cur ? "on" : ""}" data-pick="${esc(x.id)}" title="${esc(x.id)}">${x.icon ? `<img class="sea-ic" src="${img(x.icon)}" alt="">` : ""}<span>${x.fits === false ? `<i class="dk-rule">does not fit this card</i> ` : ""}${esc(x.text)}${x.classes && x.classes.length ? ` <small>(${esc(x.classes.join("/"))})</small>` : ""}</span></button>`).join("") + `</div>`;
      for(const b of box.querySelectorAll(".sea-tab[data-k]")) b.onclick = ev => { ev.stopPropagation(); k = box.dataset.k = b.dataset.k; paint(); };
      for(const b of box.querySelectorAll("[data-pick]")) b.onclick = ev => { ev.stopPropagation(); o.onPick(b.dataset.pick); };
    };
    paint();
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
      pkl.innerHTML = list.map(x => `<button class="bx-g ${it && it.id === x.id ? "on" : ""}" data-id="${x.id}" title="${esc(stripMarkup((x.stars[4] || {}).text || ""))}">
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
  return {nav, wireNav, go, gear, gearOf, gIcon, stepper, pips, portrait, charOf, EQT, engPick};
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
.bx-eqx{margin:6px 0 2px;padding:6px 8px;border-top:1px solid rgba(120,160,220,.15);display:flex;flex-direction:column;gap:4px}
.bx-eqxk{font-size:11px;color:#9fb3d1}.bx-eqxk small{color:#6f819c;margin-left:4px}
.bx-eqx select{background:#0e141d;color:#d8e2f0;border:1px solid #2a3a52;border-radius:4px;padding:3px 4px;font-size:12px;max-width:100%}
.bx-chipx{display:flex;align-items:flex-start;gap:6px;font-size:12px;background:rgba(80,140,255,.08);border:1px solid rgba(120,170,255,.25);border-radius:4px;padding:3px 6px;color:#cfe0ff}
.bx-chipx em{font-style:normal;color:#78d2ff;white-space:nowrap}.bx-chipx button{margin-left:auto;background:none;border:0;color:#ff8a8a;cursor:pointer}
.dk-sea select,.dk-sea input{background:#0e141d;color:#d8e2f0;border:1px solid #2a3a52;border-radius:4px;padding:3px 4px;font-size:12px}
.dk-sea select{max-width:260px}.dk-sea input{width:58px}
/* B225: season selector, engraving picker with icons, Desire steppers, Memory grades */
.sea-ic{width:18px;height:18px;object-fit:contain;flex:0 0 auto;vertical-align:middle}
.bx-chipx .sea-ic{width:16px;height:16px}
.bx-engadd{align-self:flex-start;background:#121a28;color:#cfe0ff;border:1px solid #2a3a52;border-radius:4px;padding:3px 8px;font-size:12px;cursor:pointer}
.sea-tabs{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}
.sea-tab{display:flex;align-items:center;gap:5px;background:#101623;color:#b9c7dc;border:1px solid #27344b;border-radius:4px;padding:3px 8px;font-size:12px;cursor:pointer}
.sea-tab.on{background:#1d2a44;color:#fff;border-color:#4a6aa8}.sea-tab small{opacity:.6}
.sea-list{display:flex;flex-direction:column;gap:3px;max-height:260px;overflow-y:auto;scrollbar-width:thin}
.sea-opt{display:flex;align-items:flex-start;gap:7px;text-align:left;background:#0e141d;color:#d8e2f0;border:1px solid #223047;border-radius:4px;padding:4px 7px;font-size:12px;line-height:1.35;cursor:pointer}
.sea-opt:hover{border-color:#4a6aa8;background:#131c2b}.sea-opt.on{border-color:#7aa2ff;background:#18233a}
.sea-opt small{color:#7d8ca5}
.dk-season{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:6px;font-size:12px;color:#9fb3d1}
.dk-season .sx-chip{padding:2px 9px;font-size:12px}
.sea-lu{display:flex;gap:10px;align-items:center;font-size:12px;color:#c9d6ea;margin:2px 0 6px}
.sea-lu span{display:flex;align-items:center;gap:4px}.sea-lu b.bad{color:#ff8a7a}
.sea-slot{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:#0e141d;color:#d8e2f0;border:1px solid #223047;border-radius:4px;padding:5px 8px;font-size:12px;cursor:pointer;margin:2px 0}
.sea-slot.open{border-color:#7aa2ff}.sea-slot b{white-space:nowrap;color:#9fb3d1;font-weight:600}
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
