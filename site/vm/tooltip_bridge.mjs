/**
 * tooltip_bridge.mjs — Isolated adapter that runs the game's own `game/tooltip.js`
 * inside `GamecoreVM` behind 7 minimal virtual module stubs (never loading the
 * Cocos/UI dependency cone) to compute native live card/Ego preview numbers.
 *
 * Replaces the hand-reimplemented `_enrichLiveCardNumbers` modifier engine so
 * live damage/shield/heal/weakness/stage-passive/X-cost/multi-hit previews
 * stay 100% data-driven and automatically track future game patches.
 */

import { round2 } from "./catalog.mjs?v=0.5.2";
import { DEFAULT_LIMIT_BREAK_TOOLTIP_CS_CHANGES } from "./describe.mjs?v=0.5.2";
import { fastClone } from "./vm.mjs?v=0.5.2";

const _hasOwn = Object.prototype.hasOwnProperty;

/**
 * Lightweight Copy-on-Write tracking proxy for `wt.battle.skillMap` during
 * native `ToolTip` evaluation. Mirrors `game/tooltip.js::runSimEstimate`
 * skill-restore semantics 1:1 (including `skill.randValues`), but only records
 * and rolls back properties that are actually written instead of cloning and
 * restoring every `SkillEff` in `skillMap` on each nested query.
 */
function createCowSkillMap(origMap) {
  const dirty = [];
  const skillProxies = new WeakMap();
  const randProxies = new WeakMap();

  const record = (obj, prop) => {
    dirty.push(obj, prop, _hasOwn.call(obj, prop), obj[prop]);
  };

  const randHandler = {
    set(t, p, v, r) { record(t, p); return Reflect.set(t, p, v, r); },
    deleteProperty(t, p) { record(t, p); return Reflect.deleteProperty(t, p); },
    defineProperty(t, p, d) { record(t, p); return Reflect.defineProperty(t, p, d); },
  };

  const wrapRand = (rv) => {
    if (!rv || typeof rv !== "object") return rv;
    let p = randProxies.get(rv);
    if (!p) { p = new Proxy(rv, randHandler); randProxies.set(rv, p); }
    return p;
  };

  const skillHandler = {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      return p === "randValues" && v && typeof v === "object" ? wrapRand(v) : v;
    },
    set(t, p, v, r) { record(t, p); return Reflect.set(t, p, v, r); },
    deleteProperty(t, p) { record(t, p); return Reflect.deleteProperty(t, p); },
    defineProperty(t, p, d) { record(t, p); return Reflect.defineProperty(t, p, d); },
  };

  const wrapSkill = (sk) => {
    if (!sk || typeof sk !== "object") return sk;
    let p = skillProxies.get(sk);
    if (!p) { p = new Proxy(sk, skillHandler); skillProxies.set(sk, p); }
    return p;
  };

  const mapProxy = new Proxy(origMap, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      return (v && typeof v === "object" && _hasOwn.call(t, p)) ? wrapSkill(v) : v;
    },
    set(t, p, v, r) { record(t, p); return Reflect.set(t, p, v, r); },
    deleteProperty(t, p) { record(t, p); return Reflect.deleteProperty(t, p); },
    defineProperty(t, p, d) { record(t, p); return Reflect.defineProperty(t, p, d); },
  });

  const rollbackTo = (mark) => {
    for (let i = dirty.length - 4; i >= mark; i -= 4) {
      const obj = dirty[i], prop = dirty[i + 1], had = dirty[i + 2], prev = dirty[i + 3];
      if (had) obj[prop] = prev;
      else delete obj[prop];
    }
    dirty.length = mark;
  };

  return { mapProxy, dirty, rollbackTo };
}

const _cowSkillMapCache = new WeakMap();
function getCowSkillMap(origMap) {
  let sess = _cowSkillMapCache.get(origMap);
  if (!sess) {
    sess = createCowSkillMap(origMap);
    _cowSkillMapCache.set(origMap, sess);
  } else if (sess.dirty.length !== 0) {
    sess.rollbackTo(0);
  }
  return sess;
}

function _seedsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  const ak = Object.keys(a), bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export const TOOLTIP_VIRTUAL_STUBS = Object.freeze([
  "game/game_user.js",
  "game/local_storage.js",
  "game/ingame/equipment_util.js",
  "game/partner_ego_passive_util.js",
  "framework/event_manager.js",
  "game/event_manager/stage_event.js",
  "game/event_manager/main_event.js",
]);

