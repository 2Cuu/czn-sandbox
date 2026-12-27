// SPDX-License-Identifier: MIT OR Apache-2.0
// Spine 3.8 transform and path constraints: compiled from `sk.extra`, animated by `anim.extra`,
// and solved on a Pose's world transforms.

import { wrapDegrees } from './math.js?v=0.3.5';
import { ease } from './curve.js?v=0.3.5';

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
  list.forEach((c, i) => {
    if (c.type === 'transform') Object.assign(states[i].mix, c.mix);
    else Object.assign(states[i], c.setup);
  });
}

/** Whether a skin-required constraint is active for the skeleton's current skin. */
export function constraintActive(sk, c) {
  if (!c.skinRequired) return true;
  const skin = sk.skin ? sk.findSkin(sk.skin) : null;
  if (!skin) return false;
  const e = skin.extra ?? {};
  return [e.transform, e.path].some((names) => Array.isArray(names) && names.includes(c.name));
}

// ---- animation ---------------------------------------------------------------------------------

/** Applies the constraint timelines of `anim` at `time` to `states`, blended by `alpha`. */
export function applyConstraintTimelines(list, states, anim, time, alpha) {
  const extra = anim.extra ?? {};
  if (!extra.transform && !extra.path) return;
  list.forEach((c, i) => {
    const state = states[i];
    if (c.type === 'transform') {
      const keys = extra.transform?.[c.name];
      if (!Array.isArray(keys) || !keys.length || time < Math.fround(keys[0].time ?? 0)) return;
      const values = sampleRaw(keys, time, (k) => {
        const t = k.translateMix ?? 1;
        const s = k.scaleMix ?? 1;
        return [k.rotateMix ?? 1, t, t, s, s, k.shearMix ?? 1];
      });
      PROPS.forEach((p, j) => (state.mix[p] += (values[j] - state.mix[p]) * alpha));
    } else if (c.type === 'path') {
      const t = extra.path?.[c.name];
      if (!t) return;
      if (t.position?.length && time >= Math.fround(t.position[0].time ?? 0)) {
        const [v] = sampleRaw(t.position, time, (k) => [k.value ?? k.position ?? 0]);
        state.position += (v - state.position) * alpha;
      }
      if (t.spacing?.length && time >= Math.fround(t.spacing[0].time ?? 0)) {
        const [v] = sampleRaw(t.spacing, time, (k) => [k.value ?? k.spacing ?? 0]);
        state.spacing += (v - state.spacing) * alpha;
      }
      if (t.mix?.length && time >= Math.fround(t.mix[0].time ?? 0)) {
        const [r, x, y] = sampleRaw(t.mix, time, (k) => [k.rotateMix ?? 1, k.translateMix ?? 1, k.translateMix ?? 1]);
        state.mixRotate += (r - state.mixRotate) * alpha;
        state.mixX += (x - state.mixX) * alpha;
        state.mixY += (y - state.mixY) * alpha;
      }
    }
  });
}

