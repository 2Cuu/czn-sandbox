// Pure-JS SSRA v4 archive reader (`manifest.ssra` + `chunks/*.ssrc`) for browsers & Node.
// Reads only the exact byte ranges needed via File.slice() — never loads multi-GB chunks into RAM.
// Uses bulk UTF-8 string block decode + a compact flat Uint32Array metadata table (~2.3 MB for 95k entries).

const HEADER_SIZE = 64;
const CHUNK_SIZE = 32;
const FILE_SIZE = 40;
const DELETED = 1;
const META_STRIDE = 6; // [offLo, offHi, stored, length, group, flags(bit0=compressed, bit1=encrypted)]
const td = new TextDecoder("utf-8");

function readCStr(u8, off) {
  let end = off;
  while (end < u8.length && u8[end] !== 0) end++;
  return td.decode(u8.subarray(off, end));
}

function makeEntriesView(pathIndex, meta) {
  const materialize = (path, idx) => {
    const b = idx * META_STRIDE;
    const offset = meta[b + 1] * 0x100000000 + meta[b];
    const flags = meta[b + 5];
    return {
      path,
      group: meta[b + 4],
      offset,
      stored: meta[b + 2],
      length: meta[b + 3],
      compressed: (flags & 1) !== 0,
      encrypted: (flags & 2) !== 0,
    };
  };
  return {
    get size() { return pathIndex.size; },
    has(path) { return pathIndex.has(path); },
    get(path) {
      const idx = pathIndex.get(path);
      return idx === undefined ? undefined : materialize(path, idx);
    },
    keys() { return pathIndex.keys(); },
    *values() {
      for (const [path, idx] of pathIndex) yield materialize(path, idx);
    },
    *[Symbol.iterator]() {
      for (const [path, idx] of pathIndex) yield [path, materialize(path, idx)];
    },
    forEach(cb, thisArg) {
      for (const [path, idx] of pathIndex) cb.call(thisArg, materialize(path, idx), path, this);
    },
  };
}

export class SSRAArchive {
  constructor({ manifestBytes, chunkFiles, zstdDecompress }) {
    this.zstdDecompress = zstdDecompress;
    const dv = new DataView(manifestBytes.buffer, manifestBytes.byteOffset, manifestBytes.byteLength);
    if (manifestBytes.length < HEADER_SIZE) throw new Error("manifest.ssra too short");
    const magic = td.decode(manifestBytes.subarray(0, 4));
    if (magic !== "SSRA") throw new Error(`Bad manifest.ssra magic: ${magic}`);
    const version = dv.getUint32(4, true);
    if (version !== 4) throw new Error(`Unsupported SSRA version: ${version}`);
    this.build = dv.getUint32(8, true);
    const chunkCount = dv.getUint32(12, true);
    const fileCount = dv.getUint32(16, true);
    const strOff = Number(dv.getBigUint64(24, true));
    const strSize = Number(dv.getBigUint64(32, true));
    const chunkOff = Number(dv.getBigUint64(40, true));
    const fileOff = Number(dv.getBigUint64(48, true));

    const strings = manifestBytes.subarray(strOff, strOff + strSize);
    this.groups = this._parseGroups(manifestBytes, dv, strOff + strSize);
    this.streams = this._parseStreams(dv, chunkOff, chunkCount, chunkFiles);

    // Bulk-decode the entire string table in 1 call (~0.33 ms).
    // In UTF-8, decoded UTF-16 length === byte length if and only if every byte is 7-bit ASCII,
    // making byte offsets exact JS string indices; non-ASCII manifests safely fall back to readCStr.
    const strBlock = td.decode(strings);
    const isAscii = strBlock.length === strings.length;

    const pathIndex = new Map();
    const meta = new Uint32Array(fileCount * META_STRIDE);
    let count = 0;

    for (let i = 0; i < fileCount; i++) {
      const p = fileOff + i * FILE_SIZE;
      const flags = dv.getUint32(p + 36, true);
      if (flags & DELETED) continue;
      const offLo = dv.getUint32(p + 8, true);
      const offHi = dv.getUint32(p + 12, true);
      const stored = dv.getUint32(p + 16, true);
      const length = dv.getUint32(p + 20, true);
      const nameOff = dv.getUint32(p + 28, true);
      const compressed = dv.getUint8(p + 32) !== 0 ? 1 : 0;
      const encrypted = dv.getUint8(p + 33) !== 0 ? 2 : 0;
      const group = dv.getUint16(p + 34, true);
      let path;
      if (isAscii) {
        const end = strBlock.indexOf("\0", nameOff);
        path = end >= 0 ? strBlock.slice(nameOff, end) : strBlock.slice(nameOff);
      } else {
        path = readCStr(strings, nameOff);
      }
      if (path.includes("\\") || path.charCodeAt(0) === 47 || path.charCodeAt(path.length - 1) === 47) {
        path = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      }
      const existing = pathIndex.get(path);
      const idx = existing !== undefined ? existing : count++;
      if (existing === undefined) pathIndex.set(path, idx);
      const b = idx * META_STRIDE;
      meta[b] = offLo;
      meta[b + 1] = offHi;
      meta[b + 2] = stored;
      meta[b + 3] = length;
      meta[b + 4] = group;
      meta[b + 5] = compressed | encrypted;
    }

    this._pathIndex = pathIndex;
    this._meta = count === fileCount ? meta : meta.slice(0, count * META_STRIDE);
    this.entries = makeEntriesView(this._pathIndex, this._meta);
    this._spanCache = null;
    this.slowIo = false;
  }

