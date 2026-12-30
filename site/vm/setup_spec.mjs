// Battle setup rules, presets, content config, deck builder, and VM spec extraction.

import { lst, num, intNum, cmpStr, round2, round4 } from './catalog.mjs?v=0.5.0';
import {
  ascendFor, corruptionEffects, fragCharSetting, fragMaxLevel, fragmentCatalog, fragmentStats, fragStartSubs, gearStats, isReleasedUnit, layeredStat, loadCombatant,
  partnerList, partnerPassives, partnerStatRates, partnerStats,
  potentialActive as potActive, anotherStat as potAnotherStat, csAdds as potCsAdds, potentialEffects as potEffects, skillEvAdd as potSkillEvAdd, potentialValidate as potValidate,
  sheetKey, statsFor, supportSparks,
} from './domain_core.mjs?v=0.5.0';
import {
  contentsRow, EM_PREFIX, encounterFight, gRound, monsterFaction, SC_PREFIX, SE_PREFIX, stageFor,
  T_CONTENTS, T_EVM, T_SIM_DEF, T_TRIAL, TR_PREFIX,
} from './stages.mjs?v=0.5.0';
import { cardArt, egoFrameFor, modelId, startModel } from './scene.mjs?v=0.5.0';
import {
  activeSynergies, allSparks, applySparks, cardGrades, cardSeason, cardTalentEntries, checkCard, CLASS_DEF_BASED, deckCounts,
  DEF_BASED, describeCard, DESIRE_TALENTS, desireCard, desireCount, desireDefault, desireId, dishCourseNo,
  divineMeta, EGO_COMMON, egoCommon, egoLabel, eligible, fmtNum, gameDataFor, isDivine, isSignatureVersion,
  limitBreakCsChanges, luxUmbra, markup, resolveSparkText, reward, seasonWarnings, sparkRow, Tips,
} from './describe.mjs?v=0.5.0';

export const B1_NODE = 'battle_node_01_01_1';
export const B1_TEAM = [
  { char_id: '1009', level: 60, friendship: 10, limit: 6 },
  { char_id: '1062', level: 60, friendship: 11, limit: 0 },
  { char_id: '1021', level: 60, friendship: 10, limit: 6 },
];

const T_COMBATANT = 'char_base@char_combatant';
const T_LIMIT = 'combatant_limit_break';
const T_EXP = 'savedata_experience@savedata_experience';
const T_CPRE = 'combatant_preset@combatant_preset';
const T_SPRE = 'supporter_preset@supporter_preset';
const T_PPRE = 'piece_preset@piece_preset';
const T_PIECE = 'item_piece@item_piece';
const T_DECK = 'card_deck@card_deck';
const T_SMB = 'simulate_battle@simulate_battle';
const T_CPOT = 'potential_node@potential_node';
const T_COMPS = ['wave_mode_stage_component@wave_mode_stage_component', 'boss_mode_stage_component@boss_mode_stage_component'];
const POT_KEYS = ['10', '11', '20', '21', '30', '31', '40', '41', '50', '51', '52', '60', '61', '70', '71'];
const RARITIES = ['common', 'uncommon', 'rare', 'legend'];
const LEVEL_NAMES = { 1: 'Easy', 2: 'Normal', 3: 'Hard', 4: 'Hell' };
const PHASE_NAMES = { 1: 'Vanguard', 2: 'Rearguard' };

const ADDED_DEF = ['friendship', 'potential', 'partner ', 'fragments', 'equipment'];
const LAYER_STAT_RE = /^S_(ATK|DEF|HP)_INC_(RATE_IN|RATE_OUT|ADD_IN|ADD_OUT)$/;
const ATTR_MAP = { atk: 'atk', def: 'defense', hp: 'hp_part' };
const _ok = v => v !== null && v !== undefined && v !== '' && v !== 'none' && v !== '-1' && v !== '[]';
const _isAdded = src => ADDED_DEF.some(p => src.startsWith(p));

const MG = 'constant_metagame@constant_meta';
const SF = 'constant_meta(stat_formula)@constant_meta';
const RULE_SPEC = {
  energy: [MG, 'battle_base_energy', 3],
  draw: [MG, 'battle_base_draw_count', 5],
  hand_max: [MG, 'battle_base_hand_max_count', 10],
  ego_field_cap: [MG, 'ego_field_damage_cap', 10],
  dmg_revise: [SF, 'dmg_revise_rate', 0.36],
  shield_revise: [SF, 'shield_revise_rate', 0.30],
  dmg_dec_c0: [SF, 'dmg_decrease_rate_0_value', -160],
  dmg_dec_curve: [SF, 'dmg_decrease_rate_curv_value', 300],
  shield_base_def: [SF, 'shield_cal_rate_for_base_def', 1],
  shield_add_def: [SF, 'shield_cal_rate_for_add_def', 0.5],
  stress_max: ['constant_meta', 'default_stress_max', 50],
};

function loadRules(cat) {
  if (cat.extras._battleRules) return cat.extras._battleRules;
  const r = {};
  for (const [k, [table, key, fb]] of Object.entries(RULE_SPEC)) {
    const row = cat.row(table, key);
    const v = row ? Number(String(row.value ?? '').trim()) : NaN;
    r[k] = Number.isFinite(v) ? v : fb;
  }
  const criMaxRaw = Number(String(cat.row('stat_list', 'S_CRI')?.max ?? '').trim());
  r.cri_max = Number.isFinite(criMaxRaw) && criMaxRaw > 0 ? criMaxRaw : 100;
  return (cat.extras._battleRules = r);
}

const ICC_BY_PREFIX = [
  ['tw:', 'content_tower'], ['hs:', 'content_hyperspace'], ['ea:', 'content_arena_main_battle'],
  ['tr:', 'content_combatant_trial'], ['em:', 'content_event_marble'],
  ['fso:', 'content_remnants_boss_penalty'], ['nd:', 'content_disaster_boss_penalty'],
  ['gr:', 'content_disaster_boss_rank'], ['gh:', 'content_disaster_boss_hunt'],
  ['sc:', 'content_story'], ['se:', 'content_story'], ['ssim:', 'content_story_simulation'],
];

const NODE_TYPE_ICC = {
  STORY_NODE_TYPE_SIMULATION_ABYSS: 'content_story_simulation_abyss',
  STORY_NODE_TYPE_ACCOUNT_TITLE: 'content_story_account_title',
};

export function contentConfigId(cat, stageKey, stageContent, dummy = false, stage = null) {
  const key = String(stageKey || '');
  // Dummy and Custom Fight are Save-Data test battles (not Chaos/roguelike): use non-Chaos
  // content_story_simulation (partner_ego_passive_active=NO, enable_stress_turn=NO, enable_stress_hit=YES)
  // instead of falling back to content_none (which maps to CONTENT_CHAOS_EMBODY_CHAOS).
  if (dummy || key.startsWith('cu:')) return 'content_story_simulation';
  if (key.startsWith('sim:')) {
    const r = stageContent ? cat.row(T_SIM_DEF, stageContent) : null;
    return r?.link_ingame_content_config_id || 'content_growth';
  }
  if (key.startsWith('ea:') && stage?.arena && !stage.arena.main) return 'content_arena_sub_battle';
  for (const [p, cid] of ICC_BY_PREFIX) if (key.startsWith(p)) return cid;
  const nodeRow = cat?.row?.('story_map(battle)@story_map_node', key);
  if (nodeRow?.node_type && NODE_TYPE_ICC[nodeRow.node_type]) return NODE_TYPE_ICC[nodeRow.node_type];
  return 'content_story_simulation';
}

export function charName(cat, charId) {
  const cid = String(charId);
  for (const t of ['char_base@char_base', 'char_base']) {
    const r = cat.row(t, cid);
    if (r?.name) { const n = cat.text(r.name); if (n) return n; }
  }
  return `char ${cid}`;
}

function ownStarterBases(cat, charId) {
  const r = cat.row(T_COMBATANT, String(charId)) || {};
  const out = [];
  for (let i = 1; i <= 4; i++) { const c = r[`start_${i}_link_card_id`]; if (c && c !== 'none') out.push(c); }
  return out;
}

export function ownCardBases(cat, charId) {
  const r = cat.row(T_COMBATANT, String(charId)) || {};
  const out = ownStarterBases(cat, charId);
  for (let i = 1; i <= 4; i++) { const c = r[`spark_card_${i}_link_card_id`]; if (c && c !== 'none') out.push(c); }
  return out;
}

function epiphanyVariants(cat, baseId) {
  const out = [];
  for (const r of cat.rows('card_r_spark', { link_card_id: baseId })) {
    const ch = r.change_link_card_id;
    if (ch && ch !== 'none' && cat.row('card', ch)) out.push({ id: ch, kind: String(r.id || '').split('_c_')[0] });
  }
  return out;
}

function outgameRsparkMaps(cat) {
  if (cat.extras._outgameRsparkMaps) return cat.extras._outgameRsparkMaps;
  const lbk = new Map(), pot = new Map(), lbkId = new Map(), potId = new Map();
  for (const r of cat.rows('card_r_spark')) {
    const rid = String(r.id || ''), src = r.link_card_id, dst = r.change_link_card_id;
    if (!src || !dst || dst === 'none') continue;
    if (rid.startsWith('lbk_') && !lbk.has(src)) { lbk.set(src, dst); lbkId.set(src, rid); }
    else if (rid.startsWith('pot_') && !pot.has(src)) { pot.set(src, dst); potId.set(src, rid); }
  }
  return (cat.extras._outgameRsparkMaps = { lbk, pot, lbkId, potId });
}

function upgradedCard(cat, chosen, base, upgrades) {
  const { lbk, pot } = outgameRsparkMaps(cat);
  if (upgrades.has(chosen)) { const to = lbk.get(chosen); if (to && cat.row('card', to)) return to; }
  if (chosen === base && upgrades.has(base)) { const to = lbk.get(base); if (to && cat.row('card', to)) return to; }
  if (upgrades.has(chosen) || (chosen === base && upgrades.has(base))) {
    for (const cand of [chosen + '_lbk', base + '_lbk']) if (cat.row('card', cand)) return cand;
  }
  if (upgrades.has('pot:' + chosen)) { const to = pot.get(chosen); if (to && cat.row('card', to)) return to; }
  if (chosen === base && upgrades.has('pot:' + base)) { const to = pot.get(base); if (to && cat.row('card', to)) return to; }
  return chosen;
}

function buildPool(cat) {
  if (cat.extras._buildPool) return cat.extras._buildPool;
  const s = new Set();
  for (const r of cat.rows('archive_card')) if (r.visible_on_build_preset === 'YES' && r.link_card_id) s.add(r.link_card_id);
  return (cat.extras._buildPool = s);
}

export function normalizeTeamSpec(team) {
  if (!Array.isArray(team)) return team;
  return team.map(entry => {
    if (!entry || typeof entry !== 'object') return entry;
    const e = structuredClone(entry);
    const hasPlv = e.partner_level !== undefined && e.partner_level !== null && e.partner_level !== '';
    const hasPlim = e.partner_limit !== undefined && e.partner_limit !== null && e.partner_limit !== '';
    const pv = e.partner;
    if (hasPlv || hasPlim) {
      if (pv && typeof pv === 'object' && pv.id) {
        if (hasPlv) pv.level = Math.max(1, intNum(e.partner_level, intNum(pv.level, 60)));
        if (hasPlim) pv.limit = Math.max(0, Math.min(4, intNum(e.partner_limit, intNum(pv.limit, 0))));
        e.partner = pv;
      } else if (typeof pv === 'string' && pv.trim()) {
        const po = { id: pv.trim(), level: 60, limit: 0 };
        if (hasPlv) po.level = Math.max(1, intNum(e.partner_level, 60));
        if (hasPlim) po.limit = Math.max(0, Math.min(4, intNum(e.partner_limit, 0)));
        e.partner = po;
      }
      delete e.partner_level;
      delete e.partner_limit;
    } else if (pv && typeof pv === 'object') {
      if (pv.level !== undefined && pv.level !== null) pv.level = Math.max(1, intNum(pv.level, 60));
      if (pv.limit !== undefined && pv.limit !== null) pv.limit = Math.max(0, Math.min(4, intNum(pv.limit, 0)));
    }
    if ('corruption' in e) {
      const cv = e.corruption && typeof e.corruption === 'object' ? e.corruption.id : e.corruption;
      const cs = String(cv ?? '').trim();
      if (cs && cs.toLowerCase() !== 'none') e.corruption = cs;
      else delete e.corruption;
    }
    return e;
  });
}

function presetPotential(cat, cid, plevel, level) {
  if (plevel <= 0) return {};
  const asc = ascendFor(cat, cid, level, null), out = {};
  for (const key of POT_KEYS) {
    for (let lv = plevel; lv >= 1; lv--) {
      const r = cat.row(T_CPOT, `${cid}${key}${String(lv).padStart(3, '0')}`) ||
                cat.row(T_CPOT, `${cid}${key}${String(lv).padStart(2, '0')}`);
      if (!r || intNum(r.unlock_combatant_ascend, 0) > asc) continue;
      out[r.node_num] = intNum(r.node_level, lv);
      break;
    }
  }
  return out;
}

function presetFragments(cat, pre) {
  const out = [];
  for (let i = 1; i <= 6; i++) {
    const item = pre[`piece_${i}_link_item_id`], pp = pre[`piece_${i}_link_piece_preset_id`];
    if (!_ok(item) || !_ok(pp)) continue;
    const it = cat.row(T_PIECE, item) || {}, p = cat.row(T_PPRE, pp);
    if (!p) continue;
    const grp = String(it.main_link_piece_option_group || '');
    const tail = grp.includes('_') ? grp.slice(grp.lastIndexOf('_') + 1) : grp;
    const slot = /^\d+$/.test(tail) ? Number(tail) : i;
    const rarity = RARITIES.find(r => `_${pp}_`.includes(`_${r}_`)) || 'legend';
    const subs = [];
    for (const k of [1, 2, 3, 4]) {
      const st = p[`sub_option_${k}_link_stat_list_id`];
      if (_ok(st)) subs.push({ stat: st, value: num(p[`sub_option_${k}_value`]) });
    }
    out.push({
      slot, set: it.link_piece_set_option_id || '', rarity,
      level: intNum(p.reinforce_level, 0),
      main: p.main_option_link_stat_list_id || '',
      main_value: num(p.main_option_value), subs, preset: true,
    });
  }
  return out;
}

function presetEntry(cat, cid, spec) {
  const s = String(spec || ''), ci = s.indexOf(':');
  const main = ci >= 0 ? s.slice(0, ci) : s, god = ci >= 0 ? s.slice(ci + 1) : '';
  const ent = { id: cid };
  if (_ok(main)) {
    const m = /^(rsp\d+|lbk|pot)_(c_.+)$/.exec(main);
    const ver = (m && cat.row('card', `${m[2]}_${m[1]}`)) ? `${m[2]}_${m[1]}` : null;
    if (ver) ent.id = ver; else ent.neutral = main;
  }
  if (_ok(god)) ent.divine = god;
  return ent;
}

function presetMember(cat, xid) {
  const x = cat.row(T_EXP, String(xid));
  if (!x) return null;
  const cid = String(x.combatant_link_char_base_id || x.original_link_char_base_id || '');
  if (!cat.row(T_COMBATANT, cid)) return null;
  const pre = cat.row(T_CPRE, x.combatant_link_combatant_preset_id || '') || {};
  const level = intNum(pre.char_level, 1) || 1, cards = [];
  for (let i = 1; i <= 11; i++) {
    const c = x[`deck_${i}_link_card_id`];
    if (_ok(c)) cards.push(presetEntry(cat, c, x[`deck_${i}_link_card_r_spark_id`]));
  }
  const star = Math.max(1, Math.min(5, intNum(x.relic_star_rating, 5) || 5)), gear = [];
  for (const k of ['equip_weapon_link_relic_id', 'equip_armor_link_relic_id', 'equip_acc_link_relic_id']) {
    if (_ok(x[k])) gear.push({ id: x[k], star });
  }
  const spec = {
    char_id: cid, level, friendship: 1, limit: intNum(pre.limit_break_level, 0),
    potential: presetPotential(cat, cid, intNum(pre.potential_level, 0), level),
    fragments: presetFragments(cat, pre), cards, gear, preset_id: String(xid),
  };
  const pid = String(x.supporter_link_char_base_id || '');
  if (_ok(pid)) {
    const sp = cat.row(T_SPRE, x.supporter_link_supporter_preset_id || '') || {};
    spec.partner = { id: pid, level: intNum(sp.char_level, 60) || 60, limit: intNum(sp.limit_break_level, 0) };
  }
  return spec;
}

function presetInfo(cat, node, stage = null) {
  let out = null, srow = null;
  if (node.startsWith(SC_PREFIX)) srow = contentsRow(cat, node.slice(SC_PREFIX.length));
  else if (node.startsWith(SE_PREFIX)) {
    const rest = node.slice(SE_PREFIX.length), ci = rest.lastIndexOf(':');
    srow = contentsRow(cat, ci >= 0 ? rest.slice(0, ci) : rest);
  }
  if (srow) {
    let r = _ok(srow.link_savedata_experience_id) ? srow : null;
    if (!r) {
      const g = srow.group;
      outer: for (const t of T_CONTENTS) {
        for (const row of cat.rows(t)) {
          if (row.group === g && row.contents_type === 'EPISODE_CONTENT_TEAM_SETTING' && _ok(row.link_savedata_experience_id)) {
            r = row; break outer;
          }
        }
      }
    }
    if (r) {
      const ids = lst(r.link_savedata_experience_id).map(v => { const s = String(v).trim(); return (s === '-1' || s === 'none' || !s) ? null : s; });
      out = { ids, type: 'STORY_TEAM', fill: true, source: r.id, cs: [], deck: [], order: false, no_stress: false };
    }
    if (node.startsWith(SE_PREFIX)) {
      let f = null;
      try { [, f] = encounterFight(cat, node); } catch (_) {}
      const smb = f?.smb ? cat.row(T_SMB, f.smb) : null;
      if (smb) {
        out ||= { ids: [], type: 'SCRIPTED', fill: true, source: smb.id, cs: [], deck: [], order: false, no_stress: false };
        const rows = cat.rows(T_DECK).filter(x => x.group === smb.link_card_deck_group)
          .sort((a, b) => intNum(a.order, 0) - intNum(b.order, 0));
        out.deck = rows.filter(x => _ok(x.link_card_id)).map(x => {
          let rs = '';
          try { rs = String((JSON.parse(x.additional_opt || '{}') || {}).r_spark || ''); } catch (_) {}
          return [x.link_card_id, intNum(x.owner_slot, 0), rs];
        });
        out.order = rows.some(x => x.deck_list_type === 'LIST_TYPE_ORDER');
        out.cs = lst(smb.link_cs_id).filter(_ok);
        out.no_stress = lst(smb.link_simulate_battle_custom_id).includes('mon_stress_none');
        out.scripted = smb.id;
      }
    }
    return out;
  }
  let st = stage;
  if (!st) { try { st = stageFor(cat, node); } catch (_) { return null; } }
  const comp = st.stage_component;
  const crow = comp ? (cat.row(T_COMPS[0], comp) || cat.row(T_COMPS[1], comp)) : null;
  if (crow && _ok(crow.link_savedata_experience_id)) {
    const typ = crow.savedata_experience_type || 'SLOT_CHANGEABLE';
    let ids = lst(crow.link_savedata_experience_id).filter(_ok).map(String);
    if (typ === 'LIST') ids = ids.slice(0, 3);
    out = { ids, type: typ, fill: String(crow.party_incomplete_enable || 'FALSE').toUpperCase() !== 'TRUE', source: comp, cs: [], deck: [], order: false, no_stress: false };
  }
  if (out && node.startsWith(TR_PREFIX)) {
    const rest = node.slice(TR_PREFIX.length), ci = rest.lastIndexOf(':');
    const trow = cat.row(T_TRIAL, ci >= 0 ? rest.slice(0, ci) : rest) || {};
    out.cs = lst(trow.link_cs_id).filter(_ok);
  } else if (out && node.startsWith(EM_PREFIX)) {
    const erow = cat.row(T_EVM, node.slice(EM_PREFIX.length)) || {};
    out.cs = lst(erow.link_cs_id).filter(_ok);
  }
  return out;
}

function presetTeam(cat, node, own, stage = null, notes = []) {
  const inf = presetInfo(cat, node, stage);
  if (!inf || (!inf.ids.length && !inf.deck.length)) return [own, null];
  let slots = inf.ids.slice(0, 3).map(x => (x ? presetMember(cat, x) : null));
  if (inf.deck.length && !slots.some(Boolean)) {
    const chars = new Map();
    for (const [cid, slot] of inf.deck) {
      const p = cid.split('_');
      if (p.length > 1 && /^\d+$/.test(p[1]) && !chars.has(slot)) chars.set(slot, p[1]);
    }
    slots = Array.from(chars.keys()).sort((a, b) => a - b).slice(0, 3).map(s => ({ char_id: chars.get(s), level: 60, friendship: 1, limit: 0 }));
    notes.push("scripted fight: team made from the deck's card owners (level 60, UNK-157)");
  }
  const ownCopy = (own || []).map(m => ({ ...m }));
  const taken = new Set(slots.filter(Boolean).map(m => String(m.char_id)));
  const spare = ownCopy.filter(m => !taken.has(String(m.char_id)));
  const out = [];
  for (let i = 0; i < 3; i++) {
    let m = i < slots.length ? slots[i] : null;
    if (!m && inf.fill && spare.length) { m = spare.shift(); m._own = true; }
    if (m) out.push(m);
  }
  if (inf.deck.length) {
    const bySlot = new Map();
    for (const [cid, slot, rs] of inf.deck) {
      let a = bySlot.get(slot); if (!a) { a = []; bySlot.set(slot, a); }
      a.push(presetEntry(cat, cid, rs));
    }
    for (let i = 0; i < out.length; i++) out[i].cards = bySlot.get(i) || [];
  }
  return [out.length ? out : own, inf];
}

export function presetSummary(cat, key) {
  const inf = presetInfo(cat, key);
  if (!inf || (!inf.ids.length && !inf.deck.length)) return null;
  const mem = inf.ids.slice(0, 3).map(x => {
    const m = x ? presetMember(cat, x) : null;
    return m ? { name: charName(cat, m.char_id), level: m.level, char_id: m.char_id, cards: m.cards.length } : null;
  });
  return {
    type: inf.type, members: mem, fill: inf.fill, cs: [...(inf.cs || [])],
    scripted: Boolean(inf.deck.length), deck: inf.deck.length,
    order: Boolean(inf.order), no_stress: Boolean(inf.no_stress),
  };
}

function layeredOf(kw) { return layeredStat(kw.base, { partnerBase: kw.partner_base || 0, rateOut: kw.rate_out || 0, atkDefRateOut: kw.atk_def_rate_out || 0, addOut: kw.add_out || 0, cal: kw.cal || 0, rateIn: kw.rate_in || 0, addIn: kw.add_in || 0 }); }
function lineAdd(line, src, d) { if (typeof line.add === "function") line.add(src, d); else { line.value += d; line.parts.push([src, d]); } }
function defShieldOf(line, addRate = 0.5, baseRate = 1) {
  let s = 0; for (const [src, a] of line.parts) s += _isAdded(src) ? a * addRate : a * baseRate; return s;
}
function baseDefOf(line) {
  let s = 0; for (const [src, a] of line.parts) if (!_isAdded(src)) s += a; return s;
}

const STAT_NOTE_LABEL = {
  S_RED_DMG_RATE: 'Passion Dmg', S_GREEN_DMG_RATE: 'Order Dmg', S_BLUE_DMG_RATE: 'Justice Dmg',
  S_PURPLE_DMG_RATE: 'Void Dmg', S_ORANGE_DMG_RATE: 'Instinct Dmg',
  S_ADDI_ATK_DMG_RATE: 'Extra Attack Dmg', S_DOT_ATK_DMG_RATE: 'DoT Dmg',
  S_CHARGING_POWER: 'EP Charge', S_CHARGING_POWER_INC_ADD: 'EP Charge',
  S_HP_MAX_UP_PCT: 'Max HP',
};
export function statNoteName(stat) {
  if (STAT_NOTE_LABEL[stat]) return STAT_NOTE_LABEL[stat];
  const mt = LAYER_STAT_RE.exec(stat);
  if (mt) return mt[1];
  return String(stat || '').replace(/^S_/, '').replace(/_(INC_ADD|INC_RATE|RATE|ADD|OUT|IN)\b/g, '').replace(/_/g, ' ');
}

