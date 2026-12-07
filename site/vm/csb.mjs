// Cocos Studio binary layout (*.csb, CSParseBinary 2.x, FlatBuffers) -> plain JSON tree.
// Zero-dependency, worker-safe parser.

const td = new TextDecoder('utf-8');
const tdStrict = new TextDecoder('utf-8', { fatal: true });

class CsbBoundsError extends Error {}

function roundN(v, digits) {
  const f = digits === 2 ? 100 : 1000;
  // Match Python float rounding within IEEE-754 f32 precision
  const r = Math.round((v + Number.EPSILON * (v < 0 ? -1 : 1)) * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

class Table {
  constructor(u8, dv, pos) {
    if (pos < 0 || pos + 4 > u8.byteLength) throw new CsbBoundsError('table pos');
    this.u8 = u8;
    this.dv = dv;
    this.pos = pos;
    this.vt = pos - dv.getInt32(pos, true);
    if (this.vt < 0 || this.vt + 2 > u8.byteLength) throw new CsbBoundsError('vtable');
    this.vlen = dv.getUint16(this.vt, true);
  }
  off(field) {
    const o = 4 + 2 * field;
    if (o >= this.vlen) return 0;
    if (this.vt + o + 2 > this.u8.byteLength) throw new CsbBoundsError('vtable off');
    return this.dv.getUint16(this.vt + o, true);
  }
  i32(f, d = 0) {
    const o = this.off(f);
    if (!o) return d;
    if (this.pos + o + 4 > this.u8.byteLength) throw new CsbBoundsError('i32');
    return this.dv.getInt32(this.pos + o, true);
  }
  f32(f, d = 0.0) {
    const o = this.off(f);
    if (!o) return d;
    if (this.pos + o + 4 > this.u8.byteLength) throw new CsbBoundsError('f32');
    return this.dv.getFloat32(this.pos + o, true);
  }
  u8v(f, d = 0) {
    const o = this.off(f);
    if (!o) return d;
    if (this.pos + o + 1 > this.u8.byteLength) throw new CsbBoundsError('u8');
    return this.u8[this.pos + o];
  }
  boolean(f, d = false) {
    const o = this.off(f);
    if (!o) return d;
    if (this.pos + o + 1 > this.u8.byteLength) throw new CsbBoundsError('bool');
    return this.u8[this.pos + o] !== 0;
  }
  structAt(f) {
    const o = this.off(f);
    return o ? this.pos + o : -1;
  }
  table(f) {
    const o = this.off(f);
    if (!o) return null;
    const p = this.pos + o;
    if (p + 4 > this.u8.byteLength) throw new CsbBoundsError('table ref');
    return new Table(this.u8, this.dv, p + this.dv.getUint32(p, true));
  }
  string(f) {
    const o = this.off(f);
    if (!o) return null;
    let p = this.pos + o;
    if (p + 4 > this.u8.byteLength) throw new CsbBoundsError('str ref');
    p += this.dv.getUint32(p, true);
    if (p + 4 > this.u8.byteLength) throw new CsbBoundsError('str len');
    const n = this.dv.getUint32(p, true);
    if (p + 4 + n > this.u8.byteLength) throw new CsbBoundsError('str body');
    return td.decode(this.u8.subarray(p + 4, p + 4 + n));
  }
  vector(f) {
    const o = this.off(f);
    if (!o) return [0, 0];
    let p = this.pos + o;
    if (p + 4 > this.u8.byteLength) throw new CsbBoundsError('vec ref');
    p += this.dv.getUint32(p, true);
    if (p + 4 > this.u8.byteLength) throw new CsbBoundsError('vec len');
    return [this.dv.getUint32(p, true), p + 4];
  }
  tables(f) {
    const [n, p] = this.vector(f);
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const q = p + 4 * i;
      if (q + 4 > this.u8.byteLength) throw new CsbBoundsError('vec elem');
      out[i] = new Table(this.u8, this.dv, q + this.dv.getUint32(q, true));
    }
    return out;
  }
  strings(f) {
    const [n, p] = this.vector(f);
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = p + 4 * i;
      if (r + 4 > this.u8.byteLength) throw new CsbBoundsError('svec elem');
      const q = r + this.dv.getUint32(r, true);
      if (q + 4 > this.u8.byteLength) throw new CsbBoundsError('svec len');
      const m = this.dv.getUint32(q, true);
      if (q + 4 + m > this.u8.byteLength) throw new CsbBoundsError('svec body');
      out[i] = td.decode(this.u8.subarray(q + 4, q + 4 + m));
    }
    return out;
  }
}

