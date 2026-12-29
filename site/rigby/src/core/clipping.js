// SPDX-License-Identifier: MIT OR Apache-2.0
// Clipping attachments: a polygon that masks the slots drawn after it (up to its end slot).
// The polygon is split into triangles (it may be concave) and each drawn triangle is clipped
// against each of them, interpolating UVs.

/** Signed area of a flat [x, y, ...] polygon (positive when counter-clockwise, Y up). */
function signedArea(p) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i += 2) {
    const j = i + 2 < n ? i + 2 : 0;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

/** Ear-clipping triangulation of a simple polygon; returns counter-clockwise triangles. */
export function triangulate(polygon) {
  const n = polygon.length;
  let p = polygon;
  if (signedArea(p) < 0) {
    const r = new Float64Array(n);
    for (let i = n - 2, j = 0; i >= 0; i -= 2, j += 2) {
      r[j] = p[i];
      r[j + 1] = p[i + 1];
    }
    p = r;
  }
  const vn = n >> 1;
  const idx = new Array(vn);
  for (let i = 0; i < vn; i++) idx[i] = i;
  const out = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    const m = idx.length;
    for (let k = 0; k < m; k++) {
      const a = idx[k === 0 ? m - 1 : k - 1];
      const b = idx[k];
      const c = idx[k + 1 === m ? 0 : k + 1];
      const ax = p[2 * a], ay = p[2 * a + 1];
      const bx = p[2 * b], by = p[2 * b + 1];
      const cx = p[2 * c], cy = p[2 * c + 1];
      if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) <= 0) continue; // reflex or degenerate corner
      let hasInside = false;
      for (let j = 0; j < m; j++) {
        const q = idx[j];
        if (q === a || q === b || q === c) continue;
        const qx = p[2 * q], qy = p[2 * q + 1];
        if ((bx - ax) * (qy - ay) - (by - ay) * (qx - ax) >= 0 &&
            (cx - bx) * (qy - by) - (cy - by) * (qx - bx) >= 0 &&
            (ax - cx) * (qy - cy) - (ay - cy) * (qx - cx) >= 0) {
          hasInside = true;
          break;
        }
      }
      if (hasInside) continue;
      out.push(ax, ay, bx, by, cx, cy);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // self-intersecting input: keep what we have
  }
  if (idx.length === 3) {
    const a = idx[0], b = idx[1], c = idx[2];
    out.push(p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1], p[2 * c], p[2 * c + 1]);
  }
  return out;
}

// Reusable ping-pong buffers for Sutherland-Hodgman clipping (convex 3-gon x 3-gon <= 6 verts = 24 floats).
const _clipA = new Float64Array(64);
const _clipB = new Float64Array(64);

/**
 * Clips a convex polygon in `_clipA[0..inCount*4)` against a counter-clockwise triangle stored at
 * `tris[triOff..triOff+5]`. Returns `{ buf, count }` with clipped `[x, y, u, v, ...]` vertices.
 */
function clipConvexFlat(inCount, tris, triOff) {
  let src = _clipA;
  let dst = _clipB;
  let count = inCount;
  for (let e = 0; e < 3 && count > 0; e++) {
    const ax = tris[triOff + e * 2];
    const ay = tris[triOff + e * 2 + 1];
    const ne = e === 2 ? 0 : e + 1;
    const ex = tris[triOff + ne * 2] - ax;
    const ey = tris[triOff + ne * 2 + 1] - ay;
    let outCount = 0;
    for (let i = 0; i < count; i++) {
      const pi = i * 4;
      const qi = (i + 1 === count ? 0 : i + 1) * 4;
      const px = src[pi], py = src[pi + 1];
      const qx = src[qi], qy = src[qi + 1];
      const sp = ex * (py - ay) - ey * (px - ax);
      const sq = ex * (qy - ay) - ey * (qx - ax);
      if (sp >= 0) {
        const oi = outCount * 4;
        dst[oi] = px; dst[oi + 1] = py; dst[oi + 2] = src[pi + 2]; dst[oi + 3] = src[pi + 3];
        outCount++;
      }
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        const oi = outCount * 4;
        dst[oi] = px + (qx - px) * t;
        dst[oi + 1] = py + (qy - py) * t;
        dst[oi + 2] = src[pi + 2] + (src[qi + 2] - src[pi + 2]) * t;
        dst[oi + 3] = src[pi + 3] + (src[qi + 3] - src[pi + 3]) * t;
        outCount++;
      }
    }
    const tmp = src; src = dst; dst = tmp;
    count = outCount;
  }
  return count === 0 ? 0 : (src === _clipA ? count : -count);
}

