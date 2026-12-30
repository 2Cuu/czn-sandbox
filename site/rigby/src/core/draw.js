// SPDX-License-Identifier: MIT OR Apache-2.0
// Drawing a posed skeleton, without any graphics API: what every renderer needs (the WebGL renderer
// in src/webgl, and the engine runtimes that draw with their engine's renderer, such as Cocos
// Creator). It walks the draw order, applies clipping attachments, maps each image onto its atlas
// page and works out the two-color tint, then hands each piece to the renderer as triangles.
//
//   const lookup = atlasLookup(atlas, (page) => myTextureFor(page));      // image name -> entry
//   drawSkeletonGeometry(sk, pose, lookup, (texture, blend, positions, uvs, triangles, light, dark) => {
//     // positions: flat world [x, y, ...] (Y up); uvs: flat page UVs; triangles: vertex indices;
//     // light: [r, g, b, a] tint; dark: [r, g, b] dark tint or null; blend: normal / additive / multiply / screen
//   });

import { regionPlacement } from './atlas.js?v=0.5.0';
import { Clipper } from './clipping.js?v=0.5.0';
import { Affine } from './math.js?v=0.5.0';

export const QUAD = [0, 1, 2, 0, 2, 3];
const DEFAULT_TINT = Object.freeze([1, 1, 1, 1]);
const _tmpAff = new Affine();
const _tmpLight = [1, 1, 1, 1];
const _tmpUv = [0, 0];

/**
 * The texture entry of an atlas region: { tex, trim, map(u, v, out) }. `trim` is the packed part of
 * the image in image UVs; `map` turns image UVs into page UVs (trimming and rotation included).
 */
export function regionEntry(tex, r, pageWidth, pageHeight) {
  const p = regionPlacement(r);
  const ow = Math.max(1, p.originalWidth);
  const oh = Math.max(1, p.originalHeight);
  const { x: dx, y: dy, width: w, height: h } = p.dst;
  // Rotation: the page holds the packed image rotated by -rotate degrees about its center.
  const rad = (-p.rotate * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad) * 1e6) / 1e6;
  const sin = Math.round(Math.sin(rad) * 1e6) / 1e6;
  const cx = p.src.width / 2;
  const cy = p.src.height / 2;
  return {
    tex,
    trim: [dx / ow, dy / oh, (dx + w) / ow, (dy + h) / oh],
    map(u, v, out) {
      // Pixel in the packed image, clamped so UVs never reach neighbouring regions.
      const qx = Math.min(w, Math.max(0, u * ow - dx)) - w / 2;
      const qy = Math.min(h, Math.max(0, v * oh - dy)) - h / 2;
      out[0] = (p.src.x + cx + qx * cos - qy * sin) / pageWidth;
      out[1] = (p.src.y + cy + qx * sin + qy * cos) / pageHeight;
      return out;
    },
  };
}

/**
 * An image-name lookup for an atlas. `textureOf(page)` gives each page's texture (any object the
 * renderer understands; null skips the page) and may report its size as { width, height }.
 */
export function atlasLookup(atlas, textureOf) {
  const regions = new Map();
  for (const page of atlas.pages) {
    const tex = textureOf(page);
    if (!tex) continue;
    const pw = page.width || tex.width || 1;
    const ph = page.height || tex.height || 1;
    for (const r of page.regions) regions.set(r.index >= 0 ? `${r.name}${r.index}` : r.name, regionEntry(tex, r, pw, ph));
  }
  return (name) => regions.get(name) ?? null;
}

/**
 * Walks every visible region and mesh of a posed skeleton in draw order, masked by clipping
 * attachments, and calls `emit(tex, blend, positions, uvs, triangles, light, dark)` for each.
 * `tint` multiplies every color; `skip(slot, attachment)` leaves attachments out; `between(slot)` is
 * called as each slot's turn comes, before its attachment (a scene draws its actors there).
 */
export function drawSkeletonGeometry(sk, pose, lookup, emit, { tint = DEFAULT_TINT, skip = null, between = null } = {}) {
  let clipper = null;
  let clipEnd = null;
  const order = pose.drawOrder;
  const attNames = pose.attachment;
  const slots = sk.slots;
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi];
    const slot = slots[i];
    if (between) between(i);
    const att = (slot && attNames[i] != null) ? pose.slotAttachment(sk, i) : null;
    const type = att ? (att.type ?? 'region') : null;
    if (att && type === 'clipping' && (!skip || !skip(i, att))) {
      const cCache = pose._clipCache || (pose._clipCache = []);
      const cHit = cCache[i];
      const ep = pose.regionFrameEpoch;
      if (cHit && ep !== undefined && cHit.epoch === ep && cHit.att === att) {
        clipper = cHit.clipper;
      } else {
        const poly = pose.worldVertices(sk, i, att);
        if (cHit) {
          cHit.clipper.reset(poly);
          cHit.epoch = ep;
          cHit.att = att;
          clipper = cHit.clipper;
        } else {
          clipper = new Clipper(poly);
          cCache[i] = { epoch: ep, att, clipper };
        }
      }
      clipEnd = att.end === i ? null : (att.end ?? null); // ending at its own slot means: to the end
    } else if (att && (type === 'region' || type === 'mesh' || type === 'linkedmesh') && (!skip || !skip(i, att))) {
      attachmentGeometry(sk, pose, i, att, type, lookup, tint, clipper, _tmpUv, emit);
    }
    if (clipper && clipEnd === i) clipper = null;
  }
}

