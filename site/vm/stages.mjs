// Game rounding math, monster HP scaling, and stage metadata resolver
// (1,541+ story, simulation, challenge, and custom stages).

import { num, intNum, cmpStr, round2 } from './catalog.mjs?v=0.5.0';
import {
  applyKeyword,
  encounterFights,
  forcedKeywordsForWave,
  MonsterGroupPicker,
  T_KW,
  fmtG, rawList,
} from './domain_core.mjs?v=0.5.0';

const EPS = 1e-8;
export function gFloor(x) { return Math.floor(x + EPS); }
function gCeil(x) { return Math.ceil(x - EPS); }
export function gRound(x) { return Math.floor(x + EPS + 0.5); }

function monsterMaxHp(baseHp, {
  hpPctMin, hpPctMax,
  stagePsHpRevise = null, defaultPsHpRevise = null,
  psOffset = null, stepMode = true, rand01 = null,
  encounterHpPct = 0, monsterStatPct = 100, nerfPct = null,
}) {
  let hp = baseHp * (1 + encounterHpPct / 100);
  if (stagePsHpRevise !== null && defaultPsHpRevise) {
    let r = stagePsHpRevise / defaultPsHpRevise;
    if (psOffset !== null && psOffset !== undefined) r *= psOffset;
    hp *= r;
  }
  const pct = stepMode ? (hpPctMin + hpPctMax) / 2 : hpPctMin + rand01 * (hpPctMax - hpPctMin);
  let out = gRound(hp * pct / 100 * monsterStatPct / 100);
  if (hpPctMax === -1) out = Math.trunc(hpPctMin);
  if (nerfPct !== null && nerfPct !== undefined) out = gRound(out * nerfPct / 100);
  return out;
}

const T_NODE = 'story_map(battle)@story_map_node';
export const T_SIM = 'story_map_simulation';
export const T_TIER = 'tier_monster_stat';
const T_MON_STAT = 'mon_stat';
export const T_WAVE = 'wave_mode_stage_component';
const T_BATTLE = 'battle@battle';
const T_BATTLE_STORY = 'battle(story)@battle';
const T_MONSTER = 'monster';
const T_PS = 'powerstep_define';
const N_SLOTS = 5;
export const T_SIM_LIST = 'simulation_content_define@simulation_content_list';
export const T_SIM_DEF = 'simulation_content_define@simulation_content_define';
export const T_SIM_CAT = 'simulation_content_define@simulation_content_category';
export const T_BOSS = 'boss_mode_stage_component';
const T_WORLD = 'world_level_battle_stat_revise';
export const T_CONTENTS = [
  'story_map_contents@story_map_contents',
  'story_map_contents(story)@story_map_contents',
  'story_map_contents(trauma)@story_map_contents',
];

export const SIM_PREFIX = 'sim:';
export const SSIM_PREFIX = 'ssim:';
const CU_PREFIX = 'cu:';
export const SE_PREFIX = 'se:';
export const SC_PREFIX = 'sc:';
export const TW_PREFIX = 'tw:';
export const HS_PREFIX = 'hs:';
export const EA_PREFIX = 'ea:';
export const TR_PREFIX = 'tr:';
export const EM_PREFIX = 'em:';
export const FSO_PREFIX = 'fso:';
export const ND_PREFIX = 'nd:';
export const GR_PREFIX = 'gr:';
export const GH_PREFIX = 'gh:';
const CHALLENGE_PREFIXES = [
  TW_PREFIX, HS_PREFIX, EA_PREFIX, TR_PREFIX, EM_PREFIX, FSO_PREFIX, ND_PREFIX, GR_PREFIX, GH_PREFIX,
];

export const T_GR_DEF = 'disaster_boss_rank_define@disaster_boss_rank_define';
export const T_GR_LIST = 'disaster_boss_rank_list@disaster_boss_rank_list';
export const T_GH_DEF = 'disaster_boss_rank_hunt_define@disaster_boss_rank_hunt_define';
export const T_GH_LIST = 'disaster_boss_rank_hunt_list@disaster_boss_rank_hunt_list';
const T_DISASTER_META = 'disaster_constant_meta';
export const T_ND_SEASON = 'disaster_season@disaster_season';
export const T_ND_DEF = 'disaster_boss_penalty_define@disaster_boss_penalty_define';
export const T_ND_LIST = 'disaster_boss_penalty_list@disaster_boss_penalty_list';
const T_ND_EFF = 'penalty_eff@penalty_eff';
export const T_FSO_LIST = 'remnants_boss_penalty_list@remnants_boss_penalty_list';
export const T_FSO_DEF = 'remnants_boss_penalty_define@remnants_boss_penalty_define';
const T_RANK_BUFF = 'rank_buff_eff@rank_buff_eff';
export const T_TOWER = 'tower_stage_list@tower_stage_list';
export const T_TOWER_DEF = 'tower_define@tower_define';
const T_TOWER_EFF = 'tower_eff@tower_eff';
export const T_HYPER = 'hyperspace_content_define@hyperspace_content_list';
export const T_HYPER_SEASON = 'hyperspace_content_define@hyperspace_content_season';
export const T_ARENA = 'event_arena@event_arena';
export const T_ARENA_TOUR = 'event_arena@event_arena_main_tournament';
export const T_ARENA_MAIN = 'event_arena@event_arena_main_battle';
export const T_ARENA_SUB = 'event_arena@event_arena_sub_battle';
export const T_TRIAL = 'event_combatant_trial@event_combatant_trial_slot';
export const T_EVM = 'event_mission@event_mission_battle';

const CU_MAX_WAVES = 10;
const CU_MAX_ENEMIES = 5;
export const CU_DEFAULT_BG = 'b_earth_outdoor_1';
const CU_EGOS = ['RED', 'GREEN', 'BLUE', 'ORANGE', 'PURPLE'];

export const EGO_RES = {
  RED: 'RED', EGO_LOVE: 'RED',
  GREEN: 'GREEN', EGO_NORMS: 'GREEN',
  BLUE: 'BLUE', EGO_NARCISSISM: 'BLUE',
  ORANGE: 'ORANGE', EGO_INSTINCT: 'ORANGE',
  PURPLE: 'PURPLE', EGO_CREED: 'PURPLE',
};

const TAG_RE = /<[^>]*>/g;
const WS_RE = /\s+/g;
const RES_EV_RE = /#result_ev_(\d+)#/g;
const BIG_GRADES = new Set(['GRADE_BOSS', 'GRADE_GIANT', 'GRADE_MULTI_HP']);

class StageError extends Error {
  constructor(msg) { super(msg); this.name = 'StageError'; }
}

export function isChallengeKey(key) {
  return CHALLENGE_PREFIXES.some(p => key.startsWith(p));
}

function need(cat, table, rid) {
  const r = cat.row(table, String(rid));
  if (!r) throw new StageError(`missing ${table} row '${rid}'`);
  return r;
}

function plainTxt(cat, key) {
  const t = cat.text(key || '') || '';
  return t.replaceAll('$', '').replace(TAG_RE, '').replace(WS_RE, ' ').trim();
}

export function templateId(cat, bid) {
  if (!cat.extras._tplMap) {
    const m = new Map();
    for (const r of cat.rows('battle_template_change@battle_template_change')) {
      for (let i = 1; i <= 15; i++) {
        const b = r[`battle_${i}_link_battle_id`];
        if (b && b !== 'none' && !m.has(b)) m.set(b, r.id);
      }
    }
    cat.extras._tplMap = m;
  }
  return cat.extras._tplMap.get(bid) || bid;
}

export function battleRow(cat, battleId) {
  if (!battleId) return null;
  let cache = cat.extras._battleRowCache;
  if (!cache) cache = cat.extras._battleRowCache = new Map();
  if (cache.has(battleId)) return cache.get(battleId);
  let r = cat.row(T_BATTLE, battleId) || cat.row(T_BATTLE_STORY, battleId);
  if (!r) {
    let extra = cat.extras._battleExtraTables;
    if (!extra) {
      extra = cat.tableNames('battle(*)@battle').filter(t => t !== T_BATTLE_STORY);
      cat.extras._battleExtraTables = extra;
    }
    for (let i = 0; i < extra.length; i++) {
      r = cat.row(extra[i], battleId);
      if (r) break;
    }
  }
  cache.set(battleId, r || null);
  return r || null;
}

