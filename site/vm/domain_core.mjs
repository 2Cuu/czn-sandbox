// Pre-battle stat calculation and domain helpers (combatants, keywords,
// monster groups, equipment, partners, memory fragments, potentials).

import { lst, num, intNum, jsRound, gameRound, cmpStr, round4, stripGlossary } from './catalog.mjs?v=0.2.0';

const _td = new TextDecoder('utf-8');

const STATS = ['atk', 'def', 'hp'];
const STAT_ID_MAP = {
  S_ATK: 'atk', S_DEF: 'def', S_HP: 'hp',
  S_ATK_INC_ADD_OUT: 'atk', S_DEF_INC_ADD_OUT: 'def', S_HP_INC_ADD_OUT: 'hp',
};

export function fmtG(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (Math.abs(n - Math.round(n)) < 1e-12) return String(Math.round(n));
  return String(Number(n.toPrecision(6)));
}

// ============================================================================
// engine/stats.py
// ============================================================================

function incTotal(steps, upto, first) {
  const out = { atk: 0, def: 0, hp: 0 };
  for (const [k, inc] of steps) {
    if (k >= first && k <= upto) {
      for (const s of STATS) {
        if (inc[s]) out[s] += inc[s];
      }
    }
  }
  return out;
}

export function minAscendForLevel(level, maxLevelByAscend, maxLevel = null) {
  const keys = Object.keys(maxLevelByAscend).map(Number).sort((a, b) => a - b);
  for (const a of keys) {
    if (level <= maxLevelByAscend[a]) return a;
  }
  if (maxLevel !== null && keys.length && level <= maxLevel) {
    return keys[keys.length - 1];
  }
  throw new Error(`level ${level} exceeds every ascension cap`);
}

export function combatantStats(base, { level, ascend, friendship, levelInc, ascendInc, friendshipInc, maxLevelByAscend = null, maxLevel = null }) {
  if (maxLevelByAscend) {
    const keys = Object.keys(maxLevelByAscend).map(Number);
    const maxA = keys.length ? Math.max(...keys) : ascend;
    let cap = maxLevelByAscend[ascend];
    if (cap !== undefined && maxLevel !== null && ascend === maxA) cap = Math.max(cap, maxLevel);
    if (cap !== undefined && level > cap) {
      throw new Error(`level ${level} > cap ${cap} for ascend ${ascend}`);
    }
  }
  const lv = incTotal(levelInc, level, 2);
  const asc = incTotal(ascendInc, ascend, 1);
  const fr = incTotal(friendshipInc, friendship, 2);
  const out = {};
  for (const s of STATS) {
    const parts = [];
    let value = 0;
    const add = (src, amt) => { if (amt) { value += amt; parts.push([src, amt]); } };
    add('char_combatant base', base[s]);
    add(`combatant_level 2..${level}`, lv[s]);
    add(`combatant_ascend 1..${ascend}`, asc[s]);
    add(`friendship 2..${friendship}`, fr[s]);
    out[s] = { value, parts };
  }
  return out;
}

export function layeredStat(base, {
  partnerBase = 0, rateOut = 0, atkDefRateOut = 0,
  addOut = 0, cal = 0, rateIn = 0, addIn = 0,
} = {}) {
  const b = base + partnerBase;
  let x = b * (1 + (rateOut + atkDefRateOut) / 100) + gameRound(addOut);
  x = gameRound(x * (1 + cal / 100));
  return gameRound(x * (1 + rateIn / 100) + addIn);
}

// ============================================================================
// domain/combatants.py
// ============================================================================

export const T_COMBATANT = 'char_base@char_combatant';
const T_LEVEL = 'char_base@combatant_level';
const T_ASCEND = 'char_base@combatant_ascend';
const T_ASCEND_CAP = 'char_growth@char_ascend';
const T_FRIENDSHIP = 'combatant_friendship_bonus@combatant_friendship_bonus';
const T_EXP = 'char_growth@char_exp';

function parseIncrements(rows, stepCol, pairs) {
  const steps = new Map();
  for (const r of rows) {
    const inc = {};
    for (const [idCol, valCol] of pairs) {
      const stat = STAT_ID_MAP[r[idCol] || ''];
      const raw = r[valCol];
      if (stat && raw !== undefined && raw !== null && raw !== '' && raw !== '-1') {
        inc[stat] = (inc[stat] || 0) + num(raw);
      }
    }
    steps.set(intNum(r[stepCol]), inc);
  }
  return steps;
}

export function loadCombatant(cat, charId) {
  const cid = String(charId);
  const cache = (cat.extras._combatantLoad ||= new Map());
  if (cache.has(cid)) return cache.get(cid);
  const c = cat.row(T_COMBATANT, cid);
  if (!c) throw new Error(`no combatant ${cid} in ${T_COMBATANT}`);
  const lvPairs = [1, 2, 3].map(i => [`stat${i}_link_stat_list_id`, `stat${i}_value`]);
  const frPairs = [0, 1, 2].map(i => [`stat${i}_link_stat_list_id`, `stat${i}_value`]);
  const levelInc = parseIncrements(cat.rows(T_LEVEL, { group: c.link_combatant_level_group }), 'level', lvPairs);
  const ascendInc = parseIncrements(cat.rows(T_ASCEND, { group: c.link_combatant_ascend_group }), 'ascend', lvPairs);
  const frRows = cat.rows(T_FRIENDSHIP, { group: c.link_combatant_friendship_bonus_group });
  const caps = {};
  for (const r of cat.rows(T_ASCEND_CAP)) caps[intNum(r.ascend)] = intNum(r.max_level);
  const d = {
    id: c.id,
    base: { atk: num(c.s_atk), def: num(c.s_def), hp: num(c.s_hp) },
    levelInc,
    ascendInc,
    friendshipInc: parseIncrements(frRows, 'level', frPairs),
    caps,
    crit: {
      s_cri: num(c.s_cri),
      s_cri_dmg_rate: num(c.s_cri_dmg_rate),
      s_weak_ego_dmg_rate: num(c.s_weak_ego_dmg_rate),
    },
  };
  cache.set(cid, d);
  return d;
}

export function levelLimits(cat) {
  if (cat.extras._levelLimits) return { ...cat.extras._levelLimits };
  const top = (col, def) => {
    let mx = -1;
    for (const r of cat.rows(T_EXP)) {
      const v = String(r[col] ?? '-1');
      if (v && v !== '-1' && v !== '0') {
        const lv = intNum(r.level, -1);
        if (lv > mx) mx = lv;
      }
    }
    return mx >= 0 ? mx + 1 : def;
  };
  let frMax = 0;
  for (const r of cat.rows(T_FRIENDSHIP)) {
    if (/^\d+$/.test(String(r.level || ''))) {
      const v = intNum(r.level);
      if (v > frMax) frMax = v;
    }
  }
  const out = {
    level: top('combatant_rarity_ssr_require_exp', 60),
    partner_level: top('supporter_rarity_ssr_require_exp', 60),
    friendship: frMax || 10,
  };
  cat.extras._levelLimits = out;
  return { ...out };
}

export function statsFor(cat, charId, { level = 1, ascend = null, friendship = 1 } = {}) {
  const d = loadCombatant(cat, charId);
  const top = levelLimits(cat).level;
  const asc = ascend === null || ascend === undefined ? minAscendForLevel(level, d.caps, top) : intNum(ascend);
  return combatantStats(d.base, {
    level, ascend: asc, friendship,
    levelInc: d.levelInc, ascendInc: d.ascendInc, friendshipInc: d.friendshipInc,
    maxLevelByAscend: d.caps, maxLevel: top,
  });
}

export function ascendFor(cat, charId, level, ascend = null) {
  if (ascend !== null && ascend !== undefined) return intNum(ascend);
  const d = loadCombatant(cat, charId);
  return minAscendForLevel(level, d.caps, levelLimits(cat).level);
}

// ============================================================================
// domain/keywords.py
// ============================================================================

export const T_KW = 'keyword_list@keyword_list';
const AETHER_GLUTTON_MODEL_DEFINE_ID = '3000267';