/** Samples raw Spine 3.8 constraint keys at `time` using native LUT/stepped/linear curves. */
export function sampleRaw(keys, time, read) {
  if (time < Math.fround(keys[0].time ?? 0)) return read(keys[0]);
  let i = 0;
  while (i + 1 < keys.length && Math.fround(keys[i + 1].time ?? 0) <= time) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const va = read(a);
  if (!b || a.curve === 'stepped') return va;
  const vb = read(b);
  const t0 = Math.fround(a.time ?? 0);
  const t1 = Math.fround(b.time ?? 0);
  if (t1 <= t0) return vb;
  const u = ease(a.curve, (time - t0) / (t1 - t0));
  return va.map((v0, j) => v0 + (vb[j] - v0) * u);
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

/** Source property values of a transform constraint (world or local). */
function sourceValues(pose, c) {
  if (c.localSource) {
    const t = pose.applied[c.source];
    return { rotate: t.rotation, x: t.x, y: t.y, scaleX: t.scale_x, scaleY: t.scale_y, shearY: t.shear_y ?? 0 };
  }
  const s = pose.world[c.source];
  const [x, y] = s.apply([c.offsets.x, c.offsets.y]);
  const xAngle = axisAngle(s.a, s.b);
  return {
    rotate: xAngle,
    x,
    y,
    scaleX: Math.hypot(s.a, s.b),
    scaleY: Math.hypot(s.c, s.d),
    shearY: wrapDegrees(axisAngle(s.c, s.d) - xAngle - 90),
  };
}

/** Target property values after offsets. */
function targetValues(pose, c) {
  const src = sourceValues(pose, c);
  const reflected = !c.localSource && pose.world[c.source].determinant() < 0;
  const out = {};
  for (const p of PROPS) {
    // World x/y offsets are already applied through the source bone.
    const pointOffset = !c.localSource && (p === 'x' || p === 'y');
    let off = pointOffset ? 0 : c.offsets[p];
    if (reflected && (p === 'rotate' || p === 'shearY')) off = -off;
    out[p] = src[p] + off;
  }
  return out;
}

/** Solves a transform constraint. Returns desired world matrices (world target) or null. */
export function solveTransform(pose, c, state) {
  const mix = state.mix;
  if (!PROPS.some((p) => mix[p] !== 0)) return null;
  const v = targetValues(pose, c);
  if (c.localTarget) {
    for (const b of c.bones) {
      const t = pose.applied[b];
      const m = (p) => (v[p] === undefined ? 0 : mix[p]);
      if (c.additive) {
        if (m('rotate')) t.rotation += v.rotate * mix.rotate;
        if (m('x')) t.x += v.x * mix.x;
        if (m('y')) t.y += v.y * mix.y;
        if (m('scaleX')) t.scale_x *= (v.scaleX - 1) * mix.scaleX + 1;
        if (m('scaleY')) t.scale_y *= (v.scaleY - 1) * mix.scaleY + 1;
        if (m('shearY')) t.shear_y = (t.shear_y ?? 0) + v.shearY * mix.shearY;
      } else {
        if (m('rotate')) t.rotation += wrapDegrees(v.rotate - t.rotation) * mix.rotate;
        if (m('x')) t.x += (v.x - t.x) * mix.x;
        if (m('y')) t.y += (v.y - t.y) * mix.y;
        if (m('scaleX')) t.scale_x += (v.scaleX - t.scale_x) * mix.scaleX;
        if (m('scaleY')) t.scale_y += (v.scaleY - t.scale_y) * mix.scaleY;
        if (m('shearY')) t.shear_y = (t.shear_y ?? 0) + wrapDegrees(v.shearY - (t.shear_y ?? 0)) * mix.shearY;
      }
    }
    return { local: c.bones };
  }
  const desired = new Map();
  for (const b of c.bones) {
    const m = pose.world[b].clone();
    if (v.rotate !== undefined && mix.rotate) {
      const r = c.additive ? v.rotate : wrapDegrees(v.rotate - axisAngle(m.a, m.b));
      rotateLinear(m, r * mix.rotate);
    }
    if (v.x !== undefined && mix.x) m.tx += c.additive ? v.x * mix.x : (v.x - m.tx) * mix.x;
    if (v.y !== undefined && mix.y) m.ty += c.additive ? v.y * mix.y : (v.y - m.ty) * mix.y;
    const scaleAxis = (value, mixValue, ax, ay) => {
      const s = Math.hypot(m[ax], m[ay]);
      if (s < EPSILON) return;
      const f = c.additive ? (value - 1) * mixValue + 1 : (s + (value - s) * mixValue) / s;
      m[ax] *= f;
      m[ay] *= f;
    };
    if (v.scaleX !== undefined && mix.scaleX) scaleAxis(v.scaleX, mix.scaleX, 'a', 'b');
    if (v.scaleY !== undefined && mix.scaleY) scaleAxis(v.scaleY, mix.scaleY, 'c', 'd');
    if (v.shearY !== undefined && mix.shearY) {
      const xAngle = axisAngle(m.a, m.b);
      const gap = wrapDegrees(axisAngle(m.c, m.d) - xAngle);
      const off = (pose.world[c.source].determinant() < 0 ? -1 : 1) * (c.offsets.shearY || 0);
      let delta = wrapDegrees(90 + v.shearY - off - gap);
      // 3.8 world shear uses raw axis-angle gaps with a single-turn adjustment;
      // modulo-normalizing each gap independently chooses the wrong side for some poses.
      if (c.legacy38 && !c.localSource && !c.additive) {
        const src=pose.world[c.source];
        delta=(axisAngle(src.c,src.d)-axisAngle(src.a,src.b)) - (axisAngle(m.c,m.d)-axisAngle(m.a,m.b));
        if(delta>180)delta-=360; else if(delta< -180)delta+=360;
      }
      const want = c.additive ? gap + v.shearY * mix.shearY : gap + (delta + off) * mix.shearY;
      const len = Math.hypot(m.c, m.d);
      m.c = Math.cos((xAngle + want) * DEG) * len;
      m.d = Math.sin((xAngle + want) * DEG) * len;
    }
    desired.set(b, m);
  }
  return { world: desired };
}

/** Solves a path constraint. Returns desired world matrices, or null when it has no effect. */
export function solvePath(sk, pose, c, state) {
  const { mixRotate, mixX, mixY } = state;
  if (mixRotate === 0 && mixX === 0 && mixY === 0) return null;
  const att = pose.slotAttachment(sk, c.slot);
  if (!att || att.type !== 'path') return null;
  const verts = pose.worldVertices(sk, c.slot, att);
  const path = buildPath(verts, att);
  if (!path) return null;

  const n = c.bones.length;
  const tangents = c.rotateMode === 'tangent';
  const chainScale = c.rotateMode === 'chainScale';
  const count = tangents ? n : n + 1;
  const lengths = c.bones.map((b) => sk.bones[b].length * Math.hypot(pose.world[b].a, pose.world[b].b));
  const spaces = new Array(count).fill(0);
  const percentSpacing = c.spacingMode === 'percent';
  for (let i = 0; i < count - 1; i++) {
    const len = lengths[i];
    switch (c.spacingMode) {
      case 'percent':
      case 'fixed':
        spaces[i + 1] = state.spacing;
        break;
      case 'proportional':
        spaces[i + 1] = len;
        break;
      default: // length
        spaces[i + 1] = len < EPSILON ? 0 : len + state.spacing;
    }
  }
  if (c.spacingMode === 'proportional') {
    const sum = spaces.reduce((s, v) => s + v, 0);
    if (sum > EPSILON) for (let i = 1; i < count; i++) spaces[i] *= (path.length * (1 - Math.min(1, state.spacing))) / sum;
  }
  let position = state.position;
  if (c.positionMode === 'percent') position *= path.length;
  const points = [];
  let p = position;
  for (let i = 0; i < count; i++) {
    p += percentSpacing ? spaces[i] * path.length : spaces[i];
    points.push(path.at(p));
  }

  const desired = new Map();
  const reflect = (m) => (m.determinant() < 0 ? -1 : 1);
  for (let i = 0; i < n; i++) {
    const b = c.bones[i];
    const m = pose.world[b].clone();
    const [x, y, angle] = points[i];
    m.tx += (x - m.tx) * mixX;
    m.ty += (y - m.ty) * mixY;
    if (mixRotate > 0) {
      let r;
      if (tangents) {
        r = angle;
      } else {
        const [nx, ny] = points[i + 1];
        const dx = nx - m.tx;
        const dy = ny - m.ty;
        if (chainScale && lengths[i] >= EPSILON) {
          const s = (Math.hypot(dx, dy) / lengths[i] - 1) * mixRotate + 1;
          m.a *= s;
          m.b *= s;
        }
        r = Math.hypot(dx, dy) > EPSILON ? axisAngle(dx, dy) : angle;
      }
      r = wrapDegrees(r - axisAngle(m.a, m.b) + c.offsetRotation * reflect(m));
      rotateLinear(m, r * mixRotate);
      if (!tangents && !chainScale && c.offsetRotation === 0 && mixRotate === 1 && mixX === 1 && mixY === 1) {
        // Keep consecutive constrained bone tips joined when the path folds back on itself.
        points[i + 1][0] = m.tx + m.a * sk.bones[b].length;
        points[i + 1][1] = m.ty + m.b * sk.bones[b].length;
      }
    }
    desired.set(b, m);
  }
  return { world: desired };
}

/**
 * A path from world vertices laid out as [in-handle, point, out-handle] per path point. Returns
 * { length, at(distance) -> [x, y, tangent degrees] }.
 */
function buildPath(v, att) {
  const pointCount = Math.floor(v.length / 6);
  if (pointCount < 2 && !(att.closed && pointCount >= 1)) return null;
  const curves = [];
  const curveCount = att.closed ? pointCount : pointCount - 1;
  for (let i = 0; i < curveCount; i++) {
    const o = 6 * i;
    const next = att.closed && i === pointCount - 1 ? 0 : o + 6;
    curves.push([v[o + 2], v[o + 3], v[o + 4], v[o + 5], v[next], v[next + 1], v[next + 2], v[next + 3]]);
  }
  const SEGMENTS = 16;
  // Cumulative arc length table per curve (constant speed) or the stored lengths.
  const constantSpeed = att.constantSpeed || !att.lengths?.length;
  const tables = constantSpeed ? curves.map((cv) => {
    const t = [0];
    let [px, py] = [cv[0], cv[1]];
    for (let s = 1; s <= SEGMENTS; s++) {
      const u = s / SEGMENTS;
      const x = cubic(cv[0], cv[2], cv[4], cv[6], u);
      const y = cubic(cv[1], cv[3], cv[5], cv[7], u);
      t.push(t[s - 1] + Math.hypot(x - px, y - py));
      [px, py] = [x, y];
    }
    return t;
  }) : null;
  const ends = [];
  if (constantSpeed) {
    let sum = 0;
    for (const t of tables) ends.push((sum += t[SEGMENTS]));
  } else {
    for (let i = 0; i < curveCount; i++) ends.push(att.lengths[i] ?? ends[i - 1] ?? 0);
  }
  const length = ends[ends.length - 1] ?? 0;
  if (length < EPSILON) return null;

  const evaluate = (i, u) => {
    const cv = curves[i];
    const x = cubic(cv[0], cv[2], cv[4], cv[6], u);
    const y = cubic(cv[1], cv[3], cv[5], cv[7], u);
    // Derivative for the tangent.
    const d = (p0, p1, p2, p3) => 3 * (1 - u) * (1 - u) * (p1 - p0) + 6 * (1 - u) * u * (p2 - p1) + 3 * u * u * (p3 - p2);
    let dx = d(cv[0], cv[2], cv[4], cv[6]);
    let dy = d(cv[1], cv[3], cv[5], cv[7]);
    if (Math.hypot(dx, dy) < EPSILON) [dx, dy] = [cv[6] - cv[0], cv[7] - cv[1]];
    return [x, y, axisAngle(dx, dy)];
  };

  const at = (dist) => {
    if (att.closed) {
      dist %= length;
      if (dist < 0) dist += length;
    } else if (dist < 0) {
      const cv = curves[0];
      const ang = axisAngle(cv[2] - cv[0], cv[3] - cv[1]);
      return [cv[0] + Math.cos(ang * DEG) * dist, cv[1] + Math.sin(ang * DEG) * dist, ang];
    } else if (dist > length) {
      const cv = curves[curves.length - 1];
      const ang = axisAngle(cv[6] - cv[4], cv[7] - cv[5]);
      const over = dist - length;
      return [cv[6] + Math.cos(ang * DEG) * over, cv[7] + Math.sin(ang * DEG) * over, ang];
    }
    let i = 0;
    while (i < ends.length - 1 && dist > ends[i]) i++;
    const start = i > 0 ? ends[i - 1] : 0;
    const span = ends[i] - start;
    const f = span > EPSILON ? (dist - start) / span : 0;
    if (!constantSpeed) return evaluate(i, f);
    // Constant speed: invert the arc length table.
    const t = tables[i];
    const target = f * t[SEGMENTS];
    let s = 1;
    while (s < SEGMENTS && t[s] < target) s++;
    const segLen = t[s] - t[s - 1];
    const u = (s - 1 + (segLen > EPSILON ? (target - t[s - 1]) / segLen : 0)) / SEGMENTS;
    return evaluate(i, u);
  };
  return { length, at };
}