function monsterStats(cat, monsterId, slot, {
  ps, stat, psOffset = null, stepMode = true, offRaw = undefined,
  revise = [1, 1, 1], keyword = null,
}) {
  const off = psOffset;
  const oRaw = offRaw === undefined ? psOffset : offRaw;
  const m = need(cat, T_MONSTER, monsterId);
  const dps = intNum(m.default_powerstep);
  const psRow = need(cat, T_PS, ps || dps);
  const dpsRow = need(cat, T_PS, dps);
  let hp = monsterMaxHp(num(stat.stat_hp), {
    hpPctMin: num(m.stat_max_hp_pct_min),
    hpPctMax: num(m.stat_max_hp_pct_max),
    stagePsHpRevise: num(psRow.hp_revise),
    defaultPsHpRevise: num(dpsRow.hp_revise),
    psOffset: off,
    stepMode,
  });
  const offMul = off !== null && off !== undefined ? off : 1;
  const ratio = num(psRow.dmg_revise) / num(dpsRow.dmg_revise) * offMul;
  const sDps = num(dpsRow.shield_revise, 0);
  const cDps = num(dpsRow.cure_revise, 0);
  const shieldRatio = sDps ? (num(psRow.shield_revise, 0) / sDps * offMul) : ratio;
  const cureRatio = cDps ? (num(psRow.cure_revise, 0) / cDps * offMul) : ratio;
  let atk = num(stat.stat_atk) * num(m.stat_atk_pct) / 100;
  let dfn = num(stat.stat_def) * num(m.stat_def_pct) / 100;

  const kwIds = [], kwCs = [], kwTrs = [];
  const kwList = Array.isArray(keyword) ? keyword : [keyword];
  for (const k of kwList) {
    const applied = applyKeyword(cat, m, k, hp, atk, dfn);
    hp = applied.hp; atk = applied.atk; dfn = applied.dfn;
    if (applied.id) {
      kwIds.push(applied.id);
      kwCs.push(...applied.cs);
      if (applied.trace) kwTrs.push(applied.trace);
    }
  }
  const [rh, ra, rd] = revise;
  const hasRev = (rh !== 1 || ra !== 1 || rd !== 1);
  if (kwIds.length && !hasRev) hp = Math.max(1, gCeil(hp));
  if (hasRev) {
    hp = Math.max(1, gCeil(hp * rh));
    atk *= ra;
    dfn *= rd;
  }
  const trace = [
    `mon_stat ${stat.id}: hp ${stat.stat_hp} atk ${stat.stat_atk} def ${stat.stat_def}`,
    `monster ${m.id}: hp% ${m.stat_max_hp_pct_min}..${m.stat_max_hp_pct_max}, atk% ${m.stat_atk_pct}, default ps ${dps} (revise ${dpsRow.hp_revise})`,
    `battle ps ${ps} (revise ${psRow.hp_revise}), slot${slot} ps_offset ${oRaw}`,
  ];
  if (kwTrs.length) trace.push(kwTrs.join('; '));
  if (hasRev) trace.push(`stat revise hp x${fmtG(rh)} atk x${fmtG(ra)} def x${fmtG(rd)}`);
  return {
    slot, monster_id: m.id, hp, atk, defense: dfn,
    dmg_decrease_rate: num(stat.dmg_decrease_rate),
    ps, default_ps: dps, ps_offset: off,
    dmg_coeff_ratio: ratio, shield_coeff_ratio: shieldRatio, cure_coeff_ratio: cureRatio,
    trace, phase: 1, keywords: kwIds, kw_cs: kwCs,
  };
}

function monstersInBattle(cat, battleId, {
  ps, stat, stepMode = true, revise = [1, 1, 1], keywords = null, seed = 1,
}) {
  const kws = keywords ? Array.from(keywords) : [];
  const b = battleRow(cat, battleId);
  if (!b) throw new StageError(`battle '${battleId}' not in ${T_BATTLE} / ${T_BATTLE_STORY}`);
  need(cat, T_PS, ps);
  const wave = { battle_id: battleId, ps, monsters: [], unsupported_slots: [], revise: [...revise], slot_battle: null };
  const grp = new MonsterGroupPicker(cat, battleId, seed);
  for (let i = 0; i < N_SLOTS; i++) {
    const typ = b[`slot${i}_type`] || 'none';
    if (!typ || typ === 'none') continue;
    const link = b[`slot${i}_monster_multiple_link`];
    if (typ === 'BATTLE_SLOT_TYPE_ID' && (!link || link === 'none')) continue;
    if (typ === 'BATTLE_SLOT_TYPE_GROUP') {
      const g = grp.pick(link, b[`slot${i}_ps_offset_value`]);
      if (!g) {
        wave.unsupported_slots.push(`slot${i}: group ${link} not in battle_monster_list`);
        continue;
      }
      const ms = monsterStats(cat, g.monster_id, i, {
        ps, stat, psOffset: g.ps_offset, stepMode, offRaw: g.ps_offset,
        revise, keyword: i < kws.length ? kws[i] : null,
      });
      ms.phase = g.phase;
      ms.trace.push(`group ${link}: weights [${g.weights.join(', ')}] -> ${g.monster_id} phase ${g.phase}`);
      wave.monsters.push(ms);
      continue;
    }
    if (typ !== 'BATTLE_SLOT_TYPE_ID') {
      wave.unsupported_slots.push(`slot${i}: ${typ} ${link}`);
      continue;
    }
    const offRaw = b[`slot${i}_ps_offset_value`];
    const off = (offRaw !== undefined && offRaw !== null && offRaw !== '' && offRaw !== 'none') ? num(offRaw) : null;
    wave.monsters.push(monsterStats(cat, link, i, {
      ps, stat, psOffset: off, stepMode, offRaw, revise, keyword: i < kws.length ? kws[i] : null,
    }));
  }
  return wave;
}

function stageEgoOf(v) {
  return (!v || v === 'none' || v === 'NONE') ? null : v;
}

function pctAt(v, i) {
  const xs = rawList(v || '');
  if (i >= xs.length) return 1.0;
  const f = Number(xs[i]);
  return Number.isFinite(f) ? f / 100 : 1.0;
}

function worldKind(br) {
  const parts = String(br?.battle_type || '').split('_');
  const k = parts.length > 2 ? parts[2].toLowerCase() : 'normal';
  return k === 'battle' ? 'normal' : k;
}

function calcRevise(cat, comp, waveI, battleId, worldId) {
  const w = (worldId && worldId !== 'none') ? cat.row(T_WORLD, String(worldId)) : null;
  if (worldId && worldId !== 'none' && !w) {
    throw new StageError(`err:world_level_stat_revise_not_found:${worldId}`);
  }
  const kind = worldKind(battleRow(cat, battleId) || {});
  const i = ('target_link_monster_id' in comp) ? 0 : waveI;
  return ['hp', 'atk', 'def'].map(st => {
    let wv = 1.0;
    if (w) {
      const f = Number(w[`${kind}_${st}`] || 1);
      wv = (Number.isFinite(f) && f !== 0) ? f : 1.0;
    }
    return wv * pctAt(comp[`revise_${st}_pct`], i);
  });
}

function bossSteps(comp) {
  const steps = [];
  for (let n = 0; ; n++) {
    const pset = comp[`step${n}_link_monster_pattern_set_id`];
    if (!pset || pset === 'none') break;
    const tgt = n === 0 ? comp.target_link_monster_id : comp[`step${n}_target_link_monster_id`];
    const mot = comp[`step${n}_start_revival_motion_type`];
    steps.push({
      n,
      target: (tgt && tgt !== 'none') ? tgt : null,
      pattern_set: pset,
      motion: (mot && mot !== 'none') ? mot : null,
      end_desc: comp[`step${n + 1}_end_desc`] || null,
    });
  }
  return steps;
}

function componentStage(cat, nodeId, tierId, stageType, compId, {
  stepMode = true, kind = 'story', ps = null, seed = 1, battleOverrides = null,
} = {}) {
  const tier = need(cat, T_TIER, tierId);
  const stat = need(cat, T_MON_STAT, tier.stage_enter_link_mon_stat_id);
  if (stageType && stageType !== 'none' && stageType !== 'STAGE_TYPE_BOSS' && stageType !== 'STAGE_TYPE_WAVE') {
    throw new StageError(`${nodeId}: stage type ${stageType} has no battle`);
  }
  if (stageType === 'STAGE_TYPE_BOSS') {
    const comp = need(cat, T_BOSS, compId);
    const steps = bossSteps(comp);
    const b = (battleOverrides && battleOverrides.get(0)) || comp.link_battle_id;
    const psVal = Array.isArray(ps) ? (ps[0] ?? comp.link_powerstep_define_id) : (ps !== null && ps !== undefined ? ps : comp.link_powerstep_define_id);
    const waves = [monstersInBattle(cat, b, {
      ps: intNum(psVal),
      stat, stepMode, revise: calcRevise(cat, comp, 0, b, null), seed,
    })];
    return {
      node: nodeId, simulation: null, mon_stat: stat.id, stat, tier: tier.id,
      stage_component: comp.id, waves, kind, bg: comp.link_battle_bg_id,
      boss: {
        component: comp.id, boss_type: comp.boss_type || 'NORMAL',
        target: comp.target_link_monster_id, steps, max: steps.length,
        cs_init: comp.cs_init === 'YES',
        target_link_cs_id: rawList(comp.target_link_cs_id || ''),
      },
    };
  }
  const comp = need(cat, T_WAVE, compId);
  const battles = rawList(comp.link_battle_id).map((b, i) => (battleOverrides && battleOverrides.get(i)) || b);
  const psArrOverride = Array.isArray(ps) && ps.length ? ps : null;
  const hasPsOverride = psArrOverride !== null || (ps !== null && ps !== undefined && !Array.isArray(ps));
  const pss = psArrOverride ? [...psArrOverride] : (hasPsOverride ? [] : rawList(comp.link_powerstep_define_id || ''));
  if (!hasPsOverride && !pss.length) throw new StageError(`${T_WAVE} ${comp.id}: no powersteps`);
  while ((psArrOverride || !hasPsOverride) && pss.length < battles.length) pss.push(pss[0]);
  const waves = battles.map((b, i) => monstersInBattle(cat, b, {
    ps: intNum((hasPsOverride && !psArrOverride) ? ps : pss[i]), stat, stepMode,
    revise: calcRevise(cat, comp, i, b, null),
    keywords: forcedKeywordsForWave(comp, i), seed,
  }));
  return {
    node: nodeId, simulation: null, mon_stat: stat.id, stat, tier: tier.id,
    stage_component: comp.id, waves, kind, boss: null, bg: comp.link_battle_bg_id,
    wave_turn_maintain: String(comp.wave_turn_maintain || '').toUpperCase() === 'YES',
  };
}

