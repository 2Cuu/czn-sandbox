// Local in-worker API router and view decorator for CZN Sandbox.
// Handles all non-art, non-VM /api/* routes plus live VM view/card/pile decoration,
// live stat sheet rendering, status catalog, and battle spec extraction.

import { lst, num, intNum, cmpStr, round2 } from './catalog.mjs?v=0.5.2';
import {
  ascendFor, corruptionList, fragmentCatalog, fragmentPreset, gearList, levelLimits, partnerInfoList,
  limitAdds as potLimitAdds, maxPotentialLevels as potMaxLevels, potentialTree as potTree,
  fmtG,
} from './domain_core.mjs?v=0.5.2';
import { customMeta, stagePreview } from './stages.mjs?v=0.5.2';
import { challengeMenu, playableCombatants, simulationMenu, storyStages } from './roster.mjs?v=0.5.2';
import { cardArt, deckMotionsFromView, egoFrameFor, field as fieldScene, memberArt, monsterArt } from './scene.mjs?v=0.5.2';
import {
  applySparks, cardTalentEntries, describeCard, dishCourseNo, divineMeta, egoCommon, egoLabel, gameDataFor, godLabels,
  itemSeason, limitBreakCsChanges, markup, NO_BUFF_FX_CS, resolveSparkText, seasonsMeta,
  stripMarkup, tiperaDesc, Tips,
} from './describe.mjs?v=0.5.2';
import {
  analyzeDeckProfile, applyHpMaxPctFix, applyStatUps, B1_NODE, B1_TEAM, buildBattleSpec, builderInfo, buildMember,
  charName, deckCheck, epiphanyOptions, fitFragmentsToStats, makeCardObj, normalizeTeamSpec,
  outOfBattleSheet, ownCardBases, poolCards, presetSummary, recommendFragments, statNoteName, substatRankRolls,
} from './setup_spec.mjs?v=0.5.2';
import { DeckCodeError, fromCode, fromMetaDecksCode, isMetaDecksCode, toCode, toMetaDecksCode } from './deckcode.mjs?v=0.5.2';

const RAW_ID_RE = /^(?:cs[0-9]*_[a-z0-9_]+|eq_[a-z0-9_]+|ds[0-9]+_[a-z0-9_]+|c_[0-9]+_[a-z0-9_]+|p_[0-9]+_[a-z0-9_]+|[0-9]{4,5}_c[0-9]+_[a-z0-9_]+|set_[a-z0-9_]+|mem_[a-z0-9_]+|nb_[a-z0-9_]+|engr_[a-z0-9_]+|syn_[a-z0-9_]+|pot_[a-z0-9_]+|lbk_[a-z0-9_]+|add_r_spark_[a-z0-9_]+|skill_[a-z0-9_]+)$/i;
const INLINE_ID_RE = /\b(?:cs[0-9]*_[a-z0-9_]+|eq_[a-z0-9_]+|ds[0-9]+_[a-z0-9_]+|[0-9]{4,5}_c[0-9]+_[a-z0-9_]+|set_[a-z0-9_]+|mem_[a-z0-9_]+|engr_[a-z0-9_]+|syn_[a-z0-9_]+)\b/gi;

const RATE_MAP = {
  S_RED_DMG_RATE: 'red', S_GREEN_DMG_RATE: 'green', S_BLUE_DMG_RATE: 'blue',
  S_ORANGE_DMG_RATE: 'orange', S_PURPLE_DMG_RATE: 'purple',
  S_ADDI_ATK_DMG_RATE: 'addi', S_DOT_ATK_DMG_RATE: 'dot', S_WEAK_EGO_DMG_RATE: 'weak_ego',
};
const RATE_LABELS = {
  S_ADDI_ATK_DMG_RATE: 'Extra attack damage',
  S_DOT_ATK_DMG_RATE: 'DoT damage',
  S_WEAK_EGO_DMG_RATE: 'Weakness damage',
};
const r2 = x => round2(num(x));

function isRawId(val, cid = '') {
  if (!val) return true;
  const sv = String(val).trim();
  if (!sv || sv.toLowerCase() === 'none' || sv.toLowerCase() === 'null' || sv.toLowerCase() === 'cs_none') return true;
  if (cid && sv === cid) return true;
  if (sv.includes('@')) return true;
  return RAW_ID_RE.test(sv);
}

function cleanPartLabel(src) {
  const sv = String(src || '').trim();
  if (sv === 'char_combatant base') return 'Base';
  let m = /^combatant_level\s+(\d+)\.\.(\d+)$/.exec(sv);
  if (m) return `Level (${m[1]}\u2013${m[2]})`;
  m = /^combatant_ascend\s+(\d+)\.\.(\d+)$/.exec(sv);
  if (m) return `Ascension (${m[1]}\u2013${m[2]})`;
  m = /^friendship\s+(\d+)\.\.(\d+)$/.exec(sv);
  if (m) return `Friendship (${m[1]}\u2013${m[2]})`;
  if (sv.startsWith('partner ')) return 'Partner \u00b7 ' + sv.slice(8);
  if (sv === 'fragments') return 'Memory Fragments';
  if (sv === 'equipment') return 'Equipment';
  return sv;
}

function starterTeamFor(cat) {
  return B1_TEAM.map(m => {
    const out = structuredClone(m);
    try {
      const pot = potMaxLevels(cat, out.char_id, ascendFor(cat, out.char_id, out.level || 60));
      if (pot && Object.keys(pot).length) out.potential = pot;
    } catch (_) {}
    return out;
  });
}

export class LabApi {
  constructor(cat) {
    this.cat = cat;
    this.data = gameDataFor(cat);
    this.tips = new Tips(this.data);
    this.config = {
      node: B1_NODE,
      team: starterTeamFor(cat),
      seed: 1,
      dummy: false,
      crit_mode: 'random',
      stress: true,
      rage: false,
      preset: false,
      immortal: false,
      start_picks: [],
    };
    this.meta = null;
    this.lastSpec = null;
    this.error = null;
    this._metaCache = null;
    this._customCache = null;
    this._previewCache = new Map();
    this._gearCache = null;
    this._seasonsCache = null;
    this._sceneCache = new Map();
    this._icons = new Map();
    this._csSysFx = null;
    this._csFxMeta = new Map();
    this._charCsRes = null;
    this._charCsIconMap = null;
    this._cardArt = new Map();
    this._csFallback = null;
    this._statusCatalog = null;
    this._csMods = null;
    this._csModsKey = '';
    this._lbCsMap = null;
    this._lbCsMapKey = '';
    this._viewCache = this._newViewCache();
  }

  _newViewCache() {
    return { cards: new Map(), csTip: new Map(), csLbl: new Map(), icons: new Map(), art: new Map() };
  }

  setConfig(body = {}) {
    const prev = this.config;
    const next = {
      node: body.node || prev.node || B1_NODE,
      team: normalizeTeamSpec(Array.isArray(body.team) && body.team.length ? body.team : (prev.team || B1_TEAM)),
      seed: body.seed !== undefined && body.seed !== null ? body.seed : (prev.seed ?? 1),
      dummy: body.dummy !== undefined ? Boolean(body.dummy) : false,
      crit_mode: body.crit_mode || prev.crit_mode || 'random',
      stress: body.stress !== undefined ? Boolean(body.stress) : (prev.stress ?? true),
      rage: body.rage !== undefined ? Boolean(body.rage) : false,
      preset: body.preset !== undefined ? Boolean(body.preset) : false,
      immortal: body.immortal !== undefined ? Boolean(body.immortal) : false,
      start_picks: Array.isArray(body.start_picks) ? body.start_picks : [],
    };
    this.config = next;
    this.error = null;
    return next;
  }

  extractSpec(cfgOverride = null, substat = null, { commit = undefined } = {}) {
    const cfg = cfgOverride && typeof cfgOverride === 'object'
      ? {
          ...this.config,
          ...cfgOverride,
          ...(cfgOverride.team != null && !('preset' in cfgOverride) ? { preset: false } : {}),
          team: normalizeTeamSpec(cfgOverride.team || this.config.team),
        }
      : this.config;
    const res = buildBattleSpec(this.cat, cfg, { substat });
    if (commit === true || (commit === undefined && !cfgOverride && !substat)) {
      this.meta = res.meta;
      this.lastSpec = res.spec;
      this._csMods = null;
      this._csModsKey = '';
      const lbMap = limitBreakCsChanges(this.cat, res.meta?.members || []);
      this._lbCsMap = Object.keys(lbMap).length ? lbMap : null;
      this._lbCsMapKey = this._lbCsMap ? JSON.stringify(this._lbCsMap) : '';
      this._viewCache = this._newViewCache();
    }
    return res.spec;
  }

  _cardArtFor(cardId, ownerCharId) {
    const ego = ownerCharId ? egoFrameFor(this.cat, ownerCharId) : null;
    const k = `${cardId}|${ego || ''}`;
    if (!this._cardArt.has(k)) {
      try { this._cardArt.set(k, cardArt(this.cat, cardId, ego)); }
      catch (_) { this._cardArt.set(k, null); }
    }
    return this._cardArt.get(k);
  }

  _withArt(cid, ...lists) {
    for (const arr of lists) {
      for (const c of arr || []) {
        if (c && typeof c === 'object' && c.id) {
          c.art = this._cardArtFor(c.id, cid) || {};
          if (Array.isArray(c.variants)) {
            for (const vr of c.variants) {
              if (vr && typeof vr === 'object' && vr.id) vr.art = this._cardArtFor(vr.id, cid) || {};
            }
          }
        }
      }
    }
  }

  _sysFxEntry(row) {
    if (!row) return null;
    const fx = row.effect_name || '';
    if (!fx || fx === 'none') return null;
    const fxIn = row.effect_name_in || '';
    return {
      id: row.id || '', effect_type: row.effect_type || 'NORMAL',
      effect_name: fx, effect_name_in: (fxIn && fxIn !== 'none') ? fxIn : null,
      play_type: row.play_type || 'LOOP_TYPE_ONCE', attach_type: row.attach_type || 'ATTACH',
      bone_name: row.bone_name || 'root', effect_target: row.effect_target || 'SELF',
      is_unique: (row.is_unique || 'YES') !== 'NO',
      ui_name: (row.ui_name && row.ui_name !== 'none') ? row.ui_name : null,
      grade_follow: (row.monster_scale_grade_follow_flag || 'NO') === 'YES',
      screen_eff: (row.screen_eff_set_name && row.screen_eff_set_name !== 'none') ? row.screen_eff_set_name : null,
      end_delay: num(row.effect_end_delay, 0),
      in_scale_rate: num(row.effect_in_scale_rate, 1),
    };
  }

  _sysFxMap() {
    if (this._csSysFx) return this._csSysFx;
    const m = new Map();
    for (const row of this.cat.rows('battle_system_effect')) {
      if (row.object_type !== 'OBJECT_TYPE_CS') continue;
      if ((row.effect_name || '') === 'curse_impact') continue;
      const links = lst(row.object_multiple_link).filter(x => x && x !== 'none');
      if (!links.length) continue;
      const entry = this._sysFxEntry(row);
      if (!entry) continue;
      for (const cid of links) if (!m.has(cid)) m.set(cid, entry);
    }
    return (this._csSysFx = m);
  }

  _sysFxById() {
    if (this._bseById) return this._bseById;
    const m = new Map();
    for (const row of this.cat.rows('battle_system_effect')) {
      if (!row?.id) continue;
      const entry = this._sysFxEntry(row);
      if (entry && !m.has(row.id)) m.set(row.id, entry);
    }
    return (this._bseById = m);
  }

