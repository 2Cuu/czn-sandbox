// Pure-JS PLPcK container + YUNADBSET alias reader (works for both main.jbin and db/*.db).

const MAGIC = [0x50, 0x4c, 0x50, 0x63, 0x4b]; // "PLPcK"
const ALIAS_PREFIX = "YUNADBSET";
const HEADER_SIZE = 0x26;
const td = new TextDecoder("utf-8");

export function isAlias(u8) {
  if (u8.length < 9) return false;
  return td.decode(u8.subarray(0, 9)) === ALIAS_PREFIX;
}

export function parseAlias(u8) {
  const lines = td.decode(u8).replace(/\r/g, "").split("\n");
  const head = lines[0].split("\t");
  const mode = head[1] || "";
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
  if (u8.length < HEADER_SIZE) return false;
  for (let i = 0; i < 5; i++) if (u8[i] !== MAGIC[i]) return false;
  return true;
}

function alignKey(raw, key) {
  if (!key || raw.length < 5) return null;
  for (let r = 0; r < 256; r++) {
    let ok = true;
    for (let j = 0; j < 5; j++) {
      if ((raw[j] ^ key[(r + j) & 255]) !== MAGIC[j]) { ok = false; break; }
    }
    if (ok) {
      const turned = new Uint8Array(256);
      for (let i = 0; i < 256; i++) turned[i] = key[(r + i) & 255];
      return turned;
    }
  }
  return null;
}

export function deriveKey(raw) {
  const sampleLen = Math.min(raw.length, 131072);
  const k = new Uint8Array(256);
  const counts = new Uint32Array(256);
  for (let pos = 0; pos < 256; pos++) {
    counts.fill(0);
    let bestByte = 0, bestCount = 0;
    for (let i = pos; i < sampleLen; i += 256) {
      const b = raw[i];
      const c = ++counts[b];
      if (c > bestCount) { bestCount = c; bestByte = b; }
    }
    k[pos] = bestByte;
  }
  const aligned = alignKey(raw, k);
  if (aligned) return aligned;
  if (raw.length > sampleLen) {
    for (let pos = 0; pos < 256; pos++) {
      counts.fill(0);
      let bestByte = 0, bestCount = 0;
      for (let i = pos; i < raw.length; i += 256) {
        const b = raw[i];
        const c = ++counts[b];
        if (c > bestCount) { bestCount = c; bestByte = b; }
      }
      k[pos] = bestByte;
    }
    return alignKey(raw, k) || k;
  }
  return k;
}

const INTERN_COMMON = Object.assign(Object.create(null), {
  "": "",
  "none": "none",
  "NONE": "NONE",
  "YES": "YES",
  "NO": "NO",
  "TRUE": "TRUE",
  "FALSE": "FALSE",
  "0": "0",
  "1": "1",
  "-1": "-1",
  "100": "100",
  "MAX": "MAX",
});

function internCell(v) {
  const hit = INTERN_COMMON[v];
  return hit !== undefined ? hit : v;
}

export function decryptPlpck(raw, masterKey = null, inPlace = false) {
  if (isPlainPlpck(raw)) return raw;
  const k = alignKey(raw, masterKey) || deriveKey(raw);
  const out = inPlace ? raw : new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i] ^ k[i & 255];
  if (!isPlainPlpck(out)) throw new Error("Failed to decrypt PLPcK header");
  return out;
}