function simRowStage(cat, simId, nodeId, { stepMode = true, seed = 1 } = {}) {
  const sim = need(cat, T_SIM, simId);
  const st = componentStage(cat, nodeId, sim.link_tier_monster_stat_id, sim.stage_type, sim.stage_1_multiple_link, { stepMode, seed });
  st.simulation = sim.id;
  st.stage_ego = stageEgoOf(sim.stage_ego);
  return st;
}

function storyNodeStage(cat, nodeId, { stepMode = true, seed = 1 } = {}) {
  const node = need(cat, T_NODE, nodeId);
  return simRowStage(cat, node.node_multiple_link, nodeId, { stepMode, seed });
}

function contentStage(cat, listId, { stepMode = true, seed = 1 } = {}) {
  const row = need(cat, T_SIM_LIST, listId);
  const tier = need(cat, T_TIER, row.link_tier_monster_stat_id);
  const stat = need(cat, T_MON_STAT, tier.stage_enter_link_mon_stat_id);
  const ps = intNum(row.link_powerstep_define_id);
  const world = row.link_world_level_battle_stat_revise_id;
  let comp, battles, boss = null;
  if (row.stage_type === 'STAGE_TYPE_BOSS') {
    comp = need(cat, T_BOSS, row.stage_1_multiple_link);
    battles = [comp.link_battle_id];
    const steps = bossSteps(comp);
    boss = {
      component: comp.id, boss_type: comp.boss_type || 'NORMAL',
      target: comp.target_link_monster_id, steps, max: steps.length,
      cs_init: comp.cs_init === 'YES',
      target_link_cs_id: rawList(comp.target_link_cs_id || ''),
    };
  } else {
    comp = need(cat, T_WAVE, row.stage_1_multiple_link);
    battles = rawList(comp.link_battle_id);
  }
  const waves = battles.map((b, i) => monstersInBattle(cat, b, {
    ps, stat, stepMode,
    revise: calcRevise(cat, comp, i, b, world),
    keywords: boss ? null : forcedKeywordsForWave(comp, i), seed,
  }));
  return {
    node: SIM_PREFIX + listId, simulation: listId, mon_stat: stat.id, stat,
    stage_component: comp.id, waves, kind: 'simulation', boss,
    difficulty: intNum(row.difficulty, 0), content: row.link_simulation_content_define_id,
    bg: comp.link_battle_bg_id,
  };
}

export function contentsRow(cat, contentsId) {
  for (const t of T_CONTENTS) {
    const r = cat.row(t, contentsId);
    if (r) return r;
  }
  return null;
}

function storyBattleStage(cat, key, bid, tierId, bg, seed = 1) {
  const b = battleRow(cat, bid);
  if (!b) throw new StageError(`story fight ${key}: battle ${bid} not found`);
  const tier = (tierId ? cat.row(T_TIER, tierId) : null) || need(cat, T_TIER, '1');
  const stat = need(cat, T_MON_STAT, tier.stage_enter_link_mon_stat_id);
  const mons = [], bad = [];
  const grp = new MonsterGroupPicker(cat, bid, seed);
  for (let i = 0; i < N_SLOTS; i++) {
    const typ = b[`slot${i}_type`] || 'none';
    const link = b[`slot${i}_monster_multiple_link`];
    if (!typ || typ === 'none' || (typ === 'BATTLE_SLOT_TYPE_ID' && (!link || link === 'none'))) continue;
    if (typ === 'BATTLE_SLOT_TYPE_GROUP') {
      const g = grp.pick(link, b[`slot${i}_ps_offset_value`]);
      if (!g) { bad.push(`slot${i}: group ${link} not in battle_monster_list`); continue; }
      const dps = intNum(need(cat, T_MONSTER, g.monster_id).default_powerstep);
      const ms = monsterStats(cat, g.monster_id, i, { ps: dps, stat, psOffset: null, offRaw: g.ps_offset });
      ms.phase = g.phase;
      mons.push(ms);
      continue;
    }
    if (typ !== 'BATTLE_SLOT_TYPE_ID') { bad.push(`slot${i}: ${typ} ${link}`); continue; }
    const dps = intNum(need(cat, T_MONSTER, link).default_powerstep);
    mons.push(monsterStats(cat, link, i, { ps: dps, stat, psOffset: null, offRaw: b[`slot${i}_ps_offset_value`] }));
  }
  return {
    node: key, simulation: null, mon_stat: stat.id, stat, stage_component: null,
    waves: [{ battle_id: bid, ps: 0, monsters: mons, unsupported_slots: bad, revise: [1, 1, 1], slot_battle: null }],
    kind: 'story_fight', boss: null, bg, tier: tier.id,
  };
}

function storyContentsStage(cat, contentsId, seed = 1) {
  const row = contentsRow(cat, contentsId);
  if (!row || row.contents_type !== 'EPISODE_CONTENT_BATTLE') {
    throw new StageError(`story_map_contents '${contentsId}' is not a battle`);
  }
  return storyBattleStage(cat, SC_PREFIX + contentsId, row.contents_multiple_link, row.link_tier_monster_stat_id, row.link_battle_bg_id, seed);
}

export function encounterFight(cat, key) {
  const body = key.startsWith(SE_PREFIX) ? key.slice(SE_PREFIX.length) : key;
  const idx = body.lastIndexOf(':');
  const cid = idx >= 0 ? body.slice(0, idx) : '';
  const n = idx >= 0 ? body.slice(idx + 1) : '';
  const row = contentsRow(cat, cid);
  if (!row || row.contents_type !== 'EPISODE_CONTENT_ENCOUNTER' || !/^\d+$/.test(n)) {
    throw new StageError(`'${key}' is not an encounter fight`);
  }
  const fights = encounterFights(cat, row.contents_multiple_link || '');
  const ni = Number(n);
  if (ni >= fights.length) throw new StageError(`'${key}': the encounter has ${fights.length} fights`);
  return [row, fights[ni]];
}

function storyEncounterStage(cat, key, seed = 1) {
  const [row, f] = encounterFight(cat, key);
  const st = storyBattleStage(cat, key, f.battle, row.link_tier_monster_stat_id, null, seed);
  st.battlefield = f.background;
  st.encounter = f.encounter;
  st.scripted = f.smb;
  return st;
}

// ---------- Challenge contents ----------

function splitArena(rest) {
  const idx = rest.indexOf(':ac=');
  if (idx < 0) return [rest, []];
  const head = rest.slice(0, idx);
  const tail = rest.slice(idx + 4);
  return [head, tail.split('.').map(x => (!x || x === '-') ? null : x).slice(0, 6)];
}

function arenaSeason(cat, rid) {
  const tour = cat.rows(T_ARENA_TOUR).find(t => rid.startsWith((t.link_event_arena_main_battle_key || '?') + '_')) || null;
  for (const a of cat.rows(T_ARENA)) {
    if (tour && tour.id.startsWith((a.link_event_arena_main_tournament_key || '?') + '_')) return [a, tour];
    if (!tour && rid.startsWith((a.link_event_arena_sub_battle_key || '?') + '_')) return [a, null];
  }
  return [null, tour];
}

