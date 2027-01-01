'use strict';
// Lightweight parallel asset worker: reads directly from local File blobs via SSRAArchive
// and decompresses Zstd chunks + SCT/SCT2 raw LZ4 blocks via Rust/WASM (czn_decoder.wasm),
// serving binary/art endpoints off the main battle worker thread:
//   - /api/art/img?f=gpu&ext=...  (ASTC 4x4/6x6/8x8 & ETC2 RGBA8 -> 24-byte CTEX; inline WASM RGBA fallback)
//   - /api/art/img?f=rgba         (WASM texture2ddecoder ASTC/ETC2/RGB565/RGB888/L8/RGBA -> 12-byte RGBA)
//   - /api/art/img                (native image passthrough, or .sct -> WASM stored-block PNG)
//   - /api/art/data & data-batch  (JSON directing, XML plist .cfx/.particle, FlatBuffers .csb)
//   - /api/art/shader             (GLSL .frag/.vert programs)
//   - /api/art/spine              (decompressed binary .scsp + .atlas in 8-byte CSCP envelope)
//   - /api/art/font               (.ttf/.otf/.fnt)
// Handles 100% of binary/asset endpoints in parallel across the worker pool.

import {SSRAArchive} from './vm/ssra.mjs?v=0.5.2';
import {parsePlist} from './vm/plist.mjs?v=0.5.2';
import {parseCsb} from './vm/csb.mjs?v=0.5.2';

const SCT2_SIG = 844383059; // "SCT2" LE
const CTEX_MAGIC = 0x58455443; // "CTEX" LE
const CSCP_MAGIC = 0x50435343; // "CSCP" LE
const GL_ASTC_4x4 = 0x93B0;
const GL_ASTC_6x6 = 0x93B4;
const GL_ASTC_8x8 = 0x93B7;
const GL_ETC2_RGBA8 = 0x9278;

const JSON_DATA_EXTS = new Set(['srmd', 'srcs', 'brmd', 'srue', 'setting']);
const ALL_DATA_EXTS = new Set(['srmd', 'srcs', 'brmd', 'srue', 'setting', 'cfx', 'particle', 'csb']);
const RAW_IMG_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};
const FONT_MIME = { ttf: 'font/ttf', otf: 'font/otf', fnt: 'text/plain; charset=utf-8' };

const td = new TextDecoder('utf-8');
const te = new TextEncoder();

let archive = null;
let wasmModRef = null;
let wasmEx = null;
let dataTag = '"ssra"';
const WASM_MAX_RETAINED_MEM = 32 * 1024 * 1024;

function resetWasmIfBloated() {
  if (wasmModRef && wasmEx && wasmEx.memory.buffer.byteLength > WASM_MAX_RETAINED_MEM) {
    wasmEx = new WebAssembly.Instance(wasmModRef, {}).exports;
  }
}

function wasmCall(fnName, u8) {
  const ptr = wasmEx.alloc(u8.byteLength) >>> 0;
  let rc;
  try {
    new Uint8Array(wasmEx.memory.buffer, ptr, u8.byteLength).set(u8);
    rc = wasmEx[fnName](ptr, u8.byteLength);
  } finally {
    wasmEx.dealloc(ptr, u8.byteLength);
  }
  const outPtr = wasmEx.out_ptr() >>> 0;
  const outLen = wasmEx.out_len() >>> 0;
  const out = new Uint8Array(wasmEx.memory.buffer, outPtr, outLen).slice();
  wasmEx.clear_out();
  resetWasmIfBloated();
  if (rc !== 0) throw new Error(td.decode(out) || `${fnName} failed (${rc})`);
  return out;
}

function zstdDecompress(u8) {
  return wasmCall('zstd_decompress', u8);
}

function lz4DecompressSct(u8) {
  return wasmCall('lz4_decompress_sct', u8);
}

function safePath(p) {
  if (!p || typeof p !== 'string') return '';
  let s = p.replace(/\\/g, '/').replace(/^\/+/, '');
  if (s.includes('..')) return '';
  return s;
}

function fileExt(p) {
  const dot = p.lastIndexOf('.');
  return dot >= 0 ? p.slice(dot + 1).toLowerCase() : '';
}

function stripBom(u8) {
  if (u8.byteLength >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
    return u8.subarray(3).slice();
  }
  return u8;
}

function hasEntry(path) {
  return Boolean(archive && archive.hasStream(path));
}

