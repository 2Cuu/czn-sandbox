// SPDX-License-Identifier: MIT OR Apache-2.0
// Evaluated skeleton state: local and world transforms of every bone, slot state, mesh
// deformation, draw order and constraints (IK, transform and path).

import { keyIndexAt, sampleInto, samplePair } from './animation.js?v=0.5.0';
import { ease } from './curve.js?v=0.5.0';
import {
  applyConstraintTimelines,
  applyPathConstraint,
  applyTransformConstraint,
  compileConstraints,
  constraintActive,
  constraintSetupState,
  resetConstraintState,
} from './constraints.js?v=0.5.0';
import { Affine, cloneTransform, copyTransform, lerp, toAffine, wrapDegrees } from './math.js?v=0.5.0';
import { vertexCount } from './model.js?v=0.5.0';

// U180 experimental compatibility patch: interpolate shortest rotation path.
function sampleAngle(keys, time) {
  if (time <= keys[0].time) return keys[0].value;
  const i = keyIndexAt(keys, time);
  const a = keys[i], b = keys[i + 1];
  if (!b) return a.value;
  const span = b.time - a.time;
  const t = span > 0 ? (time - a.time) / span : 1;
  return a.value + (((((b.value - a.value) + 180) % 360) + 360) % 360 - 180) * ease(a.curve, t);
}

const DEG = Math.PI / 180;
const angleOf = (v) => Math.atan2(v[1], v[0]) / DEG;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (v) => Math.hypot(v[0], v[1]);

/**
 * A mutable pose for a skeleton. Create it with `new Pose(skeleton)`, apply animations, then
 * call `updateWorld` before reading world transforms or vertices.
 *
 * `local` holds the animated local transforms; `applied` holds them after constraints and is
 * what `world` is computed from.
 */
export class Pose {
  constructor(sk) {
    this.applied = [];
    this.world = [];
    this.constraintList = null;
    this.placement = null;
    this._tmpColor = [0, 0, 0, 0];
    this._tmpDark = [0, 0, 0];
    this._tmpRgba2 = [0, 0, 0, 0, 0, 0, 0];
    this._tmpPair = [0, 0];
    this._deformBufs = new Map();
    this._deformScratch = null;
    this._cSk = null;
    this._cExtraT = undefined;
    this._cExtraP = undefined;
    this._cBLen = -1;
    this._cSLen = -1;
    this.setToSetup(sk);
  }

  /** Resets everything to the setup pose and recomputes world transforms. */
  setToSetup(sk) {
    this.reset(sk);
    this.updateWorld(sk);
  }