  _lookupSpan(file, lo, hi) {
    const list = this._spanCache && this._spanCache.get(file);
    if (!list) return null;
    let a = 0, b = list.length - 1;
    while (a <= b) {
      const mid = (a + b) >>> 1;
      const s = list[mid];
      if (lo < s.lo) b = mid - 1;
      else if (lo >= s.hi) a = mid + 1;
      else return hi <= s.hi ? s.u8.subarray(lo - s.lo, hi - s.lo) : null;
    }
    return null;
  }

  async detectSlowIo(sampleMs = 0) {
    if (this.slowIo) return true;
    if (sampleMs < 40) return false;
    let probeFile = null;
    for (const spans of this.streams.values()) {
      for (const sp of spans) {
        if (sp.file && sp.file.size >= 64) { probeFile = sp.file; break; }
      }
      if (probeFile) break;
    }
    if (!probeFile) return false;
    const t0 = performance.now();
    await probeFile.slice(0, 16).arrayBuffer();
    if (performance.now() - t0 >= 40) {
      this.slowIo = true;
      return true;
    }
    return false;
  }

  async warmSpans(specs, { maxGap = 262144, concurrency = 12 } = {}) {
    if (!Array.isArray(specs) || !specs.length) return;
    const byFile = new Map();
    const meta = this._meta;
    for (const [path, idx] of this._pathIndex) {
      let matched = false;
      for (let i = 0; i < specs.length; i++) {
        const [pfx, suf] = specs[i];
        if (pfx && !path.startsWith(pfx)) continue;
        if (suf && !path.endsWith(suf)) continue;
        matched = true;
        break;
      }
      if (!matched) continue;
      const b = idx * META_STRIDE;
      if ((meta[b + 5] & 2) !== 0) continue;
      const group = meta[b + 4];
      if (!this.streams.has(group)) continue;
      const offset = meta[b + 1] * 0x100000000 + meta[b];
      const want = (meta[b + 5] & 1) !== 0 ? meta[b + 2] : meta[b + 3];
      if (want <= 0) continue;
      for (const [file, lo, hi] of this._spanSlices(group, offset, offset + want, path)) {
        if (this._spanCache && this._lookupSpan(file, lo, hi)) continue;
        let arr = byFile.get(file);
        if (!arr) { arr = []; byFile.set(file, arr); }
        arr.push([lo, hi]);
      }
    }
    const jobs = [];
    for (const [file, ranges] of byFile) {
      if (!ranges.length) continue;
      ranges.sort((a, b) => a[0] - b[0]);
      let cLo = ranges[0][0], cHi = ranges[0][1];
      for (let i = 1; i < ranges.length; i++) {
        const [lo, hi] = ranges[i];
        if (lo - cHi <= maxGap) {
          if (hi > cHi) cHi = hi;
        } else {
          jobs.push([file, cLo, cHi]);
          cLo = lo; cHi = hi;
        }
      }
      jobs.push([file, cLo, cHi]);
    }
    if (!jobs.length) return;
    if (!this._spanCache) this._spanCache = new Map();
    let nextIdx = 0;
    const nWorkers = Math.min(Math.max(1, concurrency), jobs.length);
    await Promise.all(Array.from({ length: nWorkers }, async () => {
      while (nextIdx < jobs.length) {
        const [file, lo, hi] = jobs[nextIdx++];
        const u8 = new Uint8Array(await file.slice(lo, hi).arrayBuffer());
        let list = this._spanCache.get(file);
        if (!list) { list = []; this._spanCache.set(file, list); }
        list.push({ lo, hi, u8 });
        if (list.length > 1 && list[list.length - 2].lo > lo) list.sort((a, b) => a.lo - b.lo);
      }
    }));
  }