const DMG_EFFS = new Set([
  "SKILL_EFF_DMG",
  "SKILL_EFF_EXTRA_DMG",
  "SKILL_EFF_DMG_IGNORE_COND",
  "SKILL_EFF_NIHILUM_META_DMG",
]);
const HL_FLAT_EFFS = new Set([
  "SKILL_EFF_HEAL",
  "SKILL_EFF_HEAL_IGNORE_COND",
]);
const SKIP_DMG_CNT_SORT = new Set([
  "SORT_COLLAPSE_SKILL",
  "SORT_COLLAPSE",
  "SORT_SUPPORT",
  "SORT_BREAK_IN",
]);

function formatString(fmt, ...args) {
  const vals = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  let out = String(fmt ?? "");
  for (let i = 0; i < vals.length; i++) {
    out = out.replaceAll(`{${i}}`, String(vals[i] ?? ""));
  }
  return out;
}

class Color4B {
  constructor(r = 255, g = 255, b = 255, a = 255) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }
}

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n || 0))).toString(16).padStart(2, "0").toUpperCase();

class GameColor {
  constructor(c, o) {
    this.color = c instanceof Color4B ? c : new Color4B(255, 255, 255, 255);
    const h = `${hex2(this.color.r)}${hex2(this.color.g)}${hex2(this.color.b)}`;
    this.hashColor = `<#${h}>`;
    this.hashOutlineColor = o ? `<+${hex2(o.r)}${hex2(o.g)}${hex2(o.b)}>` : "";
    this.regexp = new RegExp(`<\\s*#${h}\\s*>`, "gi");
  }
}

const VmStringProxy = new Proxy(String, {
  get(target, prop, receiver) {
    if (prop === "format") return formatString;
    return Reflect.get(target, prop, receiver);
  },
});

/**
 * Extract `LIMIT_BREAK_TOOLTIP_CS_CHANGES` directly from `game/game_user.js` bytecode
 * in `main.jbin`, so future combatants/patches that add Ego tooltip CS remappings work
 * automatically without hardcoding IDs.
 */
export function extractLimitBreakTooltipCsChanges(vm) {
  if (!vm || typeof vm.loadIR !== "function" || typeof vm.materializeObjBp !== "function") return null;
  let ir;
  try { ir = vm.loadIR("game/game_user.js"); } catch (_) { return null; }
  if (!ir || !Array.isArray(ir.fns) || !ir.fns.length) return null;

  const isStringCsMap = (obj) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    const keys = Object.keys(obj);
    if (!keys.length) return false;
    for (const k of keys) {
      const inner = obj[k];
      if (!inner || typeof inner !== "object" || Array.isArray(inner)) return false;
      const iks = Object.keys(inner);
      if (!iks.length) return false;
      for (const ik of iks) {
        if (typeof inner[ik] !== "string" || !inner[ik]) return false;
      }
    }
    return true;
  };

  const baseOp = (op) => (typeof op === "string" && op.indexOf(".") !== -1 ? op.replace(/\.(?:Wide|ExtraWide)$/, "") : op);

  let slotIdx = null;
  for (const fn of ir.fns) {
    const cp = fn.cp || [];
    const nameIdx = cp.findIndex((c) => c && c.t === "str" && c.v === "LIMIT_BREAK_TOOLTIP_CS_CHANGES");
    if (nameIdx < 0) continue;
    const ins = fn.ins || [];
    for (let i = 1; i < ins.length; i++) {
      const cur = ins[i], prev = ins[i - 1];
      if (baseOp(cur.op) === "ThrowReferenceErrorIfHole" && cur.a?.[0]?.[1] === nameIdx) {
        const pop = baseOp(prev.op);
        if (/^Lda(?:Immutable)?ContextSlot$/.test(pop) && prev.a?.length >= 2) {
          slotIdx = prev.a[1][1];
          break;
        }
        if (/^Lda(?:Immutable)?CurrentContextSlot$/.test(pop) && prev.a?.length >= 1) {
          slotIdx = prev.a[0][1];
          break;
        }
      }
    }
    if (slotIdx !== null) break;
  }

  const fn0 = ir.fns[0];
  if (slotIdx !== null && fn0 && Array.isArray(fn0.ins)) {
    for (let i = 0; i + 1 < fn0.ins.length; i++) {
      const a = fn0.ins[i], b = fn0.ins[i + 1];
      if (baseOp(a.op) === "CreateObjectLiteral" && baseOp(b.op) === "StaCurrentContextSlot" && b.a?.[0]?.[1] === slotIdx) {
        const bp = fn0.cp?.[a.a?.[0]?.[1]];
        if (bp && bp.t === "obj_bp") {
          const val = vm.materializeObjBp(bp);
          if (isStringCsMap(val)) return val;
        }
      }
    }
  }

  if (fn0 && Array.isArray(fn0.cp)) {
    for (const c of fn0.cp) {
      if (!c || c.t !== "obj_bp") continue;
      try {
        const val = vm.materializeObjBp(c);
        if (isStringCsMap(val) && Object.keys(val).every((k) => /^cs/i.test(k))) return val;
      } catch (_) {}
    }
  }
  return null;
}

