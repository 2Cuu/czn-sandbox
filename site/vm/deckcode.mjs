// In-game `ssr.bp.codec.v2` deck code encoder and decoder.
// Uses exact fflate 0.8.2 DEFLATE encoder (so exported codes are byte-identical to the game client)
// plus a compact RFC 1951 raw INFLATE decoder with preset dictionary support.

import { lst } from './catalog.mjs?v=0.3.6';
import { DESIRE_TALENTS, desireCard, desireDefault } from './describe.mjs?v=0.3.6';
import { FAINT_CAP, ownCardBases } from './setup_spec.mjs?v=0.3.6';

const ENC = new TextEncoder();
const DEC_STRICT = new TextDecoder('utf-8', { fatal: true });
const KEY = 'ssr.bp.codec.v2';
const NONCE = 'clip.copy';
const MAGIC0 = 66, MAGIC1 = 80; // "BP"
const VERSION = 4;
const LEGACY_VERSION = 3;
const MAX_CARDS = 128, MAX_TALENTS = 16, MAX_STRING = 128, MAX_BODY = 65536, MAX_COMPRESSED = 65536;
const F_REMOVED = 1, F_R_SPARK = 2, F_ADD_TALENTS = 4, F_COST_CHANGED = 8, F_COST_SET = 16, F_COST_SUBTRACT = 32, F_GOD = 64;
const CAT_TO_CODE = { CATEGORY_UNIQUE: 1, CATEGORY_ENCOUNTER: 2, CATEGORY_PUBLIC: 3, CATEGORY_NONE: 4 };
const CODE_TO_CAT = { 1: 'CATEGORY_UNIQUE', 2: 'CATEGORY_ENCOUNTER', 3: 'CATEGORY_PUBLIC', 4: 'CATEGORY_NONE' };
const COMPRESS_DICT = ENC.encode(
  'TALENT_REPLICATIONTALENT_CATEGORY_UNIQUECATEGORY_ENCOUNTERCATEGORY_PUBLICCATEGORY_NONE' +
  'rsp1_c_rsp2_c_rsp3_c_rsp4_c_rsp5_c_add_r_sparklbk_c_pot_c_assault_' +
  'card_c__srt1_srt2_srt3_srt4_uni1_uni2_uni3_uni4_rsp1_rsp2_rsp3_rsp4_rsp5_lbk_pot_eps_col_col2'
);
const REPLICATION = 'TALENT_REPLICATION';

export class DeckCodeError extends Error {
  constructor(msg) { super(msg); this.name = 'DeckCodeError'; }
}

// ---- fflate 0.8.2 tables (shared by deflate + inflate, lazily built on first encode/decode) ----
const FLEB = new Uint8Array([0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0,0,0,0]);
const FDEB = new Uint8Array([0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13,0,0]);
const CLIM = new Uint8Array([16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]);

function freb(eb, start) {
  const b = new Uint16Array(31);
  for (let i = 0; i < 31; i++) {
    start += 1 << (i > 0 ? eb[i - 1] : 0);
    b[i] = start & 0xFFFF;
  }
  const r = new Int32Array(b[30]);
  for (let i = 1; i < 30; i++) {
    for (let j = b[i]; j < b[i + 1]; j++) r[j] = ((j - b[i]) << 5) | i;
  }
  return [b, r];
}

let FL, REVFL, FD, REVFD, REV, FLT, FDT, FLM, FLRM, FDM, FDRM;
let _tablesReady = false;

function hmap(cd, mb, rev) {
  const s = cd.length, l = new Uint16Array(mb);
  for (let i = 0; i < s; i++) if (cd[i]) l[cd[i] - 1]++;
  const le = new Uint16Array(mb);
  for (let i = 1; i < mb; i++) le[i] = (le[i - 1] + l[i - 1]) << 1;
  let co;
  if (rev) {
    co = new Uint16Array(1 << mb);
    const rvb = 15 - mb;
    for (let i = 0; i < s; i++) {
      if (cd[i]) {
        const sv = (i << 4) | cd[i], r = mb - cd[i];
        let v = le[cd[i] - 1]++ << r;
        for (const m = v | ((1 << r) - 1); v <= m; v++) co[REV[v] >> rvb] = sv;
      }
    }
  } else {
    co = new Uint16Array(s);
    for (let i = 0; i < s; i++) if (cd[i]) co[i] = REV[le[cd[i] - 1]++] >> (15 - cd[i]);
  }
  return co;
}

function ensureDeflateTables() {
  if (_tablesReady) return;
  [FL, REVFL] = freb(FLEB, 2);
  FL[28] = 258; REVFL[258] = 28;
  [FD, REVFD] = freb(FDEB, 0);
  REV = new Uint16Array(32768);
  for (let i = 0; i < 32768; i++) {
    let x = ((i & 0xAAAA) >> 1) | ((i & 0x5555) << 1);
    x = ((x & 0xCCCC) >> 2) | ((x & 0x3333) << 2);
    x = ((x & 0xF0F0) >> 4) | ((x & 0x0F0F) << 4);
    REV[i] = (((x & 0xFF00) >> 8) | ((x & 0x00FF) << 8)) >> 1;
  }
  FLT = new Uint8Array(288);
  for (let i = 0; i < 144; i++) FLT[i] = 8;
  for (let i = 144; i < 256; i++) FLT[i] = 9;
  for (let i = 256; i < 280; i++) FLT[i] = 7;
  for (let i = 280; i < 288; i++) FLT[i] = 8;
  FDT = new Uint8Array(32).fill(5);
  FLM = hmap(FLT, 9, 0); FLRM = hmap(FLT, 9, 1);
  FDM = hmap(FDT, 5, 0); FDRM = hmap(FDT, 5, 1);
  _tablesReady = true;
}