  clearSpanCache() {
    this._spanCache = null;
  }

  _parseGroups(u8, dv, at) {
    const magic = td.decode(u8.subarray(at, at + 4));
    if (magic !== "GRPS") throw new Error("Missing GRPS table in manifest.ssra");
    const count = dv.getUint32(at + 4, true);
    const namesBase = at + 16 + count * 24;
    const out = new Map();
    for (let i = 0; i < count; i++) {
      const p = at + 16 + i * 24;
      const idx = dv.getUint16(p, true);
      const nameOff = dv.getUint32(p + 4, true);
      out.set(idx, readCStr(u8, namesBase + nameOff));
    }
    return out;
  }

  _parseStreams(dv, at, count, chunkFiles) {
    const bySize = new Map();
    for (const f of chunkFiles) {
      let arr = bySize.get(f.size);
      if (!arr) { arr = []; bySize.set(f.size, arr); }
      arr.push(f);
    }
    const laid = new Map();
    for (let i = 0; i < count; i++) {
      const p = at + i * CHUNK_SIZE;
      const cid = dv.getUint32(p, true);
      const group = dv.getUint16(p + 4, true);
      const length = Number(dv.getBigUint64(p + 8, true));
      const stored = Number(dv.getBigUint64(p + 16, true));
      const files = bySize.get(stored) || [];
      let picked = files.length === 1 ? files[0] : null;
      if (files.length > 1) {
        const gname = this.groups.get(group) || "";
        let cand = gname ? files.filter((f) => f.name.startsWith(`${gname}_`)) : files;
        if (!cand.length) cand = files;
        if (cand.length > 1) {
          const pad2 = String(cid).padStart(2, "0");
          const c2 = cand.filter((f) => f.name.includes(`_b${pad2}_`) || f.name.includes(`_${cid}_`) || f.name.includes(`_${cid}.`));
          if (c2.length === 1) cand = c2;
        }
        picked = cand.length === 1 ? cand[0] : null;
      }
      let arr = laid.get(group);
      if (!arr) { arr = []; laid.set(group, arr); }
      arr.push({ cid, length, file: picked });
    }
    const out = new Map();
    for (const [group, chunks] of laid) {
      chunks.sort((a, b) => a.cid - b.cid);
      let start = 0;
      const spans = [];
      for (const c of chunks) {
        spans.push({ start, size: c.length, file: c.file });
        start += c.length;
      }
      out.set(group, spans);
    }
    return out;
  }

  has(path) {
    return this._pathIndex.has(path);
  }

  hasStream(path) {
    const idx = this._pathIndex.get(path);
    if (idx === undefined) return false;
    return this.streams.has(this._meta[idx * META_STRIDE + 4]);
  }

  entryLength(path) {
    const idx = this._pathIndex.get(path);
    return idx === undefined ? 0 : this._meta[idx * META_STRIDE + 3];
  }

  listPrefix(prefix, suffix = "", requireStream = false) {
    const out = [];
    for (const [path, idx] of this._pathIndex) {
      if (prefix && !path.startsWith(prefix)) continue;
      if (suffix && !path.endsWith(suffix)) continue;
      if (requireStream && !this.streams.has(this._meta[idx * META_STRIDE + 4])) continue;
      out.push(path);
    }
    return out;
  }

  get canReadSync() {
    if (typeof FileReaderSync !== "undefined") return true;
    for (const spans of this.streams.values()) {
      for (const sp of spans) {
        if (sp.file && typeof sp.file.readSliceSync === "function") return true;
      }
    }
    return false;
  }