export function applyStatUps(m, ups, notes, rules = null) {
  const shieldAdd = rules?.shield_add_def ?? 0.5;
  const criMax = rules?.cri_max ?? 100;
  for (const [stat, v, lbl] of ups) {
    if (!v) continue;
    const mt = LAYER_STAT_RE.exec(stat);
    let s_, layer;
    if (stat === 'S_HP_MAX_UP_PCT') { s_ = 'hp'; layer = 'rate_in'; }
    else if (mt) { s_ = mt[1].toLowerCase(); layer = mt[2].toLowerCase(); }
    else if (stat === 'S_CRI' || stat === 'S_CRI_INC_ADD' || stat === 'S_CRI_INC_ADD_IN') {
      m.cri = Math.min(criMax, m.cri + v); notes.push(`${m.name}: ${lbl} Crit ${v >= 0 ? '+' : ''}${fmtNum(v)}%`); continue;
    } else if (stat === 'S_CRI_DMG_RATE') {
      m.cri_dmg += v; notes.push(`${m.name}: ${lbl} Crit Dmg ${v >= 0 ? '+' : ''}${fmtNum(v)}%`); continue;
    } else {
      m.stat_extra[stat] = (m.stat_extra[stat] || 0) + v;
      const pct = /RATE|PCT/.test(stat) ? '%' : '';
      notes.push(`${m.name}: ${lbl} ${statNoteName(stat)} ${v >= 0 ? '+' : ''}${fmtNum(v)}${pct}`); continue;
    }
    const lay = m.layers?.[s_];
    const isRate = layer === 'rate_in' || layer === 'rate_out';
    if (!lay) { notes.push(`${m.name}: ${lbl} ${statNoteName(stat)} ${v >= 0 ? '+' : ''}${fmtNum(v)}${isRate ? '%' : ''} skipped`); continue; }
    const old = layeredOf(lay);
    lay[layer] = (lay[layer] || 0) + v;
    const d = layeredOf(lay) - old;
    m[ATTR_MAP[s_]] += d;
    if (s_ === 'def') m.def_shield += d * shieldAdd;
    (m.stat_parts[s_] ||= []).push([lbl, d]);
    notes.push(`${m.name}: ${lbl} ${s_.toUpperCase()} ${v >= 0 ? '+' : ''}${fmtNum(v)}${isRate ? '%' : ''} → ${s_.toUpperCase()} ${d >= 0 ? '+' : ''}${fmtNum(d)}`);
  }
}

function applyPartner(cat, cid, spec, st, fragLayers, equipFlat, potRate) {
  let info = null, ps = null, rates = null, rows = [];
  if (spec?.id) {
    const pid = String(spec.id);
    info = partnerList(cat).find(p => p.id === pid) || null;
    if (info) {
      const mcls = (cat.row(T_COMBATANT, cid) || {}).link_base_class_define_id || '';
      ps = partnerStats(cat, pid, intNum(spec.level, 60), spec.ascend ?? null);
      rows = partnerPassives(cat, pid, intNum(spec.limit, 0), mcls);
      rates = partnerStatRates(cat, rows);
    }
  }
  const zero = { rate_out: 0, add_out: 0 }, layers = {};
  for (const s of ['atk', 'def', 'hp']) {
    const line = st[s];
    let fr = 0; for (const [src, a] of line.parts) if (src.startsWith('friendship')) fr += a;
    const base = line.value - fr, fl = fragLayers?.[s] || zero, eq = equipFlat?.[s] || 0;
    const rt = rates ? rates[s] : { rate_out: 0, rate_in: 0, add_in: 0 };
    const pb = ps ? (ps[s].base + ps[s].add_out) : 0;
    const kw = { base, partner_base: 0, rate_out: 0, add_out: fr, rate_in: 0, add_in: 0 };
    let cur = line.value;
    const pr = potRate?.[s] || 0;
    if (pr) { kw.rate_out += pr; const v = layeredOf(kw); lineAdd(line, 'potential', v - cur); cur = v; }
    if (info) { kw.partner_base = pb; kw.rate_out += rt.rate_out; kw.rate_in = rt.rate_in; kw.add_in = rt.add_in; const v = layeredOf(kw); lineAdd(line, `partner ${info.name}`, v - cur); cur = v; }
    if (fl.rate_out || fl.add_out) { kw.rate_out += fl.rate_out; kw.add_out += fl.add_out; const v = layeredOf(kw); lineAdd(line, 'fragments', v - cur); cur = v; }
    if (eq) { kw.add_in += eq; const v = layeredOf(kw); lineAdd(line, 'equipment', v - cur); cur = v; }
    layers[s] = kw;
  }
  const sts = [], passiveIds = {};
  for (const row of rows) {
    const vals = lst(row.cs_add_value), css = lst(row.link_cs_id), rid = String(row.id || '');
    for (let i = 0; i < css.length; i++) {
      sts.push([css[i], intNum(i < vals.length ? vals[i] : 1, 1) || 1]);
      if (rid && !(css[i] in passiveIds)) passiveIds[css[i]] = rid;
    }
  }
  return { info, sts, passiveIds, layers };
}

export function buildMember(cat, spec, slot = 0, notes = []) {
  const rules = loadRules(cat), cid = String(spec.char_id), level = intNum(spec.level, 1);
  const st = statsFor(cat, cid, { level, ascend: spec.ascend ?? null, friendship: intNum(spec.friendship, 1) });
  const base = loadCombatant(cat, cid), limit = intNum(spec.limit, 0);
  const asc = ascendFor(cat, cid, level, spec.ascend ?? null);
  const [bought, pnotes] = potValidate(cat, cid, spec.potential || {}, asc);
  const [prows, pnotes2] = potActive(cat, cid, bought, limit);
  const peff = potEffects(cat, cid, prows);

  let statuses = [];
  const upgrades = new Set(), labels = {}, breakCsChanges = {};
  const lgrp = base.link_combatant_limit_break_group || `limit_${cid}`;
  const lbRows = cat.rows(T_LIMIT, { group: lgrp }).slice().sort((a, b) => intNum(a.break_level) - intNum(b.break_level));
  for (const lb of lbRows) {
    const lvl = intNum(lb.break_level);
    if (lvl === 0 || lvl > limit) continue;
    const bt = lb.break_type || '', vals = lst(lb.break_value).map(v => intNum(v));
    if (!vals.length) vals.push(1);
    if (bt === 'BREAK_TYPE_BATTLE_CS_ADD' || bt === 'BREAK_TYPE_BATTLE_CS_ADD_OVERWRITE') {
      if (bt.endsWith('OVERWRITE')) statuses = [];
      const css = lst(lb.link_cs_id);
      for (let i = 0; i < css.length; i++) { statuses.push([css[i], i < vals.length ? vals[i] : vals[0]]); labels[css[i]] = lvl; }
    } else if (bt === 'BREAK_TYPE_BATTLE_CS_CHANGE') {
      const css = lst(lb.link_cs_id);
      if (css.length >= 2 && css[0] && css[1]) breakCsChanges[css[0]] = css[1];
    } else if (bt === 'BREAK_TYPE_CARD_R_SPARK') {
      for (const c of lst(lb.link_card_id)) upgrades.add(c);
    } else if (bt !== 'BREAK_TYPE_POTENTIAL_LEVEL_UP') {
      notes.push(`${cid} E${lvl}: unknown break type ${bt}`);
    }
  }

  const frag = fragmentStats(cat, spec.fragments), gear = gearStats(cat, spec.gear);
  const potRate = { atk: peff.stat.S_ATK_INC_RATE_OUT || 0, def: peff.stat.S_DEF_INC_RATE_OUT || 0, hp: peff.stat.S_HP_INC_RATE_OUT || 0 };
  const { info: partnerInfo, sts: partnerSts, passiveIds: partnerPassiveIds, layers } = applyPartner(cat, cid, spec.partner, st, frag.layers, gear.flat, potRate);
  statuses.push(...partnerSts);

  const m = {
    uid: `c${cid}`, name: charName(cat, cid), char_id: cid, slot,
    atk: st.atk.value, defense: st.def.value,
    def_shield: defShieldOf(st.def, rules.shield_add_def, rules.shield_base_def),
    hp_part: st.hp.value,
    cri: base.crit.s_cri, cri_dmg: base.crit.s_cri_dmg_rate, weak_rate: base.crit.s_weak_ego_dmg_rate,
    limit_level: limit, reinforce: { ...peff.reinforce },
    stat_extra: {}, charging: 0, stress: 0, stress_max: Math.trunc(rules.stress_max ?? 50), stress_dec_pct: 0, skill_ev_add: {}, layers,
  };

  const crow = cat.row(T_COMBATANT, cid) || {}, sheet = { ...frag.sheet };
  for (const [k, v] of Object.entries(peff.stat)) {
    if (k === 'S_ATK_INC_RATE_OUT' || k === 'S_DEF_INC_RATE_OUT' || k === 'S_HP_INC_RATE_OUT') continue;
    const sk = sheetKey(k); sheet[sk] = (sheet[sk] || 0) + v;
  }
  m.charging = num(crow.s_charging_power, 0) + (sheet.S_CHARGING_POWER || 0);
  m.cri += sheet.S_CRI || 0;
  m.cri_dmg += sheet.S_CRI_DMG_RATE || 0;
  for (const col of ['red', 'green', 'blue', 'orange', 'purple', 'addi_atk', 'dot_atk']) {
    const k = `S_${col.toUpperCase()}_DMG_RATE`, v = num(crow[`s_${col}_dmg_rate`], 0) + (sheet[k] || 0);
    if (v) m.stat_extra[k] = v;
  }

  // Match CharacterProc.calcStatus -> getPotentialBaseStatus: evaluate conditional
  // potential thresholds against out-of-battle stats (before partner rate_in/add_in
  // and equipment flat/stat_up in-battle modifiers).
  const oobOf = ly => layeredOf({ base: ly.base, partner_base: ly.partner_base, rate_out: ly.rate_out, add_out: ly.add_out, rate_in: 0, add_in: 0 });
  const pbase = {
    S_ATK: oobOf(layers.atk), S_DEF: oobOf(layers.def), S_HP: oobOf(layers.hp), S_CRI: m.cri, S_CRI_DMG_RATE: m.cri_dmg,
    S_CHARGING_POWER: m.charging, S_WEAK_EGO_DMG_RATE: m.weak_rate, S_ADDI_ATK_DMG_RATE: 0, S_DOT_ATK_DMG_RATE: 0, ...m.stat_extra,
  };
  for (const n of [...pnotes, ...pnotes2]) notes.push(`${m.name}: ${n}`);
  const adds = potAnotherStat(peff.another, pbase);
  for (const [k, v] of Object.entries(adds)) {
    if (!v) continue;
    if (k === 'S_ATK_INC_RATE_OUT' || k === 'S_DEF_INC_RATE_OUT' || k === 'S_HP_INC_RATE_OUT') {
      const s3 = k === 'S_HP_INC_RATE_OUT' ? 'hp' : k.slice(2, 5).toLowerCase();
      layers[s3].rate_out = (layers[s3].rate_out || 0) + v;
      const nv = layeredOf(layers[s3]);
      lineAdd(st[s3], 'potential (stat condition)', nv - st[s3].value);
      if (s3 === 'atk') m.atk = st.atk.value;
      else if (s3 === 'def') { m.defense = st.def.value; m.def_shield = defShieldOf(st.def, rules.shield_add_def, rules.shield_base_def); }
      else m.hp_part = st.hp.value;
      continue;
    }
    const sk = sheetKey(k);
    if (sk === 'S_CRI') m.cri += v;
    else if (sk === 'S_CRI_DMG_RATE') m.cri_dmg += v;
    else if (sk === 'S_CHARGING_POWER') m.charging += v;
    else if (sk === 'S_WEAK_EGO_DMG_RATE') m.weak_rate += v;
    else m.stat_extra[sk] = (m.stat_extra[sk] || 0) + v;
  }
  m.skill_ev_add = potSkillEvAdd(peff.skill, pbase, gRound);
  m.stress_dec_pct = peff.stress_dec || 0;
  const potCs = potCsAdds(peff.cs, pbase);
  for (const [c, n] of potCs) statuses.push([c, n]);
  m.base_def = baseDefOf(st.def);
  m.stat_parts = {
    atk: st.atk.parts.map(([src, a]) => [src, round2(a)]),
    def: st.def.parts.map(([src, a]) => [src, round2(a)]),
    hp: st.hp.parts.map(([src, a]) => [src, round2(a)]),
  };
  m._pot_bought = { ...bought };
  m._pot_node_ids = prows.map(r => String(r.id)).filter(Boolean);
  m._pot_info = {
    bought: { ...bought }, ascend: asc, stat: { ...peff.stat }, another: adds,
    skill_ev_add: { ...m.skill_ev_add }, cs: potCs.map(([c, n]) => [c, n]),
    cards: Array.from(new Set(peff.rspark_cards)).sort(),
    chaos: peff.chaos.map(([, n]) => n), node_ids: m._pot_node_ids,
  };
  const rawCorr = spec.corruption && typeof spec.corruption === 'object' ? spec.corruption.id : spec.corruption;
  const corr = corruptionEffects(cat, rawCorr);
  m.corruption = corr.id || '';
  m.corruption_name = corr.name || '';
  m._corruption_labels = {};
  m._gear_labels = {};
  for (const [c, , lbl] of [...frag.statuses, ...gear.statuses]) m._gear_labels[c] = lbl;
  for (const [c, , lbl] of corr.statuses) {
    m._gear_labels[c] = lbl;
    m._corruption_labels[c] = lbl;
  }
  for (const [c, , eid] of potCs) if (!(c in m._gear_labels)) m._gear_labels[c] = 'Potential ' + eid.split('_').slice(1, 3).join('_');
  m._engrave_independent = gear.engrave_independent;
  m._gear_sub_labels = gear.sub_labels || {};
  m._gear_descs = { ...(gear.descs || {}), ...(corr.descs || {}) };
  for (const [c, n] of [...frag.statuses, ...gear.statuses, ...corr.statuses]) statuses.push([c, n]);
  m._b2_unsupported = [...frag.unsupported, ...gear.unsupported, ...corr.unsupported];

  const hpPct = gear.stat_up.filter(u => u[0] === 'S_HP_MAX_UP_PCT');
  applyStatUps(m, [...gear.stat_up.filter(u => u[0] !== 'S_HP_MAX_UP_PCT'), ...corr.stat_up], notes, rules);
  m._team_ups = [...gear.team_up, ...hpPct];
  m._collapse_sub = gear.collapse_sub || 0;
  m._gear_passives = (gear.passives || []).map(p => ({ ...p, linked_type: 'EQUIPMENT', owner: m.uid }));
  for (const n of [...frag.notes, ...gear.notes, ...corr.notes]) notes.push(`${m.name}: ${n}`);

  m._ego_labels = labels;
  m._partner_labels = partnerInfo ? Object.fromEntries(partnerSts.map(([c]) => [c, partnerInfo.name])) : {};
  m._partner_passive_ids = partnerInfo ? { ...partnerPassiveIds } : {};
  const potCsEffIds = {};
  for (const [c, , eid] of potCs) {
    const s = String(eid || '');
    if (s) (potCsEffIds[c] ||= []).push(s);
  }
  m._pot_cs_eff_ids = potCsEffIds;
  m.partner_id = partnerInfo ? partnerInfo.id : '';
  m.partner_limit = partnerInfo ? Math.max(0, Math.min(4, intNum(spec.partner?.limit, 0))) : 0;
  m.partner_name = partnerInfo ? partnerInfo.name : '';
  m.partner_card = partnerInfo ? partnerInfo.card : '';
  m._upgrades = new Set(upgrades);
  for (const c of peff.rspark_cards) m._upgrades.add('pot:' + c);
  const { lbkId, potId } = outgameRsparkMaps(cat);
  const breakRspark = {};
  for (const c of upgrades) { const rid = lbkId.get(c); if (rid) breakRspark[c] = rid; }
  for (const c of peff.rspark_cards) { const rid = potId.get(c); if (rid && !(c in breakRspark)) breakRspark[c] = rid; }
  m._break_r_spark_cards = breakRspark;
  m._break_cs_changes = breakCsChanges;
  m._deck_spec = Array.isArray(spec.deck) ? [...spec.deck] : [];
  m._deck_copies = Array.isArray(spec.copies) ? spec.copies.map(x => Math.max(0, Math.min(9, intNum(x)))) : [];
  m._class_id = String(crow.link_base_class_define_id || '');
  m.cls = m._class_id.toUpperCase();
  m.ego = String(crow.link_ego_type_id || '');
  m._cards_spec = Array.isArray(spec.cards) ? spec.cards : null;
  const ego = crow.collapse_skill_link_card_id || '';
  m.ego_skill = (ego && ego !== 'none') ? upgradedCard(cat, ego, ego, m._upgrades) : '';
  const bcsIds = lst(crow.battle_start_link_cs_id), bcsVals = lst(crow.battle_start_cs_value);
  m._battle_start_cs = new Set(bcsIds);
  for (let i = 0; i < bcsIds.length; i++) statuses.push([bcsIds[i], intNum(i < bcsVals.length ? bcsVals[i] : 1, 1) || 1]);
  return [m, statuses];
}

function memberDeck(cat, m) {
  const bases = ownCardBases(cat, m.char_id), chosen = m._deck_spec || [], copies = m._deck_copies || [], out = [];
  for (let i = 0; i < bases.length; i++) {
    const b = bases[i];
    let c = (i < chosen.length && chosen[i]) ? chosen[i] : b;
    if (c !== b && !epiphanyVariants(cat, b).some(v => v.id === c)) c = b;
    const n = i < copies.length ? copies[i] : 1, up = upgradedCard(cat, c, b, m._upgrades || new Set());
    for (let k = 0; k < n; k++) out.push(up);
  }
  return out;
}

function memberCards(cat, m, notes = [], { withIndex = false, warns = null } = {}) {
  const wlist = warns || notes, spec = m._cards_spec;
  if (!spec) return memberDeck(cat, m).map((c, idx) => (withIndex ? [c, [], c, idx] : [c, [], c]));
  const bases = ownCardBases(cat, m.char_id), verOf = new Map(bases.map(b => [b, b]));
  for (const b of bases) for (const v of epiphanyVariants(cat, b)) if (v.kind.startsWith('rsp') || v.kind === 'pot' || v.kind === 'lbk') verOf.set(v.id, b);
  const pool = buildPool(cat), data = gameDataFor(cat), knownSup = supportSparks(cat), out = [];
  for (let idx = 0; idx < spec.length; idx++) {
    const ent = typeof spec[idx] === 'string' ? { id: spec[idx] } : (spec[idx] || {});
    if (ent.removed) continue;
    const cid = String(ent.id || '');
    let base;
    if (verOf.has(cid)) base = verOf.get(cid);
    else if ((pool.has(cid) || Boolean(cardGrades(cat, cid))) && cat.row('card', cid)) base = cid;
    else if (cat.row('card', cid)) { base = cid; wlist.push(`${m.name}: ${data.cardName(cid)} is not one of their cards or a deck-builder card (the game would not allow it)`); }
    else { notes.push(`${m.name}: card ${JSON.stringify(cid)} is not in the game data -- left out`); continue; }
    let neutral = String(ent.neutral || ''), divine = String(ent.divine || '');
    if (neutral && !sparkRow(data, neutral)) { notes.push(`${m.name}: Neutral Epiphany ${neutral} is not in the game data -- left out`); neutral = ''; }
    if (divine && !sparkRow(data, divine)) { notes.push(`${m.name}: Divine Epiphany ${divine} is not in the game data -- left out`); divine = ''; }
    if (neutral && isSignatureVersion(data, base, cid)) wlist.push(`${m.name}: ${data.cardName(cid)} already has a Signature Epiphany; the game would not add a Neutral one (${neutral})`);
    else if (neutral) {
      const why = eligible(data, base, neutral, { versionId: cid, klass: m._class_id }), r = sparkRow(data, neutral);
      if (why.length || (r && isDivine(r))) wlist.push(`${m.name}: the game would not offer Neutral Epiphany ${neutral} on ${data.cardName(cid)}: ${why.join('; ') || 'it is a Divine Epiphany'}`);
    }
    if (divine) {
      const why = eligible(data, base, divine, { versionId: cid, klass: m._class_id, main: neutral || null }), r = sparkRow(data, divine);
      if (why.length || !(r && isDivine(r))) wlist.push(`${m.name}: the game would not offer Divine Epiphany ${divine} on ${data.cardName(cid)}: ${why.join('; ') || 'it is a Neutral Epiphany'}`);
    }
    const rawSup = ent.support || [], sup = (typeof rawSup === 'string' ? [rawSup] : rawSup).map(String).filter(Boolean), keepSup = [];
    for (const sid of sup) {
      if (!sparkRow(data, sid)) { notes.push(`${m.name}: support Epiphany ${sid} is not in the game data -- left out`); continue; }
      keepSup.push(sid);
      const k = knownSup[sid];
      if (!k) { wlist.push(`${m.name}: ${sid} on ${data.cardName(cid)} is not a partner support Epiphany`); continue; }
      if (String(m.partner_id || '') !== k.partner) wlist.push(`${m.name}: support Epiphany ${k.passive || sid} on ${data.cardName(cid)} -- the game grants it only with ${k.partner_name} as ${m.name}'s partner`);
      if (!bases.includes(base) || (cat.row('card', base) || {}).rarity !== 'RARITY_UNIQUE') wlist.push(`${m.name}: support Epiphany ${k.passive || sid} on ${data.cardName(cid)} -- the game puts it on ${m.name}'s Mythic card only`);
    }
    const played = verOf.has(base) ? upgradedCard(cat, cid, base, m._upgrades || new Set()) : cid;
    const extra = [], rids = (ent.engrave || []).map(String).filter(Boolean).filter(rid => {
      if (!reward(cat, rid)) { notes.push(`${m.name}: engraving ${JSON.stringify(rid)} is not in the game data -- left out`); return false; }
      return true;
    });
    if (rids.length) { for (const w of checkCard(cat, cid, rids, m._class_id, data.cardName(cid))) wlist.push(`${m.name}: ${w}`); extra.push(...rids); }
    let des = ent.desire;
    if (!des || !Object.keys(des).length) { const di = desireCard(cat, cid); if (di) des = desireDefault(di); }
    for (const [t, n] of Object.entries(des || {})) {
      if (!DESIRE_TALENTS.includes(t)) { notes.push(`${m.name}: Desire keyword ${JSON.stringify(t)} unknown -- left out`); continue; }
      extra.push(desireId(t, intNum(n, 0)));
    }
    const sp = [neutral, divine].filter(Boolean).concat(keepSup, extra);
    out.push(withIndex ? [played, sp, base, idx] : [played, sp, base]);
  }
  return out;
}

export function makeCardObj(data, uid, cid, owner) {
  const cr = data.card(cid);
  return {
    uid, card_id: cid, owner, name: data.cardName(cid),
    cost: intNum(cr.cost, 0), base_cost: intNum(cr.cost, 0),
    category: cr.card_category || '', sort: cr.sort || '',
    talents: lst(cr.talent), extra_talents: [], eff_ids: lst(cr.link_skill_eff_id),
    target_ui: cr.target_for_ui || 'TARGET_NONE',
    sparks: [], spark_eff_ids: [], spark_passive_ids: [], eid_auto: [], add_sorts: [],
    spark_value: {}, spark_count: {}, spark_pct: {}, value_adds: {},
    statuses: [], disabled_effs: new Set(),
  };
}

