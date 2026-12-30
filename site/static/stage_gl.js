// WebGL / SpineView renderer, GPU texture/doc loaders, shadow pass, and Spine animation helpers.
// Extracted from site/app.html so versioned static assets can be cached immutable by sw.js.

// ====================== F11 battle view: game art read live from the install ======================
// Spine 3.8 web runtime (a local copy: bundled in the desktop app / local/data/vendor in a checkout; never downloaded at run time). Every asset comes from
// /api/art/* which decodes it from the user's game files and caches it outside the repo.
const ART = { ok:false, scene:null, build:null, docs:{} };
const EGO_COLOR = {creed:"#a26bff", instinct:"#ff9a3c", love:"#ff4b6e", narcissism:"#3d8bff", norms:"#2fd08a", basic:"#c9cbd6"};
const CAT_LABEL = {atk:"Attack", skill:"Skill", power:"Upgrade", curse:"Curse", abnorm:"Status", potion:"Item", collapse:"Collapse", cook1:"Seeded", cook2:"Spiritbeast", cook3:"Swarm"};
const img = p => CSB.imgUrl(p);
function linkGlProgram(gl, vsSrc, fsSrc, label, attribBindings){
  if(typeof spine !== "undefined" && spine.webgl && spine.webgl.compileProgram){
    return spine.webgl.compileProgram(gl, vsSrc, fsSrc, label, attribBindings);
  }
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if(!gl.getShaderParameter(sh, gl.COMPILE_STATUS)){
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(label + " shader: " + log);
    }
    return sh;
  };
  let vs = null, fs = null, pg = null;
  try{
    vs = compile(gl.VERTEX_SHADER, vsSrc);
    fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    pg = gl.createProgram();
    gl.attachShader(pg, vs);
    gl.attachShader(pg, fs);
    if(attribBindings) for(const [idx, name] of attribBindings) gl.bindAttribLocation(pg, idx, name);
    gl.linkProgram(pg);
    if(!gl.getProgramParameter(pg, gl.LINK_STATUS)){
      const log = gl.getProgramInfoLog(pg);
      gl.deleteProgram(pg);
      throw new Error(label + " link: " + log);
    }
    return pg;
  } finally {
    if(vs) gl.deleteShader(vs);
    if(fs) gl.deleteShader(fs);
  }
}
let _gpuTexExts = null;
function gpuTexExts(){
  if(_gpuTexExts !== null) return _gpuTexExts;
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2", {alpha:true}) || c.getContext("webgl", {alpha:true}) || c.getContext("experimental-webgl");
    if (!gl) return (_gpuTexExts = "");
    const ex = [];
    if (gl.getExtension("WEBGL_compressed_texture_astc")) ex.push("astc");
    if (gl.getExtension("WEBGL_compressed_texture_etc")) ex.push("etc");
    if (gl.getExtension("EXT_texture_compression_bptc")) ex.push("bptc");
    if (gl.getExtension("WEBGL_compressed_texture_s3tc")) ex.push("s3tc");
    const lose = gl.getExtension("WEBGL_lose_context");
    if (lose) try { lose.loseContext(); } catch (_) {}
    return (_gpuTexExts = ex.join(","));
  } catch (_) { return (_gpuTexExts = ""); }
}
const imgRaw = p => {
  if(!p) return "";
  if(!p.endsWith(".sct")) return img(p);
  const exts = gpuTexExts();
  return exts
    ? `api/art/img?path=${encodeURIComponent(p)}&b=${ART.build||0}&f=gpu&ext=${exts}`
    : `api/art/img?path=${encodeURIComponent(p)}&b=${ART.build||0}&f=rgba`;
};

const _td = new TextDecoder("utf-8");
function clearDocs(){
  for(const k of Object.keys(ART.docs)) delete ART.docs[k];
}
function loadDoc(path){
  const hit = ART.docs[path];
  if(hit){ delete ART.docs[path]; ART.docs[path] = hit; return hit; }
  const keys = Object.keys(ART.docs);
  if(keys.length >= 16) delete ART.docs[keys[0]];
  const pending = fetch(`api/art/spine?path=${encodeURIComponent(path)}&b=${ART.build||0}`)
    .then(async r => {
      if(!r.ok) throw new Error(path + ": HTTP " + r.status);
      const ct = r.headers.get("content-type") || "";
      if(ct.includes("application/x-czn-scsp")){
        const buf = await r.arrayBuffer();
        const dv = new DataView(buf);
        if(buf.byteLength < 8 || dv.getUint32(0, true) !== 0x50435343) throw new Error(path + ": bad CSCP envelope");
        const metaLen = dv.getUint32(4, true);
        const meta = JSON.parse(_td.decode(new Uint8Array(buf, 8, metaLen)));
        meta.skeleton = new Uint8Array(buf, 8 + metaLen);
        return meta;
      }
      return r.json();
    })
    .catch(e => { if(ART.docs[path] === pending) delete ART.docs[path]; throw e; });
  ART.docs[path] = pending;
  return pending;
}

// Spine atlases are already premultiplied. ImageBitmap preserves the original bytes, but Linux WebKit's
// GPU path can corrupt other WebGL canvases when large animated effect atlases are uploaded from ImageBitmaps
// (U173 / EV-450). For effect textures there, use a transient decoded image instead; this can introduce minor
// alpha-rounding differences, but keeps the animation and hardware rendering instead of disabling compositing.
// Other browsers and the battlefield's own atlases retain the byte-exact ImageBitmap path.
const LINUX_WEBKIT = typeof navigator !== "undefined" && /Linux/i.test(navigator.userAgent) &&
  /AppleWebKit/i.test(navigator.userAgent) && !/(Chrome|Chromium|CriOS|Edg|OPR)/i.test(navigator.userAgent);