function okResp(bodyU8, contentType, cacheControl = 'public, max-age=31536000, immutable') {
  const buf = bodyU8.byteOffset === 0 && bodyU8.byteLength === bodyU8.buffer.byteLength
    ? bodyU8
    : bodyU8.slice();
  return {
    status: 200,
    headers: { 'content-type': contentType, 'cache-control': cacheControl, 'etag': dataTag },
    body: buf,
  };
}

function errResp(status, msg) {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: te.encode(JSON.stringify({ detail: msg })),
  };
}

function gpuFormatInfo(fmt, allowAstc, allowEtc) {
  if (allowAstc) {
    if (fmt === 40) return { glFmt: GL_ASTC_4x4, bw: 4, bh: 4 };
    if (fmt === 44) return { glFmt: GL_ASTC_6x6, bw: 6, bh: 6 };
    if (fmt === 47) return { glFmt: GL_ASTC_8x8, bw: 8, bh: 8 };
  }
  if (allowEtc && fmt === 19) {
    return { glFmt: GL_ETC2_RGBA8, bw: 4, bh: 4 };
  }
  return null;
}

async function handleImg(params) {
  const path = safePath(params.get('path') || '');
  if (!path) return errResp(400, 'missing image path');
  const ext = fileExt(path);

  if (ext !== 'sct') {
    const mime = RAW_IMG_MIME[ext];
    if (!mime) return errResp(400, `unsupported image format: ${ext || 'none'}`);
    if (!hasEntry(path)) return errResp(404, `not in game files: ${path}`);
    const raw = await archive.read(path);
    return okResp(raw, mime);
  }

  if (!hasEntry(path)) return errResp(404, `not in game files: ${path}`);
  const raw = await archive.read(path);
  const fmtReq = params.get('f') || '';

  if (fmtReq === 'gpu') {
    const exts = (params.get('ext') || '').split(',');
    const allowAstc = exts.includes('astc');
    const allowEtc = exts.includes('etc');
    const allowBptc = exts.includes('bptc');
    const allowS3tc = exts.includes('s3tc');
    // Only pass raw ETC2 straight through when native ASTC is also present (Apple Silicon / Intel / mobile);
    // desktop AMD/NVIDIA GPUs without ASTC prefer hardware-native BC7 (BPTC) or BC3 (S3TC) over emulated ETC2.
    const nativeEtc = allowEtc && (allowAstc || (!allowBptc && !allowS3tc));
    if ((allowAstc || nativeEtc) && raw.byteLength >= 34) {
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      if (dv.getInt32(0, true) === SCT2_SIG) {
        const dataOff = dv.getInt32(12, true);
        const fmt = dv.getInt32(20, true);
        const w = dv.getUint16(24, true);
        const h = dv.getUint16(26, true);
        const tw = dv.getUint16(28, true);
        const th = dv.getUint16(30, true);
        const flags = raw[32];
        const info = (w && h && dataOff >= 34 && dataOff < raw.byteLength)
          ? gpuFormatInfo(fmt, allowAstc, nativeEtc)
          : null;
        if (info) {
          const expected = Math.ceil(w / info.bw) * Math.ceil(h / info.bh) * 16;
          let body = raw.subarray(dataOff);
          let ok = true;
          if ((flags & 0x80) !== 0) {
            try { body = lz4DecompressSct(body); } catch (_) { ok = false; }
          } else if (body.byteLength < expected) {
            try {
              const dec = lz4DecompressSct(body);
              if (dec.byteLength >= expected) body = dec;
            } catch (_) { ok = false; }
          }
          if (ok && body.byteLength >= expected) {
            const realW = (tw > 0 && tw <= w) ? tw : w;
            const realH = (th > 0 && th <= h) ? th : h;
            const out = new Uint8Array(24 + expected);
            const odv = new DataView(out.buffer);
            odv.setUint32(0, CTEX_MAGIC, true);
            odv.setUint32(4, info.glFmt, true);
            odv.setUint32(8, w, true);
            odv.setUint32(12, h, true);
            odv.setUint32(16, realW, true);
            odv.setUint32(20, realH, true);
            out.set(body.subarray(0, expected), 24);
            return okResp(out, 'application/x-czn-tex');
          }
        }
      }
    }
    // Desktop hardware-compressed GPU transcode: prefer BC7 Mode 6 (8-bit RGBA precision, no 5:6:5 banding),
    // falling back to BC3/DXT5 when only S3TC is available (4x VRAM reduction vs uncompressed RGBA8888).
    if (allowBptc && typeof wasmEx.decode_sct_bc7 === 'function') {
      try {
        return okResp(wasmCall('decode_sct_bc7', raw), 'application/x-czn-tex');
      } catch (_) {}
    }
    if (allowS3tc && typeof wasmEx.decode_sct_bc3 === 'function') {
      try {
        return okResp(wasmCall('decode_sct_bc3', raw), 'application/x-czn-tex');
      } catch (_) {}
    }
  }

  if (fmtReq === 'gpu' || fmtReq === 'rgba') {
    // Inline CPU RGBA path (and GPU fallback) inside the parallel worker (no main-worker bounce)
    try {
      return okResp(wasmCall('decode_sct_rgba', raw), 'application/x-czn-rgba');
    } catch (e) {
      return errResp(404, String(e?.message || e));
    }
  }

  // UI <img> thumbnails / portraits / card art: decode SCT -> lossless stored-block PNG in parallel
  try {
    return okResp(wasmCall('decode_sct_png', raw), 'image/png');
  } catch (e) {
    return errResp(404, String(e?.message || e));
  }
}

