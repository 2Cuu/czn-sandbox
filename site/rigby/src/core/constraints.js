// SPDX-License-Identifier: MIT OR Apache-2.0
// Spine 3.8 transform and path constraints: compiled from `sk.extra`, animated by `anim.extra`,
// and solved on a Pose's world transforms.

import { wrapDegrees } from './math.js?v=0.4.2';
import { ease } from './curve.js?v=0.4.2';

const DEG = Math.PI / 180;
const EPSILON = 1e-5;
const PROPS = ['rotate', 'x', 'y', 'scaleX', 'scaleY', 'shearY'];
const OFFSET_FIELD = { rotate: 'rotation', x: 'x', y: 'y', scaleX: 'scaleX', scaleY: 'scaleY', shearY: 'shearY' };

const cache = new WeakMap();

/** Transform and path constraints of a skeleton in a solver-friendly form, cached per skeleton. */
export function compileConstraints(sk) {
  const hit = cache.get(sk);
  if (hit && sameSignature(hit.signature, sk)) return hit.list;
  const signature = constraintSignature(sk);
  const list = compile(sk);
  cache.set(sk, { signature, list });
  return list;
}

function constraintSignature(sk) {
  const e = sk.extra ?? {};
  return [e.transform, e.path, sk.bones.length, sk.slots.length];
}

function sameSignature(sig, sk) {
  const e = sk.extra ?? {};
  return sig[0] === e.transform && sig[1] === e.path && sig[2] === sk.bones.length && sig[3] === sk.slots.length;
}

function compile(sk) {
  const boneIndex = new Map(sk.bones.map((b, i) => [b.name, i]));
  const slotIndex = new Map(sk.slots.map((s, i) => [s.name, i]));
  const entries = [];
  for (const type of ['transform', 'path']) {
    (sk.extra?.[type] ?? []).forEach((data, i) => entries.push({ data, type, order: data.order ?? i }));
  }
  const out = [];
  for (const { data, type, order } of entries) {
    const bones = (data.bones ?? []).map((n) => boneIndex.get(n));
    if (!bones.length || bones.some((b) => b === undefined)) continue;
    const base = { name: data.name, order, skinRequired: !!data.skin, bones };
    if (type === 'transform') {
      const source = boneIndex.get(data.source ?? data.target);
      if (source === undefined) continue;
      out.push({ ...base, type, source, legacy38: /^3\.8(?:\.|$)/.test(sk.header?.version ?? ''), ...transformData(data) });
    } else if (type === 'path') {
      const slot = slotIndex.get(data.slot ?? data.target);
      if (slot === undefined) continue;
      out.push({ ...base, type, slot, ...pathData(data) });
    }
  }
  return out;
}

function transformData(d) {
  const offsets = {};
  for (const p of PROPS) offsets[p] = d[OFFSET_FIELD[p]] ?? 0;
  const t = d.translateMix ?? 1;
  const s = d.scaleMix ?? 1;
  const mix = { rotate: d.rotateMix ?? 1, x: t, y: t, scaleX: s, scaleY: s, shearY: d.shearMix ?? 1 };
  const local = !!d.local;
  return {
    offsets,
    mix,
    localSource: local,
    localTarget: local,
    additive: !!d.relative,
  };
}

function pathData(d) {
  const x = d.translateMix ?? 1;
  return {
    positionMode: d.positionMode ?? 'percent',
    spacingMode: d.spacingMode ?? 'length',
    rotateMode: d.rotateMode ?? 'tangent',
    offsetRotation: d.rotation ?? 0,
    setup: {
      position: d.position ?? 0,
      spacing: d.spacing ?? 0,
      mixRotate: d.rotateMix ?? 1,
      mixX: x,
      mixY: x,
    },
  };
}

/** Animatable state of each compiled constraint, at its setup values. */
export function constraintSetupState(list) {
  return list.map((c) => (c.type === 'transform' ? { mix: { ...c.mix } } : { ...c.setup }));
}