  /**
   * Resets local state to the setup pose without computing world transforms (call
   * `updateWorld` after applying animations). Reuses this pose's storage.
   */
  reset(sk) {
    const bones = sk.bones;
    const slots = sk.slots;
    if (!this.local || this.local.length !== bones.length) {
      this.local = bones.map((b) => cloneTransform(b.setup));
      this.inherit = bones.map((b) => b.inherit ?? 'normal');
    } else {
      for (let i = 0; i < bones.length; i++) {
        copyTransform(bones[i].setup, this.local[i]);
        this.inherit[i] = bones[i].inherit ?? 'normal';
      }
    }
    if (!this.attachment || this.attachment.length !== slots.length) {
      this.attachment = slots.map((s) => s.attachment);
      this.color = slots.map((s) => s.color.slice());
      this.dark = slots.map((s) => (s.dark ? s.dark.slice() : null));
      this.drawOrder = slots.map((_, i) => i);
    } else {
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        this.attachment[i] = s.attachment;
        const color = this.color[i], sc = s.color;
        color[0] = sc[0]; color[1] = sc[1]; color[2] = sc[2]; color[3] = sc[3];
        if (s.dark) {
          const dark = this.dark[i] ?? (this.dark[i] = [0, 0, 0]), sd = s.dark;
          dark[0] = sd[0]; dark[1] = sd[1]; dark[2] = sd[2];
        } else {
          this.dark[i] = null;
        }
        this.drawOrder[i] = i;
      }
    }
    /** Deform deltas keyed by `${slot}/${attachment name}`. */
    if (this.deform) { if (this.deform.size > 0) this.deform.clear(); }
    else this.deform = new Map();
    if (!this.ik || this.ik.length !== sk.ik.length) this.ik = sk.ik.map(() => ({}));
    for (let i = 0; i < sk.ik.length; i++) {
      const c = sk.ik[i];
      const s = this.ik[i];
      s.mix = c.mix;
      s.softness = c.softness;
      s.bendPositive = c.bendPositive;
      s.compress = c.compress;
      s.stretch = c.stretch;
    }
    const list = this.ensureConstraints(sk);
    if (list.length > 0) resetConstraintState(list, this.constraintState);
  }

  /** Transform and path constraints of `sk`, with their animated state reset when they change. */
  ensureConstraints(sk) {
    const extra = sk.extra;
    const et = extra ? extra.transform : undefined;
    const ep = extra ? extra.path : undefined;
    const bl = sk.bones.length;
    const sl = sk.slots.length;
    if (this._cSk === sk && this._cExtraT === et && this._cExtraP === ep && this._cBLen === bl && this._cSLen === sl) {
      return this.constraintList;
    }
    const list = compileConstraints(sk);
    if (list !== this.constraintList) {
      this.constraintList = list;
      this.constraintState = constraintSetupState(list);
    }
    this._cSk = sk;
    this._cExtraT = et;
    this._cExtraP = ep;
    this._cBLen = bl;
    this._cSLen = sl;
    return list;
  }

  /** Applies `anim` at `time` on top of the current pose, blended by `alpha` (1 = fully). */
  apply(sk, anim, time, alpha) {
    const hold = alpha >= 0.5;
    const bones = anim.bones;
    const pair = this._tmpPair;
    if (alpha >= 1) {
      for (let bi = 0; bi < bones.length; bi++) {
        const t = bones[bi];
        const bone = sk.bones[t.bone];
        if (!bone) continue;
        const setup = bone.setup;
        const L = this.local[t.bone];
        let keys;
        if ((keys = t.rotate) !== undefined && keys.length > 0 && time >= keys[0].time) L.rotation = setup.rotation + sampleAngle(keys, time);
        if ((keys = t.translate) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          L.x = setup.x + pair[0];
          L.y = setup.y + pair[1];
        }
        if ((keys = t.scale) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          L.scale_x = setup.scale_x * pair[0];
          L.scale_y = setup.scale_y * pair[1];
        }
        if ((keys = t.shear) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          L.shear_x = (setup.shear_x ?? 0) + pair[0];
          L.shear_y = (setup.shear_y ?? 0) + pair[1];
        }
      }
    } else {
      for (let bi = 0; bi < bones.length; bi++) {
        const t = bones[bi];
        const bone = sk.bones[t.bone];
        if (!bone) continue;
        const setup = bone.setup;
        const L = this.local[t.bone];
        let x = L.x, y = L.y, rotation = L.rotation, sx = L.scale_x, sy = L.scale_y, hx = L.shear_x, hy = L.shear_y;
        let keys;
        if ((keys = t.rotate) !== undefined && keys.length > 0 && time >= keys[0].time) rotation = setup.rotation + sampleAngle(keys, time);
        if ((keys = t.translate) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          x = setup.x + pair[0];
          y = setup.y + pair[1];
        }
        if ((keys = t.scale) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          sx = setup.scale_x * pair[0];
          sy = setup.scale_y * pair[1];
        }
        if ((keys = t.shear) !== undefined && keys.length > 0 && time >= keys[0].time) {
          samplePair(keys, time, pair);
          hx = (setup.shear_x ?? 0) + pair[0];
          hy = (setup.shear_y ?? 0) + pair[1];
        }
        L.x = lerp(L.x, x, alpha);
        L.y = lerp(L.y, y, alpha);
        L.rotation = lerp(L.rotation, rotation, alpha);
        L.scale_x = lerp(L.scale_x, sx, alpha);
        L.scale_y = lerp(L.scale_y, sy, alpha);
        L.shear_x = lerp(L.shear_x ?? 0, hx ?? 0, alpha);
        L.shear_y = lerp(L.shear_y ?? 0, hy ?? 0, alpha);
      }
    }
    const slots = anim.slots;
    const tmpC = this._tmpColor;
    const tmpD = this._tmpDark;
    const tmpR2 = this._tmpRgba2;
    for (let si = 0; si < slots.length; si++) {
      const t = slots[si];
      const i = t.slot;
      if (i >= this.attachment.length) continue;
      let keys;
      if (hold && (keys = t.attachment)?.length && time >= Math.fround(keys[0].time)) {
        const ai = keyIndexAt(keys, time);
        const s = keys[ai >= 0 ? ai : 0].value;
        if (s !== undefined) this.attachment[i] = s;
      }
      // Attachment-only timelines leave color targets unchanged.
      if (!t.color?.length && !t.rgba2?.length) {
        continue;
      }
      const curC = this.color[i];
      tmpC[0] = curC[0]; tmpC[1] = curC[1]; tmpC[2] = curC[2]; tmpC[3] = curC[3];
      const curD = this.dark[i];
      let hasDark = curD !== null;
      if (hasDark) { tmpD[0] = curD[0]; tmpD[1] = curD[1]; tmpD[2] = curD[2]; }
      if ((keys = t.color)?.length && time >= Math.fround(keys[0].time)) {
        sampleInto(keys, time, tmpC, 4);
      }
      if ((keys = t.rgba2)?.length && time >= Math.fround(keys[0].time)) {
        sampleInto(keys, time, tmpR2, 7);
        tmpC[0] = tmpR2[0]; tmpC[1] = tmpR2[1]; tmpC[2] = tmpR2[2]; tmpC[3] = tmpR2[3];
        tmpD[0] = tmpR2[4]; tmpD[1] = tmpR2[5]; tmpD[2] = tmpR2[6]; hasDark = true;
      }
      if (alpha >= 1) {
        curC[0] = tmpC[0]; curC[1] = tmpC[1]; curC[2] = tmpC[2]; curC[3] = tmpC[3];
        if (hasDark) {
          const dst = curD ?? (this.dark[i] = [0, 0, 0]);
          dst[0] = tmpD[0]; dst[1] = tmpD[1]; dst[2] = tmpD[2];
        }
      } else {
        curC[0] = lerp(curC[0], tmpC[0], alpha);
        curC[1] = lerp(curC[1], tmpC[1], alpha);
        curC[2] = lerp(curC[2], tmpC[2], alpha);
        curC[3] = lerp(curC[3], tmpC[3], alpha);
        if (hasDark) {
          const dst = curD ?? (this.dark[i] = [tmpD[0], tmpD[1], tmpD[2]]);
          dst[0] = lerp(dst[0], tmpD[0], alpha);
          dst[1] = lerp(dst[1], tmpD[1], alpha);
          dst[2] = lerp(dst[2], tmpD[2], alpha);
        }
      }
    }
    for (let di = 0; di < anim.deform.length; di++) {
      const t = anim.deform[di];
      if (!t.keys.length || time < Math.fround(t.keys[0].time)) continue;
      const skin = t.skin ?? sk.skin;
      let n;
      if (t._lenSk === sk && t._lenSkin === skin) {
        n = t._len;
      } else {
        const slot = sk.slots[t.slot];
        const att = slot && sk.attachment(t.slot, t.attachment, skin);
        n = att ? deformLength(sk.meshSource(t.slot, att) ?? att) : -1;
        t._lenSk = sk;
        t._lenSkin = skin;
        t._len = n;
      }
      if (n < 0) continue;
      const key = t._key ?? (t._key = `${t.slot}/${t.attachment}`);
      const prev = this.deform.get(key);
      if (prev && alpha < 1) {
        let scratch = this._deformScratch;
        if (!scratch || scratch.length < n) this._deformScratch = scratch = new Float64Array(n);
        const deltas = sampleDeform(t.keys, time, n, scratch);
        for (let j = 0; j < prev.length; j++) prev[j] = lerp(prev[j], deltas[j], alpha);
      } else {
        let buf = this._deformBufs.get(key);
        if (!buf || buf.length !== n) this._deformBufs.set(key, (buf = new Float64Array(n)));
        this.deform.set(key, sampleDeform(t.keys, time, n, buf));
      }
    }
    if (hold && anim.drawOrder.length) {
      const i = keyIndexAt(anim.drawOrder, time);
      if (i >= 0) {
        const k = anim.drawOrder[i];
        const sc = sk.slots.length;
        let ord = k._ord;
        if (!ord || ord.length !== sc) ord = k._ord = applyDrawOrder(sc, k.value);
        const dst = this.drawOrder;
        for (let j = 0; j < sc; j++) dst[j] = ord[j];
      }
    }
    applyConstraintTimelines(this.ensureConstraints(sk), this.constraintState, anim, time, alpha);
    for (const t of anim.ik) {
      const state = this.ik[t.constraint];
      if (!state) continue;
      const i = keyIndexAt(t.keys, time);
      if (i < 0) continue;
      const a = t.keys[i];
      const b = t.keys[i + 1];
      const frac = b && b.time > a.time && a.curve !== 'stepped' ? (time - a.time) / (b.time - a.time) : 0;
      const num = (field, def, component) => {
        const va = a.value[field] ?? def;
        const vb = b ? (b.value[field] ?? def) : va;
        return lerp(va, vb, ease(a.curve, frac, component));
      };
      state.mix = lerp(state.mix, num('mix', 1, 0), alpha);
      state.softness = lerp(state.softness, num('softness', 0, 1), alpha);
      if (hold) {
        state.bendPositive = a.value.bendPositive ?? true;
        state.compress = a.value.compress ?? false;
        state.stretch = a.value.stretch ?? false;
      }
    }
  }

  /** Recomputes world transforms from local transforms, then applies constraints in order. */
  updateWorld(sk) {
    const bones = sk.bones;
    const n = bones.length;
    const applied = this.applied;
    const local = this.local;
    const world = this.world;
    const inherit = this.inherit;
    const placement = this.placement;
    if (!this.affineCache || this.affineCache.length !== n) {
      this.affineCache = new Array(n);
      this.affineKeys = new Float64Array(n * 7).fill(NaN);
    }
    const cache = this.affineCache;
    const keys = this.affineKeys;
    applied.length = n;
    world.length = n;
    for (let i = 0; i < n; i++) {
      const src = local[i];
      let t = applied[i];
      const lx = src.x, ly = src.y, lr = src.rotation, lsx = src.scale_x, lsy = src.scale_y;
      const hx = src.shear_x ?? 0, hy = src.shear_y ?? 0;
      if (t) {
        t.x = lx; t.y = ly; t.rotation = lr; t.scale_x = lsx; t.scale_y = lsy; t.shear_x = hx; t.shear_y = hy;
      } else {
        t = applied[i] = { x: lx, y: ly, rotation: lr, scale_x: lsx, scale_y: lsy, shear_x: hx, shear_y: hy };
      }
      let w = world[i];
      if (!w) w = world[i] = new Affine();
      let m = cache[i];
      if (!m) m = cache[i] = new Affine();
      const k = i * 7;
      if (keys[k] !== lx || keys[k + 1] !== ly || keys[k + 2] !== lr || keys[k + 3] !== lsx || keys[k + 4] !== lsy || keys[k + 5] !== hx || keys[k + 6] !== hy) {
        keys[k] = lx; keys[k + 1] = ly; keys[k + 2] = lr; keys[k + 3] = lsx; keys[k + 4] = lsy; keys[k + 5] = hx; keys[k + 6] = hy;
        toAffine(t, m);
      }
      const p = bones[i].parent;
      if (p === null) {
        if (placement) {
          w.a = placement.a * m.a + placement.c * m.b;
          w.b = placement.b * m.a + placement.d * m.b;
          w.c = placement.a * m.c + placement.c * m.d;
          w.d = placement.b * m.c + placement.d * m.d;
          w.tx = placement.a * m.tx + placement.c * m.ty + placement.tx;
          w.ty = placement.b * m.tx + placement.d * m.ty + placement.ty;
        } else {
          w.a = m.a; w.b = m.b; w.c = m.c; w.d = m.d; w.tx = m.tx; w.ty = m.ty;
        }
      } else {
        const inh = inherit[i];
        if (inh === 'normal' || !inh) {
          const pw = world[p];
          w.a = pw.a * m.a + pw.c * m.b;
          w.b = pw.b * m.a + pw.d * m.b;
          w.c = pw.a * m.c + pw.c * m.d;
          w.d = pw.b * m.c + pw.d * m.d;
          w.tx = pw.a * m.tx + pw.c * m.ty + pw.tx;
          w.ty = pw.b * m.tx + pw.d * m.ty + pw.ty;
        } else {
          inheritWorld(world[p], m, inh, w);
        }
      }
    }
    const list = this.ensureConstraints(sk);
    const totalC = sk.ik.length + list.length;
    if (totalC === 0) return;
    let steps = this._sortedSteps;
    if (!steps || this._sortedStepsSk !== sk || this._sortedStepsLen !== totalC) {
      steps = [...sk.ik.map((c, i) => ({ order: c.order, ik: i })), ...list.map((c, i) => ({ order: c.order, other: i }))];
      steps.sort((x, y) => x.order - y.order);
      this._sortedSteps = steps;
      this._sortedStepsSk = sk;
      this._sortedStepsLen = totalC;
    }
    for (const step of steps) {
      if (step.ik !== undefined) {
        const c = sk.ik[step.ik];
        if (c.skinRequired && !this.skinActive(sk, (skin) => skin.ik.includes(step.ik))) continue;
        this.solveIk(sk, c, this.ik[step.ik]);
        continue;
      }
      const c = list[step.other];
      if (!constraintActive(sk, c)) continue;
      const state = this.constraintState[step.other];
      if (c.type === 'transform') applyTransformConstraint(sk, this, c, state);
      else applyPathConstraint(sk, this, c, state);
    }
  }

  /**
   * Commits bones marked `dirty[i] === 2` (world already updated in place), syncing their applied
   * local transforms and updating descendants in bone order.
   */
  commitWorlds(sk, first) {
    const dirty = this.dirty;
    const bones = sk.bones;
    for (let i = first; i < bones.length; i++) {
      const p = bones[i].parent;
      if (dirty[i] === 2) {
        const parentW = p === null ? this.placement : this.world[p];
        const mode = p === null && this.placement ? 'normal' : this.inherit[i];
        localFromWorldInto(parentW, this.world[i], mode, this.applied[i]);
        dirty[i] = 1;
      } else if (p !== null && dirty[p]) {
        this.updateBone(sk, i);
        dirty[i] = 1;
      }
    }
  }

  /** Cleared per-bone flags, reused between calls. */
  dirtyFlags(sk) {
    const n = sk.bones.length;
    if (!this.dirty || this.dirty.length !== n) this.dirty = new Uint8Array(n);
    else this.dirty.fill(0);
    return this.dirty;
  }

  /** Recomputes the world transform of `root` and its descendants (parents precede children). */
  updateBranch(sk, root) {
    const dirty = this.dirtyFlags(sk);
    const bones = sk.bones;
    dirty[root] = 1;
    this.updateBone(sk, root);
    for (let i = root + 1; i < bones.length; i++) {
      const p = bones[i].parent;
      if (p !== null && dirty[p]) {
        dirty[i] = 1;
        copyTransform(this.local[i], this.applied[i]);
        this.updateBone(sk, i);
      }
    }
  }

  /** Recomputes one bone's world transform from its applied local transform, in place. */
  updateBone(sk, i) {
    const bones = sk.bones;
    const p = bones[i].parent;
    const w = this.world[i] ?? (this.world[i] = new Affine());
    if (!this.affineCache || this.affineCache.length !== bones.length) {
      this.affineCache = new Array(bones.length);
      this.affineKeys = new Float64Array(bones.length * 7).fill(NaN);
    }
    const t = this.applied[i], k = i * 7, keys = this.affineKeys;
    let m = this.affineCache[i];
    const hx = t.shear_x ?? 0, hy = t.shear_y ?? 0;
    if (!m) m = this.affineCache[i] = new Affine();
    if (keys[k] !== t.x || keys[k+1] !== t.y || keys[k+2] !== t.rotation || keys[k+3] !== t.scale_x || keys[k+4] !== t.scale_y || keys[k+5] !== hx || keys[k+6] !== hy) {
      keys[k] = t.x; keys[k+1] = t.y; keys[k+2] = t.rotation; keys[k+3] = t.scale_x; keys[k+4] = t.scale_y; keys[k+5] = hx; keys[k+6] = hy;
      toAffine(t, m);
    }
    if (p === null) {
      if (this.placement) Affine.multiply(this.placement, m, w);
      else w.set(m.a, m.b, m.c, m.d, m.tx, m.ty);
    } else {
      const inh = this.inherit[i];
      if (inh === 'normal' || !inh) Affine.multiply(this.world[p], m, w);
      else inheritWorld(this.world[p], m, inh, w);
    }
  }

  skinActive(sk, has) {
    const skin = sk.skin ? sk.findSkin(sk.skin) : null;
    return !!skin && has(skin);
  }

  /** Rotates (and optionally stretches) the constrained bones so the chain reaches the target. */
  solveIk(sk, c, state) {
    const mix = state.mix;
    if (mix <= 0 || !c.bones.length) return;
    let target = this.world[c.target].apply([0, 0]);
    const parentSign = (b) => {
      const p = sk.bones[b].parent;
      return p !== null && this.world[p].determinant() < 0 ? -1 : 1;
    };
    const aim = (b, from, tip) => {
      const delta = wrapDegrees(angleOf(sub(target, from)) - angleOf(sub(tip, from)));
      this.applied[b].rotation += delta * mix * parentSign(b);
    };
    if (c.bones.length === 1) {
      const b = c.bones[0];
      const w = this.world[b];
      const origin = w.apply([0, 0]);
      aim(b, origin, w.apply([1, 0]));
      const boneLen = sk.bones[b].length * len([w.a, w.b]);
      const dist = len(sub(target, origin));
      if (boneLen > 1e-4 && ((state.compress && dist < boneLen) || (state.stretch && dist > boneLen))) {
        const s = (dist / boneLen - 1) * mix + 1;
        this.applied[b].scale_x *= s;
        if (c.uniform) this.applied[b].scale_y *= s;
      }
      this.updateBranch(sk, b);
      return;
    }
    const [p, ch] = c.bones;
    const pp = sk.bones[p].parent;
    const pa = pp === null ? null : this.world[pp];
    const pl = this.applied[p], cl = this.applied[ch];
    // Elliptical two-joint solve for an unskewed, positively scaled chain under a uniform parent.
    // Other inheritance, reflections and skew retain the general fallback below.
    if (pa && sk.bones[ch].parent === p && this.inherit[p] === "normal" && this.inherit[ch] === "normal" &&
        pl.scale_x > 0 && pl.scale_y > 0 && cl.scale_x > 0 && cl.x > 0 &&
        Math.abs(pl.shear_x) < 1e-7 && Math.abs(pl.shear_y) < 1e-7 && Math.abs(cl.shear_x) < 1e-7 &&
        pa.determinant() > 0 && Math.abs(Math.hypot(pa.a, pa.b) - Math.hypot(pa.c, pa.d)) < 1e-6 &&
        Math.abs(pa.a * pa.c + pa.b * pa.d) < 1e-6 && Math.abs(pl.scale_x - pl.scale_y) > 1e-5) {
      const origin = this.world[p].apply([0, 0]), det = pa.determinant();
      const dx = target[0] - origin[0], dy = target[1] - origin[1];
      let tx = (dx * pa.d - dy * pa.c) / det, ty = (dy * pa.a - dx * pa.b) / det;
      let d = Math.hypot(tx, ty);
      const l1 = cl.x * pl.scale_x, rx = sk.bones[ch].length * cl.scale_x * pl.scale_x;
      const ry = sk.bones[ch].length * cl.scale_x * pl.scale_y;
      const soft = state.softness * pl.scale_x * (cl.scale_x + 1) / 2;
      const sd = d - l1 - rx + soft;
      if (soft > 0 && sd > 0 && d > 0) {
        const f = Math.min(1, sd / (2 * soft)) - 1;
        const reduce = sd - soft * (1 - f * f);
        tx *= 1 - reduce / d; ty *= 1 - reduce / d; d -= reduce;
      }
      if (d > 1e-5) {
        const A = rx * rx - ry * ry, B = 2 * l1 * rx, C = l1 * l1 + ry * ry - d * d;
        const disc = B * B - 4 * A * C;
        let cos;
        if (disc >= 0) {
          const roots = [(-B + Math.sqrt(disc)) / (2 * A), (-B - Math.sqrt(disc)) / (2 * A)];
          cos = roots.find(x => x >= -1.0000001 && x <= 1.0000001);
        }
        if (cos === undefined) {
          const candidates = [-1, 1];
          const vertex = -B / (2 * A);
          if (vertex > -1 && vertex < 1) candidates.push(vertex);
          cos = candidates.reduce((best, u) => Math.abs(A * u * u + B * u + C) < Math.abs(A * best * best + B * best + C) ? u : best);
        }
        const phi = Math.acos(Math.min(1, Math.max(-1, cos))) * (state.bendPositive ? 1 : -1);
        const theta = Math.atan2(ty, tx) - Math.atan2(ry * Math.sin(phi), l1 + rx * Math.cos(phi));
        this.applied[p].rotation += wrapDegrees(theta / DEG - pl.rotation) * mix;
        this.updateBranch(sk, p);
        // The sampled 3.8 nonuniform-chain behavior places the child on the parent axis.
        this.applied[ch].y = 0;
        let childRotation = wrapDegrees(phi / DEG - cl.rotation);
        if (cos <= -1 && !state.bendPositive && Math.abs(childRotation - 180) < 1e-9) childRotation = -180;
        this.applied[ch].rotation += childRotation * mix;
        this.updateBranch(sk, ch);
        return;
      }
    }

    let P = this.world[p].apply([0, 0]);
    let C = this.world[ch].apply([0, 0]);
    const tip = this.world[ch].apply([sk.bones[ch].length, 0]);
    const a = len(sub(C, P));
    const bLen = len(sub(tip, C));
    if (a < 1e-4 || bLen < 1e-4) {
      aim(p, P, C.some((v, k) => v !== P[k]) ? C : this.world[p].apply([1, 0]));
      this.updateBranch(sk, p);
      return;
    }
    let d = len(sub(target, P));
    const soft = state.softness * len([this.world[p].a, this.world[p].b]) * (Math.abs(this.applied[ch].scale_x) + 1) / 2;
    const sd = d - a - bLen + soft;
    if (soft > 0 && sd > 0 && d > 0) {
      let f = Math.min(1, sd / (2 * soft)) - 1;
      const reduce = sd - soft * (1 - f * f);
      target = [P[0] + (target[0] - P[0]) * (1 - reduce / d), P[1] + (target[1] - P[1]) * (1 - reduce / d)];
      d -= reduce;
    }
    if (state.stretch && d > a + bLen) {
      const s = (d / (a + bLen) - 1) * mix + 1;
      this.applied[p].scale_x *= s;
      if (c.uniform) this.applied[p].scale_y *= s;
      this.updateBranch(sk, p);
      P = this.world[p].apply([0, 0]);
      C = this.world[ch].apply([0, 0]);
      const parentDelta = wrapDegrees(angleOf(sub(target, P)) - angleOf(sub(C, P)));
      this.applied[p].rotation += parentDelta * parentSign(p);
      this.updateBranch(sk, p);
      const origin = this.world[ch].apply([0, 0]);
      const tip = this.world[ch].apply([Math.max(sk.bones[ch].length, 1e-3), 0]);
      const childDelta = wrapDegrees(angleOf(sub(target, origin)) - angleOf(sub(tip, origin)));
      this.applied[p].rotation -= parentDelta * (1 - mix) * parentSign(p);
      this.updateBranch(sk, p);
      this.applied[ch].rotation += childDelta * mix * parentSign(ch);
      this.updateBranch(sk, ch);
      return;
    }
    d = Math.min(Math.max(d, Math.abs(a - bLen) + 1e-6), a + bLen - 1e-6);
    const cosA = Math.min(1, Math.max(-1, (a * a + d * d - bLen * bLen) / (2 * a * d)));
    const A = Math.acos(cosA) / DEG;
    // A mirrored chain bends the other way on screen.
    const bend = (state.bendPositive ? 1 : -1) * (this.world[p].determinant() < 0 ? -1 : 1);
    const desired = angleOf(sub(target, P)) - bend * A;
    const delta = wrapDegrees(desired - angleOf(sub(C, P)));
    // Solve both joint angles at full influence, then mix each local joint angle.
    this.applied[p].rotation += delta * parentSign(p);
    this.updateBranch(sk, p);
    const fullChildOrigin = this.world[ch].apply([0, 0]);
    const fullChildTip = this.world[ch].apply([Math.max(sk.bones[ch].length, 1e-3), 0]);
    const childDelta = wrapDegrees(angleOf(sub(target, fullChildOrigin)) - angleOf(sub(fullChildTip, fullChildOrigin)));
    this.applied[p].rotation -= delta * (1 - mix) * parentSign(p);
    this.updateBranch(sk, p);
    this.applied[ch].rotation += childDelta * mix * parentSign(ch);
    this.updateBranch(sk, ch);
  }

  /** World transform of a region or point attachment. */
  attachmentWorld(sk, slot, att, out = null) {
    const off = att._offAff ?? (att._offAff = toAffine(att.offset, new Affine()));
    const parent = this.world[sk.slots[slot].bone];
    return out ? Affine.multiply(parent, off, out) : parent.mul(off);
  }

  /** The attachment currently shown in a slot, resolved through the active skin. */
  slotAttachment(sk, slot) {
    return sk.attachment(slot, this.attachment[slot]);
  }

  /** World positions of a mesh-like attachment's vertices as a flat [x, y, ...] array. */
  worldVertices(sk, slot, att, out = null, source = null) {
    const src = source || sk.meshSource(slot, att);
    if (!src) return [];
    const deform = this.deform.size > 0
      ? this.deform.get(att.type === 'linkedmesh' && att.deform ? `${slot}/${att.parent}` : `${slot}/${att.name}`)
      : undefined;
    if (src.weights) {
      let fw = src._flatW;
      if (!fw) {
        const weights = src.weights;
        const wn = weights.length;
        let total = 0;
        for (let vi = 0; vi < wn; vi++) total += weights[vi].length;
        const offs = new Int32Array(wn + 1);
        const bones = new Int32Array(total);
        const xyw = new Float64Array(total * 3);
        let idx = 0;
        for (let vi = 0; vi < wn; vi++) {
          offs[vi] = idx;
          const v = weights[vi];
          for (let j = 0; j < v.length; j++) {
            const w = v[j];
            bones[idx] = w.bone;
            const p = idx * 3;
            xyw[p] = w.x;
            xyw[p + 1] = w.y;
            xyw[p + 2] = w.weight;
            idx++;
          }
        }
        offs[wn] = idx;
        fw = src._flatW = { offs, bones, xyw, wn };
      }
      const { offs, bones, xyw, wn } = fw;
      const len = wn * 2;
      const dst = (out && out.length === len) ? out : new Float64Array(len);
      const world = this.world;
      if (deform) {
        for (let vi = 0; vi < wn; vi++) {
          let x = 0, y = 0;
          const end = offs[vi + 1];
          for (let idx = offs[vi]; idx < end; idx++) {
            const p = idx * 3;
            const dk = idx * 2;
            const bx = xyw[p] + deform[dk];
            const by = xyw[p + 1] + deform[dk + 1];
            const wt = xyw[p + 2];
            const m = world[bones[idx]];
            x += (m.a * bx + m.c * by + m.tx) * wt;
            y += (m.b * bx + m.d * by + m.ty) * wt;
          }
          const o = vi * 2;
          dst[o] = x;
          dst[o + 1] = y;
        }
      } else {
        for (let vi = 0; vi < wn; vi++) {
          let x = 0, y = 0;
          const end = offs[vi + 1];
          for (let idx = offs[vi]; idx < end; idx++) {
            const p = idx * 3;
            const bx = xyw[p];
            const by = xyw[p + 1];
            const wt = xyw[p + 2];
            const m = world[bones[idx]];
            x += (m.a * bx + m.c * by + m.tx) * wt;
            y += (m.b * bx + m.d * by + m.ty) * wt;
          }
          const o = vi * 2;
          dst[o] = x;
          dst[o + 1] = y;
        }
      }
      return dst;
    }
    const m = this.world[sk.slots[slot].bone];
    const verts = src.vertices ?? [];
    const vn = verts.length;
    const dst = (out && out.length === vn) ? out : new Float64Array(vn);
    const ma = m.a, mb = m.b, mc = m.c, md = m.d, mtx = m.tx, mty = m.ty;
    if (deform) {
      for (let i = 0; i + 1 < vn; i += 2) {
        const vx = verts[i] + deform[i];
        const vy = verts[i + 1] + deform[i + 1];
        dst[i] = ma * vx + mc * vy + mtx;
        dst[i + 1] = mb * vx + md * vy + mty;
      }
    } else {
      for (let i = 0; i + 1 < vn; i += 2) {
        const vx = verts[i];
        const vy = verts[i + 1];
        dst[i] = ma * vx + mc * vy + mtx;
        dst[i + 1] = mb * vx + md * vy + mty;
      }
    }
    return dst;
  }
}