  statusFxMeta(csId) {
    if (this._csFxMeta.has(csId)) return this._csFxMeta.get(csId);
    const r = csId ? (this.cat.row('cs', csId) || {}) : {};
    const st = r.show_type || 'SHOW_TYPE_ICON', bt = r.cs_buff_type || '';
    const aura = r.loop_aura_eff || '';
    const meta = {
      show_type: st, buff_type: bt,
      sys_fx: csId ? (this._sysFxMap().get(csId) || null) : null,
      loop_aura: (aura && aura !== 'none') ? aura : null,
      no_buff_fx: NO_BUFF_FX_CS.has(csId),
      log_hidden: st === 'SHOW_TYPE_NONE' || st === 'SHOW_TYPE_OUTLINE' || st === 'SHOW_TYPE_ICON_NOT_LOG',
    };
    this._csFxMeta.set(csId, meta);
    return meta;
  }

  _charCsResources() {
    if (this._charCsRes) return this._charCsRes;
    const out = new Map(), byCs = new Map(), uiLimits = new Map(), seen = new Set();
    try {
      for (const r of this.cat.rows('char_cs_resource@init_unique_ui')) {
        const rid = String(r.id || ''), opt1 = String(r.opt_1 || '').replace(/[\[\]\s]/g, '');
        if (opt1) { const n = Number(opt1.split(',')[0]); if (Number.isFinite(n)) uiLimits.set(rid, Math.trunc(n)); }
      }
      for (const r of this.cat.rows('char_cs_resource@char_cs_resource')) {
        const rid = String(r.id || ''), cid = rid.split('_', 1)[0], csId = String(r.link_cs_id || '');
        if (!cid || !csId || csId === 'none') continue;
        const iconRaw = String(r.icon || '');
        const ext = String(r.icon_extend || '').replace(/[\[\]]/g, '').split(',').map(x => x.trim()).filter(Boolean);
        const iconName = iconRaw.includes('{0}') ? iconRaw.replaceAll('{0}', ext[0] || 'on') : iconRaw;
        const iconPath = (iconName && iconName !== 'none') ? `char_uniq/${iconName}.sct` : '';
        if (iconPath && !byCs.has(csId)) byCs.set(csId, iconPath);
        const sk = `${cid}|${csId}`;
        if (seen.has(sk)) continue;
        seen.add(sk);
        let mx = intNum(r.show_icon_max, 1) || 1;
        const limId = String(r.link_init_unique_ui_id || '');
        if (uiLimits.has(limId)) mx = Math.max(mx, uiLimits.get(limId));
        let arr = out.get(cid); if (!arr) { arr = []; out.set(cid, arr); }
        arr.push({ id: rid, cs_id: csId, max: mx, show_icon_type: String(r.show_icon_type || ''), icon: iconName, icon_path: iconPath, icon_extend: ext });
      }
    } catch (_) {}
    this._charCsRes = out;
    this._charCsIconMap = byCs;
    return out;
  }

  statusIcon(csId) {
    if (this._icons.has(csId)) return this._icons.get(csId);
    const r = csId ? (this.cat.row('cs', csId) || {}) : {};
    const icon = r.icon || '';
    let path = (icon && icon !== 'none') ? `buff/${icon}.sct` : null;
    if (path && !this.cat.exists(path)) path = null;
    if (!path && csId) {
      this._charCsResources();
      const ri = this._charCsIconMap?.get(csId);
      if (ri && this.cat.exists(ri)) path = ri;
    }
    const bt = r.cs_buff_type || '', meta = this.statusFxMeta(csId);
    const out = { icon: path, debuff: bt !== 'CS_BUFF_DEBUFF' && bt.includes('DEBUFF'), shown: meta.show_type.startsWith('SHOW_TYPE_ICON') };
    if (meta.sys_fx) out.sys_fx = meta.sys_fx;
    if (meta.loop_aura) out.loop_aura = meta.loop_aura;
    this._icons.set(csId, out);
    return out;
  }

  _buildCsFallbackMap() {
    if (this._csFallback) return this._csFallback;
    const fmap = new Map(), eqPrefix = new Map(), charNames = new Map();
    const d = this.data, cat = this.cat;
    const t = tk => {
      if (!tk || String(tk).toLowerCase() === 'none' || String(tk).toLowerCase() === 'null') return '';
      const v = stripMarkup(d.text(tk) || '');
      return isRawId(v, String(tk)) ? '' : v;
    };
    const pl = v => lst(v).filter(x => x && x.toLowerCase() !== 'none' && x.toLowerCase() !== 'cs_none');
    for (const r of cat.rows('rank_buff_eff@rank_buff_eff')) {
      for (const cid of pl(r.link_cs_id)) {
        const lbl = t(`rank_buff_eff@cs_desc@${cid}`) || t(r.desc) || t(r.name);
        if (lbl && !fmap.has(cid)) fmap.set(cid, lbl);
      }
    }
    for (const tn of cat.tableNames('relic')) {
      if (tn.includes('@nb_eff')) continue;
      for (const r of cat.rows(tn)) {
        const nm = t(r.name) || t(r.title); if (!nm) continue;
        for (const fld of ['link_cs_id', 'equip_link_cs_id', 'cs_id', 'battle_start_link_cs_id']) {
          for (const cid of pl(r[fld])) if (!fmap.has(cid)) fmap.set(cid, nm);
        }
      }
    }
    for (const r of cat.rows('relic')) { const nm = t(r.name); if (r.id && nm && !eqPrefix.has(String(r.id))) eqPrefix.set(String(r.id), nm); }
    for (const r of cat.rows('piece_set_option')) {
      const nm = t(r.name); if (!nm) continue;
      for (const n of [2, 4, 6]) {
        if (r[`set${n}_type`] !== 'SET_TYPE_CS') continue;
        for (const cid of pl(r[`set${n}_option_multiple_link`])) if (!fmap.has(cid)) fmap.set(cid, `${nm} (set)`);
      }
    }
    for (const r of cat.rows('char_base')) { const nm = t(r.name); if (r.id && nm) charNames.set(String(r.id), nm); }
    const lbGroupToChar = new Map();
    for (const r of cat.rows('char_combatant')) {
      if (r.id && r.link_combatant_limit_break_group) lbGroupToChar.set(String(r.link_combatant_limit_break_group), String(r.id));
    }
    for (const r of cat.rows('combatant_limit_break')) {
      const chId = lbGroupToChar.get(String(r.group || '')) || String(r.link_combatant_id || r.combatant_id || '');
      const lvl = String(r.break_level ?? r.limit_break_level ?? r.level ?? '');
      const cnm = charNames.get(chId);
      if (cnm && lvl && lvl !== '0') for (const cid of pl(r.link_cs_id)) if (!fmap.has(cid)) fmap.set(cid, `${cnm} E${lvl} passive`);
    }
    return (this._csFallback = { fmap, eqPrefix, charNames });
  }

  _csProgress(csId, st, slotNames, partyStatuses) {
    const cr = this.data.cs(csId);
    if (!cr?.link_tooltip_id || cr.link_tooltip_id === 'none') return null;
    const tr = this.tips.byId?.get(cr.link_tooltip_id);
    if (!tr) return null;
    const raw = (tr.desc_battle && tr.desc_battle !== 'none') ? (this.data.text(tr.desc_battle) || '') : '';
    const hasCount = raw.includes('#condition_stack_0#');
    const hasParts = raw.includes('<stack_cond_card0_');
    if (!hasCount && !hasParts) return null;
    const effIds = lst(cr.link_skill_eff_id);
    const e0 = effIds.length ? this.data.eff(effIds[0]) : null;
    const cdId = e0?.eff_link_condition_id;
    const cd = (cdId && cdId !== 'none') ? this.data.condition(cdId) : null;
    if (!cd) return null;
    const ctrls = this.data.conditionControls(cd.link_condition_control_key || cd.id) || [];
    const ccIds = ctrls.flatMap(ct => lst(ct.link_cond_card_id)).filter(x => x && x !== 'none');
    const getCc = id => this.cat.row('cond_card', id);
    let paused = false;
    for (const ccId of ccIds) {
      const cc = getCc(ccId);
      for (const opt of lst(cc?.condition_card_check_opt_multiple_link)) {
        const m = /^([A-Za-z0-9_]+):(LE|LT)(\d+)$/.exec(opt);
        if (!m) continue;
        const ps = partyStatuses.find(x => x && x.cs_id === m[1]);
        const cur = Number(ps?.value || 0), lim = Number(m[3]);
        if (m[2] === 'LE' ? cur > lim : cur >= lim) { paused = true; break; }
      }
      if (paused) break;
    }
    if (hasParts && ccIds.length > 1) {
      const doneSet = new Set(Array.isArray(st.cond_done) ? st.cond_done : []);
      const parts = ccIds.map((ccId, j) => {
        const cc = getCc(ccId) || {};
        const opts = lst(cc.condition_card_opt);
        const cm = opts.map(o => /^char_(\d+)$/.exec(o)).find(Boolean);
        let label = '';
        if (cm) {
          const si = Number(cm[1]) - 1;
          label = (slotNames && slotNames[si]) ? slotNames[si] : `Combatant ${cm[1]}`;
        } else {
          const mn = Number(cc.condition_card_min_cost), mx = Number(cc.condition_card_max_cost);
          if (Number.isFinite(mn) && Number.isFinite(mx) && mn === mx && mn >= 0) label = `${mn}-Cost`;
          else label = `Part ${j + 1}`;
        }
        return { label, done: doneSet.has(`0_${j}`) };
      });
      return [{ parts, paused }];
    }
    if (hasCount) {
      const need = Math.max(1, num(cd.stack_value, 0));
      const rem = (st.cond_stacks && Object.prototype.hasOwnProperty.call(st.cond_stacks, 't_0'))
        ? num(st.cond_stacks.t_0, need) : need;
      const count = Math.max(0, Math.min(need, need - rem));
      return [{ count, need, paused }];
    }
    return null;
  }

  _setCsMods(raw) {
    const has = raw && typeof raw === 'object' && Object.keys(raw).length > 0;
    this._csMods = has ? raw : null;
    this._csModsKey = has ? JSON.stringify(raw) : '';
  }

  _cachedCsTip(csId, isMon, tv, ownChar, slotNames = null, condStacks = null, condDone = null) {
    const mKey = (!isMon && this._csModsKey) ? this._csModsKey : '';
    const lbKey = (!isMon && this._lbCsMapKey) ? this._lbCsMapKey : '';
    const csKey = condStacks ? JSON.stringify(condStacks) : '';
    const cdKey = Array.isArray(condDone) && condDone.length ? condDone.join(',') : '';
    const ck = `${csId}|${isMon ? 1 : 0}|${tv ?? ''}|${ownChar || ''}|${slotNames ? slotNames.join(',') : ''}|${mKey}|${lbKey}|${csKey}|${cdKey}`;
    const c = this._viewCache.csTip;
    if (c.has(ck)) return c.get(ck);
    const live = {};
    if (tv !== null && tv !== undefined) live.tv = tv;
    if (ownChar) { live.own_char = ownChar; live.own_caster = ownChar; }
    if (slotNames?.length) live.char_names = slotNames;
    if (!isMon && this._csMods) live.csMods = this._csMods;
    if (!isMon && this._lbCsMap) live.lbCsMap = this._lbCsMap;
    if (condStacks) live.cond_stacks = condStacks;
    if (Array.isArray(condDone) && condDone.length) live.cond_done = condDone;
    let tp = null;
    try { tp = this.tips.cs(csId, { monster: isMon, live: Object.keys(live).length ? live : null }); } catch (_) {}
    if (!tp || !tp.desc) {
      try {
        const fb = this.tips.fallback(csId, this.meta?.csDescOverrides || null, Object.keys(live).length ? live : null);
        if (fb) tp = tp ? { ...tp, desc: fb.desc, generated: fb.generated } : fb;
      } catch (_) {}
    }
    if (c.size > 4096) c.clear();
    c.set(ck, tp);
    return tp;
  }

