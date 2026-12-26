/**
 * db.mjs — In-memory GameResDB adapter, WASM V8/zstd wrapper, PLPcK table loader,
 * and server-only GameDataStore cache polyfills for native `gamecore/`.
 *
 * Why `installServerDataStoreCaches` exists:
 *   The client build's `data/client_game_data_store.js` stubs server-computed caches
 *   (`CONDITION_USER`, `CARD_R_SPARK_CARD_CHANGE`, etc.) to `"[]"`. Without the real
 *   `CONDITION_USER` condition IDs, `BattleWorktable.initData()` leaves
 *   `wt.battle.userStackMap` empty and `SkillEffectProc.createSkill()` crashes with
 *   `Cannot read properties of undefined (reading 'res_id')` on cards belonging to
 *   Narja (`1052`), Fei (`30048`), Tipera (`1049`), and any other `CONDITION_USER` card.
 */

import { deriveKey, isAlias, parseKV, parseTable, RawPlpckStore } from "./plpck.mjs?v=0.3.2";

const dec = new TextDecoder();

/**
 * Legacy/base column defaults from `data/resdb.js` (verified by `tests/audit_bytecode.mjs`),
 * merged with dynamically derived `card` schema columns so monster cards promoted into `card`
 * retain 100% parity with `data/resdb.js` AND automatically pick up new columns like `sort` / `dice_grade`.
 */
const MONSTER_CARD_AS_CARD_DEFAULTS = Object.freeze({
  id: "", name: "", desc: "", desc_outgame: "", card_skin_set: "", type: "",
  card_category: "", rarity: "", ego_type: "", talent: "", cost: 0,
  r_spark_replace_cost: "", link_skill_eff_id: "", reward_tag: "", reward_ratio: 0,
  battle_r_spark_enable_flag: "", r_spark_tag_default: "", child_link_card_id: "",
  require_owner_flag: "", card_usable_link_condition_id: "", eff_pick_pool_order: "",
  eff_pick_pool_ratio: "", eff_pick_pool_count: 0, motion_start_timing: 0,
  card_use_event_timing: 0, target_check_index: "", before_throw_index: "",
  spine_model: "", sct_name: "", motion_type: "", replace_motion_type: "",
  motion_type_for_cutin: "", target_for_ui: "", link_card_change_group: "",
  link_mercenary_id: "", mercenary_link_monster_pattern_id: "",
  ui_conditional_outline: "", ui_interrupt_outline: "",
  card_usable_condition_outline: "", extra_tag: "", link_extra_tag_id: "",
  ownable_link_base_class_define_id: "", motion_type_opt: "",
  assault_tag: "", assault_tag_match_drop: "",
});

const _SYNTH_CARD_KEYS = new Set([
  "origin_card_res_id",
  "use_origin_card_desc",
  "use_origin_card_desc_outgame",
]);

function _deriveCardDefaults(card) {
  const colTypes = new Map();
  for (const row of Object.values(card)) {
    if (!row || typeof row !== "object") continue;
    for (const [k, v] of Object.entries(row)) {
      if (_SYNTH_CARD_KEYS.has(k)) continue;
      const prev = colTypes.get(k);
      if (prev === "str") continue;
      if (k === "id") colTypes.set(k, "str");
      else if (typeof v === "number") { if (!prev) colTypes.set(k, "num"); }
      else if (v !== "" && v != null) colTypes.set(k, "str");
      else if (!prev) colTypes.set(k, "empty");
    }
  }
  const out = {};
  for (const [k, t] of colTypes) out[k] = t === "num" ? 0 : "";
  return out;
}

const NUM_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function _coerceCell(v) {
  if (typeof v === "string" && v.length > 0) {
    const c0 = v.charCodeAt(0);
    if (((c0 >= 48 && c0 <= 57) || c0 === 45) && NUM_RE.test(v)) return Number(v);
  }
  return v;
}