function decodeDataJsonString(ext, raw) {
  if (ext === 'cfx' || ext === 'particle') return JSON.stringify(parsePlist(raw));
  if (ext === 'csb') return JSON.stringify(parseCsb(raw));
  return td.decode(stripBom(raw)).trim() || 'null';
}

async function handleData(params) {
  const path = safePath(params.get('path') || '');
  const ext = fileExt(path);
  if (!path || !ALL_DATA_EXTS.has(ext)) return errResp(400, 'unsupported data path');
  if (!hasEntry(path)) return errResp(404, `not in game files: ${path}`);
  const raw = await archive.read(path);
  if (JSON_DATA_EXTS.has(ext)) return okResp(stripBom(raw), 'application/json; charset=utf-8');
  try {
    return okResp(te.encode(decodeDataJsonString(ext, raw)), 'application/json; charset=utf-8');
  } catch (e) {
    return errResp(500, String(e?.message || e));
  }
}

async function handleDataBatch(bodyStr) {
  let payload;
  try { payload = bodyStr ? JSON.parse(bodyStr) : null; } catch (_) { return errResp(400, 'invalid data-batch JSON'); }
  const paths = (payload && Array.isArray(payload.paths)) ? payload.paths.slice(0, 256) : [];
  const parts = await Promise.all(paths.map(async (p) => {
    if (typeof p !== 'string') return null;
    const sp = safePath(p);
    const ext = fileExt(sp);
    if (!sp || !ALL_DATA_EXTS.has(ext) || !hasEntry(sp)) return `${JSON.stringify(p)}:null`;
    try {
      const raw = await archive.read(sp);
      return `${JSON.stringify(p)}:${decodeDataJsonString(ext, raw)}`;
    } catch (_) {
      return `${JSON.stringify(p)}:null`;
    }
  }));
  const json = '{"items":{' + parts.filter(Boolean).join(',') + '}}';
  return okResp(te.encode(json), 'application/json; charset=utf-8');
}

async function handleShader(params) {
  const name = params.get('name') || '';
  const kind = params.get('kind') || 'frag';
  if (!/^[a-z0-9_]{1,64}$/.test(name) || (kind !== 'frag' && kind !== 'vert')) {
    return errResp(400, 'invalid shader request');
  }
  const path = `system/program/${name}.${kind}`;
  if (!hasEntry(path)) return errResp(404, `not in game files: ${path}`);
  const raw = stripBom(await archive.read(path));
  return okResp(raw, 'text/plain; charset=utf-8');
}

async function handleFont(params) {
  const path = safePath(params.get('path') || '');
  const ext = fileExt(path);
  if (!path.startsWith('font/') || !FONT_MIME[ext]) return errResp(400, 'invalid font request');
  if (!hasEntry(path)) return errResp(404, `not in game files: ${path}`);
  const raw = await archive.read(path);
  return okResp(raw, FONT_MIME[ext]);
}