/**
 * Extract the hidden internal card talents directly from `game/tooltip.js` (`getTalent`
 * closure) in `main.jbin`, so future patches that add/remove hidden talents stay automatic
 * without hardcoding talent names.
 */
export function extractHiddenDisplayTalents(vm) {
  if (!vm || typeof vm.loadIR !== "function") return null;
  let ir;
  try { ir = vm.loadIR("game/tooltip.js"); } catch (_) { return null; }
  if (!ir || !Array.isArray(ir.fns) || !ir.fns.length) return null;
  const baseOp = (op) => (typeof op === "string" && op.indexOf(".") !== -1 ? op.replace(/\.(?:Wide|ExtraWide)$/, "") : op);
  const hidden = new Set();
  for (const fn of ir.fns) {
    const ins = fn?.ins || [], cp = fn?.cp || [];
    if (!cp.some((c) => c && c.t === "str" && c.v === "talentString is undefined:")) continue;
    for (let i = 0; i + 4 < ins.length; i++) {
      if (
        baseOp(ins[i].op) === "GetNamedProperty"
        && baseOp(ins[i + 1].op) === "TestEqual"
        && baseOp(ins[i + 2].op) === "JumpIfFalse"
        && baseOp(ins[i + 3].op) === "LdaUndefined"
        && baseOp(ins[i + 4].op) === "Return"
      ) {
        const name = cp[ins[i].a?.[1]?.[1]]?.v;
        if (typeof name === "string" && name.startsWith("TALENT_")) hidden.add(name);
      }
    }
    break;
  }
  return hidden.size ? hidden : null;
}

function buildLimitBreakBattleCSChanges(bridge) {
  const out = {};
  const chars = bridge.wt?.battle_stage_worktable?.battle_stage?.chars;
  const db = bridge.db;
  if (!Array.isArray(chars) || !db) return out;
  const tipMap = (typeof bridge.getLimitBreakTooltipCsChanges === "function"
    ? bridge.getLimitBreakTooltipCsChanges()
    : null) || DEFAULT_LIMIT_BREAK_TOOLTIP_CS_CHANGES;
  for (const ch of chars) {
    if (!ch || ch.res_id == null) continue;
    const lb = Number(ch.limit_break ?? ch.limit_level ?? 0);
    if (!Number.isFinite(lb) || lb <= 0) continue;
    const cb = db.get("char_combatant", ch.res_id);
    const grp = cb?.link_combatant_limit_break_group;
    if (!grp || grp === "none") continue;
    for (let lv = 1; lv <= lb; lv++) {
      const row = db.get("combatant_limit_break", `${grp}_${lv}`);
      if (!row) continue;
      const arr = db.toArray(row.link_cs_id);
      if (row.break_type === "BREAK_TYPE_BATTLE_CS_CHANGE") {
        if (arr.length >= 2 && arr[0] && arr[1]) out[arr[0]] = arr[1];
      } else if (row.break_type === "BREAK_TYPE_BATTLE_CS_ADD") {
        for (const csId of arr) {
          const mapped = tipMap?.[csId];
          if (mapped && typeof mapped === "object") Object.assign(out, mapped);
        }
      }
    }
  }
  return out;
}

/**
 * Lazily install the 7 isolated virtual stubs + host globals on `bridge.vm`
 * and import `game/tooltip.js` once per VM instance.
 */