export function arenaSeasonData(cat, a) {
  const ck = (a.link_event_arena_card_key || '?') + '_';
  const sk = (a.link_event_arena_strategy_key || '?') + '_';
  const cards = [];
  for (const r of cat.rows('event_arena@event_arena_card')) {
    if (r.id.startsWith(ck) && r.link_card_id && r.link_card_id !== 'none') {
      const cr = cat.row('card', r.link_card_id) || {};
      cards.push({
        id: r.id, n: r.id.slice(ck.length), card: r.link_card_id,
        name: plainTxt(cat, cr.name) || r.link_card_id,
        cost: cr.cost, category: cr.card_category,
      });
    }
  }
  const strategies = [];
  for (const r of cat.rows('event_arena@event_arena_strategy')) {
    if (!r.id.startsWith(sk)) continue;
    const sets = [];
    for (let n = 1; n <= 4; n++) {
      const cnt = r[`set_${n}_count`], cs = r[`set_${n}_link_cs_id`];
      if (!cnt || cnt === '0' || !cs || cs === 'none') continue;
      sets.push({ count: intNum(cnt), cs, desc: plainTxt(cat, r[`set_${n}_desc`]) });
    }
    const scards = [];
    for (let n = 1; n <= 4; n++) {
      const cid = r[`strategy_${n}_link_event_arena_card_id`];
      if (cid && cid !== 'none') scards.push(cid);
    }
    strategies.push({ id: r.id, title: plainTxt(cat, r.title) || r.id, cards: scards, sets });
  }
  return { season: a.id, card_prefix: ck, cards, strategies };
}

function arenaInfo(cat, rid, slots) {
  const [a, tour] = arenaSeason(cat, rid);
  if (!a) return null;
  const d = arenaSeasonData(cat, a);
  const main = Boolean(cat.row(T_ARENA_MAIN, rid));
  return {
    ...d, main,
    tournament: tour ? tour.id : null,
    rule_cs: tour?.tournament_rule_link_cs_id || 'none',
    rule: tour ? plainTxt(cat, tour.tournament_rule_desc) : '',
    recommend: tour?.recommend_link_event_arena_strategy_id || null,
    slots: main ? slots.map(s => (s ? d.card_prefix + s : null)) : [],
  };
}

function splitSingularity(rest) {
  const idx = rest.lastIndexOf(':');
  if (idx > 0) {
    const tail = rest.slice(idx + 1);
    if (tail.length === 2 && tail[0] === 's' && '0123'.includes(tail[1])) {
      return [rest.slice(0, idx), Number(tail[1])];
    }
  }
  return [rest, 0];
}

export function singularityInfo(cat, r, sel = 0) {
  let byKey = cat.extras._hyperSeasonByKey;
  if (!byKey) {
    byKey = new Map();
    for (const x of cat.rows(T_HYPER_SEASON)) {
      const k = x.link_hyperspace_content_list_key || x.content_list_key;
      if (k !== undefined && !byKey.has(k)) byKey.set(k, x);
    }
    cat.extras._hyperSeasonByKey = byKey;
  }
  const s = byKey.get(r.group);
  if (!s) return null;
  const opts = [];
  for (const i of [1, 2, 3]) {
    const p = `singularity_${i}_`;
    if (!s[p + 'desc'] || s[p + 'desc'] === 'none') continue;
    opts.push({
      i, desc: plainTxt(cat, s[p + 'desc']), cond_desc: plainTxt(cat, s[p + 'condition_desc']),
      cond: s[p + 'link_condition_id'] || 'none', cs: s[p + 'link_cs_id'] || 'none',
      cs_value: num(s[p + 'cs_value'], 1),
      default_cs: s[p + 'default_link_cs_id'] || 'none',
      default_value: num(s[p + 'default_cs_value'], 1),
    });
  }
  if (!opts.length) return null;
  return { season: s.id, options: opts, selected: opts.some(o => o.i === sel) ? sel : 0 };
}

function csRow(cat, cid) {
  if (cat._paths.has('cs(monster)@cs')) {
    const r = cat.row('cs(monster)@cs', cid);
    if (r) return r;
  }
  return cat.row('cs', cid);
}

function effRow(cat, eid) {
  if (cat._paths.has('cs(monster)@skill_eff')) {
    const r = cat.row('cs(monster)@skill_eff', eid);
    if (r) return r;
  }
  return cat.row('skill_eff', eid);
}

function towerInfo(cat, r) {
  const d = cat.row(T_TOWER_DEF, r.link_tower_define_id || '') || {};
  const key = d.link_tower_eff_key || '';
  const rows = key ? cat.rows(T_TOWER_EFF).filter(x => x.id.startsWith(key + '_')) : [];
  rows.sort((a, b) => intNum(a.sort) - intNum(b.sort));
  return {
    define: d.id || null,
    effects: rows.map(e => ({
      id: e.id,
      desc: (cat.text(e.desc || '') || '').replace(TAG_RE, '').trim() || e.id,
      cs: rawList(e.link_cs_id || ''),
    })),
  };
}

function splitNd(rest) {
  const idx = rest.indexOf(':m=');
  if (idx < 0) return [rest, []];
  const nums = new Set();
  for (const x of rest.slice(idx + 3).split('.')) {
    if (/^\d+$/.test(x)) nums.add(Number(x));
  }
  return [rest.slice(0, idx), Array.from(nums).sort((a, b) => a - b)];
}

function ndSeason(cat, defineId) {
  for (const s of cat.rows(T_ND_SEASON)) {
    const k = s.link_disaster_boss_penalty_define_key || '';
    if (k && defineId.startsWith(k + '_')) return s;
  }
  return {};
}

function ndEffByKey(cat) {
  if (cat.extras._ndEffByKey) return cat.extras._ndEffByKey;
  const byKey = new Map();
  for (const x of cat.rows(T_ND_EFF)) {
    const ui = x.id.lastIndexOf('_');
    const head = ui >= 0 ? x.id.slice(0, ui) : x.id;
    let arr = byKey.get(head);
    if (!arr) { arr = []; byKey.set(head, arr); }
    arr.push(x);
  }
  for (const rows of byKey.values()) rows.sort((a, b) => intNum(a.sort) - intNum(b.sort));
  cat.extras._ndEffByKey = byKey;
  return byKey;
}

export function ndMods(cat, d, effKeyOverride = null) {
  const key = effKeyOverride || d.link_penalty_eff_key || '';
  if (!key || key === 'none' || key === 'NONE') return [];
  const byKey = ndEffByKey(cat);
  let rows = byKey.get(key);
  if (!rows) {
    rows = [];
    for (const [k, xs] of byKey) {
      if (k === key || k.startsWith(key + '_')) rows.push(...xs);
    }
    rows.sort((a, b) => intNum(a.sort) - intNum(b.sort));
  }
  const out = [];
  for (const x of rows) {
    const cs = rawList(x.link_cs_id || '');
    const effs = cs.length ? rawList((csRow(cat, cs[0]) || {}).link_skill_eff_id || '') : [];
    const t0 = (cat.text(x.cs_desc || '') || '').replace(RES_EV_RE, (_, g) => {
      const i = Number(g);
      const v = i < effs.length ? (effRow(cat, effs[i]) || {}).eff_value : null;
      return (v !== null && v !== undefined && v !== '') ? fmtG(num(v)) : '?';
    });
    const t = t0.replaceAll('$', '').replace(TAG_RE, '').replace(WS_RE, ' ').trim();
    const changeWave = rawList(x.change_wave_index || '').map(v => intNum(v)).filter(v => v > 0);
    const changeBattle = rawList(x.change_link_battle_id || '');
    out.push({
      i: intNum(x.sort) || (out.length + 1),
      id: x.id, desc: t || x.id, cs,
      score: intNum(x.score), target: x.effect_target || 'user',
      ...(changeWave.length && changeWave.length === changeBattle.length ? { change_wave: changeWave, change_battle: changeBattle } : {}),
    });
  }
  return out;
}

export function ndSingularityLevel(cat) {
  return intNum(disasterMeta(cat, 'boss_penalty_singularity_level', 5), 5);
}

function ndEffKeyFor(cat, d, level) {
  const singLv = ndSingularityLevel(cat);
  const sk = d.singularity_link_penalty_eff_key || '';
  if (intNum(level) === singLv && sk && sk !== 'none' && sk !== 'NONE') return sk;
  return d.link_penalty_eff_key || '';
}

function ndStageCompFor(cat, d, level) {
  const singLv = ndSingularityLevel(cat);
  const sc = String(d.singularity_stage_multiple_link || '');
  if (intNum(level) === singLv && sc && sc !== 'none' && sc !== 'NONE' && Number(sc) > 0) return sc;
  return d.stage_multiple_link || '';
}