  _prettyCsName(cid, rawName = '', { isMon = false, val = 1, hName = null, slotNames = null } = {}) {
    cid = String(cid || '').trim();
    if (!cid) return stripMarkup(rawName);
    const meta = this.meta;
    const members = meta?.members || [];
    if (hName) {
      const holder = members.find(u => u && u.name === hName);
      if (holder) {
        const gl = holder._gear_labels?.[cid];
        if (gl && !isRawId(gl, cid)) return stripMarkup(`${gl} (${holder.name})`);
        const pl = holder._partner_labels?.[cid];
        if (pl && !isRawId(pl, cid)) return stripMarkup(`${pl} (partner of ${holder.name})`);
        const el = holder._ego_labels?.[cid];
        if (el) return `${holder.name} E${el} passive`;
      }
    }
    const ov = meta?.csLabelOverrides?.[cid];
    if (ov && !isRawId(ov, cid)) return stripMarkup(ov);
    for (const u of members) {
      const gl = u._gear_labels?.[cid]; if (gl && !isRawId(gl, cid)) return stripMarkup(`${gl} (${u.name})`);
      const pl = u._partner_labels?.[cid]; if (pl && !isRawId(pl, cid)) return stripMarkup(`${pl} (partner of ${u.name})`);
      const el = u._ego_labels?.[cid]; if (el) return `${u.name} E${el} passive`;
    }
    if (cid === 'cs00_0268') return 'Bonus Attack Damage';
    if (cid === 'cs06_0113') return 'Khalipe E2 counter';
    const tl = stripMarkup(this.tips.csTitle(cid, isMon ? null : this._lbCsMap) || '');
    if (tl && !isRawId(tl, cid)) return tl;
    const tp = this._cachedCsTip(cid, isMon, val, hName, slotNames);
    const tl2 = stripMarkup(tp?.title || tp?.name || '');
    if (tl2 && !isRawId(tl2, cid)) return tl2;
    const rn = stripMarkup(rawName);
    if (rn && !isRawId(rn, cid)) return rn;
    const crow = this.data.cs(cid) || {}, bn = stripMarkup(this.data.text(crow.name) || '');
    if (bn && !isRawId(bn, cid)) return bn;
    const { fmap, eqPrefix, charNames } = this._buildCsFallbackMap();
    if (fmap.has(cid)) return fmap.get(cid);
    if (cid.startsWith('eq_')) { const beq = cid.replace(/_\d+$/, ''); if (eqPrefix.has(beq)) return eqPrefix.get(beq); }
    let m = /^(\d{4,5})_c\d+_/.exec(cid);
    if (m && charNames.has(m[1])) return `${charNames.get(m[1])} passive`;
    m = /^cs_(\d{4,5})_/.exec(cid);
    if (m && charNames.has(m[1])) return `${charNames.get(m[1])} passive`;
    const rt = stripMarkup(this.data.text(`rank_buff_eff@cs_desc@${cid}`) || '');
    if (rt && !isRawId(rt, cid)) { fmap.set(cid, rt); return rt; }
    if (cid.startsWith('ds') && cid.includes('_mem_')) {
      if (cid.includes('_atk_')) return 'Etched Memory: Attack';
      if (cid.includes('_def_')) return 'Etched Memory: Defense';
      if (cid.includes('_bns_')) return 'Etched Memory Bonus';
      if (cid.includes('_trg_')) return 'Etched Memory';
      if (cid.includes('_prg_')) return 'Etched Memory Tracker';
    }
    return cid;
  }


  _liveDynKey(cid, ownerUid, liveCtx) {
    if (!liveCtx || !cid) return '';
    let flags = this._dynFlags?.get(cid);
    if (flags === undefined) {
      if (!this._dynFlags) this._dynFlags = new Map();
      const raw = String(this.data.cardDescRaw(cid, { outgame: false }) || '');
      const csIds = [];
      const re = /#cs_tv_(?!max_)([^#]+)#/g;
      let m;
      while ((m = re.exec(raw)) !== null) if (!csIds.includes(m[1])) csIds.push(m[1]);
      flags = {
        csIds,
        xval: raw.includes('#xvalue#'),
        hConn: raw.includes('#hand_connect_count#'),
        hExc: raw.includes('#hand_count_except_char#'),
      };
      this._dynFlags.set(cid, flags);
    }
    if (!flags.csIds.length && !flags.xval && !flags.hConn && !flags.hExc) return '';
    const parts = [];
    if (flags.csIds.length) {
      const mst = liveCtx.memberStatuses?.get(ownerUid) || [];
      const pst = liveCtx.partyStatuses || [];
      for (const id of flags.csIds) {
        let sum = 0;
        for (const st of mst) if (st.cs_id === id) sum += Number(st.value || 0);
        for (const st of pst) if (st.cs_id === id) sum += Number(st.value || 0);
        parts.push(`${id}=${sum}`);
      }
    }
    if (flags.xval) parts.push(`ap=${liveCtx.ap ?? ''}`);
    if (flags.hConn || flags.hExc) {
      const hList = liveCtx.hand || [];
      let hc = 0, he = 0;
      for (const c of hList) {
        const t = c.talents || [];
        if (t.includes('TALENT_UNINTERACTIBLE')) continue;
        if (flags.hConn && t.some(x => x === 'TALENT_CONNECT' || x.startsWith('TALENT_CONNECT_'))) hc++;
        if (flags.hExc && c.owner !== ownerUid) he++;
      }
      parts.push(`h=${hc}/${he}`);
    }
    return parts.join(';');
  }

  decorateCard(h, liveCtx = null) {
    if (!h || typeof h !== 'object') return h;
    const cid = h.card_id;
    const owner = h.owner ? this.meta?.membersByUid?.get(h.owner) : this.meta?.members?.[0];
    const cleanTal = a => Array.isArray(a) ? a.filter(t => typeof t === 'string' && t && t !== 'TALENT_NONE' && t !== 'NONE') : a;
    if (cid && owner) {
      const sparks = (h.sparks || []).map(String).filter(x => x && x.toLowerCase() !== 'none');
      const ldSparks = (h.ld_origin_sparks || []).map(String).filter(x => x && x.toLowerCase() !== 'none');
      const bMax = Math.max(0, intNum(h.bind_max, 0));
      const bCnt = bMax > 0 ? Math.min(bMax, Math.max(1, intNum(h.bind, 1))) : 0;
      const isLnk = Boolean(h.linked);
      const effIds = Array.isArray(h.eff_ids) && h.eff_ids.length ? h.eff_ids.map(String) : null;
      const disIdx = Array.isArray(h.disabled_idx) && h.disabled_idx.length ? h.disabled_idx.map(Number) : null;
      const tipInfo = (h.tipera && typeof h.tipera === 'object') ? h.tipera : null;
      const tipKey = tipInfo ? `${tipInfo.count ?? 0}/${tipInfo.max ?? 0}:${JSON.stringify(tipInfo.boost || {})}` : '';
      const olgaInfo = (h.olga && typeof h.olga === 'object') ? h.olga : null;
      const olgaKey = olgaInfo ? `${olgaInfo.count ?? 0}/${olgaInfo.max ?? 0}` : '';
      const cookInfo = (h.cook && typeof h.cook === 'object') ? h.cook : null;
      const cookKey = cookInfo ? `${cookInfo.order ?? 0}/${cookInfo.total ?? 0}` : '';
      const vaKey = h.value_adds ? JSON.stringify(h.value_adds) : '';
      const caKey = h.count_adds ? JSON.stringify(h.count_adds) : '';
      const csStkKey = h.cond_stacks ? JSON.stringify(h.cond_stacks) : '';
      const cStKey = Array.isArray(h.statuses) && h.statuses.length ? h.statuses.map(x => `${x.cs_id}=${x.value}`).join(',') : '';
      const leKey = h.live_effs ? JSON.stringify(h.live_effs) : '';
      const lvKey = h.live_vals ? JSON.stringify(h.live_vals) : '';
      const liveTals = Array.isArray(h.talents) ? cleanTal(h.talents) : null;
      const extraTals = Array.isArray(h.extra_talents) ? cleanTal(h.extra_talents) : [];
      const talKey = liveTals ? liveTals.join(',') : '';
      const extraTalKey = extraTals.length ? extraTals.join(',') : '';
      const cntKey = `${h.exhaust_count ?? ''}/${h.remove_count ?? ''}/${h.recall_count ?? ''}`;
      const dynKey = this._liveDynKey(cid, owner.uid, liveCtx);
      const ck = `${cid}|${owner.uid}|${sparks.join(',')}|${ldSparks.join(',')}|${bCnt}|${bMax}|${isLnk ? 1 : 0}|${effIds ? effIds.join(',') : ''}|${disIdx ? disIdx.join(',') : ''}|${tipKey}|${olgaKey}|${cookKey}|${vaKey}|${caKey}|${csStkKey}|${cStKey}|${leKey}|${lvKey}|${talKey}|${extraTalKey}|${cntKey}|${dynKey}|${this._csModsKey || ''}|${this._lbCsMapKey || ''}`;
      const buildProtoCard = (liveEffsOverride = null) => {
        const pc = makeCardObj(this.data, 0, cid, owner.uid);
        if (bMax > 0) { pc.bind = bCnt; pc.bind_max = bMax; }
        if (effIds) pc.eff_ids = effIds.slice();
        if (disIdx) pc.disabled_idx = new Set(disIdx);
        if (tipInfo) pc.tipera = tipInfo;
        if (olgaInfo) pc.olga = olgaInfo;
        if (h.value_adds && typeof h.value_adds === 'object') pc.value_adds = { ...h.value_adds };
        if (h.count_adds && typeof h.count_adds === 'object') pc.count_adds = { ...h.count_adds };
        if (h.cond_stacks && typeof h.cond_stacks === 'object') pc.cond_stacks = { ...h.cond_stacks };
        if (liveEffsOverride) pc.live_effs = liveEffsOverride;
        else if (h.live_effs && typeof h.live_effs === 'object') pc.live_effs = { ...h.live_effs };
        if (h.live_vals && typeof h.live_vals === 'object') pc.live_vals = { ...h.live_vals };
        if (Array.isArray(h.statuses) && h.statuses.length) pc.statuses = h.statuses.map(x => ({ ...x }));
        if (sparks.length) applySparks(this.data, pc, sparks);
        if (liveTals) pc.talents = liveTals.slice();
        if (extraTals.length) pc.extra_talents = extraTals.slice();
        if (h.exhaust_count != null) pc.exhaust_count = h.exhaust_count;
        if (h.remove_count != null) pc.remove_count = h.remove_count;
        if (h.recall_count != null) pc.recall_count = h.recall_count;
        return pc;
      };
      const describeLive = (pc, ownerWithLive) => describeCard({
        data: this.data,
        member: ownerWithLive,
        csMods: this._csMods || null,
        partyStatuses: liveCtx?.partyStatuses || null,
        hand: liveCtx?.hand || null,
        ap: liveCtx?.ap,
      }, pc, { live: true });
      if (this._viewCache.cards.size > 4096) this._viewCache.cards.clear();
      let proto = this._viewCache.cards.get(ck);
      if (proto === undefined) {
        try {
          const pc = buildProtoCard();
          const cr = this.data.card(cid);
          const cardEgo = (cr.link_ego_type_id && cr.link_ego_type_id !== 'none') ? cr.link_ego_type_id : owner.ego;
          const liveMst = liveCtx?.memberStatuses?.get(owner.uid);
          const ownerWithLive = liveMst ? { ...owner, statuses: liveMst } : owner;
          let desc = '';
          try {
            desc = describeLive(pc, ownerWithLive);
          }
          catch (ex) { desc = `(text error: ${ex?.message || ex})`; }
          const counts = (bMax > 0 || tipInfo || olgaInfo || cookInfo) ? {
            ...(bMax > 0 ? { bind_count: bCnt, bind_max_count: bMax } : {}),
            ...(tipInfo ? { tipera_count: intNum(tipInfo.count, 0), tipera_max_count: intNum(tipInfo.max, 0) } : {}),
            ...(olgaInfo ? { olga_count: intNum(olgaInfo.count, 0), olga_max_count: intNum(olgaInfo.max, 0) } : {}),
            ...(cookInfo ? { cook_order: intNum(cookInfo.order, 1), cook_total: intNum(cookInfo.total, 1) } : {}),
          } : null;
          const rawTip = (effIds || disIdx) ? tiperaDesc(this.data, pc) : null;
          const csMods = this._csMods || null;
          const lbCsMap = this._lbCsMap || null;
          let tipsList = [];
          try { tipsList = this.tips.card(cid, rawTip != null ? { raw: rawTip, counts, csMods, talents: liveTals, lbCsMap } : { counts, csMods, talents: liveTals, lbCsMap }).slice(); } catch (_) {}
          const allSp = [...sparks, ...ldSparks.filter(x => !sparks.includes(x))];
          if (allSp.length) {
            const seen = new Set(tipsList.map(t => String(t?.title || '').trim().toLowerCase()));
            for (const sid of allSp) {
              const sraw = resolveSparkText(this.data, sid);
              if (sraw.includes('$') || sraw.includes('^')) {
                for (const tp of this.tips.card(cid, { raw: sraw, lbCsMap }) || []) {
                  const tt = String(tp?.title || '').trim().toLowerCase();
                  if (tt && !seen.has(tt)) { seen.add(tt); tipsList.push(tp); }
                }
              }
            }
          }
          if (isLnk) {
            const seen = new Set(tipsList.map(t => String(t?.title || '').trim().toLowerCase()));
            if (!seen.has('linked')) {
              for (const tp of this.tips.card(cid, { raw: '$Linked$', lbCsMap }) || []) {
                const tt = String(tp?.title || '').trim().toLowerCase();
                if (tt && !seen.has(tt)) { seen.add(tt); tipsList.push(tp); }
              }
            }
          }
          const divMeta = divineMeta(this.data, sparks);
          const ldDiv = (ldSparks.length && !divMeta) ? divineMeta(this.data, ldSparks) : null;
          const talentTags = cardTalentEntries(this.data, pc, { live: true });
          proto = {
            _name_fb: this.data.cardName(cid),
            ego_c: egoCommon(cardEgo),
            desc, owner_name: owner.name || owner.uid,
            art: this._cardArtFor(cid, owner.char_id),
            tips: tipsList,
            talent_tags: talentTags,
            course_no: dishCourseNo(liveTals || lst(cr.talent)),
            divine: divMeta || null,
            ld_divine: ldDiv || null,
          };
        } catch (_) { proto = false; }
        this._viewCache.cards.set(ck, proto);
      }
      if (proto) {
        if (!h.name || h.name === cid || h.name === 'none' || h.name === 'None') h.name = proto._name_fb;
        h.ego_c = proto.ego_c; h.desc = proto.desc; h.owner_name = proto.owner_name;
        h.art = proto.art; h.tips = proto.tips;
        h.talent_tags = proto.talent_tags;
        if (proto.course_no != null) h.course_no = proto.course_no; else delete h.course_no;
        if (proto.divine) h.divine = proto.divine; else delete h.divine;
        if (proto.ld_divine) h.ld_divine = proto.ld_divine; else delete h.ld_divine;
        if (h.live_effs_by_target && typeof h.live_effs_by_target === 'object') {
          const dbt = {};
          let anyDiff = false;
          const liveMst = liveCtx?.memberStatuses?.get(owner.uid);
          const ownerWithLive = liveMst ? { ...owner, statuses: liveMst } : owner;
          for (const [mUid, tEffs] of Object.entries(h.live_effs_by_target)) {
            if (!tEffs || typeof tEffs !== 'object') continue;
            const merged = h.live_effs ? { ...h.live_effs, ...tEffs } : { ...tEffs };
            const tck = `td|${ck}|${JSON.stringify(merged)}`;
            let tdesc = this._viewCache.cards.get(tck);
            if (tdesc === undefined) {
              try {
                tdesc = describeLive(buildProtoCard(merged), ownerWithLive);
              } catch (_) { tdesc = ''; }
              this._viewCache.cards.set(tck, tdesc);
            }
            if (tdesc && tdesc !== h.desc) { dbt[mUid] = tdesc; anyDiff = true; }
          }
          if (anyDiff) h.desc_by_target = dbt; else delete h.desc_by_target;
        } else {
          delete h.desc_by_target;
        }
        if (Array.isArray(h.talents)) h.talents = cleanTal(h.talents);
        if (Array.isArray(h.extra_talents)) h.extra_talents = cleanTal(h.extra_talents);
        for (const st of h.statuses || []) {
          const csId = st.cs_id;
          Object.assign(st, this.statusIcon(csId));
          if (num(st.value, 0) < 0) st.debuff = true;
          st.tip = this._cachedCsTip(csId, false, st.value, h.owner_name || null);
          if (csId && isRawId(st.name, csId)) st.name = this._prettyCsName(csId, st.name || '', { val: st.value ?? 1, hName: h.owner_name || null });
        }
        return h;
      }
    }
    if (Array.isArray(h.talents)) h.talents = cleanTal(h.talents);
    if (Array.isArray(h.extra_talents)) h.extra_talents = cleanTal(h.extra_talents);
    if (cid && owner) { const a = this._cardArtFor(cid, owner.char_id); if (a !== null) h.art = a; }
    if (!h.tips) { try { h.tips = cid ? this.tips.card(cid, this._lbCsMap ? { lbCsMap: this._lbCsMap } : undefined) : []; } catch (_) { h.tips = []; } }
    return h;
  }

