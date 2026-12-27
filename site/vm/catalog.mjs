// Lazy PLPcK table and localization catalog reader.
// Shares the already-open SSRAArchive and derived masterKey with BrowserGameResDB
// so manifest.ssra and db/*.db are read once in-memory.

import { collectKeyProbeCandidates, deriveKey, isAlias, makeRowFactory, parseAlias, parseKV, parseTable, parseTableIfColMatch } from './plpck.mjs?v=0.3.4';

const td = new TextDecoder('utf-8');
const TEXT_TABLES = {
  en: 'text/en/text.db',
  ko: 'text/ko/text.db',
  ja: 'text/ja/text.db',
  'zh-tw': 'text/zh-tw/text.db',
};

export function lst(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(x => x && x !== 'none');
  let s = String(v).trim();
  if (!s || s === 'none' || s === '[]' || s === 'null') return [];
  if (s.startsWith('[')) s = s.slice(1);
  if (s.endsWith(']')) s = s.slice(0, -1);
  const out = [];
  for (const part of s.split(',')) {
    const t = part.trim().replace(/^['"]|['"]$/g, '');
    if (t && t !== 'none' && t !== 'null') out.push(t);
  }
  return out;
}

export function num(v, d = 0) {
  if (v === null || v === undefined || v === '' || v === 'none') return d;
  const f = Number(v);
  return Number.isFinite(f) ? f : d;
}

export function intNum(v, d = 0) {
  const f = num(v, d);
  return Number.isFinite(f) ? Math.trunc(f) : d;
}

export function jsRound(v) {
  return Math.floor(v + 0.5);
}

export function gameRound(v) {
  return Math.floor(v + 1e-8 + 0.5);
}

export function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}

export function round4(v) {
  return Math.round(v * 10000) / 10000;
}

export function titleCase(s) {
  return String(s || '').replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export function stripGlossary(s) {
  return String(s || '').replace(/\$([^$#]*?)(?:#\d+)?\$/g, '$1').replaceAll('$', '');
}

function globToRegex(pat) {
  let re = '^';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if ('\\^$+.()|{}[]'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp(re + '$');
}

function _getCatalogRowFactory(columns) {
  return makeRowFactory(columns, { coerce: false });
}

export class Catalog {
  constructor(archive, opts = {}) {
    this.archive = archive;
    this._rawStore = opts.rawStore || null;
    this._key = opts.masterKey || this._rawStore?.masterKey || null;
    this._paths = new Map();
    this._suffixIndex = null;
    this._kind = new Map();       // name -> 'table' | 'alias' | 'error'
    this._probeKind = new Map();  // lightweight tableNames() probe ('table' | 'alias' | 'error') without populating _tables
    this._aliases = new Map();    // name -> [[member, filter], ...]
    this._tables = new Map();     // name -> { columns, rows, rowObjs, byId, colIdx }
    this._membersCache = new Map();
    this._rowIdxCache = new Map(); // alias/table name -> Map<id, rowObj>
    this._rowsAllCache = new Map(); // multi-member alias name -> concatenated rowObjs[]
    this._tableNamesCache = new Map();
    this._text = new Map();       // lang -> Map<string, string>
    this._jsonCache = new Map();
    this.extras = Object.create(null);

    if (opts.textMap instanceof Map && opts.textMap.size > 0) {
      this._text.set('en', opts.textMap);
    }

    const dbPaths = typeof archive.listPrefix === 'function'
      ? archive.listPrefix('db/', '.db', true)
      : [...archive.entries.keys()].filter(p => {
          if (!p.startsWith('db/') || !p.endsWith('.db')) return false;
          const e = archive.entries.get(p);
          return Boolean(e && archive.streams.has(e.group));
        });
    for (let i = 0; i < dbPaths.length; i++) {
      const p = dbPaths[i];
      this._paths.set(p.slice(3, -3), p);
    }
    this.build = archive.build || 0;
  }

  get dataId() {
    return `ssra-${this.build}`;
  }

  exists(path) {
    if (!path) return false;
    if (typeof this.archive.hasStream === 'function') return this.archive.hasStream(path);
    const e = this.archive.entries.get(path);
    return Boolean(e && this.archive.streams.has(e.group));
  }

  raw(path) {
    if (!this.exists(path)) return null;
    return this.archive.readSync(path);
  }

  json(path) {
    if (this._jsonCache.has(path)) {
      const hit = this._jsonCache.get(path);
      this._jsonCache.delete(path);
      this._jsonCache.set(path, hit);
      return hit;
    }
    const bytes = this.raw(path);
    if (!bytes) { this._jsonCache.set(path, null); return null; }
    try {
      let s = td.decode(bytes);
      if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
      const val = JSON.parse(s);
      if (this._jsonCache.size >= 2048) {
        this._jsonCache.delete(this._jsonCache.keys().next().value);
      }
      this._jsonCache.set(path, val);
      return val;
    } catch (_) {
      this._jsonCache.set(path, null);
      return null;
    }
  }

  _dbKey() {
    if (this._key) return this._key;
    const cands = collectKeyProbeCandidates(this.archive, this._paths.values(), TEXT_TABLES.en);
    for (const [p] of cands) {
      try {
        const raw = this.archive.readSync(p);
        if (isAlias(raw)) continue;
        const k = deriveKey(raw);
        const parsed = parseTable(raw, k);
        if (!parsed.columns.length) continue;
        this._key = k;
        return this._key;
      } catch (_) {}
    }
    let best = null, bestLen = -1;
    const getLen = typeof this.archive.entryLength === 'function'
      ? (p) => this.archive.entryLength(p)
      : (p) => this.archive.entries.get(p).length;
    for (const p of this._paths.values()) {
      const len = getLen(p);
      if (len > bestLen) { bestLen = len; best = p; }
    }
    if (!best) throw new Error('No DB tables found in archive');
    this._key = deriveKey(this.archive.readSync(best));
    return this._key;
  }

  /**
   * Non-caching scan over all DB tables whose column headers match `colRe`.
   * Avoids loading/retaining all 1,129 tables in `this._tables` or `this._rawStore`.
   */
  scanTablesForColumns(colRe, onMatch) {
    const key = this._dbKey();
    for (const [name, p] of this._paths) {
      const loaded = this._tables.get(name);
      if (loaded) {
        const matchedCols = loaded.columns.filter(c => colRe.test(c));
        if (matchedCols.length) onMatch(name, matchedCols, loaded.rowObjs, true);
        continue;
      }
      if (this._kind.get(name) === 'alias' || this._kind.get(name) === 'error') continue;
      let raw;
      try { raw = this.archive.readSync(p); } catch (_) { continue; }
      if (!raw || isAlias(raw)) continue;
      let parsed;
      try { parsed = parseTableIfColMatch(raw, key, colRe); } catch (_) { continue; }
      if (!parsed) continue;
      onMatch(name, parsed.matchedIdx, parsed.rows, false);
    }
  }

  _load(name) {
    const k = this._kind.get(name);
    if (k !== undefined) return k;
    const p = this._paths.get(name);
    if (!p) return null;
    try {
      let columns, rows;
      if (this._rawStore) {
        if (!this._rawStore.masterKey && !this._rawStore.has(name)) {
          this._rawStore.masterKey = this._dbKey();
        }
        const rec = this._rawStore.getSync(name);
        if (!rec) return null;
        if (rec.kind === 'error') {
          this._kind.set(name, 'error');
          return 'error';
        }
        if (rec.kind === 'alias') {
          this._aliases.set(name, rec.members);
          this._kind.set(name, 'alias');
          return 'alias';
        }
        columns = rec.columns;
        rows = rec.rows;
      } else {
        const raw = this.archive.readSync(p);
        if (isAlias(raw)) {
          this._aliases.set(name, parseAlias(raw).members);
          this._kind.set(name, 'alias');
          return 'alias';
        }
        ({ columns, rows } = parseTable(raw, this._dbKey()));
      }
      const ic = columns.includes('id') ? columns.indexOf('id') : 0;
      const byId = new Map();
      const rowObjs = new Array(rows.length);
      const mkRow = _getCatalogRowFactory(columns);
      for (let i = 0; i < rows.length; i++) {
        const vals = rows[i];
        let o;
        if (mkRow) {
          o = mkRow(vals);
        } else {
          o = {};
          for (let c = 0; c < columns.length; c++) o[columns[c]] = vals[c] ?? '';
        }
        rowObjs[i] = o;
        if (vals.length) {
          const idv = String(vals[ic] ?? '');
          if (!byId.has(idv)) byId.set(idv, o);
        }
      }
      this._tables.set(name, { columns, rowObjs, byId, colIdx: new Map() });
      this._kind.set(name, 'table');
      return 'table';
    } catch (_) {
      this._kind.set(name, 'error');
      return 'error';
    }
  }

  _getSuffixIndex() {
    if (this._suffixIndex) return this._suffixIndex;
    const tmp = new Map();
    for (const n of this._paths.keys()) {
      const at = n.lastIndexOf('@');
      if (at >= 0) {
        const suf = n.slice(at + 1);
        let arr = tmp.get(suf);
        if (!arr) { arr = []; tmp.set(suf, arr); }
        arr.push(n);
      }
    }
    for (const arr of tmp.values()) arr.sort();
    this._suffixIndex = tmp;
    return tmp;
  }

  _probeIsTable(name) {
    const loaded = this._kind.get(name);
    if (loaded !== undefined) return loaded === 'table';
    const cached = this._probeKind.get(name);
    if (cached !== undefined) return cached === 'table';
    if (this._rawStore && this._rawStore.has(name)) {
      const rec = this._rawStore._entries.get(name);
      const kind = rec ? rec.kind : 'error';
      this._probeKind.set(name, kind);
      return kind === 'table';
    }
    const p = this._paths.get(name);
    if (!p) return false;
    try {
      const raw = this.archive.readSync(p);
      const kind = isAlias(raw) ? 'alias' : 'table';
      this._probeKind.set(name, kind);
      if (kind === 'alias' && !this._aliases.has(name)) {
        this._aliases.set(name, parseAlias(raw).members);
        this._kind.set(name, 'alias');
      }
      return kind === 'table';
    } catch (_) {
      this._probeKind.set(name, 'error');
      return false;
    }
  }

  tableNames(pattern = null) {
    const ck = pattern ?? '__ALL__';
    const hit = this._tableNamesCache.get(ck);
    if (hit) return hit.slice();
    let cands;
    if (pattern && pattern.startsWith('*@') && !/[*?[@]/.test(pattern.slice(2))) {
      cands = this._getSuffixIndex().get(pattern.slice(2)) || [];
    } else if (!pattern) {
      cands = Array.from(this._paths.keys()).sort();
    } else if (/[*?\[]/.test(pattern)) {
      const re = globToRegex(pattern);
      cands = Array.from(this._paths.keys()).filter(n => re.test(n)).sort();
    } else {
      cands = Array.from(this._paths.keys()).filter(n => n.includes(pattern)).sort();
    }
    const res = cands.filter(n => this._probeIsTable(n));
    this._tableNamesCache.set(ck, res);
    return res.slice();
  }

  _members(name) {
    const hit = this._membersCache.get(name);
    if (hit) return hit;
    const kind = this._load(name);
    let res = null;
    if (kind === 'table') {
      res = [name];
    } else if (kind === 'alias') {
      const out = [];
      for (const [m] of this._aliases.get(name)) {
        const mk = this._load(m);
        if (mk === 'alias' && m !== name) out.push(...this._members(m));
        else if (mk === 'table') out.push(m);
      }
      res = out;
    } else {
      const cands = (this._getSuffixIndex().get(name) || []).filter(n => this._load(n) === 'table');
      if (cands.length === 1) res = cands;
      else res = [];
    }
    this._membersCache.set(name, res);
    return res;
  }

  hasTable(name) {
    return this._members(name).length > 0;
  }

  row(name, rowId) {
    if (rowId === null || rowId === undefined || rowId === '') return null;
    const key = String(rowId);
    let idx = this._rowIdxCache.get(name);
    if (idx === undefined) {
      const members = this._members(name);
      if (members.length === 0) {
        idx = null;
      } else if (members.length === 1) {
        idx = this._tables.get(members[0])?.byId || null;
      } else {
        idx = new Map();
        for (let i = 0; i < members.length; i++) {
          const t = this._tables.get(members[i]);
          if (!t) continue;
          for (const [id, r] of t.byId) {
            if (!idx.has(id)) idx.set(id, r);
          }
        }
      }
      this._rowIdxCache.set(name, idx);
    }
    return idx ? (idx.get(key) ?? null) : null;
  }

  rows(name, where = null) {
    const members = this._members(name);
    if (!members.length) return [];
    if (!where) {
      if (members.length === 1) return this._tables.get(members[0]).rowObjs;
      let cached = this._rowsAllCache.get(name);
      if (cached !== undefined) return cached;
      cached = [];
      for (const m of members) {
        const arr = this._tables.get(m).rowObjs;
        for (let i = 0; i < arr.length; i++) cached.push(arr[i]);
      }
      this._rowsAllCache.set(name, cached);
      return cached;
    }
    const entries = Object.entries(where);
    if (entries.length === 1) {
      const [col, val] = entries[0];
      const sval = String(val);
      const out = [];
      for (const m of members) {
        const t = this._tables.get(m);
        let idx = t.colIdx.get(col);
        if (!idx) {
          idx = new Map();
          for (const r of t.rowObjs) {
            const rv = String(r[col] ?? '');
            let bucket = idx.get(rv);
            if (!bucket) { bucket = []; idx.set(rv, bucket); }
            bucket.push(r);
          }
          t.colIdx.set(col, idx);
        }
        const bucket = idx.get(sval);
        if (bucket) for (let i = 0; i < bucket.length; i++) out.push(bucket[i]);
      }
      return out;
    }
    const out = [];
    for (const m of members) {
      for (const r of this._tables.get(m).rowObjs) {
        let ok = true;
        for (const [k, v] of entries) {
          if (String(r[k] ?? '') !== String(v)) { ok = false; break; }
        }
        if (ok) out.push(r);
      }
    }
    return out;
  }

  _texts(lang = 'en') {
    let map = this._text.get(lang);
    if (map) return map;
    const p = TEXT_TABLES[lang];
    if (p && this.exists(p)) {
      try {
        map = parseKV(this.archive.readSync(p), this._dbKey(), 'id', 'text', true);
      } catch (_) {
        map = new Map();
      }
    } else {
      map = new Map();
    }
    this._text.set(lang, map);
    return map;
  }

  text(textId, lang = 'en') {
    if (!textId) return null;
    const d = this._texts(lang);
    const id = String(textId);
    let r = d.get(id);
    if (r === undefined) {
      const lo = id.toLowerCase();
      if (lo !== id) r = d.get(lo);
    }
    return r === undefined ? null : r;
  }
}