export function applyHpMaxPctFix(members, party) {
  const allUps = [];
  for (const src of members || []) {
    for (const u of src?._team_ups || []) {
      if (Array.isArray(u) && u[0] === 'S_HP_MAX_UP_PCT') allUps.push([src, u]);
    }
  }
  if (!allUps.length) return;
  const totPct = allUps.reduce((s, [, u]) => s + num(u[1]), 0);
  if (Math.abs(totPct) < 1e-9) return;
  let changed = false;
  for (const m of members) {
    const lay = m?.layers?.hp; if (!lay) continue;
    const oldAdd = num(lay.add_in); if (oldAdd <= 0) continue;
    const oldHp = num(m.hp_part);
    lay.add_in = Math.round((oldAdd + oldAdd * (totPct / 100)) * 1e6) / 1e6;
    const newHp = layeredOf(lay), delta = newHp - gRound(oldHp);
    if (delta !== 0) {
      m.hp_part = newHp;
      const hpParts = m.stat_parts?.hp;
      if (Array.isArray(hpParts)) {
        let rem = delta;
        for (const [src, u] of allUps) {
          const lbl = String(u[2] || ''); if (!lbl) continue;
          const tag = `${lbl} (${src.name}, team)`, share = allUps.length === 1 ? delta : gRound(oldAdd * (num(u[1]) / 100));
          for (let pi = hpParts.length - 1; pi >= 0; pi--) {
            if (hpParts[pi][0] === tag) { hpParts[pi] = [tag, round2(hpParts[pi][1] + share)]; rem -= share; break; }
          }
        }
        if (rem !== 0 && hpParts.length) { const last = hpParts[hpParts.length - 1]; hpParts[hpParts.length - 1] = [last[0], round2(last[1] + rem)]; }
      }
      changed = true;
    }
  }
  if (changed && party) {
    const newMax = Math.max(1, members.reduce((s, x) => s + gRound(num(x.hp_part)), 0));
    party.max_hp = newMax; party.hp = newMax;
  }
}

function classifyOrigin(membersByUid, holderUid, csId, source) {
  const u = holderUid ? membersByUid.get(holderUid) : null;
  if (u) {
    if (csId in (u._partner_labels || {})) return 'TACTIC_PASSIVE';
    const potCs = u._pot_info?.cs || [];
    if (potCs.some(x => (Array.isArray(x) ? x[0] === csId : (typeof x === 'string' ? x === csId : x?.cs_id === csId)))) return 'POTENTIAL';
    if (csId in (u._corruption_labels || {})) return 'BATTLE_START_CS';
    if (csId in (u._gear_labels || {})) return 'RELIC';
    if (csId in (u._ego_labels || {})) return 'LIMIT_BREAK';
    if (u._battle_start_cs?.has(csId)) return 'BATTLE_START_CS';
  }
  if (/^(?:syn_|des_cs_)/.test(csId)) return 'FATE';
  if (/^(?:eq_|set_|mem_|engr_)/.test(csId)) return 'RELIC';
  if (csId.startsWith('cs06_')) return 'LIMIT_BREAK';
  const src = String(source || '').toLowerCase();
  if (src.includes('singularity')) return 'SINGULARITY';
  if (src.includes('fate') || src.includes('synergy')) return 'FATE';
  if (src.includes('partner')) return 'TACTIC_PASSIVE';
  if (src.includes('potential')) return 'POTENTIAL';
  if (/(?:gear|equip|memory|engraving|relic|set)/.test(src)) return 'RELIC';
  if (/(?:stage|rift|fso|arena|tower|nebula|season|preset|penalty|boss)/.test(src)) return 'STAGE_CS';
  if (/(?:ego|limit|manifest)/.test(src)) return 'LIMIT_BREAK';
  return 'BATTLE_START_CS';
}

