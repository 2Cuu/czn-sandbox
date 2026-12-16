// B86 (EV-228): screen filters like the game's y2d.PostProcess passes on the ROOT node
// (framework/aninode_component_shader.js ShaderComponent + framework/node_effects.js PostProcessEffects).
// The game's own GLSL (system/program/<name>.frag, read live from the install through api/art/shader -- nothing is
// copied into the repo) runs on a WebGL2 canvas (#pfx) laid over the board: every frame the board picture goes
// through each active pass in the order the passes were added (addPostProcess), the last one draws to #pfx.
// While no pass is active #pfx is hidden and costs nothing.
const PFX = (() => {
  const VS = `#version 300 es
in vec2 a_pos; out highp vec2 v_texCoord; out vec4 v_fragmentColor;
void main(){ v_texCoord = a_pos * 0.5 + 0.5; v_fragmentColor = vec4(1.0); gl_Position = vec4(a_pos, 0.0, 1.0); }`;
  const passes = [];            // {name, prog, u:{uniform: number | [x, y]}, mask: "mask/<x>.sct" | null}
  const progs = {}, srcs = {}, masks = {};
  let cv = null, gl = null, buf = null, vso = null, scene = null, black = null, fb = [], fbW = 0, fbH = 0, failed = false, ctxLost = false;
  const bq = () => (typeof ART !== "undefined" && ART.build) ? "&b=" + encodeURIComponent(ART.build) : "";

  function init(){
    if(gl || failed || ctxLost) return !!gl;
    cv = document.getElementById("pfx");
    if(cv && cv.addEventListener && !cv._pfxCtxBound){
      cv._pfxCtxBound = true;
      cv.addEventListener("webglcontextlost", e => { e.preventDefault(); ctxLost = true; gl = null; vso = null; buf = null; scene = null; black = null; fb = []; fbW = fbH = 0; for(const k of Object.keys(progs)) delete progs[k]; for(const k of Object.keys(masks)) delete masks[k]; });
      cv.addEventListener("webglcontextrestored", () => { ctxLost = false; failed = false; if(init()){ for(const p of passes){ program(p.prog); if(p.mask) mask(p.mask); } } });
    }
    gl = cv && cv.getContext("webgl2", {alpha:false, premultipliedAlpha:false, antialias:false, depth:false, stencil:false});
    if(!gl){ failed = true; console.info("PFX: WebGL2 is not available -- screen filters are off"); return false; }
    buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    vso = shader(gl.VERTEX_SHADER, VS, "vertex");
    scene = texture();
    // RADIAL_RGB_BLUR takes its alpha from u_texture2 (the mask). Without a mask the game never sets that sampler: it
    // then reads unit 0 (the opaque screen) or an empty unit ((0, 0, 0, 1) in GL ES) -- alpha 1 either way, so the
    // blur covers the whole screen. Stand-in: opaque black (UNK-141)
    black = texture(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return true;
  }
  function texture(){
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function shader(type, s, name){
    const o = gl.createShader(type); gl.shaderSource(o, s); gl.compileShader(o);
    if(!gl.getShaderParameter(o, gl.COMPILE_STATUS)){ console.warn("PFX: shader", name, "does not compile:", gl.getShaderInfoLog(o)); gl.deleteShader(o); return null; }
    return o;
  }
  function source(name){
    const q = bq();
    const k = name + "|" + q;
    if(!srcs[k]) srcs[k] = fetch("api/art/shader?name=" + encodeURIComponent(name) + q)
      .then(r => r.ok ? r.text() : null)
      .catch(() => null)
      .then(t => { if(t === null) delete srcs[k]; return t; });
    return srcs[k];
  }
  // the game's program file has a GLSL300ES branch (in / out, loops with run-time bounds) -> WebGL2 / GLSL ES 3.00
  function program(name){
    if(name in progs) return progs[name];
    progs[name] = null;
    source(name).then(s => {
      if(!s || ctxLost){ delete progs[name]; return; }
      if(!init() || !vso){ progs[name] = false; return; }
      const fs = shader(gl.FRAGMENT_SHADER, "#version 300 es\n#define GLSL300ES\n" + s.replace(/^\uFEFF/, ""), name);
      if(!fs){ progs[name] = false; return; }
      const p = gl.createProgram();
      try {
        gl.attachShader(p, vso); gl.attachShader(p, fs); gl.bindAttribLocation(p, 0, "a_pos"); gl.linkProgram(p);
        if(!gl.getProgramParameter(p, gl.LINK_STATUS)){ console.warn("PFX: program", name, gl.getProgramInfoLog(p)); gl.deleteProgram(p); progs[name] = false; return; }
        progs[name] = {p, loc:{}};
      } finally { gl.deleteShader(fs); }
    });
    return null;
  }
  function mask(path){
    if(path in masks) return masks[path];
    masks[path] = null;
    fetch("api/art/img?path=" + encodeURIComponent(path) + bq())
      .then(r => r.ok ? r.blob() : null)
      .then(b => b && createImageBitmap(b, {imageOrientation:"flipY", premultiplyAlpha:"none"}))
      .then(bm => { if(!bm){ delete masks[path]; return; } try{ if(!init()) return; const t = texture();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bm); masks[path] = t; } finally { if(bm.close) bm.close(); } })
      .catch(() => { delete masks[path]; });
    return null;
  }
  function uniform(P, k, v, int){
    let l = P.loc[k]; if(l === undefined) l = P.loc[k] = gl.getUniformLocation(P.p, k);
    if(l === null) return;
    if(int) gl.uniform1i(l, v);
    else if(typeof v === "number") gl.uniform1f(l, v);
    else if(v.length === 2) gl.uniform2f(l, v[0], v[1]);
    else if(v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
    else if(v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3]);
  }
  function targets(W, H){
    if(fbW === W && fbH === H && fb.length) return;
    fb.forEach(x => { gl.deleteFramebuffer(x.f); gl.deleteTexture(x.t); });
    fb = [0, 1].map(() => { const t = texture(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return {f, t}; });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); fbW = W; fbH = H;
  }

  // ---- passes (PostProcessEffects.apply*: one pass per kind, kept in ShaderComponent.post_process_pool[name]) ----
  function set(name, prog, u, maskPath){
    let p = passes.find(x => x.name === name);
    if(!p){ p = {name, prog, u:{}, mask:null, born:performance.now()}; passes.push(p); }
    if(u) Object.assign(p.u, u);
    if(maskPath !== undefined) p.mask = maskPath || null;
    program(prog); if(p.mask) mask(p.mask);
    return p;
  }
  const get = name => passes.find(x => x.name === name) || null;
  function remove(name){ const i = passes.findIndex(x => x.name === name); if(i >= 0) passes.splice(i, 1); }
  function clear(){ passes.length = 0; if(cv) cv.style.display = "none"; }

  // after the board is drawn (same frame, so its drawing buffer is still there)
  function render(src){
    const live = passes.filter(p => progs[p.prog]);
    if(!live.length){ if(cv && cv.style.display !== "none") cv.style.display = "none"; return false; }
    if(!init()) return false;
    const W = src.width, H = src.height; if(!W || !H) return false;
    if(cv.width !== W || cv.height !== H){ cv.width = W; cv.height = H; }
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if(live.length > 1) targets(W, H);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    let input = scene;
    live.forEach((p, i) => {
      const last = i === live.length - 1, P = progs[p.prog];
      gl.bindFramebuffer(gl.FRAMEBUFFER, last ? null : fb[i % 2].f); gl.viewport(0, 0, W, H);
      gl.useProgram(P.p);
      if(p.mask && !(p.mask in masks)) mask(p.mask);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, (p.mask && masks[p.mask]) || black); uniform(P, "u_texture2", 1, true);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, input); uniform(P, "u_texture", 0, true);
      for(const [k, v] of Object.entries(p.u)) uniform(P, k, v);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if(!last) input = fb[i % 2].t;
    });
    if(cv.style.display !== "block") cv.style.display = "block";
    return true;
  }
  return {set, get, remove, clear, render, preloadMask: mask};
})();
