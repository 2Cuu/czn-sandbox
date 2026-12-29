// Playable roster and stage menu builders (playable combatants, story stages,
// simulation menu, challenge menu: Tower, Hyperspace, Arena, Trials, FSO, ND, Great Rift).

import { lst, num, intNum, cmpStr, titleCase, stripGlossary } from './catalog.mjs?v=0.4.2';
import { encounterFights, fmtG, isReleasedUnit } from './domain_core.mjs?v=0.4.2';
import * as S from './stages.mjs?v=0.4.2';

const T_BASE = 'char_base@char_base';
const T_COMBATANT = 'char_base@char_combatant';
const T_NODE = 'story_map(battle)@story_map_node';
const T_CHAPTER = 'story_map(battle)@story_map_chapter';
const DECK_COLS = [
  'start_1_link_card_id', 'start_2_link_card_id', 'start_3_link_card_id', 'start_4_link_card_id',
  'spark_card_1_link_card_id', 'spark_card_2_link_card_id', 'spark_card_3_link_card_id', 'spark_card_4_link_card_id',
];
const LEVEL_NAMES = { 1: 'Easy', 2: 'Normal', 3: 'Hard', 4: 'Hell' };
const PHASE_NAMES = { 1: 'Vanguard', 2: 'Rearguard' };

const ok = v => Boolean(v) && v !== 'none' && v !== '[]';
const fmtInt = n => Math.trunc(n).toLocaleString('en-US');
function plain(s) {
  return stripGlossary(s).replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').replace(/^[ ·]+|[ ·]+$/g, '');
}

function look(cat, clsRow, egoRow) {
  const cr = clsRow || {}, er = egoRow || {};
  const clsName = cat.text(cr.class_name || '') || '';
  const title = er.title || '';
  return {
    cls_icon: cr.class_icon || '',
    cls_name: clsName,
    ego_title: (title && title !== 'none') ? title : '',
  };
}

export function playableCombatants(cat) {
  if (cat.extras._playableCombatants) return cat.extras._playableCombatants;
  const base = new Map();
  for (const r of cat.rows(T_BASE)) base.set(r.id, r);
  const infoMap = new Map();
  for (const r of cat.rows('combatant_info@combatant_info')) infoMap.set(r.id, r);
  const classes = new Map();
  for (const r of cat.rows('base_class_define')) classes.set(r.id, r);
  const egos = new Map();
  for (const r of cat.rows('ego_type')) egos.set(r.id, r);
  const out = [];
  for (const r of cat.rows(T_COMBATANT)) {
    const b = base.get(r.id);
    const info = infoMap.get(r.link_combatant_info_id || `${r.id}_info`);
    if (!isReleasedUnit(b, 'CHAR_COMBATANT', info)) continue;
    if (!DECK_COLS.every(c => ok(r[c]))) continue;
    out.push({
      id: r.id,
      name: cat.text(b.name || '') || r.id,
      rarity: (b.rarity || '').replace('RARITY_', ''),
      ego: r.link_ego_type_id || '',
      cls: r.link_base_class_define_id || '',
      faction: b.link_faction_id || '',
      model: b.model || r.id,
      color: b.color || '',
      ego_skill: r.collapse_skill_link_card_id || '',
      deck: DECK_COLS.map(c => r[c]),
      ...look(cat, classes.get(r.link_base_class_define_id || ''), egos.get(r.link_ego_type_id || '')),
    });
  }
  out.sort((a, b) => cmpStr(a.name, b.name));
  cat.extras._playableCombatants = out;
  return out;
}

function fightNames(cat, battleId, monNames, fightCache) {
  if (fightCache && fightCache.has(battleId)) return fightCache.get(battleId);
  const b = S.battleRow(cat, battleId) || {};
  const out = [];
  for (let i = 0; i < 5; i++) {
    const mid = b[`slot${i}_monster_multiple_link`];
    if (b[`slot${i}_type`] === 'BATTLE_SLOT_TYPE_ID' && mid && mid !== 'none') {
      let n = monNames?.get(mid);
      if (n === undefined) {
        n = cat.text((cat.row('monster', mid) || {}).name || '') || mid;
        monNames?.set(mid, n);
      }
      if (!out.includes(n)) out.push(n);
    }
  }
  const res = out.join(', ');
  fightCache?.set(battleId, res);
  return res;
}