/** Deform deltas at `time`: each key's sparse values expanded, interpolated along its curve. */
function sampleDeform(keys, time, n, out = null) {
  const i = Math.max(0, keyIndexAt(keys, time));
  const a = keys[i];
  const b = keys[i + 1];
  const from = out ? (out.fill(0, 0, n), out) : new Float64Array(n);
  const aVal = a.value;
  if (aVal) {
    const aOff = aVal.offset ?? 0;
    const aVerts = aVal.vertices;
    if (aVerts) {
      for (let j = 0; j < aVerts.length && aOff + j < n; j++) from[aOff + j] = aVerts[j];
    }
  }
  if (!b || time <= a.time || a.curve === 'stepped') return from;
  const e = ease(a.curve, (time - a.time) / (b.time - a.time));
  const bVal = b.value;
  const bOff = bVal?.offset ?? 0;
  const bVerts = bVal?.vertices;
  const bLen = bVerts ? Math.min(bVerts.length, Math.max(0, n - bOff)) : 0;
  const bEnd = bOff + bLen;
  const preEnd = bOff < n ? bOff : n;
  for (let j = 0; j < preEnd; j++) if (from[j] !== 0) from[j] += -from[j] * e;
  for (let k = 0; k < bLen; k++) { const j = bOff + k; from[j] += (bVerts[k] - from[j]) * e; }
  for (let j = bEnd; j < n; j++) if (from[j] !== 0) from[j] += -from[j] * e;
  return from;
}