function ndInfo(cat, r, picked = []) {
  const d = cat.row(T_ND_DEF, r.link_disaster_boss_penalty_define_id || '') || {};
  const level = intNum(r.level);
  const singLv = ndSingularityLevel(cat);
  const effKey = ndEffKeyFor(cat, d, level);
  const mods = ndMods(cat, d, effKey);
  const have = new Set(mods.map(m => m.i));
  const sel = Array.from(new Set(picked.map(x => intNum(x)).filter(x => have.has(x)))).sort((a, b) => a - b);
  const selSet = new Set(sel);
  const s = ndSeason(cat, d.id || '');
  const penaltyCs = rawList(d.penalty_link_cs_id || '').filter(x => x && x !== 'none' && x !== 'NONE');
  return {
    list_id: r.id, define_id: d.id || null, season: s.id || null,
    season_name: cat.text(s.title || '') || '',
    level, singularity: level === singLv && String(d.singularity_stage_multiple_link || '') !== 'none' && Number(d.singularity_stage_multiple_link || 0) > 0,
    mods, picked: sel,
    score: mods.reduce((acc, m) => acc + (selSet.has(m.i) ? m.score : 0), 0),
    effect_target: d.effect_target || 'none',
    penalty_cs: penaltyCs,
    penalty_hp_pt: num(d.penalty_hp_pt, 0),
    penalty_dmg_reduce_pt: num(d.penalty_dmg_reduce_pt, 0),
    penalty_dmg_pt: num(d.penalty_dmg_pt, 0),
  };
}

function splitGr(rest) {
  const parts = rest.split(':');
  if (parts.length < 2 || (parts[1] !== '1' && parts[1] !== '2')) {
    throw new StageError(`Great Rift key gr:'${rest}': the battle must be 1 (Vanguard) or 2 (Rearguard)`);
  }
  let bonus = 0;
  for (const x of parts.slice(2)) {
    if (x.startsWith('b=') && /^\d+$/.test(x.slice(2))) bonus = Number(x.slice(2));
  }
  return [parts[0], Number(parts[1]), bonus];
}

export function disasterMeta(cat, key, defVal) {
  const r = cat.row(T_DISASTER_META, key) || {};
  return num(r.value, defVal);
}

export function fsoInfo(cat, r) {
  const d = cat.row(T_FSO_DEF, r.link_remnants_boss_penalty_define_id || '') || {};
  const rb = cat.row(T_RANK_BUFF, r.link_rank_buff_eff_id || '') || {};
  const cs = rawList(rb.link_cs_id || '');
  const rules = [], labels = {};
  for (let i = 1; `cs_desc_${i}` in rb; i++) {
    const key = rb[`cs_desc_${i}`];
    if (!key || key === 'none') continue;
    let t = cat.text(key) || '';
    if (t.includes('#result_ev_') && i <= cs.length) {
      const effs = rawList((csRow(cat, cs[i - 1]) || {}).link_skill_eff_id || '');
      t = t.replace(/#result_ev_(\d+)#/g, (_, gi) => {
        const idx = Number(gi);
        const v = idx < effs.length ? (effRow(cat, effs[idx]) || {}).eff_value : null;
        return (v !== null && v !== undefined && v !== '') ? String(v) : '?';
      });
    }
    t = t.replaceAll('$', '').replace(TAG_RE, '').replace(WS_RE, ' ').trim();
    if (t) {
      rules.push(t);
      if (i <= cs.length && !t.includes('#') && !(cs[i - 1] in labels)) {
        labels[cs[i - 1]] = 'Full-Scale Offensive: ' + t;
      }
    }
  }
  const mt = intNum(d.max_turn) || null;
  return {
    list_id: r.id, define_id: d.id || null, max_turn: mt,
    rank_buff_id: rb.id || null, rank_cs: cs, rules, cs_labels: labels,
    score_inflection: num(rb.score_inflection), score_cap: num(rb.score_cap),
    curve_factor: num(rb.curve_factor, 1), convergence_rate: num(rb.convergence_rate, 1),
    card_cap: intNum(r.rank_max_damageforscore, -1),
    difficulty_bonus: num(r.rank_difficulty_bonus),
    battle_score_max: intNum(r.battle_score_max),
    stars: [1, 2, 3].map(i => intNum(r[`score_condition_${i}`])),
    hit_stress: String(r.hit_stress_enable) === '1',
    turn_start_stress: intNum(r.turn_start_stress),
  };
}

export function grInfo(cat, r, d, phase, bonus = 0) {
  const lv = intNum(r.level, 1) || 1;
  const rbId = d.link_rank_buff_eff_id || '';
  const base = fsoInfo(cat, { id: r.id, link_rank_buff_eff_id: rbId });
  const rb = cat.row(T_RANK_BUFF, rbId) || {};
  const labels = {};
  for (const [k, v] of Object.entries(base.cs_labels)) {
    const ci = v.indexOf(': ');
    labels[k] = 'Great Rift: ' + (ci >= 0 ? v.slice(ci + 2) : v);
  }
  const t1 = intNum(disasterMeta(cat, 'boss_rank_turn_limit', 10));
  const t2 = intNum(disasterMeta(cat, 'boss_rank_turn_limit_2', 5));
  const addMax = intNum(disasterMeta(cat, 'boss_rank_turn_add_max', 3));
  const bon = phase === 2 ? Math.max(0, Math.min(intNum(bonus, 0), addMax)) : 0;
  const step1 = phase === 2 ? t1 - bon : null;
  let mult = 1.0;
  if (step1 !== null) {
    let v = rb[`score_cap_turn_bonus_${step1}`];
    if (v === undefined || v === null || v === '') {
      const ks = Object.keys(rb)
        .filter(k => k.startsWith('score_cap_turn_bonus_') && /^\d+$/.test(k.slice(21)))
        .map(k => Number(k.slice(21)))
        .filter(n => n <= step1);
      v = ks.length ? rb[`score_cap_turn_bonus_${Math.max(...ks)}`] : null;
    }
    mult = num(v, 1) || 1;
  }
  const sid = String(d.id || '').replace(/_rank_\d+$/, '');
  const se = cat.row(T_ND_SEASON, sid) || {};
  const sn = Number(sid.slice(-2).replace(/\D/g, '') || 0);
  const save = num(rb.bonus_save_data_score, -1);
  const p = phase === 1 ? '' : '2_';
  let grCounts = cat.extras._grLevelCounts;
  if (!grCounts) {
    grCounts = new Map();
    for (const x of cat.rows(T_GR_LIST)) {
      const k = x.link_disaster_boss_rank_define_id;
      if (k) grCounts.set(k, (grCounts.get(k) || 0) + 1);
    }
    cat.extras._grLevelCounts = grCounts;
  }
  const levelCount = d.id ? (grCounts.get(d.id) || 0) : 0;
  return {
    ...base,
    list_id: r.id, define_id: d.id || null, phase, level: lv, single_level: levelCount <= 1,
    rank: Number(String(d.id || '').slice(-2).replace(/\D/g, '') || 1),
    season: sid, season_n: sn, season_label: `S${sn}`,
    season_name: cat.text(se.title || '') || sid,
    boss_title: cat.text(d[`rank_title_${phase}`] || '') || '',
    tip: cat.text(d[`rank_tip_${phase}`] || '') || '',
    cs_labels: labels,
    max_turn: phase === 1 ? t1 : t2 + bon,
    turn_bonus: bon, turn_add_max: addMax, step1_turn: step1, turn_mult: mult,
    kill_count: intNum(d.phase_2_kill_count, 5) || 5,
    phase1_max: intNum(d[`phase_1_score_max_${lv}`], -1),
    difficulty_bonus: num(d[`rank_difficulty_bonus_${lv}`]),
    card_cap: intNum(d[`rank_max_damageforscore_${lv}`], -1),
    shield_rev: num(rb.shield_score_revise),
    perfect_rev: num(rb.perfect_shield_score_revise),
    heal_rev: num(rb.heal_score_revise),
    save_bonus: save > 0 ? save : null,
    battle_score_max: 0, stars: [],
    stage_type: d[`stage_${p}type`] || null,
  };
}

export function huntInfo(cat, r, d, phase, bonus = 0) {
  const info = grInfo(
    cat,
    { ...r, level: '1' },
    {
      ...d,
      rank_difficulty_bonus_1: d.rank_difficulty_bonus,
      rank_max_damageforscore_1: d.rank_max_damageforscore,
      phase_1_score_max_1: d.phase_1_score_max,
    },
    phase, bonus
  );
  const sid = String(d.id || '').replace(/_hunt_\d+$/, '');
  const se = cat.row(T_ND_SEASON, sid) || {};
  const sn = Number(sid.slice(-2).replace(/\D/g, '') || 0);
  const hLabels = {};
  for (const [k, v] of Object.entries(info.cs_labels || {})) {
    hLabels[k] = v.startsWith('Great Rift: ') ? 'Great Rift Hunt: ' + v.slice(12) : v;
  }
  return {
    ...info, hunt: true, single_level: true, cs_labels: hLabels, season: sid, season_n: sn, season_label: `S${sn}`,
    season_name: cat.text(se.title || '') || sid, define_id: d.id || null,
    rank: Number(String(d.id || '').slice(-2).replace(/\D/g, '') || 1),
  };
}