/** Resets animatable constraint state to the setup values in place. */
export function resetConstraintState(list, states) {
  for (let i = 0; i < list.length; i++) {
    const c = list[i], st = states[i];
    if (c.type === 'transform') {
      const sm = st.mix, cm = c.mix;
      sm.rotate = cm.rotate; sm.x = cm.x; sm.y = cm.y; sm.scaleX = cm.scaleX; sm.scaleY = cm.scaleY; sm.shearY = cm.shearY;
    } else {
      const cs = c.setup;
      st.position = cs.position; st.spacing = cs.spacing; st.mixRotate = cs.mixRotate; st.mixX = cs.mixX; st.mixY = cs.mixY;
    }
  }
}

/** Whether a skin-required constraint is active for the skeleton's current skin. */
export function constraintActive(sk, c) {
  if (!c.skinRequired) return true;
  const skin = sk.skin ? sk.findSkin(sk.skin) : null;
  if (!skin) return false;
  const e = skin.extra;
  if (!e) return false;
  return (Array.isArray(e.transform) && e.transform.includes(c.name)) || (Array.isArray(e.path) && e.path.includes(c.name));
}

// ---- animation ---------------------------------------------------------------------------------

function rawKeySpan(keys, time) {
  let i = 0;
  const last = keys.length - 1;
  while (i < last && Math.fround(keys[i + 1].time ?? 0) <= time) i++;
  return i;
}

function sampleRawScalar(keys, time, f1, f2, def) {
  const i = rawKeySpan(keys, time);
  const a = keys[i], b = keys[i + 1];
  const va = a[f1] ?? a[f2] ?? def;
  if (!b || a.curve === 'stepped') return va;
  const t0 = Math.fround(a.time ?? 0), t1 = Math.fround(b.time ?? 0);
  const vb = b[f1] ?? b[f2] ?? def;
  if (t1 <= t0) return vb;
  return va + (vb - va) * ease(a.curve, (time - t0) / (t1 - t0));
}

/** Applies the constraint timelines of `anim` at `time` to `states`, blended by `alpha`. */
export function applyConstraintTimelines(list, states, anim, time, alpha) {
  const extra = anim.extra;
  if (!extra || (!extra.transform && !extra.path)) return;
  const trMap = extra.transform;
  const paMap = extra.path;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const state = states[i];
    if (c.type === 'transform') {
      const keys = trMap?.[c.name];
      if (!Array.isArray(keys) || !keys.length || time < Math.fround(keys[0].time ?? 0)) continue;
      const ki = rawKeySpan(keys, time);
      const a = keys[ki], b = keys[ki + 1];
      let rm = a.rotateMix ?? 1, tm = a.translateMix ?? 1, sm = a.scaleMix ?? 1, hm = a.shearMix ?? 1;
      if (b && a.curve !== 'stepped') {
        const t0 = Math.fround(a.time ?? 0), t1 = Math.fround(b.time ?? 0);
        const u = t1 <= t0 ? 1 : ease(a.curve, (time - t0) / (t1 - t0));
        rm += ((b.rotateMix ?? 1) - rm) * u;
        tm += ((b.translateMix ?? 1) - tm) * u;
        sm += ((b.scaleMix ?? 1) - sm) * u;
        hm += ((b.shearMix ?? 1) - hm) * u;
      }
      const m = state.mix;
      m.rotate += (rm - m.rotate) * alpha;
      m.x += (tm - m.x) * alpha;
      m.y += (tm - m.y) * alpha;
      m.scaleX += (sm - m.scaleX) * alpha;
      m.scaleY += (sm - m.scaleY) * alpha;
      m.shearY += (hm - m.shearY) * alpha;
    } else if (c.type === 'path') {
      const t = paMap?.[c.name];
      if (!t) continue;
      if (t.position?.length && time >= Math.fround(t.position[0].time ?? 0)) {
        state.position += (sampleRawScalar(t.position, time, 'value', 'position', 0) - state.position) * alpha;
      }
      if (t.spacing?.length && time >= Math.fround(t.spacing[0].time ?? 0)) {
        state.spacing += (sampleRawScalar(t.spacing, time, 'value', 'spacing', 0) - state.spacing) * alpha;
      }
      if (t.mix?.length && time >= Math.fround(t.mix[0].time ?? 0)) {
        const keys = t.mix;
        const ki = rawKeySpan(keys, time);
        const a = keys[ki], b = keys[ki + 1];
        let rm = a.rotateMix ?? 1, tm = a.translateMix ?? 1;
        if (b && a.curve !== 'stepped') {
          const t0 = Math.fround(a.time ?? 0), t1 = Math.fround(b.time ?? 0);
          const u = t1 <= t0 ? 1 : ease(a.curve, (time - t0) / (t1 - t0));
          rm += ((b.rotateMix ?? 1) - rm) * u;
          tm += ((b.translateMix ?? 1) - tm) * u;
        }
        state.mixRotate += (rm - state.mixRotate) * alpha;
        state.mixX += (tm - state.mixX) * alpha;
        state.mixY += (tm - state.mixY) * alpha;
      }
    }
  }
}