function simEnemies(cat, simId, monNames, fightCache) {
  const sim = cat.row(S.T_SIM, simId) || {};
  const t = sim.stage_type === 'STAGE_TYPE_BOSS' ? 'boss_mode_stage_component' : 'wave_mode_stage_component';
  const links = lst(sim.stage_1_multiple_link || '');
  const comp = (links.length ? cat.row(t, links[0]) : null) || {};
  const out = [];
  for (const bid of lst(comp.link_battle_id || '')) {
    for (const n of fightNames(cat, bid, monNames, fightCache).split(', ')) {
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out.join(', ');
}

function tierLv(cat, tierId, fallback = false, tierCache = null) {
  const k = `${tierId || ''}|${fallback ? 1 : 0}`;
  if (tierCache && tierCache.has(k)) return tierCache.get(k);
  let t = (tierId && tierId !== 'none') ? cat.row(S.T_TIER, tierId) : null;
  if (!t && fallback) t = cat.row(S.T_TIER, '1');
  const v = String(t?.recommend_level || '');
  const res = /^\d+$/.test(v) ? Number(v) : null;
  tierCache?.set(k, res);
  return res;
}

function missionCodeKey(code) {
  const s = code || '';
  const m = /^[A-Za-z]*(\d+)(?:-(\d+))?$/.exec(s);
  if (m) return [0, Number(m[1]), Number(m[2] || 0), ''];
  const m2 = /(\d+)/.exec(s);
  return [1, m2 ? Number(m2[1]) : 0, 0, s];
}

function cmpTuple(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (typeof a[i] === 'string') return cmpStr(a[i], b[i]);
    return a[i] - b[i];
  }
  return 0;
}

function battleMissionStages(cat) {
  if (cat.extras._battleStages) return cat.extras._battleStages;
  const chapters = cat.rows(T_CHAPTER).slice().sort((a, b) =>
    (a.link_story_map_node_key || '').length - (b.link_story_map_node_key || '').length ||
    intNum(a.order) - intNum(b.order)
  );
  const keyed = chapters.filter(r => r.link_story_map_node_key).map(r => [r.link_story_map_node_key, r]);
  keyed.sort((a, b) => b[0].length - a[0].length);
  const keyedByHead = new Map();
  for (const pair of keyed) {
    const k = pair[0];
    const ui = k.indexOf('_');
    const head = ui >= 0 ? k.slice(0, ui) : k;
    let arr = keyedByHead.get(head);
    if (!arr) { arr = []; keyedByHead.set(head, arr); }
    arr.push(pair);
  }
  const monNames = new Map(), fightCache = new Map(), tierCache = new Map();
  const out = [];
  for (const n of cat.rows(T_NODE)) {
    const link = n.node_multiple_link || '';
    if (n.no_use === 'YES' || !(link.startsWith('story_simulation') || link.startsWith('sim_st'))) continue;
    const sim = cat.row('story_map_simulation', link);
    if (!sim) continue;
    const nid = n.id;
    const ui = nid.indexOf('_');
    const head = ui >= 0 ? nid.slice(0, ui) : nid;
    const ch = (keyedByHead.get(head) || []).find(([k]) => nid.startsWith(k + '_'))?.[1] || null;
    const diff = nid.includes('_abyss_') ? 'Abyss' : nid.includes('_hard_') ? 'Hard' : 'Normal';
    const chName = ch ? (cat.text(ch.name || '') || '') : '';
    const code = cat.text(n.code_title || '') || '';
    out.push({
      id: nid, code, name: cat.text(n.name || '') || '',
      chapter: ch ? ch.id : '',
      chapter_name: chName || `Chapter ${n.ui_chapter}`,
      chapter_order: intNum(ch?.order),
      part: intNum(ch?.part),
      difficulty: diff,
      sort: intNum(n.sort_order),
      ui_chapter: intNum(n.ui_chapter),
      image_bg: n.image_bg || '',
      kind: 'story',
      sub: simEnemies(cat, link, monNames, fightCache),
      lv: tierLv(cat, sim.link_tier_monster_stat_id, false, tierCache),
      boss: sim.stage_type === 'STAGE_TYPE_BOSS',
      side: code.includes('-'),
    });
  }
  const order = { Normal: 0, Hard: 1, Abyss: 2 };
  out.sort((a, b) =>
    order[a.difficulty] - order[b.difficulty] ||
    a.part - b.part ||
    a.chapter_order - b.chapter_order ||
    cmpStr(a.chapter, b.chapter) ||
    cmpTuple(missionCodeKey(a.code), missionCodeKey(b.code)) ||
    cmpStr(a.id, b.id)
  );
  cat.extras._battleStages = out;
  return out;
}

function storyFights(cat) {
  if (cat.extras._storyFights) return cat.extras._storyFights;
  const nodeTabs = cat.tableNames('*@story_map_node').filter(t => !t.includes('(battle)'));
  const chapTabs = Array.from(new Set([
    ...cat.tableNames('*@story_map_chapter'),
    ...cat.tableNames('*@story_chapter_define'),
  ])).sort();
  const contentTabs = new Set(cat.tableNames('*@story_map_contents'));
  const nodes = [];
  for (const t of nodeTabs) {
    for (const n of cat.rows(t)) {
      if (n.no_use !== 'YES') nodes.push([t, n]);
    }
  }
  const byLink = new Map();
  for (const [t, n] of nodes) {
    const lk = n.node_multiple_link || '';
    if (!byLink.has(lk)) byLink.set(lk, [t, n]);
  }
  const chapters = [];
  for (const t of chapTabs) {
    for (const r of cat.rows(t)) {
      if (r.link_story_map_node_key) chapters.push(r);
    }
  }
  chapters.sort((a, b) => b.link_story_map_node_key.length - a.link_story_map_node_key.length);
  const chapByHead = new Map();
  for (const ch of chapters) {
    const head = ch.link_story_map_node_key.split('_', 1)[0];
    let arr = chapByHead.get(head);
    if (!arr) { arr = []; chapByHead.set(head, arr); }
    arr.push(ch);
  }
  const monNames = new Map(), fightCache = new Map(), tierCache = new Map();
  const chapterOf = nid => {
    const head = nid.split('_', 1)[0];
    return (chapByHead.get(head) || []).find(r => nid.startsWith(r.link_story_map_node_key + '_')) || null;
  };
  const names = new Map(playableCombatants(cat).map(c => [String(c.id), c.name]));
  const groupOf = (table, nid) =>
    (table.includes('trauma') || nid.startsWith('trc_') || nid.startsWith('sn_trc_')) ? 'Character Stories'
      : (table.includes('event') || nid.startsWith('event_')) ? 'Event Stories' : 'Main Story';

  const out = [];
  const listed = new Set();
  const add = (key, table, nid, node, code, name, sort, sub = '', lv = null) => {
    const ch = chapterOf(nid);
    let chName = ch ? (cat.text(ch.name || '') || '') : '';
    const grp = groupOf(table, nid);
    if (grp === 'Character Stories') {
      const norm = nid.replace('sn_trc_', 'trc_');
      const who = norm.includes('_') ? names.get(norm.split('_')[1]) : null;
      if (who && chName && !chName.includes(who)) chName = `${who} · ${chName}`;
    }
    if (!chName) {
      const parts = nid.split('_');
      chName = (grp === 'Main Story' && parts.length > 3)
        ? `Chapter ${parts[2]}-${parts[3]}`
        : (parts.length > 2 ? parts.slice(0, -2).join('_') : nid);
    }
    out.push({
      id: key, code, name,
      chapter: ch ? ch.id : chName,
      chapter_name: chName,
      chapter_order: ch ? intNum(ch.order) : 0,
      part: ch ? intNum(ch.part) : 0,
      difficulty: grp, sort,
      ui_chapter: intNum(node?.ui_chapter),
      image_bg: node?.image_bg || '',
      kind: 'story_fight', sub, lv,
    });
  };

  for (const [t, n] of nodes) {
    if (n.node_type !== 'STORY_NODE_TYPE_SIMULATION' || (!t.includes('trauma') && !t.includes('event'))) continue;
    const link = n.node_multiple_link || '';
    const sim = cat.row(S.T_SIM, link);
    if (!sim) continue;
    const tail = n.id.includes('_') ? n.id.slice(n.id.lastIndexOf('_') + 1) : n.id;
    add(
      S.SSIM_PREFIX + link, t, n.id, n,
      cat.text(n.code_title || '') || ('#' + tail),
      cat.text(n.name || '') || '',
      intNum(n.sort_order),
      simEnemies(cat, link, monNames, fightCache),
      tierLv(cat, sim.link_tier_monster_stat_id, false, tierCache)
    );
  }
  for (const t of S.T_CONTENTS) {
    if (!contentTabs.has(t)) continue;
    for (const r of cat.rows(t)) {
      if (r.contents_type !== 'EPISODE_CONTENT_BATTLE') continue;
      const tn = byLink.get(r.group || '') || null;
      const node = tn ? tn[1] : null;
      if (node && node.node_type === 'STORY_NODE_TYPE_SIMULATION') continue;
      const nid = node ? node.id : r.group;
      const gtail = r.group.includes('node_') ? r.group.slice(r.group.lastIndexOf('node_') + 5) : r.group;
      const code = cat.text(node?.code_title || '') || gtail.replaceAll('_', '-');
      const team = r.team_type || '';
      const sub = team.startsWith('STORY_TEAM') ? 'story team' : '';
      const grp = groupOf(tn ? tn[0] : t, nid);
      listed.add(`${grp}|${r.contents_multiple_link}`);
      const rtail = r.id.slice(r.id.lastIndexOf('_') + 1);
      add(
        S.SC_PREFIX + r.id, tn ? tn[0] : t, nid, node, code,
        fightNames(cat, r.contents_multiple_link, monNames, fightCache),
        intNum(node?.sort_order) * 10 + intNum(rtail),
        sub,
        tierLv(cat, r.link_tier_monster_stat_id, true, tierCache)
      );
    }
  }
  let simulations = null;
  const orderedContents = S.T_CONTENTS.slice().sort((a, b) => (a.includes('(story)') ? 0 : 1) - (b.includes('(story)') ? 0 : 1));
  for (const t of orderedContents) {
    if (!contentTabs.has(t)) continue;
    for (const r of cat.rows(t)) {
      if (r.contents_type !== 'EPISODE_CONTENT_ENCOUNTER') continue;
      const tn = byLink.get(r.group || '') || null;
      const node = tn ? tn[1] : null;
      if (!node || node.node_type === 'STORY_NODE_TYPE_SIMULATION') continue;
      const grp = groupOf(tn[0], node.id);
      const team = r.team_type || '';
      const ntail = node.id.includes('node_') ? node.id.slice(node.id.lastIndexOf('node_') + 5) : node.id;
      const code = cat.text(node.code_title || '') || ntail.replaceAll('_', '-');
      if (!simulations) {
        simulations = new Map();
        for (const sr of cat.rows('simulate_battle@simulate_battle')) simulations.set(sr.id, sr);
      }
      const fights = encounterFights(cat, r.contents_multiple_link || '', simulations);
      const rtail = r.id.slice(r.id.lastIndexOf('_') + 1);
      const sortBase = intNum(node.sort_order) * 10 + (/^\d+$/.test(rtail) ? Number(rtail) : 0);
      for (let i = 0; i < fights.length; i++) {
        const f = fights[i];
        const lk = `${grp}|${f.battle}`;
        if (listed.has(lk)) continue;
        listed.add(lk);
        let sub = team.startsWith('STORY_TEAM') ? 'story team' : '';
        if (f.smb) sub = 'scripted fight (fixed deck in game)';
        add(
          `${S.SE_PREFIX}${r.id}:${i}`, tn[0], node.id, node, code,
          fightNames(cat, f.battle, monNames, fightCache),
          sortBase, sub,
          tierLv(cat, r.link_tier_monster_stat_id, true, tierCache)
        );
      }
    }
  }
  const common = new Map();
  for (const s of out) if (s.name) common.set(s.name, (common.get(s.name) || 0) + 1);
  for (const s of out) {
    if (s.name && (common.get(s.name) || 0) >= 5 && s.sub !== 'story team') {
      s.name = s.sub || s.name;
      s.sub = '';
    }
  }
  const order = { 'Main Story': 0, 'Character Stories': 1, 'Event Stories': 2 };
  out.sort((a, b) =>
    order[a.difficulty] - order[b.difficulty] ||
    a.part - b.part ||
    a.chapter_order - b.chapter_order ||
    cmpStr(a.chapter, b.chapter) ||
    cmpStr(a.code, b.code) ||
    a.sort - b.sort ||
    cmpStr(a.id, b.id)
  );
  cat.extras._storyFights = out;
  return out;
}

export function storyStages(cat) {
  let fights = [];
  try { fights = storyFights(cat); } catch (_) { fights = []; }
  return [...battleMissionStages(cat), ...fights];
}

function simMonsters(cat, listRow) {
  const t = listRow.stage_type === 'STAGE_TYPE_BOSS' ? S.T_BOSS : S.T_WAVE;
  const comp = cat.row(t, listRow.stage_1_multiple_link || '') || {};
  const bids = ('target_link_monster_id' in comp) ? [comp.link_battle_id] : lst(comp.link_battle_id || '');
  const out = [], seen = new Set();
  for (const bid of bids) {
    const b = S.battleRow(cat, bid) || {};
    for (let i = 0; i < 5; i++) {
      const mid = b[`slot${i}_monster_multiple_link`];
      if (b[`slot${i}_type`] !== 'BATTLE_SLOT_TYPE_ID' || !mid || seen.has(mid)) continue;
      seen.add(mid);
      const mr = cat.row('monster', mid) || {};
      const md = cat.row('model_define@model_define', mr.link_model_define_id || '') || {};
      const th = md.thumbnail || '';
      const portrait = (th.startsWith('face_mob_') ? th.slice(9) : th) || mr.link_model_define_id || '';
      out.push({
        id: mid, name: cat.text(mr.name || '') || mid,
        grade: mr.grade || '', model: mr.link_model_define_id || '', portrait,
        face: (th && th !== 'none') ? `face/mob/face/${th}.sct` : '',
      });
    }
  }
  return out;
}

function leadMeta(cat, stageType, compId, monsters) {
  if (!monsters || !monsters.length) return {};
  const isBossStage = stageType === 'STAGE_TYPE_BOSS';
  const comp = cat.row(isBossStage ? S.T_BOSS : S.T_WAVE, compId || '') || {};
  const leadId = isBossStage ? (comp.target_link_monster_id || '') : (comp.link_monster_id || '');
  let idx = (leadId && leadId !== 'none') ? monsters.findIndex(m => m.id === leadId) : -1;
  if (idx < 0) {
    for (let i = monsters.length - 1; i >= 0; i--) {
      if (monsters[i].grade === 'GRADE_BOSS') { idx = i; break; }
    }
  }
  if (idx < 0) idx = 0;
  const lead = monsters[idx];
  const out = {};
  if (idx > 0) out.lead_idx = idx;
  if ((isBossStage || lead.grade === 'GRADE_BOSS') && lead.model) {
    const crop = `face/mob/portrait_boss_crop_${lead.portrait || lead.model}.sct`;
    if (cat.exists(crop)) out.boss_art = crop;
  }
  return out;
}

export function simulationMenu(cat) {
  if (cat.extras._simMenu) return cat.extras._simMenu;
  const rowsByKey = new Map();
  for (const r of cat.rows(S.T_SIM_LIST)) {
    const ui = r.id.lastIndexOf('_');
    const k = ui >= 0 ? r.id.slice(0, ui) : r.id;
    let a = rowsByKey.get(k);
    if (!a) { a = []; rowsByKey.set(k, a); }
    a.push(r);
  }
  const cats = cat.rows(S.T_SIM_CAT);
  const defs = cat.rows(S.T_SIM_DEF).slice().sort((a, b) => intNum(a.sort) - intNum(b.sort));
  const out = [];
  for (const d of defs) {
    const key = d.link_simulation_content_category_key || d.id;
    const cands = cats.filter(c => c.id.startsWith(key + '_')).sort((a, b) => intNum(a.sort) - intNum(b.sort));
    const groups = [];
    for (const c of cands) {
      const lk = c.link_simulation_content_list_key || '';
      const rawEnts = rowsByKey.get(lk);
      if (!rawEnts || !rawEnts.length) continue;
      const ents = rawEnts.slice().sort((a, b) => intNum(a.difficulty) - intNum(b.difficulty));
      const title = cat.text(ents[0].title || '') || lk;
      const monsters = simMonsters(cat, ents[0]);
      groups.push({
        id: c.id, key: lk, title,
        icon: ents[0].btn_icon_name || '',
        stage_type: ents[0].stage_type,
        monsters,
        ...leadMeta(cat, ents[0].stage_type, ents[0].stage_1_multiple_link, monsters),
        levels: ents.map(r => ({
          id: S.SIM_PREFIX + r.id,
          difficulty: intNum(r.difficulty),
          tier: r.link_tier_monster_stat_id,
          lv: tierLv(cat, r.link_tier_monster_stat_id),
          ps: r.link_powerstep_define_id,
        })),
      });
    }
    out.push({
      id: d.id, title: cat.text(d.title || '') || d.id,
      sub_title: cat.text(d.sub_title || '') || '',
      banner: d.btn_img || '', thumb: d.btn_thumbnail || '',
      groups,
    });
  }
  cat.extras._simMenu = out;
  return out;
}

function grPhaseMeta(cat, d, ph) {
  const p = ph === 1 ? 'stage_' : 'stage_2_';
  const compId = d[p + 'multiple_link'];
  if (!compId || compId === 'none') return null;
  const comp = cat.row(S.T_BOSS, compId) || {};
  const tm = cat.row('monster', comp.target_link_monster_id || '') || {};
  return {
    p, compId, comp,
    title: cat.text(tm.name || '') || cat.text(comp.name || '') || d.id,
    gim: plain(cat.text(d[`rank_title_${ph}`] || '') || ''),
    tip: plain((cat.text(d[`rank_tip_${ph}`] || '') || '').replaceAll('<br>', ' ')),
  };
}

export function challengeMenu(cat) {
  if (cat.extras._challengeMenu) return cat.extras._challengeMenu;
  const who = new Map();
  if (cat.hasTable(T_BASE)) {
    for (const r of cat.rows(T_BASE)) who.set(String(r.id), cat.text(r.name || '') || String(r.id));
  }
  const monsCache = new Map(), tierCache = new Map();
  const mons = (stageType, comp) => {
    const k = `${stageType}|${comp}`;
    if (!monsCache.has(k)) {
      try { monsCache.set(k, simMonsters(cat, { stage_type: stageType, stage_1_multiple_link: comp })); }
      catch (_) { monsCache.set(k, []); }
    }
    return monsCache.get(k);
  };
  const lvl = (key, label, tier, n) => ({
    id: key, difficulty: n, label, tier,
    lv: tierLv(cat, tier, false, tierCache), ps: null,
  });
  const grp = (gid, title, section, stageType, comp, levels, { sub = '', rule = '', desc = '', ...rest } = {}) => {
    const monsters = mons(stageType, comp);
    return {
      id: gid, key: gid, title, section, icon: '', stage_type: stageType,
      monsters, ...leadMeta(cat, stageType, comp, monsters), levels, sub, rule, desc, ...rest,
    };
  };
  const content = (cid, title, subTitle, lvName, groups) => ({
    id: cid, title, sub_title: subTitle, banner: '', thumb: '', sec: 'Game Modes',
    lv_name: lvName, groups,
  });

  const out = [];

  // Spiral Tower
  if (cat.hasTable(S.T_TOWER)) {
    const towers = new Map();
    if (cat.hasTable(S.T_TOWER_DEF)) for (const r of cat.rows(S.T_TOWER_DEF)) towers.set(r.id, r);
    const rows = cat.rows(S.T_TOWER).slice().sort((a, b) =>
      cmpStr(a.link_tower_define_id || '', b.link_tower_define_id || '') ||
      intNum(a.floor_number) - intNum(b.floor_number)
    );
    const gs = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.stage_type !== 'STAGE_TYPE_WAVE' && r.stage_type !== 'STAGE_TYPE_BOSS') continue;
      const f = intNum(r.floor_number);
      let last = f;
      for (let j = i + 1; j < rows.length; j++) {
        const r2 = rows[j];
        if (r2.stage_type === 'STAGE_TYPE_WAVE' || r2.stage_type === 'STAGE_TYPE_BOSS' ||
            r2.link_tower_define_id !== r.link_tower_define_id) break;
        last = intNum(r2.floor_number, last);
      }
      const tw = towers.get(r.link_tower_define_id) || {};
      const dl = r.difficulty_level || '';
      const d = dl.slice(dl.lastIndexOf('_') + 1);
      gs.push(grp(
        'tw_' + r.id, last > f ? `Floors ${f}–${last}` : `Floor ${f}`,
        cat.text(tw.name || '') || r.link_tower_define_id || 'Tower',
        r.stage_type, r.stage_multiple_link,
        [lvl(S.TW_PREFIX + r.id, `F${f}`, r.link_tier_monster_stat_id, f)],
        { sub: /^\d+$/.test(d) ? `Difficulty ${d}` : '' }
      ));
    }
    if (gs.length) out.push(content('ch_tower', 'Spiral Tower', 'Tower floors', 'Floor', gs));
  }

  // Hyperspace
  if (cat.hasTable(S.T_HYPER)) {
    const seasons = cat.hasTable(S.T_HYPER_SEASON) ? cat.rows(S.T_HYPER_SEASON) : [];
    const rows = cat.rows(S.T_HYPER);
    const clk = s => s.link_hyperspace_content_list_key || s.content_list_key;
    const keys = seasons.map(clk).filter(Boolean).reverse();
    const keySet = new Set(keys);
    const extra = Array.from(new Set(rows.map(r => r.group))).filter(k => !keySet.has(k)).sort().reverse();
    keys.push(...extra);
    const sea = new Map();
    for (const s of seasons) { const k = clk(s); if (k) sea.set(k, s); }
    const rowsByGroup = new Map();
    for (const r of rows) {
      let a = rowsByGroup.get(r.group);
      if (!a) { a = []; rowsByGroup.set(r.group, a); }
      a.push(r);
    }
    const gs = [];
    for (const k of keys) {
      const s = sea.get(k) || {};
      let title = plain(cat.text(s.content_desc || '') || '')
        .replace(/^(Hyperdimensional Basin|Hyperspace Basin|Basin of Hyperspace)\s*-\s*/, '');
      if (!title) {
        const sid = s.id || '';
        const m1 = /^hyperspace_02_(\d+)$/.exec(sid);
        const m2 = /^hyper_(\d+)$/.exec(sid);
        title = m1 ? `Twilight ${Number(m1[1])}` : m2 ? `Twilight Season ${Number(m2[1])}` : (sid || k);
      }
      const rule = [1, 2, 3].map(i => plain(cat.text(s[`singularity_${i}_desc`] || '') || '')).filter(Boolean).join(' / ');
      for (const r of rowsByGroup.get(k) || []) {
        const lv = [1, 2]
          .filter(n => r[`team_${n}_stage_multiple_link`] && r[`team_${n}_stage_multiple_link`] !== 'none')
          .map(n => lvl(`${S.HS_PREFIX}${r.id}:${n}`, `Team ${n}`, r[`team_${n}_link_tier_monster_stat_id`], n));
        if (!lv.length) continue;
        const ego = [1, 2]
          .filter(n => r[`team_${n}_stage_ego`] && r[`team_${n}_stage_ego`] !== 'none')
          .map(n => `T${n} ${titleCase(r[`team_${n}_stage_ego`])}`).join(' · ');
        const g = grp('hs_' + r.id, cat.text(r.title || '') || r.id, title,
          r.team_1_stage_type, r.team_1_stage_multiple_link, lv, { sub: ego, rule });
        const si = S.singularityInfo(cat, r);
        if (si) g.sing = si.options.map(o => ({ i: o.i, desc: o.desc, cond: o.cond_desc }));
        gs.push(g);
      }
    }
    if (gs.length) out.push(content('ch_hyper', 'Hyperspace', 'Basins, two teams each', 'Team', gs));
  }

  // Monster Arena
  if (cat.hasTable(S.T_ARENA)) {
    const tours = cat.rows(S.T_ARENA_TOUR);
    const mains = cat.rows(S.T_ARENA_MAIN);
    const subs = cat.rows(S.T_ARENA_SUB);
    const gs = [], arenaSeasons = {};
    const arenas = cat.rows(S.T_ARENA).slice().sort((a, b) => cmpStr(b.id, a.id));
    for (const a of arenas) {
      const n = a.id.slice(a.id.lastIndexOf('_') + 1);
      const sec = `Season ${n}`;
      const tk = (a.link_event_arena_main_tournament_key || '?') + '_';
      const ts = tours.filter(t => t.id.startsWith(tk)).sort((x, y) => intNum(x.tournament_order) - intNum(y.tournament_order));
      for (const t of ts) {
        const bk = (t.link_event_arena_main_battle_key || '?') + '_';
        const bs = mains.filter(b => b.id.startsWith(bk)).sort((x, y) => intNum(x.main_battle_order) - intNum(y.main_battle_order));
        if (!bs.length) continue;
        const lv = bs.map(b => lvl(S.EA_PREFIX + b.id, `R${b.main_battle_order}`, b.link_tier_monster_stat_id, intNum(b.main_battle_order)));
        const rule = plain(cat.text(t.tournament_rule_desc || '') || '');
        const g = grp('ea_' + t.id, cat.text(t.title || '') || t.id, sec, 'STAGE_TYPE_WAVE',
          bs[0].link_wave_mode_stage_component_id, lv, {
            sub: titleCase(t.tournament_type || ''),
            rule: rule === 'No Arena Rules' ? '' : rule,
          });
        g.arena_season = a.id;
        g.arena_recommend = t.recommend_link_event_arena_strategy_id;
        if (!(a.id in arenaSeasons)) arenaSeasons[a.id] = S.arenaSeasonData(cat, a);
        gs.push(g);
      }
      const sk = (a.link_event_arena_sub_battle_key || '?') + '_';
      const sb = subs.filter(b => b.id.startsWith(sk)).sort((x, y) => intNum(x.sub_battle_order) - intNum(y.sub_battle_order));
      for (const b of sb) {
        gs.push(grp('ea_' + b.id, cat.text(b.title || '') || b.id, sec + ' · side battles',
          'STAGE_TYPE_WAVE', b.link_wave_mode_stage_component_id,
          [lvl(S.EA_PREFIX + b.id, '1', b.link_tier_monster_stat_id, 1)]));
      }
    }
    if (gs.length) {
      const c = content('ch_arena', 'Monster Arena', 'Tournaments and side battles', 'Round', gs);
      c.arena = arenaSeasons;
      out.push(c);
    }
  }

  // Trials + event missions
  {
    const gs = [];
    if (cat.hasTable(S.T_TRIAL)) {
      for (const r of cat.rows(S.T_TRIAL)) {
        const lv = [1, 2]
          .filter(n => r[`stage_${n}_multiple_link`] && r[`stage_${n}_multiple_link`] !== 'none')
          .map(n => lvl(`${S.TR_PREFIX}${r.id}:${n}`, `Stage ${n}`, r.link_tier_monster_stat_id, n));
        if (lv.length) {
          const cid = String(r.link_char_base_id || '');
          gs.push(grp('tr_' + r.id, who.get(cid) || cid, 'Character trials', r.stage_1_type, r.stage_1_multiple_link, lv, {
            desc: plain(cat.text(r.main_desc || '') || ''),
            rule: 'Team switch below: your own team, or the trial\'s preset team with its cards and buff.',
          }));
        }
      }
    }
    if (cat.hasTable(S.T_EVM)) {
      for (const r of cat.rows(S.T_EVM)) {
        const cid = String(r.link_char_base_id || '');
        gs.push(grp('em_' + r.id, who.get(cid) || r.id, 'Event battles', r.stage_1_type, r.stage_1_multiple_link,
          [lvl(S.EM_PREFIX + r.id, '1', r.link_tier_monster_stat_id, 1)], { sub: r.id }));
      }
    }
    if (gs.length) out.push(content('ch_trials', 'Trials', 'Character trials, event battles', 'Stage', gs));
  }

  // Full-Scale Offensive
  if (cat.hasTable(S.T_FSO_LIST) && cat.hasTable(S.T_FSO_DEF)) {
    const egoNm = { RED: 'love', GREEN: 'norms', BLUE: 'narcissism', ORANGE: 'instinct', PURPLE: 'creed' };
    const defs = cat.rows(S.T_FSO_DEF).slice().sort((a, b) => cmpStr(b.id, a.id));
    const fsoByDef = new Map();
    for (const r of cat.rows(S.T_FSO_LIST)) {
      const k = r.link_remnants_boss_penalty_define_id || '';
      let a = fsoByDef.get(k); if (!a) { a = []; fsoByDef.set(k, a); }
      a.push(r);
    }
    const gs = [];
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      const n = Number(d.id.slice(-3).replace(/\D/g, '') || 0);
      const mt = d.max_turn;
      const sec = `Season ${n - 1}` + (i === 0 ? ' · current' : '') + (mt ? ` · ${mt} turns` : '');
      const dr = (fsoByDef.get(d.id) || []).slice().sort((a, b) => intNum(a.sort) - intNum(b.sort));
      for (const r of dr) {
        let info;
        try { info = S.fsoInfo(cat, r); } catch (_) { continue; }
        const comp = cat.row(S.T_BOSS, r.stage_multiple_link || '') || {};
        const eg = r.stage_ego || '';
        const egn = eg in egoNm ? (cat.text('ego_' + egoNm[eg]) || titleCase(eg)) : '';
        const cap = info.card_cap;
        const extra = [
          `Score: damage counts in full until ${fmtInt(info.score_inflection)}, then slows toward ${fmtInt(info.score_cap)}; x${fmtG(1 + info.difficulty_bonus)} with the difficulty bonus`,
        ];
        if (cap >= 0) extra.push(`one card use scores at most ${fmtInt(cap)} damage`);
        const tm = cat.row('monster', comp.target_link_monster_id || '') || {};
        const title = cat.text(tm.name || '') || cat.text(comp.name || '') || r.id;
        const limitless = comp.boss_type === 'LIMITLESS';
        gs.push(grp(
          'fso_' + r.id, title, sec, r.stage_type, r.stage_multiple_link,
          [lvl(S.FSO_PREFIX + r.id, 'Fight', r.link_tier_monster_stat_id, 1)],
          {
            sub: (egn ? `Weak to ${egn} · ` : '') + (limitless ? 'infinite HP' : 'killable boss'),
            rule: [...info.rules, ...extra].join(' · '),
            desc: (limitless
              ? `The boss cannot die: deal as much damage as you can in ${mt || '?'} turns.`
              : `Defeat the boss or deal as much damage as you can in ${mt || '?'} turns.`)
              + ` Stars at ${info.stars.map(fmtInt).join(', ')} points.`,
          }
        ));
      }
    }
    if (gs.length) {
      out.unshift(content('ch_fso', 'Full-Scale Offensive', 'Timed boss score fights', 'Fight', gs));
    }
  }

  // Nebula Distortion
  if (cat.hasTable(S.T_ND_LIST) && cat.hasTable(S.T_ND_DEF)) {
    const tiersByDef = new Map();
    for (const r of cat.rows(S.T_ND_LIST)) {
      const k = r.link_disaster_boss_penalty_define_id || '';
      let a = tiersByDef.get(k); if (!a) { a = []; tiersByDef.set(k, a); }
      a.push(r);
    }
    const seasons = cat.hasTable(S.T_ND_SEASON) ? cat.rows(S.T_ND_SEASON).slice().sort((a, b) => cmpStr(b.id, a.id)) : [];
    const defs = cat.rows(S.T_ND_DEF);
    const singLv = S.ndSingularityLevel(cat);
    const gs = [];
    for (let si = 0; si < seasons.length; si++) {
      const se = seasons[si];
      const k = se.link_disaster_boss_penalty_define_key || '?';
      const n = Number(se.id.slice(-2).replace(/\D/g, '') || 0);
      const sec = `Season ${n} · ${cat.text(se.title || '') || se.id}` + (si === 0 ? ' · current' : '');
      const ds = defs.filter(d => d.id.startsWith(k + '_')).sort((a, b) => intNum(a.sort) - intNum(b.sort));
      for (const d of ds) {
        if (ok(d.link_disaster_boss_penalty_list_key) && d.link_disaster_boss_penalty_list_key !== d.id) continue;
        const tiers = (tiersByDef.get(d.id) || []).slice().sort((a, b) => intNum(a.level) - intNum(b.level));
        if (!tiers.length) continue;
        const isWave = d.stage_type === 'STAGE_TYPE_WAVE';
        const comp = cat.row(isWave ? S.T_WAVE : S.T_BOSS, d.stage_multiple_link || '') || {};
        const bossMonId = isWave ? (comp.link_monster_id || '') : (comp.target_link_monster_id || '');
        const tm = cat.row('monster', bossMonId) || {};
        const title = cat.text(tm.name || '') || cat.text(comp.name || '') || d.id;
        const gim = plain(cat.text(d.penalty_title_1 || '') || '');
        const tip = plain((cat.text(d.penalty_tip_1 || '') || '').replaceAll('<br>', ' '));
        const hasSingStage = ok(d.singularity_stage_multiple_link) && Number(d.singularity_stage_multiple_link) > 0;
        const g = grp(
          'nd_' + d.id, title, sec, d.stage_type, d.stage_multiple_link,
          tiers.map(r => {
            const lv = intNum(r.level);
            const lbl = (lv === singLv && hasSingStage) ? `T${lv} · Singularity` : `Tier ${r.level}`;
            return lvl(S.ND_PREFIX + r.id, lbl, r.link_tier_monster_stat_id, lv);
          }),
          { sub: gim, desc: tip }
        );
        g.nd_mods = S.ndMods(cat, d).map(m => ({ i: m.i, desc: m.desc, score: m.score, target: m.target }));
        if (ok(d.singularity_link_penalty_eff_key) && d.singularity_link_penalty_eff_key !== d.link_penalty_eff_key) {
          g.nd_mods_sing = S.ndMods(cat, d, d.singularity_link_penalty_eff_key).map(m => ({ i: m.i, desc: m.desc, score: m.score, target: m.target }));
          g.nd_sing_level = singLv;
        }
        gs.push(g);
      }
    }
    if (gs.length) {
      const at = out.length && out[0].id === 'ch_fso' ? 1 : 0;
      out.splice(at, 0, content('ch_nd', 'Nebula Distortion', 'Season bosses, tiers and difficulty modifiers', 'Tier', gs));
    }
  }

  // Great Rift + Hunt
  if (cat.hasTable(S.T_GR_LIST) && cat.hasTable(S.T_GR_DEF) && cat.hasTable(S.T_ND_SEASON)) {
    const grByDef = new Map();
    for (const r of cat.rows(S.T_GR_LIST)) {
      const k = r.link_disaster_boss_rank_define_id || '';
      let a = grByDef.get(k); if (!a) { a = []; grByDef.set(k, a); }
      a.push(r);
    }
    const defs = cat.rows(S.T_GR_DEF);
    const t1 = intNum(S.disasterMeta(cat, 'boss_rank_turn_limit', 10));
    const t2 = intNum(S.disasterMeta(cat, 'boss_rank_turn_limit_2', 5));
    const addMax = intNum(S.disasterMeta(cat, 'boss_rank_turn_add_max', 3));
    const gs = [];
    const seen = new Set(), placeholder = new Set();
    for (const se of cat.rows(S.T_ND_SEASON).slice().sort((a, b) => cmpStr(a.id, b.id))) {
      const k = se.link_disaster_boss_rank_define_key || '?';
      const sts = defs.filter(d => d.id.startsWith(k + '_')).map(d => `${d.stage_multiple_link}|${d.stage_2_multiple_link}`);
      if (sts.length && sts.every(x => seen.has(x))) placeholder.add(se.id);
      for (const x of sts) seen.add(x);
    }
    const seasonsDesc = cat.rows(S.T_ND_SEASON).slice().sort((a, b) => cmpStr(b.id, a.id));
    for (let si = 0; si < seasonsDesc.length; si++) {
      const se = seasonsDesc[si];
      if (placeholder.has(se.id)) continue;
      const k = se.link_disaster_boss_rank_define_key || '?';
      const n = Number(se.id.slice(-2).replace(/\D/g, '') || 0);
      const sec = `Season ${n} · ${cat.text(se.title || '') || se.id}` + (si === 0 ? ' · current' : '');
      const ds = defs.filter(d => d.id.startsWith(k + '_')).sort((a, b) => cmpStr(a.id, b.id));
      for (const d of ds) {
        const levels = (grByDef.get(d.id) || []).slice().sort((a, b) => intNum(a.level) - intNum(b.level));
        if (!levels.length) continue;
        const rank = Number(d.id.slice(-2).replace(/\D/g, '') || 1);
        let info;
        try { info = S.grInfo(cat, levels[0], d, 2); } catch (_) { continue; }
        for (const ph of [1, 2]) {
          const pm = grPhaseMeta(cat, d, ph);
          if (!pm) continue;
          const { p, compId, comp, title, gim, tip } = pm;
          const lim = ph === 1
            ? `${t1} turns; won when the boss falls`
            : `${t2} turns + up to ${addMax} left over from the Vanguard; ` +
              (comp.boss_type === 'LIMITLESS' ? 'the boss cannot die' : 'the boss keeps coming back');
          const bon = levels.map(r => 'x' + fmtG(1 + num(d[`rank_difficulty_bonus_${r.level}`]))).join('/');
          const extra = [`Difficulty bonus ${bon} by level`];
          if (ph === 2) {
            extra.push(info.score_inflection > 1
              ? `score from damage: full until ${fmtInt(info.score_inflection)}, then slows toward ${fmtInt(info.score_cap)}`
              : `score from damage: less and less as it adds up (toward ${fmtInt(info.score_cap)})`);
            if (info.shield_rev > 0 || info.heal_rev > 0) {
              extra.push(`Shield-blocked damage x${fmtG(info.shield_rev)}, healing x${fmtG(info.heal_rev)} also score`);
            }
          }
          const caps = Array.from(new Set(
            levels.map(r => d[`rank_max_damageforscore_${r.level}`]).filter(v => v && v !== '-1')
          )).sort((a, b) => Number(a) - Number(b));
          if (caps.length) extra.push(`one card use scores at most ${caps.join(', ')} damage`);
          if (ph === 1 && levels.some(r => String(d[`phase_1_score_max_${r.level}`] || '-1') !== '-1')) {
            extra.push('the Vanguard damage score has a cap per level');
          }
          const g = grp(
            `gr_${d.id}_${ph}`, `${title} · ${PHASE_NAMES[ph]}`, sec, d[p + 'type'], compId,
            levels.map(r => lvl(
              `${S.GR_PREFIX}${r.id}:${ph}`,
              levels.length === 1 ? 'Challenge' : (LEVEL_NAMES[intNum(r.level)] || r.level),
              r.link_tier_monster_stat_id, intNum(r.level)
            )),
            {
              sub: `Rank ${rank}` + (gim ? ` · ${gim}` : ''),
              rule: [...info.rules, ...extra].join(' · '),
              desc: `${lim}. ${tip}`.trim(),
              gr_mode: 'challenge',
              gr_pair: `gr_${d.id}`,
              gr_phase: ph,
              gr_rank: rank,
              gr_boss: title,
              gr_gimmick: gim,
              gr_season: n,
              gr_turns: ph === 1 ? t1 : t2,
              gr_add_max: ph === 2 ? addMax : 0,
              gr_limitless: ph === 2 && comp.boss_type === 'LIMITLESS',
              gr_team_rules: info.rules,
            }
          );
          if (ph === 2) g.gr_bonus = addMax;
          gs.push(g);
        }
      }
    }
    if (cat.hasTable(S.T_GH_LIST) && cat.hasTable(S.T_GH_DEF)) {
      const ghByDef = new Map();
      for (const r of cat.rows(S.T_GH_LIST)) {
        const k = r.link_disaster_boss_rank_hunt_define_id || '';
        let a = ghByDef.get(k); if (!a) { a = []; ghByDef.set(k, a); }
        a.push(r);
      }
      const ghSeen = new Set(), ghPlaceholder = new Set();
      const ghDefs = cat.rows(S.T_GH_DEF).slice().sort((a, b) => cmpStr(a.id, b.id));
      const ghBySeason = new Map();
      for (const d of ghDefs) {
        const sid = String(d.id || '').replace(/_hunt_\d+$/, '');
        let a = ghBySeason.get(sid); if (!a) { a = []; ghBySeason.set(sid, a); }
        a.push(d);
      }
      for (const [sid, sdefs] of Array.from(ghBySeason.entries()).sort((a, b) => cmpStr(a[0], b[0]))) {
        const sts = sdefs.map(d => `${d.stage_multiple_link}|${d.stage_2_multiple_link}`);
        if (sts.length && sts.every(x => ghSeen.has(x))) ghPlaceholder.add(sid);
        for (const x of sts) ghSeen.add(x);
      }
      for (const d of ghDefs) {
        const sid = String(d.id || '').replace(/_hunt_\d+$/, '');
        if (ghPlaceholder.has(sid)) continue;
        const rows = ghByDef.get(d.id) || [];
        if (!rows.length) continue;
        let info;
        try { info = S.huntInfo(cat, rows[0], d, 2); } catch (_) { continue; }
        const sec = `Season ${info.season_n || 0} · ${info.season_name || ''} · Hunt`;
        for (const ph of [1, 2]) {
          const pm = grPhaseMeta(cat, d, ph);
          if (!pm) continue;
          const { p: pp, compId, title, gim, tip } = pm;
          const lim = ph === 1
            ? `${t1} turns; won when the boss falls`
            : `${t2} turns + up to ${addMax} left over from the Vanguard; the boss can die`;
          const g = grp(
            `gh_${d.id}_${ph}`, `${title} · ${PHASE_NAMES[ph]} (Hunt)`, sec, d[pp + 'type'], compId,
            rows.map(r => lvl(`${S.GH_PREFIX}${r.id}:${ph}`, 'Hunt', r.link_tier_monster_stat_id, 1)),
            {
              sub: `Hunt ${info.rank || ''}` + (gim ? ` · ${gim}` : ''),
              rule: info.rules.join(' · '),
              desc: `${lim}. ${tip}`.trim(),
              gr_mode: 'hunt',
              gr_pair: `gh_${d.id}`,
              gr_phase: ph,
              gr_rank: info.rank || 1,
              gr_boss: title,
              gr_gimmick: gim,
              gr_season: info.season_n || 5,
              gr_turns: ph === 1 ? t1 : t2,
              gr_add_max: ph === 2 ? addMax : 0,
              gr_limitless: false,
              gr_team_rules: info.rules,
            }
          );
          if (ph === 2) g.gr_bonus = addMax;
          gs.push(g);
        }
      }
    }
    if (gs.length) {
      const ndIdx = out.findIndex(c => c.id === 'ch_nd');
      const at = ndIdx >= 0 ? ndIdx + 1 : out.length;
      out.splice(at, 0, content('ch_gr', 'Great Rift', 'Season bosses · Challenge & Hunt · Vanguard + Rearguard', 'Level', gs));
    }
  }

  cat.extras._challengeMenu = out;
  return out;
}