export function challengeSource(cat, key) {
  const ci = key.indexOf(':');
  const pre = key.slice(0, ci + 1);
  let rest = key.slice(ci + 1);
  if (pre === TW_PREFIX) {
    const r = need(cat, T_TOWER, rest);
    return { tier: r.link_tier_monster_stat_id, stage_type: r.stage_type, comp: r.stage_multiple_link, bg: null, row: r, ego: stageEgoOf(r.stage_ego) };
  }
  if (pre === HS_PREFIX || pre === TR_PREFIX) {
    let sing = 0;
    if (pre === HS_PREFIX) [rest, sing] = splitSingularity(rest);
    const ri = rest.lastIndexOf(':');
    const rid = ri >= 0 ? rest.slice(0, ri) : '';
    const n = ri >= 0 ? rest.slice(ri + 1) : '';
    if (n !== '1' && n !== '2') throw new StageError(`stage key '${key}': team / stage must be 1 or 2`);
    if (pre === HS_PREFIX) {
      const r = need(cat, T_HYPER, rid), p = `team_${n}_`;
      return {
        tier: r[p + 'link_tier_monster_stat_id'], stage_type: r[p + 'stage_type'],
        comp: r[p + 'stage_multiple_link'], bg: r[p + 'link_battle_bg_id'], row: r,
        ego: stageEgoOf(r[p + 'stage_ego']), sing,
      };
    }
    const r = need(cat, T_TRIAL, rid);
    return { tier: r.link_tier_monster_stat_id, stage_type: r[`stage_${n}_type`], comp: r[`stage_${n}_multiple_link`], bg: null, row: r };
  }
  if (pre === EA_PREFIX) {
    const [rid, slots] = splitArena(rest);
    const r = cat.row(T_ARENA_MAIN, rid) || need(cat, T_ARENA_SUB, rid);
    return { tier: r.link_tier_monster_stat_id, stage_type: 'STAGE_TYPE_WAVE', comp: r.link_wave_mode_stage_component_id, bg: null, row: r, arena_slots: slots };
  }
  if (pre === FSO_PREFIX) {
    const r = need(cat, T_FSO_LIST, rest);
    const pss = String(r.link_powerstep_define_id || '');
    return { tier: r.link_tier_monster_stat_id, stage_type: r.stage_type, comp: r.stage_multiple_link, bg: null, row: r, ego: stageEgoOf(r.stage_ego), ps: /^\d+$/.test(pss) ? Number(pss) : null };
  }
  if (pre === ND_PREFIX) {
    const [rid, mods] = splitNd(rest);
    const r = need(cat, T_ND_LIST, rid);
    const d = need(cat, T_ND_DEF, r.link_disaster_boss_penalty_define_id || '');
    const pssRaw = String(r.link_powerstep_define_id || '').trim();
    let ps = null;
    if (/^\d+$/.test(pssRaw)) ps = Number(pssRaw);
    else if (pssRaw.startsWith('[')) {
      const arr = rawList(pssRaw).map(v => intNum(v)).filter(v => v > 0);
      if (arr.length) ps = arr;
    }
    const comp = ndStageCompFor(cat, d, r.level);
    return { tier: r.link_tier_monster_stat_id, stage_type: d.stage_type, comp, bg: null, row: r, ego: stageEgoOf(r.stage_ego), nd_mods: mods, ps };
  }
  if (pre === GH_PREFIX) {
    const [lid, phase, bonus] = splitGr(rest);
    const r = need(cat, T_GH_LIST, lid);
    const d = need(cat, T_GH_DEF, r.link_disaster_boss_rank_hunt_define_id || '');
    const p = phase === 1 ? 'stage_' : 'stage_2_';
    const pss = String(r.link_powerstep_define_id || '');
    return { tier: r.link_tier_monster_stat_id, stage_type: d[p + 'type'], comp: d[p + 'multiple_link'], bg: null, row: r, gh: [d, phase, bonus], ps: /^\d+$/.test(pss) ? Number(pss) : null };
  }
  if (pre === GR_PREFIX) {
    const [lid, phase, bonus] = splitGr(rest);
    const r = need(cat, T_GR_LIST, lid);
    const d = need(cat, T_GR_DEF, r.link_disaster_boss_rank_define_id || '');
    const p = phase === 1 ? 'stage_' : 'stage_2_';
    const pss = String(r.link_powerstep_define_id || '');
    return { tier: r.link_tier_monster_stat_id, stage_type: d[p + 'type'], comp: d[p + 'multiple_link'], bg: null, row: r, gr: [d, phase, bonus], ps: /^\d+$/.test(pss) ? Number(pss) : null };
  }
  if (pre === EM_PREFIX) {
    const r = need(cat, T_EVM, rest);
    return { tier: r.link_tier_monster_stat_id, stage_type: r.stage_1_type, comp: r.stage_1_multiple_link, bg: null, row: r };
  }
  throw new StageError(`unknown stage key '${key}'`);
}

export function ndBattleOverrides(cat, row, picked = []) {
  const nd = ndInfo(cat, row, picked);
  let battleOverrides = null;
  const selSet = new Set(nd.picked || []);
  for (const m of nd.mods || []) {
    if (!selSet.has(m.i) || !m.change_wave?.length) continue;
    if (!battleOverrides) battleOverrides = new Map();
    for (let j = 0; j < m.change_wave.length; j++) {
      const wi = m.change_wave[j] - 1;
      const bid = m.change_battle?.[j];
      if (wi >= 0 && bid && bid !== 'none') battleOverrides.set(wi, bid);
    }
  }
  return { nd, battleOverrides };
}

function challengeStage(cat, key, { stepMode = true, seed = 1 } = {}) {
  const src = challengeSource(cat, key);
  if (!src.comp || src.comp === 'none') throw new StageError(`${key}: no stage`);
  let nd = null, battleOverrides = null;
  if (key.startsWith(ND_PREFIX)) {
    ({ nd, battleOverrides } = ndBattleOverrides(cat, src.row, src.nd_mods || []));
  }
  const st = componentStage(cat, key, src.tier, src.stage_type, src.comp, { stepMode, kind: 'challenge', ps: src.ps ?? null, seed, battleOverrides });
  if (src.bg && src.bg !== 'none') st.bg = src.bg;
  st.stage_ego = src.ego ?? null;
  if (key.startsWith(FSO_PREFIX)) st.fso = fsoInfo(cat, src.row);
  if (key.startsWith(HS_PREFIX)) st.singularity = singularityInfo(cat, src.row, src.sing || 0);
  if (key.startsWith(EA_PREFIX)) st.arena = arenaInfo(cat, src.row.id, src.arena_slots || []);
  if (key.startsWith(TW_PREFIX)) st.tower = towerInfo(cat, src.row);
  if (nd) st.nd = nd;
  if (key.startsWith(GR_PREFIX)) st.gr = grInfo(cat, src.row, ...src.gr);
  if (key.startsWith(GH_PREFIX)) st.gr = huntInfo(cat, src.row, ...src.gh);
  return st;
}

// ---------- Custom fights ----------

function parseCuMods(tok) {
  const out = {};
  for (const part of tok.split('~').slice(1)) {
    const ei = part.indexOf('=');
    const k = ei >= 0 ? part.slice(0, ei) : part;
    const v = ei >= 0 ? part.slice(ei + 1) : '';
    if (k === 'hp' || k === 'atk' || k === 'def' || k === 'ten') {
      const n = Number(v);
      if (!v || !Number.isFinite(n)) throw new StageError(`custom fight: bad ${k} '${v}'`);
      if (n < 0 || (k === 'hp' && n < 1)) throw new StageError(`custom fight: ${k} must be positive`);
      out[k] = (k === 'hp' || k === 'ten') ? Math.trunc(n) : n;
    } else if (k === 'kw') {
      const ks = v.split('.').filter(x => x && x !== 'none');
      if (ks.length) out.kw = ks;
    } else if (k === 'weak') {
      const lo = v.toLowerCase();
      if (lo === 'all') out.weak = ['EGO_ALL'];
      else if (lo === 'none') out.weak = [];
      else {
        const eg = lo.split('.').filter(Boolean).map(e => e.toUpperCase());
        if (!eg.length || eg.some(e => !CU_EGOS.includes(e))) throw new StageError(`custom fight: bad weakness '${v}'`);
        out.weak = eg;
      }
    } else if (k) {
      throw new StageError(`custom fight: unknown setting '${k}'`);
    }
  }
  return out;
}