  decoratePile(cards) {
    for (const h of cards || []) this.decorateCard(h);
    return cards;
  }

  decorateView(s) {
    if (!s || typeof s !== 'object' || !this.meta) return s;
    if (Object.prototype.hasOwnProperty.call(s, 'cs_mods')) this._setCsMods(s.cs_mods);
    const meta = this.meta;
    s.scene_sig = meta.sceneSig;
    const memberStatuses = new Map();
    for (const m of s.members || []) if (m?.uid) memberStatuses.set(m.uid, m.statuses || []);
    const liveCtx = {
      memberStatuses,
      partyStatuses: s.party?.statuses || [],
      hand: s.hand || [],
      ap: s.ap,
    };
    for (const h of s.hand || []) this.decorateCard(h, liveCtx);
    for (const es of s.ep_slots || []) {
      if (!es || es.empty || !es.card_id) continue;
      const owner = es.owner ? meta.membersByUid?.get(es.owner) : meta.members?.[0];
      if (!owner) continue;
      const leKey = es.live_effs ? JSON.stringify(es.live_effs) : '';
      const lvKey = es.live_vals ? JSON.stringify(es.live_vals) : '';
      const caKey = es.count_adds ? JSON.stringify(es.count_adds) : '';
      const dynKey = this._liveDynKey(es.card_id, owner.uid, liveCtx);
      const ek = `ep|${es.card_id}|${owner.uid}|${leKey}|${lvKey}|${caKey}|${dynKey}|${this._csModsKey || ''}|${this._lbCsMapKey || ''}`;
      let epProto = this._viewCache.cards.get(ek);
      if (epProto === undefined) {
        try {
          const pc = makeCardObj(this.data, 0, es.card_id, owner.uid);
          if (es.live_effs && typeof es.live_effs === 'object') pc.live_effs = { ...es.live_effs };
          if (es.live_vals && typeof es.live_vals === 'object') pc.live_vals = { ...es.live_vals };
          if (es.count_adds && typeof es.count_adds === 'object') pc.count_adds = { ...es.count_adds };
          const liveMst = memberStatuses.get(owner.uid);
          const desc = describeCard({
            data: this.data,
            member: liveMst ? { ...owner, statuses: liveMst } : owner,
            csMods: this._csMods || null,
            partyStatuses: liveCtx.partyStatuses,
            hand: liveCtx.hand,
            ap: liveCtx.ap,
          }, pc, { live: true });
          const tipsList = this.tips.card(es.card_id, { csMods: this._csMods || null, lbCsMap: this._lbCsMap || null }) || [];
          epProto = { desc, tips: tipsList };
        } catch (_) {
          epProto = null;
        }
        this._viewCache.cards.set(ek, epProto);
      }
      if (epProto) {
        if (epProto.desc) es.desc = epProto.desc;
        es.tips = epProto.tips;
        if (es.live_effs_by_target && typeof es.live_effs_by_target === 'object') {
          const dbt = {};
          let anyDiff = false;
          const liveMst = memberStatuses.get(owner.uid);
          const ownerWithLive = liveMst ? { ...owner, statuses: liveMst } : owner;
          for (const [mUid, tEffs] of Object.entries(es.live_effs_by_target)) {
            if (!tEffs || typeof tEffs !== 'object') continue;
            const merged = es.live_effs ? { ...es.live_effs, ...tEffs } : { ...tEffs };
            const tek = `eptd|${ek}|${JSON.stringify(merged)}`;
            let tdesc = this._viewCache.cards.get(tek);
            if (tdesc === undefined) {
              try {
                const pc = makeCardObj(this.data, 0, es.card_id, owner.uid);
                pc.live_effs = merged;
                if (es.live_vals && typeof es.live_vals === 'object') pc.live_vals = { ...es.live_vals };
                if (es.count_adds && typeof es.count_adds === 'object') pc.count_adds = { ...es.count_adds };
                tdesc = describeCard({
                  data: this.data,
                  member: ownerWithLive,
                  csMods: this._csMods || null,
                  partyStatuses: liveCtx.partyStatuses,
                  hand: liveCtx.hand,
                  ap: liveCtx.ap,
                }, pc, { live: true });
              } catch (_) { tdesc = ''; }
              this._viewCache.cards.set(tek, tdesc);
            }
            if (tdesc && tdesc !== es.desc) { dbt[mUid] = tdesc; anyDiff = true; }
          }
          if (anyDiff) es.desc_by_target = dbt; else delete es.desc_by_target;
        } else {
          delete es.desc_by_target;
        }
      }
    }
    const pend = s.pending;
    if (pend && typeof pend === 'object') {
      const stType = pend.skill_type || '';
      const pCnt = intNum(pend.count, 1), pMin = pend.min !== undefined && pend.min !== null ? intNum(pend.min, pCnt) : pCnt;
      if (stType) {
        const baseK = `interrupt_msg_${stType}`;
        let rawT = pMin === 0 ? (this.data.text(baseK + '_max') || this.data.text(baseK.toLowerCase() + '_max')) : '';
        if (!rawT) rawT = this.data.text(baseK) || this.data.text(baseK.toLowerCase());
        if (rawT && rawT !== baseK && rawT !== baseK + '_max' && rawT !== baseK.toLowerCase()) {
          const cleanT = rawT.replaceAll('{0}', String(pCnt)).replaceAll('{1}', String(pMin)).replace(/<\/?(?:color[^>]*)?>/g, '').trim();
          if (cleanT) { pend.title = cleanT; pend.prompt = cleanT; }
        }
        const ir = this.data.row('skill_eff_interrupt_icon_define', stType);
        if (ir?.icon && String(ir.icon).toLowerCase() !== 'none') pend.icon = `img/interrupt_icon_${ir.icon}.sct`;
      }
      if (pend.source_card?.card_id) this.decorateCard(pend.source_card);
      for (const opt of pend.options || []) if (opt?.card_id) this.decorateCard(opt);
    }
    const csLabel = (csId, isMon) => {
      const ck = `${csId}|${isMon ? 1 : 0}|${isMon ? '' : (this._lbCsMapKey || '')}`;
      if (this._viewCache.csLbl.has(ck)) return this._viewCache.csLbl.get(ck);
      let lbl = '';
      const tp = this.tips.cs(csId, { monster: isMon, live: !isMon && this._lbCsMap ? { lbCsMap: this._lbCsMap } : null });
      lbl = tp?.title || tp?.name || '';
      if (!lbl || lbl === csId) {
        const fb = this.tips.fallback(csId, meta.csDescOverrides);
        lbl = fb?.title || fb?.name || lbl;
      }
      if (!lbl || lbl === csId) {
        const tnm = this.data.text((this.data.cs(csId) || {}).name) || '';
        if (tnm && tnm !== 'None') lbl = tnm;
      }
      lbl = String(lbl || '').trim();
      if (lbl === 'None' || lbl === 'none') lbl = '';
      this._viewCache.csLbl.set(ck, lbl);
      return lbl;
    };

    for (const e of s.log || []) {
      const d = e?.data; if (!d) continue;
      const kind = e.kind;
      if ((kind === 'card' || kind === 'trigger' || kind === 'ego') && d.card_id && meta.membersByUid.has(d.owner)) {
        const art = this._cardArtFor(d.card_id, meta.membersByUid.get(d.owner).char_id);
        if (art) e.data = { ...d, art: { motion: art.motion, no_motion: Boolean(art.no_motion), cat: art.cat, ego: art.ego } };
      } else if (kind === 'exhibit' && d.view && typeof d.view === 'object') {
        this.decorateCard(d.view);
      } else if (kind === 'damage' && typeof d.system_effect === 'string' && d.system_effect) {
        const sfx = this._sysFxById().get(d.system_effect);
        if (sfx) e.data = { ...d, system_effect: sfx };
      } else if (kind === 'status' && d.cs_id) {
        const csId = String(d.cs_id);
        const fxm = this.statusFxMeta(csId);
        e.data = { ...d, ...fxm };
        const lbl = csLabel(csId, d.holder_kind === 'monster');
        if (lbl && lbl !== csId) {
          e.data.name = lbl;
          if (typeof e.text === 'string' && e.text.includes(csId)) e.text = e.text.replace(csId, lbl);
        }
      }
    }

    const resMap = this._charCsResources();
    if (resMap.size) {
      for (const mv of s.members || []) {
        const defs = resMap.get(String(mv.char_id || ''));
        if (!defs) continue;
        const stVals = new Map();
        for (const st of mv.statuses || []) stVals.set(st.cs_id, (stVals.get(st.cs_id) || 0) + num(st.value, 0));
        mv.unique_resources = defs.map(rd => ({
          cs_id: rd.cs_id,
          name: this.data.text((this.data.cs(rd.cs_id) || {}).name) || rd.cs_id,
          value: stVals.get(rd.cs_id) || 0, max: (this._csMods?.[rd.cs_id]?.max ?? rd.max),
          show_icon_type: rd.show_icon_type, icon: rd.icon, icon_extend: rd.icon_extend,
        }));
      }
    }

    for (const m of s.monsters || []) {
      if (!m) continue;
      if (!m.grade && m.monster_id) {
        const mRow = this.data.row('monster', m.monster_id);
        if (mRow?.grade) m.grade = String(mRow.grade);
      }
      if (m.intent_card) {
        const icRow = this.data.row('monster_card', m.intent_card);
        const nm = icRow?.name ? stripMarkup(this.data.text(icRow.name) || '') : '';
        if (nm && !isRawId(nm, icRow.name)) m.intent_name = nm;
      }
      if (m.next_intent_card) {
        const ncRow = this.data.row('monster_card', m.next_intent_card);
        const nm = ncRow?.name ? stripMarkup(this.data.text(ncRow.name) || '') : '';
        if (nm && !isRawId(nm, ncRow.name)) m.next_intent_name = nm;
        const noti = String(ncRow?.monster_noti_category || '').replace(/^N_/, '').trim();
        if (noti && noti.toLowerCase() !== 'none') m.next_intent = noti;
      }
    }
    const monUids = new Set((s.monsters || []).map(m => m.uid));
    const slotNames = meta.members.slice().sort((a, b) => a.slot - b.slot).map(m => m.name);
    for (const holder of [s.party || {}, ...(s.members || []), ...(s.monsters || [])]) {
      const isMonH = monUids.has(holder.uid), hName = holder.name || null;
      for (const st of holder.statuses || []) {
        const csId = st.cs_id;
        Object.assign(st, this.statusIcon(csId));
        if (num(st.value, 0) < 0) st.debuff = true;
        const tp = this._cachedCsTip(csId, isMonH, st.value, hName, slotNames, st.cond_stacks || null, st.cond_done || null);
        st.tip = tp;
        if (!isMonH && st.shown !== false) {
          const prog = this._csProgress(csId, st, slotNames, s.party?.statuses || []);
          if (prog) st.progress = prog;
        }
        const holderObj = (!isMonH && hName) ? (meta.members || []).find(u => u && u.name === hName) : null;
        const holderGearLbl = holderObj?._gear_labels?.[csId];
        const tipLbl = stripMarkup(tp?.title || tp?.name || '');
        if (holderGearLbl && !isRawId(holderGearLbl, csId) && isRawId(st.name, csId)) st.name = stripMarkup(`${holderGearLbl} (${holderObj.name})`);
        else if (tipLbl && !isRawId(tipLbl, csId) && isRawId(st.name, csId)) st.name = tipLbl;
        else if (csId && isRawId(st.name, csId)) st.name = this._prettyCsName(csId, st.name || '', { isMon: isMonH, val: st.value ?? 1, hName, slotNames });
      }
    }
    const ts = s.tipera_shapes;
    if (ts && ts.cs && Array.isArray(ts.shapes) && ts.shapes.length) {
      for (const holder of [s.party, ...(s.members || [])]) {
        for (const st of holder?.statuses || []) {
          if (st.cs_id === ts.cs) { st.shapes = ts.shapes; st.shapes_max = ts.max || 3; }
        }
      }
    }

    for (const le of s.log || []) {
      if (!le || typeof le.text !== 'string' || !le.text) continue;
      const lcid = le.data?.cs_id;
      if (lcid && le.text.includes(lcid)) {
        const pnm = this._prettyCsName(lcid, '', { slotNames });
        if (pnm && pnm !== lcid) le.text = le.text.replaceAll(lcid, pnm);
      } else {
        INLINE_ID_RE.lastIndex = 0;
        if (INLINE_ID_RE.test(le.text)) {
          INLINE_ID_RE.lastIndex = 0;
          le.text = le.text.replace(INLINE_ID_RE, tok => this._prettyCsName(tok, '', { slotNames }));
        }
      }
    }

    s.dummy = Boolean(meta.dummy);
    s.stress_on = Boolean(s.stress_on ?? meta.stressOn);
    s.rage_on = Boolean(meta.rageOn);
    if (!Array.isArray(s.unsupported)) s.unsupported = [];
    const vmActs = s.vm_actions || [];
    delete s.vm_actions;
    const vmStartPicks = Array.isArray(s.vm_start_picks) && s.vm_start_picks.length ? s.vm_start_picks : null;
    delete s.vm_start_picks;
    const replayCfg = vmStartPicks ? { ...this.config, start_picks: vmStartPicks } : this.config;
    s.replay = { data_id: this.cat.dataId, config: replayCfg, actions: vmActs };
    s.error = this.error || s.error || null;
    s.piles_detail ||= { draw: [], graveyard: [], exhaust: [], used: [], cook: [], removed: [] };
    s.totals ||= { dealt: 0, taken: 0, by_card: {}, by_member: {}, by_turn: {}, hits: 0, crits: 0, per_turn_avg: 0 };
    return s;
  }

