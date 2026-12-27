// Pure-JS PLPcK container + YUNADBSET alias reader (works for both main.jbin and db/*.db).

const ALIAS_PREFIX = [0x59, 0x55, 0x4e, 0x41, 0x44, 0x42, 0x53, 0x45, 0x54]; // "YUNADBSET"
const HEADER_SIZE = 0x26;
const td = new TextDecoder("utf-8");

export function isAlias(u8) {
  if (u8.length < 9) return false;
  for (let i = 0; i < 9; i++) if (u8[i] !== ALIAS_PREFIX[i]) return false;
  return true;
}

export function parseAlias(u8) {
  const lines = td.decode(u8).replace(/\r/g, "").split("\n");
  const mode = lines[0].split("\t")[1] || "";
  const members = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split("\t");
    let name = parts[0].trim();
    if (name.startsWith("db/")) name = name.slice(3);
    if (name.endsWith(".db")) name = name.slice(0, -3);
    members.push([name, (parts[1] || "").trim()]);
  }
  return { mode, members };
}

function isPlainPlpck(u8) {
  return u8.length >= HEADER_SIZE &&
    u8[0] === 0x50 && u8[1] === 0x4c && u8[2] === 0x50 && u8[3] === 0x63 && u8[4] === 0x4b;
}

function alignKey(raw, key) {
  if (!key || raw.length < 5) return null;
  const r0 = raw[0] ^ 0x50, r1 = raw[1] ^ 0x4c, r2 = raw[2] ^ 0x50, r3 = raw[3] ^ 0x63, r4 = raw[4] ^ 0x4b;
  for (let r = 0; r < 256; r++) {
    if (
      key[r] === r0 &&
      key[(r + 1) & 255] === r1 &&
      key[(r + 2) & 255] === r2 &&
      key[(r + 3) & 255] === r3 &&
      key[(r + 4) & 255] === r4
    ) {
      if (r === 0) return key;
      const turned = new Uint8Array(256);
      turned.set(key.subarray(r), 0);
      turned.set(key.subarray(0, r), 256 - r);
      return turned;
    }
  }
  return null;
}

export function deriveKey(raw) {
  const k = new Uint8Array(256);
  const counts = new Uint32Array(256);
  const sample = (limit) => {
    for (let pos = 0; pos < 256; pos++) {
      counts.fill(0);
      let bestByte = 0, bestCount = 0;
      for (let i = pos; i < limit; i += 256) {
        const b = raw[i];
        const c = ++counts[b];
        if (c > bestCount) { bestCount = c; bestByte = b; }
      }
      k[pos] = bestByte;
    }
    return alignKey(raw, k);
  };
  const firstLimit = Math.min(raw.length, 131072);
  const aligned = sample(firstLimit);
  if (aligned) return aligned;
  return raw.length > firstLimit ? (sample(raw.length) || k) : k;
}

const INTERN_COMMON = Object.assign(Object.create(null), {
  "": "", "none": "none", "NONE": "NONE", "YES": "YES", "NO": "NO",
  "TRUE": "TRUE", "FALSE": "FALSE", "0": "0", "1": "1", "-1": "-1", "100": "100", "MAX": "MAX",
  "[]": "[]", "AND": "AND", "OR": "OR", "MATHSIGN_NONE": "MATHSIGN_NONE",
  "VALUE_COMMON": "VALUE_COMMON", "VALUE_NONE": "VALUE_NONE",
  "TARGET_UNIT_NONE": "TARGET_UNIT_NONE", "OPERATION_ACTIVE": "OPERATION_ACTIVE",
  "CARD_PLACE_NONE": "CARD_PLACE_NONE",
});

/** Fast ASCII decoder for short spans (falls back to UTF-8 TextDecoder on any non-ASCII byte). */
function decodeAsciiFast(u8, start, end) {
  const len = end - start;
  if (len <= 0) return "";
  if (len <= 96) {
    for (let i = start; i < end; i++) {
      if (u8[i] >= 0x80) return td.decode(u8.subarray(start, end));
    }
    // Single chunk apply avoids string concatenation churn
    return String.fromCharCode.apply(null, u8.subarray(start, end));
  }
  return td.decode(u8.subarray(start, end));
}