function cubic(p0, p1, p2, p3, s) {
  const u = 1 - s;
  return u * u * u * p0 + 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s * p3;
}

// ---- solving -----------------------------------------------------------------------------------

/** Rotates the linear part of `m` by `deg` degrees. */
function rotateLinear(m, deg) {
  if (!deg) return;
  const cos = Math.cos(deg * DEG);
  const sin = Math.sin(deg * DEG);
  const { a, b, c, d } = m;
  m.a = cos * a - sin * b;
  m.b = sin * a + cos * b;
  m.c = cos * c - sin * d;
  m.d = sin * c + cos * d;
}

const axisAngle = (x, y) => Math.atan2(y, x) / DEG;

/** Solves and applies a transform constraint directly onto `pose` without heap allocations. */
export function applyTransformConstraint(sk, pose, c, state) {
  const mix = state.mix;
  const mRot = mix.rotate, mX = mix.x, mY = mix.y, mSx = mix.scaleX, mSy = mix.scaleY, mHy = mix.shearY;
  if (!mRot && !mX && !mY && !mSx && !mSy && !mHy) return;
  const off = c.offsets;
  let vRot, vX, vY, vSx, vSy, vHy;
  if (c.localSource) {
    const t = pose.applied[c.source];
    vRot = t.rotation + off.rotate;
    vX = t.x + off.x;
    vY = t.y + off.y;
    vSx = t.scale_x + off.scaleX;
    vSy = t.scale_y + off.scaleY;
    vHy = (t.shear_y ?? 0) + off.shearY;
  } else {
    const s = pose.world[c.source];
    const reflected = s.determinant() < 0;
    const xAngle = axisAngle(s.a, s.b);
    vRot = xAngle + (reflected ? -off.rotate : off.rotate);
    vX = s.a * off.x + s.c * off.y + s.tx;
    vY = s.b * off.x + s.d * off.y + s.ty;
    vSx = Math.hypot(s.a, s.b) + off.scaleX;
    vSy = Math.hypot(s.c, s.d) + off.scaleY;
    vHy = wrapDegrees(axisAngle(s.c, s.d) - xAngle - 90) + (reflected ? -off.shearY : off.shearY);
  }
  const cBones = c.bones;
  if (c.localTarget) {
    for (let bi = 0; bi < cBones.length; bi++) {
      const b = cBones[bi];
      const t = pose.applied[b];
      if (c.additive) {
        if (mRot) t.rotation += vRot * mRot;
        if (mX) t.x += vX * mX;
        if (mY) t.y += vY * mY;
        if (mSx) t.scale_x *= (vSx - 1) * mSx + 1;
        if (mSy) t.scale_y *= (vSy - 1) * mSy + 1;
        if (mHy) t.shear_y = (t.shear_y ?? 0) + vHy * mHy;
      } else {
        if (mRot) t.rotation += wrapDegrees(vRot - t.rotation) * mRot;
        if (mX) t.x += (vX - t.x) * mX;
        if (mY) t.y += (vY - t.y) * mY;
        if (mSx) t.scale_x += (vSx - t.scale_x) * mSx;
        if (mSy) t.scale_y += (vSy - t.scale_y) * mSy;
        if (mHy) t.shear_y = (t.shear_y ?? 0) + wrapDegrees(vHy - (t.shear_y ?? 0)) * mHy;
      }
      pose.updateBranch(sk, b);
    }
    return;
  }
  const dirty = pose.dirtyFlags(sk);
  const srcWorld = pose.world[c.source];
  const srcNeg = srcWorld.determinant() < 0;
  let first = sk.bones.length;
  for (let bi = 0; bi < cBones.length; bi++) {
    const b = cBones[bi];
    if (b < first) first = b;
    dirty[b] = 2;
    const m = pose.world[b];
    if (mRot) {
      const r = c.additive ? vRot : wrapDegrees(vRot - axisAngle(m.a, m.b));
      rotateLinear(m, r * mRot);
    }
    if (mX) m.tx += c.additive ? vX * mX : (vX - m.tx) * mX;
    if (mY) m.ty += c.additive ? vY * mY : (vY - m.ty) * mY;
    if (mSx) {
      const s = Math.hypot(m.a, m.b);
      if (s >= EPSILON) {
        const f = c.additive ? (vSx - 1) * mSx + 1 : (s + (vSx - s) * mSx) / s;
        m.a *= f; m.b *= f;
      }
    }
    if (mSy) {
      const s = Math.hypot(m.c, m.d);
      if (s >= EPSILON) {
        const f = c.additive ? (vSy - 1) * mSy + 1 : (s + (vSy - s) * mSy) / s;
        m.c *= f; m.d *= f;
      }
    }
    if (mHy) {
      const xAngle = axisAngle(m.a, m.b);
      const gap = wrapDegrees(axisAngle(m.c, m.d) - xAngle);
      const sOff = (srcNeg ? -1 : 1) * (off.shearY || 0);
      let delta = wrapDegrees(90 + vHy - sOff - gap);
      // 3.8 world shear uses raw axis-angle gaps with a single-turn adjustment;
      // modulo-normalizing each gap independently chooses the wrong side for some poses.
      if (c.legacy38 && !c.localSource && !c.additive) {
        delta = (axisAngle(srcWorld.c, srcWorld.d) - axisAngle(srcWorld.a, srcWorld.b)) - (axisAngle(m.c, m.d) - axisAngle(m.a, m.b));
        if (delta > 180) delta -= 360; else if (delta < -180) delta += 360;
      }
      const want = c.additive ? gap + vHy * mHy : gap + (delta + sOff) * mHy;
      const len = Math.hypot(m.c, m.d);
      m.c = Math.cos((xAngle + want) * DEG) * len;
      m.d = Math.sin((xAngle + want) * DEG) * len;
    }
  }
  pose.commitWorlds(sk, first);
}