// ---- Byte-exact fflate 0.8.2 deflateSync ----
const shft = p => (p + 7) >> 3;
const wbits = (d, p, v) => { v <<= p & 7; const o = p >> 3; d[o] |= v; d[o + 1] |= v >> 8; };
const wbits16 = (d, p, v) => { v <<= p & 7; const o = p >> 3; d[o] |= v; d[o + 1] |= v >> 8; d[o + 2] |= v >> 16; };

function ln(n, l, d) {
  return n.s === -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : (l[n.s] = d);
}

function htree(d, mb) {
  const t = [];
  for (let i = 0; i < d.length; i++) if (d[i]) t.push({ s: i, f: d[i] });
  const s = t.length, t2 = t.slice();
  if (!s) return [new Uint8Array(0), 0];
  if (s === 1) { const v = new Uint8Array(t[0].s + 1); v[t[0].s] = 1; return [v, 1]; }
  t.sort((a, b) => a.f - b.f);
  t.push({ s: -1, f: 25001 });
  let l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;
  t[0] = { s: -1, f: l.f + r.f, l, r };
  while (i1 !== s - 1) {
    l = t[t[i0].f < t[i2].f ? i0++ : i2++];
    r = t[i0 !== i1 && t[i0].f < t[i2].f ? i0++ : i2++];
    t[i1++] = { s: -1, f: l.f + r.f, l, r };
  }
  let maxSym = t2[0].s;
  for (let i = 1; i < s; i++) if (t2[i].s > maxSym) maxSym = t2[i].s;
  const tr = new Uint16Array(maxSym + 1);
  let mbt = ln(t[i1 - 1], tr, 0);
  if (mbt > mb) {
    let i = 0, dt = 0;
    const lft = mbt - mb, cst = 1 << lft;
    t2.sort((a, b) => tr[b.s] - tr[a.s] || a.f - b.f);
    for (; i < s; i++) {
      const k = t2[i].s;
      if (tr[k] > mb) { dt += cst - (1 << (mbt - tr[k])); tr[k] = mb; } else break;
    }
    dt >>= lft;
    while (dt > 0) {
      const k = t2[i].s;
      if (tr[k] < mb) dt -= 1 << (mb - tr[k]++ - 1); else i++;
    }
    for (; i >= 0 && dt; i--) {
      const k = t2[i].s;
      if (tr[k] === mb) { tr[k]--; dt++; }
    }
    mbt = mb;
  }
  return [new Uint8Array(tr), mbt];
}

function lc(c) {
  let s = c.length;
  while (s && !c[--s]);
  const cl = new Uint16Array(++s);
  let cln = c[0], cls = 1, cli = 0;
  for (let i = 1; i <= s; i++) {
    if (c[i] === cln && i !== s) cls++;
    else {
      if (!cln && cls > 2) {
        for (; cls > 138; cls -= 138) cl[cli++] = 32754;
        if (cls > 2) { cl[cli++] = cls > 10 ? ((cls - 11) << 5) | 28690 : ((cls - 3) << 5) | 12305; cls = 0; }
      } else if (cls > 3) {
        cl[cli++] = cln; cls--;
        for (; cls > 6; cls -= 6) cl[cli++] = 8304;
        if (cls > 2) { cl[cli++] = ((cls - 3) << 5) | 8208; cls = 0; }
      }
      while (cls--) cl[cli++] = cln;
      cls = 1; cln = c[i];
    }
  }
  return [cl.subarray(0, cli), s];
}

function clen(cf, cl) { let l = 0; for (let i = 0; i < cl.length; i++) l += cf[i] * cl[i]; return l; }
function wfblk(out, pos, dat) {
  const s = dat.length, o = shft(pos + 2);
  out[o] = s & 255; out[o + 1] = s >> 8;
  out[o + 2] = out[o] ^ 255; out[o + 3] = out[o + 1] ^ 255;
  out.set(dat, o + 4);
  return (o + 4 + s) * 8;
}

function wblk(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
  wbits(out, p++, final);
  lf[256]++;
  const [dlt, mlb] = htree(lf, 15), [ddt, mdb] = htree(df, 15);
  const [lclt, nlc] = lc(dlt), [lcdt, ndc] = lc(ddt);
  const lcfreq = new Uint16Array(19);
  for (let i = 0; i < lclt.length; i++) lcfreq[lclt[i] & 31]++;
  for (let i = 0; i < lcdt.length; i++) lcfreq[lcdt[i] & 31]++;
  const [lct, mlcb] = htree(lcfreq, 7);
  let nlcc = 19;
  for (; nlcc > 4 && !lct[CLIM[nlcc - 1]]; nlcc--);
  const flen = (bl + 5) << 3;
  const ftlen = clen(lf, FLT) + clen(df, FDT) + eb;
  const dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
  if (bs >= 0 && flen <= ftlen && flen <= dtlen) return wfblk(out, p, dat.subarray(bs, bs + bl));
  let lm, ll, dm, dl;
  wbits(out, p, 1 + (dtlen < ftlen ? 1 : 0)); p += 2;
  if (dtlen < ftlen) {
    lm = hmap(dlt, mlb, 0); ll = dlt; dm = hmap(ddt, mdb, 0); dl = ddt;
    const llm = hmap(lct, mlcb, 0);
    wbits(out, p, nlc - 257); wbits(out, p + 5, ndc - 1); wbits(out, p + 10, nlcc - 4); p += 14;
    for (let i = 0; i < nlcc; i++) wbits(out, p + 3 * i, lct[CLIM[i]] || 0);
    p += 3 * nlcc;
    for (const clct of [lclt, lcdt]) {
      for (let i = 0; i < clct.length; i++) {
        const v = clct[i], ln_ = v & 31;
        wbits(out, p, llm[ln_]); p += lct[ln_];
        if (ln_ > 15) { wbits(out, p, (v >> 5) & 127); p += v >> 12; }
      }
    }
  } else { lm = FLM; ll = FLT; dm = FDM; dl = FDT; }
  for (let i = 0; i < li; i++) {
    const sym = syms[i];
    if (sym > 255) {
      const ln_ = (sym >> 18) & 31;
      wbits16(out, p, lm[ln_ + 257]); p += ll[ln_ + 257];
      if (ln_ > 7) { wbits(out, p, (sym >> 23) & 31); p += FLEB[ln_]; }
      const dst = sym & 31;
      wbits16(out, p, dm[dst]); p += dl[dst];
      if (dst > 3) { wbits16(out, p, (sym >> 5) & 8191); p += FDEB[dst]; }
    } else { wbits16(out, p, lm[sym]); p += ll[sym]; }
  }
  wbits16(out, p, lm[256]);
  return p + ll[256];
}