export function parseCustom(key) {
  const body = key.startsWith(CU_PREFIX) ? key.slice(CU_PREFIX.length) : key;
  const kv = {};
  for (const p of body.split(';')) {
    const ei = p.indexOf('=');
    if (ei >= 0) kv[p.slice(0, ei)] = p.slice(ei + 1);
  }
  const toks = String(kv.w || '').split('|').map(w => w.split(',').filter(Boolean)).filter(w => w.length);
  const waves = toks.map(w => w.map(t => t.split('~')[0]));
  const mods = toks.map(w => w.map(t => parseCuMods(t)));
  if (!waves.length) throw new StageError('custom fight: no enemies');
  if (waves.length > CU_MAX_WAVES || waves.some(w => w.length > CU_MAX_ENEMIES)) {
    throw new StageError(`custom fight: at most ${CU_MAX_WAVES} waves of ${CU_MAX_ENEMIES} enemies`);
  }
  const lvRaw = kv.lv || '1';
  if (!/^-?\d+$/.test(lvRaw)) throw new StageError(`custom fight: bad level '${kv.lv}'`);
  const out = { waves, lv: Number(lvRaw), bg: kv.bg || null };
  if (mods.some(w => w.some(m => Object.keys(m).length > 0))) out.mods = mods;
  return out;
}

function customMaxLevel(cat) {
  if (cat.extras._cuMaxLv !== undefined) return cat.extras._cuMaxLv;
  let best = 1;
  for (const r of cat.rows(`${T_TIER}@${T_TIER}`)) {
    const rid = String(r.id || '');
    if (/^\d+$/.test(rid) && r.stage_enter_link_mon_stat_id === `stat_${rid}` && cat.row(T_MON_STAT, `stat_${rid}`)) {
      const v = Number(rid);
      if (v > best) best = v;
    }
  }
  cat.extras._cuMaxLv = best;
  return best;
}

function battleSlotIndex(cat) {
  if (cat.extras._battleSlotIdx) return cat.extras._battleSlotIdx;
  const byId = new Map(), byModel = new Map();
  const tabs = cat.tableNames('battle(*)@battle');
  if (cat.hasTable(T_BATTLE)) tabs.push(T_BATTLE);
  tabs.sort((a, b) => (a === T_BATTLE ? 0 : 1) - (b === T_BATTLE ? 0 : 1) || cmpStr(a, b));
  for (const t of tabs) {
    for (const r of cat.rows(t)) {
      for (let i = 0; i < N_SLOTS; i++) {
        if (r[`slot${i}_type`] !== 'BATTLE_SLOT_TYPE_ID') continue;
        for (const mid of rawList(r[`slot${i}_monster_multiple_link`])) {
          if (mid === 'none') continue;
          let a = byId.get(mid); if (!a) { a = []; byId.set(mid, a); }
          a.push([r.id, i]);
          const mp = mid.split('_')[0];
          let b = byModel.get(mp); if (!b) { b = []; byModel.set(mp, b); }
          b.push([r.id, i]);
        }
      }
    }
  }
  const ix = { byId, byModel };
  cat.extras._battleSlotIdx = ix;
  return ix;
}

function homeBattle(cat, mid) {
  const ix = battleSlotIndex(cat);
  const row = cat.row(T_MONSTER, mid) || {};
  const model = row.link_model_define_id || mid.split('_')[0];
  const lists = [ix.byId.get(mid) || [], ix.byModel.get(model) || [], ix.byModel.get(mid.split('_')[0]) || []];
  for (const l of lists) {
    for (const [bid, slot] of l) {
      if (cat.archive.entries.has(`battletemplate/${templateId(cat, bid)}.battletemplate`)) {
        return [bid, slot];
      }
    }
  }
  return null;
}

export function customLayout(cat, ids) {
  let anchor = null;
  for (let i = 0; i < ids.length; i++) {
    if (BIG_GRADES.has((cat.row(T_MONSTER, ids[i]) || {}).grade)) {
      const h = homeBattle(cat, ids[i]);
      if (h) { anchor = [i, h]; break; }
    }
  }
  if (!anchor) return { battle: null, slots: ids.map((_, i) => i) };
  const [ai, [bid, bslot]] = anchor;
  const slots = new Array(ids.length).fill(null);
  slots[ai] = bslot;
  const taken = new Set([bslot]);
  const brow = battleRow(cat, bid) || {};
  for (let j = 0; j < ids.length; j++) {
    if (slots[j] !== null) continue;
    for (let i = 0; i < N_SLOTS; i++) {
      if (!taken.has(i) && rawList(brow[`slot${i}_monster_multiple_link`]).includes(ids[j])) {
        slots[j] = i; taken.add(i); break;
      }
    }
  }
  for (let j = 0; j < ids.length; j++) {
    if (slots[j] === null) {
      for (let i = 0; i < N_SLOTS; i++) {
        if (!taken.has(i)) { slots[j] = i; taken.add(i); break; }
      }
    }
  }
  return { battle: bid, slots, anchor: ids[ai] };
}

export function monsterDmgDecreaseForDef(cat, def) {
  const sf = 'constant_meta(stat_formula)@constant_meta';
  const r0 = cat.row(sf, 'dmg_decrease_rate_0_value') || cat.row('constant_meta', 'dmg_decrease_rate_0_value');
  const rc = cat.row(sf, 'dmg_decrease_rate_curv_value') || cat.row('constant_meta', 'dmg_decrease_rate_curv_value');
  const c0 = num(r0?.value, -160);
  const curv = num(rc?.value, 300);
  const d = Math.max(0, Number(def) || 0);
  const raw = 0.1 + (curv + c0) / (d + curv);
  return Math.round(Math.max(0.0001, Math.min(1, raw)) * 10000) / 10000;
}

function customStage(cat, key) {
  const spec = parseCustom(key);
  const lv = Math.max(1, Math.min(spec.lv, customMaxLevel(cat)));
  const tier = need(cat, T_TIER, String(lv));
  const stat = need(cat, T_MON_STAT, tier.stage_enter_link_mon_stat_id);
  const waves = [], mods = {};
  for (let wi = 0; wi < spec.waves.length; wi++) {
    const ids = spec.waves[wi];
    const mons = [];
    const lay = customLayout(cat, ids);
    for (let i = 0; i < ids.length; i++) {
      const mid = ids[i];
      const row = need(cat, T_MONSTER, mid);
      const dps = intNum(row.default_powerstep);
      const md = spec.mods ? spec.mods[wi][i] : {};
      for (const k of md.kw || []) {
        if (!cat.row(T_KW, k)) throw new StageError(`custom fight: unknown keyword '${k}'`);
      }
      const ms = monsterStats(cat, mid, lay.slots[i], { ps: dps, stat, psOffset: null, keyword: md.kw || null });
      if ('hp' in md) ms.hp = md.hp;
      if ('atk' in md) ms.atk = md.atk;
      if ('def' in md) {
        ms.defense = md.def;
        ms.dmg_decrease_rate = monsterDmgDecreaseForDef(cat, md.def);
      }
      const nonKw = {};
      for (const [k, v] of Object.entries(md)) if (k !== 'kw') nonKw[k] = v;
      if (Object.keys(nonKw).length) {
        ms.trace.push(`custom override ${JSON.stringify(md)}`);
        mods[`m${wi}_${ms.slot}`] = nonKw;
      }
      mons.push(ms);
    }
    waves.push({
      battle_id: `custom_${wi + 1}`,
      ps: mons.length ? mons[0].default_ps : 1,
      monsters: mons, unsupported_slots: [], revise: [1, 1, 1],
      slot_battle: lay.battle || null,
    });
  }
  return {
    node: key, simulation: null, mon_stat: stat.id, stat, stage_component: null,
    waves, kind: 'custom', boss: null, bg: null, tier: tier.id,
    battlefield: spec.bg || CU_DEFAULT_BG, mon_mods: mods,
  };
}

export function stageFor(cat, key, { stepMode = true, seed = 1 } = {}) {
  if (key.startsWith(SIM_PREFIX)) return contentStage(cat, key.slice(SIM_PREFIX.length), { stepMode, seed });
  if (key.startsWith(SSIM_PREFIX)) {
    const st = simRowStage(cat, key.slice(SSIM_PREFIX.length), key, { stepMode, seed });
    st.kind = 'story_map';
    return st;
  }
  if (key.startsWith(SC_PREFIX)) return storyContentsStage(cat, key.slice(SC_PREFIX.length), seed);
  if (key.startsWith(SE_PREFIX)) return storyEncounterStage(cat, key, seed);
  if (key.startsWith(CU_PREFIX)) return customStage(cat, key);
  if (isChallengeKey(key)) return challengeStage(cat, key, { stepMode, seed });
  return storyNodeStage(cat, key, { stepMode, seed });
}

export function monsterFaction(cat, row) {
  const md = cat.row('model_define@model_define', row.link_model_define_id || '') || {};
  const sp = cat.row('faction@species', md.link_species_id || '') || {};
  const fa = cat.row('faction@faction', sp.link_faction_id || '') || {};
  const fe = row.faction_ego || 'none';
  if (fe === 'EGO_NONE') return [null, fa];
  return [fe === 'none' ? (fa.ego_type || null) : fe, fa];
}