/** An active clipping region: flat triangles `[x0,y0,x1,y1,x2,y2,...]` in world space. */
export class Clipper {
  /** @param {ArrayLike<number>} polygon world vertices [x, y, ...] */
  constructor(polygon) {
    this.triangles = triangulate(polygon);
    this._outP = new Float64Array(256);
    this._outUv = new Float64Array(256);
    this._outT = new Int32Array(256);
  }

  /** Rebuilds clip triangles in-place for a new polygon without reallocating output buffers. */
  reset(polygon) {
    this.triangles = triangulate(polygon);
  }

  /**
   * Clips a triangle mesh. `positions` and `uvs` are flat [x, y, ...] / [u, v, ...] arrays,
   * `triangles` vertex indices. Calls `emit(positions, uvs, triangles)` with the clipped mesh.
   */
  clip(positions, uvs, triangles, emit) {
    const tris = this.triangles;
    const trisLen = tris.length;
    if (!trisLen) return;
    let outP = this._outP;
    let outUv = this._outUv;
    let outT = this._outT;
    let pLen = 0;
    let tLen = 0;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const i0 = triangles[t] * 2, i1 = triangles[t + 1] * 2, i2 = triangles[t + 2] * 2;
      const x0 = positions[i0], y0 = positions[i0 + 1];
      let x1 = positions[i1], y1 = positions[i1 + 1];
      let x2 = positions[i2], y2 = positions[i2 + 1];
      let u1 = uvs[i1], v1 = uvs[i1 + 1];
      let u2 = uvs[i2], v2 = uvs[i2 + 1];
      // Work in counter-clockwise order so "inside" is on the left of every edge.
      if ((x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0) < 0) {
        const tx = x1, ty = y1, tu = u1, tv = v1;
        x1 = x2; y1 = y2; u1 = u2; v1 = v2;
        x2 = tx; y2 = ty; u2 = tu; v2 = tv;
      }
      for (let ci = 0; ci < trisLen; ci += 6) {
        _clipA[0] = x0; _clipA[1] = y0; _clipA[2] = uvs[i0]; _clipA[3] = uvs[i0 + 1];
        _clipA[4] = x1; _clipA[5] = y1; _clipA[6] = u1; _clipA[7] = v1;
        _clipA[8] = x2; _clipA[9] = y2; _clipA[10] = u2; _clipA[11] = v2;
        const res = clipConvexFlat(3, tris, ci);
        const count = res < 0 ? -res : res;
        if (count < 3) continue;
        const poly = res < 0 ? _clipB : _clipA;
        const needP = pLen + count * 2;
        if (needP > outP.length) {
          let cap = outP.length;
          while (cap < needP) cap *= 2;
          const np = new Float64Array(cap), nu = new Float64Array(cap);
          np.set(outP.subarray(0, pLen)); nu.set(outUv.subarray(0, pLen));
          outP = this._outP = np; outUv = this._outUv = nu;
        }
        const needT = tLen + (count - 2) * 3;
        if (needT > outT.length) {
          let cap = outT.length;
          while (cap < needT) cap *= 2;
          const nt = new Int32Array(cap);
          nt.set(outT.subarray(0, tLen));
          outT = this._outT = nt;
        }
        const base = pLen >> 1;
        for (let k = 0; k < count; k++) {
          const pk = k * 4;
          outP[pLen] = poly[pk]; outP[pLen + 1] = poly[pk + 1];
          outUv[pLen] = poly[pk + 2]; outUv[pLen + 1] = poly[pk + 3];
          pLen += 2;
        }
        for (let k = 1; k + 1 < count; k++) {
          outT[tLen] = base; outT[tLen + 1] = base + k; outT[tLen + 2] = base + k + 1;
          tLen += 3;
        }
      }
    }
    if (tLen) emit(outP.subarray(0, pLen), outUv.subarray(0, pLen), outT.subarray(0, tLen));
  }
}