const DEO = [65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632];

function deflateSync(input, dict = null, level = 6) {
  ensureDeflateTables();
  let dat = input instanceof Uint8Array ? input : new Uint8Array(input);
  let wi = 0;
  if (dict && dict.length) {
    const dic = dict.length > 32768 ? dict.subarray(dict.length - 32768) : dict;
    const cat = new Uint8Array(dic.length + dat.length);
    cat.set(dic, 0); cat.set(dat, dic.length);
    dat = cat; wi = dic.length;
  }
  const s = dat.length;
  const plvl = Math.ceil(Math.max(8, Math.min(13, s ? Math.log(s) : -Infinity)) * 1.5);
  const w = new Uint8Array(s + 5 * (1 + Math.ceil(s / 7000)) + 8);
  const opt = DEO[level - 1], n = opt >> 13, c = opt & 8191, msk = (1 << plvl) - 1;
  const prev = new Uint16Array(32768), head = new Uint16Array(msk + 1);
  const bs1 = Math.ceil(plvl / 3), bs2 = 2 * bs1;
  const hsh = i => (dat[i] ^ (dat[i + 1] << bs1) ^ (dat[i + 2] << bs2)) & msk;
  const syms = new Int32Array(25000), lf = new Uint16Array(288), df = new Uint16Array(32);
  let lc1 = 0, eb = 0, i = 0, li = 0, bs = 0, pos = 0;
  for (; i + 2 < s; i++) {
    const hv = hsh(i);
    let imod = i & 32767, pimod = head[hv];
    prev[imod] = pimod; head[hv] = imod;
    if (wi <= i) {
      const rem = s - i;
      if ((lc1 > 7000 || li > 24576) && rem > 423) {
        pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i - bs, pos);
        li = lc1 = eb = 0; bs = i;
        lf.fill(0, 0, 286); df.fill(0, 0, 30);
      }
      let l = 2, d = 0, ch1 = c, dif = (imod - pimod) & 32767;
      if (rem > 2 && hv === hsh(i - dif)) {
        const maxn = Math.min(n, rem) - 1, maxd = Math.min(32767, i), ml = Math.min(258, rem);
        while (dif <= maxd && --ch1 && imod !== pimod) {
          if (dat[i + l] === dat[i + l - dif]) {
            let nl = 0;
            for (; nl < ml && dat[i + nl] === dat[i + nl - dif]; nl++);
            if (nl > l) {
              l = nl; d = dif;
              if (nl > maxn) break;
              const mmd = Math.min(dif, nl - 2);
              let md = 0;
              for (let j = 0; j < mmd; j++) {
                const ti = (i - dif + j) & 32767, pti = prev[ti], cd = (ti - pti) & 32767;
                if (cd > md) { md = cd; pimod = ti; }
              }
            }
          }
          imod = pimod; pimod = prev[imod]; dif += (imod - pimod) & 32767;
        }
      }
      if (d) {
        syms[li++] = 268435456 | (REVFL[l] << 18) | REVFD[d];
        const lin = REVFL[l] & 31, din = REVFD[d] & 31;
        eb += FLEB[lin] + FDEB[din];
        lf[257 + lin]++; df[din]++; wi = i + l; lc1++;
      } else { syms[li++] = dat[i]; lf[dat[i]]++; }
    }
  }
  for (i = Math.max(i, wi); i < s; i++) { syms[li++] = dat[i]; lf[dat[i]]++; }
  pos = wblk(dat, w, 1, syms, lf, df, eb, li, bs, i - bs, pos);
  return w.slice(0, shft(pos));
}