const _rowFactoryCache = new Map();
function _getRowFactory(cols) {
  if (cols.length > 256) return null;
  const sig = cols.join("\0");
  let fn = _rowFactoryCache.get(sig);
  if (fn !== undefined) return fn;
  // Deduplicate keeping last index to match sequential loop semantics
  const lastIdx = new Map();
  for (let i = 0; i < cols.length; i++) lastIdx.set(cols[i], i);
  const parts = ["return {"];
  for (let i = 0; i < cols.length; i++) {
    const k = cols[i];
    if (lastIdx.get(k) !== i) continue;
    const keyExpr = k === "__proto__" ? '["__proto__"]' : JSON.stringify(k);
    if (k === "id") parts.push(`${keyExpr}:typeof v[${i}]==="string"?v[${i}]:String(v[${i}]??""),`);
    else parts.push(`${keyExpr}:c(v[${i}]??""),`);
  }
  parts.push("};");
  try {
    fn = new Function("v", "c", parts.join(""));
  } catch {
    fn = null;
  }
  _rowFactoryCache.set(sig, fn);
  return fn;
}

export function coerceRow(cols, vals) {
  const mk = _getRowFactory(cols);
  if (mk) return mk(vals, _coerceCell);
  const out = {};
  for (let i = 0; i < cols.length; i++) {
    const k = cols[i];
    const v = vals[i] ?? "";
    out[k] = k === "id" ? (typeof v === "string" ? v : String(v)) : _coerceCell(v);
  }
  return out;
}

export class BrowserGameResDB {
  constructor(tablesMap, textMap, loadTableSync = null, totalTableCount = 0) {
    this.tables = tablesMap;
    this.text = textMap;
    this._loadTableSync = loadTableSync;
    this._totalTableCount = totalTableCount || tablesMap.size;
    this._missing = new Set();
    this._mergedMonsterCards = false;
    this._appliedOriginCards = false;
    this._arrCache = new Map();
    this._numArrCache = new Map();
    this._byKeyCache = new Map();
    this._allRowsCache = new Map();
    this._cardNameCache = new Map();
    this.gFloor = (x) => Math.floor(x + 1e-8);
    if (this.tables.has("card")) {
      this._applyOriginCards(this.tables.get("card"));
      if (this.tables.has("monster_card")) this._mergeMonsterCards(this.tables.get("card"));
    }
  }

  /**
   * Mirror `data/resdb.js::checkOriginCard` (`_lbk`, `_pot`, `_rsp`):
   * populate `origin_card_res_id`, `use_origin_card_desc`, and
   * `use_origin_card_desc_outgame` and inherit `"none"` name/desc fields from
   * the base card row so `savedata_proc_gamecore` and `game/tooltip.js` see
   * identical card rows to the real client.
   */
  _applyOriginCards(card) {
    if (this._appliedOriginCards || !card) return;
    this._appliedOriginCards = true;
    const fixes = ["_lbk", "_pot", "_rsp"];
    for (const row of Object.values(card)) {
      if (!row || row.id == null) continue;
      const id = String(row.id);
      let fix = null;
      for (const f of fixes) {
        if (id.includes(f)) { fix = f; break; }
      }
      if (!fix) continue;
      const origId = id.split(fix)[0];
      row.origin_card_res_id = origId;
      const orig = card[origId];
      if (!orig) continue;
      if (row.name === "none") row.name = orig.name;
      if (row.desc === "none") {
        row.desc = orig.desc;
        row.use_origin_card_desc = true;
      }
      if (row.desc_outgame === "none") {
        row.desc_outgame = orig.desc_outgame;
        row.use_origin_card_desc_outgame = true;
      }
    }
  }

  _mergeMonsterCards(card) {
    if (this._mergedMonsterCards || !card) return;
    this._mergedMonsterCards = true;
    const mc = this._ensure("monster_card");
    if (mc) {
      const defaults = { ..._deriveCardDefaults(card), ...MONSTER_CARD_AS_CARD_DEFAULTS };
      for (const [id, row] of Object.entries(mc)) {
        if (!(id in card)) card[id] = { ...defaults, ...row };
      }
    }
  }

  _ensure(table) {
    let t = this.tables.get(table);
    if (t !== undefined) return t;
    if (!this._loadTableSync || this._missing.has(table)) return undefined;
    try {
      t = this._loadTableSync(table);
    } catch {
      // Expected for optional / auxiliary DB names probed dynamically by gamecore
      t = null;
    }
    if (t == null) {
      this._missing.add(table);
      return undefined;
    }
    this.tables.set(table, t);
    if (table === "card") {
      this._applyOriginCards(t);
      this._mergeMonsterCards(t);
    }
    return t;
  }

  get totalCount() {
    return Math.max(this._totalTableCount, this.tables.size);
  }

  get(table, id) {
    let t = this.tables.get(table);
    if (t === undefined) t = this._ensure(table);
    return t ? t[id] : undefined;
  }