  liveStatSheet(live = {}) {
    if (!this.meta) return { members: [], party: {}, enemies: [] };
    if (live && Object.prototype.hasOwnProperty.call(live, 'cs_mods')) this._setCsMods(live.cs_mods);
    const meta = this.meta;
    const slotNames = meta.members.slice().sort((a, b) => a.slot - b.slot).map(m => m.name);
    const chipsOf = (stList, isMon, hName) => {
      const agg = new Map(), order = [];
      for (const st of stList || []) {
        const cid = String(st.cs_id || ''); if (!cid) continue;
        const crow = this.data.cs(cid) || {};
        if (['YES', 'TRUE', '1'].includes(String(crow.is_hide || crow.hide_flag || '').toUpperCase())) continue;
        if (String(crow.show_type || '').toUpperCase() === 'SHOW_TYPE_NONE') continue;
        const val = num(st.value, 0);
        const rVal = st.raw_value != null ? num(st.raw_value, val) : val;
        if (agg.has(cid)) {
          const prev = agg.get(cid);
          const prevRaw = prev.raw_value != null ? prev.raw_value : prev.value;
          prev.value += val;
          const sumRaw = prevRaw + rVal;
          if (sumRaw !== prev.value) prev.raw_value = sumRaw;
          else delete prev.raw_value;
          continue;
        }
        const tp = this._cachedCsTip(cid, isMon, val, hName, slotNames, st.cond_stacks || null, st.cond_done || null);
        const ic = this.statusIcon(cid) || {};
        const nm = this._prettyCsName(cid, tp?.title || tp?.name || this.data.text(crow.name) || st.name || '', { isMon, val, hName, slotNames });
        if (isRawId(nm, cid) && !ic.icon) continue;
        const rawBt = String(crow.cs_buff_type || crow.cs_type || crow.buff_type || '');
        const kind = (st.debuff || val < 0) ? 'DEBUFF' : (rawBt === 'CS_BUFF_DEBUFF' ? 'CS_BUFF' : rawBt);
        agg.set(cid, { cs_id: cid, name: nm, value: val, ...(rVal !== val ? { raw_value: rVal } : {}), icon: ic.icon || null, kind, tip: tp });
        order.push(cid);
      }
      return order.map(cid => {
        const e = agg.get(cid);
        e.value = Math.abs(e.value - Math.round(e.value)) < 1e-6 ? Math.round(e.value) : r2(e.value);
        return e;
      });
    };
    const rlabel = k => RATE_LABELS[k] || (k.startsWith('S_') && k.endsWith('_DMG_RATE') ? `${egoLabel(this.cat, k.slice(2, -9))} damage` : k);
    const lp = live.party || {};
    const liveMems = new Map((live.members || []).map(m => [m.uid, m]));
    const fmtModEntry = (e, isPct = false) => {
      let src = '';
      if (e.cs_id) {
        const crow = this.data.cs(e.cs_id) || {};
        const val = num(e.stacks, 1);
        const isMon = Boolean(e.take && e.target_name && e.target_name !== 'Party');
        const hName = e.take ? (e.target_name || 'Target') : (e.owner_name || 'Party');
        const tp = this._cachedCsTip(e.cs_id, isMon, val, hName, slotNames);
        const nm = this._prettyCsName(e.cs_id, tp?.title || tp?.name || this.data.text(crow.name) || '', { isMon, val, hName, slotNames });
        const stStr = Math.abs(val - Math.round(val)) < 1e-6 ? Math.round(val) : r2(val);
        src = `${nm || e.cs_id} x${stStr}${e.take && e.target_name ? ` on ${e.target_name}` : ''}`;
      } else if (e.card_id) {
        const cr = this.data.card(e.card_id) || {};
        src = this.data.text(cr.name) || e.card_id;
      } else {
        src = e.eff_id || 'Passive';
      }
      const tag = e.eff_id ? ` (${e.eff_id})` : '';
      const bd = e.is_base_dmg ? ' (base DMG)' : '';
      const fh = e.first_hit ? ' (1st hit)' : '';
      if (e.kind === 'mult') {
        const suffix = (e.is_final ? ' (final)' : (e.take ? ' (taken)' : '')) + bd + fh;
        return `${src}${tag}: x${fmtG(r2(e.mult))}${suffix}`;
      }
      if (e.kind === 'fix') {
        return `${src}${tag}: fixed ${fmtG(r2(e.value))}${bd}${fh}`;
      }
      const v = r2(e.value);
      return `${src}${tag}: ${v >= 0 ? '+' : ''}${fmtG(v)}${isPct ? '%' : ''}${bd}${fh}`;
    };
    const firstMon = (live.monsters || [])[0];
    const incRaw = lp.incoming || {};
    const partyOut = {
      hp: lp.hp ?? meta.party.hp, max_hp: lp.max_hp ?? meta.party.max_hp, shield: lp.shield ?? 0,
      def_base: r2(lp.def_base ?? meta.party.defense), def: r2(lp.def ?? meta.party.defense),
      incoming: {
        from: incRaw.from || firstMon?.name || '',
        plus: r2(incRaw.plus ?? 0),
        mult: Math.round(num(incRaw.mult, 1) * 10000) / 10000,
        on100: r2(incRaw.on100 ?? 100),
        buffs: (incRaw.entries || []).map(e => fmtModEntry(e)),
      },
      statuses: chipsOf(lp.statuses, false, 'Party'),
    };
    const mkLine = (baseV, liveV, parts, lbl, isPct = false, extra = null) => {
      const b = r2(baseV), statLv = r2(liveV ?? baseV), statDiff = r2(statLv - b), buffs = [];
      if (Math.abs(statDiff) > 1e-4) buffs.push(`Live VM ${lbl} delta: ${statDiff > 0 ? '+' : ''}${fmtG(statDiff)}${isPct ? '%' : ''}`);
      const extraPlus = r2(extra?.plus || 0);
      for (const e of extra?.entries || []) buffs.push(fmtModEntry(e, isPct));
      const lv = r2(statLv + extraPlus);
      return { base: b, live: lv, ...(parts ? { parts: parts.map(([s, v]) => [cleanPartLabel(s), r2(v)]) } : {}), buffs };
    };
    const membersOut = meta.members.map(u => {
      const lm = liveMems.get(u.uid) || {};
      const lr = lm.rates || {};
      const mm = lm.mods || {};
      const dm = mm.damage || {};
      const sm = mm.shield || {};
      const hm = mm.heal || {};
      const rates = {};
      for (const [sk, lk] of Object.entries(RATE_MAP)) {
        const baseR = r2(u.stat_extra?.[sk] || 0);
        const liveR = lr[lk] !== undefined && lr[lk] !== null ? r2(lr[lk]) : baseR;
        if (Math.abs(baseR) > 1e-4 || Math.abs(liveR) > 1e-4) rates[sk] = { base: baseR, live: liveR, label: rlabel(sk) };
      }
      return {
        uid: u.uid, char_id: u.char_id, name: u.name,
        ego: u.ego, ego_name: u.ego ? egoLabel(this.cat, u.ego) : '', limit: u.limit_level || 0,
        atk: mkLine(u.atk, lm.atk, u.stat_parts?.atk || [], 'ATK'),
        def: mkLine(u.defense, lm.def, u.stat_parts?.def || [], 'DEF'),
        def_shield: mkLine(u.def_shield, lm.def_shield, null, 'Shield DEF'),
        hp: { base: r2(u.hp_part), live: r2(u.hp_part), parts: (u.stat_parts?.hp || []).map(([s, v]) => [cleanPartLabel(s), r2(v)]), buffs: [] },
        crit: mkLine(u.cri, lm.cri, null, 'Crit Rate', true, mm.crit),
        crit_dmg: mkLine(u.cri_dmg, lm.cri_dmg, null, 'Crit DMG', true, mm.crit_dmg),
        ep_charge: r2(lm.ep_charge ?? u.charging ?? 0),
        rates,
        damage: {
          plus: r2(dm.plus ?? 0),
          mult: Math.round(num(dm.mult, 1) * 10000) / 10000,
          final: Math.round(num(dm.final, 1) * 10000) / 10000,
          on100: r2(dm.on100 ?? 100),
          buffs: (dm.entries || []).map(e => fmtModEntry(e)),
          final_buffs: (dm.final_entries || []).map(e => fmtModEntry(e)),
          additional: (dm.additional_entries || []).map(e => fmtModEntry(e)),
        },
        shield: {
          plus: r2(sm.plus ?? 0),
          mult: Math.round(num(sm.mult, 1) * 10000) / 10000,
          on100: r2(sm.on100 ?? 100),
          buffs: (sm.entries || []).map(e => fmtModEntry(e)),
        },
        heal: {
          plus: r2(hm.plus ?? 0),
          mult: Math.round(num(hm.mult, 1) * 10000) / 10000,
          on100: r2(hm.on100 ?? 100),
          buffs: (hm.entries || []).map(e => fmtModEntry(e)),
        },
        vs_card: mm.vs_card || null,
        vs_skill: mm.vs_skill || null,
        statuses: chipsOf(lm.statuses, false, u.name),
      };
    });
    const enemiesOut = (live.monsters || []).map(mo => ({
      uid: mo.uid, monster_id: mo.monster_id, name: mo.name,
      hp: mo.hp ?? 0, max_hp: mo.max_hp ?? 1, shield: mo.shield ?? 0, damage_taken: mo.damage_taken ?? 0,
      limitless: Boolean(mo.limitless), broken: Boolean(mo.broken),
      atk: r2(mo.atk), atk_base: r2(mo.atk_base), def: r2(mo.def), def_base: r2(mo.def_base),
      dmg_decrease_rate: Math.round(num(mo.dmg_decrease_rate, 1) * 10000) / 10000,
      tenacity: mo.tenacity ?? 0, tenacity_max: mo.tenacity_max ?? 0, countdown: mo.countdown ?? null,
      weak: (mo.weak || []).map(w => (w && typeof w === 'object')
        ? String(w.name || (typeof w.ego === 'string' && w.ego.startsWith('EGO_') ? egoLabel(this.cat, w.ego) : w.ego || ''))
        : (typeof w === 'string' && w.startsWith('EGO_') ? egoLabel(this.cat, w) : String(w))),
      statuses: chipsOf(mo.statuses, true, mo.name),
    }));
    return {
      party: partyOut, members: membersOut, enemies: enemiesOut,
      vs: firstMon?.name || '', turn: live.turn ?? 1, wave: live.wave ?? 1, source: 'vm',
    };
  }