// ---- RFC 1951 raw INFLATE with preset dictionary ----
function inflateSync(dat, dict = null, maxOut = MAX_BODY) {
  ensureDeflateTables();
  const sl = dat.length, dl = dict ? dict.length : 0;
  const buf = new Uint8Array(dl + maxOut + 1);
  if (dl) buf.set(dict, 0);
  let pos = 0, bt = dl, final = 0;
  const tbts = sl * 8;
  const bits = m => { const o = pos >> 3; return ((dat[o] | ((dat[o + 1] || 0) << 8)) >> (pos & 7)) & m; };
  const bits16 = m => { const o = pos >> 3; return ((dat[o] | ((dat[o + 1] || 0) << 8) | ((dat[o + 2] || 0) << 16)) >> (pos & 7)) & m; };
  const maxOf = a => { let m = 0; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; };

  while (!final) {
    if (pos + 3 > tbts) throw new DeckCodeError('damaged Deck Code (inflate: cut short -- was all of it copied?)');
    final = bits(1); pos++;
    const type = bits(3); pos += 2;
    if (type === 0) {
      const s = shft(pos) + 4;
      if (s > sl) throw new DeckCodeError('damaged Deck Code (inflate)');
      const len = dat[s - 4] | (dat[s - 3] << 8), nlen = dat[s - 2] | (dat[s - 1] << 8);
      if ((len ^ nlen) !== 0xFFFF || s + len > sl) throw new DeckCodeError('damaged Deck Code (inflate)');
      if (bt - dl + len > maxOut) throw new DeckCodeError('damaged Deck Code (too large)');
      buf.set(dat.subarray(s, s + len), bt); bt += len; pos = (s + len) * 8;
      continue;
    }
    let lm, dm, lbt, dbt;
    if (type === 1) { lm = FLRM; dm = FDRM; lbt = 9; dbt = 5; }
    else if (type === 2) {
      if (pos + 14 > tbts) throw new DeckCodeError('damaged Deck Code (inflate)');
      const hlit = bits(31) + 257, hdist = bits16(0x3E0) ? (((bits16(0x3FF) >> 5) & 31) + 1) : 1;
      const hclen = ((bits16(0x3FFF) >> 10) & 15) + 4;
      const tl = hlit + hdist;
      pos += 14;
      const clt = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) { clt[CLIM[i]] = bits(7); pos += 3; }
      const clb = maxOf(clt) || 1, clbm = (1 << clb) - 1, clm = hmap(clt, clb, 1);
      const ldt = new Uint8Array(tl);
      for (let i = 0; i < tl; ) {
        if (pos > tbts) throw new DeckCodeError('damaged Deck Code (inflate)');
        const r = clm[bits(clbm)], sym = r >> 4, bl = r & 15;
        if (!bl) throw new DeckCodeError('damaged Deck Code (inflate)');
        pos += bl;
        if (sym < 16) ldt[i++] = sym;
        else {
          let rep = 0, val = 0;
          if (sym === 16) { if (i === 0) throw new DeckCodeError('damaged Deck Code (inflate)'); rep = 3 + bits(3); pos += 2; val = ldt[i - 1]; }
          else if (sym === 17) { rep = 3 + bits(7); pos += 3; }
          else { rep = 11 + bits(127); pos += 7; }
          if (i + rep > tl) throw new DeckCodeError('damaged Deck Code (inflate)');
          while (rep--) ldt[i++] = val;
        }
      }
      const lt = ldt.subarray(0, hlit), dt = ldt.subarray(hlit);
      lbt = maxOf(lt); dbt = maxOf(dt);
      if (!lbt) throw new DeckCodeError('damaged Deck Code (inflate)');
      lm = hmap(lt, lbt, 1);
      dm = dbt ? hmap(dt, dbt, 1) : new Uint16Array(1);
    } else throw new DeckCodeError('damaged Deck Code (inflate)');

    const lms = (1 << lbt) - 1, dms = dbt ? ((1 << dbt) - 1) : 0;
    for (;;) {
      if (pos > tbts) throw new DeckCodeError('damaged Deck Code (inflate: cut short -- was all of it copied?)');
      const c = lm[bits16(lms)], sym = c >> 4, bl = c & 15;
      if (!bl) throw new DeckCodeError('damaged Deck Code (inflate)');
      pos += bl;
      if (pos > tbts) throw new DeckCodeError('damaged Deck Code (inflate: cut short -- was all of it copied?)');
      if (sym < 256) {
        if (bt - dl >= maxOut) throw new DeckCodeError('damaged Deck Code (too large)');
        buf[bt++] = sym;
      } else if (sym === 256) break;
      else {
        const li = sym - 257;
        if (li > 28) throw new DeckCodeError('damaged Deck Code (inflate)');
        const leb = FLEB[li], add = FL[li] + (leb ? bits(0xFF >> (8 - leb)) : 0);
        pos += leb;
        if (!dbt) throw new DeckCodeError('damaged Deck Code (inflate)');
        const dc = dm[bits16(dms)], ds = dc >> 4, dbl = dc & 15;
        if (!dbl || ds > 29) throw new DeckCodeError('damaged Deck Code (inflate)');
        pos += dbl;
        const deb = FDEB[ds], dist = FD[ds] + (deb ? bits16((1 << deb) - 1) : 0);
        pos += deb;
        if (pos > tbts || dist <= 0 || dist > bt) throw new DeckCodeError('damaged Deck Code (inflate)');
        if (bt - dl + add > maxOut) throw new DeckCodeError('damaged Deck Code (too large)');
        for (let k = 0; k < add; k++) buf[bt + k] = buf[bt + k - dist];
        bt += add;
      }
    }
  }
  return buf.slice(dl, bt);
}