// Reusable scratch buffers for path solving (single-threaded synchronous).
const _pScratch = {
  lengths: new Float64Array(32),
  spaces: new Float64Array(33),
  points: new Float64Array(99),
  curves: new Float64Array(128),
  tables: new Float64Array(272),
  ends: new Float64Array(32),
  verts: null,
};
const _growF64 = (arr, need) => (arr.length >= need ? arr : new Float64Array(Math.max(need, arr.length * 2)));

/** Solves and applies a path constraint directly onto `pose` without heap allocations. */
export function applyPathConstraint(sk, pose, c, state) {
  const { mixRotate, mixX, mixY } = state;
  if (mixRotate === 0 && mixX === 0 && mixY === 0) return;
  const att = pose.slotAttachment(sk, c.slot);
  if (!att || att.type !== 'path') return;
  const verts = pose.worldVertices(sk, c.slot, att, _pScratch.verts);
  _pScratch.verts = verts;

  const pointCount = Math.floor(verts.length / 6);
  if (pointCount < 2 && !(att.closed && pointCount >= 1)) return;
  const curveCount = att.closed ? pointCount : pointCount - 1;
  const SEGMENTS = 16;
  const curves = _pScratch.curves = _growF64(_pScratch.curves, curveCount * 8);
  for (let i = 0; i < curveCount; i++) {
    const o = 6 * i;
    const next = att.closed && i === pointCount - 1 ? 0 : o + 6;
    const ci = i * 8;
    curves[ci] = verts[o + 2]; curves[ci + 1] = verts[o + 3];
    curves[ci + 2] = verts[o + 4]; curves[ci + 3] = verts[o + 5];
    curves[ci + 4] = verts[next]; curves[ci + 5] = verts[next + 1];
    curves[ci + 6] = verts[next + 2]; curves[ci + 7] = verts[next + 3];
  }
  const constantSpeed = att.constantSpeed || !att.lengths?.length;
  const ends = _pScratch.ends = _growF64(_pScratch.ends, curveCount);
  const tables = constantSpeed ? (_pScratch.tables = _growF64(_pScratch.tables, curveCount * (SEGMENTS + 1))) : null;
  if (constantSpeed) {
    let sum = 0;
    for (let i = 0; i < curveCount; i++) {
      const ci = i * 8, ti = i * (SEGMENTS + 1);
      const c0 = curves[ci], c1 = curves[ci + 1], c2 = curves[ci + 2], c3 = curves[ci + 3];
      const c4 = curves[ci + 4], c5 = curves[ci + 5], c6 = curves[ci + 6], c7 = curves[ci + 7];
      tables[ti] = 0;
      let px = c0, py = c1;
      for (let s = 1; s <= SEGMENTS; s++) {
        const u = s / SEGMENTS;
        const x = cubic(c0, c2, c4, c6, u);
        const y = cubic(c1, c3, c5, c7, u);
        tables[ti + s] = tables[ti + s - 1] + Math.hypot(x - px, y - py);
        px = x; py = y;
      }
      ends[i] = (sum += tables[ti + SEGMENTS]);
    }
  } else {
    for (let i = 0; i < curveCount; i++) ends[i] = att.lengths[i] ?? (i > 0 ? ends[i - 1] : 0);
  }
  const pathLength = ends[curveCount - 1] ?? 0;
  if (pathLength < EPSILON) return;

  const cBones = c.bones;
  const n = cBones.length;
  const tangents = c.rotateMode === 'tangent';
  const chainScale = c.rotateMode === 'chainScale';
  const count = tangents ? n : n + 1;
  const lengths = _pScratch.lengths = _growF64(_pScratch.lengths, n);
  for (let i = 0; i < n; i++) {
    const b = cBones[i], w = pose.world[b];
    lengths[i] = sk.bones[b].length * Math.hypot(w.a, w.b);
  }
  const spaces = _pScratch.spaces = _growF64(_pScratch.spaces, count);
  spaces[0] = 0;
  const percentSpacing = c.spacingMode === 'percent';
  const spacingMode = c.spacingMode;
  for (let i = 0; i < count - 1; i++) {
    const len = lengths[i];
    if (spacingMode === 'percent' || spacingMode === 'fixed') spaces[i + 1] = state.spacing;
    else if (spacingMode === 'proportional') spaces[i + 1] = len;
    else spaces[i + 1] = len < EPSILON ? 0 : len + state.spacing;
  }
  if (spacingMode === 'proportional') {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += spaces[i];
    if (sum > EPSILON) {
      const k = (pathLength * (1 - Math.min(1, state.spacing))) / sum;
      for (let i = 1; i < count; i++) spaces[i] *= k;
    }
  }
  const points = _pScratch.points = _growF64(_pScratch.points, count * 3);
  let p = c.positionMode === 'percent' ? state.position * pathLength : state.position;
  for (let pi = 0; pi < count; pi++) {
    p += percentSpacing ? spaces[pi] * pathLength : spaces[pi];
    let dist = p;
    const po = pi * 3;
    if (att.closed) {
      dist %= pathLength;
      if (dist < 0) dist += pathLength;
    } else if (dist < 0) {
      const ang = axisAngle(curves[2] - curves[0], curves[3] - curves[1]);
      points[po] = curves[0] + Math.cos(ang * DEG) * dist;
      points[po + 1] = curves[1] + Math.sin(ang * DEG) * dist;
      points[po + 2] = ang;
      continue;
    } else if (dist > pathLength) {
      const lc = (curveCount - 1) * 8;
      const ang = axisAngle(curves[lc + 6] - curves[lc + 4], curves[lc + 7] - curves[lc + 5]);
      const over = dist - pathLength;
      points[po] = curves[lc + 6] + Math.cos(ang * DEG) * over;
      points[po + 1] = curves[lc + 7] + Math.sin(ang * DEG) * over;
      points[po + 2] = ang;
      continue;
    }
    let ci = 0;
    while (ci < curveCount - 1 && dist > ends[ci]) ci++;
    const start = ci > 0 ? ends[ci - 1] : 0;
    const span = ends[ci] - start;
    let u = span > EPSILON ? (dist - start) / span : 0;
    if (constantSpeed) {
      const ti = ci * (SEGMENTS + 1);
      const target = u * tables[ti + SEGMENTS];
      let s = 1;
      while (s < SEGMENTS && tables[ti + s] < target) s++;
      const segLen = tables[ti + s] - tables[ti + s - 1];
      u = (s - 1 + (segLen > EPSILON ? (target - tables[ti + s - 1]) / segLen : 0)) / SEGMENTS;
    }
    const co = ci * 8;
    const c0 = curves[co], c1 = curves[co + 1], c2 = curves[co + 2], c3 = curves[co + 3];
    const c4 = curves[co + 4], c5 = curves[co + 5], c6 = curves[co + 6], c7 = curves[co + 7];
    points[po] = cubic(c0, c2, c4, c6, u);
    points[po + 1] = cubic(c1, c3, c5, c7, u);
    const om = 1 - u;
    let dx = 3 * om * om * (c2 - c0) + 6 * om * u * (c4 - c2) + 3 * u * u * (c6 - c4);
    let dy = 3 * om * om * (c3 - c1) + 6 * om * u * (c5 - c3) + 3 * u * u * (c7 - c5);
    if (Math.hypot(dx, dy) < EPSILON) { dx = c6 - c0; dy = c7 - c1; }
    points[po + 2] = axisAngle(dx, dy);
  }

  const dirty = pose.dirtyFlags(sk);
  let first = sk.bones.length;
  for (let i = 0; i < n; i++) {
    const b = cBones[i];
    if (b < first) first = b;
    dirty[b] = 2;
    const m = pose.world[b];
    const po = i * 3;
    const x = points[po], y = points[po + 1], angle = points[po + 2];
    m.tx += (x - m.tx) * mixX;
    m.ty += (y - m.ty) * mixY;
    if (mixRotate > 0) {
      let r;
      if (tangents) {
        r = angle;
      } else {
        const nx = points[po + 3], ny = points[po + 4];
        const dx = nx - m.tx, dy = ny - m.ty;
        const hd = Math.hypot(dx, dy);
        if (chainScale && lengths[i] >= EPSILON) {
          const s = (hd / lengths[i] - 1) * mixRotate + 1;
          m.a *= s; m.b *= s;
        }
        r = hd > EPSILON ? axisAngle(dx, dy) : angle;
      }
      r = wrapDegrees(r - axisAngle(m.a, m.b) + c.offsetRotation * (m.determinant() < 0 ? -1 : 1));
      rotateLinear(m, r * mixRotate);
      if (!tangents && !chainScale && c.offsetRotation === 0 && mixRotate === 1 && mixX === 1 && mixY === 1) {
        points[po + 3] = m.tx + m.a * sk.bones[b].length;
        points[po + 4] = m.ty + m.b * sk.bones[b].length;
      }
    }
  }
  pose.commitWorlds(sk, first);
}
