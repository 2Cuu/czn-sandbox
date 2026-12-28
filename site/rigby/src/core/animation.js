// SPDX-License-Identifier: MIT OR Apache-2.0
// Animations: keyframed timelines for bones, slots, attachments, constraints, draw order and events.
//
// Bone timeline values are relative to the setup pose: rotation, translation and shear are added,
// scale is multiplied. A key is { time, value, curve }; vector values are arrays.

import { LINEAR, ease } from './curve.js?v=0.3.6';
import { lerp } from './math.js?v=0.3.6';

/** Spine 3.8 bone timeline channels, in application order. */
export const BONE_CHANNELS = ['rotate', 'translate', 'scale', 'shear'];
/** Spine 3.8 slot timeline channels: attachment name, rgba, rgba2 (light rgba + dark rgb). */
export const SLOT_CHANNELS = ['attachment', 'color', 'rgba2'];

export function makeKey(time, value, curve = LINEAR) {
  return { time, value, curve };
}

function copyValue(v) {
  return Array.isArray(v) ? v.slice() : v;
}

function interpolate(a, b, t, curve) {
  if (typeof a === 'number') return lerp(a, b, ease(curve, t, 0));
  if (Array.isArray(a)) return a.map((v, i) => lerp(v, b[i], ease(curve, t, i)));
  return a; // names and other discrete values hold until the next key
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

/** Samples a sorted key list at `time`. Returns `undefined` for an empty list. */
export function sample(keys, time) {
  if (!keys || keys.length === 0) return undefined;
  if (time <= keys[0].time) return copyValue(keys[0].value);
  const next = upperBoundTime(keys, time);
  if (next >= keys.length) return copyValue(keys[keys.length - 1].value);
  const a = keys[next - 1];
  const b = keys[next];
  const span = b.time - a.time;
  const t = span > 0 ? (time - a.time) / span : 1;
  return interpolate(a.value, b.value, t, a.curve);
}

/** Samples component `c` of numeric keys at `time` (keys must not be empty). */
export function sampleComponent(keys, time, c = 0) {
  const k0 = keys[0];
  if (time <= k0.time) {
    const v0 = k0.value;
    return Array.isArray(v0) ? v0[c] : v0;
  }
  const next = upperBoundTime(keys, time);
  if (next >= keys.length) {
    const vl = keys[keys.length - 1].value;
    return Array.isArray(vl) ? vl[c] : vl;
  }
  const a = keys[next - 1];
  const b = keys[next];
  const span = b.time - a.time;
  const va = Array.isArray(a.value) ? a.value[c] : a.value;
  const vb = Array.isArray(b.value) ? b.value[c] : b.value;
  return va + (vb - va) * ease(a.curve, span > 0 ? (time - a.time) / span : 1, c);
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