function xy(dv, u8, p) {
  if (p < 0) return null;
  if (p + 8 > u8.byteLength) throw new CsbBoundsError('xy');
  return [roundN(dv.getFloat32(p, true), 3), roundN(dv.getFloat32(p + 4, true), 3)];
}

function color(u8, p) {
  if (p < 0) return null;
  if (p + 4 > u8.byteLength) throw new CsbBoundsError('color');
  return [u8[p + 1], u8[p + 2], u8[p + 3], u8[p]];
}

function res(t) {
  if (!t) return null;
  const path = t.string(0);
  if (!path) return null;
  const r = { path };
  const pl = t.string(1);
  if (pl) r.plist = pl;
  const rt = t.i32(2);
  if (rt) r.type = rt;
  return r;
}

function caps(dv, u8, p) {
  if (p < 0) return null;
  if (p + 16 > u8.byteLength) throw new CsbBoundsError('caps');
  return [
    roundN(dv.getFloat32(p, true), 2),
    roundN(dv.getFloat32(p + 4, true), 2),
    roundN(dv.getFloat32(p + 8, true), 2),
    roundN(dv.getFloat32(p + 12, true), 2),
  ];
}

function layout(t) {
  if (!t) return null;
  const r = {
    px_on: t.boolean(0), py_on: t.boolean(1), px: t.f32(2), py: t.f32(3),
    sx_on: t.boolean(4), sy_on: t.boolean(5), sx: t.f32(6), sy: t.f32(7),
    stretch_h: t.boolean(8), stretch_v: t.boolean(9),
    h_edge: t.string(10) || '', v_edge: t.string(11) || '',
    l: t.f32(12), r: t.f32(13), t: t.f32(14), b: t.f32(15),
  };
  if (!(r.px_on || r.py_on || r.sx_on || r.sy_on || r.stretch_h || r.stretch_v || r.h_edge || r.v_edge)) return null;
  return r;
}

function isStringField(t, f) {
  const o = t.off(f);
  if (!o) return false;
  const p = t.pos + o;
  if (p + 4 > t.u8.byteLength) return false;
  const q = p + t.dv.getUint32(p, true);
  if (q + 4 > t.u8.byteLength) return false;
  const n = t.dv.getUint32(q, true);
  if (n > 512 || q + 4 + n >= t.u8.byteLength || t.u8[q + 4 + n] !== 0) return false;
  try {
    tdStrict.decode(t.u8.subarray(q + 4, q + 4 + n));
  } catch (_) {
    return false;
  }
  const vt = q - t.dv.getInt32(q, true);
  if (vt >= 0 && vt < t.u8.byteLength - 4) {
    const vlen = t.dv.getUint16(vt, true);
    if (vlen >= 4 && vlen <= 128 && (vlen % 2 === 0) && n > 64) return false;
  }
  return true;
}

function widget(w, node) {
  const { u8, dv } = w;
  node.name = w.string(0) || '';
  node.tag = w.i32(1) || w.i32(6);
  node.rot = xy(dv, u8, w.structAt(2)) || [0, 0];
  node.z = w.i32(3);
  node.visible = w.boolean(4, true);
  node.alpha = w.u8v(5, 255);
  node.pos = xy(dv, u8, w.structAt(7)) || [0, 0];
  node.scale = xy(dv, u8, w.structAt(8)) || [1, 1];
  node.anchor = xy(dv, u8, w.structAt(9)) || [0, 0];
  const c = color(u8, w.structAt(10));
  node.color = c ? c.slice(0, 3) : [255, 255, 255];
  node.size = xy(dv, u8, w.structAt(11)) || [0, 0];
  node.flip = [w.boolean(12), w.boolean(13)];
  if (w.boolean(15)) node.touch = true;
  for (const [k, f] of [['frame_event', 16], ['custom', 17], ['cb_type', 18], ['cb_name', 19]]) {
    const s = w.string(f);
    if (s) node[k] = s;
  }
  const lay = layout(w.table(20));
  if (lay) node.layout = lay;
}