/** 32-bit word XOR decryption for 256-byte repeating key (handles arbitrary buffer offsets). */
function xorDecrypt256(src, dst, k) {
  const len = src.length;
  let i = 0;
  if (len >= 64 && (src.byteOffset & 3) === (dst.byteOffset & 3)) {
    const head = (4 - (src.byteOffset & 3)) & 3;
    for (; i < head; i++) dst[i] = src[i] ^ k[i & 255];
    const kBytes = new Uint8Array(256);
    if (head === 0) kBytes.set(k);
    else { kBytes.set(k.subarray(head), 0); kBytes.set(k.subarray(0, head), 256 - head); }
    const k32 = new Uint32Array(kBytes.buffer);
    const words = (len - head) >>> 2;
    const s32 = new Uint32Array(src.buffer, src.byteOffset + head, words);
    const d32 = new Uint32Array(dst.buffer, dst.byteOffset + head, words);
    for (let w = 0; w < words; w++) d32[w] = s32[w] ^ k32[w & 63];
    i = head + (words << 2);
  }
  for (; i < len; i++) dst[i] = src[i] ^ k[i & 255];
}

export function decryptPlpck(raw, masterKey = null, inPlace = false) {
  if (isPlainPlpck(raw)) return raw;
  const k = alignKey(raw, masterKey) || deriveKey(raw);
  const out = inPlace ? raw : new Uint8Array(raw.length);
  xorDecrypt256(raw, out, k);
  if (!isPlainPlpck(out)) throw new Error("Failed to decrypt PLPcK header");
  return out;
}

const _rowFactoryCache = new Map();

/**
 * Compile a monomorphic V8 object-literal row factory for a PLPcK column schema.
 * Keeps wide tables (e.g. `skill_eff`, 77 cols x 16k rows) in fast hidden-class mode.
 */
export function makeRowFactory(columns, { coerce = false } = {}) {
  if (!columns || columns.length > 256) return null;
  const sig = (coerce ? "C\0" : "R\0") + columns.join("\0");
  let fn = _rowFactoryCache.get(sig);
  if (fn !== undefined) return fn;
  const lastIdx = new Map();
  for (let i = 0; i < columns.length; i++) lastIdx.set(columns[i], i);
  const parts = ["return {"];
  for (let i = 0; i < columns.length; i++) {
    const k = columns[i];
    if (lastIdx.get(k) !== i) continue;
    const keyExpr = k === "__proto__" ? '["__proto__"]' : JSON.stringify(k);
    if (coerce) {
      if (k === "id") parts.push(`${keyExpr}:typeof v[${i}]==="string"?v[${i}]:String(v[${i}]??""),`);
      else parts.push(`${keyExpr}:c(v[${i}]??""),`);
    } else {
      parts.push(`${keyExpr}:v[${i}]??"",`);
    }
  }
  parts.push("};");
  try {
    fn = coerce ? new Function("v", "c", parts.join("")) : new Function("v", parts.join(""));
  } catch {
    fn = null;
  }
  _rowFactoryCache.set(sig, fn);
  return fn;
}

/**
 * Pick best `db/*.db` candidate paths for PLPcK XOR master-key derivation
 * (prefers smallest files >= 128 KB to match `deriveKey`'s sample window without reading `text.db`).
 */
export function collectKeyProbeCandidates(archive, paths, fallbackPath = "text/en/text.db") {
  const big = [];
  const small = [];
  const getLen = typeof archive.entryLength === "function"
    ? (p) => archive.entryLength(p)
    : (p) => archive.entries?.get(p)?.length || 0;
  for (const p of paths) {
    const len = getLen(p);
    if (len >= 131072) big.push([p, len]);
    else if (len > 32768) small.push([p, len]);
  }
  big.sort((a, b) => a[1] - b[1]);
  small.sort((a, b) => b[1] - a[1]);
  const out = [...big.slice(0, 12), ...small.slice(0, 8)];
  const hasFallback = typeof archive.hasStream === "function"
    ? archive.hasStream(fallbackPath)
    : (typeof archive.has === "function" && archive.has(fallbackPath));
  if (fallbackPath && hasFallback) out.push([fallbackPath, 0]);
  return out;
}

function _readPlpckHeaderMeta(len, u16At, u32At, bAt) {
  if (len < HEADER_SIZE) return null;
  const size = u16At(6);
  if (size !== HEADER_SIZE) return null;
  const slots = u32At(21);
  const at = bAt(25) * 0x100000000 + u32At(26);
  if (at < HEADER_SIZE || at + 5 > len) return null;
  if (bAt(at + 4) !== 1 || u32At(at) !== 5 * (slots + 1)) return null;
  const slotBase = at + 5;
  if (slotBase + slots * 5 > len) return null;
  return { slots, slotBase };
}