/** Number of floats a deform key covers for `att` (one x/y pair per vertex or per bone weight). */
function deformLength(att) {
  let n = att._deformLen;
  if (n !== undefined) return n;
  if (att.weights) {
    n = 0;
    for (let i = 0; i < att.weights.length; i++) n += att.weights[i].length * 2;
  } else {
    n = (att.vertices?.length ?? vertexCount(att) * 2) | 0;
  }
  att._deformLen = n;
  return n;
}

const _idAff = new Affine();
const _keepAff = new Affine();

/** Writes the local transform giving `world` under `parent` and `mode` directly into `dst`. */
function localFromWorldInto(parent, world, mode, dst) {
  let la, lb, lc, ld, lx, ly;
  if (!parent) {
    la = world.a; lb = world.b; lc = world.c; ld = world.d; lx = world.tx; ly = world.ty;
  } else {
    const pdet = parent.a * parent.d - parent.b * parent.c;
    if (Math.abs(pdet) < 1e-12) {
      lx = world.tx; ly = world.ty;
    } else {
      const inv = 1 / pdet;
      const ia = parent.d * inv, ib = -parent.b * inv, ic = -parent.c * inv, id = parent.a * inv;
      const dx = world.tx - parent.tx, dy = world.ty - parent.ty;
      lx = ia * dx + ic * dy;
      ly = ib * dx + id * dy;
    }
    let ka, kb, kc, kd;
    if (mode === 'normal' || !mode) {
      ka = parent.a; kb = parent.b; kc = parent.c; kd = parent.d;
    } else {
      inheritWorld(parent, _idAff, mode, _keepAff);
      ka = _keepAff.a; kb = _keepAff.b; kc = _keepAff.c; kd = _keepAff.d;
    }
    const kdet = ka * kd - kb * kc;
    if (Math.abs(kdet) < 1e-12) {
      la = world.a; lb = world.b; lc = world.c; ld = world.d;
    } else {
      const kinv = 1 / kdet;
      const ia = kd * kinv, ib = -kb * kinv, ic = -kc * kinv, id = ka * kinv;
      la = ia * world.a + ic * world.b;
      lb = ib * world.a + id * world.b;
      lc = ia * world.c + ic * world.d;
      ld = ib * world.c + id * world.d;
    }
  }
  const scale_x = Math.hypot(la, lb);
  dst.x = lx;
  dst.y = ly;
  dst.shear_x = 0;
  if (scale_x < 1e-12) {
    dst.rotation = 0;
    dst.scale_x = 0;
    dst.scale_y = 0;
    dst.shear_y = 0;
    return;
  }
  const rotation = Math.atan2(lb, la) / DEG;
  const det = la * ld - lb * lc;
  const scale_y = Math.hypot(lc, ld) * (det < 0 ? -1 : 1);
  const yAngle = scale_y === 0 ? rotation + 90 : Math.atan2(ld / scale_y, lc / scale_y) / DEG;
  const shear_y = wrapDegrees(yAngle - rotation - 90);
  dst.rotation = rotation;
  dst.scale_x = scale_x;
  dst.scale_y = scale_y;
  dst.shear_y = Math.abs(shear_y) < 1e-9 ? 0 : shear_y;
}

