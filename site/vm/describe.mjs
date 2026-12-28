// Card description, Epiphany, Persona, Desire, and tooltip formatter.
// Renders card descriptions, Epiphanies, Persona engravings, Desire counts, and status/keyword tooltips.

import { lst, num, intNum, round2, titleCase, stripGlossary } from './catalog.mjs?v=0.3.7';
import { gearStats } from './domain_core.mjs?v=0.3.7';
import { gFloor, gRound, EGO_RES } from './stages.mjs?v=0.3.7';

export const NO_BUFF_FX_CS = new Set(['cs06_0120', 'cs06_0127']);
export const DEF_BASED = {
  DMG_ATTR_BASE_ON_DEF: [2.1, 0.3],
  DMG_ATTR_DEF_80_PCT: [0.8, 0.2],
  DMG_ATTR_DEF_100_PCT: [1.0, 0.0],
};
export const CLASS_DEF_BASED = new Set(['VANGUARD', 'CONTROLLER']);
export const EGO_COMMON = {
  ...EGO_RES,
  BASIC: 'EGO_BASIC', EGO_BASIC: 'EGO_BASIC',
  OWNER: 'EGO_OWNER', EGO_OWNER: 'EGO_OWNER',
  ALL: 'EGO_ALL', EGO_ALL: 'EGO_ALL',
};
const COUNTED_TALENTS = {
  TALENT_EXHAUST: 'exhaust_count',
  TALENT_REMOVE: 'remove_count',
  TALENT_RECALL: 'recall_count',
};
const _NUMBERED_TAL = /^(TALENT_[A-Z0-9_]+?)_(\d+)(?:_(\d+)(?:_.*)?)?$/;