  _entryBase(path) {
    const idx = this._pathIndex.get(path);
    if (idx === undefined) throw new Error(`Missing in manifest.ssra: ${path}`);
    const b = idx * META_STRIDE;
    if ((this._meta[b + 5] & 2) !== 0) throw new Error(`Encrypted SSRA entry unsupported: ${path}`);
    return b;
  }

  _spanSlices(group, absStart, absEnd, path) {
    const slices = [];
    for (const s of (this.streams.get(group) || [])) {
      if (s.start + s.size <= absStart || absEnd <= s.start) continue;
      if (!s.file) throw new Error(`Missing chunk file for group '${this.groups.get(group)}' (${path})`);
      slices.push([s.file, Math.max(absStart, s.start) - s.start, Math.min(absEnd, s.start + s.size) - s.start]);
    }
    return slices;
  }

  _concatParts(parts, total, want, label) {
    if (total !== want) throw new Error(`${label}: read ${total} bytes, expected ${want}`);
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  _inflate(compressed, expectedLen, raw, path) {
    if (!compressed) return raw;
    const out = this.zstdDecompress(raw);
    if (out.length !== expectedLen) throw new Error(`${path}: decompressed ${out.length}, expected ${expectedLen}`);
    return out;
  }

  async _readSpansAsync(group, absStart, absEnd, want, path, label) {
    const parts = [];
    let total = 0;
    for (const [file, lo, hi] of this._spanSlices(group, absStart, absEnd, path)) {
      const hit = this._spanCache ? this._lookupSpan(file, lo, hi) : null;
      const buf = hit || new Uint8Array(await file.slice(lo, hi).arrayBuffer());
      parts.push(buf);
      total += buf.length;
    }
    return this._concatParts(parts, total, want, label);
  }

  _entryMeta(path) {
    const b = this._entryBase(path);
    const meta = this._meta;
    return {
      offset: meta[b + 1] * 0x100000000 + meta[b],
      stored: meta[b + 2],
      length: meta[b + 3],
      group: meta[b + 4],
      compressed: (meta[b + 5] & 1) !== 0,
    };
  }

  readSync(path) {
    const { offset, stored, length, group, compressed } = this._entryMeta(path);

    const hasFrs = typeof FileReaderSync !== "undefined";
    if (hasFrs && !this._frs) this._frs = new FileReaderSync();
    const want = compressed ? stored : length;
    const parts = [];
    let total = 0;
    for (const [file, lo, hi] of this._spanSlices(group, offset, offset + want, path)) {
      let buf = this._spanCache ? this._lookupSpan(file, lo, hi) : null;
      if (!buf) {
        if (typeof file.readSliceSync === "function") {
          buf = file.readSliceSync(lo, hi);
        } else if (this._frs) {
          buf = new Uint8Array(this._frs.readAsArrayBuffer(file.slice(lo, hi)));
        } else {
          throw new Error("Synchronous SSRA read unavailable (no FileReaderSync or file.readSliceSync)");
        }
      }
      parts.push(buf);
      total += buf.length;
    }
    return this._inflate(compressed, length, this._concatParts(parts, total, want, path), path);
  }

  async readRange(path, start = 0, length = null) {
    const { offset, length: entryLen, group, compressed } = this._entryMeta(path);

    const sRaw = Math.trunc(Number(start) || 0);
    const s0 = Math.max(0, Math.min(entryLen, sRaw));
    const lRaw = length == null ? (entryLen - s0) : Math.trunc(Number(length) || 0);
    const want = Math.max(0, Math.min(entryLen - s0, lRaw));
    if (want === 0) return new Uint8Array(0);
    if (compressed) {
      const full = await this.read(path);
      return full.subarray(s0, s0 + want);
    }
    const absStart = offset + s0;
    return this._readSpansAsync(group, absStart, absStart + want, want, path, `${path}[${s0}..${s0 + want}]`);
  }

  async read(path) {
    const { offset, stored, length, group, compressed } = this._entryMeta(path);
    const want = compressed ? stored : length;
    const raw = await this._readSpansAsync(group, offset, offset + want, want, path, path);
    return this._inflate(compressed, length, raw, path);
  }
}