async function handleSpine(params) {
  let path = safePath(params.get('path') || '');
  if (path.endsWith('.scsp')) path = path.slice(0, -5);
  const scspPath = path + '.scsp';
  if (!path || !hasEntry(scspPath)) return errResp(404, `not in game files: ${scspPath}`);
  const atlasPath = path + '.atlas';
  const [rawScsp, rawAtlas] = await Promise.all([
    archive.read(scspPath),
    hasEntry(atlasPath) ? archive.read(atlasPath) : Promise.resolve(null),
  ]);
  if (rawScsp.byteLength < 12) return errResp(500, `truncated scsp: ${scspPath}`);
  const dv = new DataView(rawScsp.buffer, rawScsp.byteOffset, rawScsp.byteLength);
  const decLen = dv.getInt32(0, true);
  const compLen = dv.getInt32(4, true);
  let dec;
  if (decLen > 0 && compLen > 0 && 8 + compLen <= rawScsp.byteLength) {
    dec = lz4DecompressSct(rawScsp.subarray(0, 8 + compLen));
  } else if (rawScsp[8] === 0x73 && rawScsp[9] === 0x63 && rawScsp[10] === 0x73 && rawScsp[11] === 0x70) {
    dec = rawScsp;
  } else {
    return errResp(500, `bad scsp header: ${scspPath}`);
  }
  const atlas = rawAtlas ? td.decode(stripBom(rawAtlas)).replace(/\r\n/g, '\n') : '';
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash + 1) : '';
  const pages = [];
  if (atlas) {
    for (const rawLine of atlas.split('\n')) {
      const ln = rawLine.trim();
      if ((ln.endsWith('.sct') || ln.endsWith('.png')) && !ln.includes(':')) {
        pages.push(folder + ln);
      }
    }
  }
  const meta = te.encode(JSON.stringify({ path, atlas, pages }));
  const out = new Uint8Array(8 + meta.byteLength + dec.byteLength);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, CSCP_MAGIC, true);
  odv.setUint32(4, meta.byteLength, true);
  out.set(meta, 8);
  out.set(dec, 8 + meta.byteLength);
  return okResp(out, 'application/x-czn-scsp');
}

async function handleRequest(method, url, body) {
  if (!archive || !wasmEx) return { fallback: true };
  const u = new URL(url, 'http://local');
  const path = u.pathname;
  const upper = (method || 'GET').toUpperCase();
  if (upper === 'GET' && path === '/api/art/img') return handleImg(u.searchParams);
  if (upper === 'GET' && path === '/api/art/spine') return handleSpine(u.searchParams);
  if (upper === 'GET' && path === '/api/art/data') return handleData(u.searchParams);
  if (upper === 'POST' && path === '/api/art/data-batch') return handleDataBatch(body);
  if (upper === 'GET' && path === '/api/art/shader') return handleShader(u.searchParams);
  if (upper === 'GET' && path === '/api/art/font') return handleFont(u.searchParams);
  return { fallback: true };
}

self.onmessage = async ({ data }) => {
  const { id, type } = data || {};
  try {
    if (type === 'init') {
      const { manifestBytes, chunkFiles, wasmMod } = data;
      wasmModRef = wasmMod instanceof WebAssembly.Module ? wasmMod : null;
      const inst = await WebAssembly.instantiate(wasmMod, {});
      wasmEx = inst.exports;
      const cfList = chunkFiles.map(([name, blob]) => ({
        name,
        size: blob.size,
        slice: (a, b) => blob.slice(a, b),
        arrayBuffer: () => blob.arrayBuffer(),
      }));
      archive = new SSRAArchive({ manifestBytes, chunkFiles: cfList, zstdDecompress });
      dataTag = `"ssra-${archive.build || 0}"`;
      self.postMessage({ id, value: { ok: true, build: archive.build } });
      return;
    }
    if (type === 'warm_slow_io') {
      if (archive && typeof archive.warmSpans === 'function') {
        const specs = [
          ['wnd/', '.csb'],
          ['notice/', '.sct'],
          ['tp_skill/', '.sct'],
          ['rarity/', '.sct'],
        ];
        if (data.lite) specs.push(['img/', '.sct']);
        else specs.push(['model_data/', '.srmd'], ['model_data/', '.srcs']);
        await archive.warmSpans(specs, { concurrency: data.lite ? 12 : 6 });
      }
      if (id) self.postMessage({ id, value: { ok: true } });
      return;
    }
    if (type === 'request') {
      const res = await handleRequest(data.method, data.url, data.body);
      const b = res && res.body;
      const transfer = ArrayBuffer.isView(b) && b.byteOffset === 0 && b.byteLength === b.buffer.byteLength
        ? [b.buffer]
        : [];
      self.postMessage({ id, value: res }, transfer);
      return;
    }
    self.postMessage({ id, value: { fallback: true } });
  } catch (err) {
    self.postMessage({ id, value: { fallback: true, reason: String(err?.message || err) } });
  }
};