function loadTex(path){
  return fetch(typeof imgRaw === "function" ? imgRaw(path) : img(path)).then(async r => {
    if(!r.ok) throw new Error("image " + path);
    const ctype = r.headers ? (r.headers.get("content-type") || "") : "";
    if(ctype.startsWith("application/x-czn-tex")){
      const buf = await r.arrayBuffer(), dv = new DataView(buf);
      const internalFormat = dv.getUint32(4, true);
      const sw = dv.getUint32(8, true), sh = dv.getUint32(12, true);
      const tw = dv.getUint32(16, true) || sw, th = dv.getUint32(20, true) || sh;
      return { __cznCompressed: true, internalFormat, width: tw, height: th, storageWidth: sw, storageHeight: sh, bytes: new Uint8Array(buf, 24) };
    }
    if(ctype.startsWith("application/x-czn-rgba") && typeof ImageData !== "undefined"){
      const buf = await r.arrayBuffer(), dv = new DataView(buf), w = dv.getUint32(4, true), h = dv.getUint32(8, true);
      return new ImageData(new Uint8ClampedArray(buf, 12, w * h * 4), w, h);
    }
    const b = await r.blob();
    if(!LINUX_WEBKIT || !String(path).startsWith("effect/"))
      return createImageBitmap(b, {premultiplyAlpha:"none", colorSpaceConversion:"none"});
    const url = URL.createObjectURL(b), image = new Image();
    try{ image.src = url; await image.decode(); return image; }
    finally{ URL.revokeObjectURL(url); }
  });
}