/** Validate a plain PLPcK header & hash table and invoke `onEntry(nameStart, dataStart, dataEnd)` for every entry. */
function walkPlainEntries(plain, onEntry) {
  const len = plain.byteLength;
  if (len < HEADER_SIZE) throw new Error(`PLPcK buffer too small: ${len}`);
  const dv = new DataView(plain.buffer, plain.byteOffset, len);
  const meta = _readPlpckHeaderMeta(len, (o) => dv.getUint16(o, true), (o) => dv.getUint32(o, true), (o) => plain[o]);
  if (!meta) throw new Error("Invalid or truncated PLPcK header/hash table");
  const { slots, slotBase } = meta;

  for (let s = 0; s < slots; s++) {
    const sp = slotBase + s * 5;
    const bhi = plain[sp];
    const blo = dv.getUint32(sp + 1, true);
    if (!bhi && !blo) continue;
    let entry = bhi * 0x100000000 + blo;
    let guard = 0;
    while (entry) {
      if (entry < HEADER_SIZE || entry + 15 > len) throw new Error(`PLPcK entry header out of bounds: ${entry}`);
      const nameLen = plain[entry + 5];
      const dataLen = dv.getUint32(entry + 6, true);
      const nhi = plain[entry + 10];
      const nlo = dv.getUint32(entry + 11, true);
      const nameStart = entry + 15;
      const dataStart = nameStart + nameLen;
      const dataEnd = dataStart + dataLen;
      if (dataEnd > len) throw new Error(`PLPcK entry payload out of bounds (${dataEnd} > ${len})`);
      onEntry(nameStart, dataStart, dataEnd, dv);
      if (!nhi && !nlo) break;
      entry = nhi * 0x100000000 + nlo;
      if (++guard > 10000000) throw new Error("PLPcK chain loop");
    }
  }
}

export function readBlobs(plain, opts = null) {
  const filter = opts && typeof opts.filter === "function" ? opts.filter : null;
  const copy = Boolean(opts && opts.copy);
  const onTotal = opts && typeof opts.onTotal === "function" ? opts.onTotal : null;
  let totalCount = 0;
  const out = new Map();
  walkPlainEntries(plain, (nameStart, dataStart, dataEnd) => {
    totalCount++;
    const name = decodeAsciiFast(plain, nameStart, dataStart);
    if (!filter || filter(name)) {
      const view = plain.subarray(dataStart, dataEnd);
      out.set(name, copy ? view.slice() : view);
    }
  });
  if (onTotal) onTotal(totalCount);
  return out;
}