// ---- ssr.bp.codec.v2 framing + XOR stream + base64url ----
function fnv1a32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i) & 255; h = Math.imul(h, 16777619) >>> 0; }
  return h;
}
function xorStream(data) {
  let s = fnv1a32(KEY + NONCE);
  const out = new Uint8Array(data.length);
  let k = 4, w = 0;
  for (let i = 0; i < data.length; i++) {
    if (k >= 4) {
      s = (s ^ ((s << 13) >>> 0)) >>> 0;
      s = (s ^ (s >>> 17)) >>> 0;
      s = (s ^ ((s << 5) >>> 0)) >>> 0;
      w = s; k = 0;
    }
    out[i] = data[i] ^ ((w >>> (k * 8)) & 255);
    k++;
  }
  return out;
}
function b64urlEncode(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 8192, bytes.length))));
  }
  return btoa(parts.join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const s = str.replaceAll('-', '+').replaceAll('_', '/');
  const pad = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

class Writer {
  constructor() { this.b = []; }
  byte(v) { this.b.push(v & 255); }
  uint(v) {
    v = Math.trunc(v);
    if (!Number.isFinite(v) || v < 0) throw new DeckCodeError(`invalid_uint:${v}`);
    while (v >= 128) { this.byte((v % 128) | 128); v = Math.floor(v / 128); }
    this.byte(v);
  }
  sint(v) { v = Math.trunc(v); this.uint(v < 0 ? (-v * 2 - 1) : (v * 2)); }
  string(s) {
    const bytes = ENC.encode(String(s));
    if (bytes.length > MAX_STRING) throw new DeckCodeError(`too_long_build_preset_string:${bytes.length}`);
    this.uint(bytes.length);
    for (let i = 0; i < bytes.length; i++) this.byte(bytes[i]);
  }
}
class Reader {
  constructor(b) { this.b = b; this.i = 0; }
  byte() { if (this.i >= this.b.length) throw new DeckCodeError('truncated'); return this.b[this.i++]; }
  uint() {
    let v = 0, mul = 1;
    for (let k = 0; k < 8; k++) { const x = this.byte(); v += (x & 127) * mul; if (x < 128) return v; mul *= 128; }
    throw new DeckCodeError('bad varint');
  }
  sint() { const v = this.uint(); return (v & 1) ? -Math.floor((v + 1) / 2) : Math.floor(v / 2); }
  string() {
    const n = this.uint();
    if (n > MAX_STRING || this.i + n > this.b.length) throw new DeckCodeError('bad string');
    const slice = this.b.subarray(this.i, this.i + n);
    this.i += n;
    try { return DEC_STRICT.decode(slice); }
    catch (_) { throw new DeckCodeError('bad string'); }
  }
}

function encodeRaw(charId, cards) {
  if (cards.length > MAX_CARDS) throw new DeckCodeError(`too_many_build_preset_cards:${cards.length}`);
  const w = new Writer();
  w.uint(Number(charId)); w.uint(cards.length);
  for (const c of cards) {
    const rs = c.rs, t = c.t || [];
    const flags = (c.rm ? F_REMOVED : 0) | (rs ? F_R_SPARK : 0) | (t.length ? F_ADD_TALENTS : 0) |
      (c.cc ? F_COST_CHANGED : 0) | (c.cs != null ? F_COST_SET : 0) |
      (c.csub != null ? F_COST_SUBTRACT : 0) | (rs?.g ? F_GOD : 0);
    w.byte(flags); w.string(c.r);
    if (rs) {
      const code = CAT_TO_CODE[rs.c] || 0;
      w.byte(code); if (code === 0) w.string(rs.c);
      w.string(rs.r || ''); if (rs.g) w.string(rs.g);
    }
    if (t.length) {
      if (t.length > MAX_TALENTS) throw new DeckCodeError(`too_many_build_preset_talents:${t.length}`);
      w.uint(t.length); for (const x of t) w.string(x);
    }
    if (c.cs != null) w.sint(Number(c.cs));
    if (c.csub != null) w.sint(Number(c.csub));
  }
  const body = new Uint8Array(w.b);
  if (body.length > MAX_BODY) throw new DeckCodeError(`too_large_build_preset_body:${body.length}`);
  const comp = deflateSync(body, COMPRESS_DICT, 6);
  const packed = new Uint8Array(3 + comp.length);
  packed[0] = MAGIC0; packed[1] = MAGIC1; packed[2] = VERSION; packed.set(comp, 3);
  return b64urlEncode(xorStream(packed));
}

const MAX_B64_LEN = Math.ceil((MAX_COMPRESSED + 3) * 4 / 3) + 4;

export function decodeRaw(code) {
  const s = String(code || '').replace(/\s+/g, '');
  if (!s) throw new DeckCodeError('empty code');
  if (s.length > MAX_B64_LEN) throw new DeckCodeError('Deck Code is too large');
  let raw;
  try { raw = b64urlDecode(s); } catch (_) { throw new DeckCodeError('not a Deck Code (base64url)'); }
  if (raw.length > MAX_COMPRESSED + 3) throw new DeckCodeError('Deck Code is too large');
  const data = xorStream(raw);
  if (data.length < 2 || data[0] !== MAGIC0 || data[1] !== MAGIC1) throw new DeckCodeError('not a Deck Code (magic)');
  if (data[2] === LEGACY_VERSION) throw new DeckCodeError('old (version 3) Deck Code -- not supported yet (UNK-074)');
  if (data[2] !== VERSION) throw new DeckCodeError(`unknown Deck Code version ${data.length > 2 ? data[2] : '?'}`);
  const body = inflateSync(data.subarray(3), COMPRESS_DICT, MAX_BODY);
  const r = new Reader(body), charId = r.uint(), n = r.uint();
  if (n > MAX_CARDS) throw new DeckCodeError('damaged Deck Code (card count)');
  const cards = [];
  for (let i = 0; i < n; i++) {
    const flags = r.byte(), c = { r: r.string() };
    if (flags & F_REMOVED) c.rm = 1;
    if (flags & F_R_SPARK) {
      const code_ = r.byte(), cat = code_ === 0 ? r.string() : CODE_TO_CAT[code_];
      if (!cat) throw new DeckCodeError('damaged Deck Code (category)');
      c.rs = { c: cat, r: r.string() };
      if (flags & F_GOD) c.rs.g = r.string();
    }
    if (flags & F_ADD_TALENTS) {
      const k = r.uint(); if (k > MAX_TALENTS) throw new DeckCodeError('damaged Deck Code (talents)');
      c.t = []; for (let j = 0; j < k; j++) c.t.push(r.string());
    }
    if (flags & F_COST_CHANGED) c.cc = 1;
    if (flags & F_COST_SET) c.cs = r.sint();
    if (flags & F_COST_SUBTRACT) c.csub = r.sint();
    cards.push(c);
  }
  if (r.i !== body.length) throw new DeckCodeError('damaged Deck Code (trailing bytes)');
  return { c: charId, cards };
}

function versions(cat, base) {
  const m = Object.create(null);
  for (const r of cat.rows('card_r_spark', { link_card_id: base })) {
    if (String(r.id || '').startsWith('rsp') && r.change_link_card_id) m[r.change_link_card_id] = r.id;
  }
  return m;
}
function desireTalents(cat, cid, desire) {
  let counts = desire;
  if (!counts || !Object.keys(counts).length) {
    const di = desireCard(cat, cid);
    if (di) counts = desireDefault(di);
  }
  if (!counts) return [];
  const out = [], ownT = lst((cat.row('card', cid) || {}).talent);
  for (const t of DESIRE_TALENTS) {
    if (!(t in counts)) continue;
    const have = ownT.filter(x => x === t).length;
    const add = Math.max(0, Math.trunc(Number(counts[t])) - have);
    for (let k = 0; k < add; k++) out.push(t);
  }
  return out;
}

export function toCode(cat, charId, cards) {
  const own = ownCardBases(cat, charId).filter(Boolean);
  const baseOf = Object.create(null), rspOf = Object.create(null);
  for (const b of own) {
    baseOf[b] = b;
    for (const [ver, rid] of Object.entries(versions(cat, b))) { baseOf[ver] = b; rspOf[ver] = rid; }
    baseOf[b + '_pot'] = b; baseOf[b + '_lbk'] = b;
  }
  const entries = (cards || []).map(e0 => {
    const e = typeof e0 === 'string' ? { id: e0 } : { ...e0 };
    let cid = String(e.id || ''), base = baseOf[cid];
    if (base === undefined && cid.endsWith('_lbk') && (cid.slice(0, -4) in baseOf)) { cid = cid.slice(0, -4); base = baseOf[cid]; }
    base = base || cid;
    let rs = null;
    if (cid in rspOf) rs = { c: 'CATEGORY_UNIQUE', r: rspOf[cid] };
    else if (e.neutral) rs = { c: 'CATEGORY_PUBLIC', r: String(e.neutral) };
    if (e.divine) { rs ||= { c: 'CATEGORY_NONE', r: '' }; rs.g = String(e.divine); }
    return { base, rs, removed: Boolean(e.removed), dup: Boolean(e.dup), own: own.includes(base), t: desireTalents(cat, cid, e.desire), _done: false };
  });
  const out = [];
  const emit = (x, replica) => {
    x._done = true;
    const t = (replica ? [REPLICATION] : []).concat(x.t);
    const obj = { r: x.base };
    if (x.rs) obj.rs = x.rs;
    if (t.length) obj.t = t;
    out.push(obj);
  };
  const withCopies = x => {
    emit(x, Boolean(x.dup));
    for (const y of entries) if (!y.removed && !y._done && y.base === x.base && (y.dup || y.own)) emit(y, true);
  };
  for (const x of entries) if (x.removed) x._done = true;
  const live = entries.filter(x => !x.removed);
  for (const b of own) {
    const orig = live.find(x => x.base === b && !x.dup);
    if (!orig) {
      const gone = entries.find(x => x.removed && x.base === b);
      const obj = { r: b, rm: 1 }; if (gone?.rs) obj.rs = gone.rs; out.push(obj);
      for (const y of live) if (!y._done && y.base === b) emit(y, true);
    } else withCopies(orig);
  }
  for (const x of live) if (!x._done && !x.dup) withCopies(x);
  for (const x of live) if (!x._done) emit(x, true);
  const rawId = typeof charId === 'string' ? charId.trim() : charId;
  const cid = (rawId === '' || rawId === null || rawId === undefined || typeof rawId === 'boolean') ? NaN : Number(rawId);
  if (!Number.isInteger(cid) || cid < 0) throw new DeckCodeError(`invalid_char_id:${charId}`);
  return encodeRaw(cid, out);
}

function _applyDesireTalents(cat, ent, rawT) {
  const des = {};
  for (const t of rawT) if (DESIRE_TALENTS.includes(t)) des[t] = (des[t] || 0) + 1;
  if (Object.keys(des).length) {
    const ownT = lst((cat.row('card', ent.id) || {}).talent);
    ent.desire = {};
    for (const [t, n] of Object.entries(des)) ent.desire[t] = ownT.filter(x => x === t).length + n;
  }
}

export function fromCode(cat, code) {
  const raw = decodeRaw(code), notes = [], cards = [];
  for (const c of raw.cards) {
    if (c.rm && !c.rs) continue;
    const ent = { id: c.r }, rs = c.rs || {};
    if (rs.c === 'CATEGORY_UNIQUE' && rs.r) {
      const row = cat.row('card_r_spark', rs.r) || {}, ver = row.change_link_card_id;
      const matchBase = String(c.r || '').endsWith('_pot') ? String(c.r).slice(0, -4) : c.r;
      if (ver && (row.link_card_id === c.r || row.link_card_id === matchBase)) ent.id = ver;
      else notes.push(`unknown Signature Epiphany ${rs.r} on ${c.r} -- base card kept`);
    } else if (rs.c === 'CATEGORY_PUBLIC' && rs.r) ent.neutral = rs.r;
    else if (rs.r && rs.c !== 'CATEGORY_NONE') notes.push(`${rs.c} Epiphany ${rs.r} on ${c.r} is not supported -- left out`);
    if (rs.g) ent.divine = rs.g;
    const rawT = (c.t || []).filter(t => t !== REPLICATION);
    _applyDesireTalents(cat, ent, rawT);
    const extra = rawT.filter(t => !DESIRE_TALENTS.includes(t));
    if (extra.length) notes.push(`added keywords ${extra.join(', ')} on ${c.r} are not kept`);
    if (c.cc || c.cs != null || c.csub != null) notes.push(`cost change on ${c.r} is not kept`);
    if (c.rm) ent.removed = true;
    if ((c.t || []).includes(REPLICATION)) ent.dup = true;
    cards.push(ent);
  }
  return { char_id: String(raw.c), cards, notes };
}

// ---- cznmetadecks.com portable team / build code ("1." + base64 JSON) ----
const META_MAX_LEN = 262144;
const META_MAX_BUILDS = 12;
const META_MAX_EQUIP = 16;
const META_FAINT_BASE = 140;
const META_FAINT_CAP = FAINT_CAP;
const META_CODE_RE = /^(\d+)\.([A-Za-z0-9+/_-]+=*)$/;

export function isMetaDecksCode(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (!s || s.length > META_MAX_LEN) return false;
  return META_CODE_RE.test(s);
}

function encodeMetaSpark(cat, cid, e, baseOf, rspOf) {
  let c = cid;
  let s = '', g = '', y = '';
  if (cid in rspOf) {
    c = baseOf[cid];
    s = rspOf[cid];
    y = 'CATEGORY_UNIQUE';
  } else if (e.neutral) {
    s = String(e.neutral);
    y = 'CATEGORY_PUBLIC';
  }
  if (e.divine) {
    g = String(e.divine);
    if (!y) y = 'CATEGORY_NONE';
  }
  return { c, s, g, y };
}

export function toMetaDecksCode(cat, members) {
  const list = Array.isArray(members) ? members : (members ? [members] : []);
  if (!list.length) throw new DeckCodeError('no combatant to export');
  if (list.length > META_MAX_BUILDS) throw new DeckCodeError(`too many builds (${list.length} > ${META_MAX_BUILDS})`);
  const builds = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') throw new DeckCodeError('invalid team member');
    const cid = String(m.char_id ?? '').trim();
    if (!cid) throw new DeckCodeError('team member missing char_id');
    const own = ownCardBases(cat, cid).filter(Boolean);
    const baseOf = Object.create(null), rspOf = Object.create(null);
    for (const b of own) {
      baseOf[b] = b;
      for (const [ver, rid] of Object.entries(versions(cat, b))) { baseOf[ver] = b; rspOf[ver] = rid; }
      baseOf[b + '_pot'] = b;
      baseOf[b + '_lbk'] = b;
    }
    const rawCards = Array.isArray(m.cards) ? m.cards : own.map(id => ({ id }));
    const d = [];
    const nonDupLiveBases = new Set();
    const explicitRemoved = new Map();
    for (const e0 of rawCards) {
      const e = typeof e0 === 'string' ? { id: e0 } : (e0 && typeof e0 === 'object' ? e0 : null);
      if (!e) continue;
      let cardId = String(e.id || '').trim();
      if (!cardId) continue;
      if (cardId.endsWith('_lbk')) {
        const stripped = cardId.slice(0, -4);
        if (stripped in baseOf) cardId = stripped;
      }
      const base = baseOf[cardId] || cardId;
      const sp = encodeMetaSpark(cat, cardId, e, baseOf, rspOf);
      if (e.removed) {
        if (!explicitRemoved.has(base)) explicitRemoved.set(base, sp);
        continue;
      }
      if (!e.dup) nonDupLiveBases.add(base);
      const out = { c: sp.c };
      if (sp.s) out.s = sp.s;
      if (sp.g) out.g = sp.g;
      if (sp.y) out.y = sp.y;
      out.k = Boolean(e.dup);
      d.push(out);
    }
    if (d.length > MAX_CARDS) throw new DeckCodeError(`too many cards (${d.length} > ${MAX_CARDS})`);
    const x = [];
    const emittedRm = new Set();
    for (const b of own.slice(0, 4)) {
      if (nonDupLiveBases.has(b)) continue;
      const sp = explicitRemoved.get(b);
      const rm = { r: b };
      if (sp?.s) rm.s = sp.s;
      if (sp?.g) rm.g = sp.g;
      if (sp?.y && (sp.s || sp.g)) rm.y = sp.y;
      x.push(rm);
      emittedRm.add(b);
    }
    for (const [b, sp] of explicitRemoved.entries()) {
      if (emittedRm.has(b) || nonDupLiveBases.has(b)) continue;
      if (!sp.s && !sp.g) continue;
      const rm = { r: b };
      if (sp.s) rm.s = sp.s;
      if (sp.g) rm.g = sp.g;
      if (sp.y) rm.y = sp.y;
      x.push(rm);
    }
    const eq = [];
    for (const g of Array.isArray(m.gear) ? m.gear : []) {
      const rid = String(g?.id ?? g?.r ?? '').trim();
      if (!rid) continue;
      const star = Math.max(1, Math.min(5, Math.trunc(Number(g?.star ?? g?.s ?? 5) || 5)));
      eq.push({ r: rid, s: star });
    }
    const limit = Math.max(0, Math.min(6, Math.trunc(Number(m.limit ?? 0) || 0)));
    builds.push({
      c: cid,
      n: 1,
      l: limit,
      f: META_FAINT_BASE,
      m: META_FAINT_CAP,
      d,
      x,
      e: eq,
    });
  }
  const bytes = ENC.encode(JSON.stringify({ b: builds }));
  return '1.' + b64urlEncode(bytes);
}