class SpineView {
  constructor(canvas, opts = {}){
    this.canvas = canvas;
    this._maxDpr = opts.maxDpr ?? 2;
    this._cssW = 0; this._cssH = 0; this._sizeDirty = true;
    this._targetFb = null;
    if(typeof ResizeObserver !== "undefined" && canvas){
      this._ro = new ResizeObserver(entries => {
        const cr = entries[0] && entries[0].contentRect;
        if(cr){ this._cssW = Math.round(cr.width); this._cssH = Math.round(cr.height); this._sizeDirty = false; }
      });
      this._ro.observe(canvas);
    }
    const glOpts = {
      alpha: opts.alpha ?? true,
      premultipliedAlpha: opts.premultipliedAlpha ?? true,
      antialias: opts.antialias ?? true,
      depth: false,
      stencil: opts.stencil ?? true,
    };
    const gl = canvas.getContext("webgl2", glOpts) || canvas.getContext("webgl", glOpts) || canvas.getContext("experimental-webgl", glOpts);
    if(!gl) throw new Error("WebGL is not available");
    this.isGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    if(gpuTexExts()){
      try { gl.getExtension("WEBGL_compressed_texture_astc"); } catch (_) {}
      try { gl.getExtension("WEBGL_compressed_texture_etc"); } catch (_) {}
      try { gl.getExtension("EXT_texture_compression_bptc"); } catch (_) {}
      try { gl.getExtension("WEBGL_compressed_texture_s3tc"); } catch (_) {}
    }
    this.gl = gl; this.ctx = new spine.webgl.ManagedWebGLRenderingContext(gl);
    this._drawList = []; this._scrList = []; this._casters = [];
    this._shadowS = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    this._shadowMul = new Float32Array(16); this._shadowHid = [];
    this._clipPts = new Float32Array(12); this._savedMvp = new Float32Array(16);
    this.shader = spine.webgl.Shader.newTwoColoredTextured(this.ctx);
    // COLOR_BLEND shader (EV-147, game u_blendColor): the final pixel moves toward the blend colour by its alpha, so a
    // full-alpha White / Black / red stop turns the unit into a flat silhouette of that colour (hit flashes)
    const twoColorVs = spine.webgl.TWO_COLOR_VS || `
attribute vec2 a_position; attribute vec4 a_color; attribute vec4 a_color2; attribute vec2 a_texCoords;
uniform mat4 u_projTrans; varying vec4 v_light; varying vec4 v_dark; varying vec2 v_texCoords;
void main(){ v_light = a_color; v_dark = a_color2; v_texCoords = a_texCoords; gl_Position = u_projTrans * vec4(a_position, 0.0, 1.0); }`;
    const twoColorFsHdr = `
#ifdef GL_ES
precision mediump float;
#endif
varying vec4 v_light; varying vec4 v_dark; varying vec2 v_texCoords; uniform sampler2D u_texture;`;
    this.blendShader = new spine.webgl.Shader(this.ctx, twoColorVs, twoColorFsHdr + ` uniform vec4 u_blend;
void main(){ vec4 t = texture2D(u_texture, v_texCoords); vec4 c;
  c.a = t.a * v_light.a; c.rgb = ((t.a - 1.0) * v_dark.a + 1.0 - t.rgb) * v_dark.rgb + t.rgb * v_light.rgb;
  c.rgb = mix(c.rgb, u_blend.rgb * c.a, u_blend.a); gl_FragColor = c; }`);
    this.alphaMaskShader = new spine.webgl.Shader(this.ctx, twoColorVs, twoColorFsHdr + ` uniform vec4 u_alpha;
void main(){ vec4 t = texture2D(u_texture, v_texCoords); float a = t.a * v_light.a;
  if(a <= u_alpha.x) discard; gl_FragColor = vec4(t.rgb + v_dark.rgb * 0.0, a); }`);
    this.shadowR8Shader = this.isGL2 ? new spine.webgl.Shader(this.ctx, twoColorVs, twoColorFsHdr + `
void main(){ float a = texture2D(u_texture, v_texCoords).a * v_light.a; gl_FragColor = vec4(a, 0.0, 0.0, 1.0); }`) : null;
    this.batcher = new spine.webgl.PolygonBatcher(this.ctx);
    this.renderer = new spine.webgl.SkeletonRenderer(this.ctx); this.renderer.premultipliedAlpha = true;   // EV-031
    this.mvp = new spine.webgl.Matrix4(); this.data = {}; this.tex = {}; this.actors = [];
    // A pre-existing WebGL context bypasses Spine's canvas loss hooks. Explicitly restore its managed
    // shaders/meshes and refetch released texture bitmaps before drawing again (EV-449).
    this.gpuLost = false; this.gpuRecovering = false; this.gpuEpoch = 0; this.assetEpoch = 0; this.useGen = 0; this.gpuTextures = new Map(); this.texUsed = new Map(); this.texBytes = new Map(); this.dataUsed = new Map(); this.dataPages = new Map();
    canvas.addEventListener("webglcontextlost", e => {
      e.preventDefault(); this.gpuLost = true; this.gpuRecovering = true; this.gpuEpoch++;
      this.gpuReady = new Promise(resolve => { this.gpuReadyResolve = resolve; });
      this.sfb = null; this.sbp = null; this.sbpR8 = null; this._clipProg = null; this._whiteTex = null;
      if(typeof this.onContextLost === "function") try{ this.onContextLost(); }catch(_){}
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.restoreGPU().then(() => { if(typeof this.onContextRestored === "function") try{ this.onContextRestored(); }catch(_){} })
        .catch(e => console.error("[WebGL restore]", e));
    });
  }
  whiteTex(){
    if(this._whiteTex && this._whiteTex.texture) return this._whiteTex;
    const t = new spine.webgl.GLTexture(this.ctx, {width:1, height:1, data:new Uint8Array([255, 255, 255, 255])});
    if(this.ctx.removeRestorable) this.ctx.removeRestorable(t);
    t._image = {width:1, height:1};
    return this._whiteTex = t;
  }
  async waitGPU(){ if(this.gpuLost) await this.gpuReady; }
  async restoreGPU(){
    const epoch = this.gpuEpoch, assetEpoch = this.assetEpoch;
    try{
      // Spine's texture restorable list intentionally excludes released ImageBitmaps; other resources stay registered.
      if(gpuTexExts()){
        try{ this.gl.getExtension('WEBGL_compressed_texture_astc'); }catch(_){}
        try{ this.gl.getExtension('WEBGL_compressed_texture_etc'); }catch(_){}
        try{ this.gl.getExtension('EXT_texture_compression_bptc'); }catch(_){}
        try{ this.gl.getExtension('WEBGL_compressed_texture_s3tc'); }catch(_){}
      }
      for(const resource of this.ctx.restorables.slice()) resource.restore();
      this.gpuLost = false;
      const ready = this.gpuReadyResolve; this.gpuReadyResolve = null; if(ready) ready();
      // Keep CPU bitmap memory and bridge pressure bounded during restoration of a large scene.
      const textures = [...this.gpuTextures], failures = []; let next = 0;
      const worker = async () => {
        while(next < textures.length && epoch === this.gpuEpoch && assetEpoch === this.assetEpoch){
          const [path, t] = textures[next++]; let im;
          try{
            im = await loadTex(path);
            if(epoch !== this.gpuEpoch || assetEpoch !== this.assetEpoch || this.gl.isContextLost()) return;
            t._image = im; t.restore(); t.textureEpoch = epoch;
            if(t.gpuFilters) t.setFilters(...t.gpuFilters);
            if(t.gpuWraps) t.setWraps(...t.gpuWraps);
          } catch(e){ failures.push(e); }
          finally { if(im){ t._image = {width:im.width, height:im.height}; if(im.close) im.close(); } }
        }
      };
      await Promise.all(Array.from({length:Math.min(4, textures.length)}, worker));
      if(failures.length) console.error("[WebGL restore] texture reload failed", failures.length, failures[0]);
    } finally {
      if(epoch === this.gpuEpoch){
        // Never leave an in-flight texture request waiting forever if resource restoration throws.
        this.gpuLost = false; this.gpuRecovering = false;
        const ready = this.gpuReadyResolve; this.gpuReadyResolve = null; if(ready) ready();
      }
    }
  }
  async glTex(path){
    if(this.texUsed) this.texUsed.set(path, this.useGen || 0);
    if(!this.tex[path]) { const assetEpoch = this.assetEpoch;
    const pending = (async () => {
      // A context may disappear while fetching or decoding. Don't cache a texture created for an old epoch.
      for(;;){
        await this.waitGPU(); if(assetEpoch !== this.assetEpoch) throw Error("stale scene texture");
        const epoch = this.gpuEpoch, im = await loadTex(path);
        if(assetEpoch !== this.assetEpoch){ if(im.close) im.close(); throw Error("stale scene texture"); }
        if(epoch !== this.gpuEpoch || this.gpuLost || this.gl.isContextLost()) { if(im.close) im.close(); await this.waitGPU(); continue; }
        const t = new spine.webgl.GLTexture(this.ctx, im); t.textureEpoch = this.gpuEpoch;
        // Atlas sampling settings must survive creation of the replacement WebGLTexture.
        for(const [method, key] of [["setFilters", "gpuFilters"], ["setWraps", "gpuWraps"]]){
          const original = t[method]; t[method] = function(...args){ this[key] = args; return original.apply(this, args); };
        }
        // Textures can't restore the GPU context after this: we deliberately release the CPU bitmap (assets can be
        // refetched on restore). All SpineViews share one browser, so a decoded 2048x2048 bitmap per page (often 3
        // times) otherwise exhausts WebKit's address space after playing a few cards, kills the web process and makes
        // it silently reload at default. Only dimensions are read from _image after the GPU upload (AtlasReader). Never
        // delete a cached GLTexture while skeleton data / active FX may still reference it (EV-417 / U168).
        const w = im.width, h = im.height;
        if(this.ctx.removeRestorable) this.ctx.removeRestorable(t);
        t._image = {width:w, height:h}; if(im.close) im.close();
        this.gpuTextures.set(path, t);
        if(this.texBytes) this.texBytes.set(path, im.__cznCompressed ? im.bytes.byteLength : w * h * 4);
        if(this.texUsed) this.texUsed.set(path, this.useGen || 0);
        return t;
      }
    })().catch(e => { if(this.tex[path] === pending) delete this.tex[path]; throw e; });
    this.tex[path] = pending; }
    return this.tex[path];
  }
  skeletonData(path){
    const key = path;
    if(this.dataUsed) this.dataUsed.set(key, this.useGen || 0);
    if(!this.data[key]) { const assetEpoch = this.assetEpoch;
    const pending = (async () => {
      const doc = await loadDoc(path);
      if(assetEpoch !== this.assetEpoch) throw Error("stale scene skeleton");
      if(this.dataPages) this.dataPages.set(key, doc.pages || []);
      const loaded = await Promise.all((doc.pages || []).map(p => this.glTex(p).then(t => [p.split("/").pop(), t])));
      if(assetEpoch !== this.assetEpoch) throw Error("stale scene skeleton");
      const pages = Object.fromEntries(loaded);
      const first = Object.values(pages)[0];
      const atlas = new spine.TextureAtlas(doc.atlas, name => pages[name] || first);
      const json = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas));
      return json.readSkeletonData(doc.skeleton);
    })().catch(e => { if(this.data[key] === pending) delete this.data[key]; if(this.dataPages) this.dataPages.delete(key); throw e; });
    this.data[key] = pending; }
    return this.data[key];
  }
  touchDoc(path){
    if(!path) return;
    const g = this.useGen || 0;
    if(this.data[path]){
      if(this.dataUsed) this.dataUsed.set(path, g);
      for(const pg of (this.dataPages && this.dataPages.get(path)) || []) if(this.texUsed) this.texUsed.set(pg, g);
    }
  }
  touchActorAssets(a){
    if(!a) return;
    this.touchDoc(a.path);
    (a.parts || []).forEach(pa => this.touchDoc(pa.path));
  }
  pruneBattleAssets(minGen, maxBytes = 96 * 1024 * 1024){
    if(maxBytes > 0){
      let total = 0;
      for(const b of this.texBytes.values()) total += b;
      if(total <= maxBytes) return false;
    }
    this.actors.forEach(a => this.touchActorAssets(a));
    for(const k of Object.keys(this.data)){
      if((this.dataUsed.get(k) || 0) < minGen){ delete this.data[k]; this.dataUsed.delete(k); this.dataPages.delete(k); }
    }
    const pinned = new Set();
    for(const pages of this.dataPages.values()) for(const pg of pages) pinned.add(pg);
    for(const [path, t] of [...this.gpuTextures]){
      if((this.texUsed.get(path) || 0) < minGen && !pinned.has(path)){
        if(!this.gpuLost && !this.gl.isContextLost() && t.textureEpoch === this.gpuEpoch){
          if(typeof t.dispose === "function") t.dispose(); else if(t.texture) this.gl.deleteTexture(t.texture);
        }
        this.gpuTextures.delete(path); delete this.tex[path]; this.texUsed.delete(path); this.texBytes.delete(path);
      }
    }
    const pruned = typeof FX !== "undefined" && FX.pruneViewPreloads ? FX.pruneViewPreloads(this, minGen) : [];
    if(Array.isArray(pruned) && pruned.length && typeof STAGE !== "undefined" && STAGE.warmedMotions){
      const dead = new Set(pruned);
      let dropped = false;
      for(const [wk, touched] of [...STAGE.warmedMotions.entries()]){
        if(Array.isArray(touched) && touched.some(([, tk]) => dead.has(tk))){ STAGE.warmedMotions.delete(wk); dropped = true; }
      }
      if(STAGE.warmedDeath && STAGE.warmedDeath.entries){
        for(const [dk, touched] of [...STAGE.warmedDeath.entries()]){
          if(Array.isArray(touched) && touched.some(([, tk]) => dead.has(tk))){ STAGE.warmedDeath.delete(dk); dropped = true; }
        }
      }
      if(dropped) STAGE.warmedEpoch = -1;
    }
    return true;
  }
  // Retire resources after all actors/effects of this view are detached.
  resetBattleAssets(){
    if(typeof STAGE !== "undefined" && STAGE.warmedMotions){ STAGE.warmedMotions.clear(); STAGE.warmedDeath && STAGE.warmedDeath.clear(); STAGE.warmedEpoch = -1; }
    this.clear(); this.assetEpoch++;
    this.data = {}; this.tex = {};
    if(this.dataUsed) this.dataUsed.clear();
    if(this.dataPages) this.dataPages.clear();
    if(this.texUsed) this.texUsed.clear();
    if(this.texBytes) this.texBytes.clear();
    for(const t of this.gpuTextures.values()){
      if(this.gpuLost || this.gl.isContextLost() || t.textureEpoch !== this.gpuEpoch) continue;
      if(typeof t.dispose === "function") t.dispose(); else if(t.texture) this.gl.deleteTexture(t.texture);
    }
    this.gpuTextures.clear();
    if(FX.resetViewPreloads) FX.resetViewPreloads(this);
  }
  cssSize(){
    const c = this.canvas;
    if(this._sizeDirty || (!this._cssW && !this._cssH)){
      this._cssW = c.clientWidth;
      this._cssH = c.clientHeight;
      this._sizeDirty = false;
    }
    return [this._cssW, this._cssH];
  }
  resize(forceW, forceH){
    const dpr = Math.min(window.devicePixelRatio || 1, this._maxDpr), c = this.canvas;
    let cw, ch;
    if(forceW != null && forceH != null){
      cw = forceW; ch = forceH;
      this._cssW = cw; this._cssH = ch; this._sizeDirty = false;
    } else {
      [cw, ch] = this.cssSize();
    }
    const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    if(c.width !== w || c.height !== h){ c.width = w; c.height = h; }
    return [cw, ch];
  }
  // cam = {x, y, w, h} in world units (y up). clip(actor) may return a scissor rect in CSS px.
  // scam: the fixed screen camera (no zoom / move / shake) for screen-layer effects, with .design = visible design view
  draw(cam, dt, scam){
    if(this.gpuLost || this.gpuRecovering || this.gl.isContextLost()) return;
    const gl = this.gl; this.resize();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._targetFb || null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    this.mvp.ortho2d(cam.x, cam.y, cam.w, cam.h);
    // CAM_SPINE NODE path rotation (B42 / U83, EV-185): path_node.setRotation(bone) turns the whole board about the
    // screen centre, counter-clockwise by the bone's spine angle -- world' = R(about the view centre) x world
    const pr = scam && typeof FX !== "undefined" && FX.cam ? (FX.cam.pr || 0) : 0;
    if(pr) this.mvp.rotateAround(cam.x + cam.w / 2, cam.y + cam.h / 2, pr);
    // B86 CAM_ROTATE: camera_node (inside camera_root at -(640, 360)) turns clockwise by cam.rot degrees about its
    // origin = the design screen's bottom-left corner at rest (screen = c + zoom (R (m + (640, 360)) + p - (640, 360)))
    const cr = scam && typeof FX !== "undefined" && FX.cam ? (FX.cam.rot || 0) : 0;
    if(cr) this.mvp.rotateAround(scam.x + scam.w / 2 - 640, scam.y + scam.h / 2 - 360, -cr);
    this.shader.bind(); this.shader.setUniformi(spine.webgl.Shader.SAMPLER, 0);
    this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values);
    // B85 (U107) srmd parts (createSubPart): follow their unit -- place, scale, tint, flashes, visibility; drawn just
    // above / below it by part_info.zorder (inside the unit, so other units never come between)
    const list = this._drawList; list.length = 0;
    for(let i = 0; i < this.actors.length; i++){
      const a = this.actors[i];
      const M = a.master;
      if(M){
        a.visible = M.visible !== false && !M.removed; a.ccHidden = M.ccHidden; a.bl = M.bl; a.stopUntil = M.stopUntil;
        a.z = M.z + (a.partZ || 0) * 1e-4; a.shadowK = M.shadowK;
        const s = a.skel, m = M.skel; s.x = m.x; s.y = m.y; s.scaleX = m.scaleX; s.scaleY = m.scaleY;
        const mr = m.getRootBone && m.getRootBone(), sr = s.getRootBone && s.getRootBone();
        if(mr && sr) sr.rotation = mr.rotation;
        if(m.skin && s.skin !== m.skin){ const sk2 = a.data && a.data.findSkin && a.data.findSkin(m.skin); if(sk2){ s.setSkin(sk2); s.setSlotsToSetupPose(); } }
        s.color.set(m.color.r, m.color.g, m.color.b, m.color.a);
      }
      if(a.visible !== false) list.push(a);
    }
    list.sort((a, b) => a.z - b.z);
    // pose everything first: unit shadows are drawn from the current pose before any unit (EV-145)
    for(const a of list){
      if(a.custom || a.master) continue;
      a.tick && a.tick(dt);
      const d = a.stopUntil && FX.clock.t < a.stopUntil ? 0 : dt;   // STOP_SUBJECTS hit-stop
      a.state.update(d); a.state.apply(a.skel); a.skel.updateWorldTransform();
    }
    for(const a of list){         // parts play their unit's motion at the same time (same animation names)
      if(!a.master) continue;
      const me = a.master.state.getCurrent(0);
      if(me && me.animation){
        let pe = a.state.getCurrent(0);
        if(a.srcEntry !== me){
          a.srcEntry = me;
          if(a.data.findAnimation(me.animation.name)){ a.skel.setToSetupPose(); pe = a.state.setAnimation(0, me.animation.name, me.loop); }
        }
        if(pe && pe.animation && pe.animation.name === me.animation.name) pe.trackTime = me.trackTime;
      }
      a.state.update(0); a.state.apply(a.skel); a.skel.updateWorldTransform();
    }
    const shadowed = this.drawShadows(list, cam);
    this.batcher.begin(this.shader);
    let shadowDone = !shadowed, stencilTarget = null;
    const endStencil = () => {
      if(!stencilTarget) return;
      this.batcher.end(); gl.disable(gl.STENCIL_TEST); stencilTarget = null;
      this.shader.bind(); this.batcher.begin(this.shader);
    };
    const beginStencil = (target, thr) => {
      if(stencilTarget === target) return;
      this.batcher.end();
      gl.enable(gl.STENCIL_TEST);
      gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.colorMask(false, false, false, false);
      gl.stencilFunc(gl.ALWAYS, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      const MS = this.alphaMaskShader; MS.bind();
      MS.setUniformi(spine.webgl.Shader.SAMPLER, 0);
      MS.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values);
      MS.setUniform4f("u_alpha", thr ?? 0.08, 0, 0, 0);
      this.batcher.begin(MS);
      const drawMask = u => {
        if(!u || !u.skel || u.visible === false || u.removed || u.ccHidden) return;
        const mB = u.bl ? blendNow(u) : null, c = u.skel.color, al = c.a;
        if(mB){ if(mB.o <= 0.003) return; c.a = al * mB.o; }
        this.renderer.draw(this.batcher, u.skel);
        c.a = al;
      };
      drawMask(target);
      for(const pt of list) if(pt.master === target) drawMask(pt);
      this.batcher.end();
      gl.colorMask(true, true, true, true);
      gl.stencilFunc(gl.EQUAL, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      this.shader.bind(); this.batcher.begin(this.shader);
      stencilTarget = target;
    };
    for(const a of list){
      if(a.screen) continue;   // screen layers are drawn after the world with the fixed camera
      if(a.ccHidden) continue; // close combat blink (fadeOutBySystem = opacity 0, shadow off): posed, not drawn (EV-161)
      if(webpHidden(a)) continue;   // WEBP node: battle entities hidden while it plays (EV-233)
      if(!shadowDone && (a.kind === "member" || a.kind === "monster")){ shadowDone = true; this.compositeShadows(); }
      if(a.innerTarget){
        const tgt = a.innerTarget;
        if(tgt.visible === false || tgt.removed || tgt.ccHidden){ endStencil(); continue; }
        beginStencil(tgt, a.alphaThreshold ?? 0.08);
      } else endStencil();
      if(a.custom){ a.custom(this, this.batcher); continue; }
      let clipMode = 0, savedMvp = null;
      if(a.clip){
        this.batcher.end();
        const r = a.clip, rot = r.rot || 0;
        const [cw, ch] = this.cssSize();
        const kx = cw ? this.canvas.width / cw : 1;
        const ky = ch ? this.canvas.height / ch : 1;
        if(Math.abs(rot) > 0.25 && r.cx != null && r.cy != null){
          clipMode = 2;
          if(!this._clipProg){
            const pg = linkGlProgram(gl,
              "attribute vec2 a_p; uniform mat4 u_m; void main(){ gl_Position = u_m * vec4(a_p, 0.0, 1.0); }",
              "precision mediump float; void main(){ gl_FragColor = vec4(1.0); }",
              "stencil clip");
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, 48, gl.STREAM_DRAW);
            this._clipProg = { pg, loc: gl.getAttribLocation(pg, "a_p"), uM: gl.getUniformLocation(pg, "u_m"), buf };
          }
          const cp = this._clipProg, rad = -rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
          const hw = r.w / 2, hh = r.h / 2;
          const x0 = r.cx - hw * cs + hh * sn, y0 = r.cy - hw * sn - hh * cs;
          const x1 = r.cx + hw * cs + hh * sn, y1 = r.cy + hw * sn - hh * cs;
          const x2 = r.cx + hw * cs - hh * sn, y2 = r.cy + hw * sn + hh * cs;
          const x3 = r.cx - hw * cs - hh * sn, y3 = r.cy - hw * sn + hh * cs;
          const pts = this._clipPts;
          pts[0]=x0; pts[1]=y0; pts[2]=x1; pts[3]=y1; pts[4]=x2; pts[5]=y2;
          pts[6]=x0; pts[7]=y0; pts[8]=x2; pts[9]=y2; pts[10]=x3; pts[11]=y3;
          if(gl.bindVertexArray) gl.bindVertexArray(null);
          gl.enable(gl.STENCIL_TEST);
          gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
          gl.colorMask(false, false, false, false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff); gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
          gl.useProgram(cp.pg);
          gl.uniformMatrix4fv(cp.uM, false, this.mvp.values);
          gl.bindBuffer(gl.ARRAY_BUFFER, cp.buf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, pts);
          gl.enableVertexAttribArray(cp.loc);
          gl.vertexAttribPointer(cp.loc, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
          gl.disableVertexAttribArray(cp.loc);
          gl.colorMask(true, true, true, true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          savedMvp = this._savedMvp; savedMvp.set(this.mvp.values);
          this.mvp.rotateAround(r.cx, r.cy, -rot);
          this.shader.bind();
          this.shader.setUniformi(spine.webgl.Shader.SAMPLER, 0);
          this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values);
        } else {
          clipMode = 1;
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(Math.round(r.x * kx), Math.round(r.y * ky), Math.max(0, Math.round(r.w * kx)), Math.max(0, Math.round(r.h * ky)));
        }
        this.batcher.begin(this.shader);
      }
      const B = a.bl ? blendNow(a) : null;
      if(B){ if(B.o > 0.003){ const c = a.skel.color, al = c.a; c.a = al * B.o;
        if(B.c[3] > 0.003){   // colour stop: draw this unit with the blend shader
          this.batcher.end(); const S = this.blendShader; S.bind(); S.setUniformi(spine.webgl.Shader.SAMPLER, 0);
          S.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values); S.setUniform4f("u_blend", B.c[0], B.c[1], B.c[2], B.c[3]);
          this.batcher.begin(S); this.renderer.draw(this.batcher, a.skel, a.additive); this.batcher.end();
          this.shader.bind(); this.batcher.begin(this.shader);
        } else this.renderer.draw(this.batcher, a.skel, a.additive);
        c.a = al; } }
      else this.renderer.draw(this.batcher, a.skel, a.additive);
      if(clipMode){
        this.batcher.end();
        if(clipMode === 1){ gl.disable(gl.SCISSOR_TEST); }
        else {
          gl.disable(gl.STENCIL_TEST);
          if(savedMvp){ this.mvp.values.set(savedMvp); this.shader.bind(); this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values); }
        }
        this.batcher.begin(this.shader);
      }
    }
    endStencil();
    if(!shadowDone) this.compositeShadows();
    const scr = this._scrList; scr.length = 0;
    for(let i = 0; i < list.length; i++) if(list[i].screen) scr.push(list[i]);
    if(scr.length && scam){
      this.batcher.end(); this.mvp.ortho2d(scam.x, scam.y, scam.w, scam.h);
      this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values); this.batcher.begin(this.shader);
      for(const a of scr){ if(a.custom) a.custom(this, this.batcher); else this.renderer.draw(this.batcher, a.skel, a.additive); }
    }
    this.batcher.end(); this.shader.unbind();
    // letterbox (game: SHOW_ALL on the 1280..1580 x 720 design view, getLetterWidth/Height): nothing outside it shows.
    // B75 (U99): off on the lab board (PC-first, taller than 16:9): the map art goes on past the design view
    if(scam && scam.design && scam.bars){
      const W = this.canvas.width, H = this.canvas.height, kx = W / scam.w, ky = H / scam.h;
      const bw = Math.max(0, Math.floor((scam.w - scam.design.w) / 2 * kx)), bh = Math.max(0, Math.floor((scam.h - scam.design.h) / 2 * ky));
      if(bw || bh){
        gl.enable(gl.SCISSOR_TEST); gl.clearColor(0, 0, 0, this.letterboxClear ? 0 : 1);
        [[0, 0, W, bh], [0, H - bh, W, bh], [0, 0, bw, H], [W - bw, 0, bw, H]].forEach(([x, y, w, h]) => { if(w > 0 && h > 0){ gl.scissor(x, y, w, h); gl.clear(gl.COLOR_BUFFER_BIT); } });
        gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0, 0, 0);
      }
    }
  }
  // ---- unit shadows (EV-145): AninodeComponentShadow + NodeEffects.updateShadow + system/program/sprite_shadow.frag.
  // Each unit's body is rendered into one shared shadow layer (so overlapping shadows do not darken twice), flipped and
  // squashed under its feet (root scaleY -0.47 x renderer scaleY 1.5 x map shadow_length) and skewed by -shadow_angle;
  // the layer is drawn black at alpha (u_force + 1) / 3 = 2/3 below every unit. Monsters with a built-in 'shadow'
  // attachment keep it instead (hasBuiltinShadow).
  freeShadowFbo(){
    const gl = this.gl;
    if(this.sfb && gl && !this.gpuLost && !gl.isContextLost()){
      gl.deleteTexture(this.sfb.tex); gl.deleteFramebuffer(this.sfb.fb);
      if(this.sfb.tex2) gl.deleteTexture(this.sfb.tex2);
      if(this.sfb.fb2) gl.deleteFramebuffer(this.sfb.fb2);
    }
    this.sfb = null;
  }
  setShadowsEnabled(on){
    this._shadowEnabled = !!on;
    if(!this._shadowEnabled) this.freeShadowFbo();
  }
  shadowFbo(){
    // Half-res (capped at 1280px) single-channel R8 ping-pong FBO on WebGL2 (16x less shadow VRAM & fill than
    // full-res RGBA, with clean separable 13-tap Gaussian blur), falling back to RGBA if R8 FBO is unsupported.
    const gl = this.gl, cap = 1280;
    const scale = Math.min(0.5, cap / Math.max(1, this.canvas.width, this.canvas.height));
    const w = Math.max(1, Math.round(this.canvas.width * scale)), h = Math.max(1, Math.round(this.canvas.height * scale));
    if(this.sfb && this.sfb.w === w && this.sfb.h === h) return this.sfb;
    this.freeShadowFbo();
    const mk = (useR8) => {
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      if(useR8) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return {tex, fb};
    };
    let isR8 = !!(this.isGL2 && this.shadowR8Shader && gl.R8 && gl.RED);
    let a = mk(isR8);
    if(isR8 && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE){
      gl.deleteTexture(a.tex); gl.deleteFramebuffer(a.fb);
      isR8 = false;
      a = mk(false);
    }
    const b = mk(isR8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._targetFb || null);
    this.sfb = {tex:a.tex, fb:a.fb, tex2:b.tex, fb2:b.fb, w, h, isR8, fake:{bind(){ gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a.tex); }}};
    return this.sfb;
  }
  drawShadows(list, cam){
    if(this._shadowEnabled == null){
      this._shadowEnabled = lsGet("czn_shadow") !== "0";
      if(typeof window !== "undefined" && !this._shadowStorageBound){
        this._shadowStorageBound = true;
        window.addEventListener("storage", e => { if(!e || !e.key || e.key === "czn_shadow") this.setShadowsEnabled(lsGet("czn_shadow") !== "0"); });
      }
    }
    if(!this.shadows || !this._shadowEnabled) return false;
    const casters = this._casters; casters.length = 0;
    for(let i = 0; i < list.length; i++){
      const a = list[i];
      if((a.kind === "member" || a.kind === "monster" || a.kind === "part") && !a.custom && a.skel.color.a > 0.01
         && (a.shadowK ?? 1) > 0.01 && !a.ccHidden && !webpHidden(a) && !hasBuiltinShadow(a)) casters.push(a);
    }
    if(!casters.length) return false;
    const gl = this.gl, F = this.shadowFbo(), len = this.shadows.length, ang = this.shadows.angle * Math.PI / 180;
    const sh = F.isR8 ? this.shadowR8Shader : this.shader;
    if(sh !== this.shader){ sh.bind(); sh.setUniformi(spine.webgl.Shader.SAMPLER, 0); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, F.fb); gl.viewport(0, 0, F.w, F.h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    // cocos skew is applied in the renderer's own space before its scale: x' = x + tan(skewX) * y with skewX = -angle
    // on the unsquashed body height, so the shadow leans left by tan(angle) x height (light from the upper right)
    const sY = -0.47 * 1.5 * len, kx = Math.tan(-ang), S = this._shadowS, R = this._shadowMul, hid = this._shadowHid;
    S[4] = kx; S[5] = sY;
    for(let ci = 0; ci < casters.length; ci++){
      const a = casters[ci], sk = a.skel, fy = sk.y;
      // world -> world: x' = x + kx (y - fy), y' = fy + sY (y - fy)  (column-major 4x4)
      S[12] = -kx * fy; S[13] = fy - sY * fy;
      mul4Into(this.mvp.values, S, R);
      sh.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, R);
      const c = sk.color, kr = c.r, kg = c.g, kb = c.b, ka = c.a;
      hid.length = 0;
      const slots = sk.slots;
      for(let si = 0; si < slots.length; si++){
        const sl = slots[si];
        if(sl.data.blendMode !== spine.BlendMode.Normal && sl.color.a > 0){ hid.push(sl, sl.color.a); sl.color.a = 0; }
      }
      c.set(0, 0, 0, ka * (a.shadowK ?? 1) * (a.bl ? blendNow(a).o : 1));
      this.batcher.begin(sh);
      if(F.isR8) gl.blendEquation(gl.MAX);
      this.renderer.draw(this.batcher, sk);
      this.batcher.end();
      if(F.isR8) gl.blendEquation(gl.FUNC_ADD);
      c.set(kr, kg, kb, ka);
      for(let hi = 0; hi < hid.length; hi += 2) hid[hi].color.a = hid[hi + 1];
      hid.length = 0;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._targetFb || null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if(sh !== this.shader){ this.shader.bind(); this.shader.setUniformi(spine.webgl.Shader.SAMPLER, 0); }
    this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values);
    return true;
  }
  shadowBlur(isR8){
    const key = isR8 ? "sbpR8" : "sbp";
    if(this[key]) return this[key];
    const gl = this.gl;
    const vs = "attribute vec2 p; varying vec2 uv; void main(){ uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }";
    const mkProg = (ch, outExpr, label) => {
      const pr = linkGlProgram(gl, vs,
        `precision mediump float; uniform sampler2D t; uniform vec2 dir; uniform float k; varying vec2 uv;
        void main(){
          vec2 o1 = dir * 1.435261;
          vec2 o2 = dir * 3.352598;
          vec2 o3 = dir * 5.277908;
          float a = texture2D(t, uv).${ch} * 0.167292
            + (texture2D(t, uv + o1).${ch} + texture2D(t, uv - o1).${ch}) * 0.271599
            + (texture2D(t, uv + o2).${ch} + texture2D(t, uv - o2).${ch}) * 0.118306
            + (texture2D(t, uv + o3).${ch} + texture2D(t, uv - o3).${ch}) * 0.026449;
          gl_FragColor = ${outExpr}; }`, label);
      return {pr, p:gl.getAttribLocation(pr, "p"), t:gl.getUniformLocation(pr, "t"), dir:gl.getUniformLocation(pr, "dir"), k:gl.getUniformLocation(pr, "k")};
    };
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    if(isR8){
      const hProg = mkProg("r", "vec4(a * k, 0.0, 0.0, 1.0)", "shadow blur r8 h");
      const vProg = mkProg("r", "vec4(0.0, 0.0, 0.0, a * k)", "shadow blur r8 v");
      return this.sbpR8 = {buf, h:hProg, v:vProg};
    }
    const p = mkProg("a", "vec4(0.0, 0.0, 0.0, a * k)", "shadow blur");
    return this.sbp = {buf, h:p, v:p};
  }
  compositeShadows(){
    const F = this.sfb; if(!F) return;
    // strength: the game's map shadow uniforms are an undecoded constant (UNK-092); 1/2, softened with a 1-pass separable Gaussian at half-res
    const gl = this.gl, b = this.batcher, k = 0.5;
    b.end();
    let P = null; try{ P = this.shadowBlur(F.isR8); }catch(e){ if(!this.sbErr){ this.sbErr = true; console.warn(String(e)); } }
    if(P && F.fb2){
      if(gl.bindVertexArray) gl.bindVertexArray(null);
      const step = 1.0;
      gl.bindBuffer(gl.ARRAY_BUFFER, P.buf);
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.BLEND);
      // Horizontal pass: F.tex -> F.fb2
      const ph = P.h;
      gl.useProgram(ph.pr); gl.enableVertexAttribArray(ph.p); gl.vertexAttribPointer(ph.p, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1i(ph.t, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, F.fb2); gl.viewport(0, 0, F.w, F.h);
      gl.bindTexture(gl.TEXTURE_2D, F.tex);
      gl.uniform2f(ph.dir, step / F.w, 0.0); gl.uniform1f(ph.k, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      // Vertical composite pass: F.tex2 -> active stage target (FBO or default framebuffer)
      const pv = P.v;
      if(pv !== ph){
        gl.disableVertexAttribArray(ph.p);
        gl.useProgram(pv.pr); gl.enableVertexAttribArray(pv.p); gl.vertexAttribPointer(pv.p, 2, gl.FLOAT, false, 0, 0);
        gl.uniform1i(pv.t, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._targetFb || null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D, F.tex2);
      gl.uniform2f(pv.dir, 0.0, step / F.h); gl.uniform1f(pv.k, k);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(pv.p); gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this.shader.bind(); this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values); b.begin(this.shader);
      return;
    }
    const V = new Float32Array(48), m = new spine.webgl.Matrix4();
    m.ortho2d(0, 0, 1, 1); this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, m.values); b.begin(this.shader);
    b.setBlendMode(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([x, y], i) => V.set([x, y, k, k, k, k, x, y, 0, 0, 0, 0], i * 12));
    b.draw(F.fake, V, [0, 1, 2, 2, 3, 0]);
    b.end(); this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values); b.begin(this.shader);
  }
  async actor(path, o = {}){
    // A scene may have been replaced while its skeleton/texture request was in flight (EV-448).
    if(o.guard && !o.guard()) return null;
    const data = await this.skeletonData(path);
    if(o.guard && !o.guard()) return null;
    const skel = new spine.Skeleton(data);
    // the game never sets a mix (spine default 0): every switch is a cut (EV-145)
    const sd = new spine.AnimationStateData(data); sd.defaultMix = 0;
    const a = {path, data, skel, state:new spine.AnimationState(sd), z:o.z || 0, baseZ:o.z || 0, baseTint:o.tint ? o.tint.slice() : null, baseRot:o.rot || 0, additive:!!o.additive, uid:o.uid, kind:o.kind, view:this};
    if(o.kind === "member" || o.kind === "monster" || o.kind === "ready") gameAnimState(a);
    skel.x = o.x || 0; skel.y = o.y || 0; skel.scaleX = (o.flip ? -1 : 1) * (o.scale || 1); skel.scaleY = o.scale || 1;
    if(o.rot) skel.getRootBone().rotation += o.rot;
    if(o.tint) skel.color.set(o.tint[0], o.tint[1], o.tint[2], 1);
    skel.setToSetupPose();
    if(o.skin) applySkin(a, o.skin);
    skel.updateWorldTransform();
    // U106: a missing start motion falls back to the model's own *_idle (Pharanes: stance1_idle), not to motion 0
    const idl = data.animations.find(x => /(^|_)idle$/.test(x.name));
    const anim = o.anim && data.findAnimation(o.anim) ? o.anim : ((idl || data.animations[0] || {}).name);
    if(anim){ a.baseAnim = anim; a.baseLoop = o.loop !== false; a.state.setAnimation(0, anim, a.baseLoop); }
    if(anim && o.randomStart){ const e = a.state.getCurrent(0); e.trackTime = Math.random() * e.animation.duration; }
    if(o.kind === "member" || o.kind === "monster") a.home = {x:skel.x, y:skel.y, sx:skel.scaleX, sy:skel.scaleY};   // slot (MOVE returns here)
    this.actors.push(a); return a;
  }
  remove(a){ if(a){ a.removed = true; (a.parts || []).forEach(p => p.removed = true); }
    this.actors = this.actors.filter(x => x !== a && !(a && x.master === a)); }
  clear(){
    this.actors.forEach(a => a.removed = true); this.actors = [];
    FX.effects.slice().forEach(e => e.view === this && e.kill());
    // Do not dispose shared effect textures here: in-flight loads and preloaded effects can still reference them.

  }
}