function talentBase(t) {
  const m = _NUMBERED_TAL.exec(t || '');
  return m ? [m[1], Number(m[2]), m[3] != null ? Number(m[3]) : null] : [t || '', 0, null];
}
function talentBaseKey(t) {
  return talentBase(t)[0];
}
function _hasTalentEntry(data, k) {
  if (!k) return false;
  if (data.row('tooltip@tooltip', k) || data.row('tooltip', k)) return true;
  const txt = data.text(k);
  return Boolean(txt && txt !== '-');
}
function resolveTalentKey(data, raw) {
  const base = talentBaseKey(raw);
  if (!base || _hasTalentEntry(data, base)) return base;
  if (/\d+$/.test(base)) {
    const parent = base.replace(/\d+$/, '');
    if (parent && _hasTalentEntry(data, parent)) return parent;
  }
  return base;
}
export function egoCommon(x) { return EGO_COMMON[x || ''] || 'NONE'; }
export function egoLabel(cat, ego) {
  if (ego === 'EGO_ALL') return 'All';
  const k = { RED: 'love', GREEN: 'norms', BLUE: 'narcissism', ORANGE: 'instinct', PURPLE: 'creed' }[ego];
  const t = k ? cat.text('ego_' + k) : '';
  return t || String(ego || '').replace(/^EGO_/, '').toLowerCase().replace(/^\w/, c => c.toUpperCase());
}
export function fmtNum(v) {
  const f = Number(v);
  if (!Number.isFinite(f)) return String(v);
  if (Math.abs(f - Math.round(f)) < 1e-12) return String(Math.round(f));
  return String(Number(f.toPrecision(6)));
}
function mathSign(sign, a, b) {
  const s = sign || 'MATHSIGN_NONE';
  if (s.startsWith('MATHSIGN_ADD_MAX_')) return a + Math.min(b, num(s.slice(s.lastIndexOf('_') + 1), 0));
  switch (s) {
    case 'MATHSIGN_NONE':
    case 'MATHSIGN_REF': return a;
    case 'MATHSIGN_ADD': return a + b;
    case 'MATHSIGN_MULTIPLY': return a * b;
    case 'MATHSIGN_MULTIPLY_PCT': return (a * b) / 100;
    case 'MATHSIGN_ADD_HUND_MULTIPLY_PCT': return (a * (100 + b)) / 100;
    case 'MATHSIGN_SUBTRACT_HUND_MULTIPLY_PCT': return (a * (100 - b)) / 100;
    case 'MATHSIGN_SET': return b;
    case 'MATHSIGN_SUBTRACT': return a - b;
    case 'MATHSIGN_SUBTRACT_MIN_0': return Math.max(0, a - b);
    case 'MATHSIGN_SUBTRACT_MIN_1': return Math.max(1, a - b);
    case 'MATHSIGN_DIVIDE': return b ? gRound(a / b) : a;
    case 'MATHSIGN_DIVIDE_FLOOR': return b ? gFloor(a / b) : a;
    case 'MATHSIGN_MULTIPLY_GE1': return b >= 1 ? a * b : a;
    default: return a;
  }
}
function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function humanize(s) {
  const clean = String(s || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean[0].toUpperCase() + clean.slice(1).toLowerCase() : '';
}

function baseCardId(cid) {
  return String(cid || '').replace(/(_rsp\d+|_pot)?(_lbk)?$/, '');
}

export class GameData {
  constructor(cat) { this._isGameData = true; this.src = cat; }
  row(table, id) { if (!id) return null; try { return this.src.row(table, String(id)); } catch (_) { return null; } }
  rows(table, where = null) { try { return this.src.rows(table, where); } catch (_) { return []; } }
  text(key) { return key ? (this.src.text(String(key)) || '') : ''; }
  card(cid) { return this.row('card', cid) || {}; }
  eff(eid) { return this.row('skill_eff', eid); }
  cs(csId) { return this.row('cs', csId); }
  condition(condId) { return this.row('condition', condId); }
  conditionControls(condId) {
    const c = this.condition(condId);
    const key = c?.link_condition_control_key || condId;
    if (!key) return [];
    let map = this.src.extras._condCtrlMap;
    if (!map) {
      map = new Map();
      for (const r of this.rows('condition_control')) {
        const rid = String(r.id || '');
        const ui = rid.lastIndexOf('_');
        if (ui > 0) {
          const k = rid.slice(0, ui), suf = rid.slice(ui + 1);
          if (/^\d+$/.test(suf)) {
            let arr = map.get(k); if (!arr) { arr = []; map.set(k, arr); }
            arr.push([Number(suf), r]);
          }
        }
      }
      for (const [k, arr] of map) { arr.sort((a, b) => a[0] - b[0]); map.set(k, arr.map(x => x[1])); }
      this.src.extras._condCtrlMap = map;
    }
    return map.get(key) || [];
  }
  cardName(cid) {
    const s = String(cid || ''), b = baseCardId(s);
    for (const k of (b === s ? [s] : [s, b])) {
      const r = this.row('card', k);
      const nm = r ? this.text(r.name) : '';
      if (nm && nm !== 'None') return nm.replaceAll('\u200b', '');
    }
    return s;
  }
  cardDescRaw(cid, { outgame = false } = {}) {
    const s = String(cid || ''), b = baseCardId(s);
    for (const k of (b === s ? [s] : [s, b])) {
      const r = this.row('card', k);
      if (!r) continue;
      if (outgame && r.desc_outgame && r.desc_outgame !== 'none') {
        const d = this.text(r.desc_outgame);
        if (d && d !== 'None') return d;
      }
      const d = this.text(r.desc);
      if (d) return d;
    }
    return '';
  }
  talentTitle(talent) {
    const raw = String(talent || '');
    const [, parsedN] = talentBase(raw);
    const key = resolveTalentKey(this, raw);
    if (!key || key === 'TALENT_NONE') return '';
    const r = this.row('tooltip@tooltip', key) || this.row('tooltip', key);
    let t = r ? this.text(r.title) : '';
    if (!t) {
      const fb = this.text(key);
      t = (fb && fb !== '-') ? fb : '';
    }
    if (!t) return '';
    if (parsedN > 0 && /#course_no#/i.test(t)) return t.replaceAll('#course_no#', String(parsedN));
    return t.replace(/\s*\(#.*$/, '').trim();
  }
  constVal(key, def = 0) {
    const r = this.row('constant_metagame@constant_meta', key);
    return r ? num(r.value, def) : def;
  }
}

export function gameDataFor(catOrData) {
  if (catOrData instanceof GameData || (catOrData && catOrData._isGameData)) return catOrData;
  return (catOrData.extras._gd ||= new GameData(catOrData));
}

const _BASE_R = ['RESTRICT_USE', 'RESTRICT_DEBUFF', 'RESTRICT_COST_CHANGE', 'RESTRICT_DAMAGE_TARGET'];
const _CORE5_R = ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_COPY_CANDI', 'RESTRICT_FILTER'];
const TALENT_RESTRICTIONS = {
  TALENT_REMOVE: ['RESTRICT_COPY', 'RESTRICT_COPY_CANDI', 'RESTRICT_SAVEDATA'],
  TALENT_ORIGIN: ['RESTRICT_COPY', 'RESTRICT_COPY_CANDI'],
  TALENT_WORM: ['RESTRICT_COPY', 'RESTRICT_COPY_CANDI'],
  TALENT_MEMORY: ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_COPY_CANDI', 'RESTRICT_REMOVE', 'RESTRICT_DRAW', 'RESTRICT_MOVE_TO_HAND'],
  TALENT_MEMORY_SHARD: ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_COPY_CANDI', 'RESTRICT_BATTLE_DECK'],
  TALENT_COOKING: ['RESTRICT_COPY', 'RESTRICT_COPY_CANDI', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_REMOVE', 'RESTRICT_SPARK', 'RESTRICT_TRANSFORM'],
};
const SORT_RESTRICTIONS = {
  SORT_COLLAPSE_SKILL: ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_COPY_CANDI', 'RESTRICT_SAVEDATA', 'RESTRICT_FILTER', ..._BASE_R],
  SORT_COLLAPSE: ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_SAVEDATA', 'RESTRICT_FILTER', ..._BASE_R],
  SORT_SUPPORT: ['RESTRICT_SPARK', 'RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', ..._BASE_R],
  SORT_BREAK_IN: ['RESTRICT_COPY', 'RESTRICT_COPY_ORIGIN', 'RESTRICT_FILTER', ..._BASE_R],
  SORT_META_NIHILUM: _CORE5_R,
  SORT_NPC: _CORE5_R,
  SORT_QUEST: _CORE5_R,
  SORT_DESIRE: ['RESTRICT_SPARK', 'RESTRICT_COPY_CANDI'],
  SORT_MONSTER_UNIQUE: ['RESTRICT_COPY_CANDI'],
  SORT_EIDOLON: ['RESTRICT_REMOVE', 'RESTRICT_BANISH', 'RESTRICT_COPY_CANDI'],
  SORT_TABOO: ['RESTRICT_REMOVE', 'RESTRICT_BANISH'],
  SORT_MEMORY: ['RESTRICT_TRANSFORM'],
};
function isCardRestricted(sort, talents, restrict) {
  for (const t of talents || []) if (TALENT_RESTRICTIONS[t]?.includes(restrict)) return true;
  return Boolean(sort && SORT_RESTRICTIONS[sort]?.includes(restrict));
}

function evalCal(expr) {
  const s = String(expr || '').trim();
  if (!s) return null;
  let i = 0;
  const skip = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const parseExpr = () => {
    let v = parseTerm();
    for (;;) { skip(); if (s[i] === '+') { i++; v += parseTerm(); } else if (s[i] === '-') { i++; v -= parseTerm(); } else break; }
    return v;
  };
  const parseTerm = () => {
    let v = parseUnary();
    for (;;) {
      skip();
      if (s[i] === '*') { i++; v *= parseUnary(); }
      else if (s[i] === '/') { i++; const d = parseUnary(); if (d === 0) throw 0; v /= d; }
      else break;
    }
    return v;
  };
  const parseUnary = () => { skip(); if (s[i] === '+') { i++; return parseUnary(); } if (s[i] === '-') { i++; return -parseUnary(); } return parsePrimary(); };
  const parsePrimary = () => {
    skip();
    if (s[i] === '(') { i++; const v = parseExpr(); skip(); if (s[i] !== ')') throw 0; i++; return v; }
    if (/[mMrfc]/.test(s[i] || '') && s[i + 1] === '(') {
      const fn = s[i]; i += 2;
      const args = [parseExpr()]; skip();
      while (s[i] === ',') { i++; args.push(parseExpr()); skip(); }
      if (s[i] !== ')') throw 0; i++;
      if (fn === 'm' && args.length === 2) return Math.min(args[0], args[1]);
      if (fn === 'M' && args.length === 2) return Math.max(args[0], args[1]);
      if (fn === 'r' && args.length === 1) return Math.round(args[0]);
      if (fn === 'f' && args.length === 1) return Math.floor(args[0]);
      if (fn === 'c' && args.length === 1) return Math.ceil(args[0]);
      throw 0;
    }
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
    if (!m) throw 0;
    i += m[0].length;
    return Number(m[0]);
  };
  try { const v = parseExpr(); skip(); return (i === s.length && Number.isFinite(v)) ? v : null; }
  catch (_) { return null; }
}

// ============================================================================
// seasons.py
// ============================================================================

const T_REWARD = 'eidolon_card_define@eidolon_card_reward';
const T_SLOT = 'eidolon_card_define@eidolon_card_slot_info';
const T_COMB = 'eidolon_card_define@eidolon_card_illust_comb';
const T_SLOT_TYPE = 'eidolon_card_define@eidolon_slot_type_define';
const T_SYN = 'synergy_define@synergy_define';
const T_RR = 'relic_reinforce@relic_reinforce';
const T_RR_TYPE = 'relic_reinforce@relic_reinforce_type_define';
const T_TABOO = 'taboo_penalty@taboo_penalty';
const T_ARCH_SEASON = 'archive_card(season)@archive_card';
const T_MEM_GRADE = 'memory_grade_define@memory_grade_define';

export const DESIRE_TALENTS = ['TALENT_EXPLORATION', 'TALENT_CONTROL', 'TALENT_POSSESSION', 'TALENT_SURVIVAL'];
const DES = 'des:';
const SEASON_NAMES = {
  0: 'No season', 1: 'Season 1 · Forbidden', 2: "Season 2 · God's Hammer",
  3: 'Season 3 · Persona', 4: 'Season 4 · Desire', 5: 'Season 5 · Memory',
  6: 'Season 6 · Dish',
};
const RR_SEASON = { ARENA: 2 };
const MEM_RE = /^(card_ds05_[ab]_[a-z]\d+)_(\d)_(\d)$/;
const DES_CARD_RE = /^(card_ds04_des_\d\d\d\d)([1-3])$/;
const DESIRE_MAX = 3;

const _catOf = src => ((src instanceof GameData || (src && src._isGameData)) ? src.src : src);
const _srow = (src, t, id) => (id ? _catOf(src).row(t, String(id)) : null);
const _srows = (src, t) => _catOf(src).rows(t);
const _stext = (src, k) => (k ? (_catOf(src).text(String(k)) || '') : '');

function _plainSea(text, data) {
  let t = String(text || '');
  try { t = markup(t, data); } catch (_) {}
  t = t.replace(/#[^#]*#/g, '').replaceAll('$', '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');
  return t.replace(/\beach ?X /g, 'each ').replace(/\s+/g, ' ').replace(/\s+([,:)%])/g, '$1').trim();
}

export function reward(src, rid) {
  if (!rid || String(rid).startsWith(DES) || !String(rid).includes('_')) return null;
  return _srow(src, T_REWARD, rid);
}
function isExtra(src, sid) { return Boolean(sid) && (String(sid).startsWith(DES) || reward(src, sid) !== null); }
export function desireId(talent, n) { return `${DES}${talent}:${Math.trunc(Number(n) || 0)}`; }
function desireName(talent, src = null) {
  if (src) {
    const t = gameDataFor(src).talentTitle(talent);
    if (t) return t;
  }
  return humanize(String(talent || '').replace(/^TALENT_/, '')) || talent;
}
function iconPath(name) {
  if (!name || name === 'none') return '';
  return name.startsWith('icon_eidolon') ? `card/${name}.sct` : `img/${name}.sct`;
}
function desireIcon(talent) {
  return 'buff/icon_buff_desire_' + String(talent).replace('TALENT_', '').toLowerCase() + '.sct';
}
function personaName(src, card) {
  const types = [];
  for (const s of card.sparks || []) { const r = reward(src, s); if (r) types.push(r.link_eidolon_slot_type_define_id || ''); }
  if (!types.length) return null;
  const key = `${types[0]}_${types.length > 1 ? types[1] : 'none'}` + (card.category === 'CARD_SKILL' ? '_ski' : '');
  const r = _srow(src, T_COMB, key);
  return r ? (_stext(src, r.name) || null) : null;
}
function rewardText(src, rid) { const r = reward(src, rid); return (r ? _stext(src, r.desc) : '') || rid; }
function rewardPlain(src, rid) {
  const r = reward(src, rid) || {};
  const data = gameDataFor(src);
  let text = rewardText(src, rid);
  const eids = lst(r.link_skill_eff_id);
  for (let i = 0; i < eids.length; i++) {
    const v = fmtNum(num((data.eff(eids[i]) || {}).eff_value, 0));
    text = text.replaceAll(`#result_ev_${i}#`, v).replaceAll(`#ev_${i}#`, v);
  }
  return _plainSea(text, data);
}
function applySeason(data, card, sid) {
  if (sid.startsWith(DES)) {
    const parts = sid.split(':');
    if (parts.length !== 3) return [`Desire level ${JSON.stringify(sid)} unreadable`];
    const level = Math.max(0, Number.parseInt(parts[2], 10));
    if (!Number.isFinite(level)) return [`Desire level ${JSON.stringify(sid)} unreadable`];
    card.desire = { ...(card.desire || {}), [parts[1]]: level };
    card.sparks.push(sid);
    return [];
  }
  const r = reward(data, sid);
  if (!r) return null;
  card.sparks.push(sid);
  const notes = [];
  const sign = r.slot_add_cost_mathsign || 'MATHSIGN_NONE';
  const add = num(r.slot_add_cost, 0);
  if (card.cost >= 0 && add && sign !== 'MATHSIGN_NONE') {
    card.cost = card.base_cost = Math.max(0, Math.min(9, Math.trunc(mathSign(sign, card.cost, add))));
  }
  for (const eid of lst(r.link_skill_eff_id)) {
    const e = data.eff(eid);
    if (!e) notes.push(`engraving ${sid}: row ${eid} missing`);
    else if (e.operation === 'OPERATION_CS_SET_AUTO' || e.eff === 'SKILL_EFF_CS_SET_ADD_AUTO') (card.eid_auto ||= []).push(eid);
    else if (e.operation === 'OPERATION_PASSIVE' || e.operation === 'OPERATION_TRIGGER') card.spark_passive_ids.push(eid);
    else card.spark_eff_ids.push(eid);
  }
  for (const t of lst(r.slot_add_card_talent)) addTalent(card, t);
  const nm = personaName(data, card);
  if (nm) card.name = nm;
  return notes;
}
export function checkCard(cat, cardId, rids, klass, name) {
  const out = [];
  const crow = _srow(cat, 'card', cardId) || {};
  const slots = _srows(cat, T_SLOT).find(r => r.link_card_id === cardId);
  if (!slots) out.push(`${name} is not a Persona card -- in the game only Persona cards have engraving slots`);
  else if (rids.length > intNum(slots.eidolon_card_slot, 2)) out.push(`${name} has ${slots.eidolon_card_slot} engraving slots, ${rids.length} engravings set`);
  const cost = intNum(crow.cost, 0);
  for (const rid of rids) {
    const r = reward(cat, rid) || {};
    const cats = lst(r.target_card_category);
    if (cats.length && !cats.includes(crow.card_category)) out.push(`${name}: engraving ${rid} is for ${cats.map(c => titleCase(c.replace('CARD_', ''))).join('/')} cards`);
    const lo = r.target_card_cost_min, hi = r.target_card_cost_max;
    if (!(num(lo, 0) <= cost && cost <= num(hi, 99))) out.push(`${name}: engraving ${rid} needs a cost ${lo}-${hi} card`);
    const classes = lst(r.target_link_base_class_define_id);
    if (classes.length && klass && !classes.includes(klass)) out.push(`${name}: engraving ${rid} is for ${classes.join(', ')} combatants`);
  }
  return out;
}
function personaSlots(cat) {
  if (cat.extras._personaSlots) return cat.extras._personaSlots;
  const out = {};
  for (const r of _srows(cat, T_SLOT)) out[r.link_card_id] = intNum(r.eidolon_card_slot, 2);
  return (cat.extras._personaSlots = out);
}
function tagSeason(row) {
  for (const t of lst(row?.link_extra_tag_id)) { const m = /^ds0*(\d+)$/.exec(String(t)); if (m) return Number(m[1]); }
  return null;
}
function tagBannedSeasons(row) {
  const out = [];
  for (const t of lst(row?.link_extra_tag_id)) { const m = /^ds0*(\d+)_ban$/.exec(String(t)); if (m) out.push(Number(m[1])); }
  return out;
}
function cardSeasons(src) {
  const cat = _catOf(src);
  if (cat.extras._cardSeasons) return cat.extras._cardSeasons;
  const out = {};
  for (const r of _srows(cat, T_ARCH_SEASON)) {
    const m = /season_s(\d+)/.exec(r.link_archive_card_sub_category_id || '');
    if (m && r.link_card_id) out[r.link_card_id] = Number(m[1]);
  }
  return (cat.extras._cardSeasons = out);
}
export function cardSeason(src, cardId) {
  const s = cardSeasons(src)[cardId];
  return s !== undefined ? s : tagSeason(_srow(src, 'card', cardId));
}
export function itemSeason(src, relicId) { return tagSeason(_srow(src, 'relic', relicId)); }
function rrSeason(src, rid) {
  const r = _srow(src, T_RR, rid) || {};
  const kind = r.reinforce_type || '';
  const t = _srow(src, T_RR_TYPE, kind) || {};
  const m = /^_s(\d+)$/.exec(t.content_text_subifx || '');
  return m ? Number(m[1]) : (RR_SEASON[kind] ?? null);
}
function memoryGrades(src, cardId) {
  const m = MEM_RE.exec(cardId || '');
  if (!m) return null;
  const cat = _catOf(src);
  let rows = cat?.extras?._memGradeSorted;
  if (!rows) {
    rows = _srows(src, T_MEM_GRADE).slice().sort((a, b) => num(a.grade_step, 0) - num(b.grade_step, 0));
    if (cat?.extras) cat.extras._memGradeSorted = rows;
  }
  const out = [];
  for (const g of rows) {
    const step = intNum(g.grade_step, 0);
    const cid = `${m[1]}_${step}_${m[3]}`;
    if (_srow(src, 'card', cid)) out.push({ grade: step, rarity: g.rarity || '', id: cid, on: cid === cardId });
  }
  return out.length ? out : null;
}

const RARITY_RANK = { RARITY_COMMON: 1, RARITY_UNCOMMON: 2, RARITY_RARE: 3, RARITY_LEGEND: 4, RARITY_UNIQUE: 5 };
const T_COOKING_FOOD = 'cooking_food@cooking_food';

export function dishCourseNo(talentsOrCard) {
  const tals = Array.isArray(talentsOrCard)
    ? talentsOrCard
    : (talentsOrCard && typeof talentsOrCard === 'object'
        ? (Array.isArray(talentsOrCard.talent_ids) ? talentsOrCard.talent_ids
          : (Array.isArray(talentsOrCard.talents) ? talentsOrCard.talents : lst(talentsOrCard.talent)))
        : []);
  for (const t of tals) {
    const m = /^TALENT_COURSE_(\d+)$/.exec(String(t || ''));
    if (m) return Number(m[1]);
  }
  return null;
}

export function dishGrades(src, cardId) {
  if (!cardId) return null;
  const cat = _catOf(src);
  let byCard = cat.extras._dishGradeMap;
  if (!byCard) {
    byCard = new Map();
    const byRecipe = new Map();
    for (const r of _srows(cat, T_COOKING_FOOD)) {
      const rk = String(r.link_cooking_recipe_id || ''), cid = String(r.link_card_id || '');
      if (!rk || !cid || cid === 'none') continue;
      const cr = _srow(cat, 'card', cid);
      if (!cr) continue;
      let list = byRecipe.get(rk);
      if (!list) { list = []; byRecipe.set(rk, list); }
      if (!list.some(x => x.id === cid)) list.push({ id: cid, rarity: cr.rarity || '' });
    }
    for (const list of byRecipe.values()) {
      list.sort((a, b) => (RARITY_RANK[a.rarity] ?? 9) - (RARITY_RANK[b.rarity] ?? 9) || String(a.id).localeCompare(String(b.id)));
      for (const it of list) byCard.set(it.id, list);
    }
    cat.extras._dishGradeMap = byCard;
  }
  const list = byCard.get(String(cardId));
  if (!list || list.length <= 1) return null;
  return list.map((it, idx) => ({ grade: idx + 1, rarity: it.rarity, id: it.id, on: it.id === String(cardId) }));
}

function seasonPowerRarityGrades(src, cardId) {
  if (!cardId) return null;
  const cat = _catOf(src);
  let byCard = cat.extras._seasonPowerGradeMap;
  if (!byCard) {
    byCard = new Map();
    const data = gameDataFor(cat);
    const spIds = new Set();
    for (const r of _srows(cat, T_ARCH_SEASON)) {
      if (r.link_archive_card_sort_type_id === 'season_power' && r.link_card_id) spIds.add(String(r.link_card_id));
    }
    const visited = new Set();
    for (const cid of spIds) {
      if (visited.has(cid)) continue;
      const cr = _srow(cat, 'card', cid);
      if (!cr || cr.sort === 'SORT_MEMORY' || cr.sort === 'SORT_DESIRE') continue;
      const nm = data.cardName(cid);
      if (!nm || nm === cid) continue;
      const group = [{ id: cid, rarity: cr.rarity || '' }];
      const rarSet = new Set([cr.rarity || '']);
      for (const chId of lst(cr.child_link_card_id)) {
        if (!spIds.has(chId) || chId === cid) continue;
        const ch = _srow(cat, 'card', chId);
        if (!ch || ch.sort !== cr.sort || ch.card_category !== cr.card_category) continue;
        if (data.cardName(chId) !== nm) continue;
        if (rarSet.has(ch.rarity || '')) continue;
        rarSet.add(ch.rarity || '');
        group.push({ id: chId, rarity: ch.rarity || '' });
      }
      if (group.length > 1) {
        group.sort((a, b) => (RARITY_RANK[a.rarity] ?? 9) - (RARITY_RANK[b.rarity] ?? 9) || String(a.id).localeCompare(String(b.id)));
        for (const it of group) { visited.add(it.id); byCard.set(it.id, group); }
      }
    }
    cat.extras._seasonPowerGradeMap = byCard;
  }
  const list = byCard.get(String(cardId));
  if (!list || list.length <= 1) return null;
  return list.map((it, idx) => ({ grade: idx + 1, rarity: it.rarity, id: it.id, on: it.id === String(cardId) }));
}

export function cardGrades(src, cardId) {
  const mem = memoryGrades(src, cardId);
  if (mem) return { kind: 'memory', grades: mem };
  const dish = dishGrades(src, cardId);
  if (dish) return { kind: 'dish', grades: dish };
  const sp = seasonPowerRarityGrades(src, cardId);
  if (sp) return { kind: 'rarity', grades: sp };
  return null;
}

// Offline fallback mirror of `game/game_user.js::LIMIT_BREAK_TOOLTIP_CS_CHANGES` used only when
// `cat.extras._lbTooltipCsChanges` has not been populated from live `main.jbin` bytecode
// (e.g. standalone catalog-only scripts/unit tests). Live browser & bridge runs always extract
// the table directly from `game/game_user.js` bytecode via `extractLimitBreakTooltipCsChanges()`.
export const DEFAULT_LIMIT_BREAK_TOOLTIP_CS_CHANGES = Object.freeze({
  cs_30117_95: Object.freeze({ cs_30117_03: 'cs_30117_43' }),
  cs_30142_lbk_02: Object.freeze({ cs_30142_06: 'cs_30142_lbk_07' }),
  cs_30142_lbk_09: Object.freeze({ cs_30142_06: 'cs_30142_lbk_08' }),
});

export function limitBreakCsChanges(src, members, { includeTooltip = true, tooltipMap = null } = {}) {
  const out = {};
  if (!Array.isArray(members) || !members.length) return out;
  const cat = _catOf(src);
  const tipMap = tooltipMap || cat?.extras?._lbTooltipCsChanges || DEFAULT_LIMIT_BREAK_TOOLTIP_CS_CHANGES;
  for (const m of members) {
    if (!m) continue;
    const charId = String(m.char_id ?? m.res_id ?? '').trim();
    const lb = intNum(m.limit ?? m.limit_level ?? m.limit_break, 0);
    if (!charId || lb <= 0) continue;
    const cb = _srow(cat, 'char_combatant', charId);
    const grp = (cb && cb.link_combatant_limit_break_group && cb.link_combatant_limit_break_group !== 'none')
      ? String(cb.link_combatant_limit_break_group) : `limit_${charId}`;
    const rows = cat.rows('combatant_limit_break', { group: grp })
      .slice()
      .sort((a, b) => intNum(a.break_level) - intNum(b.break_level));
    for (const row of rows) {
      const lv = intNum(row.break_level, 0);
      if (lv <= 0 || lv > lb) continue;
      const bt = String(row.break_type || '');
      const ids = lst(row.link_cs_id);
      if (bt === 'BREAK_TYPE_BATTLE_CS_CHANGE') {
        if (ids.length >= 2 && ids[0] && ids[1]) out[ids[0]] = ids[1];
      } else if (includeTooltip && bt === 'BREAK_TYPE_BATTLE_CS_ADD') {
        for (const csId of ids) {
          const mapped = tipMap?.[csId];
          if (mapped && typeof mapped === 'object') Object.assign(out, mapped);
        }
      }
    }
  }
  return out;
}
export function desireCard(src, cardId) {
  const m = DES_CARD_RE.exec(cardId || '');
  const r = m ? _srow(src, 'card', cardId) : null;
  if (!r) return null;
  const native = lst(r.talent).find(t => DESIRE_TALENTS.includes(t));
  return native ? { native, level: Number(m[2]), base: m[1], max: DESIRE_MAX } : null;
}
export function desireDefault(info) { return { [info.native]: info.level }; }
function desireRules(info, counts, src = null) {
  const tot = Object.values(counts || {}).reduce((s, v) => s + intNum(v, 0), 0);
  const out = [];
  if (intNum(counts?.[info.native], 0) < 1) out.push(`needs at least 1 ${desireName(info.native, src)}`);
  if (tot > info.max) out.push(`Desire total ${tot} is over ${info.max}`);
  if (tot !== info.level) out.push(`Desire total ${tot} but the card is level ${info.level}`);
  return out;
}
function luxUmbraCap(src) { return intNum((gameDataFor(src).cs('eid_lux_amt') || {}).overlay_value_max, 5); }
export function luxUmbra(cat, cards, gear) {
  const n = { lux: 0, umbra: 0 };
  for (const ent of cards || []) {
    if (!ent || typeof ent !== 'object' || ent.removed) continue;
    for (const rid of ent.engrave || []) {
      for (const cs of lst((reward(cat, String(rid)) || {}).link_cs_id)) {
        if (cs === 'eid_lux_amt') n.lux++; else if (cs === 'eid_umbra_amt') n.umbra++;
      }
    }
  }
  if (gear?.length) {
    try {
      for (const s of gearStats(cat, gear).statuses || []) {
        if (s[0] === 'eid_lux_amt') n.lux++; else if (s[0] === 'eid_umbra_amt') n.umbra++;
      }
    } catch (_) {}
  }
  return { ...n, cap: luxUmbraCap(cat) };
}
export function seasonWarnings(cat, cards, gear, season, who = '') {
  const out = [], pre = who ? `${who}: ` : '', data = gameDataFor(cat);
  const lab = season !== null && season !== undefined ? (SEASON_NAMES[season] || String(season)) : '';
  const cap = luxUmbraCap(cat);
  if (season !== null && season !== undefined) {
    for (const ent of cards || []) {
      if (!ent || typeof ent !== 'object' || ent.removed) continue;
      const cid = String(ent.id || ''), nm = cat.row('card', cid) ? data.cardName(cid) : cid;
      const cs = cardSeason(cat, cid);
      if (cs !== null && cs !== season) out.push(`${pre}${nm} is a Season ${cs} card (deck: ${lab})`);
      if (tagBannedSeasons(cat.row('card', cid)).includes(season)) out.push(`${pre}${nm} is banned in Season ${season}`);
      if (ent.engrave?.length && season !== 3) out.push(`${pre}${nm}: Persona engravings are Season 3 (deck: ${lab})`);
      if (ent.desire && Object.keys(ent.desire).length && season !== 4 && cs === null) out.push(`${pre}${nm}: Desire levels are Season 4 (deck: ${lab})`);
    }
    for (const g of gear || []) {
      const gid = String(g.id || ''), gRow = cat.row('relic', gid) || {}, nm = data.text(gRow.name) || gid;
      const s = itemSeason(cat, gid);
      if (s !== null && s !== season) out.push(`${pre}${nm} is Season ${s} equipment (deck: ${lab})`);
      if (tagBannedSeasons(gRow).includes(season)) out.push(`${pre}${nm} is banned in Season ${season}`);
      const engs = Array.isArray(g.engrave) ? g.engrave : (g.engrave ? [g.engrave] : []);
      for (const rid of engs.filter(Boolean)) {
        const rs = rrSeason(cat, String(rid));
        if (rs !== null && rs !== season) out.push(`${pre}${nm}: engraving ${rid} is Season ${rs} (deck: ${lab})`);
      }
      const hams = (Array.isArray(g.hammer) ? g.hammer : (g.hammer ? [g.hammer] : [])).filter(Boolean);
      if (hams.length && season !== 2) out.push(`${pre}${nm}: God's Hammer is Season 2 (deck: ${lab})`);
      for (const hid of hams) {
        const hr = cat.row('relic', String(hid)) || {};
        if (tagBannedSeasons(hr).includes(season)) out.push(`${pre}${nm}: God's Hammer relic ${data.text(hr.name) || hid} is banned in Season ${season}`);
      }
    }
  }
  for (const ent of cards || []) {
    if (!ent || typeof ent !== 'object' || ent.removed) continue;
    const info = desireCard(cat, String(ent.id || ''));
    if (info && ent.desire) for (const w of desireRules(info, ent.desire, cat)) out.push(`${pre}${data.cardName(ent.id)}: ${w}`);
  }
  const lu = luxUmbra(cat, cards, gear);
  for (const k of ['lux', 'umbra']) {
    if (lu[k] > cap) out.push(`${pre}${lu[k]} ${k[0].toUpperCase() + k.slice(1)} sources set, only ${cap} count (the game caps Lux and Umbra at ${cap} each)`);
  }
  return out;
}
export function desireCount(card, talent) {
  const lv = card.desire?.[talent];
  if (lv !== undefined && lv !== null) return Math.trunc(Number(lv));
  let n = 0;
  for (const t of [...(card.talents || []), ...(card.extra_talents || [])]) if (t === talent) n++;
  return n;
}
export function deckCounts(cards) {
  const out = {};
  for (const c of cards || []) {
    const keys = new Set();
    for (const t of [...(c.talents || []), ...(c.extra_talents || [])]) if (DESIRE_TALENTS.includes(t)) keys.add(t);
    for (const [t, n] of Object.entries(c.desire || {})) if (DESIRE_TALENTS.includes(t) && n) keys.add(t);
    for (const t of keys) out[t] = (out[t] || 0) + desireCount(c, t);
  }
  return out;
}
export function activeSynergies(src, counts) {
  const out = [];
  for (const r of _srows(src, T_SYN)) {
    if (r.condition_type !== 'talent') continue;
    const targets = lst(r.condtion_target), need = lst(r.condition_value).map(v => num(v, 0));
    if (targets.length && targets.every((t, i) => (counts[t] || 0) >= (i < need.length ? need[i] : (need[0] || 0)))) out.push(r);
  }
  return out;
}
export function seasonsMeta(cat) {
  if (cat.extras._seasonsMeta) return cat.extras._seasonsMeta;
  const data = gameDataFor(cat);
  const engraves = _srows(cat, T_REWARD).map(r => {
    const st = _srow(cat, T_SLOT_TYPE, r.link_eidolon_slot_type_define_id || '') || {};
    return {
      id: r.id, icon: iconPath(st.slot_icon || ''),
      type: _stext(cat, st.name) || st.slot_type || '', kind: (st.slot_type || '').toLowerCase(),
      text: rewardPlain(cat, r.id), cats: lst(r.target_card_category),
      classes: lst(r.target_link_base_class_define_id),
      cost: [intNum(r.target_card_cost_min, 0), intNum(r.target_card_cost_max, 9)],
    };
  });
  const rrNames = {}, rrIcons = {};
  for (const r of _srows(cat, T_RR_TYPE)) { rrNames[r.id] = _stext(cat, r.name) || r.id; rrIcons[r.id] = iconPath(r.icon || ''); }
  const gear_engraves = _srows(cat, T_RR).map(r => {
    const kind = r.reinforce_type || '';
    return {
      id: r.id, kind: kind.toLowerCase(), type: rrNames[kind] || kind, icon: rrIcons[kind] || '',
      season: rrSeason(cat, r.id), text: _plainSea(_stext(cat, r.description) || r.id, data),
    };
  });
  const seasonMap = new Map(Object.entries(SEASON_NAMES).map(([k, v]) => [Number(k), v]));
  for (const r of _srows(cat, 'disaster_season@disaster_season')) {
    const m = /_s(\d+)$/i.exec(String(r.id || ''));
    if (!m) continue;
    const sn = Number(m[1]);
    if (!seasonMap.has(sn)) {
      const title = _stext(cat, r.title) || _stext(cat, r.name) || '';
      seasonMap.set(sn, title ? `Season ${sn} · ${title}` : `Season ${sn}`);
    }
  }
  const seasons = [...seasonMap.entries()].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({ id, name }));
  return (cat.extras._seasonsMeta = {
    engraves, slots: personaSlots(cat), gear_engraves,
    desire: DESIRE_TALENTS.map(t => ({ id: t, name: desireName(t, cat), icon: desireIcon(t) })),
    taboo: _srows(cat, T_TABOO).map(r => ({ sealed: r.penalty_link_card_id, open: r.reward_link_card_id })),
    seasons,
    cap: luxUmbraCap(cat),
  });
}

// ============================================================================
// sparks.py
// ============================================================================

const USER_SIDE = new Set(['TARGET_UNIT_CASTER', 'TARGET_UNIT_OWNER', 'TARGET_UNIT_USER']);
const CS_SET_FAMILY = new Set([
  'SKILL_EFF_CS_SET', 'SKILL_EFF_CS_SET_ADD', 'SKILL_EFF_CS_SET_ADD_NO_SPARK',
  'SKILL_EFF_CS_SET_ADD_IGNORE_BLOCK', 'SKILL_EFF_CS_SET_ADD_IGNORE_OVERLAY',
  'SKILL_EFF_CS_SET_ADD_IGNORE_COND',
]);
const SORTIE_PREFIX = 'assault_';
const MULTI_PREFIX = 'multi_';

function partnerSupportSparkIds(d) {
  const extras = d.src?.extras;
  if (extras?._partnerSupportSparkIds) return extras._partnerSupportSparkIds;
  const ids = new Set();
  const rows = d.rows('partner_ego_passive@nb_eff');
  for (const r of (rows.length ? rows : d.rows('nb_eff'))) {
    if (r.nb_eff !== 'EFF_PARTNER_UNIQUE_SPARK') continue;
    for (const sid of lst(r.opt_array_multiple_link)) if (sid) ids.add(String(sid));
  }
  if (extras) extras._partnerSupportSparkIds = ids;
  return ids;
}
function pickFailSparkId(d) {
  const r = d.row('constant_metagame@constant_meta', 'r_spark_pick_fail_id') || d.row('constant_meta', 'r_spark_pick_fail_id');
  return String(r?.value || 'pick_fail_default_r_spark');
}

export function sparkRow(data, sid) { return sid ? gameDataFor(data).row('r_spark', sid) : null; }
export function isDivine(row) { const g = row?.god_type || 'none'; return g !== 'none' && g !== 'NONE' && g !== ''; }
export function allSparks(data, { divine = false } = {}) {
  const d = gameDataFor(data);
  const extras = d.src?.extras;
  if (extras?._allSparks) return divine ? extras._allSparks.divine : extras._allSparks.normal;
  const supIds = partnerSupportSparkIds(d), failId = pickFailSparkId(d);
  const normal = [], div = [];
  for (const r of d.rows('r_spark')) {
    const id = String(r.id || '');
    if (!id || id.startsWith(SORTIE_PREFIX) || id.startsWith(MULTI_PREFIX)) continue;
    if (lst(r.link_extra_tag_id).length) continue;
    if (id === failId || supIds.has(id)) continue;
    if (isDivine(r)) div.push(r); else normal.push(r);
  }
  if (extras) extras._allSparks = { normal, divine: div };
  return divine ? div : normal;
}
export function sparkCost(cost, row) {
  return cost < 0 ? cost : Math.max(0, Math.min(9, Math.trunc(mathSign(row.add_cost_mathsign, cost, num(row.add_cost_value, 0)))));
}
export function isSignatureVersion(data, baseId, versionId) {
  if (!versionId || versionId === baseId) return false;
  const d = gameDataFor(data), extras = d.src?.extras;
  let byCard = extras?._sigVersionsByCard;
  if (!byCard) {
    byCard = new Map();
    for (const r of d.rows('card_r_spark')) {
      if (!String(r.id || '').startsWith('rsp') || !r.link_card_id || !r.change_link_card_id) continue;
      let set = byCard.get(r.link_card_id);
      if (!set) { set = new Set(); byCard.set(r.link_card_id, set); }
      set.add(r.change_link_card_id);
    }
    if (extras) extras._sigVersionsByCard = byCard;
  }
  return Boolean(byCard.get(baseId)?.has(versionId));
}
function _sparkEligInfo(d, sid) {
  const extras = d.src?.extras;
  let map = extras?._sparkEligMap;
  if (!map) { map = new Map(); if (extras) extras._sparkEligMap = map; }
  const key = String(sid || '');
  let info = map.get(key);
  if (info !== undefined) return info;
  const row = sparkRow(d, sid);
  if (!row) { map.set(key, null); return null; }
  const extraTags = lst(row.link_extra_tag_id);
  info = {
    row,
    extraTags,
    isSortie: key.startsWith(SORTIE_PREFIX) || extraTags.includes('ca01'),
    isMulti: key.startsWith(MULTI_PREFIX) || extraTags.includes('multi'),
    isSup: partnerSupportSparkIds(d).has(key),
    divine: isDivine(row),
    zeroRatio: num(row.r_spark_ratio, 0) === 0,
    lo: num(row.target_card_cost_min, -99),
    hi: num(row.target_card_cost_max, 99),
    cats: lst(row.target_card_category),
    inc: lst(row.target_card_include_talent),
    exc: lst(row.target_card_exclude_talent),
    reqTags: lst(row.r_spark_tag),
    badTags: lst(row.r_spark_exclude_tag),
    exclTarget: lst(row.target_card_exclude_target_info),
    cls: lst(row.target_link_base_class_define_id),
  };
  map.set(key, info);
  return info;
}
function _cardEligInfo(d, cardId) {
  const extras = d.src?.extras;
  let map = extras?._cardEligMap;
  if (!map) { map = new Map(); if (extras) extras._cardEligMap = map; }
  const key = String(cardId || '');
  let info = map.get(key);
  if (info !== undefined) return info;
  const row = d.row('card', key);
  if (!row) { map.set(key, null); return null; }
  const rawTal = lst(row.talent);
  const tal = new Set();
  for (const t of rawTal) {
    tal.add(t);
    // Match native BattleCardProc.getTalentByInfo(info, { skip_exhaust_n: true }):
    // numbered Exhaust (TALENT_EXHAUST_2/3/...) counts as TALENT_EXHAUST_N, not TALENT_EXHAUST.
    if (t.startsWith('TALENT_EXHAUST_')) tal.add('TALENT_EXHAUST_N');
    else tal.add(talentBase(t)[0]);
  }
  const rep = lst(row.r_spark_replace_cost).filter(x => /^-?\d+$/.test(String(x))).map(x => intNum(x)).filter(x => x >= 0);
  const nonDivineCosts = rep.length ? rep : [intNum(row.cost, 0)];
  const restricted = isCardRestricted(row.sort, rawTal, 'RESTRICT_SPARK')
    || row.card_category === 'CARD_ABNORM' || row.card_category === 'CARD_CURSE';
  info = {
    row,
    enableFlag: (row.battle_r_spark_enable_flag || 'NO') === 'YES',
    restricted,
    tal,
    tags: new Set(lst(row.r_spark_tag_default)),
    nonDivineCosts,
    cost: intNum(row.cost, 0),
  };
  map.set(key, info);
  return info;
}
export function eligible(data, baseId, sid, { versionId = null, klass = null, main = null } = {}) {
  const d = gameDataFor(data), si = _sparkEligInfo(d, sid);
  if (!si) return [`unknown Epiphany ${sid}`];
  if (si.isSortie) return [`Sortie/Assault-only Epiphany ${sid} (not offered in Savedata)`];
  if (si.isMulti) return [`Multiplayer-only Epiphany ${sid} (not offered in Savedata)`];
  if (si.isSup) return [`Partner Support Epiphany ${sid} (set in Partner Epiphanies, not Neutral)`];
  const bi = _cardEligInfo(d, baseId);
  if (!bi) return [`unknown card ${baseId}`];
  const divine = si.divine;
  const vi = (versionId && versionId !== baseId ? _cardEligInfo(d, versionId) : null) || bi;
  const why = [];
  if (divine && !main && !isSignatureVersion(d, baseId, versionId)) why.push('needs an Epiphany first (a Signature or Neutral Epiphany)');
  if (si.zeroRatio) why.push('never offered (ratio 0)');
  if (divine && si.extraTags.length) why.push(`extra tags [${si.extraTags.join(', ')}]`);
  if (!bi.enableFlag) why.push('this card takes no Epiphany');
  else if (bi.restricted) why.push('this card type takes no Epiphany');
  let costs;
  if (!divine) {
    costs = bi.nonDivineCosts;
  } else {
    const mrow = main ? sparkRow(d, main) : null;
    costs = [mrow ? sparkCost(vi.cost, mrow) : vi.cost];
  }
  if (!costs.some(c => si.lo <= c && c <= si.hi)) why.push(`cost ${costs.join('/')} not in ${fmtNum(si.lo)}..${fmtNum(si.hi)}`);
  const ci = divine ? vi : bi, card = ci.row;
  if (si.cats.length && !si.cats.includes(card.card_category)) why.push(`category ${card.card_category} not in [${si.cats.join(', ')}]`);
  if (si.inc.length && !si.inc.some(t => ci.tal.has(t))) why.push(`needs a keyword of [${si.inc.join(', ')}]`);
  if (si.exc.length) {
    const exc = si.exc.filter(t => ci.tal.has(t));
    if (exc.length) why.push(`excluded keyword [${exc.join(', ')}]`);
  }
  if (si.reqTags.length) {
    const need = si.reqTags.filter(t => !ci.tags.has(t));
    if (need.length) why.push(`card lacks tag [${need.join(', ')}]`);
  }
  if (si.badTags.length) {
    const bad = si.badTags.filter(t => ci.tags.has(t));
    if (bad.length) why.push(`excluded tag [${bad.join(', ')}]`);
  }
  if (si.exclTarget.length && si.exclTarget.includes(card.target_for_ui || '')) why.push('excluded target type');
  if (si.cls.length && klass && !si.cls.includes(klass)) why.push(`class ${klass} not in [${si.cls.join(', ')}]`);
  return why;
}
function addTalent(card, t) {
  const [base, n] = talentBase(t), attr = COUNTED_TALENTS[base];
  const have = card.talents.filter(x => talentBase(x)[0] === base);
  if (attr && have.length) {
    const cur = talentBase(have[0])[1];
    const total = (cur ? Math.max(0, cur - 1) : 0) + (n ? Math.max(0, n - 1) : 0) + 1;
    card.talents = card.talents.filter(x => talentBase(x)[0] !== base);
    card.talents.push(`${base}_${total + 1}`);
    card[attr] = total;
  } else if (!card.talents.includes(t)) {
    card.talents.push(t);
    if (attr) card[attr] = n ? Math.max(0, n - 1) : 0;
  }
}
export function applySparks(data, card, ids) {
  const d = gameDataFor(data), notes = [];
  for (const sid of ids || []) {
    if (!sid) continue;
    const ext = applySeason(d, card, sid);
    if (ext !== null) { notes.push(...ext); continue; }
    const row = sparkRow(d, sid);
    if (!row) { notes.push(`Epiphany ${sid}: not in r_spark`); continue; }
    card.sparks.push(sid);
    const effs = lst(row.add_target_eff), sides = lst(row.add_target_eff_target),
      counts = lst(row.add_target_eff_count_value), flags = lst(row.add_target_eff_during_eff_flag),
      css = lst(row.add_link_cs_id), vals = lst(row.add_value),
      cnts = lst(row.add_count_value), pcts = lst(row.add_multiply_pct_value);
    const at = (xs, i, def) => (i < xs.length ? xs[i] : def);
    for (let i = 0; i < effs.length; i++) {
      const kind = effs[i], flag = at(flags, i, 'eff');
      let pool;
      if (flag === 'eff') pool = card.eff_ids.slice();
      else if (flag === 'during_eff') {
        pool = [];
        for (const eid of card.eff_ids) {
          const er = d.eff(eid);
          for (const k of [0, 1]) { const de = er?.[`during_eff_${k}_link_skill_eff_id`]; if (de && de !== 'none' && de !== 'NONE') pool.push(de); }
        }
      } else { notes.push(`Epiphany ${sid}: target flag ${flag}`); continue; }
      const side = at(sides, i, ''), cnt = intNum(at(counts, i, -1), -1);
      for (const eid of pool) {
        const e = d.eff(eid);
        if (!e || e.eff !== kind) continue;
        if (cnt > 0 && intNum(e.eff_count_value, 0) !== cnt) continue;
        const user = USER_SIDE.has(e.target_unit_type || '');
        if ((side === 'user' && !user) || (side === 'monster' && user)) continue;
        if (CS_SET_FAMILY.has(kind)) {
          const want = at(css, i, null);
          if (want === null) { notes.push(`Epiphany ${sid}: CS_SET target without add_link_cs_id`); continue; }
          if (!lst(e.link_cs_id).includes(want)) continue;
        }
        const v1 = num(at(vals, i, 0), 0); if (v1) card.spark_value[eid] = (card.spark_value[eid] || 0) + v1;
        const v2 = num(at(cnts, i, 0), 0); if (v2) card.spark_count[eid] = (card.spark_count[eid] || 0) + v2;
        const v3 = num(at(pcts, i, 0), 0); if (v3) card.spark_pct[eid] = (card.spark_pct[eid] || 0) + v3;
      }
    }
    if (card.cost >= 0) { const nc = sparkCost(card.cost, row); if (nc !== card.cost) card.cost = card.base_cost = nc; }
    for (const eid of lst(row.add_link_skill_eff_id)) {
      const e = d.eff(eid);
      if (!e) { notes.push(`Epiphany ${sid}: row ${eid} missing`); continue; }
      const op = e.operation || '';
      if (op === 'OPERATION_PASSIVE' || op === 'OPERATION_TRIGGER') card.spark_passive_ids.push(eid);
      else if (op === 'OPERATION_CS_SET_AUTO' || e.eff === 'SKILL_EFF_CS_SET_ADD_AUTO') {
        if (!card.eid_auto.includes(eid)) card.eid_auto.push(eid);
      } else card.spark_eff_ids.push(eid);
    }
    for (const t of lst(row.add_talent)) addTalent(card, t);
    for (const s of lst(row.add_sort)) if (s && s !== 'none' && s !== 'NONE' && !card.add_sorts.includes(s)) card.add_sorts.push(s);
  }
  return notes;
}
function sparkText(data, sid) {
  const d = gameDataFor(data);
  if (String(sid).startsWith(DES)) { const p = String(sid).split(':'); return p.length === 3 ? `Desire: ${desireName(p[1], d)} x${p[2]}` : sid; }
  if (reward(d, sid)) return rewardPlain(d, sid);
  const row = sparkRow(d, sid);
  if (!row) return sid;
  let t = d.text(row.description) || sid;
  const linked = lst(row.add_link_skill_eff_id);
  for (let i = 0; i < linked.length; i++) {
    const e = d.eff(linked[i]) || {};
    const evStr = fmtNum(num(e.eff_value, 0));
    t = t.replaceAll(`#ev_${i}#`, evStr)
         .replaceAll(`#result_ev_${i}#`, evStr)
         .replaceAll(`#ecv_${i}#`, fmtNum(num(e.eff_count_value, 1)))
         .replaceAll(`#ectc_${i}#`, fmtNum(num(e.eff_card_target_count, 1)));
    const csList = lst(e.link_cs_id);
    if (csList.length) {
      const csR = d.cs(csList[0]) || {};
      t = t.replaceAll(`#cs_${i}#`, d.text(csR.name) || csList[0]);
      if (t.includes(`#cs_ev_${i}_`)) {
        const csEffs = lst(csR.link_skill_eff_id);
        t = t.replace(new RegExp(`#cs_ev_${i}_(\\d+)#`, 'g'), (m, gj) => {
          const ce = csEffs[Number(gj)] ? d.eff(csEffs[Number(gj)]) : null;
          return ce ? fmtNum(num(ce.eff_value, 0)) : m;
        });
      }
    }
    if (t.includes(`#value_opt_`)) {
      t = t.replace(new RegExp(`#value_opt_(\\d+)_${i}#`, 'g'), (m, gk) => {
        const ov = lst(e[`value_opt_${gk}`]);
        return ov.length ? fmtNum(num(ov[0], 0)) : m;
      });
    }
  }
  if (t.includes('#n_result_')) {
    t = t.replace(/#n_result_vt_mul_\d+_\d+#/g, '');
  }
  for (const [col, tok] of [['add_value', '#add_value#'], ['add_cost', '#add_cost#'], ['add_count_value', '#add_count_value#']]) {
    const vals = lst(row[col]); if (vals.length && t.includes(tok)) t = t.replaceAll(tok, fmtNum(num(vals[0], 0)));
  }
  return t;
}
export function resolveSparkText(data, sid) {
  const d = gameDataFor(data), extras = d.src?.extras;
  let cache = extras?._sparkTextCache;
  if (!cache) { cache = new Map(); if (extras) extras._sparkTextCache = cache; }
  const key = String(sid ?? '');
  if (cache.has(key)) return cache.get(key);
  let raw = sparkText(d, sid);
  if (raw.includes('#result_coeff_ev_')) {
    const eids = lst((sparkRow(d, sid) || {}).add_link_skill_eff_id);
    raw = raw.replace(/#result_coeff_ev_(\d+)#/g, (m, g1) => {
      const idx = Number(g1);
      if (idx >= 0 && idx < eids.length) {
        const ev = (d.eff(eids[idx]) || {}).eff_value;
        if (ev !== undefined && ev !== null && ev !== '' && ev !== 'none') {
          const fv = Number(ev);
          return Number.isFinite(fv) ? `${fmtNum(fv)}%` : `${ev}%`;
        }
      }
      return m;
    });
  }
  if (raw.includes('{cal')) {
    raw = raw.replace(/\{cal(?:_wop|_nrd)?\}([\s\S]*?)\{\/\}/g, (m, body) => {
      const v = evalCal(body);
      return v !== null && v !== undefined && Number.isFinite(Number(v)) ? fmtNum(Number(v)) : m;
    });
  }
  cache.set(key, raw);
  return raw;
}
export function stripMarkup(txt) {
  if (!txt) return '';
  let out = String(txt).trim();
  if (out.includes('<') && out.includes('>')) out = out.replace(/<[^>]+>/g, '');
  if ((out.match(/\$/g) || []).length >= 2) out = stripGlossary(out);
  return out.replaceAll('\u200b', '').replace(/\s+/g, ' ').trim();
}
export function divineMeta(data, spIds) {
  if (!spIds?.length) return null;
  const d = gameDataFor(data);
  const hasAsset = typeof d.src?.exists === 'function' ? (p) => d.src.exists(p) : null;
  for (const sid of spIds) {
    if (!sid) continue;
    const r = sparkRow(d, sid);
    if (!r || !isDivine(r)) continue;
    const gtUp = String(r.god_type || '').trim().toUpperCase(), g = gtUp.toLowerCase();
    const gnm = (g ? d.text('faction_' + g) : '') || (g ? g[0].toUpperCase() + g.slice(1) : '');
    const gr = d.row('r_spark_god_type_define', gtUp);
    const title = (gr?.name ? d.text(gr.name) : '') || `${gnm}’s Epiphany`;
    const rawT = resolveSparkText(d, sid);
    let htmlT = rawT;
    try { htmlT = markup(rawT, d); } catch (_) {}
    const iconCand = g ? `card/icon_card_battle_expand_${g}.sct` : '';
    const itxtCand = g ? `card/itxt_card_battle_expand_${g}.sct` : '';
    const hasIcon = Boolean(iconCand && (hasAsset ? hasAsset(iconCand) : true));
    const hasItxt = Boolean(itxtCand && (hasAsset ? hasAsset(itxtCand) : true));
    return {
      id: String(sid), god: g, god_name: gnm, title,
      icon: hasIcon ? iconCand : 'card/icon_card_battle_expand_default.sct',
      itxt: hasItxt ? itxtCand : 'card/icon_card_god_spark.sct',
      text: htmlT, plain: stripMarkup(htmlT.replace(/<br\s*\/?>/gi, ' · ')),
    };
  }
  return null;
}
export function godLabels(data) {
  const d = gameDataFor(data);
  const hasAsset = typeof d.src?.exists === 'function' ? (p) => d.src.exists(p) : null;
  const out = {};
  for (const r of d.rows('r_spark_god_type_define')) {
    const gtUp = String(r.id || '').trim().toUpperCase();
    if (!gtUp || gtUp === 'NONE' || gtUp === 'GOD_NONE') continue;
    const g = gtUp.toLowerCase();
    const gnm = d.text('faction_' + g) || (g[0].toUpperCase() + g.slice(1));
    const iconCand = `card/icon_card_battle_expand_${g}.sct`;
    const itxtCand = `card/itxt_card_battle_expand_${g}.sct`;
    out[g] = {
      name: gnm,
      icon: (hasAsset ? hasAsset(iconCand) : true) ? iconCand : 'card/icon_card_battle_expand_default.sct',
      itxt: (hasAsset ? hasAsset(itxtCand) : true) ? itxtCand : 'card/icon_card_god_spark.sct',
    };
  }
  return out;
}

// ============================================================================
// describe.py
// ============================================================================

const FIELD_COL = {
  ev: 'eff_value', ecv: 'eff_count_value', ectc: 'eff_card_target_count',
  ecdv0: 'eff_condition_value_0', ecdv1: 'eff_condition_value_1',
  ecdcv0: 'eff_condition_count_value_0', ecdcv1: 'eff_condition_count_value_1', run_pct: 'run_pct',
};
const COEFF_PCT = new Set([
  'SKILL_EFF_NIHILUM_META_DMG', 'SKILL_EFF_DMG', 'SKILL_EFF_EXTRA_DMG', 'SKILL_EFF_DMG_IGNORE_COND',
  'SKILL_EFF_SHIELD', 'SKILL_EFF_EXTRA_SHIELD', 'SKILL_EFF_SHIELD_IGNORE_COND',
  'SKILL_EFF_CURE', 'SKILL_EFF_CURE_IGNORE_COND',
]);
const HEAL_EFFS = new Set(['SKILL_EFF_HEAL', 'SKILL_EFF_HEAL_IGNORE_COND']);
const TOKEN_RE = /#([A-Za-z0-9_]+)#/g;
const FIELD_RE = /^(?:mark_|result_|final_|basic_|nrd_|n_)*(coeff_pct_off_ev|damage_pct_off|coeff_ecdv0|damage_noecv|coeff_ev|damage|vt_ecv_mul|vt_mul|vt_add|ecdcv0|ecdcv1|ecdv0|ecdv1|ectc|ecv|ev|value|run_pct|condition_count_value_stack(?:_max|_nbz)?|condition_value_stack(?:_max|_nbz)?|dmg_attr_leech_shield|dmg_attr_leech_hp)_(\d+)(?:_(\d+))?$/;
const AUTO_ECV_SRC = /#(?:result_coeff_ev|result_coeff_pct_off_ev|result_damage_pct_off|result_damage)_(\d+)#/g;
const SPECIAL_AFTER = /^((?:\s*(?:\[\/\]|<\/>)?\s*(?:%|%\s*(?:\[\/\]|<\/>)?|\s*#n_result_damage_(?:pct_off_)?\d+#|\([^)]*\))?\s*(?:\[(?:fc|cfc|nfc|ncfc)\]|<[A-Za-z_/][^>]*>|\$)?\s*(?:#dmg_attr_class_\d+#|Defense-based Damage|Defense-Based Damage|Piercing Damage|Fixed Damage|Shield|Damage|Extra Attack)(?:\$|\[\/\]|<\/>)?))/i;
const VT_RE = /^(n_)?(?:result_)?vt_(mul|add|ecv_mul)_(\d+)_(\d+)$/;
const UP = '\x03', DOWN = '\x04', END = '\x05', SKY = '\x06';
const ECV_AFTER_RE = /\s*(?:x|×)\s*(?:<[^>]*>|\[(?:fc|cfc|nfc|ncfc)\])*\s*(?:#(?:result_ecv|final_ecv|ecv)_\d+#|\{cal\}|\d+|\$?[Xx]\$?)/;

function hasEcvAfter(rest, idx) {
  if (rest.includes(`#n_final_ecv_${idx}#`) || rest.includes(`#n_final_ecv_auto_${idx}#`)) return true;
  const iBr = rest.indexOf('<br>');
  const iNl = rest.indexOf('\n');
  let cut = rest.length;
  if (iBr >= 0 && iBr < cut) cut = iBr;
  if (iNl >= 0 && iNl < cut) cut = iNl;
  const clause = cut < rest.length ? rest.slice(0, cut) : rest;
  return ECV_AFTER_RE.test(clause);
}
function addNFinalEcv(raw, card, effRowFn) {
  const effIds = card.eff_ids || [];
  let out = '', pos = 0, m;
  AUTO_ECV_SRC.lastIndex = 0;
  while ((m = AUTO_ECV_SRC.exec(raw)) !== null) {
    const idx = Number(m[1]);
    if (idx < 0 || idx >= effIds.length) continue;
    const e = effRowFn(effIds[idx]);
    if (!e || !COEFF_PCT.has(e.eff) || (e.eff_count_value_type || '') === 'VALUE_RANDOM_RANGE') continue;
    const before = raw.slice(0, m.index);
    if (before.lastIndexOf('{cal}') > before.lastIndexOf('{/}')) continue;
    const endIdx = m.index + m[0].length, rest = raw.slice(endIdx);
    if (hasEcvAfter(rest, idx)) continue;
    const sm = SPECIAL_AFTER.exec(rest);
    let ins = endIdx + (sm ? sm[0].length : 0);
    if (sm && raw.slice(ins - 3, ins) === '[/]') ins -= 3;
    if (ins < pos) continue;
    out += raw.slice(pos, ins) + `#n_final_ecv_auto_${idx}#`;
    pos = ins;
  }
  return pos === 0 ? raw : out + raw.slice(pos);
}
function reindex(text, i) {
  return text.replace(TOKEN_RE, (full, tok0) => {
    let pre = '', tok = tok0;
    for (const p of ['during_cs_', 'during_', 'cs_']) if (tok.startsWith(p)) { pre = p; tok = tok.slice(p.length); break; }
    const fm = FIELD_RE.exec(tok);
    if (!fm) return full;
    const tail = fm[3] !== undefined ? '_' + fm[3] : '';
    const prefix = tok.slice(0, tok.lastIndexOf('_' + fm[2] + tail) + 1);
    return `#${pre}${prefix}${i}${tail}#`;
  });
}
export function tiperaDesc(data, card) {
  const d = gameDataFor(data);
  if (!card.eff_ids?.length) return null;
  const r = d.row('card', card.card_id) || {}, off = card.disabled_effs || new Set(),
    offIdx = card.disabled_idx instanceof Set ? card.disabled_idx : new Set(card.disabled_idx || []),
    orig = lst(r.link_skill_eff_id);
  if (card.eff_ids.length === orig.length && card.eff_ids.every((x, i) => x === orig[i]) && off.size === 0 && offIdx.size === 0) return null;
  const parts = [];
  for (let i = 0; i < card.eff_ids.length; i++) {
    const eid = card.eff_ids[i];
    if (off.has(eid) || offIdx.has(i)) continue;
    const t = d.text('u_tipera_desc_' + eid);
    if (!t) return null;
    parts.push(reindex(t, i));
  }
  return parts.join('<br>');
}
export function markup(text, data, calc = null) {
  const d = gameDataFor(data);
  let t = String(text || '');
  if (!t) return '';
  if (calc && t.includes('{cal')) t = t.replace(/\{(cal(?:_wop|_nrd)?)\}([\s\S]*?)\{\/\}/g, calc);
  if (t.includes('#')) t = t.replace(/#[A-Za-z0-9_]+#/g, 'X');
  if (t.includes('^')) {
    t = t.replace(/\^card@([A-Za-z0-9_]+)\^/g, (_, cid) => `<u>${d.cardName(cid)}</u>`);
    t = t.replace(/\^([A-Z0-9_]+)\^/g, (_, key) => {
      const r = d.row('tooltip@tooltip', key);
      let title = (r ? d.text(r.title) : '') || d.text(`tooltip@title@${key}`) || '';
      if (!title) title = titleCase(key.replace('TRIGGER_', '').replace(/_/g, ' ')) + ':';
      return `\x01${title}\x02`;
    });
  }
  t = escapeHtml(t);
  if (t.includes('&lt;')) {
    t = t.replaceAll('&lt;br&gt;', '<br>');
    t = t.replace(/&lt;cc&gt;([\s\S]*?)&lt;\/&gt;/g, '<span class="cc">$1</span>');
    t = t.replace(/&lt;stack_cond_card(\d+)_(\d+)&gt;([\s\S]*?)&lt;\/&gt;/g, '<span class="scond" data-sc="$1_$2">$3</span>');
    t = t.replace(/&lt;color_[a-z_]+&gt;([\s\S]*?)&lt;(?:\/|\/color_[a-z_]+)&gt;/g, '<span class="hl">$1</span>');
    t = t.replace(/&lt;i&gt;([\s\S]*?)&lt;(?:\/i|\/)&gt;/g, '<i>$1</i>');
    t = t.replace(/&lt;#([0-9A-Fa-f]{3,8})&gt;([\s\S]*?)&lt;\/&gt;/g, '<span style="color:#$1">$2</span>');
    t = t.replace(/&lt;u&gt;([\s\S]*?)&lt;(?:\/u|\/)&gt;/g, '<u>$1</u>');
    t = t.replace(/&lt;\/?(?:#[0-9A-Za-z]+|\$?[a-z_][a-z0-9_]*)?&gt;/g, '');
  }
  if (t.includes('[')) {
    t = t.replace(/\[(?:fc|nfc|cfc)\]([\s\S]*?)\[\/\]/g, '<span class="fc">$1</span>');
    t = t.replace(/\[reverse_color\]([\s\S]*?)\[\/\]/g, '<span class="rc">$1</span>');
    t = t.replace(/\[\/?(?:fc|nfc|cfc|reverse_color)?\]/g, '');
  }
  if (t.includes('$')) t = t.replace(/\$([^$#]+?)(?:#\d+)?\$/g, '<b class="kw">$1</b>');
  if (t.includes('\x01')) t = t.replaceAll('\x01', '<b class="trig">').replaceAll('\x02', '</b>');
  return t.replaceAll('\u200b', '').trim();
}

function _resolveTalentToken(tok, card, parsedN, parsedMax) {
  if (tok === 'course_no') return card.course_no != null ? Number(card.course_no) : (parsedN > 0 ? parsedN : null);
  if (tok === 'bind_max_count') {
    const v = card.bind_max ?? parsedMax;
    return (v != null && Number(v) > 0) ? Number(v) : null;
  }
  if (tok === 'bind_count') {
    const max = card.bind_max ?? parsedMax;
    const raw = card.bind ?? (parsedN > 0 ? parsedN : (max > 0 ? 1 : null));
    if (raw == null) return null;
    return max > 0 ? Math.min(Number(max), Math.max(1, Number(raw))) : Number(raw);
  }
  const m = /^([a-z]+)_(count|max_count)$/.exec(tok);
  if (m) {
    const grp = card[m[1]];
    if (grp && typeof grp === 'object') {
      const v = m[2] === 'max_count' ? grp.max : grp.count;
      return v != null ? Number(v) : null;
    }
    if (m[2] === 'max_count' && parsedN > 0 && Object.prototype.hasOwnProperty.call(card, `${m[1]}_count`)) {
      return parsedN;
    }
  }
  if (Object.prototype.hasOwnProperty.call(card, tok) && card[tok] != null && card[tok] !== '') {
    return Number(card[tok]);
  }
  return null;
}

function _fillTemplate(tpl, resolver) {
  let ok = true;
  const out = tpl.replace(/#([a-z0-9_]+)#/gi, (_, tok) => {
    const v = resolver(tok);
    if (v == null || !Number.isFinite(v)) { ok = false; return ''; }
    return fmtNum(v);
  });
  return ok ? out.trim() : '';
}

export function cardTalentEntries(dataOrCat, card, { live = false } = {}) {
  const data = gameDataFor(dataOrCat);
  if (!card || typeof card !== 'object') return [];
  const rawList = Array.isArray(card.talents)
    ? card.talents
    : (card.card_id ? lst(data.card(card.card_id).talent) : []);
  if (!rawList.length) return [];

  const hidden = data.src?.extras?._hiddenDisplayTalents;
  const isHidden = (id, base) => {
    if (!id || id === 'TALENT_NONE') return true;
    return hidden instanceof Set && (hidden.has(id) || hidden.has(base));
  };

  const addedSet = new Set();
  if (live && Array.isArray(card.extra_talents)) {
    for (const t of card.extra_talents) if (t) addedSet.add(resolveTalentKey(data, t));
  }

  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    const id = String(raw || '').trim();
    const [, parsedN, parsedMax] = talentBase(id);
    const key = resolveTalentKey(data, id);
    if (isHidden(id, key)) continue;
    const tipRow = data.row('tooltip@tooltip', key) || data.row('tooltip', key);
    const tipNRow = data.row('tooltip@tooltip', `${key}_N`) || data.row('tooltip', `${key}_N`);
    const tipTitle = tipRow ? data.text(tipRow.title) : '';
    const dedupKey = parsedN > 0 && /#[a-z0-9_]+#/i.test(tipTitle) && !tipNRow ? id : key;
    if (seen.has(dedupKey)) continue;
    const txtTitle = (() => { const v = data.text(key); return (v && v !== '-') ? v : ''; })();

    let label = '';
    const countAttr = COUNTED_TALENTS[key];
    if (countAttr && tipNRow) {
      const rawCnt = card[countAttr];
      const n = (rawCnt !== undefined && rawCnt !== null && rawCnt !== '')
        ? Number(rawCnt) + 1
        : (parsedN > 0 ? parsedN : 1);
      if (key === 'TALENT_RECALL' && n <= 0) continue;
      if (n > 1) {
        const tn = data.text(tipNRow.title) || '';
        label = _fillTemplate(tn, (tok) => (tok === countAttr ? n : _resolveTalentToken(tok, card, parsedN, parsedMax)))
          || `${tipTitle.replace(/\s*\(#.*$/, '').trim()} ${fmtNum(n)}`;
      } else {
        label = tipTitle ? tipTitle.replace(/\s*\(#.*$/, '').trim() : txtTitle;
      }
    } else {
      const tokenLookup = (tok) => _resolveTalentToken(tok, card, parsedN, parsedMax);
      // Prefer templated text/tooltip title when all live tokens resolve (Bind, Form Upgrade, Rapacity, Course).
      const tpl = (txtTitle && txtTitle.includes('#') && _fillTemplate(txtTitle, tokenLookup))
        || (tipTitle && tipTitle.includes('#') && _fillTemplate(tipTitle, tokenLookup));
      if (tpl) {
        label = tpl;
      } else if (tipTitle) {
        label = tipTitle.replace(/\s*\(#.*$/, '').trim();
      } else if (txtTitle) {
        label = txtTitle.replace(/\s*\(#.*$/, '').trim();
      }
      // Desire stacks (from game/tooltip.js #240: append count when > 1).
      if (label && DESIRE_TALENTS.includes(id)) {
        const n = card.desire?.[id] != null
          ? Math.trunc(Number(card.desire[id]))
          : rawList.filter(x => x === id).length;
        if (n > 1) label = `${label} ${fmtNum(n)}`;
      }
    }

    label = String(label || '').trim();
    if (!label) continue;
    seen.add(dedupKey);
    out.push({
      id,
      base: key,
      label,
      added: addedSet.has(key),
      ...(id === 'TALENT_UNPLAYABLE' ? { unplayable: true } : {}),
    });
  }
  return out;
}

export function formatTalentHeaderHtml(entries) {
  if (!Array.isArray(entries) || !entries.length) return '';
  const normal = entries.filter(e => !e.unplayable);
  const unp = entries.filter(e => e.unplayable);
  const parts = [];
  if (normal.length) {
    const allAdd = normal.every(e => e.added);
    const items = normal.map(e => e.added
      ? `<span class="tal-kw tal-add">${escapeHtml(e.label)}</span>`
      : `<span class="tal-kw">${escapeHtml(e.label)}</span>`).join(' / ');
    parts.push(`<div class="tal-line${allAdd ? ' all-add' : ''}">[ ${items} ]</div>`);
  }
  for (const u of unp) {
    parts.push(`<div class="tal-unp${u.added ? ' tal-add' : ''}">${escapeHtml(u.label)}</div>`);
  }
  return parts.join('');
}

export function describeCard(ctx, card, { live = false, raw = null } = {}) {
  const data = gameDataFor(ctx.data || ctx.cat || ctx);
  let rtxt = raw !== null ? raw : tiperaDesc(data, card);
  if (rtxt === null) rtxt = data.cardDescRaw(card.card_id, { outgame: !live });
  const member = ctx.member || (ctx.unit ? ctx.unit(card.owner) : null);
  const reinforce = member?.reinforce?.[card.sort] || 0;
  const effRow = eid => (eid && eid !== 'none') ? (data.eff(eid) || {}) : {};
  const cardEff = n => (n >= 0 && n < (card.eff_ids?.length || 0)) ? effRow(card.eff_ids[n]) : {};
  const csEff = (e, n) => {
    const csIds = e ? lst(e.link_cs_id) : [];
    const ce = csIds.length ? lst((data.cs(csIds[0]) || {}).link_skill_eff_id) : [];
    return (n >= 0 && n < ce.length) ? effRow(ce[n]) : {};
  };
  const sparkEv = (e, baseVal) => {
    const eid = e?.id;
    if (!eid) return baseVal;
    let v = baseVal + (card.spark_value?.[eid] || 0);
    const pct = card.spark_pct?.[eid] || 0;
    if (pct) v = v * (100 + pct) / 100;
    return v;
  };
  const sparkEcv = (e, baseVal) => baseVal + (e?.id ? (card.spark_count?.[e.id] || 0) : 0);

  let inCal = false;
  const field = (e, kind, bIdx, own, eIdx = null) => {
    if (!e || !e.eff) return '?';
    const isC = kind === 'coeff_ev' || kind === 'damage' || kind === 'damage_noecv' || kind === 'coeff_pct_off_ev' || kind === 'damage_pct_off';
    if (isC && !COEFF_PCT.has(e.eff)) {
      const v0 = num(e.eff_value, 0);
      const lv = (live && own && card.live_vals && Object.prototype.hasOwnProperty.call(card.live_vals, e.id))
        ? num(card.live_vals[e.id], v0)
        : (own ? sparkEv(e, v0) : v0);
      const shown = HEAL_EFFS.has(e.eff) ? lv : Math.round(lv);
      return (own && fmtNum(shown) !== fmtNum(v0)) ? (shown > v0 ? UP : DOWN) + fmtNum(shown) + END : fmtNum(v0);
    }
    if (isC || kind === 'coeff_ecdv0') {
      const col = kind === 'coeff_ecdv0' ? 'eff_condition_value_0' : 'eff_value';
      const evAdd = (own && col === 'eff_value') ? (member?.skill_ev_add?.[e.id] || 0) : 0;
      const baseV = num(e[col], 100);
      const isImm = lst(e.eff_attr).some(a => /IMMUTABLE/i.test(a));
      const rf = (own && !isImm) ? (100 + reinforce) / 100 : 1;
      const v = gRound((baseV + evAdd) * rf);
      let staticVs = v;
      if (own && col === 'eff_value' && e.id) {
        const sv = v + (card.spark_value?.[e.id] || 0);
        const spct = !isImm ? (card.spark_pct?.[e.id] || 0) : 0;
        staticVs = spct ? gRound(sv * (100 + spct) / 100) : sv;
      }
      const hasLive = live && own && col === 'eff_value' && card.live_effs && Object.prototype.hasOwnProperty.call(card.live_effs, e.id);
      const vs = hasLive ? Math.round(num(card.live_effs[e.id], staticVs)) : staticVs;
      const txt = `${Math.trunc(vs)}` + (kind.includes('pct_off') ? '' : '%');
      return Math.trunc(vs) !== Math.trunc(v) ? (vs > v ? UP : DOWN) + txt + END : txt;
    }
    if (kind === 'vt_mul' || kind === 'vt_add' || kind === 'vt_ecv_mul') {
      const v = e[`value_opt_${bIdx || 1}`];
      return (v !== undefined && v !== null && v !== '' && v !== 'none' && /^-?[\d.]+$/.test(String(v))) ? fmtNum(num(v, 1)) : '1';
    }
    if (kind.startsWith('condition_value_stack') || kind.startsWith('condition_count_value_stack')) {
      const isCnt = kind.startsWith('condition_count_');
      if (kind.endsWith('_max')) {
        const cdId = e[`eff_${isCnt ? 'count_' : ''}value_${bIdx || 0}_link_condition_id`];
        const cd = (cdId && cdId !== 'none') ? data.condition(cdId) : null;
        return cd && num(cd.stack_value, 0) > 0 ? fmtNum(num(cd.stack_value, 0)) : '0';
      }
      const nbz = kind.endsWith('_nbz');
      const key = (eIdx !== null && eIdx !== undefined) ? `${isCnt ? 'c' : 'v'}_${eIdx}_${bIdx || 0}` : null;
      const hasVal = live && key && card.cond_stacks && Object.prototype.hasOwnProperty.call(card.cond_stacks, key);
      const sv = hasVal ? num(card.cond_stacks[key], 0) : null;
      if (inCal) {
        const n = sv !== null ? sv : 0;
        return n > 0 ? (UP + fmtNum(n) + END) : '0';
      }
      if (sv === null) return '';
      if (nbz && sv <= 0) return '';
      return sv > 0 ? `(${UP}${fmtNum(sv)}${END})` : `(<cc>0</>)`;
    }
    if (kind.startsWith('dmg_attr_leech')) { const m = /(\d+)/.exec(String(e.eff_attr || '')); return m ? m[1] : '?'; }
    if (kind === 'value') return (e.eff_value_type_1 || 'VALUE_COMMON') === 'VALUE_COMMON' ? fmtNum(own ? sparkEv(e, num(e.eff_value, 0)) : num(e.eff_value, 0)) : '?';
    const col = FIELD_COL[kind];
    if (!col) return '?';
    const v0 = num(e[col], 0);
    if (col === 'eff_value' && own) {
      const hasLv = live && card.live_vals && Object.prototype.hasOwnProperty.call(card.live_vals, e.id);
      const vs = hasLv ? num(card.live_vals[e.id], v0) : (sparkEv(e, v0) + (card.value_adds?.[e.id] || 0));
      if (fmtNum(vs) !== fmtNum(v0)) return (vs > v0 ? UP : DOWN) + fmtNum(vs) + END;
    }
    if (col === 'eff_count_value' && own) {
      const vs = sparkEcv(e, v0) + (card.count_adds?.[e.id] || 0);
      if (fmtNum(vs) !== fmtNum(v0)) return (vs > v0 ? UP : DOWN) + fmtNum(vs) + END;
    }
    return fmtNum(v0);
  };

  const csMods = (live && ctx && ctx.csMods && typeof ctx.csMods === 'object') ? ctx.csMods : null;
  const csModEff = (eid, csId = null) => {
    if (!csMods || !eid) return null;
    if (csId && csMods[csId]?.eff && Object.prototype.hasOwnProperty.call(csMods[csId].eff, eid)) return csMods[csId].eff[eid];
    for (const k in csMods) {
      const em = csMods[k]?.eff;
      if (em && Object.prototype.hasOwnProperty.call(em, eid)) return em[eid];
    }
    return null;
  };
  const fmtModNum = (v0, lv) => {
    if (lv == null || fmtNum(lv) === fmtNum(v0)) return fmtNum(v0);
    return (lv > v0 ? UP : DOWN) + fmtNum(lv) + END;
  };

  const repl = (_, tok) => {
    if (tok.startsWith('cs_tv_max_') || tok.startsWith('cs_tv_')) {
      const maxed = tok.startsWith('cs_tv_max_'), csId = tok.slice(maxed ? 10 : 6);
      if (maxed) {
        const r = data.cs(csId);
        if (!r) return '?';
        const baseMax = num(r.overlay_value_max, 0);
        const liveMax = csMods?.[csId]?.max;
        return fmtModNum(baseMax, liveMax);
      }
      const ownType = (data.cs(csId) || {}).own_type || '';
      let sum = 0;
      for (const s of card.statuses || []) if (s.cs_id === csId) sum += num(s.value, 0);
      for (const s of member?.statuses || []) if (s.cs_id === csId && (ownType !== 'OWN_CASTER' || s.caster === card.owner)) sum += num(s.value, 0);
      for (const s of ctx.partyStatuses || []) if (s.cs_id === csId && (s.caster === card.owner || (ownType !== 'OWN_CHAR' && ownType !== 'OWN_TYPE_CHAR' && ownType !== 'OWN_CASTER'))) sum += num(s.value, 0);
      return fmtNum(sum);
    }
    if (tok === 'tv') return '1';
    if (tok === 'match_comb_char' || tok === 'own_char') return member?.name || (data.text('match_comb_char') || 'the assigned Combatant').replaceAll('{0}', '');
    if (tok === 'bind_count' || tok === 'bind_max_count') {
      const v = (tok === 'bind_count' ? card.bind : card.bind_max) || (tok === 'bind_count' ? 1 : 0);
      return v ? fmtNum(v) : 'X';
    }
    if (tok.startsWith('skill_eff_ev_')) {
      const eid = tok.slice(13), r = effRow(eid);
      return r.eff ? fmtModNum(num(r.eff_value, 0), csModEff(eid)) : '?';
    }
    if (tok.startsWith('dmg_attr_class_')) {
      const idx = Number(tok.slice(tok.lastIndexOf('_') + 1));
      const attrs = Number.isFinite(idx) ? lst(cardEff(idx).eff_attr) : [];
      const cls = String(member?.cls || '').toUpperCase();
      const dfb = attrs.some(a => a in DEF_BASED) || (attrs.includes('DMG_ATTR_CLASS') && CLASS_DEF_BASED.has(cls));
      return data.text(dfb ? 'dmg_attr_class_base_on_def' : 'dmg_attr_class_base_on_atk') || 'Damage';
    }
    if ((tok === 'hand_connect_count' || tok === 'hand_count_except_char') && live && Array.isArray(ctx.hand)) {
      const hand = ctx.hand.filter(c => !(c.talents || []).includes('TALENT_UNINTERACTIBLE'));
      return tok === 'hand_connect_count'
        ? String(hand.filter(c => (c.talents || []).some(t => t === 'TALENT_CONNECT' || t.startsWith('TALENT_CONNECT_'))).length)
        : String(hand.filter(c => c.owner !== card.owner).length);
    }
    if (tok === 'xvalue' && live && ctx.ap !== undefined && card.cost < 0) return String(ctx.ap);
    if (tok === 'xvalue' || tok === 'hand_connect_count' || tok === 'hand_count_except_char') return 'X';
    if (tok.startsWith('during_cs_')) {
      const fm = FIELD_RE.exec(tok.slice(10));
      if (fm && fm[3] !== undefined) return field(csEff(effRow(cardEff(Number(fm[2]))[`during_eff_${fm[3]}_link_skill_eff_id`]), 0), fm[1], null, false);
      return '?';
    }
    for (const pre of ['during_', 'cs_']) {
      if (tok.startsWith(pre)) {
        const fm = FIELD_RE.exec(tok.slice(pre.length));
        if (!fm || fm[3] === undefined) return '?';
        const e = cardEff(Number(fm[2]));
        const sub = pre === 'during_' ? effRow(e[`during_eff_${fm[3]}_link_skill_eff_id`]) : csEff(e, Number(fm[3]));
        if (pre === 'cs_' && sub?.id) {
          const linkCs = lst(e.link_cs_id)[0] || null;
          const lv = csModEff(sub.id, linkCs);
          if (lv != null) {
            const k = fm[1];
            const isEvCol = k === 'ev' || k === 'coeff_ev' || k === 'damage' || k === 'damage_noecv' || k === 'coeff_pct_off_ev' || k === 'damage_pct_off' || k === 'coeff_wtv_ev';
            if (isEvCol) {
              const v0 = num(sub.eff_value, 0);
              const subMod = { ...sub, eff_value: lv };
              const rawOut = field(subMod, k, null, false);
              return (fmtNum(lv) !== fmtNum(v0) && rawOut !== '?' && rawOut !== 'X')
                ? (lv > v0 ? UP : DOWN) + rawOut + END
                : rawOut;
            }
          }
        }
        const out = field(sub, fm[1], null, false);
        return (fm[1] === 'run_pct' && out !== '?' && out !== 'X') ? out + '%' : out;
      }
    }
    const vm = VT_RE.exec(tok);
    if (vm) return vm[1] ? '' : 'X';
    if (tok.startsWith('n_result_damage')) return '';
    if (tok.startsWith('n_final_ecv_auto_')) {
      const idx = Number(tok.slice(17)), e = Number.isFinite(idx) ? cardEff(idx) : {};
      if (!e.eff) return '';
      const baseEcv = num(e.eff_count_value, 1), ecv = sparkEcv(e, baseEcv) + (card.count_adds?.[e.id] || 0);
      if (ecv <= 1) return '';
      const ns = ecv !== baseEcv ? (ecv > baseEcv ? UP : DOWN) + fmtNum(ecv) + END : fmtNum(ecv);
      return ` x ${ns}`;
    }
    if (tok.startsWith('n_final_')) return '';
    const fm = FIELD_RE.exec(tok);
    if (!fm) return '?';
    if (fm[1] === 'ectc' && num(cardEff(Number(fm[2])).eff_card_target_count, 0) < 0) return 'X';
    if (fm[1] === 'run_pct') return field(cardEff(Number(fm[2])), 'run_pct', null, true, Number(fm[2])) + '%';
    return field(cardEff(Number(fm[2])), fm[1], fm[3], true, Number(fm[2]));
  };

  const calc = (_, tag, body) => {
    let expr = String(body).replace(/<[^>]*>/g, '');
    const mark = (expr[0] === UP || expr[0] === DOWN) ? expr[0] : '';
    expr = expr.replace(/^[\x03\x04]+/, '').replaceAll('\x07', '');
    const hasPct = expr.includes('%'), val = evalCal(expr.replaceAll('%', ''));
    if (val !== null) {
      const out = fmtNum(tag === 'cal_nrd' ? val : round2(val)) + (hasPct && tag !== 'cal_wop' ? '%' : '');
      return mark ? (mark + out + '\x07') : out;
    }
    if (/[X?]/.test(expr)) return '\x08';
    return mark ? (mark + expr + '\x07') : expr;
  };

  let s = addNFinalEcv(rtxt, card, effRow);
  s = s.replace(/\{(cal(?:_wop|_nrd)?)\}([\s\S]*?)\{\/\}/g, (_, tag, inner0) => {
    inCal = true;
    const inner = inner0.replace(TOKEN_RE, repl);
    inCal = false;
    const mark = inner.includes(UP) ? UP : (inner.includes(DOWN) ? DOWN : '');
    const hasPct = inner.includes('%');
    let clean = inner.replace(/[\x03\x04\x05\x06%]/g, '');
    if (hasPct && tag !== 'cal_wop') clean += '%';
    return `{${tag}}${mark}${clean}${mark ? '\x07' : ''}{/}`;
  });
  let text = s.replace(TOKEN_RE, repl);
  const sparks = card.sparks || [], extras = sparks.filter(sid => isExtra(data, sid)), extraSet = new Set(extras);
  for (const sid of sparks) {
    if (extraSet.has(sid)) continue;
    const r = sparkRow(data, sid);
    const mark = sid.startsWith('p_rsp_') ? '\u2605 ' : (r && isDivine(r) ? '\u2726 ' : '\u25c6 ');
    text += (text ? '<br>' : '') + SKY + mark + resolveSparkText(data, sid) + END;
  }
  let out = markup(text, data, calc)
    .replace(/\((?:<span class="cc">)?\x08(?:<\/span>)?\)/g, '')
    .replaceAll('\x08', '');
  for (const sid of extras) {
    const r = reward(data, sid);
    if (!r) out += '<br><span class="sky">\u25c6 ' + escapeHtml(resolveSparkText(data, sid)) + '</span>';
    else {
      const st = { ...card, eff_ids: lst(r.link_skill_eff_id), sparks: [], disabled_effs: new Set(), spark_passive_ids: [], add_sorts: [] };
      let body;
      try { body = describeCard(ctx, st, { live, raw: rewardText(data, sid) }); }
      catch (_) { body = escapeHtml(rewardText(data, sid)); }
      out += `<br><span class="sky">\u25c8 ${titleCase((r.link_eidolon_slot_type_define_id || '').replace('ds03_', ''))}:</span> ` + body;
    }
  }
  const body = out
    .replace(/\x03([^\x07\x05<]*?)\x07/g, (_, x) => UP + x + END)
    .replace(/\x04([^\x07\x05<]*?)\x07/g, (_, x) => DOWN + x + END)
    .replaceAll('\x07', '')
    .replaceAll(UP, '<span class="up">').replaceAll(DOWN, '<span class="down">')
    .replaceAll(SKY, '<span class="sky">').replaceAll(END, '</span>');
  if (raw !== null) return body;
  const header = formatTalentHeaderHtml(cardTalentEntries(data, card, { live }));
  return header ? (header + body) : body;
}

// ============================================================================
// tooltips.py + tip_fallback.py
// ============================================================================

const TIP_FIELD = /^(?:result_|final_|basic_|n_)*(coeff_wtv_ev|coeff_ev|coeff_pct_off_ev|damage_pct_off|damage|ev|ecv|ectc|ecdv0|ecdv1|ecdcv0|ecdcv1|run_pct)_(\d+)$/;
function tipCalc(_, tag, rawExpr) {
  const expr = String(rawExpr).replace(/<[^>]*>/g, '').trim(), hasPct = expr.includes('%');
  let body = expr.replaceAll('%', '');
  const pct = (hasPct && tag !== 'cal_wop') ? '%' : '', val = evalCal(body);
  if (val !== null) return fmtNum(tag === 'cal_nrd' ? val : round2(val)) + pct;
  return body.replace(/^X\*1$/, 'X').replaceAll('*', '×') + pct;
}
const FB_SIGN = {
  MATHSIGN_ADD: '+{v}', MATHSIGN_SUBTRACT: '-{v}', MATHSIGN_SUBTRACT_MIN_0: '-{v}',
  MATHSIGN_ADD_HUND_MULTIPLY_PCT: '+{v}%', MATHSIGN_SUBTRACT_HUND_MULTIPLY_PCT: '-{v}%',
  MATHSIGN_MULTIPLY_PCT: '\u00d7{v}%', MATHSIGN_MULTIPLY: '\u00d7{v}', MATHSIGN_SET: 'set to {v}',
  MATHSIGN_ADD_PCT: '+{v}%', MATHSIGN_SUBTRACT_PCT: '-{v}%',
};
const FB_PCT_KINDS = new Set(['DAMAGE_VALUE_ADD', 'SHIELD_VALUE_ADD', 'HEAL_VALUE_ADD', 'CURE_VALUE_ADD']);
const FB_NAMES = {
  DAMAGE_VALUE_ADD: 'Damage Amount', SHIELD_VALUE_ADD: 'Shield gained', HEAL_VALUE_ADD: 'Healing',
  DMG_IGNORE_COND: 'Ignore damage', DMG_IGNORE: 'Ignore damage', EGOSKILL_COST_CHANGE: 'Ego Skill cost',
  CARD_COST_CHANGE: 'Card cost', DRAW: 'Draw', AP_ADD: 'AP', EP_ADD: 'Ego Points',
};
const FB_OPTS = { attack: 'attacks', first_hit: 'first hit', take: 'damage taken', skill: 'skills', ally: 'allies', enemy: 'enemies' };

export class Tips {
  constructor(catOrData) {
    this.data = gameDataFor(catOrData);
    const src = this.data.src;
    let idx = src.extras._tipsIndex;
    if (!idx) {
      const byId = new Map(), byCs = new Map(), byTitle = new Map();
      const every = src.tableNames('tooltip');
      const tables = every.filter(t => t.startsWith('cs(') || t === 'tooltip@tooltip' || t === 'collapse_passive@tooltip');
      const tableSet = new Set(tables), extra = every.filter(t => t.endsWith('@tooltip') && !tableSet.has(t)), extraSet = new Set(extra);
      for (const t of [...tables, ...extra]) {
        for (const r of src.rows(t)) {
          if (r.id && !byId.has(r.id)) byId.set(r.id, r);
          if (r.link_cs_id && r.link_cs_id !== 'none' && !byCs.has(r.link_cs_id)) byCs.set(r.link_cs_id, r);
          if (extraSet.has(t)) continue;
          const title = (r.title && r.title !== 'none') ? this.data.text(r.title) : '';
          if (title) { const k = Tips._key(title); if (!byTitle.has(k)) byTitle.set(k, r); }
        }
      }
      idx = src.extras._tipsIndex = { byId, byCs, byTitle };
    }
    this.byId = idx.byId; this.byCs = idx.byCs; this.byTitle = idx.byTitle;
    this._cache = new Map();
  }
  static _key(s) { return String(s || '').replace(/<[^>]*>/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  _tipRowForCs(csId) {
    if (!csId) return null;
    let r = this.byCs.get(csId);
    if (!r) {
      const tid = (this.data.cs(csId) || {}).link_tooltip_id;
      r = (tid && tid !== 'none') ? this.byId.get(tid) : null;
    }
    return r || null;
  }
  _resolveLbRowAndCs(r, csId, monster, lv) {
    const baseCid = csId || (r && r.link_cs_id && r.link_cs_id !== 'none' ? r.link_cs_id : null);
    if (!monster && baseCid && lv.lbCsMap && typeof lv.lbCsMap === 'object') {
      const mappedId = lv.lbCsMap[baseCid];
      if (mappedId && mappedId !== baseCid) {
        const mappedRow = this._tipRowForCs(mappedId);
        return { row: mappedRow || r, cid: mappedId };
      }
    }
    return { row: r, cid: baseCid };
  }
  _rowTip(r, csId = null, monster = false, live = null) {
    const lv = live || {};
    const resolved = this._resolveLbRowAndCs(r, csId, monster, lv);
    r = resolved.row;
    const cid = resolved.cid;
    if (!r) return null;
    const liveKey = live ? _liveTipKey(lv) : '';
    const ckey = `${r.id || ''}|${cid || ''}|${monster ? 1 : 0}|${liveKey}`;
    if (this._cache.has(ckey)) {
      const hit = this._cache.get(ckey);
      this._cache.delete(ckey);
      this._cache.set(ckey, hit);
      return hit;
    }
    const d = this.data, title = (r.title && r.title !== 'none') ? d.text(r.title) : '';
    let raw = '';
    for (const col of (monster ? ['desc_battle_monster', 'desc_battle', 'desc'] : ['desc_battle', 'desc'])) {
      if (r[col] && r[col] !== 'none') { raw = d.text(r[col]) || ''; if (raw) break; }
    }
    const effs = cid ? lst((d.cs(cid) || {}).link_skill_eff_id) : [];
    const eff = i => (i >= 0 && i < effs.length) ? (d.eff(effs[i]) || {}) : {};
    const cmods = (lv.csMods && typeof lv.csMods === 'object') ? lv.csMods : null;
    const findEffMod = (eid, cId = null) => _findCsEffMod(cmods, eid, cId);
    const repl = (_, tok) => {
      if (tok === 'tv' && lv.tv !== undefined && lv.tv !== null) return fmtNum(lv.tv);
      if (LIVE_NUM_TOKS.has(tok) && lv[tok] != null) return fmtNum(lv[tok]);
      if (tok === 'changed_from_card_name' && lv.changed_from_card_name) return String(lv.changed_from_card_name);
      if (tok === 'lead_pct') {
        return fmtNum(d.constVal('lead_pct', 50)) + '%';
      }
      if (tok === 'bind_count') return '1';
      if (tok === 'bind_max_count') return 'X';
      if (tok === 'tv_max' && cid) {
        if (cmods?.[cid]?.max != null) return fmtNum(cmods[cid].max);
        const mx = (d.cs(cid) || {}).overlay_value_max;
        return (mx != null && mx !== '' && mx !== 'MAX' && mx !== '-MAX') ? fmtNum(num(mx, 0)) : 'X';
      }
      if (tok === 'gl' || tok === 'reverse_gl') {
        const pos = ((lv.tv == null || lv.tv >= 0) === (tok === 'gl'));
        return d.text(pos ? 'cs_tooltip_gl_increase' : 'cs_tooltip_gl_decrease') || (pos ? '+' : '-');
      }
      if (tok.startsWith('cs_ev_')) {
        const p = tok.slice(6).split('_');
        if (p.length === 2) {
          const link = lst(eff(Number(p[0])).link_cs_id)[0], ce = link ? lst((d.cs(link) || {}).link_skill_eff_id) : [], bb = Number(p[1]);
          if (bb >= 0 && bb < ce.length) {
            const ov = findEffMod(ce[bb], link);
            return fmtNum(ov != null ? ov : num((d.eff(ce[bb]) || {}).eff_value, 0));
          }
          return 'X';
        }
        return 'X';
      }
      const mt = /^char_(\d)_name$/.exec(tok);
      if (mt) { const names = lv.char_names || [], i = Number(mt[1]) - 1; return (i >= 0 && i < names.length && names[i]) ? names[i] : `Combatant ${mt[1]}`; }
      if (tok === 'own_char' || tok === 'own_caster') return lv[tok] || (tok === 'own_char' ? 'this unit' : 'the caster');
      if (tok === 'match_comb_char') return lv.own_char || (d.text('match_comb_char') || 'the assigned Combatant').replaceAll('{0}', '');
      if (tok.startsWith('cs_tv_max_')) {
        const tcid = tok.slice(10);
        if (cmods?.[tcid]?.max != null) return fmtNum(cmods[tcid].max);
        return fmtNum(num((d.cs(tcid) || {}).overlay_value_max, 0));
      }
      if (tok.startsWith('skill_eff_ev_')) {
        const eid = tok.slice(13), er = d.eff(eid);
        const ov = findEffMod(eid);
        return er ? fmtNum(ov != null ? ov : num(er.eff_value, 0)) : 'X';
      }
      if (tok.startsWith('synergy_')) { const sr = d.row(T_SYN, tok.slice(8)); if (sr?.desc && sr.desc !== 'none') return d.text(sr.desc) || 'X'; }
      const csm = /^condition_stack_(\d+)$/.exec(tok);
      if (csm) {
        const ei = Number(csm[1]), key = `t_${ei}`;
        if (lv.cond_stacks && Object.prototype.hasOwnProperty.call(lv.cond_stacks, key)) return fmtNum(num(lv.cond_stacks[key], 0));
        const cdId = eff(ei).eff_link_condition_id;
        const cd = (cdId && cdId !== 'none') ? d.condition(cdId) : null;
        return (cd && num(cd.stack_value, 0) > 0) ? fmtNum(num(cd.stack_value, 0)) : 'X';
      }
      const cvsm = /^condition_(count_)?value_stack(_nbz)?_(\d+)(?:_(\d+))?$/.exec(tok);
      if (cvsm) {
        const isCnt = Boolean(cvsm[1]), nbz = Boolean(cvsm[2]), ei = Number(cvsm[3]), ji = Number(cvsm[4] || 0);
        const key = `${isCnt ? 'c' : 'v'}_${ei}_${ji}`;
        const has = lv.cond_stacks && Object.prototype.hasOwnProperty.call(lv.cond_stacks, key);
        const sv = has ? num(lv.cond_stacks[key], 0) : 0;
        if (nbz && sv <= 0) return '';
        return fmtNum(sv);
      }
      const fm = TIP_FIELD.exec(tok);
      if (fm) {
        const e = eff(Number(fm[2]));
        if (!e.eff) return 'X';
        const ov = findEffMod(e.id, cid);
        const kind = fm[1], v = fmtNum(ov != null ? ov : num(e.eff_value, 0));
        if (kind === 'coeff_wtv_ev') return v;
        if (kind.startsWith('coeff') || kind.startsWith('damage')) return v + (COEFF_PCT.has(e.eff) && !kind.includes('pct_off') ? '%' : '');
        const col = FIELD_COL[kind] || 'eff_value';
        return col === 'eff_value' ? v : fmtNum(num(e[col], 0));
      }
      return 'X';
    };
    let text = raw ? markup(raw.replace(TOKEN_RE, repl), d, tipCalc) : '';
    if (text && /#(?:reverse_)?gl#/.test(raw)) text = text.replace(/([+-])((?:<[^>]+>)*)-(\d)/g, '$1$2$3');
    if (text && Array.isArray(lv.cond_done) && lv.cond_done.length) {
      const doneSet = new Set(lv.cond_done);
      text = text.replace(/<span class="scond" data-sc="(\d+_\d+)">/g,
        (m, k) => doneSet.has(k) ? `<span class="scond done" data-sc="${k}">` : m);
    }
    const rawTitle = (title && lv.cook_order == null && title.includes('#cook_order#'))
      ? title.replace(/\s*\(#cook_order#\/#cook_total#\)/g, '')
      : title;
    const cleanTitle = rawTitle ? rawTitle.replace(TOKEN_RE, repl).replace(/\$([^$#]+?)(?:#\d+)?\$/g, '$1').replace(/<[^>]*>/g, '') : '';
    const tip = (cleanTitle || text) ? { title: cleanTitle, desc: text } : null;
    if (this._cache.size >= 4096) this._cache.delete(this._cache.keys().next().value);
    this._cache.set(ckey, tip);
    return tip;
  }
  cs(csId, { monster = false, live = null } = {}) {
    if (!csId) return null;
    const mappedId = (!monster && live?.lbCsMap && typeof live.lbCsMap === 'object') ? live.lbCsMap[csId] : null;
    const effCsId = mappedId || csId;
    const r = (mappedId ? this._tipRowForCs(mappedId) : null) || this._tipRowForCs(csId);
    return r ? this._rowTip(r, effCsId, monster, live) : null;
  }
  csTitle(csId, lbCsMap = null) {
    if (!csId) return '';
    const mappedId = (lbCsMap && typeof lbCsMap === 'object') ? lbCsMap[csId] : null;
    const r = (mappedId ? this._tipRowForCs(mappedId) : null) || this._tipRowForCs(csId);
    return ((r && r.title && r.title !== 'none') ? this.data.text(r.title) : '') || csId;
  }
  byName(name, live = null) { const r = this.byTitle.get(Tips._key(name)); return r ? this._rowTip(r, null, false, live) : null; }
  _sources(csId) {
    const src = this.data.src;
    let map = src.extras._tipFbSrc;
    if (!map) {
      map = new Map();
      for (const t of src.tableNames('skill_eff')) {
        if (!t.endsWith('@skill_eff')) continue;
        const head = t.split('@', 1)[0];
        for (const r of src.rows(t)) {
          if (!String(r.eff || '').startsWith('SKILL_EFF_CS_SET_ADD')) continue;
          for (const c of lst(r.link_cs_id)) { let a = map.get(c); if (!a) { a = []; map.set(c, a); } a.push([head, String(r.id || '')]); }
        }
      }
      src.extras._tipFbSrc = map;
    }
    const out = [];
    for (const [table, rid] of map.get(csId) || []) {
      const owner = rid.replace(/_\d+$/, '');
      let name = '';
      if (table.startsWith('card(')) { const cn = this.data.cardName(owner); name = (cn && cn !== owner) ? `card ${cn}` : ''; }
      else if (/^(?:cs\(|piece_set_option|memory|partner_passive|relic)/.test(table)) {
        const t = this.byCs.get(owner);
        name = (t && t.title && t.title !== 'none') ? this.data.text(t.title) : '';
        if (name && table.startsWith('piece_set_option')) name = `fragment set ${name}`;
      }
      if (name && !out.includes(name)) out.push(name);
      if (out.length >= 3) break;
    }
    return out;
  }
  _condText(cid) {
    if (!cid || cid === 'none') return '';
    const c = this.data.condition(cid) || {}, parts = [];
    for (const ctl of this.data.conditionControls(cid)) {
      for (const k of ['battle_timing_0', 'battle_timing_1']) { const t = String(ctl[k] || ''); if (t && t !== 'TIMING_NONE') parts.push(humanize(t.replace('TIMING_', ''))); }
      for (const u of lst(ctl.link_cond_unit_id)) {
        const r = this.data.row('cond_unit', u) || {}, k = String(r.condition_unit || '');
        if (k) { const opts = lst(r.condition_unit_opt).filter(Boolean); parts.push(humanize(k.replace('CONDITION_', '')) + (opts.length ? ` [${opts.join(', ')}]` : '')); }
      }
      for (const u of lst(ctl.link_cond_card_id)) { const k = String((this.data.row('cond_card', u) || {}).condition_card || ''); if (k) parts.push(humanize(k.replace('CONDITION_', ''))); }
    }
    const n = num(c.stack_value, -1);
    if (parts.length && n > 1 && c.stack_type && c.stack_type !== 'STACK_NONE') parts[parts.length - 1] += ` (x${fmtNum(n)})`;
    return Array.from(new Set(parts)).join(', ');
  }
  fallback(csId, overrides = null, live = null) {
    if (!csId) return null;
    if (overrides?.[csId]) return { title: '', desc: markup(overrides[csId], this.data) };
    const cr = this.data.cs(csId) || {}, show = cr.show_link_cs_id;
    if (show && show !== 'none' && show !== csId) { const t = this.cs(show, { live }); if (t?.desc) return t; }
    const lines = [];
    for (const eid of lst(cr.link_skill_eff_id)) {
      const e = this.data.eff(eid); if (!e) continue;
      const kind = String(e.eff || '').replace('SKILL_EFF_', ''); if (!kind) continue;
      const sign = e.eff_value_math_sign || 'MATHSIGN_NONE', v = fmtNum(num(e.eff_value, 0));
      let val = (FB_SIGN[sign] || (sign !== 'MATHSIGN_NONE' ? '{v}' : '')).replace('{v}', v);
      if (FB_PCT_KINDS.has(kind) && (sign === 'MATHSIGN_ADD' || sign === 'MATHSIGN_SUBTRACT') && val) val += '%';
      let opts = lst(e.eff_opt).filter(Boolean), line;
      if (kind.startsWith('CS_SET_ADD')) line = `${lst(e.link_cs_id).map(c => this.csTitle(c)).join(', ') || 'status'} ${val}`.trim();
      else if (kind === 'DAMAGE_VALUE_ADD' && opts.includes('take')) { line = `Damage taken ${val}`; opts = opts.filter(o => o !== 'take'); }
      else line = `${FB_NAMES[kind] || humanize(kind)} ${val}`.trim();
      if (opts.length) line += ' (' + opts.map(o => FB_OPTS[o] || o.replace(/_/g, ' ')).join(', ') + ')';
      const cond = this._condText(e.eff_link_condition_id);
      if (cond) line += ` \u2014 when: ${cond}`;
      if (line) lines.push(line);
    }
    const srcs = this._sources(csId);
    if (!lines.length && !srcs.length) return null;
    const bits = [];
    if (lines.length) bits.push(lines.join('<br>'));
    if (srcs.length) bits.push('From: ' + srcs.join(', '));
    if (cr.term_type_1 === 'TERM_BATTLE') bits.push('Lasts the whole battle');
    bits.push('<span style="opacity:.6">The game has no description for this status; summary from its effects.</span>');
    return { title: '', desc: bits.join('<br>'), generated: true, name: srcs.length ? srcs[0].replace(/^(?:card|fragment set) /, '') : '' };
  }
  card(cardId, { raw = null, effIds = null, counts = null, csMods = null, talents = null, lbCsMap = null } = {}) {
    const hasMods = csMods && typeof csMods === 'object' && Object.keys(csMods).length > 0;
    const hasLb = lbCsMap && typeof lbCsMap === 'object' && Object.keys(lbCsMap).length > 0;
    const baseLive = (hasMods || hasLb)
      ? { ...(hasMods ? { csMods } : {}), ...(hasLb ? { lbCsMap } : {}) }
      : null;
    const cacheable = raw === null && effIds === null && counts === null;
    const ckey = cacheable
      ? `card|${cardId}|${hasMods ? _memoObjSig(csMods) : ''}|${hasLb ? _memoObjSig(lbCsMap) : ''}|${Array.isArray(talents) ? '[' + talents.join(',') + ']' : ''}`
      : null;
    if (ckey !== null && this._cache.has(ckey)) {
      const hit = this._cache.get(ckey);
      this._cache.delete(ckey);
      this._cache.set(ckey, hit);
      return hit;
    }
    const d = this.data, out = [], seen = new Set(), seenRowIds = new Set();
    const add = (t, srcRow = null) => {
      if (t && t.title && !seen.has(t.title)) { seen.add(t.title); out.push(t); }
      if (srcRow && srcRow.child_link_tooltip_id && srcRow.child_link_tooltip_id !== 'none') {
        for (const childId of lst(srcRow.child_link_tooltip_id)) {
          if (!childId || childId === 'none' || seenRowIds.has(childId)) continue;
          seenRowIds.add(childId);
          const cr = this.byId.get(childId);
          if (cr) add(this._rowTip(cr, null, false, baseLive), cr);
        }
      }
    };
    const row = d.card(cardId), rtxt = raw !== null ? raw : (d.cardDescRaw(cardId) || '');
    if (rtxt.includes('^')) {
      for (const m of rtxt.matchAll(/\^([A-Z0-9_]+)\^/g)) {
        const r = this.byId.get(m[1]);
        if (r) { if (r.id) seenRowIds.add(r.id); add(this._rowTip(r, null, false, baseLive), r); }
      }
    }
    if (rtxt.includes('$')) {
      for (const m of rtxt.matchAll(/\$([^$#]+?)(?:#(\d+))?\$/g)) {
        const r = this.byTitle.get(Tips._key(m[1]));
        if (r) { if (r.id) seenRowIds.add(r.id); add(this._rowTip(r, null, false, baseLive), r); }
      }
    }
    for (const tal of (Array.isArray(talents) ? talents : lst(row.talent))) {
      if (!tal || tal === 'TALENT_NONE') continue;
      let r = this.byId.get(tal), live = null;
      if (!r) {
        const bm = /^(TALENT_BIND)_(\d+)_(\d+)/.exec(tal);
        if (bm) { r = this.byId.get('TALENT_BIND'); if (r) live = { bind_count: Number(bm[2]), bind_max_count: Number(bm[3]) }; }
        else {
          const m = /^(.+?)_(\d+)$/.exec(tal);
          const cntKey = m ? (COUNTED_TALENTS[m[1]] || (m[1] === 'TALENT_CONNECT' ? 'connect_count' : null)) : null;
          const rN = (m && cntKey) ? this.byId.get(`${m[1]}_N`) : null;
          if (rN) { r = rN; live = { [cntKey]: Number(m[2]) }; }
          else {
            r = m ? this.byId.get(m[1]) : null;
            if (r && m[1] === 'TALENT_UNIQUE_TIPERA') live = { tipera_max_count: Number(m[2]), tipera_count: 0 };
            if (r && m[1] === 'TALENT_UNIQUE_OLGA') live = { olga_max_count: Number(m[2]), olga_count: 0 };
            if (r && m[1] === 'TALENT_COURSE') live = { course_no: Number(m[2]) };
          }
        }
      }
      if (r && counts && COUNTED_CARD_TIP_IDS.has(r.id)) live = { ...(live || {}), ...counts };
      if (r && baseLive) live = { ...baseLive, ...(live || {}) };
      if (r) { if (r.id) seenRowIds.add(r.id); add(this._rowTip(r, null, false, live), r); }
    }
    for (const eid of (effIds !== null ? effIds : lst(row.link_skill_eff_id))) {
      const e = d.eff(eid); if (!e) continue;
      const subs = [e];
      for (const i of [0, 1]) { const de = e[`during_eff_${i}_link_skill_eff_id`]; if (de && de !== 'none') { const sr = d.eff(de); if (sr) subs.push(sr); } }
      for (const s of subs) {
        for (const csId of lst(s.link_cs_id)) {
          let live = null;
          if (String(s.eff || '').startsWith('SKILL_EFF_CS_SET_ADD')) {
            let tv = num(s.eff_value, 0);
            const modMx = hasMods ? csMods[csId]?.max : null;
            const mx = modMx != null ? modMx : (d.cs(csId) || {}).overlay_value_max;
            if (mx != null && mx !== '' && mx !== 'MAX' && mx !== '-MAX') tv = Math.min(tv, num(mx, tv));
            if (tv >= 1) live = { tv };
          }
          if (baseLive) live = live ? { ...baseLive, ...live } : baseLive;
          const mappedId = hasLb ? lbCsMap[csId] : null;
          const srcRow = (mappedId ? this._tipRowForCs(mappedId) : null) || this._tipRowForCs(csId);
          if (srcRow?.id) seenRowIds.add(srcRow.id);
          add(this.cs(csId, { live }), srcRow);
        }
      }
    }
    if (ckey !== null) {
      if (this._cache.size >= 4096) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(ckey, out);
    }
    return out;
  }
}

const LIVE_NUM_TOKS = new Set([
  'tipera_count', 'tipera_max_count', 'olga_count', 'olga_max_count',
  'bind_count', 'bind_max_count', 'exhaust_count', 'remove_count',
  'recall_count', 'connect_count', 'cook_order', 'cook_total', 'course_no',
]);
const COUNTED_CARD_TIP_IDS = new Set([
  'TALENT_UNIQUE_TIPERA', 'TALENT_UNIQUE_OLGA', 'TALENT_BIND', 'TALENT_COOKING',
]);
const _objSigMemo = new WeakMap();
let _objSigSeq = 0;
function _memoObjSig(obj) {
  if (!obj || typeof obj !== 'object') return '';
  let id = _objSigMemo.get(obj);
  if (id === undefined) {
    id = String(++_objSigSeq);
    _objSigMemo.set(obj, id);
  }
  return id;
}
function _liveTipKey(lv) {
  let parts = '';
  for (const k in lv) {
    const v = lv[k];
    if (v === undefined) continue;
    if (k === 'csMods') parts += `|m:${_memoObjSig(v)}`;
    else if (k === 'lbCsMap') parts += `|l:${_memoObjSig(v)}`;
    else if (v === null || typeof v !== 'object') parts += `|${k}:${v}`;
    else parts += `|${k}:${JSON.stringify(v)}`;
  }
  return parts;
}
function _findCsEffMod(cmods, eid, cId = null) {
  if (!cmods || !eid) return null;
  if (cId && cmods[cId]?.eff && Object.prototype.hasOwnProperty.call(cmods[cId].eff, eid)) return cmods[cId].eff[eid];
  for (const k in cmods) {
    const em = cmods[k]?.eff;
    if (em && Object.prototype.hasOwnProperty.call(em, eid)) return em[eid];
  }
  return null;
}