function decodeMetaCardEntry(cat, it, notes, isRemoved) {
  const baseId = String(isRemoved ? (it.r ?? it.c ?? '') : (it.c ?? it.r ?? '')).trim();
  if (!baseId) return null;
  const ent = { id: baseId };
  const s = String(it.s ?? '').trim();
  const g = String(it.g ?? '').trim();
  const y = String(it.y ?? '').trim();
  if (s) {
    const row = cat.row('card_r_spark', s) || null;
    const ver = row && row.change_link_card_id && row.change_link_card_id !== 'none' ? row.change_link_card_id : '';
    const matchBase = baseId.endsWith('_pot') ? baseId.slice(0, -4) : baseId;
    if (y === 'CATEGORY_UNIQUE' || (!y && ver && (row.link_card_id === baseId || row.link_card_id === matchBase))) {
      if (ver && (row.link_card_id === baseId || row.link_card_id === matchBase)) ent.id = ver;
      else notes.push(`unknown Signature Epiphany ${s} on ${baseId} -- base card kept`);
    } else if (y === 'CATEGORY_PUBLIC' || (!y && row)) {
      ent.neutral = s;
    } else if (y !== 'CATEGORY_NONE') {
      notes.push(`${y || 'unknown'} Epiphany ${s} on ${baseId} is not supported -- left out`);
    }
  }
  if (g) ent.divine = g;
  if (!isRemoved) {
    if (it.k) ent.dup = true;
    const rawT = Array.isArray(it.t) ? it.t.filter(t => t && t !== REPLICATION).map(String) : [];
    _applyDesireTalents(cat, ent, rawT);
    const rawEng = Array.isArray(it.engrave) ? it.engrave : (Array.isArray(it.en) ? it.en : []);
    const eng = rawEng.filter(Boolean).map(String);
    if (eng.length) ent.engrave = eng;
    const rawSup = Array.isArray(it.support) ? it.support : (Array.isArray(it.sup) ? it.sup : []);
    const sup = rawSup.filter(Boolean).map(String);
    if (sup.length) ent.support = sup;
  } else {
    ent.removed = true;
  }
  if (!cat.row('card', ent.id)) notes.push(`unknown card '${ent.id}'`);
  return ent;
}