// Exact CPython 3 random.Random(str).shuffle (SHA-512 seed v2 + MT19937 + _randbelow_with_getrandbits)
// Deterministic MT19937 + SHA-512 shuffle for reproducible EP-slot assignment.
const SHA512_K = [
  0x428a2f98d728ae22n,0x7137449123ef65cdn,0xb5c0fbcfec4d3b2fn,0xe9b5dba58189dbbcn,0x3956c25bf348b538n,0x59f111f1b605d019n,0x923f82a4af194f9bn,0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n,0x12835b0145706fben,0x243185be4ee4b28cn,0x550c7dc3d5ffb4e2n,0x72be5d74f27b896fn,0x80deb1fe3b1696b1n,0x9bdc06a725c71235n,0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n,0xefbe4786384f25e3n,0x0fc19dc68b8cd5b5n,0x240ca1cc77ac9c65n,0x2de92c6f592b0275n,0x4a7484aa6ea6e483n,0x5cb0a9dcbd41fbd4n,0x76f988da831153b5n,
  0x983e5152ee66dfabn,0xa831c66d2db43210n,0xb00327c898fb213fn,0xbf597fc7beef0ee4n,0xc6e00bf33da88fc2n,0xd5a79147930aa725n,0x06ca6351e003826fn,0x142929670a0e6e70n,
  0x27b70a8546d22ffcn,0x2e1b21385c26c926n,0x4d2c6dfc5ac42aedn,0x53380d139d95b3dfn,0x650a73548baf63den,0x766a0abb3c77b2a8n,0x81c2c92e47edaee6n,0x92722c851482353bn,
  0xa2bfe8a14cf10364n,0xa81a664bbc423001n,0xc24b8b70d0f89791n,0xc76c51a30654be30n,0xd192e819d6ef5218n,0xd69906245565a910n,0xf40e35855771202an,0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n,0x1e376c085141ab53n,0x2748774cdf8eeb99n,0x34b0bcb5e19b48a8n,0x391c0cb3c5c95a63n,0x4ed8aa4ae3418acbn,0x5b9cca4f7763e373n,0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn,0x78a5636f43172f60n,0x84c87814a1f0ab72n,0x8cc702081a6439ecn,0x90befffa23631e28n,0xa4506cebde82bde9n,0xbef9a3f7b2c67915n,0xc67178f2e372532bn,
  0xca273eceea26619cn,0xd186b8c721c0c207n,0xeada7dd6cde0eb1en,0xf57d4f7fee6ed178n,0x06f067aa72176fban,0x0a637dc5a2c898a6n,0x113f9804bef90daen,0x1b710b35131c471bn,
  0x28db77f523047d84n,0x32caab7b40c72493n,0x3c9ebe0a15c9bebcn,0x431d67c49c100d4cn,0x4cc5d4becb3e42b6n,0x597f299cfc657e2an,0x5fcb6fab3ad6faecn,0x6c44198c4a475817n,
];
const M64 = 0xffffffffffffffffn;
const rotr64 = (x, n) => ((x >> n) | (x << (64n - n))) & M64;
function sha512Bytes(msg) {
  const bitLen = BigInt(msg.length) * 8n;
  const padLen = ((msg.length + 17 + 127) >> 7) << 7;
  const buf = new Uint8Array(padLen);
  buf.set(msg); buf[msg.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(padLen - 16, 0n, false);
  dv.setBigUint64(padLen - 8, bitLen, false);
  let h0=0x6a09e667f3bcc908n,h1=0xbb67ae8584caa73bn,h2=0x3c6ef372fe94f82bn,h3=0xa54ff53a5f1d36f1n,
      h4=0x510e527fade682d1n,h5=0x9b05688c2b3e6c1fn,h6=0x1f83d9abfb41bd6bn,h7=0x5be0cd19137e2179n;
  const W = new Array(80);
  for (let off = 0; off < padLen; off += 128) {
    for (let i = 0; i < 16; i++) W[i] = dv.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(W[i-15], 1n) ^ rotr64(W[i-15], 8n) ^ (W[i-15] >> 7n);
      const s1 = rotr64(W[i-2], 19n) ^ rotr64(W[i-2], 61n) ^ (W[i-2] >> 6n);
      W[i] = (W[i-16] + s0 + W[i-7] + s1) & M64;
    }
    let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for (let i = 0; i < 80; i++) {
      const S1 = rotr64(e,14n)^rotr64(e,18n)^rotr64(e,41n), ch = (e&f)^((~e&M64)&g);
      const t1 = (h + S1 + ch + SHA512_K[i] + W[i]) & M64;
      const S0 = rotr64(a,28n)^rotr64(a,34n)^rotr64(a,39n), maj = (a&b)^(a&c)^(b&c);
      const t2 = (S0 + maj) & M64;
      h=g; g=f; f=e; e=(d+t1)&M64; d=c; c=b; b=a; a=(t1+t2)&M64;
    }
    h0=(h0+a)&M64; h1=(h1+b)&M64; h2=(h2+c)&M64; h3=(h3+d)&M64;
    h4=(h4+e)&M64; h5=(h5+f)&M64; h6=(h6+g)&M64; h7=(h7+h)&M64;
  }
  const out = new Uint8Array(64), odv = new DataView(out.buffer);
  [h0,h1,h2,h3,h4,h5,h6,h7].forEach((hv, i) => odv.setBigUint64(i * 8, hv, false));
  return out;
}
const _te = new TextEncoder();
function shuffleEp(arr, seed) {
  const enc = _te.encode(`ep:${seed}`);
  const dig = sha512Bytes(enc);
  const full = new Uint8Array(enc.length + 64);
  full.set(enc, 0); full.set(dig, enc.length);
  // CPython int.from_bytes(full, 'big') -> little-endian uint32 key array
  let big = 0n;
  for (let i = 0; i < full.length; i++) big = (big << 8n) | BigInt(full[i]);
  const key = [];
  while (big > 0n) { key.push(Number(big & 0xffffffffn)); big >>= 32n; }
  if (!key.length) key.push(0);
  const mt = new Uint32Array(624);
  mt[0] = 19650218;
  for (let i = 1; i < 624; i++) mt[i] = (Math.imul(1812433253, mt[i-1] ^ (mt[i-1] >>> 30)) + i) >>> 0;
  let i = 1, j = 0;
  for (let k = Math.max(624, key.length); k > 0; k--) {
    mt[i] = ((mt[i] ^ Math.imul(mt[i-1] ^ (mt[i-1] >>> 30), 1664525)) + key[j] + j) >>> 0;
    if (++i >= 624) { mt[0] = mt[623]; i = 1; }
    if (++j >= key.length) j = 0;
  }
  for (let k = 623; k > 0; k--) {
    mt[i] = ((mt[i] ^ Math.imul(mt[i-1] ^ (mt[i-1] >>> 30), 1566083941)) - i) >>> 0;
    if (++i >= 624) { mt[0] = mt[623]; i = 1; }
  }
  mt[0] = 0x80000000;
  let idx = 624;
  const genrand = () => {
    if (idx >= 624) {
      for (let kk = 0; kk < 624; kk++) {
        const y = (mt[kk] & 0x80000000) | (mt[(kk + 1) % 624] & 0x7fffffff);
        mt[kk] = (mt[(kk + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
      }
      idx = 0;
    }
    let y = mt[idx++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  };
  const randbelow = n => {
    const k = 32 - Math.clz32(n);
    for (;;) { const r = genrand() >>> (32 - k); if (r < n) return r; }
  };
  const out = arr.slice();
  for (let m = out.length - 1; m > 0; m--) { const r = randbelow(m + 1); [out[m], out[r]] = [out[r], out[m]]; }
  return out;
}

function tpIcon(cat, cid) {
  if (!cid) return null;
  const mid = modelId(cat, cid);
  for (const p of [`tp_skill/battle_icon_tp_skill_${cid}.sct`, `tp_skill/icon_tp_skill_${cid}.sct`, `face/character/face_character_${cid}.sct`, `face/character/face_character_${mid}.sct`]) {
    if (cat.exists(p)) return p;
  }
  return null;
}

function fsoViewFromInfo(info) {
  if (!info) return null;
  const out = {
    score: 0, damage: 0, bonus: 0, base: 0, max_turn: info.max_turn ?? null,
    stars: info.stars || [], got: 0, card_cap: info.card_cap ?? -1,
    difficulty_bonus: info.difficulty_bonus ?? 0, inflection: info.score_inflection ?? 0,
    cap: info.score_cap ?? 0, capped: 0, list_id: info.list_id ?? null, fell: false,
  };
  if (info._mode === 'gr') {
    out.gr = {
      mode: 'gr', hunt: Boolean(info.hunt), phase: info.phase, phase_name: PHASE_NAMES[info.phase] || '',
      level: info.level ?? null, level_name: info.hunt ? 'Hunt' : (info.single_level ? 'Challenge' : (LEVEL_NAMES[info.level] || '')), rank: info.rank ?? null,
      season: info.season_label ?? null, boss: info.boss_title ?? null,
      shield: 0, heal: 0, kill_count: info.kill_count ?? null, kills: 0,
      turn_bonus: info.turn_bonus ?? 0, left_over: null, fell: false,
      phase1_max: info.phase1_max ?? -1, phase1_capped: 0, save_bonus: info.save_bonus ?? null,
    };
  }
  return out;
}

const MONSTER_TARGET_UI_TYPES = new Set([
  'TARGET_SELECTED_MONSTER',
  'TARGET_MOST_MAX_HP_MONSTER',
  'TARGET_SELECTED_MONSTER_AUTO_RANDOM',
  'TARGET_SELECTED_WITH_SPLASH',
]);

function needsTarget(cat, card) {
  const t = card.target_ui || (cat.row('card', card.card_id) || {}).target_for_ui || 'TARGET_NONE';
  return MONSTER_TARGET_UI_TYPES.has(String(t));
}

export function buildBattleSpec(cat, config = {}, { substat = null } = {}) {
  const data = gameDataFor(cat), rules = loadRules(cat), tips = (data._tips ||= new Tips(data));
  const node = config.node || B1_NODE, seed = config.seed ?? 1, critMode = config.crit_mode || 'random';
  const dummy = Boolean(config.dummy), usePreset = Boolean(config.preset);
  let team = normalizeTeamSpec(config.team && config.team.length ? config.team : B1_TEAM);
  const notes = [];
  let pinfo = null;
  if (usePreset) [team, pinfo] = presetTeam(cat, node, team, null, notes);

  const members = [], startStatuses = [], usedUids = new Set();
  for (let i = 0; i < team.length; i++) {
    const [m, sts] = buildMember(cat, team[i], i, notes);
    if (usedUids.has(m.uid)) {
      let k = 2;
      while (usedUids.has(`${m.uid}_${k}`)) k++;
      m.uid = `${m.uid}_${k}`;
      for (const p of m._gear_passives || []) p.owner = m.uid;
    }
    usedUids.add(m.uid);
    members.push(m); startStatuses.push(sts);
  }
  for (const src of members) {
    for (const [stat, v, lbl] of src._team_ups || []) {
      for (const m of members) applyStatUps(m, [[stat, v, `${lbl} (${src.name}, team)`]], notes, rules);
    }
  }
  const party = {
    uid: 'party', name: 'Party',
    hp: Math.trunc(members.reduce((s, m) => s + m.hp_part, 0)),
    max_hp: Math.trunc(members.reduce((s, m) => s + m.hp_part, 0)),
    defense: members.length ? members.reduce((s, m) => s + m.defense, 0) / members.length : 100,
  };
  applyHpMaxPctFix(members, party);

  const membersByUid = new Map(members.map(m => [m.uid, m]));
  const deck = [];
  let uid = 1;
  for (const m of members) {
    for (const [cid, sparks] of memberCards(cat, m, notes)) {
      const c = makeCardObj(data, uid++, cid, m.uid);
      if (sparks.length) applySparks(data, c, sparks);
      deck.push(c);
    }
  }

  let stage;
  stage = stageFor(cat, node, { seed });

  const arenaInfo = stage.arena || {};
  if (arenaInfo.main) {
    const byId = new Map((arenaInfo.cards || []).map(c => [c.id, c])), slots = arenaInfo.slots || [];
    for (let i = 0; i < slots.length; i++) {
      const aid = slots[i]; if (!aid) continue;
      const ac = byId.get(aid);
      if (!ac || Math.floor(i / 2) >= members.length) continue;
      deck.push(makeCardObj(data, uid++, ac.card, members[Math.floor(i / 2)].uid));
    }
  }

  const stageWaves = dummy ? stage.waves.slice(0, 1) : stage.waves;
  const stageMods = stage.mon_mods || {};
  const mkWeakEntry = (raw) => {
    const egoKey = raw === 'EGO_ALL' ? 'EGO_ALL' : String(raw || '').replace(/^EGO_/, '').toUpperCase();
    if (!egoKey || egoKey === 'NONE') return null;
    return { ego: egoKey, name: egoLabel(cat, egoKey), res: egoKey === 'EGO_ALL' ? 'ego_all' : ((cat.row('ego_type', egoKey) || cat.row('ego_type', 'EGO_' + egoKey) || {}).title || '') };
  };
  const allWavesRaw = stageWaves.map((w, wi) => w.monsters.map(ms => {
    const mrow = cat.row('monster', ms.monster_id) || {};
    const mid = startModel(cat, ms.monster_id) || String(mrow.link_model_define_id || String(ms.monster_id).split('_')[0] || '');
    const baseMid = String(mrow.link_model_define_id || '');
    const trName = (mid && baseMid && mid !== baseMid) ? (cat.text(`monster@name@${mid}_01`) || '') : '';
    const nm = trName || cat.text(mrow.name || '') || ms.monster_id;
    const mod = stageMods[`m${wi}_${ms.slot}`] || null;
    let weakList = [];
    const weakOverride = Boolean(mod && 'weak' in mod);
    if (weakOverride) {
      weakList = (mod.weak || []).map(mkWeakEntry).filter(Boolean);
    } else {
      let rawEgo = '';
      if (stage.stage_ego) {
        const se = egoCommon(stage.stage_ego);
        if (se && se !== 'NONE') rawEgo = se;
      }
      if (!rawEgo) {
        const [fe] = monsterFaction(cat, mrow);
        if (fe && fe !== 'NONE' && fe !== 'EGO_NONE') rawEgo = fe;
      }
      const wEnt = mkWeakEntry(rawEgo);
      if (wEnt) weakList = [wEnt];
    }
    const tenOverride = Boolean(mod && 'ten' in mod);
    const out = {
      uid: `m${wi}_${ms.slot}`, name: w.monsters.length > 1 ? `${nm} ${ms.slot + 1}` : nm,
      monster_id: ms.monster_id, model_id: mid, weak: weakList, slot: ms.slot, hp: ms.hp, max_hp: ms.hp, atk: ms.atk, defense: ms.defense,
      dmg_decrease_rate: ms.dmg_decrease_rate, ps_offset: ms.ps_offset ?? 1, ps: ms.ps, keywords: [...(ms.keywords || [])], limitless: false,
    };
    if (weakOverride) out.weak_override = true;
    if (tenOverride) { out.tenacity = Math.max(0, Math.trunc(Number(mod.ten))); out.tenacity_override = true; }
    if (mod && 'atk' in mod) out.atk_override = true;
    if (mod && 'def' in mod) out.def_override = true;
    return out;
  }));
  const firstWave = allWavesRaw[0] || [];
  const csLabelOverrides = {}, csDescOverrides = {}, rootStatuses = [];
  const addRoot = (targetUid, csId, value, casterUid, source) => {
    if (!targetUid || !csId) return;
    rootStatuses.push({ target: String(targetUid), cs_id: String(csId), value, caster: String(casterUid || targetUid), source });
  };

  const bossRaw = (stage.boss && !dummy) ? { ...stage.boss, cur: 0 } : null;
  if (bossRaw?.boss_type === 'LIMITLESS') for (const m of firstWave) if (m.monster_id === bossRaw.target) m.limitless = true;

  const addRankStatuses = (info, srcLabel) => {
    for (const [csId, lbl] of Object.entries(info.cs_labels || {})) if (!(csId in csLabelOverrides)) csLabelOverrides[csId] = lbl;
    const seen = new Set();
    for (const csId of info.rank_cs || []) {
      if (seen.has(csId)) continue; seen.add(csId);
      if (!_ok((cat.row('cs', csId) || {}).link_skill_eff_id)) continue;
      addRoot('party', csId, 1, 'party', srcLabel);
    }
  };
  let fsoInfoObj = null;
  if (stage.gr && !dummy) { fsoInfoObj = { ...stage.gr, _mode: 'gr' }; addRankStatuses(stage.gr, 'Great Rift buff'); }
  else if (stage.fso) { fsoInfoObj = { ...stage.fso, _mode: 'fso' }; addRankStatuses(stage.fso, 'Full-Scale Offensive buff'); }

  const sing = stage.singularity;
  const singularityCsInfos = [];
  if (sing?.options?.length && sing.selected) {
    const opt = sing.options.find(o => o.i === sing.selected);
    if (opt) {
      const idx = opt.desc.indexOf(', and when '), head = idx >= 0 ? opt.desc.slice(0, idx) : opt.desc, tail = idx >= 0 ? opt.desc.slice(idx + 11) : '';
      const srcSing = `Hyperspace singularity ${sing.selected}`;
      if (_ok(opt.default_cs)) { csLabelOverrides[opt.default_cs] ||= `Singularity ${sing.selected}: ${head}`; addRoot('party', opt.default_cs, opt.default_value || 1, 'party', srcSing); }
      if (_ok(opt.cs)) {
        csLabelOverrides[opt.cs] ||= `Singularity ${sing.selected} bonus: ` + (idx >= 0 ? `when ${tail}` : opt.desc);
        const csVal = Number(opt.cs_value || 1);
        if (_ok(opt.cond)) {
          singularityCsInfos.push({ cs_res_id: opt.cs, cs_value: csVal, condition_id: opt.cond });
        } else {
          const ownType = String(cat.row('cs', opt.cs)?.own_type || '');
          if (ownType === 'OWN_CHAR' || ownType === 'OWN_TYPE_CHAR') {
            for (const m of members) addRoot(m.uid, opt.cs, csVal, m.uid, srcSing);
          } else {
            addRoot('party', opt.cs, csVal, 'party', srcSing);
          }
        }
      }
    }
  }
  if (arenaInfo.main) {
    if (_ok(arenaInfo.rule_cs)) { csLabelOverrides[arenaInfo.rule_cs] ||= 'Arena rule: ' + (arenaInfo.rule || arenaInfo.rule_cs); addRoot('party', arenaInfo.rule_cs, 1, 'party', 'Monster Arena rule'); }
    const eq = (arenaInfo.slots || []).filter(Boolean);
    for (const stg of arenaInfo.strategies || []) {
      const n = eq.filter(s => stg.cards.includes(s)).length;
      for (const s of stg.sets || []) if (n >= s.count) { csLabelOverrides[s.cs] ||= `${stg.title}: ${s.desc}`; addRoot('party', s.cs, 1, 'party', `Arena strategy ${stg.title}`); }
    }
  }
  if (stage.tower?.effects?.length) {
    for (const e of stage.tower.effects) for (const csId of e.cs || []) {
      if (!_ok((cat.row('cs', csId) || {}).link_skill_eff_id)) continue;
      csLabelOverrides[csId] ||= `Spiral Tower: ${e.desc}`; addRoot('party', csId, 1, 'party', 'Spiral Tower rule');
    }
  }
  const monsterStartCs = [];
  if (stage.nd) {
    const MARKER = 'cs02_0528', bt = firstWave.filter(m => m.monster_id === bossRaw?.target), bossList = bt.length ? bt : firstWave.slice(0, 1);
    const done = new Set(), pickedSet = new Set(stage.nd.picked || []);
    const isWaveNd = allWavesRaw.length > 1;
    if (pickedSet.size > 0 && Array.isArray(stage.nd.penalty_cs) && stage.nd.penalty_cs.length) {
      const cTarget = stage.nd.effect_target === 'enemyall' ? 'enemyall' : 'boss';
      for (const csId of stage.nd.penalty_cs) {
        if (!_ok((cat.row('cs', csId) || {}).link_skill_eff_id)) continue;
        monsterStartCs.push({ cs_id: csId, target: cTarget, value: pickedSet.size, origin: 'STAGE_CS' });
        csLabelOverrides[csId] ||= 'Nebula Distortion';
      }
    }
    for (const md of (stage.nd.mods || []).filter(m => pickedSet.has(m.i))) {
      for (let n = 0; n < (md.cs || []).length; n++) {
        const csId = md.cs[n]; if (!_ok((cat.row('cs', csId) || {}).link_skill_eff_id)) continue;
        const onMonster = (md.target === 'boss' || md.target === 'enemyall') && n === 0 && csId !== MARKER;
        if (onMonster && isWaveNd) {
          const dk = `mscs|${csId}|${md.target}`;
          if (done.has(dk)) continue;
          done.add(dk);
          csLabelOverrides[csId] ||= `Nebula Distortion: ${md.desc}`;
          monsterStartCs.push({ cs_id: csId, target: md.target, value: 1, origin: 'STAGE_CS' });
          continue;
        }
        const onBoss = md.target === 'boss' && n === 0 && csId !== MARKER;
        for (const u of (onBoss ? bossList : [party])) {
          const dk = `${csId}|${u.uid}`; if (done.has(dk)) continue; done.add(dk);
          csLabelOverrides[csId] ||= (csId === MARKER ? 'Nebula Distortion' : `Nebula Distortion: ${md.desc}`);
          addRoot(u.uid, csId, 1, onBoss ? u.uid : 'party', 'Nebula Distortion modifier');
        }
      }
    }
    csLabelOverrides.cs02_0527 ||= 'Nebula Distortion';
  }

  let fixedOrder = false, presetNoStress = false;
  if (pinfo) {
    for (const csId of pinfo.cs || []) addRoot('party', csId, 1, 'party', 'Preset');
    if (pinfo.order && pinfo.deck?.length) {
      const want = pinfo.deck.map(([cid, , rs]) => presetEntry(cat, cid, rs).id), pool = deck.slice(), ordered = [];
      for (const cid of want) { const idx = pool.findIndex(x => x.card_id === cid); if (idx >= 0) ordered.push(pool.splice(idx, 1)[0]); }
      deck.length = 0; deck.push(...ordered, ...pool); fixedOrder = true;
    }
    if (pinfo.no_stress) presetNoStress = true;
  }

  // Card engraving CS (eidolon_card_reward.link_cs_id) are applied natively by BattleCardProc.applyEidolonRewardCS.
  const dCounts = deckCounts(deck);
  if (Object.keys(dCounts).length) {
    const given = new Set();
    for (const r of activeSynergies(cat, dCounts)) for (const cs of lst(r.link_cs_id)) if (!given.has(cs)) { given.add(cs); addRoot('party', cs, 1, 'party', `synergy ${r.id}`); }
  }
  // Season 6 Dish Full Course (ds06_cook_fullcourse): active when team deck contains >= 1 each of
  // CARD_COOK1 (Seeded), CARD_COOK2 (Spiritbeast), and CARD_COOK3 (Swarm); stacks = unique Dish count (max 6).
  {
    const cookCats = new Set();
    const cookCourses = new Set();
    let cookCount = 0;
    for (const c of deck) {
      if (!/^CARD_COOK[123]$/.test(String(c.category || ''))) continue;
      cookCats.add(c.category);
      const course = (c.talents || []).find(t => /^TALENT_COURSE_\d+$/.test(t));
      if (course) {
        if (!cookCourses.has(course)) { cookCourses.add(course); cookCount++; }
      } else {
        cookCount++;
      }
    }
    if (cookCats.has('CARD_COOK1') && cookCats.has('CARD_COOK2') && cookCats.has('CARD_COOK3') && cat.row('cs', 'ds06_cook_fullcourse')) {
      const fcMax = Math.max(1, intNum(cat.row('cs', 'ds06_cook_fullcourse')?.overlay_value_max, 6));
      addRoot('party', 'ds06_cook_fullcourse', Math.min(fcMax, cookCount), 'party', 'Season 6 Full Course');
    }
  }
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    for (const [csId, lvl] of Object.entries(m._ego_labels || {})) csLabelOverrides[csId] ||= `${m.name} E${lvl} passive`;
    for (const [csId, pname] of Object.entries(m._partner_labels || {})) csLabelOverrides[csId] ||= `${pname} (partner of ${m.name})`;
    for (const [csId, lbl] of Object.entries(m._gear_labels || {})) csLabelOverrides[csId] ||= `${lbl} (${m.name})`;
    for (const [csId, lbl] of Object.entries(m._gear_sub_labels || {})) csLabelOverrides[csId] ||= `${lbl} (${m.name})`;
    for (const [csId, txt] of Object.entries(m._gear_descs || {})) if (txt) csDescOverrides[csId] ||= txt;
    for (const [csId, v] of startStatuses[i]) addRoot(m.uid, csId, v, m.uid, 'ego manifestation');
  }

  const monByUid = new Map(firstWave.map(m => [m.uid, m]));
  const potEffCursor = new Map();
  for (const rs of rootStatuses) {
    rs.origin = classifyOrigin(membersByUid, rs.target, rs.cs_id, rs.source);
    delete rs.source;
    const holder = membersByUid.get(rs.target);
    if (rs.origin === 'RELIC' && holder?._engrave_independent?.has(rs.cs_id)) {
      rs.force_independent = true;
    }
    if (rs.origin === 'TACTIC_PASSIVE') {
      rs.from_tactic_passive = holder?._partner_passive_ids?.[rs.cs_id] || true;
    } else if (rs.origin === 'POTENTIAL') {
      const eids = holder?._pot_cs_eff_ids?.[rs.cs_id];
      if (Array.isArray(eids) && eids.length) {
        const ck = `${rs.target}|${rs.cs_id}`;
        const idx = potEffCursor.get(ck) || 0;
        rs.from_potential = eids[Math.min(idx, eids.length - 1)];
        potEffCursor.set(ck, idx + 1);
      } else if (typeof eids === 'string' && eids) {
        rs.from_potential = eids;
      }
    }
    const mu = monByUid.get(rs.target);
    if (mu) {
      const mr = cat.row('monster', mu.monster_id) || {};
      if (lst(mr.start_cs || mr.link_start_cs_id || '').includes(rs.cs_id)) rs.from_monster_init = true;
    }
  }

  if (substat && typeof substat === 'object') {
    const si = intNum(substat.slot_index, 0), sk = String(substat.kind || substat.stat || ''), sv = num(substat.value, 0);
    if (si >= 0 && si < members.length && sv !== 0) {
      const tm = members[si], ly = tm.layers;
      const recalc = (key, addRate = 0, addFlat = 0, fb = 0) => {
        const d = ly?.[key];
        if (d) {
          if (addRate) d.rate_out = num(d.rate_out) + addRate;
          if (addFlat) d.add_out = num(d.add_out) + addFlat;
          const bs = num(d.base) + num(d.partner_base);
          if (bs > 0) {
            return layeredStat(num(d.base), {
              partnerBase: num(d.partner_base),
              rateOut: num(d.rate_out),
              atkDefRateOut: num(d.atk_def_rate_out),
              addOut: num(d.add_out),
              cal: num(d.cal),
              rateIn: num(d.rate_in),
              addIn: num(d.add_in),
            });
          }
        }
        return fb * (1 + addRate / 100) + addFlat;
      };
      const bumpDef = (addRate, addFlat) => {
        const od = tm.defense;
        tm.defense = recalc('def', addRate, addFlat, od);
        tm.def_shield += (tm.defense - od) * rules.shield_add_def;
        party.defense = members.length ? members.reduce((s, m) => s + m.defense, 0) / members.length : party.defense;
      };
      const bumpHp = (addRate, addFlat) => {
        const oh = tm.hp_part;
        tm.hp_part = recalc('hp', addRate, addFlat, oh);
        const tot = Math.trunc(members.reduce((s, m) => s + m.hp_part, 0));
        party.hp = tot;
        party.max_hp = tot;
      };
      const bumpExtra = (ek) => {
        if (!tm.stat_extra || typeof tm.stat_extra !== 'object') tm.stat_extra = {};
        tm.stat_extra[ek] = num(tm.stat_extra[ek]) + sv;
      };
      if (sk === 'atk_pct' || sk === 'S_ATK_INC_RATE_OUT') tm.atk = recalc('atk', sv, 0, tm.atk);
      else if (sk === 'atk_flat' || sk === 'S_ATK_INC_ADD_OUT') tm.atk = recalc('atk', 0, sv, tm.atk);
      else if (sk === 'def_pct' || sk === 'S_DEF_INC_RATE_OUT') bumpDef(sv, 0);
      else if (sk === 'def_flat' || sk === 'S_DEF_INC_ADD_OUT') bumpDef(0, sv);
      else if (sk === 'hp_pct' || sk === 'S_HP_INC_RATE_OUT') bumpHp(sv, 0);
      else if (sk === 'hp_flat' || sk === 'S_HP_INC_ADD_OUT') bumpHp(0, sv);
      else if (sk === 'cri' || sk === 'S_CRI_INC_ADD') tm.cri += sv;
      else if (sk === 'cri_dmg' || sk === 'S_CRI_DMG_RATE_INC_ADD') tm.cri_dmg += sv;
      else if (sk === 'addi_dmg' || sk === 'S_ADDI_ATK_DMG_RATE_INC_ADD' || sk === 'S_ADDI_ATK_DMG_RATE') bumpExtra('S_ADDI_ATK_DMG_RATE');
      else if (sk === 'dot_dmg' || sk === 'S_DOT_ATK_DMG_RATE_INC_ADD' || sk === 'S_DOT_ATK_DMG_RATE') bumpExtra('S_DOT_ATK_DMG_RATE');
      else if (sk === 'ep_charge' || sk === 'S_CHARGING_POWER_INC_ADD') tm.charging = num(tm.charging) + sv;
      else if (/^S_(?:RED|GREEN|BLUE|ORANGE|PURPLE)_DMG_RATE/.test(sk)) bumpExtra(sheetKey(sk));
    }
  }

  const waveMeta = stage.waves.map(w => [w.battle_id, w.ps === null || w.ps === undefined ? 0 : Number(w.ps)]);
  const battleId = waveMeta.length ? String(waveMeta[0][0]) : '';
  const waveRevise = stage.waves.map(w => [...w.revise]);
  let stageStat = stage.stat ? {
    id: String(stage.stat.id || ''),
    stat_hp: num(stage.stat.stat_hp, 400) || 400, stat_atk: num(stage.stat.stat_atk, 60) || 60,
    stat_def: num(stage.stat.stat_def, 30) || 30, dmg_decrease_rate: num(stage.stat.dmg_decrease_rate, 1) || 1,
  } : null;

  const allWaves = allWavesRaw.map((w, wi) => w.map((mu, mi) => ({
    uid: mu.uid, monster_id: String(mu.monster_id), name: mu.name,
    hp: Number(mu.max_hp), max_hp: Number(mu.max_hp), atk: Number(mu.atk), def: Number(mu.defense),
    dmg_decrease_rate: Number(mu.dmg_decrease_rate ?? stageStat?.dmg_decrease_rate ?? 1),
    slot: intNum(mu.slot, mi), ps: Number(mu.ps != null ? mu.ps : (wi < waveMeta.length ? waveMeta[wi][1] : (waveMeta[0]?.[1] ?? 10))),
    ps_offset: Number(mu.ps_offset ?? 1), keywords: mu.keywords,
    model_id: mu.model_id, skin: null, stance: 'normal', cmdset: mu.model_id, weak: mu.weak, limitless: Boolean(mu.limitless),
    ...(mu.weak_override ? { weak_override: true } : {}),
    ...(mu.tenacity_override ? { tenacity: mu.tenacity, tenacity_max: mu.tenacity, tenacity_override: true } : {}),
    ...(mu.atk_override ? { atk_override: true } : {}),
    ...(mu.def_override ? { def_override: true } : {}),
    creature: null, intent_card: null, statuses: [],
  })));
  const monSpecs = allWaves[0] || [];
  if (!stageStat && monSpecs.length && monSpecs[0].dmg_decrease_rate !== 1) {
    stageStat = { stat_hp: 400, stat_atk: 60, stat_def: 30, dmg_decrease_rate: monSpecs[0].dmg_decrease_rate };
  }

  const teamLbCsMap = limitBreakCsChanges(cat, members);
  const epRaw = [];
  for (const m of members) if (m.ego_skill) epRaw.push({ kind: 'ego', owner: m.uid, char_res_id: String(m.char_id || ''), card_id: m.ego_skill, partner: '', collapse: false });
  for (const m of members) if (m.partner_card) epRaw.push({ kind: 'partner', owner: m.uid, char_res_id: String(m.partner_id || ''), partner_id: String(m.partner_id || ''), card_id: m.partner_card, partner: m.partner_name || '', collapse: false });
  const epShuffled = shuffleEp(epRaw, seed);
  const enrichEp = e => {
    const m = membersByUid.get(e.owner);
    if (!m || !e.card_id) return e;
    const card = makeCardObj(data, 0, e.card_id, m.uid);
    const ownerEgo = egoFrameFor(cat, m.char_id);
    const costRaw = intNum((cat.row('card', e.card_id) || {}).cost, 0);
    return {
      ...e, name: data.cardName(e.card_id), cost: costRaw > 20 ? costRaw / 100 : costRaw, blocked: false,
      target: needsTarget(cat, card), desc: describeCard({ data, member: m }, card, { live: true }),
      art: cardArt(cat, e.card_id, ownerEgo),
      choice: card.eff_ids.some(id => (data.eff(id) || {}).eff === 'SKILL_EFF_CARD_OPTION_SELECT'),
      tips: tips.card(e.card_id, { lbCsMap: teamLbCsMap }), face: tpIcon(cat, e.kind === 'partner' ? m.partner_id : m.char_id),
    };
  };
  const epActive = epShuffled.slice(0, 3).map(enrichEp), epExtra = epShuffled.slice(3).map(enrichEp);
  const memberSpecs = members.map(m => ({
    uid: m.uid, char_id: m.char_id, name: m.name,
    hp: Number(m.hp_part), atk: Number(m.atk), atk_base: Number(m.atk),
    def: Number(m.defense), def_base: Number(m.defense), base_def: Number(m.base_def), def_shield: Number(m.def_shield),
    layers: Object.fromEntries(Object.entries(m.layers || {}).map(([lk, lv]) => [lk, { ...lv }])),
    cri: Number(m.cri), cri_dmg: Number(m.cri_dmg), weak_rate: Number(m.weak_rate), charging: Number(m.charging),
    limit: m.limit_level, stat_extra: { ...m.stat_extra }, extra: { ...m.stat_extra },
    reinforce: { ...m.reinforce }, skill_ev_add: { ...m.skill_ev_add },
    potential_node_ids: [...(m._pot_node_ids || [])],
    partner: m.partner_name || '', partner_id: m.partner_id || '', partner_limit: Number(m.partner_limit || 0),
    corruption: m.corruption || '',
    stress: 0, stress_max: Math.trunc(m.stress_max ?? rules.stress_max ?? 50), stress_dec_pct: Number(m.stress_dec_pct || 0), statuses: [],
  }));
  const ccid = contentConfigId(cat, node, stage.content, dummy, stage);
  const iccRow = cat.row('ingame_content_config@ingame_content_config', ccid || 'content_story_simulation')
    || cat.row('ingame_content_config@ingame_content_config', 'content_none');
  const breakRsparkCards = {};
  const breakCsChanges = {};
  const stagePassives = [];
  for (const m of members) {
    Object.assign(breakRsparkCards, m._break_r_spark_cards || {});
    Object.assign(breakCsChanges, m._break_cs_changes || {});
    for (const gp of m._gear_passives || []) stagePassives.push(gp);
  }
  const sceneSig = JSON.stringify([node, members.map(m => m.char_id), allWaves.map(w => w.map(x => x.monster_id))]);
  const spec = {
    spec_version: 2, node, seed, crit_mode: critMode, battle_id: battleId,
    content_config_id: ccid,
    break_r_spark_cards: breakRsparkCards,
    break_cs_changes: breakCsChanges,
    passives: stagePassives,
    stage_ego: stage.stage_ego ?? null, stage: node, stage_stat: stageStat,
    wave_meta: waveMeta, wave_revise: waveRevise, waves: allWaves.length || 1,
    wave_mode_component: (!bossRaw && !dummy && stage.stage_component) ? String(stage.stage_component) : null,
    ...(stage.wave_turn_maintain ? { wave_turn_maintain: true } : {}),
    boss_mode: bossRaw ? { component: String(bossRaw.component || ''), type: String(bossRaw.boss_type || bossRaw.type || ''), cur: intNum(bossRaw.cur, 0), max: intNum(bossRaw.max, 1) } : null,
    fso: fsoViewFromInfo(fsoInfoObj),
    start_picks: (config.start_picks || []).map(p => (Array.isArray(p) ? [...p] : [p])),
    ep_init: Math.trunc(data.constVal('tp_init_value', 200)),
    ep_max: Math.trunc(data.constVal('tp_max_value', 700)),
    ep_slots: epActive, ep_active: epActive, ep_extra: epExtra, ep_deck: [...epActive, ...epExtra],
    party: { uid: 'party', hp: Number(party.max_hp), max_hp: Number(party.max_hp), shield: 0, def: Number(party.defense), def_base: Number(party.defense), statuses: [] },
    members: memberSpecs, monsters: monSpecs, all_waves: allWaves,
    deck: deck.map(c => ({ card_id: c.card_id, owner: c.owner, owner_char_id: membersByUid.get(c.owner)?.char_id || '', cost: c.cost, sparks: [...c.sparks], ld_origin_sparks: [] })),
    root_statuses: rootStatuses,
    ...(monsterStartCs.length ? { monster_start_cs: monsterStartCs } : {}),
    ...(singularityCsInfos.length ? { singularity_cs_infos: singularityCsInfos } : {}), scene_sig: sceneSig, fixed_order: fixedOrder, dummy,
    stress_on: Boolean((config.stress ?? true) && !presetNoStress),
    rage_on: Boolean(config.rage !== undefined && config.rage !== null ? config.rage : (!dummy && String(iccRow?.enable_rage || 'NO').toUpperCase() === 'YES')),
    immortal: Boolean(config.immortal),
  };
  return { spec, meta: { node, members, membersByUid, party, allWaves, stage, csLabelOverrides, csDescOverrides, sceneSig, dummy, stressOn: spec.stress_on, rageOn: spec.rage_on, notes } };
}

const T_POINTS = 'savedata_point_define', POINT_SHOW = 10, CAP_SHOWN = 180, MAX_COPIES = 3, MAX_REMOVALS = 5;
export const FAINT_CAP = CAP_SHOWN;
const ONE_PER_DECK = { SORT_EIDOLON: 'Persona', SORT_DESIRE: 'Desire', SORT_MEMORY: 'Memory' };
const NO_COPY_TALENTS = ['TALENT_MEMORY', 'TALENT_MEMORY_SHARD', 'TALENT_COOKING'];
function pointVal(data, key, def = 0) {
  const r = data.row(T_POINTS, key); if (!r) return def;
  const v = r.value; return (typeof v === 'string' && v.startsWith('[')) ? lst(v).map(x => num(x)) : num(v, 0);
}
function addCostRow(cr) {
  const sort = cr?.sort || '';
  if (sort === 'SORT_NEUTRAL' || sort === 'SORT_ETC') return 'cd_get_job';
  if (sort === 'SORT_MONSTER_UNIQUE') return 'cd_get_sort_monster_' + (cr.rarity || 'RARITY_COMMON').replace('RARITY_', '').toLowerCase();
  if (sort.startsWith('SORT_')) return 'cd_get_' + sort.slice(5).toLowerCase();
  return null;
}

function weighDeck(data, ownBases, starters, entries, gear = null) {
  const lines = [], warns = [], seen = new Map(), origSeen = new Set();
  let copies = 0;
  for (const ent of entries) {
    const base = ent.base || ent.id, row = data.row('card', ent.id) || data.row('card', base) || {};
    const name = Object.keys(row).length ? data.cardName(ent.id || base) : base;
    const cnt = (seen.get(base) || 0) + 1; seen.set(base, cnt);
    if (!ent.dup) origSeen.add(base);
    if (!ownBases.includes(base)) {
      const key = addCostRow(data.row('card', base) || row), pts = key ? pointVal(data, key, null) : null;
      if (pts) lines.push({ what: 'added card', card: name, points: Math.trunc(pts * POINT_SHOW), row: key });
    }
    if (ent.dup || (cnt > 1 && ownBases.includes(base))) {
      copies++;
      const figs = pointVal(data, 'cd_copy_revise_by_count', [0]), arr = Array.isArray(figs) && figs.length ? figs : [0];
      lines.push({ what: `duplicate #${copies}`, card: name, points: Math.trunc(arr[Math.min(copies - 1, arr.length - 1)] * POINT_SHOW), row: 'cd_copy_revise_by_count' });
    }
    if (ent.divine) lines.push({ what: 'Divine Epiphany', card: name, points: Math.trunc(pointVal(data, 'god_r_spark') * POINT_SHOW), row: 'god_r_spark' });
  }
  const removed = ownBases.filter(b => b && !origSeen.has(b));
  for (const b of removed) if (starters.includes(b)) lines.push({ what: 'removed starting card', card: data.cardName(b), points: Math.trunc(pointVal(data, 'cd_remove_start') * POINT_SHOW), row: 'cd_remove_start' });
  const hammerPts = Math.trunc(pointVal(data, 'cd_relic_hammer', 0) * POINT_SHOW);
  if (hammerPts > 0 && Array.isArray(gear)) {
    for (const g of gear) {
      if (!g || typeof g !== 'object') continue;
      const hs = (Array.isArray(g.hammer) ? g.hammer : (g.hammer ? [g.hammer] : [])).filter(Boolean);
      if (!hs.length) continue;
      const rr = data.row('relic', String(g.id || '')) || {};
      const gName = data.text(rr.name || '') || String(g.id || 'equipment');
      for (const hid of hs) {
        const hr = data.row('relic', String(hid)) || {};
        const hName = data.text(hr.name || '') || String(hid);
        lines.push({ what: "God's Hammer", card: `${gName} (${hName})`, points: hammerPts, row: 'cd_relic_hammer' });
      }
    }
  }
  const capVal = Math.trunc(data.constVal('savedata_edit_max_point', CAP_SHOWN));
  const cap = capVal > 0 ? capVal : CAP_SHOWN;
  const maxCopiesVal = Math.trunc(data.constVal('savedata_copy_max_count', MAX_COPIES));
  const maxCopies = maxCopiesVal > 0 ? maxCopiesVal : MAX_COPIES;
  const maxRemovalsVal = Math.trunc(data.constVal('savedata_remove_max_count', MAX_REMOVALS));
  const maxRemovals = maxRemovalsVal > 0 ? maxRemovalsVal : MAX_REMOVALS;
  const total = lines.reduce((s, x) => s + x.points, 0);
  if (total > cap) warns.push(`${total} Faint Memory points: over the ${cap}-point threshold (the game would not save this deck)`);
  if (copies > maxCopies) warns.push(`${copies} duplicates: the game allows at most ${maxCopies}`);
  if (removed.length > maxRemovals) warns.push(`${removed.length} of the character's cards removed: the game allows at most ${maxRemovals}`);
  const sorts = {};
  let dishCount = 0;
  const dishCourses = new Map();
  for (const [base, n] of seen) {
    const r = data.row('card', base) || {}, tal = lst(r.talent);
    if (tal.includes('TALENT_ORIGIN') && n > 1) warns.push(`${data.cardName(base)} is Unique: only 1 allowed`);
    if (n > 1 && NO_COPY_TALENTS.some(t => tal.includes(t))) warns.push(`${data.cardName(base)} cannot be duplicated`);
    if (r.sort in ONE_PER_DECK) sorts[r.sort] = (sorts[r.sort] || 0) + n;
    if (/^SORT_FOOD[123]$/.test(String(r.sort || '')) || tal.includes('TALENT_COOKING')) {
      dishCount += n;
      const ct = tal.find(t => /^TALENT_COURSE_\d+$/.test(t));
      if (ct) dishCourses.set(ct, (dishCourses.get(ct) || 0) + n);
    }
  }
  for (const [s, n] of Object.entries(sorts)) if (n > 1) warns.push(`${n} ${ONE_PER_DECK[s]} cards: only 1 per deck`);
  const foodLimit = Math.max(1, intNum(data.row('cooking_constant_meta', 's6_food_card_save_limit')?.value, 2));
  if (dishCount > foodLimit) warns.push(`${dishCount} Dish cards: the game allows at most ${foodLimit} per combatant`);
  for (const [ct, n] of dishCourses) if (n > 1) warns.push(`${n} Dish cards of Course ${ct.slice('TALENT_COURSE_'.length)}: only 1 per course on the same combatant`);
  return { points: total, cap, lines, warnings: warns, copies, removals: removed.length, max_copies: maxCopies, max_removals: maxRemovals };
}

const KIND_LABEL = { pot: 'Potential', rsp1: 'Epiphany 1', rsp2: 'Epiphany 2', rsp3: 'Epiphany 3', rsp4: 'Epiphany 4', rsp5: 'Epiphany 5' };
const SORT_LABEL = { SORT_NEUTRAL: 'Neutral', SORT_ETC: 'Event Neutral', SORT_MONSTER_UNIQUE: 'Monster', SORT_TABOO: 'Forbidden', SORT_EIDOLON: 'Persona', SORT_DESIRE: 'Desire', SORT_MEMORY: 'Memory', SORT_FOOD: 'Dish', SORT_FOOD1: 'Dish · Seeded', SORT_FOOD2: 'Dish · Spiritbeast', SORT_FOOD3: 'Dish · Swarm' };
const SORT_ORDER = ['SORT_NEUTRAL', 'SORT_ETC', 'SORT_MONSTER_UNIQUE', 'SORT_TABOO', 'SORT_EIDOLON', 'SORT_DESIRE', 'SORT_MEMORY', 'SORT_FOOD'];
const DISH_RARITY_ORDER = { RARITY_COMMON: 0, RARITY_UNCOMMON: 1, RARITY_RARE: 2, RARITY_LEGEND: 3, RARITY_UNIQUE: 4 };
const dishCourseNum = (c) => (c.course_no != null ? c.course_no : (dishCourseNo(c.talent_ids) ?? 999));

function builderCardView(data, member, cid, sparks = [], { withTips = false, lbCsMap = null } = {}) {
  const c = makeCardObj(data, 0, cid, member.uid);
  if (sparks.length) applySparks(data, c, sparks);
  let desc;
  try { desc = describeCard({ data, member }, c, { live: false }); } catch (ex) { desc = `(text error: ${ex?.message || ex})`; }
  const r = data.card(cid), desire = {};
  for (const t of DESIRE_TALENTS) if (c.talents.includes(t) || (c.desire && t in c.desire)) desire[t] = desireCount(c, t);
  const cg = cardGrades(data, cid);
  const view = {
    id: cid, name: c.name.replaceAll('\u200b', ''), cost: c.cost, x_cost: c.cost === -1, category: c.category, desc,
    talents: c.talents.map(x => data.talentTitle(x)).filter(Boolean),
    talent_tags: cardTalentEntries(data, c, { live: false }),
    rarity: r.rarity || '', talent_ids: [...c.talents], course_no: dishCourseNo(c.talents), desire,
    season: cardSeason(data, cid), desire_card: desireCard(data, cid),
    grades: cg ? cg.grades : null, grade_kind: cg ? cg.kind : null,
  };
  if (withTips) {
    const tips = (data._tips ||= new Tips(data));
    let cardTips = [];
    try { cardTips = tips.card(cid, lbCsMap ? { lbCsMap } : undefined).slice(); } catch (_) {}
    if (sparks.length) {
      const seen = new Set(cardTips.map(t => String(t?.title || '').trim().toLowerCase()));
      for (const sid of sparks) {
        const sraw = resolveSparkText(data, sid);
        if (sraw.includes('$') || sraw.includes('^')) {
          for (const tp of tips.card(cid, { raw: sraw, lbCsMap }) || []) {
            const tt = String(tp?.title || '').trim().toLowerCase();
            if (tt && !seen.has(tt)) { seen.add(tt); cardTips.push(tp); }
          }
        }
      }
    }
    view.tips = cardTips;
  }
  return view;
}

export function builderInfo(cat, cid, level = 60, limit = 0, friendship = 1) {
  const key = `${cid}|${level}|${limit}|${friendship}`, cache = (cat.extras._builderCache ||= new Map());
  if (cache.has(key)) return cache.get(key);
  const data = gameDataFor(cat), lim = Math.max(0, Math.min(6, intNum(limit, 0)));
  const [m] = buildMember(cat, { char_id: String(cid), level: intNum(level, 60), limit: lim, friendship: intNum(friendship, 1) }, 0, []);
  const lbCsMap = limitBreakCsChanges(cat, [m]);
  const bases = ownCardBases(cat, cid), starters = ownStarterBases(cat, cid);
  const starterSet = new Set(starters.length ? starters : bases.slice(0, 4));
  const slots = bases.map((base, i) => ({
    slot: i, base, starter: starterSet.has(base),
    options: [{ id: base, kind: 'base' }, ...epiphanyVariants(cat, base).filter(v => v.kind in KIND_LABEL)].map(o => {
      m._deck_spec = Array(i).fill('').concat([o.id]);
      const shown = memberDeck(cat, m)[i];
      return { ...builderCardView(data, m, shown, [], { withTips: true, lbCsMap }), choice: o.id, kind: o.kind, label: KIND_LABEL[o.kind] || 'Base', upgraded: shown !== o.id };
    }),
  }));
  m._deck_spec = [];
  const breaks = cat.rows(T_LIMIT, { group: `limit_${cid}` }).slice()
    .sort((a, b) => intNum(a.break_level) - intNum(b.break_level)).filter(lb => intNum(lb.break_level) !== 0)
    .map(lb => ({
      level: intNum(lb.break_level), type: (lb.break_type || '').replace('BREAK_TYPE_', ''),
      title: cat.text(lb.sub_title || '') || cat.text(lb.title || '') || '',
      desc: markup(cat.text(lb.desc || '') || '', data), cards: lst(lb.link_card_id),
    }));
  const res = {
    id: String(cid), name: charName(cat, cid), level: intNum(level, 60), limit: lim, friendship: intNum(friendship, 1),
    stats: { atk: m.atk, def: m.defense, hp: m.hp_part, crit: m.cri, crit_dmg: m.cri_dmg },
    slots, ego_skill: m.ego_skill ? builderCardView(data, m, m.ego_skill, [], { withTips: true, lbCsMap }) : null,
    limit_breaks: breaks, upgraded_cards: Array.from(m._upgrades || []).sort(),
  };
  if (cache.size > 64) cache.clear();
  cache.set(key, res);
  return res;
}

function isHiddenUnitCard(cat, cardId) {
  let h = cat.extras._hiddenUnitCards;
  if (!h) {
    const exact = new Set(), unrelPartners = new Set(), unrelChars = new Set();
    const relPartners = new Set(partnerList(cat).map(p => String(p.id)));
    for (const pr of cat.rows('partner_base@char_partner')) {
      const pid = String(pr.id || '');
      if (!pid || relPartners.has(pid)) continue;
      unrelPartners.add(pid);
      if (pr.link_card_id && pr.link_card_id !== 'none') exact.add(String(pr.link_card_id));
    }
    for (const br of cat.rows('char_base@char_base')) {
      if (br.char_type === 'CHAR_SUPPORTER' && br.id && !relPartners.has(String(br.id))) unrelPartners.add(String(br.id));
    }
    const cInfo = new Map();
    for (const ir of cat.rows('combatant_info@combatant_info')) cInfo.set(ir.id, ir);
    for (const cr of cat.rows(T_COMBATANT)) {
      const cid0 = String(cr.id || '');
      if (!cid0) continue;
      const b = cat.row('char_base@char_base', cid0);
      const info = cInfo.get(cr.link_combatant_info_id || `${cid0}_info`);
      if (!isReleasedUnit(b, 'CHAR_COMBATANT', info)) unrelChars.add(cid0);
    }
    h = cat.extras._hiddenUnitCards = { exact, unrelPartners, unrelChars };
  }
  if (h.exact.has(cardId)) return true;
  const pm = /^p_(\d+)(?:_|$)/.exec(cardId);
  if (pm && h.unrelPartners.has(pm[1])) return true;
  const cm = /^c_(\d+)_/.exec(cardId);
  if (cm && h.unrelChars.has(cm[1])) return true;
  return false;
}

function visibleCardIds(cat) {
  let ids = cat.extras._visibleCardIds;
  if (ids) return ids;
  const seen = new Set();
  const out = [];
  for (const r of cat.rows('card')) {
    const id = r.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!isHiddenUnitCard(cat, id)) out.push(id);
  }
  out.sort();
  return (cat.extras._visibleCardIds = out);
}

export function poolCards(cat, cid, other = false) {
  const data = gameDataFor(cat), [m] = buildMember(cat, { char_id: String(cid), level: 60 }, 0, []), klass = m._class_id || '';
  const offered = new Set();
  for (const cardId of buildPool(cat)) {
    const r = cat.row('card', cardId); if (!r) continue;
    const cls = lst(r.ownable_link_base_class_define_id);
    if (!cls.length || cls.includes(klass)) offered.add(cardId);
  }
  const allVis = visibleCardIds(cat);
  let pick, remainingCount = 0;
  if (other) {
    pick = [];
    for (let i = 0; i < allVis.length; i++) if (!offered.has(allVis[i])) pick.push(allVis[i]);
    remainingCount = pick.length;
  } else {
    for (let i = 0; i < allVis.length; i++) if (!offered.has(allVis[i])) remainingCount++;
    pick = Array.from(offered).sort();
  }
  const groups = new Map();
  for (const cardId of pick) {
    const r = cat.row('card', cardId); if (!r) continue;
    const rawSort = other ? 'OTHER' : (r.sort || '');
    const groupSort = /^SORT_FOOD[123]$/.test(rawSort) ? 'SORT_FOOD' : rawSort;
    let v; try { v = builderCardView(data, m, cardId); } catch (ex) { v = { id: cardId, name: cardId, desc: `(error: ${ex?.message || ex})` }; }
    const key = addCostRow(r), pts = key ? pointVal(data, key, 0) : 0;
    Object.assign(v, { sort: rawSort, kind: other ? 'Other' : (SORT_LABEL[rawSort] || rawSort), points: Math.trunc((pts || 0) * POINT_SHOW), epiphany: r.battle_r_spark_enable_flag === 'YES', classes: lst(r.ownable_link_base_class_define_id), note: '' });
    if (!other && Array.isArray(v.grades) && v.grades.length > 1) {
      v.variants = v.grades.map(g => {
        if (g.id === v.id) {
          return { id: v.id, grade: g.grade, rarity: v.rarity, name: v.name, cost: v.cost, x_cost: v.x_cost, category: v.category, desc: v.desc, talents: v.talents, talent_tags: v.talent_tags, talent_ids: v.talent_ids, course_no: v.course_no, points: v.points, epiphany: v.epiphany };
        }
        const vr = cat.row('card', g.id) || r;
        const vk = addCostRow(vr), vpts = vk ? pointVal(data, vk, 0) : 0;
        let vv; try { vv = builderCardView(data, m, g.id); } catch (ex) { vv = { id: g.id, name: g.id, desc: `(error: ${ex?.message || ex})` }; }
        return { id: g.id, grade: g.grade, rarity: vv.rarity || g.rarity, name: vv.name, cost: vv.cost, x_cost: vv.x_cost, category: vv.category, desc: vv.desc, talents: vv.talents, talent_tags: vv.talent_tags, talent_ids: vv.talent_ids, course_no: vv.course_no, points: Math.trunc((vpts || 0) * POINT_SHOW), epiphany: vr.battle_r_spark_enable_flag === 'YES' };
      });
    }
    let arr = groups.get(groupSort); if (!arr) { arr = []; groups.set(groupSort, arr); } arr.push(v);
  }
  const out = Array.from(groups.keys())
    .sort((a, b) => (SORT_ORDER.includes(a) ? SORT_ORDER.indexOf(a) : 99) - (SORT_ORDER.includes(b) ? SORT_ORDER.indexOf(b) : 99))
    .map(sort => ({
      sort,
      label: sort === 'OTHER' ? 'Other' : (SORT_LABEL[sort] || sort),
      cards: groups.get(sort).slice().sort(sort === 'SORT_FOOD'
        ? (a, b) => cmpStr(a.sort || '', b.sort || '') || dishCourseNum(a) - dishCourseNum(b) || (DISH_RARITY_ORDER[a.rarity] ?? 9) - (DISH_RARITY_ORDER[b.rarity] ?? 9) || cmpStr(a.name || '', b.name || '')
        : (a, b) => cmpStr(a.rarity || '', b.rarity || '') || (a.cost || 0) - (b.cost || 0) || cmpStr(a.name || '', b.name || '')),
    }));
  if (!other && remainingCount) out.push({ sort: 'OTHER', label: 'Other', count: remainingCount, lazy: true, cards: [] });
  return { char_id: String(cid), class: klass, groups: out };
}

export function epiphanyOptions(cat, cid, cardId, neutral = '') {
  const data = gameDataFor(cat), [m] = buildMember(cat, { char_id: String(cid), level: 60 }, 0, []);
  let base = '';
  for (const b of ownCardBases(cat, cid)) if (cardId === b || epiphanyVariants(cat, b).some(v => v.id === cardId)) { base = b; break; }
  if (!base && cat.row('card', cardId)) base = cardId;
  if (!base) return { card: cardId, base: '', takes: false, neutral: [], divine: [], why: "not this combatant's card" };
  const takes = (cat.row('card', base) || {}).battle_r_spark_enable_flag === 'YES', klass = m._class_id || '';
  const isSig = isSignatureVersion(data, base, cardId);
  const listFor = divine => allSparks(data, { divine }).map(r => {
    let why = eligible(data, base, r.id, { versionId: divine ? cardId : null, klass, main: (divine && neutral) ? neutral : null });
    if (!divine && isSig) why = ['the card already has a Signature Epiphany', ...why];
    return { id: r.id, god: (r.god_type && r.god_type !== 'none') ? r.god_type : '', text: markup(resolveSparkText(data, r.id), data), weight: intNum(r.r_spark_ratio, 0), cost: [r.add_cost_mathsign, intNum(r.add_cost_value, 0)], why };
  }).sort((a, b) => (a.why.length ? 1 : 0) - (b.why.length ? 1 : 0));
  const need = takes && !neutral && !isSig;
  return {
    card: cardId, base, takes, neutral: listFor(false), divine: listFor(true),
    why: takes ? '' : 'this card takes no Neutral / Divine Epiphany',
    divine_why: need ? 'A Divine Epiphany only goes on a card that already has an Epiphany: pick Epiphany 1-5 or a Neutral one first (game rule, U46)' : '',
  };
}

export function deckCheck(cat, cid, cards, memberExtra = null) {
  const data = gameDataFor(cat), spec = { char_id: String(cid), level: 60 };
  for (const k of ['level', 'limit', 'friendship', 'potential', 'ascend', 'partner', 'gear', 'fragments', 'season', 'corruption']) {
    if (memberExtra && memberExtra[k] !== undefined && memberExtra[k] !== null && memberExtra[k] !== '') spec[k] = memberExtra[k];
  }
  const [m] = buildMember(cat, spec, 0, []); m._cards_spec = [...cards];
  const lbCsMap = limitBreakCsChanges(cat, [m]);
  const notes = [], rules = [], deck = memberCards(cat, m, notes, { withIndex: true, warns: rules }), bases = ownCardBases(cat, cid);
  const views = deck.map(([played, sparks, base, idx]) => {
    const v = builderCardView(data, m, played, sparks, { withTips: true, lbCsMap });
    Object.assign(v, { base, sparks, index: idx, own: bases.includes(base) });
    const dm = divineMeta(data, sparks); if (dm) v.divine = dm;
    return v;
  });
  const entries = deck.map(([played, sparks, base, idx]) => ({
    id: played, base, divine: sparks.find(x => { const r = sparkRow(data, x); return r && isDivine(r); }) || '',
    dup: Boolean(typeof idx === 'number' && idx >= 0 && idx < cards.length && cards[idx] && typeof cards[idx] === 'object' && cards[idx].dup),
  }));
  const season = (memberExtra?.season === undefined || memberExtra?.season === null || memberExtra?.season === '') ? null : intNum(memberExtra.season);
  const gear = Array.isArray(memberExtra?.gear) ? memberExtra.gear : [];
  const starters = ownStarterBases(cat, cid);
  const w = weighDeck(data, bases, starters.length ? starters : bases.slice(0, 4), entries, gear);
  w.warnings = [...rules, ...w.warnings, ...seasonWarnings(cat, cards, gear, season)];
  const gone = [];
  cards.forEach((ent, idx) => {
    if (ent && typeof ent === 'object' && ent.removed) {
      const eid = String(ent.id || '');
      gone.push({ index: idx, id: eid, name: cat.row('card', eid) ? data.cardName(eid) : eid, neutral: ent.neutral || '', divine: ent.divine || '' });
    }
  });
  const sup = Object.entries(supportSparks(cat)).map(([k, v]) => ({ ...v, text: resolveSparkText(data, k) }));
  return { cards: views, notes, removed: gone, support_options: sup, partner: String(m.partner_id || ''), corruption: String(m.corruption || ''), season, lux_umbra: luxUmbra(cat, cards, gear), ...w };
}


// ============================================================================
// Deck-aware minimal Memory Fragment damage optimizer
// ============================================================================

const OPT_EGO_TO_STAT = {
  RED: 'S_RED_DMG_RATE',
  GREEN: 'S_GREEN_DMG_RATE',
  BLUE: 'S_BLUE_DMG_RATE',
  ORANGE: 'S_ORANGE_DMG_RATE',
  PURPLE: 'S_PURPLE_DMG_RATE',
};
const OPT_EGO_LABEL = {
  S_RED_DMG_RATE: 'Passion',
  S_GREEN_DMG_RATE: 'Order',
  S_BLUE_DMG_RATE: 'Justice',
  S_ORANGE_DMG_RATE: 'Instinct',
  S_PURPLE_DMG_RATE: 'Void',
};
const OPT_DMG_EFFS = new Set(['SKILL_EFF_DMG', 'SKILL_EFF_DMG_IGNORE_COND', 'SKILL_EFF_DMG_COOP']);
const OPT_SUP_EFFS = new Set([
  'SKILL_EFF_SHIELD', 'SKILL_EFF_SHIELD_IGNORE_COND',
  'SKILL_EFF_HEAL', 'SKILL_EFF_CURE', 'SKILL_EFF_CURE_IGNORE_COND',
]);
const OPT_CREATE_EFFS = new Set([
  'SKILL_EFF_CARD_GET', 'SKILL_EFF_CARD_GET_IGNORE_COND', 'SKILL_EFF_CARD_GET_REPLACED',
  'SKILL_EFF_CARD_GET_USER', 'SKILL_EFF_CARD_CHANGE', 'SKILL_EFF_CARD_USE',
]);
const OPT_CS_EFFS = new Set([
  'SKILL_EFF_CS_SET', 'SKILL_EFF_CS_SET_ADD', 'SKILL_EFF_CS_SET_ADD_AUTO',
  'SKILL_EFF_CS_SET_ADD_CARD', 'SKILL_EFF_CS_SET_ADD_CASTER_MODIFY',
  'SKILL_EFF_CS_SET_ADD_IGNORE_BLOCK', 'SKILL_EFF_CS_SET_ADD_IGNORE_COND',
  'SKILL_EFF_CS_SET_ADD_RANDOM', 'SKILL_EFF_CS_SET_ADD_RANDOM_IGNORE_COND',
  'SKILL_EFF_CS_ADD_COND_AUTO', 'SKILL_EFF_HAVE_CS_SET_ADD', 'SKILL_EFF_TRIGGER_CS',
]);

export function analyzeDeckProfile(cat, mem) {
  const data = gameDataFor(cat);
  const cls = String(mem.cls || '').toUpperCase();
  const ownerEgo = EGO_COMMON[String(mem.ego || '').toUpperCase()] || '';
  const ownerElem = OPT_EGO_TO_STAT[ownerEgo] || null;
  const bucketMap = new Map();
  let dmgTotal = 0, defDmg = 0, addiDmg = 0, dotDmg = 0, basicDmg = 0, supTotal = 0;
  let hasAgony = false;

  const addBucket = (w, wDef, wAtk, elemKey, isAddi, isDot, canCrit, cost, isBasic) => {
    if (!(w > 0)) return;
    const costBand = cost === 1 ? 1 : (cost >= 2 ? 2 : 0);
    const key = `${wDef}|${wAtk}|${elemKey || ''}|${isAddi ? 1 : 0}|${isDot ? 1 : 0}|${canCrit ? 1 : 0}|${costBand}|${isBasic ? 1 : 0}`;
    let b = bucketMap.get(key);
    if (!b) {
      b = { w: 0, wDef, wAtk, elemKey, isAddi, isDot, canCrit, costBand, isBasic };
      bucketMap.set(key, b);
    }
    b.w += w;
    dmgTotal += w;
    if (wDef > 0) defDmg += w;
    if (isAddi) addiDmg += w;
    if (isDot) dotDmg += w;
    if (isBasic) basicDmg += w;
  };

  const resolveEgo = (raw) => {
    const k = EGO_COMMON[String(raw || '').toUpperCase()] || '';
    if (k === 'EGO_OWNER' || !k) return ownerElem;
    if (k === 'EGO_BASIC') return null;
    if (k === 'EGO_ALL') return ownerElem;
    return OPT_EGO_TO_STAT[k] || null;
  };

  const walkEff = (eid, weight, elemKey, cost, isBasic, depth, seen) => {
    if (!eid || eid === 'none' || depth > 6 || weight < 0.05) return;
    const sk = `e:${eid}`;
    if (seen.has(sk)) return;
    const se = cat.row('skill_eff', eid);
    if (!se) return;
    seen.add(sk);
    const eff = String(se.eff || '');
    const val = num(se.eff_value, 0);
    const cnt = Math.max(1, Math.min(8, num(se.eff_count_value, 1)));
    const attrs = lst(se.eff_attr);

    if (OPT_DMG_EFFS.has(eff)) {
      if (!attrs.includes('DMG_ATTR_IGNORE_STAT')) {
        let wDef = 0, wAtk = 1;
        for (const a of attrs) {
          if (a in DEF_BASED) { [wDef, wAtk] = DEF_BASED[a]; break; }
        }
        if (wDef === 0 && attrs.includes('DMG_ATTR_CLASS') && CLASS_DEF_BASED.has(cls)) {
          [wDef, wAtk] = DEF_BASED.DMG_ATTR_BASE_ON_DEF;
        }
        const hitW = weight * Math.max(25, Math.abs(val) || 100) * cnt;
        addBucket(
          hitW, wDef, wAtk, elemKey,
          attrs.includes('DMG_ATTR_ADDITIONAL_ATTACK'),
          attrs.includes('DMG_ATTR_DOT_ATTACK'),
          !attrs.includes('DMG_ATTR_NO_STAT_CRI'),
          cost, isBasic,
        );
      }
    } else if (OPT_SUP_EFFS.has(eff)) {
      supTotal += weight * Math.max(25, Math.abs(val) || 80) * cnt;
    } else if (OPT_CS_EFFS.has(eff)) {
      for (const csid of lst(se.link_cs_id)) {
        if (!csid || csid === 'none') continue;
        const csk = `cs:${csid}`;
        const cr = cat.row('cs', csid);
        if (!cr) continue;
        const csEffs = lst(cr.link_skill_eff_id);
        const isDotCs = cr.cs_buff_type === 'CS_DEBUFF_DOT'
          || csEffs.some(id => lst(cat.row('skill_eff', id)?.eff_attr).includes('DMG_ATTR_DOT_ATTACK'));
        if (isDotCs) hasAgony = true;
        if (seen.has(csk)) continue;
        seen.add(csk);
        const mult = isDotCs ? Math.max(1, Math.min(5, Math.abs(val) || 1)) * 1.5 : 1.0;
        for (const sub of csEffs) walkEff(sub, weight * cnt * mult, elemKey, cost, isBasic, depth + 1, seen);
      }
    } else if (OPT_CREATE_EFFS.has(eff) && se.target_card_set === 'CARD_SET_DESIGNED') {
      const copies = Math.max(1, Math.min(4, Math.abs(val) || 1)) * cnt;
      for (const cid of lst(se.target_card_set_opt_multiple_link)) {
        walkCard(cid, [], weight * copies * 0.85, depth + 1, seen);
      }
    }
    for (const dcol of ['during_eff_0_link_skill_eff_id', 'during_eff_1_link_skill_eff_id']) {
      const deid = se[dcol];
      if (deid && deid !== 'none') walkEff(deid, weight, elemKey, cost, isBasic, depth + 1, seen);
    }
  };

  const walkCard = (cid, sparks, mult, depth, seen) => {
    if (!cid || cid === 'none' || depth > 4) return;
    const ck = `c:${cid}`;
    if (seen.has(ck)) return;
    const r = cat.row('card', cid);
    if (!r) return;
    seen.add(ck);
    const catg = String(r.card_category || '');
    const cost = num(r.cost, 1);
    const isBasic = String(r.sort || '') === 'SORT_START';
    let w = mult;
    if (catg === 'CARD_UPGRADE') w *= 3.0;
    else if (cost === 0) w *= 1.15;
    const elemKey = resolveEgo(r.ego_type);
    for (const eid of lst(r.link_skill_eff_id)) walkEff(eid, w, elemKey, cost, isBasic, depth + 1, seen);
    for (const sid of sparks || []) {
      const sr = sparkRow(data, sid);
      if (!sr) continue;
      for (const eid of lst(sr.add_link_skill_eff_id)) walkEff(eid, w, elemKey, cost, isBasic, depth + 1, seen);
    }
  };

  const cards = memberCards(cat, mem, []);
  for (const [cid, sp] of cards) walkCard(cid, sp, 1.0, 0, new Set());

  const buckets = Array.from(bucketMap.values());
  const defFrac = dmgTotal > 0 ? defDmg / dmgTotal : 0;
  const addiFrac = dmgTotal > 0 ? addiDmg / dmgTotal : 0;
  const dotFrac = dmgTotal > 0 ? dotDmg / dmgTotal : 0;
  const basicFrac = dmgTotal > 0 ? basicDmg / dmgTotal : 0;
  const isSupport = buckets.length === 0;

  let summary;
  if (isSupport) {
    summary = 'Support (no attack cards) · DEF / EP';
  } else {
    const parts = [];
    if (defFrac >= 0.85) parts.push('DEF');
    else if (defFrac >= 0.15) parts.push(`DEF ${Math.round(defFrac * 100)}% / ATK`);
    else parts.push('ATK');
    if (addiFrac >= 0.1) parts.push(`Extra Attack ${Math.round(addiFrac * 100)}%`);
    if (dotFrac >= 0.1) parts.push(`DoT ${Math.round(dotFrac * 100)}%`);
    if (ownerElem && OPT_EGO_LABEL[ownerElem] && buckets.some(b => b.elemKey === ownerElem)) {
      parts.push(OPT_EGO_LABEL[ownerElem]);
    }
    summary = parts.join(' · ');
  }

  return {
    buckets, dmgTotal, supTotal, defFrac, addiFrac, dotFrac, basicFrac,
    hasAgony, ownerElem, cardCount: cards.length, isSupport, summary,
  };
}

function collectStaticSetStats(fc, sets) {
  const stat = { atkR: 0, atkA: 0, defR: 0, defA: 0, hpR: 0, hpA: 0, cri: 0, cd: 0, addi: 0, dot: 0, ep: 0, elem: {} };
  const setCnt = {};
  for (const s of sets) setCnt[s] = (setCnt[s] || 0) + 1;
  const setById = new Map(fc.sets.map(s => [s.id, s]));
  for (const [sid, cnt] of Object.entries(setCnt)) {
    const sr = setById.get(sid);
    if (!sr) continue;
    for (const t of sr.tiers) {
      if (cnt >= t.pieces && t.type === 'SET_TYPE_STAT') optAddStat(stat, t.link, t.value);
    }
  }
  return { stat, setCnt };
}

function optAddStat(st, k, v) {
  if (k === 'S_ATK_INC_RATE_OUT') st.atkR += v;
  else if (k === 'S_ATK_INC_ADD_OUT') st.atkA += v;
  else if (k === 'S_DEF_INC_RATE_OUT') st.defR += v;
  else if (k === 'S_DEF_INC_ADD_OUT') st.defA += v;
  else if (k === 'S_HP_INC_RATE_OUT') st.hpR += v;
  else if (k === 'S_HP_INC_ADD_OUT') st.hpA += v;
  else if (k === 'S_CRI_INC_ADD') st.cri += v;
  else if (k === 'S_CRI_DMG_RATE_INC_ADD') st.cd += v;
  else if (k === 'S_ADDI_ATK_DMG_RATE_INC_ADD') st.addi += v;
  else if (k === 'S_DOT_ATK_DMG_RATE_INC_ADD') st.dot += v;
  else if (k === 'S_CHARGING_POWER_INC_ADD') st.ep += v;
  else {
    const sk = sheetKey(k);
    st.elem[sk] = (st.elem[sk] || 0) + v;
  }
}

function optLayered(l, dRate, dAdd) {
  return ((num(l.base) + num(l.partner_base)) * (1 + (num(l.rate_out) + num(l.atk_def_rate_out) + dRate) / 100) + (num(l.add_out) + dAdd))
    * (1 + num(l.cal) / 100) * (1 + num(l.rate_in) / 100) + num(l.add_in);
}

function pickRecommendedSets(cat, fc, charId, prof, { keepSets = false, currentFragments = null } = {}) {
  const setById = new Map(fc.sets.map(s => [s.id, s]));
  const minPcs = id => setById.get(id)?.tiers?.[0]?.pieces || 2;
  const st = fragCharSetting(cat, charId);
  const raw = (st.sets && st.sets[0]) ? [...st.sets[0]] : [];
  if (!prof.isSupport && raw.includes('set_public_008')) {
    const have = new Set(raw);
    const fillers = prof.defFrac >= 0.5
      ? ['set_public_007', 'set_public_011', ...(prof.hasAgony ? ['set_public_019'] : []), 'set_public_009', ...(prof.basicFrac > 0 ? ['set_public_010'] : [])]
      : ['set_public_011', 'set_public_009', ...(prof.hasAgony ? ['set_public_019'] : []), ...(prof.basicFrac > 0 ? ['set_public_010'] : []), 'set_public_007'];
    const rep = fillers.find(id => !have.has(id) && setById.has(id));
    if (rep) raw[raw.indexOf('set_public_008')] = rep;
  }
  const fallback = [];
  const src = raw.length ? raw : [prof.defFrac >= 0.5 ? 'set_public_007' : 'set_public_009', 'set_public_011', 'set_public_008'];
  for (const id of src) {
    if (!setById.has(id)) continue;
    const n = minPcs(id);
    for (let i = 0; i < n && fallback.length < 6; i++) fallback.push(id);
  }
  while (fallback.length < 6) fallback.push(prof.defFrac >= 0.5 ? 'set_public_007' : 'set_public_009');

  let kept = false;
  if (keepSets && Array.isArray(currentFragments) && currentFragments.length) {
    const bySlot = new Map();
    for (const f of currentFragments) {
      const s = intNum(f && f.slot, 0);
      if (s >= 1 && s <= 6 && f.set && setById.has(String(f.set))) bySlot.set(s, String(f.set));
    }
    if (bySlot.size > 0) {
      kept = true;
      const out = [];
      for (let s = 1; s <= 6; s++) out.push(bySlot.get(s) || fallback[s - 1]);
      return { sets: out, kept };
    }
  }
  return { sets: fallback.slice(0, 6), kept };
}

function buildManualDeckProfile(mem, manual, fallbackCardCount = 0) {
  const mode = String(manual?.mode || 'auto').toLowerCase();
  const ownerEgo = EGO_COMMON[String(mem.ego || '').toUpperCase()] || '';
  const ownerElem = OPT_EGO_TO_STAT[ownerEgo] || null;
  if (mode === 'support') {
    return {
      buckets: [], dmgTotal: 0, supTotal: 100, defFrac: 0, addiFrac: 0, dotFrac: 0, basicFrac: 0,
      hasAgony: false, ownerElem, cardCount: fallbackCardCount,
      isSupport: true, manualMode: 'support', summary: 'Support · DEF / EP',
    };
  }
  const clampPct = (v, fb = 0) => Math.max(0, Math.min(100, Number.isFinite(Number(v)) ? Number(v) : fb));
  const defPct = clampPct(manual?.def_pct, 0);
  const defFrac = defPct / 100;
  const atkFrac = 1 - defFrac;
  let addiPct = clampPct(manual?.addi_pct, 0);
  let dotPct = clampPct(manual?.dot_pct, 0);
  if (addiPct + dotPct > 100) {
    const scale = 100 / (addiPct + dotPct);
    addiPct *= scale;
    dotPct *= scale;
  }
  const addiFrac = addiPct / 100;
  const dotFrac = dotPct / 100;
  const directFrac = Math.max(0, 1 - addiFrac - dotFrac);
  const useElem = manual?.use_elem !== false;
  const canCrit = manual?.can_crit !== false;
  const elemKey = useElem ? ownerElem : null;
  const [defWD, defWA] = DEF_BASED.DMG_ATTR_BASE_ON_DEF;

  const buckets = [];
  const pushTypes = (scaleW, wDef, wAtk) => {
    if (!(scaleW > 1e-6)) return;
    if (directFrac > 1e-6) buckets.push({ w: 1000 * scaleW * directFrac, wDef, wAtk, elemKey, isAddi: false, isDot: false, canCrit, costBand: 0, isBasic: false });
    if (addiFrac > 1e-6) buckets.push({ w: 1000 * scaleW * addiFrac, wDef, wAtk, elemKey, isAddi: true, isDot: false, canCrit, costBand: 0, isBasic: false });
    if (dotFrac > 1e-6) buckets.push({ w: 1000 * scaleW * dotFrac, wDef, wAtk, elemKey, isAddi: false, isDot: true, canCrit, costBand: 0, isBasic: false });
  };
  pushTypes(atkFrac, 0, 1);
  pushTypes(defFrac, defWD, defWA);

  const parts = [];
  const defR = Math.round(defPct);
  if (defR >= 100) parts.push('DEF');
  else if (defR <= 0) parts.push('ATK');
  else parts.push(`DEF ${defR}% / ATK ${100 - defR}%`);
  const addiR = Math.round(addiPct), dotR = Math.round(dotPct);
  if (addiR > 0) parts.push(`Extra Attack ${addiR}%`);
  if (dotR > 0) parts.push(`DoT ${dotR}%`);
  if (addiR === 0 && dotR === 0) parts.push('Direct');
  if (elemKey && OPT_EGO_LABEL[elemKey]) parts.push(OPT_EGO_LABEL[elemKey]);
  else if (!useElem) parts.push('Non-elemental');
  if (!canCrit) parts.push('No crit');

  return {
    buckets, dmgTotal: 1000, supTotal: 0, defFrac, addiFrac, dotFrac,
    basicFrac: directFrac > 0 ? directFrac * 0.25 : 0,
    hasAgony: dotFrac > 0, ownerElem,
    cardCount: fallbackCardCount, isSupport: false, manualMode: 'manual',
    useElem, canCrit, summary: parts.join(' · '),
  };
}

export function recommendFragments(cat, mem, {
  rarity = 'legend', keepSets = false, currentFragments = null,
  rollQuality = 100, manual = null, targetCri = null,
} = {}) {
  const rar = ['common', 'uncommon', 'rare', 'legend'].includes(rarity) ? rarity : 'legend';
  const qPct = Math.max(0, Math.min(100, Number.isFinite(Number(rollQuality)) ? Math.round(Number(rollQuality)) : 100));
  const qFrac = qPct / 100;
  const rawTC = targetCri === '' || targetCri == null ? null : Number(targetCri);
  const wantCri = (rawTC != null && Number.isFinite(rawTC)) ? Math.max(0, Math.min(100, rawTC)) : null;
  const fc = fragmentCatalog(cat);
  const autoProf = analyzeDeckProfile(cat, mem);
  const reqMode = String(manual?.mode || 'auto').toLowerCase();
  const isManual = reqMode === 'manual' || reqMode === 'support';
  const prof = isManual ? buildManualDeckProfile(mem, manual, autoProf.cardCount) : { ...autoProf, manualMode: 'auto' };
  const { sets, kept } = pickRecommendedSets(cat, fc, String(mem.char_id), prof, { keepSets, currentFragments });

  const maxLv = fragMaxLevel(cat, rar);
  const startSubs = fragStartSubs(cat, rar);
  const nSubs = Math.min(4, startSubs + maxLv);
  const upsPer = Math.max(0, maxLv - Math.max(0, nSubs - startSubs));

  // Static set stat bonuses + expected conditional 4pc bonuses for main/sub balance
  const { stat: baseStat, setCnt } = collectStaticSetStats(fc, sets);
  const has4 = id => (setCnt[id] || 0) >= 4;
  if (has4('set_public_012')) baseStat.elem.S_ORANGE_DMG_RATE = (baseStat.elem.S_ORANGE_DMG_RATE || 0) + 20;
  if (has4('set_public_015')) baseStat.elem.S_GREEN_DMG_RATE = (baseStat.elem.S_GREEN_DMG_RATE || 0) + 20;
  if (has4('set_public_016')) baseStat.elem.S_PURPLE_DMG_RATE = (baseStat.elem.S_PURPLE_DMG_RATE || 0) + 20;
  if (has4('set_public_018')) baseStat.elem.S_RED_DMG_RATE = (baseStat.elem.S_RED_DMG_RATE || 0) + 20;
  if (has4('set_public_022')) baseStat.elem.S_PURPLE_DMG_RATE = (baseStat.elem.S_PURPLE_DMG_RATE || 0) + 30;
  if (has4('set_public_023')) baseStat.elem.S_ORANGE_DMG_RATE = (baseStat.elem.S_ORANGE_DMG_RATE || 0) + 25;
  if (has4('set_public_024')) {
    baseStat.elem.S_BLUE_DMG_RATE = (baseStat.elem.S_BLUE_DMG_RATE || 0) + 30;
    baseStat.elem.S_GREEN_DMG_RATE = (baseStat.elem.S_GREEN_DMG_RATE || 0) + 30;
  }
  const setCd1 = has4('set_public_006') ? 35 : 0;
  const setCri2 = has4('set_public_020') ? 20 : 0;
  const setCriBase = (has4('set_public_030') ? 16 : 0) + (has4('set_public_026') ? 15 : 0);
  const setCdBase = (has4('set_public_028') ? 35 : 0) + (has4('set_public_029') ? 25 : 0)
    + (has4('set_public_031') && prof.ownerElem === 'S_BLUE_DMG_RATE' ? 15 : 0);
  const setDotCd = has4('set_public_029') ? 15 : 0;

  const L = mem.layers;
  const ex = mem.stat_extra || {};
  const hasCrit = !prof.isSupport && prof.buckets.some(b => b.canCrit);
  // Modest additive-dilution priors for Extra/DoT (scoring only, never added to output stats)
  // so DoT/Extra builds balance Crit realistically instead of dumping all upgrades into one bucket.
  const PRIOR_ADDI = 35, PRIOR_DOT = 35;
  const score = (st) => {
    const atk = optLayered(L.atk, st.atkR, st.atkA);
    const def = optLayered(L.def, st.defR, st.defA);
    const hp = optLayered(L.hp, st.hpR, st.hpA);
    if (prof.isSupport) {
      return def * (1 + st.ep * 0.003) + hp * 0.15 + atk * 0.001;
    }
    const tie = (st.ep * 0.004 + (def / 200) * 0.002 + (hp / 400) * 0.001 + (atk / 500) * 0.0005) * 1e-4;
    let tot = 0;
    const baseCri = num(mem.cri) + st.cri + setCriBase;
    const baseCd = num(mem.cri_dmg) + st.cd + setCdBase;
    const addiM = 1 + (num(ex.S_ADDI_ATK_DMG_RATE) + st.addi + PRIOR_ADDI) / 100;
    const dotM = 1 + (num(ex.S_DOT_ATK_DMG_RATE) + st.dot + PRIOR_DOT) / 100;
    for (const b of prof.buckets) {
      const base = b.wDef * def + b.wAtk * atk;
      const elM = b.elemKey ? 1 + (num(ex[b.elemKey]) + (st.elem[b.elemKey] || 0)) / 100 : 1;
      let cM = 1;
      if (b.canCrit) {
        const c = Math.max(0, Math.min(100, baseCri + (b.costBand === 2 ? setCri2 : 0)));
        const cd = baseCd + (b.costBand === 1 ? setCd1 : 0) + (b.isDot ? setDotCd : 0);
        cM = 1 + (c / 100) * Math.max(0, cd / 100 - 1);
      }
      tot += b.w * base * elM * (b.isAddi ? addiM : 1) * (b.isDot ? dotM : 1) * cM;
    }
    let out = tot * (1 + tie);
    if (wantCri != null && hasCrit) {
      const d = Math.max(0, Math.abs((num(mem.cri) + st.cri) - wantCri) - 0.75);
      if (d > 0) out /= (1 + 0.03 * d + 0.005 * d * d);
    }
    return out;
  };

  const poolTarget = (pool) => {
    if (!pool || !pool.length) return 0;
    const lo = Math.min(...pool), hi = Math.max(...pool);
    return lo + qFrac * (hi - lo);
  };
  const subsInfo = fc.subs
    .map(o => {
      const rPool = (o.rolls[rar] || []).slice().sort((a, b) => a - b);
      const uPool = (o.ups[rar] || []).slice().sort((a, b) => a - b);
      return {
        stat: o.stat,
        rPool,
        uPool,
        first: poolTarget(rPool),
        up: poolTarget(uPool),
      };
    })
    .filter(o => o.rPool.length > 0 && o.first > 0);
  const mainValOf = (slot, stat) => {
    const o = fc.mains[slot].find(x => x.stat === stat) || fc.mains[slot][0];
    return o ? round4(num(o.base[rar]) + num(o.per_level[rar]) * maxLv) : 0;
  };

  const usedElems = new Set(prof.buckets.map(b => b.elemKey).filter(Boolean));
  const m1 = fc.mains[1][0].stat;
  const m2 = fc.mains[2][0].stat;
  const m3 = fc.mains[3][0].stat;
  const m4Opts = fc.mains[4].map(o => o.stat).filter(k => k !== 'S_HP_INC_RATE_OUT' || prof.isSupport);
  const m5Opts = fc.mains[5].map(o => o.stat).filter(k => {
    if (k === 'S_ATK_INC_RATE_OUT') return !prof.isSupport;
    if (k === 'S_HP_INC_RATE_OUT') return prof.isSupport;
    return usedElems.has(sheetKey(k));
  });
  if (!m5Opts.length) m5Opts.push(fc.mains[5][0].stat);
  const m6Opts = fc.mains[6].map(o => o.stat).filter(k =>
    prof.isSupport
      ? (k === 'S_DEF_INC_RATE_OUT' || k === 'S_CHARGING_POWER_INC_ADD' || k === 'S_HP_INC_RATE_OUT')
      : (k === 'S_ATK_INC_RATE_OUT' || k === 'S_DEF_INC_RATE_OUT')
  );
  if (!m6Opts.length) m6Opts.push(fc.mains[6][0].stat);

  const isCritStat = k => k === 'S_CRI_INC_ADD' || k === 'S_CRI_DMG_RATE_INC_ADD';
  // Cap per-substat upgrades (max 3 total rolls = 1 base + 2 upgrades on Legendary)
  // so no piece stacks 4-5 rolls into a single stat while still allowing normal double-crit pieces.
  const maxUpsPerSub = Math.max(2, Math.ceil(upsPer / Math.max(1, nSubs)));
  const seeds = (wantCri == null && hasCrit && upsPer > 0 && (prof.addiFrac > 0.1 || prof.dotFrac > 0.1))
    ? [0, 0.5, 1.0]
    : [0];

  const solveFor = (mains, critShare) => {
    const st = { ...baseStat, elem: { ...baseStat.elem } };
    for (let i = 0; i < 6; i++) optAddStat(st, mains[i], mainValOf(i + 1, mains[i]));

    const slotSubs = Array.from({ length: 6 }, () => []);
    const slotSet = Array.from({ length: 6 }, (_, i) => new Set([mains[i]]));

    // Phase 1: pick nSubs distinct base substats per piece (round-robin balances ratios)
    for (let r = 0; r < nSubs; r++) {
      for (let i = 0; i < 6; i++) {
        let bestS = -1, bestO = null;
        for (const o of subsInfo) {
          if (slotSet[i].has(o.stat)) continue;
          // In crit-seeded runs ensure CRI and CRIDMG are present in the first two base slots
          if (critShare > 0 && r < 2 && !isCritStat(o.stat)
              && subsInfo.some(q => isCritStat(q.stat) && !slotSet[i].has(q.stat))) continue;
          optAddStat(st, o.stat, o.first);
          const sc = score(st);
          optAddStat(st, o.stat, -o.first);
          if (sc > bestS) { bestS = sc; bestO = o; }
        }
        if (bestO) {
          slotSubs[i].push({ info: bestO, ups: 0 });
          slotSet[i].add(bestO.stat);
          optAddStat(st, bestO.stat, bestO.first);
        }
      }
    }

    // Phase 2: greedy global upgrade roll allocation (capped per stat; relaxes CR cap only on CR-main builds if an explicit high targetCri requires >3 rolls)
    const totalUps = 6 * upsPer;
    const critSteps = Math.round(totalUps * critShare);
    const left = Array(6).fill(upsPer);
    const canRelaxCri = () => wantCri != null && hasCrit && mains[3] === 'S_CRI_INC_ADD' && (num(mem.cri) + st.cri) < wantCri - 0.75;
    const pickUpgrade = (critOnly, respectSubCap) => {
      let bestS = -1, bi = -1, bj = -1, bestUps = 99;
      const relaxCri = respectSubCap && canRelaxCri() && !slotSubs.some((a, i) => left[i] > 0 && a.some(x => x.info.stat === 'S_CRI_INC_ADD' && x.ups < maxUpsPerSub));
      for (let i = 0; i < 6; i++) {
        if (left[i] <= 0) continue;
        const arr = slotSubs[i];
        for (let j = 0; j < arr.length; j++) {
          const item = arr[j], o = item.info;
          if (critOnly && !isCritStat(o.stat)) continue;
          if (respectSubCap && item.ups >= maxUpsPerSub && !(relaxCri && o.stat === 'S_CRI_INC_ADD')) continue;
          optAddStat(st, o.stat, o.up);
          const sc = score(st);
          optAddStat(st, o.stat, -o.up);
          if (sc > bestS + 1e-9 || (Math.abs(sc - bestS) <= 1e-9 && item.ups < bestUps)) {
            bestS = sc; bi = i; bj = j; bestUps = item.ups;
          }
        }
      }
      return bi >= 0 ? [bi, bj] : null;
    };
    for (let step = 0; step < totalUps; step++) {
      const critOnly = step < critSteps;
      let hit = pickUpgrade(critOnly, true);
      if (!hit && critOnly) hit = pickUpgrade(false, true);
      if (!hit) hit = pickUpgrade(false, false);
      if (!hit) break;
      const [bi, bj] = hit;
      slotSubs[bi][bj].ups++;
      left[bi]--;
      optAddStat(st, slotSubs[bi][bj].info.stat, slotSubs[bi][bj].info.up);
    }

    // Phase 3: polish within-slot upgrade swaps & 0-upgrade base substat replacements (respecting per-stat cap)
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      let curS = score(st);
      for (let i = 0; i < 6; i++) {
        const arr = slotSubs[i];
        for (let a = 0; a < arr.length; a++) {
          for (let b = 0; b < arr.length; b++) {
            if (a === b || arr[a].ups <= 0 || (arr[b].ups >= maxUpsPerSub && !(arr[b].info.stat === 'S_CRI_INC_ADD' && canRelaxCri()))) continue;
            optAddStat(st, arr[a].info.stat, -arr[a].info.up);
            optAddStat(st, arr[b].info.stat, arr[b].info.up);
            const sc = score(st);
            if (sc > curS + 1e-9) {
              arr[a].ups--; arr[b].ups++;
              curS = sc; moved = true;
            } else {
              optAddStat(st, arr[a].info.stat, arr[a].info.up);
              optAddStat(st, arr[b].info.stat, -arr[b].info.up);
            }
          }
        }
        for (let a = 0; a < arr.length; a++) {
          if (arr[a].ups > 0) continue;
          const curO = arr[a].info;
          optAddStat(st, curO.stat, -curO.first);
          let bestO = curO, bestS = curS;
          for (const o of subsInfo) {
            if (o.stat === curO.stat || slotSet[i].has(o.stat)) continue;
            optAddStat(st, o.stat, o.first);
            const sc = score(st);
            optAddStat(st, o.stat, -o.first);
            if (sc > bestS + 1e-9) { bestS = sc; bestO = o; }
          }
          if (bestO !== curO) {
            slotSet[i].delete(curO.stat);
            slotSet[i].add(bestO.stat);
            arr[a].info = bestO;
            curS = bestS;
            moved = true;
          }
          optAddStat(st, bestO.stat, bestO.first);
        }
      }
      if (!moved) break;
    }

    return { score: score(st), slotSubs };
  };

  let bestScore = -1, bestMains = null, bestSubs = null;
  for (const m4 of m4Opts) {
    for (const m5 of m5Opts) {
      for (const m6 of m6Opts) {
        const mains = [m1, m2, m3, m4, m5, m6];
        for (const seed of seeds) {
          const cand = solveFor(mains, seed);
          if (cand.score > bestScore) {
            bestScore = cand.score;
            bestMains = mains;
            bestSubs = cand.slotSubs;
          }
        }
      }
    }
  }

  // Error-diffused snapping to exact discrete game roll pools so totals match rollQuality
  // closely across all 6 pieces with 0 fragmentStats() validation warnings.
  const errAcc = new Map();
  const pickRoll = (statKey, pool, target) => {
    if (!pool.length) return 0;
    if (qPct >= 100) return pool[pool.length - 1];
    if (qPct <= 0) return pool[0];
    const prevErr = errAcc.get(statKey) || 0;
    const want = target + prevErr;
    let best = pool[0], bestD = Math.abs(pool[0] - want);
    for (let idx = 1; idx < pool.length; idx++) {
      const d = Math.abs(pool[idx] - want);
      if (d < bestD - 1e-12) { best = pool[idx]; bestD = d; }
    }
    errAcc.set(statKey, want - best);
    return best;
  };

  const fragments = bestMains.map((mn, i) => ({
    slot: i + 1,
    set: sets[i],
    rarity: rar,
    level: maxLv,
    main: mn,
    subs: bestSubs[i]
      .slice()
      .sort((a, b) => b.ups - a.ups)
      .map(x => {
        const firstVal = pickRoll(`r:${x.info.stat}`, x.info.rPool, x.info.first);
        const upsVals = [];
        const upPool = x.info.uPool.length ? x.info.uPool : x.info.rPool;
        const upTgt = x.info.uPool.length ? x.info.up : x.info.first;
        for (let k = 0; k < x.ups; k++) upsVals.push(pickRoll(`u:${x.info.stat}`, upPool, upTgt));
        upsVals.sort((a, b) => b - a);
        const rolls = [firstVal, ...upsVals];
        return {
          stat: x.info.stat,
          rolls,
          value: round4(rolls.reduce((s, v) => s + v, 0)),
        };
      }),
  }));

  return {
    fragments,
    sets,
    profile: {
      summary: prof.summary,
      mode: prof.manualMode || 'auto',
      roll_quality: qPct,
      target_cri: (wantCri != null && hasCrit) ? Math.round(wantCri * 10) / 10 : null,
      card_count: prof.cardCount,
      is_support: prof.isSupport,
      def_pct: Math.round(prof.defFrac * 100),
      addi_pct: Math.round(prof.addiFrac * 100),
      dot_pct: Math.round(prof.dotFrac * 100),
      use_elem: prof.manualMode === 'manual' ? Boolean(prof.useElem) : Boolean(prof.ownerElem && prof.buckets.some(b => b.elemKey === prof.ownerElem)),
      can_crit: prof.manualMode === 'manual' ? Boolean(prof.canCrit) : (prof.isSupport ? true : prof.buckets.some(b => b.canCrit)),
      has_agony: prof.hasAgony,
      sets_kept: kept,
      auto_summary: autoProf.summary,
    },
  };
}


const SUBSTAT_RANK_DEFS = [
  ['atk_pct', 'S_ATK_INC_RATE_OUT', 'ATK', true, 1.3],
  ['atk_flat', 'S_ATK_INC_ADD_OUT', 'ATK', false, 8],
  ['def_pct', 'S_DEF_INC_RATE_OUT', 'DEF', true, 1.3],
  ['def_flat', 'S_DEF_INC_ADD_OUT', 'DEF', false, 5],
  ['cri', 'S_CRI_INC_ADD', 'Crit Chance', true, 2],
  ['cri_dmg', 'S_CRI_DMG_RATE_INC_ADD', 'Crit Damage', true, 4],
  ['addi_dmg', 'S_ADDI_ATK_DMG_RATE_INC_ADD', 'Extra Attack Dmg', true, 3.4],
  ['dot_dmg', 'S_DOT_ATK_DMG_RATE_INC_ADD', 'DoT Dmg', true, 3.4],
];

export function substatRankRolls(cat, { rarity = 'legend' } = {}) {
  const rar = ['common', 'uncommon', 'rare', 'legend'].includes(rarity) ? rarity : 'legend';
  const fc = fragmentCatalog(cat);
  const byStat = new Map((fc.subs || []).map(o => [o.stat, o]));
  const fmtV = v => String(round2(v));
  return SUBSTAT_RANK_DEFS.map(([kind, statKey, name, isPct, fallback]) => {
    const o = byStat.get(statKey);
    const pool = (o?.ups?.[rar]?.length ? o.ups[rar] : o?.rolls?.[rar]) || [];
    const val = pool.length ? Math.max(...pool) : fallback;
    const label = `${name} +${fmtV(val)}${isPct ? '%' : ''}`;
    return { stat: kind, stat_key: statKey, label, kind, value: val, is_pct: isPct };
  });
}


// ============================================================================
// In-game Details -> Stats inverse Memory Fragment builder
// ============================================================================

function outOfBattleLayered(layer, dRate = 0, dAdd = 0) {
  return layeredStat(num(layer?.base), {
    partnerBase: num(layer?.partner_base),
    rateOut: num(layer?.rate_out) + dRate,
    atkDefRateOut: num(layer?.atk_def_rate_out),
    addOut: num(layer?.add_out) + dAdd,
    cal: 0,
    rateIn: 0,
    addIn: 0,
  });
}

function sheetFromNoGearMember(m) {
  const r2 = v => round2(num(v));
  const ownerEgo = EGO_COMMON[String(m.ego || '').toUpperCase()] || '';
  const elemKey = OPT_EGO_TO_STAT[ownerEgo] || null;
  const ex = m.stat_extra || {};
  return {
    atk: outOfBattleLayered(m.layers?.atk),
    def: outOfBattleLayered(m.layers?.def),
    hp: outOfBattleLayered(m.layers?.hp),
    cri: r2(m.cri),
    cri_dmg: r2(m.cri_dmg),
    weak: r2(m.weak_rate || 125),
    ep: r2(m.charging),
    elem_key: elemKey,
    elem_label: elemKey ? (OPT_EGO_LABEL[elemKey] || 'Elemental') : 'Elemental',
    elem: elemKey ? r2(ex[elemKey] || 0) : 0,
    addi_dmg: r2(ex.S_ADDI_ATK_DMG_RATE || 0),
    dot_dmg: r2(ex.S_DOT_ATK_DMG_RATE || 0),
  };
}

export function outOfBattleSheet(cat, memberSpec) {
  const cleanSpec = { ...(memberSpec || {}), gear: [], fragments: [] };
  const [mBase] = buildMember(cat, cleanSpec, 0, []);
  const [mCur] = (memberSpec?.fragments?.length)
    ? buildMember(cat, { ...(memberSpec || {}), gear: [] }, 0, [])
    : [mBase];
  const base = sheetFromNoGearMember(mBase);
  const current = sheetFromNoGearMember(mCur);

  const warnings = [];
  const lv = intNum(memberSpec?.level, 1);
  if (lv < 50) warnings.push(`Level is ${lv} (< 50) — base stats may be lower than in-game.`);
  const hasPartner = Boolean(memberSpec?.partner && (typeof memberSpec.partner === 'string' ? memberSpec.partner : memberSpec.partner.id));
  if (!hasPartner) {
    warnings.push('No partner equipped — partner base stats are included on the in-game stat screen.');
  } else if (typeof memberSpec.partner === 'object' && intNum(memberSpec.partner.level, 60) < 50) {
    warnings.push(`Partner is Lv ${intNum(memberSpec.partner.level, 1)} (< 50) — base stats may be lower than in-game.`);
  }
  const boughtNodes = Object.values(mBase._pot_bought || {}).filter(v => v > 0).length;
  if (boughtNodes === 0) {
    warnings.push('No potentials unlocked — stat potential nodes (Crit, Crit DMG, Elemental DMG) show on the in-game stat screen.');
  }
  const bond = intNum(memberSpec?.friendship, 0);
  if (bond === 0) {
    warnings.push('Friendship is 0 — in-game Friendship adds flat ATK / DEF / HP.');
  }
  const hasGear = Array.isArray(memberSpec?.gear) && memberSpec.gear.some(g => g && g.id);
  const hasRateIn = num(mBase.layers?.atk?.rate_in) !== 0 || num(mBase.layers?.def?.rate_in) !== 0 || num(mBase.layers?.hp?.rate_in) !== 0;

  return {
    base,
    current,
    warnings,
    has_gear: hasGear,
    has_in_battle_passive: hasRateIn,
    pot_nodes: boughtNodes,
    level: lv,
    friendship: bond,
    has_partner: hasPartner,
    _mBase: mBase,
  };
}

function expandSetChoices(cat, fc, charId, prof, setSpecs) {
  const setById = new Map(fc.sets.map(s => [s.id, s]));
  const fourOnlyIds = fc.sets.filter(s => (s.tiers?.[0]?.pieces || 2) >= 4).map(s => s.id);
  const rec = pickRecommendedSets(cat, fc, charId, prof).sets;
  if (!Array.isArray(setSpecs) || !setSpecs.length) return { sets: rec, usedRecommended: true };

  const out = [];
  const usedBroken = new Set();
  for (const raw of setSpecs) {
    if (out.length >= 6) break;
    const isObj = raw && typeof raw === 'object';
    const id = String(isObj ? (raw.id || '') : (raw || '')).trim();
    if (!id) continue;
    if (id === '__broken__' || id === 'none') {
      const cnt = Math.min(6 - out.length, isObj && intNum(raw.pieces, 0) > 0 ? intNum(raw.pieces, 2) : 2);
      const dummy = fourOnlyIds.find(fid => !out.includes(fid) && !usedBroken.has(fid)) || fourOnlyIds[0] || rec[0];
      usedBroken.add(dummy);
      for (let i = 0; i < cnt; i++) out.push(dummy);
      continue;
    }
    const sr = setById.get(id);
    if (!sr) continue;
    const defPcs = sr.tiers?.[0]?.pieces || 2;
    const want = isObj && intNum(raw.pieces, 0) > 0 ? intNum(raw.pieces, defPcs) : defPcs;
    const cnt = Math.min(6 - out.length, want);
    for (let i = 0; i < cnt; i++) out.push(id);
  }
  if (!out.length) return { sets: rec, usedRecommended: true };

  // Fill any remaining slots with unused recommended 2pc or no-bonus 2pc pieces
  if (out.length < 6) {
    const recCounts = new Map();
    for (const s of rec) recCounts.set(s, (recCounts.get(s) || 0) + 1);
    const have = new Set(out);
    for (const [sid, cnt] of recCounts.entries()) {
      if (out.length >= 6) break;
      if (have.has(sid)) continue;
      const minP = setById.get(sid)?.tiers?.[0]?.pieces || 2;
      if (minP <= 6 - out.length && cnt <= 6 - out.length) {
        for (let i = 0; i < minP && out.length < 6; i++) out.push(sid);
        have.add(sid);
      }
    }
    while (out.length < 6) {
      const dummy = fourOnlyIds.find(fid => !out.includes(fid) && !usedBroken.has(fid)) || rec[out.length];
      usedBroken.add(dummy);
      const take = Math.min(2, 6 - out.length);
      for (let i = 0; i < take; i++) out.push(dummy);
    }
  }
  return { sets: out.slice(0, 6), usedRecommended: false };
}

export function fitFragmentsToStats(cat, memberSpec, {
  rarity = 'legend',
  sets: setSpecs = null,
  targets: rawTargets = {},
} = {}) {
  const rar = ['common', 'uncommon', 'rare', 'legend'].includes(rarity) ? rarity : 'legend';
  const fc = fragmentCatalog(cat);
  const info = outOfBattleSheet(cat, memberSpec);
  const mBase = info._mBase;
  const prof = analyzeDeckProfile(cat, mBase);
  const { sets, usedRecommended } = expandSetChoices(cat, fc, String(mBase.char_id), prof, setSpecs);

  const parseOpt = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const targets = {
    atk: parseOpt(rawTargets.atk),
    def: parseOpt(rawTargets.def),
    hp: parseOpt(rawTargets.hp),
    cri: parseOpt(rawTargets.cri),
    cri_dmg: parseOpt(rawTargets.cri_dmg),
    elem: parseOpt(rawTargets.elem),
    addi_dmg: parseOpt(rawTargets.addi_dmg),
    dot_dmg: parseOpt(rawTargets.dot_dmg),
    ep: parseOpt(rawTargets.ep),
  };
  const enteredKeys = Object.entries(targets).filter(([, v]) => v !== null).map(([k]) => k);
  if (!enteredKeys.length) {
    const rec = recommendFragments(cat, mBase, {
      rarity: rar,
      keepSets: !usedRecommended,
      currentFragments: sets.map((s, i) => ({ slot: i + 1, set: s })),
    });
    const [mFin] = buildMember(cat, { ...(memberSpec || {}), gear: [], fragments: rec.fragments }, 0, []);
    return {
      fragments: rec.fragments,
      sets,
      used_recommended_sets: usedRecommended,
      exact: true,
      mismatches: [],
      warnings: info.warnings,
      base: info.base,
      achieved: sheetFromNoGearMember(mFin),
      summary: 'No stats entered — equipped deck-recommended build.',
    };
  }

  const maxLv = fragMaxLevel(cat, rar);
  const startSubs = fragStartSubs(cat, rar);
  const nSubs = Math.min(4, startSubs + maxLv);
  const upsPer = Math.max(0, maxLv - Math.max(0, nSubs - startSubs));

  // Static SET_TYPE_STAT bonuses from chosen sets
  const { stat: setBonus } = collectStaticSetStats(fc, sets);

  const subByStat = new Map();
  for (const o of fc.subs) {
    const rPool = (o.rolls[rar] || []).slice().sort((a, b) => a - b);
    const uPool = (o.ups[rar]?.length ? o.ups[rar] : rPool).slice().sort((a, b) => a - b);
    if (!rPool.length) continue;
    subByStat.set(o.stat, {
      stat: o.stat, rPool, uPool,
      rLo: rPool[0], rHi: rPool[rPool.length - 1],
      uLo: uPool[0], uHi: uPool[uPool.length - 1],
    });
  }
  const mainValAt = (slot, stat, lv = maxLv) => {
    const o = fc.mains[slot].find(x => x.stat === stat) || fc.mains[slot][0];
    return o ? round4(num(o.base[rar]) + num(o.per_level[rar]) * lv) : 0;
  };
  const nearestIn = (pool, want) => {
    let best = pool[0], bd = Math.abs(pool[0] - want);
    for (let i = 1; i < pool.length; i++) {
      const d = Math.abs(pool[i] - want);
      if (d < bd - 1e-12) { best = pool[i]; bd = d; }
    }
    return best;
  };

  // Build least-impactful dead filler priority list tailored to this combatant's deck
  const lockedSubs = new Set();
  if (targets.atk !== null) { lockedSubs.add('S_ATK_INC_RATE_OUT'); lockedSubs.add('S_ATK_INC_ADD_OUT'); }
  if (targets.def !== null) { lockedSubs.add('S_DEF_INC_RATE_OUT'); lockedSubs.add('S_DEF_INC_ADD_OUT'); }
  if (targets.hp !== null) { lockedSubs.add('S_HP_INC_RATE_OUT'); lockedSubs.add('S_HP_INC_ADD_OUT'); }
  if (targets.cri !== null) lockedSubs.add('S_CRI_INC_ADD');
  if (targets.cri_dmg !== null) lockedSubs.add('S_CRI_DMG_RATE_INC_ADD');
  if (targets.addi_dmg !== null) lockedSubs.add('S_ADDI_ATK_DMG_RATE_INC_ADD');
  if (targets.dot_dmg !== null) lockedSubs.add('S_DOT_ATK_DMG_RATE_INC_ADD');
  if (targets.ep !== null) lockedSubs.add('S_CHARGING_POWER_INC_ADD');

  const deadOrder = [];
  const pushU = s => { if (subByStat.has(s) && !deadOrder.includes(s)) deadOrder.push(s); };
  // Truly 0-effect offensive stats first
  if (prof.dotFrac <= 0.01) pushU('S_DOT_ATK_DMG_RATE_INC_ADD');
  if (prof.addiFrac <= 0.01) pushU('S_ADDI_ATK_DMG_RATE_INC_ADD');
  if (prof.defFrac <= 0.01) { pushU('S_DEF_INC_ADD_OUT'); pushU('S_DEF_INC_RATE_OUT'); }
  pushU('S_HP_INC_ADD_OUT');
  pushU('S_HP_INC_RATE_OUT');
  pushU('S_CHARGING_POWER_INC_ADD');
  // Fallback ordering for remaining stats if user left none of the above open
  if (prof.dotFrac > 0.01) pushU('S_DOT_ATK_DMG_RATE_INC_ADD');
  if (prof.addiFrac > 0.01) pushU('S_ADDI_ATK_DMG_RATE_INC_ADD');
  if (prof.defFrac > 0.01) { pushU('S_DEF_INC_ADD_OUT'); pushU('S_DEF_INC_RATE_OUT'); }
  pushU('S_ATK_INC_ADD_OUT');
  pushU('S_ATK_INC_RATE_OUT');
  pushU('S_CRI_DMG_RATE_INC_ADD');
  pushU('S_CRI_INC_ADD');
  const freeFillers = deadOrder.filter(s => !lockedSubs.has(s));

  const elemKey = info.base.elem_key;
  const bAtk = num(mBase.layers?.atk?.base) + num(mBase.layers?.atk?.partner_base);
  const bDef = num(mBase.layers?.def?.base) + num(mBase.layers?.def?.partner_base);
  const bHp = num(mBase.layers?.hp?.base) + num(mBase.layers?.hp?.partner_base);

  const steps = {
    atk: Math.max(2, Math.min(bAtk * 0.011 || 6, 7)),
    def: Math.max(1.5, Math.min(bDef * 0.011 || 3, 4)),
    hp: Math.max(3, Math.min(bHp * 0.011 || 6, 10)),
    cri: 1.6,
    cri_dmg: 3.2,
    elem: 2.0,
    addi_dmg: 3.0,
    dot_dmg: 3.0,
    ep: 3.5,
  };

  const singleStatSpec = [
    ['cri', 'S_CRI_INC_ADD', 'cri'],
    ['cri_dmg', 'S_CRI_DMG_RATE_INC_ADD', 'cd'],
    ['addi_dmg', 'S_ADDI_ATK_DMG_RATE_INC_ADD', 'addi'],
    ['dot_dmg', 'S_DOT_ATK_DMG_RATE_INC_ADD', 'dot'],
    ['ep', 'S_CHARGING_POWER_INC_ADD', 'ep'],
  ];

  const solvePass = (condOffset) => {
    const baseOff = {
      atkR: condOffset.atkR || 0, defR: condOffset.defR || 0, hpR: condOffset.hpR || 0,
      cri: info.base.cri + (condOffset.cri || 0),
      cri_dmg: info.base.cri_dmg + (condOffset.cri_dmg || 0),
      elem: info.base.elem + (condOffset.elem || 0),
      addi_dmg: info.base.addi_dmg + (condOffset.addi_dmg || 0),
      dot_dmg: info.base.dot_dmg + (condOffset.dot_dmg || 0),
      ep: info.base.ep + (condOffset.ep || 0),
    };

    const evalLoss = (st, exactInt = false) => {
      let L = 0;
      if (targets.atk !== null) {
        const v = exactInt
          ? outOfBattleLayered(mBase.layers.atk, baseOff.atkR + st.atkR, st.atkA)
          : (bAtk * (1 + (num(mBase.layers.atk.rate_out) + num(mBase.layers.atk.atk_def_rate_out) + baseOff.atkR + st.atkR) / 100) + num(mBase.layers.atk.add_out) + st.atkA);
        const d = (v - targets.atk) / steps.atk;
        L += d * d * (v > targets.atk + 0.5 ? 1.05 : 1.0);
      }
      if (targets.def !== null) {
        const v = exactInt
          ? outOfBattleLayered(mBase.layers.def, baseOff.defR + st.defR, st.defA)
          : (bDef * (1 + (num(mBase.layers.def.rate_out) + num(mBase.layers.def.atk_def_rate_out) + baseOff.defR + st.defR) / 100) + num(mBase.layers.def.add_out) + st.defA);
        const d = (v - targets.def) / steps.def;
        L += d * d * (v > targets.def + 0.5 ? 1.05 : 1.0);
      }
      if (targets.hp !== null) {
        const v = exactInt
          ? outOfBattleLayered(mBase.layers.hp, baseOff.hpR + st.hpR, st.hpA)
          : (bHp * (1 + (num(mBase.layers.hp.rate_out) + num(mBase.layers.hp.atk_def_rate_out) + baseOff.hpR + st.hpR) / 100) + num(mBase.layers.hp.add_out) + st.hpA);
        const d = (v - targets.hp) / steps.hp;
        L += d * d * (v > targets.hp + 0.5 ? 1.05 : 1.0);
      }
      if (targets.cri !== null) { const d = (baseOff.cri + st.cri - targets.cri) / steps.cri; L += d * d; }
      if (targets.cri_dmg !== null) { const d = (baseOff.cri_dmg + st.cd - targets.cri_dmg) / steps.cri_dmg; L += d * d; }
      if (targets.elem !== null && elemKey) {
        const d = (baseOff.elem + (st.elem[elemKey] || 0) - targets.elem) / steps.elem;
        L += d * d * 4.0;
      }
      if (targets.addi_dmg !== null) { const d = (baseOff.addi_dmg + st.addi - targets.addi_dmg) / steps.addi_dmg; L += d * d; }
      if (targets.dot_dmg !== null) { const d = (baseOff.dot_dmg + st.dot - targets.dot_dmg) / steps.dot_dmg; L += d * d; }
      if (targets.ep !== null) { const d = (baseOff.ep + st.ep - targets.ep) / steps.ep; L += d * d; }
      return L;
    };

    const m1 = fc.mains[1][0].stat, m2 = fc.mains[2][0].stat, m3 = fc.mains[3][0].stat;
    const m4Opts = fc.mains[4].map(o => o.stat).filter(k => {
      if (k === 'S_HP_INC_RATE_OUT') return targets.hp !== null || freeFillers.includes('S_HP_INC_RATE_OUT');
      if (k === 'S_CRI_INC_ADD') return targets.cri !== null || targets.atk === null;
      if (k === 'S_CRI_DMG_RATE_INC_ADD') return targets.cri_dmg !== null || targets.atk === null;
      return true;
    });
    const m5Opts = fc.mains[5].map(o => o.stat).filter(k => {
      if (elemKey && sheetKey(k) === elemKey) {
        if (targets.elem === null) return false;
        return targets.elem > baseOff.elem + (setBonus.elem[elemKey] || 0) + 1.0;
      }
      if (k === 'S_ATK_INC_RATE_OUT' || k === 'S_DEF_INC_RATE_OUT' || k === 'S_HP_INC_RATE_OUT') return true;
      return false;
    });
    // If elem target clearly requires elem S5 main, keep only elem S5 main to speed up search
    const needElemMain = Boolean(
      elemKey && targets.elem !== null &&
      targets.elem > baseOff.elem + (setBonus.elem[elemKey] || 0) + 6.0 &&
      m5Opts.some(k => sheetKey(k) === elemKey)
    );
    const m5Final = needElemMain ? m5Opts.filter(k => sheetKey(k) === elemKey) : m5Opts;
    const m6Opts = fc.mains[6].map(o => o.stat).filter(k => {
      if (k === 'S_ATK_INC_RATE_OUT' || k === 'S_DEF_INC_RATE_OUT' || k === 'S_HP_INC_RATE_OUT') return true;
      if (k === 'S_CHARGING_POWER_INC_ADD') return targets.ep !== null || freeFillers.includes('S_CHARGING_POWER_INC_ADD');
      return false;
    });
    const cands = [];
    for (const m4 of (m4Opts.length ? m4Opts : [fc.mains[4][0].stat])) {
      for (const m5 of (m5Final.length ? m5Final : [fc.mains[5][0].stat])) {
        for (const m6 of (m6Opts.length ? m6Opts : [fc.mains[6][0].stat])) {
          cands.push([m1, m2, m3, m4, m5, m6]);
        }
      }
    }

    const constrainedStats = Array.from(lockedSubs).filter(s => subByStat.has(s));

    const tuneAllRolls = (slotSubs, st, onlyStats = null, exactInt = false, maxPass = 5) => {
      for (let pass = 0; pass < maxPass; pass++) {
        let changed = false;
        let curL = evalLoss(st, exactInt);
        if (curL < 1e-7) break;
        for (let i = 0; i < 6; i++) {
          for (const entry of slotSubs[i]) {
            if (!lockedSubs.has(entry.stat)) continue;
            if (onlyStats && !onlyStats.has(entry.stat)) continue;
            const infoS = subByStat.get(entry.stat);
            for (let ri = 0; ri < entry.rolls.length; ri++) {
              const pool = ri === 0 ? infoS.rPool : infoS.uPool;
              const oldV = entry.rolls[ri];
              optAddStat(st, entry.stat, -oldV);
              let bestV = oldV, bestL = curL;
              for (const candV of pool) {
                if (candV === oldV) continue;
                optAddStat(st, entry.stat, candV);
                const l = evalLoss(st, exactInt);
                optAddStat(st, entry.stat, -candV);
                if (l < bestL - 1e-12) { bestL = l; bestV = candV; }
              }
              optAddStat(st, entry.stat, bestV);
              if (bestV !== oldV) { entry.rolls[ri] = bestV; curL = bestL; changed = true; }
            }
          }
        }
        if (!changed) break;
      }
    };

    const addRoll = (slotSubs, slotSet, upsLeft, st, i, stat, val) => {
      if (slotSet[i].has(stat)) {
        const entry = slotSubs[i].find(x => x.stat === stat);
        entry.rolls.push(val);
        upsLeft[i]--;
      } else {
        slotSubs[i].push({ stat, rolls: [val] });
        slotSet[i].add(stat);
      }
      optAddStat(st, stat, val);
    };

    const bestRollForAdd = (st, stat, isUp) => {
      const infoS = subByStat.get(stat);
      const pool = isUp ? infoS.uPool : infoS.rPool;
      let bestV = pool[pool.length - 1], bestL = Infinity;
      for (const v of pool) {
        optAddStat(st, stat, v);
        const l = evalLoss(st, false);
        optAddStat(st, stat, -v);
        if (l < bestL - 1e-12) { bestL = l; bestV = v; }
      }
      return { val: bestV, loss: bestL };
    };

    const tryExactSplit = (slotSubs, slotSet, upsLeft, st, i, stat, asBase) => {
      const infoS = subByStat.get(stat);
      const allEntries = [];
      let totSum = 0, totCnt = 0;
      for (let k = 0; k < 6; k++) {
        const hit = slotSubs[k].find(x => x.stat === stat);
        if (hit) { allEntries.push(hit); totCnt += hit.rolls.length; totSum += hit.rolls.reduce((a, b) => a + b, 0); }
      }
      const addLo = asBase ? infoS.rLo : infoS.uLo;
      if (totCnt === 0 || totSum < totCnt * infoS.uLo + addLo - 0.05) return false;
      const curL = evalLoss(st, false);
      const snapRolls = allEntries.map(h => h.rolls.slice());
      const snapSt = { ...st, elem: { ...st.elem } };
      if (asBase) {
        slotSubs[i].push({ stat, rolls: [addLo] });
        slotSet[i].add(stat);
      } else {
        slotSubs[i].find(x => x.stat === stat).rolls.push(addLo);
      }
      optAddStat(st, stat, addLo);
      tuneAllRolls(slotSubs, st, new Set([stat]), false, 4);
      if (evalLoss(st, false) <= curL + 1e-4) {
        if (!asBase) upsLeft[i]--;
        return true;
      }
      if (asBase) {
        slotSubs[i].pop();
        slotSet[i].delete(stat);
      }
      for (let k = 0; k < allEntries.length; k++) allEntries[k].rolls = snapRolls[k];
      Object.assign(st, snapSt);
      return false;
    };

    const runSingleMain = (mains, spreadFirst) => {
      const st = { ...setBonus, elem: { ...setBonus.elem } };
      for (let i = 0; i < 6; i++) optAddStat(st, mains[i], mainValAt(i + 1, mains[i], maxLv));

      let mainDeadPen = 0;
      for (let i = 3; i < 6; i++) {
        const mk = mains[i];
        if (!lockedSubs.has(mk)) {
          if (mk === 'S_CRI_INC_ADD' || mk === 'S_CRI_DMG_RATE_INC_ADD') mainDeadPen += 0.002;
          else if (mk === 'S_ATK_INC_RATE_OUT' && prof.defFrac < 0.9) mainDeadPen += 0.0015;
          else if (mk === 'S_DEF_INC_RATE_OUT' && prof.defFrac > 0.01) mainDeadPen += 0.0015;
          else if (elemKey && sheetKey(mk) === elemKey && targets.elem === null) mainDeadPen += 0.003;
        }
      }

      const slotSubs = Array.from({ length: 6 }, () => []);
      const slotSet = Array.from({ length: 6 }, (_, i) => new Set([mains[i]]));
      const upsLeft = Array(6).fill(upsPer);

      // Phase 1: Ensure every constrained single stat with positive remaining need reserves at least 1 base roll
      const needSingle = [];
      for (const [tk, stat, stField] of singleStatSpec) {
        if (targets[tk] === null) continue;
        const need = targets[tk] - (baseOff[tk] + st[stField]);
        if (need > 0.05) {
          const infoS = subByStat.get(stat);
          if (infoS && need >= infoS.rLo * 0.5) needSingle.push({ stat, need, avail: mains.filter(m => m !== stat).length });
        }
      }
      needSingle.sort((a, b) => a.avail - b.avail || a.need - b.need);
      for (const ns of needSingle) {
        const infoS = subByStat.get(ns.stat);
        const maxPerPiece = infoS.rHi + upsPer * infoS.uHi;
        const minPcs = Math.max(1, Math.min(6, Math.ceil((ns.need - 0.05) / maxPerPiece)));
        let remNeed = ns.need;
        for (let pc = 0; pc < minPcs; pc++) {
          let bi = -1, bestCap = -1;
          for (let i = 0; i < 6; i++) {
            if (slotSet[i].has(ns.stat) || slotSubs[i].length >= nSubs) continue;
            const cap = nSubs - slotSubs[i].length;
            if (cap > bestCap) { bestCap = cap; bi = i; }
          }
          if (bi < 0) break;
          const v = remNeed >= infoS.rHi ? infoS.rHi : nearestIn(infoS.rPool, remNeed);
          addRoll(slotSubs, slotSet, upsLeft, st, bi, ns.stat, v);
          remNeed -= v;
        }
      }

      // Phase 1b: Greedy discrete roll placement — spread across open base slots FIRST so
      // pieces reach 4 valid subs naturally (crucial when all 9 stats are locked or upgrades are tight)
      for (let step = 0; step < 6 * (nSubs + upsPer); step++) {
        const curL = evalLoss(st, false);
        if (curL < 1e-7) break;
        let bestGain = 1e-8, bestMove = null;
        for (const stat of constrainedStats) {
          let baseSlot = -1, baseCap = -1, upSlot = -1, upCap = 0;
          for (let i = 0; i < 6; i++) {
            if (mains[i] === stat) continue;
            if (!slotSet[i].has(stat) && slotSubs[i].length < nSubs) {
              const cap = (nSubs - slotSubs[i].length) * 10 + upsLeft[i];
              if (cap > baseCap) { baseCap = cap; baseSlot = i; }
            } else if (slotSet[i].has(stat) && upsLeft[i] > upCap) {
              upCap = upsLeft[i]; upSlot = i;
            }
          }
          const trySlots = [];
          if (spreadFirst) {
            if (baseSlot >= 0) trySlots.push([baseSlot, false]);
            if (upSlot >= 0) trySlots.push([upSlot, true]);
          } else {
            if (upSlot >= 0) trySlots.push([upSlot, true]);
            if (baseSlot >= 0) trySlots.push([baseSlot, false]);
          }
          for (const [si, isUp] of trySlots) {
            const br = bestRollForAdd(st, stat, isUp);
            const gain = curL - br.loss;
            const bias = (spreadFirst ? !isUp : isUp) ? 1.0005 : 1.0;
            if (gain > 1e-8 && gain * bias > bestGain) {
              bestGain = gain * bias;
              bestMove = { si, stat, val: br.val };
            }
          }
        }
        if (!bestMove) break;
        addRoll(slotSubs, slotSet, upsLeft, st, bestMove.si, bestMove.stat, bestMove.val);
      }

      // Phase 2: Tune discrete values across all constrained rolls
      tuneAllRolls(slotSubs, st, null, false, 5);

      // Phase 2b: Gap bridge (add +1 roll of a constrained stat and immediately retune it down)
      for (let round = 0; round < 6; round++) {
        let improved = false;
        const curL0 = evalLoss(st, false);
        if (curL0 < 1e-7) break;
        for (const stat of constrainedStats) {
          const curL = evalLoss(st, false);
          if (curL < 1e-7) break;
          let targetSlot = -1, isUp = false;
          for (let i = 0; i < 6; i++) {
            if (mains[i] === stat) continue;
            if (!slotSet[i].has(stat) && slotSubs[i].length < nSubs) {
              targetSlot = i; isUp = false; break;
            }
            if (slotSet[i].has(stat) && upsLeft[i] > 0 && targetSlot < 0) {
              targetSlot = i; isUp = true;
            }
          }
          if (targetSlot < 0) continue;
          const infoS = subByStat.get(stat);
          const pairSet = new Set([stat]);
          if (stat.startsWith('S_ATK_')) { pairSet.add('S_ATK_INC_RATE_OUT'); pairSet.add('S_ATK_INC_ADD_OUT'); }
          else if (stat.startsWith('S_DEF_')) { pairSet.add('S_DEF_INC_RATE_OUT'); pairSet.add('S_DEF_INC_ADD_OUT'); }
          else if (stat.startsWith('S_HP_')) { pairSet.add('S_HP_INC_RATE_OUT'); pairSet.add('S_HP_INC_ADD_OUT'); }
          const snapRolls = slotSubs.map(arr => arr.map(e => ({ stat: e.stat, rolls: e.rolls.slice() })));
          const snapUps = upsLeft.slice();
          const snapSt = { ...st, elem: { ...st.elem } };
          addRoll(slotSubs, slotSet, upsLeft, st, targetSlot, stat, isUp ? infoS.uLo : infoS.rLo);
          tuneAllRolls(slotSubs, st, pairSet, false, 4);
          if (evalLoss(st, false) < curL - 1e-6) {
            improved = true;
          } else {
            for (let i = 0; i < 6; i++) {
              slotSubs[i] = snapRolls[i];
              slotSet[i] = new Set([mains[i], ...slotSubs[i].map(e => e.stat)]);
              upsLeft[i] = snapUps[i];
            }
            Object.assign(st, snapSt);
          }
        }
        if (!improved) break;
      }

      // Phase 3: Cross-stat roll rebalancing (within slot AND via cross-slot upgrade move)
      for (let round = 0; round < 6; round++) {
        const curL = evalLoss(st, false);
        if (curL < 1e-7) break;
        let stolen = false;
        for (let i = 0; i < 6 && !stolen; i++) {
          const n = slotSubs[i].length;
          for (let a = 0; a < n && !stolen; a++) {
            if (slotSubs[i][a].rolls.length <= 1 || !lockedSubs.has(slotSubs[i][a].stat)) continue;
            for (let b = 0; b < n && !stolen; b++) {
              if (a === b || !lockedSubs.has(slotSubs[i][b].stat)) continue;
              const statA = slotSubs[i][a].stat, statB = slotSubs[i][b].stat;
              const snapRolls = slotSubs.map(x => x.map(e => ({ stat: e.stat, rolls: e.rolls.slice() })));
              const snapSt = { ...st, elem: { ...st.elem } };
              const rm = slotSubs[i][a].rolls.pop();
              optAddStat(st, statA, -rm);
              const addV = subByStat.get(statB).uHi;
              slotSubs[i][b].rolls.push(addV);
              optAddStat(st, statB, addV);
              tuneAllRolls(slotSubs, st, new Set([statA, statB]), false, 3);
              if (evalLoss(st, false) < curL - 1e-5) {
                stolen = true;
              } else {
                for (let k = 0; k < 6; k++) slotSubs[k] = snapRolls[k];
                Object.assign(st, snapSt);
              }
            }
          }
        }
        if (!stolen) break;
      }

      // Phase 4a: If few/no unconstrained fillers exist, fill remaining open base slots with
      // zero-loss moves (relocate an existing upgrade roll to this base slot) or zero-loss splits!
      if (spreadFirst || freeFillers.length < 2) {
        for (let i = 0; i < 6; i++) {
          while (slotSubs[i].length < nSubs) {
            let filled = false;
            // (1) Relocate 1 upgrade roll of a constrained stat from another slot j into slot i base
            for (let j = 0; j < 6 && !filled; j++) {
              if (j === i) continue;
              for (const e of slotSubs[j]) {
                if (e.rolls.length <= 1 || slotSet[i].has(e.stat)) continue;
                const infoS = subByStat.get(e.stat);
                const movedV = e.rolls.pop();
                const baseV = nearestIn(infoS.rPool, movedV);
                upsLeft[j]++;
                slotSubs[i].push({ stat: e.stat, rolls: [baseV] });
                slotSet[i].add(e.stat);
                optAddStat(st, e.stat, baseV - movedV);
                filled = true;
                break;
              }
            }
            if (filled) continue;
            // (2) Split an existing constrained stat k -> k+1 with identical sum across pieces
            for (const stat of constrainedStats) {
              if (slotSet[i].has(stat)) continue;
              if (tryExactSplit(slotSubs, slotSet, upsLeft, st, i, stat, true)) {
                filled = true;
                break;
              }
            }
            if (!filled) break;
          }
        }
      }

      // Phase 4b: Fill remaining open base slots with dead unconstrained fillers (min roll)
      for (let i = 0; i < 6; i++) {
        while (slotSubs[i].length < nSubs) {
          const fl = freeFillers.find(s => !slotSet[i].has(s));
          if (!fl) break;
          addRoll(slotSubs, slotSet, upsLeft, st, i, fl, subByStat.get(fl).rLo);
        }
      }

      // Phase 4c: Fill remaining upgrade slots without disturbing locked stats:
      //  (1) dump into an existing unconstrained dead filler sub at min roll
      //  (2) split an existing constrained sub in slot i from k -> k+1 keeping same total!
      //  (3) swap 1 single-roll constrained sub out with an unconstrained sub or relocate
      for (let i = 0; i < 6; i++) {
        while (upsLeft[i] > 0) {
          const deadEntry = slotSubs[i].find(e => !lockedSubs.has(e.stat));
          if (deadEntry) {
            const v = subByStat.get(deadEntry.stat).uLo;
            deadEntry.rolls.push(v);
            upsLeft[i]--;
            optAddStat(st, deadEntry.stat, v);
            continue;
          }
          let splitDone = false;
          for (const e of slotSubs[i]) {
            if (tryExactSplit(slotSubs, slotSet, upsLeft, st, i, e.stat, false)) {
              splitDone = true;
              break;
            }
          }
          if (splitDone) continue;
          // Try swapping 1-roll constrained stat with a dead sub on another piece j
          let swapped = false;
          for (let j = 0; j < 6 && !swapped; j++) {
            if (j === i) continue;
            const dIdx = slotSubs[j].findIndex(e => !lockedSubs.has(e.stat) && e.rolls.length === 1 && !slotSet[i].has(e.stat));
            if (dIdx < 0) continue;
            const cIdx = slotSubs[i].findIndex(e => lockedSubs.has(e.stat) && e.rolls.length === 1 && !slotSet[j].has(e.stat));
            if (cIdx < 0) continue;
            const dE = slotSubs[j][dIdx], cE = slotSubs[i][cIdx];
            slotSubs[j][dIdx] = cE; slotSubs[i][cIdx] = dE;
            slotSet[j].delete(dE.stat); slotSet[j].add(cE.stat);
            slotSet[i].delete(cE.stat); slotSet[i].add(dE.stat);
            swapped = true;
          }
          if (!swapped) break;
        }
      }

      // Phase 4d: Handle any remaining locked-only empty base/upgrade slots by choosing between
      // reducing piece level (valid partial piece) vs placing least-error locked min roll
      const slotLevels = Array(6).fill(maxLv);
      for (let i = 0; i < 6; i++) {
        const addBestDeadSub = () => {
          let bestS = null, bestL = Infinity;
          for (const s of deadOrder) {
            if (slotSet[i].has(s)) continue;
            const v = subByStat.get(s).rLo;
            optAddStat(st, s, v);
            const l = evalLoss(st, true);
            optAddStat(st, s, -v);
            if (l < bestL) { bestL = l; bestS = s; }
          }
          if (!bestS) return false;
          const v = subByStat.get(bestS).rLo;
          slotSubs[i].push({ stat: bestS, rolls: [v] });
          slotSet[i].add(bestS);
          optAddStat(st, bestS, v);
          return true;
        };
        const usedUps = slotSubs[i].reduce((a, e) => a + Math.max(0, e.rolls.length - 1), 0);
        while (slotSubs[i].length < 4 && usedUps > 0) {
          if (!addBestDeadSub()) break;
        }
        const newUsed = slotSubs[i].reduce((a, e) => a + Math.max(0, e.rolls.length - 1), 0)
          + Math.max(0, slotSubs[i].length - startSubs);
        if (newUsed < maxLv) {
          const oldMainV = mainValAt(i + 1, mains[i], maxLv);
          const lowMainV = mainValAt(i + 1, mains[i], newUsed);
          optAddStat(st, mains[i], lowMainV - oldMainV);
          const lossLow = evalLoss(st, true);
          optAddStat(st, mains[i], oldMainV - lowMainV);

          const snapArr = slotSubs[i].map(e => ({ stat: e.stat, rolls: e.rolls.slice() }));
          const snapSt = { ...st, elem: { ...st.elem } };
          let rem = maxLv - newUsed;
          while (rem > 0 && slotSubs[i].length < 4) {
            if (!addBestDeadSub()) break;
            rem--;
          }
          while (rem > 0 && slotSubs[i].length > 0) {
            let bestE = null, bestL = Infinity;
            for (const e of slotSubs[i]) {
              const v = subByStat.get(e.stat).uLo;
              optAddStat(st, e.stat, v);
              const l = evalLoss(st, true);
              optAddStat(st, e.stat, -v);
              if (l < bestL) { bestL = l; bestE = e; }
            }
            if (!bestE) break;
            const v = subByStat.get(bestE.stat).uLo;
            bestE.rolls.push(v);
            optAddStat(st, bestE.stat, v);
            rem--;
          }
          const lossFull = evalLoss(st, true);
          if (lossLow < lossFull - 1e-6) {
            slotSubs[i] = snapArr;
            slotSet[i] = new Set([mains[i], ...snapArr.map(e => e.stat)]);
            Object.assign(st, snapSt);
            optAddStat(st, mains[i], lowMainV - oldMainV);
            slotLevels[i] = newUsed;
          }
        }
      }

      // Recompute st from scratch to eliminate any floating drift before final exact pass
      const fresh = { ...setBonus, elem: { ...setBonus.elem } };
      for (let i = 0; i < 6; i++) {
        optAddStat(fresh, mains[i], mainValAt(i + 1, mains[i], slotLevels[i]));
        for (const e of slotSubs[i]) for (const rv of e.rolls) optAddStat(fresh, e.stat, rv);
      }
      Object.assign(st, fresh);
      tuneAllRolls(slotSubs, st, null, true, 5);

      const rawLoss = evalLoss(st, true);
      return { rawLoss, loss: rawLoss + mainDeadPen, mains, slotSubs, slotLevels };
    };

    const defaultSpread = freeFillers.length < 2;
    let bestRes = null;
    for (const mains of cands) {
      const r = runSingleMain(mains, defaultSpread);
      if (!bestRes || r.loss < bestRes.loss - 1e-12) bestRes = r;
      if (bestRes.rawLoss < 1e-6 && bestRes.loss < 1e-5) break;
    }
    if (!bestRes || bestRes.rawLoss > 1e-4) {
      for (const mains of cands) {
        const r = runSingleMain(mains, !defaultSpread);
        if (!bestRes || r.loss < bestRes.loss - 1e-12) bestRes = r;
        if (bestRes.rawLoss < 1e-6 && bestRes.loss < 1e-5) break;
      }
    }

    return bestRes.mains.map((mn, i) => ({
      slot: i + 1,
      set: sets[i],
      rarity: rar,
      level: bestRes.slotLevels[i],
      main: mn,
      subs: bestRes.slotSubs[i]
        .slice()
        .sort((a, b) => (lockedSubs.has(b.stat) ? 1 : 0) - (lockedSubs.has(a.stat) ? 1 : 0) || b.rolls.length - a.rolls.length)
        .map(e => {
          const first = e.rolls[0];
          const ups = e.rolls.slice(1).sort((a, b) => b - a);
          const rolls = [first, ...ups];
          return { stat: e.stat, rolls, value: round4(rolls.reduce((a, b) => a + b, 0)) };
        }),
    }));
  };

  let fragments = solvePass({});
  let [mFin] = buildMember(cat, { ...(memberSpec || {}), gear: [], fragments }, 0, []);

  // Re-solve once if conditional potential stat nodes (potAnotherStat) shifted with fragments
  const fsr1 = fragmentStats(cat, fragments);
  const condOffset = {
    atkR: (num(mFin.layers?.atk?.rate_out) - num(mBase.layers?.atk?.rate_out)) - fsr1.layers.atk.rate_out,
    defR: (num(mFin.layers?.def?.rate_out) - num(mBase.layers?.def?.rate_out)) - fsr1.layers.def.rate_out,
    hpR: (num(mFin.layers?.hp?.rate_out) - num(mBase.layers?.hp?.rate_out)) - fsr1.layers.hp.rate_out,
    cri: (num(mFin.cri) - num(mBase.cri)) - (fsr1.sheet.S_CRI || 0),
    cri_dmg: (num(mFin.cri_dmg) - num(mBase.cri_dmg)) - (fsr1.sheet.S_CRI_DMG_RATE || 0),
    elem: elemKey ? (num(mFin.stat_extra?.[elemKey]) - num(mBase.stat_extra?.[elemKey])) - (fsr1.sheet[elemKey] || 0) : 0,
    addi_dmg: (num(mFin.stat_extra?.S_ADDI_ATK_DMG_RATE) - num(mBase.stat_extra?.S_ADDI_ATK_DMG_RATE)) - (fsr1.sheet.S_ADDI_ATK_DMG_RATE || 0),
    dot_dmg: (num(mFin.stat_extra?.S_DOT_ATK_DMG_RATE) - num(mBase.stat_extra?.S_DOT_ATK_DMG_RATE)) - (fsr1.sheet.S_DOT_ATK_DMG_RATE || 0),
    ep: (num(mFin.charging) - num(mBase.charging)) - (fsr1.sheet.S_CHARGING_POWER || 0),
  };
  if (Object.values(condOffset).some(v => Math.abs(v) > 0.05)) {
    fragments = solvePass(condOffset);
    [mFin] = buildMember(cat, { ...(memberSpec || {}), gear: [], fragments }, 0, []);
  }

  const achieved = sheetFromNoGearMember(mFin);
  const labelMap = {
    atk: ['Attack', '', 1.0],
    def: ['Defense', '', 1.0],
    hp: ['Health', '', 1.0],
    cri: ['Crit Chance', '%', 0.15],
    cri_dmg: ['Crit Damage', '%', 0.15],
    elem: [`${info.base.elem_label} Damage`, '%', 0.15],
    addi_dmg: ['Extra Damage', '%', 0.15],
    dot_dmg: ['Damage over time', '%', 0.15],
    ep: ['Ego Recovery', '', 0.5],
  };
  const mismatches = [];
  for (const k of enteredKeys) {
    const tgt = targets[k], got = achieved[k];
    const [lbl, unit, tol] = labelMap[k];
    const diff = Math.round((got - tgt) * 100) / 100;
    if (Math.abs(diff) > tol) {
      const reason = got < tgt
        ? 'above max possible with current level / partner / potentials / sets'
        : (tgt < info.base[k] - tol ? `below base without fragments (${info.base[k]}${unit})` : 'between valid discrete fragment rolls or below fixed mains');
      mismatches.push({ stat: k, label: lbl, unit, target: tgt, achieved: got, diff, reason });
    }
  }

  const exact = mismatches.length === 0;
  const fillerUsed = [];
  const fSet = new Set();
  for (const f of fragments) for (const s of f.subs) {
    if (!lockedSubs.has(s.stat) && !fSet.has(s.stat)) {
      fSet.add(s.stat);
      fillerUsed.push(fc.labels?.[s.stat] || s.stat);
    }
  }
  const summary = exact
    ? `Matched ${enteredKeys.length} entered stat${enteredKeys.length === 1 ? '' : 's'}${fillerUsed.length ? ` · padded with ${fillerUsed.slice(0, 3).join(', ')}` : ''}`
    : `Closest legal build (${mismatches.length} stat${mismatches.length === 1 ? '' : 's'} could not be matched exactly)`;

  return {
    fragments,
    sets,
    used_recommended_sets: usedRecommended,
    exact,
    mismatches,
    warnings: info.warnings,
    base: info.base,
    achieved,
    summary,
  };
}
