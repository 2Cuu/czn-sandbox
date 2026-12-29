// B58 (U93, B53; was B36-6d's copy of the game's attach_character_potential window): the Potentials screen as the lab's
// own dark, PC-first page in the stage select's style (three columns, bxui.js):
//   left    the team and the three build screens (BX.nav), then the character's level / ascension / E, what was bought
//           and the battle-start effects (/api/gear/stats)
//   middle  the game's tree kept as a map (columns 1-7, branches 0-2 = node num <col>_<branch>): a line runs from a node
//           to <col+1>_<b> and <col>_<b+1>, lit when the node is bought (the unlock rule potOpen uses); round nodes are
//           SHAPE_CIRCLE, the others the game's big / rare shapes. Under it every node again as a list with −/+ and Max.
//           Click: select, click again: +1, right-click: −1
//   right   the picked node: icon, name, category, state, level controls, this level's text, the next level, every
//           level with the ascension it needs, and why it cannot rise (max / previous node / promotion)
// The old screen showed the window's Korean placeholder strings (B53); this one is built from the tree data only.
// The data rules (potOpen / potMaxBuy / potClean / potSet / potMax / potClear, E-level adds) stay in index.html.
"use strict";
const POTUI = (() => {
  let host = null;
  const log = (...a) => console.info("[pot]", ...a);
  const part = c => host.querySelector(c);
  const have = num => (team[POT.i].potential || {})[num] || 0;
  const iconOf = n => n.icon_path || (n.icon ? `img/${n.icon}.sct` : "");

  async function open(board){
    host = board; board.className = "sx bx"; board.innerHTML = `<div class="sx-nav bx-navcol"></div><div class="sx-mid"></div><div class="sx-det"></div>`;
    BX.clearOnClose(board, () => { if(host === board) host = null; });
    if(!POT.sel){ const p = team[POT.i].potential || {}; POT.sel = (POT.t.nodes.find(n => !p[n.num] && potOpen(n.num, p) && potMaxBuy(n) > 0) || POT.t.nodes[0] || {}).num || null; }
    render();
  }
  function clickNode(num){
    const was = POT.sel === num; POT.sel = num; log("select", num);
    if(was && have(num) < potNode(num).max_level) potSet(num, have(num) + 1);
    else render();
  }
  // B54 (U91 "no limits, build rules only warn"): every level up to the node's max can be set; the game's unlock rules
  // (previous node bought, ascension per level) only mark the node (s-rule, orange) and warn
  function state(n, p){
    const lv = p[n.num] || 0, can = potOpen(n.num, p) && potMaxBuy(n) > lv;
    return lv > 0 ? (lv >= n.max_level ? "max" : "bought") : can ? "can" : "lock";
  }
  function ruleOf(n, p){
    const lv = p[n.num] || 0; if(!lv) return "";
    const w = [];
    if(!potOpen(n.num, p)) w.push("the game needs a previous node first (the one to the left or above)");
    if(lv > potMaxBuy(n)){ const g = n.levels.find(l => l.level === potMaxBuy(n) + 1); w.push(`the game needs ascension ${g ? g.asc : "?"} for Lv ${potMaxBuy(n) + 1}+ (character: ${POT.t.ascend})`); }
    return w.join("; ");
  }

  // ---------- left ----------
  function paintNav(){
    const el = part(".bx-navcol");
    const fx = POT.fxHtml ? `<div class="bx-statfx">${POT.fxHtml}</div>` : "";
    el.innerHTML = `<div class="sx-groups">${BX.nav("pot", POT.i)}
      ${BX.statsBlockHtml(POT.statsObj || null, "Battle start", fx)}
      ${POT.warnHtml ? `<div class="bx-warn">${POT.warnHtml}</div>` : ""}</div>`;
    BX.wireNav(el, "pot", POT.i);
  }

  // ---------- middle: map + list ----------
  function paintMid(){
    const el = part(".sx-mid"), t = POT.t, p = team[POT.i].potential || {}, a = t.adds || {};
    const nodes = t.nodes, cols = Math.max(7, ...nodes.map(n => +n.num.split("_")[0])), rows = Math.max(3, ...nodes.map(n => +n.num.split("_")[1] + 1));
    const at = num => nodes.find(n => n.num === num);
    const X = c => (c - 0.5) * 100, Y = b => (b + 0.5) * 100;
    const lines = [];
    for(const n of nodes){ const [c, b] = n.num.split("_").map(Number), lit = (p[n.num] || 0) > 0;
      for(const k of [`${c + 1}_${b}`, `${c}_${b + 1}`]) if(at(k)){ const [c2, b2] = k.split("_").map(Number);
        lines.push(`<line x1="${X(c)}" y1="${Y(b)}" x2="${X(c2)}" y2="${Y(b2)}" class="${lit ? "lit" : ""}"/>`); } }
    const nodeEffectHtml = (n, lv, eg) => {
      const tot = lv + eg;
      const cur = n.levels.find(l => l.level === Math.max(1, tot)) || n.levels[0];
      const nxt = lv < n.max_level ? n.levels.find(l => l.level === tot + 1) : null;
      const maxL = n.levels[n.levels.length - 1];
      const fmt = l => l ? (l.html || CSB.richText(l.desc || "")) : "";
      const parts = [];
      if(tot > 0){
        parts.push(fmt(cur));
        if(nxt) parts.push(`<span class="mut">Next (Lv ${tot + 1}):</span> ${fmt(nxt)}`);
      } else {
        parts.push(`<span class="mut">Lv 1:</span> ${fmt(cur)}`);
        if(maxL && maxL !== cur) parts.push(`<span class="mut">Max (Lv ${maxL.level}):</span> ${fmt(maxL)}`);
      }
      if(n.chaos_only) parts.push(`<span class="mut">Chaos runs only</span>`);
      return parts.join("<br>");
    };
    const tiles = nodes.map(n => { const [c, b] = n.num.split("_").map(Number), lv = p[n.num] || 0, eg = a[n.num] || 0, st = state(n, p);
      const shape = n.shape === "SHAPE_CIRCLE" ? "round" : n.shape === "SHAPE_SPECIAL" ? "rare special" : "rare";
      const rule = ruleOf(n, p);
      const tip = tipAttr([{
        title: `${n.title || n.main || n.num} · Lv ${lv + eg}/${n.max_level + eg}${eg ? ` (+${eg} E${t.limit})` : ""}`,
        desc: nodeEffectHtml(n, lv, eg) + (rule ? `<br><span class="warn">${esc(rule)}</span>` : ""),
      }]);
      return `<button class="po-node ${shape} s-${st} ${rule ? "s-rule" : ""} ${POT.sel === n.num ? "on" : ""}" data-num="${n.num}" style="left:${(c - 0.5) / cols * 100}%;top:${(b + 0.5) / rows * 100}%" ${tip}>
        <i style="background-image:url('${img(iconOf(n))}')"></i>${n.max_level > 1 || lv ? `<em class="${eg ? "eg" : ""}">${lv + eg}/${n.max_level + eg}</em>` : ""}<span class="po-num">${n.num.replace("_", "-")}</span></button>`; }).join("");
    const colHead = Array.from({length: cols}, (_, k) => `<span style="left:${(k + 0.5) / cols * 100}%">${k + 1}</span>`).join("");
    const list = nodes.map(n => { const lv = p[n.num] || 0, eg = a[n.num] || 0, tot = lv + eg, st = state(n, p), rule = ruleOf(n, p);
      const cur = n.levels.find(l => l.level === Math.max(1, tot)) || n.levels[0];
      const effSum = cur ? stripMarkup(cur.html || cur.desc || "") : (n.main || "");
      const tip = tipAttr([{
        title: `${n.title || n.main || n.num} · Lv ${tot}/${n.max_level + eg}${eg ? ` (+${eg} E${t.limit})` : ""}`,
        desc: nodeEffectHtml(n, lv, eg) + (rule ? `<br><span class="warn">${esc(rule)}</span>` : ""),
      }]);
      return `<div class="po-li s-${st} ${rule ? "s-rule" : ""} ${POT.sel === n.num ? "on" : ""}" data-num="${n.num}" ${tip}><i style="background-image:url('${img(iconOf(n))}')"></i>
        <span class="po-ln"><b>${esc(n.title || n.main || n.num)}</b><small>${esc(effSum)}${n.chaos_only ? " · Chaos only" : ""}</small></span>
        <span class="po-lv"><button data-d="-1" ${lv ? "" : "disabled"}>−</button><b>${tot}<i>/${n.max_level + eg}</i></b><button data-d="1" ${lv < n.max_level ? "" : "disabled"}>+</button>
        <button data-d="max" ${lv < n.max_level ? "" : "disabled"} title="Set to max level">Max</button></span></div>`; }).join("");
    const keep = (el.querySelector(".sx-list") || {}).scrollTop || 0;
    const egoNote = Object.keys(a).length ? ` · <span class="po-eg">+${Object.values(a)[0]} E${t.limit} (${Object.keys(a).map(k => esc(k.replace("_", "-"))).join(", ")})</span>` : "";
    el.innerHTML = `<div class="sx-midhead"><div class="sx-htitle">Potentials <small>${esc(t.name || "")} · ${nodes.length} nodes · Asc ${t.ascend}${egoNote}</small>
        <span class="bx-hacts"><button data-act="max" title="Every node at the highest level this character's ascension allows">Max all</button><button data-act="clear" class="bx-danger">Clear</button></span></div></div>
      <div class="sx-list"><div class="po-map" style="aspect-ratio:${cols} / ${rows * 0.92}"><div class="po-cols">${colHead}</div>
        <svg viewBox="0 0 ${cols * 100} ${rows * 100}" preserveAspectRatio="none">${lines.join("")}</svg>${tiles}</div>
        <div class="po-legend"><span class="s-bought">bought</span><span class="s-max">at its max</span><span class="s-can">can be bought</span><span class="s-lock">locked in the game</span><span class="s-rule">outside the game's rules</span><span class="mut">· click: select, again: +1 · right-click: −1</span></div>
        <div class="sx-k" style="margin:10px 4px 4px">All nodes</div><div class="po-list">${list}</div></div>`;
    el.querySelector(".sx-list").scrollTop = keep;
    for(const b of el.querySelectorAll(".po-node")){ const num = b.dataset.num;
      b.onclick = () => clickNode(num);
      b.oncontextmenu = ev => { ev.preventDefault(); POT.sel = num; potSet(num, have(num) - 1); }; }
    for(const r of el.querySelectorAll(".po-li")){ const num = r.dataset.num;
      r.onclick = ev => { if(ev.target.closest("button")) return; POT.sel = num; render(); };
      for(const b of r.querySelectorAll("button[data-d]")) b.onclick = () => { POT.sel = num; const d = b.dataset.d;
        potSet(num, d === "max" ? potNode(num).max_level : have(num) + +d); }; }
    el.querySelector('[data-act="max"]').onclick = () => potMax();
    el.querySelector('[data-act="clear"]').onclick = () => potClear();
  }

  // ---------- right: the picked node ----------
  function paintDet(){
    const el = part(".sx-det"), n = POT.sel && potNode(POT.sel);
    if(!n){ el.innerHTML = `<div class="bx-empty">Pick a node.</div>`; return; }
    const p = team[POT.i].potential || {}, a = POT.t.adds || {}, lv = p[n.num] || 0, eg = a[n.num] || 0, tot = lv + eg, mx = potMaxBuy(n), open_ = potOpen(n.num, p);
    const gate = n.levels.find(l => l.level === lv + 1 && l.buyable);
    let why = "", warn = "";                        // why = blocked (no data above max_level); warn = game rule only
    if(lv >= n.max_level) why = "Max level reached";
    else if(gate && gate.asc > POT.t.ascend) warn = `In the game level ${lv + 1} needs ascension ${gate.asc} (raise the character's level in the Team panel) — allowed here`;
    else if(!open_ && !lv) warn = "In the game a previous node must be bought first (the one to the left or above) — allowed here";
    else if(lv >= mx) warn = "Above the highest level this ascension allows in the game — allowed here";
    const rule = ruleOf(n, p);
    const st = state(n, p), stTag = {bought: "bought", max: "at its max", can: "can be bought", lock: "locked"}[st];
    const cur = n.levels.find(l => l.level === Math.max(1, tot)) || n.levels[0];
    const nxt = lv < n.max_level ? n.levels.find(l => l.level === tot + 1) : null;
    el.innerHTML = `<div class="sx-dhead po-dh"><i class="po-big ${n.shape === "SHAPE_CIRCLE" ? "round" : "rare"} s-${st}" style="background-image:url('${img(iconOf(n))}')"></i>
        <div class="sx-crumb">Node ${esc(n.num.replace("_", "-"))} · ${esc(n.main || "")}</div><div class="sx-dtitle">${esc(n.title || n.main || n.num)}</div>
        <div class="sx-dtags"><em class="${st === "lock" ? "" : "t-cur"}">${stTag}</em>${n.chaos_only ? `<em class="t-promo">Chaos runs only</em>` : ""}${eg ? `<em class="t-promo">+${eg} from E${POT.t.limit}</em>` : ""}</div></div>
      <div class="bx-body">
        <div class="po-ctl"><button data-a="dn" ${lv ? "" : "disabled"} title="Lower one level">−</button><b>Lv ${tot} <i>/ ${n.max_level + eg}</i></b>
          <button data-a="up" class="bx-pri" ${why ? "disabled" : ""} title="${lv === 0 ? "Activate this node (level 1)" : `Raise to level ${lv + 1}`}">${lv === 0 ? "Activate" : "Level up"}</button>
          <button data-a="max" ${lv < n.max_level ? "" : "disabled"} title="The node's highest level">Max</button></div>
        ${why ? `<div class="po-why">${esc(why)}</div>` : ""}${warn ? `<div class="bx-warn po-rule">${esc(warn)}</div>` : ""}${rule ? `<div class="bx-warn po-rule">Bought outside the game's rules: ${esc(rule)}</div>` : ""}
        <div class="bx-blk"><div class="sx-k">${tot ? `Level ${tot}` : "Level 1 (not bought)"}</div><div class="po-txt desc ${tot ? "" : "dim"}">${cur ? (cur.html || CSB.richText(cur.desc || "")) : ""}</div></div>
        ${nxt && tot ? `<div class="bx-blk"><div class="sx-k">Next: level ${tot + 1}</div><div class="po-txt desc ${nxt.asc > POT.t.ascend ? "dim" : ""}">${nxt.html || CSB.richText(nxt.desc || "")}</div></div>` : ""}
        ${n.chaos_only ? `<div class="bx-note">Changes Chaos runs only (card rewards / Stress), nothing in a battle.</div>` : ""}
        ${n.levels.length > 1 ? `<div class="bx-blk"><div class="sx-k">All levels</div>${n.levels.map(l => `<div class="po-lvrow ${l.level <= tot ? "on" : ""} ${l.asc > POT.t.ascend ? "dim" : ""}"><em>${l.level}</em><span class="desc">${l.html || CSB.richText(l.desc || "")}</span>${l.asc ? `<small>asc ${l.asc}</small>` : ""}</div>`).join("")}</div>` : ""}
      </div>`;
    el.querySelector('[data-a="dn"]').onclick = () => potSet(n.num, lv - 1);
    el.querySelector('[data-a="up"]').onclick = () => potSet(n.num, lv + 1);
    el.querySelector('[data-a="max"]').onclick = () => potSet(n.num, n.max_level);
  }

  function stats(s, fxHtml, warn){ POT.statsObj = s; POT.fxHtml = fxHtml || ""; POT.warnHtml = warn || ""; if(host && host.querySelector(".bx-navcol")) paintNav(); }
  function render(){
    if(!host || !POT.t || !host.querySelector(".sx-mid")) return;
    paintNav(); paintMid(); paintDet();
  }
  return {open, render, stats};
})();