export function rawList(v) {
  let s = String(v ?? '').trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  return s.replace(/['"]/g, '').split(',').map(x => x.trim()).filter(Boolean);
}

export function forcedKeywordsForWave(comp, waveI) {
  if (!comp) return [];
  const raw = comp[`battle${waveI + 1}_link_keyword_list_id`];
  if (!raw || raw === 'none') return [];
  return rawList(raw);
}

export function canApplyKeyword(monsterRow) {
  return String(monsterRow?.link_model_define_id || '') !== AETHER_GLUTTON_MODEL_DEFINE_ID;
}

export function keywordRow(cat, kwId) {
  if (!kwId || kwId === 'none') return null;
  return cat.row(T_KW, String(kwId));
}

export function applyKeyword(cat, monsterRow, kwId, hp, atk, dfn) {
  const row = keywordRow(cat, kwId);
  if (!row || !canApplyKeyword(monsterRow)) {
    return { hp, atk, dfn, id: null, cs: [], trace: null };
  }
  const pct = col => num(row[col] || 100, 100) / 100;
  const kh = pct('stat_hp_pct'), ka = pct('stat_atk_pct'), kd = pct('stat_def_pct');
  const nhp = hp * kh, natk = atk * ka, ndfn = dfn * kd;
  let cs = [];
  if (row.keyword_effect_type !== 'STAT') {
    const ev = num(row.keyword_tag_ev, 0);
    cs = rawList(row.keyword_opt_multiple_link).filter(c => c !== 'none').map(c => [c, ev]);
  }
  return {
    hp: nhp, atk: natk, dfn: ndfn, id: row.id, cs,
    trace: `keyword ${row.id} (${row.keyword_type}): hp x${fmtG(kh)} atk x${fmtG(ka)} def x${fmtG(kd)}`,
  };
}

// ============================================================================
// domain/monster_group.py (deterministic seeded PRNG for group wave slots)
// ============================================================================

const T_MONSTER_LIST = 'battle@battle_monster_list';

function hashString32(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function groupNums(v) {
  const s = String(v ?? '').trim().replace(/^\[|\]$/g, '');
  if (!s) return [];
  return s.split(',').map(x => num(x.trim(), 0));
}

export function monsterGroupWeights(row, counts = null) {
  const ids = lst(row.link_monster_id);
  const dflt = groupNums(row.default_ratio);
  const rev = groupNums(row.revision_ratio);
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    let w = (i < dflt.length ? dflt[i] : 0) || 0;
    const r = (i < rev.length ? rev[i] : 0) || 0;
    if (counts && ids[i] in counts && r > 0) {
      w -= r * counts[ids[i]];
      if (w <= 0) w = 1;
    }
    out.push(w);
  }
  return out;
}

export class MonsterGroupPicker {
  constructor(cat, battleId, seed = 1) {
    this.cat = cat;
    this.battleId = battleId;
    this.seed = seed ?? 1;
    this.streams = new Map();
  }

  pick(listId, slotOffset) {
    const row = this.cat.row(T_MONSTER_LIST, listId);
    if (!row) return null;
    const ids = lst(row.link_monster_id);
    if (!ids.length) return null;
    const w = monsterGroupWeights(row);
    let rng = this.streams.get(listId);
    if (!rng) {
      rng = mulberry32(hashString32(`${this.seed}:${this.battleId}:monsterIDfromGroup:${listId}`));
      this.streams.set(listId, rng);
    }
    let tot = 0;
    for (const x of w) if (x > 0) tot += x;
    let idx = 0;
    if (tot > 0) {
      let r = rng() * tot;
      for (let i = 0; i < w.length; i++) {
        if (w[i] <= 0) continue;
        idx = i;
        r -= w[i];
        if (r < 0) break;
      }
    }
    const ph = groupNums(row.monster_phase);
    const po = groupNums(row.ps_offset_value);
    const phase = idx < ph.length && ph[idx] ? intNum(ph[idx], 1) : 1;
    const rawPo = String(row.ps_offset_value ?? '');
    const loff = idx < po.length && rawPo !== '' && rawPo !== 'none' ? po[idx] : 1.0;
    const soff = (slotOffset !== null && slotOffset !== undefined && slotOffset !== '' && slotOffset !== 'none')
      ? num(slotOffset, 1.0) : 1.0;
    return {
      monster_id: ids[idx], phase, ps_offset: loff * soff,
      list: listId, weights: w, index: idx,
    };
  }
}

// ============================================================================
// domain/enact.py
// ============================================================================

function enactDirs(cat) {
  if (cat.extras._enactDirs) return cat.extras._enactDirs;
  const out = new Map();
  for (const k of cat.archive.entries.keys()) {
    if (!k.startsWith('enact/')) continue;
    const parts = k.split('/');
    if (parts.length >= 3) {
      let arr = out.get(parts[1]);
      if (!arr) { arr = []; out.set(parts[1], arr); }
      arr.push(k);
    }
  }
  cat.extras._enactDirs = out;
  return out;
}

function loadEnactJson(cat, path) {
  const bytes = cat.raw(path);
  if (!bytes) return null;
  if (path.endsWith('.sract') && bytes.length >= 2 &&
      !((bytes[0] === 0xFF && bytes[1] === 0xFE) || (bytes[0] === 0xFE && bytes[1] === 0xFF))) {
    // Fast ASCII substring scan before JSON.parse
    const txt = _td.decode(bytes);
    if (!txt.includes('battle') && !txt.includes('encounter')) return null;
    try { return JSON.parse(txt.charCodeAt(0) === 0xFEFF ? txt.slice(1) : txt); } catch (_) { return null; }
  }
  return cat.json(path);
}

export function encounterFights(cat, encounter, simulationsById = null) {
  const cache = (cat.extras._enactFights ||= new Map());
  if (cache.has(encounter)) return cache.get(encounter);
  const dirs = enactDirs(cat);
  let smb = simulationsById;
  if (!smb) {
    smb = (cat.extras._smbMap ||= (() => {
      const m = new Map();
      for (const r of cat.rows('simulate_battle@simulate_battle')) m.set(r.id, r);
      return m;
    })());
  }
  const out = [];
  const seen = new Set();
  const walk = (enc) => {
    if (seen.has(enc) || !dirs.has(enc)) return;
    seen.add(enc);
    const setting = loadEnactJson(cat, `enact/${enc}/${enc}.setting`) || {};
    const bgRaw = String(setting.background || '');
    const bg = (bgRaw.includes('/') ? bgRaw.slice(bgRaw.lastIndexOf('/') + 1) : bgRaw) || null;
    const files = dirs.get(enc).filter(p => p.endsWith('.sract')).sort((a, b) => {
      const na = a.slice(a.lastIndexOf('/') + 1);
      const nb = b.slice(b.lastIndexOf('/') + 1);
      const oa = na === 'enter.sract' ? 0 : 1;
      const ob = nb === 'enter.sract' ? 0 : 1;
      return oa - ob || cmpStr(na, nb);
    });
    for (const path of files) {
      const doc = loadEnactJson(cat, path);
      const acts = Array.isArray(doc?.actions) ? doc.actions.filter(a => a && typeof a === 'object') : [];
      acts.sort((a, b) => {
        const ia = /^-?\d+$/.test(String(a.idx ?? '0')) ? Number(a.idx ?? 0) : 0;
        const ib = /^-?\d+$/.test(String(b.idx ?? '0')) ? Number(b.idx ?? 0) : 0;
        return ia - ib;
      });
      for (const a of acts) {
        const t = a.type, opt = a.option;
        if (t === 'battle' && opt) {
          out.push({ battle: opt, encounter: enc, file: path, smb: null, background: bg });
        } else if (t === 'simulate_battle' && opt) {
          const bid = (smb instanceof Map ? smb.get(opt) : smb[opt])?.link_battle_id;
          if (bid) out.push({ battle: bid, encounter: enc, file: path, smb: opt, background: bg });
        } else if (t === 'encounter' && opt) {
          walk(opt);
        }
      }
    }
  };
  walk(encounter);
  cache.set(encounter, out);
  return out;
}

// ============================================================================
// domain/gear.py
// ============================================================================

export const T_RELIC = 'relic';
const T_EQ_STAT = 'equip_stat_define@equip_stat_define';
const T_RR = 'relic_reinforce@relic_reinforce';
export const SLOT_STAT = { EQUIP_WEAPON: 'atk', EQUIP_ARMOR: 'def', EQUIP_ACC: 'hp' };
export const SLOT_NAME = { EQUIP_WEAPON: 'Weapon', EQUIP_ARMOR: 'Armor', EQUIP_ACC: 'Accessory' };
const SLOT_ORDER = ['EQUIP_WEAPON', 'EQUIP_ARMOR', 'EQUIP_ACC'];
const NB_STAT = new Set(['EFF_STAT_UP_OWNER', 'EFF_STAT_UP_TEAM']);
export const NB_RUN_ONLY = {
  EFF_COMBATANT_SPARK: 'Epiphany for the equipped combatant',
  EFF_CARD_SPARK_GOD_RANDOM: 'random Divine Epiphany for the equipped combatant',
  EFF_COMBATANT_SPARK_PIECE_OWNER: 'Epiphany for the combatant',
};
const RARITY_ORDER = { RARITY_UNIQUE: 0, RARITY_LEGEND: 1, RARITY_RARE: 2, RARITY_UNCOMMON: 3, RARITY_COMMON: 4 };

export function constMeta(cat, key, defVal) {
  for (const t of ['constant_metagame@constant_meta', 'constant_meta']) {
    const r = cat.row(t, key);
    if (r && r.value !== undefined && r.value !== null && r.value !== '') return num(r.value, defVal);
  }
  return defVal;
}

export function isEquipment(r) {
  return r && r.relic_category === 'EQUIPMENT' && (r.relic_type in SLOT_STAT) && !String(r.id || '').includes('test');
}

export function gearMainStat(cat, relicId, star) {
  const r = cat.row(T_RELIC, relicId);
  if (!r || !(r.relic_type in SLOT_STAT)) return null;
  const d = cat.row(T_EQ_STAT, String(star));
  if (!d) return null;
  const s = SLOT_STAT[r.relic_type];
  const rar = (r.rarity || 'RARITY_LEGEND').replace('RARITY_', '').toLowerCase();
  const rate = constMeta(cat, `equ_stat_rarity_${rar}_rate`, 1.0);
  return [s, jsRound(num(d[`s_${s}`]) * rate)];
}

function gearDesc(cat, r, star) {
  let t = cat.text(r[`s${star}_description`] || '') || '';
  const vals = lst(r[`s${star}_cs_value`]);
  if (vals.length && t.includes('#rev_')) {
    t = t.replace(/#rev_(\d+)_\d+#/g, (_, i) => vals[Math.min(Number(i), vals.length - 1)]);
  }
  const nbVals = lst(r[`s${star}_nb_eff_value`]);
  if (nbVals.length && t.includes('#nbev_')) {
    t = t.replace(/#nbev_(\d+)#/g, (_, i) => nbVals[Math.min(Number(i), nbVals.length - 1)]);
  }
  return t;
}

export function allNbRows(cat) {
  if (cat.extras._nbRows) return cat.extras._nbRows;
  const m = new Map();
  for (const t of cat.tableNames('*@nb_eff')) {
    for (const r of cat.rows(t)) m.set(r.id, r);
  }
  cat.extras._nbRows = m;
  return m;
}

export function gearNbParts(cat, r, star) {
  const nb = allNbRows(cat);
  const vals = lst(r[`s${star}_nb_eff_value`]);
  const out = [];
  const ids = lst(r[`s${star}_link_nb_eff_id`]);
  for (let i = 0; i < ids.length; i++) {
    const nid = ids[i];
    const e = nb.get(nid) || {};
    const kind = e.nb_eff || '?';
    const v = num(i < vals.length ? vals[i] : 1, 1);
    const part = { kind, nb: nid, value: v, stats: [], how: 'unsupported' };
    if (NB_STAT.has(kind)) {
      const su = cat.row('stat_up_eff@stat_up_eff', e.opt_multiple_link || '') || {};
      part.stats = lst(su.link_stat_list_id).map(x => [x, num(su.stat_max) * (v || 1)]);
      part.how = part.stats.length ? 'stat' : 'unsupported';
      part.team = kind === 'EFF_STAT_UP_TEAM';
    } else if (kind === 'EFF_HP_MAX_UP_PCT') {
      part.stats = [['S_HP_MAX_UP_PCT', v]];
      part.how = 'stat';
    } else if (kind === 'EFF_COLLAPSE_NEED_COUNT_SUBTRACT') {
      part.value = num(e.eff_value, 1) * (v || 1);
      part.how = 'collapse';
    } else if (kind in NB_RUN_ONLY) {
      part.how = 'run';
      part.text = NB_RUN_ONLY[kind];
    }
    out.push(part);
  }
  return out;
}

export function gearList(cat) {
  if (cat.extras._gearList) return cat.extras._gearList;
  const out = [];
  for (const r of cat.rows(T_RELIC)) {
    if (!isEquipment(r)) continue;
    const stars = [];
    for (let s = 1; s <= 5; s++) {
      const ms = gearMainStat(cat, r.id, s);
      stars.push({
        star: s,
        text: gearDesc(cat, r, s),
        main: ms ? ms[1] : 0,
        nb: gearNbParts(cat, r, s).map(p => ({ how: p.how, kind: p.kind, text: p.text || '' })),
      });
    }
    out.push({
      id: r.id,
      name: cat.text(r.name || '') || r.id,
      type: r.relic_type,
      slot: SLOT_NAME[r.relic_type],
      rarity: (r.rarity || '').replace('RARITY_', ''),
      icon: r.icon_name || '',
      char: r.recommend_link_char_base_id || '',
      hammer: String(r.hammer_use || '').toLowerCase() === 'y',
      stars,
    });
  }
  out.sort((a, b) => (
    SLOT_ORDER.indexOf(a.type) - SLOT_ORDER.indexOf(b.type) ||
    (RARITY_ORDER['RARITY_' + a.rarity] ?? 9) - (RARITY_ORDER['RARITY_' + b.rarity] ?? 9) ||
    cmpStr(a.name, b.name)
  ));
  cat.extras._gearList = out;
  return out;
}

function addRelicEffects(cat, r, star, lbl, res) {
  const vals = lst(r[`s${star}_cs_value`]);
  const cids = lst(r[`s${star}_link_cs_id`]);
  for (let i = 0; i < cids.length; i++) {
    const cs = cids[i];
    const v = intNum(i < vals.length ? vals[i] : 1, 1) || 1;
    res.statuses.push([cs, v, lbl]);
    if (!(cs in res.descs)) res.descs[cs] = gearDesc(cat, r, star);
  }
  for (const part of gearNbParts(cat, r, star)) {
    if (part.how === 'stat') {
      const dst = part.team ? res.team_up : res.stat_up;
      for (const [st, v] of part.stats) dst.push([st, v, lbl]);
    } else if (part.how === 'collapse') {
      res.collapse_sub += part.value;
      res.passives.push({ eff_type: part.kind, res_id: part.nb, eff_value: part.value });
      res.notes.push(`${lbl}: Break Recovery cards needed -${fmtG(part.value)} (all combatants)`);
    } else if (part.how === 'run') {
      res.notes.push(`${lbl}: ${part.text} is a run reward (set it in the deck builder)`);
    } else {
      res.unsupported.push(`${lbl}: non-battle effect ${part.kind} ${part.nb}`);
    }
  }
}

function isIndependentEngraveCS(cr) {
  const ses = lst(cr?.link_skill_eff_id);
  const ops = lst(cr?.operation_rule);
  const ivs = lst(cr?.invoke_value_category);
  return (
    ses.length > 0 &&
    String(cr?.overlay_rule || '') === 'OVERLAY_ADD_TERM_VALUE' &&
    (!ops.length || ops.every(o => o === 'OPERATION_NONE')) &&
    (!ivs.length || ivs.every(v => v === 'VALUE_CATEGORY_NONE'))
  );
}

export function gearStats(cat, gear) {
  const res = {
    flat: { atk: 0, def: 0, hp: 0 }, statuses: [], unsupported: [], notes: [],
    items: [], stat_up: [], team_up: [], collapse_sub: 0.0, passives: [], descs: {},
    engrave_independent: new Set(), sub_labels: {},
  };
  const used = new Set();
  for (const g of gear || []) {
    const rid = String(g?.id || '');
    const r = cat.row(T_RELIC, rid);
    if (!r || !isEquipment(r)) {
      res.notes.push(`equipment '${rid}' unknown`);
      continue;
    }
    if (used.has(r.relic_type)) {
      res.notes.push(`equipment ${rid}: second ${SLOT_NAME[r.relic_type]} ignored`);
      continue;
    }
    used.add(r.relic_type);
    const star = Math.max(1, Math.min(5, intNum(g.star, 5)));
    const name = cat.text(r.name || '') || rid;
    const ms = gearMainStat(cat, rid, star);
    if (ms) res.flat[ms[0]] += ms[1];
    addRelicEffects(cat, r, star, `${name} ${star}★`, res);
    const engraves = Array.isArray(g.engrave) ? g.engrave : (g.engrave ? [g.engrave] : []);
    for (const rr of engraves.filter(Boolean).map(String)) {
      const er = cat.row(T_RR, rr);
      if (!er) {
        res.notes.push(`${name}: engraving '${rr}' unknown -- left out`);
        continue;
      }
      const etxt = cat.text(er.description || '') || rr;
      const eLbl = `${name} engraving ${rr}`;
      for (const cs of lst(er.link_cs_id)) {
        res.statuses.push([cs, 1, eLbl]);
        if (!(cs in res.descs)) res.descs[cs] = etxt;
        const cr = cat.row('cs', cs);
        if (isIndependentEngraveCS(cr)) res.engrave_independent.add(cs);
        for (const seId of lst(cr?.link_skill_eff_id)) {
          const se = cat.row('skill_eff', seId);
          for (const subCs of lst(se?.link_cs_id)) {
            const subRow = cat.row('cs', subCs);
            if (
              subRow &&
              (!subRow.link_tooltip_id || subRow.link_tooltip_id === 'none') &&
              String(subRow.show_type || '') === 'SHOW_TYPE_NONE'
            ) {
              if (!(subCs in res.sub_labels)) res.sub_labels[subCs] = eLbl;
              if (!(subCs in res.descs)) res.descs[subCs] = etxt;
            }
          }
        }
      }
    }
    const hammers = Array.isArray(g.hammer) ? g.hammer : (g.hammer ? [g.hammer] : []);
    for (const hid of hammers.filter(Boolean).map(String)) {
      const hr = cat.row(T_RELIC, hid);
      if (!hr || !isEquipment(hr)) {
        res.notes.push(`${name}: God's Hammer relic '${hid}' unknown -- left out`);
        continue;
      }
      if (String(r.hammer_use || '').toLowerCase() !== 'y') {
        res.notes.push(`${name}: the game does not allow God's Hammer on this equipment (kept, U91)`);
      }
      addRelicEffects(cat, hr, star, `${name} God's Hammer: ${cat.text(hr.name || '') || hid}`, res);
    }
    res.items.push([SLOT_NAME[r.relic_type], name, star]);
  }
  return res;
}

// ============================================================================
// domain/partners.py
// ============================================================================

export const T_PARTNER = 'partner_base@char_partner';
const T_PARTNER_BASE = 'partner_base@char_base';
const T_SUPPORTER_INFO = 'supporter_info@supporter_info';

// Data-driven release filter matching live global client visibility:
// requires a char_base row of expectedType with char_use_playable=YES,
// sandbox_show!=NO, global server visibility, and positive info sort_order
// when an encyclopedia info row exists (hides e.g. unreleased Blanche 20023
// [char_use_playable=NO, sort_order=-1] and Capri 20028 [no char_base, sort_order=-1]).
export function isReleasedUnit(baseRow, expectedType, infoRow = null) {
  if (!baseRow) return false;
  if (baseRow.char_type !== expectedType) return false;
  if (baseRow.char_use_playable !== 'YES') return false;
  if (baseRow.sandbox_show === 'NO') return false;
  const srv = String(baseRow.show_server_type || 'ALL').toUpperCase();
  if (srv === 'NONE' || srv === 'CHINA') return false;
  if (infoRow && intNum(infoRow.sort_order, 0) <= 0) return false;
  return true;
}

function isReleasedPartnerRow(cat, r, infoMap = null) {
  const b = cat.row(T_PARTNER_BASE, r.id);
  const ik = r.link_supporter_info_id || `${r.id}_info`;
  const info = infoMap ? infoMap.get(ik) : cat.row(T_SUPPORTER_INFO, ik);
  return isReleasedUnit(b, 'CHAR_SUPPORTER', info) ? b : null;
}

function partnerPassiveRows(cat) {
  if (cat.extras._partnerPassives) return cat.extras._partnerPassives;
  const out = new Map();
  for (const n of cat.tableNames('partner_passive')) {
    if (!n.endsWith('@partner_passive')) continue;
    for (const r of cat.rows(n)) {
      const g = r.group || '';
      let arr = out.get(g);
      if (!arr) { arr = []; out.set(g, arr); }
      arr.push(r);
    }
  }
  cat.extras._partnerPassives = out;
  return out;
}

function partnerNbRows(cat) {
  if (cat.extras._partnerNb) return cat.extras._partnerNb;
  const out = new Map();
  for (const n of cat.tableNames('partner_passive')) {
    if (!n.endsWith('@nb_eff')) continue;
    for (const r of cat.rows(n)) out.set(r.id, r);
  }
  cat.extras._partnerNb = out;
  return out;
}

export function partnerName(cat, pid) {
  const b = cat.row(T_PARTNER_BASE, pid) || {};
  const keys = b.name ? [b.name, `char_base@name@${pid}`] : [`char_base@name@${pid}`];
  for (const k of keys) {
    const t = cat.text(k);
    if (t && t !== k) return t;
  }
  return '';
}

export function partnerList(cat) {
  if (cat.extras._partnerList) return cat.extras._partnerList;
  const classes = new Map();
  for (const r of cat.rows('base_class_define')) classes.set(r.id, r);
  const infoMap = new Map();
  for (const r of cat.rows(T_SUPPORTER_INFO)) infoMap.set(r.id, r);
  const out = [];
  for (const r of cat.rows(T_PARTNER)) {
    const b = isReleasedPartnerRow(cat, r, infoMap);
    if (!b) continue;
    const name = partnerName(cat, r.id);
    if (!name || !cat.row('card', r.link_card_id || '')) continue;
    const rar = (b.rarity || '').replace('RARITY_', '');
    const clsId = r.passive_condition_link_base_class_define_id || '';
    const cr = classes.get(clsId) || {};
    out.push({
      id: r.id, name, rarity: rar,
      card: r.link_card_id, class: clsId,
      class_name: cat.text(cr.class_name || '') || '',
      class_icon: cr.class_icon || '',
    });
  }
  const ro = { SSR: 0, SR: 1, R: 2 };
  out.sort((a, b) => (ro[a.rarity] ?? 3) - (ro[b.rarity] ?? 3) || cmpStr(a.name, b.name));
  cat.extras._partnerList = out;
  return out;
}

export function partnerStats(cat, pid, level = 1, ascend = null) {
  const r = cat.row(T_PARTNER, pid) || {};
  const asc = ascend === null || ascend === undefined
    ? Math.max(0, Math.min(5, Math.floor((intNum(level, 1) - 1) / 10)))
    : intNum(ascend);
  const out = {
    atk: { base: num(r.default_atk_add), add_out: 0 },
    def: { base: num(r.default_def_add), add_out: 0 },
    hp: { base: num(r.default_hp_add), add_out: 0 },
  };
  const key = { S_ATK_INC_ADD_OUT: 'atk', S_DEF_INC_ADD_OUT: 'def', S_HP_INC_ADD_OUT: 'hp' };
  const specs = [
    ['partner_base@partner_level', 'level', intNum(level, 1), 2, r.link_partner_level_group],
    ['partner_base@partner_ascend', 'ascend', asc, 1, r.link_partner_ascend_group],
  ];
  for (const [table, col, upto, first, grp] of specs) {
    if (!grp) continue;
    for (const row of cat.rows(table, { group: grp })) {
      const step = intNum(row[col]);
      if (step < first || step > upto) continue;
      for (const i of [1, 2, 3]) {
        const s = key[row[`stat${i}_link_stat_list_id`] || ''];
        if (s) out[s].add_out += num(row[`stat${i}_value`]);
      }
    }
  }
  return out;
}

export function partnerPassives(cat, pid, limit, memberClass) {
  const r = cat.row(T_PARTNER, pid) || {};
  const need = r.passive_condition_link_base_class_define_id || '';
  if (need && need !== 'none' && need !== memberClass) return [];
  const lvl = Math.max(1, Math.min(5, intNum(limit, 0) + 1));
  const rows = [];
  for (const row of partnerPassiveRows(cat).get(r.link_partner_passive_group || '') || []) {
    if (intNum(row.level) !== lvl) continue;
    const cls = String(row.class || '');
    if (cls === '1' || cls === '2') rows.push(row);
  }
  return rows;
}

export function partnerStatRates(cat, rows) {
  const out = {
    atk: { rate_in: 0, rate_out: 0, add_in: 0 },
    def: { rate_in: 0, rate_out: 0, add_in: 0 },
    hp: { rate_in: 0, rate_out: 0, add_in: 0 },
  };
  const nb = partnerNbRows(cat);
  const map = { S_ATK: 'atk', S_DEF: 'def', S_HP: 'hp' };
  for (const row of rows) {
    for (const nid of lst(row.link_nb_eff_id)) {
      const e = nb.get(nid);
      if (!e || e.nb_eff !== 'EFF_STAT_UP_PARTNER') continue;
      const su = cat.row('stat_up_eff@stat_up_eff', e.opt_multiple_link || '') || {};
      for (const stat of lst(su.link_stat_list_id)) {
        const parts = stat.split('_');
        const s = map[`${parts[0]}_${parts[1]}`];
        if (!s) continue;
        const v = num(su.stat_max);
        if (stat.endsWith('_INC_RATE_IN')) out[s].rate_in += v;
        else if (stat.endsWith('_INC_RATE_OUT')) out[s].rate_out += v;
        else if (stat.endsWith('_INC_ADD_IN')) out[s].add_in += v;
      }
    }
  }
  return out;
}

export function partnerInfoList(cat) {
  if (cat.extras._partnerInfoList) return cat.extras._partnerInfoList;
  const pRows = partnerPassiveRows(cat);
  const out = [];
  for (const p of partnerList(cat)) {
    const r = cat.row(T_PARTNER, p.id) || {};
    const card = cat.row('card', p.card) || {};
    const pas = { '1': ['', '', '', '', ''], '2': ['', '', '', '', ''] };
    for (const row of pRows.get(r.link_partner_passive_group || '') || []) {
      const lv = intNum(row.level), cls = row.class;
      if ((cls === '1' || cls === '2') && lv >= 1 && lv <= 5) {
        pas[cls][lv - 1] = cat.text(row.description || '') || '';
      }
    }
    const skill = (card.name ? cat.text(card.name) : null) || p.card;
    out.push({ ...p, skill, skill_cost: intNum(card.cost), passives: pas });
  }
  cat.extras._partnerInfoList = out;
  return out;
}

const BATTLE_PARTNER_EGO_EFFS = new Set([
  'EFF_COLLAPSE_NEED_COUNT_SUBTRACT',
  'EFF_DMG_UP_RATE_PCT_MULTIPLY',
  'EFF_SHIELD_HEAL_UP_RATE_PCT_MULTIPLY',
  'EFF_EARN_STRESS_VALUE_CHANGE_PCT',
  'EFF_BATTLE_MONSTER_EGO_FIELD_PCT_SUBTRACT',
]);

export const T_CORRUPTION = 'savedata_edit_corruption@savedata_edit_corruption';

function cleanInlineMarkup(t) {
  return String(t || '').replace(/\$([^$#]*?)(?:#\d+)?\$/g, '$1').replace(/<[^>]*>/g, '').replace(/\s{2,}/g, ' ').trim();
}

export function corruptionList(cat) {
  if (cat.extras._corruptionList) return cat.extras._corruptionList;
  const rows = cat.rows(T_CORRUPTION).slice().sort(
    (a, b) => intNum(a.sort, 999999) - intNum(b.sort, 999999) || cmpStr(a.id, b.id),
  );
  const nb = allNbRows(cat);
  const bySet = new Map();
  const sets = [];
  for (const r of rows) {
    const id = String(r.id || '').trim();
    if (!id) continue;
    const setKey = String(r.display_set || id).trim();
    const rawName = cat.text(r.name || '') || id;
    const rawDesc = cat.text(r.desc || '') || '';
    const csIds = lst(r.link_cs_id);
    const nbIds = lst(r.link_nb_eff_id);
    const statUp = [];
    for (const nid of nbIds) {
      const e = nb.get(nid);
      if (e && e.nb_eff === 'EFF_STAT_UP_OWNER') {
        const su = cat.row('stat_up_eff@stat_up_eff', e.opt_multiple_link || '') || {};
        for (const sk of lst(su.link_stat_list_id)) {
          const sv = num(su.stat_max, 0);
          if (sk && sv) statUp.push([sk, sv]);
        }
      }
    }
    const kind = statUp.length ? 'stat' : (csIds.length ? 'cs' : 'other');
    const level = intNum(r.display_level, 1);
    const entry = {
      id, set: setKey, level,
      raw_name: rawName, name: cleanInlineMarkup(rawName),
      desc: rawDesc, kind,
      cs_id: csIds[0] || '', cs_ids: csIds, nb_ids: nbIds, stat_up: statUp,
    };
    let grp = bySet.get(setKey);
    if (!grp) {
      const baseRaw = rawName.replace(/\s*Lv\.\s*\d+\s*$/i, '').trim() || rawName;
      grp = { set: setKey, raw_name: baseRaw, name: cleanInlineMarkup(baseRaw), kind, levels: [] };
      bySet.set(setKey, grp);
      sets.push(grp);
    }
    grp.levels.push(entry);
  }
  for (const grp of sets) grp.levels.sort((a, b) => a.level - b.level || cmpStr(a.id, b.id));
  cat.extras._corruptionList = sets;
  return sets;
}

export function corruptionEffects(cat, id) {
  const out = { id: '', name: '', raw_name: '', desc: '', stat_up: [], statuses: [], descs: {}, notes: [], unsupported: [] };
  const cid = String(id || '').trim();
  if (!cid || cid.toLowerCase() === 'none') return out;
  const r = cat.row(T_CORRUPTION, cid);
  if (!r) {
    out.notes.push(`Core of Mutation '${cid}' unknown -- left out`);
    return out;
  }
  const rawName = cat.text(r.name || '') || cid;
  const name = cleanInlineMarkup(rawName);
  const desc = cat.text(r.desc || '') || '';
  const label = `Core of Mutation: ${name}`;
  out.id = cid;
  out.raw_name = rawName;
  out.name = name;
  out.desc = desc;
  const nb = allNbRows(cat);
  for (const nid of lst(r.link_nb_eff_id)) {
    const e = nb.get(nid);
    const kind = e?.nb_eff || '?';
    if (e && kind === 'EFF_STAT_UP_OWNER') {
      const su = cat.row('stat_up_eff@stat_up_eff', e.opt_multiple_link || '') || {};
      const sks = lst(su.link_stat_list_id);
      if (sks.length) {
        for (const sk of sks) out.stat_up.push([sk, num(su.stat_max, 0), label]);
      } else {
        out.unsupported.push([label, `${kind} (${nid})`]);
      }
    } else {
      out.unsupported.push([label, `${kind} (${nid})`]);
    }
  }
  for (const cs of lst(r.link_cs_id)) {
    out.statuses.push([cs, 1, label]);
    if (desc && !(cs in out.descs)) out.descs[cs] = desc;
  }
  return out;
}

export function partnerEgoPassives(cat, members) {
  const pepRows = cat.rows('partner_ego_passive@partner_ego_passive');
  if (!pepRows.length) return [];
  if (!cat.extras._partnerEgoPassiveIdx) {
    const effsByKey = new Map();
    for (const r of cat.rows('partner_ego_passive@partner_ego_passive_eff')) {
      const id = String(r.id || '');
      const m = id.match(/^(.+)_\d+$/);
      const baseKey = m ? m[1] : id;
      let arr = effsByKey.get(baseKey);
      if (!arr) { arr = []; effsByKey.set(baseKey, arr); }
      arr.push(r);
    }
    const nbs = new Map();
    for (const r of cat.rows('partner_ego_passive@nb_eff')) nbs.set(r.id, r);
    cat.extras._partnerEgoPassiveIdx = { effsByKey, nbs };
  }
  const { effsByKey, nbs } = cat.extras._partnerEgoPassiveIdx;
  const lookupEff = (effKey, level) => {
    const arr = effsByKey.get(effKey) || [];
    if (!arr.length) return null;
    const maxLv = Math.max(...arr.map(r => intNum(r.max_level, intNum(r.level, 1))));
    const want = Math.max(1, Math.min(maxLv, level));
    const row = arr.find(r => intNum(r.level, 0) === want) || arr[arr.length - 1];
    const nbIds = lst(row.link_nb_eff_id);
    const nbId = nbIds.length ? nbIds[0] : String(row.link_nb_eff_id || '');
    const nb = nbs.get(nbId);
    if (!nb || !BATTLE_PARTNER_EGO_EFFS.has(nb.nb_eff)) return null;
    return { eff_type: nb.nb_eff, res_id: nb.id, eff_value: num(nb.eff_value, 0) };
  };

  const out = [];
  const teamLevels = new Map();
  for (const m of members || []) {
    const pid = String(m?.partner_id || '');
    if (!pid) continue;
    const p = cat.row(T_PARTNER, pid);
    const key = p?.link_partner_ego_passive_key || '';
    if (!key || key === 'none') continue;
    // Matches live PartnerEgoPassiveUtil.isEgoPassiveJobMatched / buildViewModelList:
    // off-class partners do not contribute Exploration Passives.
    const needCls = String(p?.passive_condition_link_base_class_define_id || '').trim();
    if (needCls && needCls !== 'none') {
      const mCls = String(
        m._class_id
        || (m.char_id != null ? (cat.row(T_COMBATANT, String(m.char_id)) || {}).link_base_class_define_id : '')
        || '',
      ).trim().toLowerCase();
      if (mCls !== needCls.toLowerCase()) continue;
    }
    const lb = intNum(m.partner_limit, 0);
    const bestBySlot = new Map();
    for (const row of pepRows) {
      if (!String(row.id || '').startsWith(key + '_')) continue;
      const reqLb = intNum(row.limit_break, 0);
      if (reqLb > lb) continue;
      const slot = String(row.eff_class || 'SLOT_1');
      const prev = bestBySlot.get(slot);
      if (!prev || reqLb > intNum(prev.limit_break, 0)
        || (reqLb === intNum(prev.limit_break, 0) && intNum(row.level, 0) > intNum(prev.level, 0))) {
        bestBySlot.set(slot, row);
      }
    }
    for (const row of bestBySlot.values()) {
      const ek = String(row.link_partner_ego_passive_eff_key || '');
      const lv = intNum(row.level, 1);
      if (!ek || ek === 'none' || lv <= 0) continue;
      if (String(row.belong_character_eff || 'NO').toUpperCase() === 'YES') {
        const eff = lookupEff(ek, lv);
        if (eff) out.push({ ...eff, linked_type: 'PARTNER_EGO_PASSIVE', owner: m.uid });
      } else {
        teamLevels.set(ek, (teamLevels.get(ek) || 0) + lv);
      }
    }
  }
  for (const [ek, totalLv] of teamLevels) {
    const eff = lookupEff(ek, totalLv);
    if (eff) out.push({ ...eff, linked_type: 'NONE', owner: null });
  }
  return out;
}

export function supportSparks(cat) {
  if (cat.extras._supportSparks) return cat.extras._supportSparks;
  const out = {};
  const effs = new Map();
  for (const r of cat.rows('partner_ego_passive@partner_ego_passive_eff')) effs.set(r.id, r);
  const nbs = new Map();
  for (const r of cat.rows('partner_ego_passive@nb_eff')) nbs.set(r.id, r);
  const passives = cat.rows('partner_ego_passive@partner_ego_passive');
  const infoMap = new Map();
  for (const r of cat.rows(T_SUPPORTER_INFO)) infoMap.set(r.id, r);
  for (const p of cat.rows(T_PARTNER)) {
    if (!isReleasedPartnerRow(cat, p, infoMap)) continue;
    const key = p.link_partner_ego_passive_key || '';
    if (!key || key === 'none') continue;
    const name = partnerName(cat, p.id) || p.id;
    for (const row of passives) {
      if (!row.id.startsWith(key + '_')) continue;
      const ek = row.link_partner_ego_passive_eff_key || '';
      for (const [eid, e] of effs) {
        if (!(eid === ek || eid.startsWith(ek + '_'))) continue;
        const nb = nbs.get(e.link_nb_eff_id || '') || {};
        if (nb.nb_eff !== 'EFF_PARTNER_UNIQUE_SPARK') continue;
        const info = stripGlossary((cat.text(e.description || '') || '')
          .replace(/\^([A-Z0-9_]+)\^/g, (_, tk) => {
            const tr = cat.row('tooltip@tooltip', tk);
            return (tr && tr.title ? cat.text(tr.title) : '') || cat.text(`tooltip@title@${tk}`) || `^${tk}^`;
          })
          .replace(/<br\s*\/?>/gi, ' ')
          .replace(/<[^>]*>/g, ''))
          .replace(/\s+/g, ' ')
          .trim();
        for (const sid of lst(nb.opt_array_multiple_link)) {
          if (!(sid in out)) {
            out[sid] = {
              id: sid, partner: p.id, partner_name: name,
              passive: cat.text(e.name || '') || '', info,
            };
          }
        }
      }
    }
  }
  cat.extras._supportSparks = out;
  return out;
}

// ============================================================================
// domain/fragments.py
// ============================================================================

const T_OPT = 'piece_option@piece_option';
const T_SET = 'piece_set_option@piece_set_option';
const T_VALID = 'piece_valid_setting@piece_valid_setting';
const T_REINF = 'piece_reinforce';
const T_PRESET = 'item_piece_preset@item_piece_preset';
const RARITIES = ['legend', 'rare', 'uncommon'];
const SLOTS = [1, 2, 3, 4, 5, 6];

export const LAYER_KEYS = {
  S_ATK_INC_ADD_OUT: ['atk', 'add_out'], S_DEF_INC_ADD_OUT: ['def', 'add_out'],
  S_HP_INC_ADD_OUT: ['hp', 'add_out'], S_ATK_INC_RATE_OUT: ['atk', 'rate_out'],
  S_DEF_INC_RATE_OUT: ['def', 'rate_out'], S_HP_INC_RATE_OUT: ['hp', 'rate_out'],
};
export const STAT_LABEL = {
  S_ATK_INC_ADD_OUT: 'ATK', S_DEF_INC_ADD_OUT: 'DEF', S_HP_INC_ADD_OUT: 'HP',
  S_ATK_INC_RATE_OUT: 'ATK%', S_DEF_INC_RATE_OUT: 'DEF%', S_HP_INC_RATE_OUT: 'HP%',
  S_CRI_INC_ADD: 'Crit Chance', S_CRI_DMG_RATE_INC_ADD: 'Crit Damage',
  S_CHARGING_POWER_INC_ADD: 'EP Charge', S_ADDI_ATK_DMG_RATE_INC_ADD: 'Extra Attack Dmg',
  S_DOT_ATK_DMG_RATE_INC_ADD: 'DoT Dmg', S_RED_DMG_RATE_INC_ADD: 'Passion Dmg',
  S_GREEN_DMG_RATE_INC_ADD: 'Order Dmg', S_BLUE_DMG_RATE_INC_ADD: 'Justice Dmg',
  S_PURPLE_DMG_RATE_INC_ADD: 'Void Dmg', S_ORANGE_DMG_RATE_INC_ADD: 'Instinct Dmg',
};
export const PCT_KEYS = new Set(
  Object.keys(STAT_LABEL).filter(k => k.includes('RATE') || k === 'S_CRI_INC_ADD' || k === 'S_CHARGING_POWER_INC_ADD')
);

const numsOf = v => lst(v).map(x => num(x));

export function sheetKey(stat) {
  return stat.endsWith('_INC_ADD') ? stat.slice(0, -'_INC_ADD'.length) : stat;
}

export function fragMaxLevel(cat, rarity) {
  const c = (cat.extras._fragMaxLv ||= {});
  if (rarity in c) return c[rarity];
  let n = 0;
  while (cat.row(T_REINF, `reinforce_${rarity}_${n + 1}`)) n++;
  c[rarity] = n;
  return n;
}

export function fragStartSubs(cat, rarity) {
  const c = (cat.extras._fragStartSubs ||= {});
  if (rarity in c) return c[rarity];
  const want = 'RARITY_' + rarity.toUpperCase();
  let n = null;
  for (const r of cat.rows('item_piece@item_piece')) {
    if ((cat.row('item', r.id) || {}).rarity === want) {
      n = 0;
      for (let i = 1; i < 10; i++) {
        const v = r[`fix_${i}_link_piece_option_group`];
        if (v !== undefined && v !== null && v !== '' && v !== 'none') n++;
      }
      break;
    }
  }
  c[rarity] = n !== null ? n : Math.max(0, fragMaxLevel(cat, rarity) - 2);
  return c[rarity];
}

function mainOptions(cat, slot) {
  const out = [];
  for (const r of cat.rows(T_OPT)) {
    if (r.group !== `main_piece_${slot}`) continue;
    const base = {}, per_level = {};
    for (const k of RARITIES) {
      const bv = numsOf(r[`${k}_value`]);
      const pv = numsOf(r[`${k}_reinforce_value`]);
      base[k] = bv.length ? bv[0] : 0;
      per_level[k] = pv.length ? pv[0] : 0;
    }
    out.push({
      stat: r.link_stat_list_id,
      label: STAT_LABEL[r.link_stat_list_id] || r.link_stat_list_id,
      base, per_level,
    });
  }
  return out;
}

function subOptions(cat) {
  const out = [];
  for (const r of cat.rows(T_OPT)) {
    if (r.group !== 'random_option') continue;
    const rolls = {}, ups = {};
    for (const k of RARITIES) {
      rolls[k] = numsOf(r[`${k}_value`]);
      ups[k] = numsOf(r[`${k}_reinforce_value`]);
    }
    out.push({
      stat: r.link_stat_list_id,
      label: STAT_LABEL[r.link_stat_list_id] || r.link_stat_list_id,
      rolls, ups, weight: num(r.ratio),
    });
  }
  return out;
}

function snap(v, allowed) {
  if (!allowed || !allowed.length) return v;
  let best = allowed[0], bestD = Math.abs(best - v);
  for (let i = 1; i < allowed.length; i++) {
    const a = allowed[i], d = Math.abs(a - v);
    if (d < bestD || (d === bestD && a > best)) { best = a; bestD = d; }
  }
  return best;
}

export function fragSetList(cat) {
  if (cat.extras._fragSetList) return cat.extras._fragSetList;
  const out = [];
  for (const r of cat.rows(T_SET)) {
    if (intNum(r.order, -1) < 1) continue;
    const tiers = [];
    for (const n of [2, 4, 6]) {
      const t = r[`set${n}_type`] || 'none';
      if (!t || t === 'none' || num(r[`set${n}_value`], -1) < 0) continue;
      tiers.push({
        pieces: n, type: t, link: r[`set${n}_option_multiple_link`] || '',
        value: num(r[`set${n}_value`]),
        text: cat.text(r[`set${n}_description`] || '') || '',
      });
    }
    out.push({
      id: r.id, order: intNum(r.order),
      name: cat.text(r.name || '') || r.id,
      icon: r.set_icon || '', tiers,
    });
  }
  out.sort((a, b) => a.order - b.order);
  cat.extras._fragSetList = out;
  return out;
}

export function fragCharSetting(cat, charId) {
  const r = cat.row(T_VALID, `piece_valid_setting_${charId}`) || {};
  const mains = {};
  for (const s of [4, 5, 6]) mains[s] = lst(r[`valid_option_piece_${s}_link_stat_list_id`]);
  const sets = [];
  for (const i of [1, 2, 3]) {
    const a = lst(r[`piece_preset_${i}_link_piece_set_option_id`]);
    if (a.length) sets.push(a);
  }
  return { subs: lst(r.valid_option_list_link_stat_list_id), mains, sets };
}

export function fragmentCatalog(cat, charId = null) {
  const mains = {};
  for (const s of SLOTS) mains[s] = mainOptions(cat, s);
  return {
    rarities: RARITIES.map(k => ({ id: k, max_level: fragMaxLevel(cat, k), start_subs: fragStartSubs(cat, k) })),
    mains, subs: subOptions(cat), sets: fragSetList(cat),
    labels: STAT_LABEL, pct: Array.from(PCT_KEYS).sort(),
    setting: charId ? fragCharSetting(cat, charId) : null,
  };
}

export function fragmentPreset(cat, charId, rarity = 'legend') {
  const code = { legend: 'l', rare: 'r', uncommon: 'u', common: 'c' }[rarity];
  if (!code) return [];
  const opts = new Map();
  for (const r of cat.rows(T_OPT)) opts.set(r.id, r);
  const out = [];
  for (const slot of SLOTS) {
    const p = cat.row(T_PRESET, `piece_preset_${charId}_${code}_${slot}`);
    if (!p) continue;
    const item = cat.row('item_piece@item_piece', p.link_item_id || '') || {};
    const main = opts.get(p.main_link_piece_option_id || '');
    if (!main) continue;
    const subs = [];
    let level = 0;
    for (const i of [1, 2, 3, 4]) {
      const o = opts.get(p[`sub${i}_link_piece_option_id`] || '');
      if (!o) continue;
      const reinf = intNum(p[`sub${i}_reinforce`]);
      const fv = numsOf(o[`${rarity}_value`]);
      const uv = numsOf(o[`${rarity}_reinforce_value`]);
      const first = fv.length ? Math.max(...fv) : 0;
      const up = uv.length ? Math.max(...uv) : 0;
      const rolls = [first];
      for (let k = 0; k < reinf; k++) rolls.push(up);
      subs.push({ stat: o.link_stat_list_id, rolls, value: round4(first + reinf * up) });
      level += reinf;
    }
    const start = fragStartSubs(cat, rarity);
    level = Math.min(fragMaxLevel(cat, rarity), level + Math.max(0, subs.length - start));
    out.push({
      slot, set: item.link_piece_set_option_id || '', rarity, level,
      main: main.link_stat_list_id, subs,
    });
  }
  return out;
}

export function fragmentStats(cat, frags) {
  const res = {
    layers: { atk: { rate_out: 0, add_out: 0 }, def: { rate_out: 0, add_out: 0 }, hp: { rate_out: 0, add_out: 0 } },
    sheet: {}, statuses: [], unsupported: [], notes: [], sets: {}, lines: [],
  };
  if (!frags || !frags.length) return res;
  const seen = new Set();
  const mains = {};
  for (const s of SLOTS) {
    const m = new Map();
    for (const o of mainOptions(cat, s)) m.set(o.stat, o);
    mains[s] = m;
  }
  const subs = new Map();
  for (const o of subOptions(cat)) subs.set(o.stat, o);

  const put = (stat, v, why) => {
    if (stat in LAYER_KEYS) {
      const [s, layer] = LAYER_KEYS[stat];
      res.layers[s][layer] += v;
    } else {
      const k = sheetKey(stat);
      res.sheet[k] = (res.sheet[k] || 0) + v;
    }
    res.lines.push([why, stat, v]);
  };

  for (const f of frags) {
    const slot = intNum(f?.slot);
    if (!SLOTS.includes(slot) || seen.has(slot)) {
      res.notes.push(`fragment slot '${f?.slot}' ignored (needs a free slot 1-6)`);
      continue;
    }
    seen.add(slot);
    if (f.preset) {
      put(String(f.main || ''), num(f.main_value), `fragment ${slot} main`);
      for (const sub of (f.subs || []).slice(0, 4)) {
        put(String(sub.stat || ''), num(sub.value), `fragment ${slot} sub`);
      }
      if (f.set) res.sets[String(f.set)] = (res.sets[String(f.set)] || 0) + 1;
      continue;
    }
    let rarity = String(f.rarity || 'legend').toLowerCase().replace('rarity_', '');
    if (!RARITIES.includes(rarity)) {
      res.notes.push(`slot ${slot}: rarity '${rarity}' unknown -> legend`);
      rarity = 'legend';
    }
    const cap = fragMaxLevel(cat, rarity);
    const level = Math.max(0, Math.min(cap, intNum(f.level, cap)));
    let mopt = mains[slot].get(String(f.main || ''));
    if (!mopt) {
      mopt = mains[slot].values().next().value;
      res.notes.push(`slot ${slot}: main '${f.main}' not allowed here -> ${mopt.stat}`);
    }
    put(mopt.stat, round4(mopt.base[rarity] + mopt.per_level[rarity] * level), `fragment ${slot} main`);
    const okSubs = [], seenStats = new Set();
    for (const sub of (f.subs || []).slice(0, 4)) {
      const st = String(sub.stat || '');
      const o = subs.get(st);
      if (!o || st === mopt.stat || seenStats.has(st)) {
        res.notes.push(`slot ${slot}: substat '${st}' not possible -> ignored`);
        continue;
      }
      seenStats.add(st);
      okSubs.push([sub, o, st]);
    }
    let left = level - Math.max(0, okSubs.length - fragStartSubs(cat, rarity));
    if (left < 0) {
      res.notes.push(`slot ${slot}: ${okSubs.length} substats need level ${level - left} (Lv ${level})`);
      left = 0;
    }
    let upsTotal = 0;
    for (const [sub, o, st] of okSubs) {
      const lab = STAT_LABEL[st] || st;
      let v;
      if (Array.isArray(sub.rolls) && sub.rolls.length) {
        const rolls = sub.rolls.map(x => num(x));
        const first = snap(rolls[0], o.rolls[rarity]);
        let ups = rolls.slice(1).map(x => snap(x, o.ups[rarity]));
        if (first !== rolls[0] || ups.some((u, i) => u !== rolls[i + 1])) {
          res.notes.push(`slot ${slot}: ${lab} roll(s) snapped to valid game roll list`);
        }
        if (ups.length > left) {
          res.notes.push(`slot ${slot}: ${lab} has ${ups.length} upgrade roll(s) but only ${left} upgrade(s) left at Lv ${level} -> extra rolls dropped`);
          ups = ups.slice(0, left);
        }
        left -= ups.length;
        upsTotal += ups.length;
        v = round4(first + ups.reduce((a, b) => a + b, 0));
      } else {
        v = num(sub.value);
        const topR = o.rolls[rarity].length ? Math.max(...o.rolls[rarity]) : 0;
        const topU = o.ups[rarity].length ? Math.max(...o.ups[rarity]) : 0;
        const top = topR + level * topU;
        if (v < 0 || v > top + 1e-6) {
          res.notes.push(`slot ${slot}: ${lab} ${fmtG(v)} outside 0..${fmtG(top)} -> clamped`);
          v = Math.max(0, Math.min(v, top));
        }
        left = 0;
      }
      put(st, v, `fragment ${slot} sub`);
    }
    if (upsTotal && okSubs.length < 4) {
      res.notes.push(`slot ${slot}: upgrade rolls into existing substats while it has only ${okSubs.length}`);
    }
    if (left > 0 && okSubs.some(([s]) => Array.isArray(s.rolls))) {
      res.notes.push(`slot ${slot}: ${left} upgrade(s) of Lv ${level} not given to a substat yet`);
    }
    const sid = String(f.set || '');
    if (sid) res.sets[sid] = (res.sets[sid] || 0) + 1;
  }

  const nbAll = allNbRows(cat);
  for (const [sid, count] of Object.entries(res.sets)) {
    const r = cat.row(T_SET, sid);
    if (!r) { res.notes.push(`set '${sid}' unknown`); continue; }
    const name = cat.text(r.name || '') || sid;
    for (const n of [2, 4, 6]) {
      const t = r[`set${n}_type`] || 'none';
      if (count < n || !t || t === 'none' || num(r[`set${n}_value`], -1) < 0) continue;
      const link = r[`set${n}_option_multiple_link`] || '';
      const val = num(r[`set${n}_value`]);
      if (t === 'SET_TYPE_STAT') {
        put(link, val, `${name} ${n}-set`);
      } else if (t === 'SET_TYPE_CS') {
        res.statuses.push([link, intNum(val) || 1, `${name} ${n}-set`]);
      } else if (t === 'SET_TYPE_NB_EFF' && ((nbAll.get(link)?.nb_eff || '') in NB_RUN_ONLY)) {
        res.notes.push(`${name} ${n}-set: ${NB_RUN_ONLY[nbAll.get(link).nb_eff]} is a run reward (set it in the deck builder)`);
      } else {
        res.unsupported.push(`${name} ${n}-set: ${t} ${link} (non-battle effect)`);
      }
    }
  }
  return res;
}

// ============================================================================
// domain/potentials.py
// ============================================================================

const T_NODE = 'potential_node@potential_node';
const T_EFF = 'potential_node@potential_node_effect';
const T_DEFINE = 'potential_node_type_define@potential_node_type_define';
const T_LIMIT = 'combatant_limit_break';

export const REINFORCE = {
  NODE_REINFORCE_CARD_START: ['SORT_START'],
  NODE_REINFORCE_CARD_UNIQUE: ['SORT_UNIQUE'],
  NODE_REINFORCE_CARD_NEUTRAL: ['SORT_NEUTRAL', 'SORT_MONSTER_UNIQUE'],
};
export const CHAOS_ONLY = {
  NODE_FIRST_SPARK_CARD_SELECT_UNLOCK: 'Chaos run: pick a starting Epiphany card',
  NODE_FIRST_SPARK_R_CARD_GET_UNLOCK: 'Chaos run: start with a random Epiphany card',
  NODE_R_SPARK_PCT_ADD: 'Chaos run: Epiphany chance',
  NODE_R_SPARK_GOD_ADD: 'Chaos run: Divine Epiphany chance',
  NODE_CARD_R_SPARK_UNLOCK: 'Chaos run: unlocks an Epiphany option',
};

function potRows(cat, cid) {
  const c = (cat.extras._potRows ||= new Map());
  if (!c.has(cid)) {
    c.set(cid, cat.rows(T_NODE, { link_char_combatant_id: cid }).filter(r => String(r.id || '').length === cid.length + 4));
  }
  return c.get(cid);
}

function potByNum(cat, cid) {
  const out = new Map();
  for (const r of potRows(cat, cid)) {
    let m = out.get(r.node_num);
    if (!m) { m = new Map(); out.set(r.node_num, m); }
    m.set(intNum(r.node_level, 0), r);
  }
  return out;
}

function colbr(n) {
  const idx = String(n).indexOf('_');
  if (idx < 0) return [intNum(n), 0];
  return [intNum(n.slice(0, idx)), intNum(n.slice(idx + 1))];
}

function cmpColbr(a, b) {
  const [ac, ab] = colbr(a);
  const [bc, bb] = colbr(b);
  return ac - bc || ab - bb;
}

function potRowEffects(cat, row) {
  return lst(row.link_potential_node_effect_id).map(x => cat.row(T_EFF, x)).filter(Boolean);
}

export function limitAdds(cat, cid, limit) {
  const crow = cat.row(T_COMBATANT, cid) || {};
  const grp = crow.link_combatant_limit_break_group || `limit_${cid}`;
  const out = {};
  for (const lb of cat.rows(T_LIMIT, { group: grp })) {
    const lvl = intNum(lb.break_level, 0);
    if (lvl < 1 || lvl > limit || lb.break_type !== 'BREAK_TYPE_POTENTIAL_LEVEL_UP') continue;
    const vals = lst(lb.break_value).map(v => intNum(v, 0));
    const add = vals.length ? vals[0] : 0;
    for (const n of lst(lb.potential_node_num)) out[n] = (out[n] || 0) + add;
  }
  return out;
}

export function potentialDesc(cat, row) {
  const t = cat.text(row.desc || '') || '';
  const vals = potRowEffects(cat, row).map(e => e.value);
  return t.replace(/\{(\d+)\}/g, (m, g) => {
    const i = Number(g);
    const v = i < vals.length ? vals[i] : null;
    return (v !== null && v !== undefined && v !== '' && v !== '-1') ? fmtG(num(v)) : m;
  });
}

export function potentialTree(cat, cid) {
  const s = String(cid);
  const byNum = potByNum(cat, s);
  const keys = Array.from(byNum.keys()).sort(cmpColbr);
  const nodes = [];
  for (const n of keys) {
    const lv = byNum.get(n);
    const first = lv.get(1) || lv.values().next().value;
    const mx = intNum(first.max_level, 1);
    const d = cat.row(T_DEFINE, first.link_potential_node_type_define_id || '') || {};
    const effs = potRowEffects(cat, first);
    const kinds = Array.from(new Set(effs.map(e => e.node_type || ''))).sort();
    const [col, br] = colbr(n);
    const levels = Array.from(lv.entries()).sort((a, b) => a[0] - b[0]).map(([k, r]) => ({
      level: k, id: r.id, asc: intNum(r.unlock_combatant_ascend, 1),
      desc: potentialDesc(cat, r), buyable: k <= mx,
    }));
    nodes.push({
      num: n, col, branch: br, max_level: mx,
      shape: first.node_shape_type || '',
      define: first.link_potential_node_type_define_id || '',
      icon: d.icon || '',
      title: cat.text(d.sub_title || '') || cat.text(d.main_title || ''),
      main: cat.text(d.main_title || ''),
      sub: cat.text(d.sub_title || ''),
      kinds,
      chaos_only: kinds.length > 0 && kinds.every(k => k in CHAOS_ONLY),
      levels,
    });
  }
  return { char_id: s, nodes };
}

export function potentialValidate(cat, cid, levels, ascend, { strict = false } = {}) {
  const s = String(cid);
  const nums = potByNum(cat, s);
  const want = {};
  for (const [k, v] of Object.entries(levels || {})) {
    const iv = intNum(v, 0);
    if (iv > 0) want[String(k)] = iv;
  }
  const ok = {};
  const notes = [];
  const kept = strict ? '' : ' -- kept (sandbox: rules only warn)';
  for (const n of Object.keys(want).sort(cmpColbr)) {
    if (!nums.has(n)) {
      notes.push(`potential ${n}: no such node for this character`);
      continue;
    }
    const lv = nums.get(n);
    const mx = intNum(lv.get(1)?.max_level, 1);
    const lim = Math.min(want[n], mx);
    if (lim < want[n]) {
      notes.push(`potential ${n}: Lv ${want[n]} > max ${mx} (higher levels only come from Ego Manifestation)`);
    }
    let top = 0;
    for (let k = 1; k <= lim; k++) {
      const r = lv.get(k);
      if (!r) break;
      const need = intNum(r.unlock_combatant_ascend, 1);
      if (ascend < need) {
        notes.push(`potential ${n}: Lv ${k} needs ascension ${need} (character has ${ascend})${kept}`);
        if (strict) break;
      }
      top = k;
    }
    const [c, b] = colbr(n);
    if (top && n !== '1_0' && !(ok[`${c}_${b - 1}`] || ok[`${c - 1}_${b}`])) {
      notes.push(`potential ${n}: needs node ${c}_${b - 1} or ${c - 1}_${b} first${kept}`);
      if (strict) top = 0;
    }
    if (top) ok[n] = top;
  }
  return [ok, notes];
}

export function potentialActive(cat, cid, bought, limit) {
  const s = String(cid);
  const nums = potByNum(cat, s);
  const adds = limitAdds(cat, s, limit);
  const all = Array.from(new Set([...Object.keys(bought || {}), ...Object.keys(adds)])).sort(cmpColbr);
  const out = [], notes = [];
  for (const n of all) {
    const lv = (bought?.[n] || 0) + (adds[n] || 0);
    const r = nums.get(n)?.get(lv);
    if (!r) {
      if (lv) notes.push(`potential ${n}: no Lv ${lv} row (bought ${bought?.[n] || 0} + Ego ${adds[n] || 0})`);
      continue;
    }
    out.push(r);
  }
  return [out, notes];
}

function potCheck(eff, status) {
  const key = eff.check_link_stat_list_id || '';
  if (!key || key === 'none') return 0;
  if (!(key in status) || status[key] === null || status[key] === undefined) return null;
  const s = status[key];
  const thr = num(eff.stat_check_threshold, 0);
  if (s < thr) return null;
  return String(eff.stat_check_use_excess || '').toUpperCase() === 'TRUE' ? s - thr : s;
}

export function potentialEffects(cat, cid, rows) {
  const res = {
    stat: {}, reinforce: {}, another: [], skill: [], cs: [],
    rspark_cards: [], chaos: [], unknown: [], stress_dec: 0,
  };
  for (const r of rows) {
    for (const e of potRowEffects(cat, r)) {
      const k = e.node_type || '';
      if (k === 'NODE_STAT_ADD') {
        const st = e.link_stat_list_id || '';
        res.stat[st] = (res.stat[st] || 0) + num(e.value);
      } else if (k in REINFORCE) {
        for (const so of REINFORCE[k]) res.reinforce[so] = (res.reinforce[so] || 0) + num(e.value);
      } else if (k === 'NODE_STAT_ADD_ANOTHER_STAT') {
        res.another.push(e);
      } else if (k === 'NODE_STAT_ADD_SKILL_EFF_VALUE') {
        res.skill.push(e);
      } else if (k === 'NODE_CS_ADD') {
        res.cs.push(e);
      } else if (k === 'NODE_STRESS_GET_DECREASE_PCT') {
        res.stress_dec += num(e.value);
      } else if (k === 'NODE_CARD_R_SPARK') {
        res.rspark_cards.push(...lst(e.link_card_id));
      } else if (k in CHAOS_ONLY) {
        res.chaos.push([r.node_num, CHAOS_ONLY[k]]);
      } else {
        res.unknown.push([r.node_num, k]);
      }
    }
  }
  return res;
}

export function anotherStat(effs, status) {
  const out = {};
  for (const e of effs) {
    const x = potCheck(e, status);
    if (x === null) continue;
    const add = Math.min(x * (num(e.value) * 0.01), num(e.stat_add_limit));
    const k = e.link_stat_list_id || '';
    out[k] = (out[k] || 0) + add;
  }
  return out;
}

export function skillEvAdd(effs, status, rnd = gameRound) {
  const out = {};
  for (const e of effs) {
    const x = potCheck(e, status);
    if (x === null) continue;
    const add = Math.min(rnd(x * (num(e.value) * 0.01)), num(e.stat_add_limit));
    for (const sid of lst(e.link_skill_eff_id)) out[sid] = (out[sid] || 0) + add;
  }
  return out;
}

export function csAdds(effs, status) {
  const out = [];
  for (const e of effs) {
    if (potCheck(e, status) === null) continue;
    const cs = e.link_cs_id || '';
    if (cs && cs !== 'none') out.push([cs, intNum(e.value, 1), e.id || '']);
  }
  return out;
}

export function maxPotentialLevels(cat, cid, ascend) {
  const want = {};
  for (const [n, lv] of potByNum(cat, String(cid))) {
    const mx = intNum(lv.get(1)?.max_level, 1);
    let best = 0;
    for (const [k, r] of lv) {
      if (k <= mx && intNum(r.unlock_combatant_ascend, 1) <= ascend && k > best) best = k;
    }
    want[n] = best;
  }
  return potentialValidate(cat, cid, want, ascend, { strict: true })[0];
}