export function readBlobs(plain, opts = null) {
  const len = plain.byteLength;
  if (len < HEADER_SIZE) throw new Error(`PLPcK buffer too small: ${len}`);
  const dv = new DataView(plain.buffer, plain.byteOffset, len);
  const size = dv.getUint16(6, true);
  if (size !== HEADER_SIZE) throw new Error(`Unexpected PLPcK header size: ${size}`);
  const slots = dv.getUint32(21, true);
  const hi = dv.getUint8(25);
  const lo = dv.getUint32(26, true);
  const at = hi * 0x100000000 + lo;
  if (at < HEADER_SIZE || at + 5 > len) throw new Error(`PLPcK root offset out of bounds: ${at}`);
  const rootSize = dv.getUint32(at, true);
  const kind = dv.getUint8(at + 4);
  if (kind !== 1 || rootSize !== 5 * (slots + 1)) throw new Error("PLPcK root is not hash table");

  const slotBase = at + 5;
  if (slotBase + slots * 5 > len) throw new Error(`PLPcK hash table truncated (${slotBase + slots * 5} > ${len})`);

  const filter = opts && typeof opts.filter === "function" ? opts.filter : null;
  const copy = Boolean(opts && opts.copy);
  const onTotal = opts && typeof opts.onTotal === "function" ? opts.onTotal : null;
  let totalCount = 0;

  const out = new Map();
  for (let s = 0; s < slots; s++) {
    const sp = slotBase + s * 5;
    const bhi = dv.getUint8(sp);
    const blo = dv.getUint32(sp + 1, true);
    if (!bhi && !blo) continue;
    let entry = bhi * 0x100000000 + blo;
    let guard = 0;
    while (entry) {
      if (entry < HEADER_SIZE || entry + 15 > len) throw new Error(`PLPcK entry header out of bounds: ${entry}`);
      const nameLen = dv.getUint8(entry + 5);
      const dataLen = dv.getUint32(entry + 6, true);
      const nhi = dv.getUint8(entry + 10);
      const nlo = dv.getUint32(entry + 11, true);
      const nameStart = entry + 15;
      const dataStart = nameStart + nameLen;
      const dataEnd = dataStart + dataLen;
      if (dataEnd > len) throw new Error(`PLPcK entry payload out of bounds (${dataEnd} > ${len})`);
      totalCount++;
      const name = td.decode(plain.subarray(nameStart, dataStart));
      if (!filter || filter(name)) {
        const view = plain.subarray(dataStart, dataEnd);
        out.set(name, copy ? view.slice() : view);
      }
      if (!nhi && !nlo) break;
      entry = nhi * 0x100000000 + nlo;
      if (++guard > 10000000) throw new Error("PLPcK chain loop");
    }
  }
  if (onTotal) onTotal(totalCount);
  return out;
}

export function parseTable(raw, masterKey = null, inPlace = false) {
  const plain = decryptPlpck(raw, masterKey, inPlace);
  const blobs = readBlobs(plain);
  const rowsBuf = blobs.get("\trows");
  const colsBuf = blobs.get("\tcols");
  if (!rowsBuf || !colsBuf || rowsBuf.byteLength < 4 || colsBuf.byteLength < 4) {
    throw new Error("PLPcK missing or truncated \\trows or \\tcols");
  }
  const count = new DataView(rowsBuf.buffer, rowsBuf.byteOffset, rowsBuf.byteLength).getUint32(0, true);
  const width = new DataView(colsBuf.buffer, colsBuf.byteOffset, colsBuf.byteLength).getUint32(0, true);
  if (count > 1_000_000 || width > 1_000_000 || count * width > 5_000_000) {
    throw new Error(`PLPcK table dimensions out of range: ${count}x${width}`);
  }
  const columns = new Array(width);
  for (let i = 0; i < width; i++) {
    const cb = blobs.get(`\t${i}`);
    columns[i] = cb ? td.decode(cb).replace(/\0+$/, "") : `col_${i}`;
  }
  const rows = new Array(count);
  for (let r = 0; r < count; r++) {
    const refBuf = blobs.get(`\t\t${r}`);
    const rowBuf = refBuf ? blobs.get(td.decode(refBuf)) : null;
    if (!rowBuf) {
      rows[r] = new Array(width).fill("");
      continue;
    }
    const vals = td.decode(rowBuf).split("\0");
    if (vals.length > width) vals.length = width;
    for (let c = 0; c < vals.length; c++) vals[c] = internCell(vals[c]);
    while (vals.length < width) vals.push("");
    rows[r] = vals;
  }
  return { columns, rows };
}

