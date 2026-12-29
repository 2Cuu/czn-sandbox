// Minimal WebGL scaffolding for the Rigby2D Spine adapter.
const TWO_COLOR_VS = `attribute vec2 a_position; attribute vec4 a_color; attribute vec2 a_texCoords; attribute vec4 a_color2;
uniform mat4 u_projTrans; varying vec4 v_light; varying vec4 v_dark; varying vec2 v_texCoords;
void main(){v_light=a_color;v_dark=a_color2;v_texCoords=a_texCoords;gl_Position=u_projTrans*vec4(a_position,0.0,1.0);}`;

const FRAG = `precision mediump float; varying vec4 v_light; varying vec4 v_dark; varying vec2 v_texCoords; uniform sampler2D u_texture;
void main(){vec4 t=texture2D(u_texture,v_texCoords);float a=t.a*v_light.a;vec3 rgb=((t.a-1.0)*v_dark.a+1.0-t.rgb)*v_dark.rgb+t.rgb*v_light.rgb;gl_FragColor=vec4(rgb,a);}`;

function compileProgram(gl, vert, frag, label = 'shader', attribBindings = null) {
  let v = null;
  let f = null;
  function compile(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const m = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw Error(`${label} shader: ${m}`);
    }
    return s;
  }
  try {
    v = compile(gl.VERTEX_SHADER, vert);
    f = compile(gl.FRAGMENT_SHADER, frag);
    const p = gl.createProgram();
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    if (attribBindings) {
      for (let i = 0; i < attribBindings.length; i++) {
        gl.bindAttribLocation(p, attribBindings[i][0], attribBindings[i][1]);
      }
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const m = gl.getProgramInfoLog(p);
      gl.deleteProgram(p);
      throw Error(`${label} program: ${m}`);
    }
    return p;
  } finally {
    if (v) gl.deleteShader(v);
    if (f) gl.deleteShader(f);
  }
}

const BATCHER_ATTRS = Object.freeze([
  ['a_position', 2, 0],
  ['a_color', 4, 2],
  ['a_texCoords', 2, 6],
  ['a_color2', 4, 8],
]);
const MAX_BATCH_VERTS = 65535;
const MAX_BATCH_INDICES = 196605;
const INIT_CPU_VERTS = 4096;
const INIT_CPU_INDICES = 12288;
const INIT_VBO_BYTES = 256 * 1024;
const INIT_IBO_BYTES = 64 * 1024;

class Context {
  constructor(gl) {
    this.gl = gl;
    this.restorables = [];
    this._unpackDefaultsSet = false;
  }
  addRestorable(x) { this.restorables.push(x); }
  removeRestorable(x) {
    const i = this.restorables.indexOf(x);
    if (i >= 0) this.restorables.splice(i, 1);
  }
}

const _matTmp = new Float32Array(16);

class Matrix4 {
  constructor() {
    this.values = new Float32Array(16);
    this.identity();
  }
  identity() {
    this.values.fill(0);
    for (let i = 0; i < 4; i++) this.values[i * 5] = 1;
    return this;
  }
  set(v) {
    this.values.set(v);
    return this;
  }
  ortho2d(x, y, w, h) {
    this.identity();
    const v = this.values;
    v[0] = 2 / w;
    v[5] = 2 / h;
    v[10] = -1;
    v[12] = -1 - (2 * x) / w;
    v[13] = -1 - (2 * y) / h;
    return this;
  }
  multiply(o) {
    const a = this.values;
    const b = o.values;
    const out = _matTmp;
    for (let c = 0; c < 4; c++) {
      const c4 = c * 4;
      const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
      for (let r = 0; r < 4; r++) {
        out[c4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
      }
    }
    a.set(out);
    return this;
  }
  rotateAround(cx, cy, deg) {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const sn = Math.sin(rad);
    const r = _rotMatTmp.identity();
    const v = r.values;
    v[0] = c;
    v[1] = sn;
    v[4] = -sn;
    v[5] = c;
    v[12] = cx - c * cx + sn * cy;
    v[13] = cy - sn * cx - c * cy;
    return this.multiply(r);
  }
}
const _rotMatTmp = new Matrix4();

class Shader {
  static SAMPLER = 'u_texture';
  static MVP_MATRIX = 'u_projTrans';
  static newTwoColoredTextured(ctx) { return new Shader(ctx, TWO_COLOR_VS, FRAG); }

  constructor(ctx, vert, frag) {
    this.ctx = ctx;
    this.vert = vert;
    this.frag = frag;
    ctx.addRestorable(this);
    this.restore();
  }