  listStatuses(jsRows = []) {
    if (this._statusCatalog) return this._statusCatalog;
    const byId = new Map();
    for (const r of jsRows || []) {
      if (!r || typeof r !== 'object') continue;
      const cid = String(r.id || ''), nm = stripMarkup(r.name || '');
      if (!cid || !nm || nm.includes('@') || nm === cid || nm.toLowerCase() === 'none') continue;
      const rk = String(r.kind || '');
      byId.set(cid, { id: cid, name: nm, kind: rk, signed: Boolean(r.signed ?? (rk.toUpperCase() === 'CS_BUFF_DEBUFF')), timed: Boolean(r.timed), common: Boolean(r.common || cid.startsWith('cs00_') || cid.startsWith('cs_')) });
    }
    const cand = new Set(this.tips.byCs.keys());
    for (let i = 1; i < 350; i++) cand.add(`cs00_${String(i).padStart(4, '0')}`);
    for (const [tk, tr] of this.tips.byId) {
      if (tr?.link_cs_id && tr.link_cs_id !== 'none' && tr.link_cs_id !== 'cs_none') cand.add(String(tr.link_cs_id));
      if (tk.startsWith('T_CS')) cand.add(tk.slice(2).toLowerCase());
    }
    for (const cid of cand) {
      const crow = this.data.cs(cid); if (!crow) continue;
      if (String(crow.show_type || '').toUpperCase() === 'SHOW_TYPE_NONE') continue;
      let nm = stripMarkup(this.tips.csTitle(cid) || '');
      if (!nm || nm === cid || nm.includes('@') || nm.toLowerCase() === 'none') continue;
      const ck = String(crow.cs_buff_type || crow.cs_type || '');
      const sl = String(crow.show_link_cs_id || '').trim();
      byId.set(cid, { id: cid, name: nm, kind: ck, signed: ck.toUpperCase() === 'CS_BUFF_DEBUFF', timed: String(crow.term_type_1 || '').toUpperCase().includes('TURN') && Boolean(sl && sl.toLowerCase() !== 'none'), common: cid.startsWith('cs00_') || cid.startsWith('cs_') });
    }
    return (this._statusCatalog = Array.from(byId.values()).sort((a, b) => (a.common ? 0 : 1) - (b.common ? 0 : 1) || cmpStr(a.name.toLowerCase(), b.name.toLowerCase()) || cmpStr(a.id, b.id)));
  }

  _getGearCache() {
    if (this._gearCache) return this._gearCache;
    const items = gearList(this.cat);
    // Exclude roguelike / non-saveable mode equipment from default picker:
    //  - relic(assault)@relic (*_ca_* Chaos Assault variants)
    //  - relic(multi)@relic (eq_mp_* co-op Harmonization/Mutation/Distortion/Bloom variants)
    //  - eq_{tut,story,event}_* tutorial / story / event-only items
    //  - future-proof name prefix guard for unsaveable roguelike variants
    const multiIds = new Set();
    try {
      for (const r of this.cat.rows('relic(multi)@relic')) {
        const rid = String(r.id ?? r.res_id ?? '').trim();
        if (rid) multiIds.add(rid);
      }
    } catch (_) {}
    const assaultIds = new Set();
    try {
      for (const r of this.cat.rows('relic(assault)@relic')) {
        const rid = String(r.id ?? r.res_id ?? '').trim();
        if (rid) assaultIds.add(rid);
      }
    } catch (_) {}
    const rogueNameRe = /^(?:Harmonization|Mutation|Distortion|Bloom|Attune):/i;
    const modeIdRe = /^eq_(?:tut|story|event)_/i;
    for (const g of items) {
      let kind = '';
      if (g.id.includes('_ca_') || assaultIds.has(g.id)) kind = 'chaos';
      else if (g.id.startsWith('eq_mp_') || multiIds.has(g.id)) kind = 'co-op';
      else if (modeIdRe.test(g.id)) kind = 'mode';
      else if (rogueNameRe.test(String(g.name || '').trim())) kind = 'chaos';
      g.chaos = !!kind;
      g.chaos_kind = kind;
      g.season = itemSeason(this.cat, g.id);
      g.planets = [];
      for (const st of g.stars || []) st.html = markup(st.text, this.data);
    }
    // Data-driven Chaos planet availability (standard + seasonal planets, bans, faction drops, & collections)
    const planets = [];
    try {
      const rawRelic = new Map();
      for (const t of this.cat.tableNames('*@relic')) {
        for (const r of this.cat.rows(t)) {
          if (r.relic_category === 'EQUIPMENT') rawRelic.set(r.id, r);
        }
      }
      const colByChaos = new Map();
      for (const r of this.cat.rows('chaos_collection_relic@chaos_collection_relic')) {
        const m = /^(chaos_\d+)_relic/.exec(String(r.id || ''));
        if (!m) continue;
        let s = colByChaos.get(m[1]);
        if (!s) colByChaos.set(m[1], (s = new Set()));
        if (rawRelic.has(r.link_relic_id)) s.add(r.link_relic_id);
      }
      const FAC_TAG = { chaos_religion: 'chr', variant: 'variant', invader: 'invader', nihilum: 'nihilum', secred: 'secred', diallos: 'diallos' };
      const CAMP_TAGS = new Set(Object.values(FAC_TAG));
      const chaosRows = this.cat.rows('chaos@chaos').slice().sort((a, b) => intNum(a.sort, 999) - intNum(b.sort, 999));
      for (const c of chaosRows) {
        const sc = this.cat.row('stage_component@stage_component', c.link_stage_component_id) || {};
        const exTags = lst(sc.link_extra_tag_id);
        const banTags = new Set(exTags.map(t => `${t}_ban`));
        const mainFac = FAC_TAG[sc.main_link_faction_id] || '';
        const subFac = FAC_TAG[sc.sub_link_faction_id] || '';
        const colSet = colByChaos.get(c.id) || new Set();
        const sm = /^savedata_s(\d+)$/i.exec(String(c.link_savedata_season_id || ''));
        const season = sm ? Number(sm[1]) : null;
        const name = this.cat.text(c.title || '') || c.id;
        planets.push({ id: c.id, name, season });
        for (const g of items) {
          if (g.chaos) continue;
          const r = rawRelic.get(g.id);
          if (!r) continue;
          const rEx = lst(r.link_extra_tag_id);
          if (rEx.some(t => banTags.has(t))) continue;
          const dsTags = rEx.filter(t => /^ds\d+$/.test(t));
          if (dsTags.length) {
            if (dsTags.some(t => exTags.includes(t))) g.planets.push(c.id);
            continue;
          }
          if (colSet.has(g.id)) { g.planets.push(c.id); continue; }
          const rTags = lst(r.reward_tag);
          const camp = rTags.filter(t => CAMP_TAGS.has(t));
          if (camp.length) {
            if (camp.includes(mainFac) || (camp.includes(subFac) && rTags.includes('delang'))) g.planets.push(c.id);
            continue;
          }
          if (rTags.includes('chaos_cult')) continue;
          if (rTags.includes('fgt') || rTags.includes('delang') || rTags.includes('akcalion')) g.planets.push(c.id);
        }
      }
    } catch (_) {}
    this._gearPlanets = planets;
    return (this._gearCache = items);
  }

