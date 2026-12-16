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

export function decryptPlpck(raw, masterKey = null) {
  if (isPlainPlpck(raw)) return raw;
  const k = alignKey(raw, masterKey) || deriveKey(raw);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i] ^ k[i & 255];
  if (!isPlainPlpck(out)) throw new Error("Failed to decrypt PLPcK header");
  return out;
}

export function readBlobs(plain) {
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
      const name = td.decode(plain.subarray(nameStart, dataStart));
      out.set(name, plain.subarray(dataStart, dataEnd));
      if (!nhi && !nlo) break;
      entry = nhi * 0x100000000 + nlo;
      if (++guard > 10000000) throw new Error("PLPcK chain loop");
    }
  }
  return out;
}

export function parseTable(raw, masterKey = null) {
  const plain = decryptPlpck(raw, masterKey);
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
    while (vals.length < width) vals.push("");
    rows[r] = vals;
  }
  return { columns, rows };
}

export function parseKV(raw, masterKey = null, kcol = "id", vcol = "text") {
  const { columns, rows } = parseTable(raw, masterKey);
  const ki = columns.indexOf(kcol);
  const vi = columns.indexOf(vcol);
  const out = new Map();
  if (ki < 0 || vi < 0) return out;
  for (const r of rows) out.set(r[ki], r[vi]);
  return out;
}
