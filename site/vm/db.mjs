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

import { decryptPlpck, deriveKey, isAlias, parseAlias, parseKV, parseTable } from "./plpck.mjs?v=0.2.6";

const dec = new TextDecoder();

/**
 * Default column values merged when promoting `monster_card` rows into the unified `card`
 * table so `gamecore/` card helpers never hit missing-column undefined lookups.
 */
export const MONSTER_CARD_AS_CARD_DEFAULTS = Object.freeze({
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

const NUM_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function coerceRow(cols, vals) {
  const out = {};
  for (let i = 0; i < cols.length; i++) {
    const k = cols[i];
    const v = vals[i] ?? "";
    if (k === "id") out[k] = String(v);
    else if (NUM_RE.test(v)) out[k] = Number(v);
    else out[k] = v;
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
    this.gFloor = (x) => Math.floor(x + 1e-8);
    if (this.tables.has("card") && this.tables.has("monster_card")) {
      this._mergeMonsterCards(this.tables.get("card"));
    }
  }

  _mergeMonsterCards(card) {
    if (this._mergedMonsterCards || !card) return;
    this._mergedMonsterCards = true;
    const mc = this._ensure("monster_card");
    if (mc) {
      for (const [id, row] of Object.entries(mc)) {
        if (!(id in card)) card[id] = { ...MONSTER_CARD_AS_CARD_DEFAULTS, ...row };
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
    if (table === "card") this._mergeMonsterCards(t);
    return t;
  }

  get totalCount() {
    return Math.max(this._totalTableCount, this.tables.size);
  }

  get(table, id) {
    const t = this._ensure(table);
    return t ? t[String(id)] : undefined;
  }

  forEachRow(table, cb) {
    const t = this._ensure(table);
    if (!t) return;
    for (const row of Object.values(t)) cb(row);
  }

  getAll(table) {
    return this._ensure(table) || {};
  }

  getAllRows(table) {
    const t = this._ensure(table);
    return t ? Object.values(t) : [];
  }

  toArray(s) {
    if (s === null || s === undefined || s === "") return [];
    const key = String(s);
    let c = this._arrCache;
    if (!c) c = this._arrCache = new Map();
    let hit = c.get(key);
    if (hit !== undefined) return hit.slice();
    const cleaned = key.replace(/[\[\]]/g, "");
    const parts = cleaned.split(",");
    hit = (parts.length === 1 && parts[0] === "") ? [] : parts.map((x) => x.trim());
    if (c.size < 4096) c.set(key, hit);
    return hit.slice();
  }

  toArrayNumber(s) {
    if (s === null || s === undefined || s === "") return [];
    const key = String(s);
    let c = this._numArrCache;
    if (!c) c = this._numArrCache = new Map();
    let hit = c.get(key);
    if (hit !== undefined) return hit.slice();
    const cleaned = key.replace(/[\[\]]/g, "");
    const parts = cleaned.split(",");
    hit = (parts.length === 1 && parts[0] === "") ? [] : parts.map((x) => Number(x.trim()));
    if (c.size < 4096) c.set(key, hit);
    return hit.slice();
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

  loadGameDBbyKey(table, prefix) {
    const res = {};
    if (!prefix || prefix === "none") return res;
    let pad = 0;
    while (pad <= 10) {
      if (this.get(table, `${prefix}_${String(1).padStart(pad, "0")}`)) break;
      pad++;
    }
    if (pad > 10) return res;
    for (let n = 1; ; n++) {
      const k = `${prefix}_${String(n).padStart(pad, "0")}`;
      const row = this.get(table, k);
      if (!row) break;
      res[k] = row;
    }
    return res;
  }

  loadGameDBArraybyKey(table, prefix, allowMissing = false) {
    const res = [];
    if (!prefix || prefix === "none") return res;
    let pad = 0;
    while (pad <= 10) {
      if (this.get(table, `${prefix}_${String(1).padStart(pad, "0")}`)) break;
      pad++;
    }
    if (pad > 10) {
      if (allowMissing) return res;
      throw new Error(`err:first_res_not_found_with_key:${prefix}:in_${table}`);
    }
    for (let n = 1; ; n++) {
      const row = this.get(table, `${prefix}_${String(n).padStart(pad, "0")}`);
      if (!row) break;
      res.push(row);
    }
    return res;
  }

  getCardNameText(id) {
    const sid = String(id || "");
    if (!sid || sid === "none") return sid;
    const direct = this.text.get(sid);
    if (direct && direct !== "None") return direct.replaceAll("\u200b", "");
    const stripped = sid.startsWith("card@name@") ? sid.slice("card@name@".length) : sid;
    const base = stripped.replace(/(_rsp\d+|_pot)?(_lbk)?$/, "");
    const keys = (base && base !== stripped) ? [stripped, base] : [stripped];
    for (const k of keys) {
      const row = this.get("card", k);
      const nm = row && row.name && row.name !== "none" ? this.text.get(row.name) : "";
      if (nm && nm !== "None") return nm.replaceAll("\u200b", "");
    }
    return sid;
  }

  getInfoCheat() { return undefined; }
}

export class WasmDecoder {
  constructor(instance) {
    this.exp = instance.exports;
    this.mem = instance.exports.memory;
  }

  _write(bytes) {
    const ptr = this.exp.alloc(bytes.length) >>> 0;
    new Uint8Array(this.mem.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }

  _readOut() {
    const ptr = this.exp.out_ptr() >>> 0;
    const len = this.exp.out_len() >>> 0;
    const out = new Uint8Array(len);
    out.set(new Uint8Array(this.mem.buffer, ptr, len));
    if (this.exp.clear_out) this.exp.clear_out();
    return out;
  }

  zstdDecompress(bytes) {
    const ptr = this._write(bytes);
    let rc;
    try { rc = this.exp.zstd_decompress(ptr, bytes.length); }
    finally { this.exp.dealloc(ptr, bytes.length); }
    if (rc < 0) throw new Error("zstd_decompress failed: " + dec.decode(this._readOut()));
    return this._readOut();
  }

  decodeJscIR(bytes) {
    const ptr = this._write(bytes);
    let rc;
    try { rc = this.exp.decode_jsc_ir(ptr, bytes.length); }
    finally { this.exp.dealloc(ptr, bytes.length); }
    if (rc < 0) throw new Error("decode_jsc_ir failed: " + dec.decode(this._readOut()));
    return JSON.parse(dec.decode(this._readOut()));
  }
}

/**
 * Derive the PLPcK XOR master key from `manifest.ssra` DB files and prepare either:
 *   - Lazy synchronous loading via `FileReaderSync` (Web Worker path, zero startup penalty), or
 *   - Eager async loading (Node.js / non-FileReaderSync environments).
 */
export async function loadAllDbTables(archive, emitProgress = () => {}) {
  let masterKey = null;
  const dbCandidates = [];
  for (const [p, e] of archive.entries) {
    if ((p.startsWith("db/") || p === "text/en/text.db") && p.endsWith(".db") && e.length > 32768) {
      dbCandidates.push([p, e.length]);
    }
  }
  dbCandidates.sort((a, b) => b[1] - a[1]);
  for (const [p] of dbCandidates.slice(0, 12)) {
    const raw = await archive.read(p);
    if (isAlias(raw)) continue;
    try {
      const k = deriveKey(raw);
      decryptPlpck(raw, k);
      masterKey = k;
      break;
    } catch {
      // Expected while probing candidate DB files for a valid PLPcK header
    }
  }
  if (!masterKey) {
    throw new Error("Could not read local DB tables — verify this is an unmodified CZN gameres folder.");
  }

  const parsedTableCache = new Map();
  const parseRawTable = (raw) => {
    const { columns, rows } = parseTable(raw, masterKey);
    const idIdx = columns.indexOf("id");
    const noUseIdx = columns.indexOf("no_use");
    const obj = {};
    for (let i = 0; i < rows.length; i++) {
      if (noUseIdx >= 0 && rows[i][noUseIdx] === "YES") continue;
      const r = coerceRow(columns, rows[i]);
      const key = idIdx >= 0 ? String(rows[i][idIdx]) : String(i);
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
    loadTableSync = (name) => {
      if (parsedTableCache.has(name)) return parsedTableCache.get(name);
      const p = `db/${name}.db`;
      if (!archive.has(p)) { parsedTableCache.set(name, null); return null; }
      const raw = archive.readSync(p);
      if (isAlias(raw)) {
        const { members } = parseAlias(raw);
        const merged = {};
        for (const [mName] of members) {
          const sub = loadTableSync(mName);
          if (sub) Object.assign(merged, sub);
        }
        parsedTableCache.set(name, merged);
        return merged;
      }
      const obj = parseRawTable(raw);
      parsedTableCache.set(name, obj);
      return obj;
    };
    emitProgress("gamecore_db", `Indexed ${topNames.length} gamecore DB tables (on-demand sync)…`);
  } else {
    async function loadSingle(name) {
      if (parsedTableCache.has(name)) return parsedTableCache.get(name);
      const p = `db/${name}.db`;
      if (!archive.has(p)) { parsedTableCache.set(name, null); return null; }
      const raw = await archive.read(p);
      if (isAlias(raw)) {
        const { members } = parseAlias(raw);
        const merged = {};
        for (const [mName] of members) {
          const sub = await loadSingle(mName);
          if (sub) Object.assign(merged, sub);
        }
        parsedTableCache.set(name, merged);
        return merged;
      }
      const obj = parseRawTable(raw);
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

  let textMap = new Map();
  if (archive.has("text/en/text.db")) {
    try {
      const raw = archive.canReadSync ? archive.readSync("text/en/text.db") : await archive.read("text/en/text.db");
      textMap = parseKV(raw, masterKey, "id", "text");
    } catch {
      try {
        const raw = archive.canReadSync ? archive.readSync("text/en/text.db") : await archive.read("text/en/text.db");
        textMap = parseKV(raw, null, "id", "text");
      } catch {
        // Leave textMap empty if text.db cannot be parsed; callers fall back to raw IDs
      }
    }
  }
  return { tablesMap, textMap, loadTableSync, totalTableCount: topNames.length, masterKey };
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