  _rows(table) {
    let rows = this._allRowsCache.get(table);
    if (rows !== undefined) return rows;
    let t = this.tables.get(table);
    if (t === undefined) t = this._ensure(table);
    if (!t) return null;
    rows = Object.values(t);
    this._allRowsCache.set(table, rows);
    return rows;
  }

  forEachRow(table, cb) {
    const rows = this._rows(table);
    if (!rows) return;
    for (let i = 0; i < rows.length; i++) cb(rows[i]);
  }

  getAll(table) {
    let t = this.tables.get(table);
    if (t === undefined) t = this._ensure(table);
    return t || {};
  }

  getAllRows(table) {
    const rows = this._rows(table);
    return rows ? rows.slice() : [];
  }

  toArray(s) {
    if (s === null || s === undefined || s === "") return [];
    const key = typeof s === "string" ? s : String(s);
    const c = this._arrCache;
    let hit = c.get(key);
    if (hit !== undefined) return hit.length ? hit.slice() : [];
    const cleaned = key.replace(/[\[\]]/g, "");
    const parts = cleaned.split(",");
    hit = (parts.length === 1 && parts[0] === "") ? [] : parts.map((x) => x.trim());
    if (c.size < 4096) c.set(key, hit);
    return hit.length ? hit.slice() : [];
  }

  toArrayNumber(s) {
    if (s === null || s === undefined || s === "") return [];
    const key = typeof s === "string" ? s : String(s);
    const c = this._numArrCache;
    let hit = c.get(key);
    if (hit !== undefined) return hit.length ? hit.slice() : [];
    const cleaned = key.replace(/[\[\]]/g, "");
    const parts = cleaned.split(",");
    hit = (parts.length === 1 && parts[0] === "") ? [] : parts.map((x) => Number(x.trim()));
    if (c.size < 4096) c.set(key, hit);
    return hit.length ? hit.slice() : [];
  }

  shuffle(battleOrRng, key, arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const r = battleOrRng.random.randFloat(key);
      const j = this.gFloor(r * (i + 1));
      const tmp = arr[j];
      arr[j] = arr[i];
      arr[i] = tmp;
    }
    return arr;
  }

  _lookupByKey(table, prefix) {
    let tc = this._byKeyCache.get(table);
    if (!tc) {
      tc = new Map();
      this._byKeyCache.set(table, tc);
    }
    const pKey = typeof prefix === "string" ? prefix : String(prefix);
    let hit = tc.get(pKey);
    if (hit !== undefined) return hit;
    let t = this.tables.get(table);
    if (t === undefined) t = this._ensure(table);
    if (!t) {
      tc.set(pKey, null);
      return null;
    }
    let pad = -1;
    if (t[`${pKey}_1`]) {
      pad = 0;
    } else {
      for (let p = 2; p <= 10; p++) {
        if (t[`${pKey}_${"1".padStart(p, "0")}`]) {
          pad = p;
          break;
        }
      }
    }
    if (pad < 0) {
      tc.set(pKey, null);
      return null;
    }
    const obj = {};
    const rows = [];
    for (let n = 1; ; n++) {
      const k = pad === 0 ? `${pKey}_${n}` : `${pKey}_${String(n).padStart(pad, "0")}`;
      const row = t[k];
      if (!row) break;
      obj[k] = row;
      rows.push(row);
    }
    hit = { obj, rows };
    tc.set(pKey, hit);
    return hit;
  }

  loadGameDBbyKey(table, prefix) {
    if (!prefix || prefix === "none") return {};
    const hit = this._lookupByKey(table, prefix);
    return hit ? { ...hit.obj } : {};
  }

  loadGameDBArraybyKey(table, prefix, allowMissing = false) {
    if (!prefix || prefix === "none") return [];
    const hit = this._lookupByKey(table, prefix);
    if (!hit) {
      if (allowMissing) return [];
      throw new Error(`err:first_res_not_found_with_key:${prefix}:in_${table}`);
    }
    return hit.rows.slice();
  }

  getCardNameText(id) {
    const sid = typeof id === "string" ? id : String(id || "");
    if (!sid || sid === "none") return sid;
    const hit = this._cardNameCache.get(sid);
    if (hit !== undefined) return hit;
    let out = sid;
    const direct = this.text.get(sid);
    if (direct && direct !== "None") {
      out = direct.replaceAll("\u200b", "");
    } else {
      const stripped = sid.startsWith("card@name@") ? sid.slice("card@name@".length) : sid;
      const base = stripped.replace(/(_rsp\d+|_pot)?(_lbk)?$/, "");
      const keys = (base && base !== stripped) ? [stripped, base] : [stripped];
      for (const k of keys) {
        const row = this.get("card", k);
        const nm = row && row.name && row.name !== "none" ? this.text.get(row.name) : "";
        if (nm && nm !== "None") {
          out = nm.replaceAll("\u200b", "");
          break;
        }
      }
    }
    if (this._cardNameCache.size < 8192) this._cardNameCache.set(sid, out);
    return out;
  }

  getKrText(key) {
    if (key == null) return "";
    const s = String(key);
    return this.text.get(s) ?? this.text.get(s.toLowerCase()) ?? s;
  }

  getInfoCheat() { return undefined; }
}