export function ensureToolTip(bridge) {
  const vm = bridge?.vm;
  if (!vm) return null;
  if (bridge._tooltipCtx && bridge._tooltipCtx.vm === vm) return bridge._tooltipCtx;

  const lookupText = (k) => (bridge.db ? bridge.db.getKrText(k) : String(k ?? ""));

  // Host globals scoped strictly to vm.globals (never mutates globalThis).
  Object.assign(vm.globals, {
    String: VmStringProxy,
    TEXT: lookupText,
    TEXTEX: (k, ...a) => formatString(lookupText(k), ...a),
    resolveJosa: (s) => s,
    yuna: { getenv: () => "" },
    cc: {
      UserDefault: {
        getInstance: () => ({
          getStringForKey: () => "",
          getBoolForKey: () => false,
          getIntegerForKey: () => 0,
        }),
      },
    },
    Color4B,
    GameColor,
    DEBUG: { VIEW_CARD_ID: false, VIEW_CONTENT_ID: false, VIEW_ID: false },
  });

  const track = (name, obj) => new Proxy(obj, {
    get(target, prop, receiver) {
      if (bridge._tooltipAccessLog && typeof prop === "string") {
        bridge._tooltipAccessLog.add(`${name}.${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const getWorktableIfExists = (cls) => {
    const wt = bridge.wt;
    if (!wt) return null;
    const n = cls?.name || "";
    if (n === "BattleStageWorktable" || cls === bridge.mods?.BattleStageWorktable) {
      return wt.battle_stage_worktable;
    }
    if (n === "BattleInitWorktable" || cls === bridge.mods?.BattleInitWorktable) {
      return wt.battleInitWorktable;
    }
    return wt;
  };

  const gameUser = {
    get uctx() {
      const u = bridge.wt?.uctx;
      if (u && typeof u.getWorktableIfExists !== "function") {
        u.getWorktableIfExists = getWorktableIfExists;
      }
      return u;
    },
    vars: {},
    getStageChars() {
      return bridge.wt?.battle_stage_worktable?.battle_stage?.chars || [];
    },
    getPotentialChangedSkillEffectValueAdd({ char_res_id, skill_eff_res_id } = {}) {
      const chars = bridge.wt?.battle_stage_worktable?.battle_stage?.chars || [];
      const ch = chars.find((c) => c && (String(c.res_id) === String(char_res_id) || Number(c.id) === Number(char_res_id)));
      return Number(ch?.skill_ev_add?.[skill_eff_res_id] ?? 0);
    },
    isAssaultRiskFactorActive() { return false; },
    get limit_break_battle_cs_change() {
      const chars = bridge.wt?.battle_stage_worktable?.battle_stage?.chars;
      if (chars && bridge._lbChangeCharsRef === chars && bridge._lbChangeCharsLen === chars.length && bridge._lbChangeWtRef === bridge.wt) {
        return bridge._lbChangeCached;
      }
      const res = buildLimitBreakBattleCSChanges(bridge);
      if (chars) {
        bridge._lbChangeCharsRef = chars;
        bridge._lbChangeCharsLen = chars.length;
        bridge._lbChangeWtRef = bridge.wt;
        bridge._lbChangeCached = res;
      }
      return res;
    },
  };

  const localStorageStub = {
    region_ja: "ja",
    region_zhs: "zhs",
    region_zht: "zht",
    tooltip_coefficient: "tooltip_c",
    tooltip_number: "tooltip_n",
    tooltip_mix: "tooltip_m",
    getRegion() { return "en"; },
    getToolTip() { return "tooltip_c"; },
  };

  const noopEv = {
    addGlobalEventListener() {},
    removeGlobalEventListener() {},
    on() {},
    off() {},
    emit() {},
  };

  vm.virtualModules["game/game_user.js"] = { GameUser: track("GameUser", gameUser) };
  vm.virtualModules["game/local_storage.js"] = { LocalStorage: track("LocalStorage", localStorageStub) };
  vm.virtualModules["game/ingame/equipment_util.js"] = { EquipmentUtil: track("EquipmentUtil", {}) };
  vm.virtualModules["game/partner_ego_passive_util.js"] = { PartnerEgoPassiveUtil: track("PartnerEgoPassiveUtil", {}) };
  vm.virtualModules["framework/event_manager.js"] = { EventManager: track("EventManager", noopEv) };
  vm.virtualModules["game/event_manager/stage_event.js"] = {
    StageEventManager: track("StageEventManager", noopEv),
    STAGE_EVENT_TYPE: track("STAGE_EVENT_TYPE", { ON_RECV_STAGE_INFO: "ON_RECV_STAGE_INFO" }),
  };
  vm.virtualModules["game/event_manager/main_event.js"] = {
    MainEventManager: track("MainEventManager", noopEv),
    MAIN_EVENT_TYPE: track("MAIN_EVENT_TYPE", {}),
  };

  const { ToolTip } = vm.importModule("game/tooltip.js");
  const { DescType } = vm.importModule("game/game_define.js");
  const ctx = { vm, ToolTip, DescType, activeCow: null, hasCowSim: false };

  // Install fast Copy-on-Write `ToolTip.runSimEstimate` when CardProc sim hooks exist.
  // Falls back seamlessly to native `origRunSimEstimate` outside active `enrichLiveCardNumbersNative` sessions.
  try {
    const CardProc = vm.importModule("gamecore/battle/card_proc.js")?.CardProc;
    const origRunSim = ToolTip?.runSimEstimate;
    if (
      typeof origRunSim === "function" &&
      typeof CardProc?.captureSimInstanceState === "function" &&
      typeof CardProc?.restoreSimInstanceState === "function"
    ) {
      ToolTip.runSimEstimate = function runSimEstimateCow(fn) {
        const sess = ctx.activeCow;
        const wt = bridge.wt;
        if (!sess || !wt) return origRunSim.call(this, fn);
        if (ToolTip.sim_estimate_depth > 0) return fn();
        const b = wt.battle;
        const mark = sess.dirty.length;
        const hadCur = "cur_card_dmg_targets" in b;
        const savedCur = b.cur_card_dmg_targets;
        const savedSim = CardProc.captureSimInstanceState(wt);
        const origTrig = wt.triggeredList;
        const trigWasEmpty = Array.isArray(origTrig) && origTrig.length === 0;
        const savedTrig = trigWasEmpty ? null : fastClone(origTrig);
        const rng = wt.uctx?.random;
        const savedSeeds = rng ? rng.getSeeds() : null;
        wt.resetTempData();
        ToolTip.sim_estimate_depth++;
        wt.estimateDepth++;
        try {
          return fn();
        } finally {
          wt.estimateDepth--;
          ToolTip.sim_estimate_depth--;
          sess.rollbackTo(mark);
          if (hadCur) b.cur_card_dmg_targets = savedCur;
          else delete b.cur_card_dmg_targets;
          CardProc.restoreSimInstanceState(wt, savedSim);
          if (trigWasEmpty) {
            if (wt.triggeredList === origTrig) origTrig.length = 0;
            else wt.triggeredList = [];
          } else {
            wt.triggeredList = savedTrig;
          }
          if (rng && savedSeeds) {
            const curSeeds = rng.getSeeds();
            if (!_seedsEqual(curSeeds, savedSeeds)) {
              rng.clear();
              rng.initializeSeeds(savedSeeds);
            }
          }
        }
      };
      ctx.hasCowSim = true;
    }
  } catch (_) {}

  bridge._tooltipCtx = ctx;
  return ctx;
}

function wrapBattleCard(bridge, b, rawBc, charResByVmId) {
  const charResId = rawBc.char_res_id ?? charResByVmId.get(Number(rawBc.char_id));
  const info = Object.assign(Object.create(rawBc), { char_res_id: charResId });
  const baseTals = Array.isArray(rawBc.talents) ? rawBc.talents : [];
  const passTals = Array.isArray(rawBc.passive_talents) && rawBc.passive_talents.length ? rawBc.passive_talents : null;
  const talentsResult = passTals
    ? [...baseTals, ...passTals.filter((t) => !baseTals.includes(t))]
    : baseTals;
  return Object.assign(Object.create(rawBc), {
    info,
    res: bridge.db.get("card", rawBc.res_id),
    talents_result: talentsResult,
    is_stage_deck_card: false,
    checkRSparkCardChange: () => false,
  });
}

/**
 * Populate `live_effs`, `live_vals`, `live_effs_by_target`, and `count_adds`
 * on hand cards and Ego Skill slots using native `game/tooltip.js`.
 *
 * Strictly read-only on battle state and RNG streams (all temporary preview
 * flags `duringPassives[].usable` and X-cost `cost_used` are restored in
 * `finally`).
 */
export function enrichLiveCardNumbersNative(bridge, handViews, epSlotViews, monViews) {
  const wt = bridge.wt;
  const b = wt?.battle;
  if (!b) return;
  const ctx = ensureToolTip(bridge);
  if (!ctx) return;
  const { ToolTip, DescType } = ctx;
  const descBattle = DescType?.battle ?? "battle";
  const db = bridge.db;

  ToolTip.setBattleWorktable(b);

  const origSkillMap = b.skillMap;
  const useCow = Boolean(ctx.hasCowSim && origSkillMap && typeof origSkillMap === "object");
  const cowSess = useCow ? getCowSkillMap(origSkillMap) : null;
  if (useCow) {
    ctx.activeCow = cowSess;
    b.skillMap = cowSess.mapProxy;
  }

  try {
  const charResByVmId = new Map();
  for (const ch of b.chars || []) {
    if (ch && ch.id != null) charResByVmId.set(Number(ch.id), ch.res_id);
  }

  const monByVmId = new Map();
  for (const x of b.monsters || []) {
    if (x && x.id != null) monByVmId.set(Number(x.id), x);
  }

  // Deduplicate identical living monsters (same res_id, hp%, shield flag, broken, egos, CS map).
  const livingMons = [];
  for (const mv of monViews || []) {
    if (!mv || !mv.alive) continue;
    const mVmId = bridge.monUiToVm.get(mv.uid);
    if (mVmId == null) continue;
    const mObj = monByVmId.get(Number(mVmId));
    if (!mObj) continue;
    const csSig = (mv.statuses || []).map((x) => `${x.cs_id}=${x.value}`).sort().join(",");
    const hpPct = mv.max_hp > 0 ? Math.round((Number(mv.hp || 0) / Number(mv.max_hp)) * 100) : 100;
    const shFlag = Number(mv.shield || 0) > 0 ? 1 : 0;
    const egoSig = Array.isArray(mObj.ego_field_egos) ? [...mObj.ego_field_egos].sort().join(",") : "";
    const sig = `${mv.monster_id || ""}|${hpPct}|${shFlag}|${mv.broken ? 1 : 0}|${egoSig}|${csSig}`;
    livingMons.push({ uid: mv.uid, vmId: Number(mVmId), obj: mObj, sig });
  }

  const sep = typeof bridge._getSep === "function" ? bridge._getSep() : null;

  // Mirror skill_effect_proc.js #71 getDmgCountValueAdditional for live extra-hit passives.
  const dmgCountAdd = (vmId, vmCard, cardSort, sid, attrs) => {
    if (SKIP_DMG_CNT_SORT.has(String(cardSort || "")) || typeof wt.getPassiveByType !== "function") return 0;
    const raw = [];
    for (const [sourceId, isCard] of [[vmId, false], [vmCard.id, true]]) {
      try {
        const arr = wt.getPassiveByType({
          source_id: sourceId,
          type: "SKILL_EFF_DMG_COUNT_VALUE_ADD",
          is_card: isCard,
          is_pre: true,
          skip_error: true,
          char_id: vmId,
          caster_id: vmId,
        });
        if (Array.isArray(arr)) raw.push(...arr);
      } catch {}
    }
    if (!raw.length) return 0;
    const seen = new Set();
    let add = 0;
    for (const psk of raw) {
      if (!psk || psk.removed || seen.has(psk.skill_id)) continue;
      seen.add(psk.skill_id);
      const pcs = psk.parent?.type === "CS" ? b.csMap?.[psk.parent.id] : null;
      if (pcs && pcs.removed) continue;
      if (sep && typeof sep.checkValueAddOpts === "function") {
        let ok = false;
        try {
          ok = Boolean(sep.checkValueAddOpts(wt, {
            passive_id: psk.skill_id, eff_opts: psk.eff_opts,
            skill_id: sid, card_id: vmCard.id, target: null,
            egoAttack: false, crit: false, destroy: false,
            ego_type: "NONE", first_hit: true, dmg_attr: attrs, shield_attr: [],
          }));
        } catch {}
        if (!ok) continue;
      }
      const per = db.get("skill_eff", psk.res_id) || {};
      const pv = typeof bridge._readPassiveVal === "function"
        ? bridge._readPassiveVal(wt, sep, psk, per, pcs, { charId: vmId, casterId: vmId, cardId: vmCard.id, skillId: sid })
        : Number(psk.eff_value ?? per.eff_value ?? 0);
      if (Number.isFinite(pv)) add += pv;
    }
    return Math.round(add);
  };

  const enrichOne = (viewObj, vmCard, isEgo) => {
    if (!viewObj || !vmCard) return;
    const vmId = Number(vmCard.char_id ?? bridge.charUiToVm.get(viewObj.owner) ?? 0);
    if (!vmId) return;
    const sids = Array.isArray(vmCard.skill_eff_ids) ? vmCard.skill_eff_ids : [];
    if (!sids.length) return;

    const sp = bridge.memberSpecByVm.get(vmId) || {};
    const unit = wrapBattleCard(bridge, b, vmCard, charResByVmId);
    const rawDesc = unit.res?.desc && unit.res.desc !== "none" ? db.getKrText(unit.res.desc) : "";

    // Mirror tooltip.js #504/#505 duringPassives preview activation + X-cost preview bind.
    const savedDuring = [];
    const savedCostUsed = [];
    const isXCost = !isEgo && Number(vmCard.cost_result ?? vmCard.cost ?? 0) < 0;
    const xCost = isXCost ? Math.max(0, Number(ToolTip.getXValueForDisplay(vmCard) ?? 0)) : 0;

    for (const sid of sids) {
      const sk = origSkillMap?.[sid];
      if (!sk) continue;
      if (Array.isArray(sk.duringPassives)) {
        for (const dpId of sk.duringPassives) {
          const dp = origSkillMap?.[dpId];
          if (!dp) continue;
          savedDuring.push([dp, Object.prototype.hasOwnProperty.call(dp, "usable"), dp.usable]);
          dp.usable = dp.stack_trigger === -1;
        }
      }
      if (isXCost) {
        savedCostUsed.push([sk, Object.prototype.hasOwnProperty.call(sk, "cost_used"), sk.cost_used]);
        if (xCost > 0) sk.cost_used = xCost;
        else delete sk.cost_used;
      }
    }

    let liveEffs = null;
    let liveVals = null;
    let byTarget = null;
    try {
      const rt = ToolTip.procHashTagNew("", unit, descBattle, undefined, undefined, undefined);
      const dmgSkills = [];

      for (let i = 0; i < sids.length; i++) {
        const sid = sids[i];
        const sk = b.skillMap?.[sid];
        if (!sk || sk.removed) continue;
        const srow = rt?.skillRess?.[i] || db.get("skill_eff", sk.res_id);
        if (!srow || !srow.eff) continue;
        const eff = String(srow.eff);
        const isDmg = DMG_EFFS.has(eff);
        const isCoeff = isDmg || Boolean(ToolTip.checkCoeffWithPctEffs(eff));
        const isHlFlat = !isCoeff && HL_FLAT_EFFS.has(eff);
        const vt1 = String(srow.eff_value_type_1 || "VALUE_COMMON").toUpperCase();
        const isCommonVt = vt1 === "VALUE_COMMON" || vt1 === "" || vt1 === "NONE" || vt1 === "VALUE_NONE";

        if (isCoeff) {
          const hasPrimaryTotalTag = rawDesc.includes(`#result_damage_${i}#`)
            || rawDesc.includes(`#result_shield_${i}#`)
            || rawDesc.includes(`#result_heal_${i}#`);
          const hasParenTotalTag = rawDesc.includes(`#n_result_damage_${i}#`);
          const hasCoeffTag = rawDesc.includes(`#result_coeff_ev_${i}#`)
            || rawDesc.includes(`#result_coeff_pct_off_ev_${i}#`);
          if (!hasPrimaryTotalTag && !hasParenTotalTag && !hasCoeffTag && !isCommonVt) continue;

          const isPerUnit = hasCoeffTag && !hasPrimaryTotalTag;
          const coeffVal = rt?.coeffValues?.ev?.[i];
          const dbEv = Number(srow.eff_value ?? 0);

          let base0;
          if (isPerUnit && Number.isFinite(Number(coeffVal))) {
            base0 = Number(coeffVal);
          } else {
            const cv = Number(ToolTip.calcValue(sid, undefined, undefined));
            base0 = (Number.isFinite(cv) && (cv > 0 || dbEv === 0))
              ? cv
              : (Number.isFinite(Number(coeffVal)) ? Number(coeffVal) : dbEv);
          }

          const res0 = ToolTip.getValueByTarget({
            from: "CARD",
            skillDBInfo: srow,
            target: undefined,
            unit,
            index: i,
            skill_id: sid,
            char_id: vmId,
            value: base0,
            includePlus: true,
          });
          const val0 = Array.isArray(res0) ? Number(res0[0]) : Number(res0);
          if (Number.isFinite(val0)) {
            const dbBase = Math.round(dbEv + Number(sp.skill_ev_add?.[srow.id] || 0));
            if (val0 !== dbBase || (viewObj.sparks && viewObj.sparks.length)) {
              if (!liveEffs) liveEffs = {};
              liveEffs[srow.id] = val0;
            }
            if (isDmg) {
              dmgSkills.push({ i, sid, srow, isPerUnit, coeffVal, dbEv, base0, val0 });
            }
          }
        } else if (isHlFlat && (isCommonVt
          || rawDesc.includes(`#result_heal_${i}#`)
          || rawDesc.includes(`#result_coeff_ev_${i}#`)
          || rawDesc.includes(`#result_coeff_pct_off_ev_${i}#`))) {
          const base0 = Number(ToolTip.calcValue(sid, undefined, undefined));
          if (Number.isFinite(base0)) {
            const res0 = ToolTip.getValueByTarget({
              from: "CARD",
              skillDBInfo: srow,
              target: undefined,
              unit,
              index: i,
              skill_id: sid,
              char_id: vmId,
              value: base0,
              includePlus: true,
            });
            const val0 = Array.isArray(res0) ? Number(res0[0]) : Number(res0);
            if (Number.isFinite(val0) && val0 !== Number(srow.eff_value ?? 0)) {
              if (!liveVals) liveVals = {};
              liveVals[srow.id] = val0;
            }
          }
        } else if (isCommonVt || isHlFlat) {
          const v0 = Number(srow.eff_value ?? 0);
          const rtVal = Number(rt?.resultValues?.ev?.[i]);
          if (Number.isFinite(v0) && v0 !== 0 && Number.isFinite(rtVal) && Math.abs(rtVal - v0) > 1e-6) {
            if (!liveVals) liveVals = {};
            liveVals[srow.id] = round2(rtVal);
          }
        }

        // Native live hit count (COUNT_VALUE_CHANGE_PASSIVE via ToolTip + SKILL_EFF_DMG_COUNT_VALUE_ADD).
        const baseDbCnt = Math.round(Number(srow.eff_count_value ?? 1));
        if (baseDbCnt > 0) {
          const curCnt = baseDbCnt + Number(viewObj.count_adds?.[srow.id] || 0);
          let liveCnt = Number(ToolTip.getCardDisplayCountValue(unit, sid, curCnt, false, undefined));
          if (!Number.isFinite(liveCnt) || liveCnt <= 0) liveCnt = curCnt;
          if (isDmg) {
            const extraHits = dmgCountAdd(vmId, vmCard, unit.res?.sort, sid, db.toArray(srow.eff_attr));
            if (extraHits) liveCnt += extraHits;
          }
          const delta = Math.round(liveCnt) - baseDbCnt;
          if (delta !== 0) {
            viewObj.count_adds = { ...(viewObj.count_adds || {}), [srow.id]: delta };
          }
        }
      }

      // Per-living-enemy numbers (Weakness Attack, Vulnerable, target-conditional passives).
      if (dmgSkills.length && livingMons.length) {
        const sigRes = new Map();
        for (const mon of livingMons) {
          let tMap = sigRes.get(mon.sig);
          if (tMap === undefined) {
            tMap = null;
            for (const ds of dmgSkills) {
              let baseT = ds.base0;
              if (!ds.isPerUnit) {
                const cvT = Number(ToolTip.calcValue(ds.sid, mon.obj.id, undefined));
                if (Number.isFinite(cvT) && (cvT > 0 || ds.dbEv === 0)) baseT = cvT;
              }
              const resT = ToolTip.getValueByTarget({
                from: "CARD",
                skillDBInfo: ds.srow,
                target: mon.obj,
                unit,
                index: ds.i,
                skill_id: ds.sid,
                char_id: vmId,
                value: baseT,
                includePlus: true,
              });
              const valT = Array.isArray(resT) ? Number(resT[0]) : Number(resT);
              if (Number.isFinite(valT) && valT !== ds.val0) {
                if (!tMap) tMap = {};
                tMap[ds.srow.id] = valT;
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
    } finally {
      for (const [dp, hadOwn, prev] of savedDuring) {
        if (hadOwn) dp.usable = prev;
        else delete dp.usable;
      }
      for (const [sk, hadOwn, prev] of savedCostUsed) {
        if (hadOwn) sk.cost_used = prev;
        else delete sk.cost_used;
      }
    }

    if (liveEffs) viewObj.live_effs = liveEffs;
    if (liveVals) viewObj.live_vals = liveVals;
    if (byTarget) viewObj.live_effs_by_target = byTarget;
  };

  const runCard = (viewObj, vmCard, isEgo) => {
    try {
      enrichOne(viewObj, vmCard, isEgo);
    } catch (err) {
      if (useCow && cowSess.dirty.length) cowSess.rollbackTo(0);
      bridge._recordWarning?.("live_card_numbers", `${vmCard.res_id || viewObj.card_id || "?"}: ${err?.message || err}`);
    }
  };
  for (const hv of handViews || []) {
    if (!hv || hv.uid == null) continue;
    const vmCard = b.cardMap?.[Number(hv.uid)];
    if (vmCard) runCard(hv, vmCard, false);
  }
  const epDeck = Array.isArray(b.ep_skill_deck) ? b.ep_skill_deck : [];
  for (const es of epSlotViews || []) {
    if (!es || es.empty) continue;
    const entry = es.slot === 3 ? b.temp_ep_skill_slot : epDeck[es.slot];
    const vmCard = entry?.skill || entry?.card || b.cardMap?.[entry?.card_id] || b.cardMap?.[entry?.id]
      || Object.values(b.cardMap || {}).find((c) => c && c.ep_skill && String(c.res_id) === String(es.card_id));
    if (vmCard) runCard(es, vmCard, true);
  }
  } finally {
    if (useCow) {
      if (cowSess.dirty.length) cowSess.rollbackTo(0);
      b.skillMap = origSkillMap;
      ctx.activeCow = null;
    }
  }
}
