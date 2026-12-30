// Embedded-Payload Visual PNG Cards & Global Drag-and-Drop Importer.
// - Standards-compliant PNG tEXt/iTXt/zTXt chunk codec (keyword "czn-sandbox", CZNP1 deflate-raw + b64url)
// - Fast 256-color adaptive Median-Cut indexed PNG encoder (sharp UI/text palette + smooth art quantization)
// - 5 Tactical Matte Obsidian card renderers: Team Setup, Deck Build, Memory Fragments, Battle Replay, Saved Teams
// - Global drag-and-drop import anywhere in the app + single-unit Slot Picker modal
"use strict";
const PNGCARD = (() => {
  const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const KEYWORD = "czn-sandbox", TE = new TextEncoder(), TD = new TextDecoder("utf-8");

  // ---------- PNG Binary & Compression Primitives ----------
  const CRC_TBL = Uint32Array.from({length: 256}, (_, n) => {
    for(let k = 0; k < 8; k++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : (n >>> 1);
    return n >>> 0;
  });
  const crc32 = (a, b) => {
    let c = 0xffffffff;
    for(let i = 0; i < a.length; i++) c = CRC_TBL[(c ^ a[i]) & 0xff] ^ (c >>> 8);
    for(let i = 0; i < b.length; i++) c = CRC_TBL[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const u32be = v => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
  const rU32be = (u, o) => ((u[o] << 24) | (u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]) >>> 0;
  const isPng = u => Boolean(u && u.length >= 24 && PNG_SIG.every((b, i) => u[i] === b));
  const concatU8 = parts => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let off = 0;
    for(const p of parts){ out.set(p, off); off += p.length; }
    return out;
  };
  const makeChunk = (type, data) => {
    const tb = TE.encode(type);
    return concatU8([u32be(data.length), tb, data, u32be(crc32(tb, data))]);
  };
  const zStream = async (u8, Ctor, fmt) =>
    new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new Ctor(fmt))).arrayBuffer());
  const b64uEnc = u8 => {
    let s = "";
    for(let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const b64uDec = t => {
    t = t.replace(/-/g, "+").replace(/_/g, "/");
    while(t.length % 4) t += "=";
    const s = atob(t), u = new Uint8Array(s.length);
    for(let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  };
  function scrubPayload(val){
    if(typeof _scrubLocalPaths === "function") return _scrubLocalPaths(val);
    const sc = s => s.replace(/file:\/\/\/[^\s"'`)]+/gi, "file:///<redacted>")
      .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"'`]+/gi, "$1<redacted>")
      .replace(/(\/(?:Users|home|Volumes|mnt)\/)[^/\s"'`]+/g, "$1<redacted>");
    const walk = v => typeof v === "string" ? sc(v) : Array.isArray(v) ? v.map(walk)
      : (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => !/^(__proto__|constructor|prototype)$/.test(k)).map(([k, x]) => [sc(k), walk(x)])) : v);
    return walk(val);
  }
  async function packEnvelope(env){
    const clean = scrubPayload(env);
    if(typeof cznPack === "function") return cznPack("CZNP", clean);
    const raw = TE.encode(JSON.stringify(clean));
    if(typeof CompressionStream !== "undefined") return `CZNP1.${b64uEnc(await zStream(raw, CompressionStream, "deflate-raw"))}`;
    return `CZNP0.${b64uEnc(raw)}`;
  }
  async function unpackEnvelope(str){
    const s = String(str || "").trim();
    if(!s) return null;
    if(s[0] === "{"){ const o = JSON.parse(s); return o && typeof o === "object" ? o : null; }
    const compact = s.replace(/\s+/g, "");
    if(typeof cznUnpack === "function" && /^CZNP[01]\./.test(compact)) return cznUnpack("CZNP", compact);
    const m = /^CZNP([01])\.([A-Za-z0-9_-]+)$/.exec(compact);
    if(!m) return null;
    let u8 = b64uDec(m[2]);
    if(m[1] === "1"){
      if(typeof DecompressionStream === "undefined") throw new Error("This browser cannot decompress PNG card payloads.");
      u8 = await zStream(u8, DecompressionStream, "deflate-raw");
    }
    return JSON.parse(TD.decode(u8));
  }

  // ---------- PNG tEXt / iTXt / zTXt Metadata Codec ----------
  async function injectPayload(pngInput, envelope){
    const u8 = pngInput instanceof Uint8Array ? pngInput : new Uint8Array(pngInput);
    if(!isPng(u8)) throw new Error("Invalid PNG binary");
    const kw = TE.encode(KEYWORD), val = TE.encode(await packEnvelope(envelope));
    const textChunk = makeChunk("tEXt", concatU8([kw, new Uint8Array([0]), val]));
    const out = [PNG_SIG];
    let off = 8, inserted = false;
    while(off + 12 <= u8.length){
      const len = rU32be(u8, off), end = off + 12 + len;
      if(end > u8.length) throw new Error("Truncated PNG chunk");
      const type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
      const d = u8.subarray(off + 8, off + 8 + len);
      const nul = (type === "tEXt" || type === "iTXt" || type === "zTXt") ? d.indexOf(0) : -1;
      const skip = nul > 0 && TD.decode(d.subarray(0, nul)) === KEYWORD;
      if(type === "IEND" && !inserted){ out.push(textChunk); inserted = true; }
      if(!skip) out.push(u8.subarray(off, end));
      off = end;
      if(type === "IEND") break;
    }
    if(!inserted) out.push(textChunk, makeChunk("IEND", new Uint8Array(0)));
    return concatU8(out);
  }
  async function extractPayload(pngInput){
    const u8 = pngInput instanceof Uint8Array ? pngInput : new Uint8Array(pngInput);
    if(!isPng(u8)) return null;
    for(let off = 8; off + 12 <= u8.length; ){
      const len = rU32be(u8, off), end = off + 12 + len;
      if(end > u8.length) break;
      const type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
      if(type === "IEND") break;
      const d = u8.subarray(off + 8, off + 8 + len), nul = d.indexOf(0);
      if(nul > 0 && TD.decode(d.subarray(0, nul)) === KEYWORD){
        if(type === "tEXt") return unpackEnvelope(TD.decode(d.subarray(nul + 1)));
        if(type === "iTXt" && nul + 3 < d.length){
          const n2 = d.indexOf(0, nul + 3), n3 = n2 >= 0 ? d.indexOf(0, n2 + 1) : -1;
          if(n3 >= 0){
            let raw = d.subarray(n3 + 1);
            if(d[nul + 1] === 1 && typeof DecompressionStream !== "undefined") raw = await zStream(raw, DecompressionStream, "deflate");
            return unpackEnvelope(TD.decode(raw));
          }
        }
        if(type === "zTXt" && nul + 2 < d.length && typeof DecompressionStream !== "undefined")
          return unpackEnvelope(TD.decode(await zStream(d.subarray(nul + 2), DecompressionStream, "deflate")));
      }
      off = end;
    }
    return null;
  }

  // ---------- Compact 256-Color Adaptive Indexed PNG Encoder ----------
  const UI_PAL = [
    [11,13,17],[14,17,24],[17,20,27],[20,24,33],[23,27,36],[28,33,44],[34,40,54],[46,53,70],
    [66,75,94],[94,103,120],[126,136,154],[142,151,168],[174,183,200],[206,213,226],[236,239,244],[255,255,255],
    [242,116,31],[255,140,56],[255,176,116],[120,56,16],[42,26,18],[244,198,104],[255,211,107],[180,140,60],[54,40,16],
    [52,199,138],[135,224,168],[22,64,46],[227,93,106],[255,154,166],[88,26,34],[90,167,255],[147,214,255],[28,48,86],
    [162,107,255],[206,182,255],[58,34,94],[255,75,110],[47,208,138],[255,154,60],[61,139,255],
  ];
  const BAYER = [-7,1,-5,3, 5,-3,7,-1, -4,4,-6,2, 8,0,6,-2];

  function buildAdaptivePalette(rgba, w, h){
    const hist = new Uint32Array(32768), total = w * h, step = total > 500000 ? 2 : 1;
    for(let i = 0; i < total; i += step){
      const o = i * 4;
      hist[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)]++;
    }
    const colors = [];
    for(let idx = 0; idx < 32768; idx++){
      if(hist[idx]) colors.push([((idx >> 10) & 31) * 8 + 4, ((idx >> 5) & 31) * 8 + 4, (idx & 31) * 8 + 4, Math.sqrt(hist[idx])]);
    }
    const pal = UI_PAL.map(c => c.slice()), target = Math.max(16, 256 - pal.length);
    if(colors.length){
      const makeBox = arr => {
        let r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0, wt = 0;
        for(const c of arr){
          if(c[0] < r0) r0 = c[0]; if(c[0] > r1) r1 = c[0];
          if(c[1] < g0) g0 = c[1]; if(c[1] > g1) g1 = c[1];
          if(c[2] < b0) b0 = c[2]; if(c[2] > b1) b1 = c[2];
          wt += c[3];
        }
        const dr = r1 - r0, dg = g1 - g0, db = b1 - b0, span = Math.max(dr, dg, db);
        return {arr, ax: dg >= dr && dg >= db ? 1 : (dr >= db ? 0 : 2), span, score: span * Math.sqrt(wt + 1)};
      };
      const boxes = [makeBox(colors)];
      while(boxes.length < target){
        let bi = -1, best = 0;
        for(let i = 0; i < boxes.length; i++) if(boxes[i].arr.length > 1 && boxes[i].span > 0 && boxes[i].score > best){ best = boxes[i].score; bi = i; }
        if(bi < 0) break;
        const box = boxes[bi];
        box.arr.sort((a, b) => a[box.ax] - b[box.ax]);
        const half = box.arr.reduce((a, c) => a + c[3], 0) * 0.5;
        let acc = 0, cut = 1;
        for(let i = 0; i < box.arr.length - 1; i++){ acc += box.arr[i][3]; if(acc >= half){ cut = i + 1; break; } }
        boxes.splice(bi, 1, makeBox(box.arr.slice(0, cut)), makeBox(box.arr.slice(cut)));
      }
      for(const box of boxes){
        let sr = 0, sg = 0, sb = 0, sw = 0;
        for(const c of box.arr){ sr += c[0] * c[3]; sg += c[1] * c[3]; sb += c[2] * c[3]; sw += c[3]; }
        if(sw > 0 && pal.length < 256) pal.push([Math.round(sr / sw), Math.round(sg / sw), Math.round(sb / sw)]);
      }
    }
    while(pal.length < 256) pal.push([11, 13, 17]);
    return pal;
  }

  async function encodeCanvasToPng(canvas){
    const w = canvas.width, h = canvas.height;
    if(typeof CompressionStream === "undefined"){
      const blob = await new Promise(res => canvas.toBlob(res, "image/png"));
      return new Uint8Array(await blob.arrayBuffer());
    }
    const rgba = canvas.getContext("2d", {willReadFrequently: true}).getImageData(0, 0, w, h).data;
    const pal = buildAdaptivePalette(rgba, w, h);
    const pr = new Uint8Array(256), pg = new Uint8Array(256), pb = new Uint8Array(256), plte = new Uint8Array(768);
    for(let i = 0; i < 256; i++){ pr[i] = plte[i * 3] = pal[i][0]; pg[i] = plte[i * 3 + 1] = pal[i][1]; pb[i] = plte[i * 3 + 2] = pal[i][2]; }
    const lut = new Int16Array(32768).fill(-1);
    const exactUi = new Map(UI_PAL.map((c, i) => [(c[0] << 16) | (c[1] << 8) | c[2], i]));
    const nearest = (r, g, b) => {
      const ex = exactUi.get((r << 16) | (g << 8) | b);
      if(ex !== undefined) return ex;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      if(lut[key] >= 0) return lut[key];
      let best = 1e9, bi = 0;
      for(let i = 0; i < 256; i++){
        const dr = r - pr[i], dg = g - pg[i], db = b - pb[i];
        const d = dr * dr * 2 + dg * dg * 4 + db * db;
        if(d < best){ best = d; bi = i; if(d === 0) break; }
      }
      return (lut[key] = bi);
    };
    const stride = w + 1, raw = new Uint8Array(stride * h);
    const clamp8 = v => v < 0 ? 0 : (v > 255 ? 255 : v);
    for(let y = 0; y < h; y++){
      const rowOff = y * stride, bRow = (y & 3) << 2;
      raw[rowOff] = 0;
      for(let x = 0, p = y * w * 4; x < w; x++, p += 4){
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const ex = exactUi.get((r << 16) | (g << 8) | b);
        if(ex !== undefined){ raw[rowOff + 1 + x] = ex; }
        else { const d = BAYER[bRow | (x & 3)] >> 1; raw[rowOff + 1 + x] = nearest(clamp8(r + d), clamp8(g + d), clamp8(b + d)); }
      }
    }
    const ihdr = concatU8([u32be(w), u32be(h), new Uint8Array([8, 3, 0, 0, 0])]);
    const idat = await zStream(raw, CompressionStream, "deflate");
    return concatU8([PNG_SIG, makeChunk("IHDR", ihdr), makeChunk("PLTE", plte), makeChunk("IDAT", idat), makeChunk("IEND", new Uint8Array(0))]);
  }

  // ---------- Tactical Matte Obsidian Canvas Drawing Helpers ----------
  const SANS = '"CZNMain", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const COL = {
    bg: "#0b0d11", panel: "#11141b", panel2: "#161b26", line: "#222836", line2: "#30384b",
    text: "#eceff4", sub: "#b8c1d4", mut: "#8e97a8", mut2: "#5e6778",
    acc: "#f2741f", accHi: "#ff9d54", accDim: "rgba(242,116,31,0.16)",
    gold: "#ffcf7a", ok: "#34c78a", bad: "#e35d6a", sky: "#7fd8ff", pur: "#b68cff",
  };
  const RAR_COL = {common: "#8a8d9a", uncommon: "#5fae6a", rare: "#4f86e0", unique: "#a46cf0", legend: "#e09150", ssr: "#ffcf5a", sr: "#c9b8ff", r: "#8ac8ff"};
  const EGO_HEX = {creed: "#a26bff", instinct: "#ff9a3c", love: "#ff4b6e", narcissism: "#3d8bff", norms: "#2fd08a", basic: "#9ba3b4", PURPLE: "#a26bff", ORANGE: "#ff9a3c", RED: "#ff4b6e", BLUE: "#3d8bff", GREEN: "#2fd08a"};
  const BAR_COLS = ["#f2741f", "#5aa7ff", "#34c78a", "#f4c668"];
  const ROMAN = ["I", "II", "III", "IV", "V", "VI"];
  const SHORT_STAT = {
    S_ATK_INC_ADD_OUT: "ATK", S_ATK_INC_RATE_OUT: "ATK%", S_DEF_INC_ADD_OUT: "DEF", S_DEF_INC_RATE_OUT: "DEF%",
    S_HP_INC_ADD_OUT: "HP", S_HP_INC_RATE_OUT: "HP%", S_CRI_INC_ADD: "Crit", S_CRI_DMG_RATE_INC_ADD: "Crit DMG",
    S_CHARGING_POWER_INC_ADD: "EP Chg", S_ADDI_ATK_DMG_RATE_INC_ADD: "Extra DMG", S_DOT_ATK_DMG_RATE_INC_ADD: "DoT DMG",
    S_RED_DMG_RATE_INC_ADD: "Passion%", S_GREEN_DMG_RATE_INC_ADD: "Order%", S_BLUE_DMG_RATE_INC_ADD: "Justice%",
    S_PURPLE_DMG_RATE_INC_ADD: "Void%", S_ORANGE_DMG_RATE_INC_ADD: "Instinct%",
  };

  const IMG_CACHE = new Map();
  const artUrl = rel => (rel && typeof ART !== "undefined" && ART.ok && typeof img === "function") ? img(rel) : "";
  const loadImg = url => {
    if(!url) return Promise.resolve(null);
    if(IMG_CACHE.has(url)) return IMG_CACHE.get(url);
    const p = new Promise(resolve => {
      const im = new Image(); let done = false;
      const fin = v => { if(!done){ done = true; clearTimeout(tm); resolve(v); } };
      const tm = setTimeout(() => fin(null), 2200);
      im.onload = () => fin(im.naturalWidth > 0 ? im : null);
      im.onerror = () => fin(null);
      im.src = url;
    });
    if(IMG_CACHE.size > 220) IMG_CACHE.clear();
    IMG_CACHE.set(url, p);
    return p;
  };
  const loadImages = async paths => new Map(await Promise.all([...new Set(paths.filter(Boolean))].map(p => loadImg(artUrl(p)).then(im => [p, im]))));

  const rrect = (ctx, x, y, w, h, r) => {
    const rr = Math.min(r || 0, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath();
  };
  const box = (ctx, x, y, w, h, r, fill, stroke, lw = 1) => {
    rrect(ctx, x, y, w, h, r);
    if(fill){ ctx.fillStyle = fill; ctx.fill(); }
    if(stroke){ ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
  };
  const drawCover = (ctx, im, x, y, w, h, r = 6, fy = 0.22) => {
    if(!im || !im.naturalWidth) return;
    ctx.save(); rrect(ctx, x, y, w, h, r); ctx.clip();
    const sc = Math.max(w / im.naturalWidth, h / im.naturalHeight), dw = im.naturalWidth * sc, dh = im.naturalHeight * sc;
    ctx.drawImage(im, x + (w - dw) / 2, y + (h - dh) * fy, dw, dh);
    ctx.restore();
  };
  const drawContain = (ctx, im, x, y, w, h) => {
    if(!im || !im.naturalWidth) return;
    const sc = Math.min(w / im.naturalWidth, h / im.naturalHeight), dw = im.naturalWidth * sc, dh = im.naturalHeight * sc;
    ctx.drawImage(im, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  };
  const fitText = (ctx, s, maxW) => {
    s = String(s ?? "");
    if(maxW <= 4) return "";
    if(ctx.measureText(s).width <= maxW) return s;
    let lo = 0, hi = s.length;
    while(lo < hi){ const mid = (lo + hi + 1) >> 1; if(ctx.measureText(s.slice(0, mid) + "…").width <= maxW) lo = mid; else hi = mid - 1; }
    return s.slice(0, lo) + "…";
  };
  const txt = (ctx, str, x, y, font, fill, {maxW, align = "left", base = "top"} = {}) => {
    ctx.font = font; ctx.fillStyle = fill; ctx.textAlign = align; ctx.textBaseline = base;
    const s = maxW != null ? fitText(ctx, str, maxW) : String(str ?? "");
    ctx.fillText(s, x, y);
    ctx.textAlign = "left"; ctx.textBaseline = "top";
    return s;
  };
  const pill = (ctx, text, x, y, {font = `700 10px ${MONO}`, px = 7, h = 18, r = 4, bg = COL.panel2, border = COL.line2, color = COL.text, align = "left"} = {}) => {
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width + px * 2);
    const lx = align === "right" ? x - w : (align === "center" ? Math.round(x - w / 2) : x);
    box(ctx, lx, y, w, h, r, bg, border, 1);
    txt(ctx, text, lx + px, y + h / 2 + 0.5, font, color, {base: "middle"});
    return w;
  };
  const egoPips = (ctx, x, y, lim, max = 6) => {
    for(let i = 0; i < max; i++) box(ctx, x + i * 10, y, 6, 6, 1.5, i < lim ? COL.acc : "#1d2230", i < lim ? COL.accHi : "#353d52", 1);
  };
  const makeCanvas = (w, h) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d", {alpha: false});
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    return {c, ctx};
  };
  const drawPortrait = (ctx, imgs, cid, x, y, sz, {r = 6, border = COL.line2, lw = 1, fallback = "", fy = 0.18} = {}) => {
    box(ctx, x, y, sz, sz, r, COL.panel2, border, lw);
    const im = imgs.get(`face/character/portrait_character_crop_${cid}.sct`) || imgs.get(`face/character/face_character_${cid}.sct`);
    if(im) drawCover(ctx, im, x + 1, y + 1, sz - 2, sz - 2, Math.max(2, r - 1), fy);
    else if(fallback) txt(ctx, fallback.slice(0, 2).toUpperCase(), x + sz / 2, y + sz / 2, `800 ${Math.round(sz * 0.28)}px ${SANS}`, COL.mut2, {align: "center", base: "middle"});
  };

  function drawCardFrame(ctx, w, h, {badge, title, subtitle, footerLeft, footerRight}){
    ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#10131a";
    for(let gx = 48; gx < w; gx += 48) ctx.fillRect(gx, 0, 1, h);
    for(let gy = 48; gy < h; gy += 48) ctx.fillRect(0, gy, w, 1);
    ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.strokeRect(8.5, 8.5, w - 17, h - 17);
    ctx.fillStyle = COL.acc; ctx.fillRect(8, 8, 128, 3);
    ctx.fillRect(8, 8, 10, 2); ctx.fillRect(8, 8, 2, 10);
    ctx.fillRect(w - 18, h - 10, 10, 2); ctx.fillRect(w - 10, h - 18, 2, 10);
    ctx.fillStyle = "#262d3d"; ctx.fillRect(136, 8, w - 144, 1);
    ctx.fillStyle = "#3a4358";
    ctx.fillRect(w - 18, 8, 10, 2); ctx.fillRect(w - 10, 8, 2, 10);
    ctx.fillRect(8, h - 10, 10, 2); ctx.fillRect(8, h - 18, 2, 10);

    // Header band
    ctx.fillStyle = COL.panel; ctx.fillRect(9, 11, w - 18, 50);
    ctx.fillStyle = COL.line; ctx.fillRect(9, 61, w - 18, 1);
    box(ctx, 24, 24, 22, 22, 3, COL.bg, "#f0f2f6", 1.6);
    ctx.strokeStyle = COL.acc; ctx.lineWidth = 2.1;
    ctx.beginPath(); ctx.moveTo(29, 41); ctx.lineTo(41, 29); ctx.stroke();

    let hx = 54;
    for(const [ch, col] of [["C", COL.text], ["Z", COL.acc], ["N", COL.text]]){
      txt(ctx, ch, hx, 36, `800 14px ${SANS}`, col, {base: "middle"});
      hx += ctx.measureText(ch).width;
    }
    txt(ctx, "/", hx + 8, 36, `500 11px ${MONO}`, COL.mut2, {base: "middle"});
    txt(ctx, "SANDBOX", hx + 18, 36, `500 11px ${MONO}`, COL.mut, {base: "middle"});
    const pillX = hx + 82;
    const pw = pill(ctx, badge, pillX, 26, {bg: COL.accDim, border: COL.acc, color: COL.accHi, h: 20, px: 8, font: `700 10.5px ${MONO}`});

    const {build: buildNo, app: ver} = cardMeta();
    const bw = pill(ctx, `BUILD ${buildNo}`, w - 24, 26, {bg: COL.bg, border: COL.line2, color: COL.mut, h: 20, px: 7, font: `600 10.5px ${MONO}`, align: "right"});
    const titleR = w - 36 - bw, titleW = Math.max(80, titleR - (pillX + pw + 16));
    if(title){
      txt(ctx, title, titleR, subtitle ? 29 : 36, `700 14.5px ${SANS}`, COL.text, {maxW: titleW, align: "right", base: "middle"});
      if(subtitle) txt(ctx, subtitle, titleR, 46, `500 11px ${SANS}`, COL.mut, {maxW: titleW, align: "right", base: "middle"});
    }

    // Footer band
    ctx.fillStyle = COL.panel; ctx.fillRect(9, h - 37, w - 18, 28);
    ctx.fillStyle = COL.line; ctx.fillRect(9, h - 37, w - 18, 1);
    ctx.save(); ctx.translate(26, h - 23); ctx.rotate(Math.PI / 4); ctx.fillStyle = COL.acc; ctx.fillRect(-3, -3, 6, 6); ctx.restore();
    txt(ctx, footerLeft || "DRAG & DROP THIS PNG INTO CZN SANDBOX TO IMPORT", 38, h - 23, `600 10px ${MONO}`, COL.sub, {base: "middle"});
    txt(ctx, [footerRight, ver ? `v${ver}` : "", stamp()].filter(Boolean).join(" · "), w - 22, h - 23, `500 10px ${MONO}`, COL.mut, {align: "right", base: "middle"});
  }

  // ---------- Live Data & Shared Card Section Renderers ----------
  const fmtInt = v => Math.round(Number(v) || 0).toLocaleString("en-US");
  const fmtPct = v => `${+(Number(v) || 0).toFixed(1)}%`;
  const rarKey = r => String(r || "common").toLowerCase().replace(/^rarity_/, "");
  const stamp = () => new Date().toISOString().slice(0, 10);
  const slug = s => typeof _slugOf === "function" ? _slugOf(s) : String(s || "card").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "card";
  const charNameOf = id => typeof _charNameOf === "function" ? _charNameOf(id) : String(id || "");
  const deepClone = v => JSON.parse(JSON.stringify(v));
  const cardMeta = () => ({
    build: (typeof window !== "undefined" && window.__cznLiveBuild) || (typeof ART !== "undefined" && ART.build) || 234,
    app: (typeof document !== "undefined" && document.querySelector('meta[name="czn-build"]')?.content) || "",
  });
  const catIconPath = ic => ic ? `card/icon_category_card_${["atk","power","curse","abnorm","cook1","cook2","cook3"].includes(ic) ? ic : "skill"}.sct` : "";
  const egoColor = ch => EGO_HEX[ch.ego_title?.replace(/^ego_/, "")] || EGO_HEX[ch.ego] || COL.acc;
  const partnerNameOf = pid => (((typeof META !== "undefined" && META && META.partners) || []).find(x => String(x.id) === String(pid)) || {}).name || String(pid || "");
  function drawUnitBanner(ctx, imgs, sp, x, y, maxW, sz, {pips = false} = {}){
    const m = sp.m, ch = sp.metaChar, tx = x + sz + 10;
    drawPortrait(ctx, imgs, sp.cid, x, y, sz, {fallback: ch.name || sp.cid});
    txt(ctx, ch.name || sp.cid, tx, y + 1, `700 17px ${SANS}`, COL.text, {maxW});
    txt(ctx, `${ch.cls_name || ch.cls || ""} · ${ch.rarity || ""}`, tx, y + 24, `500 11px ${SANS}`, COL.mut, {maxW});
    const wLv = pill(ctx, `Lv.${m.level || 60}`, tx, y + (pips ? 43 : 47), {bg: COL.bg, h: 18, px: 6});
    pill(ctx, `E${m.limit | 0}`, tx + 5 + wLv, y + (pips ? 43 : 47), {bg: COL.accDim, border: COL.acc, color: COL.accHi, h: 18, px: 6});
    if(pips) egoPips(ctx, tx, y + 68, m.limit | 0);
  }

  async function fetchMemberSnapshots(teamList){
    if(typeof ensureMeta === "function") await ensureMeta().catch(() => null);
    const list = Array.isArray(teamList) ? teamList : [];
    const postJson = (u, b) => fetch(u, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(b)}).then(r => r.ok ? r.json() : null).catch(() => null);
    const getJson = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
    return Promise.all(list.map(async (m, idx) => {
      const cid = String(m.char_id);
      const [stats, gmeta, charInfo] = await Promise.all([
        postJson("api/gear/stats", Object.assign({}, m, {char_id: cid, team: list, slot: idx})),
        getJson("api/gear/meta?char=" + encodeURIComponent(cid)),
        getJson(`api/char/${encodeURIComponent(cid)}?level=${m.level || 60}&limit=${m.limit || 0}&friendship=${m.friendship || 1}`),
      ]);
      const cardsArg = Array.isArray(m.cards) ? m.cards : (charInfo && typeof legacyCards === "function" ? legacyCards(charInfo, m) : []);
      const chk = await postJson("api/builder/check", {
        char_id: cid, cards: cardsArg, level: m.level || 60, limit: m.limit || 0, friendship: m.friendship || 1,
        potential: m.potential || null, partner: m.partner || null, season: m.season == null ? null : m.season,
        gear: m.gear || [], fragments: m.fragments || [], corruption: m.corruption || "",
      });
      const metaChar = ((typeof META !== "undefined" && META && META.chars) || []).find(c => c.id === cid) || {};
      const partner = m.partner && ((typeof META !== "undefined" && META && META.partners) || []).find(p => p.id === String(m.partner.id)) || null;
      return {m, cid, metaChar, partner, stats, gmeta, chk, cardsArg};
    }));
  }

  function resolveEquipList(m, gmeta){
    const byId = new Map(((gmeta && gmeta.gear) || []).map(x => [x.id, x]));
    return [["EQUIP_WEAPON","Weapon","ATK"],["EQUIP_ARMOR","Armor","DEF"],["EQUIP_ACC","Acc","HP"]].map(([ty, label, statTag]) => {
      const cur = (m.gear || []).find(g => (byId.get(g.id) || {}).type === ty) || null;
      const it = cur ? byId.get(cur.id) : null, star = cur ? (cur.star || 5) : 0, sd = it && it.stars && it.stars[star - 1];
      const icon = it && it.icon ? ((/^item\//.test(it.icon) ? it.icon : "item/" + it.icon) + ".sct") : "";
      return {ty, label, statTag, cur, it, star, main: sd ? sd.main : 0, icon, rar: it ? rarKey(it.rarity) : "none"};
    });
  }
  function resolveFragSets(m, gmeta){
    const byId = new Map((((gmeta && gmeta.fragments && gmeta.fragments.sets) || [])).map(s => [s.id, s]));
    const cnt = {};
    for(const f of (m.fragments || [])) if(f && f.set) cnt[f.set] = (cnt[f.set] || 0) + 1;
    return Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([id, n]) => {
      const s = byId.get(id) || {id, name: id, tiers: []};
      return {id, n, name: s.name || id, icon: s.icon ? s.icon + ".sct" : "img/icon_piece_set.sct", active: (s.tiers || []).some(t => n >= t.pieces)};
    });
  }
  function findCorruption(id){
    for(const grp of ((typeof META !== "undefined" && META && META.corruptions) || [])){
      const lv = (grp.levels || []).find(x => x.id === id);
      if(lv) return {grp, lv};
    }
    return null;
  }
  function collectSnapPaths(sp, out, {withGear = true, withFrags = true, withPartner = true} = {}){
    out.push(`face/character/portrait_character_crop_${sp.cid}.sct`, `face/character/face_character_${sp.cid}.sct`);
    if(sp.metaChar.ego_title) out.push(`img/bg_${sp.metaChar.ego_title}.sct`, `img/icon_${sp.metaChar.ego_title}.sct`);
    if(sp.metaChar.cls_icon) out.push(`img/${sp.metaChar.cls_icon}.sct`);
    if(withPartner && sp.partner) out.push(`face/character/face_character_${sp.partner.id}.sct`, `face/character/face_character_map_${sp.partner.id}.sct`);
    if(withGear) for(const eq of resolveEquipList(sp.m, sp.gmeta)) if(eq.icon) out.push(eq.icon);
    if(withFrags) for(const fs of resolveFragSets(sp.m, sp.gmeta)) if(fs.icon) out.push(fs.icon);
  }

  function drawStatGrid(ctx, x, y, w, stats){
    const gap = 5, cw = (w - gap * 2) / 3, ch = 26;
    const cells = stats
      ? [["ATK",fmtInt(stats.atk),COL.text],["DEF",fmtInt(stats.def),COL.text],["HP",fmtInt(stats.hp),COL.text],["CRIT",fmtPct(stats.crit),COL.gold],["CDMG",fmtPct(stats.crit_dmg),COL.gold],["EP",fmtPct(stats.ep_charge ?? 0),COL.sky]]
      : [["ATK","—",COL.mut],["DEF","—",COL.mut],["HP","—",COL.mut],["CRIT","—",COL.mut],["CDMG","—",COL.mut],["EP","—",COL.mut]];
    cells.forEach(([k, v, col], i) => {
      const cx = x + (i % 3) * (cw + gap), cy = y + Math.floor(i / 3) * (ch + gap);
      box(ctx, cx, cy, cw, ch, 4, COL.bg, COL.line, 1);
      txt(ctx, k, cx + 7, cy + ch / 2 + 0.5, `600 9.5px ${MONO}`, COL.mut, {base: "middle"});
      txt(ctx, v, cx + cw - 7, cy + ch / 2 + 0.5, `700 11.5px ${MONO}`, col, {align: "right", base: "middle"});
    });
    return ch * 2 + gap;
  }
  const topExtras = (stats, lim = 3) => Object.entries((stats && stats.extra) || {})
    .filter(([, v]) => Number(v) > 0.05).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, lim)
    .map(([k, v]) => `${SHORT_STAT[k] || (typeof BX !== "undefined" && BX.statLabel ? BX.statLabel(k) : k)} +${+(Number(v)).toFixed(1)}%`);

  function drawPartnerBox(ctx, imgs, sp, x, y, w, {detailed = false} = {}){
    const m = sp.m;
    box(ctx, x, y, w, 42, 5, COL.panel2, COL.line, 1);
    if(!sp.partner){
      txt(ctx, detailed ? "No partner assigned" : "No partner", x + 10, y + 21, `500 11px ${SANS}`, COL.mut2, {base: "middle"});
      return;
    }
    const pImg = imgs.get(`face/character/face_character_${sp.partner.id}.sct`) || imgs.get(`face/character/face_character_map_${sp.partner.id}.sct`);
    box(ctx, x + 6, y + 5, 32, 32, 16, COL.bg, COL.line2, 1);
    if(pImg) drawCover(ctx, pImg, x + 7, y + 6, 30, 30, 15, 0.2);
    const maxW = detailed ? w - 124 : w - 58;
    txt(ctx, sp.partner.name, x + 46, y + 7, `600 12px ${SANS}`, COL.text, {maxW});
    const sub = detailed
      ? (sp.partner.skill ? `Skill: ${sp.partner.skill} (${sp.partner.skill_cost} EP)` : "Partner")
      : `Lv.${m.partner.level || 60} · E${m.partner.limit | 0}`;
    txt(ctx, sub, x + 46, y + 23, `500 10px ${SANS}`, COL.mut, {maxW});
    if(detailed) pill(ctx, `Lv.${m.partner.level || 60} E${m.partner.limit | 0}`, x + w - 6, y + 12, {bg: COL.bg, border: COL.line2, color: COL.gold, h: 18, px: 6, align: "right"});
  }

  function drawBarRow(ctx, x, y, w, h, ratio, color, label, val, pct, {prefix, alpha = 0.22, rail = false} = {}){
    box(ctx, x, y, w, h, 4, COL.bg, COL.line, 1);
    ctx.save(); ctx.globalAlpha = alpha; box(ctx, x, y, Math.max(4, w * ratio), h, 4, color, null); ctx.restore();
    if(rail){ ctx.fillStyle = color; ctx.fillRect(x, y + 1, 3, h - 2); }
    const midY = y + h / 2 + 0.5;
    let tx = x + 10;
    if(prefix){ txt(ctx, prefix.txt, x + 8, midY, `700 10px ${MONO}`, prefix.col, {base: "middle"}); tx = x + 32; }
    txt(ctx, label, tx, midY, `600 12px ${SANS}`, COL.text, {maxW: w - (tx - x) - 114, base: "middle"});
    txt(ctx, fmtInt(val), x + w - 50, midY, `700 12px ${MONO}`, COL.text, {align: "right", base: "middle"});
    txt(ctx, `${pct}%`, x + w - 8, midY, `600 10.5px ${MONO}`, COL.mut, {align: "right", base: "middle"});
  }

  // =========================================================================
  // 1. TEAM SETUP CARD (also used for Single Saved Team export)
  // =========================================================================
  async function renderTeamCard({teamList, title, subtitle, metaBadges = []}){
    const snaps = await fetchMemberSnapshots(teamList.slice(0, 3));
    const paths = ["item/currency_corruption_core.sct"];
    snaps.forEach(sp => collectSnapPaths(sp, paths));
    const imgs = await loadImages(paths);

    const W = 1080, H = 668, {c, ctx} = makeCanvas(W, H);
    const totalCards = snaps.reduce((a, sp) => a + (sp.chk?.cards?.length ?? (sp.m.cards || []).filter(x => !x.removed).length), 0);
    drawCardFrame(ctx, W, H, {
      badge: subtitle === "SAVED TEAM" ? "SAVED TEAM" : "TEAM SETUP",
      title: title || snaps.map(sp => sp.metaChar.name || sp.cid).join(" · "),
      subtitle: metaBadges.length ? metaBadges.join(" · ") : (subtitle !== "SAVED TEAM" ? subtitle : ""),
      footerRight: `${snaps.length} COMBATANT${snaps.length === 1 ? "" : "S"} · ${totalCards} CARDS · CZNP1`,
    });

    const gap = 14, topY = 74, colH = H - topY - 50, n = Math.max(1, snaps.length);
    const colW = n === 3 ? Math.floor((W - 44 - gap * 2) / 3) : Math.min(344, Math.floor((W - 44 - gap * (n - 1)) / n));
    const startX = Math.floor((W - (colW * n + gap * (n - 1))) / 2);

    snaps.forEach((sp, idx) => {
      const x = startX + idx * (colW + gap), y = topY, m = sp.m, ch = sp.metaChar;
      box(ctx, x, y, colW, colH, 7, COL.panel, COL.line, 1);
      ctx.fillStyle = egoColor(ch); ctx.fillRect(x + 1, y + 1, colW - 2, 3);

      // Identity banner
      const px = x + 12, py = y + 14, ps = 78;
      drawPortrait(ctx, imgs, sp.cid, px, py, ps, {fallback: ch.name || sp.cid});
      pill(ctx, String(idx + 1), px + 4, py + 4, {bg: "rgba(11,13,17,0.85)", color: COL.accHi, h: 16, px: 5});

      const tx = px + ps + 11, tw = colW - ps - 35;
      txt(ctx, ch.name || sp.cid, tx, py + 1, `700 16px ${SANS}`, COL.text, {maxW: tw});
      let ix = tx;
      if(ch.ego_title){
        const eb = imgs.get(`img/bg_${ch.ego_title}.sct`), ei = imgs.get(`img/icon_${ch.ego_title}.sct`);
        if(eb) drawContain(ctx, eb, ix, py + 23, 16, 16);
        if(ei) drawContain(ctx, ei, ix + 2, py + 25, 12, 12);
        if(eb || ei) ix += 19;
      }
      if(ch.cls_icon){
        const ci = imgs.get(`img/${ch.cls_icon}.sct`);
        if(ci){ box(ctx, ix, py + 23, 16, 16, 8, "#252b3b", null); drawContain(ctx, ci, ix + 2, py + 25, 12, 12); ix += 20; }
      }
      txt(ctx, `${ch.cls_name || ch.cls || ""}${ch.rarity ? " · " + ch.rarity : ""}`, ix, py + 25, `500 11px ${SANS}`, COL.mut, {maxW: tx + tw - ix});
      let lx = tx;
      lx += pill(ctx, `Lv.${m.level || 60}`, lx, py + 44, {bg: COL.bg, h: 18, px: 6}) + 5;
      lx += pill(ctx, `E${m.limit | 0}`, lx, py + 44, {bg: COL.accDim, border: COL.acc, color: COL.accHi, h: 18, px: 6}) + 5;
      if((m.friendship | 0) > 1) pill(ctx, `Bond ${m.friendship | 0}`, lx, py + 44, {bg: COL.bg, border: COL.line, color: COL.mut, h: 18, px: 5});
      egoPips(ctx, tx, py + 68, m.limit | 0);
      const potN = Object.values(m.potential || {}).filter(v => v > 0).length;
      const potLv = Object.values(m.potential || {}).reduce((a, v) => a + (+v || 0), 0);
      txt(ctx, potN ? `POT ${potN}n·${potLv}lv` : "POT 0", x + colW - 12, py + 67, `600 9.5px ${MONO}`, potN ? COL.ok : COL.mut2, {align: "right"});

      // Stats + Partner
      let cy = py + ps + 12;
      cy += drawStatGrid(ctx, x + 12, cy, colW - 24, sp.stats);
      const ex = topExtras(sp.stats, 3);
      if(ex.length){ txt(ctx, ex.join("  ·  "), x + 12, cy + 5, `600 9.5px ${MONO}`, COL.gold, {maxW: colW - 24}); cy += 19; } else cy += 8;
      drawPartnerBox(ctx, imgs, sp, x + 12, cy, colW - 24, {detailed: true}); cy += 50;

      // 3 Equipment + 1 Mutation tiles
      const eqs = resolveEquipList(m, sp.gmeta), cor = findCorruption(m.corruption);
      const tileW = Math.floor((colW - 42) / 4), tileH = 50;
      const tiles = [
        ...eqs.map(eq => ({on: !!eq.it, bg: eq.it ? "#171c29" : COL.bg, bd: eq.it ? (RAR_COL[eq.rar] || COL.line) : COL.line, im: eq.it ? imgs.get(eq.icon) : null, tag: `${eq.star}★`, tCol: COL.gold, nm: eq.it ? eq.it.name : eq.label, nCol: COL.sub})),
        {on: !!cor, bg: cor ? "#1d162c" : COL.bg, bd: cor ? "#9666f0" : COL.line, im: cor ? imgs.get("item/currency_corruption_core.sct") : null, tag: cor ? `Lv${cor.lv.level}` : "", tCol: COL.pur, nm: cor ? cor.lv.name : "Mutation", nCol: "#decbff"},
      ];
      tiles.forEach((t, ti) => {
        const tx0 = x + 12 + ti * (tileW + 6);
        box(ctx, tx0, cy, tileW, tileH, 5, t.bg, t.bd, 1);
        if(t.on){
          if(t.im) drawContain(ctx, t.im, tx0 + 4, cy + 3, 29, 29);
          txt(ctx, t.tag, tx0 + tileW - 5, cy + 6, `700 9.5px ${MONO}`, t.tCol, {align: "right"});
          txt(ctx, t.nm, tx0 + 4, cy + 36, `600 9px ${SANS}`, t.nCol, {maxW: tileW - 8});
        } else {
          txt(ctx, t.nm, tx0 + tileW / 2, cy + tileH / 2, `500 9.5px ${MONO}`, COL.mut2, {align: "center", base: "middle"});
        }
      });
      cy += tileH + 8;

      // Fragments strip
      const fSets = resolveFragSets(m, sp.gmeta);
      box(ctx, x + 12, cy, colW - 24, 34, 5, COL.panel2, COL.line, 1);
      txt(ctx, `FRAGS ${(m.fragments || []).length}/6`, x + 20, cy + 17, `700 9.5px ${MONO}`, COL.mut, {base: "middle"});
      let fx = x + 86;
      if(fSets.length){
        for(const fs of fSets.slice(0, 2)){
          const fImg = imgs.get(fs.icon);
          if(fImg){ drawContain(ctx, fImg, fx, cy + 8, 18, 18); fx += 21; }
          const avail = x + colW - 20 - fx;
          if(avail > 32){
            const s = txt(ctx, `${fs.n}pc ${fs.name}`, fx, cy + 17, `600 10.5px ${SANS}`, fs.active ? COL.gold : COL.mut, {maxW: fSets.length > 1 ? Math.min(avail, 108) : avail, base: "middle"});
            fx += ctx.measureText(s).width + 9;
          }
        }
      } else txt(ctx, "None equipped", fx, cy + 17, `500 10.5px ${SANS}`, COL.mut2, {base: "middle"});
      cy += 42;

      // Grouped Deck rows
      const chkCards = (sp.chk && Array.isArray(sp.chk.cards)) ? sp.chk.cards : [];
      txt(ctx, `DECK · ${chkCards.length || (m.cards || []).filter(e => e && !e.removed).length} CARDS`, x + 12, cy + 3, `700 9.5px ${MONO}`, COL.mut);
      if(sp.chk?.points != null){
        const over = sp.chk.points > (sp.chk.cap || 180);
        pill(ctx, `FM ${sp.chk.points}/${sp.chk.cap || 180}`, x + colW - 12, cy, {bg: over ? "rgba(227,93,106,0.16)" : COL.bg, border: over ? COL.bad : COL.line, color: over ? "#ff9aa6" : COL.sub, h: 16, px: 5, font: `700 9.5px ${MONO}`, align: "right"});
      }
      cy += 21;

      const groups = [], gMap = new Map(), rawCards = Array.isArray(m.cards) ? m.cards : (sp.cardsArg || []);
      for(const v of chkCards){
        const rawE = rawCards[v.index] || {}, sig = /_rsp(\d)$/.exec(v.id || ""), sigTxt = sig ? `E${sig[1]}` : "";
        const key = `${v.name || v.id}|${v.cost}|${sigTxt}|${rawE.neutral || ""}|${rawE.divine || ""}|${(rawE.support || []).join(",")}`;
        let g = gMap.get(key);
        if(!g){ g = {name: v.name || v.id, cost: v.cost, ego: (v.art && v.art.ego) || "basic", count: 0, sig: sigTxt, neu: !!rawE.neutral, div: !!rawE.divine, sup: !!(rawE.support && rawE.support.length)}; gMap.set(key, g); groups.push(g); }
        g.count++;
      }
      const maxRows = Math.floor((y + colH - cy - 10) / 21), showG = groups.slice(0, maxRows);
      showG.forEach((g, gi) => {
        const ry = cy + gi * 21;
        box(ctx, x + 12, ry, colW - 24, 18, 3, COL.bg, "#1a1f2c", 1);
        ctx.fillStyle = EGO_HEX[g.ego] || COL.mut; ctx.fillRect(x + 12, ry + 1, 3, 16);
        txt(ctx, g.cost === -1 ? "X" : (g.cost < 0 ? "—" : String(g.cost)), x + 24, ry + 9.5, `700 10.5px ${MONO}`, COL.gold, {align: "center", base: "middle"});
        const tags = [g.sig, g.neu ? "◆" : "", g.div ? "✦" : "", g.sup ? "★" : "", g.count > 1 ? `×${g.count}` : ""].filter(Boolean).join(" ");
        let tagW = 0;
        if(tags){
          txt(ctx, tags, x + colW - 18, ry + 9.5, `700 9.5px ${MONO}`, g.div ? COL.sky : (g.sig ? COL.accHi : COL.sub), {align: "right", base: "middle"});
          tagW = ctx.measureText(tags).width + 8;
        }
        txt(ctx, g.name, x + 34, ry + 9.5, `500 11px ${SANS}`, COL.text, {maxW: colW - 60 - tagW, base: "middle"});
      });
      if(groups.length > showG.length) txt(ctx, `+${groups.length - showG.length} more unique card${groups.length - showG.length === 1 ? "" : "s"} embedded…`, x + 14, cy + showG.length * 21 + 2, `500 10px ${MONO}`, COL.mut);
    });
    return c;
  }

  // =========================================================================
  // 2. DECK BUILD CARD (Single combatant full Save Data with mini card art)
  // =========================================================================
  async function renderDeckCard({member}){
    const sp = (await fetchMemberSnapshots([member]))[0];
    const m = sp.m, ch = sp.metaChar, chk = sp.chk, cards = (chk && Array.isArray(chk.cards)) ? chk.cards : [];
    const eqs = resolveEquipList(m, sp.gmeta), fSets = resolveFragSets(m, sp.gmeta), cor = findCorruption(m.corruption);

    const paths = ["item/currency_corruption_core.sct"];
    collectSnapPaths(sp, paths);
    for(const v of cards){ if(v.art?.img) paths.push(v.art.img); if(v.art?.cat) paths.push(catIconPath(v.art.cat)); }
    const imgs = await loadImages(paths);

    const W = 1120, gridX = 318, gridW = W - gridX - 22;
    const cols = cards.length > 15 ? 6 : 5, gap = cards.length > 15 ? 8 : 10;
    const cw = Math.floor((gridW - gap * (cols - 1)) / cols), chCard = Math.round(cw * 1.44);
    const rows = Math.max(2, Math.ceil(Math.max(1, cards.length) / cols));
    const H = Math.max(660, 114 + rows * chCard + (rows - 1) * gap + 54);
    const {c, ctx} = makeCanvas(W, H);
    const seasonTag = m.season == null ? "Sandbox" : (m.season === 0 ? "No Season" : `Season ${m.season}`);
    drawCardFrame(ctx, W, H, {
      badge: "DECK BUILD",
      title: `${ch.name || sp.cid} · Lv.${m.level || 60} E${m.limit | 0}`,
      subtitle: `${cards.length} Cards · ${chk ? `Faint Memory ${chk.points}/${chk.cap}` : ""} · ${seasonTag}`,
      footerRight: `${ch.name || sp.cid} · ${cards.length} CARDS · ${eqs.filter(e => e.it).length} EQUIP · CZNP1`,
    });

    // Left rail
    const lx = 22, ly = 74, lw = 282, lh = H - ly - 50;
    box(ctx, lx, ly, lw, lh, 7, COL.panel, COL.line, 1);
    ctx.fillStyle = egoColor(ch); ctx.fillRect(lx + 1, ly + 1, lw - 2, 3);
    drawUnitBanner(ctx, imgs, sp, lx + 12, ly + 14, lw - 120, 86, {pips: true});

    let y = ly + 112;
    txt(ctx, "BATTLE START STATS", lx + 12, y, `700 9.5px ${MONO}`, COL.mut); y += 15;
    y += drawStatGrid(ctx, lx + 12, y, lw - 24, sp.stats);
    const ex = topExtras(sp.stats, 3);
    if(ex.length){ txt(ctx, ex.join(" · "), lx + 12, y + 6, `600 9.5px ${MONO}`, COL.gold, {maxW: lw - 24}); y += 22; } else y += 12;

    txt(ctx, "PARTNER", lx + 12, y, `700 9.5px ${MONO}`, COL.mut); y += 15;
    drawPartnerBox(ctx, imgs, sp, lx + 12, y, lw - 24); y += 52;

    txt(ctx, "EQUIPMENT & MUTATION", lx + 12, y, `700 9.5px ${MONO}`, COL.mut); y += 15;
    const eqRows = [
      ...eqs.map(eq => ({on: !!eq.it, bg: eq.it ? COL.panel2 : COL.bg, bd: eq.it ? (RAR_COL[eq.rar] || COL.line) : COL.line, im: eq.it ? imgs.get(eq.icon) : null, title: eq.it?.name, sub: `${eq.star}★ · +${eq.main} ${eq.statTag}`, tCol: COL.text, sCol: COL.gold, empty: `${eq.label}: empty`})),
      {on: !!cor, bg: cor ? "#1d162c" : COL.bg, bd: cor ? "#9666f0" : COL.line, im: cor ? imgs.get("item/currency_corruption_core.sct") : null, title: cor?.lv.name, sub: cor ? `Core of Mutation · Lv.${cor.lv.level}` : "", tCol: "#e8dcff", sCol: COL.pur, empty: "Mutation: none"},
    ];
    for(const er of eqRows){
      box(ctx, lx + 12, y, lw - 24, 34, 5, er.bg, er.bd, 1);
      if(er.on){
        if(er.im) drawContain(ctx, er.im, lx + 16, y + 3, 28, 28);
        txt(ctx, er.title, lx + 48, y + 5, `600 11.5px ${SANS}`, er.tCol, {maxW: lw - 80});
        txt(ctx, er.sub, lx + 48, y + 20, `500 9.5px ${MONO}`, er.sCol, {maxW: lw - 80});
      } else txt(ctx, er.empty, lx + 22, y + 17, `500 10.5px ${SANS}`, COL.mut2, {base: "middle"});
      y += 39;
    }
    y += 7;
    if(fSets.length){
      txt(ctx, "FRAGMENT SETS", lx + 12, y, `700 9.5px ${MONO}`, COL.mut); y += 14;
      for(const fs of fSets.slice(0, 3)){
        const fim = imgs.get(fs.icon); if(fim) drawContain(ctx, fim, lx + 12, y, 16, 16);
        txt(ctx, `${fs.n}pc ${fs.name}`, lx + 32, y + 2, `600 11px ${SANS}`, fs.active ? COL.gold : COL.mut, {maxW: lw - 46});
        y += 20;
      }
      y += 6;
    }
    if(chk){
      const pct = Math.min(1, (chk.points || 0) / Math.max(1, chk.cap || 180)), over = (chk.points || 0) > (chk.cap || 180);
      txt(ctx, "FAINT MEMORY", lx + 12, y, `700 9.5px ${MONO}`, COL.mut);
      txt(ctx, `${chk.points} / ${chk.cap}`, lx + lw - 12, y, `700 9.5px ${MONO}`, over ? COL.bad : COL.text, {align: "right"});
      box(ctx, lx + 12, y + 15, lw - 24, 6, 3, COL.bg, COL.line, 1);
      box(ctx, lx + 12, y + 15, Math.max(4, (lw - 24) * pct), 6, 3, over ? COL.bad : COL.acc, null);
    }

    // Right Card Grid
    txt(ctx, `DECK CARDS (${cards.length})`, gridX, 78, `700 10.5px ${MONO}`, COL.mut);
    if(chk) txt(ctx, `Dupes ${chk.copies ?? 0}/${chk.max_copies ?? 3}  ·  Removed ${chk.removals ?? 0}/${chk.max_removals ?? 5}`, W - 22, 78, `700 10.5px ${MONO}`, COL.mut, {align: "right"});

    const rawCards = Array.isArray(m.cards) ? m.cards : (sp.cardsArg || []);
    cards.forEach((v, idx) => {
      const cx = gridX + (idx % cols) * (cw + gap), cy = 100 + Math.floor(idx / cols) * (chCard + gap);
      const rawE = rawCards[v.index] || {}, rar = (v.art && v.art.rarity) || "common";
      box(ctx, cx, cy, cw, chCard, 6, "#141824", rawE.divine ? COL.sky : (!v.own ? "#3b88c9" : COL.line2), rawE.divine ? 1.5 : 1);
      const art = v.art?.img ? imgs.get(v.art.img) : null;
      if(art) drawCover(ctx, art, cx + 2, cy + 2, cw - 4, chCard - 4, 5, 0.25);
      else box(ctx, cx + 2, cy + 2, cw - 4, chCard - 4, 5, "#1d2236", null);

      const topG = ctx.createLinearGradient(0, cy, 0, cy + 54);
      topG.addColorStop(0, "rgba(8,10,16,0.92)"); topG.addColorStop(1, "rgba(8,10,16,0)");
      ctx.fillStyle = topG; ctx.fillRect(cx + 2, cy + 2, cw - 4, 52);
      const botG = ctx.createLinearGradient(0, cy + chCard - 62, 0, cy + chCard);
      botG.addColorStop(0, "rgba(8,10,16,0)"); botG.addColorStop(0.45, "rgba(8,10,16,0.88)"); botG.addColorStop(1, "rgba(8,10,16,0.97)");
      ctx.fillStyle = botG; ctx.fillRect(cx + 2, cy + chCard - 62, cw - 4, 60);

      ctx.fillStyle = EGO_HEX[(v.art && v.art.ego) || "basic"] || COL.mut;
      ctx.fillRect(cx + 1, cy + 8, 3, chCard - 16); ctx.fillRect(cx + cw - 4, cy + 8, 3, chCard - 16);

      const costTxt = v.cost === -1 ? "X" : (v.cost < 0 ? "—" : String(v.cost));
      const costF = `900 ${cols > 5 ? 18 : 21}px Impact, "Arial Narrow Bold", ${SANS}`;
      txt(ctx, costTxt, cx + 10, cy + 6, costF, "#000");
      txt(ctx, costTxt, cx + 9, cy + 5, costF, (v.base_cost != null && v.cost < v.base_cost) ? COL.ok : (v.base_cost != null && v.cost > v.base_cost) ? COL.bad : "#fff");
      const cImg = v.art?.cat ? imgs.get(catIconPath(v.art.cat)) : null;
      if(cImg) drawContain(ctx, cImg, cx + 8, cy + (cols > 5 ? 27 : 30), 14, 14);

      const sig = /_rsp(\d)$/.exec(rawE.id || v.id || ""), marks = [];
      if(sig) marks.push([`E${sig[1]}`, "#c06a1c"]);
      if(rawE.neutral) marks.push(["◆", "#2a86d0"]);
      if(rawE.divine) marks.push(["✦", "#7a5cd0"]);
      if((rawE.support || []).length) marks.push(["★", "#b0447a"]);
      if(rawE.dup) marks.push(["D", "#444c64"]);
      if((rawE.engrave || []).length) marks.push([`◈${rawE.engrave.length}`, "#7646a8"]);
      marks.slice(0, 4).forEach(([t, bg], mi) => pill(ctx, t, cx + cw - 7, cy + 6 + mi * 17, {bg, border: "rgba(255,255,255,0.28)", color: "#fff", h: 15, px: 4, font: `700 9.5px ${MONO}`, align: "right"}));

      txt(ctx, v.name || v.id, cx + 8, cy + chCard - 20, `700 ${cols > 5 ? 10.5 : 11.5}px ${SANS}`, "#fff", {maxW: cw - 16, base: "bottom"});
      txt(ctx, rawE.divine ? "✦ DIVINE" : (v.course_no != null ? `COURSE ${v.course_no}` : (!v.own ? "ADDED" : rar.toUpperCase())), cx + 8, cy + chCard - 7, `600 9px ${MONO}`, RAR_COL[rar] || COL.line2, {maxW: cw - 16, base: "bottom"});
    });
    return c;
  }

  // =========================================================================
  // 3. MEMORY FRAGMENTS CARD (6-Slot Showcase + Set Bonuses + Live Stats)
  // =========================================================================
  async function renderFragmentsCard({member}){
    const sp = (await fetchMemberSnapshots([member]))[0];
    const m = sp.m, ch = sp.metaChar, F = sp.gmeta?.fragments, frags = Array.isArray(m.fragments) ? m.fragments : [];
    const bySlot = new Map(frags.map(f => [Number(f.slot), f])), fSets = resolveFragSets(m, sp.gmeta);
    const setById = new Map(((F && F.sets) || []).map(s => [s.id, s]));
    const pieceIcon = (setId, sl) => { const s = setById.get(setId), mt = /(\d{3})$/.exec((s && s.icon) || "") || /_(\d{3})$/.exec(setId || ""); return mt ? `piece/item_piece_set_${mt[1]}_${sl}.sct` : ""; };
    const statLabel = k => SHORT_STAT[k] || (F?.labels && F.labels[k]) || k;
    const statFmt = (k, v) => (F?.pct && F.pct.includes(k)) ? `${+(+v).toFixed(2)}%` : `${+(+v).toFixed(2)}`;
    const calcMain = (sl, f) => { const o = F?.mains?.[sl] && (F.mains[sl].find(x => x.stat === f.main) || F.mains[sl][0]); return o ? (o.base?.[f.rarity] ?? 0) + (o.per_level?.[f.rarity] ?? 0) * (+f.level || 0) : 0; };
    const recSubs = new Set(F?.setting?.subs || []);

    const paths = [];
    collectSnapPaths(sp, paths, {withGear: false, withPartner: false});
    for(const f of frags){
      paths.push(pieceIcon(f.set, f.slot), `rarity/bg_piece_item_rarity_${rarKey(f.rarity)}.sct`);
      const s = setById.get(f.set); if(s?.icon) paths.push(s.icon + ".sct");
    }
    const imgs = await loadImages(paths);

    const W = 1060, H = 626, {c, ctx} = makeCanvas(W, H);
    drawCardFrame(ctx, W, H, {
      badge: "MEMORY FRAGMENTS",
      title: `${ch.name || sp.cid} · ${frags.length}/6 Equipped`,
      subtitle: fSets.filter(s => s.active).map(s => `${s.n}pc ${s.name}`).join(" · ") || "Custom Fragment Loadout",
      footerRight: `${ch.name || sp.cid} · ${frags.length}/6 SLOTS · CZNP1`,
    });

    // Top banner
    const topY = 74, topH = 98;
    box(ctx, 22, topY, W - 44, topH, 7, COL.panel, COL.line, 1);
    drawUnitBanner(ctx, imgs, sp, 34, topY + 11, 178, 76);

    ctx.fillStyle = COL.line; ctx.fillRect(308, topY + 12, 1, topH - 24); ctx.fillRect(654, topY + 12, 1, topH - 24);
    txt(ctx, "ACTIVE SET BONUSES", 324, topY + 12, `700 9.5px ${MONO}`, COL.mut);
    if(fSets.length){
      fSets.slice(0, 3).forEach((fs, si) => {
        const sy = topY + 30 + si * 22;
        const fim = imgs.get(fs.icon); if(fim) drawContain(ctx, fim, 324, sy, 18, 18);
        txt(ctx, fs.name, 348, sy + 2, `600 12px ${SANS}`, fs.active ? COL.text : COL.mut, {maxW: 195});
        pill(ctx, fs.active ? `${fs.n}pc ACTIVE` : `${fs.n}pc`, 560, sy + 1, {bg: fs.active ? "rgba(244,198,104,0.14)" : COL.bg, border: fs.active ? "#b88c34" : COL.line, color: fs.active ? COL.gold : COL.mut, h: 17, px: 6, font: `700 9.5px ${MONO}`});
      });
    } else txt(ctx, "No fragment sets equipped", 324, topY + 38, `500 11.5px ${SANS}`, COL.mut2);

    txt(ctx, "BATTLE START TOTALS", 670, topY + 12, `700 9.5px ${MONO}`, COL.mut);
    drawStatGrid(ctx, 670, topY + 29, W - 704, sp.stats);

    // 3x2 Slots Grid
    const sw = Math.floor((W - 72) / 3), sh = 188;
    for(let k = 1; k <= 6; k++){
      const sx = 22 + ((k - 1) % 3) * (sw + 14), sy0 = 186 + Math.floor((k - 1) / 3) * (sh + 14), f = bySlot.get(k);
      if(!f){
        box(ctx, sx, sy0, sw, sh, 7, "#0e1118", "#1d2230", 1);
        txt(ctx, ROMAN[k - 1], sx + sw / 2, sy0 + sh / 2 - 10, `800 28px ${MONO}`, "#1e2434", {align: "center", base: "middle"});
        txt(ctx, "Empty slot", sx + sw / 2, sy0 + sh / 2 + 18, `500 11px ${SANS}`, COL.mut2, {align: "center", base: "middle"});
        continue;
      }
      const r = rarKey(f.rarity), rc = RAR_COL[r] || COL.line2, setObj = setById.get(f.set) || {name: f.set};
      box(ctx, sx, sy0, sw, sh, 7, COL.panel, COL.line2, 1);
      ctx.fillStyle = rc; ctx.fillRect(sx + 1, sy0 + 1, sw - 2, 3);

      const ix = sx + 12, iy = sy0 + 14, isz = 52;
      box(ctx, ix, iy, isz, isz, 6, COL.panel2, rc, 1);
      drawCover(ctx, imgs.get(`rarity/bg_piece_item_rarity_${r}.sct`), ix + 1, iy + 1, isz - 2, isz - 2, 5, 0.5);
      drawContain(ctx, imgs.get(pieceIcon(f.set, k)), ix + 4, iy + 4, isz - 8, isz - 8);
      pill(ctx, `+${f.level}`, ix + isz - 24, iy + isz - 15, {bg: COL.bg, border: rc, color: COL.gold, h: 16, px: 5, font: `700 9.5px ${MONO}`});

      const tx = ix + isz + 10, tw = sw - isz - 34;
      txt(ctx, `${ROMAN[k - 1]} · SLOT ${ROMAN[k - 1]}`, tx, iy + 2, `700 10px ${MONO}`, COL.mut);
      txt(ctx, r.toUpperCase(), sx + sw - 12, iy + 2, `700 10px ${MONO}`, rc, {align: "right"});
      const sim = setObj.icon ? imgs.get(setObj.icon + ".sct") : null;
      if(sim) drawContain(ctx, sim, tx, iy + 18, 16, 16);
      txt(ctx, setObj.name || f.set, tx + (sim ? 20 : 0), iy + 19, `700 13px ${SANS}`, COL.text, {maxW: tw - (sim ? 20 : 0)});

      box(ctx, tx, iy + 39, tw, 22, 4, COL.bg, COL.line, 1);
      txt(ctx, statLabel(f.main), tx + 7, iy + 50, `600 10.5px ${SANS}`, COL.sub, {maxW: tw - 70, base: "middle"});
      txt(ctx, `+${statFmt(f.main, calcMain(k, f))}`, tx + tw - 7, iy + 50, `700 11.5px ${MONO}`, COL.gold, {align: "right", base: "middle"});

      const subs = (f.subs || []).filter(x => x && x.stat);
      ctx.fillStyle = COL.line; ctx.fillRect(sx + 12, sy0 + 77, sw - 24, 1);
      for(let si = 0; si < 4; si++){
        const sub = subs[si], ry = sy0 + 82 + si * 24;
        box(ctx, sx + 12, ry, sw - 24, 20, 4, sub ? COL.panel2 : "#0d1017", sub ? "#1e2433" : "#151923", 1);
        if(!sub){ txt(ctx, "—", sx + 22, ry + 10, `500 10px ${MONO}`, "#3a4254", {base: "middle"}); continue; }
        const tot = (sub.rolls || [sub.value]).reduce((a, b) => a + (+b || 0), 0), rolls = (sub.rolls || [0]).length, isRec = recSubs.has(sub.stat);
        if(isRec){ ctx.fillStyle = COL.gold; ctx.beginPath(); ctx.arc(sx + 21, ry + 10, 2.5, 0, Math.PI * 2); ctx.fill(); }
        txt(ctx, statLabel(sub.stat), sx + (isRec ? 29 : 20), ry + 10, `600 11px ${SANS}`, isRec ? COL.text : COL.sub, {maxW: sw - 140, base: "middle"});
        if(rolls > 1) pill(ctx, `×${rolls}`, sx + sw - 102, ry + 2, {bg: rolls >= 3 ? COL.accDim : COL.bg, border: rolls >= 3 ? COL.acc : COL.line2, color: rolls >= 3 ? COL.accHi : COL.gold, h: 16, px: 5, font: `700 9.5px ${MONO}`});
        txt(ctx, `+${statFmt(sub.stat, tot)}`, sx + sw - 20, ry + 10, `700 11.5px ${MONO}`, rolls >= 3 ? COL.gold : COL.text, {align: "right", base: "middle"});
      }
    }
    return c;
  }

  // =========================================================================
  // 4. BATTLE REPLAY CARD (Matchup + KPIs + Character / Turn / Card Charts)
  // =========================================================================
  async function renderReplayCard({state, replay}){
    const st = state || (typeof S !== "undefined" ? S : null), rep = replay || st?.replay || {}, cfg = rep.config || {};
    const members = st?.members || (cfg.team || []).map((m, i) => ({uid: "c" + i, char_id: m.char_id, name: charNameOf(m.char_id), level: m.level, limit: m.limit}));
    const monsters = st?.monsters || [], totals = st?.totals || {}, actsN = Array.isArray(rep.actions) ? rep.actions.length : 0;
    const stageLbl = (typeof STAGEUI !== "undefined" && STAGEUI.label && typeof META !== "undefined" && META) ? STAGEUI.label(cfg.node || "", META) : (cfg.node || "Battle");
    const sceneMons = (typeof ART !== "undefined" && ART.scene && ART.scene.monsters) || {};

    const paths = [];
    for(const m of members) paths.push(`face/character/portrait_character_crop_${m.char_id}.sct`, `face/character/face_character_${m.char_id}.sct`);
    for(const mon of monsters){ const a = sceneMons[mon.monster_id]; if(a?.portrait) paths.push(a.portrait); if(a?.face) paths.push(a.face); }
    const imgs = await loadImages(paths);

    const W = 1060, H = 636, {c, ctx} = makeCanvas(W, H);
    const outcome = st?.result ? (st.result === "win" ? "VICTORY" : st.result === "lose" ? "DEFEAT" : st.result.toUpperCase()) : (cfg.dummy ? "DUMMY MODE" : `TURN ${st?.turn || 1}`);
    const outCol = outcome === "VICTORY" ? COL.gold : outcome === "DEFEAT" ? COL.bad : outcome === "DUMMY MODE" ? COL.accHi : COL.sky;
    drawCardFrame(ctx, W, H, {
      badge: "BATTLE REPLAY",
      title: stageLbl,
      subtitle: `${/^TURN /.test(outcome) ? "" : outcome + " · "}${actsN} Actions · Turn ${st?.turn || 1}${cfg.crit_mode ? " · Crit: " + cfg.crit_mode : ""}${cfg.seed != null ? " · Seed " + cfg.seed : ""}`,
      footerRight: `${actsN} ACTIONS · TURN ${st?.turn || 1} · SEED ${cfg.seed ?? 0} · CZNP1`,
    });

    // Matchup Strip
    const my = 74, mh = 90;
    box(ctx, 22, my, W - 44, mh, 7, COL.panel, COL.line, 1);
    members.slice(0, 3).forEach((m, i) => {
      const mx = 36 + i * 140, tCfg = (cfg.team || []).find(x => String(x.char_id) === String(m.char_id)) || {};
      drawPortrait(ctx, imgs, m.char_id, mx, my + 12, 54, {border: BAR_COLS[i % 4], lw: 1.5, fy: 0.2});
      txt(ctx, m.name || String(m.char_id), mx + 60, my + 16, `700 12px ${SANS}`, COL.text, {maxW: 76});
      txt(ctx, `Lv.${tCfg.level || m.level || 60} E${(tCfg.limit ?? m.limit) | 0}`, mx + 60, my + 34, `600 10px ${MONO}`, COL.mut);
      txt(ctx, fmtInt((totals.by_member || {})[m.name] || 0), mx + 60, my + 50, `600 10px ${MONO}`, BAR_COLS[i % 4]);
    });
    pill(ctx, outcome, W / 2, my + 16, {bg: COL.bg, border: outCol, color: outCol, h: 22, px: 10, font: `800 11px ${MONO}`, align: "center"});
    txt(ctx, `TURN ${st?.turn || 1} · WAVE ${st?.wave || 1}/${st?.waves || 1}`, W / 2, my + 54, `700 11px ${MONO}`, COL.mut, {align: "center", base: "middle"});
    txt(ctx, `${actsN} recorded actions`, W / 2, my + 72, `500 10px ${MONO}`, COL.mut2, {align: "center", base: "middle"});
    const showMons = monsters.slice(0, 3);
    showMons.forEach((mon, i) => {
      const rx = W - 28 - (showMons.length - i) * 136, art = sceneMons[mon.monster_id] || {}, isBoss = mon.grade === "GRADE_BOSS" || art.grade === "GRADE_BOSS";
      box(ctx, rx, my + 12, 54, 54, 6, COL.panel2, isBoss ? COL.gold : COL.bad, 1.5);
      drawCover(ctx, imgs.get(art.portrait) || imgs.get(art.face), rx + 1, my + 13, 52, 52, 5, 0.22);
      txt(ctx, mon.name || mon.monster_id, rx + 60, my + 16, `700 11.5px ${SANS}`, COL.text, {maxW: 72});
      txt(ctx, isBoss ? "BOSS" : "ENEMY", rx + 60, my + 34, `600 10px ${MONO}`, isBoss ? COL.gold : COL.mut);
      txt(ctx, mon.limitless ? "HP ∞" : (mon.alive ? `${fmtInt(mon.hp)} HP` : "DEFEATED"), rx + 60, my + 50, `600 10px ${MONO}`, mon.alive ? COL.bad : COL.ok);
    });

    // KPI Strip
    const dealt = Math.round(Number(totals.dealt || 0)), taken = Math.round(Number(totals.taken || 0)), hits = Number(totals.hits || 0), crits = Number(totals.crits || 0);
    const kpis = [
      ["TOTAL DAMAGE DEALT", fmtInt(dealt), `${actsN} actions played`, COL.acc, true],
      ["AVG DMG / TURN", fmtInt(totals.per_turn_avg || 0), `${st?.turn || 1} turn${(st?.turn || 1) === 1 ? "" : "s"}`, COL.text],
      ["HITS & CRIT RATE", hits > 0 ? `${Math.round((crits / hits) * 1000) / 10}%` : "—", `${fmtInt(crits)} / ${fmtInt(hits)} hits`, COL.gold],
      st?.fso ? ["COMBAT SCORE", fmtInt(st.fso.score), "★".repeat(st.fso.got) + "☆".repeat(Math.max(0, (st.fso.stars || []).length - st.fso.got)), COL.gold]
        : ["DAMAGE TAKEN", fmtInt(taken), taken > 0 ? "party HP lost" : "clean run", taken > 0 ? COL.bad : COL.ok],
    ];
    const kw = Math.floor((W - 80) / 4);
    kpis.forEach(([lbl, val, sub, col, hi], i) => {
      const kx = 22 + i * (kw + 12);
      box(ctx, kx, 176, kw, 72, 6, COL.panel, hi ? COL.acc : COL.line, 1);
      txt(ctx, lbl, kx + 12, 186, `700 9.5px ${MONO}`, COL.mut);
      txt(ctx, val, kx + 12, 203, `800 22px ${MONO}`, col, {maxW: kw - 24});
      txt(ctx, sub, kx + 12, 230, `500 10.5px ${SANS}`, COL.mut, {maxW: kw - 24});
    });

    // Two-Column Charts
    const cy0 = 260, ch0 = H - cy0 - 50, colW = Math.floor((W - 58) / 2), leftX = 22, rightX = 36 + colW;
    box(ctx, leftX, cy0, colW, ch0, 7, COL.panel, COL.line, 1);
    box(ctx, rightX, cy0, colW, ch0, 7, COL.panel, COL.line, 1);

    txt(ctx, "DAMAGE BY CHARACTER", leftX + 14, cy0 + 13, `700 10px ${MONO}`, COL.mut);
    const memEnt = Object.entries(totals.by_member || {}).sort((a, b) => b[1] - a[1]), maxM = Math.max(1, ...memEnt.map(([, v]) => +v || 0));
    const memIdx = new Map(members.map((m, i) => [m.name, i]));
    memEnt.slice(0, 4).forEach(([nm, v], i) => {
      const val = Math.round(+v || 0), pct = dealt > 0 ? ((val / dealt) * 100).toFixed(1) : "0.0";
      drawBarRow(ctx, leftX + 14, cy0 + 34 + i * 31, colW - 28, 25, val / maxM, BAR_COLS[(memIdx.get(nm) ?? i) % 4], nm, val, pct, {alpha: 0.24, rail: true});
    });

    // Damage by Turn vertical bars
    const ty0 = cy0 + 168;
    ctx.fillStyle = COL.line; ctx.fillRect(leftX + 14, ty0 - 8, colW - 28, 1);
    txt(ctx, "DAMAGE BY TURN", leftX + 14, ty0, `700 10px ${MONO}`, COL.mut);
    const turnEnt = Object.entries(totals.by_turn || {}).sort((a, b) => Number(a[0]) - Number(b[0])).slice(-12);
    if(turnEnt.length){
      const maxT = Math.max(1, ...turnEnt.map(([, v]) => +v || 0)), chartW = colW - 32, chartH = ch0 - 212;
      const bw = Math.min(44, Math.floor((chartW - (turnEnt.length - 1) * 6) / turnEnt.length));
      const bx0 = leftX + 16 + Math.floor((chartW - (bw * turnEnt.length + (turnEnt.length - 1) * 6)) / 2);
      ctx.fillStyle = COL.line2; ctx.fillRect(leftX + 16, ty0 + 22 + chartH, chartW, 1);
      turnEnt.forEach(([tn, v], i) => {
        const val = Math.round(+v || 0), bh = Math.max(3, Math.round((chartH - 18) * (val / maxT))), bx = bx0 + i * (bw + 6), by = ty0 + 22 + chartH - bh;
        box(ctx, bx, by, bw, bh, 3, val === maxT ? COL.acc : "#3c68a8", null);
        txt(ctx, val >= 1e5 ? `${(val / 1e3).toFixed(0)}k` : val >= 1e4 ? `${(val / 1e3).toFixed(1)}k` : fmtInt(val), bx + bw / 2, by - 13, `700 9.5px ${MONO}`, val === maxT ? COL.gold : COL.sub, {align: "center"});
        txt(ctx, `T${tn}`, bx + bw / 2, ty0 + 27 + chartH, `600 9.5px ${MONO}`, COL.mut, {align: "center"});
      });
    } else txt(ctx, "No turn damage logged yet.", leftX + 14, ty0 + 24, `500 11px ${SANS}`, COL.mut2);

    // Top Cards by Damage
    txt(ctx, "TOP CARDS BY DAMAGE", rightX + 14, cy0 + 13, `700 10px ${MONO}`, COL.mut);
    const cardHits = {};
    for(const e of (st?.log || [])) if(e?.kind === "damage" && e.data?.target !== "party"){ const cn = e.data.card || e.data.card_name; if(cn) cardHits[cn] = (cardHits[cn] || 0) + 1; }
    const cardEnt = Object.entries(totals.by_card || {}).sort((a, b) => b[1] - a[1]).slice(0, 8), maxC = Math.max(1, ...cardEnt.map(([, v]) => +v || 0));
    if(cardEnt.length){
      cardEnt.forEach(([cn, v], i) => {
        const val = Math.round(+v || 0), pct = dealt > 0 ? ((val / dealt) * 100).toFixed(1) : "0.0";
        drawBarRow(ctx, rightX + 14, cy0 + 34 + i * 35, colW - 28, 29, val / maxC, i === 0 ? COL.acc : COL.sky, cn + (cardHits[cn] ? ` ×${cardHits[cn]}` : ""), val, pct, {prefix: {txt: `#${i + 1}`, col: i === 0 ? COL.accHi : COL.mut2}, alpha: i === 0 ? 0.24 : 0.14});
      });
    } else txt(ctx, "Play cards to record card damage breakdown.", rightX + 14, cy0 + 42, `500 11.5px ${SANS}`, COL.mut2);
    return c;
  }

  // =========================================================================
  // 5. SAVED TEAMS COLLECTION CARD (Bulk backup; single team uses renderTeamCard)
  // =========================================================================
  async function renderSavedTeamsCard({presets}){
    const list = Array.isArray(presets) ? presets : [];
    if(list.length === 1){
      const p = list[0];
      return renderTeamCard({teamList: p.team || [], title: p.name || "Saved Team", subtitle: "SAVED TEAM", metaBadges: [p.group ? `Group: ${p.group}` : "", p.pinned ? "★ Pinned" : ""].filter(Boolean)});
    }
    if(typeof ensureMeta === "function") await ensureMeta().catch(() => null);
    const shown = list.slice(0, 12), paths = [];
    for(const p of shown) for(const m of (p.team || []).slice(0, 3)) paths.push(`face/character/portrait_character_crop_${m.char_id}.sct`);
    const imgs = await loadImages(paths);

    const W = 1060, rows = Math.max(1, Math.ceil(shown.length / 2)), cardH = 82, gap = 10;
    const H = Math.max(220, 76 + rows * cardH + (rows - 1) * gap + (list.length > shown.length ? 30 : 0) + 54);
    const {c, ctx} = makeCanvas(W, H);
    drawCardFrame(ctx, W, H, {
      badge: "SAVED TEAMS",
      title: `${list.length} Saved Team${list.length === 1 ? "" : "s"} Backup`,
      subtitle: `${list.filter(p => p.pinned).length} Pinned · Drag & drop to merge or import all`,
      footerRight: `${list.length} TEAMS EMBEDDED · CZNP1`,
    });
    const colW = Math.floor((W - 44 - gap) / 2);
    shown.forEach((p, idx) => {
      const x = 22 + (idx % 2) * (colW + gap), y = 76 + Math.floor(idx / 2) * (cardH + gap);
      box(ctx, x, y, colW, cardH, 6, COL.panel, p.pinned ? "rgba(243,197,107,0.45)" : COL.line, 1);
      if(p.pinned){ ctx.fillStyle = COL.gold; ctx.fillRect(x + 1, y + 1, 3, cardH - 2); }
      txt(ctx, (p.pinned ? "★ " : "") + (p.name || "Team"), x + 12, y + 10, `700 13.5px ${SANS}`, COL.text, {maxW: colW - 120});
      if(p.group) pill(ctx, fitText(ctx, p.group, 86), x + colW - 12, y + 9, {bg: COL.bg, color: COL.sub, h: 17, px: 6, font: `600 9.5px ${MONO}`, align: "right"});
      const mw = Math.floor((colW - 36) / 3);
      (p.team || []).slice(0, 3).forEach((m, mi) => {
        const mx = x + 12 + mi * (mw + 6), my = y + 34, nm = charNameOf(m.char_id);
        box(ctx, mx, my, mw, 38, 4, COL.panel2, COL.line, 1);
        drawPortrait(ctx, imgs, m.char_id, mx + 4, my + 4, 30, {r: 4, fy: 0.2});
        txt(ctx, nm, mx + 39, my + 5, `600 11px ${SANS}`, COL.text, {maxW: mw - 42});
        const eqN = (m.gear || []).length, frN = (m.fragments || []).length;
        txt(ctx, `Lv${m.level || 60} E${m.limit | 0}${eqN ? ` · ${eqN}e` : ""}${frN ? ` ${frN}f` : ""}`, mx + 39, my + 21, `600 9.5px ${MONO}`, COL.mut, {maxW: mw - 42});
      });
    });
    if(list.length > shown.length) txt(ctx, `+ ${list.length - shown.length} additional team${list.length - shown.length === 1 ? "" : "s"} stored inside this PNG file`, W / 2, 76 + rows * (cardH + gap) + 4, `600 11px ${MONO}`, COL.mut, {align: "center"});
    return c;
  }

  // ---------- High-Level Export & Preview Helpers ----------
  function downloadBytes(bytes, filename){
    const blob = new Blob([bytes], {type: "image/png"}), url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
    return blob;
  }
  function showIoPreview(msgEl, res, filename, label){
    if(!msgEl || !res?.blob) return;
    if(msgEl._prevUrl) URL.revokeObjectURL(msgEl._prevUrl);
    const url = msgEl._prevUrl = URL.createObjectURL(res.blob);
    msgEl.style.color = "";
    msgEl.innerHTML = `<div class="png-prev"><img class="png-thumb" src="${url}" alt="PNG Card Preview"><div class="png-pmeta">`
      + `<div class="png-pt"><b>${esc(label || "PNG Card saved")}</b> <span>${(res.bytes.length / 1024).toFixed(1)} KB · ${res.width}×${res.height}</span></div>`
      + `<div class="png-psub">Saved <code>${esc(filename)}</code> with embedded data. Share the file so others can drag &amp; drop it to import.</div>`
      + `<div class="png-pacts"><button type="button" class="png-copyimg" title="Copy visual card image to clipboard (attach the .png file to keep embedded data)">Copy image</button><button type="button" class="png-dlagain">Save again</button></div></div></div>`;
    msgEl.querySelector(".png-thumb").onclick = () => window.open(url, "_blank", "noopener");
    const cp = msgEl.querySelector(".png-copyimg");
    cp.onclick = async () => {
      let ok = false;
      try{ if(navigator.clipboard?.write && typeof ClipboardItem !== "undefined"){ await navigator.clipboard.write([new ClipboardItem({"image/png": res.blob})]); ok = true; } }catch(_){}
      cp.textContent = ok ? "Image copied ✓" : "Copy unsupported";
      setTimeout(() => { cp.textContent = "Copy image"; }, 1600);
    };
    msgEl.querySelector(".png-dlagain").onclick = () => downloadBytes(res.bytes, filename);
  }
  async function finishExport(canvas, type, payload, fn, msgEl, label){
    const {build, app} = cardMeta();
    const bytes = await injectPayload(await encodeCanvasToPng(canvas), {fmt: "czn-card", v: 1, type, build, app, payload});
    const res = {bytes, blob: new Blob([bytes], {type: "image/png"}), width: canvas.width, height: canvas.height};
    downloadBytes(bytes, fn);
    if(msgEl) showIoPreview(msgEl, res, fn, label);
    else showToast(`Exported ${fn} (${(bytes.length / 1024).toFixed(1)} KB)`);
    return res;
  }

  async function exportSetupPng(msgEl){
    const o = setupNow(), stageLbl = (typeof STAGEUI !== "undefined" && STAGEUI.label && META) ? STAGEUI.label(o.node, META) : (o.node || "");
    const badges = [stageLbl, o.dummy ? "Dummy" : "", o.crit_mode ? `Crit: ${o.crit_mode}` : "", o.seed != null ? `Seed ${o.seed}` : ""].filter(Boolean);
    return finishExport(await renderTeamCard({teamList: o.team, title: stageLbl || "Team Setup", subtitle: "TEAM SETUP", metaBadges: badges}), "setup", o, `czn-team-${stamp()}.png`, msgEl, "Team Setup PNG Card");
  }
  async function exportSavedTeamsPng(presets, msgEl, singleLabel){
    const list = Array.isArray(presets) ? presets : [];
    if(!list.length) throw new Error("No saved teams to export.");
    const fn = list.length === 1 ? `czn-team-${slug(list[0].name)}-${stamp()}.png` : `czn-saved-teams-${list.length}-${stamp()}.png`;
    return finishExport(await renderSavedTeamsCard({presets: list}), "saved-teams", {kind: "czn-sandbox-saved-teams", v: 1, presets: list}, fn, msgEl, singleLabel || (list.length === 1 ? `Team Card: ${list[0].name}` : `Saved Teams Card (${list.length})`));
  }
  async function exportFragmentsPng(slotIdx, msgEl){
    const m = team?.[slotIdx]; if(!m) throw new Error("No combatant selected.");
    const nm = charNameOf(m.char_id);
    return finishExport(await renderFragmentsCard({member: m}), "fragments", {kind: "czn-sandbox-fragments", v: 1, char_id: String(m.char_id), char_name: nm, fragments: Array.isArray(m.fragments) ? m.fragments : []}, `czn-fragments-${slug(nm)}-${stamp()}.png`, msgEl, `Fragments Card — ${nm}`);
  }
  async function exportDeckPng(slotIdx, msgEl){
    const m = team?.[slotIdx]; if(!m) throw new Error("No combatant selected.");
    const nm = charNameOf(m.char_id);
    const payload = {
      kind: "czn-sandbox-deck", v: 1, char_id: String(m.char_id), name: nm, level: m.level || 60, limit: m.limit | 0, friendship: m.friendship | 0,
      partner: m.partner ? deepClone(m.partner) : null, cards: deepClone(m.cards || []),
      gear: deepClone(m.gear || []), corruption: m.corruption || "", season: m.season == null ? null : m.season,
    };
    return finishExport(await renderDeckCard({member: m}), "deck", payload, `czn-deck-${slug(nm)}-${stamp()}.png`, msgEl, `Deck Card — ${nm}`);
  }
  async function exportReplayPng(msgEl){
    if(typeof S === "undefined" || !S?.replay) throw new Error("No active battle replay.");
    return finishExport(await renderReplayCard({state: S, replay: S.replay}), "replay", S.replay, `czn-replay-T${S.turn || 1}-${stamp()}.png`, msgEl, `Replay Card — Turn ${S.turn || 1}`);
  }

  // ---------- Toast, Slot Picker Modal & Global Drag-and-Drop Importer ----------
  let _toastTimer = 0;
  function showToast(text, opts = {}){
    let el = document.getElementById("cznDropToast");
    if(!el){ el = document.createElement("div"); el.id = "cznDropToast"; }
    const host = [...document.querySelectorAll("dialog[open]")].pop() || document.body;
    if(el.parentElement !== host) host.appendChild(el);
    el.className = "on" + (opts.error ? " is-err" : "");
    el.innerHTML = `<span class="dt-msg">${esc(text)}</span>${opts.actionLabel ? `<button type="button" class="dt-act">${esc(opts.actionLabel)}</button>` : ""}<button type="button" class="dt-x" aria-label="Dismiss">×</button>`;
    if(opts.actionLabel && opts.onAction) el.querySelector(".dt-act").onclick = () => { el.classList.remove("on"); opts.onAction(); };
    el.querySelector(".dt-x").onclick = () => el.classList.remove("on");
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove("on"), opts.ms || 4500);
  }

  const faceImgHtml = (cid, fallback = "") => {
    const src = cid ? artUrl(`face/character/face_character_${cid}.sct`) : "";
    const fb = cid ? artUrl(`face/character/face_character_map_${cid}.sct`) : "";
    return src ? `<img src="${esc(src)}" alt="" data-fb="${esc(fb)}" onerror="if(this.dataset.fb&&this.src!==this.dataset.fb){this.src=this.dataset.fb;this.dataset.fb='';}else{this.remove();}">` : esc((fallback || "?").slice(0, 2));
  };

  function openSlotPicker({kind, charId, charName, summary}){
    return new Promise(resolve => {
      const curTeam = Array.isArray(team) ? team : [];
      if(!curTeam.length){ resolve(null); return; }
      let dlg = document.getElementById("cznSlotPickDlg");
      if(!dlg){ dlg = document.createElement("dialog"); dlg.id = "cznSlotPickDlg"; document.body.appendChild(dlg); }
      const cid = charId ? String(charId) : "", isDeck = kind === "deck";
      const matchIdx = cid ? curTeam.findIndex(x => x && String(x.char_id) === cid) : -1;
      const defaultIdx = matchIdx >= 0 ? matchIdx : ((typeof TEAMUI !== "undefined" ? TEAMUI.sel : 0) || 0);

      const rowsHtml = curTeam.map((m, i) => {
        const mCid = String(m.char_id || ""), mName = charNameOf(mCid);
        const pName = m.partner?.id ? partnerNameOf(m.partner.id) : "";
        const [tagTxt, tagCls] = isDeck
          ? (cid && mCid === cid ? ["Update in place", "is-match"] : matchIdx >= 0 ? [`Swap S${matchIdx + 1} ↔ S${i + 1} & update`, "is-swap"] : [`Replace ${mName}`, "is-rep"])
          : (cid && mCid === cid ? ["Same unit · Apply", "is-match"] : [`Apply to Slot ${i + 1}`, "is-rep"]);
        const sub = [`Lv.${m.level || 60}`, `E${m.limit | 0}`, isDeck && pName ? pName : "", `${(m.fragments || []).length}/6 frags`].filter(Boolean).join(" · ");
        return `<button type="button" class="sp-slot${i === defaultIdx ? " is-def" : ""}" data-slot="${i}">`
          + `<span class="sp-key">${i + 1}</span><span class="sp-ava">${faceImgHtml(mCid, mName)}</span>`
          + `<span class="sp-info"><b>${esc(mName)}</b><small>${esc(sub)}</small></span><span class="sp-tag ${tagCls}">${esc(tagTxt)}</span></button>`;
      }).join("");

      dlg.innerHTML = `<div class="sp-bar"><div class="sp-head">${cid ? `<span class="sp-hava">${faceImgHtml(cid, charName)}</span>` : ""}`
        + `<div class="sp-htxt"><div class="sp-kicker">${isDeck ? "Import Unit Deck" : "Import Memory Fragments"}</div><h3>${esc(charName || cid || "Unit")}</h3><div class="sp-sub">${esc(summary || "")}</div></div></div>`
        + `<button type="button" class="sp-close" aria-label="Cancel">×</button></div>`
        + `<div class="sp-prompt">Choose which team slot to import into <span class="sp-hk">(keys 1–${curTeam.length})</span>:</div><div class="sp-list">${rowsHtml}</div>`
        + `<div class="sp-opts">${isDeck && matchIdx < 0 ? `<label class="sp-chk"><input id="spKeepFrags" type="checkbox" checked><span>Keep replaced slot's Memory Fragments</span></label>` : ""}`
        + `<label class="sp-chk"><input id="spStartBattle" type="checkbox"><span>Apply &amp; start new battle immediately</span></label></div>`
        + `<div class="sp-foot"><button type="button" class="sp-cancel">Cancel</button></div>`;

      let done = false;
      const finish = v => { if(done) return; done = true; window.removeEventListener("keydown", onKey, true); if(dlg.open) dlg.close(); resolve(v); };
      const pick = slotIdx => finish({slotIdx, keepFragments: dlg.querySelector("#spKeepFrags")?.checked ?? true, startBattle: !!dlg.querySelector("#spStartBattle")?.checked});
      const onKey = ev => {
        if(!dlg.open) return;
        if(ev.key === "Escape"){ ev.preventDefault(); finish(null); }
        else if(!ev.ctrlKey && !ev.metaKey && !ev.altKey && +ev.key >= 1 && +ev.key <= curTeam.length){ ev.preventDefault(); pick(+ev.key - 1); }
      };
      dlg.querySelectorAll(".sp-slot").forEach(b => { b.onclick = () => pick(+b.dataset.slot); });
      dlg.querySelector(".sp-close").onclick = dlg.querySelector(".sp-cancel").onclick = () => finish(null);
      dlg.onclick = ev => { if(ev.target === dlg) finish(null); };
      dlg.oncancel = ev => { ev.preventDefault(); finish(null); };
      window.addEventListener("keydown", onKey, true);
      if(!dlg.open) dlg.showModal();
      dlg.querySelector(`.sp-slot[data-slot="${defaultIdx}"]`)?.focus();
    });
  }

  async function syncSlotEdit(idx, startBattle, openModal){
    if(typeof TEAMUI !== "undefined") TEAMUI.sel = idx;
    if(typeof renderSlots === "function") renderSlots();
    if(typeof setupSave === "function") setupSave();
    if(document.getElementById("ioDlg")?.open) document.getElementById("ioDlg").close();
    if(openModal) await openModal(idx);
    if(startBattle && typeof newBattle === "function") await newBattle(true);
  }

  async function applyDeckPayload(p, targetSlot, opts = {}){
    if(!p?.char_id) throw new Error("Invalid deck payload.");
    if(typeof ensureMeta === "function") await ensureMeta();
    const cid = String(p.char_id);
    let idx = targetSlot ?? ((team || []).findIndex(x => x && String(x.char_id) === cid));
    if(idx < 0) idx = (typeof TEAMUI !== "undefined" ? TEAMUI.sel : 0) || 0;
    if(!team?.[idx]) throw new Error("No target team slot.");
    const m = team[idx], prevId = String(m.char_id || ""), prevName = charNameOf(prevId);
    const dup = team.findIndex((x, k) => k !== idx && x && String(x.char_id) === cid);
    let dst = m, mode = "update", swappedFrom = -1;
    if(dup >= 0){
      [team[idx], team[dup]] = [team[dup], team[idx]]; dst = team[idx]; mode = "swap"; swappedFrom = dup;
    } else if(prevId !== cid){
      mode = "replace";
      Object.assign(dst, {
        char_id: cid, level: 60, friendship: 1, partner: null, gear: [],
        limit: (typeof TEAMUI !== "undefined" && TEAMUI.resolveCharLimit) ? TEAMUI.resolveCharLimit(prevId, cid, dst.limit) : 0,
        potential: (typeof TEAMUI !== "undefined" && TEAMUI.defaultPotential) ? TEAMUI.defaultPotential(cid) : {},
      });
      delete dst.deck; delete dst.copies; delete dst.cards; delete dst.corruption; delete dst.season;
      if(opts.keepFragments === false) dst.fragments = [];
    }
    if(p.level != null && Number.isFinite(+p.level)) dst.level = Math.max(1, Math.min(80, Math.round(+p.level)));
    if(p.limit != null && Number.isFinite(+p.limit)) dst.limit = Math.max(0, Math.min(6, Math.trunc(+p.limit)));
    if(p.friendship != null && Number.isFinite(+p.friendship)) dst.friendship = Math.max(0, Math.min(60, Math.trunc(+p.friendship)));
    if(p.partner !== undefined) dst.partner = p.partner ? deepClone(p.partner) : null;
    if(Array.isArray(p.cards)){ dst.cards = deepClone(p.cards); delete dst.deck; delete dst.copies; }
    if(Array.isArray(p.gear)) dst.gear = deepClone(p.gear);
    if(Array.isArray(p.fragments)) dst.fragments = deepClone(p.fragments);
    if(p.corruption) dst.corruption = String(p.corruption); else if(mode === "replace" || "corruption" in p) delete dst.corruption;
    if(p.season != null) dst.season = p.season; else if(mode === "replace" || "season" in p) delete dst.season;

    let partnerClearedSlot = -1;
    if(dst.partner?.id){
      const pid = String(dst.partner.id);
      team.forEach((x, k) => { if(k !== idx && x?.partner && String(x.partner.id) === pid){ x.partner = null; partnerClearedSlot = k; } });
    }
    const bldOpen = document.getElementById("bld")?.open;
    await syncSlotEdit(idx, opts.startBattle, bldOpen && typeof openBuilder === "function" ? openBuilder : null);
    return {idx, name: charNameOf(cid), liveN: (dst.cards || []).filter(e => e && !e.removed).length, mode, swappedFrom, prevName, partnerClearedSlot, started: Boolean(opts.startBattle)};
  }

  async function applyFragmentsPayload(p, targetSlot, opts = {}){
    const rawList = Array.isArray(p) ? p : (Array.isArray(p?.fragments) ? p.fragments : null);
    if(!rawList) throw new Error("No fragments found in PNG.");
    if(typeof ensureMeta === "function") await ensureMeta();
    let idx = targetSlot ?? (p?.char_id ? (team || []).findIndex(x => x && String(x.char_id) === String(p.char_id)) : -1);
    if(idx < 0) idx = (typeof TEAMUI !== "undefined" ? TEAMUI.sel : 0) || 0;
    const m = team?.[idx]; if(!m) throw new Error("No target combatant.");
    if(typeof BX !== "undefined" && BX.ensureGearMeta) await BX.ensureGearMeta(m.char_id);
    m.fragments = normalizeImportedFragments(rawList).fragments;
    const gearOpen = document.getElementById("gearDlg")?.open;
    await syncSlotEdit(idx, opts.startBattle, gearOpen && typeof openGear === "function" ? openGear : null);
    return {idx, name: charNameOf(m.char_id), count: m.fragments.length, started: Boolean(opts.startBattle)};
  }

  async function importEnvelope(env, opts = {}){
    if(!env || typeof env !== "object") throw new Error("No embedded CZN Sandbox data found in this PNG.");
    const type = env.type || "", p = env.payload !== undefined ? env.payload : env;
    if(type === "setup" || p?.kind === "czn-sandbox-setup"){
      const o = setupNormalize(p);
      if(o?.node && !isNodeKnown(o.node) && typeof ensureMeta === "function") await ensureMeta();
      setupApply(o); setupSave();
      if(document.getElementById("ioDlg")?.open) document.getElementById("ioDlg").close();
      await newBattle(true);
      showToast(`Loaded Team Setup (${o.team.length} combatants) from PNG card.`);
      return {ok: true, type: "setup"};
    }
    if(type === "replay" || (p?.config && Array.isArray(p.actions))){
      const r = await fetch("api/replay/import", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(p)});
      if(!r.ok){ const e = await r.json().catch(() => ({})); throw new Error(e.detail || e.error || `HTTP ${r.status}`); }
      const j = await r.json(), rg = ++RESET_GEN;
      sel = null; if(typeof clearAimFx === "function") clearAimFx(); stopDirecting();
      if(j.replay?.config?.team?.length) try{ setupApply(setupNormalize(j.replay)); }catch(_){}
      if(document.getElementById("ioDlg")?.open) document.getElementById("ioDlg").close();
      lastLog = 0; render(j, false, true); await buildScene();
      if(rg === RESET_GEN) refreshSceneUI(S);
      showToast(`Loaded Battle Replay (${j.replay?.actions?.length || 0} actions · T${j.turn || 1}) from PNG card.`);
      return {ok: true, type: "replay"};
    }
    if(type === "saved-teams" || p?.kind === "czn-sandbox-saved-teams"){
      const items = Array.isArray(p.presets) ? p.presets : [], replace = Boolean(opts.replace);
      const res = TEAMUI.importPresets(items, {replace});
      if(!res.ok) throw new Error(res.error || "Import failed");
      showToast(items.length === 1 ? `Imported saved team "${items[0].name || "Team"}" from PNG card.` : `${replace ? "Replaced with" : "Imported"} ${res.added} saved team${res.added === 1 ? "" : "s"} from PNG card.`, items.length === 1 ? {
        actionLabel: "Load & Battle",
        onAction: async () => { team = deepClone(items[0].team); renderSlots(); setupSave(); await newBattle(true); },
      } : {});
      return {ok: true, type: "saved-teams", added: res.added, total: res.total};
    }
    if(type === "fragments" || p?.kind === "czn-sandbox-fragments"){
      if(typeof ensureMeta === "function") await ensureMeta();
      const gearOpen = Boolean(document.getElementById("gearDlg")?.open);
      let slotIdx = opts.slotIdx, startBattle = Boolean(opts.startBattle);
      if(slotIdx == null && (opts.pickSlot || !gearOpen) && Array.isArray(team) && team.length > 1){
        const rawList = Array.isArray(p) ? p : (p?.fragments || []);
        const choice = await openSlotPicker({kind: "fragments", charId: p?.char_id ? String(p.char_id) : "", charName: p?.char_name || (p?.char_id ? _charNameOf(p.char_id) : "Fragments"), summary: `${rawList.length}/6 Memory Fragments`});
        if(!choice) return {ok: false, cancelled: true, type: "fragments"};
        ({slotIdx, startBattle} = choice);
      } else if(slotIdx == null && gearOpen && typeof GEAR !== "undefined") slotIdx = GEAR.i;
      const res = await applyFragmentsPayload(p, slotIdx, {startBattle});
      showToast(`Applied ${res.count}/6 Memory Fragments to Slot ${res.idx + 1} (${res.name}).`, res.started ? {} : {actionLabel: "Apply & Start", onAction: () => newBattle(true)});
      return {ok: true, type: "fragments", ...res};
    }
    if(type === "deck" || p?.kind === "czn-sandbox-deck"){
      if(typeof ensureMeta === "function") await ensureMeta();
      let slotIdx = opts.slotIdx, keepFragments = opts.keepFragments !== false, startBattle = Boolean(opts.startBattle);
      if(slotIdx == null && Array.isArray(team) && team.length > 1){
        const cid = p?.char_id ? String(p.char_id) : "", nm = (cid && charNameOf(cid)) || p?.name || cid;
        const parts = [`${(p.cards || []).filter(e => e && !e.removed).length} cards`, (p.gear || []).filter(Boolean).length ? `${(p.gear || []).filter(Boolean).length} equip` : "", p.level != null ? `Lv.${p.level}` : "", p.limit != null ? `E${p.limit | 0}` : "", p.partner?.id ? `Partner: ${partnerNameOf(p.partner.id)}` : ""].filter(Boolean);
        const choice = await openSlotPicker({kind: "deck", charId: cid, charName: nm, summary: parts.join(" · ")});
        if(!choice) return {ok: false, cancelled: true, type: "deck"};
        ({slotIdx, keepFragments, startBattle} = choice);
      }
      const res = await applyDeckPayload(p, slotIdx, {keepFragments, startBattle});
      const verb = res.mode === "swap" ? `Swapped ${res.name} into Slot ${res.idx + 1} (from Slot ${res.swappedFrom + 1}) & updated deck`
        : res.mode === "replace" ? `Imported ${res.name} into Slot ${res.idx + 1} (replaced ${res.prevName})` : `Updated ${res.name} in Slot ${res.idx + 1}`;
      const pNote = res.partnerClearedSlot >= 0 ? ` · cleared duplicate partner from Slot ${res.partnerClearedSlot + 1}` : "";
      showToast(`${verb} (${res.liveN} cards${pNote}).`, res.started ? {} : {actionLabel: "Apply & Start", onAction: () => newBattle(true)});
      return {ok: true, type: "deck", ...res};
    }
    throw new Error("Unsupported PNG card payload type: " + (type || "unknown"));
  }

  async function importFile(file, opts = {}){
    if(!file) return null;
    const u8 = new Uint8Array(await file.arrayBuffer());
    if(isPng(u8)){
      const env = await extractPayload(u8);
      if(!env) throw new Error("This PNG does not contain CZN Sandbox card data (share the original .png file — chat copy/paste strips metadata).");
      return importEnvelope(env, opts);
    }
    const text = TD.decode(u8).trim(), compact = text.replace(/\s+/g, "");
    if(!text) throw new Error("Dropped file is empty.");
    if(/^CZNT[01]\./.test(compact)) return importEnvelope({type: "saved-teams", payload: await cznUnpack("CZNT", compact)}, opts);
    if(/^CZNF[01]\./.test(compact)) return importEnvelope({type: "fragments", payload: await cznUnpack("CZNF", compact)}, opts);
    if(/^CZNS[01]\./.test(compact)) return importEnvelope({type: "setup", payload: await setupDecode(text)}, opts);
    if(/^\d+\.[A-Za-z0-9+/_-]+=*$/.test(compact)){
      const r = await fetch("api/builder/metadecks/import", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({code: text})});
      const j = await r.json().catch(() => ({error: "server error"}));
      if(!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
      if(j.builds?.length === 1){
        const b = j.builds[0];
        return importEnvelope({type: "deck", payload: {kind: "czn-sandbox-deck", v: 1, char_id: String(b.char_id), name: b.name, limit: b.limit, cards: b.cards || [], gear: b.gear || []}}, opts);
      }
      if(j.builds?.length > 1){ _applyMetaTeam(j.builds); await newBattle(true); showToast(`Loaded ${j.builds.length} cznmetadecks builds.`); return {ok: true, type: "metadecks"}; }
    }
    if(text[0] === "{" || text[0] === "["){
      const obj = JSON.parse(text);
      if(obj?.config && Array.isArray(obj.actions)) return importEnvelope({type: "replay", payload: obj}, opts);
      if(obj?.kind === "czn-sandbox-saved-teams") return importEnvelope({type: "saved-teams", payload: obj}, opts);
      if(obj?.kind === "czn-sandbox-fragments") return importEnvelope({type: "fragments", payload: obj}, opts);
      if(obj?.kind === "czn-sandbox-deck") return importEnvelope({type: "deck", payload: obj}, opts);
      if(obj && (Array.isArray(obj.team) || Array.isArray(obj))) return importEnvelope({type: "setup", payload: obj}, opts);
    }
    const r = await fetch("api/builder/load", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({code: text})});
    const o = await r.json().catch(() => null);
    if(r.ok && o && !o.error && o.char_id) return importEnvelope({type: "deck", payload: {kind: "czn-sandbox-deck", v: 1, char_id: String(o.char_id), name: o.name, cards: o.cards || []}}, opts);
    throw new Error("Unrecognized file format. Drop a CZN Sandbox PNG card, .json, or code .txt.");
  }

  function initGlobalDrop(){
    if(typeof window === "undefined" || window.__cznGlobalDropBound) return;
    window.__cznGlobalDropBound = true;
    let overlay = null, depth = 0;
    const ensureOverlay = () => {
      if(!overlay){
        overlay = document.createElement("div"); overlay.id = "cznDropOverlay";
        overlay.innerHTML = `<div class="czn-drop-box"><div class="czn-drop-ico" aria-hidden="true"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div><b>Drop PNG Card or File to Import</b><span>Teams · Decks · Memory Fragments · Replays · Saved Teams</span></div>`;
      }
      const host = [...document.querySelectorAll("dialog[open]")].pop() || document.body;
      if(overlay.parentElement !== host) host.appendChild(overlay);
      return overlay;
    };
    const hideOverlay = () => { if(overlay){ overlay.classList.remove("on"); if(overlay.parentElement !== document.body) document.body.appendChild(overlay); } };
    const hasFiles = ev => Boolean(ev.dataTransfer && (Array.from(ev.dataTransfer.types || []).includes("Files") || ev.dataTransfer.files?.length));
    window.addEventListener("dragenter", ev => { if(!hasFiles(ev)) return; ev.preventDefault(); depth++; ensureOverlay().classList.add("on"); });
    window.addEventListener("dragover", ev => { if(!hasFiles(ev)) return; ev.preventDefault(); ev.dataTransfer.dropEffect = "copy"; });
    window.addEventListener("dragleave", () => { if((depth = Math.max(0, depth - 1)) === 0) hideOverlay(); });
    window.addEventListener("drop", async ev => {
      depth = 0; hideOverlay();
      if(!hasFiles(ev) || ev.target?.closest?.("#ioDlg")) return;
      ev.preventDefault();
      const f = ev.dataTransfer.files?.[0]; if(!f) return;
      try{ await importFile(f); }catch(e){ showToast("Import failed: " + (e?.message || e), {error: true, ms: 5500}); }
    });
  }
  if(typeof document !== "undefined"){
    if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", initGlobalDrop); else initGlobalDrop();
  }

  return {
    isPng, injectPayload, extractPayload, encodeCanvasToPng,
    renderTeamCard, renderDeckCard, renderFragmentsCard, renderReplayCard, renderSavedTeamsCard,
    exportSetupPng, exportSavedTeamsPng, exportFragmentsPng, exportDeckPng, exportReplayPng,
    importFile, importEnvelope, showToast, showIoPreview, downloadBytes,
  };
})();
