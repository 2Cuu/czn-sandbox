/**
 * gamecore_bridge.mjs — Live `gamecore/` VM bridge for the full animated CZN web UI.
 *
 * Uses the verified SSRA + PLPcK + WASM V8 12.4 bytecode decoder + GamecoreVM pipeline
 * to execute real `gamecore/` bytecode straight from the user's locally selected
 * `manifest.ssra` + `chunks/*.ssrc` (zero hosted game code/data), and maps live `wt.battle`
 * state + `res.battle_info.action_blocks` into the JSON schema & animation log stream
 * expected by the Rigby2D WebGL / FX / Audio frontend.
 *
 * Companion ES modules:
 *   - `./db.mjs`           — `BrowserGameResDB`, `WasmDecoder`, `loadAllDbTables`, `installServerDataStoreCaches`
 *   - `./action_types.mjs` — 170-entry `BATTLE_ACTION_CATALOG` & `consumeActionBlocks()`
 *   - `./replay.mjs`       — `runReplaySummary()` deterministic Compare engine
 */

import { SSRAArchive } from "./ssra.mjs?v=0.2.9";
import { decryptPlpck, readBlobs } from "./plpck.mjs?v=0.2.9";
import { GamecoreVM, fastClone } from "./vm.mjs?v=0.2.9";
import { BrowserGameResDB, WasmDecoder, installServerDataStoreCaches, loadAllDbTables } from "./db.mjs?v=0.2.9";
import { consumeActionBlocks } from "./action_types.mjs?v=0.2.9";
import { runReplaySummary } from "./replay.mjs?v=0.2.9";
import { lst, round2, round4 } from "./catalog.mjs?v=0.2.9";

const _COND_STACK_KEYS = [["v", "stack_value0", "stack_value1"], ["c", "stack_count0", "stack_count1"]];
function _collectCondStacks(se, ei, stackMap, out) {
  for (const [pfx, k0, k1] of _COND_STACK_KEYS) {
    for (let ji = 0; ji < 2; ji++) {
      const sid = se[ji === 0 ? k0 : k1];
      if (sid != null && stackMap[sid]) {
        if (!out) out = {};
        out[`${pfx}_${ei}_${ji}`] = Math.max(0, Math.round(Number(stackMap[sid].stack || 0)));
      }
    }
  }
  return out;
}

const _EGO_INFO = (() => {
  const defs = [
    [["RED", "EGO_RED", "PASSION", "EGO_PASSION", "EGO_LOVE"], { gc: "EGO_LOVE", ego: "RED", name: "Passion", res: "ego_love" }],
    [["GREEN", "EGO_GREEN", "ORDER", "EGO_ORDER", "EGO_NORMS"], { gc: "EGO_NORMS", ego: "GREEN", name: "Order", res: "ego_norms" }],
    [["BLUE", "EGO_BLUE", "JUSTICE", "EGO_JUSTICE", "EGO_NARCISSISM"], { gc: "EGO_NARCISSISM", ego: "BLUE", name: "Justice", res: "ego_narcissism" }],
    [["ORANGE", "EGO_ORANGE", "INSTINCT", "EGO_INSTINCT"], { gc: "EGO_INSTINCT", ego: "ORANGE", name: "Instinct", res: "ego_instinct" }],
    [["PURPLE", "EGO_PURPLE", "VOID", "EGO_VOID", "EGO_CREED"], { gc: "EGO_CREED", ego: "PURPLE", name: "Void", res: "ego_creed" }],
    [["ALL", "EGO_ALL"], { gc: "EGO_ALL", ego: "EGO_ALL", name: "All", res: "ego_all" }],
  ];
  const map = Object.create(null);
  for (const [keys, info] of defs) for (const k of keys) map[k] = info;
  return map;
})();

function _isTakeOpt(sk, er) {
  const opts = Array.isArray(sk?.eff_opts) ? sk.eff_opts : lst(er?.eff_opt);
  return opts.some((o) => {
    const k = String(o).toLowerCase();
    return k === "take" || k === "skill_eff_opt_take";
  });
}

function _normEgoStr(raw) {
  const k = String(raw || "").trim().toUpperCase();
  if (!k || k === "NONE") return "";
  return k.startsWith("EGO_") ? k.slice(4) : k;
}

function _foldPassiveMod(acc, signRaw, val, take, forceFinal = false, meta = null) {
  if (!Number.isFinite(val)) return;
  let sg = String(signRaw || "MATHSIGN_ADD_HUND_MULTIPLY_PCT").trim().toUpperCase();
  if (sg.startsWith("MATHSIGN_")) sg = sg.slice(9);
  const isFinal = forceFinal || sg.startsWith("FINAL_");
  if (sg.startsWith("FINAL_")) sg = sg.slice(6);
  if (sg === "FIX" || sg === "FIX_HIGH" || sg === "FIX_LOW" || sg === "SET") {
    acc.fix = val;
    if (meta && acc.entries) acc.entries.push({ ...meta, kind: "fix", value: round2(val), sign: sg, is_final: isFinal });
    return;
  }
  if (sg === "ADD" || sg === "NONE") {
    acc.plus += val;
    if (meta && acc.entries) acc.entries.push({ ...meta, kind: "add", value: round2(val), is_final: isFinal });
    return;
  }
  if (sg === "SUBTRACT") {
    acc.plus -= val;
    if (meta && acc.entries) acc.entries.push({ ...meta, kind: "add", value: round2(-val), is_final: isFinal });
    return;
  }
  let m = null;
  if (sg === "MULTIPLY") m = val;
  else if (sg === "MULTIPLY_PCT") m = val / 100;
  else if (sg === "ADD_HUND_MULTIPLY_PCT") m = (100 + val) / 100;
  else if (sg === "SUBTRACT_HUND_MULTIPLY_PCT") m = (100 - val) / 100;
  if (m == null || !Number.isFinite(m) || Math.abs(m - 1) < 1e-6) return;
  let bucket = "base";
  if (m < 1) acc.dec *= m;
  else if (isFinal || take) { acc.final += (m - 1); bucket = "final"; }
  else acc.multi += (m - 1);
  if (meta && acc.entries) acc.entries.push({ ...meta, kind: "mult", mult: round4(m), value: round2(val), is_final: isFinal, bucket });
}

export const EXPECTED_GAMECORE_BUILD = 210;
const MAX_DIAG_ENTRIES = 64;

export class GamecoreBridge {
  constructor(opts = {}) {
    this.debug = Boolean(opts.debug);
    this.ready = false;
    this.build = 0;
    this.expectedBuild = EXPECTED_GAMECORE_BUILD;
    this.buildMismatch = false;
    this._diag = {
      unknownActions: {},
      warnings: [],
      skippedCards: [],
      buildWarning: null,
      conditionUserStacks: 0,
    };
    this.wasm = null;
    this.archive = null;
    this.db = null;
    this.text = new Map();
    this.jbinBlobs = null;
    this.irCache = new Map();
    this.vm = null;
    this.mods = null;

    // Active battle state
    this.wt = null;
    this.uctx = null;
    this.spec = null;
    this.logGen = 1;
    this.log = [];
    this.actionHistory = [];
    this.redoStack = [];
    this._undoStack = [];
    this._undoMax = 80;
    this._fsoRawHpDmg = 0;
    this._previewCache = new Map();
    this._previewCacheKey = "";
    this.pendingAction = null;
    this.lastInterruptBlock = null;
    this.critMode = "random";
    this.immortal = false;
    this._critState = { depth: 0, mode: "random", isPre: false, isEnemyHit: true, recordProbs: false, suppressed: 0, calcStack: [], probByActionId: new Map() };
    this.totalActionBlocks = 0;
    this.result = null;
    this.waveIdx = 0;
    this.damageTakenByMon = new Map();
    this.lastPlayedCardName = "";
    this.lastMonsterCardName = "";
    this._csNameCache = new Map();
    this._nextTrigTag = 0;
    this._trigTag = null;
    this._trigTimingOnly = false;
    this._trigCardName = "";
    this.totals = { dealt: 0, taken: 0, by_card: {}, by_member: {}, by_turn: {}, hits: 0, crits: 0, per_turn_avg: 0 };

    // Bidirectional unit ID maps between UI uids ("c0", "m0") and VM numeric IDs (1..N, 11..N)
    this.charVmToUi = new Map();
    this.charUiToVm = new Map();
    this.charResToUi = new Map();
    this.charResToVm = new Map();
    this.monVmToUi = new Map();
    this.monUiToVm = new Map();
    this.memberSpecByVm = new Map();
    this.monSpecByVm = new Map();
    this._monVisualByVm = new Map();
  }

  async init(files, emitProgress = () => {}, assetBaseUrl = null, preloaded = null) {
    if (this.ready) return this.info();
    const base = assetBaseUrl || new URL("./", import.meta.url).href;
    const tag = (preloaded && preloaded.buildTag) || "0.2.9";
    const qv = tag ? `?v=${encodeURIComponent(tag)}` : "";

    emitProgress("gamecore_wasm", "Loading WebAssembly runtime…");
    const [wasmBuf, roTable] = await Promise.all([
      preloaded && preloaded.wasmBuf
        ? Promise.resolve(preloaded.wasmBuf)
        : fetch(new URL("czn_decoder.wasm" + qv, base)).then((r) => {
            if (!r.ok) throw new Error(`czn_decoder.wasm HTTP ${r.status}`);
            return r.arrayBuffer();
          }),
      preloaded && preloaded.roTable
        ? Promise.resolve(preloaded.roTable)
        : fetch(new URL("ro_table.json" + qv, base)).then((r) => {
            if (!r.ok) throw new Error(`ro_table.json HTTP ${r.status}`);
            return r.json();
          }),
    ]);
    const { instance } = await WebAssembly.instantiate(wasmBuf, {});
    this.wasm = new WasmDecoder(instance);

    // Locate manifest.ssra + chunks/*.ssrc from worker's [{name, data: Blob}] or File[]
    let manifestBlob = null;
    const chunkFiles = [];
    for (const f of files) {
      const blob = f.data || f;
      const rawName = (f.name || f.webkitRelativePath || blob.name || "").replace(/\\/g, "/");
      const baseName = rawName.split("/").pop();
      const baseLower = baseName.toLowerCase();
      if (baseLower === "manifest.ssra") {
        manifestBlob = blob;
      } else if (baseLower.endsWith(".ssrc")) {
        // SSRAArchive expects objects with `.name` and `.slice()`
        chunkFiles.push(blob.name === baseName ? blob : {
          name: baseName,
          size: blob.size,
          slice: (s, e) => blob.slice(s, e),
          arrayBuffer: () => blob.arrayBuffer(),
        });
      }
    }
    if (!manifestBlob) throw new Error("manifest.ssra not found in selected folder");

    emitProgress("gamecore_ssra", `Indexing local archive (${chunkFiles.length} chunks)…`);
    const manifestBytes = new Uint8Array(await manifestBlob.arrayBuffer());
    const archive = new SSRAArchive({
      manifestBytes,
      chunkFiles,
      zstdDecompress: (b) => this.wasm.zstdDecompress(b),
    });
    this.archive = archive;
    this.build = Number(archive.build || 0);
    this.buildMismatch = this.build > 0 && this.build !== EXPECTED_GAMECORE_BUILD;
    this._diag.buildWarning = this.buildMismatch
      ? `Detected game build ${this.build}, expected Build ${EXPECTED_GAMECORE_BUILD}. This version of CZN Sandbox targets Build ${EXPECTED_GAMECORE_BUILD}; if loading fails or behavior looks wrong, check for an updated build.`
      : null;
    if (this.buildMismatch) {
      this._recordWarning("build_mismatch", this._diag.buildWarning);
    }

    emitProgress("gamecore_jbin", "Reading local simulation package…");
    let jbinRaw = null;
    let jbinArch = "x86_64";
    let lastJbinErr = null;
    for (const [arch, jpath] of [["x86_64", "bin/x86_64/main.jbin"], ["arm64", "bin/arm64/main.jbin"]]) {
      if (!archive.has(jpath)) continue;
      try {
        jbinRaw = await archive.read(jpath);
        jbinArch = arch;
        break;
      } catch (e) {
        lastJbinErr = e;
      }
    }
    if (!jbinRaw) {
      throw new Error(
        `Missing main.jbin chunk (bin/x86_64 or bin/arm64) in gameres (build ${this.build || "unknown"}). ` +
        `Make sure you selected a complete PC or Android gameres folder.` +
        (lastJbinErr ? ` (${lastJbinErr.message})` : "")
      );
    }
    this.jbinArch = jbinArch;
    const jbinPlain = decryptPlpck(jbinRaw);
    this.jbinBlobs = readBlobs(jbinPlain);
    this.irCache = new Map();

    // Load DB tables + English text from manifest.ssra (lazy synchronous via FileReaderSync in Web Worker)
    const { tablesMap, textMap, loadTableSync, totalTableCount, masterKey } = await loadAllDbTables(archive, emitProgress);
    this.masterKey = masterKey;
    this.text = textMap;
    const gameResDB = new BrowserGameResDB(tablesMap, textMap, loadTableSync, totalTableCount);
    this.db = gameResDB;

    emitProgress("gamecore_vm", `Initializing Build ${this.build} local engine…`);
    function ContentError(uctx, msg, extra) {
      const e = new Error(`[ContentError] ${msg ?? uctx}`);
      e.code = msg ?? uctx;
      e.extra = extra;
      return e;
    }
    function ResourceError(uctx, msg, extra) {
      const e = new Error(`[ResourceError] ${msg ?? uctx}`);
      e.code = msg ?? uctx;
      e.extra = extra;
      return e;
    }
    const formatVmArgs = (a) => a.map((x) => (typeof x === "string" ? x : String(x))).join(" ").slice(0, 240);
    const logger = {
      log: (...a) => { if (this.debug) console.log("[gamecore]", ...a); },
      info: (...a) => { if (this.debug) console.info("[gamecore]", ...a); },
      debug: (...a) => { if (this.debug) console.debug("[gamecore]", ...a); },
      warn: (...a) => { this._recordWarning("gamecore.warn", formatVmArgs(a)); },
      error: (...a) => { this._recordWarning("gamecore.error", formatVmArgs(a)); },
      group() {}, groupEnd() {},
    };
    // Sandboxed console injected into VM globals to silence native `[deno-gamecore]` battle-log
    // stdout spam unless `this.debug === true` (significant speedup in Compare & fuzzer runs).
    const vmConsole = {
      log: (...a) => { if (this.debug) console.log(...a); },
      info: (...a) => { if (this.debug) console.info(...a); },
      debug: (...a) => { if (this.debug) console.debug(...a); },
      warn: (...a) => { this._recordWarning("vm.console.warn", formatVmArgs(a)); },
      error: (...a) => { this._recordWarning("vm.console.error", formatVmArgs(a)); },
      trace: (...a) => { if (this.debug) console.trace(...a); },
      group() {}, groupEnd() {}, time() {}, timeEnd() {},
    };

    const loadIR = (normPath) => {
      if (this.irCache.has(normPath)) return this.irCache.get(normPath);
      const bytes = this.jbinBlobs.get(normPath);
      if (!bytes) throw new Error(`Module not in main.jbin: ${normPath}`);
      let ir;
      try {
        ir = this.wasm.decodeJscIR(bytes);
      } catch (err) {
        const bInfo = this.build ? ` (game build ${this.build}, decoder expects Build ${EXPECTED_GAMECORE_BUILD})` : "";
        throw new Error(`Failed to decode V8 bytecode for ${normPath}${bInfo}: ${err?.message || err}`);
      }
      this.irCache.set(normPath, ir);
      return ir;
    };

    const vm = new GamecoreVM({
      loadIR,
      roTable,
      roOffset: jbinArch === "arm64" ? 8 : 0,
      globals: { ContentError, ResourceError, GameResDB: gameResDB, GameConstants: null, logger, console: vmConsole, structuredClone: fastClone },
      virtualModules: {
        "data/resdb.js": { GameResDB: gameResDB, default: gameResDB },
      },
    });

    const gm = vm.importModule("gamecore/foundation/game_math.js");
    gameResDB.gFloor = gm.floor;

    const { GameConstants: gcInst } = vm.importModule("gamecore/contents/game_constants.js");
    vm.globals.GameConstants = gcInst;
    gcInst.loadConstants();

    const { ClientGameDataStore: cdsInst } = vm.importModule("data/client_game_data_store.js");
    await cdsInst.init();
    const cacheMeta = installServerDataStoreCaches(cdsInst, gameResDB);
    this._diag.conditionUserStacks = cacheMeta.getConditionUserCount();
    const { setupGameDataStore } = vm.importModule("gamecore/contents/game_data_store.js");
    setupGameDataStore(cdsInst);

    const { DenoUserContext } = vm.importModule("gamecore/deno/user_context.js");
    const { BattleWorktable, BattleInfoDataHelper } = vm.importModule("gamecore/contents/battle_worktable.js");
    const { BattleProc } = vm.importModule("gamecore/contents/battle_proc.js");
    const { BattleStateProc } = vm.importModule("gamecore/contents/battle_state_proc.js");
    const { BattleCardProc } = vm.importModule("gamecore/contents/battle_card_proc.js");
    const { CardProc } = vm.importModule("gamecore/battle/card_proc.js");
    if (CardProc) {
      // Native `gamecore` hook checked in BattleProc.handleBattleEnd: skips redundant ~19x
      // getCardPreview() simulations computed solely for unused card.outline hints.
      // Preserves exact RNG seed, combat state, cleanupPendingRemovals, and action_blocks.
      CardProc.deferPreview = () => true;
    }
    this._CardProc = CardProc || null;
    this._skipCardDisplay = false;
    this._leanClientData = false;
    if (typeof CardProc?.getCreatedCardDisplay === "function") {
      const origGetCreatedCardDisplay = CardProc.getCreatedCardDisplay;
      CardProc.getCreatedCardDisplay = (...args) => {
        if (this._skipCardDisplay) return undefined;
        return origGetCreatedCardDisplay.apply(CardProc, args);
      };
    }
    if (typeof BattleInfoDataHelper?.createClientData === "function") {
      const origCreateClientData = BattleInfoDataHelper.createClientData;
      BattleInfoDataHelper.createClientData = (...args) => {
        if (this._leanClientData) {
          const b = args[1];
          return Promise.resolve({
            action_blocks: Array.isArray(b?.action_blocks) ? fastClone(b.action_blocks) : [],
          });
        }
        return origCreateClientData.apply(BattleInfoDataHelper, args);
      };
    }
    const { RandomProvider } = vm.importModule("gamecore/foundation/random_provider.js");
    const { SkillEffectProc } = vm.importModule("gamecore/contents/skill_effect_proc.js");
    const { StressProc } = vm.importModule("gamecore/contents/stress_proc.js") || {};
    if (RandomProvider?.prototype && SkillEffectProc?.prototype) {
      const critState = this._critState;
      const DMG_TYPES = new Set([
        "action_damage", "action_damage_auto", "action_crit_damage",
        "action_overkill_damage", "action_fatal_attack", "action_fatal_auto_attack",
      ]);
      const wrapSuppress = (obj, method) => {
        const orig = obj?.[method];
        if (typeof orig !== "function" || orig.__cznCritWrapped) return;
        const wrapped = function(...args) {
          critState.suppressed++;
          try { return orig.apply(this, args); }
          finally { critState.suppressed--; }
        };
        wrapped.__cznCritWrapped = true;
        obj[method] = wrapped;
      };
      wrapSuppress(StressProc, "procDamageStressAction");
      wrapSuppress(StressProc, "procTurnStartStressAction");
      wrapSuppress(BattleCardProc, "pickThreeRSparkCandidates");
      wrapSuppress(BattleWorktable?.prototype, "checkLead");
      const origCalc = SkillEffectProc.prototype.procDamageCalculate;
      if (typeof origCalc === "function" && !origCalc.__cznCritWrapped) {
        const wrappedCalc = function(...args) {
          const prevPre = critState.isPre;
          const prevEnemy = critState.isEnemyHit;
          const opts = args[0] && typeof args[0] === "object" ? args[0] : null;
          const wtArg = opts?.worktable || null;
          const isPre = prevPre || Boolean(opts && opts.is_pre);
          let isEnemy = true;
          if (opts && Array.isArray(opts.targets) && opts.targets.length) {
            const partyId = wtArg?.battle?.char?.id;
            const charIds = new Set((wtArg?.battle?.chars || []).map((c) => Number(c?.id)));
            if (partyId != null) charIds.add(Number(partyId));
            isEnemy = !opts.targets.every((t) => charIds.has(Number(t?.id ?? t)));
          }
          const blocks = critState.recordProbs && !isPre && isEnemy ? wtArg?.battle?.action_blocks : null;
          const startBlkIdx = Array.isArray(blocks) && blocks.length ? blocks.length - 1 : 0;
          const startActIdx = Array.isArray(blocks) && blocks.length
            ? (Array.isArray(blocks[startBlkIdx]?.actions) ? blocks[startBlkIdx].actions.length : 0)
            : 0;
          const frame = { isPre, isEnemy, rolls: [] };
          critState.calcStack.push(frame);
          critState.isPre = isPre;
          critState.isEnemyHit = isEnemy;
          critState.depth++;
          try {
            return origCalc.apply(this, args);
          } finally {
            critState.calcStack.pop();
            critState.depth--;
            critState.isPre = prevPre;
            critState.isEnemyHit = prevEnemy;
            if (critState.recordProbs && !frame.isPre && frame.isEnemy && frame.rolls.length && Array.isArray(blocks)) {
              // procDamageCalculate performs `hits + 1` crit rolls per invocation (trailing roll is unused).
              const hitRolls = frame.rolls.length > 1 ? frame.rolls.slice(0, -1) : frame.rolls;
              let cursor = 0;
              for (let bi = startBlkIdx; bi < blocks.length; bi++) {
                const actsArr = blocks[bi]?.actions;
                if (!Array.isArray(actsArr)) continue;
                const aFrom = bi === startBlkIdx ? startActIdx : 0;
                for (let ai = aFrom; ai < actsArr.length; ai++) {
                  const actObj = actsArr[ai];
                  if (!actObj || actObj.id == null || !DMG_TYPES.has(actObj.type) || !Array.isArray(actObj.action_list)) continue;
                  if (critState.probByActionId.has(actObj.id)) continue;
                  const itemProbs = [];
                  for (let ii = 0; ii < actObj.action_list.length; ii++) {
                    itemProbs.push(hitRolls[Math.min(cursor, hitRolls.length - 1)]);
                    cursor++;
                  }
                  critState.probByActionId.set(actObj.id, itemProbs);
                }
              }
            }
          }
        };
        wrappedCalc.__cznCritWrapped = true;
        SkillEffectProc.prototype.procDamageCalculate = wrappedCalc;
      }
      const origApply = SkillEffectProc.prototype.procDamageApply;
      if (typeof origApply === "function" && !origApply.__cznImmortalWrapped) {
        const bridgeRef = this;
        const wrappedApply = function(opts, ...rest) {
          if (bridgeRef.immortal && opts && typeof opts === "object") {
            const w = opts.worktable;
            if (w && w === bridgeRef.wt && w.battle) {
              const partyId = Number(w.battle.char?.id);
              const tid = Number(opts.target?.id ?? opts.target);
              const chars = w.battle.chars || [];
              const isAlly = (id) => Number.isFinite(id) && (id === partyId || chars.some((c) => Number(c?.id) === id));
              if (isAlly(tid) && !isAlly(Number(opts.caster_id))) {
                return origApply.call(this, { ...opts, eff_value: 0, dmgAdditionals: [] }, ...rest);
              }
            }
          }
          return origApply.call(this, opts, ...rest);
        };
        wrappedApply.__cznImmortalWrapped = true;
        SkillEffectProc.prototype.procDamageApply = wrappedApply;
      }
      const origRandTF = RandomProvider.prototype.randomTFbyProbability;
      if (typeof origRandTF === "function" && !origRandTF.__cznCritWrapped) {
        const wrappedRandTF = function(...args) {
          const top = critState.calcStack.length ? critState.calcStack[critState.calcStack.length - 1] : null;
          if (top && !critState.suppressed) {
            if (critState.recordProbs && !top.isPre && top.isEnemy) {
              const rawPct = Number(args[1]);
              const clamped = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) / 100 : 0;
              top.rolls.push(clamped);
            }
            if (top.isEnemy && (critState.mode === "always" || critState.mode === "never")) {
              // Consume the native RNG roll so shared RANDOM_TYPE_BATTLE draws stay locked to `random` mode.
              origRandTF.apply(this, args);
              return critState.mode === "always";
            }
            if (top.isEnemy && critState.mode === "preview") {
              const rawPct = Number(args[1]);
              return Number.isFinite(rawPct) && rawPct >= 100;
            }
          }
          return origRandTF.apply(this, args);
        };
        wrappedRandTF.__cznCritWrapped = true;
        RandomProvider.prototype.randomTFbyProbability = wrappedRandTF;
      }
    }
    if (BattleProc?.prototype && typeof BattleProc.prototype.initMonsters === "function" && !BattleProc.prototype.initMonsters.__cznWaveHooked) {
      const origInitMonsters = BattleProc.prototype.initMonsters;
      const bridgeRef = this;
      const wrappedInitMonsters = function (...args) {
        const param = args[0];
        const nextWave = Number(param?.wave ?? 0);
        if (param && param.arg_worktable === bridgeRef.wt && nextWave > 0) {
          // Native sweepRetiredMonsters() only retires death | run | changed, leaving defeated
          // previous-wave half_death / keep_half_death monsters (hp <= 0) in wt.battle.monsters.
          // Also return any cards left trapped in CARD_PLACE_MONSTER (place 9) on defeated prior-wave enemies.
          const wtArg = param.arg_worktable;
          const mons = wtArg?.battle?.monsters;
          const hpKey = bridgeRef.mods?.STAT_TYPE?.S_CURRENT_HP;
          if (Array.isArray(mons) && mons.length) {
            let retiredAny = false;
            for (const m of mons) {
              if (!m) continue;
              const mWave = m.wave == null ? -1 : Number(m.wave);
              const hp = Number(hpKey != null ? (m.status?.info?.[hpKey] ?? 0) : 0);
              if (mWave < nextWave && (m.state === "death" || m.state === "run" || m.state === "changed" || hp <= 0)) {
                try { bridgeRef._releaseMonsterHeld(wtArg, m.id); } catch (_) { /* ignore */ }
              }
              if (m.state !== "half_death" && m.state !== "keep_half_death") continue;
              if (mWave < nextWave && hp <= 0) {
                try { wtArg.removeMonsterCsWithCleanup?.(m); } catch (e) {
                  bridgeRef._recordWarning("wave_retire_cs", e?.message || e);
                }
                m.state = "death";
                retiredAny = true;
              }
            }
            // Flush any orphaned deck_info.monster keys whose monster was already swept from an earlier wave.
            const hm = wtArg?.battle?.deck_info?.monster;
            if (hm && typeof hm === "object") {
              const liveIds = new Set(mons.filter(m => m && (m.wave == null ? -1 : Number(m.wave)) >= nextWave).map(m => String(m.id)));
              for (const k of Object.keys(hm)) {
                if (!liveIds.has(String(k)) && Array.isArray(hm[k]) && hm[k].length) {
                  try { bridgeRef._releaseMonsterHeld(wtArg, k); } catch (_) { /* ignore */ }
                }
              }
            }
            if (retiredAny) {
              try { wtArg.cleanupPendingRemovals?.(); } catch (e) {
                bridgeRef._recordWarning("wave_retire_cleanup", e?.message || e);
              }
              try { wtArg.sweepRetiredMonsters?.(); } catch (e) {
                bridgeRef._recordWarning("wave_retire_sweep", e?.message || e);
              }
              try { wtArg.invalidateMonsterIdIndex?.(); } catch (_) { /* ignore */ }
            }
          }
        }
        const res = origInitMonsters.apply(this, args);
        if (param && param.arg_worktable === bridgeRef.wt && nextWave > 0) {
          bridgeRef._syncMonsterUids();
        }
        return res;
      };
      wrappedInitMonsters.__cznWaveHooked = true;
      BattleProc.prototype.initMonsters = wrappedInitMonsters;
    }
    const { STAT_TYPE } = vm.importModule("gamecore/defines.js");
    const battleEnums = vm.importModule("gamecore/battle/battle_enums.js");
    const { CARD_PLACE } = battleEnums;
    const { LogicState } = vm.importModule("gamecore/battle/battle_state_enums.js");
    const { SEED_TYPE } = vm.importModule("gamecore/contents/content_seed_type.js");
    const { CS_ORIGIN } = vm.importModule("gamecore/battle/continue_skill.js");
    const { MATHSIGN } = vm.importModule("gamecore/battle/skill_effect_enums.js");
    const { BattleCustomFinishHelper } = vm.importModule("gamecore/contents/battle_custom_finish_helper.js");
    const { BCF_DEFINE } = vm.importModule("gamecore/battle/battle_custom_finish.js");
    if (BattleCustomFinishHelper && typeof BattleCustomFinishHelper.checkFinish === "function" && !BattleCustomFinishHelper.checkFinish.__cznHalfDeathHooked) {
      const origCheckFinish = BattleCustomFinishHelper.checkFinish;
      const bridgeRef = this;
      const wrappedCheckFinish = function (...args) {
        const wtArg = args[0];
        const bcf = args[1];
        if (
          bcf
          && wtArg === bridgeRef.wt
          && bcf.res_id === BCF_DEFINE.default2
          && !bcf.from_encounter
          && wtArg.battle?.current_state !== LogicState.proc_death_event
        ) {
          const mons = wtArg?.battle?.monsters;
          if (Array.isArray(mons) && mons.length) {
            let hasDownedKeep = false;
            let hasLivingKeep = false;
            for (const m of mons) {
              if (!m || m.state !== "keep_half_death") continue;
              if (Number(m.status?.info?.[STAT_TYPE.S_CURRENT_HP] ?? 0) <= 0) hasDownedKeep = true;
              else hasLivingKeep = true;
            }
            if (hasDownedKeep && !hasLivingKeep) {
              // Native checkFinish() treats UNIT_STATE.keep_half_death (cs02_0042 / cs02_0037,
              // e.g. story/encounter bosses like 3000535_80 Waltraute) as defeated only when
              // bcf.from_encounter is truthy. Guarding on hp <= 0 (with no other keep_half_death
              // monster still at hp > 0) preserves dormant full-HP bosses such as Colossus' face
              // (3000383_*) while letting defeated 0-HP keep_half_death enemies clear multi-wave
              // stages and finish natively via checkBattleStepWave() / REWARD.
              for (const m of mons) bridgeRef._retireDownedKeepHalfDeath(wtArg, m);
              bcf.from_encounter = true;
              try {
                return origCheckFinish.apply(this, args);
              } finally {
                bcf.from_encounter = false;
              }
            }
          }
        }
        return origCheckFinish.apply(this, args);
      };
      wrappedCheckFinish.__cznHalfDeathHooked = true;
      BattleCustomFinishHelper.checkFinish = wrappedCheckFinish;
    }
    const bsp = BattleStateProc;
    if (bsp?.prototype && typeof bsp.prototype.procTimingMonSequence === "function" && !bsp.prototype.procTimingMonSequence.__cznKeepHalfHooked) {
      const origMonSeq = bsp.prototype.procTimingMonSequence;
      const bridgeRef = this;
      const wrappedMonSeq = function (...args) {
        const wtArg = bridgeRef.wt;
        for (const m of wtArg?.battle?.monsters || []) bridgeRef._retireDownedKeepHalfDeath(wtArg, m);
        return origMonSeq.apply(this, args);
      };
      wrappedMonSeq.__cznKeepHalfHooked = true;
      bsp.prototype.procTimingMonSequence = wrappedMonSeq;
    }
    const { MonsterProc } = vm.importModule("gamecore/contents/monster_proc.js");
    const { ContinueSkillProc } = vm.importModule("gamecore/contents/continue_skill_proc.js") || {};
    const { ContentsProc } = vm.importModule("gamecore/contents/contents_proc.js") || {};
    const { EventSystemClass } = vm.importModule("gamecore/contents/event_system.js") || {};
    const { EVENT_TYPE_COND } = vm.importModule("gamecore/battle/cond_event_system.js") || {};
    if (MonsterProc && !MonsterProc.__cznDummyHooked) {
      MonsterProc.__cznDummyHooked = true;
      for (const mName of ["procCard", "procCardPre"]) {
        const orig = MonsterProc[mName];
        if (typeof orig === "function") {
          MonsterProc[mName] = function (...a) {
            const wtArg = a.find((x) => x && x.battle && typeof x.battle === "object");
            if (wtArg?.battle?.__dummy) return undefined;
            return orig.apply(this, a);
          };
        }
      }
    }
    const BATTLE_STEP_TYPE = battleEnums.BATTLE_STEP_TYPE || {
      BATTLE_STEP_WAVE_MODE: "BATTLE_STEP_WAVE_MODE",
      BATTLE_STEP_BOSS_MODE: "BATTLE_STEP_BOSS_MODE",
    };

    this.vm = vm;
    this._maxStress = (typeof StressProc?.getMaxStress === "function" ? Number(StressProc.getMaxStress()) : 50) || 50;
    this.mods = {
      DenoUserContext, BattleWorktable, BattleProc, BattleStateProc, BattleCardProc, SkillEffectProc,
      ContinueSkillProc, ContentsProc, EventSystemClass, EVENT_TYPE_COND,
      BattleCustomFinishHelper, BCF_DEFINE, StressProc,
      STAT_TYPE, CARD_PLACE, TALENT: battleEnums.TALENT || null, LogicState, SEED_TYPE,
      CS_ORIGIN, MATHSIGN, BATTLE_STEP_TYPE,
    };
    this.ready = true;
    emitProgress("gamecore_done", `Build ${this.build} local engine ready (${this.irCache.size} modules loaded)`);
    return this.info();
  }

  _refreshCards(wt = this.wt) {
    if (typeof wt?.checkCards === "function") {
      try { wt.checkCards(); } catch (err) { this._recordWarning("checkCards", err?.message || err); }
    }
  }

  _setCardPlace(wt, cardId, place, ...extra) {
    const bcp = this.mods?.BattleCardProc?.getInstance?.();
    if (typeof bcp?.setCardPlace === "function") {
      bcp.setCardPlace(wt, cardId, place, ...extra);
    } else {
      const card = wt?.battle?.cardMap?.[cardId];
      if (card) card.card_place = place;
    }
  }

  _releaseMonsterHeld(wtArg, monId) {
    const hm = wtArg?.battle?.deck_info?.monster;
    if (!hm || typeof hm !== "object") return 0;
    const key = Array.isArray(hm[monId]) ? monId : (Array.isArray(hm[String(monId)]) ? String(monId) : null);
    if (key === null || !hm[key].length) return 0;
    const cp = this.mods?.CARD_PLACE;
    const cardMap = wtArg.battle.cardMap || {};
    const moved = hm[key].splice(0);
    for (const entry of moved) {
      const cid = (entry && typeof entry === "object") ? entry.id : entry;
      const card = (entry && typeof entry === "object") ? entry : cardMap[cid];
      const talents = Array.isArray(card?.talents) ? card.talents : [];
      const row = card?.res_id ? this.db?.get?.("card", String(card.res_id)) : null;
      const rowTals = row ? (this.db?.toArray?.(row.talent) || []) : [];
      const isExh = talents.includes("TALENT_EXHAUST") || rowTals.includes("TALENT_EXHAUST");
      const dstPlace = isExh ? cp?.CARD_PLACE_EXHAUST : cp?.CARD_PLACE_DISCARD;
      const dstPile = isExh ? wtArg.battle.deck_info.exhaust : wtArg.battle.deck_info.discard;
      if (dstPlace != null) {
        this._setCardPlace(wtArg, cid, dstPlace);
        if (card && card.card_place !== dstPlace) card.card_place = dstPlace;
      }
      if (Array.isArray(dstPile) && !dstPile.includes(entry)) dstPile.push(entry);
    }
    this._refreshCards(wtArg);
    return moved.length;
  }

  _retireDownedKeepHalfDeath(wtArg, m) {
    const hpKey = this.mods?.STAT_TYPE?.S_CURRENT_HP;
    if (!m || m.state !== "keep_half_death" || hpKey == null || Number(m.status?.info?.[hpKey] ?? 0) > 0) return false;
    // Prevent a defeated 0-HP keep_half_death monster (cs02_0042/cs02_0037) from acting
    // alongside a living ally on the same wave, and release any cards it held.
    m.actioned = true;
    if (Number(m.mon_turn ?? -1) > 0) m.mon_turn = -1;
    try { this._releaseMonsterHeld(wtArg, m.id); } catch (_) { /* ignore */ }
    return true;
  }


  _recordUnknownAction(type, action) {
    const key = String(type || "unknown");
    const prev = this._diag.unknownActions[key] || 0;
    this._diag.unknownActions[key] = prev + 1;
    if (prev === 0) {
      const sampleKeys = action && typeof action === "object" ? Object.keys(action).sort().join(",") : "";
      this._recordWarning("unknown_action", `${key} keys=[${sampleKeys}]`);
    }
  }

  _recordWarning(kind, detail) {
    const msg = `[${kind}] ${String(detail || "")}`;
    if (this.debug) console.warn("[gamecore_bridge]", msg);
    if (this._diag.warnings.length >= MAX_DIAG_ENTRIES) {
      this._diag.warnings.shift();
    }
    this._diag.warnings.push(msg);
  }

  info() {
    return {
      ready: this.ready,
      build: this.build,
      expectedBuild: this.expectedBuild,
      buildMismatch: this.buildMismatch,
      buildWarning: this._diag.buildWarning,
      decodedModules: this.irCache.size,
      totalJbinFiles: this.jbinBlobs ? this.jbinBlobs.size : 0,
      dbTables: this.db ? (this.db.totalCount ?? this.db.tables.size) : 0,
      texts: this.text.size,
      totalActionBlocks: this.totalActionBlocks,
      conditionUserStacks: this._diag.conditionUserStacks,
      diagnostics: {
        unknownActions: { ...this._diag.unknownActions },
        skippedCards: [...this._diag.skippedCards],
        warningCount: this._diag.warnings.length,
        recentWarnings: this._diag.warnings.slice(-12),
      },
    };
  }

  tText(key, fallback = "") {
    if (!key) return fallback;
    return this.text.get(String(key)) || fallback || String(key);
  }

  _lookupCleanText(k) {
    if (!k) return "";
    const ks = String(k).trim();
    if (!ks || ks.toLowerCase() === "none" || ks === "CS_NONE") return "";
    const hit = this.text?.get(ks) || this.text?.get(ks.toLowerCase());
    if (!hit || String(hit).includes("@")) return "";
    return String(hit)
      .replace(/<[^>]+>/g, "")
      .replace(/\$([^$]+)\$/g, "$1")
      .replaceAll("\u200b", "")
      .replace(/\s+/g, " ")
      .trim();
  }

  _resolveCsDisplayName(cid, r, tipTbl = null) {
    let nm = "";
    if (r && typeof r === "object") {
      const tid = r.link_tooltip_id;
      if (tid && String(tid).toLowerCase() !== "none" && tid !== "CS_NONE") {
        const ts = String(tid);
        const tr = tipTbl
          ? (tipTbl[ts] || this.db.get("tooltip", ts))
          : (this.db.get("tooltip", ts) || this.db.get("battle_tooltip", ts));
        if (tr) nm = this._lookupCleanText(tr.title) || this._lookupCleanText(tr.name);
        if (!nm) nm = this._lookupCleanText(`tooltip@title@${ts}`) || this._lookupCleanText(ts);
      }
      if (!nm && r.name && String(r.name).toLowerCase() !== "none") {
        nm = this._lookupCleanText(r.name);
      }
    }
    if (!nm || nm.includes("@") || nm.toLowerCase() === "none" || nm === cid) return "";
    return nm;
  }

  _csDisplayName(csId) {
    const cid = String(csId || "").trim();
    if (!cid || !this.db) return "";
    if (this._csNameCache.has(cid)) return this._csNameCache.get(cid);
    const nm = this._resolveCsDisplayName(cid, this.db.get("cs", cid));
    this._csNameCache.set(cid, nm);
    return nm;
  }

  _activeLogTurn() {
    if (this._turnOverride != null) return Math.max(0, Number(this._turnOverride));
    return Math.max(0, Number(this.wt?.battle?.turn ?? 0));
  }

  _emit(kind, text, data = {}) {
    const turn = this._activeLogTurn();
    const taggable = this._trigTag != null && data.trig == null
      && kind !== "motion" && kind !== "card" && kind !== "ego"
      && kind !== "monster" && kind !== "turn" && kind !== "result"
      && kind !== "wave" && kind !== "setup" && kind !== "lab";
    const payload = taggable ? { ...data, trig: this._trigTag } : data;
    this.log.push({ turn, kind, text, data: payload });
  }

  _recordDamageTotals(tgtUi, attackerUi, amount, crit, cardName, blocked = 0) {
    const amt = Math.max(0, Math.round(Number(amount || 0)));
    if (amt <= 0) return;
    if (tgtUi === "party") {
      this.totals.taken += amt;
      return;
    }
    if (this.spec?.fso && !this.spec?.dummy) {
      const hpPart = Math.max(0, amt - Math.max(0, Math.round(Number(blocked || 0))));
      if (hpPart > 0) {
        const vmId = this.monUiToVm.get(tgtUi);
        const mObj = vmId != null ? (this.wt?.battle?.monsters || []).find((x) => Number(x.id) === Number(vmId)) : null;
        if (!mObj?.summoner && !mObj?.summoner_id) this._fsoRawHpDmg += hpPart;
      }
    }
    this.damageTakenByMon.set(tgtUi, (this.damageTakenByMon.get(tgtUi) || 0) + amt);
    this.totals.dealt += amt;
    this.totals.hits += 1;
    if (crit) this.totals.crits += 1;
    const src = cardName || "Other";
    this.totals.by_card[src] = (this.totals.by_card[src] || 0) + amt;
    const memName = this._unitNameByUi(attackerUi);
    this.totals.by_member[memName] = (this.totals.by_member[memName] || 0) + amt;
    const tk = String(Math.max(1, this._activeLogTurn() || 1));
    this.totals.by_turn[tk] = (this.totals.by_turn[tk] || 0) + amt;
    const turns = Math.max(1, Object.keys(this.totals.by_turn).length);
    this.totals.per_turn_avg = Math.round((this.totals.dealt / turns) * 10) / 10;
  }

  _buildStarterDeck(charResId) {
    const cards = this.db.getAllRows("card")
      .filter((c) => new RegExp(`^c_${charResId}_srt\\d+$`).test(c.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    const deck = [];
    for (const c of cards) {
      if (c.id.endsWith("_srt1")) deck.push(c.id, c.id, c.id);
      else if (c.id.endsWith("_srt2") || c.id.endsWith("_srt3")) deck.push(c.id, c.id);
      else deck.push(c.id);
    }
    return deck;
  }

  _sparkCardInfo(meta) {
    // The setup spec stores card sparks as resource ids. Gamecore's native
    // createBattleCard API expects the savedata-shaped r_spark/support_r_spark objects,
    // so rebuild those from the native tables before creating each deck card and let the VM
    // derive its numeric effect IDs and cost modifiers.
    const ids = Array.isArray(meta?.sparks) ? meta.sparks : [];
    const info = {};
    let main = null;
    let divineId = "";
    let support = null;
    const eidolonRewardIds = [];
    let eidolonSlotType = "";
    const desireCounts = {};
    const unmapped = [];

    for (const rawId of ids) {
      const sparkId = String(rawId ?? "").trim();
      if (!sparkId || sparkId === "none" || sparkId === "NONE") continue;
      // Season 4 Desire keyword counts encoded as "des:<TALENT>:<count>"
      const dm = /^des:([A-Z0-9_]+):(\d+)$/.exec(sparkId);
      if (dm) {
        const dCnt = Number(dm[2]);
        if (dCnt > 0) desireCounts[dm[1]] = (desireCounts[dm[1]] || 0) + dCnt;
        continue;
      }
      // Season 3 Persona card engravings (eidolon_card_reward rows)
      const eid = this.db.get("eidolon_card_reward", sparkId);
      if (eid) {
        eidolonRewardIds.push(sparkId);
        if (!eidolonSlotType && eid.link_eidolon_slot_type_define_id && eid.link_eidolon_slot_type_define_id !== "none") {
          eidolonSlotType = String(eid.link_eidolon_slot_type_define_id);
        }
        continue;
      }
      const row = this.db.get("r_spark", sparkId);
      if (!row) {
        const crs = this.db.get("card_r_spark", sparkId);
        if (crs) {
          if (!main) main = { category: "CATEGORY_UNIQUE", res_id: sparkId };
          continue;
        }
        unmapped.push(sparkId);
        continue;
      }
      const sparkInfo = {
        category: String(row.category || "CATEGORY_PUBLIC"),
        res_id: sparkId,
      };
      if (sparkId.startsWith("p_rsp_")) {
        if (!support) support = sparkInfo;
        else unmapped.push(sparkId);
        continue;
      }
      const godType = String(row.god_type || "none");
      if (godType !== "none" && godType !== "NONE") {
        if (!divineId) divineId = sparkId;
        else unmapped.push(sparkId);
        continue;
      }
      if (!main) main = sparkInfo;
      else unmapped.push(sparkId);
    }

    if (main) {
      if (divineId) main.god_r_spark_res_id = divineId;
      info.r_spark = main;
    } else if (divineId) {
      // A Signature Epiphany is stored as a card_r_spark row rather than a public
      // r_spark row. Rebuild Gamecore's CATEGORY_UNIQUE savedata shape so the VM
      // can apply that signature slot and then its Divine spark.
      const signatureCardId = String(meta?.card_id ?? meta?.res_id ?? "");
      const signature = this.db.getAllRows("card_r_spark")
        .find((entry) => String(entry.id || "").startsWith("rsp")
          && String(entry.change_link_card_id || "") === signatureCardId);
      if (signature) {
        info.r_spark = {
          category: "CATEGORY_UNIQUE",
          res_id: String(signature.id),
          god_r_spark_res_id: divineId,
        };
      } else {
        info.god_r_spark_res_id = divineId;
        unmapped.push(divineId);
      }
    }
    if (support) info.support_r_spark = support;
    if (eidolonRewardIds.length) {
      info.eidolon_reward_ids = eidolonRewardIds;
      if (eidolonSlotType) info.eidolon_slot_type_define_id = eidolonSlotType;
    }
    const desireKeys = Object.keys(desireCounts);
    if (desireKeys.length) {
      info.desire_talent_counts = desireCounts;
      const baseRow = this.db.get("card", String(meta?.card_id ?? meta?.res_id ?? ""));
      const baseTalents = new Set(this.db.toArray(baseRow?.talent));
      const extraDesire = desireKeys.filter((k) => !baseTalents.has(k));
      if (extraDesire.length) info.add_talents = extraDesire;
    }

    if (meta?.ld_origin_r_spark && typeof meta.ld_origin_r_spark === "object" && !Array.isArray(meta.ld_origin_r_spark)) {
      info.light_dark_origin_r_spark = { ...meta.ld_origin_r_spark };
    } else if (Array.isArray(meta?.ld_origin_sparks) && meta.ld_origin_sparks.length) {
      const origCardId = String(meta?.card_id ?? meta?.res_id ?? "").replace(/_mut\d+$/, "");
      const rebuilt = this._sparkCardInfo({ card_id: origCardId, sparks: meta.ld_origin_sparks });
      if (rebuilt.r_spark) info.light_dark_origin_r_spark = rebuilt.r_spark;
    }

    if (unmapped.length) {
      this._recordWarning("spark_unmapped", `${meta?.card_id || ""}: ${unmapped.join(",")}`);
    }
    return info;
  }

  _applySpecStatuses(wt, spec) {
    if (!spec || !Array.isArray(spec.root_statuses)) return;
    const b = wt.battle;
    const csp = this.mods.ContinueSkillProc.getInstance();
    const MATHSIGN = this.mods?.MATHSIGN || { MATHSIGN_ADD: "MATHSIGN_ADD" };
    const CS_ORIGIN = this.mods?.CS_ORIGIN || { RELIC: "RELIC", BATTLE_START_CS: "BATTLE_START_CS" };

    const partyId = wt.battle.char.id;
    const resolveUnitId = (key, fallback = partyId) => {
      if (key == null || key === "") return fallback;
      const k = String(key);
      if (k === "party") return partyId;
      return this.charUiToVm.get(k)
        ?? this.monUiToVm.get(k)
        ?? this.charResToVm.get(k)
        ?? fallback;
    };
    const resolveOrigin = (name) => {
      if (name && CS_ORIGIN[name] !== undefined) return CS_ORIGIN[name];
      return CS_ORIGIN.BATTLE_START_CS ?? CS_ORIGIN.RELIC;
    };

    // Depth-0 starting statuses from buildBattleSpec() — applied before b.start().
    for (const st of spec.root_statuses) {
      const csId = String(st?.cs_id || "");
      if (!csId || st.from_monster_init) continue;
      let targetId = resolveUnitId(st.target, partyId);
      const caster = resolveUnitId(st.caster, targetId);
      const csRow = this.db.get("cs", csId);
      const ownType = String(csRow?.own_type || "");
      if ((ownType === "OWN_TEAM" || ownType === "OWN_TYPE_TEAM") && this.charVmToUi.has(targetId)) {
        targetId = partyId;
      }
      const val = Number(st.value ?? 1);
      const origin = resolveOrigin(st.origin);
      const addOpts = { origin };
      if (st.from_potential) addOpts.fromPotential = String(st.from_potential);
      if (st.force_independent) addOpts.forceIndependent = true;
      try {
        const isPieceSet = st.origin === "RELIC" && (csId.startsWith("cs07_") || /\b[246]-set\b/i.test(String(st.source || "")));
        const addedId = csp.procAddCS(wt, targetId, csId, val, caster, false, MATHSIGN.MATHSIGN_ADD, false, !isPieceSet, caster, -1, addOpts);
        if (st.from_tactic_passive && addedId != null && b.csMap?.[addedId]) {
          b.csMap[addedId].from_tactic_passive = st.from_tactic_passive;
        }
      } catch (e) {
        this._recordWarning("root_status", `${csId}: ${e?.message || e}`);
      }
    }
  }

  _initEpDeck(wt, bcp, spec) {
    const b = wt.battle;
    const active = Array.isArray(spec.ep_active)
      ? spec.ep_active
      : (Array.isArray(spec.ep_slots) ? spec.ep_slots.slice(0, 3) : []);
    const extra = Array.isArray(spec.ep_extra) ? spec.ep_extra : [];
    let source = Array.isArray(spec.ep_deck) && spec.ep_deck.length
      ? spec.ep_deck
      : [...active.slice(0, 3), ...extra];
    if (!source.length && Array.isArray(spec.ep_slots)) source = spec.ep_slots.slice(0, 3);

    const epDeck = source.map((meta, index) => {
      if (!meta || meta.empty) return null;
      const resId = String(meta.card_id ?? meta.res_id ?? meta.card_res_id ?? "");
      const row = resId ? this.db.get("card", resId) : null;
      if (!row) {
        if (resId) this._recordWarning("skipped_ep_card", `${resId} (card row missing)`);
        return null;
      }

      const ownerKey = String(meta.owner ?? meta.owner_uid ?? "");
      let ownerVm = ownerKey ? this.charUiToVm.get(ownerKey) : null;
      if (ownerVm == null && ownerKey) ownerVm = this.charResToVm.get(ownerKey);
      if (ownerVm == null && meta.owner_char_id != null) {
        ownerVm = this.charResToVm.get(String(meta.owner_char_id));
      }
      if (ownerVm == null && meta.char_id != null && Number.isFinite(Number(meta.char_id))) {
        ownerVm = Number(meta.char_id);
      }
      if (ownerVm == null) {
        this._recordWarning("skipped_ep_card", `${resId} (owner missing)`);
        return null;
      }

      const cardId = 1000000000 + index;
      let card;
      try {
        card = bcp.createBattleCard(wt, { id: cardId, res_id: resId, char_id: Number(ownerVm) });
      } catch (e) {
        this._recordWarning("skipped_ep_card", `${resId}: ${e?.message || e}`);
        return null;
      }
      const baseCost = Number(row.cost ?? meta.base_cost ?? 0);
      const isPartner = Boolean(meta.isPartner ?? (String(meta.kind || "ego") === "partner"));
      card.ep_skill = true;
      card.is_partner_skill = isPartner;
      card.cost = baseCost;
      card.cost_result = baseCost;
      card.origin_cost = baseCost;

      // Match native BattleProc.initCharacterInfo ep_skill_deck schema:
      // partner entries carry isPartner=true and char_id=ownerVm+3 (while card.char_id stays ownerVm
      // so damage/stats scale off the combatant), and entry.cost is scaled by 100 (origin_cost stays unscaled).
      const epCharId = isPartner ? Number(ownerVm) + 3 : Number(ownerVm);
      const memberSpec = Array.isArray(spec.members) ? spec.members[Number(ownerVm) - 1] : null;
      const charResId = String(
        isPartner
          ? (meta.partner_id || meta.char_res_id || memberSpec?.partner_id || "")
          : (meta.char_res_id || memberSpec?.char_id || "")
      );
      const kind = String(meta.kind || (isPartner ? "partner" : "ego"));
      return {
        isPartner,
        char_id: epCharId,
        char_res_id: charResId,
        id: Number(card.id),
        card_id: Number(card.id),
        card_res_id: resId,
        res_id: resId,
        origin_cost: baseCost,
        cost: baseCost * 100,
        skill: card,
        card,
        kind,
        owner: ownerKey || this.charVmToUi.get(Number(ownerVm)) || "",
        partner: String(meta.partner || ""),
        ui_meta: meta,
      };
    });

    while (epDeck.length < 3) epDeck.push(null);
    b.ep_skill_deck = epDeck;
    b.used_ep_skill_deck = [];
    if (b.temp_ep_skill_slot == null) b.temp_ep_skill_slot = null;

    // tp_init_value is the baseline before BATTLE_START effects (e.g. the Rossweisse repro becomes 250 after +50).
    // The live meter is battle.ep; battle.char.ep is a separate, unused field in this VM path.
    const epInit = Number(spec.ep_init ?? 200);
    b.ep = Number.isFinite(epInit) ? Math.max(0, epInit) : 200;
  }

  // Matches native getTargetTypeByTargetForUI() === "TARGET_MONSTER" across all card rows.
  _needsMonsterTarget(tgtType) {
    const t = String(tgtType || "");
    return t === "TARGET_SELECTED_MONSTER"
      || t === "TARGET_MOST_MAX_HP_MONSTER"
      || t === "TARGET_SELECTED_MONSTER_AUTO_RANDOM"
      || t === "TARGET_SELECTED_WITH_SPLASH";
  }

  _targetableMonsters(wt, cardId) {
    const mons = Array.isArray(wt?.battle?.monsters) ? wt.battle.monsters : [];
    const alive = mons.filter((m) => this._isMonAlive(m));
    if (!alive.length) return alive;
    const cid = Number(cardId);
    if (Number.isFinite(cid) && wt?.battle?.cardMap?.[cid] && typeof wt.getTargetableMonsterPassiveFilteredIDs === "function") {
      try {
        const ids = wt.getTargetableMonsterPassiveFilteredIDs(cid);
        if (Array.isArray(ids) && ids.length) {
          const allowed = new Set(ids.map(Number));
          const filtered = alive.filter((m) => allowed.has(Number(m.id)));
          if (filtered.length) return filtered;
        }
      } catch (_) {}
    }
    return alive;
  }

  // Matches native ep_skill.js::setData: TARGET_MOST_MAX_HP_MONSTER picks the leftmost targetable
  // alive monster with strictly greatest max HP (S_HP); other types default to the first targetable monster.
  _defaultMonsterTargetVm(wt, cardId, tgtType) {
    const pool = this._targetableMonsters(wt, cardId);
    if (!pool.length) return -1;
    if (String(tgtType || "") === "TARGET_MOST_MAX_HP_MONSTER") {
      const hpKey = this.mods?.STAT_TYPE?.S_HP ?? "S_HP";
      let best = pool[0];
      let bestHp = -Infinity;
      for (const m of pool) {
        const hp = Number(
          (typeof wt?.getStatus === "function" ? wt.getStatus(m.id, hpKey) : undefined)
          ?? m.status?.info?.S_HP
          ?? 0
        );
        if (hp > bestHp) {
          bestHp = hp;
          best = m;
        }
      }
      return Number(best.id);
    }
    return Number(pool[0].id);
  }

  _epEntryView(entry, slot) {
    if (!entry || typeof entry !== "object") return { slot, empty: true };
    const b = this.wt?.battle;
    const meta = entry.ui_meta && typeof entry.ui_meta === "object" ? entry.ui_meta : {};
    const card = entry.skill || entry.card || b?.cardMap?.[entry.card_id] || b?.cardMap?.[entry.id] || null;
    const resId = String(entry.card_res_id ?? entry.res_id ?? card?.res_id ?? "");
    if (!resId) return { slot, empty: true };
    const row = this.db.get("card", resId) || {};
    const isPartner = Boolean(entry.isPartner ?? card?.is_partner_skill ?? (String(meta.kind ?? entry.kind ?? "") === "partner"));
    const ownerVm = isPartner ? Number(entry.char_id) - 3 : Number(entry.char_id);
    const owner = String(meta.owner ?? entry.owner ?? this.charVmToUi.get(ownerVm) ?? "");
    const kind = String(meta.kind ?? entry.kind ?? (isPartner ? "partner" : "ego"));
    const partner = String(meta.partner ?? entry.partner ?? "");
    const bp = this.mods?.BattleProc?.getInstance?.();

    let costRaw = Number(entry.origin_cost ?? card?.origin_cost ?? card?.cost_result ?? card?.cost ?? row.cost ?? 0) * 100;
    if (!Number.isFinite(costRaw) || costRaw < 0) costRaw = Number(meta.cost ?? row.cost ?? 0) * 100;
    try {
      const vmCost = bp?.getEpSkillCost?.(this.wt, entry, false);
      if (Number.isFinite(Number(vmCost))) costRaw = Number(vmCost);
    } catch { /* use card/spec cost below */ }
    const cost = Math.round((costRaw / 100) * 10) / 10;

    let blocked = "";
    try {
      const why = bp?.getEpSkillBanReason?.(this.wt, entry);
      if (why) blocked = String(why);
    } catch { /* fall back to the reference metadata */ }
    if (!blocked && !isPartner && this.wt?.battle_stage_worktable) {
      try {
        if (this.mods?.StressProc?.isCollapseOnCharacterByID?.(this.wt.battle_stage_worktable, Number(entry.char_id))) {
          blocked = "collapsed";
        }
      } catch { /* ignore */ }
    }
    if (!blocked && meta.blocked && !/^needs\b/i.test(String(meta.blocked))) blocked = String(meta.blocked);
    if (!blocked && Number(b?.ep ?? 0) + 1e-8 < costRaw) blocked = `needs ${cost} Ego Points`;

    const tgtType = String(row.target_for_ui || "TARGET_NONE");
    const target = this._needsMonsterTarget(tgtType);
    const epCid = Number(entry.card_id ?? entry.id ?? card?.id);
    const targetPool = target ? this._targetableMonsters(this.wt, epCid) : [];
    const targetUis = targetPool.map((m) => this.monVmToUi.get(Number(m.id))).filter(Boolean);
    const defMonVm = target ? this._defaultMonsterTargetVm(this.wt, epCid, tgtType) : -1;
    const defaultTarget = defMonVm >= 0 ? (this.monVmToUi.get(defMonVm) || null) : null;

    return {
      ...meta,
      slot,
      empty: false,
      kind,
      owner,
      card_id: resId,
      card_uid: Number.isFinite(epCid) ? epCid : null,
      name: String(meta.name || this.db.getCardNameText(resId)),
      partner,
      cost,
      blocked,
      target,
      target_for_ui: tgtType,
      targets: targetUis,
      ...(target ? { valid_targets: targetUis, default_target: defaultTarget } : {}),
      temp: Boolean(meta.temp || slot >= 3),
    };
  }

  _epStateView() {
    const b = this.wt?.battle;
    const deck = Array.isArray(b?.ep_skill_deck) ? b.ep_skill_deck : [];
    const slots = Array.from({ length: 3 }, (_, slot) => this._epEntryView(deck[slot], slot));
    if (b?.temp_ep_skill_slot && typeof b.temp_ep_skill_slot === "object") {
      slots.push(this._epEntryView(b.temp_ep_skill_slot, 3));
    }
    const queue = deck.slice(3).map((entry, i) => this._epEntryView(entry, i + 3))
      .filter((entry) => !entry.empty).map((entry) => entry.name);
    return { slots, queue };
  }

  /**
   * Launch a fresh live `gamecore/` battle from a resolved stage/team spec.
   */
  async startBattle(spec) {
    if (!this.ready) throw new Error("GamecoreBridge not initialized");
    const { mods, db } = this;
    const {
      DenoUserContext, BattleWorktable, BattleProc, BattleStateProc, BattleCardProc,
      STAT_TYPE, CARD_PLACE, LogicState, SEED_TYPE,
    } = mods;

    this.spec = spec;
    this.logGen += 1;
    this.log = [];
    this.actionHistory = [];
    this.redoStack = [];
    this._undoStack = [];
    this._fsoRawHpDmg = 0;
    this.pendingAction = null;
    this.lastInterruptBlock = null;
    this.critMode = String(spec.crit_mode || "random").toLowerCase();
    this.immortal = Boolean(spec.immortal);
    this._critState.mode = this.critMode;
    this._critState.depth = 0;
    this._critState.suppressed = 0;
    this._critState.calcStack.length = 0;
    this._critState.probByActionId.clear();
    this.result = null;
    this.waveIdx = 0;
    this.damageTakenByMon.clear();
    this.lastPlayedCardName = "";
    this.lastMonsterCardName = "";
    this._nextTrigTag = 0;
    this._trigTag = null;
    this._trigTimingOnly = false;
    this._trigCardName = "";
    this.totals = { dealt: 0, taken: 0, by_card: {}, by_member: {}, by_turn: {}, hits: 0, crits: 0, per_turn_avg: 0 };
    this.charVmToUi.clear();
    this.charUiToVm.clear();
    this.charResToUi.clear();
    this.charResToVm.clear();
    this.monVmToUi.clear();
    this.monUiToVm.clear();
    this.memberSpecByVm.clear();
    this.monSpecByVm.clear();
    this._monVisualByVm.clear();

    const s = Number(spec.seed || 12345) || 12345;
    const uctx = new DenoUserContext({ userId: 1, authId: "web-1", stageGenerateId: 1 });
    await uctx.enter();
    uctx.random.setSeed(SEED_TYPE.INGAME, s);
    if (SEED_TYPE.STAGE !== undefined) uctx.random.setSeed(SEED_TYPE.STAGE, s);
    if (SEED_TYPE.INGAME_BATTLE !== undefined) uctx.random.setSeed(SEED_TYPE.INGAME_BATTLE, s + 1);
    if (SEED_TYPE.INGAME_BATTLE_CARD !== undefined) uctx.random.setSeed(SEED_TYPE.INGAME_BATTLE_CARD, s + 2);
    if (SEED_TYPE.INGAME_BATTLE_MONSTER !== undefined) uctx.random.setSeed(SEED_TYPE.INGAME_BATTLE_MONSTER, s + 3);
    if (SEED_TYPE.OUTGAME !== undefined) uctx.random.setSeed(SEED_TYPE.OUTGAME, s + 4);

    const wt = await uctx.getWorktable(BattleWorktable);
    const bp = BattleProc.getInstance();
    const bsp = BattleStateProc.getInstance();
    const bcp = BattleCardProc.getInstance();

    const allZeroStats = Object.fromEntries(
      Object.values(STAT_TYPE).filter((v) => typeof v === "string").map((k) => [k, 0])
    );

    // Choose valid battle_res_id and synthesize missing/custom wave battle rows
    // so battle-start lookups and multi-wave checkNextWave transitions never hit undefined.
    const rawWaveMeta = Array.isArray(spec.wave_meta) && spec.wave_meta.length
      ? spec.wave_meta
      : [[String(spec.battle_id || ""), Number(spec.monsters?.[0]?.ps ?? 10)]];
    const waveMeta = this._ensureWaveBattleRows(spec, rawWaveMeta);
    const battleTbl = db.getAll("battle");
    let battleId = String(waveMeta[0]?.[0] || spec.battle_id || "");
    if (!battleId || !battleTbl[battleId]) {
      battleId = Object.keys(battleTbl)[0] || "enc_00009";
    }

    const BATTLE_STEP_TYPE = this.mods.BATTLE_STEP_TYPE || {
      BATTLE_STEP_WAVE_MODE: "BATTLE_STEP_WAVE_MODE",
      BATTLE_STEP_BOSS_MODE: "BATTLE_STEP_BOSS_MODE",
    };

    const initBattleRow = db.get("battle", battleId);
    wt.battleInitWorktable.battle_init.battle_res_id = battleId;
    wt.battleInitWorktable.battle_init.spot_type = String(spec.spot_type || initBattleRow?.battle_type || "SPOT_TYPE_BATTLE");
    wt.battleInitWorktable.battle_init.seed = s;
    wt.battleInitWorktable.battle_init.monster_stat_pct = Number(spec.monster_stat_pct ?? 100);
    wt.battleInitWorktable.battle_init.rage_enable = Boolean(spec.rage_on);
    wt.battle.rage_enable = Boolean(spec.rage_on);
    if (spec.stage_ego && String(spec.stage_ego).toLowerCase() !== "none") {
      wt.battleInitWorktable.battle_init.before_break_in_ego = String(spec.stage_ego);
    }

    const reqCfg = String(spec.content_config_id || "");
    const defaultCfgId = db.get("ingame_content_config", "content_story_simulation") ? "content_story_simulation" : "content_none";
    const contentCfgId = (reqCfg && db.get("ingame_content_config", reqCfg)) ? reqCfg : defaultCfgId;
    const bsInit = wt.battle_stage_worktable.battle_stage;
    bsInit.ingame_content_config_id = contentCfgId;
    bsInit.tier_monster_stat_id = spec.tier_monster_stat_id ?? 1;
    if (spec.fso && !spec.dummy) {
      const f = spec.fso;
      const listId = String(f.list_id || "");
      const diffBonus = Math.max(0, Number(f.difficulty_bonus || 0));
      if (f.gr) {
        const isHunt = Boolean(f.gr.hunt);
        const pfx = isHunt ? "disaster_boss_rank_hunt" : "disaster_boss_rank";
        const lr = listId ? db.get(`${pfx}_list`, listId) : null;
        const defId = lr?.[`link_${pfx}_define_id`];
        const dr = defId ? db.get(`${pfx}_define`, defId) : null;
        const phase = Number(f.gr.phase || 1);
        const tBonus = Math.max(0, Number(f.gr.turn_bonus || 0));
        const t1Meta = Number(db.get("disaster_constant_meta", "boss_rank_turn_limit")?.value ?? 10) || 10;
        bsInit[isHunt ? "disaster_boss_hunt_info" : "disaster_boss_rank_info"] = {
          [isHunt ? "hunt_list_id" : "rank_list_id"]: listId,
          stage_index: phase === 2 ? 2 : 1,
          rank_buff_eff_id: String(dr?.link_rank_buff_eff_id || ""),
          step1_turn: phase === 2 ? Math.max(1, t1Meta - tBonus) : 0,
          turn_bonus: tBonus,
          difficulty_bonus: diffBonus,
          score: 0,
          bonus_score: 0,
          damage_score: 0,
          damage_score_team2: 0,
          shield_score: 0,
          heal_score: 0,
          score_add_bonus: 0,
        };
      } else if (listId) {
        const lr = db.get("remnants_boss_penalty_list", listId);
        bsInit.remnants_boss_penalty_info = {
          list_id: listId,
          rank_buff_eff_id: String(lr?.link_rank_buff_eff_id || ""),
          max_turn: Number(f.max_turn || 10),
          difficulty_bonus: diffBonus,
          score: 0,
          bonus_score: 0,
          damage_score: 0,
          score_add_bonus: 0,
        };
      }
    }
    if (spec.stress_on === false) {
      wt.battle_stage_worktable.battle_stage.cheat_info = {
        ...(wt.battle_stage_worktable.battle_stage.cheat_info || {}),
        battle_stress_off: true,
      };
    }

    const wave0Ps = Number(waveMeta[0]?.[1] ?? 10);
    if (spec.boss_mode?.component && db.get("boss_mode_stage_component", String(spec.boss_mode.component))) {
      wt.battle_stage_worktable.battle_stage.step_mode_stage = {
        res_id: String(spec.boss_mode.component),
        type: BATTLE_STEP_TYPE.BATTLE_STEP_BOSS_MODE,
      };
      wt.battle.battle_step_mode = {
        type: BATTLE_STEP_TYPE.BATTLE_STEP_BOSS_MODE,
        cur: Number(spec.boss_mode.cur ?? 0),
        max: Number(spec.boss_mode.max ?? 1),
        battle_ids: waveMeta.map(([bid]) => String(bid || battleId)),
        pss: waveMeta.map(([, ps]) => Number(ps ?? 0)),
        next_wave: false,
      };
    } else if (waveMeta.length > 1) {
      const wBids = waveMeta.map(([bid]) => String(bid || battleId));
      const wPss = waveMeta.map(([, ps]) => Number(ps ?? 0));
      const wCompId = this._resolveWaveModeComponent(spec, wBids, wPss);
      if (wCompId) {
        wt.battle_stage_worktable.battle_stage.step_mode_stage = {
          res_id: wCompId,
          type: BATTLE_STEP_TYPE.BATTLE_STEP_WAVE_MODE,
        };
      }
      wt.battle.battle_step_mode = {
        type: BATTLE_STEP_TYPE.BATTLE_STEP_WAVE_MODE,
        cur: 0,
        max: waveMeta.length,
        battle_ids: wBids,
        pss: wPss,
        next_wave: false,
      };
    }

    const stStat = spec.stage_stat || {};
    const stageMonHp = Number(stStat.stat_hp ?? 400);
    const stageMonAtk = Number(stStat.stat_atk ?? 60);
    const stageMonDef = Number(stStat.stat_def ?? 30);
    const stageMonDdr = (stStat.dmg_decrease_rate != null && Number(stStat.dmg_decrease_rate) > 0)
      ? Number(stStat.dmg_decrease_rate)
      : 1;
    const baseMonStat = {
      info: {
        ...allZeroStats,
        [STAT_TYPE.S_HP]: stageMonHp,
        [STAT_TYPE.S_ATK]: stageMonAtk,
        [STAT_TYPE.S_DEF]: stageMonDef,
        [STAT_TYPE.S_CRI]: 0,
        [STAT_TYPE.S_CRI_DMG_RATE]: 150,
        [STAT_TYPE.S_WEAK_EGO_DMG_RATE]: 125,
        [STAT_TYPE.S_RED_DMG_RATE]: 0,
        [STAT_TYPE.S_DMG_DECREASE_RATE]: stageMonDdr,
      },
      cs: {},
    };
    wt.battle_stage_worktable.battle_stage.monsterStat = fastClone(baseMonStat);
    wt.battleInitWorktable.battle_init.monsterStat = fastClone(baseMonStat);

    const partyMaxHp = Math.max(1, Number(spec.party?.max_hp || 1000));
    const partyDef = Number(spec.party?.def_base ?? spec.party?.def ?? 100);
    const specMembers = (spec.members && spec.members.length)
      ? spec.members
      : [{ uid: "c0", char_id: "1057", name: "Yuki", atk: 400, def: 150, hp: 1000, cri: 5, cri_dmg: 150 }];

    const reinforceToStat = {
      SORT_START: STAT_TYPE.S_NODE_REINFORCE_CARD_START,
      SORT_UNIQUE: STAT_TYPE.S_NODE_REINFORCE_CARD_UNIQUE,
      SORT_NEUTRAL: STAT_TYPE.S_NODE_REINFORCE_CARD_NEUTRAL,
      SORT_MONSTER_UNIQUE: STAT_TYPE.S_NODE_REINFORCE_CARD_NEUTRAL,
    };

    const charUnits = specMembers.map((m, idx) => {
      const vmId = idx + 1;
      const uiUid = m.uid || `c${idx}`;
      const rid = String(m.char_id);
      const crow = db.get("char_combatant", rid);
      this.charVmToUi.set(vmId, uiUid);
      this.charUiToVm.set(uiUid, vmId);
      this.charResToUi.set(rid, uiUid);
      this.charResToVm.set(rid, vmId);
      this.memberSpecByVm.set(vmId, m);

      const mHp = Math.max(1, Number(m.hp || Math.floor(partyMaxHp / specMembers.length)));
      const criPct = Number(m.cri ?? 5);
      const criDmgPct = Number(m.cri_dmg ?? 150);

      const atkVal = Number(m.atk_base ?? m.atk ?? 200);
      const defVal = Number(m.def_base ?? m.def ?? 80);
      const layers = m.layers && typeof m.layers === "object" ? m.layers : null;
      const setStat = (key, val) => {
        if (key != null && Number.isFinite(val)) info[key] = val;
      };
      const info = {
        ...allZeroStats,
        [STAT_TYPE.S_HP]: mHp,
        [STAT_TYPE.S_HP_INIT]: mHp,
        [STAT_TYPE.S_CURRENT_HP]: mHp,
        [STAT_TYPE.S_CURRENT_SHIELD]: 0,
        [STAT_TYPE.S_ATK]: atkVal,
        [STAT_TYPE.S_DEF]: defVal,
        [STAT_TYPE.S_CRI]: criPct,
        [STAT_TYPE.S_CRI_DMG_RATE]: criDmgPct,
        [STAT_TYPE.S_WEAK_EGO_DMG_RATE]: Number(m.weak_rate ?? 125),
        [STAT_TYPE.S_DMG_DECREASE_RATE]: 1,
      };
      // Seed full native stat layers so BattleWorktable.getStatus() -> computeBattle{Atk,Def,Hp}()
      // works accurately whenever SKILL_EFF_STAT_{ATK,DEF,HP}_VALUE_ADD buffs are active (instead of returning 0!).
      const atkL = layers?.atk;
      if (atkL && typeof atkL === "object") {
        setStat(STAT_TYPE.BASE_S_ATK, Number(atkL.base ?? atkVal));
        setStat(STAT_TYPE.S_PARTNER_BASE_ATK, Number(atkL.partner_base ?? 0));
        setStat(STAT_TYPE.S_ATK_INC_RATE_OUT, Number(atkL.rate_out ?? 0));
        setStat(STAT_TYPE.S_ATK_INC_ADD_OUT, Number(atkL.add_out ?? 0));
        setStat(STAT_TYPE.S_ATK_CAL, Number(atkL.cal ?? 0));
        setStat(STAT_TYPE.S_ATK_INC_RATE_IN, Number(atkL.rate_in ?? 0));
        setStat(STAT_TYPE.S_ATK_INC_ADD_IN, Number(atkL.add_in ?? 0));
      } else {
        setStat(STAT_TYPE.BASE_S_ATK, atkVal);
      }
      const defL = layers?.def;
      if (defL && typeof defL === "object") {
        setStat(STAT_TYPE.BASE_S_DEF, Number(defL.base ?? m.base_def ?? defVal));
        setStat(STAT_TYPE.S_PARTNER_BASE_DEF, Number(defL.partner_base ?? 0));
        setStat(STAT_TYPE.S_DEF_INC_RATE_OUT, Number(defL.rate_out ?? 0));
        setStat(STAT_TYPE.S_DEF_INC_ADD_OUT, Number(defL.add_out ?? 0));
        setStat(STAT_TYPE.S_DEF_CAL, Number(defL.cal ?? 0));
        setStat(STAT_TYPE.S_DEF_INC_RATE_IN, Number(defL.rate_in ?? 0));
        setStat(STAT_TYPE.S_DEF_INC_ADD_IN, Number(defL.add_in ?? 0));
      } else {
        setStat(STAT_TYPE.BASE_S_DEF, Number(m.base_def ?? defVal));
      }
      const hpL = layers?.hp;
      if (hpL && typeof hpL === "object") {
        setStat(STAT_TYPE.BASE_S_HP, Number(hpL.base ?? mHp));
        setStat(STAT_TYPE.S_PARTNER_BASE_HP, Number(hpL.partner_base ?? 0));
        setStat(STAT_TYPE.S_HP_INC_RATE_OUT, Number(hpL.rate_out ?? 0));
        setStat(STAT_TYPE.S_HP_INC_ADD_OUT, Number(hpL.add_out ?? 0));
        setStat(STAT_TYPE.S_HP_CAL, Number(hpL.cal ?? 0));
        setStat(STAT_TYPE.S_HP_INC_RATE_IN, Number(hpL.rate_in ?? 0));
        setStat(STAT_TYPE.S_HP_INC_ADD_IN, Number(hpL.add_in ?? 0));
      } else {
        setStat(STAT_TYPE.BASE_S_HP, mHp);
      }
      const atkDefOut = Number(atkL?.atk_def_rate_out ?? defL?.atk_def_rate_out ?? 0);
      if (atkDefOut) setStat(STAT_TYPE.S_ATK_DEF_INC_RATE_OUT, atkDefOut);
      if (STAT_TYPE.S_DEF_SHIELD) {
        info[STAT_TYPE.S_DEF_SHIELD] = Number(m.def_shield ?? defVal);
      }
      if (STAT_TYPE.S_CHARGING_POWER && m.charging != null) {
        info[STAT_TYPE.S_CHARGING_POWER] = Number(m.charging);
      }
      const extraMap = m.stat_extra || m.extra || {};
      for (const [ek, ev] of Object.entries(extraMap)) {
        const statKey = STAT_TYPE[ek] ?? (ek in info ? ek : null);
        if (statKey && Number.isFinite(Number(ev))) {
          info[statKey] = Number(info[statKey] || 0) + Number(ev);
        }
      }
      const rfMap = m.reinforce || {};
      const neutralVals = [];
      for (const [rk, rv] of Object.entries(rfMap)) {
        const val = Number(rv);
        if (!Number.isFinite(val) || val === 0) continue;
        if (rk === "SORT_NEUTRAL" || rk === "SORT_MONSTER_UNIQUE") neutralVals.push(val);
        else if (reinforceToStat[rk]) info[reinforceToStat[rk]] = val;
      }
      if (neutralVals.length && STAT_TYPE.S_NODE_REINFORCE_CARD_NEUTRAL) {
        info[STAT_TYPE.S_NODE_REINFORCE_CARD_NEUTRAL] = Math.max(...neutralVals);
      }

      return {
        id: vmId,
        char_id: vmId,
        res_id: rid,
        slot_idx: idx,
        coord_dx: idx,
        limit_level: Number(m.limit ?? 0),
        ego_type: crow?.link_ego_type_id || "PURPLE",
        base_class: crow?.link_base_class_define_id || "hunter",
        status: { info, cs: {}, stage_cs: {} },
        skill_ev_add: m.skill_ev_add ? { ...m.skill_ev_add } : {},
        potential_node_ids: Array.isArray(m.potential_node_ids) ? [...m.potential_node_ids] : [],
        continueSkill: [],
        passive: [],
        state: "none",
        ego_stress: Number(m.stress ?? 0),
        stress: Number(m.stress ?? 0),
        max_stress: Number(m.stress_max ?? this._maxStress ?? 50),
      };
    });

    wt.battle.last_unit_id = 10;
    wt.battle.chars = [];
    wt.battle_stage_worktable.battle_stage.chars = charUnits;
    const partyStatus = {
      info: {
        ...allZeroStats,
        [STAT_TYPE.S_HP]: partyMaxHp,
        [STAT_TYPE.S_HP_INIT]: partyMaxHp,
        [STAT_TYPE.S_CURRENT_HP]: partyMaxHp,
        [STAT_TYPE.S_CURRENT_SHIELD]: 0,
        [STAT_TYPE.S_ATK]: charUnits[0].status.info[STAT_TYPE.S_ATK],
        [STAT_TYPE.S_DEF]: partyDef,
        [STAT_TYPE.S_CRI]: 5,
        [STAT_TYPE.S_CRI_DMG_RATE]: 150,
        [STAT_TYPE.S_WEAK_EGO_DMG_RATE]: 125,
        [STAT_TYPE.S_DMG_DECREASE_RATE]: 1,
      },
      cs: {},
      stage_cs: {},
    };
    // Party status must NOT define BASE_S_{ATK,DEF,HP}: BattleWorktable.getStatus checks
    // BASE_S_* == null (TestUndetectable) to delegate party lookups to getTeamAvgStatus().
    delete partyStatus.info[STAT_TYPE.BASE_S_ATK];
    delete partyStatus.info[STAT_TYPE.BASE_S_DEF];
    delete partyStatus.info[STAT_TYPE.BASE_S_HP];
    const stageChar = { status: partyStatus, ep: 0 };
    wt.battle.char = bp.initCharacterInfo(wt, charUnits, stageChar);
    if (wt.battle.chars.length === 0) wt.battle.chars = charUnits;
    wt.battle.char.status.info[STAT_TYPE.S_HP] = partyMaxHp;
    wt.battle.char.status.info[STAT_TYPE.S_HP_INIT] = partyMaxHp;
    wt.battle.char.status.info[STAT_TYPE.S_CURRENT_HP] = partyMaxHp;
    wt.battle.char.status.info[STAT_TYPE.S_DEF] = partyDef;
    delete wt.battle.char.status.info[STAT_TYPE.BASE_S_ATK];
    delete wt.battle.char.status.info[STAT_TYPE.BASE_S_DEF];
    delete wt.battle.char.status.info[STAT_TYPE.BASE_S_HP];
    for (let i = 0; i < wt.battle.chars.length; i++) {
      const bc = wt.battle.chars[i];
      const cu = charUnits[i];
      if (bc && cu) {
        if (!bc.skill_ev_add) bc.skill_ev_add = cu.skill_ev_add;
        if (!bc.potential_node_ids) bc.potential_node_ids = cu.potential_node_ids;
        if (bc.limit_level == null) bc.limit_level = cu.limit_level;
      }
    }

    // Populate native battle_stage.break_r_spark_cards (for mid-battle created/transformed
    // cards via BattleWorktable.makeCardInfo) and battle_stage.passives (equipment & active
    // Chaos/Sortie Exploration Passives).
    bsInit.break_r_spark_cards = (spec.break_r_spark_cards && typeof spec.break_r_spark_cards === "object")
      ? { ...spec.break_r_spark_cards }
      : {};
    const stagePassives = {};
    for (const p of Array.isArray(spec.passives) ? spec.passives : []) {
      const effType = String(p?.eff_type || "");
      const resId = String(p?.res_id || "");
      if (!effType || !resId) continue;
      const linkedType = String(p.linked_type || "NONE");
      const linkedCharId = (p.owner != null && p.owner !== "")
        ? (this.charUiToVm.get(String(p.owner)) ?? this.charResToVm.get(String(p.owner)) ?? 0)
        : Number(p.linked_char_id ?? 0);
      if (!stagePassives[effType]) stagePassives[effType] = [];
      stagePassives[effType].push({
        res_id: resId,
        eff_value: Number(p.eff_value ?? 0),
        add_value: Number(p.add_value ?? 0),
        removed: Boolean(p.removed),
        passive_activated_cnt: Number(p.passive_activated_cnt ?? 0),
        linked_type: linkedType,
        linked_char_id: linkedCharId,
      });
    }
    bsInit.passives = stagePassives;

    // Initialize battle-wide CONDITION_USER event stacks (wt.battle.userStackMap) BEFORE
    // creating deck cards or monsters so createSkill() resolves every CONDITION_USER reference.
    await wt.initData();

    // Register native default finish conditions (default1: party HP 0 defeat,
    // default2: all enemies defeated -> reward/clear or checkBattleStepWave() -> checkNextWave()).
    // Without these, checkGameEnd() loops over an empty finish_conditions[] and multi-wave
    // stages never advance past Wave 1.
    try {
      const { BattleCustomFinishHelper, BCF_DEFINE } = mods;
      const fcs = [];
      const seenBcf = new Set();
      const addBcf = (id) => {
        const key = String(id || "").trim();
        if (!key || key === "none" || seenBcf.has(key)) return;
        seenBcf.add(key);
        const fc = BattleCustomFinishHelper?.createByResId?.(key, wt);
        if (fc) fcs.push(fc);
      };
      if (!spec.dummy) {
        const battleRow = db.get("battle", battleId);
        for (const fid of db.toArray(battleRow?.link_battle_custom_finish_id)) addBcf(fid);
      }
      addBcf(BCF_DEFINE.default1);
      if (!spec.dummy) addBcf(BCF_DEFINE.default2);
      wt.battle.finish_conditions = fcs;
    } catch (e) {
      this._recordWarning("finish_conditions", e?.message || e);
    }

    this._diag.skippedCards = [];
    const stageAll = wt.battle_stage_worktable?.battle_stage?.all;
    if (Array.isArray(stageAll)) stageAll.length = 0;
    const specDeck = Array.isArray(spec.deck) && spec.deck.length ? spec.deck : null;
    const canTwoPassEid = typeof bcp.applyEidolonRewardCS === "function"
      && typeof bcp.applyEidolonRewardEffect === "function";
    let cardSeq = 100;
    const deferredEid = [];
    if (specDeck) {
      for (const dc of specDeck) {
        const resId = String(dc.card_id || "");
        if (!resId) continue;
        if (!db.get("card", resId)) {
          this._diag.skippedCards.push({ card_id: resId, reason: "missing_card_row" });
          this._recordWarning("skipped_card", `${resId}: missing_card_row`);
          continue;
        }
        const ownerVm = this.charUiToVm.get(dc.owner)
          ?? this.charResToVm.get(String(dc.owner_char_id || ""))
          ?? 1;
        const id = cardSeq++;
        try {
          const cardInfo = {
            id, res_id: resId, char_id: ownerVm,
            ...this._sparkCardInfo(dc),
          };
          const rids = cardInfo.eidolon_reward_ids;
          const deferEid = canTwoPassEid && Array.isArray(rids) && rids.length > 0;
          const card = bcp.createBattleCard(wt, deferEid
            ? { ...cardInfo, eidolon_reward_ids: undefined, eidolon_slot_type_define_id: undefined }
            : cardInfo);
          if (deferEid) {
            card.eidolon_reward_ids = rids.slice();
            card.eidolon_slot_type_define_id = cardInfo.eidolon_slot_type_define_id;
            deferredEid.push({ card, rids });
          }
          this._setCardPlace(wt, card.id, CARD_PLACE.CARD_PLACE_DECK);
          if (Array.isArray(stageAll)) stageAll.push(fastClone(cardInfo));
          wt.battle.deck_info.all.push(card.id);
          wt.battle.deck_info.deck.push(card.id);
        } catch (e) {
          const reason = String(e?.message || e);
          this._diag.skippedCards.push({ card_id: resId, reason });
          this._recordWarning("skipped_card", `${resId}: ${reason}`);
        }
      }
      // Pass 1: register card engraving CS counters (eid_lux_amt / eid_umbra_amt) now;
      // pass 2 (applyEidolonRewardEffect) runs after _applySpecStatuses so [include_regist]
      // thresholds see the full combined total of card + gear/relic counters.
      for (const { card, rids } of deferredEid) {
        for (const rid of rids) {
          try { bcp.applyEidolonRewardCS(wt, card.id, rid); }
          catch (e) { this._recordWarning("eid_reward_cs", `${card.res_id}/${rid}: ${e?.message || e}`); }
        }
      }
    }
    if (wt.battle.deck_info.deck.length === 0) {
      for (const cu of charUnits) {
        for (const cid of this._buildStarterDeck(cu.res_id)) {
          const id = cardSeq++;
          const cardInfo = { id, res_id: cid, char_id: cu.id };
          const card = bcp.createBattleCard(wt, cardInfo);
          this._setCardPlace(wt, card.id, CARD_PLACE.CARD_PLACE_DECK);
          if (Array.isArray(stageAll)) stageAll.push(fastClone(cardInfo));
          wt.battle.deck_info.all.push(card.id);
          wt.battle.deck_info.deck.push(card.id);
        }
      }
    }

    // Keep dynamic unit/monster/card IDs strictly above all initial player deck cards (100..cardSeq-1)
    // so summons (each creating ~10 pattern cards) & created cards NEVER overwrite cardMap[100..]!
    wt.battle.last_unit_id = Math.max(Number(wt.battle.last_unit_id || 10), cardSeq + 100, 1000);

    const specMons = Array.isArray(spec.monsters) && spec.monsters.length ? spec.monsters : null;
    let monInitInfos;
    let wave0ForceKw = null;
    if (specMons && specMons.every((m) => db.get("monster", String(m.monster_id)))) {
      const hasSparse = specMons.some((m, idx) => Number.isInteger(Number(m.slot)) && Number(m.slot) >= 0 && Number(m.slot) < 5 && Number(m.slot) !== idx);
      const uniqueSlots = new Set(specMons.map((m, idx) => Number(m.slot ?? idx)));
      if (hasSparse && uniqueSlots.size === specMons.length) {
        const maxSlot = Math.max(...uniqueSlots);
        monInitInfos = Array.from({ length: maxSlot + 1 }, (_, s) => ({
          res_id: "", coord: s, ps: wave0Ps, ps_offset: 1,
        }));
        for (const m of specMons) {
          const s = Number(m.slot);
          const mi = {
            res_id: String(m.monster_id),
            coord: s,
            ps: Number(m.ps ?? wave0Ps),
            ps_offset: Number(m.ps_offset ?? 1),
          };
          if (Array.isArray(m.keywords) && m.keywords.length) mi.keywords = [...m.keywords];
          monInitInfos[s] = mi;
        }
      } else {
        monInitInfos = specMons.map((m, idx) => {
          const mi = {
            res_id: String(m.monster_id),
            coord: Number(m.slot ?? idx),
            ps: Number(m.ps ?? wave0Ps),
            ps_offset: Number(m.ps_offset ?? 1),
          };
          if (Array.isArray(m.keywords) && m.keywords.length) mi.keywords = [...m.keywords];
          return mi;
        });
      }
      if (monInitInfos.some((mi) => Array.isArray(mi.keywords) && mi.keywords.length)) {
        wave0ForceKw = monInitInfos.map((mi) => (Array.isArray(mi.keywords) && mi.keywords[0] ? String(mi.keywords[0]) : "none"));
      }
    } else {
      const monResIds = bp.getAllMonstersByBattle(battleId);
      monInitInfos = monResIds.map((res_id, idx) => ({ res_id, coord: idx, ps: wave0Ps, ps_offset: 1 }));
    }

    this._populateMonsterSlotResIds(wt, battleId, wave0Ps, monInitInfos);
    const initArgs = { arg_worktable: wt, args_monsterInitInfos: monInitInfos, initState: true, wave: 0 };
    if (wave0ForceKw) initArgs.force_keyword = wave0ForceKw;
    bp.initMonsters(initArgs);
    this._populateMonsterSlotResIds(wt, battleId, wave0Ps, monInitInfos);
    if (spec.boss_mode?.component && typeof bp.applyBossModeTargetLinkCS === "function") {
      try { bp.applyBossModeTargetLinkCS(wt); } catch (e) {
        this._recordWarning("boss_mode_link_cs", e?.message || e);
      }
    }
    const matchedSpecs = new Set();
    for (let i = 0; i < wt.battle.monsters.length; i++) {
      const m = wt.battle.monsters[i];
      const slot = Number(m.slot_idx ?? m.coord ?? i);
      let spM = null;
      if (specMons) {
        spM = specMons.find((sp) => sp && !matchedSpecs.has(sp) && String(sp.monster_id) === String(m.res_id) && Number(sp.slot ?? -1) === slot)
          || specMons.find((sp) => sp && !matchedSpecs.has(sp) && String(sp.monster_id) === String(m.res_id))
          || (!matchedSpecs.has(specMons[i]) ? (specMons[i] || null) : null);
        if (spM) matchedSpecs.add(spM);
      }
      const uiUid = spM?.uid || `m0_${slot}`;
      this.monVmToUi.set(Number(m.id), uiUid);
      this.monUiToVm.set(uiUid, Number(m.id));
      this.monSpecByVm.set(Number(m.id), spM || { uid: uiUid, monster_id: m.res_id, slot });

      for (const k of Object.keys(allZeroStats)) {
        if (!(k in m.status.info)) m.status.info[k] = 0;
      }
      this._applyMonsterSpecOverrides(wt, m, spM, { stageMonDdr, isDummy: Boolean(spec.dummy), applyExtraKw: true });
    }
    if (spec.dummy) {
      wt.battle.__dummy = true;
      wt.checkMonsterTurnCountBlocked = () => true;
    }

    this._initEpDeck(wt, bcp, spec);
    this._applySpecStatuses(wt, spec);
    for (const { card, rids } of deferredEid) {
      for (const rid of rids) {
        try { bcp.applyEidolonRewardEffect(wt, card.id, rid); }
        catch (e) { this._recordWarning("eid_reward_eff", `${card.res_id}/${rid}: ${e?.message || e}`); }
      }
    }
    if (Array.isArray(spec.singularity_cs_infos) && spec.singularity_cs_infos.length) {
      const sInfos = spec.singularity_cs_infos
        .filter((s) => s && s.cs_res_id && s.condition_id)
        .map((s) => ({
          cs_res_id: String(s.cs_res_id),
          cs_value: Number(s.cs_value ?? 1),
          condition_id: String(s.condition_id),
        }));
      if (sInfos.length) {
        wt.battleInitWorktable.battle_init.singularity_cs_infos = sInfos;
        if (typeof wt.registerSingularityCsController === "function") {
          for (const sInfo of sInfos) {
            try { wt.registerSingularityCsController(sInfo); }
            catch (e) { this._recordWarning("singularity_cs", `${sInfo.cs_res_id}/${sInfo.condition_id}: ${e?.message || e}`); }
          }
        }
      }
    }
    if (spec.fixed_order) {
      wt.battle.fixed_order = true;
    } else if (Array.isArray(wt.battle.deck_info.deck) && wt.battle.deck_info.deck.length > 1) {
      db.shuffle(uctx, SEED_TYPE.INGAME, wt.battle.deck_info.deck);
    }
    if (Array.isArray(wt.battle.deck_info.deck) && wt.battle.deck_info.deck.length > 1) {
      const innateIds = [];
      const normalIds = [];
      for (const cid of wt.battle.deck_info.deck) {
        const cObj = wt.battle.cardMap[cid];
        if (cObj && this._cardTalents(cObj).includes("TALENT_INNATE")) innateIds.push(cid);
        else normalIds.push(cid);
      }
      if (innateIds.length) wt.battle.deck_info.deck = [...innateIds, ...normalIds];
    }

    wt.setStateMain({ state: LogicState.TIMING_BATTLE_START, event: true });
    // EventStackHelper.getLogicState("TIMING_BATTLE_START") maps all DB TIMING_BATTLE_START
    // conditions (ego manifests, eq_* / cs05_* / cs00_* / des_cs start passives) to state 4.
    if (LogicState.TIMING_BATTLE_BEFORE_FIRST_TURN != null && !wt.battle.game_end && !this._hasPendingInterrupt(wt)) {
      wt.setStateMain({ state: LogicState.TIMING_BATTLE_BEFORE_FIRST_TURN, event: true });
    }
    if (!wt.battle.game_end && !this._hasPendingInterrupt(wt)) {
      wt.setStateMain({ state: LogicState.TIMING_PLAYER_SEQUENCE_START });
      bsp.procMain(wt);
    }
    if (wt.battle.current_state === LogicState.MainPhase && !this._hasPendingInterrupt(wt)) {
      wt.setStateMain({ state: LogicState.MainPhaseAutoAvailable });
    }
    // Match BattleProc.finishBattleAction: turnDraw() only passes a copy into sortHandCards(copy)
    // for action_card_turn_draw.hand_cards and leaves deck_info.hand in raw draw order until
    // wt.checkCards() runs (which also refreshes card availability / outlines / hand-order conds).
    this._refreshCards(wt);

    this.wt = wt;
    this.uctx = uctx;
    this._syncMonsterUids();

    this._emit("setup", `CZN Sandbox · Build ${this.build} · battle=${battleId} · ${this.irCache.size} gamecore/ modules`, {
      vm: true, build: this.build, battle_id: battleId, decoded_modules: this.irCache.size,
    });
    this._emit("turn", `Turn ${wt.battle.turn || 1} begins (AP ${wt.battle.energy ?? 3})`);
    this._consumeActionBlocks(wt.battle.action_blocks || [], { initial: true });

    if (this._hasPendingInterrupt(wt)) {
      this.pendingAction = { type: "start_pick", picks: [] };
      if (Array.isArray(spec.start_picks) && spec.start_picks.length) {
        await this.performAction({ type: "start_pick", picks: spec.start_picks });
      }
    }
    this._checkResult();
    return this.getState();
  }

  _hasPendingInterrupt(wt = this.wt) {
    const b = wt?.battle;
    if (!b || !this.mods) return false;
    const { LogicState } = this.mods;
    if (b.current_state === LogicState.CardInterrupt || b.current_state === LogicState.EventInterrupt) {
      return true;
    }
    const ci = b.current_interrupt;
    return Boolean(ci && ci.type && ci.type !== "NONE");
  }

  _samePendingBase(a, b) {
    if (!a || !b) return false;
    if (String(a.type || "") !== String(b.type || "")) return false;
    if (a.type === "play") {
      return Number(a.uid) === Number(b.uid) && String(a.target ?? "") === String(b.target ?? "");
    }
    if (a.type === "ego") {
      return String(a.slot ?? "") === String(b.slot ?? "")
        && String(a.owner ?? "") === String(b.owner ?? "")
        && String(a.target ?? "") === String(b.target ?? "");
    }
    return true;
  }

  async _resolveOneInterrupt(wt, bp, pick) {
    const ci = wt?.battle?.current_interrupt;
    if (!ci || !ci.type || ci.type === "NONE") return null;
    const iType = String(ci.type);
    const wasGameEnd = Boolean(wt.battle.game_end);

    // Pre-validate duplicates before mutating action state (matches card_select_handler / card_res_select_handler)
    let cardArr = null;
    let resArr = null;
    let resIdxs = null;
    let scalarVal = null;
    if (iType === "CARD") {
      const rawCardArr = Array.isArray(pick) ? pick : (pick != null ? [pick] : []);
      cardArr = rawCardArr.map((x) => Number(x));
      if (cardArr.some((n) => !Number.isFinite(n))) {
        const e = new Error(`[ContentError] err:invalid_card_select:invalid_id:${rawCardArr.join(",")}`);
        e.code = `err:invalid_card_select:invalid_id:${rawCardArr.join(",")}`;
        throw e;
      }
      if (new Set(cardArr).size !== cardArr.length) {
        const e = new Error(`[ContentError] err:invalid_card_select:duplicate:${cardArr.join(",")}`);
        e.code = `err:invalid_card_select:duplicate:${cardArr.join(",")}`;
        throw e;
      }
    } else if (iType === "CARD_RES") {
      const normStr = (x) => Array.isArray(x) ? String(x[0] ?? "") : (x && typeof x === "object" ? String(x.res_id ?? x.card_res_id ?? x.id ?? "") : String(x));
      const rawArr = Array.isArray(pick) ? pick.map(normStr) : (pick != null ? [normStr(pick)] : []);
      resArr = rawArr.map((s) => s.includes("@@") ? s.split("@@")[0] : s);
      resIdxs = rawArr.every((s) => s.includes("@@")) ? rawArr.map((s) => Number(s.split("@@")[1])) : null;
      if (resIdxs && new Set(resIdxs).size !== resIdxs.length) {
        const e = new Error(`[ContentError] err:invalid_card_res_select:duplicate_index:${resIdxs.join(",")}`);
        e.code = `err:invalid_card_res_select:duplicate_index:${resIdxs.join(",")}`;
        throw e;
      }
    } else if (iType === "OPTION_SELECT" || iType === "EVENT") {
      scalarVal = Array.isArray(pick) ? pick[0] : pick;
    } else {
      throw new Error(`Unsupported gamecore interrupt type: ${iType}`);
    }

    const prevActionBlocks = Array.isArray(wt.battle.action_blocks) ? [...wt.battle.action_blocks] : null;
    const prevLeftActions = Array.isArray(wt.battle.left_actions) ? [...wt.battle.left_actions] : null;
    const prevUserActsLen = Array.isArray(wt.battle.user_actions) ? wt.battle.user_actions.length : 0;
    const prevLen = prevActionBlocks ? prevActionBlocks.length : 0;
    const actCtx = this._beginBattleAction(wt);
    const hasStart = typeof bp.startBattleAction === "function";
    if (hasStart) bp.startBattleAction(wt);

    let ok = false;
    try {
      if (iType === "CARD") {
        ok = await bp.procSelectCard(cardArr, wt);
      } else if (iType === "CARD_RES") {
        ok = await (resIdxs ? bp.procSelectCardRes(resArr, wt, undefined, resIdxs) : bp.procSelectCardRes(resArr, wt));
      } else if (iType === "OPTION_SELECT") {
        ok = await bp.procSelectCardOption(scalarVal, wt);
      } else if (iType === "EVENT") {
        ok = await bp.procSelectEvent(scalarVal, wt);
      }
    } catch (err) {
      if (Array.isArray(wt.battle.user_actions)) wt.battle.user_actions.length = prevUserActsLen;
      if (prevActionBlocks) wt.battle.action_blocks = prevActionBlocks;
      if (prevLeftActions) wt.battle.left_actions = prevLeftActions;
      throw err;
    }

    // Match native `gamecore` select handlers: call finishBattleAction so wt.checkCards()
    // refreshes card.available / cost_result / outlines on cards drawn or moved into hand
    // during the interrupt, plus stage actions, forced turn-over, and game-end checks.
    let battleInfo = null;
    if (ok && typeof bp.finishBattleAction === "function" && wt.uctx) {
      battleInfo = await bp.finishBattleAction(wt.uctx, wasGameEnd);
    } else {
      this._refreshCards(wt);
    }
    if (!this._hasPendingInterrupt(wt) && typeof wt.checkCardBind === "function") {
      try { wt.checkCardBind(); } catch (err) { this._recordWarning('checkCardBind', err?.message || err); }
    }

    this._syncMonsterUids();
    const resBlocks = battleInfo?.action_blocks || ok?.battle_info?.action_blocks;
    if (Array.isArray(resBlocks) && resBlocks.length) {
      this._consumeActionBlocks(resBlocks, actCtx);
    } else {
      const allBlocks = wt.battle.action_blocks || [];
      if (hasStart && allBlocks.length) {
        this._consumeActionBlocks(allBlocks, actCtx);
      } else if (allBlocks.length > prevLen) {
        this._consumeActionBlocks(allBlocks.slice(prevLen), actCtx);
      }
    }
    return battleInfo ? { res: "ok", battle_info: battleInfo } : ok;
  }

  _extractPending() {
    if (!this._hasPendingInterrupt() || !this.wt) return null;
    const b = this.wt.battle;
    const ci = b.current_interrupt || {};
    const iType = String(ci.type || "CARD");
    const lastBlk = this.lastInterruptBlock || {};
    const subBlk = (lastBlk.type && lastBlk[lastBlk.type] && typeof lastBlk[lastBlk.type] === "object")
      ? lastBlk[lastBlk.type]
      : (lastBlk.action_card_select || lastBlk.action_card_select_spark
        || lastBlk.action_card_res_select || lastBlk.action_card_option_select
        || lastBlk.action_battle_event || {});
    const skillType = String(
      ci.skill_eff_type || ci.skill_type
      || subBlk.skill_type || subBlk.skill_eff_type
      || lastBlk.skill_type || lastBlk.skill_eff_type || ""
    );
    const uiType = String(ci.ui_type || subBlk.ui_type || lastBlk.ui_type || "");
    const maxRaw = ci.max ?? ci.select_count ?? ci.max_count ?? ci.count
      ?? subBlk.max ?? subBlk.select_count ?? subBlk.max_count ?? subBlk.count
      ?? lastBlk.max ?? lastBlk.select_count ?? lastBlk.max_count ?? lastBlk.count;
    const maxCount = Math.max(0, Number(maxRaw ?? 1));
    const minRaw = ci.min ?? ci.min_count ?? ci.min_select_count
      ?? subBlk.min ?? subBlk.min_count ?? subBlk.min_select_count
      ?? lastBlk.min ?? lastBlk.min_count ?? lastBlk.min_select_count;
    const minCount = minRaw != null
      ? Math.max(0, Math.min(maxCount, Number(minRaw)))
      : (ci.can_skip || ci.optional || subBlk.is_optional || lastBlk.is_optional ? 0 : maxCount);

    const fmtPrompt = (verb) => {
      if (maxCount === 1 && minCount === 1) return `${verb} a card`;
      if (minCount === 0) return `${verb} up to ${maxCount} card${maxCount === 1 ? "" : "s"}`;
      if (minCount === maxCount) return `${verb} ${maxCount} card${maxCount === 1 ? "" : "s"}`;
      return `${verb} ${minCount}–${maxCount} cards`;
    };

    let ui = "list";
    let options = [];
    let prompt = "";
    let sourceCard = null;
    const srcCardId = subBlk.source_card_id ?? lastBlk.card_id ?? ci.source_card_id;
    if (srcCardId != null && Number.isFinite(Number(srcCardId))) {
      sourceCard = this._cardView(Number(srcCardId)) || null;
    }

    if (iType === "CARD") {
      const cands = Array.isArray(ci.candidates)
        ? ci.candidates
        : (Array.isArray(subBlk.cards) ? subBlk.cards : (Array.isArray(lastBlk.cards) ? lastBlk.cards : []));
      const handSet = new Set((b.deck_info?.hand || []).map(Number));
      const allInHand = cands.length > 0 && cands.every((id) => handSet.has(Number(id)));
      const forcePopup = uiType && uiType !== "UI_INTERRUPT_ALL_HAND" && /POPUP|LIST|WINDOW|DECK|GRAVE|ALL_CARD/i.test(uiType);
      ui = (uiType === "UI_INTERRUPT_ALL_HAND" && allInHand) || (allInHand && !forcePopup) ? "hand" : "list";
      options = cands.map((id) => {
        const cv = this._cardView(Number(id));
        return cv || { uid: Number(id), card_id: "", name: `Card #${id}`, cost: 0, base_cost: 0, owner: "c0" };
      });
      prompt = fmtPrompt("Select");
    } else if (iType === "CARD_RES") {
      ui = "choice";
      const resList = Array.isArray(ci.candidates_res)
        ? ci.candidates_res
        : (Array.isArray(subBlk.cards) ? subBlk.cards : []);
      const srcChars = Array.isArray(ci.candidates_res_source_chars) ? ci.candidates_res_source_chars : [];
      // Native CARD_RES candidates_res may contain bare card ids OR [resId, count] tuples (e.g. Sereniel c_30075_uni2_rsp5).
      const normRes = resList.map((entry) => {
        if (Array.isArray(entry)) return { rid: String(entry[0] ?? ""), qty: Number(entry[1] ?? 1) };
        if (entry && typeof entry === "object") {
          return { rid: String(entry.res_id ?? entry.card_res_id ?? entry.id ?? ""), qty: Number(entry.count ?? entry.qty ?? 1) };
        }
        return { rid: String(entry ?? ""), qty: 1 };
      });
      const fallbackOwnerUi = sourceCard?.owner || this.pendingAction?.owner || this.charVmToUi.get(1) || "c0";
      const hasDupRes = new Set(normRes.map((x) => x.rid)).size !== normRes.length;
      options = normRes.map(({ rid, qty }, idx) => {
        const row = this.db.get("card", rid) || {};
        const ownerUi = srcChars[idx] != null
          ? (this.charVmToUi.get(Number(srcChars[idx])) || fallbackOwnerUi)
          : fallbackOwnerUi;
        const baseCost = Number(row.cost ?? 0);
        return {
          uid: hasDupRes ? `${rid}@@${idx}` : rid,
          card_id: rid,
          name: this.db.getCardNameText(rid),
          cost: Math.max(0, baseCost),
          base_cost: baseCost,
          x_cost: baseCost === -1,
          owner: ownerUi,
          owner_name: this._unitNameByUi(ownerUi),
          ego_c: String(row.ego_type || ""),
          category: String(row.card_category || "CARD_SKILL"),
          talents: this.db.toArray(row.talent).filter((x) => x && x !== "TALENT_NONE"),
          ...(qty > 1 ? { qty } : {}),
        };
      });
      prompt = fmtPrompt("Choose");
    } else if (iType === "OPTION_SELECT") {
      ui = "option";
      const fallbackOwnerUi = sourceCard?.owner || this.pendingAction?.owner || this.charVmToUi.get(1) || "c0";
      const optList = Array.isArray(ci.candidates_option) ? ci.candidates_option : [];
      options = optList.map((opt, idx) => {
        if (opt && typeof opt === "object") {
          const cid = String(opt.card_res_id || opt.res_id || opt.card_id || "");
          const row = cid ? this.db.get("card", cid) : null;
          const ownerUi = opt.char_id != null
            ? (this.charVmToUi.get(Number(opt.char_id)) || fallbackOwnerUi)
            : fallbackOwnerUi;
          const baseCost = Number(row?.cost ?? opt.cost ?? 0);
          return {
            uid: opt.id ?? opt.option_id ?? opt.index ?? idx,
            card_id: cid,
            name: row ? this.db.getCardNameText(cid) : this.tText(opt.name || opt.title, `Option ${idx + 1}`),
            desc: this.tText(opt.desc, ""),
            cost: Math.max(0, Number(opt.cost ?? row?.cost ?? 0)),
            base_cost: baseCost,
            x_cost: baseCost === -1,
            owner: ownerUi,
            owner_name: this._unitNameByUi(ownerUi),
            ego_c: String(row?.ego_type || ""),
            category: String(row?.card_category || "CARD_SKILL"),
            talents: row ? this.db.toArray(row.talent).filter((x) => x && x !== "TALENT_NONE") : [],
          };
        }
        const sOpt = String(opt);
        const row = this.db.get("card", sOpt);
        const baseCost = Number(row?.cost ?? 0);
        return {
          uid: opt,
          card_id: row ? sOpt : "",
          name: row ? this.db.getCardNameText(sOpt) : this.tText(sOpt, `Option ${idx + 1}`),
          cost: Math.max(0, baseCost),
          base_cost: baseCost,
          x_cost: baseCost === -1,
          owner: fallbackOwnerUi,
          owner_name: this._unitNameByUi(fallbackOwnerUi),
          ego_c: String(row?.ego_type || ""),
          category: String(row?.card_category || "CARD_SKILL"),
          talents: row ? this.db.toArray(row.talent).filter((x) => x && x !== "TALENT_NONE") : [],
        };
      });
      prompt = "Choose an option";
    } else if (iType === "EVENT") {
      ui = "option";
      const evId = String(ci.event_res_id || lastBlk.event_res_id || "");
      const opts = Array.isArray(ci.candidates_option) ? ci.candidates_option : [0, 1];
      options = opts.map((opt, idx) => ({
        uid: opt,
        card_id: "",
        name: this.tText(typeof opt === "string" ? opt : "", `Choice ${idx + 1}`),
        event_res_id: evId,
      }));
      prompt = "Choose an event option";
    }

    const baseAction = this.pendingAction
      ? { ...this.pendingAction, picks: [...(this.pendingAction.picks || [])] }
      : { type: "start_pick", picks: [] };

    return {
      kind: iType,
      interrupt_type: iType,
      skill_type: skillType,
      ui,
      ui_type: uiType,
      prompt,
      count: maxCount,
      min: minCount,
      source_card: sourceCard,
      options,
      action: baseAction,
    };
  }

  async _replayHistory(actions) {
    const savedRedo = this.redoStack;
    await this.startBattle(this.spec);
    this.redoStack = savedRedo;
    for (const a of actions) {
      await this.performAction(a, { _replaying: true, _skipState: true });
    }
  }

  /**
   * Execute a player action inside live `gamecore/`.
   */
  _makeLoopGuard(wt) {
    const isPreview = Boolean(wt?.isPreview || wt?.turnEndHpPreviewing);
    const maxSteps = isPreview ? 400000 : 50000000;
    const maxWallMs = isPreview ? 1200 : 45000;
    const tStart = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    const nowFn = (typeof performance !== "undefined" && performance.now) ? () => performance.now() : () => Date.now();
    const ST = this.mods?.STAT_TYPE || {};
    const snapshotProgress = () => {
      const b = wt?.battle;
      if (!b) return null;
      let monHp = 0, monSh = 0, monTen = 0, alive = 0, dead = 0;
      const mons = b.monsters || [];
      for (let i = 0; i < mons.length; i++) {
        const m = mons[i];
        if (!m) continue;
        const hp = Number(m.status?.info?.[ST.S_CURRENT_HP] ?? 0);
        if (m.dead || m.is_dead || hp <= 0) {
          dead++;
          continue;
        }
        alive++;
        monHp += Math.round(hp);
        monSh += Math.round(Number(m.status?.info?.[ST.S_CURRENT_SHIELD] ?? 0));
        monTen += Math.round(Number(m.status?.info?.[ST.S_CURRENT_TENACITY] ?? 0) * 100);
      }
      const pInfo = b.char?.status?.info;
      const partyHp = Math.round(Number(pInfo?.[ST.S_CURRENT_HP] ?? 0));
      const partySh = Math.round(Number(pInfo?.[ST.S_CURRENT_SHIELD] ?? 0));
      let csSum = 0;
      const csMap = b.csMap || {};
      for (const k in csMap) {
        const c = csMap[k];
        if (c && !c.removed) csSum += Number(c.term_value ?? 1) || 0;
      }
      return {
        monHp, monSh, monTen, alive, dead,
        monCount: mons.length,
        partyHp, partySh,
        wave: Number(b.wave_index ?? 0),
        csSum: Math.round(csSum),
        deckN: (b.deck_info?.hand?.length || 0) * 1000 + (b.deck_info?.exhaust?.length || 0),
      };
    };

    return (modPath, fnName, totalSteps, ins, prevState) => {
      const elapsed = nowFn() - tStart;
      if (isPreview) {
        if (totalSteps > maxSteps || elapsed > maxWallMs) {
          return { ok: false, reason: `Preview aborted: loop exceeded preview budget in ${fnName}` };
        }
        return { ok: true, state: prevState, next: 100000 };
      }
      // Only allow extended budgets inside combat event/skill dispatch loops;
      // low-level pure helpers running >500k ops are guaranteed real bugs.
      const isCombatLoop = /procMotionSkillTriggeredBody|procUseCard|procSkill|procCardEvent|procEvent|procAction|battleCardUse|procTurn/i.test(fnName || "");
      if (!isCombatLoop && totalSteps >= 500000) {
        return {
          ok: false,
          reason: `Infinite loop guard in ${modPath}::${fnName} @${ins?.o} (${ins?.op}) after ${totalSteps.toLocaleString("en-US")} steps`,
        };
      }
      if (totalSteps >= maxSteps || elapsed >= maxWallMs) {
        return {
          ok: false,
          reason: `Loop safety limit reached (${(elapsed / 1000).toFixed(1)}s, ${totalSteps.toLocaleString("en-US")} steps in ${fnName}) — action reverted so the battle stays clean`,
        };
      }
      const cur = snapshotProgress();
      if (!cur) return { ok: false, reason: `Infinite loop guard in ${modPath}::${fnName}` };
      if (!prevState) {
        return { ok: true, state: { prev: cur, exactStalls: 0, noHpStalls: 0 }, next: 100000 };
      }
      const p = prevState.prev;
      const combatProgressed = (
        cur.dead !== p.dead
        || cur.monCount !== p.monCount
        || cur.alive !== p.alive
        || cur.wave !== p.wave
        || (cur.monHp + cur.monSh) < (p.monHp + p.monSh)
        || cur.monTen < p.monTen
        || cur.partyHp < p.partyHp
      );
      const anyStateChanged = combatProgressed
        || cur.monHp !== p.monHp
        || cur.monSh !== p.monSh
        || cur.partySh !== p.partySh
        || cur.csSum !== p.csSum
        || cur.deckN !== p.deckN;
      const exactStalls = anyStateChanged ? 0 : prevState.exactStalls + 1;
      const noHpStalls = combatProgressed ? 0 : prevState.noHpStalls + 1;
      if (exactStalls >= 2) {
        return {
          ok: false,
          reason: `Infinite loop detected in ${fnName} (battle state stopped changing after ${totalSteps.toLocaleString("en-US")} steps) — action reverted`,
        };
      }
      if (noHpStalls >= 3) {
        return {
          ok: false,
          reason: `Infinite loop detected in ${fnName} (no enemy HP, shield, tenacity, or kill progress after ${totalSteps.toLocaleString("en-US")} steps) — action reverted`,
        };
      }
      return { ok: true, state: { prev: cur, exactStalls, noHpStalls }, next: 100000 };
    };
  }

  async performAction(action, opts = {}) {
    if (!this.wt) throw new Error("No active gamecore battle");
    const isReplaying = Boolean(opts._replaying || opts.replaying);
    const skipState = Boolean(opts._skipState);
    const isNested = Boolean(opts._nested);
    const type = String(action?.type || "");

    if (this._hasPendingInterrupt()) {
      const curPicks = Array.isArray(this.pendingAction?.picks) ? this.pendingAction.picks : [];
      const inPicks = Array.isArray(action?.picks) ? action.picks : [];
      if (type === "cancel_pending") {
        const pt = String(this.pendingAction?.type || "");
        if (pt && pt !== "start_pick" && pt !== "end") {
          await this._restoreToHistory(this.actionHistory.length);
        }
        return this.getState();
      }
      if (this._samePendingBase(this.pendingAction, action) && inPicks.length > curPicks.length) {
        const { wt, mods } = this;
        const { BattleProc, LogicState } = mods;
        const bp = BattleProc.getInstance();
        const prevLoopGuard = this.vm.onLoopBudget || null;
        const prevSkipDispB = this._skipCardDisplay;
        const prevLeanB = this._leanClientData;
        this._leanClientData = true;
        if (isReplaying) this._skipCardDisplay = true;
        this.vm.onLoopBudget = this._makeLoopGuard(wt);
        const consumed = [...curPicks];
        const batchBlk = this.lastInterruptBlock;
        let batchPreSnap = null;
        if (!isReplaying && !wt.isPreview && !wt.turnEndHpPreviewing) {
          try { batchPreSnap = this._capturePreviewSnap(); } catch (err) { this._recordWarning("snap_capture", err?.message || err); batchPreSnap = null; }
        }
        try {
        for (let i = curPicks.length; i < inPicks.length; i++) {
          if (!this._hasPendingInterrupt()) break;
          const prevCi = wt.battle.current_interrupt;
          const prevBlk = this.lastInterruptBlock;
          this.lastInterruptBlock = null;
          await this._resolveOneInterrupt(wt, bp, inPicks[i]);
          if (this._hasPendingInterrupt() && !this.lastInterruptBlock) {
            this.lastInterruptBlock = prevBlk;
          }
          if (this._hasPendingInterrupt() && wt.battle.current_interrupt === prevCi) {
            break;
          }
          consumed.push(inPicks[i]);
        }
        } catch (err) {
          if (batchPreSnap) {
            try {
              this._restorePreviewSnap(batchPreSnap, false);
              this.logGen += 1;
              this._previewCacheKey = "";
              this._previewCache.clear();
            } catch (restoreErr) { this._recordWarning("snap_restore", restoreErr?.message || restoreErr); }
          }
          this.lastInterruptBlock = batchBlk;
          throw err;
        } finally {
          this._leanClientData = prevLeanB;
          this._skipCardDisplay = prevSkipDispB;
          this.vm.onLoopBudget = prevLoopGuard;
        }
        if (this._hasPendingInterrupt()) {
          this.pendingAction = { ...this.pendingAction, picks: consumed };
        } else {
          const completed = { ...this.pendingAction, picks: consumed };
          this.pendingAction = null;
          this.lastInterruptBlock = null;
          if (completed.type !== "start_pick") this.actionHistory.push(completed);
          else this.spec = { ...this.spec, start_picks: consumed };
          if (!isReplaying) this.redoStack = [];
          if (wt.battle.current_state === LogicState.MainPhase && !wt.battle.game_end && !this.result) {
            wt.setStateMain({ state: LogicState.MainPhaseAutoAvailable });
          }
        }
        this._syncMonsterUids();
        this._checkResult();
        return skipState ? null : this.getState();
      }
      if (this.pendingAction?.type === "start_pick") {
        throw new Error("A start-of-battle choice must be completed before taking another action");
      }
      await this._restoreToHistory(this.actionHistory.length);
    }

    const { wt, mods } = this;
    const { BattleProc, LogicState, STAT_TYPE } = mods;
    const bp = BattleProc.getInstance();
    const wantUndoSnap = !isReplaying && !isNested && !opts._noUndoSnap && !wt.isPreview && !wt.turnEndHpPreviewing && type !== "auto_step";
    const preHistLen = this.actionHistory.length;
    let preUndoSnap = null;
    if (wantUndoSnap) {
      try { preUndoSnap = this._capturePreviewSnap(); } catch (err) { this._recordWarning("snap_capture", err?.message || err); preUndoSnap = null; }
    }
    const pushPreUndoSnap = () => {
      if (!preUndoSnap) return;
      while (this._undoStack.length && this._undoStack[this._undoStack.length - 1].histLen >= preHistLen) {
        this._undoStack.pop();
      }
      this._undoStack.push({ histLen: preHistLen, snap: preUndoSnap });
      if (this._undoStack.length > this._undoMax) this._undoStack.shift();
      preUndoSnap = null;
    };
    const recordAction = (act) => {
      pushPreUndoSnap();
      this.actionHistory.push(act);
      if (!isReplaying) this.redoStack = [];
    };

    if (
      (type === "play" || type === "end" || type === "ego" || type === "auto_step")
      && wt.battle.current_state === LogicState.MainPhase
    ) {
      wt.setStateMain({ state: LogicState.MainPhaseAutoAvailable });
    }

    const drainActionPicks = async (baseAct, inPicks) => {
      const picks = Array.isArray(inPicks) ? inPicks : [];
      const consumed = [];
      for (const pk of picks) {
        if (!this._hasPendingInterrupt()) break;
        const prevBlk = this.lastInterruptBlock;
        this.lastInterruptBlock = null;
        try {
          await this._resolveOneInterrupt(wt, bp, pk);
        } catch (err) {
          this.lastInterruptBlock = prevBlk;
          throw err;
        }
        if (this._hasPendingInterrupt() && !this.lastInterruptBlock) {
          this.lastInterruptBlock = prevBlk;
        }
        consumed.push(pk);
      }
      if (this._hasPendingInterrupt()) {
        pushPreUndoSnap();
        this.pendingAction = { ...baseAct, picks: consumed };
        return true;
      }
      this.pendingAction = null;
      this.lastInterruptBlock = null;
      recordAction(consumed.length ? { ...baseAct, picks: consumed } : baseAct);
      return false;
    };

    const prevLoopGuard = this.vm.onLoopBudget || null;
    const prevSkipDisp = this._skipCardDisplay;
    const prevLean = this._leanClientData;
    this._leanClientData = true;
    if (isReplaying) this._skipCardDisplay = true;
    this.vm.onLoopBudget = this._makeLoopGuard(wt);
    try {
      this.lastInterruptBlock = null;

      if (type === "play") {
        const cardId = Number(action.uid);
        const cardObj = wt.battle.cardMap[cardId];
        if (!cardObj) throw Object.assign(new Error(`Card #${cardId} not found`), { _vmUntouched: true });

        let targetVmId = -1;
        if (action.target != null && action.target !== "") {
          targetVmId = this.monUiToVm.get(String(action.target))
            ?? this.charUiToVm.get(String(action.target))
            ?? Number(action.target);
        }
        if (!Number.isFinite(targetVmId) || targetVmId < 0) {
          const cRow = this.db.get("card", cardObj.res_id) || {};
          targetVmId = this._defaultMonsterTargetVm(wt, cardId, cRow.target_for_ui);
        }

        const cardResId = cardObj?.res_id || "";
        const ownerUi = this.charVmToUi.get(Number(cardObj?.char_id)) || "c0";
        const targetUi = this.monVmToUi.get(targetVmId) || this.charVmToUi.get(targetVmId) || null;

        if (typeof wt.isCardAvailable === "function" && !wt.isCardAvailable(cardId)) {
          throw Object.assign(new Error(`Card ${this._cardDisplayName(cardObj)} (${cardObj.res_id}) is unplayable`), { _vmUntouched: true });
        }
        const actCtx = this._beginBattleAction(wt);
        const res = await bp.battleCardUse(wt, { source_id: cardId, target_id: targetVmId });
        if (!this._hasPendingInterrupt() && typeof wt.checkCardBind === "function") {
          try { wt.checkCardBind(); } catch (err) { this._recordWarning('checkCardBind', err?.message || err); }
        }
        this._syncMonsterUids();

        const blocks = res?.battle_info?.action_blocks || [];
        const emittedCard = this._consumeActionBlocks(blocks, {
          ...actCtx,
          fallbackCard: { uid: cardId, card_id: cardResId, owner: ownerUi, target: targetUi },
        });
        if (!emittedCard && cardResId) {
          const playedName = this._cardDisplayName(cardObj || { res_id: cardResId });
          this._emit("card", `${this._unitNameByUi(ownerUi)} plays ${playedName}`, {
            card: cardId, card_id: cardResId, owner: ownerUi, target: targetUi,
          });
        }
        const baseAct = { type: "play", uid: cardId, ...(cardResId ? { card_id: cardResId } : {}), ...(ownerUi ? { owner: ownerUi } : {}), ...(action.target != null ? { target: action.target } : {}) };
        await drainActionPicks(baseAct, action.picks);
      } else if (type === "end") {
        const actCtx = this._beginBattleAction(wt);
        this.lastPlayedCardName = "";
        this.lastMonsterCardName = "";
        this._emit("turn", `Turn ${actCtx.turnBefore} ends`);
        const res = await bp.battleEndOfTurn(wt, {});
        this._syncMonsterUids();
        this._consumeActionBlocks(res?.battle_info?.action_blocks || [], actCtx);
        await drainActionPicks({ type: "end" }, action.picks);
      } else if (type === "auto_step") {
        const handIds = [...(wt.battle.deck_info.hand || [])];
        const playableId = handIds.find((id) => this._cardView(id)?.playable);
        if (playableId != null) {
          const pCard = wt.battle.cardMap?.[Number(playableId)];
          const pRow = pCard ? (this.db.get("card", pCard.res_id) || {}) : {};
          const targetVm = this._defaultMonsterTargetVm(wt, Number(playableId), pRow.target_for_ui);
          return this.performAction({
            type: "play",
            uid: playableId,
            target: targetVm >= 0 ? (this.monVmToUi.get(targetVm) || null) : null,
          }, opts);
        }
        return this.performAction({ type: "end" }, opts);
      } else if (type === "auto_turn") {
        const startTurn = Number(wt.battle.turn || 1);
        for (let guard = 0; guard < 40 && !this.result && !this._hasPendingInterrupt(); guard++) {
          if (Number(wt.battle.turn || 1) !== startTurn) break;
          await this.performAction({ type: "auto_step" }, opts);
        }
      } else if (type === "auto_battle") {
        for (let guard = 0; guard < 200 && !this.result && !this._hasPendingInterrupt(); guard++) {
          await this.performAction({ type: "auto_step" }, opts);
        }
      } else if (type === "ego") {
        const epDeck = Array.isArray(wt.battle.ep_skill_deck) ? wt.battle.ep_skill_deck : [];
        let slot = Number(action.slot);
        if (!Number.isInteger(slot) && action.owner != null) {
          const ownerFromUi = this.charUiToVm.get(String(action.owner));
          if (ownerFromUi != null) {
            const matchOwner = (entry) => entry && (Number(entry.char_id) === Number(ownerFromUi) || String(entry.owner || "") === String(action.owner));
            slot = epDeck.findIndex((entry, i) => i < 3 && matchOwner(entry));
            if (slot < 0 && matchOwner(wt.battle.temp_ep_skill_slot)) slot = 3;
          }
        }
        const tempSlot = slot === 3;
        if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw Object.assign(new Error(`Invalid Ego slot: ${action.slot}`), { _vmUntouched: true });
        const entry = tempSlot ? wt.battle.temp_ep_skill_slot : epDeck[slot];
        if (!entry) throw Object.assign(new Error(`No Ego skill in slot ${slot}`), { _vmUntouched: true });

        const ownerVm = Number(entry.char_id);
        if (!Number.isFinite(ownerVm)) throw Object.assign(new Error(`Ego slot ${slot} has no valid owner`), { _vmUntouched: true });
        let targetVmId = -1;
        if (action.target != null && action.target !== "") {
          targetVmId = this.monUiToVm.get(String(action.target))
            ?? this.charUiToVm.get(String(action.target))
            ?? Number(action.target);
        }
        const resId = String(entry.card_res_id ?? entry.res_id ?? entry.skill?.res_id ?? entry.card?.res_id ?? "");
        if (!Number.isFinite(targetVmId) || targetVmId < 0) {
          const epCid = Number(entry.card_id ?? entry.id);
          const epTgtType = String((resId ? this.db.get("card", resId)?.target_for_ui : null) || "TARGET_NONE");
          targetVmId = this._defaultMonsterTargetVm(wt, epCid, epTgtType);
        }

        const entryView = this._epEntryView(entry, slot);
        const cardUid = [entry.card_id, entry.id, entry.skill?.id, entry.card?.id]
          .map((v) => Number(v)).find((v) => Number.isFinite(v)) ?? 0;
        const ownerUi = entryView.owner
          || this.charVmToUi.get(entry.isPartner ? ownerVm - 3 : ownerVm)
          || String(action.owner || "c0");
        const targetUi = this.monVmToUi.get(targetVmId) || this.charVmToUi.get(targetVmId) || null;

        const firstMatch = tempSlot ? -1 : epDeck.findIndex((e, i) => i < 3 && Number(e?.char_id) === ownerVm);
        const swapped = firstMatch >= 0 && firstMatch !== slot;
        if (swapped) {
          const first = epDeck[firstMatch];
          epDeck[firstMatch] = epDeck[slot];
          epDeck[slot] = first;
        }

        const optArg = action.option_select ?? (Array.isArray(action.picks) && action.picks.length === 1 && !Array.isArray(action.picks[0]) ? action.picks[0] : undefined);
        const actCtx = this._beginBattleAction(wt);
        let res;
        try {
          res = await bp.battleEpSkillUse(
            wt, ownerVm, targetVmId,
            Boolean(action.is_temp_ep_skill ?? tempSlot),
            Boolean(wt.battle.game_result?.game_end),
            optArg,
          );
        } finally {
          if (swapped) {
            const liveDeck = Array.isArray(wt.battle.ep_skill_deck) ? wt.battle.ep_skill_deck : epDeck;
            const first = liveDeck[firstMatch];
            liveDeck[firstMatch] = liveDeck[slot];
            liveDeck[slot] = first;
          }
        }
        this._syncMonsterUids();
        const blocks = res?.battle_info?.action_blocks || [];
        const emittedCard = this._consumeActionBlocks(blocks, {
          ...actCtx,
          ego: true, egoKind: entryView.kind, epCost: entryView.cost,
          fallbackCard: { uid: cardUid, card_id: resId, owner: ownerUi, target: targetUi },
        });
        if (!emittedCard && resId) {
          const ownerName = this._unitNameByUi(ownerUi);
          const skillKind = entryView.kind === "partner" ? "Partner Skill" : "Ego Skill";
          this.lastPlayedCardName = entryView.name || this.db.getCardNameText(resId);
          this._emit("ego", `${ownerName} uses ${skillKind} ${this.lastPlayedCardName}${targetUi ? ` on ${this._unitNameByUi(targetUi)}` : ""}`, {
            card: cardUid, card_id: resId, owner: ownerUi, target: targetUi,
            ego: true, partner: entryView.kind === "partner", ep_cost: entryView.cost,
          });
        }
        const baseAct = {
          type: "ego", slot,
          ...(action.owner != null ? { owner: action.owner } : {}),
          ...(action.target != null ? { target: action.target } : {}),
          ...(action.option_select != null ? { option_select: action.option_select } : {}),
        };
        await drainActionPicks(baseAct, optArg !== undefined ? [] : action.picks);
      } else if (type === "ap" && action.ap != null) {
        wt.battle.energy = Math.max(0, Number(action.ap));
        this._refreshCards(wt);
        recordAction({ type: "ap", ap: wt.battle.energy });
      } else if (type === "ep" && (action.ep != null || action.ap != null)) {
        const requestedEp = Number(action.ep ?? action.ap);
        if (Number.isFinite(requestedEp)) {
          const epMax = Number(wt.battle.ep_max ?? this.spec?.ep_max ?? 700);
          wt.battle.ep = Math.max(0, Math.min(epMax, Math.round(requestedEp * 100)));
          this._refreshCards(wt);
          recordAction({ type: "ep", ep: requestedEp });
        }
      } else if (type === "ep_reroll") {
        const pool = [
          ...(Array.isArray(wt.battle.ep_skill_deck) ? wt.battle.ep_skill_deck : []),
          ...(Array.isArray(wt.battle.used_ep_skill_deck) ? wt.battle.used_ep_skill_deck : []),
        ].filter(Boolean);
        if (pool.length > 1) this.db.shuffle(this.uctx, mods.SEED_TYPE.INGAME, pool);
        while (pool.length < 3) pool.push(null);
        wt.battle.ep_skill_deck = pool;
        wt.battle.used_ep_skill_deck = [];
        this._emit("lab", "[lab] Reroll Ego / Partner skill slots");
        recordAction({ type: "ep_reroll" });
      } else if (type === "fetch" && action.card_id) {
        const resId = String(action.card_id);
        if (!this.db.get("card", resId)) throw new Error(`Unknown card ${resId}`);
        const bcp = mods.BattleCardProc.getInstance();
        const ownerKey = action.owner != null ? String(action.owner) : "";
        const ownerVm = this.charUiToVm.get(ownerKey) ?? this.charResToVm.get(ownerKey) ?? (wt.battle.chars[0]?.id ?? 1);
        let nextId = 2000;
        for (const k of Object.keys(wt.battle.cardMap || {})) {
          const n = Number(k);
          if (Number.isFinite(n) && n < 90000 && n >= nextId) nextId = n + 1;
        }
        const card = bcp.createBattleCard(wt, { id: nextId, res_id: resId, char_id: Number(ownerVm) });
        card.created = true;
        this._setCardPlace(wt, card.id, mods.CARD_PLACE.CARD_PLACE_HAND);
        wt.battle.deck_info.all.push(card.id);
        wt.battle.deck_info.hand.push(card.id);
        if (typeof wt.checkCardBind === "function") { try { wt.checkCardBind(); } catch (err) { this._recordWarning('checkCardBind', err?.message || err); } }
        this._refreshCards(wt);
        this._emit("lab", `[lab] Added ${this.db.getCardNameText(resId)} to hand`);
        recordAction({ type: "fetch", card_id: resId, ...(ownerKey ? { owner: ownerKey } : {}) });
      } else if (type === "cancel_pending") {
        return this.getState();
      } else if (type === "lab_crit") {
        const mode = String(action.mode || action.crit_mode || "random").toLowerCase();
        this.critMode = (mode === "always" || mode === "never" || mode === "expected") ? mode : "random";
        this._critState.mode = this.critMode;
        const note = this.critMode === "expected"
          ? "expected (weighted expected DMG runs in Compare tab; live hits use normal RNG)"
          : this.critMode;
        this._emit("lab", `[lab] Crit mode set to ${note}`);
        recordAction({ type: "lab_crit", mode: this.critMode });
      } else if (type === "lab_deck_to_discard") {
        const moved = wt.battle.deck_info.deck.splice(0);
        for (const cid of moved) {
          this._setCardPlace(wt, cid, mods.CARD_PLACE.CARD_PLACE_DISCARD);
          wt.battle.deck_info.discard.push(cid);
        }
        this._refreshCards(wt);
        this._emit("lab", `[lab] Moved ${moved.length} card(s) from deck to discard`);
        recordAction({ type: "lab_deck_to_discard" });
      } else if (type === "lab_draw") {
        const reqCount = Math.max(1, Math.min(20, Math.trunc(Number(action.count ?? 1)) || 1));
        const { EventSystemClass, EVENT_TYPE_COND } = mods;
        const CP = mods.CARD_PLACE;
        const wasGameEnd = Boolean(wt.battle.game_end);
        const actCtx = this._beginBattleAction(wt);
        const hasStart = typeof bp.startBattleAction === "function";
        if (hasStart) bp.startBattleAction(wt);
        const drawnIds = [];
        let handFull = false;
        let shuffledOnce = false;
        for (let i = 0; i < reqCount; i++) {
          let candidates = typeof wt.getDrawableDeckCards === "function"
            ? wt.getDrawableDeckCards()
            : (wt.battle.deck_info.deck || []).slice();
          if (!candidates.length && (wt.battle.deck_info.discard?.length || 0) > 0 && !shuffledOnce) {
            shuffledOnce = true;
            if (typeof wt.shuffleCard === "function") wt.shuffleCard();
            candidates = typeof wt.getDrawableDeckCards === "function"
              ? wt.getDrawableDeckCards()
              : (wt.battle.deck_info.deck || []).slice();
          }
          if (!candidates.length) break;
          const cid = candidates[0];
          const deck = wt.battle.deck_info.deck || [];
          const idx = deck.indexOf(cid);
          if (idx < 0) break;
          const ok = typeof wt.pushHand === "function"
            ? wt.pushHand(cid, { isDraw: true, not_toast: true })
            : (wt.battle.deck_info.hand.push(cid), true);
          if (!ok) { handFull = true; break; }
          deck.splice(idx, 1);
          drawnIds.push(cid);
        }
        for (const cid of drawnIds) {
          this._setCardPlace(wt, cid, CP.CARD_PLACE_HAND, undefined, undefined, true);
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_DRAW, CP.CARD_PLACE_DECK, cid);
        }
        if (drawnIds.length) {
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_AMOUNT, CP.CARD_PLACE_DECK);
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_AMOUNT_SET, CP.CARD_PLACE_DECK);
          for (const cid of drawnIds) {
            EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_MOVE_TO, CP.CARD_PLACE_HAND, cid);
            EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_MOVE_TO_NOT_FROM_USED, CP.CARD_PLACE_HAND, cid);
          }
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_AMOUNT, CP.CARD_PLACE_HAND);
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_AMOUNT_SET, CP.CARD_PLACE_HAND);
          EventSystemClass?.procCardEvent?.(wt, EVENT_TYPE_COND.CONDITION_CARD_AMOUNT_COMPARE, CP.CARD_PLACE_NONE);
          if (typeof wt.checkOrleaCreation === "function") { try { wt.checkOrleaCreation(); } catch (err) { this._recordWarning("checkOrleaCreation", err?.message || err); } }
          if (typeof wt.checkCardBind === "function") { try { wt.checkCardBind(); } catch (err) { this._recordWarning("checkCardBind", err?.message || err); } }
          if (typeof wt.checkLightDark === "function") { try { wt.checkLightDark(); } catch (err) { this._recordWarning("checkLightDark", err?.message || err); } }
          if (typeof wt.settleReactions === "function") { try { wt.settleReactions(); } catch (err) { this._recordWarning("settleReactions", err?.message || err); } }
          else if (typeof wt.procSkillTriggered === "function") { try { wt.procSkillTriggered(true, true); } catch (err) { this._recordWarning("procSkillTriggered", err?.message || err); } }
        }
        let battleInfo = null;
        if (hasStart && typeof bp.finishBattleAction === "function" && wt.uctx) {
          battleInfo = await bp.finishBattleAction(wt.uctx, wasGameEnd);
        } else {
          this._refreshCards(wt);
        }
        const blocks = battleInfo?.action_blocks || wt.battle.action_blocks || [];
        if (blocks.length) this._consumeActionBlocks(blocks, actCtx);
        const names = drawnIds.map((cid) => this.db.getCardNameText(wt.battle.cardMap?.[cid]?.res_id || "")).filter(Boolean);
        if (drawnIds.length) {
          this._emit("lab", `[lab] Drew ${drawnIds.length} card${drawnIds.length === 1 ? "" : "s"}: ${names.join(", ")}`);
        } else {
          this._emit("lab", `[lab] Draw skipped (${handFull ? "hand full" : "no drawable cards in deck/discard"})`);
        }
        recordAction({ type: "lab_draw", count: reqCount });
      } else if (type === "stress" && (action.unit ?? action.owner) != null && (action.value ?? action.ap) != null) {
        const who = action.unit ?? action.owner;
        const rawVal = Math.max(0, Number(action.value ?? action.ap));
        const vmId = this.charUiToVm.get(String(who)) ?? Number(who);
        const bsw = wt.battle_stage_worktable;
        const sc = this._stageChar(vmId);
        const cu = wt.battle.chars.find((u) => Number(u.id) === vmId);
        const { StressProc } = mods;
        if (sc || cu) {
          const uiUid = this.charVmToUi.get(Number(vmId)) || String(who);
          const old = Number(sc?.ego_stress ?? cu?.stress ?? 0);
          const wasGameEnd = Boolean(wt.battle.game_end);
          const actCtx = this._beginBattleAction(wt);
          const hasStart = typeof bp.startBattleAction === "function";
          if (hasStart) bp.startBattleAction(wt);
          if (sc && typeof StressProc?.setEgoStress === "function") {
            StressProc.setEgoStress(sc, rawVal, true);
          } else if (sc) {
            sc.ego_stress = rawVal;
          }
          const next = Number(sc?.ego_stress ?? rawVal);
          if (cu) cu.stress = next;
          this._emit("lab", `[lab] ${this._unitNameByUi(uiUid)}: Stress ${old} → ${next}`);
          if (next !== old) {
            this._emit("stress", `${this._unitNameByUi(uiUid)} Stress ${old} → ${next}`, {
              char: uiUid, from: old, to: next, delta: next - old,
            });
          }
          let colActs = null;
          if (sc && this.spec?.stress_on !== false && !sc.collapse_on && typeof StressProc?.checkCollapse === "function") {
            const didCol = await StressProc.checkCollapse(bsw, { char: sc, prev: old, next });
            if (didCol) {
              if (typeof StressProc.onGainCollapseCard === "function") {
                colActs = await StressProc.onGainCollapseCard(wt, sc);
              }
              if (typeof StressProc.checkLinkCrash === "function") {
                await StressProc.checkLinkCrash(wt, sc);
              }
            }
          }
          let battleInfo = null;
          if (hasStart && typeof bp.finishBattleAction === "function" && wt.uctx) {
            battleInfo = await bp.finishBattleAction(wt.uctx, wasGameEnd);
          } else {
            this._refreshCards(wt);
          }
          const blocks = battleInfo?.action_blocks || wt.battle.action_blocks || [];
          if (blocks.length) this._consumeActionBlocks(blocks, actCtx);
          if (Array.isArray(colActs) && colActs.length && !blocks.length) {
            this._consumeActionBlocks([{ actions: colActs }], actCtx);
          }
          recordAction({ type: "stress", owner: String(who), ap: next });
        }
      } else if (type === "lab_hp") {
        if (action.target != null || action.wave != null) {
          const mons = action.target != null
            ? wt.battle.monsters.filter((x) => Number(x.id) === (this.monUiToVm.get(String(action.target)) ?? Number(action.target)))
            : wt.battle.monsters.filter((x) => this._isMonAlive(x));
          for (const m of mons) {
            if (action.hp != null) m.status.info[STAT_TYPE.S_CURRENT_HP] = Math.max(1, Math.min(Number(m.status.info[STAT_TYPE.S_HP] || action.hp), Number(action.hp)));
          }
        } else {
          const ch = wt.battle.char.status.info;
          if (action.hp != null) ch[STAT_TYPE.S_CURRENT_HP] = Math.max(0, Math.min(Number(ch[STAT_TYPE.S_HP] || 1), Number(action.hp)));
          if (action.shield != null) ch[STAT_TYPE.S_CURRENT_SHIELD] = Math.max(0, Number(action.shield));
        }
        this._refreshCards(wt);
        recordAction({ ...action });
      } else if (type === "lab_mon" && action.target != null) {
        const vmId = this.monUiToVm.get(String(action.target)) ?? Number(action.target);
        const m = wt.battle.monsters.find((x) => Number(x.id) === vmId);
        if (m) {
          if (action.hp != null) {
            const maxHp = Number(m.status.info[STAT_TYPE.S_HP] ?? m.status.info[STAT_TYPE.S_HP_INIT] ?? 0);
            const rawHp = Math.max(0, Number(action.hp));
            m.status.info[STAT_TYPE.S_CURRENT_HP] = maxHp > 0 ? Math.min(maxHp, rawHp) : rawHp;
          }
          if (action.shield != null) m.status.info[STAT_TYPE.S_CURRENT_SHIELD] = Math.max(0, Number(action.shield));
          const cd = action.countdown ?? action.mon_turn;
          if (cd != null) m.mon_turn = Math.max(0, Number(cd));
          if (action.tenacity != null) {
            m.ego_field_value = Math.max(0, Number(action.tenacity));
            if (m.ego_field_value > 0) m.ego_breaked = false;
          }
          this._refreshCards(wt);
          recordAction({ ...action });
        }
      } else if (type === "lab_immortal") {
        this.immortal = action.enabled !== undefined ? Boolean(action.enabled) : !this.immortal;
        recordAction({ type: "lab_immortal", enabled: this.immortal });
      } else if (type === "lab_cs" && action.cs_id) {
        const csp = mods.ContinueSkillProc.getInstance();
        const partyId = wt.battle.char.id;
        const tKey = String(action.target || "party");
        const targetId = tKey === "party" ? partyId : (this.charUiToVm.get(tKey) ?? this.monUiToVm.get(tKey) ?? partyId);
        const csId = String(action.cs_id).trim();
        const rawVal = Number(action.value ?? 1);
        const val = Number.isFinite(rawVal) ? Math.trunc(rawVal) : 1;
        const csRow = this.db?.get?.("cs", csId);
        const allowNeg = String(csRow?.cs_buff_type || "").toUpperCase() === "CS_BUFF_DEBUFF";
        const isSet = action.mode === "set";
        if (action.remove || val === 0 || (val < 0 && !allowNeg)) {
          for (const [k, v] of Object.entries(wt.battle.csMap || {})) {
            if (!v || v.removed) continue;
            if (Number(v.action_target_id) === Number(targetId) && String(v.res_id || v.show_cs_res_id || "") === csId) {
              if (typeof csp.removeContinueSkill === "function") {
                try { csp.removeContinueSkill(wt, Number(v.id ?? k)); } catch (_) { v.removed = true; }
              } else {
                v.removed = true;
              }
            }
          }
        } else {
          const MATHSIGN = this.mods.MATHSIGN || { MATHSIGN_ADD: "MATHSIGN_ADD", MATHSIGN_SET: "MATHSIGN_SET" };
          const CS_ORIGIN = this.mods.CS_ORIGIN || { CHEAT: "CHEAT" };
          const sign = isSet ? (MATHSIGN.MATHSIGN_SET ?? "MATHSIGN_SET") : (MATHSIGN.MATHSIGN_ADD ?? "MATHSIGN_ADD");
          csp.procAddCS(wt, targetId, csId, val, targetId, false, sign, false, false, targetId, -1, { origin: CS_ORIGIN.CHEAT ?? "CHEAT" });
        }
        this._refreshCards(wt);
        recordAction({ ...action });
      } else {
        throw new Error(`Action "${type}" is not yet supported by gamecore VM`);
      }

      this._syncMonsterUids();
      this._checkResult();
      return skipState ? null : this.getState(null, null, isReplaying ? { skipLiveCards: true } : undefined);
    } catch (err) {
      if (preUndoSnap && !wt.isPreview && !wt.turnEndHpPreviewing) {
        try {
          this._restorePreviewSnap(preUndoSnap, false);
          this.logGen += 1;
          this._previewCacheKey = "";
          this._previewCache.clear();
        } catch (restoreErr) { this._recordWarning("snap_restore", restoreErr?.message || restoreErr); }
      }
      throw err;
    } finally {
      this._leanClientData = prevLean;
      this._skipCardDisplay = prevSkipDisp;
      this.vm.onLoopBudget = prevLoopGuard;
      if (
        wt.battle
        && !wt.battle.game_end
        && !this.result
        && !this._hasPendingInterrupt(wt)
        && wt.battle.current_state === LogicState.MainPhase
      ) {
        wt.setStateMain({ state: LogicState.MainPhaseAutoAvailable });
      }
    }
  }

  async _restoreToHistory(targetLen, savedRedo = null) {
    const redoKeep = savedRedo !== null ? savedRedo : this.redoStack;
    while (this._undoStack.length && this._undoStack[this._undoStack.length - 1].histLen > targetLen) {
      this._undoStack.pop();
    }
    const top = this._undoStack.length ? this._undoStack[this._undoStack.length - 1] : null;
    if (top && top.histLen === targetLen) {
      this._undoStack.pop();
      this._restorePreviewSnap(top.snap, false);
      this.redoStack = redoKeep;
      this.logGen += 1;
      this._previewCacheKey = "";
      this._previewCache.clear();
      return true;
    }
    const replay = this.actionHistory.slice(0, targetLen);
    await this._replayHistory(replay);
    this.redoStack = redoKeep;
    return false;
  }

  async undo() {
    if (!this.spec) return this.getState();
    if (this._hasPendingInterrupt() && this.pendingAction?.type !== "start_pick") {
      await this._restoreToHistory(this.actionHistory.length);
      return this.getState();
    }
    if (this.actionHistory.length === 0) return this.getState();
    const popped = this.actionHistory[this.actionHistory.length - 1];
    const targetLen = this.actionHistory.length - 1;
    let afterSnap = null;
    try { afterSnap = this._capturePreviewSnap({ includeRedo: false }); } catch (err) { this._recordWarning("snap_capture", err?.message || err); afterSnap = null; }
    const preLogBeforeRestore = this.log.slice();
    const nextRedo = [...this.redoStack, popped];
    const usedSnap = await this._restoreToHistory(targetLen, nextRedo);
    if (usedSnap && afterSnap) {
      const logTail = preLogBeforeRestore.slice(this.log.length);
      this.redoStack[this.redoStack.length - 1] = { action: popped, snap: afterSnap, logTail };
    }
    return this.getState();
  }

  async redo() {
    if (!this.spec || this.redoStack.length === 0 || this._hasPendingInterrupt()) return this.getState();
    const entry = this.redoStack.pop();
    const remainingRedo = this.redoStack;
    const isWrapped = entry && typeof entry === "object" && entry.action && entry.snap;
    const preLen = this.actionHistory.length;
    try {
      const preSnap = this._capturePreviewSnap({ includeRedo: false });
      while (this._undoStack.length && this._undoStack[this._undoStack.length - 1].histLen >= preLen) {
        this._undoStack.pop();
      }
      this._undoStack.push({ histLen: preLen, snap: preSnap });
      if (this._undoStack.length > this._undoMax) this._undoStack.shift();
    } catch (err) { this._recordWarning("snap_capture", err?.message || err); }
    if (isWrapped) {
      const baseLogLen = this.log.length;
      const baseHistLen = this.actionHistory.length;
      this._restorePreviewSnap(entry.snap, false);
      this.log.length = baseLogLen;
      for (const le of entry.logTail || []) this.log.push(le);
      this.actionHistory.length = baseHistLen;
      this.actionHistory.push(entry.action);
      this.redoStack = remainingRedo;
      this.logGen += 1;
      this._previewCacheKey = "";
      this._previewCache.clear();
      return this.getState();
    }
    await this.performAction(entry, { _replaying: true, _skipState: true });
    this.redoStack = remainingRedo;
    return this.getState();
  }

  _previewStateSig() {
    return `${this.logGen}:${this.actionHistory.length}:${this.log.length}:${this.waveIdx}:${this.critMode}:${this.result || ""}`;
  }

  _capturePreviewSnap({ includeRedo = true } = {}) {
    const wt = this.wt;
    const uctx = this.uctx;
    const bsw = wt.battle_stage_worktable;
    const biw = wt.battleInitWorktable;
    const rngSeeds = [];
    if (uctx?.random?.userRandoms instanceof Map) {
      for (const [k, r] of uctx.random.userRandoms.entries()) {
        rngSeeds.push([k, r.state, r.modulus, r.multiplier, r.increment]);
      }
    }
    let simInst = null;
    if (typeof this._CardProc?.captureSimInstanceState === "function") {
      try { simInst = fastClone(this._CardProc.captureSimInstanceState(wt)); }
      catch (err) { simInst = null; this._recordWarning("snap_capture", err?.message || err); }
    }
    return {
      battle: fastClone(wt.battle),
      stage: bsw?.battle_stage ? fastClone(bsw.battle_stage) : null,
      init: biw?.battle_init ? fastClone(biw.battle_init) : null,
      simInst,
      wtFlags: {
        isPreview: wt.isPreview,
        turnEndHpPreviewing: wt.turnEndHpPreviewing,
        monster_card_using: wt.monster_card_using,
        preSkillEvalDepth: wt.preSkillEvalDepth,
        checking_light_dark: wt.checking_light_dark,
        immediatePassiveCSLogScopeDepth: wt.immediatePassiveCSLogScopeDepth,
        monsterHitBatchDepth: wt.monsterHitBatchDepth,
        monsterHitBatchSlots: wt.monsterHitBatchSlots ? fastClone(wt.monsterHitBatchSlots) : wt.monsterHitBatchSlots,
        cardUseOccurContext: wt.cardUseOccurContext ? fastClone(wt.cardUseOccurContext) : wt.cardUseOccurContext,
        cardUseOccurTriggerCard: wt.cardUseOccurTriggerCard ? fastClone(wt.cardUseOccurTriggerCard) : wt.cardUseOccurTriggerCard,
        cardUseOccurFinishMove: wt.cardUseOccurFinishMove,
        waveBlocked: wt._waveTransitionBlockedSet ? [...wt._waveTransitionBlockedSet] : null,
        hasWaveBlocked: Object.prototype.hasOwnProperty.call(wt, "_waveTransitionBlockedSet") && wt._waveTransitionBlockedSet !== undefined,
        deferredImmediatePassiveCSLogs: wt.deferredImmediatePassiveCSLogs ? fastClone(wt.deferredImmediatePassiveCSLogs) : wt.deferredImmediatePassiveCSLogs,
        pyeonrin_reaction_group_id: wt.pyeonrin_reaction_group_id,
        perCastPyeonrinPending: wt.perCastPyeonrinPending ? fastClone(wt.perCastPyeonrinPending) : wt.perCastPyeonrinPending,
        multiplayShareBlocked: wt.multiplayShareBlocked,
        multiplayLowestHpCompare: wt._multiplay_lowest_hp_compare ? fastClone(wt._multiplay_lowest_hp_compare) : wt._multiplay_lowest_hp_compare,
        deltaFields: wt.deltaFields ? fastClone(wt.deltaFields) : wt.deltaFields,
      },
      uctx: {
        rngSeeds,
        stage_generate_id: uctx?.stage_generate_id,
        vars: uctx?.vars ? fastClone(uctx.vars) : uctx?.vars,
        dirty: uctx?.dirty ? fastClone(uctx.dirty) : {},
      },
      bridge: {
        logLen: this.log.length,
        histLen: this.actionHistory.length,
        redoStack: includeRedo ? this.redoStack.slice() : null,
        pendingAction: this.pendingAction ? fastClone(this.pendingAction) : this.pendingAction,
        lastInterruptBlock: this.lastInterruptBlock ? fastClone(this.lastInterruptBlock) : this.lastInterruptBlock,
        critMode: this.critMode,
        immortal: this.immortal,
        critStateMode: this._critState.mode,
        totalActionBlocks: this.totalActionBlocks,
        result: this.result,
        waveIdx: this.waveIdx,
        damageTakenByMon: new Map(this.damageTakenByMon),
        fsoRawHpDmg: this._fsoRawHpDmg,
        lastPlayedCardName: this.lastPlayedCardName,
        lastMonsterCardName: this.lastMonsterCardName,
        nextTrigTag: this._nextTrigTag,
        trigTag: this._trigTag,
        trigTimingOnly: this._trigTimingOnly,
        trigCardName: this._trigCardName,
        totals: fastClone(this.totals),
        monVmToUi: new Map(this.monVmToUi),
        monUiToVm: new Map(this.monUiToVm),
        monSpecByVm: new Map(this.monSpecByVm),
        monVisualByVm: new Map([...this._monVisualByVm.entries()].map(([k, v]) => [k, { ...v }])),
        warnLen: this._diag?.warnings?.length ?? 0,
      },
    };
  }

  _restorePreviewSnap(snap, cloneForReuse = false, { restoreWarnings = false } = {}) {
    const wt = this.wt;
    const uctx = this.uctx;
    const bsw = wt.battle_stage_worktable;
    const biw = wt.battleInitWorktable;
    const battleObj = cloneForReuse ? fastClone(snap.battle) : snap.battle;
    wt.battle = battleObj;
    if (uctx?.cache?.data?.battle) uctx.cache.data.battle.value = battleObj;
    if (bsw && snap.stage) {
      const stageObj = cloneForReuse ? fastClone(snap.stage) : snap.stage;
      bsw.battle_stage = stageObj;
      if (uctx?.cache?.data?.battle_stage) uctx.cache.data.battle_stage.value = stageObj;
    }
    if (biw && snap.init) {
      const initObj = cloneForReuse ? fastClone(snap.init) : snap.init;
      biw.battle_init = initObj;
      if (uctx?.cache?.data?.battle_init_wt) uctx.cache.data.battle_init_wt.value = initObj;
    }
    if (snap.simInst && typeof this._CardProc?.restoreSimInstanceState === "function") {
      try {
        this._CardProc.restoreSimInstanceState(wt, cloneForReuse ? fastClone(snap.simInst) : snap.simInst);
      } catch (err) { this._recordWarning("snap_restore", err?.message || err); }
    }
    const wf = snap.wtFlags;
    wt.isPreview = wf.isPreview;
    wt.turnEndHpPreviewing = wf.turnEndHpPreviewing;
    wt.monster_card_using = wf.monster_card_using;
    wt.preSkillEvalDepth = wf.preSkillEvalDepth;
    wt.checking_light_dark = wf.checking_light_dark;
    wt.immediatePassiveCSLogScopeDepth = wf.immediatePassiveCSLogScopeDepth;
    wt.monsterHitBatchDepth = wf.monsterHitBatchDepth;
    wt.monsterHitBatchSlots = wf.monsterHitBatchSlots ? fastClone(wf.monsterHitBatchSlots) : wf.monsterHitBatchSlots;
    wt.cardUseOccurContext = wf.cardUseOccurContext ? fastClone(wf.cardUseOccurContext) : wf.cardUseOccurContext;
    wt.cardUseOccurTriggerCard = wf.cardUseOccurTriggerCard ? fastClone(wf.cardUseOccurTriggerCard) : wf.cardUseOccurTriggerCard;
    wt.cardUseOccurFinishMove = wf.cardUseOccurFinishMove;
    if (wf.waveBlocked) wt._waveTransitionBlockedSet = new Set(wf.waveBlocked);
    else if (wf.hasWaveBlocked) wt._waveTransitionBlockedSet = null;
    else wt._waveTransitionBlockedSet = undefined;
    wt.deferredImmediatePassiveCSLogs = wf.deferredImmediatePassiveCSLogs ? fastClone(wf.deferredImmediatePassiveCSLogs) : wf.deferredImmediatePassiveCSLogs;
    wt.pyeonrin_reaction_group_id = wf.pyeonrin_reaction_group_id;
    wt.perCastPyeonrinPending = wf.perCastPyeonrinPending ? fastClone(wf.perCastPyeonrinPending) : wf.perCastPyeonrinPending;
    wt.multiplayShareBlocked = wf.multiplayShareBlocked;
    wt._multiplay_lowest_hp_compare = wf.multiplayLowestHpCompare ? fastClone(wf.multiplayLowestHpCompare) : wf.multiplayLowestHpCompare;
    wt.deltaFields = wf.deltaFields ? fastClone(wf.deltaFields) : wf.deltaFields;
    if (typeof wt.invalidatePassiveTypeIndex === "function") {
      try { wt.invalidatePassiveTypeIndex(); } catch (_) {}
    }
    if (typeof wt.invalidateMonsterIdIndex === "function") {
      try { wt.invalidateMonsterIdIndex(); } catch (_) {}
    }
    if (uctx?.random?.userRandoms instanceof Map) {
      const curMap = uctx.random.userRandoms;
      const keepKeys = new Set();
      for (const [k, state, mod, mul, inc] of snap.uctx.rngSeeds) {
        keepKeys.add(k);
        const r = curMap.get(k);
        if (r) {
          r.state = state;
        } else {
          uctx.random.setSeed?.(k, state);
          const nr = curMap.get(k);
          if (nr) { nr.state = state; nr.modulus = mod; nr.multiplier = mul; nr.increment = inc; }
        }
      }
      for (const k of [...curMap.keys()]) {
        if (!keepKeys.has(k)) curMap.delete(k);
      }
    }
    if (uctx) {
      uctx.stage_generate_id = snap.uctx.stage_generate_id;
      if (snap.uctx.vars !== undefined) uctx.vars = cloneForReuse ? fastClone(snap.uctx.vars) : snap.uctx.vars;
      uctx.dirty = cloneForReuse ? fastClone(snap.uctx.dirty) : snap.uctx.dirty;
    }
    const br = snap.bridge;
    this.log.length = br.logLen;
    this.actionHistory.length = br.histLen;
    if (br.redoStack != null) this.redoStack = br.redoStack.slice();
    this.pendingAction = br.pendingAction ? (cloneForReuse ? fastClone(br.pendingAction) : br.pendingAction) : br.pendingAction;
    this.lastInterruptBlock = br.lastInterruptBlock ? (cloneForReuse ? fastClone(br.lastInterruptBlock) : br.lastInterruptBlock) : br.lastInterruptBlock;
    this.critMode = br.critMode;
    this.immortal = Boolean(br.immortal);
    this._critState.mode = br.critStateMode;
    this.totalActionBlocks = br.totalActionBlocks;
    this.result = br.result;
    this.waveIdx = br.waveIdx;
    this.damageTakenByMon = new Map(br.damageTakenByMon);
    this._fsoRawHpDmg = Number(br.fsoRawHpDmg || 0);
    this.lastPlayedCardName = br.lastPlayedCardName;
    this.lastMonsterCardName = br.lastMonsterCardName || "";
    this._nextTrigTag = br.nextTrigTag;
    this._trigTag = br.trigTag;
    this._trigTimingOnly = br.trigTimingOnly;
    this._trigCardName = br.trigCardName;
    this.totals = cloneForReuse ? fastClone(br.totals) : br.totals;
    this.monVmToUi = new Map(br.monVmToUi);
    this.monUiToVm = new Map(br.monUiToVm);
    this.monSpecByVm = new Map(br.monSpecByVm);
    this._monVisualByVm = new Map([...(br.monVisualByVm || new Map()).entries()].map(([k, v]) => [k, { ...v }]));
    if (restoreWarnings && this._diag?.warnings && this._diag.warnings.length > br.warnLen) {
      this._diag.warnings.length = br.warnLen;
    }
  }

  _sumPreviewHits(entries) {
    const targets = {};
    const kills = [];
    const killSet = new Set();
    for (const e of entries) {
      if (e.kind === "damage") {
        const tgt = e.data?.target;
        if (!tgt || !String(tgt).startsWith("m")) continue;
        let d = targets[tgt];
        if (!d) { d = { damage: 0, blocked: 0, hits: 0 }; targets[tgt] = d; }
        d.damage += Math.round(Number(e.data?.amount || 0));
        d.blocked += Math.round(Number(e.data?.blocked || 0));
        d.hits += 1;
      } else if (e.kind === "kill") {
        const tgt = e.data?.target;
        if (tgt && String(tgt).startsWith("m") && !killSet.has(tgt)) {
          killSet.add(tgt);
          kills.push(tgt);
        }
      }
    }
    return { targets, kills };
  }

  async _runPreviewItem(opts) {
    const { uid = null, target = null, slot = null, turn_end = false, with_turn_end = false } = opts || {};
    const wt = this.wt;
    const b = wt.battle;
    wt.isPreview = true;
    this.critMode = "preview";
    this._critState.mode = "preview";
    const ST = this.mods?.STAT_TYPE || {};
    const readPartyHp = () => Math.max(0, Math.round(Number(wt.battle?.char?.status?.info?.[ST.S_CURRENT_HP] ?? wt.battle?.char?.hp ?? 0)));
    const readPartySh = () => Math.max(0, Math.round(Number(wt.battle?.char?.status?.info?.[ST.S_CURRENT_SHIELD] ?? wt.battle?.char?.shield ?? 0)));
    const hp0 = readPartyHp();
    const sh0 = readPartySh();
    const n0 = this.log.length;
    const readPreMonster = () => {
      const slice = this.log.slice(n0);
      const cutIdx = slice.findIndex((e) => e.kind === "monster");
      const preMon = cutIdx === -1 ? slice : slice.slice(0, cutIdx);
      return { cutIdx, ...this._sumPreviewHits(preMon) };
    };

    if (turn_end) {
      wt.turnEndHpPreviewing = true;
      try {
        await this.performAction({ type: "end" }, { _replaying: true });
      } catch (err) {
        return { error: String(err?.message || err) };
      }
      const { targets, kills } = readPreMonster();
      return { targets, kills, party_damage: Math.max(0, hp0 - readPartyHp()) };
    }

    try {
      if (slot != null && slot !== "") {
        const sIdx = Number(slot);
        const epSlots = this._epStateView ? this._epStateView().slots : [];
        const es = epSlots[sIdx];
        if (!es || es.empty) return {};
        if (target && Array.isArray(es.valid_targets) && !es.valid_targets.includes(String(target))) return {};
        await this.performAction(
          { type: "ego", slot: sIdx, owner: es.owner, ...(target ? { target } : {}) },
          { _replaying: true },
        );
      } else if (uid != null && uid !== "") {
        const cid = Number(uid);
        const c = b.cardMap?.[cid];
        const handIds = (b.deck_info?.hand || []).map(Number);
        if (!c || !handIds.includes(cid)) return {};
        const tals = this._cardTalents(c);
        if (tals.some((t) => /UNPLAYABLE/.test(t))) return {};
        if (target && typeof wt.getTargetableMonsterPassiveFilteredIDs === "function") {
          try {
            const vIds = wt.getTargetableMonsterPassiveFilteredIDs(cid);
            if (Array.isArray(vIds) && vIds.length > 0) {
              const tVm = this.monUiToVm.get(target);
              if (tVm != null && !vIds.map(Number).includes(Number(tVm))) return {};
            }
          } catch (_) {}
        }
        const cCost = Number(c.cost_result ?? c.cost ?? 0);
        if (Number.isFinite(cCost) && cCost > 0 && Number(b.energy ?? 0) < cCost) {
          b.energy = cCost;
          this._refreshCards(wt);
        }
        await this.performAction(
          { type: "play", uid: cid, ...(target ? { target } : {}) },
          { _replaying: true },
        );
      } else {
        return {};
      }
    } catch (err) {
      return { error: String(err?.message || err) };
    }

    const { cutIdx, targets, kills } = readPreMonster();
    const hp1 = readPartyHp();
    const sh1 = readPartySh();
    const hasCrit100 = (wt.battle?.chars || []).some((ch) => Number(ch?.status?.info?.[ST.S_CRI] ?? ch?.cri ?? 0) >= 100);
    const out = {
      targets,
      kills,
      shield: sh1 - sh0,
      heal: cutIdx === -1 ? Math.max(0, hp1 - hp0) : 0,
      crit: hasCrit100,
    };

    if (with_turn_end && !this.pendingAction) {
      if (cutIdx !== -1 || this.result) {
        out.party_damage = Math.max(0, hp0 - hp1);
      } else {
        try {
          wt.turnEndHpPreviewing = true;
          await this.performAction({ type: "end" }, { _replaying: true });
          const hpEnd = readPartyHp();
          out.party_damage = Math.max(0, hp0 - hpEnd);
        } catch (_) {}
      }
    }
    return out;
  }

  async preview(opts = {}) {
    if (!this.wt || this.result || this.pendingAction) return {};
    const sig = this._previewStateSig();
    if (this._previewCacheKey !== sig) {
      this._previewCacheKey = sig;
      this._previewCache.clear();
    }
    const ck = `${opts.uid ?? ""}|${opts.target ?? ""}|${opts.slot ?? ""}|${opts.turn_end ? 1 : 0}|${opts.with_turn_end ? 1 : 0}`;
    if (this._previewCache.has(ck)) return this._previewCache.get(ck);
    const snap = this._capturePreviewSnap();
    let res = {};
    try {
      res = await this._runPreviewItem(opts);
    } catch (err) {
      res = { error: String(err?.message || err) };
    } finally {
      this._restorePreviewSnap(snap, false, { restoreWarnings: true });
    }
    if (this._previewCache.size > 128) this._previewCache.clear();
    this._previewCache.set(ck, res);
    return res;
  }

  async previewBatch(items = []) {
    if (!this.wt || this.result || this.pendingAction || !Array.isArray(items) || !items.length) {
      return { results: {} };
    }
    const sig = this._previewStateSig();
    if (this._previewCacheKey !== sig) {
      this._previewCacheKey = sig;
      this._previewCache.clear();
    }
    const slice = items.slice(0, 16);
    const results = {};
    const misses = [];
    for (const it of slice) {
      if (!it || typeof it !== "object") continue;
      const key = String(it.key ?? it.target ?? "");
      const ck = `${it.uid ?? ""}|${it.target ?? ""}|${it.slot ?? ""}|${it.turn_end ? 1 : 0}|${it.with_turn_end ? 1 : 0}`;
      if (this._previewCache.has(ck)) {
        results[key] = this._previewCache.get(ck);
      } else {
        misses.push({ it, key, ck });
      }
    }
    if (!misses.length) return { results };
    const snap = this._capturePreviewSnap();
    try {
      for (let i = 0; i < misses.length; i++) {
        const { it, key, ck } = misses[i];
        let res = {};
        try {
          res = await this._runPreviewItem({
            uid: it.uid ?? null,
            target: it.target || null,
            slot: it.slot ?? null,
            turn_end: Boolean(it.turn_end),
            with_turn_end: Boolean(it.with_turn_end),
          });
        } catch (err) {
          res = { error: String(err?.message || err) };
        }
        results[key] = res;
        if (this._previewCache.size > 128) this._previewCache.clear();
        this._previewCache.set(ck, res);
        this._restorePreviewSnap(snap, i < misses.length - 1, { restoreWarnings: true });
      }
    } catch (err) {
      this._restorePreviewSnap(snap, false);
      throw err;
    }
    return { results };
  }


  _resolveWaveModeComponent(spec, battleIds, pss) {
    const db = this.db;
    if (!db) return "";
    const explicit = String(spec?.wave_mode_component || "").trim();
    if (explicit && db.get("wave_mode_stage_component", explicit)) return explicit;
    if (!this._waveCompByKey) {
      const byBids = new Map();
      for (const row of db.getAllRows("wave_mode_stage_component")) {
        if (!row?.id) continue;
        const key = db.toArray(row.link_battle_id).join(",");
        if (!byBids.has(key)) byBids.set(key, []);
        byBids.get(key).push(row);
      }
      this._waveCompByKey = byBids;
    }
    const cands = this._waveCompByKey.get(battleIds.join(",")) || [];
    if (cands.length) {
      const rev = Array.isArray(spec?.wave_revise) ? spec.wave_revise : [];
      const wantHp = rev.map((r) => Math.round(Number(r?.[0] ?? 1) * 100));
      const wantAtk = rev.map((r) => Math.round(Number(r?.[1] ?? 1) * 100));
      const wantDef = rev.map((r) => Math.round(Number(r?.[2] ?? 1) * 100));
      let best = cands[0];
      let bestScore = -1;
      for (const row of cands) {
        let score = 0;
        const rPs = db.toArrayNumber(row.link_powerstep_define_id);
        for (let i = 0; i < pss.length; i++) if (rPs[i] === pss[i]) score += 4;
        if (wantHp.length) {
          const rHp = db.toArrayNumber(row.revise_hp_pct);
          const rAtk = db.toArrayNumber(row.revise_atk_pct);
          const rDef = db.toArrayNumber(row.revise_def_pct);
          for (let i = 0; i < wantHp.length; i++) {
            if (rHp[i] === wantHp[i]) score += 2;
            if (rAtk[i] === wantAtk[i]) score += 1;
            if (rDef[i] === wantDef[i]) score += 1;
          }
        }
        if (score > bestScore) { bestScore = score; best = row; }
      }
      return String(best.id);
    }
    // Fallback for multi-wave stages without a matching wave_mode_stage_component row:
    // synthesize a complete row in the DB table (plain object in BrowserGameResDB, or Map in mocks)
    // so createMonster / checkNextWave / pushFinalDptAndTurnRecord never see undefined step_mode_stage.
    const n = battleIds.length;
    const rev = Array.isArray(spec?.wave_revise) ? spec.wave_revise : [];
    const synthId = "__czn_wave_" + n;
    const hpArr = Array.from({ length: n }, (_, i) => Math.round(Number(rev[i]?.[0] ?? 1) * 100));
    const atkArr = Array.from({ length: n }, (_, i) => Math.round(Number(rev[i]?.[1] ?? 1) * 100));
    const defArr = Array.from({ length: n }, (_, i) => Math.round(Number(rev[i]?.[2] ?? 1) * 100));
    const row = {
      id: synthId,
      name: "custom",
      wave_count: n,
      link_battle_id: `[${battleIds.join(",")}]`,
      link_powerstep_define_id: `[${pss.join(",")}]`,
      revise_hp_pct: `[${hpArr.join(",")}]`,
      revise_atk_pct: `[${atkArr.join(",")}]`,
      revise_def_pct: `[${defArr.join(",")}]`,
      link_battle_bg_id: "none",
      link_monster_id: "none",
      recommend_link_ego_type_id: "[]",
      bgm_map_base: "none",
      link_savedata_experience_id: "[]",
      savedata_experience_type: "NONE",
      party_incomplete_enable: "FALSE",
    };
    const kwWaves = Math.max(5, n);
    const allWaves = Array.isArray(spec?.all_waves) ? spec.all_waves : [];
    for (let wi = 0; wi < kwWaves; wi++) {
      const slotKws = ["none", "none", "none", "none", "none"];
      const wMons = Array.isArray(allWaves[wi]) ? allWaves[wi] : [];
      for (let mi = 0; mi < wMons.length; mi++) {
        const spM = wMons[mi];
        const kw0 = Array.isArray(spM?.keywords) && spM.keywords[0] ? String(spM.keywords[0]) : "";
        if (!kw0 || kw0 === "none") continue;
        const s = Number.isInteger(Number(spM?.slot)) && Number(spM.slot) >= 0 && Number(spM.slot) < 5 ? Number(spM.slot) : mi;
        if (s >= 0 && s < 5) slotKws[s] = kw0;
      }
      row[`battle${wi + 1}_link_keyword_list_id`] = `[${slotKws.join(",")}]`;
    }
    const tbl = (typeof db.getAll === "function" ? db.getAll("wave_mode_stage_component") : null)
      || db.tables?.get?.("wave_mode_stage_component")
      || db._tables?.get?.("wave_mode_stage_component");
    if (tbl && typeof tbl === "object") {
      if (typeof tbl.set === "function") tbl.set(synthId, row);
      else tbl[synthId] = row;
      return synthId;
    }
    return "";
  }

  _ensureWaveBattleRows(spec, waveMeta) {
    const db = this.db;
    if (!db || !Array.isArray(waveMeta)) return waveMeta || [];
    const tbl = typeof db.getAll === "function" ? db.getAll("battle") : null;
    if (!tbl || typeof tbl !== "object") return waveMeta;
    if (!this._synthBattleIds) this._synthBattleIds = new Set();
    const allWaves = Array.isArray(spec?.all_waves) ? spec.all_waves : [];
    return waveMeta.map((entry, wi) => {
      const rawBid = String(entry?.[0] || "").trim();
      const ps = Number(entry?.[1] ?? 10);
      const exists = rawBid && (typeof tbl.has === "function" ? tbl.has(rawBid) : Object.prototype.hasOwnProperty.call(tbl, rawBid));
      if (exists && !this._synthBattleIds.has(rawBid)) return [rawBid, ps];
      const wMons = Array.isArray(allWaves[wi]) ? allWaves[wi] : (wi === 0 && Array.isArray(spec?.monsters) ? spec.monsters : []);
      if (!wMons.length && exists) return [rawBid, ps];
      const bid = rawBid || `__czn_battle_${wi + 1}`;
      let synthSpot = String(spec?.spot_type || "");
      if (!synthSpot) {
        let hasBoss = false, hasElite = false;
        for (const spM of wMons) {
          const gr = String(db.get("monster", String(spM?.monster_id || ""))?.grade || "");
          if (gr === "GRADE_BOSS" || gr === "GRADE_GIANT" || gr === "GRADE_MULTI_HP") hasBoss = true;
          else if (gr === "GRADE_ELITE") hasElite = true;
        }
        synthSpot = hasBoss ? "SPOT_TYPE_BOSS" : (hasElite ? "SPOT_TYPE_ELITE" : "SPOT_TYPE_BATTLE");
      }
      const row = {
        id: bid,
        custom_bg: "none",
        battle_type: synthSpot,
        battle_step: "general_1",
        battle_content: "CONTENT_BATTLE",
        battle_tag: "[]",
        encounter_battle_use_level: -1,
        link_faction_id: "none",
        slot_stage_maintain_hp: "[]",
        link_battle_custom_finish_id: "[]",
        battle_custom_finish_reward_flag: "NO",
        reward0_link_map_battle_reward_id: "none", reward0_pct: 0,
        reward1_link_map_battle_reward_id: "none", reward1_pct: 0,
        reward2_link_map_battle_reward_id: "none", reward2_pct: 0,
        reward3_link_map_battle_reward_id: "none", reward3_pct: 0,
        ratio: 100,
        revision_ratio: 1,
        duplicate_limit: 999,
        spot_resource_link_species_id: "[]",
        boss_link_model_define_id: "none",
        battle_currency_get_revise_pct: 0,
        link_nb_eff_id: "[]",
        rage_turn_offset: 0,
        apply_ps_extra_area: "NO",
      };
      for (let s = 0; s < 5; s++) {
        row[`slot${s}_ps_offset_value`] = 1;
        row[`slot${s}_type`] = "none";
        row[`slot${s}_monster_multiple_link`] = "none";
        row[`slot${s}_link_prop_instance_id`] = "none";
      }
      const used = new Set();
      for (let mi = 0; mi < wMons.length && mi < 5; mi++) {
        const spM = wMons[mi];
        const mid = String(spM?.monster_id || "");
        if (!mid || !db.get("monster", mid)) continue;
        let s = Number.isInteger(Number(spM?.slot)) && Number(spM.slot) >= 0 && Number(spM.slot) < 5 ? Number(spM.slot) : mi;
        if (used.has(s)) {
          s = -1;
          for (let k = 0; k < 5; k++) if (!used.has(k)) { s = k; break; }
          if (s < 0) break;
        }
        used.add(s);
        row[`slot${s}_type`] = "BATTLE_SLOT_TYPE_ID";
        row[`slot${s}_monster_multiple_link`] = mid;
        const off = Number(spM?.ps_offset ?? 1);
        row[`slot${s}_ps_offset_value`] = Number.isFinite(off) && off > 0 ? off : 1;
      }
      if (typeof tbl.set === "function") tbl.set(bid, row);
      else tbl[bid] = row;
      this._synthBattleIds.add(bid);
      return [bid, ps];
    });
  }

  _toGamecoreEgo(raw) {
    return _EGO_INFO[String(raw || "").toUpperCase()]?.gc || "";
  }

  _applyMonsterSpecOverrides(wt, m, spM, { stageMonDdr = null, isDummy = false, applyExtraKw = true } = {}) {
    if (!m || !m.status?.info) return;
    const { STAT_TYPE } = this.mods;
    if (spM?.dmg_decrease_rate != null && Number(spM.dmg_decrease_rate) > 0) {
      m.status.info[STAT_TYPE.S_DMG_DECREASE_RATE] = Number(spM.dmg_decrease_rate);
    } else if (stageMonDdr != null && Number(stageMonDdr) > 0) {
      m.status.info[STAT_TYPE.S_DMG_DECREASE_RATE] = Number(stageMonDdr);
    }
    if (spM) {
      if (Number(spM.max_hp) > 0 && Number(m.status.info[STAT_TYPE.S_HP]) !== Number(spM.max_hp)) {
        m.status.info[STAT_TYPE.S_HP] = Number(spM.max_hp);
        m.status.info[STAT_TYPE.S_HP_INIT] = Number(spM.max_hp);
        if (String(m.state || "") !== "death") {
          m.status.info[STAT_TYPE.S_CURRENT_HP] = Number(spM.hp ?? spM.max_hp);
        }
      }
      if (spM.atk_override ? (Number.isFinite(Number(spM.atk)) && Number(spM.atk) >= 0) : Number(spM.atk) > 0) {
        m.status.info[STAT_TYPE.S_ATK] = Number(spM.atk);
      }
      if (spM.def_override ? (Number.isFinite(Number(spM.def)) && Number(spM.def) >= 0) : Number(spM.def) > 0) {
        m.status.info[STAT_TYPE.S_DEF] = Number(spM.def);
      }
      if (spM.ps != null && Number.isFinite(Number(spM.ps)) && Number(spM.ps) > 0) {
        m.ps = Number(spM.ps);
      }
      if (spM.tenacity_override) {
        const tv = Math.max(0, Math.trunc(Number(spM.tenacity ?? 0)));
        if (tv === 0) {
          m.ego_field_max_value = 0;
          m.ego_field_value = 0;
          m.groggy = false;
        } else {
          m.ego_field_max_value = tv;
          m.ego_field_value = tv;
        }
      }
      if (spM.weak_override) {
        const mapped = [];
        for (const w of Array.isArray(spM.weak) ? spM.weak : []) {
          const gc = this._toGamecoreEgo(w && typeof w === "object" ? w.ego : w);
          if (gc && !mapped.includes(gc)) mapped.push(gc);
        }
        m.ego_field_egos = mapped;
      }
      if (applyExtraKw && Array.isArray(spM.keywords) && spM.keywords.length) {
        const haveIds = new Set(
          (Array.isArray(m.keywords) ? m.keywords : []).map((k) => String(Array.isArray(k) ? k[0] : (k?.id || k || "")))
        );
        const missing = spM.keywords.map((k) => String(k || "")).filter((id) => id && id !== "none" && !haveIds.has(id));
        if (missing.length) {
          const csp = this.mods?.ContinueSkillProc?.getInstance?.();
          const MATHSIGN = this.mods?.MATHSIGN || { MATHSIGN_ADD: "MATHSIGN_ADD" };
          const CS_ORIGIN = this.mods?.CS_ORIGIN || { BATTLE_START_CS: "BATTLE_START_CS", RELIC: "RELIC" };
          const origin = CS_ORIGIN.BATTLE_START_CS ?? CS_ORIGIN.RELIC;
          if (!Array.isArray(m.keywords)) m.keywords = [];
          for (const kid of missing) {
            const kRow = this.db.get("keyword_list", kid);
            if (!kRow) continue;
            m.keywords.push([kid, String(kRow.keyword_type || "NONE")]);
            if (csp && String(kRow.keyword_effect_type) === "CS") {
              const ev = Number(kRow.keyword_tag_ev ?? 1) || 1;
              for (const csId of this.db.toArray(kRow.keyword_opt_multiple_link)) {
                if (!csId || csId === "none") continue;
                try {
                  csp.procAddCS(wt, Number(m.id), csId, ev, Number(m.id), false, MATHSIGN.MATHSIGN_ADD, false, true, Number(m.id), -1, { origin });
                } catch (e) {
                  this._recordWarning("monster_keyword", `${kid}/${csId}: ${e?.message || e}`);
                }
              }
            }
          }
        }
      }
    }
    if (isDummy || spM?.limitless) m.is_limitless = true;
  }

  _stageChar(vmId) {
    const chars = this.wt?.battle_stage_worktable?.battle_stage?.chars;
    if (!Array.isArray(chars)) return null;
    return chars.find((c) => c && Number(c.id) === Number(vmId)) || null;
  }

  _populateMonsterSlotResIds(wt, battleId, wavePs, initInfos = []) {
    const b = wt?.battle;
    if (!b) return;
    const bRow = battleId ? this.db.get("battle", String(battleId)) : null;
    const basePs = Number.isFinite(Number(wavePs)) ? Number(wavePs) : 0;
    const cur = Array.isArray(b.monster_res_ids) ? b.monster_res_ids : [];
    const bySlot = new Map();
    for (const mi of initInfos || []) {
      if (mi && Number.isFinite(Number(mi.coord))) bySlot.set(Number(mi.coord), mi);
    }
    const maxSlots = Math.max(6, cur.length, ...[...bySlot.keys()].map((k) => k + 1));
    for (let s = 0; s < maxSlots; s++) {
      if (cur[s] && cur[s].ps != null) continue;
      const mi = bySlot.get(s);
      const rowOff = bRow?.[`slot${s}_ps_offset_value`];
      const psOff = mi?.ps_offset != null ? Number(mi.ps_offset) : (rowOff != null && Number(rowOff) > 0 ? Number(rowOff) : 1);
      cur[s] = {
        res_id: String(mi?.res_id || ""),
        coord: s,
        ps: mi?.ps != null ? Number(mi.ps) : basePs,
        ps_offset: Number.isFinite(psOff) ? psOff : 1,
      };
    }
    b.monster_res_ids = cur;
  }

  _syncMonsterUids() {
    const b = this.wt?.battle;
    if (!b) return;
    if (this.spec?.dummy) {
      for (const m of b.monsters || []) {
        if (m) m.is_limitless = true;
      }
    }
    const step = b.battle_step_mode;
    if (step && Number.isFinite(Number(step.cur))) {
      const rawCur = Math.max(0, Number(step.cur));
      if (step.type === "BATTLE_STEP_WAVE_MODE") {
        // checkGameEnd sets step.cur = battle_ids.length once the final wave is cleared;
        // clamp waveIdx to the last valid wave index so display stays N/N and wave specs match.
        const maxWaveIdx = Math.max(0, (step.battle_ids?.length || Number(this.spec?.waves || 1)) - 1);
        this.waveIdx = Math.min(rawCur, maxWaveIdx);
      } else {
        this.waveIdx = rawCur;
      }
    }
    const curWaveMeta = Array.isArray(this.spec?.wave_meta) ? this.spec.wave_meta[this.waveIdx] : null;
    const curWaveBid = curWaveMeta?.[0] || this.wt?.battleInitWorktable?.battle_init?.battle_res_id || this.spec?.battle_id;
    const curWaveSpot = String(this.spec?.spot_type || (curWaveBid ? this.db?.get?.("battle", curWaveBid)?.battle_type : "") || "");
    if (curWaveSpot && this.wt?.battleInitWorktable?.battle_init) {
      this.wt.battleInitWorktable.battle_init.spot_type = curWaveSpot;
    }
    if (curWaveMeta || !Array.isArray(b.monster_res_ids) || b.monster_res_ids.length < 6) {
      this._populateMonsterSlotResIds(this.wt, curWaveMeta?.[0] || this.spec?.battle_id, curWaveMeta?.[1] ?? 0);
    }
    const waveSpecs = Array.isArray(this.spec?.all_waves)
      ? (this.spec.all_waves[this.waveIdx] || this.spec.all_waves[0] || [])
      : (this.spec?.monsters || []);
    const allMons = [...(b.monsters || []), ...(b.retired_monsters || [])];
    for (let i = 0; i < allMons.length; i++) {
      const m = allMons[i];
      if (!m || m.id == null) continue;
      const vmId = Number(m.id);
      if (this.monVmToUi.has(vmId)) continue;
      const slot = Number(m.slot_idx ?? m.coord ?? i);
      const match = waveSpecs.find(
        (sp) => sp && String(sp.monster_id) === String(m.res_id) && Number(sp.slot ?? -1) === slot && !this.monUiToVm.has(sp.uid)
      ) || waveSpecs.find(
        (sp) => sp && String(sp.monster_id) === String(m.res_id) && !this.monUiToVm.has(sp.uid)
      );
      const uiUid = match?.uid || `ms_${vmId}`;
      this.monVmToUi.set(vmId, uiUid);
      this.monUiToVm.set(uiUid, vmId);
      this.monSpecByVm.set(vmId, match || { uid: uiUid, monster_id: String(m.res_id), slot });
      if (match && m.status?.info) {
        this._applyMonsterSpecOverrides(this.wt, m, match, { isDummy: Boolean(this.spec?.dummy), applyExtraKw: true });
      }
    }
  }

  _liveStat(unitId, statKey, fallback = 0) {
    if (!this.wt || statKey == null) return Number(fallback);
    if (typeof this.wt.getStatus === "function") {
      try {
        const v = Number(this.wt.getStatus(Number(unitId), statKey));
        if (Number.isFinite(v)) return v;
      } catch (err) { this._recordWarning('vm_probe', err?.message || err); }
    }
    return Number(fallback);
  }

  _formatWeakEgos(rawEgos, fallback = [], allowEmpty = false) {
    const arr = Array.isArray(rawEgos) ? rawEgos : [];
    if (!arr.length) return allowEmpty ? [] : (fallback || []);
    const out = [];
    const seen = new Set();
    for (const e of arr) {
      const entry = _EGO_INFO[String(e || "").toUpperCase()];
      if (entry && !seen.has(entry.ego)) {
        seen.add(entry.ego);
        out.push({ ego: entry.ego, name: entry.name, res: entry.res });
      }
    }
    return out.length ? out : (allowEmpty ? [] : (fallback || []));
  }

  _formatKeywords(raw) {
    const arr = Array.isArray(raw) ? raw : [];
    const out = [];
    const seen = new Set();
    for (const item of arr) {
      const id = String(Array.isArray(item) ? item[0] : (item && typeof item === "object" ? (item.id || item.res_id || "") : (item || ""))).trim();
      if (!id || id === "none" || seen.has(id)) continue;
      seen.add(id);
      const row = this.db?.get?.("keyword_list", id) || null;
      const rawType = String((item && typeof item === "object" && item.type) || (Array.isArray(item) && item[1]) || row?.keyword_type || "");
      const type = rawType && rawType !== "NONE" ? rawType.replace(/_/g, " ").toLowerCase() : "";
      const name = (item && typeof item === "object" && item.name) || (row?.name ? this.tText(row.name, id) : id);
      const rawDesc0 = (item && typeof item === "object" && item.desc) || (row?.desc ? this.tText(row.desc, "") : "");
      const ev = row?.keyword_tag_ev;
      const rawDesc = (rawDesc0 && ev != null && ev !== "" && ev !== "none")
        ? String(rawDesc0).replaceAll("{0}", String(ev))
        : String(rawDesc0 || "");
      const desc = rawDesc
        .replace(/<br\s*\/?>/gi, " · ")
        .replace(/<[^>]*>/g, "")
        .replace(/\$([^$#]*?)(?:#\d+)?\$/g, "$1")
        .replaceAll("$", "")
        .trim();
      out.push({ id, name, type, desc });
    }
    return out;
  }

  _formatIntent(mcRow, cardId, fallback = null) {
    if (!mcRow) return fallback || (cardId ? String(cardId) : null);
    const cat = String(mcRow.monster_noti_category || mcRow.monster_noti_type || mcRow.noti_type || "").trim();
    if (cat && cat.toLowerCase() !== "none" && cat !== "N_NONE") {
      return cat.startsWith("N_") ? cat.slice(2) : cat;
    }
    return fallback || null;
  }

  _beginBattleAction(wt = this.wt) {
    const turnBefore = Number(wt?.battle?.turn || 1);
    const preMonEgo = new Map();
    const mons = wt?.battle?.monsters;
    if (Array.isArray(mons)) {
      for (const m of mons) {
        if (!m || m.ego_field_value == null) continue;
        const ui = this.monVmToUi.get(Number(m.id));
        if (ui) preMonEgo.set(ui, Number(m.ego_field_value));
      }
    }
    // Match CZN's stateless per-RPC BattleWorktable and BattleProc.JumpWithUserActions:
    // clear transient per-action fields (including wt.egoBreaked / wt.egoBreak) so
    // recharged or recovered enemy tenacity can be damaged and Ravage-broken again.
    if (wt) {
      if (typeof wt.resetTempData === "function") wt.resetTempData();
      else { wt.egoBreak = undefined; wt.egoBreaked = undefined; }
    }
    return { turnBefore, preMonEgo };
  }

  _consumeActionBlocks(actionBlocks, ctx = {}) {
    return consumeActionBlocks(this, actionBlocks, ctx);
  }

  _checkResult() {
    if (this.result || !this.wt) return;
    const { STAT_TYPE, LogicState } = this.mods;
    const b = this.wt.battle;
    const gr = b.game_result;
    const grStr = typeof gr === "string" ? gr.toLowerCase() : String(gr?.result || "").toLowerCase();
    const partyHp = Number(b.char?.status?.info?.[STAT_TYPE.S_CURRENT_HP] ?? 1);
    const isExplicitWin = b.current_state === LogicState.Win
      || (b.game_end && (
        grStr === "win"
        || grStr.includes("clear")
        || grStr.includes("victory")
        || grStr.includes("reward")
        || grStr === "battle_result_type_skip"
        || grStr === "battle_result_type_story"
        || gr?.win === true
      ));
    const isExplicitLose = b.current_state === LogicState.Lose
      || (b.game_end && (grStr === "lose" || grStr.includes("fail") || gr?.win === false));
    if (isExplicitWin && !isExplicitLose) {
      this.result = "win";
      this._emit("result", "Victory!", { result: "win" });
      return;
    }
    if (partyHp <= 0 || isExplicitLose) {
      if (this.spec?.fso?.gr) {
        this.result = "win";
        this._emit("result", "Team down (Great Rift cleared — score counts)", { result: "win", fell: true });
      } else {
        this.result = "lose";
        this._emit("result", "Defeat", { result: "lose" });
      }
      return;
    }
    const fsoMax = Number(this.spec?.fso?.max_turn || 0);
    if (fsoMax > 0 && Number(b.turn || 1) > fsoMax) {
      this.result = "win";
      this._emit("result", `Finished (${fsoMax}-turn limit reached)`, { result: "win" });
      return;
    }
    const step = b.battle_step_mode;
    const hasMoreWaves = Boolean(
      step && (
        step.next_wave
        || (step.type === "BATTLE_STEP_WAVE_MODE" && Number(step.cur || 0) < (step.battle_ids?.length || 1) - 1)
        || (step.type === "BATTLE_STEP_BOSS_MODE" && (this.spec?.boss_mode?.type === "INFINITE" || this.spec?.boss_mode?.type === "CYCLE"))
      )
    );
    if (!hasMoreWaves && b.monsters.length > 0 && b.monsters.every((m) => !this._isMonAlive(m))) {
      this.result = "win";
      this._emit("result", "Victory!", { result: "win" });
    }
  }

  _isMonAlive(m) {
    const { STAT_TYPE } = this.mods;
    if (!m || m.state === false || m.state === "death" || m.state === "run" || m.state === "changed") return false;
    return Number(m.status?.info?.[STAT_TYPE.S_CURRENT_HP] ?? 0) > 0;
  }

  _vmUnitToUi(vmId) {
    const n = Number(vmId);
    if (this.monVmToUi.has(n)) return this.monVmToUi.get(n);
    if (this.charVmToUi.has(n)) return this.charVmToUi.get(n);
    return "party";
  }

  _unitNameByUi(uiUid) {
    if (!uiUid || uiUid === "party") return "Party";
    const monVm = this.monUiToVm.get(uiUid);
    if (monVm != null) {
      const sp = this.monSpecByVm.get(monVm);
      if (sp?.name) return sp.name;
      const m = this.wt?.battle?.monsters?.find((x) => Number(x.id) === monVm);
      const mr = m ? this.db.get("monster", m.res_id) : null;
      return this.tText(mr?.name, m?.res_id || uiUid);
    }
    const charVm = this.charUiToVm.get(uiUid);
    if (charVm != null) {
      const sp = this.memberSpecByVm.get(charVm);
      if (sp?.name) return sp.name;
      const u = this.wt?.battle?.chars?.find((x) => Number(x.id) === charVm);
      const br = u ? this.db.get("char_base", u.res_id) : null;
      return this.tText(br?.name, u?.res_id || uiUid);
    }
    return String(uiUid);
  }

  _extractStatuses(u) {
    const out = [];
    if (!this.wt?.battle?.csMap || !u) return out;
    const uid = Number(u.id);
    const balanceByShow = new Map();
    for (const [k, v] of Object.entries(this.wt.battle.csMap)) {
      if (!v || v.removed || v.ignored) continue;
      if (Number(v.action_target_id) !== uid) continue;
      const csId = String(v.show_cs_res_id || v.res_id || v.cs_id || k);
      const row = this.db.get("cs", csId);
      const rawVal = Number(v.term_value ?? v.stack ?? v.value ?? v.count ?? 1);
      const hasEff = v.effective_term_value != null && Number.isFinite(Number(v.effective_term_value));
      const effVal = hasEff ? Number(v.effective_term_value) : rawVal;
      const allowNeg = row?.overlay_value_min === "-MAX" || Number(row?.overlay_value_min) < 0;
      const showType = String(row?.show_type || "SHOW_TYPE_ICON").toUpperCase();
      const hideFlag = ["YES", "TRUE", "1"].includes(String(row?.is_hide ?? row?.hide_flag ?? "").toUpperCase());
      const shown = !hideFlag && showType.startsWith("SHOW_TYPE_ICON");
      const buffType = String(row?.cs_buff_type || "").toUpperCase();
      // Merge sibling battle-balance statuses sharing one display cs_id (e.g. permanent + 1-turn
      // Morale/Resolve/Fortitude) using gamecore's own effective_term_value so bar badges obey the cap.
      if (hasEff && balanceByShow.has(csId)) {
        const prev = balanceByShow.get(csId);
        prev.value += effVal;
        prev._raw += rawVal;
        if (prev._raw !== prev.value) prev.raw_value = prev._raw;
        else delete prev.raw_value;
        prev.debuff = buffType === "CS_BUFF_DEBUFF" ? prev.value < 0 : (buffType.includes("DEBUFF") || prev.value < 0);
        continue;
      }
      if (!hasEff && (allowNeg ? effVal === 0 : effVal <= 0) && !v.turn && !v.duration) continue;
      if (hasEff && effVal === 0 && rawVal === 0 && !v.turn && !v.duration) continue;
      let condStacks = null;
      let condDone = null;
      const b = this.wt.battle;
      if (shown && Array.isArray(v.skillEffs) && v.skillEffs.length && b.skillMap && b.stackMap) {
        const rowEffs = this.db.toArray(row?.link_skill_eff_id);
        for (let idx = 0; idx < v.skillEffs.length; idx++) {
          const se = b.skillMap[v.skillEffs[idx]];
          if (!se) continue;
          const mapped = se.res_id ? rowEffs.indexOf(String(se.res_id)) : -1;
          const ei = mapped >= 0 ? mapped : idx;
          if (se.stack_trigger != null && b.stackMap[se.stack_trigger]) {
            const stObj = b.stackMap[se.stack_trigger];
            const seRow = se.res_id ? this.db.get("skill_eff", se.res_id) : null;
            const condId = seRow?.eff_link_condition_id;
            const cdRow = (condId && condId !== "none") ? this.db.get("condition", condId) : null;
            if (cdRow && cdRow.stack_type && cdRow.stack_type !== "STACK_NONE") {
              if (Number(cdRow.stack_value) > 1 && stObj.stack != null && Number.isFinite(Number(stObj.stack))) {
                if (!condStacks) condStacks = {};
                condStacks[`t_${ei}`] = Math.max(0, Math.round(Number(stObj.stack)));
              }
              if (stObj.check_map && typeof stObj.check_map === "object") {
                const ctrls = this.db.loadGameDBArraybyKey("condition_control", cdRow.link_condition_control_key || condId, true);
                let flatIdx = 0;
                const allChecks = Object.values(stObj.check_map);
                for (let ci = 0; ci < ctrls.length; ci++) {
                  const ccIds = this.db.toArray(ctrls[ci]?.link_cond_card_id).filter((x) => x && x !== "none");
                  if (ccIds.length <= 1) { flatIdx += ccIds.length; continue; }
                  const cmap = stObj.check_map[String(ci)]?.condcard;
                  for (const ccId of ccIds) {
                    let rawDone = cmap ? cmap[ccId] : undefined;
                    if (rawDone === undefined) {
                      for (const ch of allChecks) {
                        if (ch?.condcard && Object.prototype.hasOwnProperty.call(ch.condcard, ccId)) {
                          rawDone = ch.condcard[ccId];
                          break;
                        }
                      }
                    }
                    const isDone = Array.isArray(rawDone) ? rawDone.some((x) => Number(x) > 0) : Number(rawDone) > 0;
                    if (isDone) {
                      if (!condDone) condDone = [];
                      condDone.push(`${ei}_${flatIdx}`);
                    }
                    flatIdx++;
                  }
                }
              }
            }
          }
          condStacks = _collectCondStacks(se, ei, b.stackMap, condStacks);
        }
      }
      const entry = {
        cs_id: csId,
        name: this.tText(row?.name, csId),
        value: effVal,
        ...(effVal !== rawVal ? { raw_value: rawVal } : {}),
        turn: Number(v.duration ?? v.turn ?? 0),
        caster: v.caster_id != null ? this._vmUnitToUi(v.caster_id) : null,
        active: true,
        show_type: showType,
        shown,
        hidden: !shown,
        debuff: buffType === "CS_BUFF_DEBUFF" ? effVal < 0 : (buffType.includes("DEBUFF") || effVal < 0),
        ...(condStacks ? { cond_stacks: condStacks } : {}),
        ...(condDone ? { cond_done: condDone } : {}),
      };
      if (hasEff) {
        entry._raw = rawVal;
        balanceByShow.set(csId, entry);
      }
      out.push(entry);
    }
    if (balanceByShow.size) {
      for (let i = out.length - 1; i >= 0; i--) {
        const e = out[i];
        if (Object.prototype.hasOwnProperty.call(e, "_raw")) {
          delete e._raw;
          if (e.value === 0 && !e.turn) out.splice(i, 1);
        }
      }
    }
    return out;
  }

  _getTalentEnum() {
    if (this.mods?.TALENT) return this.mods.TALENT;
    try {
      const be = this.vm?.importModule("gamecore/battle/battle_enums.js");
      if (be?.TALENT) {
        if (this.mods) this.mods.TALENT = be.TALENT;
        return be.TALENT;
      }
    } catch (err) { this._recordWarning('vm_probe', err?.message || err); }
    return null;
  }

  _normalizeTalent(t) {
    if (t == null || t === "" || t === false || t === 0) return "";
    if (typeof t === "object") {
      t = t.id ?? t.talent ?? t.type ?? t.name ?? "";
    }
    if (typeof t === "number") {
      const tenum = this._getTalentEnum();
      const mapped = tenum ? tenum[t] : null;
      t = typeof mapped === "string" ? mapped : "";
    } else if (typeof t === "string" && /^\d+$/.test(t.trim())) {
      const tenum = this._getTalentEnum();
      const mapped = tenum ? tenum[Number(t.trim())] : null;
      t = typeof mapped === "string" ? mapped : "";
    }
    if (typeof t !== "string") return "";
    const s = t.trim();
    if (!s || s === "TALENT_NONE" || s === "NONE") return "";
    return s;
  }

  _cardTalents(c, row = null) {
    if (!c) return [];
    const r = row || this.db.get("card", c.res_id) || {};
    const rawTalents = this.db.toArray(r.talent).map((x) => this._normalizeTalent(x)).filter(Boolean);
    const baseTalents = Array.isArray(c.talents)
      ? c.talents.map((x) => this._normalizeTalent(x)).filter(Boolean)
      : rawTalents;
    const addedTalents = Array.isArray(c.add_talents)
      ? c.add_talents.map((x) => this._normalizeTalent(x)).filter(Boolean)
      : [];
    const removedSet = new Set(
      (Array.isArray(c.remove_talents) ? c.remove_talents : []).map((x) => this._normalizeTalent(x)).filter(Boolean)
    );
    return [...new Set([...baseTalents, ...addedTalents])].filter((x) => x && !removedSet.has(x));
  }

  _removedCardIds() {
    const b = this.wt?.battle;
    if (!b) return [];
    const di = b.deck_info || {};
    if (Array.isArray(di.remove) && di.remove.length) return di.remove.map(Number).filter(Number.isFinite);
    const rmKeys = Object.keys(b.removeMap || {}).map(Number).filter(Number.isFinite);
    if (rmKeys.length) return rmKeys;
    const active = new Set([
      ...(di.deck || []), ...(di.hand || []), ...(di.discard || []),
      ...(di.exhaust || []), ...(di.using || []), ...(di.used || []),
    ].map(Number));
    const nonePlace = this.mods?.CARD_PLACE?.CARD_PLACE_NONE ?? 0;
    const out = [];
    for (const rawId of (di.all || [])) {
      const id = Number(rawId);
      if (!Number.isFinite(id) || active.has(id)) continue;
      const c = b.cardMap?.[id];
      if (c && Number(c.card_place ?? nonePlace) === Number(nonePlace)) out.push(id);
    }
    return out;
  }

  _tiperaOverrideEffIds(c) {
    if (!c) return null;
    const raw = Array.isArray(c.override_skill_eff_res_ids) && c.override_skill_eff_res_ids.length
      ? c.override_skill_eff_res_ids
      : (Array.isArray(c.args?.override_skill_eff_ids) && c.args.override_skill_eff_ids.length
          ? c.args.override_skill_eff_ids
          : null);
    return raw ? raw.map(String) : null;
  }

  _tiperaDisabledIdx(c) {
    const sids = c?.skill_eff_ids;
    const smap = this.wt?.battle?.skillMap;
    if (!Array.isArray(sids) || !sids.length || !smap) return [];
    const out = [];
    for (let i = 0; i < sids.length; i++) {
      if (smap[sids[i]]?.tipera_disabled) out.push(i);
    }
    return out;
  }

  _cardDisplayName(c) {
    if (!c || !c.res_id) return "";
    const base = this.db.getCardNameText(c.res_id);
    const ov = this._tiperaOverrideEffIds(c);
    if (!ov || !ov.length) return base;
    const row = this.db.get("card", c.res_id) || {};
    const orig = this.db.toArray(row.link_skill_eff_id);
    const syms = String(base || "").trim().split(/\s+/).filter(Boolean);
    if (!orig.length || syms.length !== orig.length) return base;
    const mapped = ov.map((eid) => {
      const idx = orig.indexOf(eid);
      return idx >= 0 ? syms[idx] : null;
    });
    return mapped.every(Boolean) ? mapped.join(" ") : base;
  }

  _tiperaFormUpgrade(c, row, liveTalents) {
    const baseMax = Number(c?.base_tipera_count ?? 0);
    let talMax = 0;
    for (const t of liveTalents || []) {
      const m = /^TALENT_UNIQUE_TIPERA_(\d+)$/.exec(String(t));
      if (m) talMax = Number(m[1]);
    }
    const max = baseMax > 0 ? baseMax : talMax;
    if (max <= 0) return null;
    const picks = Array.isArray(c?.tipera_ran_skill_index) ? c.tipera_ran_skill_index.map(Number) : [];
    const boost = {};
    for (const idx of picks) {
      if (Number.isFinite(idx)) boost[String(idx)] = (boost[String(idx)] || 1) + 1;
    }
    const count = c?.tipera_count != null ? Number(c.tipera_count) : picks.length;
    return { count, max, boost };
  }

  _tiperaShapesView(b) {
    const tr = b?.tipera_unique_3_tracking;
    if (!tr || !Array.isArray(tr.used_card_indices) || !tr.used_card_indices.length) return null;
    const baseName = String(this.db.getCardNameText("c_30084_bhc") || "").trim();
    const syms = baseName.split(/\s+/).filter(Boolean);
    const table = syms.length >= 3 ? syms : ["\u25cb", "\u25b3", "\u25a1"];
    const shapes = tr.used_card_indices.map((i) => table[Number(i)] || "?").filter(Boolean);
    if (!shapes.length) return null;
    return { cs: "cs00_0327", shapes, max: table.length };
  }

  _cardBaseCost(c, row, fallbackCost = 0) {
    let base = Number(c?.cost ?? row?.cost ?? fallbackCost ?? 0);
    if (!Number.isFinite(base)) return 0;
    if (base < 0) return base;
    const vals = c?.r_spark_cost;
    const signs = c?.r_spark_cost_mathsign;
    if (Array.isArray(vals) && vals.length && Array.isArray(signs)) {
      const sep = typeof this.mods?.SkillEffectProc?.getInstance === "function"
        ? this.mods.SkillEffectProc.getInstance()
        : null;
      const uctx = this.wt?.uctx;
      for (let i = 0; i < vals.length; i++) {
        const v = Number(vals[i] ?? 0);
        const s = signs[i];
        if (!s || s === "MATHSIGN_NONE") continue;
        if (sep && typeof sep.procMathSign === "function" && uctx) {
          base = Number(sep.procMathSign(uctx, s, base, v));
        } else if (s === "MATHSIGN_SUBTRACT_MIN_0") {
          base = Math.max(0, base - v);
        } else if (s === "MATHSIGN_SUBTRACT_MIN_1") {
          base = Math.max(1, base - v);
        } else if (s === "MATHSIGN_SUBTRACT") {
          base = base - v;
        } else if (s === "MATHSIGN_ADD") {
          base = base + v;
        } else if (s === "MATHSIGN_SET") {
          base = v;
        }
      }
      base = Math.max(0, Math.min(9, base));
    }
    return base;
  }

  _cardView(cardId) {
    const b = this.wt.battle;
    const c = b.cardMap[cardId];
    if (!c) return null;
    const row = this.db.get("card", c.res_id) || {};
    const ownerUi = this.charVmToUi.get(Number(c.char_id)) || this.charVmToUi.get(1) || "c0";
    const cost = Number(c.cost_result ?? c.cost ?? row.cost ?? 0);
    const baseCost = this._cardBaseCost(c, row, cost);
    // CRITICAL: card.db uses `target_for_ui` (e.g. TARGET_SELECTED_MONSTER vs TARGET_NONE)
    const tgtType = String(row.target_for_ui || "TARGET_NONE");
    const aliveMons = b.monsters.filter((m) => this._isMonAlive(m)).map((m) => this.monVmToUi.get(Number(m.id)));
    const needsTarget = this._needsMonsterTarget(tgtType);
    const liveTalents = this._cardTalents(c, row);

    const hasUnplayable = liveTalents.includes("TALENT_UNPLAYABLE");
    const isAvailable = typeof this.wt?.isCardAvailable === "function"
      ? Boolean(this.wt.isCardAvailable(Number(c.id)))
      : !Boolean(c.unusable || c.banned);
    const isPlayable = Boolean(isAvailable && !hasUnplayable && !c.unusable && !c.banned);
    const unplayable = !isPlayable;
    const inHand = Array.isArray(b.deck_info?.hand) && b.deck_info.hand.includes(Number(c.id));
    // Native wt.checkCards() sets c.available = false on hand cards that cannot be played (including AP checks),
    // while leaving it unset/true for cards with native under-energy cast rules (e.g. Haru E2+ Anchor Shot).
    const costOk = inHand ? (c.available !== false) : (cost <= Number(b.energy ?? 0) || baseCost < 0);
    const playable = !this.result && isPlayable && c.available !== false && costOk;

    const _validSparkId = (v) => {
      if (v == null) return "";
      const str = String(v).trim();
      return (!str || /^none$/i.test(str)) ? "" : str;
    };
    const sparks = [];
    const _pushSpark = (arr, v) => { const sv = _validSparkId(v); if (sv && !arr.includes(sv)) arr.push(sv); };
    if (c.r_spark && typeof c.r_spark === "object") {
      if (c.r_spark.category === "CATEGORY_PUBLIC") _pushSpark(sparks, c.r_spark.res_id);
      _pushSpark(sparks, c.r_spark.god_r_spark_res_id);
    }
    if (Array.isArray(c.support_r_spark)) {
      for (const sr of c.support_r_spark) _pushSpark(sparks, sr && typeof sr === "object" ? sr.res_id : sr);
    } else if (c.support_r_spark && typeof c.support_r_spark === "object") {
      _pushSpark(sparks, c.support_r_spark.res_id);
    }
    if (Array.isArray(c.partner_support_r_spark_res_ids)) {
      for (const sr of c.partner_support_r_spark_res_ids) _pushSpark(sparks, sr);
    }
    const ldOriginSparks = [];
    if (c.light_dark_origin_r_spark && typeof c.light_dark_origin_r_spark === "object") {
      if (c.light_dark_origin_r_spark.category === "CATEGORY_PUBLIC") {
        _pushSpark(ldOriginSparks, c.light_dark_origin_r_spark.res_id);
      }
      _pushSpark(ldOriginSparks, c.light_dark_origin_r_spark.god_r_spark_res_id);
    }
    // Native `gamecore` stores bind_count 0-based (start - 1, max bind_max_count - 1);
    // display stack count is 1-based (1..bind_max, e.g. Sword Tassel 1/20..20/20, Shadow of the Moon+ 3/5..5/5).
    const bindMax = Math.max(0, Number(c.bind_max_count ?? 0));
    const bindDisp = bindMax > 0 ? Math.min(bindMax, Math.max(1, Number(c.bind_count ?? 0) + 1)) : 0;
    const ovEffIds = this._tiperaOverrideEffIds(c);
    const disabledIdx = this._tiperaDisabledIdx(c);
    const liveEffIds = ovEffIds
      || (disabledIdx.length && Array.isArray(c.skill_eff_ids)
          ? c.skill_eff_ids.map((sid) => String(b.skillMap[sid]?.res_id || "")).filter(Boolean)
          : null);
    const tiperaInfo = this._tiperaFormUpgrade(c, row, liveTalents);
    let valueAdds = null;
    let countAdds = null;
    let condStacks = null;
    const mergedStatuses = this._extractStatuses(c);
    if (Array.isArray(c.continueSkill) && c.continueSkill.length && b.csMap) {
      const haveCs = new Set(mergedStatuses.map((s) => s.cs_id));
      for (const csKey of c.continueSkill) {
        const csObj = b.csMap[csKey];
        if (!csObj || csObj.removed || !csObj.res_id) continue;
        const csId = String(csObj.show_cs_res_id || csObj.res_id);
        if (haveCs.has(csId)) continue;
        haveCs.add(csId);
        const tv = Number(csObj.effective_term_value ?? csObj.term_value ?? 0);
        mergedStatuses.push({ cs_id: csId, value: tv });
      }
    }
    const sumNum = (v) => {
      if (typeof v === "number") return Number.isFinite(v) ? v : 0;
      if (Array.isArray(v)) {
        let acc = 0;
        for (const x of v) { const n = Number(x); if (Number.isFinite(n)) acc += n; }
        return acc;
      }
      return 0;
    };
    if (Array.isArray(c.skill_eff_ids) && b.skillMap) {
      for (let ei = 0; ei < c.skill_eff_ids.length; ei++) {
        const se = b.skillMap[c.skill_eff_ids[ei]];
        if (!se || !se.res_id) continue;
        const va = sumNum(se.changed_value);
        if (va !== 0) { if (!valueAdds) valueAdds = {}; valueAdds[se.res_id] = (valueAdds[se.res_id] || 0) + va; }
        const ca = sumNum(se.changed_count_value);
        if (ca !== 0) { if (!countAdds) countAdds = {}; countAdds[se.res_id] = (countAdds[se.res_id] || 0) + ca; }
        if (b.stackMap) {
          condStacks = _collectCondStacks(se, ei, b.stackMap, condStacks);
        }
      }
    }

    return {
      uid: Number(c.id),
      card_id: String(c.res_id),
      name: this._cardDisplayName(c),
      cost: Math.max(0, cost),
      base_cost: baseCost,
      x_cost: baseCost === -1,
      owner: ownerUi,
      owner_name: this._unitNameByUi(ownerUi),
      ego_c: String(row.ego_type || ""),
      category: String(row.card_category || "CARD_SKILL"),
      talents: liveTalents,
      sparks,
      ...(ldOriginSparks.length ? { ld_origin_sparks: ldOriginSparks } : {}),
      target: tgtType,
      needs_target: needsTarget,
      targets: needsTarget ? aliveMons : [],
      ...(needsTarget && typeof this.wt?.getTargetableMonsterPassiveFilteredIDs === "function" ? (() => {
        try {
          const ids = this.wt.getTargetableMonsterPassiveFilteredIDs(Number(c.id));
          if (Array.isArray(ids)) {
            const vt = ids.map((id) => this.monVmToUi.get(Number(id))).filter(Boolean);
            return { targets: vt, valid_targets: vt };
          }
        } catch (_) {}
        return {};
      })() : {}),
      created: Boolean(c.created),
      statuses: mergedStatuses,
      inspired: Boolean(c.inspired),
      retained: liveTalents.includes("TALENT_RETAIN"),
      bind: bindDisp,
      bind_max: bindMax,
      extra_talents: Array.isArray(c.add_talents) ? c.add_talents.map((x) => this._normalizeTalent(x)).filter(Boolean) : [],
      unplayable,
      leaded: liveTalents.includes("TALENT_LEAD"),
      ignite: Number(c.ignite ?? 0),
      exhaust_count: c.exhaust_count ?? null,
      remove_count: c.remove_count ?? null,
      recall_count: c.recall_count ?? null,
      collapse: (c.collapse_char_id || c.beforeCollapseCard || c.collapse_need_count != null)
        ? (() => {
            const bc = c.beforeCollapseCard;
            const bObj = (bc && typeof bc === "object") ? bc : (bc != null ? b.cardMap?.[bc] : null);
            return {
              used: Number(c.collapse_count ?? 0),
              need: Number(c.collapse_need_count ?? 0),
              replaces: bObj ? this._cardDisplayName(bObj) : null,
              owner: this.charVmToUi.get(Number(c.collapse_char_id ?? c.char_id)) || null,
            };
          })()
        : null,
      debuffs: Array.isArray(c.debuffs)
        ? c.debuffs.map((d) => (typeof d === "string" ? d : String(d?.name || d?.res_id || d?.type || ""))).filter(Boolean)
        : [],
      exhaust_left: liveTalents.includes("TALENT_EXHAUST") ? Math.max(1, Number(c.exhaust_left ?? c.exhaust_count ?? 1)) : 0,
      tipera: tiperaInfo,
      olga: Number(c.base_olga_count ?? 0) > 0
        ? { count: Number(c.olga_count ?? 0), max: Number(c.base_olga_count) }
        : null,
      removed_effs: disabledIdx.length,
      ...(liveEffIds && liveEffIds.length ? { eff_ids: liveEffIds } : {}),
      ...(disabledIdx.length ? { disabled_idx: disabledIdx } : {}),
      ...(valueAdds ? { value_adds: valueAdds } : {}),
      ...(countAdds ? { count_adds: countAdds } : {}),
      ...(condStacks ? { cond_stacks: condStacks } : {}),
      recall_left: liveTalents.includes("TALENT_RECALL") ? Math.max(1, Number(c.recall_left ?? c.recall_count ?? 1)) : 0,
      recall_reserved: Boolean(c.recall_reserved),
      linked: (() => {
        if (typeof this.wt?.isCardConnected === "function") {
          try { return Boolean(this.wt.isCardConnected(Number(c.id))); } catch (err) { this._recordWarning('vm_probe', err?.message || err); }
        }
        return !liveTalents.includes("TALENT_UNINTERACTIBLE")
          && (liveTalents.includes("TALENT_CONNECT") || liveTalents.includes("TALENT_CONNECT_INFINITE") || Boolean(c.connect_passive));
      })(),
      playable,
      outline: Array.isArray(c.outline)
        ? c.outline.map(String).filter(Boolean)
        : (c.outline === true
            ? ["active"]
            : (Array.isArray(c.handOutline) && c.handOutline.length ? c.handOutline.map(String).filter(Boolean) : [])),
    };
  }

  getPile(name) {
    if (!this.wt) return [];
    const di = this.wt.battle.deck_info;
    const map = {
      draw: di.deck || [],
      graveyard: di.discard || [],
      exhaust: di.exhaust || [],
      used: di.used || [],
      removed: this._removedCardIds(),
    };
    const cards = (map[name] || []).map((id) => this._cardView(id)).filter(Boolean);
    if (name === "draw") cards.sort((a, b) => (a.cost - b.cost) || String(a.name || "").localeCompare(String(b.name || "")));
    return cards;
  }

  getState(logFrom = null, logGen = null, opts = null) {
    this._syncMonsterUids();
    const { STAT_TYPE } = this.mods;
    const b = this.wt.battle;
    const ch = b.char.status.info;
    const partyHp = Math.max(0, Math.round(Number(ch[STAT_TYPE.S_CURRENT_HP] ?? 0)));
    const partyMaxHp = Math.max(1, Math.round(Number(ch[STAT_TYPE.S_HP] ?? 1000)));
    const partyShield = Math.max(0, Math.round(Number(ch[STAT_TYPE.S_CURRENT_SHIELD] ?? 0)));
    const partyDefBase = Number(ch[STAT_TYPE.S_DEF] ?? this.spec?.party?.def_base ?? this.spec?.party?.def ?? 100);
    const partyDef = this._liveStat(b.char.id, STAT_TYPE.S_DEF, partyDefBase);

    const members = b.chars.map((u, idx) => {
      const sp = this.memberSpecByVm.get(Number(u.id)) || {};
      const st = u.status.info;
      const br = this.db.get("char_base", u.res_id);
      const atkBase = Number(sp.atk_base ?? st[STAT_TYPE.S_ATK] ?? 100);
      const defBase = Number(sp.def_base ?? st[STAT_TYPE.S_DEF] ?? 50);
      const defShieldBase = Number(sp.def_shield ?? defBase);
      const liveAtk = this._liveStat(u.id, STAT_TYPE.S_ATK, st[STAT_TYPE.S_ATK] ?? atkBase);
      const liveDef = this._liveStat(u.id, STAT_TYPE.S_DEF, st[STAT_TYPE.S_DEF] ?? defBase);
      const liveDefShield = STAT_TYPE.S_DEF_SHIELD
        ? this._liveStat(u.id, STAT_TYPE.S_DEF_SHIELD, st[STAT_TYPE.S_DEF_SHIELD] ?? sp.def_shield ?? defBase)
        : Number(sp.def_shield ?? liveDef);
      const liveCri = this._liveStat(u.id, STAT_TYPE.S_CRI, st[STAT_TYPE.S_CRI] ?? sp.cri ?? 5);
      const liveCriDmg = this._liveStat(u.id, STAT_TYPE.S_CRI_DMG_RATE, st[STAT_TYPE.S_CRI_DMG_RATE] ?? sp.cri_dmg ?? 150);
      const liveCharge = STAT_TYPE.S_CHARGING_POWER
        ? this._liveStat(u.id, STAT_TYPE.S_CHARGING_POWER, st[STAT_TYPE.S_CHARGING_POWER] ?? sp.charging ?? 0)
        : Number(u.charging ?? sp.charging ?? 0);
      return {
        uid: this.charVmToUi.get(Number(u.id)) || `c${idx}`,
        char_id: String(u.res_id),
        name: sp.name || this.tText(br?.name, u.res_id),
        atk: liveAtk,
        def: liveDef,
        atk_base: atkBase,
        def_base: defBase,
        def_shield: liveDefShield,
        def_shield_base: defShieldBase,
        hp: Number(sp.hp ?? st[STAT_TYPE.S_HP] ?? 300),
        ep_charge: liveCharge,
        extra: sp.stat_extra || sp.extra || {},
        cri: liveCri,
        cri_dmg: liveCriDmg,
        limit: Number(sp.limit ?? u.limit_level ?? 0),
        statuses: this._extractStatuses(u),
        partner: sp.partner || "",
        ...(() => {
          const sc = this._stageChar(u.id) || u;
          return {
            stress: Number(sc.ego_stress ?? u.stress ?? 0),
            stress_max: Number(sp.stress_max ?? this._maxStress ?? 50),
            collapsed: Boolean(sc.collapse_on),
            collapse_used: Number(sc.collapse_card_count ?? 0),
            collapse_need: Number(sc.collapse_need_count ?? 0),
            collapse_count: Number(sc.collapse_experience_count ?? 0),
            link_crash: Boolean(sc.link_crash_on),
            stress_dec_pct: Number(sp.stress_dec_pct ?? 0),
            ego_discount: Boolean(sc.collapse_recovered_cost_decreased ?? sc.ego_discount ?? u.ego_discount),
          };
        })(),
      };
    });

    const monsters = b.monsters.map((m, idx) => {
      const sp = this.monSpecByVm.get(Number(m.id)) || {};
      const ms = m.status.info;
      const alive = this._isMonAlive(m);
      const mr = this.db.get("monster", m.res_id);
      const intentCard = String(m.nextCard || m.noti?.card_res_id || sp.intent_card || "");
      const nextNextCard = String(m.nextnextCard || "");
      const mcRow = intentCard ? this.db.get("monster_card", intentCard) : null;
      const uiUid = this.monVmToUi.get(Number(m.id)) || `m${this.waveIdx}_${idx}`;
      const dynName = m.name_uname ? this.tText(m.name_uname, "") : "";
      const name = dynName || sp.name || this.tText(mr?.name, m.res_id);
      const vis = this._monsterVisual(m, sp, mr);
      const modelId = vis.model_id;
      const liveAtk = this._liveStat(m.id, STAT_TYPE.S_ATK, ms[STAT_TYPE.S_ATK] ?? sp.atk ?? 0);
      const liveDef = this._liveStat(m.id, STAT_TYPE.S_DEF, ms[STAT_TYPE.S_DEF] ?? sp.def ?? 0);
      const liveDdr = Number(ms[STAT_TYPE.S_DMG_DECREASE_RATE] ?? sp.dmg_decrease_rate ?? 1);
      const tenCur = m.ego_field_value != null ? Number(m.ego_field_value) : Number(sp.tenacity ?? 0);
      const tenMax = m.ego_field_max_value != null ? Number(m.ego_field_max_value) : Number(sp.tenacity_max ?? tenCur);
      const countdown = m.mon_turn != null
        ? Number(m.mon_turn)
        : (m.turn_count != null ? Number(m.turn_count) : null);
      const actedDone = alive && countdown === -1 && Boolean(m.actioned);
      const summonerUi = (m.summoner_id != null && Number(m.summoner_id) > 0)
        ? (this.monVmToUi.get(Number(m.summoner_id)) || null)
        : (sp.summoner || null);
      const weak = this._formatWeakEgos(m.ego_field_egos, sp.weak || [], Boolean(sp.weak_override));
      const rawKw = Array.isArray(m.keywords) && m.keywords.length ? m.keywords : (sp.keywords || []);
      const kw = this._formatKeywords(rawKw);
      return {
        uid: uiUid,
        monster_id: String(m.res_id),
        name,
        hp: Math.max(0, Math.round(Number(ms[STAT_TYPE.S_CURRENT_HP] ?? 0))),
        max_hp: Math.max(1, Math.round(Number(ms[STAT_TYPE.S_HP] ?? sp.max_hp ?? 100))),
        atk: liveAtk,
        def: liveDef,
        dmg_decrease_rate: liveDdr,
        slot: Number(m.slot_idx ?? m.coord ?? sp.slot ?? idx),
        summoner: summonerUi,
        creature: sp.creature || null,
        untargetable: !alive || Boolean(m.untargetable || m.dormant),
        half_dead: m.half_dead ?? null,
        dormant: Boolean(m.dormant),
        fled: m.state === "run" || m.state === "changed",
        model_id: modelId,
        skin: vis.skin,
        stance: vis.stance,
        cmdset: vis.cmdset,
        phase: vis.phase,
        pattern_id: vis.pattern_id,
        damage_taken: this.damageTakenByMon.get(uiUid) || 0,
        held: (() => {
          const hm = b.deck_info?.monster;
          const raw = (hm && typeof hm === "object") ? (hm[m.id] || hm[String(m.id)] || []) : [];
          return (Array.isArray(raw) ? raw : []).map((cid) => {
            const card = (cid && typeof cid === "object") ? cid : b.cardMap?.[cid];
            if (!card) return null;
            return { uid: Number(card.id), card_id: String(card.res_id || ""), name: this._cardDisplayName(card) };
          }).filter(Boolean);
        })(),
        shield: Math.max(0, Math.round(Number(ms[STAT_TYPE.S_CURRENT_SHIELD] ?? 0))),
        alive,
        countdown,
        limitless: Boolean(m.is_limitless || m.limitless || sp.limitless),
        tenacity: tenCur,
        tenacity_max: tenMax,
        broken: Boolean(m.ego_breaked || m.ego_break_flag || m.groggy || m.is_break || m.broken),
        weak,
        intent: (alive && !actedDone) ? this._formatIntent(mcRow, intentCard, sp.intent || null) : null,
        intent_card: (alive && !actedDone) ? (intentCard || null) : null,
        next_intent_card: alive ? (nextNextCard || null) : null,
        intent_multi: Boolean(alive && !actedDone && mcRow && mcRow.monster_noti_multi_attack_flag === "YES"),
        notice_damage: (alive && !actedDone && m.noticeDamage != null) ? m.noticeDamage : null,
        keywords: kw,
        statuses: this._extractStatuses(m),
      };
    });

    const hand = b.deck_info.hand.map((id) => this._cardView(id)).filter(Boolean);
    const fullLog = this.log;
    const k = (logFrom != null && Number(logGen) === this.logGen)
      ? Math.max(0, Math.min(Number(logFrom), fullLog.length))
      : 0;

    const cardNames = (ids) => (ids || []).map((id) => {
      const c = b.cardMap[id];
      return c ? this._cardDisplayName(c) : "";
    }).filter(Boolean);
    const epState = this._epStateView();
    const pending = this._extractPending();

    let bossView = null;
    if (this.spec?.boss_mode?.component) {
      bossView = {
        cur: Number(b.battle_step_mode?.cur ?? this.spec.boss_mode.cur ?? 0),
        max: Number(b.battle_step_mode?.max ?? this.spec.boss_mode.max ?? 1),
        type: String(this.spec.boss_mode.type || ""),
        component: String(this.spec.boss_mode.component),
      };
    }

    let fsoView = null;
    if (this.spec?.fso && !this.spec?.dummy) {
      const f = this.spec.fso;
      const bs = this.wt?.battle_stage_worktable?.battle_stage;
      const partyHpNow = Math.max(0, Math.round(Number(b.char?.status?.info?.[STAT_TYPE.S_CURRENT_HP] ?? b.char?.hp ?? 0)));
      const fell = Boolean(this.result && partyHpNow <= 0);
      const starsArr = Array.isArray(f.stars) ? f.stars : [];
      const curTurn = Math.max(1, Number(b.turn || 1));
      const dInfo = bs?.disaster_boss_rank_info || bs?.disaster_boss_hunt_info || null;
      const rInfo = bs?.remnants_boss_penalty_info || null;
      if (f.gr && dInfo) {
        const sc = Math.max(0, Math.round(Number(dInfo.score || 0)));
        const bonus = Math.max(0, Math.round(Number(dInfo.bonus_score || 0)));
        const dmgSc = Math.max(0, Math.round(Number(dInfo.damage_score || 0)));
        const shSc = Math.max(0, Math.round(Number(dInfo.shield_score || 0)));
        const hlSc = Math.max(0, Math.round(Number(dInfo.heal_score || 0)));
        const addBonus = Math.max(0, Math.round(Number(dInfo.score_add_bonus || 0)));
        const base = Math.max(0, sc - bonus - addBonus - shSc - hlSc);
        const phase = Number(f.gr.phase || 1);
        const p1Max = Number(f.gr.phase1_max ?? -1);
        const p1Capped = (phase === 1 && p1Max >= 0) ? Math.max(0, dmgSc - base) : 0;
        const cardCap = Number(f.card_cap ?? -1);
        const capped = cardCap >= 0 ? Math.max(0, this._fsoRawHpDmg - dmgSc) : 0;
        const maxTurn = Number(f.max_turn || 10);
        const addMax = Number(this.db?.get("disaster_constant_meta", "boss_rank_turn_add_max")?.value ?? 3) || 3;
        const clearedVanguard = this.result === "win" && !fell && phase === 1 && Number(b.monsters?.every?.((m) => !m || Number(m.status?.info?.[STAT_TYPE.S_CURRENT_HP] ?? 0) <= 0) || (Number(b.battle_step_mode?.cur || 0) >= Number(f.gr.kill_count || 1)));
        const leftOver = clearedVanguard ? Math.min(Math.max(0, maxTurn - curTurn), addMax) : null;
        const kills = clearedVanguard ? Math.max(Number(f.gr.kill_count || 1), Number(b.battle_step_mode?.cur || 0)) : Number(b.battle_step_mode?.cur || 0);
        const rb = dInfo.rank_buff_eff_id ? this.db?.get("rank_buff_eff", dInfo.rank_buff_eff_id) : null;
        const bPct = Number(rb?.bonus_combatant_score || 0);
        let featuredCount = 0;
        if (bPct > 0 && rb?.bonus_combatant_link_char_base_id) {
          const want = new Set(String(rb.bonus_combatant_link_char_base_id).replace(/[\[\]\s]/g, "").split(",").filter(Boolean));
          for (const ms of this.spec?.members || []) if (want.has(String(ms.char_id || ""))) featuredCount++;
        }
        fsoView = {
          ...f,
          score: sc,
          damage: dmgSc,
          bonus,
          score_add_bonus: addBonus,
          base,
          got: starsArr.filter((sv) => sv > 0 && sc >= sv).length,
          capped,
          fell,
          featured_bonus_pct: featuredCount > 0 ? featuredCount * bPct : 0,
          gr: {
            ...f.gr,
            shield: shSc,
            heal: hlSc,
            kills,
            left_over: leftOver,
            fell,
            phase1_capped: p1Capped,
          },
        };
      } else if (rInfo) {
        const sc = Math.max(0, Math.round(Number(rInfo.score || 0)));
        const bonus = Math.max(0, Math.round(Number(rInfo.bonus_score || 0)));
        const dmgSc = Math.max(0, Math.round(Number(rInfo.damage_score || 0)));
        const addBonus = Math.max(0, Math.round(Number(rInfo.score_add_bonus || 0)));
        const base = Math.max(0, sc - bonus - addBonus);
        const cardCap = Number(f.card_cap ?? -1);
        const capped = cardCap >= 0 ? Math.max(0, this._fsoRawHpDmg - dmgSc) : 0;
        fsoView = {
          ...f,
          score: sc,
          damage: dmgSc,
          bonus,
          score_add_bonus: addBonus,
          base,
          got: starsArr.filter((sv) => sv > 0 && sc >= sv).length,
          capped,
          fell,
        };
      } else {
        const dmg = Math.round(Number(this.totals.dealt || 0));
        const cap = Number(f.cap ?? f.score_cap ?? 0);
        fsoView = {
          ...f,
          damage: dmg,
          score: cap > 0 ? Math.min(cap, dmg) : dmg,
          base: cap > 0 ? Math.min(cap, dmg) : dmg,
          bonus: 0,
          capped: 0,
          fell,
        };
      }
    }

    if (!opts?.skipLiveCards && !this.wt?.isPreview && !this.wt?.turnEndHpPreviewing) {
      try { this._enrichLiveCardNumbers(hand, epState.slots, monsters); } catch (err) { this._recordWarning("live_card_numbers", err?.message || err); }
    }

    return {
      vm_engine: {
        active: true,
        build: this.build,
        battle_id: this.wt.battleInitWorktable.battle_init.battle_res_id || "",
        decoded_modules: this.irCache.size,
        action_blocks: this.totalActionBlocks,
        can_undo: this.actionHistory.length > 0 || Boolean(pending && pending.action?.type !== "start_pick"),
        can_redo: this.redoStack.length > 0 && !pending,
      },
      turn: Math.max(1, Number(b.turn || 1)),
      ap: Math.max(0, Number(b.energy ?? 3)),
      result: this.result,
      wave: this.waveIdx + 1,
      waves: Number(this.spec?.waves || (b.battle_step_mode?.battle_ids?.length || 1)),
      goal_finish: null,
      ep: Number(b.ep ?? b.char.ep ?? 0),
      ep_max: Number(b.ep_max ?? this.spec?.ep_max ?? 700),
      ep_slots: epState.slots,
      ep_queue: epState.queue,
      party: {
        uid: "party",
        hp: partyHp,
        max_hp: partyMaxHp,
        shield: partyShield,
        def: partyDef,
        def_base: partyDefBase,
        statuses: this._extractStatuses(b.char),
      },
      members,
      monsters,
      hand,
      piles: {
        draw: (b.deck_info.deck || []).length,
        graveyard: (b.deck_info.discard || []).length,
        exhaust: (b.deck_info.exhaust || []).length,
        used: (b.deck_info.used || []).length,
        removed: this._removedCardIds().length,
      },
      piles_detail: {
        draw: cardNames(b.deck_info.deck).sort(),
        graveyard: cardNames(b.deck_info.discard),
        exhaust: cardNames(b.deck_info.exhaust),
        used: cardNames(b.deck_info.used),
        removed: cardNames(this._removedCardIds()),
      },
      log: fullLog.slice(k).map((e) => (e && typeof e === "object" ? { ...e } : e)),
      log_from: k,
      log_gen: this.logGen,
      log_len: fullLog.length,
      tipera_shapes: this._tiperaShapesView(b),
      boss: bossView,
      stage: this.spec?.stage || null,
      fso: fsoView,
      dummy: Boolean(this.spec?.dummy),
      stress_on: (() => {
        if (this.spec?.stress_on === false) return false;
        const cfgId = this.wt?.battle_stage_worktable?.battle_stage?.ingame_content_config_id;
        const cfg = cfgId ? this.db?.get("ingame_content_config", cfgId) : null;
        if (!cfg) return true;
        const enabled = String(cfg.enable_stress_turn || "NO").toUpperCase() === "YES"
          || String(cfg.enable_stress_hit || "NO").toUpperCase() === "YES";
        return enabled || members.some((m) => Number(m?.stress || 0) > 0 || Boolean(m?.collapsed));
      })(),
      link_crash: Boolean(this.mods?.StressProc?.isLinkCrashed?.(this.wt?.battle_stage_worktable)),
      crit_mode: this.critMode,
      rage_on: Boolean(this.spec?.rage_on),
      immortal: Boolean(this.immortal),
      totals: {
        dealt: this.totals.dealt,
        taken: this.totals.taken,
        by_card: { ...this.totals.by_card },
        by_member: { ...this.totals.by_member },
        by_turn: { ...this.totals.by_turn },
        hits: this.totals.hits,
        crits: this.totals.crits,
        per_turn_avg: this.totals.per_turn_avg,
      },
      cs_mods: this._liveCsMods(),
      unsupported: [],
      pending,
      error: null,
      vm_actions: this.actionHistory,
      ...(Array.isArray(this.spec?.start_picks) && this.spec.start_picks.length ? { vm_start_picks: this.spec.start_picks } : {}),
    };
  }

  /**
   * Read-only map of live status value & max-stack modifications driven by
   * active SKILL_EFF_TARGET_CS_VALUE_ADD (47 rows, e.g. Tiphera E6 +5% on
   * Archetype: △, Khalipe E6 +150% Silver Veil, Narja E4 +40% Predation,
   * Yuki E6 +5% Blade Dance, Olga E6 +4% Shard Erosion, Selena E2 +20% Mark)
   * and SKILL_EFF_OVERLAY_VALUE_MAX_ADD (7 rows, e.g. Hilde E6 +40 Zero In,
   * Veronica E4 +1 Reload, Yuki E6 +1 Blade Dance, Hugo +2 Hunt, Diana E6 +10).
   */
  _liveCsMods() {
    const b = this.wt?.battle;
    if (!b || !this.db) return {};
    const parseList = lst;
    const valAcc = new Map(); // effId -> { csId, base, add, pct, mul }
    const maxAcc = new Map(); // csId -> { base, add }
    const ensureEff = (csId, eid, er) => {
      let e = valAcc.get(eid);
      if (!e) {
        const base = Number(er?.eff_value ?? 0);
        if (!Number.isFinite(base)) return null;
        e = { csId, base, add: 0, pct: 0, mul: 1 };
        valAcc.set(eid, e);
      }
      return e;
    };
    for (const sk of Object.values(b.skillMap || {})) {
      if (!sk || sk.removed) continue;
      const er = this.db.get("skill_eff", sk.res_id);
      if (!er) continue;
      const eff = String(er.eff || "");
      if (eff !== "SKILL_EFF_TARGET_CS_VALUE_ADD" && eff !== "SKILL_EFF_OVERLAY_VALUE_MAX_ADD") continue;
      let tv = 1;
      if (sk.parent?.type === "CS") {
        const pcs = b.csMap?.[sk.parent.id];
        if (!pcs || pcs.removed) continue;
        // Skip enemy-owned passives so player tooltips aren't skewed by monster-side mods
        if (this.monVmToUi?.has(Number(pcs.owner_id))) continue;
        const tvRaw = pcs.effective_term_value ?? pcs.term_value ?? sk.termValue ?? 1;
        tv = Number.isFinite(Number(tvRaw)) ? Number(tvRaw) : 1;
      }
      const opts = parseList(er.eff_opt);
      if (opts.includes("enemy")) continue;
      const rawV = Number(sk.eff_value ?? er.eff_value ?? 0);
      if (!Number.isFinite(rawV) || rawV === 0) continue;
      const effV = (sk.cs_value_category === 1 && (sk.cs_operation_rule === 1 || sk.cs_operation_rule === 2))
        ? rawV * tv : rawV;
      const targets = parseList(er.link_cs_id);
      const sign = String(er.eff_value_math_sign || "MATHSIGN_ADD").trim().toUpperCase();
      if (eff === "SKILL_EFF_OVERLAY_VALUE_MAX_ADD") {
        for (const tcs of targets) {
          const crow = this.db.get("cs", tcs);
          if (!crow) continue;
          const bmx = Number(crow.overlay_value_max);
          if (!Number.isFinite(bmx)) continue;
          let m = maxAcc.get(tcs);
          if (!m) { m = { base: bmx, add: 0 }; maxAcc.set(tcs, m); }
          if (sign === "MATHSIGN_SUBTRACT") m.add -= effV;
          else m.add += effV;
        }
      } else {
        const excepts = new Set(opts.filter((o) => o.startsWith("except_")).map((o) => o.slice(7)));
        for (const tcs of targets) {
          const crow = this.db.get("cs", tcs);
          if (!crow) continue;
          for (const eid of parseList(crow.link_skill_eff_id)) {
            if (excepts.has(eid)) continue;
            const ter = this.db.get("skill_eff", eid);
            if (!ter || ter.eff_value === undefined || ter.eff_value === null || ter.eff_value === "") continue;
            const st = ensureEff(tcs, eid, ter);
            if (!st) continue;
            if (sign === "MATHSIGN_ADD" || sign === "MATHSIGN_NONE") st.add += effV;
            else if (sign === "MATHSIGN_SUBTRACT") st.add -= effV;
            else if (sign === "MATHSIGN_ADD_HUND_MULTIPLY_PCT") st.pct += effV;
            else if (sign === "MATHSIGN_MULTIPLY") st.mul *= effV;
          }
        }
      }
    }
    const out = {};
    for (const [eid, st] of valAcc) {
      const live = round2((st.base + st.add) * (1 + st.pct / 100) * st.mul);
      if (Math.abs(live - st.base) < 1e-6) continue;
      if (!out[st.csId]) out[st.csId] = {};
      if (!out[st.csId].eff) out[st.csId].eff = {};
      out[st.csId].eff[eid] = live;
    }
    for (const [tcs, m] of maxAcc) {
      const live = Math.max(0, round2(m.base + m.add));
      if (Math.abs(live - m.base) < 1e-6) continue;
      if (!out[tcs]) out[tcs] = {};
      out[tcs].max = live;
    }
    return out;
  }
  /**
   * Resolve a monster's current visual model/stance/cmdset/skin from live
   * `wt.battle.monsterPattern` (or an explicit `patIdOverride` during a phase
   * action) so multi-phase transformations (e.g. Shavrakhar -> Waltraute
   * `3000535_stance1`) never stay stuck on initial phase-1 stance/cmdset.
   */
  _monsterVisual(m, sp = {}, mr = null, patIdOverride = null) {
    const b = this.wt?.battle;
    const mid = m && m.id != null ? Number(m.id) : null;
    const livePat = (mid != null && b?.monsterPattern?.[mid]?.pattern_id)
      ? String(b.monsterPattern[mid].pattern_id) : "";
    const patId = (patIdOverride && String(patIdOverride) !== "none")
      ? String(patIdOverride)
      : (livePat || (sp.pattern_id ? String(sp.pattern_id) : ""));
    const pat = patId ? this.db.get("monster_pattern", patId) : null;
    const patModel = pat?.change_link_model_define_id ? String(pat.change_link_model_define_id).trim() : "";
    const dynModel = (!patIdOverride && m?.name_model_define_id) ? String(m.name_model_define_id).trim() : "";
    const model_id = (patModel && patModel !== "none")
      ? patModel
      : ((dynModel && dynModel !== "none")
        ? dynModel
        : (sp.model_id || String(mr?.link_model_define_id || "")));
    const csRaw = pat?.command_set_name ? String(pat.command_set_name).trim() : "";
    let cmdset, stance;
    if (csRaw && csRaw.toLowerCase() !== "none") {
      cmdset = csRaw;
      const parts = csRaw.split("_");
      stance = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : "normal";
    } else {
      cmdset = sp.cmdset || model_id || null;
      stance = sp.stance || "normal";
    }
    const skRaw = pat?.skin ? String(pat.skin).trim() : "";
    const skin = (skRaw && skRaw.toLowerCase() !== "none") ? skRaw : (sp.skin || null);
    const phase = (mid != null && b?.monsterPhase?.[mid]?.current_phase != null)
      ? Number(b.monsterPhase[mid].current_phase) : null;
    return { pattern_id: patId || null, phase, model_id, cmdset, stance, skin };
  }

  /**
   * Read-only check matching `skill_effect_proc.js` `#62` / `#80` for whether a
   * card play counts as a Weakness Attack (`opts.egoAttack`) against `targetObj`.
   */
  _computePreviewEgoAttack(wt, {
    vmId,
    vmCard = null,
    targetObj = null,
    skillId = undefined,
    dmgAttr = [],
    egoColor = "",
    qPass = null,
    sep = null,
  }) {
    const b = wt?.battle;
    if (!b || typeof wt.getPassiveByType !== "function") return false;
    const query = typeof qPass === "function"
      ? qPass
      : (sourceId, effType, opts = {}) => {
        if (sourceId == null) return [];
        try {
          const arr = wt.getPassiveByType({
            source_id: sourceId,
            type: effType,
            is_card: Boolean(opts.isCard),
            is_pre: true,
            skip_error: true,
            char_id: opts.charId ?? sourceId,
            caster_id: opts.casterId ?? sourceId,
          });
          return Array.isArray(arr) ? arr : [];
        } catch {
          return [];
        }
      };

    const partyId = b.char?.id;
    const cardId = vmCard?.id;
    const isMonsterTarget = Boolean(targetObj && wt.isMonsterByID?.(targetObj.id));
    if (targetObj != null && !isMonsterTarget) return false;

    const isActivePassive = (psk) => {
      if (!psk || psk.removed) return false;
      const pcs = psk.parent?.type === "CS" ? b.csMap?.[psk.parent.id] : null;
      return !(pcs && pcs.removed);
    };

    // SKILL_EFF_NOT_EGO_ATTACK overrides all weakness-attack conditions to false
    const notEgoList = [
      ...query(vmId, "SKILL_EFF_NOT_EGO_ATTACK", { charId: vmId, casterId: vmId }),
      ...(cardId != null ? query(cardId, "SKILL_EFF_NOT_EGO_ATTACK", { isCard: true, charId: vmId, casterId: vmId }) : []),
    ];
    if (notEgoList.some(isActivePassive)) return false;

    // Resolve common ego string (EGO_NARCISSISM / EGO_NORMS / etc.) matching target.ego_field_egos
    const bcp = this.mods?.BattleCardProc?.getInstance?.();
    const cp = this._cpInst || (this._cpInst = this.mods?.ContentsProc?.getInstance?.() || null);
    let cardEgoCommon = null;
    if (cardId != null && typeof bcp?.getEgo === "function") {
      try { cardEgoCommon = bcp.getEgo(wt, cardId); } catch {}
    }
    if (!cardEgoCommon && vmId != null && typeof bcp?.getCombatantEgo === "function") {
      try { cardEgoCommon = bcp.getCombatantEgo(wt, vmId); } catch {}
    }
    if (!cardEgoCommon && egoColor && typeof cp?.convertEgoCommon === "function") {
      try { cardEgoCommon = cp.convertEgoCommon(egoColor); } catch {}
    }

    if (isMonsterTarget) {
      const effCardEgo = cardEgoCommon === "EGO_ALL"
        ? (targetObj.ego_field_egos?.[0] ?? "NONE")
        : cardEgoCommon;
      if (effCardEgo && typeof wt.isIncludeEgo === "function" && wt.isIncludeEgo(targetObj.ego_field_egos, effCardEgo)) {
        return true;
      }
    }

    const matchesPassive = (psk) => {
      if (!isActivePassive(psk)) return false;
      if (sep && typeof sep.checkValueAddOpts === "function") {
        try {
          return Boolean(sep.checkValueAddOpts(wt, {
            passive_id: psk.skill_id,
            eff_opts: psk.eff_opts,
            skill_id: skillId,
            card_id: cardId,
            target: targetObj,
            egoAttack: false,
            crit: false,
            destroy: false,
            ego_type: egoColor || "NONE",
            first_hit: true,
            dmg_attr: dmgAttr,
            shield_attr: [],
          }));
        } catch {
          return false;
        }
      }
      return true;
    };

    const wpEnum = this.mods?.TALENT?.TALENT_WEAKPOINT ?? 33;
    if (Array.isArray(vmCard?.talents) && (vmCard.talents.includes(wpEnum) || vmCard.talents.includes("TALENT_WEAKPOINT"))) {
      return true;
    }

    if (cardId != null) {
      const egoAlways = [
        ...query(cardId, "SKILL_EFF_EGO_ATTACK_ALWAYS", { isCard: true, charId: vmId, casterId: vmId }),
        ...(partyId != null ? query(partyId, "SKILL_EFF_EGO_ATTACK_ALWAYS", { charId: vmId, casterId: vmId }) : []),
        ...query(vmId, "SKILL_EFF_EGO_ATTACK_ALWAYS", { charId: vmId, casterId: vmId }),
      ];
      if (egoAlways.some((psk) => {
        if (!isActivePassive(psk)) return false;
        if (Array.isArray(psk.eff_opts) && psk.eff_opts.length > 0 && (!cardEgoCommon || !psk.eff_opts.includes(cardEgoCommon))) {
          return false;
        }
        return matchesPassive(psk);
      })) {
        return true;
      }
    }

    const weakAlways = [
      ...query(vmId, "SKILL_EFF_WEAK_EGO_DAMAGE_ALWAYS", { charId: vmId, casterId: vmId }),
      ...(cardId != null ? query(cardId, "SKILL_EFF_WEAK_EGO_DAMAGE_ALWAYS", { isCard: true, charId: vmId, casterId: vmId }) : []),
    ];
    if (weakAlways.some(matchesPassive)) return true;

    if (isMonsterTarget) {
      const csp = this._cspInst || (this._cspInst = this.mods?.ContinueSkillProc?.getInstance?.() || null);
      const takeAlways = query(targetObj.id, "SKILL_EFF_EGO_ATTACK_TAKE_ALWAYS", { charId: targetObj.id, casterId: vmId });
      if (takeAlways.some((psk) => {
        if (!isActivePassive(psk)) return false;
        const linkEgos = psk.eff_opt_multiple_link;
        if (Array.isArray(linkEgos) && linkEgos.length > 0 && typeof cp?.convertEgoCommon === "function") {
          const mapped = linkEgos.map((x) => cp.convertEgoCommon(x));
          if (!mapped.includes(cardEgoCommon || "NONE")) return false;
        }
        if (typeof csp?.checkTermValuePassive === "function") {
          try {
            if (!csp.checkTermValuePassive(wt, psk.skill_id, vmId, true, true)) return false;
          } catch {
            return false;
          }
        }
        return true;
      })) {
        return true;
      }
    }

    return false;
  }

  /**
   * Read-only evaluation of live hand card and Ego Skill damage/shield/heal
   * previews (base value, X-cost AP scaling, value-add modifiers, and
   * per-target Weakness Attack / incoming debuffs). Restores any temporary
   * probe fields so battle state is never mutated.
   */
  _getSep() {
    if (this._sepInst) return this._sepInst;
    const Cls = this.mods?.SkillEffectProc;
    return (this._sepInst = Cls ? (typeof Cls.getInstance === "function" ? Cls.getInstance() : new Cls()) : null);
  }

  _readPassiveVal(wt, sep, sk, er, cs, ctx = null) {
    const b = wt?.battle;
    if (sep && typeof sep.calcValue === "function" && sk?.skill_id != null) {
      try {
        const cv = Number(sep.calcValue(wt, sk.skill_id, {
          is_pre: true, skip_error: true,
          char_id: ctx?.charId ?? cs?.owner_id ?? b?.char?.id,
          caster_id: ctx?.casterId ?? cs?.caster_id ?? ctx?.charId ?? b?.char?.id,
          target: ctx?.targetObj || null,
          card_id: ctx?.cardId,
          skill_id: ctx?.skillId,
        }));
        if (Number.isFinite(cv)) return cv;
      } catch (_) {}
    }
    const rawV = Number(sk?.eff_value ?? er?.eff_value ?? 0);
    if (!Number.isFinite(rawV)) return 0;
    const tv = Number(cs?.effective_term_value ?? cs?.term_value ?? sk?.termValue ?? 1);
    if (sk?.cs_value_category === 1 && (sk?.cs_operation_rule === 1 || sk?.cs_operation_rule === 2)) {
      return rawV * (Number.isFinite(tv) ? tv : 1);
    }
    return rawV;
  }

  _enrichLiveCardNumbers(handViews, epSlotViews, monViews) {
    const wt = this.wt;
    const b = wt?.battle;
    if (!b || typeof wt.getPassiveByType !== "function") return;
    const sep = this._getSep();
    const gmMath = this._gmMath || (this._gmMath = (() => {
      try {
        const ns = this.vm?.modules?.get("gamecore/foundation/game_math.js")?.ns;
        return {
          ceil: typeof ns?.ceil === "function" ? ns.ceil : null,
          floor: typeof ns?.floor === "function" ? ns.floor : null,
          round: typeof ns?.round === "function" ? ns.round : null,
        };
      } catch {
        return { ceil: null, floor: null, round: null };
      }
    })());
    const gmCeil = gmMath.ceil || this._gmCeil || ((x) => Math.ceil(x - 1e-8));
    const gmFloor = gmMath.floor || ((x) => Math.floor(x + 1e-8));
    const gmRound = gmMath.round || ((x) => Math.round(x + 1e-8));
    const parseArr = lst, isTake = _isTakeOpt, normEgo = _normEgoStr;
    const DMG_EFFS = new Set(["SKILL_EFF_DMG", "SKILL_EFF_EXTRA_DMG", "SKILL_EFF_DMG_IGNORE_COND", "SKILL_EFF_NIHILUM_META_DMG"]);
    const SKIP_DMG_CNT_SORT = new Set(["SORT_COLLAPSE_SKILL", "SORT_COLLAPSE", "SORT_SUPPORT", "SORT_BREAK_IN"]);
    const SH_EFFS = new Set(["SKILL_EFF_SHIELD", "SKILL_EFF_EXTRA_SHIELD", "SKILL_EFF_SHIELD_IGNORE_COND"]);
    const HL_PCT_EFFS = new Set(["SKILL_EFF_CURE", "SKILL_EFF_CURE_IGNORE_COND"]);
    const HL_FLAT_EFFS = new Set(["SKILL_EFF_HEAL", "SKILL_EFF_HEAL_IGNORE_COND"]);
    const partyId = b.char?.id;

    // Cache unit passive lists across all hand cards & ep_slots for this state snapshot.
    const passCache = new Map();
    const qPass = (sourceId, effType, { isCard = false, charId = sourceId, casterId = sourceId } = {}) => {
      if (sourceId == null) return [];
      const ck = `${sourceId}|${effType}|${isCard ? 1 : 0}|${charId}|${casterId}`;
      let hit = passCache.get(ck);
      if (hit !== undefined) return hit;
      try {
        const arr = wt.getPassiveByType({
          source_id: sourceId,
          type: effType,
          is_card: isCard,
          is_pre: true,
          skip_error: true,
          char_id: charId,
          caster_id: casterId,
        });
        hit = Array.isArray(arr) ? arr : [];
      } catch {
        hit = [];
      }
      passCache.set(ck, hit);
      return hit;
    };

    const collectUnitPassives = (vmId, cardId, effType) => {
      const seen = new Set();
      const rows = [];
      for (const sid of [vmId, partyId, cardId]) {
        if (sid == null) continue;
        const isCard = sid === cardId;
        for (const sk of qPass(sid, effType, { isCard, charId: vmId, casterId: vmId })) {
          if (!sk || sk.removed || seen.has(sk.skill_id)) continue;
          const er = this.db.get("skill_eff", sk.res_id) || {};
          if (isTake(sk, er)) continue;
          seen.add(sk.skill_id);
          rows.push([sk, er, false]);
        }
      }
      for (const ch of b.chars || []) {
        if (!ch || Number(ch.id) === Number(vmId)) continue;
        for (const sk of qPass(ch.id, effType, { charId: vmId, casterId: vmId })) {
          if (!sk || sk.removed || seen.has(sk.skill_id)) continue;
          const cs = sk.parent?.type === "CS" ? b.csMap?.[sk.parent.id] : null;
          const crow = cs ? this.db.get("cs", cs.res_id) : null;
          if (String(crow?.own_type || "") !== "OWN_CHAR_EFF_TEAM") continue;
          const er = this.db.get("skill_eff", sk.res_id) || {};
          if (isTake(sk, er)) continue;
          seen.add(sk.skill_id);
          rows.push([sk, er, false]);
        }
      }
      return rows;
    };

    const fold = (acc, signRaw, val, take, forceFinal) => _foldPassiveMod(acc, signRaw, val, take, forceFinal);
    const readPassiveVal = (sk, er, cs, ctx) => this._readPassiveVal(wt, sep, sk, er, cs, ctx);

    const stagePassivesMap = wt?.battle_stage_worktable?.battle_stage?.passives || null;
    const stagePassiveMult = (effType, unitVmId) => {
      const list = stagePassivesMap?.[effType];
      if (!Array.isArray(list) || !list.length) return 1;
      let sum = 0;
      for (const p of list) {
        if (!p) continue;
        if (p.linked_type === "PARTNER_EGO_PASSIVE" && Number(p.linked_char_id) !== Number(unitVmId)) continue;
        const v = Number(p.eff_value ?? 0);
        if (Number.isFinite(v)) sum += v;
      }
      return Math.max(0, 1 + sum / 100);
    };

    const applyAcc = (baseVal, dAcc, fAcc, round = true, mult = 1) => {
      if (fAcc && fAcc.fix != null) {
        const v = fAcc.fix * mult;
        return Math.max(0, round ? gmRound(v) : v);
      }
      if (dAcc.fix != null) {
        const v = dAcc.fix * mult;
        return Math.max(0, round ? gmRound(v) : v);
      }
      const finalMult = dAcc.dec * (1 + dAcc.final) * (fAcc ? (1 + fAcc.final) * fAcc.dec : 1);
      const raw = (baseVal * (1 + dAcc.multi) + dAcc.plus) * finalMult * mult;
      if (!round) return Math.max(0, raw);
      if (raw <= 0) return 0;
      // Match applyDamageValueModifiers / procHealCalculate / procShieldCalculate directional rounding.
      if (finalMult > 1 + 1e-9) return Math.max(0, gmCeil(raw));
      if (finalMult < 1 - 1e-9) return Math.max(0, gmFloor(raw));
      return Math.max(0, gmRound(raw));
    };

    // Match skill_effect_proc.js::getDamageValueModifiers (@52-256), procHealCalculate (#137 @659),
    // and procShieldCalculate (#160 @786): r_spark_multiply_pct_value initializes multi_enchant
    // (additive with dAcc.multi), and DMG_ATTR_STRENGTH_REF_0/_1 adds stack * 20 to plus_enchant.
    const applySkillBuiltins = (sk, attrs, dAcc, { isDmg = false } = {}) => {
      const sparkPct = Number(sk?.r_spark_multiply_pct_value ?? 0);
      if (Number.isFinite(sparkPct) && sparkPct !== 0) {
        dAcc.multi += sparkPct / 100;
      }
      if (isDmg && b.stackMap) {
        if (attrs.includes("DMG_ATTR_STRENGTH_REF_0")) {
          const st0 = Number(b.stackMap[sk.stack_value0 ?? -1]?.stack ?? 0);
          if (Number.isFinite(st0) && st0 !== 0) dAcc.plus += st0 * 20;
        }
        if (attrs.includes("DMG_ATTR_STRENGTH_REF_1")) {
          const st1 = Number(b.stackMap[sk.stack_value1 ?? -1]?.stack ?? 0);
          if (Number.isFinite(st1) && st1 !== 0) dAcc.plus += st1 * 20;
        }
      }
    };

    const applyFixedSparkPct = (baseVal, sk, isImmutable) => {
      const sparkPct = Number(sk?.r_spark_multiply_pct_value ?? 0);
      if (!isImmutable && Number.isFinite(sparkPct) && sparkPct !== 0) {
        return Math.max(0, gmCeil(baseVal * (1 + sparkPct / 100)));
      }
      return Math.max(0, gmRound(baseVal));
    };

    const livingMons = [];
    for (const mv of monViews || []) {
      if (!mv || !mv.alive) continue;
      const mVmId = this.monUiToVm.get(mv.uid);
      if (mVmId == null) continue;
      const mObj = (b.monsters || []).find((x) => x && Number(x.id) === Number(mVmId));
      if (mObj) {
        const csSig = (mv.statuses || [])
          .map((x) => `${x.cs_id}=${x.value}`)
          .sort()
          .join(",");
        const hpPct = mv.max_hp > 0 ? Math.round((Number(mv.hp || 0) / Number(mv.max_hp)) * 100) : 100;
        const shFlag = Number(mv.shield || 0) > 0 ? 1 : 0;
        const egoSig = Array.isArray(mObj.ego_field_egos) ? [...mObj.ego_field_egos].sort().join(",") : "";
        const sig = `${mv.monster_id || ""}|${hpPct}|${shFlag}|${mv.broken ? 1 : 0}|${egoSig}|${csSig}`;
        livingMons.push({ uid: mv.uid, vmId: Number(mVmId), obj: mObj, sig });
      }
    }

    // Index live CARD skills once instead of scanning full skillMap per card.
    const cardSkills = new Map();
    for (const sk of Object.values(b.skillMap || {})) {
      if (!sk || sk.removed || sk.parent?.type !== "CARD") continue;
      const cid = Number(sk.parent.id);
      let arr = cardSkills.get(cid);
      if (!arr) { arr = []; cardSkills.set(cid, arr); }
      arr.push(sk);
    }

    const evalMods = (vmId, ego, vmCard, sk, attrs, effTypes, targetObj, isShield, allowEgoAttack) => {
      const dAcc = { plus: 0, multi: 0, final: 0, dec: 1, fix: null };
      const fAcc = { plus: 0, multi: 0, final: 0, dec: 1, fix: null };
      const egoAttack = (!isShield && allowEgoAttack)
        ? this._computePreviewEgoAttack(wt, {
          vmId,
          vmCard,
          targetObj,
          skillId: sk.skill_id,
          dmgAttr: attrs,
          egoColor: ego,
          qPass,
          sep,
        })
        : false;
      const probeArgs = {
        skill_id: sk.skill_id,
        card_id: vmCard.id,
        target: targetObj,
        egoAttack,
        crit: false,
        destroy: false,
        ego_type: ego || "NONE",
        first_hit: true,
        dmg_attr: isShield ? [] : attrs,
        shield_attr: isShield ? attrs : [],
      };
      for (const [et, forceFinal, allowTake] of effTypes) {
        const rows = collectUnitPassives(vmId, vmCard.id, et);
        const list = allowTake && targetObj ? rows.slice() : rows;
        if (allowTake && targetObj) {
          const seenTake = new Set(rows.map(([r]) => r.skill_id));
          for (const tsk of qPass(targetObj.id, et, { charId: targetObj.id, casterId: vmId })) {
            if (!tsk || tsk.removed || seenTake.has(tsk.skill_id)) continue;
            const ter = this.db.get("skill_eff", tsk.res_id) || {};
            if (!isTake(tsk, ter)) continue;
            const tcs = tsk.parent?.type === "CS" ? b.csMap?.[tsk.parent.id] : null;
            if (tcs && tcs.removed) continue;
            if (tcs) {
              const crow = this.db.get("cs", tcs.res_id);
              if (String(crow?.own_type || "") === "OWN_CASTER" && Number(tcs.caster_id) !== Number(vmId)) continue;
            }
            seenTake.add(tsk.skill_id);
            list.push([tsk, ter, true]);
          }
        }
        for (const [psk, per, take] of list) {
          const pcs = psk.parent?.type === "CS" ? b.csMap?.[psk.parent.id] : null;
          if (pcs && pcs.removed) continue;
          if (!sep || typeof sep.checkValueAddOpts !== "function") continue;
          let ok = false;
          try {
            ok = Boolean(sep.checkValueAddOpts(wt, { ...probeArgs, passive_id: psk.skill_id, eff_opts: psk.eff_opts }));
          } catch { ok = false; }
          if (!ok) continue;
          const val = readPassiveVal(psk, per, pcs, {
            charId: take ? targetObj.id : vmId,
            casterId: vmId,
            targetObj,
            cardId: vmCard.id,
            skillId: sk.skill_id,
          });
          fold(forceFinal ? fAcc : dAcc, per.eff_value_math_sign, val, take, forceFinal);
        }
      }
      return { dAcc, fAcc, egoAttack, probeArgs };
    };

    // Match skill_effect_proc.js #80 + closure #108 weak-hit multiplier (S_WEAK_EGO_DMG_RATE
    // + SKILL_EFF_WEAK_EGO_DAMAGE_REVISE_VALUE_ADD).
    const evalWeakMult = (vmId, vmCard, sk, targetObj, probeArgs, sp) => {
      let weakRate = typeof wt.getStatus === "function"
        ? Number(wt.getStatus(vmId, "S_WEAK_EGO_DMG_RATE")) / 100
        : Number(sp?.weak_rate ?? 125) / 100;
      if (!Number.isFinite(weakRate) || weakRate <= 0) weakRate = 1;
      let wPlus = 0;
      let wMulti = 1;
      let wDeltaOnly = 1;
      for (const [psk, per] of collectUnitPassives(vmId, vmCard.id, "SKILL_EFF_WEAK_EGO_DAMAGE_REVISE_VALUE_ADD")) {
        const pcs = psk.parent?.type === "CS" ? b.csMap?.[psk.parent.id] : null;
        if (pcs && pcs.removed) continue;
        if (!sep || typeof sep.checkValueAddOpts !== "function") continue;
        let ok = false;
        try {
          ok = Boolean(sep.checkValueAddOpts(wt, { ...probeArgs, passive_id: psk.skill_id, eff_opts: psk.eff_opts }));
        } catch { ok = false; }
        if (!ok) continue;
        const val = readPassiveVal(psk, per, pcs, {
          charId: vmId,
          casterId: vmId,
          targetObj,
          cardId: vmCard.id,
          skillId: sk.skill_id,
        });
        if (!Number.isFinite(val)) continue;
        const sg = String(per.eff_value_math_sign || "").trim().toUpperCase();
        if (sg === "MATHSIGN_ADD") wPlus += val;
        else if (sg === "MATHSIGN_MULTIPLY") wMulti *= val;
        else if (sg === "MATHSIGN_MULTIPLY_PCT") wMulti *= val / 100;
        else if (sg === "MATHSIGN_ADD_HUND_MULTIPLY_PCT") wMulti *= (100 + val) / 100;
        else if (sg === "MATHSIGN_SUBTRACT_HUND_MULTIPLY_PCT") wMulti *= (100 - val) / 100;
        else if (sg === "MATHSIGN_MULTIPLY_DELTA_ONLY") wDeltaOnly += (val - 1);
      }
      weakRate = weakRate * wMulti + wPlus;
      weakRate = 1 + (weakRate - 1) * wDeltaOnly;
      return Number.isFinite(weakRate) && weakRate > 0 ? weakRate : 1;
    };

    const LIVE_CALC_VALUE_TYPES = new Set([
      "VALUE_COMMON",
      "",
      "NONE",
      "VALUE_NONE",
      "VALUE_CARD_AMOUNT_ADD",
      "VALUE_THIS_CARD_TALENT_UNIQUE_OLGA_STACK_ADD",
      "VALUE_X_COST_ADD",
    ]);
    const LIVE_PER_UNIT_VALUE_TYPES = new Set([
      "VALUE_X_COST_MULTIPLY",
      "VALUE_CARD_AMOUNT_MULTIPLY",
      "VALUE_THIS_CARD_COST_APPLIED_MULTIPLY",
      "VALUE_CARD_TARGET_GET_CSTYPE_COUNT_MULTIPLE",
      "VALUE_HAND_CARD_AMOUNT_MULTIPLY",
      "VALUE_THIS_CARD_TALENT_BIND_STACK_MULTIPLY",
    ]);
    const readBaseVal = (vmId, vmCard, sk, er, targetObj, isPct, attrs = []) => {
      const vt = String(er.eff_value_type_1 || "VALUE_COMMON").toUpperCase();
      const isCalc = LIVE_CALC_VALUE_TYPES.has(vt);
      const isPerUnit = !isCalc && LIVE_PER_UNIT_VALUE_TYPES.has(vt);
      if (!isCalc && !isPerUnit) return null;
      const dbBase = Number(er.eff_value ?? 0);
      if (isCalc && sep && typeof sep.calcValue === "function") {
        try {
          const cv = Number(sep.calcValue(wt, sk.skill_id, {
            is_pre: true, skip_error: true,
            char_id: vmId, caster_id: vmId,
            target: targetObj || null, card_id: vmCard.id, skill_id: sk.skill_id,
          }));
          if (Number.isFinite(cv) && (cv > 0 || dbBase === 0)) {
            return cv;
          }
        } catch (_) {}
      }
      const evAdd = Number(this.memberSpecByVm.get(vmId)?.skill_ev_add?.[er.id] || 0);
      const raw = sk.eff_value != null
        ? Number(sk.eff_value)
        : Number(er.eff_value ?? 0) + evAdd;
      if (!Number.isFinite(raw)) return null;
      if (!isPerUnit) return raw;

      // Per-unit multiplier types intentionally skip procValueType multiplication so
      // "X% for each ..." text shows per-unit %, while still applying calcValue's dynamic
      // reinforce, changed_value / VALUE_CHANGE_PASSIVE, and r_spark_value layers.
      let v = raw;
      const isImmutable = attrs.some((a) => /IMMUTABLE/i.test(a));
      if (!isImmutable) {
        if (isPct) {
          const chUnit = (b.chars || []).find((c) => c && Number(c.id) === Number(vmId));
          const stInfo = chUnit?.status?.info;
          const ST = this.mods?.STAT_TYPE;
          const hAddKey = ST?.S_CHAR_CARD_DMG_SHIELD_CURE_VALUE_HUND_ADD_PCT ?? "S_CHAR_CARD_DMG_SHIELD_CURE_VALUE_HUND_ADD_PCT";
          const hAdd = Number(stInfo?.[hAddKey] ?? 0);
          if (Number.isFinite(hAdd) && hAdd !== 0) v *= (100 + hAdd) / 100;
          const crRow = this.db.get("card", String(vmCard.res_id || "")) || {};
          const sort = String(crRow.sort || "");
          const rfKey = sort === "SORT_START" ? (ST?.S_NODE_REINFORCE_CARD_START ?? "S_NODE_REINFORCE_CARD_START")
            : sort === "SORT_UNIQUE" ? (ST?.S_NODE_REINFORCE_CARD_UNIQUE ?? "S_NODE_REINFORCE_CARD_UNIQUE")
            : (sort === "SORT_NEUTRAL" || sort === "SORT_MONSTER_UNIQUE") ? (ST?.S_NODE_REINFORCE_CARD_NEUTRAL ?? "S_NODE_REINFORCE_CARD_NEUTRAL")
            : null;
          const rfPct = rfKey
            ? Number(stInfo?.[rfKey] ?? this.memberSpecByVm.get(vmId)?.reinforce?.[sort] ?? 0)
            : 0;
          if (Number.isFinite(rfPct) && rfPct !== 0) v *= (100 + rfPct) / 100;
        }
        let chPlus = 0;
        let chMulti = 0;
        if (Array.isArray(sk.changed_value)) {
          for (const cv of sk.changed_value) {
            const n = Number(cv);
            if (Number.isFinite(n)) chPlus += n;
          }
        } else if (typeof sk.changed_value === "number" && Number.isFinite(sk.changed_value)) {
          chPlus += sk.changed_value;
        }
        const vcpSeen = new Set();
        for (const [sid, isCard] of [[vmId, false], [vmCard.id, true]]) {
          for (const psk of qPass(sid, "SKILL_EFF_VALUE_CHANGE_PASSIVE", { isCard, charId: vmId, casterId: vmId })) {
            if (!psk || psk.removed || vcpSeen.has(psk.skill_id)) continue;
            vcpSeen.add(psk.skill_id);
            if (!Array.isArray(psk.eff_opts) || !psk.eff_opts.includes(er.eff)) continue;
            const per = this.db.get("skill_eff", psk.res_id) || {};
            const links = parseArr(per.eff_opt_multiple_link);
            if (links.length && !links.includes(sk.res_id)) continue;
            const pcs = psk.parent?.type === "CS" ? b.csMap?.[psk.parent.id] : null;
            if (pcs && pcs.removed) continue;
            const pv = readPassiveVal(psk, per, pcs, {
              charId: vmId, casterId: vmId, targetObj, cardId: vmCard.id, skillId: sk.skill_id,
            });
            if (!Number.isFinite(pv)) continue;
            const sg = String(per.eff_value_math_sign || "MATHSIGN_ADD").trim().toUpperCase();
            if (sg === "MATHSIGN_ADD" || sg === "MATHSIGN_NONE") chPlus += pv;
            else if (sg === "MATHSIGN_SUBTRACT") chPlus -= pv;
            else if (sg === "MATHSIGN_ADD_HUND_MULTIPLY_PCT") chMulti += pv / 100;
            else if (sg === "MATHSIGN_SUBTRACT_HUND_MULTIPLY_PCT") chMulti -= pv / 100;
            else if (sg === "MATHSIGN_MULTIPLY") chMulti += pv - 1;
            else if (sg === "MATHSIGN_MULTIPLY_PCT") chMulti += pv / 100 - 1;
          }
        }
        if (chMulti !== 0 || chPlus !== 0) v = v * (1 + chMulti) + chPlus;
      }
      const vt2 = String(er.eff_value_type_2 || "").toUpperCase();
      if (vt2 !== "VALUE_IGNORE_ROUND") v = gmRound(v);
      if (sk.r_spark_value != null) {
        const sv = Number(sk.r_spark_value);
        if (Number.isFinite(sv)) v += sv;
      }
      return v;
    };

    // Temporarily bind sk.cost_used so procValueType (VALUE_X_COST_MULTIPLY / _ADD)
    // evaluates against current AP (+ read-only SKILL_EFF_X_COST_RUN_ADD) without mutating state.
    const withXCostPreview = (vmId, vmCard, skills, isEgo, fn) => {
      if (isEgo || Number(vmCard.cost_result ?? vmCard.cost ?? 0) >= 0) return fn();
      let xCost = Math.max(0, Number(b.energy ?? 0));
      if (b.char?.id != null || vmCard.id != null) {
        const xRunPass = [
          ...(b.char?.id != null ? qPass(b.char.id, "SKILL_EFF_X_COST_RUN_ADD", { charId: vmId, casterId: vmId }) : []),
          ...qPass(vmCard.id, "SKILL_EFF_X_COST_RUN_ADD", { isCard: true, charId: vmId, casterId: vmId }),
        ];
        for (const xpk of xRunPass) {
          if (!xpk || xpk.removed) continue;
          const xer = this.db.get("skill_eff", xpk.res_id) || {};
          const xcs = xpk.parent?.type === "CS" ? b.csMap?.[xpk.parent.id] : null;
          if (xcs && xcs.removed) continue;
          const addV = readPassiveVal(xpk, xer, xcs, { charId: vmId, casterId: vmId, cardId: vmCard.id, skillId: xpk.skill_id });
          if (Number.isFinite(addV)) xCost += addV;
        }
      }
      xCost = Math.max(0, xCost);
      const savedCostUsed = skills.map((sk) => [
        sk,
        Object.prototype.hasOwnProperty.call(sk, "cost_used"),
        sk.cost_used,
      ]);
      for (const sk of skills) {
        if (xCost > 0) sk.cost_used = xCost;
        else delete sk.cost_used;
      }
      try {
        return fn();
      } finally {
        for (const [sk, hadOwn, prevVal] of savedCostUsed) {
          if (hadOwn) sk.cost_used = prevVal;
          else delete sk.cost_used;
        }
      }
    };

    const enrichOne = (viewObj, vmCard, isEgo) => {
      if (!viewObj || !vmCard) return;
      const vmId = Number(vmCard.char_id ?? this.charUiToVm.get(viewObj.owner) ?? 0);
      if (!vmId) return;
      const skills = cardSkills.get(Number(vmCard.id));
      if (!skills || !skills.length) return;
      const sp = this.memberSpecByVm.get(vmId) || {};
      const chRow = this.db.get("char_combatant", String(sp.char_id || "")) || null;
      const cr = this.db.get("card", String(vmCard.res_id || viewObj.card_id || "")) || {};
      const cardEgoRaw = (cr.link_ego_type_id && cr.link_ego_type_id !== "none") ? cr.link_ego_type_id : (sp.ego || chRow?.link_ego_type_id || chRow?.ego_type || chRow?.attribute);
      const ego = normEgo(cardEgoRaw);

      let liveEffs = null;
      let liveVals = null;
      let byTarget = null;
      const dmgSkills = [];

      withXCostPreview(vmId, vmCard, skills, isEgo, () => {
        for (const sk of skills) {
          const er = this.db.get("skill_eff", sk.res_id);
          if (!er || !er.eff) continue;
          const eff = String(er.eff);
          const isDmg = DMG_EFFS.has(eff);
          const isSh = SH_EFFS.has(eff);
          const isHlPct = HL_PCT_EFFS.has(eff);
          const isHlFlat = HL_FLAT_EFFS.has(eff);
          const attrs = parseArr(er.eff_attr);
          const isFixed = attrs.some((a) => /(?:^|_)FIX(?:ED)?$|IMMUTABLE|IGNORE_BUFF|NOT_BUFF/i.test(a));
          const isImmutable = attrs.some((a) => /IMMUTABLE/i.test(a));

          if (isDmg || isSh || isHlPct) {
            const base0 = readBaseVal(vmId, vmCard, sk, er, null, true, attrs);
            if (base0 == null) continue;
            let val0 = gmRound(base0);
            if (isDmg && !isFixed) {
              const { dAcc: bAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                ["SKILL_EFF_CARD_BASE_DAMAGE_VALUE_ADD", false, false],
              ], null, false, true);
              const baseEff = (bAcc.fix != null || bAcc.plus !== 0 || bAcc.multi !== 0 || bAcc.dec !== 1 || bAcc.final !== 0)
                ? applyAcc(base0, bAcc, null, false)
                : base0;
              const { dAcc, fAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                ["SKILL_EFF_DAMAGE_VALUE_ADD", false, false],
                ["SKILL_EFF_FINAL_DAMAGE_VALUE_ADD", true, false],
              ], null, false, true);
              applySkillBuiltins(sk, attrs, dAcc, { isDmg: true });
              const dmgMult = stagePassiveMult("EFF_DMG_UP_RATE_PCT_MULTIPLY", vmId);
              val0 = applyAcc(baseEff, dAcc, fAcc, true, dmgMult);
              dmgSkills.push({ sk, er, attrs, base0, val0, dmgMult });
            } else if (isDmg && isFixed) {
              val0 = applyFixedSparkPct(base0, sk, isImmutable);
              dmgSkills.push({ sk, er, attrs, base0, val0, isFixed: true, isImmutable, dmgMult: 1 });
            } else if (isSh && !isFixed) {
              const { dAcc, fAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                ["SKILL_EFF_SHIELD_VALUE_ADD", false, false],
              ], b.char, true, false);
              applySkillBuiltins(sk, attrs, dAcc);
              val0 = applyAcc(base0, dAcc, fAcc, true, stagePassiveMult("EFF_SHIELD_HEAL_UP_RATE_PCT_MULTIPLY", vmId));
            } else if (isSh && isFixed) {
              val0 = applyFixedSparkPct(base0, sk, isImmutable);
            } else if (isHlPct && !isFixed) {
              const { dAcc, fAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                ["SKILL_EFF_CURE_VALUE_ADD", false, false],
                ["SKILL_EFF_HEAL_VALUE_ADD", false, false],
              ], b.char, false, false);
              applySkillBuiltins(sk, attrs, dAcc);
              val0 = applyAcc(base0, dAcc, fAcc, true, stagePassiveMult("EFF_SHIELD_HEAL_UP_RATE_PCT_MULTIPLY", vmId));
            }
            const dbBase = Math.round(Number(er.eff_value ?? 0) + Number(sp.skill_ev_add?.[er.id] || 0));
            if (val0 !== dbBase || (viewObj.sparks && viewObj.sparks.length)) {
              if (!liveEffs) liveEffs = {};
              liveEffs[er.id] = val0;
            }
          } else if (isHlFlat) {
            const base0 = readBaseVal(vmId, vmCard, sk, er, null, false, attrs);
            if (base0 != null) {
              let val0 = gmRound(base0);
              if (!isFixed) {
                const { dAcc, fAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                  ["SKILL_EFF_HEAL_VALUE_ADD", false, false],
                  ["SKILL_EFF_CURE_VALUE_ADD", false, false],
                ], b.char, false, false);
                applySkillBuiltins(sk, attrs, dAcc);
                val0 = applyAcc(base0, dAcc, fAcc);
              }
              if (val0 !== Number(er.eff_value ?? 0)) {
                if (!liveVals) liveVals = {};
                liveVals[er.id] = val0;
              }
            }
          } else if (typeof wt.checkValueChangePassive === "function") {
            // Reflect active VALUE_CHANGE_PASSIVE / COUNT_VALUE_CHANGE_PASSIVE on non-coeff effects
            const vt = String(er.eff_value_type_1 || "VALUE_COMMON").toUpperCase();
            const v0 = Number(er.eff_value ?? 0);
            if ((vt === "VALUE_COMMON" || vt === "" || vt === "NONE") && Number.isFinite(v0) && v0 !== 0) {
              const hasVcp = collectUnitPassives(vmId, vmCard.id, "SKILL_EFF_VALUE_CHANGE_PASSIVE").length > 0;
              if (hasVcp) {
                const cv = readBaseVal(vmId, vmCard, sk, er, null, false, attrs);
                if (cv != null && Math.abs(cv - v0) > 1e-6) {
                  if (!liveVals) liveVals = {};
                  liveVals[er.id] = Math.round(cv * 100) / 100;
                }
              }
            }
          }
          // Check COUNT_VALUE_CHANGE_PASSIVE for live hit counts
          if (sep && typeof sep.calcCountValue === "function") {
            const cvt = String(er.eff_count_value_type || "VALUE_COMMON").toUpperCase();
            if (cvt === "VALUE_COMMON" || cvt === "" || cvt === "NONE") {
              const hasCcp = collectUnitPassives(vmId, vmCard.id, "SKILL_EFF_COUNT_VALUE_CHANGE_PASSIVE").length > 0;
              if (hasCcp) {
                try {
                  const baseCnt = Number(sk.eff_count_value ?? er.eff_count_value ?? 1);
                  const liveCnt = Number(sep.calcCountValue(wt, sk.skill_id, {
                    is_pre: true, skip_error: true, char_id: vmId, caster_id: vmId, card_id: vmCard.id, skill_id: sk.skill_id,
                  }));
                  if (Number.isFinite(liveCnt) && liveCnt > 0 && Math.round(liveCnt) !== Math.round(baseCnt)) {
                    const delta = Math.round(liveCnt) - Math.round(Number(er.eff_count_value ?? 1));
                    if (delta !== 0) {
                      viewObj.count_adds = { ...(viewObj.count_adds || {}), [er.id]: delta };
                    }
                  }
                } catch (_) {}
              }
            }
          }
          // Check SKILL_EFF_DMG_COUNT_VALUE_ADD for live extra-hit passives on attack cards
          if (isDmg && !SKIP_DMG_CNT_SORT.has(String(cr.card_sort || ""))) {
            if (collectUnitPassives(vmId, vmCard.id, "SKILL_EFF_DMG_COUNT_VALUE_ADD").length > 0) {
              const baseDbCnt = Math.round(Number(er.eff_count_value ?? 1));
              const curCnt = baseDbCnt + Number(viewObj.count_adds?.[er.id] || 0);
              const { dAcc: cAcc } = evalMods(vmId, ego, vmCard, sk, attrs, [
                ["SKILL_EFF_DMG_COUNT_VALUE_ADD", false, false],
              ], null, false, false);
              const nextCnt = applyAcc(curCnt, cAcc, null, true);
              const delta = nextCnt - baseDbCnt;
              if (delta !== 0) {
                viewObj.count_adds = { ...(viewObj.count_adds || {}), [er.id]: delta };
              }
            }
          }
        }

        // Per-living-enemy numbers (target debuffs like Vulnerable, Swarm Enhancement, target-conditional buffs).
        // Identical enemies (same res_id, hp/shield/broken state, and CS stack map) share evaluation.
        if (dmgSkills.length && livingMons.length) {
          const sigRes = new Map();
          for (const mon of livingMons) {
            let tMap = sigRes.get(mon.sig);
            if (tMap === undefined) {
              tMap = null;
              for (const ds of dmgSkills) {
                const baseT = readBaseVal(vmId, vmCard, ds.sk, ds.er, mon.obj, true, ds.attrs);
                let bUse = baseT != null ? baseT : ds.base0;
                let valT = ds.isFixed ? applyFixedSparkPct(bUse, ds.sk, ds.isImmutable) : gmRound(bUse);
                if (!ds.isFixed) {
                  const { dAcc: bAcc } = evalMods(vmId, ego, vmCard, ds.sk, ds.attrs, [
                    ["SKILL_EFF_CARD_BASE_DAMAGE_VALUE_ADD", false, true],
                  ], mon.obj, false, true);
                  if (bAcc.fix != null || bAcc.plus !== 0 || bAcc.multi !== 0 || bAcc.dec !== 1 || bAcc.final !== 0) {
                    bUse = applyAcc(bUse, bAcc, null, false);
                  }
                  const { dAcc, fAcc, egoAttack, probeArgs } = evalMods(vmId, ego, vmCard, ds.sk, ds.attrs, [
                    ["SKILL_EFF_DAMAGE_VALUE_ADD", false, true],
                    ["SKILL_EFF_FINAL_DAMAGE_VALUE_ADD", true, true],
                  ], mon.obj, false, true);
                  applySkillBuiltins(ds.sk, ds.attrs, dAcc, { isDmg: true });
                  const weakMult = (egoAttack && dAcc.fix == null && fAcc.fix == null)
                    ? evalWeakMult(vmId, vmCard, ds.sk, mon.obj, probeArgs, sp)
                    : 1;
                  if (Math.abs(weakMult - 1) > 1e-6) {
                    const scaled = applyAcc(bUse, dAcc, fAcc, false, ds.dmgMult ?? 1) * weakMult;
                    valT = Math.max(0, gmCeil(scaled));
                  } else {
                    valT = applyAcc(bUse, dAcc, fAcc, true, ds.dmgMult ?? 1);
                  }
                }
                if (valT !== ds.val0) {
                  if (!tMap) tMap = {};
                  tMap[ds.er.id] = valT;
                }
              }
              sigRes.set(mon.sig, tMap);
            }
            if (tMap) {
              if (!byTarget) byTarget = {};
              byTarget[mon.uid] = { ...tMap };
            }
          }
        }
      });

      if (liveEffs) viewObj.live_effs = liveEffs;
      if (liveVals) viewObj.live_vals = liveVals;
      if (byTarget) viewObj.live_effs_by_target = byTarget;
    };

    for (const hv of handViews || []) {
      if (!hv || hv.uid == null) continue;
      const vmCard = b.cardMap?.[Number(hv.uid)];
      if (vmCard) enrichOne(hv, vmCard, false);
    }
    const epDeck = Array.isArray(b.ep_skill_deck) ? b.ep_skill_deck : [];
    for (const es of epSlotViews || []) {
      if (!es || es.empty) continue;
      const entry = es.slot === 3 ? b.temp_ep_skill_slot : epDeck[es.slot];
      const vmCard = entry?.skill || entry?.card || b.cardMap?.[entry?.card_id] || b.cardMap?.[entry?.id]
        || Object.values(b.cardMap || {}).find((c) => c && c.ep_skill && String(c.res_id) === String(es.card_id));
      if (vmCard) enrichOne(es, vmCard, true);
    }
  }

  _gatherLiveStatMods(snap) {
    const empty = { members: {}, incoming: { from: "", plus: 0, mult: 1, final: 1, on100: 100, entries: [] } };
    const wt = this.wt;
    const b = wt?.battle;
    if (!wt || !b || typeof wt.getPassiveByType !== "function") return empty;
    const sep = this._getSep();
    const r2 = (x) => round2(Number(x) || 0), r4 = (x) => round4(Number(x) || 0);
    const parseArr = lst, isTake = _isTakeOpt, normEgo = _normEgoStr;
    const effValueOf = (sk, er, cs, ctx = null) => this._readPassiveVal(wt, sep, sk, er, cs, ctx);
    const hasFirstHitOpt = (sk, er) => (Array.isArray(sk?.eff_opts) && sk.eff_opts.includes("first_hit")) || String(er?.eff_opt || "").includes("first_hit");
    const foldSign = (acc, signRaw, val, meta, forceFinal = false) => _foldPassiveMod(acc, signRaw, val, Boolean(meta.take), forceFinal, meta);
    const mkAcc = () => ({ plus: 0, multi: 0, final: 0, dec: 1, fix: null, entries: [] });
    const finalize = (acc, baseVal = 100) => {
      const mult = r4((1 + acc.multi) * acc.dec);
      const fin = r4(1 + acc.final);
      const on100 = acc.fix != null ? Math.max(0, r2(acc.fix)) : Math.max(0, r2((baseVal * (1 + acc.multi) + acc.plus) * acc.dec));
      return { plus: r2(acc.plus), mult, final: fin, on100, entries: acc.entries };
    };
    const queryPassives = (sourceId, effType, { isCard = false, charId = sourceId, casterId = sourceId } = {}) => {
      if (sourceId == null) return [];
      try {
        const arr = wt.getPassiveByType({
          source_id: sourceId,
          type: effType,
          is_card: isCard,
          is_pre: true,
          skip_error: true,
          char_id: charId,
          caster_id: casterId,
        });
        return Array.isArray(arr) ? arr : [];
      } catch {
        return [];
      }
    };
    const entryMeta = (sk, cs, take, targetName, ownerName) => ({
      eff_id: String(sk?.res_id || ""),
      cs_id: cs?.res_id ? String(cs.res_id) : null,
      stacks: cs ? (Number(cs.effective_term_value ?? cs.term_value ?? sk?.termValue ?? 1) || 1) : 1,
      card_id: sk?.parent?.type === "CARD" ? String(b.cardMap?.[sk.parent.id]?.res_id || "") : null,
      take: Boolean(take),
      target_name: targetName || "",
      owner_name: ownerName || "",
    });
    const generalMatchesNoCard = (sk, er, ego, catWanted) => {
      // Used ONLY when a combatant has no sample card of that category (e.g. a
      // funnel support with 0 attack cards), so team/stage ego-matched buffs
      // (like Great Rift Instinct +50%) still report cleanly.
      const tcs = String(er?.target_card_set || "CARD_SET_NONE").toUpperCase();
      if (tcs !== "CARD_SET_NONE" && tcs !== "CARD_SET_ALL") return false;
      const ctypes = parseArr(er?.target_card_set_card_type);
      if (ctypes.length && catWanted && !ctypes.includes(catWanted)) return false;
      const egos = parseArr(er?.target_card_set_ego_type).map(normEgo).filter(Boolean);
      if (egos.length && (!ego || !egos.includes(ego))) return false;
      const tuto = parseArr(er?.target_unit_type_opt).map((x) => x.toLowerCase());
      if (tuto.some((x) => x !== "combatant")) return false;
      const attrs = parseArr(er?.eff_attr).map((x) => x.toUpperCase());
      const restrictedAttrs = new Set([
        "DMG_ATTR_DOT_ATTACK",
        "DMG_ATTR_EXTRA_ATTACK",
        "DMG_ATTR_ADDITIONAL",
        "DMG_ATTR_ADDITIONAL_ATTACK",
        "DMG_ATTR_COUNTER",
        "DMG_ATTR_COUNTER_ATTACK",
        "DMG_ATTR_FIX",
        "DMG_ATTR_IMMUTABLE",
        "DMG_ATTR_FIXED",
        "DMG_ATTR_FIXED_DMG",
      ]);
      if (attrs.some((a) => restrictedAttrs.has(a))) return false;
      const opts = Array.isArray(sk?.eff_opts) ? sk.eff_opts : parseArr(er?.eff_opt);
      const allowed = new Set(["", "[]", "none", "attack", "skill"]);
      if (opts.some((o) => !allowed.has(String(o).toLowerCase()))) return false;
      if (catWanted === "CARD_ATK" && opts.some((o) => String(o).toLowerCase() === "skill")) return false;
      return true;
    };
    const checkPassive = (sk, er, optsArgs, { fallbackNoCard = false, ego = "", catWanted = "" } = {}) => {
      if (sep && typeof sep.checkValueAddOpts === "function") {
        try {
          if (sep.checkValueAddOpts(wt, { ...optsArgs, passive_id: sk.skill_id, eff_opts: sk.eff_opts })) {
            return true;
          }
        } catch {
          // ignore un-probeable context-only conditions
        }
      }
      if (fallbackNoCard && optsArgs.card_id == null) {
        return generalMatchesNoCard(sk, er, ego, catWanted);
      }
      return false;
    };
    const findSkillOnCard = (vmCard, effNames) => {
      if (!vmCard) return { skillId: undefined, attrs: [] };
      const cid = Number(vmCard.id);
      for (const sk of Object.values(b.skillMap || {})) {
        if (!sk || sk.removed || sk.parent?.type !== "CARD" || Number(sk.parent.id) !== cid) continue;
        const er = this.db.get("skill_eff", sk.res_id);
        if (er && effNames.has(String(er.eff || ""))) {
          return { skillId: sk.skill_id, attrs: parseArr(er.eff_attr) };
        }
      }
      return { skillId: undefined, attrs: [] };
    };

    // Collect piles in canonical order: hand -> deck -> discard -> used -> exhaust
    const piles = [
      snap.hand || [],
      this.getPile("draw") || [],
      this.getPile("graveyard") || [],
      this.getPile("used") || [],
      this.getPile("exhaust") || [],
    ];
    const sampleCard = (ownerUi, catName, effNames = null) => {
      let fallback = null;
      for (const pile of piles) {
        for (const c of pile) {
          if (!c || c.owner !== ownerUi) continue;
          const cr = this.db.get("card", c.card_id);
          const cc = String(c.category || cr?.card_category || "");
          if (catName && cc !== catName) continue;
          const vmCard = b.cardMap?.[c.uid] || b.cardMap?.[Number(c.uid)] || null;
          if (!vmCard) continue;
          if (!fallback) fallback = { ui: c, vm: vmCard };
          if (effNames) {
            const hit = findSkillOnCard(vmCard, effNames);
            if (hit.skillId != null) return { ui: c, vm: vmCard, ...hit };
          } else {
            return { ui: c, vm: vmCard };
          }
        }
      }
      if (fallback) {
        const hit = effNames ? findSkillOnCard(fallback.vm, effNames) : { skillId: undefined, attrs: [] };
        return { ...fallback, ...hit };
      }
      return null;
    };

    const DMG_EFFS = new Set(["SKILL_EFF_DMG", "SKILL_EFF_DMG_IGNORE_COND", "SKILL_EFF_FIX_COUNT_DMG"]);
    const SH_EFFS = new Set(["SKILL_EFF_SHIELD"]);
    const HL_EFFS = new Set(["SKILL_EFF_CURE", "SKILL_EFF_HEAL"]);

    const firstAliveSnap = (snap.monsters || []).find((m) => m && m.alive) || null;
    const firstMonVmId = firstAliveSnap ? this.monUiToVm.get(firstAliveSnap.uid) : null;
    const firstMonObj = firstMonVmId != null
      ? (b.monsters || []).find((x) => Number(x.id) === Number(firstMonVmId)) || null
      : null;
    const firstMonName = firstAliveSnap?.name || "";
    const partyId = b.char?.id;

    const collectAllyTeamPassives = (vmId, effType, seen, out) => {
      for (const ch of b.chars || []) {
        if (!ch || Number(ch.id) === Number(vmId)) continue;
        for (const sk of queryPassives(ch.id, effType, { charId: vmId, casterId: vmId })) {
          if (!sk || sk.removed || seen.has(sk.skill_id)) continue;
          const cs = sk.parent?.type === "CS" ? b.csMap?.[sk.parent.id] : null;
          const crow = cs ? this.db.get("cs", cs.res_id) : null;
          if (String(crow?.own_type || "") === "OWN_CHAR_EFF_TEAM") {
            seen.add(sk.skill_id);
            out.push([sk, false]);
          }
        }
      }
    };

    const members = {};
    for (const mv of snap.members || []) {
      const vmId = this.charUiToVm.get(mv.uid);
      if (vmId == null) continue;
      const sp = this.memberSpecByVm.get(Number(vmId)) || {};
      const cidStr = String(sp.char_id || mv.char_id || "");
      const chRow = this.db.get("char_combatant", cidStr) || null;
      const ego = normEgo(sp.ego || mv.ego || chRow?.link_ego_type_id || chRow?.ego_type || chRow?.attribute);
      const atkSample = sampleCard(mv.uid, "CARD_ATK", DMG_EFFS);
      const skSample = sampleCard(mv.uid, "CARD_SKILL", null);
      const shSample = sampleCard(mv.uid, "CARD_SKILL", SH_EFFS) || sampleCard(mv.uid, null, SH_EFFS);
      const hlSample = sampleCard(mv.uid, "CARD_SKILL", HL_EFFS) || sampleCard(mv.uid, null, HL_EFFS);

      const gather = (effType, {
        sample,
        targetObj,
        targetName,
        includeTake = false,
        catWanted = "",
        isShield = false,
        forceFinal = false,
        acc = null,
        seen: sharedSeen = null,
        requireAttr = null,
        dmgAttrOverride = null,
      }) => {
        const a = acc || mkAcc();
        const seen = new Set();
        const rows = [];
        for (const sid of [vmId, partyId, ...(sample?.vm ? [sample.vm.id] : [])]) {
          if (sid == null) continue;
          const isCard = Boolean(sample?.vm && sid === sample.vm.id);
          for (const sk of queryPassives(sid, effType, { isCard, charId: vmId, casterId: vmId })) {
            if (!sk || sk.removed || seen.has(sk.skill_id) || sharedSeen?.has(sk.skill_id)) continue;
            seen.add(sk.skill_id);
            rows.push([sk, false]);
          }
        }
        collectAllyTeamPassives(vmId, effType, seen, rows);
        if (includeTake && targetObj) {
          for (const sk of queryPassives(targetObj.id, effType, { charId: targetObj.id, casterId: vmId })) {
            if (!sk || sk.removed || seen.has(sk.skill_id) || sharedSeen?.has(sk.skill_id)) continue;
            seen.add(sk.skill_id);
            rows.push([sk, true]);
          }
        }
        const probeEgoAttack = (!isShield && catWanted === "CARD_ATK")
          ? this._computePreviewEgoAttack(wt, {
            vmId,
            vmCard: sample?.vm || null,
            targetObj,
            skillId: sample?.skillId,
            dmgAttr: dmgAttrOverride || sample?.attrs || [],
            egoColor: ego,
            qPass: queryPassives,
            sep,
          })
          : false;
        const probeArgs = {
          skill_id: sample?.skillId,
          card_id: sample?.vm?.id,
          target: targetObj,
          egoAttack: probeEgoAttack,
          crit: false,
          destroy: false,
          ego_type: ego || "NONE",
          first_hit: true,
          dmg_attr: dmgAttrOverride || (isShield ? [] : (sample?.attrs || [])),
          shield_attr: isShield ? (sample?.attrs || []) : [],
        };
        for (const [sk, take] of rows) {
          if (sharedSeen?.has(sk.skill_id)) continue;
          const er = this.db.get("skill_eff", sk.res_id) || {};
          if (take !== isTake(sk, er)) continue;
          if (requireAttr) {
            const attrs = parseArr(er?.eff_attr).map((x) => x.toUpperCase());
            if (!attrs.includes(requireAttr)) continue;
          }
          const cs = sk.parent?.type === "CS" ? b.csMap?.[sk.parent.id] : null;
          if (cs && cs.removed) continue;
          if (take && cs) {
            const crow = this.db.get("cs", cs.res_id);
            if (String(crow?.own_type || "") === "OWN_CASTER" && Number(cs.caster_id) !== Number(vmId)) continue;
          }
          if (!checkPassive(sk, er, probeArgs, { fallbackNoCard: !take && !requireAttr && Boolean(catWanted), ego, catWanted })) continue;
          sharedSeen?.add(sk.skill_id);
          const val = effValueOf(sk, er, cs, {
            charId: take ? targetObj?.id : vmId,
            casterId: vmId,
            targetObj,
            cardId: sample?.vm?.id,
            skillId: sample?.skillId,
          });
          const meta = entryMeta(sk, cs, take, take ? targetName : "", mv.name);
          if (hasFirstHitOpt(sk, er)) meta.first_hit = true;
          foldSign(a, er.eff_value_math_sign, val, meta, forceFinal);
        }
        return a;
      };

      const baseDmgAcc = gather("SKILL_EFF_CARD_BASE_DAMAGE_VALUE_ADD", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, includeTake: false, catWanted: "CARD_ATK",
      });
      for (const e of baseDmgAcc.entries) e.is_base_dmg = true;
      const dmgAcc = gather("SKILL_EFF_DAMAGE_VALUE_ADD", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, includeTake: true, catWanted: "CARD_ATK",
      });
      const finAcc = gather("SKILL_EFF_FINAL_DAMAGE_VALUE_ADD", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, includeTake: true, catWanted: "CARD_ATK", forceFinal: true,
      });
      const addSeen = new Set();
      const addAcc = gather("SKILL_EFF_DMG_VALUE_ADD_ADDITIONAL", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, includeTake: true, catWanted: "CARD_ATK", seen: addSeen,
      });
      gather("SKILL_EFF_DAMAGE_VALUE_ADD", {
        sample: null,
        targetObj: firstMonObj,
        targetName: firstMonName,
        includeTake: true,
        catWanted: "",
        acc: addAcc,
        seen: addSeen,
        requireAttr: "DMG_ATTR_ADDITIONAL_ATTACK",
        dmgAttrOverride: ["DMG_ATTR_ADDITIONAL_ATTACK"],
      });
      const critAcc = gather("SKILL_EFF_CRITICAL_PCT_VALUE_ADD", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, catWanted: "CARD_ATK",
      });
      const cdmgAcc = gather("SKILL_EFF_CRITICAL_DAMAGE_VALUE_ADD", {
        sample: atkSample, targetObj: firstMonObj, targetName: firstMonName, catWanted: "CARD_ATK",
      });
      const shAcc = gather("SKILL_EFF_SHIELD_VALUE_ADD", {
        sample: shSample, targetObj: b.char, targetName: "Party", catWanted: "CARD_SKILL", isShield: true,
      });
      const hlAcc = mkAcc();
      gather("SKILL_EFF_CURE_VALUE_ADD", { sample: hlSample, targetObj: b.char, targetName: "Party", catWanted: "CARD_SKILL", acc: hlAcc });
      gather("SKILL_EFF_HEAL_VALUE_ADD", { sample: hlSample, targetObj: b.char, targetName: "Party", catWanted: "CARD_SKILL", acc: hlAcc });

      const hasBaseDmg = baseDmgAcc.fix != null || baseDmgAcc.plus !== 0 || baseDmgAcc.multi !== 0 || baseDmgAcc.dec !== 1;
      const base100 = hasBaseDmg ? finalize(baseDmgAcc, 100).on100 : 100;
      const dOut = finalize(dmgAcc, base100);
      const fOut = finalize(finAcc);
      const combinedFinal = r4((1 + dmgAcc.final) * (1 + finAcc.final) * finAcc.dec);
      members[mv.uid] = {
        vs_card: atkSample?.ui?.name || null,
        vs_skill: skSample?.ui?.name || null,
        damage: {
          plus: dOut.plus,
          mult: dOut.mult,
          final: combinedFinal,
          on100: dOut.on100,
          entries: [...baseDmgAcc.entries, ...dOut.entries.filter((e) => e.bucket !== "final")],
          final_entries: [...dOut.entries.filter((e) => e.bucket === "final"), ...fOut.entries],
          additional_entries: addAcc.entries,
        },
        crit: { plus: r2(critAcc.plus), entries: critAcc.entries },
        crit_dmg: { plus: r2(cdmgAcc.plus), entries: cdmgAcc.entries },
        shield: finalize(shAcc),
        heal: finalize(hlAcc),
      };
    }

    // Incoming damage modifiers from first alive monster -> party
    const incAcc = mkAcc();
    if (firstMonObj && b.char) {
      const seen = new Set();
      for (const effType of ["SKILL_EFF_DAMAGE_VALUE_ADD", "SKILL_EFF_FINAL_DAMAGE_VALUE_ADD"]) {
        const forceFinal = effType === "SKILL_EFF_FINAL_DAMAGE_VALUE_ADD";
        const pairs = [];
        for (const sk of queryPassives(firstMonObj.id, effType, { charId: firstMonObj.id, casterId: firstMonObj.id })) {
          if (!sk || sk.removed || seen.has(sk.skill_id)) continue;
          seen.add(sk.skill_id);
          pairs.push([sk, false]);
        }
        for (const sk of queryPassives(b.char.id, effType, { charId: b.char.id, casterId: firstMonObj.id })) {
          if (!sk || sk.removed || seen.has(sk.skill_id)) continue;
          seen.add(sk.skill_id);
          pairs.push([sk, true]);
        }
        for (const [sk, take] of pairs) {
          const er = this.db.get("skill_eff", sk.res_id) || {};
          if (take !== isTake(sk, er)) continue;
          const cs = sk.parent?.type === "CS" ? b.csMap?.[sk.parent.id] : null;
          if (cs && cs.removed) continue;
          const ok = checkPassive(sk, er, {
            skill_id: undefined, card_id: undefined, target: b.char,
            egoAttack: false, crit: false, destroy: false, ego_type: "NONE",
            first_hit: true, dmg_attr: [], shield_attr: [],
          });
          if (!ok) continue;
          const val = effValueOf(sk, er, cs, {
            charId: take ? b.char?.id : firstMonObj?.id,
            casterId: firstMonObj?.id,
            targetObj: b.char,
          });
          const meta = entryMeta(sk, cs, take, take ? "Party" : "", firstMonName);
          if (hasFirstHitOpt(sk, er)) meta.first_hit = true;
          foldSign(incAcc, er.eff_value_math_sign, val, meta, forceFinal);
        }
      }
    }
    const incFin = finalize(incAcc);
    const incTotalMult = r4(incFin.mult * incFin.final);
    const incoming = {
      from: firstMonName,
      plus: incFin.plus,
      mult: incTotalMult,
      final: incFin.final,
      on100: incAcc.fix != null ? Math.max(0, r2(incAcc.fix)) : Math.max(0, r2(incFin.on100 * incFin.final)),
      entries: incAcc.entries,
    };
    return { members, incoming };
  }

  /**
   * Read authoritative live stats directly from live `wt.getStatus()`
   * and `_extractStatuses()` for party, members, and alive monsters.
   */
  getLiveStats() {
    if (!this.wt || !this.mods) return null;
    const { wt, mods } = this;
    const { STAT_TYPE } = mods;
    const b = wt.battle;
    const liveNum = (unitId, stKey, fb = 0) => {
      if (stKey == null) return Number(fb) || 0;
      const v = this._liveStat(unitId, stKey, fb);
      return Number.isFinite(v) ? v : (Number(fb) || 0);
    };
    // Reuse getState()'s exact party/member/monster HP, shield, status & limitless views (no log payload)
    const snap = this.getState(this.log.length, this.logGen);
    const passiveMods = this._gatherLiveStatMods(snap);

    const members = (snap.members || []).map((mv) => {
      const vmId = this.charUiToVm.get(mv.uid);
      const r = (k) => (vmId != null ? liveNum(vmId, k, 0) : 0);
      return {
        uid: mv.uid,
        vm_id: vmId != null ? Number(vmId) : null,
        char_id: String(mv.char_id || ""),
        name: mv.name || mv.uid,
        limit: mv.limit ?? 0,
        atk: Number(mv.atk ?? 0),
        atk_base: Number(mv.atk_base ?? mv.atk ?? 0),
        def: Number(mv.def ?? 0),
        def_base: Number(mv.def_base ?? mv.def ?? 0),
        def_shield: Number(mv.def_shield ?? mv.def ?? 0),
        def_shield_base: Number(mv.def_shield_base ?? mv.def_shield ?? mv.def_base ?? mv.def ?? 0),
        hp: Number(mv.hp ?? 0),
        cri: Number(mv.cri ?? 0),
        cri_base: Number(mv.cri ?? 0),
        cri_dmg: Number(mv.cri_dmg ?? 150),
        cri_dmg_base: Number(mv.cri_dmg ?? 150),
        ep_charge: Number(mv.ep_charge ?? 0),
        rates: {
          red: r(STAT_TYPE.S_RED_DMG_RATE),
          green: r(STAT_TYPE.S_GREEN_DMG_RATE),
          blue: r(STAT_TYPE.S_BLUE_DMG_RATE),
          orange: r(STAT_TYPE.S_ORANGE_DMG_RATE),
          purple: r(STAT_TYPE.S_PURPLE_DMG_RATE),
          addi: r(STAT_TYPE.S_ADDI_ATK_DMG_RATE),
          dot: r(STAT_TYPE.S_DOT_ATK_DMG_RATE),
          weak_ego: r(STAT_TYPE.S_WEAK_EGO_DMG_RATE),
        },
        statuses: Array.isArray(mv.statuses) ? mv.statuses : [],
        mods: passiveMods.members[mv.uid] || null,
      };
    });

    const monsters = (snap.monsters || []).filter((m) => m && m.alive).map((m) => {
      const vmId = this.monUiToVm.get(m.uid);
      const vmObj = vmId != null ? (b.monsters || []).find((x) => Number(x.id) === Number(vmId)) : null;
      const ms = vmObj?.status?.info || {};
      return {
        uid: m.uid,
        monster_id: String(m.monster_id || ""),
        name: m.name || m.uid,
        hp: Number(m.hp ?? 0),
        max_hp: Number(m.max_hp ?? 1),
        shield: Number(m.shield ?? 0),
        damage_taken: Number(m.damage_taken ?? 0),
        limitless: Boolean(m.is_limitless || m.limitless),
        atk: Number(m.atk ?? 0),
        atk_base: Number(ms[STAT_TYPE.S_ATK] ?? m.atk ?? 0),
        def: Number(m.def ?? 0),
        def_base: Number(ms[STAT_TYPE.S_DEF] ?? m.def ?? 0),
        dmg_decrease_rate: Number(m.dmg_decrease_rate ?? 1),
        tenacity: Number(m.tenacity ?? 0),
        tenacity_max: Number(m.tenacity_max ?? 0),
        broken: Boolean(m.broken),
        countdown: m.countdown != null ? Number(m.countdown) : null,
        weak: Array.isArray(m.weak) ? m.weak : [],
        statuses: Array.isArray(m.statuses) ? m.statuses : [],
      };
    });

    return {
      turn: Number(snap.turn || 1),
      wave: Number(snap.wave || 1),
      cs_mods: snap.cs_mods || {},
      party: {
        hp: Number(snap.party?.hp ?? 0),
        max_hp: Number(snap.party?.max_hp ?? 1),
        shield: Number(snap.party?.shield ?? 0),
        def: Number(snap.party?.def ?? 0),
        def_base: Number(snap.party?.def_base ?? snap.party?.def ?? 0),
        statuses: Array.isArray(snap.party?.statuses) ? snap.party.statuses : [],
        incoming: passiveMods.incoming,
      },
      members,
      monsters,
    };
  }

  listStatuses() {
    if (this._statusListCache) return this._statusListCache;
    if (!this.db) return [];
    const tbl = this.db._ensure("cs");
    const tipTbl = this.db._ensure("tooltip") || this.db._ensure("battle_tooltip") || {};
    const rows = [];
    const seen = new Set();
    for (const [cid, r] of Object.entries(tbl || {})) {
      if (!cid || seen.has(cid) || !r || typeof r !== "object") continue;
      if (String(r.show_type || "") === "SHOW_TYPE_NONE") continue;
      const nm = this._resolveCsDisplayName(cid, r, tipTbl);
      if (!nm) continue;
      seen.add(cid);
      const kind = String(r.cs_buff_type || "");
      const showLink = String(r.show_link_cs_id || "").trim();
      rows.push({
        id: String(cid),
        name: nm,
        kind,
        signed: kind.toUpperCase() === "CS_BUFF_DEBUFF",
        timed: String(r.term_type_1 || "").toUpperCase().includes("TURN") && Boolean(showLink && showLink.toLowerCase() !== "none"),
        common: cid.startsWith("cs00_") || cid.startsWith("cs_"),
      });
    }
    rows.sort((a, b) => {
      if (a.common !== b.common) return a.common ? -1 : 1;
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });
    this._statusListCache = rows;
    return rows;
  }

  _snapshotBridgeFields() {
    const snap = {};
    const skip = new Set([
      "vm", "mods", "db", "archive", "irCache", "ready", "build", "roTable", "wasm", "_critState",
      "_csNameCache", "_waveCompByKey", "_synthBattleIds", "_statusListCache",
      "_sepInst", "_gmCeil", "_gmMath", "_cpInst", "_cspInst",
    ]);
    for (const k of Object.keys(this)) {
      if (skip.has(k)) continue;
      const v = this[k];
      if (v instanceof Map) {
        snap[k] = k === "_monVisualByVm"
          ? new Map([...v.entries()].map(([mk, mv]) => [mk, mv && typeof mv === "object" ? { ...mv } : mv]))
          : new Map(v);
      } else if (k === "_diag" && v && typeof v === "object") {
        snap[k] = {
          ...v,
          unknownActions: { ...(v.unknownActions || {}) },
          warnings: Array.isArray(v.warnings) ? [...v.warnings] : [],
          skippedCards: Array.isArray(v.skippedCards) ? [...v.skippedCards] : [],
        };
      } else {
        snap[k] = v;
      }
    }
    snap._critStateSnap = this._critState ? {
      mode: this._critState.mode ?? "random",
      recordProbs: Boolean(this._critState.recordProbs),
    } : null;
    return snap;
  }

  _restoreBridgeFields(snap) {
    const cs = snap._critStateSnap;
    for (const [k, v] of Object.entries(snap)) {
      if (k === "_critStateSnap") continue;
      this[k] = v;
    }
    if (this._critState && cs) {
      this._critState.mode = cs.mode;
      this._critState.depth = 0;
      this._critState.suppressed = 0;
      this._critState.calcStack.length = 0;
      this._critState.probByActionId.clear();
      this._critState.isPre = false;
      this._critState.isEnemyHit = true;
      this._critState.recordProbs = cs.recordProbs;
    }
  }

  /**
   * Replay a recorded action list on a spec in the live VM without
   * mutating the user's active battle. Used by /api/compare_rotation{,/substats}.
   */
  _baseCardId(resId) {
    const str = String(resId || "").trim();
    if (!str) return "";
    return str.replace(/_(?:lbk|pot)(?:_\d+)?(?=_|$)/gi, "");
  }

  _noMutCardId(resId) {
    const base = this._baseCardId(resId);
    return base ? base.replace(/_mut\d*(?=_|$)/gi, "") : "";
  }

  _rootCardId(resId) {
    const nm = this._noMutCardId(resId);
    return nm ? nm.replace(/_rsp\d+(?=_|$)/gi, "") : "";
  }

  _sparkSig(sparks) {
    if (!Array.isArray(sparks) || !sparks.length) return "";
    return [...sparks].map(String).sort().join(",");
  }

  _pickMatchingCard(candidates, expected, { requirePlayable = false, exclude = null, preferCost = null } = {}) {
    if (!expected || !candidates.length) return null;
    const expId = String(expected.card_id || "");
    const expBase = this._baseCardId(expId);
    const expNoMut = this._noMutCardId(expId);
    const expRoot = this._rootCardId(expId);
    const expOwner = String(expected.owner || "");
    const expSparks = expected.sparksSig != null ? String(expected.sparksSig) : this._sparkSig(expected.sparks);
    const expName = String(expected.name || "");
    const pool = candidates.filter((cv) => {
      if (!cv) return false;
      if (exclude && exclude.has(Number(cv.uid))) return false;
      if (requirePlayable && !cv.playable) return false;
      return true;
    });
    if (!pool.length) return null;
    const hasPrefCost = preferCost != null && Number.isFinite(Number(preferCost));
    const wantCost = hasPrefCost ? Number(preferCost) : null;
    const pickBest = (fn) => {
      const hits = pool.filter(fn);
      if (hits.length <= 1) return hits[0] || null;
      if (hasPrefCost) {
        const exact = hits.find((cv) => Number(cv.cost) === wantCost);
        if (exact) return exact;
        const cheaper = hits.filter((cv) => Number.isFinite(Number(cv.cost))).sort((a, b) => Number(a.cost) - Number(b.cost));
        if (cheaper.length) return cheaper[0];
      }
      return hits[0];
    };
    const checks = [];
    if (expId && expOwner && expSparks) {
      checks.push((cv) => cv.card_id === expId && cv.owner === expOwner && this._sparkSig(cv.sparks) === expSparks);
    }
    if (expId && expOwner) checks.push((cv) => cv.card_id === expId && cv.owner === expOwner);
    if (expId) checks.push((cv) => cv.card_id === expId);
    if (expBase && expOwner) checks.push((cv) => this._baseCardId(cv.card_id) === expBase && cv.owner === expOwner);
    if (expBase) checks.push((cv) => this._baseCardId(cv.card_id) === expBase);
    if (expNoMut && expNoMut !== expBase && expOwner) checks.push((cv) => this._noMutCardId(cv.card_id) === expNoMut && cv.owner === expOwner);
    if (expNoMut && expNoMut !== expBase) checks.push((cv) => this._noMutCardId(cv.card_id) === expNoMut);
    if (expName && expOwner) checks.push((cv) => cv.name === expName && cv.owner === expOwner);
    if (expName) checks.push((cv) => cv.name === expName);
    if (expRoot && expRoot !== expNoMut && expOwner) checks.push((cv) => this._rootCardId(cv.card_id) === expRoot && cv.owner === expOwner);
    for (const fn of checks) {
      const hit = pickBest(fn);
      if (hit) return hit;
    }
    return null;
  }

  _formatReplayError(err, label = "") {
    const raw = String(err?.message || err || "unknown error").replace(/^\[\w+Error\]\s*/, "");
    const m = raw.match(/err:card_available_failed:([^:]+)(?::(.+))?$/);
    if (m) {
      const cid = m[1];
      const why = m[2] || "";
      const cname = (this.db?.getCardNameText?.(cid) || label || cid);
      if (why === "not_in_hand") return `${cname} not in hand (draw/hand order differed)`;
      if (why === "not_enough_energy" || why === "cost") return `Not enough AP for ${cname}`;
      if (!why || why === "unplayable" || why === "cannot_use") return `${cname} is unplayable`;
      return `${cname} unavailable (${why.replace(/_/g, " ")})`;
    }
    const m2 = raw.match(/err:([a-z0-9_]+)(?::(.*))?$/i);
    if (m2) {
      const code = m2[1].replace(/_/g, " ");
      const rest = m2[2] ? `: ${m2[2]}` : "";
      return label ? `${label}: ${code}${rest}` : `${code}${rest}`;
    }
    return raw;
  }

  async replaySummary(spec, actions, opts = {}) {
    return runReplaySummary.call(this, spec, actions, opts);
  }

}