function textLike(o, node, isButton) {
  const { u8, dv } = o;
  if (isButton) {
    node.normal = res(o.table(1));
    node.pressed = res(o.table(2));
    node.disabled = res(o.table(3));
    node.font = res(o.table(4));
    node.text = o.string(5) || '';
    node.fontSize = o.i32(7);
    node.textColor = (color(u8, o.structAt(8)) || [255, 255, 255, 255]).slice(0, 3);
    node.capInsets = caps(dv, u8, o.structAt(9));
    node.scale9Size = xy(dv, u8, o.structAt(10));
    node.scale9 = o.boolean(11);
    node.outline = o.boolean(13) ? [o.i32(15, 1), color(u8, o.structAt(14)) || [0, 0, 0, 255]] : null;
    node.shadow = o.boolean(16) ? [color(u8, o.structAt(17)) || [0, 0, 0, 255], o.f32(18, 2), o.f32(19, -2), o.i32(20)] : null;
  } else {
    node.font = res(o.table(1));
    node.fontSize = o.i32(3);
    node.text = o.string(4) || '';
    node.area = [o.i32(6), o.i32(7)];
    node.hAlign = o.i32(8);
    node.vAlign = o.i32(9);
    node.customSize = o.boolean(11);
    node.outline = o.boolean(12) ? [o.i32(14, 1), color(u8, o.structAt(13)) || [0, 0, 0, 255]] : null;
    node.shadow = o.boolean(15) ? [color(u8, o.structAt(16)) || [0, 0, 0, 255], o.f32(17, 2), o.f32(18, -2), o.i32(19)] : null;
  }
}

function panel(o, node) {
  const { u8, dv } = o;
  node.img = res(o.table(1));
  node.clip = o.boolean(2);
  node.bgColor = (color(u8, o.structAt(3)) || [255, 255, 255, 255]).slice(0, 3);
  node.colorType = o.i32(6);
  node.bgOpacity = o.u8v(7, 255);
  node.capInsets = caps(dv, u8, o.structAt(9));
  node.scale9 = o.boolean(11);
}

function scanRes(o) {
  for (let f = 1; f < 13; f++) {
    if (!o.off(f)) continue;
    try {
      const t = o.table(f);
      if (!t || t.vlen < 4 || t.vlen > 64) continue;
      const r = res(t);
      if (r && r.path.includes('/')) return r;
    } catch (_) {}
  }
  return null;
}

function classOptions(cls, o, node) {
  const { u8, dv } = o;
  if (cls === 'TileSprite') {
    node.img = res(o.table(5));
    node.tile = [o.f32(1), o.f32(2), o.f32(3), o.f32(4)];
  } else if (cls === 'Sprite' || cls === 'ParticleSystem' || cls === 'GameMap') {
    node.img = res(o.table(1));
    const bf = o.structAt(2);
    if (bf >= 0 && cls !== 'GameMap') {
      if (bf + 8 > u8.byteLength) throw new CsbBoundsError('blend');
      node.blend = [dv.getInt32(bf, true), dv.getInt32(bf + 4, true)];
    }
  } else if (cls === 'ImageView') {
    node.img = res(o.table(1));
    node.capInsets = caps(dv, u8, o.structAt(2));
    node.scale9Size = xy(dv, u8, o.structAt(3));
    node.scale9 = o.boolean(4);
  } else if (cls === 'Button') {
    textLike(o, node, true);
  } else if (cls === 'Text') {
    textLike(o, node, false);
  } else if (cls === 'TextBMFont') {
    node.font = res(o.table(1));
    node.text = o.string(2) || '';
  } else if (cls === 'TextAtlas') {
    node.img = res(o.table(1));
    node.text = o.string(2) || '';
    node.atlas = [o.string(3) || '', o.i32(4), o.i32(5)];
  } else if (cls === 'LoadingBar') {
    node.img = res(o.table(1));
    node.percent = o.i32(2, 80);
    node.direction = o.i32(3);
  } else if (cls === 'Slider') {
    node.img = res(o.table(1));
    node.progress = res(o.table(5));
    node.percent = o.i32(6, 50);
  } else if (cls === 'Panel' || cls === 'ScrollView' || cls === 'PageView' || cls === 'ListView' || cls === 'Layout') {
    panel(o, node);
  } else if (cls === 'ProjectNode') {
    node.file = o.string(1) || '';
    node.speed = o.f32(2, 1.0);
  } else if (cls === 'CheckBox') {
    node.normal = res(o.table(1));
    node.selected = res(o.table(2));
    node.cross = res(o.table(3));
    node.checked = o.boolean(6, true);
  } else {
    try {
      const r = res(o.table(1));
      if (r) node.img = r;
    } catch (_) {}
  }
}

