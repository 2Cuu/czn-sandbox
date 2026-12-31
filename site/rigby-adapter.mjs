// Spine-compatible runtime adapter over Rigby2D + direct SCSP binary loader.
import {
  Pose,
  parseAtlas,
  atlasLookup,
  drawSkeletonGeometry,
  Affine,
  AnimationState as RigState,
} from './rigby/src/core/index.js?v=0.5.1';
import { readScspBinary } from './vm/scsp.mjs?v=0.5.1';

export function install() {
  const S = window.spine;
  const glMode = {
    normal: S.BlendMode.Normal,
    additive: S.BlendMode.Additive,
    multiply: S.BlendMode.Multiply,
    screen: S.BlendMode.Screen,
  };
  const blendName = Object.fromEntries(Object.entries(glMode).map(([k, v]) => [v, k]));

  class Atlas {
    constructor(text, loader) {
      this.parsed = parseAtlas(text);
      this.lookup = atlasLookup(this.parsed, (p) => loader(p.name));
    }
  }

  class Loader {
    constructor(atlas) {
      this.atlas = atlas;
    }
  }

  class Data {
    constructor(rig, atlas) {
      this.rig = rig;
      this.atlas = atlas;
      this.animations = rig.animations;
      this.width = rig.header.width;
      this.height = rig.header.height;
      this.slots = rig.slots.map((s) => ({
        get blendMode() { return glMode[s.blend || 'normal']; },
        set blendMode(v) { s.blend = blendName[v] || 'normal'; },
      }));
      this._skinsCache = null;
      this._animMap = new Map();
      for (let i = 0; i < rig.animations.length; i++) {
        const a = rig.animations[i];
        if (!this._animMap.has(a.name)) this._animMap.set(a.name, a);
      }
      this._skinNames = new Map([['default', { name: 'default' }]]);
      for (let i = 0; i < rig.skins.length; i++) {
        const nm = rig.skins[i].name;
        if (!this._skinNames.has(nm)) this._skinNames.set(nm, { name: nm });
      }
    }

    get skins() {
      if (!this._skinsCache) {
        const mapSlots = (slots) =>
          slots.map((slot) =>
            Object.fromEntries(slot.attachments.map((a) => [a.name, { ...a, scaleY: a.scaleY ?? a.scale_y ?? 1 }])),
          );
        this._skinsCache = [
          { name: 'default', attachments: mapSlots(this.rig.slots) },
          ...this.rig.skins.map((x) => ({ name: x.name, attachments: mapSlots(x.slots) })),
        ];
      }
      return this._skinsCache;
    }

    findAnimation(n) {
      return this._animMap.get(n) || null;
    }

    findSkin(n) {
      return this._skinNames.get(n) || null;
    }
  }

  class Json {
    constructor(loader) {
      this.loader = loader;
    }

    readSkeletonData(input) {
      const out = readScspBinary(input);
      if (out.warnings?.length) console.warn('[rigby]', out.warnings);
      return new Data(out.skeleton, this.loader.atlas);
    }
  }

  class RGBA {
    constructor() {
      this.r = 1;
      this.g = 1;
      this.b = 1;
      this.a = 1;
    }

    set(r, g, b, a) {
      this.r = r;
      this.g = g;
      this.b = b;
      this.a = a;
    }
  }

  class Skeleton {
    constructor(data) {
      this.data = data;
      this.pose = new Pose(data.rig);
      this.x = 0;
      this.y = 0;
      this.scaleX = 1;
      this.scaleY = 1;
      this.color = new RGBA();
      this.skin = null;
      this.rootOverride = null;

      // World vertices are immutable between world updates; reuse them for shadow and normal passes.
      this.pose.cacheMeshUvs = new WeakMap();
      this.pose.meshUvCache = [];
      this.pose.regionFrameCache = [];
      this.pose.regionFrameEpoch = 0;
      const slotCount = data.rig.slots.length;
      this._vcActive = false;
      this._vcEpoch = 0;
      this._vcSlotEpoch = new Int32Array(slotCount);
      this._vcAtt = new Array(slotCount);
      this._vcVal = new Array(slotCount);
      this._vcDeformBuf = new Array(slotCount);
      this._placement = new Affine(1, 0, 0, 1, 0, 0);
      const worldVertices = this.pose.worldVertices.bind(this.pose);

      // App-only contract: attachment topology and weights are immutable. One retained entry per slot.
      this.meshPoseCache = [];
      this.pose.worldVertices = (rig, slot, att, _out = null, srcArg = null) => {
        if (!this._vcActive) return worldVertices(rig, slot, att, _out, srcArg);
        const ep = this._vcEpoch;
        if (this._vcSlotEpoch[slot] === ep && this._vcAtt[slot] === att) {
          return this._vcVal[slot];
        }

        const source = srcArg || rig.meshSource(slot, att);
        const deform = this.pose.deform.size > 0
          ? this.pose.deform.get(att.type === 'linkedmesh' && att.deform ? `${slot}/${att.parent}` : `${slot}/${att.name}`)
          : undefined;
        let c = this.meshPoseCache[slot];
        let v;
        if (source && !deform) {
          if (!c || c.att !== att || c.source !== source) {
            let bones;
            if (source.weights) {
              const seen = new Set();
              const ws = source.weights;
              for (let vi = 0; vi < ws.length; vi++) {
                const row = ws[vi];
                for (let j = 0; j < row.length; j++) seen.add(row[j].bone);
              }
              bones = Array.from(seen);
            } else {
              bones = [rig.slots[slot].bone];
            }
            c = this.meshPoseCache[slot] = {
              att,
              source,
              bones,
              values: new Float64Array(bones.length * 6),
              vertices: null,
            };
          }
          let same = !!c.vertices;
          const bList = c.bones, bn = bList.length, z = c.values, world = this.pose.world;
          let bi = 0, k = 0;
          if (same) {
            for (; bi < bn; bi++, k += 6) {
              const w = world[bList[bi]];
              if (!w || z[k] !== w.a || z[k + 1] !== w.b || z[k + 2] !== w.c || z[k + 3] !== w.d || z[k + 4] !== w.tx || z[k + 5] !== w.ty) {
                same = false;
                break;
              }
            }
          }
          if (same) {
            v = c.vertices;
          } else {
            for (; bi < bn; bi++, k += 6) {
              const w = world[bList[bi]];
              if (!w) break;
              z[k] = w.a; z[k + 1] = w.b; z[k + 2] = w.c; z[k + 3] = w.d; z[k + 4] = w.tx; z[k + 5] = w.ty;
            }
            v = worldVertices(rig, slot, att, c.vertices, source);
            c.vertices = v;
          }
        } else {
          v = worldVertices(rig, slot, att, this._vcDeformBuf[slot], source);
          this._vcDeformBuf[slot] = v;
        }
        this._vcSlotEpoch[slot] = ep;
        this._vcAtt[slot] = att;
        this._vcVal[slot] = v;
        return v;
      };

      this.bones = data.rig.bones.map((b, i) => ({
        data: { name: b.name },
        get a() { return this._sk.pose.world[i].a; },
        get b() { return this._sk.pose.world[i].c; },
        get c() { return this._sk.pose.world[i].b; },
        get d() { return this._sk.pose.world[i].d; },
        get worldX() { return this._sk.pose.world[i].tx; },
        get worldY() { return this._sk.pose.world[i].ty; },
        get x() { return this._sk.pose.local[i].x; },
        get y() { return this._sk.pose.local[i].y; },
        get scaleX() { return this._sk.pose.local[i].scale_x; },
        get scaleY() { return this._sk.pose.local[i].scale_y; },
        getWorldScaleX() {
          const w = this._sk.pose.world[i];
          return Math.hypot(w.a, w.b);
        },
        getWorldRotationX() {
          const w = this._sk.pose.world[i];
          return (Math.atan2(w.b, w.a) * 180) / Math.PI;
        },
        get rotation() { return this._sk.pose.local[i].rotation; },
        set rotation(v) {
          this._sk.pose.local[i].rotation = v;
          if (i === 0) this._sk.rootOverride = v;
        },
        _sk: this,
      }));

      this.slots = data.rig.slots.map((slot, i) => ({
        data: data.slots[i],
        color: {
          get a() { return this._sk.pose.color[i][3]; },
          set a(v) { this._sk.pose.color[i][3] = v; },
          _sk: this,
        },
      }));
    }

    withSkin(f) {
      const rig = this.data.rig;
      const old = rig.skin;
      rig.skin = this.skin;
      try {
        return f();
      } finally {
        rig.skin = old;
      }
    }

    setToSetupPose() {
      this._vcActive = false;
      this.pose.regionFrameEpoch++;
      this.rootOverride = null;
      this.withSkin(() => this.pose.setToSetup(this.data.rig));
    }

    setSlotsToSetupPose() {
      this._vcActive = false;
      this.pose.regionFrameEpoch++;
      const p = this.pose;
      const slots = this.data.rig.slots;
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        p.attachment[i] = s.attachment;
        const pc = p.color[i], sc = s.color;
        if (pc) { pc[0] = sc[0]; pc[1] = sc[1]; pc[2] = sc[2]; pc[3] = sc[3]; }
        else p.color[i] = sc.slice();
        const sd = s.dark;
        if (sd) {
          const pd = p.dark[i];
          if (pd) { pd[0] = sd[0]; pd[1] = sd[1]; pd[2] = sd[2]; }
          else p.dark[i] = sd.slice();
        } else {
          p.dark[i] = null;
        }
        p.drawOrder[i] = i;
      }
      p.deform.clear();
    }

    setSkin(s) {
      this._vcActive = false;
      this.pose.regionFrameEpoch++;
      this.skin = s?.name || null;
    }

    findBone(n) {
      let idx = this._boneByName;
      if (!idx) {
        idx = this._boneByName = new Map();
        for (let i = 0; i < this.bones.length; i++) {
          const b = this.bones[i];
          if (b?.data?.name && !idx.has(b.data.name)) idx.set(b.data.name, b);
        }
      }
      return idx.get(n) || null;
    }

    getRootBone() {
      return this.bones[0];
    }

    _slotIndex(n) {
      let idx = this._slotIdxByName;
      if (!idx) {
        idx = this._slotIdxByName = new Map();
        const slots = this.data.rig.slots;
        for (let i = 0; i < slots.length; i++) {
          const nm = slots[i]?.name;
          if (nm != null && !idx.has(nm)) idx.set(nm, i);
        }
      }
      const hit = idx.get(n);
      return hit === undefined ? -1 : hit;
    }

    findSlot(n) {
      const i = this._slotIndex(n);
      return i < 0 ? null : this.slots[i];
    }

    getAttachmentByName(slot, name) {
      const i = this._slotIndex(slot);
      return i < 0 ? null : (this.data.rig.attachment(i, name, this.skin) || null);
    }

    updateWorldTransform() {
      this._vcActive = false;
      this.pose.regionFrameEpoch++;
      if (this.rootOverride !== null) this.pose.local[0].rotation = this.rootOverride;
      const pl = this._placement;
      pl.a = this.scaleX; pl.b = 0; pl.c = 0; pl.d = this.scaleY; pl.tx = this.x; pl.ty = this.y;
      this.pose.placement = pl;
      const rig = this.data.rig;
      const oldSkin = rig.skin;
      rig.skin = this.skin;
      try {
        this.pose.updateWorld(rig);
      } finally {
        rig.skin = oldSkin;
      }
      this._vcEpoch = (this._vcEpoch + 1) | 0;
      if (this._vcEpoch === 0) { this._vcSlotEpoch.fill(0); this._vcEpoch = 1; }
      this._vcActive = true;
    }

    getBounds(off, size) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      this.withSkin(() =>
        drawSkeletonGeometry(this.data.rig, this.pose, this.data.atlas.lookup, (_t, _b, xy) => {
          for (let i = 0; i < xy.length; i += 2) {
            x0 = Math.min(x0, xy[i]);
            x1 = Math.max(x1, xy[i]);
            y0 = Math.min(y0, xy[i + 1]);
            y1 = Math.max(y1, xy[i + 1]);
          }
        }),
      );
      off.x = Number.isFinite(x0) ? x0 : 0;
      off.y = Number.isFinite(y0) ? y0 : 0;
      size.x = Number.isFinite(x1) ? x1 - x0 : 0;
      size.y = Number.isFinite(y1) ? y1 - y0 : 0;
    }
  }

  class StateData {
    constructor(data) {
      this.data = data;
      this.defaultMix = 0;
    }
  }

  const HAS_NEXT = Object.freeze({});

  class State {
    constructor(sd) {
      this.data = sd.data;
      this.rig = new RigState();
      this.cache = new WeakMap();
      this.completionClock = new WeakMap();
      this.tracks = [];
      this.timeScale = 1;
      this.listeners = [];
      this.rig.addListener({
        start: (e) => {
          this.sync();
          this.listeners.forEach((l) => l.start?.(this.wrap(e)));
        },
      });
    }

    wrap(e) {
      if (!e) return null;
      let x = this.cache.get(e);
      if (x) return x;
      const data = this.data;
      x = {
        trackIndex: e.track,
        get animation() { return data.rig.animations[e.animation]; },
        get loop() { return e.looping; },
        get trackTime() { return e.time; },
        set trackTime(v) { e.time = v; },
        get next() { return e.queue[0] ? HAS_NEXT : null; },
        isComplete() { return e.time >= data.rig.animations[e.animation].duration; },
      };
      this.cache.set(e, x);
      return x;
    }

    sync() {
      const src = this.rig.tracks;
      this.tracks.length = src.length;
      for (let i = 0; i < src.length; i++) this.tracks[i] = this.wrap(src[i]);
    }

    _finishTrack(e, name) {
      this.sync();
      if (!e) throw Error('Animation not found ' + name);
      return this.wrap(e);
    }

    setAnimation(i, name, loop) {
      const nm = typeof name === 'string' ? name : name.name;
      return this._finishTrack(this.rig.setAnimation(this.data.rig, i, nm, loop, 0), name);
    }

    addAnimation(i, name, loop, delay = 0) {
      const current = this.rig.tracks[i];
      const previous = current?.queue[current.queue.length - 1] || current;
      let start = delay;
      if (previous && delay <= 0) {
        const duration = this.data.rig.animations[previous.animation].duration;
        const boundary =
          previous.looping && duration > 0
            ? (Math.floor(previous.time / duration) + 1) * duration
            : Math.max(duration, previous.time);
        start = Math.max(0, boundary + delay);
      }
      const nm = typeof name === 'string' ? name : name.name;
      return this._finishTrack(this.rig.addAnimation(this.data.rig, i, nm, loop, 0, start), name);
    }

    getCurrent(i) {
      return this.wrap(this.rig.tracks[i]);
    }

    clearTracks() {
      this.rig.stop();
      this.sync();
    }

    addListener(l) {
      this.listeners.push(l);
    }

    update(dt) {
      const tracks = this.rig.tracks;
      let hasQueue = false;
      for (let i = 0; i < tracks.length; i++) {
        const e = tracks[i];
        if (!e) continue;
        const c = this.completionClock.get(e);
        if (c && c.pending !== null) {
          c.last = c.pending;
          c.pending = null;
        }
        if (e.queue.length) hasQueue = true;
      }
      if (!hasQueue) {
        this.rig.speed = this.timeScale;
        this.rig.update(this.data.rig, dt);
        return;
      }
      // Switch queues on the previous frame time, matching the usual update/apply cadence.
      // Non-zero mix and unusual delays remain unverified.
      for (const e of [...tracks]) {
        if (!e?.queue.length) continue;
        const next = e.queue[0];
        const anim = this.data.rig.animations[e.animation];
        const start = next.delay ?? Math.max(0, anim.duration - next.mixDuration);
        if (e.time >= start) {
          e.queue.shift();
          next.queue = e.queue;
          e.queue = [];
          next.time = Math.max(0, e.time - start);
          next.mixTime = next.time;
          next.lastTime = -1;
          next.fresh = false;
          this.rig.replace(e, next);
        }
      }
      const saved = tracks.map((e) => {
        if (!e) return null;
        const q = e.queue;
        e.queue = [];
        return [e, q];
      });
      try {
        this.rig.speed = this.timeScale;
        this.rig.update(this.data.rig, dt);
      } finally {
        for (const item of saved) if (item) item[0].queue = item[1];
        this.sync();
      }
    }

    apply(sk) {
      sk._vcActive = false;
      sk.pose.regionFrameEpoch++;
      const rig = this.data.rig;
      const oldSkin = rig.skin;
      rig.skin = sk.skin;
      try {
        this.rig.apply(rig, sk.pose, false);
      } finally {
        rig.skin = oldSkin;
      }
      // The application observes completion during apply, not while updating; large steps emit at most one.
      for (const e of this.rig.tracks) {
        if (!e) continue;
        const anim = rig.animations[e.animation];
        const d = anim.duration;
        let c = this.completionClock.get(e);
        if (!c) this.completionClock.set(e, (c = { last: -1, pending: null }));
        const done = e.looping ? d <= 0 || (e.time % d) < (c.last % d) : c.last < d && e.time >= d;
        c.pending = e.time;
        if (done) this.listeners.forEach((l) => l.complete?.(this.wrap(e)));
      }
    }
  }

  const DEFAULT_TINT_OPT = Object.freeze({ tint: [1, 1, 1, 1] });

  class Renderer {
    constructor(ctx) {
      this.ctx = ctx;
      this.premultipliedAlpha = true;
      const g = ctx.gl;
      this._blend = {
        normal: [g.ONE, g.ONE_MINUS_SRC_ALPHA],
        additive: [g.ONE, g.ONE],
        multiply: [g.DST_COLOR, g.ONE_MINUS_SRC_ALPHA],
        screen: [g.ONE, g.ONE_MINUS_SRC_COLOR],
      };
      this._curBatch = null;
      this._curSk = null;
      this._forceAdditive = false;
      const blend = this._blend;
      this._emit = (texture, mode, xy, uv, idx, light, dark) => {
        const sk = this._curSk;
        const sc = sk.color;
        const alpha = light[3] * sc.a;
        if (alpha <= 0) return;
        const batch = this._curBatch;
        const lr = light[0] * sc.r * alpha;
        const lg = light[1] * sc.g * alpha;
        const lb = light[2] * sc.b * alpha;
        const b = this._forceAdditive ? blend.additive : (blend[mode] || blend.normal);
        batch.setBlendMode(b[0], b[1]);
        batch.drawRigGeometry(texture, xy, uv, idx, lr, lg, lb, alpha, dark);
      };
    }

    draw(batch, sk, additive = false) {
      const prevBatch = this._curBatch;
      const prevSk = this._curSk;
      const prevAdd = this._forceAdditive;
      this._curBatch = batch;
      this._curSk = sk;
      this._forceAdditive = !!additive;
      const rig = sk.data.rig;
      const oldSkin = rig.skin;
      rig.skin = sk.skin;
      try {
        drawSkeletonGeometry(rig, sk.pose, sk.data.atlas.lookup, this._emit, DEFAULT_TINT_OPT);
      } finally {
        rig.skin = oldSkin;
        this._curBatch = prevBatch;
        this._curSk = prevSk;
        this._forceAdditive = prevAdd;
      }
    }
  }

  S.TextureAtlas = Atlas;
  S.AtlasAttachmentLoader = Loader;
  S.SkeletonJson = Json;
  S.Skeleton = Skeleton;
  S.AnimationStateData = StateData;
  S.AnimationState = State;
  S.webgl.SkeletonRenderer = Renderer;
}
