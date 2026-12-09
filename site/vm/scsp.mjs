// SPDX-License-Identifier: MIT
// Direct binary SCSP -> Rigby Skeleton loader for CZN.
// Format offsets derived from MIT-licensed SCSPParser.cpp (see site/licenses/SCSPParser-ASSet-Ripper.txt).
// Zero JSON serialization, zero JSON.parse(), integer bone/slot/IK indexing, and lazy
// per-animation timeline decoding (only parses an animation when first played).

import { Skeleton, makeBone } from '../rigby/src/core/model.js?v=0.2.0';
import { Animation, emptyBoneTimeline, emptySlotTimeline, makeKey } from '../rigby/src/core/animation.js?v=0.2.0';
import { LINEAR, STEPPED } from '../rigby/src/core/curve.js?v=0.2.0';

const td = new TextDecoder('utf-8');
const TRANSFORM_MODES = ['normal', 'onlyTranslation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];
const BLEND_MODES = ['normal', 'additive', 'multiply', 'screen'];
const POS_MODES = ['fixed', 'percent'];
const SPACING_MODES = ['length', 'fixed', 'percent'];
const ROTATE_MODES = ['tangent', 'chain', 'chainScale'];
const INVALID_STR = 0xFFFFFFFF;
const WHITE = [1, 1, 1, 1];
const DEF_COLORS = {
  boundingbox: [0x60 / 255, 0xF0 / 255, 0, 1],
  path: [1, 0x7F / 255, 0, 1],
  point: [0xF1 / 255, 0xF1 / 255, 0, 1],
  clipping: [0xCE / 255, 0x3A / 255, 0x3A / 255, 1],
};
const BEZIER_STEP = 0.1;
const BEZIER_A = 3 * BEZIER_STEP * BEZIER_STEP;
const BEZIER_B = 6 * BEZIER_STEP * BEZIER_STEP * BEZIER_STEP;

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function quantByte(v) { return Math.round(clamp01(v) * 255) / 255; }

function readCurveLutOrBezier(dv, curvesPos, cc, frameIdx) {
  const start = frameIdx * 19;
  if (start + 19 > cc) return LINEAR;
  const off = curvesPos + start * 4;
  const kind = dv.getFloat32(off, true);
  if (kind === 1.0) return STEPPED;
  if (kind !== 2.0) return LINEAR;
  // Direct Spine 3.8 10-segment lookup table (9 interior (x, y) pairs -> ends at (1, 1))
  const lut = new Float32Array(18);
  for (let j = 0; j < 18; j++) lut[j] = dv.getFloat32(off + 4 + j * 4, true);
  return { lut };
}

function readCurveBezierQuad(dv, curvesPos, cc, frameIdx) {
  const start = frameIdx * 19;
  if (start + 19 > cc) return null;
  const off = curvesPos + start * 4;
  const kind = dv.getFloat32(off, true);
  if (kind === 1.0) return 'stepped';
  if (kind !== 2.0) return null;
  const x0 = dv.getFloat32(off + 4, true), y0 = dv.getFloat32(off + 8, true);
  const x1 = dv.getFloat32(off + 12, true), y1 = dv.getFloat32(off + 16, true);
  const x2 = dv.getFloat32(off + 20, true), y2 = dv.getFloat32(off + 24, true);
  const ddfx = x1 - 2 * x0, dddfx = x2 - 3 * x1 + 3 * x0;
  const ddfy = y1 - 2 * y0, dddfy = y2 - 3 * y1 + 3 * y0;
  const ux = (dddfx / BEZIER_B - 1) / 3, vx = (ddfx - dddfx) / (2 * BEZIER_A);
  const uy = (dddfy / BEZIER_B - 1) / 3, vy = (ddfy - dddfy) / (2 * BEZIER_A);
  return [clamp01(-vx - ux), clamp01(-vy - uy), clamp01(-vx - 2 * ux), clamp01(-vy - 2 * uy)];
}

function readCstr(u8, base, end, rel, cache) {
  if (rel === INVALID_STR) return '';
  const hit = cache.get(rel);
  if (hit !== undefined) return hit;
  const off = base + rel;
  if (off >= end) return '';
  let p = off;
  while (p < end && u8[p] !== 0) p++;
  const s = td.decode(u8.subarray(off, p));
  cache.set(rel, s);
  return s;
}

function skipU16F32Vec(dv, bufSize, pos, countOff = 0) {
  const dataOff = countOff + 2;
  if (pos + dataOff > bufSize) return bufSize;
  const n = dv.getUint16(pos + countOff, true);
  return pos + dataOff + Math.min(n, Math.floor((bufSize - (pos + dataOff)) / 4)) * 4;
}

function skipTimeline(dv, bufSize, pos, ttype, hdrVersion, slotCount) {
  if (ttype === 4) {
    pos = skipU16F32Vec(dv, bufSize, pos, 2);
    if (pos + 2 > bufSize) return bufSize;
    return Math.min(pos + 2 + dv.getUint16(pos, true) * 4, bufSize);
  }
  if (ttype === 6) {
    pos = skipU16F32Vec(dv, bufSize, skipU16F32Vec(dv, bufSize, pos, 2));
    if (pos + 2 > bufSize) return bufSize;
    const fvf = dv.getUint16(pos, true);
    pos += 2;
    for (let i = 0; i < fvf; i++) pos = skipU16F32Vec(dv, bufSize, pos);
    pos += 4; // att_off
    if (hdrVersion > 0x7530 && pos + 2 <= bufSize) pos += 2; // skin_idx
    return Math.min(pos, bufSize);
  }
  if (ttype === 7) {
    pos = skipU16F32Vec(dv, bufSize, pos);
    if (pos + 2 > bufSize) return bufSize;
    return Math.min(pos + 2 + dv.getUint16(pos, true) * 4, bufSize);
  }
  if (ttype === 8) {
    pos = skipU16F32Vec(dv, bufSize, pos);
    if (pos + 2 > bufSize) return bufSize;
    const groups = dv.getUint16(pos, true);
    pos += 2;
    for (let i = 0; i < groups; i++) {
      if (pos + 2 > bufSize) return bufSize;
      const c = dv.getUint16(pos, true);
      pos += 2 + (c === slotCount ? c * 4 : c * 8);
    }
    return Math.min(pos, bufSize);
  }
  if (ttype <= 3 || ttype === 5 || ttype >= 9) {
    return skipU16F32Vec(dv, bufSize, skipU16F32Vec(dv, bufSize, pos, 2));
  }
  return bufSize;
}

function decodeAnimationInto(anim, ctx, startPos, timelineCount) {
  const { u8, dv, bufSize, strBase, strEnd, strCache, hdrVersion,
          boneIdToPos, slotIdToPos, slotCount, skinNames,
          ikCount, transformNames, pathNames, attMeta, useLut } = ctx;
  const boneTlMap = new Map();
  const slotTlMap = new Map();
  const getBoneTl = (bPos) => {
    let tl = boneTlMap.get(bPos);
    if (!tl) { tl = emptyBoneTimeline(bPos); boneTlMap.set(bPos, tl); anim.bones.push(tl); }
    return tl;
  };
  const getSlotTl = (sPos) => {
    let tl = slotTlMap.get(sPos);
    if (!tl) { tl = emptySlotTimeline(sPos); slotTlMap.set(sPos, tl); anim.slots.push(tl); }
    return tl;
  };
  const readCurve = (curvesPos, cc, i) => {
    if (useLut) return readCurveLutOrBezier(dv, curvesPos, cc, i);
    const q = readCurveBezierQuad(dv, curvesPos, cc, i);
    if (q === 'stepped') return STEPPED;
    return q ? { bezier: q } : LINEAR;
  };

  let pos = startPos;
  let maxKeyTime = 0;
  const readCurveHeader = () => {
    if (pos + 4 > bufSize) return null;
    const idx = dv.getUint16(pos, true);
    const fcRaw = dv.getUint16(pos + 2, true);
    pos += 4;
    const fc = Math.min(fcRaw, Math.floor((bufSize - pos) / 4));
    const valsPos = pos;
    pos += fc * 4;
    if (pos + 2 > bufSize) return null;
    const ccRaw = dv.getUint16(pos, true);
    pos += 2;
    const cc = Math.min(ccRaw, Math.floor((bufSize - pos) / 4));
    const curvesPos = pos;
    pos += cc * 4;
    return { idx, fc, valsPos, cc, curvesPos };
  };

  for (let k = 0; k < timelineCount; k++) {
    if (pos + 2 > bufSize) break;
    const ttype = dv.getUint16(pos, true);
    pos += 2;

    if (ttype <= 3) {
      const hdr = readCurveHeader();
      if (!hdr) break;
      const { idx: boneIdx, fc, valsPos, cc, curvesPos } = hdr;

      const bPos = boneIdToPos.get(boneIdx);
      if (bPos === undefined) continue;
      const tl = getBoneTl(bPos);
      if (ttype === 0) {
        const n = (fc / 2) | 0;
        const arr = tl.rotate;
        for (let i = 0; i < n; i++) {
          const t = dv.getFloat32(valsPos + i * 8, true);
          const ang = dv.getFloat32(valsPos + i * 8 + 4, true);
          if (t > maxKeyTime) maxKeyTime = t;
          arr.push(makeKey(t, ang, readCurve(curvesPos, cc, i)));
        }
      } else {
        const n = (fc / 3) | 0;
        const arr = ttype === 1 ? tl.translate : (ttype === 2 ? tl.scale : tl.shear);
        for (let i = 0; i < n; i++) {
          const o = valsPos + i * 12;
          const t = dv.getFloat32(o, true);
          const x = dv.getFloat32(o + 4, true);
          const y = dv.getFloat32(o + 8, true);
          if (t > maxKeyTime) maxKeyTime = t;
          arr.push(makeKey(t, [x, y], readCurve(curvesPos, cc, i)));
        }
      }
    } else if (ttype === 4) {
      if (pos + 4 > bufSize) break;
      const slotIdx = dv.getUint16(pos, true);
      const fcRaw = dv.getUint16(pos + 2, true);
      pos += 4;
      const fc = Math.min(fcRaw, Math.floor((bufSize - pos) / 4));
      const timesPos = pos;
      pos += fc * 4;
      if (pos + 2 > bufSize) break;
      const nameCnt = dv.getUint16(pos, true);
      pos += 2;
      const namesPos = pos;
      const availNames = Math.min(nameCnt, Math.floor((bufSize - pos) / 4));
      pos += availNames * 4;

      const sPos = slotIdToPos.get(slotIdx);
      if (sPos === undefined) continue;
      const tl = getSlotTl(sPos);
      const count = Math.min(fc, availNames);
      for (let i = 0; i < count; i++) {
        const t = dv.getFloat32(timesPos + i * 4, true);
        const soff = dv.getUint32(namesPos + i * 4, true);
        const nm = readCstr(u8, strBase, strEnd, soff, strCache);
        if (t > maxKeyTime) maxKeyTime = t;
        tl.attachment.push(makeKey(t, nm || null, STEPPED));
      }
    } else if (ttype === 6) {
      const hdr = readCurveHeader();
      if (!hdr) break;
      const { idx: slotIdx, fc, valsPos, cc, curvesPos } = hdr;
      if (pos + 2 > bufSize) break;
      const fvf = dv.getUint16(pos, true);
      pos += 2;
      const fvOffsets = new Int32Array(fvf);
      const fvCounts = new Uint16Array(fvf);
      for (let i = 0; i < fvf; i++) {
        if (pos + 2 > bufSize) { fvCounts[i] = 0; continue; }
        const cntRaw = dv.getUint16(pos, true);
        pos += 2;
        const cnt = Math.min(cntRaw, Math.floor((bufSize - pos) / 4));
        fvOffsets[i] = pos;
        fvCounts[i] = cnt;
        pos += cnt * 4;
      }
      if (pos + 4 > bufSize) break;
      const attOff = dv.getUint32(pos, true);
      pos += 4;
      const attName = readCstr(u8, strBase, strEnd, attOff, strCache);
      let skinName = 'default';
      if (hdrVersion > 0x7530 && pos + 2 <= bufSize) {
        const sidx = dv.getUint16(pos, true);
        pos += 2;
        if (skinNames[sidx]) skinName = skinNames[sidx];
      }
      const sPos = slotIdToPos.get(slotIdx);
      if (sPos === undefined) continue;
      const meta = attMeta.get(`${skinName}\0${slotIdx}\0${attName}`);
      const isUnweighted = meta ? !meta.weighted : true;
      const setup = meta ? meta.setup : null;
      const n = Math.min(fc, fvf);
      const keys = new Array(n);
      for (let i = 0; i < n; i++) {
        const t = dv.getFloat32(valsPos + i * 4, true);
        if (t > maxKeyTime) maxKeyTime = t;
        const cnt = fvCounts[i];
        let offset = 0;
        let vertices = [];
        if (cnt > 0) {
          const fo = fvOffsets[i];
          const sub = isUnweighted && setup && setup.length === cnt;
          let start = 0;
          while (start < cnt) {
            const v = dv.getFloat32(fo + start * 4, true) - (sub ? setup[start] : 0);
            if (Math.abs(v) >= 1e-6) break;
            start++;
          }
          if (start < cnt) {
            let end = cnt - 1;
            while (end > start) {
              const v = dv.getFloat32(fo + end * 4, true) - (sub ? setup[end] : 0);
              if (Math.abs(v) >= 1e-6) break;
              end--;
            }
            const len = end - start + 1;
            vertices = new Array(len);
            for (let j = 0; j < len; j++) {
              vertices[j] = dv.getFloat32(fo + (start + j) * 4, true) - (sub ? setup[start + j] : 0);
            }
            offset = start;
          }
        }
        keys[i] = makeKey(t, { offset, vertices }, readCurve(curvesPos, cc, i));
      }
      // Merge into existing deform entry if duplicate skin/slot/att appears
      const skinKey = skinName === 'default' ? null : skinName;
      let existing = null;
      for (let d = 0; d < anim.deform.length; d++) {
        const entry = anim.deform[d];
        if (entry.skin === skinKey && entry.slot === sPos && entry.attachment === attName) { existing = entry; break; }
      }
      if (existing) existing.keys.push(...keys);
      else anim.deform.push({ skin: skinKey, slot: sPos, attachment: attName, keys });
    } else if (ttype === 7) {
      // Events timeline: consumed without emitting (matches SCSPParser.cpp)
      if (pos + 2 > bufSize) break;
      const fc = dv.getUint16(pos, true);
      pos += 2 + Math.min(fc, Math.floor((bufSize - (pos + 2)) / 4)) * 4;
      if (pos + 2 > bufSize) break;
      const evc = dv.getUint16(pos, true);
      pos += 2 + evc * 4;
    } else if (ttype === 8) {
      if (pos + 2 > bufSize) break;
      const fcRaw = dv.getUint16(pos, true);
      pos += 2;
      const fc = Math.min(fcRaw, Math.floor((bufSize - pos) / 4));
      const timesPos = pos;
      pos += fc * 4;
      if (pos + 2 > bufSize) break;
      const groups = dv.getUint16(pos, true);
      pos += 2;
      for (let i = 0; i < groups; i++) {
        if (pos + 2 > bufSize) break;
        const c = dv.getUint16(pos, true);
        pos += 2;
        const t = i < fc ? dv.getFloat32(timesPos + i * 4, true) : 0;
        if (t > maxKeyTime) maxKeyTime = t;
        const offsets = [];
        if (c === slotCount) {
          const orderPos = pos;
          pos += c * 4;
          if (pos > bufSize) break;
          // Invert permutation in O(slotCount) instead of O(slotCount^2)
          const inv = new Int32Array(slotCount).fill(-1);
          for (let p = 0; p < slotCount; p++) {
            const orig = dv.getUint32(orderPos + p * 4, true);
            if (orig < slotCount) inv[orig] = p;
          }
          for (let orig = 0; orig < slotCount; orig++) {
            const np = inv[orig];
            if (np !== -1 && np !== orig) {
              const sp = slotIdToPos.get(orig);
              if (sp !== undefined) offsets.push({ slot: sp, offset: np - orig });
            }
          }
        } else {
          for (let j = 0; j < c; j++) {
            if (pos + 8 > bufSize) break;
            const sidx = dv.getUint32(pos, true);
            const off = dv.getInt32(pos + 4, true);
            pos += 8;
            if (off !== 0) {
              const sp = slotIdToPos.get(sidx);
              if (sp !== undefined) offsets.push({ slot: sp, offset: off });
            }
          }
        }
        anim.drawOrder.push(makeKey(t, offsets.length ? offsets : null, STEPPED));
      }
    } else if (ttype === 5 || ttype === 9 || ttype === 10 || ttype >= 11) {
      const hdr = readCurveHeader();
      if (!hdr) break;
      const { idx, fc, valsPos, cc, curvesPos } = hdr;

      if (ttype === 5) {
        const sPos = slotIdToPos.get(idx);
        if (sPos === undefined) continue;
        const tl = getSlotTl(sPos);
        const n = (fc / 5) | 0;
        for (let i = 0; i < n; i++) {
          const o = valsPos + i * 20;
          const t = dv.getFloat32(o, true);
          if (t > maxKeyTime) maxKeyTime = t;
          tl.color.push(makeKey(t, [
            quantByte(dv.getFloat32(o + 4, true)),
            quantByte(dv.getFloat32(o + 8, true)),
            quantByte(dv.getFloat32(o + 12, true)),
            quantByte(dv.getFloat32(o + 16, true)),
          ], readCurve(curvesPos, cc, i)));
        }
      } else if (ttype === 9) {
        if (idx >= ikCount) continue;
        const n = (fc / 6) | 0;
        const keys = new Array(n);
        for (let i = 0; i < n; i++) {
          const o = valsPos + i * 24;
          const t = dv.getFloat32(o, true);
          if (t > maxKeyTime) maxKeyTime = t;
          const val = {
            mix: dv.getFloat32(o + 4, true),
            softness: dv.getFloat32(o + 8, true),
            bendPositive: dv.getFloat32(o + 12, true) >= 0,
            compress: dv.getFloat32(o + 16, true) !== 0,
            stretch: dv.getFloat32(o + 20, true) !== 0,
          };
          keys[i] = makeKey(t, val, readCurve(curvesPos, cc, i));
        }
        let existing = null;
        for (let j = 0; j < anim.ik.length; j++) if (anim.ik[j].constraint === idx) { existing = anim.ik[j]; break; }
        if (existing) existing.keys.push(...keys);
        else anim.ik.push({ constraint: idx, keys });
      } else if (ttype === 10) {
        const cname = transformNames[idx] || ('transform' + idx);
        const n = (fc / 5) | 0;
        const trMap = (anim.extra.transform ??= {});
        const arr = (trMap[cname] ??= []);
        for (let i = 0; i < n; i++) {
          const o = valsPos + i * 20;
          const t = dv.getFloat32(o, true);
          if (t > maxKeyTime) maxKeyTime = t;
          const fr = {
            time: t,
            rotateMix: dv.getFloat32(o + 4, true),
            translateMix: dv.getFloat32(o + 8, true),
            scaleMix: dv.getFloat32(o + 12, true),
            shearMix: dv.getFloat32(o + 16, true),
          };
          const q = readCurveBezierQuad(dv, curvesPos, cc, i);
          if (q === 'stepped') fr.curve = 'stepped';
          else if (q) { fr.curve = q[0]; fr.c2 = q[1]; fr.c3 = q[2]; fr.c4 = q[3]; }
          arr.push(fr);
        }
      } else if (ttype === 11 || ttype === 12 || ttype === 13) {
        const cname = pathNames[idx] || ('path' + idx);
        const pMap = (anim.extra.path ??= {});
        const pc = (pMap[cname] ??= {});
        if (ttype === 13) {
          const n = (fc / 3) | 0;
          const arr = new Array(n);
          for (let i = 0; i < n; i++) {
            const o = valsPos + i * 12;
            const t = dv.getFloat32(o, true);
            if (t > maxKeyTime) maxKeyTime = t;
            const fr = { time: t, rotateMix: dv.getFloat32(o + 4, true), translateMix: dv.getFloat32(o + 8, true) };
            const q = readCurveBezierQuad(dv, curvesPos, cc, i);
            if (q === 'stepped') fr.curve = 'stepped';
            else if (q) { fr.curve = q[0]; fr.c2 = q[1]; fr.c3 = q[2]; fr.c4 = q[3]; }
            arr[i] = fr;
          }
          pc.mix = arr;
        } else {
          const key = ttype === 11 ? 'position' : 'spacing';
          const n = (fc / 2) | 0;
          const arr = new Array(n);
          for (let i = 0; i < n; i++) {
            const o = valsPos + i * 8;
            const t = dv.getFloat32(o, true);
            if (t > maxKeyTime) maxKeyTime = t;
            const fr = { time: t, [key]: dv.getFloat32(o + 4, true) };
            const q = readCurveBezierQuad(dv, curvesPos, cc, i);
            if (q === 'stepped') fr.curve = 'stepped';
            else if (q) { fr.curve = q[0]; fr.c2 = q[1]; fr.c3 = q[2]; fr.c4 = q[3]; }
            arr[i] = fr;
          }
          pc[key] = arr;
        }
      } else if (ttype === 14) {
        const sPos = slotIdToPos.get(idx);
        if (sPos === undefined) continue;
        const tl = getSlotTl(sPos);
        const n = (fc / 8) | 0;
        for (let i = 0; i < n; i++) {
          const o = valsPos + i * 32;
          const t = dv.getFloat32(o, true);
          if (t > maxKeyTime) maxKeyTime = t;
          tl.rgba2.push(makeKey(t, [
            quantByte(dv.getFloat32(o + 4, true)),
            quantByte(dv.getFloat32(o + 8, true)),
            quantByte(dv.getFloat32(o + 12, true)),
            quantByte(dv.getFloat32(o + 16, true)),
            quantByte(dv.getFloat32(o + 20, true)),
            quantByte(dv.getFloat32(o + 24, true)),
            quantByte(dv.getFloat32(o + 28, true)),
          ], readCurve(curvesPos, cc, i)));
        }
      }
    } else {
      break;
    }
  }
  anim.duration = maxKeyTime;
}

function parseVertexAttachment(u8, dv, bufSize, pos, strBase, strEnd, strCache) {
  let wvl = 0, vpath = '';
  if (pos + 2 > bufSize) return { pos, bones: null, verts: [], wvl, vpath };
  const bcount = dv.getUint16(pos, true);
  pos += 2;
  let bones = null;
  if (bcount > 0) {
    const avail = Math.min(bcount, Math.floor((bufSize - pos) / 2));
    bones = new Int16Array(avail);
    for (let i = 0; i < avail; i++) { bones[i] = dv.getInt16(pos, true); pos += 2; }
  }
  if (pos + 2 > bufSize) return { pos, bones, verts: [], wvl, vpath };
  const vcount = dv.getUint16(pos, true);
  pos += 2;
  const availV = Math.min(vcount, Math.floor((bufSize - pos) / 4));
  const verts = new Float32Array(availV);
  for (let i = 0; i < availV; i++) { verts[i] = dv.getFloat32(pos, true); pos += 4; }
  if (pos + 8 <= bufSize) {
    wvl = dv.getUint32(pos, true);
    const poff = dv.getUint32(pos + 4, true);
    pos += 8;
    vpath = readCstr(u8, strBase, strEnd, poff, strCache);
  }
  return { pos, bones, verts, wvl, vpath };
}

function buildRigbyVertices(bones, verts, boneIdToPos, count) {
  if (!bones || bones.length === 0) {
    return { vertices: Array.from(verts), weights: null };
  }
  const weights = [];
  let bi = 0, vf = 0;
  while (bi < bones.length && weights.length < count) {
    const n = bones[bi++];
    const list = new Array(n);
    for (let k = 0; k < n; k++) {
      const bIdx = bones[bi++];
      const mapped = boneIdToPos.get(bIdx);
      list[k] = {
        bone: mapped !== undefined ? mapped : bIdx,
        x: verts[vf++],
        y: verts[vf++],
        weight: verts[vf++],
      };
    }
    weights.push(list);
  }
  return { vertices: null, weights };
}

/**
 * Decode a decompressed SCSP binary buffer directly into a Rigby `Skeleton`.
 * By default (`lazy: true`), only skeleton topology and animation offsets/durations are parsed
 * upfront; individual animation timelines decode on first call to `anim._ensure()` (or
 * `ensureScspAnimation(sk, index)`).
 */
export function readScspBinary(input, opts = {}) {
  const lazy = opts.lazy !== false;
  const useLut = opts.useLut !== false;
  const u8 = input instanceof Uint8Array
    ? input
    : (input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  const bufSize = u8.byteLength;
  if (bufSize < 0x6A) throw new Error('SCSP buffer too small: ' + bufSize);
  const dv = new DataView(u8.buffer, u8.byteOffset, bufSize);

  const strOff = dv.getUint32(0, true);
  const strLen = dv.getUint32(4, true);
  const strBase = strOff + 8;
  const strEnd = strBase + strLen;
  if (strBase > bufSize || strLen > bufSize - strBase) throw new Error('SCSP string table out of bounds');
  // Magic "scsp" at offset 8
  if (u8[8] !== 0x73 || u8[9] !== 0x63 || u8[10] !== 0x73 || u8[11] !== 0x70) {
    throw new Error('Invalid SCSP magic');
  }

  const strCache = new Map();
  const str = (rel) => readCstr(u8, strBase, strEnd, rel, strCache);

  const hdrVersion = dv.getUint32(0x08 + 0x04, true);
  const width = dv.getFloat32(0x08 + 0x0E, true);
  const height = dv.getFloat32(0x08 + 0x12, true);
  let version = str(dv.getUint32(0x08 + 0x4E, true));
  if (version.endsWith('.scsp')) version = version.slice(0, -5);

  const sk = new Skeleton();
  sk.bones = [];
  sk.name = opts.name || 'skeleton';
  sk.header = { version: version || '3.8.79', x: 0, y: 0 };
  if (width !== 0) sk.header.width = width;
  if (height !== 0) sk.header.height = height;

  let pos = 0x08 + 0x62;

  // 1. Bones
  const boneIdToPos = new Map();
  const boneNames = new Map();
  if (pos + 2 <= bufSize) {
    const count = dv.getUint16(pos, true);
    pos += 2;
    for (let i = 0; i < count; i++) {
      if (pos + 43 > bufSize) break;
      const index = dv.getInt16(pos, true);
      const nameRel = dv.getUint32(pos + 2, true);
      const parentId = dv.getInt16(pos + 6, true);
      const length = dv.getFloat32(pos + 8, true);
      const x = dv.getFloat32(pos + 12, true);
      const y = dv.getFloat32(pos + 16, true);
      const rot = dv.getFloat32(pos + 20, true);
      const sx = dv.getFloat32(pos + 24, true);
      const sy = dv.getFloat32(pos + 28, true);
      const shx = dv.getFloat32(pos + 32, true);
      const shy = dv.getFloat32(pos + 36, true);
      const tmode = dv.getUint16(pos + 40, true);
      const skinReq = u8[pos + 42] !== 0;
      pos += 43;
      const name = str(nameRel);
      if (!name) continue;
      const bPos = sk.bones.length;
      boneIdToPos.set(index, bPos);
      boneNames.set(index, name);
      const parentPos = parentId >= 0 ? (boneIdToPos.get(parentId) ?? null) : null;
      const b = makeBone(name, parentPos, { x, y, rotation: rot, scale_x: sx, scale_y: sy, shear_x: shx, shear_y: shy }, length);
      b.inherit = TRANSFORM_MODES[tmode] || 'normal';
      b.skinRequired = skinReq;
      b.color = null;
      sk.bones.push(b);
    }
  }

  // 2. IK constraints
  if (pos + 2 <= bufSize) {
    const count = dv.getUint16(pos, true);
    pos += 2;
    for (let i = 0; i < count; i++) {
      if (pos + 26 > bufSize) break;
      const name = str(dv.getUint32(pos, true)) || ('ik' + i);
      const order = dv.getUint32(pos + 4, true);
      const skinRequired = u8[pos + 8] !== 0;
      const bendDir = dv.getInt32(pos + 9, true);
      const compress = u8[pos + 13] !== 0;
      const mix = dv.getFloat32(pos + 14, true);
      const softness = dv.getFloat32(pos + 18, true);
      const stretch = u8[pos + 22] !== 0;
      const uniform = u8[pos + 23] !== 0;
      const tIdx = dv.getInt16(pos + 24, true);
      pos += 26;
      if (pos + 2 > bufSize) break;
      const nb = dv.getUint16(pos, true);
      pos += 2;
      const bones = [];
      for (let j = 0; j < nb; j++) {
        if (pos + 2 > bufSize) break;
        const bi = dv.getInt16(pos, true);
        pos += 2;
        const bp = boneIdToPos.get(bi);
        if (bp !== undefined) bones.push(bp);
      }
      sk.ik.push({
        name,
        order,
        skinRequired,
        bones,
        target: boneIdToPos.get(tIdx) ?? 0,
        mix,
        softness,
        bendPositive: bendDir >= 0,
        compress,
        stretch,
        uniform,
      });
    }
  }

  // 3. Slots
  const slotIdToPos = new Map();
  const slotNames = new Map();
  if (pos + 2 <= bufSize) {
    const count = dv.getUint16(pos, true);
    pos += 2;
    for (let i = 0; i < count; i++) {
      if (pos + 47 > bufSize) break;
      const slotIdx = dv.getInt16(pos, true);
      const name = str(dv.getUint32(pos + 2, true)) || ('slot' + slotIdx);
      const boneIdx = dv.getInt16(pos + 6, true);
      const cr = quantByte(dv.getFloat32(pos + 8, true));
      const cg = quantByte(dv.getFloat32(pos + 12, true));
      const cb = quantByte(dv.getFloat32(pos + 16, true));
      const ca = quantByte(dv.getFloat32(pos + 20, true));
      const dr = quantByte(dv.getFloat32(pos + 24, true));
      const dg = quantByte(dv.getFloat32(pos + 28, true));
      const db = quantByte(dv.getFloat32(pos + 32, true));
      // da at pos+36 ignored
      const hasDark = u8[pos + 40] !== 0;
      const attachName = str(dv.getUint32(pos + 41, true));
      const blendRaw = dv.getUint16(pos + 45, true);
      pos += 47;

      const sPos = sk.slots.length;
      slotIdToPos.set(slotIdx, sPos);
      slotNames.set(slotIdx, name);
      sk.slots.push({
        name,
        bone: boneIdToPos.get(boneIdx) ?? 0,
        attachments: [],
        attachment: attachName || null,
        color: [cr, cg, cb, ca],
        dark: hasDark ? [dr, dg, db] : null,
        blend: BLEND_MODES[blendRaw] || 'normal',
      });
    }
  }

  // 4. Transform constraints (kept in sk.extra.transform for Rigby constraints.js)
  const transformNames = [];
  if (pos + 2 <= bufSize) {
    const count = dv.getUint16(pos, true);
    pos += 2;
    if (count > 0) {
      const list = [];
      for (let i = 0; i < count; i++) {
        if (pos + 59 > bufSize) break;
        const name = str(dv.getUint32(pos, true)) || ('transform' + i);
        const order = dv.getUint32(pos + 4, true);
        const skin = u8[pos + 8] !== 0;
        const rotateMix = dv.getFloat32(pos + 9, true);
        const translateMix = dv.getFloat32(pos + 13, true);
        const scaleMix = dv.getFloat32(pos + 17, true);
        const shearMix = dv.getFloat32(pos + 21, true);
        const rotation = dv.getFloat32(pos + 25, true);
        const x = dv.getFloat32(pos + 29, true);
        const y = dv.getFloat32(pos + 33, true);
        const scaleX = dv.getFloat32(pos + 37, true);
        const scaleY = dv.getFloat32(pos + 41, true);
        const shearY = dv.getFloat32(pos + 45, true);
        // NOTE: 10 floats = 40 bytes; SCSPParser reads pos+44 guard (11*4) but actually advances 10*4=40!
        const relative = u8[pos + 49] !== 0;
        const local = u8[pos + 50] !== 0;
        const tgt = dv.getInt16(pos + 51, true);
        const bc = dv.getUint16(pos + 53, true);
        pos += 55;
        const blist = [];
        for (let j = 0; j < bc; j++) {
          if (pos + 2 > bufSize) break;
          const bi = dv.getInt16(pos, true);
          pos += 2;
          blist.push(boneNames.get(bi) || 'root');
        }
        transformNames[i] = name;
        list.push({
          name, order, skin,
          target: boneNames.get(tgt) || 'root',
          bones: blist,
          rotateMix, translateMix, scaleMix, shearMix,
          rotation, x, y, scaleX, scaleY, shearY,
          relative, local,
        });
      }
      if (list.length) sk.extra.transform = list;
    }
  }

  // 5. Path constraints (kept in sk.extra.path)
  const pathNames = [];
  if (pos + 2 <= bufSize) {
    const count = dv.getUint16(pos, true);
    pos += 2;
    if (count > 0) {
      const list = [];
      for (let i = 0; i < count; i++) {
        if (pos + 39 > bufSize) break;
        const name = str(dv.getUint32(pos, true)) || ('path' + i);
        const order = dv.getUint32(pos + 4, true);
        const skin = u8[pos + 8] !== 0;
        const pm = dv.getUint16(pos + 9, true);
        const sm = dv.getUint16(pos + 11, true);
        const rm = dv.getUint16(pos + 13, true);
        const rotation = dv.getFloat32(pos + 15, true);
        const position = dv.getFloat32(pos + 19, true);
        const spacing = dv.getFloat32(pos + 23, true);
        const rotateMix = dv.getFloat32(pos + 27, true);
        const translateMix = dv.getFloat32(pos + 31, true);
        const tgt = dv.getInt16(pos + 35, true);
        const bc = dv.getUint16(pos + 37, true);
        pos += 39;
        const blist = [];
        for (let j = 0; j < bc; j++) {
          if (pos + 2 > bufSize) break;
          const bi = dv.getInt16(pos, true);
          pos += 2;
          blist.push(boneNames.get(bi) || 'root');
        }
        pathNames[i] = name;
        list.push({
          name, order, skin,
          positionMode: POS_MODES[pm] || 'percent',
          spacingMode: SPACING_MODES[sm] || 'length',
          rotateMode: ROTATE_MODES[rm] || 'tangent',
          rotation, position, spacing, rotateMix, translateMix,
          target: slotNames.get(tgt) || 'slot0',
          bones: blist,
        });
      }
      if (list.length) sk.extra.path = list;
    }
  }

  // 6. Skins & attachments
  const skinNames = [];
  const attMeta = new Map();
  const linkedFixups = [];
  if (pos + 2 <= bufSize) {
    const skinCount = dv.getUint16(pos, true);
    pos += 2;
    for (let sidx = 0; sidx < skinCount; sidx++) {
      if (pos + 4 > bufSize) break;
      const skinName = str(dv.getUint32(pos, true)) || 'default';
      pos += 4;
      skinNames[sidx] = skinName;
      if (pos + 2 > bufSize) break;
      const bc = dv.getUint16(pos, true);
      pos += 2 + 2 * bc;
      if (pos + 2 > bufSize) break;
      const cc = dv.getUint16(pos, true);
      pos += 2 + 4 * cc;
      if (pos + 2 > bufSize) break;
      const ac = dv.getUint16(pos, true);
      pos += 2;

      const skinSlotMap = skinName === 'default' ? null : new Map();
      const skinSlotEntries = skinName === 'default' ? null : [];

      for (let a = 0; a < ac; a++) {
        if (pos + 12 > bufSize) break;
        const slotIdx = dv.getUint16(pos, true);
        const attName = str(dv.getUint32(pos + 2, true)) || ('att' + a);
        const atype = dv.getInt16(pos + 6, true);
        // pos+8..12: ctor_name unused
        pos += 12;

        let att = null;
        if (atype === 0) {
          // Region
          if (pos + 52 > bufSize) break;
          const x = dv.getFloat32(pos, true);
          const y = dv.getFloat32(pos + 4, true);
          const rot = dv.getFloat32(pos + 8, true);
          const sx = dv.getFloat32(pos + 12, true);
          const sy = dv.getFloat32(pos + 16, true);
          const w = dv.getFloat32(pos + 20, true);
          const h = dv.getFloat32(pos + 24, true);
          pos += 28 + 24; // 7 floats + 6 skipped floats
          if (pos + 2 > bufSize) break;
          const vc = dv.getUint16(pos, true);
          pos += 2 + 4 * vc;
          if (pos + 2 > bufSize) break;
          const uc = dv.getUint16(pos, true);
          pos += 2 + 4 * uc;
          if (pos + 20 > bufSize) break;
          const pth = str(dv.getUint32(pos, true));
          const cr = quantByte(dv.getFloat32(pos + 4, true));
          const cg = quantByte(dv.getFloat32(pos + 8, true));
          const cb = quantByte(dv.getFloat32(pos + 12, true));
          const ca = quantByte(dv.getFloat32(pos + 16, true));
          pos += 20;
          att = {
            name: attName,
            type: 'region',
            image: pth || attName,
            color: [cr, cg, cb, ca],
            offset: { x, y, rotation: rot, scale_x: sx, scale_y: sy, shear_x: 0, shear_y: 0 },
            width: w,
            height: h,
          };
        } else if (atype === 1) {
          // BoundingBox
          const va = parseVertexAttachment(u8, dv, bufSize, pos, strBase, strEnd, strCache);
          pos = va.pos;
          const weighted = !!(va.bones && va.bones.length > 0);
          attMeta.set(`${skinName}\0${slotIdx}\0${attName}`, { weighted, setup: weighted ? null : va.verts });
          const vcnt = va.wvl >>> 1;
          att = {
            name: attName,
            type: 'boundingbox',
            image: va.vpath || attName,
            color: DEF_COLORS.boundingbox.slice(),
            vertexCount: vcnt,
            ...buildRigbyVertices(va.bones, va.verts, boneIdToPos, vcnt),
          };
        } else if (atype === 2 || atype === 3) {
          // Mesh or LinkedMesh
          const va = parseVertexAttachment(u8, dv, bufSize, pos, strBase, strEnd, strCache);
          pos = va.pos;
          const weighted = !!(va.bones && va.bones.length > 0);
          attMeta.set(`${skinName}\0${slotIdx}\0${attName}`, { weighted, setup: weighted ? null : va.verts });
          pos += 24; // 6 skipped floats
          if (pos + 2 > bufSize) break;
          const uvc = dv.getUint16(pos, true);
          pos += 2 + Math.min(uvc, Math.floor((bufSize - (pos + 2)) / 4)) * 4;
          if (pos + 2 > bufSize) break;
          const ruvcRaw = dv.getUint16(pos, true);
          pos += 2;
          const ruvc = Math.min(ruvcRaw, Math.floor((bufSize - pos) / 4));
          const regionUVs = new Array(ruvc);
          for (let j = 0; j < ruvc; j++) { regionUVs[j] = dv.getFloat32(pos, true); pos += 4; }
          if (pos + 2 > bufSize) break;
          const tc = dv.getUint16(pos, true);
          pos += 2;
          const triangles = new Array(tc);
          for (let j = 0; j < tc; j++) { triangles[j] = dv.getUint16(pos, true); pos += 2; }
          if (pos + 2 > bufSize) break;
          const ec = dv.getUint16(pos, true);
          pos += 2;
          // Edges aren't needed for WebGL rendering; skip quickly
          pos += ec * 2;
          if (pos + 57 > bufSize) break;
          const mpath = str(dv.getUint32(pos, true)) || va.vpath;
          // pos+4..20: regionU, regionV, regionU2, regionV2 skipped
          const w = dv.getFloat32(pos + 20, true);
          const h = dv.getFloat32(pos + 24, true);
          // pos+28..44: cr, cg, cb, ca ignored (matches SCSPParser.cpp comment)
          const hull = dv.getUint32(pos + 44, true);
          // pos+48: regionRotate (1B), pos+49..53: _deg (4B)
          const parentName = str(dv.getUint32(pos + 53, true));
          pos += 57;

          if (atype === 3) {
            let tempSkinName = '';
            if (hdrVersion > 0x7530) {
              pos += 2;
            } else {
              pos += 2;
              tempSkinName = str(dv.getUint32(pos, true));
              pos += 4;
            }
            const skinIdx = dv.getInt16(pos, true);
            const deformFlag = u8[pos + 2] !== 0;
            pos += 3;
            att = {
              name: attName,
              type: 'linkedmesh',
              image: mpath || attName,
              color: WHITE.slice(),
              parent: parentName || attName,
              skin: hdrVersion > 0x7530 ? null : (tempSkinName || 'default'),
              deform: deformFlag,
              width: w,
              height: h,
            };
            if (hdrVersion > 0x7530) linkedFixups.push([att, skinIdx]);
          } else {
            pos += 5;
            att = {
              name: attName,
              type: 'mesh',
              image: mpath || attName,
              color: WHITE.slice(),
              uvs: regionUVs,
              triangles,
              hull,
              edges: null,
              width: w,
              height: h,
              ...buildRigbyVertices(va.bones, va.verts, boneIdToPos, ruvc >>> 1),
            };
          }
        } else if (atype === 4) {
          // Path
          const va = parseVertexAttachment(u8, dv, bufSize, pos, strBase, strEnd, strCache);
          pos = va.pos;
          const weighted = !!(va.bones && va.bones.length > 0);
          attMeta.set(`${skinName}\0${slotIdx}\0${attName}`, { weighted, setup: weighted ? null : va.verts });
          if (pos + 2 > bufSize) break;
          const cntRaw = dv.getUint16(pos, true);
          pos += 2;
          const cnt = Math.min(cntRaw, Math.floor((bufSize - pos) / 4));
          const lengths = new Array(cnt);
          for (let j = 0; j < cnt; j++) { lengths[j] = dv.getFloat32(pos, true); pos += 4; }
          const closed = u8[pos] !== 0;
          const constantSpeed = u8[pos + 1] !== 0;
          pos += 2;
          const vcnt = va.wvl >>> 1;
          att = {
            name: attName,
            type: 'path',
            image: va.vpath || attName,
            color: DEF_COLORS.path.slice(),
            vertexCount: vcnt,
            closed,
            constantSpeed,
            lengths,
            ...buildRigbyVertices(va.bones, va.verts, boneIdToPos, vcnt),
          };
        } else if (atype === 5) {
          // Point
          if (pos + 16 > bufSize) break;
          const x = dv.getFloat32(pos, true);
          const y = dv.getFloat32(pos + 4, true);
          const rotation = dv.getFloat32(pos + 8, true);
          pos += 16;
          att = {
            name: attName,
            type: 'point',
            image: attName,
            color: DEF_COLORS.point.slice(),
            offset: { x, y, rotation, scale_x: 1, scale_y: 1, shear_x: 0, shear_y: 0 },
          };
        } else if (atype === 6) {
          // Clipping
          const va = parseVertexAttachment(u8, dv, bufSize, pos, strBase, strEnd, strCache);
          pos = va.pos;
          const endSlotIdx = dv.getInt16(pos, true);
          pos += 2;
          const weighted = !!(va.bones && va.bones.length > 0);
          attMeta.set(`${skinName}\0${slotIdx}\0${attName}`, { weighted, setup: weighted ? null : va.verts });
          const vcnt = va.wvl >>> 1;
          att = {
            name: attName,
            type: 'clipping',
            image: va.vpath || attName,
            color: DEF_COLORS.clipping.slice(),
            vertexCount: vcnt,
            end: slotIdToPos.get(endSlotIdx) ?? null,
            ...buildRigbyVertices(va.bones, va.verts, boneIdToPos, vcnt),
          };
        }

        if (att) {
          const sPos = slotIdToPos.get(slotIdx);
          if (sPos !== undefined) {
            if (skinName === 'default') {
              const list = sk.slots[sPos].attachments;
              const dup = list.findIndex((x) => x.name === att.name);
              if (dup >= 0) list[dup] = att; else list.push(att);
            } else {
              let entry = skinSlotMap.get(sPos);
              if (!entry) { entry = { slot: sPos, attachments: [] }; skinSlotMap.set(sPos, entry); skinSlotEntries.push(entry); }
              const dup = entry.attachments.findIndex((x) => x.name === att.name);
              if (dup >= 0) entry.attachments[dup] = att; else entry.attachments.push(att);
            }
          }
        }
      }

      if (skinName !== 'default') {
        sk.skins.push({ name: skinName, slots: skinSlotEntries, bones: [], ik: [], color: null, extra: {} });
      }
    }
    for (const [att, sidx] of linkedFixups) {
      att.skin = skinNames[sidx] || 'default';
    }
  }

  // 7. Events
  if (pos + 2 <= bufSize) {
    const evCount = dv.getUint16(pos, true);
    pos += 2;
    for (let e = 0; e < evCount; e++) {
      if (pos + 28 > bufSize) break;
      const name = str(dv.getUint32(pos, true));
      const intVal = dv.getUint32(pos + 4, true);
      const floatVal = dv.getFloat32(pos + 8, true);
      const stringVal = str(dv.getUint32(pos + 12, true));
      const audioVal = str(dv.getUint32(pos + 16, true));
      const volume = dv.getFloat32(pos + 20, true);
      const balance = dv.getFloat32(pos + 24, true);
      pos += 28;
      if (name) {
        sk.events.push({ name, int: intVal, float: floatVal, string: stringVal, audio: audioVal, volume, balance });
      }
    }
  }

  // 8. Animations (indexed upfront, timelines lazily decoded on first play!)
  const slotCount = slotNames.size;
  const animCtx = {
    u8, dv, bufSize, strBase, strEnd, strCache, hdrVersion,
    boneIdToPos, slotIdToPos, slotCount, skinNames,
    ikCount: sk.ik.length, transformNames, pathNames, attMeta, useLut,
  };
  let pendingLazy = 0;
  if (pos + 2 <= bufSize) {
    const animCount = dv.getUint16(pos, true);
    pos += 2;
    const animByName = new Map();
    for (let ai = 0; ai < animCount; ai++) {
      if (pos + 10 > bufSize) break;
      const nameOff = dv.getUint32(pos, true);
      const duration = dv.getFloat32(pos + 4, true);
      const tlCount = dv.getUint16(pos + 8, true);
      pos += 10;
      const name = str(nameOff) || ('anim' + ai);
      const startPos = pos;

      // Skip past all timelines quickly to find next animation
      for (let k = 0; k < tlCount; k++) {
        if (pos + 2 > bufSize) break;
        const ttype = dv.getUint16(pos, true);
        pos += 2;
        pos = skipTimeline(dv, bufSize, pos, ttype, hdrVersion, slotCount);
      }

      const anim = new Animation(name, duration);
      if (lazy && tlCount > 0) {
        pendingLazy++;
        anim._ensure = () => {
          anim._ensure = null;
          decodeAnimationInto(anim, animCtx, startPos, tlCount);
          if (--pendingLazy === 0) {
            // Release raw SCSP ArrayBuffer reference once every animation is decoded
            animCtx.u8 = null;
            animCtx.dv = null;
            animCtx.attMeta = null;
            animCtx.strCache = null;
          }
          return anim;
        };
      } else {
        decodeAnimationInto(anim, animCtx, startPos, tlCount);
      }

      const dupIdx = animByName.get(name);
      if (dupIdx !== undefined) sk.animations[dupIdx] = anim;
      else { animByName.set(name, sk.animations.length); sk.animations.push(anim); }
    }
  }
  if (!lazy || pendingLazy === 0) {
    animCtx.u8 = null;
    animCtx.dv = null;
    animCtx.attMeta = null;
    animCtx.strCache = null;
  }

  return { skeleton: sk, warnings: [] };
}

export function ensureScspAnimation(rig, animOrIndex) {
  const anim = typeof animOrIndex === 'number' ? rig.animations[animOrIndex] : animOrIndex;
  if (anim && anim._ensure) anim._ensure();
  return anim;
}