function options(cls, opts, node) {
  if (!opts) return;
  const o = opts.table(0);
  if (!o) return;
  if (isStringField(o, 0)) {
    widget(o, node);
    return;
  }
  const w = o.table(0);
  if (w) widget(w, node);
  try {
    classOptions(cls, o, node);
  } catch (ex) {
    node.opts_error = ex?.name || 'Error';
    delete node.img;
    const r = scanRes(o);
    if (r) node.img = r;
  }
}

function readNode(t, depth = 0) {
  if (depth > 64) throw new Error('csb node tree too deep');
  const cls = t.string(0) || '';
  const node = { cls };
  options(cls, t.table(2), node);
  const cc = t.string(3);
  if (cc) node.customClass = cc;
  const kidTables = t.tables(1);
  if (kidTables.length) node.children = kidTables.map((k) => readNode(k, depth + 1));
  for (const k of Object.keys(node)) {
    if (node[k] === null || node[k] === undefined) delete node[k];
  }
  return node;
}

const FRAME_KINDS = ['point', 'scale', 'color', 'texture', 'event', 'int', 'bool', 'inner', 'blend'];

function readFrames(tl) {
  const out = [];
  for (const fr of tl.tables(2)) {
    for (let k = 0; k < FRAME_KINDS.length; k++) {
      const f = fr.table(k);
      if (!f) continue;
      const kind = FRAME_KINDS[k];
      const d = { k: kind, i: f.i32(0), tween: f.boolean(1, true) };
      if (kind === 'point' || kind === 'scale') {
        d.v = xy(f.dv, f.u8, f.structAt(2));
      } else if (kind === 'color') {
        d.v = color(f.u8, f.structAt(2));
      } else if (kind === 'texture') {
        d.v = res(f.table(2));
      } else if (kind === 'event') {
        d.v = f.string(2);
      } else if (kind === 'int') {
        d.v = f.i32(2);
      } else if (kind === 'bool') {
        d.v = f.boolean(2, true);
      } else if (kind === 'inner') {
        d.v = [f.i32(2), f.string(3), f.i32(4)];
      } else if (kind === 'blend') {
        const p = f.structAt(2);
        if (p < 0) d.v = null;
        else {
          if (p + 8 > f.u8.byteLength) throw new CsbBoundsError('frame blend');
          d.v = [f.dv.getInt32(p, true), f.dv.getInt32(p + 4, true)];
        }
      }
      const ez = f.table(kind === 'inner' ? 5 : 3);
      if (ez && ez.i32(0, -1) !== -1) d.ease = ez.i32(0, -1);
      out.push(d);
      break;
    }
  }
  return out;
}

export function parseCsb(input) {
  const u8 = input instanceof Uint8Array
    ? input
    : (input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  if (u8.byteLength < 8) throw new Error('csb too short');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const root = new Table(u8, dv, dv.getUint32(0, true));
  const ver = root.string(0) || '';
  if (!ver.startsWith('2.')) throw new Error(`unsupported csb version ${JSON.stringify(ver)}`);
  const tree = root.table(3);
  const out = { version: ver, textures: root.strings(1), root: tree ? readNode(tree) : null };
  const act = root.table(4);
  if (act) {
    const tls = act.tables(2).map((tl) => ({
      prop: tl.string(0) || '',
      tag: tl.i32(1),
      frames: readFrames(tl),
    }));
    out.action = { duration: act.i32(0), speed: act.f32(1, 1.0), timelines: tls, current: act.string(3) || '' };
  }
  const animTables = root.tables(5);
  if (animTables.length) {
    out.animations = animTables.map((a) => ({
      name: a.string(0) || '',
      start: a.i32(1),
      end: a.i32(2),
    }));
  }
  return out;
}