/** Direct single-pass table parser (zero intermediate blob Map, interns repeated enum cells). */
function parseTablePlain(plain) {
  let count = -1, width = -1;
  const colSpans = new Map();
  const rowRefs = new Map();
  const dataSpans = new Map();

  walkPlainEntries(plain, (nameStart, dataStart, dataEnd, dv) => {
    const nameLen = dataStart - nameStart;
    const dataLen = dataEnd - dataStart;
    if (nameLen >= 2 && plain[nameStart] === 0x09) {
      if (plain[nameStart + 1] === 0x09) {
        let rIdx = 0, ok = nameLen > 2;
        for (let p = nameStart + 2; p < dataStart; p++) {
          const d = plain[p] - 48;
          if (d < 0 || d > 9) { ok = false; break; }
          rIdx = rIdx * 10 + d;
        }
        if (ok) rowRefs.set(rIdx, decodeAsciiFast(plain, dataStart, dataEnd));
      } else {
        const name = decodeAsciiFast(plain, nameStart, dataStart);
        if (name === "\trows" && dataLen >= 4) count = dv.getUint32(dataStart, true);
        else if (name === "\tcols" && dataLen >= 4) width = dv.getUint32(dataStart, true);
        else {
          const ci = Number(name.slice(1));
          if (Number.isInteger(ci) && ci >= 0) colSpans.set(ci, [dataStart, dataEnd]);
        }
      }
    } else {
      dataSpans.set(decodeAsciiFast(plain, nameStart, dataStart), [dataStart, dataEnd]);
    }
  });

  if (count < 0 || width < 0) throw new Error("PLPcK missing or truncated \\trows or \\tcols");
  if (count > 1_000_000 || width > 1_000_000 || count * width > 5_000_000) {
    throw new Error(`PLPcK table dimensions out of range: ${count}x${width}`);
  }

  const columns = new Array(width);
  for (let i = 0; i < width; i++) {
    const sp = colSpans.get(i);
    if (!sp) { columns[i] = `col_${i}`; continue; }
    let end = sp[1];
    while (end > sp[0] && plain[end - 1] === 0) end--;
    columns[i] = decodeAsciiFast(plain, sp[0], end);
  }

  const localIntern = count >= 32 ? new Map() : null;
  const rows = new Array(count);
  for (let r = 0; r < count; r++) {
    const refKey = rowRefs.get(r);
    const sp = refKey !== undefined ? dataSpans.get(refKey) : undefined;
    if (!sp) { rows[r] = new Array(width).fill(""); continue; }
    const vals = td.decode(plain.subarray(sp[0], sp[1])).split("\0");
    if (vals.length > width) vals.length = width;
    for (let c = 0; c < vals.length; c++) {
      const v = vals[c];
      const common = INTERN_COMMON[v];
      if (common !== undefined) vals[c] = common;
      else if (localIntern !== null && v.length <= 40) {
        const hit = localIntern.get(v);
        if (hit !== undefined) vals[c] = hit;
        else if (localIntern.size < 512) localIntern.set(v, v);
      }
    }
    while (vals.length < width) vals.push("");
    rows[r] = vals;
  }
  return { columns, rows };
}

export function parseTable(raw, masterKey = null, inPlace = false) {
  return parseTablePlain(decryptPlpck(raw, masterKey, inPlace));
}

/**
 * Zero-decrypt column header scanner: inspects ONLY header, hash slots, and `\t<col>` names
 * via O(1) random-access XOR; decrypts & decodes row bodies only if `colRe` matches.
 */
export function parseTableIfColMatch(raw, masterKey = null, colRe = null) {
  const len = raw.byteLength;
  if (len < HEADER_SIZE) return null;
  const isPlain = isPlainPlpck(raw);
  const k = isPlain ? null : (alignKey(raw, masterKey) || deriveKey(raw));
  if (!isPlain && !k) return null;

  const bAt = isPlain ? (off) => raw[off] : (off) => raw[off] ^ k[off & 255];
  const u16At = (off) => bAt(off) | (bAt(off + 1) << 8);
  const u32At = (off) => ((bAt(off) | (bAt(off + 1) << 8) | (bAt(off + 2) << 16) | (bAt(off + 3) << 24)) >>> 0);

  if (!isPlain && (bAt(0) !== 0x50 || bAt(1) !== 0x4c || bAt(2) !== 0x50 || bAt(3) !== 0x63 || bAt(4) !== 0x4b)) return null;
  const hdr = _readPlpckHeaderMeta(len, u16At, u32At, bAt);
  if (!hdr) return null;
  const { slots, slotBase } = hdr;

  let width = -1, count = -1, maxCi = -1;
  const colSpans = new Map();
  const scratch = new Uint8Array(256);
  const decSpan = (start, end) => {
    const n = end - start;
    if (n <= 0) return "";
    if (isPlain) return decodeAsciiFast(raw, start, end);
    const buf = n <= scratch.length ? scratch : new Uint8Array(n);
    for (let i = 0; i < n; i++) buf[i] = raw[start + i] ^ k[(start + i) & 255];
    return decodeAsciiFast(buf, 0, n);
  };

  outer: for (let s = 0; s < slots; s++) {
    const sp = slotBase + s * 5;
    const bhi = bAt(sp), blo = u32At(sp + 1);
    if (!bhi && !blo) continue;
    let entry = bhi * 0x100000000 + blo, guard = 0;
    while (entry) {
      if (entry < HEADER_SIZE || entry + 15 > len) return null;
      const nameLen = bAt(entry + 5), dataLen = u32At(entry + 6);
      const nhi = bAt(entry + 10), nlo = u32At(entry + 11);
      const nameStart = entry + 15, dataStart = nameStart + nameLen, dataEnd = dataStart + dataLen;
      if (dataEnd > len) return null;
      if (nameLen >= 2 && bAt(nameStart) === 0x09 && bAt(nameStart + 1) !== 0x09) {
        const name = decSpan(nameStart, dataStart);
        if (name === "\tcols" && dataLen >= 4) width = u32At(dataStart);
        else if (name === "\trows" && dataLen >= 4) count = u32At(dataStart);
        else {
          const ci = Number(name.slice(1));
          if (Number.isInteger(ci) && ci >= 0) {
            colSpans.set(ci, [dataStart, dataEnd]);
            if (ci > maxCi) maxCi = ci;
          }
        }
        if (width >= 0 && count >= 0 && colSpans.size === width && maxCi === width - 1) {
          break outer;
        }
      }
      if (!nhi && !nlo) break;
      entry = nhi * 0x100000000 + nlo;
      if (++guard > 10000000) return null;
    }
  }

  if (count <= 0 || width <= 0 || count > 1_000_000 || width > 1_000_000 || count * width > 5_000_000) return null;
  const columns = new Array(width);
  const matchedIdx = [];
  for (let i = 0; i < width; i++) {
    const sp = colSpans.get(i);
    let cname = `col_${i}`;
    if (sp) {
      let end = sp[1];
      while (end > sp[0] && bAt(end - 1) === 0) end--;
      cname = decSpan(sp[0], end);
    }
    columns[i] = cname;
    if (!colRe || colRe.test(cname)) matchedIdx.push(i);
  }
  if (colRe && !matchedIdx.length) return null;

  if (!isPlain) xorDecrypt256(raw, raw, k);
  return { columns, rows: parseTablePlain(raw).rows, matchedIdx };
}