const WASM_ONESHOT_THRESHOLD = 2 * 1024 * 1024;
const WASM_MAX_RETAINED_MEM = 32 * 1024 * 1024;

export class WasmDecoder {
  constructor(instance, wasmMod = null) {
    this._wasmMod = wasmMod instanceof WebAssembly.Module ? wasmMod : null;
    this.exp = instance.exports;
    this.mem = instance.exports.memory;
  }

  _resetIfBloated() {
    if (this._wasmMod && this.mem.buffer.byteLength > WASM_MAX_RETAINED_MEM) {
      const fresh = new WebAssembly.Instance(this._wasmMod, {});
      this.exp = fresh.exports;
      this.mem = fresh.exports.memory;
    }
  }

  _write(bytes, exp = this.exp, mem = this.mem) {
    const ptr = exp.alloc(bytes.length) >>> 0;
    new Uint8Array(mem.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }

  _readOut(exp = this.exp, mem = this.mem) {
    const ptr = exp.out_ptr() >>> 0;
    const len = exp.out_len() >>> 0;
    const out = new Uint8Array(len);
    out.set(new Uint8Array(mem.buffer, ptr, len));
    if (exp.clear_out) exp.clear_out();
    return out;
  }

  zstdDecompress(bytes) {
    if (this._wasmMod && bytes.byteLength >= WASM_ONESHOT_THRESHOLD) {
      // Disposable one-shot instance avoids retaining ~178 MB WASM linear memory after decompressing main.jbin / text.db
      const inst = new WebAssembly.Instance(this._wasmMod, {});
      const exp = inst.exports;
      const mem = exp.memory;
      const ptr = this._write(bytes, exp, mem);
      let rc;
      try { rc = exp.zstd_decompress(ptr, bytes.length); }
      finally { exp.dealloc(ptr, bytes.length); }
      if (rc < 0) throw new Error("zstd_decompress failed: " + dec.decode(this._readOut(exp, mem)));
      return this._readOut(exp, mem);
    }
    const ptr = this._write(bytes);
    let rc;
    try { rc = this.exp.zstd_decompress(ptr, bytes.length); }
    finally { this.exp.dealloc(ptr, bytes.length); }
    if (rc < 0) {
      const errMsg = dec.decode(this._readOut());
      this._resetIfBloated();
      throw new Error("zstd_decompress failed: " + errMsg);
    }
    const out = this._readOut();
    this._resetIfBloated();
    return out;
  }

  decodeJscIR(bytes) {
    const ptr = this._write(bytes);
    let rc;
    try { rc = this.exp.decode_jsc_ir(ptr, bytes.length); }
    finally { this.exp.dealloc(ptr, bytes.length); }
    if (rc < 0) {
      const errMsg = dec.decode(this._readOut());
      this._resetIfBloated();
      throw new Error("decode_jsc_ir failed: " + errMsg);
    }
    const str = dec.decode(this._readOut());
    this._resetIfBloated();
    return JSON.parse(str);
  }
}

/**
 * Derive the PLPcK XOR master key from `manifest.ssra` DB files and prepare either:
 *   - Lazy synchronous loading via `FileReaderSync` (Web Worker path, zero startup penalty), or
 *   - Eager async loading (Node.js / non-FileReaderSync environments).
 */
export async function loadAllDbTables(archive, emitProgress = () => {}, shared = null) {
  let masterKey = shared?.masterKey || null;
  let probedEntry = null;
  if (!masterKey) {
    // Prefer the smallest db/*.db >= 128 KB (matching deriveKey's 128 KB sample) to avoid
    // reading 23.8 MB text.db twice on boot; validate with full parseTable() so a partial key never passes.
    const bigCandidates = [];
    const smallCandidates = [];
    for (const p of archive.entries.keys()) {
      if (!p.startsWith("db/") || !p.endsWith(".db")) continue;
      const e = archive.entries.get(p);
      if (e.length >= 131072) bigCandidates.push([p, e.length]);
      else if (e.length > 32768) smallCandidates.push([p, e.length]);
    }
    bigCandidates.sort((a, b) => a[1] - b[1]);
    smallCandidates.sort((a, b) => b[1] - a[1]);
    const dbCandidates = [...bigCandidates.slice(0, 12), ...smallCandidates.slice(0, 8)];
    if (archive.has("text/en/text.db")) dbCandidates.push(["text/en/text.db", 0]);
    for (const [p] of dbCandidates) {
      const raw = await archive.read(p);
      if (isAlias(raw)) continue;
      try {
        const k = deriveKey(raw);
        const parsed = parseTable(raw, k);
        if (!parsed.columns.length) continue;
        masterKey = k;
        if (p.startsWith("db/") && p.endsWith(".db")) {
          probedEntry = [p.slice(3, -3), parsed];
        }
        break;
      } catch {
        // Expected while probing candidate DB files for a valid PLPcK table
      }
    }
    if (!masterKey) {
      throw new Error("Could not read local DB tables — verify this is an unmodified CZN gameres folder.");
    }
  }

  const rawStore = shared?.rawStore || new RawPlpckStore(archive, masterKey);
  if (probedEntry && !rawStore.has(probedEntry[0])) {
    rawStore._entries.set(probedEntry[0], { kind: "table", columns: probedEntry[1].columns, rows: probedEntry[1].rows });
  }
  const parsedTableCache = new Map();
  const coerceTableInto = ({ columns, rows }, obj) => {
    const idIdx = columns.indexOf("id");
    const noUseIdx = columns.indexOf("no_use");
    const mk = _getRowFactory(columns);
    for (let i = 0; i < rows.length; i++) {
      const rowVals = rows[i];
      if (noUseIdx >= 0 && rowVals[noUseIdx] === "YES") continue;
      const r = mk ? mk(rowVals, _coerceCell) : coerceRow(columns, rowVals);
      const key = idIdx >= 0 ? String(rowVals[idIdx]) : String(i);
      obj[key] = r;
    }
    return obj;
  };

  const topNames = [];
  for (const p of archive.entries.keys()) {
    if (!p.startsWith("db/") || !p.endsWith(".db")) continue;
    const name = p.slice(3, -3);
    if (!name.includes("@") && !name.includes("/")) topNames.push(name);
  }
  topNames.sort();

  const tablesMap = new Map();
  let loadTableSync = null;

  if (archive.canReadSync) {
    const mergeIntoSync = (name, dst) => {
      const cached = parsedTableCache.get(name);
      if (cached !== undefined) {
        if (cached) Object.assign(dst, cached);
        return;
      }
      const rec = rawStore.getSync(name);
      if (!rec || rec.kind === "error") return;
      if (rec.kind === "alias") {
        for (const [mName] of rec.members) mergeIntoSync(mName, dst);
      } else {
        coerceTableInto(rec, dst);
      }
    };
    loadTableSync = (name) => {
      if (parsedTableCache.has(name)) return parsedTableCache.get(name);
      const rec = rawStore.getSync(name);
      if (!rec || rec.kind === "error") {
        parsedTableCache.set(name, null);
        return null;
      }
      const obj = {};
      if (rec.kind === "alias") {
        for (const [mName] of rec.members) mergeIntoSync(mName, obj);
      } else {
        coerceTableInto(rec, obj);
      }
      parsedTableCache.set(name, obj);
      return obj;
    };
    emitProgress("gamecore_db", `Indexed ${topNames.length} gamecore DB tables (on-demand sync)…`);
  } else {
    async function mergeIntoAsync(name, dst) {
      const cached = parsedTableCache.get(name);
      if (cached !== undefined) {
        if (cached) Object.assign(dst, cached);
        return;
      }
      const rec = await rawStore.getAsync(name);
      if (!rec || rec.kind === "error") return;
      if (rec.kind === "alias") {
        for (const [mName] of rec.members) await mergeIntoAsync(mName, dst);
      } else {
        coerceTableInto(rec, dst);
      }
    }
    async function loadSingle(name) {
      if (parsedTableCache.has(name)) return parsedTableCache.get(name);
      const rec = await rawStore.getAsync(name);
      if (!rec || rec.kind === "error") {
        parsedTableCache.set(name, null);
        return null;
      }
      const obj = {};
      if (rec.kind === "alias") {
        for (const [mName] of rec.members) await mergeIntoAsync(mName, obj);
      } else {
        coerceTableInto(rec, obj);
      }
      parsedTableCache.set(name, obj);
      return obj;
    }
    for (let i = 0; i < topNames.length; i++) {
      const name = topNames[i];
      if (i % 100 === 0) emitProgress("gamecore_db", `Loading live gamecore DB tables (${i}/${topNames.length})…`);
      try {
        const tbl = await loadSingle(name);
        if (tbl) tablesMap.set(name, tbl);
      } catch {
        // Expected for non-tabular auxiliary DB files
      }
    }
  }

  let textMap = shared?.textMap instanceof Map ? shared.textMap : new Map();
  if (textMap.size === 0 && archive.has("text/en/text.db")) {
    try {
      const raw = archive.canReadSync ? archive.readSync("text/en/text.db") : await archive.read("text/en/text.db");
      textMap = parseKV(raw, masterKey, "id", "text", true);
    } catch {
      try {
        const raw = archive.canReadSync ? archive.readSync("text/en/text.db") : await archive.read("text/en/text.db");
        textMap = parseKV(raw, null, "id", "text", true);
      } catch {
        // Leave textMap empty if text.db cannot be parsed; callers fall back to raw IDs
      }
    }
  }
  return { tablesMap, textMap, loadTableSync, totalTableCount: topNames.length, masterKey, rawStore };
}

/**
 * Wrap `ClientGameDataStore.getCache` with real server-equivalent caches built lazily
 * from `db` for keys that the client build stubs out to `"[]"`.
 *
 * Supplies:
 *   - `CONDITION_USER` / `CONDITION_USER:default`: sorted JSON array of all `condition.id`
 *     rows whose `condition_type === "CONDITION_USER"`.
 *   - `CARD_R_SPARK_CARD_CHANGE:<card_id>`: JSON array of unique `change_link_card_id`
 *     IDs from `card_r_spark` for `<card_id>`.
 */
export function installServerDataStoreCaches(cdsInst, db) {
  const origGetCache = cdsInst.getCache.bind(cdsInst);
  let conditionUserJson = null;
  let rSparkChangeMap = null;

  const getConditionUserJson = () => {
    if (conditionUserJson !== null) return conditionUserJson;
    const ids = [];
    db.forEachRow("condition", (row) => {
      if (row && row.condition_type === "CONDITION_USER" && row.id) {
        ids.push(String(row.id));
      }
    });
    ids.sort();
    conditionUserJson = JSON.stringify(ids);
    return conditionUserJson;
  };

  const getRSparkChangeJson = (cardId) => {
    if (rSparkChangeMap === null) {
      rSparkChangeMap = new Map();
      db.forEachRow("card_r_spark", (row) => {
        if (!row) return;
        const base = String(row.link_card_id || "").trim();
        const chg = String(row.change_link_card_id || "").trim();
        if (!base || !chg || chg === "none") return;
        let set = rSparkChangeMap.get(base);
        if (!set) { set = new Set(); rSparkChangeMap.set(base, set); }
        set.add(chg);
      });
    }
    const set = rSparkChangeMap.get(cardId);
    return set && set.size ? JSON.stringify([...set].sort()) : null;
  };

  cdsInst.getCache = (key, opts) => {
    const sk = String(key ?? "");
    if (sk === "CONDITION_USER" || sk === "CONDITION_USER:default") {
      return getConditionUserJson();
    }
    if (sk.startsWith("CARD_R_SPARK_CARD_CHANGE:")) {
      const cardId = sk.slice("CARD_R_SPARK_CARD_CHANGE:".length);
      if (cardId && cardId !== "default") {
        const hit = getRSparkChangeJson(cardId);
        if (hit !== null) return hit;
        if (opts && opts.skipError) return undefined;
      }
    }
    try {
      return origGetCache(key, opts);
    } catch (e) {
      if (!sk.includes(":")) return origGetCache(`${sk}:default`, opts);
      throw e;
    }
  };

  return {
    getConditionUserCount: () => JSON.parse(getConditionUserJson()).length,
  };
}