export function fromMetaDecksCode(cat, input) {
  let obj;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    obj = input;
  } else {
    const compact = String(input || '').replace(/\s+/g, '');
    if (!compact) throw new DeckCodeError('empty cznmetadecks code');
    if (compact.length > META_MAX_LEN) throw new DeckCodeError('cznmetadecks code is too large');
    const m = META_CODE_RE.exec(compact);
    if (!m) throw new DeckCodeError('not a cznmetadecks code (expected "1.<base64>")');
    if (m[1] !== '1') throw new DeckCodeError(`unsupported cznmetadecks code version ${m[1]} (expected 1)`);
    let bytes;
    try { bytes = b64urlDecode(m[2]); }
    catch (_) { throw new DeckCodeError('invalid base64 in cznmetadecks code'); }
    if (bytes.length > META_MAX_LEN) throw new DeckCodeError('decoded cznmetadecks payload is too large');
    let jsonText;
    try { jsonText = DEC_STRICT.decode(bytes); }
    catch (_) { throw new DeckCodeError('invalid UTF-8 in cznmetadecks code'); }
    try { obj = JSON.parse(jsonText); }
    catch (_) { throw new DeckCodeError('invalid JSON inside cznmetadecks code'); }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new DeckCodeError('invalid cznmetadecks payload (expected object)');
  }
  const rawBuilds = Array.isArray(obj.b) ? obj.b : (obj.c != null && Array.isArray(obj.d) ? [obj] : null);
  if (!rawBuilds || !rawBuilds.length) {
    throw new DeckCodeError('cznmetadecks code contains no builds');
  }
  if (rawBuilds.length > META_MAX_BUILDS) {
    throw new DeckCodeError(`cznmetadecks code has too many builds (${rawBuilds.length} > ${META_MAX_BUILDS})`);
  }
  const topNotes = [];
  const builds = [];
  for (let i = 0; i < rawBuilds.length; i++) {
    const b = rawBuilds[i];
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      throw new DeckCodeError(`build #${i + 1} is malformed`);
    }
    const charId = String(b.c ?? '').trim();
    if (!charId) throw new DeckCodeError(`build #${i + 1} has no combatant id`);
    if (b.d != null && !Array.isArray(b.d)) throw new DeckCodeError(`build #${i + 1} deck is not a list`);
    const rawD = Array.isArray(b.d) ? b.d : [];
    if (rawD.length > MAX_CARDS) throw new DeckCodeError(`build #${i + 1} has too many cards (${rawD.length})`);
    const notes = [];
    const cards = [];
    for (const it of rawD) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      const ent = decodeMetaCardEntry(cat, it, notes, false);
      if (ent) cards.push(ent);
    }
    const rawX = Array.isArray(b.x) ? b.x : [];
    if (rawX.length > MAX_CARDS) throw new DeckCodeError(`build #${i + 1} has too many removed cards (${rawX.length})`);
    for (const rm of rawX) {
      if (!rm || typeof rm !== 'object' || Array.isArray(rm)) continue;
      if (!rm.s && !rm.g) continue;
      const ent = decodeMetaCardEntry(cat, rm, notes, true);
      if (ent) cards.push(ent);
    }
    const rawE = Array.isArray(b.e) ? b.e : [];
    if (rawE.length > META_MAX_EQUIP) throw new DeckCodeError(`build #${i + 1} has too many equipment items`);
    const gear = [];
    for (const eq of rawE) {
      if (!eq || typeof eq !== 'object' || Array.isArray(eq)) continue;
      const gid = String(eq.r ?? eq.id ?? '').trim();
      if (!gid) continue;
      if (!cat.row('relic', gid)) {
        notes.push(`unknown equipment '${gid}' -- left out`);
        continue;
      }
      const star = Math.max(1, Math.min(5, Math.trunc(Number(eq.s ?? eq.star ?? 5) || 5)));
      const gOut = { id: gid, star };
      const gEng = Array.isArray(eq.engrave) ? eq.engrave.filter(Boolean).map(String) : [];
      if (gEng.length) gOut.engrave = gEng;
      const gHam = Array.isArray(eq.hammer) ? eq.hammer.filter(Boolean).map(String) : [];
      if (gHam.length) gOut.hammer = gHam;
      gear.push(gOut);
    }
    const limit = Math.max(0, Math.min(6, Math.trunc(Number(b.l ?? 0) || 0)));
    builds.push({
      char_id: charId,
      limit,
      cards,
      gear,
      faint_base: Number.isFinite(Number(b.f)) ? Number(b.f) : META_FAINT_BASE,
      faint_cap: Number.isFinite(Number(b.m)) ? Number(b.m) : META_FAINT_CAP,
      notes,
    });
  }
  return { builds, notes: topNotes };
}