  restore() {
    this.program = compileProgram(this.ctx.gl, this.vert, this.frag, 'spine');
    this.uniforms = new Map();
    this.attributes = new Map();
  }

  bind() { this.ctx.gl.useProgram(this.program); }
  unbind() { this.ctx.gl.useProgram(null); }

  location(n) {
    if (!this.uniforms.has(n)) this.uniforms.set(n, this.ctx.gl.getUniformLocation(this.program, n));
    return this.uniforms.get(n);
  }

  setUniformi(n, v) { this.ctx.gl.uniform1i(this.location(n), v); }
  setUniform4f(n, a, b, c, d) { this.ctx.gl.uniform4f(this.location(n), a, b, c, d); }
  setUniform4x4f(n, v) { this.ctx.gl.uniformMatrix4fv(this.location(n), false, v); }
}

class GLTexture {
  constructor(ctx, image) {
    this.ctx = ctx;
    this._image = image;
    this._compressed = Boolean(image && image.__cznCompressed);
    this._usx = 1;
    this._usy = 1;
    ctx.addRestorable(this);
    this.restore();
  }

  restore() {
    const g = this.ctx.gl;
    this.texture = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, this.texture);
    if (this._image && this._image.__cznCompressed) {
      const im = this._image;
      const sw = im.storageWidth || im.width;
      const sh = im.storageHeight || im.height;
      this._compressed = true;
      this._usx = im.width > 0 && im.width < sw ? im.width / sw : 1;
      this._usy = im.height > 0 && im.height < sh ? im.height / sh : 1;
      g.compressedTexImage2D(g.TEXTURE_2D, 0, im.internalFormat, sw, sh, 0, im.bytes);
    } else {
      this._compressed = false;
      this._usx = 1;
      this._usy = 1;
      if (!this.ctx._unpackDefaultsSet) {
        g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
        this.ctx._unpackDefaultsSet = true;
      }
      const im = this._image;
      if (im && im.data && im.width > 0 && im.height > 0) {
        const u8 =
          im.data instanceof Uint8Array
            ? im.data
            : new Uint8Array(im.data.buffer, im.data.byteOffset, im.data.byteLength);
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, im.width, im.height, 0, g.RGBA, g.UNSIGNED_BYTE, u8);
      } else if (im) {
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, im);
      }
    }
    this.setFilters(g.LINEAR, g.LINEAR);
    this.setWraps(g.CLAMP_TO_EDGE, g.CLAMP_TO_EDGE);
  }

  bind() {
    const g = this.ctx.gl;
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, this.texture);
  }

  setFilters(min, mag) {
    const g = this.ctx.gl;
    this.bind();
    if (
      this._compressed &&
      (min === g.NEAREST_MIPMAP_NEAREST ||
        min === g.LINEAR_MIPMAP_NEAREST ||
        min === g.NEAREST_MIPMAP_LINEAR ||
        min === g.LINEAR_MIPMAP_LINEAR)
    ) {
      min = min === g.NEAREST_MIPMAP_NEAREST || min === g.NEAREST_MIPMAP_LINEAR ? g.NEAREST : g.LINEAR;
    }
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, min);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, mag);
  }

  setWraps(s, t) {
    const g = this.ctx.gl;
    this.bind();
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, s);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, t);
  }

  dispose() {
    if (this.texture && this.ctx && this.ctx.gl) {
      this.ctx.gl.deleteTexture(this.texture);
      this.texture = null;
    }
    if (this.ctx && this.ctx.removeRestorable) this.ctx.removeRestorable(this);
    this._image = null;
  }
}

class PolygonBatcher {
  constructor(ctx) {
    this.ctx = ctx;
    this._maxV = INIT_CPU_VERTS;
    this._maxI = INIT_CPU_INDICES;
    this.vertices = new Float32Array(this._maxV * 12);
    this.indices = new Uint16Array(this._maxI);
    ctx.addRestorable(this);
    this.restore();
  }

  _ensureCap(needV, needI) {
    if (needV > this._maxV) {
      let cap = this._maxV;
      while (cap < needV) cap = Math.min(MAX_BATCH_VERTS, cap * 2);
      const next = new Float32Array(cap * 12);
      if (this.nv > 0) next.set(this.vertices.subarray(0, this.nv * 12));
      this.vertices = next;
      this._maxV = cap;
    }
    if (needI > this._maxI) {
      let cap = this._maxI;
      while (cap < needI) cap = Math.min(MAX_BATCH_INDICES, cap * 2);
      const next = new Uint16Array(cap);
      if (this.ni > 0) next.set(this.indices.subarray(0, this.ni));
      this.indices = next;
      this._maxI = cap;
    }
  }

