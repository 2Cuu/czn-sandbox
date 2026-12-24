// Spine-compatible runtime adapter over Rigby2D + direct SCSP binary loader.
import {
  Pose,
  parseAtlas,
  atlasLookup,
  drawSkeletonGeometry,
  Affine,
  AnimationState as RigState,
} from './rigby/src/core/index.js?v=0.3.1';
import { readScspBinary } from './vm/scsp.mjs?v=0.3.1';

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
      const mapSlots = (slots) =>
        slots.map((slot) =>
          Object.fromEntries(slot.attachments.map((a) => [a.name, { ...a, scaleY: a.scaleY ?? a.scale_y ?? 1 }])),
        );
      this.skins = [
        { name: 'default', attachments: mapSlots(rig.slots) },
        ...rig.skins.map((x) => ({ name: x.name, attachments: mapSlots(x.slots) })),
      ];
    }

    findAnimation(n) {
      return this.rig.animations.find((a) => a.name === n) || null;
    }

    findSkin(n) {
      return this.skins.find((s) => s.name === n) || null;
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
      this.pose.regionFrameCache = [];
      this.pose.regionFrameEpoch = 0;
      this.vertexCache = null;
      const worldVertices = this.pose.worldVertices.bind(this.pose);

      // App-only contract: attachment topology and weights are immutable. One retained entry per slot.
      this.meshPoseCache = [];
      this.pose.worldVertices = (rig, slot, att) => {
        if (!this.vertexCache) return worldVertices(rig, slot, att);
        let m = this.vertexCache.get(slot);
        if (!m) this.vertexCache.set(slot, (m = new WeakMap()));
        let v = m.get(att);
        if (v) return v;

        const source = rig.meshSource(slot, att);
        const key = att.type === 'linkedmesh' && att.deform ? `${slot}/${att.parent}` : `${slot}/${att.name}`;
        const deform = this.pose.deform.get(key);
        let c = this.meshPoseCache[slot];
        if (source && !deform) {
          if (!c || c.att !== att || c.source !== source) {
            const bones = source.weights
              ? [...new Set(source.weights.flatMap((q) => q.map((w) => w.bone)))]
              : [rig.slots[slot].bone];
            c = this.meshPoseCache[slot] = {
              att,
              source,
              bones,
              values: new Float64Array(bones.length * 6),
              vertices: null,
            };
          }
          let same = !!c.vertices;
          let k = 0;
          for (const i of c.bones) {
            const w = this.pose.world[i];
            const z = c.values;
            if (!w) { same = false; break; }
            if (
              !Object.is(z[k], w.a) ||
              !Object.is(z[k + 1], w.b) ||
              !Object.is(z[k + 2], w.c) ||
              !Object.is(z[k + 3], w.d) ||
              !Object.is(z[k + 4], w.tx) ||
              !Object.is(z[k + 5], w.ty)
            ) {
              same = false;
            }
            z[k] = w.a;
            z[k + 1] = w.b;
            z[k + 2] = w.c;
            z[k + 3] = w.d;
            z[k + 4] = w.tx;
            z[k + 5] = w.ty;
            k += 6;
          }
          if (same) {
            v = c.vertices;
          } else {
            v = worldVertices(rig, slot, att);
            c.vertices = v;
          }
        } else {
          v = worldVertices(rig, slot, att);
        }
        m.set(att, v);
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
      this.vertexCache = null;
      this.pose.regionFrameEpoch++;
      this.rootOverride = null;
      this.withSkin(() => this.pose.setToSetup(this.data.rig));
    }

    setSlotsToSetupPose() {
      this.vertexCache = null;
      this.pose.regionFrameEpoch++;
      const p = this.pose;
      const r = this.data.rig;
      r.slots.forEach((s, i) => {
        p.attachment[i] = s.attachment;
        p.sequence[i] = -1;
        p.color[i] = s.color.slice();
        p.dark[i] = s.dark ? s.dark.slice() : null;
        p.drawOrder[i] = i;
      });
      p.deform.clear();
    }

    setSkin(s) {
      this.vertexCache = null;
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
      this.vertexCache = null;
      this.pose.regionFrameEpoch++;
      if (this.rootOverride !== null) this.pose.local[0].rotation = this.rootOverride;
      this.pose.placement = new Affine(this.scaleX, 0, 0, this.scaleY, this.x, this.y);
      this.withSkin(() => this.pose.updateWorld(this.data.rig));
      this.vertexCache = new Map();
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
        get next() { return e.queue[0] ? {} : null; },
        isComplete() { return e.time >= data.rig.animations[e.animation].duration; },
      };
      this.cache.set(e, x);
      return x;
    }

    sync() {
      this.tracks = this.rig.tracks.map((e) => this.wrap(e));
    }

    setAnimation(i, name, loop) {
      const e = this.rig.setAnimation(this.data.rig, i, typeof name === 'string' ? name : name.name, loop, 0);
      this.sync();
      if (!e) throw Error('Animation not found ' + name);
      return this.wrap(e);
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
      const e = this.rig.addAnimation(this.data.rig, i, typeof name === 'string' ? name : name.name, loop, 0, start);
      this.sync();
      if (!e) throw Error('Animation not found ' + name);
      return this.wrap(e);
    }

    getCurrent(i) {
      return this.wrap(this.rig.tracks[i]);
    }

    addListener(l) {
      this.listeners.push(l);
    }

    update(dt) {
      for (const e of this.rig.tracks) {
        const c = e && this.completionClock.get(e);
        if (c && c.pending !== null) {
          c.last = c.pending;
          c.pending = null;
        }
      }
      // Switch queues on the previous frame time, matching the usual update/apply cadence.
      // Non-zero mix and unusual delays remain unverified.
      for (const e of [...this.rig.tracks]) {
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
      const saved = this.rig.tracks.map((e) => {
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
      sk.vertexCache = null;
      sk.pose.regionFrameEpoch++;
      sk.withSkin(() => this.rig.apply(this.data.rig, sk.pose, false));
      // The application observes completion during apply, not while updating; large steps emit at most one.
      for (const e of this.rig.tracks) {
        if (!e) continue;
        const anim = this.data.rig.animations[e.animation];
        const d = anim.duration;
        let c = this.completionClock.get(e);
        if (!c) this.completionClock.set(e, (c = { last: -1, pending: null }));
        const done = e.looping ? d <= 0 || (e.time % d) < (c.last % d) : c.last < d && e.time >= d;
        c.pending = e.time;
        if (done) this.listeners.forEach((l) => l.complete?.(this.wrap(e)));
      }
    }
  }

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
    }

    draw(batch, sk) {
      const blend = this._blend;
      sk.withSkin(() =>
        drawSkeletonGeometry(
          sk.data.rig,
          sk.pose,
          sk.data.atlas.lookup,
          (texture, mode, xy, uv, idx, light, dark) => {
            const alpha = light[3] * sk.color.a;
            const lr = light[0] * sk.color.r * alpha;
            const lg = light[1] * sk.color.g * alpha;
            const lb = light[2] * sk.color.b * alpha;
            const b = blend[mode] || blend.normal;
            batch.setBlendMode(...b);
            batch.drawRigGeometry(texture, xy, uv, idx, lr, lg, lb, alpha, dark);
          },
          { tint: [1, 1, 1, 1] },
        ),
      );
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
