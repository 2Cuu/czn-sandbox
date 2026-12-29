// B64 (B46, U93): the Epiphany choice and Add-card dialogs in the builder screens' dark three-column look
// (.sx.bx, like the deck / stage select screens) instead of the old lab dialogs.
//   Epiphany (#epiDlg): left  = the card as it plays now, Neutral / Divine switch, what is set (+ remove), filters
//                               (the game offers / outside its rules / all), gods for Divine, search
//                       middle = the Epiphanies as tiles (gods as sections); hover = details, click = set it
//                       right  = the hovered (else the set) Epiphany: text, god, in-game draw chance, cost change, the
//                                game rules it breaks (B54: allowed, only a warning), Set / None buttons
//   Add card (#poolDlg): left = search + the pool groups (Neutral, Monster, Forbidden, ...) with counts, deck numbers
//                        middle = card faces; hover = details, click = add a copy (flash)
//                        right  = the hovered card big, its kind / Faint Memory points / keywords / text, copies in
//                                 the deck, Add button
// Data and rules stay in app.html: /api/builder/epiphanies (every Epiphany + why, B54), /api/builder/pool, bldSet.
"use strict";
const PICKUI = (() => {
  const E = {i: 0, k: "neutral", o: null, filt: "game", god: "", q: "", hov: null, seq: 0};
  const P = {hov: null, cat: "", cost: "", varSel: Object.create(null), poolPending: new Map(), otherPending: new WeakMap(), otherErrors: new WeakSet()};
  const RAR_LABEL = {RARITY_COMMON: "Common", RARITY_UNCOMMON: "Uncommon", RARITY_RARE: "Rare", RARITY_LEGEND: "Legendary", RARITY_UNIQUE: "Mythic"};
  const CORE_POOL_CATS = new Set(["CARD_ATK", "CARD_SKILL", "CARD_POWER"]);
  const POOL_CATS = [
    ["CARD_ATK", "Attack", "Attack", "atk"],
    ["CARD_SKILL", "Skill", "Skill", "skill"],
    ["CARD_POWER", "Upgrade", "Upgrade", "power"],
    ["CARD_ABNORM", "Status", "Status Ailment", "abnorm"],
    ["CARD_CURSE", "Curse", "Curse", "curse"],
    ["CARD_COOK1", "Seeded", "Dish · Seeded", "cook1"],
    ["CARD_COOK2", "Spiritbeast", "Dish · Spiritbeast", "cook2"],
    ["CARD_COOK3", "Swarm", "Dish · Swarm", "cook3"],
  ];
  const POOL_COSTS = [
    ["0", "0", "0 AP"], ["1", "1", "1 AP"], ["2", "2", "2 AP"], ["3", "3", "3 AP"],
    ["4+", "4+", "4 or more AP"], ["x", "X", "X-cost cards"], ["none", "—", "Special / no AP cost"],
  ];
  const fmtCost = v => (+v === -1 ? "X" : +v < 0 ? "—" : String(v ?? 0));
  const catIc = k => (typeof ART !== "undefined" && ART.ok) ? `<img class="pk-cat-ic" src="${img("card/icon_category_card_" + k + ".sct")}" alt="">` : "";
  const log = (...x) => console.info("[pick]", ...x);
  const godName = g => typeof godLabel === "function" ? godLabel(g) : (g ? g.charAt(0) + g.slice(1).toLowerCase() : "");
  const godIc = g => (g && typeof ART !== "undefined" && ART.ok && typeof godItxtPath === "function") ? `<img class="pk-god-ic" src="${img(godItxtPath(g))}" alt="">` : "";
  const pct = (x, sum) => (100 * x.weight / (sum || 1)).toFixed(1) + "%";
  const costTxt = c => {
    if(!c || !c[0] || c[0] === "none" || c[0] === "MATHSIGN_NONE") return "";
    const k = c[0], v = Number(c[1]);
    if(k === "MATHSIGN_SET") return Number.isFinite(v) ? `cost = ${v}` : "";
    if(!v) return "";
    const s = {MATHSIGN_ADD: "+", MATHSIGN_PLUS: "+", MATHSIGN_SUBTRACT: "−", MATHSIGN_SUBTRACT_MIN_0: "−", MATHSIGN_SUBTRACT_MIN_1: "−", MATHSIGN_MINUS: "−"}[k];
    if(!s) return `cost ${k} ${v}`;
    if(v < 0) return `cost ${s === "−" ? "+" : "−"}${-v}`;
    return `cost ${s}${v}`;
  };

  // ================= Epiphany =================
  function shell(d, id){
    if(d.querySelector("#" + id)) return d.querySelector("#" + id);
    d.classList.add("pkdlg");
    d.innerHTML = `<div class="bar pk-bar"><h3 id="epiTitle">Epiphany</h3><button onclick="epiDlg.close()">Close</button></div>
      <div id="${id}" class="sx bx pk"><div class="sx-nav bx-navcol"></div><div class="sx-mid"><div class="sx-midhead"></div><div id="epiOpts" class="sx-list pk-list"></div></div><div class="sx-det"></div></div>`;
    if(!d._pkCleanBound){
      d._pkCleanBound = true;
      d.addEventListener("close", () => {
        E.seq++; E.hov = null;
        const tip = document.getElementById("tip");
        if(tip && d.contains(tip)) document.body.appendChild(tip);
        d.innerHTML = "";
      });
    }
    return d.querySelector("#" + id);
  }
  async function epi(i, k){
    const d = $("#epiDlg"); shell(d, "epiBoard");
    Object.assign(E, {i, k, o: null, hov: null, q: E.i === i && E.k === k ? E.q : "", god: ""});
    if(!d.open) d.showModal();
    $("#epiTitle").textContent = (k === "neutral" ? "◆ Neutral Epiphany" : "✦ Divine Epiphany") + " — loading…";
    paintEpi();
    const m = team[BLD.i], e = m.cards[i], seq = ++E.seq;
    let o;
    try{
      const r = await fetch(`api/builder/epiphanies/${encodeURIComponent(m.char_id)}?card=${encodeURIComponent(e.id)}&neutral=${encodeURIComponent(k === "divine" ? (e.neutral || "") : "")}`);
      o = r.ok ? await r.json() : {neutral: [], divine: [], why: "server error"};
    }catch(_){ o = {neutral: [], divine: [], why: "network error"}; }
    if(seq !== E.seq) return;
    E.o = o;
    const all = o[k] || [], cur = all.find(x => x.id === e[k]);
    // start on "the game offers" unless it has none or the set one is outside the rules
    E.filt = !all.some(x => !(x.why || []).length) || (cur && (cur.why || []).length) ? "all" : "game";
    log("open", k, e.id, all.length, "listed");
    paintEpi();
    setTimeout(() => { const q = d.querySelector(".pk-q"); if(q) q.focus(); }, 30);
  }
  function lists(){
    const all = (E.o && E.o[E.k]) || [], ok = all.filter(x => !(x.why || []).length), out = all.filter(x => (x.why || []).length);
    const q = E.q.toLowerCase();
    let shown = E.filt === "game" ? ok : E.filt === "out" ? out : all;
    if(E.k === "divine" && E.god) shown = shown.filter(x => x.god === E.god);
    if(q) shown = shown.filter(x => (x.id + " " + stripMarkup(x.text || "")).toLowerCase().includes(q));
    return {all, ok, out, shown, sum: ok.reduce((a, x) => a + x.weight, 0)};
  }
  function paintEpi(){
    const B = $("#epiBoard"); if(!B) return;
    const m = team[BLD.i], e = m && m.cards[E.i]; if(!e) return;
    const L = lists(), v = BLD.chk && (BLD.chk.cards || []).find(x => x.index === E.i);
    const name = (v && v.name) || e.id;
    $("#epiTitle").textContent = `${E.k === "neutral" ? "◆ Neutral" : "✦ Divine"} Epiphany · ${name}`;
    // ---- left
    const nav = B.querySelector(".sx-nav"), keepQ = E.q;
    const cv = v ? Object.assign({art: {}}, v, {uid: "pkc", playable: true, base_cost: v.cost}) : null;
    const gods = [...new Set(L.all.map(x => x.god).filter(Boolean))];
    const setTxt = id => { const x = L.all.find(y => y.id === id); return x ? x.text : esc(id); };
    nav.innerHTML = `<div class="sx-groups pk-nav">
        ${cv ? `<div class="pk-card">${cardHtml(cv, true)}</div>` : ""}
        <div class="pk-slot"><button class="sx-chip ${E.k === "neutral" ? "on" : ""}" data-k="neutral">◆ Neutral</button><button class="sx-chip ${E.k === "divine" ? "on" : ""}" data-k="divine">✦ Divine</button></div>
        <div class="sx-sec">Set now</div><div class="pk-cur">${e[E.k] ? `<div class="desc">${setTxt(e[E.k])}</div><button class="pk-none" data-sid="">Remove</button>` : `<span class="mut">none</span>`}</div>
        <div class="sx-search"><input class="pk-q" placeholder="search text / id" value="${esc(keepQ)}"></div>
        <div class="sx-sec">Show</div>
        ${[["game", "The game offers", L.ok.length], ["out", "Outside its rules", L.out.length], ["all", "All", L.all.length]].map(([f, t, n]) =>
          `<button class="sx-grp pk-f ${E.filt === f ? "on" : ""} ${f === "out" ? "pk-fout" : ""}" data-f="${f}"><span>${t}</span><small>${n}</small></button>`).join("")}
        ${E.k === "divine" && gods.length ? `<div class="sx-sec">God</div><button class="sx-grp pk-g ${!E.god ? "on" : ""}" data-g=""><span>All gods</span></button>` +
          gods.map(g => `<button class="sx-grp pk-g ${E.god === g ? "on" : ""}" data-g="${esc(g)}"><span>${godIc(g)}${esc(godName(g))}</span><small>${L.all.filter(x => x.god === g && (E.filt === "all" || (E.filt === "game") === !(x.why || []).length)).length}</small></button>`).join("") : ""}
        ${E.o && (E.o.why || (E.k === "divine" && E.o.divine_why)) ? `<div class="bx-help">${esc(E.o.why || E.o.divine_why)}</div>` : ""}
      </div>`;
    nav.querySelectorAll("[data-k]").forEach(b => b.onclick = () => { if(b.dataset.k !== E.k) epi(E.i, b.dataset.k); });
    nav.querySelectorAll(".pk-f").forEach(b => b.onclick = () => { E.filt = b.dataset.f; paintEpi(); });
    nav.querySelectorAll(".pk-g").forEach(b => b.onclick = () => { E.god = b.dataset.g; paintEpi(); });
    const qi = nav.querySelector(".pk-q");
    qi.oninput = () => { E.q = qi.value; paintEpiMid(); };
    qi.onkeydown = ev => {
      if(ev.key === "Escape" && E.q){ ev.preventDefault(); ev.stopPropagation(); E.q = qi.value = ""; paintEpiMid(); }
      else if(ev.key === "Enter"){
        const sh = lists().shown;
        if(sh.length === 1){ ev.preventDefault(); choose(sh[0].id); }
      }
    };
    const none = nav.querySelector(".pk-none"); if(none) none.onclick = () => choose("");
    paintEpiMid();
  }
  function paintEpiMid(){
    const B = $("#epiBoard"), m = team[BLD.i], e = m.cards[E.i], L = lists();
    const head = B.querySelector(".sx-midhead"), box = B.querySelector("#epiOpts");
    head.innerHTML = `<div class="sx-htitle">${E.filt === "game" ? "The game offers" : E.filt === "out" ? "Outside the game's rules" : "Every Epiphany"} <small>${L.shown.length} shown${E.o ? "" : " · loading…"}</small></div>
      ${E.filt !== "game" && L.out.length ? `<div class="pk-hint">Ones outside the game's rules can be set here: the deck check and the battle log show a warning.</div>` : ""}`;
    const tile = x => { const w = (x.why || []).join("; ");
      return `<div class="eopt pk-o ${e[E.k] === x.id ? "on" : ""} ${w ? "rule" : ""}" data-sid="${esc(x.id)}">
        <div class="pk-ot">${x.god ? `<em class="pk-god">${godIc(x.god)}${esc(godName(x.god))}</em>` : ""}${w ? `<em class="pk-w">rule</em>` : `<em class="pk-p">${pct(x, L.sum)}</em>`}${costTxt(x.cost) ? `<em>${esc(costTxt(x.cost))}</em>` : ""}</div>
        <div class="desc">${x.text}</div>${w ? `<small class="ewhy">${esc(w)}</small>` : ""}</div>`; };
    let html;
    if(!E.o) html = `<div class="bx-empty">Loading…</div>`;
    else if(!L.shown.length) html = `<div class="bx-empty">${E.filt === "game" && !L.ok.length ? "The game offers none here — see “Outside its rules”." : "Nothing matches."}</div>`;
    else if(E.k === "divine" && !E.god){
      const gods = [...new Set(L.shown.map(x => x.god || ""))];
      html = gods.map(g => `<div class="sx-k pk-sec">${g ? godIc(g) + esc(godName(g)) + "’s Epiphany" : "Other"}</div><div class="pk-grid">${L.shown.filter(x => (x.god || "") === g).map(tile).join("")}</div>`).join("");
    } else html = `<div class="pk-grid">${L.shown.map(tile).join("")}</div>`;
    const keep = box.scrollTop; box.innerHTML = html; box.scrollTop = keep;
    box.querySelectorAll(".pk-o").forEach(t => {
      t.onmouseenter = () => { E.hov = t.dataset.sid; paintEpiDet(); };
      t.onclick = () => choose(t.dataset.sid);
    });
    paintEpiDet();
  }
  function paintEpiDet(){
    const B = $("#epiBoard"), m = team[BLD.i], e = m.cards[E.i], L = lists(), det = B.querySelector(".sx-det");
    const x = L.all.find(y => y.id === E.hov) || L.all.find(y => y.id === e[E.k]);
    if(!x){ det.innerHTML = `<div class="bx-empty">Point at an Epiphany to see it here.<br><small>Click one to put it on the card.</small></div>`; return; }
    const w = x.why || [], set = e[E.k] === x.id;
    det.innerHTML = `<div class="sx-dhead"><div class="sx-crumb">${E.k === "neutral" ? "◆ Neutral" : "✦ Divine"} Epiphany${x.god ? " · " + godIc(x.god) + esc(godName(x.god)) : ""}</div>
        <div class="sx-dtitle pk-dt">${esc(x.id)}</div>
        <div class="sx-dtags">${set ? `<em class="t-cur">set on this card</em>` : ""}${w.length ? `<em class="t-boss">outside the game's rules</em>` : `<em>the game offers it</em>`}${costTxt(x.cost) ? `<em class="t-promo">${esc(costTxt(x.cost))}</em>` : ""}</div></div>
      <div class="bx-body">
        <div class="bx-blk"><div class="sx-k">Effect</div><div class="desc pk-big">${x.text}</div></div>
        ${w.length ? `<div class="bx-blk"><div class="sx-k">Game rules it breaks</div>${w.map(r => `<div class="bx-warn">${esc(r)}</div>`).join("")}<div class="bx-note">Allowed here: it plays in battle, the deck shows a warning.</div></div>`
          : `<div class="bx-blk"><div class="sx-k">In-game draw</div><div class="pk-line"><span>weight</span><b>${x.weight}</b></div><div class="pk-line"><span>chance among the ones offered</span><b>${pct(x, L.sum)}</b></div></div>`}
        <div class="bx-acts"><button class="bx-pri pk-set" ${set ? "disabled" : ""}>${set ? "Set" : "Set this Epiphany"}</button>${e[E.k] ? `<button class="pk-clr">Remove</button>` : ""}</div>
      </div>`;
    const s = det.querySelector(".pk-set"); if(s) s.onclick = () => choose(x.id);
    const c = det.querySelector(".pk-clr"); if(c) c.onclick = () => choose("");
  }
  function choose(sid){
    const i = E.i, k = E.k; log("set", k, i, sid || "(none)");
    $("#epiDlg").close();
    bldSet(c => { if(sid) c[i][k] = sid; else delete c[i][k]; });
  }

  // ================= Add card =================
  function poolShell(){
    const d = $("#poolDlg");
    if(d.querySelector("#poolBoard")) return;
    d.classList.add("pkdlg");
    d.innerHTML = `<div class="bar pk-bar"><h3>Add a card</h3><button class="primary" onclick="poolDlg.close()">Done</button></div>
      <div id="poolBoard" class="sx bx pk"><div class="sx-nav bx-navcol"><div class="sx-groups pk-nav"><div class="sx-search"><input id="poolQ" class="pk-q" placeholder="search name / text"></div>
        <div class="sx-sec">Card pool</div><div id="pkGroups"></div><div id="pkFilters"></div><div class="pk-deck"></div></div></div>
        <div class="sx-mid"><div class="sx-midhead"></div><div id="poolOpts" class="sx-list pgrid"></div></div><div class="sx-det"></div></div>`;
    const pq = d.querySelector("#poolQ");
    pq.oninput = () => { P.poolPage = 0; paintPool(); };
    pq.onkeydown = ev => {
      if(ev.key === "Escape" && pq.value){ ev.preventDefault(); ev.stopPropagation(); pq.value = ""; P.poolPage = 0; paintPool(); }
      else if(ev.key === "Enter"){
        const {cards} = poolData();
        if(cards.length === 1){
          const tile = $("#poolOpts [data-add]");
          if(tile){ ev.preventDefault(); tile.click(); }
        }
      }
    };
    if(!d._pkCleanBound){
      d._pkCleanBound = true;
      d.addEventListener("close", () => {
        clearTimeout(P._fmTimer);
        P.hov = null;
        const tip = document.getElementById("tip");
        if(tip && d.contains(tip)) document.body.appendChild(tip);
        d.innerHTML = "";
      });
    }
  }
  function poolMessage(message){
    const B = $("#poolBoard"); if(!B) return;
    $("#pkGroups").innerHTML = "";
    const flt = $("#pkFilters"); if(flt) flt.innerHTML = "";
    B.querySelector(".pk-deck").innerHTML = "";
    B.querySelector(".sx-midhead").innerHTML = "";
    B.querySelector(".sx-det").innerHTML = "";
    $("#poolOpts").innerHTML = `<div class="bx-empty">${esc(message)}</div>`;
  }
  async function pool(){
    poolShell();
    const m = team[BLD.i], d = $("#poolDlg"), cid = String(m.char_id);
    if(!d.open){ d.showModal(); P.hov = null; P.cat = ""; P.cost = ""; P.varSel = Object.create(null); P.poolPage = 0; setTimeout(() => $("#poolQ").focus(), 30); }
    if(!BLD.pool[cid]){
      poolMessage("Loading…");
      let pending = P.poolPending.get(cid);
      if(!pending){
        pending = (async () => { const r = await fetch(`api/builder/pool/${encodeURIComponent(cid)}`);
          if(!r.ok) throw Error("Could not load cards"); return r.json(); })();
        P.poolPending.set(cid, pending);
      }
      try { BLD.pool[cid] = await pending; }
      catch(e){ if(d.open && String(team[BLD.i]?.char_id) === cid)
          poolMessage("Could not load cards. Close and try again.");
        return; }
      finally { if(P.poolPending.get(cid) === pending) P.poolPending.delete(cid); }
    }
    if(d.open && String(team[BLD.i]?.char_id) === cid) paintPool();
  }
  // Cache normalized text per card object, invalidating when any searchable field changes.
  // Weak keys release both card and text when a pool is discarded.
  const poolSearchCache = new WeakMap();
  function poolSearchText(c){
    const name = c.name, desc = c.desc || "", talents = (c.talents || []).join(" ");
    let value = poolSearchCache.get(c);
    if(!value || value.name !== name || value.desc !== desc || value.talents !== talents){
      value = {name, desc, talents, text:(name + " " + stripMarkup(desc) + " " + talents).toLowerCase()};
      poolSearchCache.set(c, value);
    }
    return value.text;
  }
  const catOk = c => !P.cat || c.category === P.cat;
  const costOk = c => {
    if(!P.cost) return true;
    const v = Number(c.cost);
    if(P.cost === "x") return v === -1 || Boolean(c.x_cost);
    if(P.cost === "none") return v < -1;
    if(P.cost === "4+") return v >= 4;
    return v === Number(P.cost);
  };
  const seaOkFor = (c, grpLabel) => { const s = team[BLD.i].season; return grpLabel === "Other" || s == null || BLD.poolAllSeasons || c.season == null || c.season === s; };
  function poolData(){
    const m = team[BLD.i], Pl = BLD.pool[String(m.char_id)] || {groups: []};
    const isVisGrp = x => x.lazy || x.cards.some(c => seaOkFor(c, x.label));
    if(!BLD.poolKind || !Pl.groups.some(x => x.label === BLD.poolKind && isVisGrp(x))){
      const first = Pl.groups.find(isVisGrp) || Pl.groups[0];
      BLD.poolKind = first ? first.label : "";
    }
    const g = Pl.groups.find(x => x.label === BLD.poolKind) || {cards: []};
    const visCards = BLD.poolKind === "Other"
      ? (g.lazy ? [] : g.cards)
      : Pl.groups.flatMap(x => (x.lazy || x.label === "Other") ? [] : x.cards.filter(c => seaOkFor(c, x.label)));
    const presentCats = new Set(visCards.map(c => c.category).filter(Boolean));
    const hasNoneCost = visCards.some(c => Number(c.cost) < -1);
    if(P.cat && !CORE_POOL_CATS.has(P.cat) && !presentCats.has(P.cat)) P.cat = "";
    if(P.cost === "none" && !hasNoneCost) P.cost = "";
    const q = ($("#poolQ").value || "").toLowerCase();
    const baseCards = g.cards.filter(c => seaOkFor(c, g.label));
    const cards = baseCards.filter(c => catOk(c) && costOk(c) && (!q || poolSearchText(c).includes(q)));
    return {Pl, g, q, baseCount: baseCards.length, cards, presentCats, hasNoneCost};
  }
  function copies(id){ return (team[BLD.i].cards || []).filter(e => e.id === id && !e.removed).length; }
  function copiesOf(c){
    if(c && Array.isArray(c.grades) && c.grades.length > 1){
      const ids = new Set(c.grades.map(g => g.id));
      return (team[BLD.i].cards || []).filter(e => !e.removed && ids.has(e.id)).length;
    }
    return c ? copies(c.id) : 0;
  }
  function activeVariant(c){
    if(!c || !Array.isArray(c.variants) || c.variants.length <= 1) return c;
    const chosen = P.varSel[c.id];
    return (chosen && c.variants.find(v => v.id === chosen)) || c.variants.find(v => v.id === c.id) || c.variants[c.variants.length - 1] || c;
  }
  function clearPoolFilters(){
    P.cat = ""; P.cost = ""; P.poolPage = 0;
    const qEl = $("#poolQ"); if(qEl) qEl.value = "";
    paintPool();
  }
  function paintPool(){
    const B = $("#poolBoard"); if(!B) return;
    const cid = String(team[BLD.i]?.char_id);
    if(!BLD.pool[cid]){ poolMessage(P.poolPending.has(cid) ? "Loading…" : "Could not load cards. Close and try again."); return; }
    const {Pl, g, q, baseCount, cards, presentCats, hasNoneCost} = poolData(), m = team[BLD.i], chk = BLD.chk && !BLD.chk.error ? BLD.chk : null;
    const hasFilter = Boolean(P.cat || P.cost || q);
    $("#pkGroups").innerHTML = Pl.groups.map(x => {
      if(x.lazy) return [x, x.count, x.count];
      const baseN = x.cards.filter(c => seaOkFor(c, x.label)).length;
      const matchN = hasFilter ? x.cards.filter(c => seaOkFor(c, x.label) && catOk(c) && costOk(c) && (!q || poolSearchText(c).includes(q))).length : baseN;
      return [x, matchN, baseN];
    }).filter(([x, , baseN]) => baseN || x.label === BLD.poolKind)
      .map(([x, n]) => `<button class="sx-grp ${x.label === BLD.poolKind ? "on" : ""}${hasFilter && !x.lazy && !n ? " is-zero" : ""}" data-g="${esc(x.label)}"><span>${esc(x.label)}</span><small>${n}</small></button>`).join("");
    const flt = $("#pkFilters");
    if(flt){
      const knownCatKeys = new Set(POOL_CATS.map(([k]) => k));
      const extraCats = [...presentCats].filter(k => !knownCatKeys.has(k)).sort().map(k => {
        const short = String(k).replace(/^CARD_/, "").toLowerCase();
        const lbl = short.replace(/_/g, " ").replace(/\b\w/g, ch => ch.toUpperCase());
        return [k, lbl, lbl, ""];
      });
      const cats = POOL_CATS.filter(([k]) => CORE_POOL_CATS.has(k) || presentCats.has(k) || P.cat === k).concat(extraCats);
      const costs = POOL_COSTS.filter(([k]) => k !== "none" || hasNoneCost || P.cost === "none");
      const anyChip = Boolean(P.cat || P.cost);
      flt.innerHTML = `<div class="sx-sec pk-filt-hd"><span>Card type</span>${anyChip ? `<button type="button" class="pk-fclr" data-fclr="1">Reset</button>` : ""}</div>
        <div class="pk-chips"><button type="button" class="sx-chip ${!P.cat ? "on" : ""}" data-pcat="">All</button>${cats.map(([k, lbl, tip, ic]) =>
          `<button type="button" class="sx-chip ${P.cat === k ? "on" : ""}" data-pcat="${esc(k)}" title="${esc(tip)}">${ic ? catIc(ic) : ""}${esc(lbl)}</button>`).join("")}</div>
        <div class="sx-sec pk-filt-hd"><span>Cost (AP)</span></div>
        <div class="pk-chips"><button type="button" class="sx-chip ${!P.cost ? "on" : ""}" data-pcost="">All</button>${costs.map(([k, lbl, tip]) =>
          `<button type="button" class="sx-chip ${P.cost === k ? "on" : ""}" data-pcost="${esc(k)}" title="${esc(tip)}">${esc(lbl)}</button>`).join("")}</div>`;
      flt.querySelectorAll("[data-pcat]").forEach(b => b.onclick = () => {
        const v = b.dataset.pcat;
        P.cat = (v && P.cat === v) ? "" : v;
        P.poolPage = 0; $("#poolOpts").scrollTop = 0; paintPool();
      });
      flt.querySelectorAll("[data-pcost]").forEach(b => b.onclick = () => {
        const v = b.dataset.pcost;
        P.cost = (v && P.cost === v) ? "" : v;
        P.poolPage = 0; $("#poolOpts").scrollTop = 0; paintPool();
      });
      const rc = flt.querySelector("[data-fclr]");
      if(rc) rc.onclick = () => { P.cat = ""; P.cost = ""; P.poolPage = 0; $("#poolOpts").scrollTop = 0; paintPool(); };
    }
    $("#pkGroups").querySelectorAll("button").forEach(b => b.onclick = async () => {
      BLD.poolKind = b.dataset.g; P.hov = null; P.poolPage = 0;
      const group = Pl.groups.find(x => x.label === b.dataset.g), cid = String(m.char_id);
      if(!group || !group.lazy){ paintPool(); return; }
      let pending = P.otherPending.get(group);
      if(!pending){
        P.otherErrors.delete(group);
        pending = (async () => { const r = await fetch(`api/builder/pool/${encodeURIComponent(cid)}?other=true`);
          if(!r.ok) throw Error("Could not load cards"); const data = await r.json();
          group.cards = (data.groups[0] || {}).cards || []; group.lazy = false; })();
        P.otherPending.set(group, pending);
      }
      paintPool();
      try { await pending; } catch(e){ P.otherErrors.add(group); }
      finally { if(P.otherPending.get(group) === pending) P.otherPending.delete(group); }
      // A previous selection or a closed/reopened dialog must not overwrite the current view.
      if($("#poolDlg").open && String(team[BLD.i]?.char_id) === cid && BLD.pool[cid] === Pl && BLD.poolKind === group.label)
        paintPool();
    });
    B.querySelector(".pk-deck").innerHTML = `<div class="sx-sec">This deck</div><div class="pk-line"><span>cards</span><b>${(m.cards || []).filter(e => !e.removed).length}</b></div>
      ${chk ? `<div class="pk-line ${chk.points > chk.cap ? "bad" : ""}"><span>Faint Memory</span><b>${chk.points} / ${chk.cap}</b></div>` : ""}
      ${m.season != null ? `<div class="sx-sec">Season</div><div class="pk-line"><span>deck</span><b>${m.season === 0 ? "None" : "Season " + m.season}</b></div>
        <label class="pk-line" title="List every season's cards (they only warn in the deck check)"><span>other seasons</span><input type="checkbox" class="pk-allsea" ${BLD.poolAllSeasons ? "checked" : ""}></label>` : ""}
      <div class="bx-help">Click a card to add a copy. Over-limit numbers only warn.${m.season == null ? " Pick a deck season on the deck screen to filter season cards." : ""}</div>`;
    const as = B.querySelector(".pk-allsea"); if(as) as.onchange = () => { BLD.poolAllSeasons = as.checked; P.hov = null; paintPool(); };
    const pageSize = 80, pages = Math.max(1, Math.ceil(cards.length / pageSize));
    P.poolPage = Math.min(P.poolPage || 0, pages - 1);
    const shown = cards.slice(P.poolPage * pageSize, (P.poolPage + 1) * pageSize);
    const countLbl = (!g.lazy && hasFilter) ? `${cards.length} of ${baseCount} cards` : `${cards.length} card${cards.length === 1 ? "" : "s"}`;
    B.querySelector(".sx-midhead").innerHTML = `<div class="sx-htitle">${esc(g.label || "")} <small>${g.lazy ? `${g.count} cards` : countLbl}</small>${hasFilter ? ` <button type="button" class="pk-fclr pk-fclr-m">Clear filters</button>` : ""}</div>` + (pages > 1 ? `<div><button class="pk-prev" ${P.poolPage ? "" : "disabled"}>Previous</button> ${P.poolPage + 1} / ${pages} <button class="pk-next" ${P.poolPage + 1 < pages ? "" : "disabled"}>Next</button></div>` : "");
    const mclr = B.querySelector(".pk-fclr-m"); if(mclr) mclr.onclick = clearPoolFilters;
    const prev = B.querySelector(".pk-prev"), next = B.querySelector(".pk-next");
    if(prev) prev.onclick = () => { P.poolPage--; $("#poolOpts").scrollTop = 0; paintPool(); };
    if(next) next.onclick = () => { P.poolPage++; $("#poolOpts").scrollTop = 0; paintPool(); };
    const box = $("#poolOpts"), keep = box.scrollTop;
    box.innerHTML = g.lazy ? `<div class="bx-empty">${P.otherPending.has(g) ? "Loading other cards…" : P.otherErrors.has(g) ? "Could not load cards. Select Other to retry." : "Select Other to load cards."}</div>` : shown.length ? shown.map((c, k) => { const v = Object.assign({}, c, {uid: "pool" + k, playable: true, base_cost: c.cost, art: c.art || {}}), n = copiesOf(c);
      const off = c.season != null && m.season != null && c.season !== m.season;
      return `<div class="bslot pcard ${P.hov === c.id ? "hov" : ""}" data-add="${esc(c.id)}">${cardHtml(v, true)}<div class="pcap">${c.course_no != null ? `<span class="pk-crs">Course ${c.course_no}</span> · ` : ""}<b>${c.points}</b> pt${c.season != null ? ` · <span class="${off ? "warn" : ""}">S${esc(c.season)}</span>` : ""}${n ? ` · <span class="pk-in">${n} in deck</span>` : ""}${c.note ? ` · <span class="warn">note</span>` : ""}</div></div>`; }).join("")
      : `<div class="bx-empty">Nothing matches.${hasFilter ? ` <br><button type="button" class="pk-fclr pk-fclr-e" style="margin-top:8px">Clear filters</button>` : ""}</div>`;
    const eclr = box.querySelector(".pk-fclr-e"); if(eclr) eclr.onclick = clearPoolFilters;
    box.scrollTop = keep;
    const shownById = new Map(shown.map(c => [c.id, c]));
    box.querySelectorAll("[data-add]").forEach(t => {
      const c = shownById.get(t.dataset.add);
      t.onmouseenter = () => { P.hov = t.dataset.add; paintPoolDet(); };
      t.onclick = () => add(t.dataset.add, t, c);
    });
    paintPoolDet();
  }
  function add(id, tile, groupCard){
    bldSet(c => c.push({id})); log("add", id);
    if(tile){ tile.classList.add("picked"); setTimeout(() => tile.classList.remove("picked"), 400);
      const cap = tile.querySelector(".pcap"), n = groupCard ? copiesOf(groupCard) : copies(id);
      if(cap){ const s = cap.querySelector(".pk-in"); if(s) s.textContent = n + " in deck"; else cap.insertAdjacentHTML("beforeend", ` · <span class="pk-in">${n} in deck</span>`); } }
    paintPoolDet();
    const _slot = BLD.i;
    clearTimeout(P._fmTimer);
    P._fmTimer = setTimeout(() => { if($("#poolDlg").open && BLD.i === _slot){ const B = $("#poolBoard"), chk = BLD.chk; if(B && chk && !chk.error){ const m = team[BLD.i];
      const b0 = B.querySelector(".pk-deck .pk-line b"); if(b0 && m) b0.textContent = (m.cards || []).filter(e => !e.removed).length;
      const fm = B.querySelectorAll(".pk-deck .pk-line")[1]; if(fm){ fm.querySelector("b").textContent = `${chk.points} / ${chk.cap}`; fm.classList.toggle("bad", chk.points > chk.cap); } } } }, 900);
  }
  function paintPoolDet(){
    const B = $("#poolBoard"), det = B.querySelector(".sx-det"), {Pl} = poolData();
    let c = null;
    if(P.hov){
      outer: for(const g of Pl.groups){
        for(const x of g.cards){ if(x.id === P.hov){ c = x; break outer; } }
      }
    }
    if(!c){ det.innerHTML = `<div class="bx-empty">Point at a card to see it here.<br><small>Click a card to add a copy to the deck.</small></div>`; return; }
    const sel = activeVariant(c);
    const v = Object.assign({}, sel, {uid: "pkbig", playable: true, base_cost: sel.cost, art: sel.art || c.art || {}});
    const nExact = copies(sel.id), nTotal = copiesOf(c);
    const hasVars = Array.isArray(c.variants) && c.variants.length > 1;
    const isMem = c.grade_kind === "memory";
    const varTitle = isMem ? "Memory grade" : (c.grade_kind === "dish" ? "Dish rarity" : "Card rarity");
    const rarName = r => RAR_LABEL[r] || String(r || "").replace("RARITY_", "").toLowerCase();
    const varChips = hasVars
      ? `<div class="bx-blk"><div class="sx-k">${varTitle} <small>${isMem ? "top grade" : "highest rarity"} shown by default</small></div>
          <div class="pk-vars">${c.variants.map(vr => `<button type="button" class="sx-chip ${vr.id === sel.id ? "on" : ""}" data-pvar="${esc(vr.id)}">${isMem ? `${vr.grade} · ` : ""}${esc(rarName(vr.rarity))}</button>`).join("")}</div></div>`
      : "";
    det.innerHTML = `<div class="sx-dhead"><div class="sx-crumb">${esc(c.kind || "")}${sel.rarity ? " · " + esc(rarName(sel.rarity)) : ""}</div><div class="sx-dtitle">${esc(sel.name)}</div>
        <div class="sx-dtags"><em>${esc(fmtCost(sel.cost))} AP</em>${sel.course_no != null ? `<em class="t-promo">Course ${sel.course_no}</em>` : ""}<em class="t-promo">${sel.points ?? c.points} Faint Memory pt</em>${(sel.epiphany ?? c.epiphany) ? "<em>takes Epiphanies</em>" : "<em>no Epiphany</em>"}${nTotal ? `<em class="t-cur">${hasVars && nExact !== nTotal ? `${nExact} this / ${nTotal} total` : `${nTotal}`} in deck</em>` : ""}</div></div>
      <div class="bx-body"><div class="pk-bigcard">${cardHtml(v, true)}</div>
        ${varChips}
        <div class="bx-blk"><div class="desc pk-big">${sel.desc || ""}</div></div>
        ${c.note ? `<div class="bx-warn">${esc(c.note)}</div>` : ""}
        <div class="bx-acts"><button class="bx-pri pk-add">Add${hasVars ? ` ${esc(rarName(sel.rarity))}` : ""} to deck</button></div></div>`;
    det.querySelectorAll("[data-pvar]").forEach(b => b.onclick = () => {
      P.varSel[c.id] = b.dataset.pvar;
      paintPoolDet();
    });
    det.querySelector(".pk-add").onclick = () => add(sel.id, $("#poolOpts").querySelector(`[data-add="${CSS.escape(c.id)}"]`), c);
  }
  return {epi, pool};
})();