export function parseTableIfColMatch(raw, masterKey = null, colRe = null) {
  const plain = decryptPlpck(raw, masterKey, true);
  const len = plain.byteLength;
  if (len < HEADER_SIZE) return null;
  const dv = new DataView(plain.buffer, plain.byteOffset, len);
  if (dv.getUint16(6, true) !== HEADER_SIZE) return null;
  const slots = dv.getUint32(21, true);
  const at = dv.getUint8(25) * 0x100000000 + dv.getUint32(26, true);
  if (at < HEADER_SIZE || at + 5 > len) return null;
  if (dv.getUint8(at + 4) !== 1 || dv.getUint32(at, true) !== 5 * (slots + 1)) return null;
  const slotBase = at + 5;
  if (slotBase + slots * 5 > len) return null;

  // First pass: inspect only '\t'-prefixed metadata blobs (\trows, \tcols, \t0..\tN), skipping \t\t* row refs.
  let width = -1;
  let count = -1;
  const colBufs = new Map();
  for (let s = 0; s < slots; s++) {
    const sp = slotBase + s * 5;
    const bhi = dv.getUint8(sp);
    const blo = dv.getUint32(sp + 1, true);
    if (!bhi && !blo) continue;
    let entry = bhi * 0x100000000 + blo;
    let guard = 0;
    while (entry) {
      if (entry < HEADER_SIZE || entry + 15 > len) return null;
      const nameLen = dv.getUint8(entry + 5);
      const dataLen = dv.getUint32(entry + 6, true);
      const nhi = dv.getUint8(entry + 10);
      const nlo = dv.getUint32(entry + 11, true);
      const nameStart = entry + 15;
      const dataStart = nameStart + nameLen;
      const dataEnd = dataStart + dataLen;
      if (dataEnd > len) return null;
      if (nameLen >= 2 && plain[nameStart] === 0x09 && plain[nameStart + 1] !== 0x09) {
        const name = td.decode(plain.subarray(nameStart, dataStart));
        if (name === "\tcols" && dataLen >= 4) {
          width = dv.getUint32(dataStart, true);
        } else if (name === "\trows" && dataLen >= 4) {
          count = dv.getUint32(dataStart, true);
        } else {
          const ci = Number(name.slice(1));
          if (Number.isInteger(ci) && ci >= 0) colBufs.set(ci, plain.subarray(dataStart, dataEnd));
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
    const cb = colBufs.get(i);
    const cname = cb ? td.decode(cb).replace(/\0+$/, "") : `col_${i}`;
    columns[i] = cname;
    if (!colRe || colRe.test(cname)) matchedIdx.push(i);
  }
  if (colRe && !matchedIdx.length) return null;

  // Matched at least one column: decode rows without caching the table anywhere.
  const blobs = readBlobs(plain);
  const rows = new Array(count);
  for (let r = 0; r < count; r++) {
    const refBuf = blobs.get(`\t\t${r}`);
    const rowBuf = refBuf ? blobs.get(td.decode(refBuf)) : null;
    if (!rowBuf) {
      rows[r] = new Array(width).fill("");
      continue;
    }
    const vals = td.decode(rowBuf).split("\0");
    if (vals.length > width) vals.length = width;
    while (vals.length < width) vals.push("");
    rows[r] = vals;
  }
  return { columns, rows, matchedIdx };
}

export function parseKV(raw, masterKey = null, kcol = "id", vcol = "text", inPlace = false) {
  const plain = decryptPlpck(raw, masterKey, inPlace);
  const len = plain.byteLength;
  if (len >= HEADER_SIZE) {
    const dv = new DataView(plain.buffer, plain.byteOffset, len);
    if (dv.getUint16(6, true) === HEADER_SIZE) {
      const slots = dv.getUint32(21, true);
      const at = dv.getUint8(25) * 0x100000000 + dv.getUint32(26, true);
      const slotBase = at + 5;
      if (at >= HEADER_SIZE && slotBase + slots * 5 <= len && dv.getUint8(at + 4) === 1 && dv.getUint32(at, true) === 5 * (slots + 1)) {
        // Pass 1: inspect only '\t'-prefixed metadata headers (\tcols, \t0..\tN), skipping all \t\t* row refs.
        let width = -1;
        let ki = -1;
        let vi = -1;
        let validFast = true;
        for (let s = 0; s < slots && validFast; s++) {
          const sp = slotBase + s * 5;
          const bhi = dv.getUint8(sp);
          const blo = dv.getUint32(sp + 1, true);
          if (!bhi && !blo) continue;
          let entry = bhi * 0x100000000 + blo;
          let guard = 0;
          while (entry) {
            if (entry < HEADER_SIZE || entry + 15 > len) { validFast = false; break; }
            const nameLen = dv.getUint8(entry + 5);
            const dataLen = dv.getUint32(entry + 6, true);
            const nhi = dv.getUint8(entry + 10);
            const nlo = dv.getUint32(entry + 11, true);
            const nameStart = entry + 15;
            const dataStart = nameStart + nameLen;
            if (dataStart + dataLen > len) { validFast = false; break; }
            if (nameLen >= 2 && plain[nameStart] === 0x09 && plain[nameStart + 1] !== 0x09) {
              const name = td.decode(plain.subarray(nameStart, dataStart));
              if (name === "\tcols" && dataLen >= 4) {
                width = dv.getUint32(dataStart, true);
              } else if (name !== "\trows") {
                const ci = Number(name.slice(1));
                if (Number.isInteger(ci) && ci >= 0) {
                  const cname = td.decode(plain.subarray(dataStart, dataStart + dataLen)).replace(/\0+$/, "");
                  if (cname === kcol) ki = ci;
                  if (cname === vcol) vi = ci;
                }
              }
            }
            if (!nhi && !nlo) break;
            entry = nhi * 0x100000000 + nlo;
            if (++guard > 10000000) { validFast = false; break; }
          }
        }
        // Fast path for standard 2-column primary-key KV tables (e.g. text.db: columns = ['id', 'text']):
        // skips building the 231k-entry blob Map, skips all \t\t<r> indirections, and decodes each row once.
        if (validFast && width === 2 && ki === 0 && vi === 1) {
          const out = new Map();
          for (let s = 0; s < slots; s++) {
            const sp = slotBase + s * 5;
            const bhi = dv.getUint8(sp);
            const blo = dv.getUint32(sp + 1, true);
            if (!bhi && !blo) continue;
            let entry = bhi * 0x100000000 + blo;
            while (entry) {
              const nameLen = dv.getUint8(entry + 5);
              const dataLen = dv.getUint32(entry + 6, true);
              const nhi = dv.getUint8(entry + 10);
              const nlo = dv.getUint32(entry + 11, true);
              const nameStart = entry + 15;
              if (nameLen === 0 || plain[nameStart] !== 0x09) {
                const dataStart = nameStart + nameLen;
                const dataEnd = dataStart + dataLen;
                const rowStr = td.decode(plain.subarray(dataStart, dataEnd));
                const nul1 = rowStr.indexOf("\0");
                if (nul1 < 0) {
                  out.set(rowStr, "");
                } else {
                  const nul2 = rowStr.indexOf("\0", nul1 + 1);
                  out.set(rowStr.slice(0, nul1), nul2 < 0 ? rowStr.slice(nul1 + 1) : rowStr.slice(nul1 + 1, nul2));
                }
              }
              if (!nhi && !nlo) break;
              entry = nhi * 0x100000000 + nlo;
            }
          }
          return out;
        }
      }
    }
  }
  const { columns, rows } = parseTable(plain, masterKey, true);
  const ki = columns.indexOf(kcol);
  const vi = columns.indexOf(vcol);
  const out = new Map();
  if (ki < 0 || vi < 0) return out;
  for (const r of rows) out.set(r[ki], r[vi]);
  return out;
}

/**
 * Shared raw PLPcK table & YUNADBSET alias cache so `BrowserGameResDB` (coerced,
 * `no_use`-filtered rows) and `Catalog` (raw string rows + column indexes) never
 * read, XOR-decrypt, or parse the same underlying `db/*.db` member twice during boot.
 * Raw table `string[][]` arrays are evicted under a bounded LRU (`maxRawTables`) so
 * they are not retained alongside materialized row objects forever.
 */
export class RawPlpckStore {
  constructor(archive, masterKey = null, { maxRawTables = 48 } = {}) {
    this.archive = archive;
    this.masterKey = masterKey;
    this._maxRawTables = maxRawTables;
    this._entries = new Map(); // dbName -> { kind: "table", columns, rows } | { kind: "alias", members } | { kind: "error" } | null
    this._rawOrder = new Map(); // dbName -> true (LRU insertion order for kind === "table" entries only)
  }

  has(name) {
    return this._entries.has(name);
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
    const rec = { kind: "table", columns, rows };
    this._entries.set(name, rec);
    this._rawOrder.delete(name);
    this._rawOrder.set(name, true);
    this._evictIfNeeded();
    return rec;
  }

  getSync(name) {
    if (this._entries.has(name)) {
      this._touchRaw(name);
      return this._entries.get(name);
    }
    const p = `db/${name}.db`;
    if (!this._hasDb(p)) {
      this._entries.set(name, null);
      return null;
    }
    try {
      return this._parseEntry(name, this.archive.readSync(p));
    } catch {
      const rec = { kind: "error" };
      this._entries.set(name, rec);
      return rec;
    }
  }

  async getAsync(name) {
    if (this._entries.has(name)) {
      this._touchRaw(name);
      return this._entries.get(name);
    }
    const p = `db/${name}.db`;
    if (!this._hasDb(p)) {
      this._entries.set(name, null);
      return null;
    }
    try {
      return this._parseEntry(name, await this.archive.read(p));
    } catch {
      const rec = { kind: "error" };
      this._entries.set(name, rec);
      return rec;
    }
  }
}