// B223 (U159, EV-376): EntityActor.changeSkin -> animation_component.setSkin(monster_pattern.skin). The skin's
// attachments come first and the model's default skin fills the rest (Via: 8 colour parts exist only in its 6
// coloured skins, so drawing the default skin alone left them out).
function applySkin(a, name){
  const sk = a.data.findSkin(name || "default");
  if(!sk) return;
  a.skel.setSkin(sk); a.skel.setSlotsToSetupPose(); a.skin = name || "default";
}

// AnimationComponent.setAnimation (EV-145): spine_body.setToSetupPose(); setAnimation(0, name, loop); update(0) -- no
// crossfade, and a loop that is already playing (idle / groggy) is not restarted. Queued entries (addAnimation) start
// from the setup pose too, so nothing keyed by the previous animation (front/back-view attachments, draw order) lingers.
function gameAnimState(a){
  const st = a.state, set = st.setAnimation.bind(st);
  st.setAnimation = (track, name, loop) => {
    const cur = st.getCurrent(track);
    if(cur && loop && cur.loop && cur.animation && cur.animation.name === (typeof name === "string" ? name : name.name)) return cur;
    a.skel.setToSetupPose();
    return set(track, name, loop);
  };
  st.addListener({start: e => { if(e.trackIndex === 0) a.skel.setToSetupPose(); }});
}
function hasBuiltinShadow(a){
  if(a.builtinShadow === undefined) a.builtinShadow = a.kind === "monster" && !!a.skel.findSlot("shadow") && !!a.skel.getAttachmentByName("shadow", "shadow");
  return a.builtinShadow;
}
function mul4Into(A, B, R){   // column-major 4x4: A * B -> R
  for(let c = 0; c < 4; c++){
    const c4 = c * 4, b0 = B[c4], b1 = B[c4 + 1], b2 = B[c4 + 2], b3 = B[c4 + 3];
    for(let r = 0; r < 4; r++) R[c4 + r] = A[r] * b0 + A[4 + r] * b1 + A[8 + r] * b2 + A[12 + r] * b3;
  }
  return R;
}
function hasAnim(a, n){ return !!(a && n && a.data.findAnimation(n)); }
function playSeq(a, names, idle){
  if(!a) return 0;
  const seq = names.filter(n => hasAnim(a, n));
  if(!seq.length) return 0;
  let t = 0;
  a.state.setAnimation(0, seq[0], false); t += a.data.findAnimation(seq[0]).duration;
  for(const n of seq.slice(1)){ a.state.addAnimation(0, n, false, 0); t += a.data.findAnimation(n).duration; }
  if(idle && hasAnim(a, idle)) a.state.addAnimation(0, idle, true, 0);
  return t;
}
const tone = s => { if(!s) return null; const v = String(s).split(",").map(Number); return v.length >= 3 ? [v[0]/255, v[1]/255, v[2]/255] : null; };
const soften = (t, k) => t && t.map(c => 1 - (1 - c) * k);