export function parseKV(raw, masterKey = null, kcol = "id", vcol = "text", inPlace = false) {
  const plain = decryptPlpck(raw, masterKey, inPlace);
  try {
    let width = -1, ki = -1, vi = -1;
    let cap = 16384;
    let spans = new Int32Array(cap);
    let nSpans = 0;
    walkPlainEntries(plain, (nameStart, dataStart, dataEnd, dv) => {
      const nameLen = dataStart - nameStart;
      if (nameLen === 0 || plain[nameStart] !== 0x09) {
        if (nSpans + 2 > cap) {
          cap <<= 1;
          const next = new Int32Array(cap);
          next.set(spans);
          spans = next;
        }
        spans[nSpans++] = dataStart;
        spans[nSpans++] = dataEnd;
        return;
      }
      if (nameLen >= 2 && plain[nameStart + 1] !== 0x09) {
        const name = decodeAsciiFast(plain, nameStart, dataStart);
        if (name === "\tcols" && dataEnd - dataStart >= 4) width = dv.getUint32(dataStart, true);
        else if (name !== "\trows") {
          const ci = Number(name.slice(1));
          if (Number.isInteger(ci) && ci >= 0) {
            let end = dataEnd;
            while (end > dataStart && plain[end - 1] === 0) end--;
            const cname = decodeAsciiFast(plain, dataStart, end);
            if (cname === kcol) ki = ci;
            if (cname === vcol) vi = ci;
          }
        }
      }
    });
    // Fast 1-pass chunked UTF-8 decode for standard 2-column primary-key KV tables (e.g. text.db: 120k rows):
    // Packs each row as `k + 0x00 + v + 0x00` into a 256 KB scratch buffer so `.split("\0")`
    // is 100% collision-free on empty values and arbitrary UTF-8 with ~50x fewer TextDecoder calls.
    if (width === 2 && ki === 0 && vi === 1) {
      const out = new Map();
      const CHUNK_CAP = 262144;
      const chunk = new Uint8Array(CHUNK_CAP);
      let pos = 0;
      const flushChunk = () => {
        if (pos === 0) return;
        const parts = td.decode(chunk.subarray(0, pos)).split("\0");
        for (let j = 0; j + 1 < parts.length; j += 2) {
          out.set(parts[j], parts[j + 1]);
        }
        pos = 0;
      };
      for (let i = 0; i < nSpans; i += 2) {
        const s = spans[i], e = spans[i + 1];
        let nul1 = -1;
        for (let p = s; p < e; p++) { if (plain[p] === 0) { nul1 = p; break; } }
        const ks = s, ke = nul1 < 0 ? e : nul1;
        let vs = 0, ve = 0;
        if (nul1 >= 0 && nul1 + 1 < e) {
          vs = nul1 + 1;
          let nul2 = e;
          for (let p = vs; p < e; p++) { if (plain[p] === 0) { nul2 = p; break; } }
          ve = nul2;
        }
        const kLen = ke - ks, vLen = ve - vs;
        const need = kLen + vLen + 2;
        if (need > CHUNK_CAP) {
          flushChunk();
          out.set(
            kLen > 0 ? td.decode(plain.subarray(ks, ke)) : "",
            vLen > 0 ? td.decode(plain.subarray(vs, ve)) : "",
          );
          continue;
        }
        if (pos + need > CHUNK_CAP) flushChunk();
        if (kLen > 0) { chunk.set(plain.subarray(ks, ke), pos); pos += kLen; }
        chunk[pos++] = 0;
        if (vLen > 0) { chunk.set(plain.subarray(vs, ve), pos); pos += vLen; }
        chunk[pos++] = 0;
      }
      flushChunk();
      return out;
    }
  } catch (_) {}

  const { columns, rows } = parseTablePlain(plain);
  const ki = columns.indexOf(kcol), vi = columns.indexOf(vcol);
  const out = new Map();
  if (ki < 0 || vi < 0) return out;
  for (const r of rows) out.set(r[ki], r[vi]);
  return out;
}