export function stagePreview(cat, key) {
  const st = stageFor(cat, key);
  const waves = [], egos = [], seen = new Set();
  const egoTitle = e => (e === 'EGO_ALL' ? 'ego_all' : ((cat.row('ego_type', e) || {}).title || ''));
  const unit = (mid, hp = null, atk = null, slot = null, phase = null, mod = null) => {
    const row = cat.row('monster', mid) || {};
    const md = cat.row('model_define@model_define', row.link_model_define_id || '') || {};
    const [raw, fa] = monsterFaction(cat, row);
    const se = st.stage_ego;
    let ego = se ? ((se === 'EGO_ALL' || se === 'ALL') ? 'EGO_ALL' : (EGO_RES[se] || null)) : (EGO_RES[raw || ''] || null);
    let allw = ego ? [ego] : [];
    if (mod && 'weak' in mod) {
      allw = [...mod.weak];
      ego = allw.length ? allw[0] : null;
    }
    const res = ego ? egoTitle(ego) : '';
    for (const e of allw) if (!egos.includes(e)) egos.push(e);
    return {
      id: mid, name: cat.text(row.name || '') || mid, grade: row.grade || '',
      face: (md.thumbnail && md.thumbnail !== 'none') ? `face/mob/face/${md.thumbnail}.sct` : '',
      faction: (fa.icon_small && fa.icon_small !== 'none') ? `img/${fa.icon_small}.sct` : '',
      ego, ego_res: res, hp, atk, slot, phase,
      weak_all: allw.map(e => ({ ego: e, res: egoTitle(e) })),
      ten: Math.trunc(mod && 'ten' in mod ? mod.ten : num(row.ego_field_value, 0)),
      mod: Boolean(mod),
      limitless: Boolean(st.boss && st.boss.boss_type === 'LIMITLESS' && mid === st.boss.target),
    };
  };

  const mm = st.mon_mods || {};
  for (let wi = 0; wi < st.waves.length; wi++) {
    const w = st.waves[wi];
    waves.push(w.monsters.map(m => ({
      ...unit(m.monster_id, m.hp, round2(m.atk), m.slot, null, mm[`m${wi}_${m.slot}`] || null),
      def: round2(m.defense),
      dmg_decrease_rate: Math.round(num(m.dmg_decrease_rate, 1) * 10000) / 10000,
      keywords: (m.keywords || []).map(k => cat.text((cat.row(T_KW, k) || {}).name || '') || k),
    })));
  }
  const boss = st.boss;
  if (boss && st.waves.length) {
    const w0 = st.waves[0];
    for (let i = 1; i < boss.steps.length; i++) {
      const tgt = boss.steps[i].target;
      if (!tgt) continue;
      const old = w0.monsters.find(m => m.monster_id === boss.target) || w0.monsters[0] || null;
      const ms = monsterStats(cat, tgt, old ? old.slot : 0, {
        ps: w0.ps, stat: st.stat, psOffset: old ? old.ps_offset : null, revise: w0.revise,
      });
      waves[0].push({
        ...unit(tgt, ms.hp, round2(ms.atk), ms.slot, i + 1),
        def: round2(ms.defense),
        dmg_decrease_rate: Math.round(num(ms.dmg_decrease_rate, 1) * 10000) / 10000,
      });
    }
  }
  const uniq = [];
  for (const w of waves) {
    for (const u of w) {
      if (!seen.has(u.id)) { seen.add(u.id); uniq.push(u); }
    }
  }
  let src;
  if (key.startsWith(SIM_PREFIX)) src = cat.row(T_SIM_LIST, key.slice(SIM_PREFIX.length)) || {};
  else if (key.startsWith(SSIM_PREFIX)) src = cat.row(T_SIM, key.slice(SSIM_PREFIX.length)) || {};
  else if (key.startsWith(SC_PREFIX) || key.startsWith(SE_PREFIX) || key.startsWith(CU_PREFIX) || isChallengeKey(key)) {
    src = { link_tier_monster_stat_id: st.tier };
  } else {
    src = cat.row(T_SIM, (cat.row(T_NODE, key) || {}).node_multiple_link || '') || {};
  }
  const tier = cat.row(T_TIER, src.link_tier_monster_stat_id || '') || {};
  const lv = k => (/^\d+$/.test(String(tier[k] || '')) ? Number(tier[k]) : null);
  const pick = (obj, keys) => {
    const o = {};
    for (const k of keys) o[k] = obj[k];
    return o;
  };
  return {
    key, kind: st.kind, waves, enemies: uniq,
    recommend_level: lv('recommend_level'), monster_level: lv('monster_level'),
    weak: egos.map(e => ({ ego: e, res: egoTitle(e) })),
    boss: boss ? { max: boss.max, type: boss.boss_type } : null,
    fso: st.fso ? pick(st.fso, ['max_turn', 'rules', 'stars', 'card_cap', 'difficulty_bonus', 'score_inflection', 'score_cap']) : null,
    tower: st.tower ? { rules: st.tower.effects.map(e => e.desc) } : null,
    gr: st.gr ? pick(st.gr, [
      'phase', 'level', 'rank', 'season_label', 'season_name', 'boss_title', 'tip',
      'max_turn', 'turn_bonus', 'turn_add_max', 'kill_count', 'phase1_max',
      'difficulty_bonus', 'card_cap', 'rules', 'score_inflection', 'score_cap',
      'shield_rev', 'perfect_rev', 'heal_rev', 'save_bonus',
    ]) : null,
    nd: st.nd ? {
      level: st.nd.level, season: st.nd.season_name, score: st.nd.score,
      picked: st.nd.mods.filter(m => st.nd.picked.includes(m.i)).map(m => m.desc),
    } : null,
    difficulty: st.difficulty ?? null,
    mon_stat: st.mon_stat,
  };
}

export function customMeta(cat) {
  if (cat.extras._customMeta) return cat.extras._customMeta;
  const mons = [];
  for (const t of cat.tableNames('monster*@monster')) {
    const lp = t.indexOf('('), rp = t.indexOf(')');
    const group = (lp >= 0 && rp > lp) ? t.slice(lp + 1, rp) : 'base';
    for (const row of cat.rows(t)) {
      const name = cat.text(row.name || '');
      if (!name) continue;
      const md = cat.row('model_define@model_define', row.link_model_define_id || '') || {};
      const [raw, fa] = monsterFaction(cat, row);
      const ego = EGO_RES[raw || ''] || null;
      const hp = (num(row.stat_max_hp_pct_min) + num(row.stat_max_hp_pct_max)) / 2;
      mons.push({
        id: row.id, name,
        hp_pct: Math.round(hp), atk_pct: Math.round(num(row.stat_atk_pct)), def_pct: Math.round(num(row.stat_def_pct)),
        grade: (row.grade || '').replace('GRADE_', '').toLowerCase(),
        group,
        face: (md.thumbnail && md.thumbnail !== 'none') ? `face/mob/face/${md.thumbnail}.sct` : '',
        faction: (fa.icon_small && fa.icon_small !== 'none') ? `img/${fa.icon_small}.sct` : '',
        ego_res: ego ? ((cat.row('ego_type', ego) || {}).title || '') : '',
      });
    }
  }
  mons.sort((a, b) => {
    const la = a.name.toLowerCase(), lb = b.name.toLowerCase();
    return cmpStr(la, lb) || cmpStr(a.id, b.id);
  });
  const arenas = Array.from(cat.archive.entries.keys())
    .filter(k => k.startsWith('battlefields/') && k.endsWith('.sfgm'))
    .map(k => k.slice('battlefields/'.length, -'.sfgm'.length))
    .filter(a => !a.includes('\u200b'))
    .sort();
  const egoNm = { RED: 'love', GREEN: 'norms', BLUE: 'narcissism', ORANGE: 'instinct', PURPLE: 'creed' };
  const egos = CU_EGOS.map(e => ({
    id: e,
    res: (cat.row('ego_type', e) || {}).title || '',
    name: cat.text('ego_' + egoNm[e]) || (e[0] + e.slice(1).toLowerCase()),
  }));
  const kws = [];
  for (const r of cat.rows(T_KW)) {
    const nm = cat.text(r.name || '');
    if (nm) {
      let desc = cat.text(r.desc || '');
      const ev = r.keyword_tag_ev;
      if (desc && ev != null && ev !== '' && ev !== 'none') {
        desc = desc.replaceAll('{0}', String(ev));
      }
      kws.push({
        id: r.id, name: nm, type: r.keyword_type || '', desc,
        pct: [r.stat_hp_pct, r.stat_atk_pct, r.stat_def_pct],
      });
    }
  }
  kws.sort((a, b) => cmpStr(a.type, b.type) || cmpStr(a.name.toLowerCase(), b.name.toLowerCase()) || cmpStr(a.id, b.id));
  const out = {
    monsters: mons, max_level: customMaxLevel(cat), arenas, default_bg: CU_DEFAULT_BG,
    egos, max_waves: CU_MAX_WAVES, max_enemies: CU_MAX_ENEMIES, keywords: kws,
  };
  cat.extras._customMeta = out;
  return out;
}