  _isPlayable(cid) {
    if (!this._playableIds) {
      this._playableIds = new Set(playableCombatants(this.cat).map(c => String(c.id)));
    }
    return this._playableIds.has(String(cid ?? ''));
  }

  handleRoute(method, path, params, bodyStr) {
    const ok = obj => ({ status: 200, obj });
    const err = (status, msg) => ({ status, obj: { error: msg, detail: msg } });
    let rawBody = {};
    if (bodyStr) {
      try { rawBody = JSON.parse(bodyStr); }
      catch (ex) { return err(400, `invalid JSON: ${ex?.message || ex}`); }
    }
    const body = (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) ? rawBody : {};
    const safeDecode = s => { try { return decodeURIComponent(s); } catch (_) { return null; } };

    if (path.startsWith('/api/audio/')) return err(503, 'game audio unavailable');

    if (method === 'GET' && path === '/api/setup') {
      return ok({
        ready: this.meta !== null, error: null,
        build: this.cat.build, data_id: this.cat.dataId,
        art_ok: true, art_error: null,
      });
    }

    if (method === 'GET' && path === '/api/meta') {
      if (!this._metaCache) {
        const chars = playableCombatants(this.cat).map(c => ({
          id: c.id, name: c.name, rarity: c.rarity, ego: c.ego, cls: c.cls, color: c.color,
          ego_skill: c.ego_skill, cls_icon: c.cls_icon, cls_name: c.cls_name, ego_title: c.ego_title,
          max_potential: potMaxLevels(this.cat, c.id, ascendFor(this.cat, c.id, 60)),
        }));
        const nodes = storyStages(this.cat);
        for (const n of nodes) n.title = n.code || n.id;
        let sims = [];
        let metaPartial = false;
        try { sims = simulationMenu(this.cat); } catch (ex) { metaPartial = true; console.warn('[api/meta] simulationMenu failed:', ex); }
        try { sims = sims.concat(challengeMenu(this.cat)); } catch (ex) { metaPartial = true; console.warn('[api/meta] challengeMenu failed:', ex); }
        const corruptions = corruptionList(this.cat).map(grp => ({
          set: grp.set,
          name: grp.name,
          html_name: markup(grp.raw_name, this.data),
          kind: grp.kind,
          levels: grp.levels.map(lv => ({
            id: lv.id,
            level: lv.level,
            name: lv.name,
            html_name: markup(lv.raw_name, this.data),
            desc: lv.desc,
            html: markup(lv.desc, this.data),
            kind: lv.kind,
          })),
        }));
        const limits = levelLimits(this.cat);
        limits.substat_rolls = substatRankRolls(this.cat).length || 8;
        const metaObj = {
          chars, nodes, sims, b1_team: starterTeamFor(this.cat), b1_node: B1_NODE,
          partners: partnerInfoList(this.cat), limits,
          corruptions, gods: godLabels(this.cat),
        };
        if (!metaPartial) this._metaCache = metaObj;
        return ok(metaObj);
      }
      return ok(this._metaCache);
    }

    if (method === 'GET' && path === '/api/custom/meta') {
      if (!this._customCache) this._customCache = customMeta(this.cat);
      return ok(this._customCache);
    }

    if (method === 'GET' && path === '/api/stage_preview') {
      const key = params.get('key') || '';
      if (!this._previewCache.has(key)) {
        try {
          const pv = stagePreview(this.cat, key);
          try { pv.preset = presetSummary(this.cat, key); } catch (_) {}
          if (this._previewCache.size >= 256) this._previewCache.delete(this._previewCache.keys().next().value);
          this._previewCache.set(key, pv);
        } catch (ex) { return err(400, `${ex?.name || 'Error'}: ${ex?.message || ex}`); }
      }
      return ok(this._previewCache.get(key));
    }

    let m;
    if (method === 'GET' && (m = /^\/api\/char\/([^/]+)$/.exec(path))) {
      const cid = safeDecode(m[1]);
      if (cid === null) return err(400, 'malformed combatant id');
      if (!this._isPlayable(cid)) return err(404, `unknown combatant ${cid}`);
      const lv = intNum(params.get('level'), 60), lim = intNum(params.get('limit'), 0), fr = intNum(params.get('friendship'), 1);
      const partner = params.get('partner') || '', plv = intNum(params.get('plevel'), 60), plim = intNum(params.get('plimit'), 0);
      try {
        let info = builderInfo(this.cat, cid, lv, lim, fr);
        if (partner) {
          const [pm] = buildMember(this.cat, { char_id: cid, level: lv, limit: lim, friendship: fr, partner: { id: partner, level: plv, limit: plim } }, 0, []);
          info = { ...info, stats: { atk: pm.atk, def: pm.defense, hp: pm.hp_part, crit: pm.cri, crit_dmg: pm.cri_dmg }, partner: pm.partner_name };
        }
        return ok(info);
      } catch (ex) { return err(404, `no builder data for ${cid}: ${ex?.message || ex}`); }
    }

    if (method === 'GET' && (m = /^\/api\/builder\/pool\/([^/]+)$/.exec(path))) {
      const cid = safeDecode(m[1]);
      if (cid === null) return err(400, 'malformed combatant id');
      if (!this._isPlayable(cid)) return err(404, `unknown combatant ${cid}`);
      const other = ['1', 'true', 'yes'].includes(String(params.get('other') || '').toLowerCase());
      try {
        const r = poolCards(this.cat, cid, other);
        for (const g of r.groups || []) this._withArt(cid, g.cards || []);
        return ok(r);
      } catch (ex) { return err(404, String(ex?.message || ex)); }
    }

    if (method === 'GET' && (m = /^\/api\/builder\/epiphanies\/([^/]+)$/.exec(path))) {
      const cid = safeDecode(m[1]);
      if (cid === null) return err(400, 'malformed combatant id');
      if (!this._isPlayable(cid)) return err(404, `unknown combatant ${cid}`);
      try {
        return ok(epiphanyOptions(this.cat, cid, params.get('card') || '', params.get('neutral') || ''));
      } catch (ex) { return err(404, String(ex?.message || ex)); }
    }

    if (method === 'POST' && path === '/api/builder/check') {
      if (!body.char_id) return err(400, 'char_id is required');
      const cid = String(body.char_id), cards = body.cards || [];
      if (!this._isPlayable(cid)) return err(400, `unknown combatant ${cid}`);
      if (!Array.isArray(cards)) return err(400, 'cards must be a list');
      try {
        const extra = {};
        for (const k of ['level', 'limit', 'friendship', 'potential', 'partner', 'season', 'gear', 'fragments', 'ascend', 'corruption']) {
          if (k in body) extra[k] = body[k];
        }
        const r = deckCheck(this.cat, cid, cards, extra);
        this._withArt(cid, r.cards || [], r.removed || []);
        return ok(r);
      } catch (ex) { return err(400, String(ex?.message || ex)); }
    }

    if (method === 'POST' && path === '/api/builder/code') {
      try {
        const cid = String(body.char_id ?? '');
        if (!this._isPlayable(cid)) return err(400, `unknown combatant ${cid}`);
        return ok({ code: toCode(this.cat, cid, Array.isArray(body.cards) ? body.cards : []) });
      }
      catch (ex) { return err(400, String(ex?.message || ex)); }
    }

    const materializeMemberForMeta = (m0) => {
      const m = (m0 && typeof m0 === 'object') ? m0 : {};
      const cid = String(m.char_id ?? '').trim();
      if (!this._isPlayable(cid)) throw new DeckCodeError(`unknown combatant ${cid}`);
      let cards;
      if (Array.isArray(m.cards)) {
        cards = m.cards;
      } else {
        const bases = ownCardBases(this.cat, cid);
        const legDeck = Array.isArray(m.deck) ? m.deck : [];
        const legCopies = Array.isArray(m.copies) ? m.copies : [];
        cards = [];
        bases.forEach((b, sl) => {
          const id = legDeck[sl] || b;
          const n = legCopies.length ? (legCopies[sl] ?? 1) : 1;
          for (let k = 0; k < n; k++) cards.push(k > 0 ? { id, dup: true } : { id });
        });
      }
      return { ...m, char_id: cid, cards, gear: Array.isArray(m.gear) ? m.gear : [] };
    };
    const metaOmittedFields = (list) => {
      const omit = new Set();
      for (const m of list) {
        if (m.corruption) omit.add('Core of Mutation');
        if (m.partner && (typeof m.partner === 'string' ? m.partner : m.partner.id)) omit.add('partners');
        if (Array.isArray(m.fragments) && m.fragments.length) omit.add('Memory Fragments');
        if (m.potential && typeof m.potential === 'object' && Object.values(m.potential).some(v => Number(v) > 0)) omit.add('Potentials');
        for (const e of m.cards || []) {
          if (!e || typeof e !== 'object' || e.removed) continue;
          if (Array.isArray(e.engrave) && e.engrave.length) omit.add('Persona engravings');
          if (Array.isArray(e.support) && e.support.length) omit.add('Partner support Epiphanies');
          if (e.desire && typeof e.desire === 'object' && Object.keys(e.desire).length) omit.add('Desire keywords');
        }
        for (const g of m.gear || []) {
          if (!g || typeof g !== 'object') continue;
          if (Array.isArray(g.engrave) ? g.engrave.length : Boolean(g.engrave)) omit.add('equipment engravings');
          if (Array.isArray(g.hammer) ? g.hammer.length : Boolean(g.hammer)) omit.add("God's Hammer");
        }
      }
      return [...omit];
    };
    const enrichMetaImport = (dec) => {
      const builds = dec.builds.map(b => {
        if (!this._isPlayable(b.char_id)) throw new DeckCodeError(`unknown combatant ${b.char_id} in cznmetadecks code`);
        return {
          ...b,
          name: charName(this.cat, b.char_id),
          check: deckCheck(this.cat, b.char_id, b.cards, { limit: b.limit, gear: b.gear }),
        };
      });
      return { format: 'metadecks', builds, notes: dec.notes };
    };

    if (method === 'POST' && path === '/api/builder/metadecks/export') {
      try {
        const rawList = Array.isArray(body.team) ? body.team : (body.char_id != null ? [body] : []);
        if (!rawList.length) return err(400, 'team must contain at least one combatant');
        const list = rawList.map(materializeMemberForMeta);
        return ok({ code: toMetaDecksCode(this.cat, list), count: list.length, omitted: metaOmittedFields(list) });
      } catch (ex) {
        return err(400, String(ex?.message || ex));
      }
    }

    if (method === 'POST' && path === '/api/builder/metadecks/import') {
      try {
        const dec = fromMetaDecksCode(this.cat, body.code ?? '');
        return ok(enrichMetaImport(dec));
      } catch (ex) {
        return err(400, String(ex?.message || ex));
      }
    }

    if (method === 'POST' && path === '/api/builder/load') {
      try {
        const rawCode = String(body.code || '');
        if (isMetaDecksCode(rawCode)) {
          const res = enrichMetaImport(fromMetaDecksCode(this.cat, rawCode));
          if (res.builds.length === 1) {
            const b = res.builds[0];
            return ok({ format: 'metadecks', char_id: b.char_id, name: b.name, limit: b.limit, cards: b.cards, gear: b.gear, notes: [...res.notes, ...b.notes], check: b.check, builds: res.builds });
          }
          return ok(res);
        }
        const dec = fromCode(this.cat, rawCode);
        const cid = String(dec.char_id ?? '');
        if (!this._isPlayable(cid)) return err(400, `unknown combatant ${cid} in Deck Code`);
        return ok({ format: 'ingame', char_id: cid, name: charName(this.cat, cid), cards: dec.cards, notes: dec.notes, check: deckCheck(this.cat, cid, dec.cards) });
      } catch (ex) {
        if (ex instanceof DeckCodeError) return err(400, ex.message);
        return err(400, String(ex?.message || ex));
      }
    }

    if (method === 'GET' && (m = /^\/api\/potential\/([^/]+)$/.exec(path))) {
      const cid = safeDecode(m[1]);
      if (cid === null) return err(400, 'malformed combatant id');
      if (!this._isPlayable(cid)) return err(404, `unknown combatant ${cid}`);
      const lv = intNum(params.get('level'), 60), lim = intNum(params.get('limit'), 0);
      try {
        const asc = ascendFor(this.cat, cid, lv, null);
        const t = potTree(this.cat, cid);
        if (!t.nodes?.length) return err(404, `no potential tree for ${cid}`);
        for (const n of t.nodes) {
          for (const lvl of n.levels || []) lvl.html = markup(lvl.desc, this.data);
          const ic = n.icon, p = (ic && ic !== 'none') ? `img/${ic}.sct` : '';
          n.icon_path = (p && this.cat.exists(p)) ? p : '';
        }
        Object.assign(t, { ascend: asc, level: lv, limit: lim, adds: potLimitAdds(this.cat, cid, lim), max: potMaxLevels(this.cat, cid, asc) });
        return ok(t);
      } catch (ex) { return err(404, String(ex?.message || ex)); }
    }

    if (method === 'GET' && path === '/api/seasons/meta') {
      if (!this._seasonsCache) this._seasonsCache = seasonsMeta(this.cat);
      return ok(this._seasonsCache);
    }

    if (method === 'GET' && path === '/api/gear/meta') {
      const frag = fragmentCatalog(this.cat, params.get('char') || null);
      for (const st of frag.sets || []) for (const t of st.tiers || []) t.html = markup(t.text, this.data);
      const gear = this._getGearCache();
      return ok({ fragments: frag, gear, planets: this._gearPlanets || [] });
    }

    if (method === 'GET' && (m = /^\/api\/gear\/preset\/([^/]+)$/.exec(path))) {
      const cid = safeDecode(m[1]);
      if (cid === null) return err(400, 'malformed combatant id');
      if (!this._isPlayable(cid)) return err(404, `unknown combatant ${cid}`);
      const rar = params.get('rarity') || 'legend';
      try {
        return ok({ fragments: fragmentPreset(this.cat, cid, ['common', 'uncommon', 'rare', 'legend'].includes(rar) ? rar : 'legend') });
      } catch (ex) { return err(404, String(ex?.message || ex)); }
    }

    const resolveMemberWithTeam = (rawBody, { stripFragments = false } = {}) => {
      const notes = [];
      const { team: bodyTeam, slot: bodySlot, rarity: _r, keep_sets: _ks, roll_quality: _rq, target_cri: _tc, manual: _mn, profile_only: _po, ...memberSpec } = rawBody || {};
      const activeSpec = stripFragments ? { ...memberSpec, fragments: [] } : { ...memberSpec };
      const hasTeam = Array.isArray(bodyTeam) && bodyTeam.length > 0;
      let mem, sts, partyHp = null;
      if (hasTeam) {
        let slot = Number.isInteger(bodySlot) ? bodySlot : Number(bodySlot);
        if (!Number.isInteger(slot) || slot < 0 || slot >= bodyTeam.length) {
          slot = bodyTeam.findIndex(x => x && String(x.char_id) === String(activeSpec.char_id));
          if (slot < 0) slot = 0;
        }
        const mergedActive = { ...(bodyTeam[slot] || {}), ...activeSpec };
        if (!this._isPlayable(mergedActive.char_id)) throw new Error(`unknown combatant ${mergedActive.char_id ?? ''}`);
        const members = [], allSts = [];
        for (let i = 0; i < bodyTeam.length; i++) {
          const spec = i === slot ? mergedActive : { ...(bodyTeam[i] || {}) };
          const [m, ms] = buildMember(this.cat, spec, i, i === slot ? notes : []);
          members.push(m); allSts.push(ms);
        }
        for (let si = 0; si < members.length; si++) {
          const src = members[si];
          for (const [stat, v, lbl] of src._team_ups || []) {
            for (let mi = 0; mi < members.length; mi++) {
              applyStatUps(members[mi], [[stat, v, `${lbl} (${src.name}, team)`]], mi === slot ? notes : []);
            }
            const sLbl = statNoteName(stat);
            if (si === slot) {
              notes.push(`${lbl}: ${sLbl} ${v >= 0 ? '+' : ''}${fmtG(v)}% also applies to every teammate in battle`);
            } else {
              notes.push(`${lbl} (${src.name}, team): ${sLbl} ${v >= 0 ? '+' : ''}${fmtG(v)}%`);
            }
          }
        }
        const party = {
          hp: Math.trunc(members.reduce((sum, x) => sum + x.hp_part, 0)),
          max_hp: Math.trunc(members.reduce((sum, x) => sum + x.hp_part, 0)),
        };
        applyHpMaxPctFix(members, party);
        mem = members[slot];
        sts = allSts[slot];
        partyHp = party.max_hp;
      } else {
        if (!this._isPlayable(activeSpec.char_id)) throw new Error(`unknown combatant ${activeSpec.char_id ?? ''}`);
        [mem, sts] = buildMember(this.cat, { ...activeSpec }, 0, notes);
        for (const [stat, v, lbl] of mem._team_ups || []) {
          applyStatUps(mem, [[stat, v, `${lbl} (${mem.name}, team)`]], notes);
          notes.push(`${lbl}: ${statNoteName(stat)} ${v >= 0 ? '+' : ''}${fmtG(v)}% also applies to every teammate in battle`);
        }
        applyHpMaxPctFix([mem], null);
      }
      return { mem, sts, partyHp, notes, memberSpec };
    };

    if (method === 'POST' && path === '/api/gear/recommend') {
      try {
        const rar = (body && body.rarity) || params.get('rarity') || 'legend';
        const keepSets = Boolean(body && body.keep_sets);
        const { mem, memberSpec } = resolveMemberWithTeam(body, { stripFragments: true });
        if (body && body.profile_only) {
          const ap = analyzeDeckProfile(this.cat, mem);
          return ok({
            profile: {
              summary: ap.summary,
              mode: 'auto',
              card_count: ap.cardCount,
              is_support: ap.isSupport,
              def_pct: Math.round(ap.defFrac * 100),
              addi_pct: Math.round(ap.addiFrac * 100),
              dot_pct: Math.round(ap.dotFrac * 100),
              use_elem: Boolean(ap.ownerElem && ap.buckets.some(b => b.elemKey === ap.ownerElem)),
              can_crit: ap.isSupport ? true : ap.buckets.some(b => b.canCrit),
            },
          });
        }
        const rollQuality = body && body.roll_quality != null ? Number(body.roll_quality) : 100;
        const targetCri = body && body.target_cri !== '' && body.target_cri != null ? Number(body.target_cri) : null;
        const manual = body && body.manual && typeof body.manual === 'object' ? body.manual : null;
        return ok(recommendFragments(this.cat, mem, {
          rarity: ['common', 'uncommon', 'rare', 'legend'].includes(rar) ? rar : 'legend',
          keepSets,
          currentFragments: memberSpec.fragments,
          rollQuality,
          targetCri,
          manual,
        }));
      } catch (ex) { return err(400, `${ex?.name || 'Error'}: ${ex?.message || ex}`); }
    }

    if (method === 'POST' && path === '/api/gear/fit') {
      try {
        const {
          team: _t, slot: _sl, rarity: rawRar, sets: rawSets, targets: rawTargets, sheet_only: sheetOnly,
          ...memberSpec
        } = body || {};
        if (!this._isPlayable(memberSpec.char_id)) return err(400, `unknown combatant ${memberSpec.char_id ?? ''}`);
        if (sheetOnly) {
          const s = outOfBattleSheet(this.cat, memberSpec);
          delete s._mBase;
          return ok(s);
        }
        const rar = ['common', 'uncommon', 'rare', 'legend'].includes(rawRar) ? rawRar : 'legend';
        return ok(fitFragmentsToStats(this.cat, memberSpec, {
          rarity: rar,
          sets: Array.isArray(rawSets) ? rawSets : null,
          targets: rawTargets && typeof rawTargets === 'object' ? rawTargets : {},
        }));
      } catch (ex) { return err(400, `${ex?.name || 'Error'}: ${ex?.message || ex}`); }
    }

    if (method === 'POST' && path === '/api/gear/stats') {
      try {
        const { mem, sts, partyHp, notes } = resolveMemberWithTeam(body);
        return ok({
          atk: mem.atk, def: mem.defense, def_shield: mem.def_shield, hp: mem.hp_part,
          party_hp: partyHp,
          crit: mem.cri, crit_dmg: mem.cri_dmg, ep_charge: mem.charging, extra: mem.stat_extra,
          statuses: sts.filter(([c]) => c in (mem._gear_labels || {})).map(([c, n]) => ({ cs: c, n, label: mem._gear_labels[c] || '' })),
          corruption: mem.corruption || '',
          unsupported: mem._b2_unsupported || [], notes, potential: mem._pot_info || null,
        });
      } catch (ex) { return err(400, `${ex?.name || 'Error'}: ${ex?.message || ex}`); }
    }

    if (method === 'GET' && path === '/api/cards') {
      const owner = params.get('owner') || '';
      const mem = this.meta?.membersByUid?.get(owner);
      if (!mem) return err(404, 'unknown member');
      const pre = `c_${mem.char_id}_`, out = [];
      for (const r of this.cat.rows('card')) {
        if (!String(r.id || '').startsWith(pre)) continue;
        const nm = this.data.cardName(r.id);
        if (nm === r.id) continue;
        out.push({ id: r.id, name: nm, cost: r.cost, category: r.card_category });
      }
      return ok(out);
    }

    if (method === 'GET' && path === '/api/art/status') return ok({ ok: true, error: null, build: this.cat.build });

    if (method === 'GET' && path === '/api/art/scene') {
      if (!this.meta) return err(400, 'no active battle');
      const key = this.meta.sceneSig;
      if (!this._sceneCache.has(key)) {
        const units = {};
        for (const mem of this.meta.members) units[mem.uid] = memberArt(this.cat, mem.char_id);
        const mons = new Set();
        for (const w of this.meta.allWaves) for (const mo of w) if (mo.monster_id) mons.add(mo.monster_id);
        if (this._sceneCache.size >= 128) this._sceneCache.delete(this._sceneCache.keys().next().value);
        const w0 = (this.meta.allWaves[0] || []).map(mo => mo.monster_id);
        const monMap = {};
        for (const mid of mons) monMap[mid] = monsterArt(this.cat, mid);
        this._sceneCache.set(key, { field: fieldScene(this.cat, this.meta.node, w0), members: units, monsters: monMap, build: this.cat.build });
      }
      return ok(this._sceneCache.get(key));
    }

    if (method === 'GET' && path === '/api/art/deck-motions') {
      if (!this.lastSpec || !this.meta) return ok({ motions: [] });
      return ok(deckMotionsFromView(this.cat, this.lastSpec));
    }

    if (method === 'GET' && path === '/api/art/monster') {
      return ok(monsterArt(this.cat, params.get('id') || ''));
    }

    if (method === 'GET' && path === '/api/ui_text') {
      const keys = (params.get('keys') || '').split(',').slice(0, 50), out = {};
      for (const rawK of keys) {
        const k = rawK.trim();
        if (!/^[A-Za-z0-9_]{1,80}$/.test(k)) continue;
        const t = this.cat.text(k);
        if (t) out[k] = t;
      }
      return ok(out);
    }

    return err(404, `unknown route: ${method} ${path}`);
  }
}