/**
 * Child world transform for the given inherit mode, written into `out` (which may be `local`).
 * Translation always goes through the full parent transform; the linear part through the part
 * of the parent that the mode keeps.
 */
function inheritWorld(parent, local, mode, out = new Affine()) {
  if (mode === 'normal' || !mode) return Affine.multiply(parent, local, out);
  const tx = parent.a * local.tx + parent.c * local.ty + parent.tx;
  const ty = parent.b * local.tx + parent.d * local.ty + parent.ty;
  const sx = Math.hypot(parent.a, parent.b);
  const det = parent.determinant();
  let pa;
  let pb;
  let pc;
  let pd;
  switch (mode) {
    case 'onlyTranslation':
      [pa, pb, pc, pd] = [1, 0, 0, 1];
      break;
    case 'noRotationOrReflection':
      [pa, pb, pc, pd] = [sx, 0, 0, sx > 1e-12 ? Math.abs(det) / sx : 0];
      break;
    case 'noScale':
    case 'noScaleOrReflection': {
      const ux = sx > 1e-12 ? parent.a / sx : 1;
      const uy = sx > 1e-12 ? parent.b / sx : 0;
      const flip = mode === 'noScale' && det < 0 ? -1 : 1;
      [pa, pb, pc, pd] = [ux, uy, -uy * flip, ux * flip];
      break;
    }
    default:
      return Affine.multiply(parent, local, out);
  }
  return out.set(pa * local.a + pc * local.b, pb * local.a + pd * local.b, pa * local.c + pc * local.d, pb * local.c + pd * local.d, tx, ty);
}

/** Slot order for a draw order key: `offsets` move slots relative to their setup index. */
export function applyDrawOrder(count, offsets) {
  const identity = Array.from({ length: count }, (_, i) => i);
  if (!offsets || !offsets.length) return identity;
  const order = new Array(count).fill(-1);
  const unchanged = [];
  let original = 0;
  for (const { slot, offset } of [...offsets].sort((x, y) => x.slot - y.slot)) {
    if (slot >= count) continue;
    while (original < slot) unchanged.push(original++);
    const at = original + offset;
    if (at >= 0 && at < count && order[at] === -1) order[at] = original;
    else unchanged.push(original);
    original++;
  }
  while (original < count) unchanged.push(original++);
  for (let i = count - 1; i >= 0; i--) if (order[i] === -1) order[i] = unchanged.pop();
  return order;
}