/**
 * Shared raw PLPcK table & YUNADBSET alias cache so `BrowserGameResDB` (coerced,
 * `no_use`-filtered rows) and `Catalog` (raw string rows + column indexes) never
 * read, XOR-decrypt, or parse the same underlying `db/*.db` member twice during boot.
 */
export class RawPlpckStore {
  constructor(archive, masterKey = null, { maxRawTables = 48 } = {}) {
    this.archive = archive;
    this.masterKey = masterKey;
    this._maxRawTables = maxRawTables;
    this._entries = new Map();
    this._rawOrder = new Map();
  }

  has(name) { return this._entries.has(name); }

  putTable(name, columns, rows) {
    const rec = { kind: "table", columns, rows };
    this._entries.set(name, rec);
    this._rawOrder.delete(name);
    this._rawOrder.set(name, true);
    this._evictIfNeeded();
    return rec;
  }

  clearTables() {
    for (const name of this._rawOrder.keys()) this._entries.delete(name);
    this._rawOrder.clear();
  }

  setMaxRawTables(maxRawTables) {
    this._maxRawTables = maxRawTables;
    this._evictIfNeeded();
  }

  _touchRaw(name) {
    if (this._rawOrder.has(name)) {
      this._rawOrder.delete(name);
      this._rawOrder.set(name, true);
    }
  }

  _evictIfNeeded() {
    if (this._maxRawTables <= 0) return;
    while (this._rawOrder.size > this._maxRawTables) {
      const oldest = this._rawOrder.keys().next().value;
      this._rawOrder.delete(oldest);
      this._entries.delete(oldest);
    }
  }

  _hasDb(p) {
    if (!this.archive) return false;
    if (typeof this.archive.hasStream === "function") return this.archive.hasStream(p);
    const e = this.archive.entries?.get(p);
    if (e) return !this.archive.streams || this.archive.streams.has(e.group);
    return typeof this.archive.has === "function" ? this.archive.has(p) : false;
  }

  _parseEntry(name, raw) {
    if (isAlias(raw)) {
      const rec = { kind: "alias", members: parseAlias(raw).members };
      this._entries.set(name, rec);
      return rec;
    }
    const { columns, rows } = parseTable(raw, this.masterKey, true);
    return this.putTable(name, columns, rows);
  }

  getSync(name) {
    if (this._entries.has(name)) { this._touchRaw(name); return this._entries.get(name); }
    const p = `db/${name}.db`;
    if (!this._hasDb(p)) { this._entries.set(name, null); return null; }
    try { return this._parseEntry(name, this.archive.readSync(p)); }
    catch { const rec = { kind: "error" }; this._entries.set(name, rec); return rec; }
  }

  async getAsync(name) {
    if (this._entries.has(name)) { this._touchRaw(name); return this._entries.get(name); }
    const p = `db/${name}.db`;
    if (!this._hasDb(p)) { this._entries.set(name, null); return null; }
    try { return this._parseEntry(name, await this.archive.read(p)); }
    catch { const rec = { kind: "error" }; this._entries.set(name, rec); return rec; }
  }
}
