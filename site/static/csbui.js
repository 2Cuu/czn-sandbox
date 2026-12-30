// csbui.js -- build the game's own windows (cocos Studio `wnd/*.csb`) as HTML (B35, EV-171).
//
// The local worker turns a csb into a JSON node tree (/api/art/data?path=wnd/x.csb, site/vm/csb.mjs); this
// lays it out on a 1280x720 design stage scaled to the battle board (k = board height / 720, the stage centred), the
// same way cocos does: y up, a child's `pos` is relative to its parent's bottom-left corner, `anchor` is the node's own
// pivot, then rotation (clockwise degrees) and scale about that pivot. Images come from /api/art/img, texts use the
// game's font (font/font_main.ttf via /api/art/font). Supported: Node / Layer / SingleNode / Panel / ImageView /
// Sprite / Button / TileSprite / Text / TextBMFont / ProjectNode (nested csb); anything else becomes an empty box.
// Used for the in-hand card picker (wnd/game_card_select_hand.csb) and, step by step, the rest of the battle UI.
"use strict";
const CSB = (() => {
  const cache = {};
  const bq = () => (typeof ART !== "undefined" && ART.build) ? "&b=" + encodeURIComponent(ART.build) : "";
  const imgUrl = p => p ? "api/art/img?path=" + encodeURIComponent(p).replace(/'/g, "%27") + bq() : "";
  function load(path){
    const k = path + "|" + bq();
    if(!cache[k]) cache[k] = fetch("api/art/data?path=" + encodeURIComponent(path) + bq())
      .then(r => r.ok ? r.json() : null)
      .catch(() => null)
      .then(d => { if(d === null) delete cache[k]; return d; });
    return cache[k];
  }
  // the game's UI font, once
  let fontDone = false;
  function font(){
    if(fontDone) return; fontDone = true;
    const st = document.createElement("style");
    st.textContent = `@font-face{font-family:"CZNMain";src:url("api/art/font?path=font/font_main.ttf") format("truetype");font-display:swap}`;
    document.head.appendChild(st);
  }
  // the text's own game font (font/number.ttf, font/number_notice.ttf, ...) registered once; font_main is CZNMain
  const FONTS = {};
  function fontOf(path){
    if(!path || !/\.(ttf|otf)$/i.test(path) || /font_main\.ttf$/i.test(path)) return "";
    const fam = "CZN_" + path.replace(/^.*\//, "").replace(/\.\w+$/, "").replace(/\W/g, "_");
    if(!FONTS[fam]){ FONTS[fam] = 1; const st = document.createElement("style");
      st.textContent = `@font-face{font-family:"${fam}";src:url("api/art/font?path=${encodeURIComponent(path)}") format("truetype");font-display:swap}`;
      document.head.appendChild(st); }
    return `"${fam}", `;
  }
  // LoadingBar: show `pct` % of the image from the left (direction 0) or from the right (1)
  function setPercent(el, pct){
    if(!el) return;
    const p = Math.max(0, Math.min(100, +pct || 0)), cut = (100 - p).toFixed(2) + "%";
    const key = (+el.dataset.dir === 1 ? "R:" : "L:") + cut;
    if(el._pctKey === key) return;
    el._pctKey = key;
    el.style.clipPath = +el.dataset.dir === 1 ? `inset(0 0 0 ${cut})` : `inset(0 ${cut} 0 0)`;
  }
  const rgb = (c, a) => c ? `rgba(${c[0]},${c[1]},${c[2]},${a ?? 1})` : "";
  const isWhite = c => !c || (c[0] === 255 && c[1] === 255 && c[2] === 255);
  // in-text colour tags used by the game's strings: <color_white>..</>, <#RRGGBB>..</>
  const TAGC = {white: "#ffffff", yellow: "#ffd85a", red: "#ff5a5a", green: "#7dff8a", blue: "#7dc8ff", gray: "#a0a0a0", grey: "#a0a0a0", orange: "#ffa040"};
  function richText(s){
    const stack = [];
    let out = "";
    for(const part of String(s ?? "").split(/(<color_\w+>|<#[0-9A-Fa-f]{6,8}>|<\/>|<\/?[ub]>|<br\s*\/?>)/i)){
      let m;
      if(/^<br\s*\/?>$/i.test(part)){ out += "<br>"; continue; }
      if((m = /^<([ub])>$/i.exec(part))){ const t = m[1].toLowerCase(); out += `<${t}>`; stack.push(t); }
      else if((m = /^<\/([ub])>$/i.exec(part))){
        const t = m[1].toLowerCase(), idx = stack.lastIndexOf(t);
        if(idx >= 0){ stack.splice(idx, 1); out += `</${t}>`; }
      } else if((m = /^<color_(\w+)>$/i.exec(part))){ out += `<span style="color:${TAGC[m[1].toLowerCase()] || m[1]}">`; stack.push("span"); }
      else if((m = /^<#([0-9A-Fa-f]{6})[0-9A-Fa-f]{0,2}>$/.exec(part))){ out += `<span style="color:#${m[1]}">`; stack.push("span"); }
      else if(part === "</>"){ if(stack.length) out += `</${stack.pop()}>`; }
      else out += esc(part.replace(/\$([^$]*?)(?:#\d+)?\$/g, "$1")).replace(/\n/g, "<br>");
    }
    while(stack.length) out += `</${stack.pop()}>`;
    return out;
  }
  // paint an image node: the texture stretched over the node's size; a grey tint (cocos colour multiply) becomes a
  // brightness filter, a coloured tint on a white texture becomes a mask filled with that colour
  // 9-slice (cocos Scale9Sprite / scale9Enabled + capInsets {x, y, w, h} = the stretchable centre, texture px from the
  // top left): CSS border-image with the 4 fixed edges; needs the texture size, so it is set once the image is known
  const SIZE = new Map();
  function texSize(url){
    let p = SIZE.get(url);
    if(!p){
      p = new Promise(res => {
        const im = new Image();
        im.onload = () => res([im.naturalWidth, im.naturalHeight]);
        im.onerror = () => { if(SIZE.get(url) === p) SIZE.delete(url); res(null); };
        im.src = url;
      });
      SIZE.set(url, p);
    }
    return p;
  }
  function paint9(el, path, color, caps){
    const url = imgUrl(path), s = el.style; el.dataset.p9 = path;
    s.backgroundImage = ""; s.borderStyle = "solid"; s.borderWidth = "0"; s.boxSizing = "border-box";
    texSize(url).then(sz => {
      if(!sz || el.dataset.p9 !== path) return;
      const [tw, th] = sz, [cx, cy, cw, ch] = caps;
      const L = Math.max(0, Math.round(cx)), T = Math.max(0, Math.round(cy)), R = Math.max(0, Math.round(tw - cx - cw)), B = Math.max(0, Math.round(th - cy - ch));
      const spec = `url("${url}") ${T} ${R} ${B} ${L} fill / ${T}px ${R}px ${B}px ${L}px stretch`;
      if(!isWhite(color) && !(color[0] === color[1] && color[1] === color[2])){
        s.backgroundColor = rgb(color); s.webkitMaskBoxImage = spec; s.borderImage = "";
      } else {
        s.borderImage = spec; s.webkitMaskBoxImage = "";
        if(!isWhite(color)) s.filter = `brightness(${(color[0] / 255).toFixed(3)})`;
      }
    });
  }
  function paint(el, path, color, caps){
    if(caps === undefined && el.dataset.caps){
      if(el._caps === undefined) el._caps = JSON.parse(el.dataset.caps);
      caps = el._caps;
    }
    const cKey = (path || "") + "|" + (color ? `${color[0]},${color[1]},${color[2]}` : "") + "|" + (caps ? caps.join(",") : "");
    if(el._paintKey === cKey) return;
    el._paintKey = cKey;
    if(path) el.dataset.img = path;                                    // the csb image, for re-tinting later (POTUI)
    // a repaint starts clean: an earlier tint (mask + colour, or grey brightness) must not stay on the new image
    const st = el.style; st.filter = ""; st.webkitMaskImage = st.maskImage = ""; st.webkitMaskBoxImage = ""; st.backgroundColor = "";
    if(!path || /_blank\.sct$/.test(path)){ el.style.backgroundImage = ""; el.style.borderImage = ""; return; }
    if(caps && (caps[2] > 0 || caps[3] > 0) && !/\/_white\.sct$/.test(path)){ paint9(el, path, color, caps); return; }
    if(/\/_white\.sct$/.test(path)){ el.style.backgroundColor = rgb(color || [255, 255, 255]); return; }
    el.style.backgroundImage = `url("${imgUrl(path)}")`; el.style.backgroundSize = "100% 100%"; el.style.backgroundRepeat = "no-repeat";
    if(!isWhite(color)){
      if(color[0] === color[1] && color[1] === color[2]) el.style.filter = `brightness(${(color[0] / 255).toFixed(3)})`;
      else { el.style.backgroundImage = ""; el.style.backgroundColor = rgb(color);
             el.style.webkitMaskImage = el.style.maskImage = `url("${imgUrl(path)}")`; el.style.webkitMaskSize = el.style.maskSize = "100% 100%"; }
    }
  }
  function node(n, parent, ctx){
    const el = document.createElement("div");
    el.className = "csb csb-" + (n.cls || "Node"); el.dataset.name = n.name || "";
    const [w, h] = n.size || [0, 0], [ax, ay] = n.anchor || [0, 0], [x, y] = n.pos || [0, 0];
    const [sx, sy] = n.scale || [1, 1], rx = (n.rot || [0, 0])[0] || 0, ry = (n.rot || [0, 0])[1] ?? rx;
    const s = el.style;
    s.position = "absolute"; s.width = w + "px"; s.height = h + "px";
    s.left = (x - ax * w) + "px"; s.bottom = (y - ay * h) + "px";
    s.transformOrigin = `${ax * 100}% ${100 - ay * 100}%`;
    const fx = n.flip && n.flip[0] ? -1 : 1, fy = n.flip && n.flip[1] ? -1 : 1;
    // cocos rotationSkew [X, Y]: equal = a rotation; different = the x axis turned by Y and the y axis by X (both
    // clockwise on screen) -- Node::getNodeToParentTransform: a = cos(Y)*sx, b = sin(Y)*sx, c = -sin(X)*sy, d = cos(X)*sy
    if(Math.abs(rx - ry) > 0.01){
      const X = rx * Math.PI / 180, Y = ry * Math.PI / 180, kx = sx * fx, ky = sy * fy;
      s.transform = `matrix(${(Math.cos(Y) * kx).toFixed(5)},${(Math.sin(Y) * kx).toFixed(5)},${(-Math.sin(X) * ky).toFixed(5)},${(Math.cos(X) * ky).toFixed(5)},0,0)`;
    } else if(rx || sx !== 1 || sy !== 1 || fx < 0 || fy < 0) s.transform = `rotate(${rx}deg) scale(${sx * fx},${sy * fy})`;
    if(n.visible === false) s.display = "none";
    if(n.alpha != null && n.alpha !== 255) s.opacity = (n.alpha / 255).toFixed(3);
    if(n.blend && (n.blend[1] === 1)) s.mixBlendMode = "plus-lighter";      // GL_ONE dst = additive
    const cls = n.cls || "";
    const caps = n.scale9 && n.capInsets ? n.capInsets : null;
    if(caps) el.dataset.caps = JSON.stringify(caps);
    if(cls === "ImageView" || cls === "Sprite"){ paint(el, n.img && n.img.path, n.color, caps); }
    else if(cls === "LoadingBar"){ paint(el, n.img && n.img.path, n.color, caps); el.dataset.dir = n.direction || 0; setPercent(el, n.percent ?? 100); }
    else if(cls === "TileSprite"){
      if(n.img && n.img.path){ s.backgroundImage = `url("${imgUrl(n.img.path)}")`; s.backgroundRepeat = "repeat"; }
    } else if(cls === "Button"){
      el.dataset.normal = (n.normal && n.normal.path) || ""; el.dataset.pressed = (n.pressed && n.pressed.path) || "";
      el.dataset.disabled = (n.disabled && n.disabled.path) || "";
      paint(el, el.dataset.normal, n.color, caps); s.cursor = "pointer"; s.pointerEvents = "auto";
      if(n.text){ const t = document.createElement("div"); t.className = "csb-btxt"; t.textContent = n.text; el.appendChild(t); }
    } else if(cls === "Text" || cls === "TextBMFont"){
      const fs = n.fontSize || 20, tc = n.textColor || n.color || [255, 255, 255];
      s.fontFamily = `${fontOf(n.font && n.font.path)}"CZNMain", "Noto Sans", system-ui, sans-serif`; s.fontSize = fs + "px"; s.lineHeight = (h || fs * 1.3) + "px";
      s.color = rgb(tc); s.whiteSpace = n.customSize ? "normal" : "nowrap";
      s.textAlign = ["left", "center", "right"][n.hAlign ?? 0] || "left";
      if(!n.customSize){ s.width = "auto"; s.minWidth = w + "px";
        // auto-sized text: keep its anchor where cocos puts it (centre for 0.5) whatever the real width
        s.left = x + "px"; s.transform = `translateX(${-ax * 100}%)` + (s.transform ? " " + s.transform : ""); s.transformOrigin = `${ax * 100}% ${100 - ay * 100}%`; }
      const ol = n.outline;
      if(ol && ol[0]) s.textShadow = `0 0 ${Math.max(1, ol[2] || 1)}px ${rgb(ol[1], ((ol[1] && ol[1][3]) ?? 255) / 255)}, 0 1px 2px #000a`;
      el.innerHTML = richText(n.text || "");
      // UILoader.procUserData: a Text's custom property "TEXT_KEY(key)" is replaced by the game string (B36-6d)
      const tk = /TEXT_KEY\((\w+)\)/.exec(n.custom || "");
      if(tk){ el.dataset.tkey = tk[1]; el.dataset.orig = el.innerHTML; ctx.keys.push(el); }
    } else if(cls === "Panel"){
      if(n.bg && n.bg.color && n.bg.alpha) s.backgroundColor = rgb(n.bg.color, n.bg.alpha / 255);
      if(n.clip) s.overflow = "hidden";
    }
    (ctx.byName[n.name] = ctx.byName[n.name] || []).push(el);
    parent.appendChild(el);
    if(cls === "ProjectNode" && n.file){
      ctx.pending.push(load(n.file).then(d => { if(d && d.root) for(const c of d.root.children || []) node(c, el, ctx); }));
    }
    for(const c of n.children || []) node(c, el, ctx);
    return el;
  }
  // game strings for TEXT_KEY texts (/api/ui_text, cached); a text the caller already changed is left alone
  const TXT = {};
  async function uiText(els){
    const need = [...new Set(els.map(e => e.dataset.tkey).filter(k => !(k in TXT)))];
    for(let i = 0; i < need.length; i += 50){
      const part = need.slice(i, i + 50);
      try{ const r = await fetch("api/ui_text?keys=" + part.map(encodeURIComponent).join(","));
           if(r.ok){ const j = await r.json(); for(const k of part) TXT[k] = j[k] ?? null; } }
      catch(e){ /* S10.5: allow retry on next render instead of permanent negative cache */ }
    }
    for(const e of els){ const t = TXT[e.dataset.tkey]; if(t && e.innerHTML === e.dataset.orig) e.innerHTML = richText(t); }
  }
  async function text(keys){ await uiText(keys.map(k => ({dataset: {tkey: k}, innerHTML: "", }))); return Object.fromEntries(keys.map(k => [k, TXT[k] || ""])); }
  // Build a window. Returns {stage, find(name), all(name), ready}: `stage` is a 1280x720 box (position it with fit()),
  // `ready` resolves once nested csbs are in.
  async function build(path){
    font();
    const d = await load(path); if(!d || !d.root) throw new Error("csb not found: " + path);
    const stage = document.createElement("div"); stage.className = "csb-stage"; stage.dataset.csb = path;
    const W = (d.root.size && d.root.size[0]) || 1280, H = (d.root.size && d.root.size[1]) || 720;
    Object.assign(stage.style, {position: "absolute", left: "0", top: "0", width: W + "px", height: H + "px", transformOrigin: "0 0", pointerEvents: "none"});
    const ctx = {byName: {}, pending: [], keys: []};
    for(const c of d.root.children || []) node(c, stage, ctx);
    const ready = Promise.all(ctx.pending).then(async () => { while(ctx.pending.length){ const p = ctx.pending.splice(0); await Promise.all(p); } })
      .then(() => uiText(ctx.keys));
    return {stage, W, H, ready, find: name => (ctx.byName[name] || [])[0] || null, all: name => ctx.byName[name] || []};
  }
  // Responsive design scale: exact bh/720 on standard wide screens, smoothly clamped on narrow / half-screen /
  // vertical viewports so left Ego skills, center AP/hand, and right End Turn never collide.
  function hudScale(bw, bh){
    const w = Math.max(1, bw || 0), h = Math.max(1, bh || 0);
    const kH = h / 720;
    const kW = w / 1060;
    if(kW >= kH) return kH;
    const floor = w < 520 ? Math.max(0.38, w / 940) : Math.max(0.46, w / 1060);
    return Math.min(kH, Math.max(floor, kW));
  }
  // scale a stage onto a board element: design height 720 scaled by hudScale(bw, bh), centred horizontally
  // and anchored to the bottom edge for bottom HUDs so widgets stay glued to the bottom on tall/narrow boards.
  function fit(stage, board, opts){
    const bw = board.clientWidth, bh = board.clientHeight;
    if(!bw || !bh) return;
    const k = hudScale(bw, bh), ex = (bw / k - 1280) / 2;
    const isBottom = opts && opts.anchor === "bottom" ? true : !(opts && opts.anchor === "center") && /game_hud_bottom/.test(stage.dataset.csb || "");
    const ty = isBottom ? (bh - 720 * k) : ((bh - 720 * k) / 2);
    stage.style.transform = `translate(${((bw - 1280 * k) / 2).toFixed(1)}px,${ty.toFixed(1)}px) scale(${k.toFixed(5)})`;
    board.style.setProperty("--hud-k", k.toFixed(4));
    // side groups: the game's csbs name them "left"/"right" or "LEFT"/"RIGHT" (game_hud_bottom); they hug the board edges
    for(const el of stage.querySelectorAll('[data-name="left" i],[data-name="right" i]'))
      el.style.translate = `${(el.dataset.name.toLowerCase() === "left" ? -ex : ex).toFixed(1)}px 0`;
    for(const el of stage.querySelectorAll('[data-name="fit"]')){ const sx = Math.max(1, bw / k / 1280); el.style.scale = `${sx.toFixed(4)} 1`; el.style.transformOrigin = "640px 360px"; }
  }
  function setButton(el, state){      // "normal" | "pressed" | "disabled"
    if(!el) return; const p = el.dataset[state] || el.dataset.normal; paint(el, p, null);
    el.style.pointerEvents = state === "disabled" ? "none" : "auto"; el.classList.toggle("dis", state === "disabled");
  }
  return {load, build, text, fit, hudScale, paint, setButton, setPercent, richText, imgUrl, font, fontOf};
})();