function attachmentGeometry(sk, pose, i, att, type, lookup, tint, clipper, uv, emit) {
  const source = type === 'region' ? att : sk.meshSource(i, att);
  if (!source) return;
  const target = type === 'mesh' ? source : att;
  const entry = lookup(target.image ?? target.name);
  if (!entry) return;
  const c = pose.color[i];
  const ac = att.color ?? DEFAULT_TINT;
  const light = _tmpLight;
  light[0] = c[0] * ac[0] * tint[0];
  light[1] = c[1] * ac[1] * tint[1];
  light[2] = c[2] * ac[2] * tint[2];
  light[3] = c[3] * ac[3] * tint[3];
  const dark = pose.dark[i];
  const blend = sk.slots[i].blend ?? 'normal';
  let positions;
  let uvs;
  let triangles;
  if (type === 'region') {
    const cache = pose.regionFrameCache;
    const hit = cache && cache[i];
    const sameMeta = hit && hit.att === att && hit.entry === entry;
    if (sameMeta && hit.epoch === pose.regionFrameEpoch) {
      positions = hit.positions; uvs = hit.uvs;
    } else {
      // The packed (trimmed) part of the image, as corners of the attachment quad.
      const m = pose.attachmentWorld(sk, i, att, _tmpAff);
      const tr = entry.trim;
      const u0 = tr[0], v0 = tr[1], u1 = tr[2], v1 = tr[3];
      const w = att.width, h = att.height;
      const hw = w * 0.5, hh = h * 0.5;
      const lx0 = -hw + u0 * w, lx1 = -hw + u1 * w;
      const ly0 = hh - v0 * h, ly1 = hh - v1 * h;
      const ma = m.a, mb = m.b, mc = m.c, md = m.d, mtx = m.tx, mty = m.ty;
      positions = (hit && hit.positions) ? hit.positions : new Float64Array(8);
      positions[0] = ma * lx0 + mc * ly0 + mtx; positions[1] = mb * lx0 + md * ly0 + mty;
      positions[2] = ma * lx1 + mc * ly0 + mtx; positions[3] = mb * lx1 + md * ly0 + mty;
      positions[4] = ma * lx1 + mc * ly1 + mtx; positions[5] = mb * lx1 + md * ly1 + mty;
      positions[6] = ma * lx0 + mc * ly1 + mtx; positions[7] = mb * lx0 + md * ly1 + mty;
      if (sameMeta && hit.uvs) {
        uvs = hit.uvs;
      } else {
        uvs = (hit && hit.uvs) ? hit.uvs : new Float64Array(8);
        entry.map(u0, v0, uv); uvs[0] = uv[0]; uvs[1] = uv[1];
        entry.map(u1, v0, uv); uvs[2] = uv[0]; uvs[3] = uv[1];
        entry.map(u1, v1, uv); uvs[4] = uv[0]; uvs[5] = uv[1];
        entry.map(u0, v1, uv); uvs[6] = uv[0]; uvs[7] = uv[1];
      }
      if (cache) {
        if (hit) { hit.epoch = pose.regionFrameEpoch; hit.att = att; hit.entry = entry; }
        else cache[i] = { epoch: pose.regionFrameEpoch, att, entry, positions, uvs };
      }
    }
    triangles = QUAD;
  } else {
    positions = pose.worldVertices(sk, i, att, null, source);
    const n = positions.length / 2;
    const slotUvCache = pose.meshUvCache;
    const slotHit = slotUvCache && slotUvCache[i];
    if (slotHit && slotHit.entry === entry && slotHit.source === source && slotHit.uvs.length === n * 2) {
      uvs = slotHit.uvs;
    } else {
      // App opt-in: atlas, topology and attachment UVs are immutable during a battle.
      const uvCache = pose.cacheMeshUvs;
      let bySource = uvCache && uvCache.get(entry);
      uvs = bySource && bySource.get(source);
      if (!uvs || uvs.length !== n * 2) {
        uvs = new Float64Array(n * 2);
        const sUvs = source.uvs;
        for (let k = 0; k < n; k++) {
          entry.map(sUvs[2 * k], sUvs[2 * k + 1], uv);
          uvs[2 * k] = uv[0];
          uvs[2 * k + 1] = uv[1];
        }
        if (uvCache) { if (!bySource) uvCache.set(entry, (bySource = new WeakMap())); bySource.set(source, uvs); }
      }
      if (slotUvCache) slotUvCache[i] = { entry, source, uvs };
    }
    triangles = source.triangles;
  }
  if (clipper) clipper.clip(positions, uvs, triangles, (p, t, tri) => emit(entry.tex, blend, p, t, tri, light, dark));
  else emit(entry.tex, blend, positions, uvs, triangles, light, dark);
}
