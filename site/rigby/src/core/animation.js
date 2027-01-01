// SPDX-License-Identifier: MIT OR Apache-2.0
// Animations: keyframed timelines for bones, slots, attachments, constraints, draw order and events.
//
// Bone timeline values are relative to the setup pose: rotation, translation and shear are added,
// scale is multiplied. A key is { time, value, curve }; vector values are arrays.

import { LINEAR, ease } from './curve.js?v=0.5.2';

export function makeKey(time, value, curve = LINEAR) {
  return { time, value, curve };
}

function upperBoundTime(keys, time) {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Samples 2D vector keys into `out[0..1]` with a single binary search and curve lookup. */
export function samplePair(keys, time, out) {
  const k0 = keys[0];
  if (time <= k0.time) {
    const v0 = k0.value;
    out[0] = v0[0];
    out[1] = v0[1];
    return out;
  }
  const next = upperBoundTime(keys, time);
  if (next >= keys.length) {
    const vl = keys[keys.length - 1].value;
    out[0] = vl[0];
    out[1] = vl[1];
    return out;
  }
  const a = keys[next - 1];
  const b = keys[next];
  const span = b.time - a.time;
  const e = ease(a.curve, span > 0 ? (time - a.time) / span : 1);
  const va = a.value;
  const vb = b.value;
  out[0] = va[0] + (vb[0] - va[0]) * e;
  out[1] = va[1] + (vb[1] - va[1]) * e;
  return out;
}

/** Samples an `n`-component numeric array key list into `out[0..n-1]` without allocating. */
export function sampleInto(keys, time, out, n) {
  const k0 = keys[0];
  if (time <= k0.time) {
    const v0 = k0.value;
    for (let j = 0; j < n; j++) out[j] = v0[j];
    return out;
  }
  const next = upperBoundTime(keys, time);
  if (next >= keys.length) {
    const vl = keys[keys.length - 1].value;
    for (let j = 0; j < n; j++) out[j] = vl[j];
    return out;
  }
  const a = keys[next - 1];
  const b = keys[next];
  const span = b.time - a.time;
  const e = ease(a.curve, span > 0 ? (time - a.time) / span : 1);
  const va = a.value;
  const vb = b.value;
  for (let j = 0; j < n; j++) out[j] = va[j] + (vb[j] - va[j]) * e;
  return out;
}

/** Index of the last key at or before `time`, or -1. */
export function keyIndexAt(keys, time) {
  return upperBoundTime(keys, time) - 1;
}

export function emptyBoneTimeline(bone) {
  return { bone, rotate: [], translate: [], scale: [], shear: [] };
}

export function emptySlotTimeline(slot) {
  return { slot, attachment: [], color: [], rgba2: [] };
}

export class Animation {
  constructor(name = '', duration = 0) {
    this.name = name;
    this.duration = duration;
    /** Bone timelines: { bone, rotate, translate, scale, shear }. */
    this.bones = [];
    /** Slot timelines: { slot, attachment, color, rgba2 }. */
    this.slots = [];
    /**
     * Mesh deformation: { skin (name or null for the default skin), slot, attachment, keys }.
     * Key values are { offset, vertices }: deltas added to the setup vertices from `offset` on.
     */
    this.deform = [];
    /** Draw order keys; values are [{ slot, offset }] relative to setup order, or null for setup order. */
    this.drawOrder = [];
    /** Event keys: { time, name, int?, float?, string?, volume?, balance? }. */
    this.events = [];
    /** IK constraint timelines: { constraint, keys } with values { mix, softness, bendPositive, compress, stretch }. */
    this.ik = [];
    /** Constraint timelines (transform / path). */
    this.extra = {};
  }
}