  restore() {
    const g = this.ctx.gl;
    this.vbo = g.createBuffer();
    this.ibo = g.createBuffer();
    this._vboCap = INIT_VBO_BYTES;
    this._iboCap = INIT_IBO_BYTES;
    this._vboCursor = 0;
    this._iboCursor = 0;
    g.bindBuffer(g.ARRAY_BUFFER, this.vbo);
    g.bufferData(g.ARRAY_BUFFER, this._vboCap, g.DYNAMIC_DRAW);
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, this.ibo);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, this._iboCap, g.DYNAMIC_DRAW);
    this._vaos = typeof g.createVertexArray === 'function' ? new Map() : null;
    this.nv = 0;
    this.ni = 0;
    this.texture = null;
    this.src = g.ONE;
    this.dst = g.ONE_MINUS_SRC_ALPHA;
  }

  _bindAttribs(g, shader) {
    for (let k = 0; k < BATCHER_ATTRS.length; k++) {
      const [name, size, offset] = BATCHER_ATTRS[k];
      let i = shader.attributes.get(name);
      if (i === undefined) {
        i = g.getAttribLocation(shader.program, name);
        shader.attributes.set(name, i);
      }
      if (i >= 0) {
        g.enableVertexAttribArray(i);
        g.vertexAttribPointer(i, size, g.FLOAT, false, 48, offset * 4);
      }
    }
  }

  dispose() {
    const g = this.ctx && this.ctx.gl;
    if (g) {
      if (this._vaos) {
        for (const vao of this._vaos.values()) g.deleteVertexArray(vao);
        this._vaos.clear();
      }
      if (this.vbo) { g.deleteBuffer(this.vbo); this.vbo = null; }
      if (this.ibo) { g.deleteBuffer(this.ibo); this.ibo = null; }
    }
    if (this.ctx && this.ctx.removeRestorable) this.ctx.removeRestorable(this);
  }

  begin(shader) {
    this.shader = shader;
    this.nv = this.ni = 0;
    this.texture = null;
    const g = this.ctx.gl;
    g.enable(g.BLEND);
    g.disable(g.CULL_FACE);
    g.disable(g.DEPTH_TEST);
    g.blendFunc(this.src, this.dst);
  }

  end() { this.flush(); }

  setBlendMode(src, dst) {
    if (src !== this.src || dst !== this.dst) {
      this.flush();
      this.src = src;
      this.dst = dst;
      this.ctx.gl.blendFunc(src, dst);
    }
  }

  draw(texture, vertices, indices) {
    const n = vertices.length / 12;
    if (n > MAX_BATCH_VERTS || indices.length > MAX_BATCH_INDICES) throw Error('mesh exceeds buffer capacity');
    if (this.texture !== texture || this.nv + n > MAX_BATCH_VERTS || this.ni + indices.length > MAX_BATCH_INDICES) {
      this.flush();
      this.texture = texture;
    }
    this._ensureCap(this.nv + n, this.ni + indices.length);
    const base = this.nv * 12;
    this.vertices.set(vertices, base);
    const usx = texture._usx ?? 1;
    const usy = texture._usy ?? 1;
    if (usx !== 1 || usy !== 1) {
      for (let i = 0; i < n; i++) {
        const k = base + i * 12;
        this.vertices[k + 6] *= usx;
        this.vertices[k + 7] *= usy;
      }
    }
    for (let i = 0; i < indices.length; i++) this.indices[this.ni + i] = indices[i] + this.nv;
    this.nv += n;
    this.ni += indices.length;
  }

  // Rigby app adapter fast path: write geometry directly into the batch buffer.
  drawRigGeometry(texture, xy, uv, indices, lr, lg, lb, alpha, dark) {
    const n = xy.length / 2;
    if (n > MAX_BATCH_VERTS || indices.length > MAX_BATCH_INDICES) throw Error('mesh exceeds buffer capacity');
    if (this.texture !== texture || this.nv + n > MAX_BATCH_VERTS || this.ni + indices.length > MAX_BATCH_INDICES) {
      this.flush();
      this.texture = texture;
    }
    this._ensureCap(this.nv + n, this.ni + indices.length);
    const out = this.vertices;
    const base = this.nv * 12;
    const dr = dark ? dark[0] * alpha : 0;
    const dg = dark ? dark[1] * alpha : 0;
    const db = dark ? dark[2] * alpha : 0;
    const da = dark ? 1 : 0;
    const usx = texture._usx ?? 1;
    const usy = texture._usy ?? 1;
    for (let i = 0, j = 0, k = base; i < n; i++, j += 2, k += 12) {
      out[k] = xy[j];
      out[k + 1] = xy[j + 1];
      out[k + 2] = lr;
      out[k + 3] = lg;
      out[k + 4] = lb;
      out[k + 5] = alpha;
      out[k + 6] = uv[j] * usx;
      out[k + 7] = uv[j + 1] * usy;
      out[k + 8] = dr;
      out[k + 9] = dg;
      out[k + 10] = db;
      out[k + 11] = da;
    }
    const idxOut = this.indices;
    const ni = this.ni;
    const nv = this.nv;
    const ilen = indices.length;
    for (let i = 0; i < ilen; i++) idxOut[ni + i] = indices[i] + nv;
    this.nv = nv + n;
    this.ni = ni + ilen;
  }

  flush() {
    if (!this.ni) return;
    const g = this.ctx.gl;
    this.texture.bind();
    const vView = this.vertices.subarray(0, this.nv * 12);
    const iView = this.indices.subarray(0, this.ni);
    const vBytes = vView.byteLength;
    const iBytes = iView.byteLength;

    if (this._vaos) {
      const prog = this.shader.program;
      let vao = this._vaos.get(prog);
      if (!vao) {
        vao = g.createVertexArray();
        g.bindVertexArray(vao);
        g.bindBuffer(g.ARRAY_BUFFER, this.vbo);
        g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, this.ibo);
        this._bindAttribs(g, this.shader);
        this._vaos.set(prog, vao);
      } else {
        g.bindVertexArray(vao);
        g.bindBuffer(g.ARRAY_BUFFER, this.vbo);
      }
    } else {
      g.bindBuffer(g.ARRAY_BUFFER, this.vbo);
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, this.ibo);
    }

    // Ring-buffer streaming with base-vertex index baking (avoids GPU stalls without touching VAO pointers).
    const maxVboBytes = MAX_BATCH_VERTS * 48;
    let vboCapVerts = Math.min(MAX_BATCH_VERTS, (this._vboCap / 48) | 0);
    if (this.nv > vboCapVerts) {
      while (this._vboCap < vBytes) this._vboCap = Math.min(maxVboBytes, this._vboCap * 2);
      g.bufferData(g.ARRAY_BUFFER, this._vboCap, g.DYNAMIC_DRAW);
      this._vboCursor = 0;
    } else if (this._vboCursor + this.nv > vboCapVerts) {
      g.bufferData(g.ARRAY_BUFFER, this._vboCap, g.DYNAMIC_DRAW);
      this._vboCursor = 0;
    }
    const baseVert = this._vboCursor;
    g.bufferSubData(g.ARRAY_BUFFER, baseVert * 48, vView);

    const iboCapIdx = (this._iboCap / 2) | 0;
    if (this.ni > iboCapIdx) {
      while (this._iboCap < iBytes) this._iboCap *= 2;
      g.bufferData(g.ELEMENT_ARRAY_BUFFER, this._iboCap, g.DYNAMIC_DRAW);
      this._iboCursor = 0;
    } else if (this._iboCursor + this.ni > iboCapIdx) {
      g.bufferData(g.ELEMENT_ARRAY_BUFFER, this._iboCap, g.DYNAMIC_DRAW);
      this._iboCursor = 0;
    }
    const baseIdx = this._iboCursor;
    if (baseVert > 0) {
      for (let i = 0; i < this.ni; i++) iView[i] += baseVert;
    }
    g.bufferSubData(g.ELEMENT_ARRAY_BUFFER, baseIdx * 2, iView);

    if (!this._vaos) this._bindAttribs(g, this.shader);
    g.drawElements(g.TRIANGLES, this.ni, g.UNSIGNED_SHORT, baseIdx * 2);
    if (this._vaos) g.bindVertexArray(null);
    this._vboCursor = baseVert + this.nv;
    this._iboCursor = baseIdx + this.ni;
    this.nv = this.ni = 0;
  }
}

class Vector2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
}

export function installGraphics() {
  window.spine = {
    BlendMode: { Normal: 0, Additive: 1, Multiply: 2, Screen: 3 },
    Vector2,
    webgl: {
      ManagedWebGLRenderingContext: Context,
      Matrix4,
      Shader,
      GLTexture,
      PolygonBatcher,
      compileProgram,
      TWO_COLOR_VS,
    },
  };
}
