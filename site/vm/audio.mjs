/**
 * audio.mjs — Pure-JS FMOD Studio bank (.bank / RIFF FEV) parser,
 * FSB5 sample extractor, and pure-JS FSB5 Vorbis -> Ogg Vorbis rebuilder.
 *
 * Reads live from the user's local SSRA gameres archive (nothing extracted).
 * Uses precomputed BSD-licensed Xiph libvorbis setup headers (`vorbis_setup.bin`,
 * zstd-compressed, ~43 KB for all 164 FMOD FSB5 Vorbis presets).
 */

const SR = 48000;
const VOICE_LANGS = ['ja', 'ko', 'en', 'zhs'];
const INSTR_KINDS = {
  WAIB: 'wave',
  MUIB: 'multi',
  SPIB: 'scatter',
  EVIB: 'event',
  PRIB: 'prog',
  SLNB: 'silence',
};
const FSB5_FREQ = [0, 8000, 11000, 11025, 16000, 22050, 24000, 32000, 44100, 48000];
const MUSIC_GROUPS = {
  stage: 'Battles & stages',
  story: 'Story',
  event: 'Events & menus',
  rhythm: 'Rhythm game',
};
const GROUP_RANK = { stage: 0, story: 1, event: 2, rhythm: 3 };

const textDec = new TextDecoder('utf-8');
const textEnc = new TextEncoder();

// Standard RFC 3533 Ogg CRC-32 table (polynomial 0x04c11db7, unreflected, init 0, no final xor)
const OGG_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
    t[i] = r >>> 0;
  }
  return t;
})();

function oggCrc(buf) {
  let c = 0;
  for (let i = 0; i < buf.length; i++) {
    c = ((c << 8) ^ OGG_CRC[((c >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return c >>> 0;
}

class OggStream {
  constructor(serial = 1) {
    this.serial = serial >>> 0;
    this.seq = 0;
    this.pages = [];
    this.totalBytes = 0;
    this.lacing = [];
    this.chunks = [];
    this.bodyLen = 0;
    this.granule = -1n;
    this.hasBos = false;
    this.hasEos = false;
    this.continued = false;
    this.packetComplete = false;
  }

  _emitPage(forceEos = false) {
    if (!this.lacing.length) return;
    const nseg = this.lacing.length;
    const hdrLen = 27 + nseg;
    const page = new Uint8Array(hdrLen + this.bodyLen);
    const dv = new DataView(page.buffer);
    page[0] = 0x4f; page[1] = 0x67; page[2] = 0x67; page[3] = 0x53; // "OggS"
    page[4] = 0; // stream_structure_version
    let flags = 0;
    if (this.continued) flags |= 0x01;
    if (this.hasBos) flags |= 0x02;
    if (this.hasEos || forceEos) flags |= 0x04;
    page[5] = flags;
    const g = this.packetComplete ? this.granule : -1n;
    dv.setBigInt64(6, g, true);
    dv.setUint32(14, this.serial, true);
    dv.setUint32(18, this.seq++, true);
    dv.setUint32(22, 0, true); // CRC placeholder
    page[26] = nseg;
    for (let i = 0; i < nseg; i++) page[27 + i] = this.lacing[i];
    let off = hdrLen;
    for (const ch of this.chunks) {
      page.set(ch, off);
      off += ch.length;
    }
    dv.setUint32(22, oggCrc(page), true);
    this.pages.push(page);
    this.totalBytes += page.length;
    this.lacing.length = 0;
    this.chunks.length = 0;
    this.bodyLen = 0;
    this.hasBos = false;
    this.hasEos = false;
    this.continued = false;
    this.packetComplete = false;
  }

  packetIn(data, granulepos, { bos = false, eos = false, flush = false } = {}) {
    let off = 0;
    const total = data.length;
    let firstSegOfPacket = true;
    while (true) {
      const rem = total - off;
      const take = rem >= 255 ? 255 : rem;
      const done = rem < 255;
      if (this.lacing.length === 255) {
        this._emitPage(false);
        this.continued = !firstSegOfPacket;
      }
      if (firstSegOfPacket && bos && !this.lacing.length) this.hasBos = true;
      this.lacing.push(take);
      if (take > 0) {
        this.chunks.push(data.subarray(off, off + take));
        this.bodyLen += take;
        off += take;
      }
      firstSegOfPacket = false;
      if (done) {
        this.granule = BigInt(granulepos);
        this.packetComplete = true;
        if (eos) this.hasEos = true;
        break;
      }
    }
    if (flush || eos || this.bodyLen >= 4096) {
      this._emitPage(eos);
    }
  }

  flush() {
    this._emitPage(false);
  }

  finish() {
    this._emitPage(false);
    const out = new Uint8Array(this.totalBytes);
    let off = 0;
    for (const p of this.pages) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }
}

export function loadVorbisSetupTable(raw) {
  if (!raw || raw.length < 8) throw new Error('Invalid vorbis_setup table');
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== 'VBS1') throw new Error(`Unexpected vorbis_setup magic: ${magic}`);
  const count = dv.getUint32(4, true);
  const hdrBase = 8;
  const stride = 20;
  let blobOff = hdrBase + count * stride;
  const map = new Map();
  for (let i = 0; i < count; i++) {
    const p = hdrBase + i * stride;
    const crc = dv.getUint32(p, true);
    const bsShortLog2 = raw[p + 4];
    const bsLongLog2 = raw[p + 5];
    const modeBits = raw[p + 6];
    const modeCount = raw[p + 7];
    const setupLen = dv.getUint32(p + 8, true);
    const flagsLo = dv.getUint32(p + 12, true);
    const flagsHi = dv.getUint32(p + 16, true);
    const setup = raw.subarray(blobOff, blobOff + setupLen);
    blobOff += setupLen;
    map.set(crc, {
      bsShortLog2,
      bsLongLog2,
      bsShort: 1 << bsShortLog2,
      bsLong: 1 << bsLongLog2,
      modeBits,
      modeMask: modeBits ? ((1 << modeBits) - 1) : 0,
      modeCount,
      flagsLo,
      flagsHi,
      setup,
    });
  }
  return map;
}

function findFourCC(raw, a, b, c, d, from = 0) {
  const end = raw.length - 4;
  for (let i = from; i <= end; i++) {
    if (raw[i] === a && raw[i + 1] === b && raw[i + 2] === c && raw[i + 3] === d) return i;
  }
  return -1;
}

function fourCC(raw, off) {
  return String.fromCharCode(raw[off], raw[off + 1], raw[off + 2], raw[off + 3]);
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
function uuidLE(raw, off) {
  return (
    HEX[raw[off + 3]] + HEX[raw[off + 2]] + HEX[raw[off + 1]] + HEX[raw[off]] + '-' +
    HEX[raw[off + 5]] + HEX[raw[off + 4]] + '-' +
    HEX[raw[off + 7]] + HEX[raw[off + 6]] + '-' +
    HEX[raw[off + 8]] + HEX[raw[off + 9]] + '-' +
    HEX[raw[off + 10]] + HEX[raw[off + 11]] + HEX[raw[off + 12]] +
    HEX[raw[off + 13]] + HEX[raw[off + 14]] + HEX[raw[off + 15]]
  );
}

function bytesContain(hay, needle) {
  const nlen = needle.length;
  const end = hay.length - nlen;
  const n0 = needle[0];
  outer: for (let i = 0; i <= end; i++) {
    if (hay[i] !== n0) continue;
    for (let j = 1; j < nlen; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function parseFsb5(raw, baseOffset = 0, { namesOnly = false } = {}) {
  const buf = baseOffset ? raw.subarray(baseOffset) : raw;
  if (buf.length < 60 || fourCC(buf, 0) !== 'FSB5') {
    throw new Error('Invalid FSB5 header');
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = dv.getUint32(4, true);
  const numSamples = dv.getUint32(8, true);
  const sampleHeadersSize = dv.getUint32(12, true);
  const nameTableSize = dv.getUint32(16, true);
  const dataSize = dv.getUint32(20, true);
  const mode = dv.getUint32(24, true);
  const hdrSize = version === 0 ? 64 : 60;

  let p = hdrSize;
  const hdrEnd = hdrSize + sampleHeadersSize;
  const samples = new Array(numSamples);

  for (let i = 0; i < numSamples; i++) {
    const raw64 = dv.getBigUint64(p, true);
    p += 8;
    let nextChunk = Number(raw64 & 1n);
    const freqIdx = Number((raw64 >> 1n) & 0xfn);
    let channels = Number((raw64 >> 5n) & 1n) + 1;
    const dataOffset = Number((raw64 >> 6n) & 0xfffffffn) * 16;
    const sampleCount = Number((raw64 >> 34n) & 0x3fffffffn);

    let frequency = FSB5_FREQ[freqIdx] || 0;
    let vorbisCrc = null;
    while (nextChunk && p + 4 <= hdrEnd) {
      const ch = dv.getUint32(p, true);
      p += 4;
      nextChunk = ch & 1;
      const cSize = (ch >>> 1) & 0xffffff;
      const cType = (ch >>> 25) & 0x7f;
      if (cType === 1 && cSize === 1) { // CHANNELS
        channels = buf[p];
      } else if (cType === 2 && cSize === 4) { // FREQUENCY
        frequency = dv.getUint32(p, true);
      } else if (cType === 11 && cSize >= 4) { // VORBISDATA
        vorbisCrc = dv.getUint32(p, true);
      }
      p += cSize;
    }

    samples[i] = {
      name: String(i).padStart(4, '0'),
      frequency,
      channels,
      dataOffset,
      samples: sampleCount,
      vorbisCrc,
      data: null,
    };
  }

  if (nameTableSize > 0) {
    const ntStart = hdrSize + sampleHeadersSize;
    const ntEnd = Math.min(buf.length, ntStart + nameTableSize);
    for (let i = 0; i < numSamples; i++) {
      if (ntStart + (i + 1) * 4 > ntEnd) break;
      const rel = dv.getUint32(ntStart + i * 4, true);
      const sOff = ntStart + rel;
      if (sOff >= ntEnd) continue;
      let sEnd = sOff;
      while (sEnd < ntEnd && buf[sEnd] !== 0) sEnd++;
      samples[i].name = textDec.decode(buf.subarray(sOff, sEnd));
    }
  }

  if (!namesOnly) {
    const dataBase = hdrSize + sampleHeadersSize + nameTableSize;
    const dataLimit = Math.min(buf.length - dataBase, dataSize);
    for (let i = 0; i < numSamples; i++) {
      const start = samples[i].dataOffset;
      const end = i < numSamples - 1 ? Math.min(samples[i + 1].dataOffset, dataLimit) : dataLimit;
      samples[i].data = start < end ? buf.subarray(dataBase + start, dataBase + end) : new Uint8Array(0);
    }
  }

  return { version, numSamples, mode, dataSize, samples };
}

function buildIdHeader(channels, frequency, bsShortLog2, bsLongLog2) {
  const pkt = new Uint8Array(30);
  const dv = new DataView(pkt.buffer);
  pkt[0] = 0x01;
  pkt[1] = 0x76; pkt[2] = 0x6f; pkt[3] = 0x72; pkt[4] = 0x62; pkt[5] = 0x69; pkt[6] = 0x73; // "vorbis"
  dv.setUint32(7, 0, true); // version
  pkt[11] = channels & 0xff;
  dv.setUint32(12, frequency >>> 0, true);
  dv.setUint32(16, 0, true); // bitrate_max
  dv.setUint32(20, 0, true); // bitrate_nom
  dv.setUint32(24, 0, true); // bitrate_min
  pkt[28] = ((bsLongLog2 & 0x0f) << 4) | (bsShortLog2 & 0x0f);
  pkt[29] = 0x01; // framing flag
  return pkt;
}

const COMMENT_HEADER = (() => {
  const vendor = textEnc.encode('Xiph.Org libVorbis I');
  const pkt = new Uint8Array(7 + 4 + vendor.length + 4 + 1);
  const dv = new DataView(pkt.buffer);
  pkt[0] = 0x03;
  pkt[1] = 0x76; pkt[2] = 0x6f; pkt[3] = 0x72; pkt[4] = 0x62; pkt[5] = 0x69; pkt[6] = 0x73; // "vorbis"
  dv.setUint32(7, vendor.length, true);
  pkt.set(vendor, 11);
  dv.setUint32(11 + vendor.length, 0, true); // user_comment_list_length
  pkt[15 + vendor.length] = 0x01; // framing flag
  return pkt;
})();

function rebuildVorbisOgg(sample, setupMap) {
  if (sample.vorbisCrc == null) throw new Error('FSB5 sample missing VORBISDATA chunk');
  const hdr = setupMap.get(sample.vorbisCrc >>> 0);
  if (!hdr) throw new Error(`Unknown FSB5 Vorbis setup crc32=${sample.vorbisCrc >>> 0}`);
  if (!sample.frequency) throw new Error('FSB5 sample missing frequency');

  const ogg = new OggStream(1);
  const idHdr = buildIdHeader(sample.channels, sample.frequency, hdr.bsShortLog2, hdr.bsLongLog2);
  ogg.packetIn(idHdr, 0, { bos: true, flush: true });
  ogg.packetIn(COMMENT_HEADER, 0, {});
  ogg.packetIn(hdr.setup, 0, { flush: true });

  const data = sample.data;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  let granule = 0;
  let prevBs = 0;

  let pktSize = pos + 2 <= data.length ? dv.getUint16(pos, true) : 0;
  pos += 2;
  while (pktSize > 0 && pos + pktSize <= data.length) {
    const pkt = data.subarray(pos, pos + pktSize);
    pos += pktSize;
    let nextSize = pos + 2 <= data.length ? dv.getUint16(pos, true) : 0;
    if (nextSize > 0 && pos + 2 + nextSize > data.length) nextSize = 0;
    pos += 2;

    if ((pkt[0] & 1) !== 0) {
      throw new Error('Non-audio Vorbis packet encountered in FSB5 stream');
    }
    const modeNum = (pkt[0] >>> 1) & hdr.modeMask;
    if (modeNum >= hdr.modeCount) {
      throw new Error(`Invalid Vorbis mode ${modeNum} >= ${hdr.modeCount}`);
    }
    const isLong = modeNum < 32
      ? ((hdr.flagsLo >>> modeNum) & 1) !== 0
      : ((hdr.flagsHi >>> (modeNum - 32)) & 1) !== 0;
    const bs = isLong ? hdr.bsLong : hdr.bsShort;
    granule = prevBs ? granule + ((bs + prevBs) >>> 2) : 0;
    prevBs = bs;

    ogg.packetIn(pkt, granule, { eos: nextSize === 0 });
    pktSize = nextSize;
  }

  return ogg.finish();
}

function rebuildPcmWav(sample, bitsPerSample) {
  const bytesPerSample = bitsPerSample >> 3;
  const blockAlign = sample.channels * bytesPerSample;
  const byteRate = sample.frequency * blockAlign;
  const dataLen = sample.data.length;
  const out = new Uint8Array(44 + dataLen);
  const dv = new DataView(out.buffer);
  out.set(textEnc.encode('RIFF'), 0);
  dv.setUint32(4, 36 + dataLen, true);
  out.set(textEnc.encode('WAVEfmt '), 8);
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, sample.channels, true);
  dv.setUint32(24, sample.frequency, true);
  dv.setUint32(28, byteRate, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, bitsPerSample, true);
  out.set(textEnc.encode('data'), 36);
  dv.setUint32(40, dataLen, true);
  out.set(sample.data, 44);
  return out;
}

// ---------------- FMOD Studio RIFF FEV bank parser (faithful port of audio.py) ----------------

function parsePlaylist(d) {
  if (d.length < 12) return [];
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = dv.getUint16(8, true) >>> 1;
  const size = dv.getUint16(10, true) || 20;
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = 12 + i * size;
    if (o + 16 <= d.length) out.push(uuidLE(d, o));
  }
  return out;
}

function parseArrays(d, p) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const out = [];
  while (p + 2 <= d.length) {
    const hdr = dv.getUint16(p, true);
    const n = hdr >>> 1;
    const fixed = hdr & 1;
    p += 2;
    if (!n) { out.push([]); continue; }
    if (fixed) {
      if (p + 2 > d.length) break;
      const es = dv.getUint16(p, true);
      p += 2;
      if (!es || p + n * es > d.length) break;
      const items = new Array(n);
      for (let i = 0; i < n; i++) items[i] = d.subarray(p + i * es, p + (i + 1) * es);
      out.push(items);
      p += n * es;
    } else {
      const items = [];
      let ok = true;
      for (let i = 0; i < n; i++) {
        if (p + 2 > d.length) { ok = false; break; }
        const es = dv.getUint16(p, true);
        p += 2;
        if (!es || p + es > d.length) { ok = false; break; }
        items.push(d.subarray(p, p + es));
        p += es;
      }
      if (!ok) break;
      out.push(items);
    }
  }
  return out;
}

function parseBusDb(d) {
  if (d.length < 12) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let pos = 8;
  while (pos + 4 <= d.length) {
    const tag = dv.getUint16(pos, true);
    const val = dv.getUint16(pos + 2, true);
    if (tag === 3 && val === 16 && pos + 20 <= d.length) {
      pos += 20;
      continue;
    }
    if (tag === 1) {
      pos += 4;
      if (val === 8 && pos + 4 <= d.length) {
        const db = dv.getFloat32(pos, true);
        return (db >= -120 && db <= 40) ? db : null;
      }
      if (val >= 2 && pos + 18 <= d.length && dv.getUint16(pos, true) === 16) {
        pos += 18;
      }
      if (pos + 6 <= d.length && dv.getUint16(pos, true) === 8) {
        const db = dv.getFloat32(pos + 2, true);
        return (db >= -120 && db <= 40) ? db : null;
      }
      return null;
    }
    return null;
  }
  return null;
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

function parseBank(name, raw) {
  const b = {
    name,
    events: new Map(),       // event guid -> timeline guid
    timelines: new Map(),    // timeline guid -> [{inst, start, length, loops}]
    regions: new Map(),      // timeline guid -> [[start, length]]
    holds: new Map(),        // timeline guid -> [pos]
    sheets: [],              // [{key: Uint8Array(16), param: string, insts: string[]}]
    evbody: new Map(),       // event guid -> Uint8Array (copied, so raw bank can be GC'd)
    instruments: new Map(),  // guid -> {kind, ref, children, owner?, param?}
    waves: new Map(),        // waveform guid -> sample index
    fsb: findFourCC(raw, 0x46, 0x53, 0x42, 0x35),
    evMaxInst: new Map(),    // event guid -> max_instances
    busParent: new Map(),    // bus guid -> parent bus guid
    busDb: new Map(),        // bus guid -> dB
  };
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let last = null;

  function walk(off, end) {
    let curBus = null;
    while (off + 8 <= end) {
      const cid = fourCC(raw, off);
      const size = dv.getUint32(off + 4, true);
      const body = off + 8;
      if (cid === 'RIFF' || cid === 'LIST') {
        if (body + 4 <= end && fourCC(raw, body) !== 'SND ') {
          walk(body + 4, Math.min(end, body + size));
        }
      } else if (cid !== 'SND ') {
        const dEnd = Math.min(end, body + size);
        const d = raw.subarray(body, dEnd);
        const ddv = new DataView(d.buffer, d.byteOffset, d.byteLength);
        if (cid === 'EVTB' && d.length >= 48) {
          const eg = uuidLE(d, 0);
          b.events.set(eg, uuidLE(d, 32));
          b.evbody.set(eg, d.slice()); // own small copy so full raw .bank can be GC'd
          if (d.length >= 84) {
            const mi = ddv.getInt32(80, true);
            b.evMaxInst.set(eg, (mi > 0 && mi < 10000) ? mi : 0);
          }
        } else if ((cid === 'GBSB' || cid === 'IBSB' || cid === 'MBSB' || cid === 'BUSB') && d.length >= 34) {
          curBus = uuidLE(d, 0);
          const pg = uuidLE(d, 18);
          if (pg !== ZERO_UUID) b.busParent.set(curBus, pg);
        } else if (cid === 'BUS ' && curBus) {
          const db = parseBusDb(d);
          if (db !== null) b.busDb.set(curBus, db);
        } else if (cid === 'TLNB' && d.length >= 18) {
          const tl = uuidLE(d, 0);
          const arr = parseArrays(d, 16);
          let clips = b.timelines.get(tl);
          if (!clips) { clips = []; b.timelines.set(tl, clips); }
          for (const [k, loops] of [[0, true], [1, false]]) {
            const list = arr[k] || [];
            for (const e of list) {
              if (e.length >= 24) {
                const edv = new DataView(e.buffer, e.byteOffset, e.byteLength);
                clips.push({
                  inst: uuidLE(e, 0),
                  start: edv.getUint32(16, true),
                  length: edv.getUint32(20, true),
                  loops,
                });
              }
            }
          }
          if (arr.length > 2 && arr[2].length) {
            let holds = b.holds.get(tl);
            if (!holds) { holds = []; b.holds.set(tl, holds); }
            for (const e of arr[2]) {
              if (e.length >= 4) holds.push(new DataView(e.buffer, e.byteOffset, 4).getUint32(0, true));
            }
          }
          if (arr.length > 3 && arr[3].length) {
            let regs = b.regions.get(tl);
            if (!regs) { regs = []; b.regions.set(tl, regs); }
            for (const e of arr[3]) {
              if (e.length >= 26) {
                const edv = new DataView(e.buffer, e.byteOffset, e.byteLength);
                const nlen = edv.getUint16(20, true);
                if (22 + nlen + 4 <= e.length) {
                  regs.push([edv.getUint32(16, true), edv.getUint32(22 + nlen, true)]);
                }
              }
            }
          }
        } else if (cid === 'PMLB' && d.length >= 34) {
          const arr = parseArrays(d, 32);
          const insts = [];
          for (const e of (arr[0] || [])) {
            if (e.length >= 16) insts.push(uuidLE(e, 0));
          }
          b.sheets.push({ key: d.slice(0, 16), param: uuidLE(d, 16), insts });
        } else if (cid in INSTR_KINDS && d.length >= 16) {
          last = uuidLE(d, 0);
          b.instruments.set(last, {
            kind: INSTR_KINDS[cid],
            ref: d.length >= 32 ? uuidLE(d, 16) : null,
            children: [],
          });
        } else if (cid === 'PLST' && last) {
          b.instruments.get(last).children = parsePlaylist(d);
        } else if (cid === 'INST' && last && d.length >= 16) {
          const inst = b.instruments.get(last);
          inst.owner = uuidLE(d, 0);
          if (inst.kind === 'wave' && d.length >= 118) {
            inst.offset = ddv.getUint32(114, true);
          }
          if (d.length >= 150) {
            inst.param = [
              uuidLE(d, d.length - 26),
              ddv.getFloat32(d.length - 8, true),
              ddv.getFloat32(d.length - 4, true),
            ];
          }
        } else if (cid === 'WAV ' && d.length >= 26) {
          b.waves.set(uuidLE(d, 0), ddv.getUint32(22, true));
        }
      }
      off = body + size + (size & 1);
    }
  }

  walk(0, raw.length);
  return b;
}

class ByteLRU {
  constructor(maxBytes) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.map = new Map();
  }
  get(key) {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }
  set(key, val) {
    const sz = val.byteLength || val.length || 0;
    if (this.map.has(key)) {
      const old = this.map.get(key);
      this.bytes -= old.byteLength || old.length || 0;
      this.map.delete(key);
    }
    if (sz > this.maxBytes) return;
    this.map.set(key, val);
    this.bytes += sz;
    while (this.bytes > this.maxBytes && this.map.size > 1) {
      const oldestKey = this.map.keys().next().value;
      const oldest = this.map.get(oldestKey);
      this.bytes -= oldest.byteLength || oldest.length || 0;
      this.map.delete(oldestKey);
    }
  }
}

function layerScore(names, clip) {
  const i = clip.choices.length ? clip.choices[0] : -1;
  if (i < 0 || i >= names.length) return 0;
  const toks = new Set(names[i].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return 2 * (toks.has('battle') ? 1 : 0)
    - 3 * (toks.has('ft') || toks.has('dt') ? 1 : 0)
    - (toks.has('base') || toks.has('idle') ? 1 : 0);
}

function prettyBgm(path) {
  const base = path.split('/').pop().replace(/^bgm_/, '').replace(/_/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : path;
}

export class AudioEngine {
  /**
   * @param {object} archive SSRAArchive instance
   * @param {() => Promise<Map>} loadSetupFn lazy loader returning Map<crc32, setupInfo>
   * @param {{ cacheMb?: number }} opts
   */
  constructor(archive, loadSetupFn, { cacheMb = 48 } = {}) {
    this.ar = archive;
    this._loadSetupFn = loadSetupFn;
    this._setupPromise = null;
    this._guidsPromise = null;
    this.pathGuid = new Map();
    this.guidParam = new Map();
    this._banks = new Map();
    this._fsbMeta = new Map();      // bank -> { fsbOff, mode, dataBase, dataLimit, samples } (no audio data retained!)
    this._bankNames = new Map();    // bank -> string[]
    this._voiceIndex = new Map();   // bank -> Map<sampleName, index>
    this._ogg = new ByteLRU(cacheMb * 1024 * 1024);
    this._index = null;
    this._indexPromise = null;
    this._sceneCache = new Map();
    this._jukeboxCache = null;
    this._voiceTablesCache = null;
    this._installedGroups = this._computeInstalledGroups();
  }

  _computeInstalledGroups() {
    const out = new Set();
    if (!this.ar || !this.ar.streams) return null;
    for (const [grp, spans] of this.ar.streams.entries()) {
      if (spans.length && spans.every(s => !!s.file)) out.add(grp);
    }
    return out;
  }

  installed(path) {
    const e = this.ar?.entries?.get(path);
    if (!e || e.encrypted) return false;
    if (this._installedGroups === null) return true;
    if (this._installedGroups.has(e.group)) return true;
    // Partial group: verify only the spans covering this entry
    const want = e.compressed ? e.stored : e.length;
    const spans = this.ar.streams.get(e.group) || [];
    let covered = 0;
    for (const s of spans) {
      if (s.start + s.size <= e.offset || e.offset + want <= s.start) continue;
      if (!s.file) return false;
      covered += Math.min(e.offset + want, s.start + s.size) - Math.max(e.offset, s.start);
    }
    return covered === want;
  }

  async ensureGuids() {
    if (this._guidsPromise) return this._guidsPromise;
    this._guidsPromise = (async () => {
      if (!this.installed('sound/GUIDs.txt')) return;
      const raw = await this.ar.read('sound/GUIDs.txt');
      const txt = textDec.decode(raw);
      for (const ln of txt.split(/\r?\n/)) {
        const sp = ln.indexOf(' ');
        if (sp <= 0) continue;
        const g = ln.slice(0, sp).replace(/[{}]/g, '').trim().toLowerCase();
        const p = ln.slice(sp + 1).trim();
        if (g && p) {
          this.pathGuid.set(p, g);
          if (p.startsWith('parameter:/')) this.guidParam.set(g, p.slice(11));
        }
      }
    })();
    return this._guidsPromise;
  }

  async ensureSetup() {
    if (!this._setupPromise) {
      this._setupPromise = Promise.resolve().then(() => this._loadSetupFn()).catch(e => {
        this._setupPromise = null;
        throw e;
      });
    }
    return this._setupPromise;
  }

  voiceLangs() {
    const out = [];
    for (const lang of VOICE_LANGS) {
      const suf = `_voc_${lang}.bank`;
      for (const k of this.ar.entries.keys()) {
        if (k.startsWith('sound/') && k.endsWith(suf) && this.installed(k)) {
          out.push(lang);
          break;
        }
      }
    }
    return out;
  }

  eventsUnder(prefix) {
    const p = 'event:/' + prefix;
    const out = [];
    for (const k of this.pathGuid.keys()) {
      if (k.startsWith(p)) out.push(k.slice(p.length));
    }
    out.sort();
    return out;
  }

  async _scanBankRiff(path, totalLen, collectMeta) {
    let pos = 12;
    let fsbOff = -1;
    let metaEnd = 12;
    const chunks = collectMeta ? [] : null;
    while (pos + 8 <= totalLen) {
      const ch = await this.ar.readRange(path, pos, Math.min(12, totalLen - pos));
      if (ch.length < 8) break;
      const cdv = new DataView(ch.buffer, ch.byteOffset, ch.byteLength);
      const cid = fourCC(ch, 0);
      const sz = cdv.getUint32(4, true);
      const body = pos + 8;
      const next = body + sz + (sz & 1);
      const isSnd = cid === 'SND ' || ((cid === 'LIST' || cid === 'RIFF') && ch.length >= 12 && fourCC(ch, 8) === 'SND ');
      if (isSnd) {
        if (fsbOff < 0) {
          const probe = await this.ar.readRange(path, body, Math.min(128, Math.max(0, totalLen - body)));
          const rel = findFourCC(probe, 0x46, 0x53, 0x42, 0x35);
          if (rel >= 0) {
            fsbOff = body + rel;
            if (!collectMeta) break;
          }
        }
      } else if (collectMeta) {
        const end = Math.min(totalLen, next);
        chunks.push([pos, end - pos]);
        metaEnd = end;
      }
      if (next <= pos) break;
      pos = next;
    }
    return { fsbOff, chunks, metaEnd };
  }

  async _readBankHeader(path) {
    // Walk top-level RIFF chunks reading ONLY non-SND chunks (e.g. 2.7 MB instead of 406 MB for master.bank!)
    const e = this.ar.entries.get(path);
    if (!e) return null;
    if (e.compressed || typeof this.ar.readRange !== 'function' || e.length <= 262144) {
      const full = await this.ar.read(path);
      return { raw: full, fsbOff: findFourCC(full, 0x46, 0x53, 0x42, 0x35), isFull: true };
    }
    const head = await this.ar.readRange(path, 0, Math.min(12, e.length));
    if (head.length < 12 || fourCC(head, 0) !== 'RIFF') {
      const full = await this.ar.read(path);
      return { raw: full, fsbOff: findFourCC(full, 0x46, 0x53, 0x42, 0x35), isFull: true };
    }
    const { fsbOff, chunks, metaEnd } = await this._scanBankRiff(path, e.length, true);
    // Common fast layout: all non-SND chunks precede SND contiguously -> single contiguous slice!
    if (chunks.length && chunks[0][0] === 12 && chunks[chunks.length - 1][0] + chunks[chunks.length - 1][1] === metaEnd
        && chunks.reduce((s, c) => s + c[1], 0) === metaEnd - 12) {
      const slice = await this.ar.readRange(path, 0, metaEnd);
      // Rewrite RIFF size to match slice so walk() stays inside bounds cleanly
      const out = slice.slice();
      new DataView(out.buffer).setUint32(4, out.length - 8, true);
      return { raw: out, fsbOff, isFull: false };
    }
    const tot = 12 + chunks.reduce((s, c) => s + c[1], 0);
    const out = new Uint8Array(tot);
    out.set(head, 0);
    new DataView(out.buffer).setUint32(4, tot - 8, true);
    let at = 12;
    for (const [co, cl] of chunks) {
      const part = await this.ar.readRange(path, co, cl);
      out.set(part, at);
      at += part.length;
    }
    return { raw: out, fsbOff, isFull: false };
  }

  async _getFsbMeta(name, knownFull = null, knownFsbOff = -1) {
    if (this._fsbMeta.has(name)) return this._fsbMeta.get(name);
    const path = `sound/${name}.bank`;
    if (!this.installed(path)) { this._fsbMeta.set(name, null); return null; }
    const e = this.ar.entries.get(path);
    let meta = null;
    const buildMeta = (buf, bufOff, fsbOff, totalLen, shdr, ntab, dsz, hdrSize) => {
      const fsb = parseFsb5(buf, bufOff, { namesOnly: true });
      const dataBase = fsbOff + hdrSize + shdr + ntab;
      return { fsbOff, mode: fsb.mode, dataBase, dataLimit: Math.min(totalLen - dataBase, dsz), samples: fsb.samples };
    };
    const readFsbHeader = (buf, off) => {
      const dv = new DataView(buf.buffer, buf.byteOffset + off, Math.min(64, buf.byteLength - off));
      const ver = dv.getUint32(4, true);
      return [dv.getUint32(12, true), dv.getUint32(16, true), dv.getUint32(20, true), ver === 0 ? 64 : 60];
    };
    try {
      if (knownFull) {
        const fsbOff = knownFsbOff >= 0 ? knownFsbOff : findFourCC(knownFull, 0x46, 0x53, 0x42, 0x35);
        if (fsbOff >= 0) {
          const [shdr, ntab, dsz, hdrSize] = readFsbHeader(knownFull, fsbOff);
          meta = buildMeta(knownFull, fsbOff, fsbOff, knownFull.length, shdr, ntab, dsz, hdrSize);
        }
      } else if (!e.compressed && typeof this.ar.readRange === 'function') {
        let fsbOff = knownFsbOff;
        if (fsbOff < 0) {
          const cachedBank = this._banks.get(name);
          if (cachedBank && cachedBank.fsb >= 0) fsbOff = cachedBank.fsb;
        }
        if (fsbOff < 0) {
          // Walk top-level RIFF tags to locate SND chunk without loading the bank
          ({ fsbOff } = await this._scanBankRiff(path, e.length, false));
        }
        if (fsbOff >= 0 && fsbOff + 60 <= e.length) {
          const fhdr = await this.ar.readRange(path, fsbOff, Math.min(64, e.length - fsbOff));
          const [shdr, ntab, dsz, hdrSize] = readFsbHeader(fhdr, 0);
          const dirBuf = await this.ar.readRange(path, fsbOff, hdrSize + shdr + ntab);
          meta = buildMeta(dirBuf, 0, fsbOff, e.length, shdr, ntab, dsz, hdrSize);
        }
      } else {
        const full = await this.ar.read(path);
        return this._getFsbMeta(name, full, knownFsbOff);
      }
    } catch (_) {
      meta = null;
    }
    this._fsbMeta.set(name, meta);
    if (meta && !this._bankNames.has(name)) {
      this._bankNames.set(name, meta.samples.map(s => s.name));
    }
    return meta;
  }

  async bank(name) {
    if (this._banks.has(name)) return this._banks.get(name);
    const path = `sound/${name}.bank`;
    let b = null;
    if (this.installed(path)) {
      try {
        const h = await this._readBankHeader(path);
        if (h) {
          b = parseBank(name, h.raw);
          if (h.fsbOff >= 0) b.fsb = h.fsbOff;
          if (h.isFull && b.fsb >= 0) await this._getFsbMeta(name, h.raw, b.fsb);
        }
      } catch (_) {
        b = null;
      }
    }
    this._banks.set(name, b);
    return b;
  }

  async sampleNames(name) {
    const hit = this._bankNames.get(name);
    if (hit !== undefined) return hit;
    const meta = await this._getFsbMeta(name);
    const names = meta ? meta.samples.map(s => s.name) : [];
    this._bankNames.set(name, names);
    return names;
  }

  _guessBanks(path) {
    const parts = path.split('/');
    const out = [];
    if (parts.length >= 3 && (parts[0] === 'character' || parts[0] === 'monster' || parts[0] === 'mercenary')) {
      const pre = parts[0] === 'monster' ? 'monster_' : 'char_';
      out.push(pre + parts[1]);
    }
    if (parts[0] === 'bgm') {
      const tail = parts[parts.length - 1];
      out.push('bgm_' + tail);
      if (tail.startsWith('bgm_')) out.push(tail);
      if (parts.length >= 3) out.push('bgm_' + parts[1]);
    }
    if (parts[0] === 'effect') {
      out.push('effect', 'battle_effect', 'sfx', 'common');
    }
    out.push('master');
    return out;
  }

  async _fullIndex() {
    if (this._index) return this._index;
    if (this._indexPromise) return this._indexPromise;
    this._indexPromise = (async () => {
      const banks = [];
      for (const k of this.ar.entries.keys()) {
        if (!k.startsWith('sound/') || !k.endsWith('.bank') || k.includes('_voc_') || k.endsWith('.strings.bank')) continue;
        if (this.installed(k)) banks.push(k);
      }
      const perBank = new Array(banks.length);
      let nextIdx = 0;
      const nWorkers = Math.min(8, banks.length);
      await Promise.all(Array.from({ length: nWorkers }, async () => {
        while (nextIdx < banks.length) {
          const bi = nextIdx++;
          const k = banks[bi];
          let h;
          try { h = await this._readBankHeader(k); } catch (_) { continue; }
          if (!h) continue;
          const raw = h.raw;
          const limit = (h.isFull && h.fsbOff > 0) ? h.fsbOff : raw.length;
          const guids = [];
          let pos = 0;
          while (pos + 24 <= limit) {
            const hit = findFourCC(raw, 0x45, 0x56, 0x54, 0x42, pos); // "EVTB"
            if (hit < 0 || hit + 24 > limit) break;
            guids.push(uuidLE(raw, hit + 8));
            pos = hit + 4;
          }
          if (guids.length) perBank[bi] = [k.slice(6, -5), guids];
        }
      }));
      const idx = new Map();
      for (const item of perBank) {
        if (!item) continue;
        const [bname, guids] = item;
        for (const eg of guids) if (!idx.has(eg)) idx.set(eg, bname);
      }
      this._index = idx;
      return idx;
    })().catch(err => { this._indexPromise = null; throw err; });
    return this._indexPromise;
  }

  async eventBank(path) {
    await this.ensureGuids();
    const g = this.pathGuid.get('event:/' + path);
    if (!g) return null;
    for (const name of this._guessBanks(path)) {
      const b = await this.bank(name);
      if (b && b.events.has(g)) return name;
    }
    const idx = await this._fullIndex();
    const name = idx.get(g);
    if (!name) return null;
    const b = await this.bank(name);
    return (b && b.events.has(g)) ? name : null;
  }

  _leaves(b, g, depth) {
    const i = b.instruments.get(g);
    if (!i || depth > 6) return [];
    if (i.kind === 'wave') {
      const w = b.waves.get(i.ref);
      return w !== undefined ? [w] : [];
    }
    if (i.kind === 'multi' || i.kind === 'scatter') {
      const out = [];
      for (const c of i.children) out.push(...this._leaves(b, c, depth + 1));
      return out;
    }
    if (i.kind === 'event' && b.events.has(i.ref)) {
      const tl = b.events.get(i.ref);
      for (const cl of (b.timelines.get(tl) || [])) {
        const got = this._leaves(b, cl.inst, depth + 1);
        if (got.length) return got;
      }
    }
    return [];
  }

  _sheetInfo(b, g, { phase = 0, params = null } = {}) {
    const body = b.evbody.get(g);
    if (!body || !b.sheets.length) return { clips: [], sheetPhases: 1 };
    const out = [];
    let sheetPhases = 1;
    const EPS = 1e-4;
    const atVal = (items, v) => items.filter(x => v >= x.min - EPS && v <= x.max + EPS);
    const sig = arr => arr.map(x => x.i).sort().join(',');
    for (const sh of b.sheets) {
      if (!sh.insts.length || !bytesContain(body, sh.key)) continue;
      const items = [];
      for (const i of sh.insts) {
        const ch = this._leaves(b, i, 0);
        if (!ch.length) continue;
        const p = b.instruments.get(i)?.param || [null, 0, 0];
        items.push({ i, min: p[1], max: Math.max(p[1], p[2]), ch });
      }
      if (!items.length) continue;
      let low = Infinity, high = -Infinity;
      for (const x of items) {
        if (x.min < low) low = x.min;
        if (x.max > high) high = x.max;
      }
      const loPick = atVal(items, low);
      const hiPick = atVal(items, high);
      const multi = sig(loPick) !== sig(hiPick) && hiPick.length > 0;
      if (multi) sheetPhases = Math.max(sheetPhases, 2);
      const pname = this.guidParam.get(sh.param);
      let picked = null;
      if (params && pname && Object.prototype.hasOwnProperty.call(params, pname)) {
        const v = Number(params[pname]);
        if (Number.isFinite(v)) {
          picked = atVal(items, v);
          if (!picked.length) {
            const dist = x => v < x.min ? x.min - v : v - x.max;
            let best = Infinity;
            for (const x of items) best = Math.min(best, dist(x));
            picked = items.filter(x => dist(x) <= best + EPS);
          }
        }
      }
      if (!picked) {
        if (multi && Number(phase) >= 1) picked = hiPick;
        else {
          const thresh = Math.max(low, 0);
          picked = items.filter(x => x.min <= thresh);
          if (!picked.length) picked = loPick;
        }
      }
      for (const x of picked) out.push({ start: 0, length: 0, choices: x.ch, loops: true });
    }
    return { clips: out, sheetPhases };
  }

  async _eventMix(b, g) {
    const mb = b.name !== 'master' ? await this.bank('master') : null;
    const getParent = k => (b.busParent.has(k) ? b.busParent.get(k) : mb?.busParent.get(k));
    const hasBus = k => b.busDb.has(k) || b.busParent.has(k) || Boolean(mb && (mb.busDb.has(k) || mb.busParent.has(k)));
    const getDb = k => (b.busDb.has(k) ? b.busDb.get(k) : mb?.busDb.get(k)) || 0;
    const eb = b.evbody.get(g);
    const maxInst = b.evMaxInst.get(g) || 0;

    const chainDb = (start, stop = null) => {
      let tot = 0;
      let cur = start;
      const seen = new Set();
      while (cur && !seen.has(cur) && cur !== stop) {
        seen.add(cur);
        tot += getDb(cur);
        cur = getParent(cur);
      }
      return tot;
    };

    let db = 0;
    if (eb && eb.length >= 80) {
      const ib = uuidLE(eb, 48);
      const mbs = uuidLE(eb, 64);
      db += chainDb(ib) + chainDb(mbs);
      let maxTrack = -Infinity;
      for (let k = 80; k < eb.length - 18; k++) {
        if (eb[k] === 0x10 && eb[k + 1] === 0x00) {
          const cand = uuidLE(eb, k + 2);
          if (hasBus(cand)) {
            const td = chainDb(cand, mbs);
            if (td > maxTrack) maxTrack = td;
          }
        }
      }
      if (maxTrack > -Infinity) db += maxTrack;
    }
    const gain = Math.max(0, Math.min(4, Math.pow(10, db / 20)));
    return {
      gain: Math.round(gain * 1e6) / 1e6,
      db: Math.round(db * 1e3) / 1e3,
      max_instances: maxInst,
    };
  }

  async event(path, opts) {
    const name = await this.eventBank(path);
    if (!name) return null;
    const b = await this.bank(name);
    const g = this.pathGuid.get('event:/' + path);
    const tl = b.events.get(g);
    let clips = [];
    let sheetPhases = 1;
    for (const cl of (b.timelines.get(tl) || [])) {
      const ch = this._leaves(b, cl.inst, 0);
      if (!ch.length) continue;
      const inst = b.instruments.get(cl.inst);
      const offset = (inst && inst.kind === 'wave' && inst.offset > 0) ? inst.offset : 0;
      clips.push({ start: cl.start, length: cl.length, offset, choices: ch, loops: cl.loops });
    }
    if (!clips.length) {
      const si = this._sheetInfo(b, g, opts);
      clips = si.clips;
      sheetPhases = si.sheetPhases;
    }
    if (!clips.length) {
      for (const [ig, i] of b.instruments.entries()) {
        if (i.owner === tl || i.owner === g) {
          const ch = this._leaves(b, ig, 0);
          if (ch.length) clips.push({ start: 0, length: 0, choices: ch, loops: false });
        }
      }
    }
    const holds = b.holds.get(tl) || [];
    const mix = await this._eventMix(b, g);
    return {
      bank: name,
      clips,
      regions: (b.regions.get(tl) || []).slice(),
      sheetPhases,
      hold: holds.length ? holds[0] : null,
      ...mix,
    };
  }

  async music(path, { phase = 0, params = null } = {}) {
    const ev = await this.event(path, { phase, params });
    if (!ev) return null;
    const names = await this.sampleNames(ev.bank);
    const clips = ev.clips;
    const groups = new Map();
    for (let i = 0; i < clips.length; i++) {
      const k = `${Math.round(clips[i].start / 480)},${Math.round(clips[i].length / 480)}`;
      let arr = groups.get(k);
      if (!arr) { arr = []; groups.set(k, arr); }
      arr.push(i);
    }
    const drop = new Set();
    for (const idx of groups.values()) {
      if (idx.length <= 1) continue;
      let best = idx[0];
      let bestScore = layerScore(names, clips[best]);
      for (let k = 1; k < idx.length; k++) {
        const sc = layerScore(names, clips[idx[k]]);
        if (sc > bestScore || (sc === bestScore && idx[k] < best)) {
          best = idx[k];
          bestScore = sc;
        }
      }
      for (const i of idx) if (i !== best) drop.add(i);
    }
    let keep = clips.filter((_, i) => !drop.has(i));
    let loop = null;
    let tails = false;
    const validRegions = ev.regions.filter(([, ln]) => ln > 0).sort((a, b) => a[0] - b[0]);
    const phases = Math.max(validRegions.length > 1 ? validRegions.length : 1, ev.sheetPhases || 1);
    if (validRegions.length > 1) {
      // Multi-region timeline (e.g. bgm/boss_waltraute_02: P1 inst 0..215.7s, P2 vocal 215.7..431.4s).
      // TLNB regions are unsorted and include zero-length markers; pick the requested phase region
      // (honoring bgm_parameter_stance transition_jump / phase when provided), exclude clips from
      // earlier phases (prevents P1's reverb tail replaying over every P2 loop), and shift starts to 0.
      let req = Number(phase) | 0;
      if (params && typeof params === 'object') {
        for (const k of ['transition_jump', 'phase', 'transition']) {
          if (Object.prototype.hasOwnProperty.call(params, k) && Number.isFinite(Number(params[k]))) {
            req = Math.round(Number(params[k]));
            break;
          }
        }
      }
      const idx = Math.max(0, Math.min(validRegions.length - 1, req));
      const [st, ln] = validRegions[idx];
      const rEnd = st + ln;
      const sliced = keep
        .filter(c => c.start >= st && c.start < rEnd)
        .map(c => ({ ...c, start: c.start - st }));
      if (sliced.length) {
        keep = sliced;
        loop = [0, ln];
        tails = keep.some(c => c.start + c.length > ln);
      } else {
        loop = [st, rEnd];
      }
    } else if (validRegions.length === 1) {
      const [st, ln] = validRegions[0];
      loop = [st, st + ln];
    } else if (ev.hold == null && !keep.some(c => c.loops)) {
      let body = null;
      for (const c of keep) {
        if (!body || c.length > body.length || (c.length === body.length && c.start < body.start)) body = c;
      }
      if (body) {
        const sameChoices = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
        let repStart = Infinity;
        for (const t of keep) {
          if (t !== body && sameChoices(t.choices, body.choices) && t.start > body.start + body.length / 2) {
            if (t.start < repStart) repStart = t.start;
          }
        }
        if (repStart < Infinity) {
          loop = [body.start, repStart];
          tails = true;
        }
      }
      if (!loop) {
        let end = 0;
        for (const c of keep) if (c.start + c.length > end) end = c.start + c.length;
        if (end > 0) loop = [0, end];
      }
    }
    return { ...ev, clips: keep, loop, tails, phases };
  }

  async voice(model, line, langs = null) {
    const list = (langs && langs.length) ? langs : VOICE_LANGS;
    const target = `vo_${model}_${line}`;
    for (const lang of list) {
      const bank = `${model}_voc_${lang}`;
      const path = `sound/${bank}.bank`;
      if (!this.installed(path)) continue;
      let idxMap = this._voiceIndex.get(bank);
      if (!idxMap) {
        const meta = await this._getFsbMeta(bank);
        idxMap = new Map();
        if (meta) {
          for (let i = 0; i < meta.samples.length; i++) idxMap.set(meta.samples[i].name, i);
        }
        this._voiceIndex.set(bank, idxMap);
      }
      const i = idxMap.get(target);
      if (i !== undefined) return { bank, index: i };
    }
    return null;
  }

  async sampleAudio(bank, index) {
    const key = `${bank}#${index}`;
    const hit = this._ogg.get(key);
    if (hit) return hit;

    const meta = await this._getFsbMeta(bank);
    if (!meta || index < 0 || index >= meta.samples.length) return null;
    const sMeta = meta.samples[index];
    const start = sMeta.dataOffset;
    const end = index < meta.samples.length - 1
      ? Math.min(meta.samples[index + 1].dataOffset, meta.dataLimit)
      : meta.dataLimit;
    const path = `sound/${bank}.bank`;
    const sampleData = start < end
      ? (typeof this.ar.readRange === 'function'
          ? await this.ar.readRange(path, meta.dataBase + start, end - start)
          : (await this.ar.read(path)).subarray(meta.dataBase + start, meta.dataBase + end))
      : new Uint8Array(0);
    const sample = { ...sMeta, data: sampleData };

    let body, mime;
    if (meta.mode === 15) { // VORBIS
      const setupMap = await this.ensureSetup();
      body = rebuildVorbisOgg(sample, setupMap);
      mime = 'audio/ogg';
    } else if (meta.mode === 1) { // PCM8
      body = rebuildPcmWav(sample, 8);
      mime = 'audio/wav';
    } else if (meta.mode === 2) { // PCM16
      body = rebuildPcmWav(sample, 16);
      mime = 'audio/wav';
    } else if (meta.mode === 11) { // MPEG
      body = sampleData.slice();
      mime = 'audio/mpeg';
    } else {
      throw new Error(`Unsupported FSB5 sound format mode=${meta.mode}`);
    }

    const rec = { body, mime, byteLength: body.byteLength };
    this._ogg.set(key, rec);
    return rec;
  }

  sampleUrl(bank, index, build) {
    return `api/audio/sample?bank=${encodeURIComponent(bank)}&i=${index}&b=${encodeURIComponent(String(build || 0))}`;
  }

  voiceTables(cat) {
    if (this._voiceTablesCache) return this._voiceTablesCache;
    const splitLines = v => String(v || '').replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
    const out = { char: {}, u: {}, monster: {} };
    for (const r of (cat.rows('char_voice@char_voice') || [])) {
      out.char[r.id] = { type: r.voice_array_type || '', lines: splitLines(r.fmod_event) };
    }
    for (const r of (cat.rows('char_u_voice_play@char_u_voice_play') || [])) {
      const mk = String(r.model);
      (out.u[mk] ||= {})[r.motion_type] = { type: r.voice_array_type || '', lines: splitLines(r.fmod_event) };
    }
    for (const r of (cat.rows('monster_voice_play@monster_voice_play') || [])) {
      const mk = String(r.link_model_define_id);
      (out.monster[mk] ||= {})[r.preset_motion_type] = { type: r.voice_array_type || '', lines: splitLines(r.fmod_event) };
    }
    this._voiceTablesCache = out;
    return out;
  }

  async scenePayload(cat, { node, members = [], monsters = [], modelIdFn, startModelFn, phaseModelsFn, modelSettingFn, stageForFn, T_BOSS, T_WAVE } = {}) {
    await this.ensureGuids();
    const mIds = members.map(m => m.char_id).join(',');
    const eIds = monsters.map(m => m.monster_id).join(',');
    const key = `${node}|${mIds}|${eIds}`;
    const cached = this._sceneCache.get(key);
    if (cached) return cached;

    const memOut = {};
    for (const m of members) {
      const mid = String((modelIdFn && modelIdFn(cat, m.char_id)) || m.char_id);
      memOut[m.uid] = { model: mid, events: this.eventsUnder(`character/${mid}/`) };
    }
    const monOut = {};
    const bgmParams = {};
    const addBgmParams = (pm) => {
      if (!modelSettingFn || pm in bgmParams) return;
      const bps = modelSettingFn(cat, pm)?.bgm_parameter_stance;
      if (bps && typeof bps === 'object' && Object.keys(bps).length) bgmParams[pm] = bps;
    };
    for (const m of monsters) {
      const mid = m?.monster_id;
      if (!mid || mid in monOut) continue;
      const row = cat.row('monster', mid) || {};
      const model = String((startModelFn && startModelFn(cat, mid)) || row.link_model_define_id || String(mid).split('_')[0]);
      const pms = phaseModelsFn ? phaseModelsFn(cat, mid) : [model];
      const allModels = [...new Set([model, ...pms.map(String), ...(m.model_id ? [String(m.model_id)] : [])])];
      const alt = {};
      for (const pm of allModels) {
        addBgmParams(pm);
        if (pm !== model) alt[pm] = this.eventsUnder(`monster/${pm}/`);
      }
      monOut[mid] = {
        model,
        events: this.eventsUnder(`monster/${model}/`),
        ...(Object.keys(alt).length ? { alt } : {}),
      };
    }
    let bgm = null;
    try {
      const st = stageForFn(cat, node);
      const comp = String(st?.stage_component || '');
      for (const tbl of [T_BOSS, T_WAVE]) {
        const r = cat.row(tbl, comp) || {};
        const v = r.bgm_map_base;
        if (v && v !== 'none') {
          bgm = String(v).replace(/^event:\//, '');
          break;
        }
      }
    } catch (_) {}

    const payload = {
      members: memOut,
      monsters: monOut,
      effects: this.eventsUnder('effect/'),
      voice: this.voiceTables(cat),
      langs: this.voiceLangs(),
      bgm: bgm || 'bgm/explore_map_base',
      ...(Object.keys(bgmParams).length ? { bgmParams } : {}),
      build: cat.build || 0,
    };
    if (this._sceneCache.size >= 64) this._sceneCache.delete(this._sceneCache.keys().next().value);
    this._sceneCache.set(key, payload);
    return payload;
  }

  async eventPayload(path, build, opts = {}) {
    const isMusic = path.startsWith('bgm/');
    const ev = isMusic ? await this.music(path, opts) : await this.event(path);
    if (!ev) return null;
    const clips = ev.clips.map(c => ({
      start: c.start / SR,
      length: c.length / SR,
      ...(c.offset > 0 ? { offset: c.offset / SR } : {}),
      loops: Boolean(c.loops),
      urls: c.choices.map(i => this.sampleUrl(ev.bank, i, build)),
    }));
    const loop = ev.loop
      ? { start: ev.loop[0] / SR, end: ev.loop[1] / SR, tails: Boolean(ev.tails) }
      : null;
    return {
      path,
      clips,
      music: isMusic,
      gain: ev.gain ?? 1.0,
      max_instances: ev.max_instances ?? 0,
      loop,
      hold: ev.hold != null ? ev.hold / SR : null,
      ...(ev.phases > 1 ? { phases: ev.phases } : {}),
    };
  }

  async jukeboxPayload(cat) {
    if (this._jukeboxCache) return this._jukeboxCache;
    await this.ensureGuids();
    const txt = v => ((v && v !== 'none') ? cat.text(v) : null) || null;
    const srt = r => { const n = parseInt(r.sort, 10); return Number.isFinite(n) ? n : 0; };

    const albumRows = [...(cat.rows('music_box@music_box_album') || [])].sort((a, b) => srt(a) - srt(b));
    const albums = new Map();
    for (const r of albumRows) {
      albums.set(r.id, { id: r.id, name: txt(r.name) || r.id, tracks: [] });
    }
    const seen = new Set();
    const trackRows = [...(cat.rows('music_box@music_box') || [])].sort((a, b) => srt(a) - srt(b));
    for (const r of trackRows) {
      const path = String(r.bgm_path || '').replace(/^event:\//, '');
      const al = albums.get(r.link_music_box_album_id);
      if (!path || !al || seen.has(path)) continue;
      seen.add(path);
      al.tracks.push({
        id: r.id,
        name: txt(r.name) || path.split('/').pop(),
        sub: txt(r.sub_name2),
        path,
      });
    }

    // Collect other game music from catalog tables + GUIDs.txt bgm/* events (fast: no 6,313 enact file scan!)
    const uses = new Map();
    const stageRe = /stage|planet|story_map|out_battle|break_in|battle/i;
    const bgmRe = /bgm\/[a-z0-9_/]+/g;
    const addUse = (p, g) => {
      p = p.replace(/\/+$/, '');
      if (p.startsWith('bgm/cinema_') || p.endsWith('_preview')) return;
      if (p.startsWith('bgm/rhythm/')) g = 'rhythm';
      else if (p.startsWith('bgm/story_') || p.includes('/story_')) g = 'story';
      const prev = uses.get(p);
      if (!prev || GROUP_RANK[g] < GROUP_RANK[prev]) uses.set(p, g);
    };

    if (typeof cat.scanTablesForColumns === 'function') {
      cat.scanTablesForColumns(/bgm|sound|fmod/i, (tn, colsOrIdx, rows, isObjRows) => {
        if (!rows || !rows.length) return;
        const grp = stageRe.test(tn.split('@').pop() || '') ? 'stage' : 'event';
        for (const r of rows) {
          for (const c of colsOrIdx) {
            const v = r[c];
            if (typeof v === 'string' && v.includes('bgm/')) {
              bgmRe.lastIndex = 0;
              let m;
              while ((m = bgmRe.exec(v)) !== null) addUse(m[0], grp);
            }
          }
        }
      });
    } else if (typeof cat.tableNames === 'function') {
      for (const tn of cat.tableNames()) {
        let rows;
        try { rows = cat.rows(tn); } catch (_) { continue; }
        if (!rows || !rows.length) continue;
        const cols = Object.keys(rows[0]).filter(c => /bgm|sound|fmod/i.test(c));
        if (!cols.length) continue;
        const grp = stageRe.test(tn.split('@').pop() || '') ? 'stage' : 'event';
        for (const r of rows) {
          for (const c of cols) {
            const v = r[c];
            if (typeof v === 'string' && v.includes('bgm/')) {
              bgmRe.lastIndex = 0;
              let m;
              while ((m = bgmRe.exec(v)) !== null) addUse(m[0], grp);
            }
          }
        }
      }
    }
    // Also surface installed story / boss / battle / explore bgm banks named in GUIDs.txt
    for (const k of this.pathGuid.keys()) {
      if (!k.startsWith('event:/bgm/')) continue;
      const p = k.slice(7);
      if (seen.has(p) || p.startsWith('bgm/jukebox/') || p.startsWith('bgm/cinema_') || p.endsWith('_preview')) continue;
      if (/test|dummy|temp|sfx|jingle|stinger|amb_/i.test(p)) continue;
      const tail = p.split('/').pop();
      if (this.installed(`sound/bgm_${tail}.bank`) || this.installed(`sound/${tail}.bank`)) {
        const g = /story/i.test(p) ? 'story'
          : /boss|battle|explore|stage|chaos|disaster|arena|rift|tower/i.test(p) ? 'stage'
          : 'event';
        addUse(p, g);
      }
    }

    const other = [];
    for (const [p, g] of uses.entries()) {
      if (seen.has(p) || p.startsWith('bgm/jukebox/') || !this.pathGuid.has('event:/' + p)) continue;
      other.push({ path: p, name: prettyBgm(p), group: MUSIC_GROUPS[g] });
    }
    const order = Object.values(MUSIC_GROUPS);
    other.sort((a, b) => (order.indexOf(a.group) - order.indexOf(b.group)) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

    this._jukeboxCache = {
      albums: [...albums.values()].filter(a => a.tracks.length),
      other,
    };
    return this._jukeboxCache;
  }
}
