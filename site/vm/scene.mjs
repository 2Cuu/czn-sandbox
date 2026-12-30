// Battlefield scene graph and asset preload descriptor builder.
// Resolves battlefields (.sfgm/.xyz/.battletemplate), member & monster art,
// card art, WebP cut-in durations, and deck motion preload snapshots.

import { lst, num } from './catalog.mjs?v=0.5.0';
import {
  battleRow,
  challengeSource,
  contentsRow,
  CU_DEFAULT_BG,
  customLayout,
  encounterFight,
  isChallengeKey,
  ND_PREFIX,
  ndBattleOverrides,
  parseCustom,
  stageFor,
  T_CONTENTS,
  templateId,
} from './stages.mjs?v=0.5.0';
import { storyStages } from './roster.mjs?v=0.5.0';

const EGO_FRAME = {
  PURPLE: 'creed', ORANGE: 'instinct', RED: 'love', BLUE: 'narcissism', GREEN: 'norms',
};
const RARITY_MAP = {
  RARITY_COMMON: 'common', RARITY_RARE: 'rare', RARITY_UNIQUE: 'unique', RARITY_LEGEND: 'legend',
};
const CATEGORY_MAP = {
  CARD_ATK: 'atk', CARD_SKILL: 'skill', CARD_POWER: 'power', CARD_CURSE: 'curse',
  CARD_ABNORM: 'abnorm', CARD_POTION: 'potion', CARD_COLLAPSE: 'collapse',
  CARD_COOK1: 'cook1', CARD_COOK2: 'cook2', CARD_COOK3: 'cook3',
};
const FORMATION_RANK = {
  FORMATION_FRONT: 0, FORMATION_MIDDLE: 1, FORMATION_REAR: 2, FORMATION_NONE: 3,
};

function firstTok(v) {
  if (!v || v === 'none' || v === '[]') return null;
  const m = String(v).match(/[^\[\],\s]+/);
  return m ? m[0] : null;
}

function idsTok(v) {
  if (!v) return [];
  const m = String(v).match(/[^\[\],\s]+/g);
  return m ? m.filter(t => t !== 'none') : [];
}

function stripSuffix(s, suf) {
  return s && s.endsWith(suf) ? s.slice(0, -suf.length) : (s || '');
}

function stripPrefix(s, pre) {
  return s && s.startsWith(pre) ? s.slice(pre.length) : (s || '');
}

export function modelSetting(cat, modelId) {
  const s = cat.json(`model_setting/${modelId}.setting`) || {};
  const st = cat.json(`model_setting/${modelId}.stance`);
  return (st && typeof st === 'object') ? { ...s, ...st } : s;
}

function settingOf(cat, modelId) {
  const s = modelSetting(cat, modelId);
  const ign = s.ignore_map_camera_scale_flag;
  return {
    scale_grade: s.scale_grade || '',
    ignore_cam: ign === true || String(ign).toLowerCase() === 'true',
    hpbar_stance_offset: s.hpbar_stance_offset ?? null,
    position_stance_offset: s.position_stance_offset ?? null,
  };
}

function scaleOf(cat, modelId) {
  const s = modelSetting(cat, modelId);
  return num(s.scale, 1.0);
}

function customTemplate(cat, n) {
  const cache = (cat.extras._cuTpl ||= new Map());
  if (cache.has(n)) return cache.get(n);
  let pick = '';
  const rows = cat.rows('battle@battle').slice().sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
  for (const r of rows) {
    let ok = true, cnt = 0;
    for (let i = 0; i < 5; i++) {
      const filled = r[`slot${i}_type`] === 'BATTLE_SLOT_TYPE_ID' &&
        r[`slot${i}_monster_multiple_link`] && r[`slot${i}_monster_multiple_link`] !== 'none';
      if (filled) {
        if (i !== cnt) { ok = false; break; }
        cnt++;
      }
    }
    if (ok && cnt === n && cat.exists(`battletemplate/${templateId(cat, r.id)}.battletemplate`)) {
      pick = r.id;
      break;
    }
  }
  cache.set(n, pick);
  return pick;
}

function stageComponent(cat, node) {
  if (!node) return {};
  if (isChallengeKey(node)) {
    let src;
    try { src = challengeSource(cat, node); } catch (_) { return {}; }
    const t = src.stage_type === 'STAGE_TYPE_BOSS' ? 'boss_mode_stage_component' : 'wave_mode_stage_component';
    const comp = { ...(cat.row(`${t}@${t}`, firstTok(src.comp) || '') || {}) };
    if (src.bg && src.bg !== 'none') comp.link_battle_bg_id = src.bg;
    if (node.startsWith(ND_PREFIX) && src.nd_mods?.length) {
      const { battleOverrides } = ndBattleOverrides(cat, src.row, src.nd_mods);
      if (battleOverrides && battleOverrides.size) {
        const bids = idsTok(comp.link_battle_id).map((b, i) => battleOverrides.get(i) || b);
        comp.link_battle_id = '[' + bids.join(',') + ']';
      }
    }
    return comp;
  }
  if (node.startsWith('sc:')) {
    const row = contentsRow(cat, node.slice(3)) || {};
    return { link_battle_id: row.contents_multiple_link, link_battle_bg_id: row.link_battle_bg_id };
  }
  if (node.startsWith('cu:')) {
    let spec;
    try { spec = parseCustom(node); } catch (_) { return {}; }
    const lays = spec.waves.map(w => customLayout(cat, w));
    const bids = lays.map((l, i) => l.battle || customTemplate(cat, spec.waves[i].length));
    return {
      link_battle_id: '[' + bids.join(',') + ']',
      battlefield: spec.bg || CU_DEFAULT_BG,
      home_battles: lays.map(l => l.battle).filter(Boolean),
    };
  }
  if (node.startsWith('se:')) {
    try {
      const [, f] = encounterFight(cat, node);
      return { link_battle_id: f.battle, battlefield: f.background };
    } catch (_) {
      return {};
    }
  }
  let sim;
  if (node.startsWith('sim:')) {
    sim = cat.row('simulation_content_define@simulation_content_list', node.slice(4)) || {};
  } else if (node.startsWith('ssim:')) {
    sim = cat.row('story_map_simulation@story_map_simulation', node.slice(5)) || {};
  } else {
    const n = cat.row('story_map(battle)@story_map_node', node) || {};
    sim = cat.row('story_map_simulation@story_map_simulation', n.node_multiple_link || '') || {};
  }
  const table = sim.stage_type === 'STAGE_TYPE_BOSS' ? 'boss_mode_stage_component' : 'wave_mode_stage_component';
  return cat.row(`${table}@${table}`, firstTok(sim.stage_1_multiple_link) || '') || {};
}

function homeArena(cat, bid) {
  if (!cat.extras._homeBg) {
    const m = new Map();
    for (const t of ['boss_mode_stage_component', 'wave_mode_stage_component']) {
      for (const r of cat.rows(`${t}@${t}`)) {
        const bg = firstTok((cat.row('battle_bg@battle_bg', r.link_battle_bg_id || '') || {}).bg_0);
        if (!bg) continue;
        for (const b of idsTok(r.link_battle_id)) if (!m.has(b)) m.set(b, bg);
      }
    }
    for (const t of T_CONTENTS) {
      for (const r of cat.rows(t)) {
        const bg = firstTok((cat.row('battle_bg@battle_bg', r.link_battle_bg_id || '') || {}).bg_0);
        if (!bg) continue;
        for (const b of idsTok(r.contents_multiple_link)) if (!m.has(b)) m.set(b, bg);
      }
    }
    try {
      for (const s of storyStages(cat)) {
        if (String(s.id || '').startsWith('se:')) {
          const c = stageComponent(cat, s.id);
          if (c.battlefield) {
            for (const b of idsTok(c.link_battle_id)) if (!m.has(b)) m.set(b, c.battlefield);
          }
        }
      }
    } catch (_) {}
    cat.extras._homeBg = m;
  }
  return cat.extras._homeBg.get(bid) || null;
}

function battleBg(cat, node) {
  const comp = stageComponent(cat, node);
  if (comp.battlefield) return comp.battlefield;
  const bg = cat.row('battle_bg@battle_bg', comp.link_battle_bg_id || '') || {};
  return firstTok(bg.bg_0);
}

function resolveMapTemplate(tpl, cur) {
  if (!tpl) return null;
  const i = tpl.indexOf('{0}');
  if (i < 0) return tpl;
  const c = stripPrefix(cur || '', 'battlefields/');
  if (!c.startsWith(tpl.slice(0, i))) return null;
  const m = /^[^_]+/.exec(c.slice(i));
  return m ? tpl.replaceAll('{0}', m[0]) : null;
}

function patternSetRows(cat, mid) {
  const key = (cat.row('monster', mid) || {}).link_monster_pattern_set_key || '';
  if (!key) return [];
  if (!cat.extras._mpsByPrefix) {
    const all = cat.rows('monster_pattern_set');
    cat.extras._mpsAll = all;
    cat.extras._mpsByPrefix = new Map();
  }
  const cache = cat.extras._mpsByPrefix;
  if (cache.has(key)) return cache.get(key);
  const res = cat.extras._mpsAll.filter(r => {
    const id = String(r.id || '');
    return id === key || id.startsWith(key + '_');
  });
  cache.set(key, res);
  return res;
}

function startStance(cat, mid) {
  const s = patternSetRows(cat, mid).find(r => String(r.phase) === '1');
  const pat = (s ? cat.row('monster_pattern', s.phase_link_monster_pattern_id || '') : null) || {};
  const cs = String(pat.command_set_name || 'none').toLowerCase();
  return (cs !== 'none' && cs.includes('_')) ? cs.slice(cs.lastIndexOf('_') + 1) : 'normal';
}

export function startModel(cat, mid) {
  const s = patternSetRows(cat, mid).find(r => String(r.phase) === '1');
  const pat = (s ? cat.row('monster_pattern', s.phase_link_monster_pattern_id || '') : null) || {};
  const cm = pat.change_link_model_define_id;
  if (cm && String(cm).toLowerCase() !== 'none') return String(cm);
  const base = (cat.row('monster', mid) || {}).link_model_define_id;
  if (base && String(base).toLowerCase() !== 'none') return String(base);
  return String(mid).split('_')[0];
}

export function phaseModels(cat, mid) {
  const out = [startModel(cat, mid)];
  const base = (cat.row('monster', mid) || {}).link_model_define_id;
  if (base && String(base).toLowerCase() !== 'none' && !out.includes(String(base))) out.push(String(base));
  for (const s of patternSetRows(cat, mid)) {
    const pat = cat.row('monster_pattern', s.phase_link_monster_pattern_id || '') || {};
    const cm = pat.change_link_model_define_id;
    if (cm && String(cm).toLowerCase() !== 'none' && !out.includes(String(cm))) out.push(String(cm));
  }
  return out;
}

function stanceArena(cat, mids, arena) {
  for (const mid of mids || []) {
    const model = startModel(cat, mid);
    const bbs = modelSetting(cat, model).battle_bg_stance;
    if (!bbs || typeof bbs !== 'object') continue;
    const to = resolveMapTemplate(bbs[startStance(cat, mid)], arena);
    if (to && to !== arena && cat.exists(`battlefields/${to}.sfgm`)) return to;
  }
  return null;
}

export function field(cat, node, firstWave = null) {
  let name = battleBg(cat, node);
  if (!name) return null;
  let fw = firstWave;
  if (fw === null) {
    try { fw = stageFor(cat, node).waves[0].monsters.map(m => m.monster_id); } catch (_) { fw = []; }
  }
  name = stanceArena(cat, fw, name) || name;
  const spec = cat.json(`battlefields/${name}.sfgm`);
  if (!spec) return null;
  const props = [];
  for (const p of spec.props || []) {
    const src = stripSuffix(p.source || '', '.scsp');
    if (!src || !p.visible || !cat.exists(src + '.scsp')) continue;
    props.push({
      src, bone: p.bone || '',
      x: p.x ?? 0.0, y: p.y ?? 0.0, z: p.zorder ?? 0,
      scale: p.scale ?? 1.0, rot: p.rotation ?? 0.0,
      additive: src.includes('.addtive') || src.includes('.additive'),
      color: p.color ?? null,
    });
  }
  const slots = {};
  for (const s of (spec.slots_templs?.cha?.slots) || []) {
    slots[s.name] = {
      bone: s.bone || 'coord_center',
      x: s.x ?? 0.0, y: s.y ?? 0.0, z: s.zorder ?? 1000, scale: s.scale ?? 1.0,
    };
  }
  const cf = stripSuffix(stripPrefix(spec.coordinate_file || 'basic_battle_coord', 'battlefields/'), '.xyz');
  const coord = cat.json(`battlefields/${cf}.xyz`) || {};
  const xy = (v, dflt) => {
    if (v === undefined || v === null) return dflt;
    const parts = String(v).split(',').map(Number);
    return (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) ? parts : dflt;
  };
  const coords = {};
  for (const [k, c] of Object.entries(coord.coordinates || {})) {
    coords[k] = { x: c.x ?? 0.0, y: c.y ?? 0.0, z: c.zorder ?? 0, scale: c.scale ?? 1.0 };
  }
  let cam = spec.camera_scale || 1.0;
  const comp = stageComponent(cat, node);
  for (const hb of comp.home_battles || []) {
    let ha = homeArena(cat, hb);
    if (ha) {
      const br = battleRow(cat, hb) || {};
      const hmids = [];
      for (let i = 0; i < 5; i++) hmids.push(...idsTok(br[`slot${i}_monster_multiple_link`]));
      ha = stanceArena(cat, hmids, ha) || ha;
    }
    const hs = ha ? cat.json(`battlefields/${ha}.sfgm`) : null;
    if (!hs) continue;
    cam = Math.min(cam, hs.camera_scale || 1.0);
    const hcf = stripSuffix(stripPrefix(hs.coordinate_file || 'basic_battle_coord', 'battlefields/'), '.xyz');
    for (const [k, c] of Object.entries((cat.json(`battlefields/${hcf}.xyz`) || {}).coordinates || {})) {
      if (!(k in coords)) coords[k] = { x: c.x ?? 0.0, y: c.y ?? 0.0, z: c.zorder ?? 0, scale: c.scale ?? 1.0 };
    }
  }
  const waves = [];
  for (const bid of idsTok(comp.link_battle_id)) {
    const t = cat.json(`battletemplate/${templateId(cat, bid)}.battletemplate`) || {};
    const row = [];
    for (const sl of t.data?.slots || []) {
      const c = coords[sl.coord] || { x: 0.0, y: -125.0, z: -1000, scale: 1.0 };
      row.push({
        id: sl.id, coord: sl.coord,
        x: c.x + (sl.coord_dx || 0), y: c.y, z: c.z, scale: c.scale,
        offset_x: sl.offset_x || 0, offset_y: sl.offset_y || 0,
      });
    }
    waves.push(row);
  }
  const ground = stripSuffix(spec.ground_source || '', '.scsp');
  return {
    name,
    ground: (ground && cat.exists(ground + '.scsp')) ? ground : null,
    props, slots, monster_slots: waves, camera_scale: cam,
    player_center: xy(coord.player_center, [-330.0, -150.0]),
    enemy_center: xy(coord.enemy_center, [275.0, -125.0]),
    tones: {
      char_tone: spec.char_tone ?? null,
      mon_tone: spec.mon_tone ?? null,
      ambient_tone: spec.ambient_tone ?? null,
      light_color: spec.light_color ?? null,
    },
    shadow_length: spec.shadow_length ?? null,
    shadow_angle: spec.shadow_angle ?? null,
  };
}

export function modelId(cat, charId) {
  const cid = String(charId);
  const m = String((cat.row('char_base@char_base', cid) || {}).model || '').trim();
  return (m && m !== '-1' && m !== 'none') ? m : cid;
}

function formation(cat, charId) {
  const cid = String(charId);
  if ((cat.row('char_base@char_base', cid) || {}).char_type === 'CHAR_SUPPORTER') return 'FORMATION_NONE';
  const row = cat.row('char_base@char_combatant', cid) || {};
  const bc = cat.row('base_class_define@base_class_define', row.link_base_class_define_id || '') || {};
  return bc.formation || 'FORMATION_NONE';
}

function webpPlayMs(data) {
  if (!data || data.length < 12) return 0;
  if (data[0] !== 0x52 || data[1] !== 0x49 || data[2] !== 0x46 || data[3] !== 0x46) return 0;
  if (data[8] !== 0x57 || data[9] !== 0x45 || data[10] !== 0x42 || data[11] !== 0x50) return 0;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let i = 12, total = 0;
  while (i + 8 <= data.length) {
    const n = dv.getUint32(i + 4, true);
    if (data[i] === 0x41 && data[i + 1] === 0x4E && data[i + 2] === 0x4D && data[i + 3] === 0x46 && n >= 16 && i + 23 <= data.length) {
      total += data[i + 20] | (data[i + 21] << 8) | (data[i + 22] << 16);
    }
    i += 8 + n + (n & 1);
  }
  return total;
}

function cutinInfo(cat, cutinAni) {
  if (!cutinAni || cutinAni === 'none' || !cat.exists(`${cutinAni}.webp`)) {
    return { cutin: null, cutin_ms: 0 };
  }
  const cache = (cat.extras._cutinMs ||= new Map());
  let ms = cache.get(cutinAni);
  if (ms === undefined) {
    try { ms = webpPlayMs(cat.raw(`${cutinAni}.webp`)); } catch (_) { ms = 0; }
    cache.set(cutinAni, ms);
  }
  return { cutin: `${cutinAni}.webp`, cutin_ms: ms };
}

export function egoFrameFor(cat, ownerCharId) {
  if (!ownerCharId) return 'basic';
  const row = cat.row('char_base@char_combatant', String(ownerCharId));
  return EGO_FRAME[row?.link_ego_type_id || ''] || 'basic';
}

export function memberArt(cat, charId) {
  const cid = String(charId);
  const cache = (cat.extras._memberArt ||= new Map());
  const hit = cache.get(cid);
  if (hit) return hit;
  const base = cat.row('char_base@char_base', cid) || {};
  const row = cat.row('char_base@char_combatant', cid) || {};
  const res = modelId(cat, cid);
  const have = p => (cat.exists(p) ? p : null);
  const firstScsp = (...ps) => ps.find(p => p && cat.exists(p + '.scsp')) || null;
  const model = firstScsp(`model/${res}`, `model/${cid}`);
  const mid = model ? model.slice(model.indexOf('/') + 1) : res;
  const readyRow = String(row.battle_ready_ani || '').trim();
  const parts = [];
  for (const p of (cat.json(`model_data/${mid}.srmd`) || {}).parts || []) {
    if (p.name && (!p.group || p.group === 'A') && cat.exists(`model/${p.name}.scsp`)) {
      parts.push({ model: `model/${p.name}`, z: p.zorder || 0 });
    }
  }
  const out = {
    model, scale: scaleOf(cat, mid), id: mid, char_id: cid,
    rarity: base.rarity || '',
    ready: firstScsp(readyRow.startsWith('model/') ? readyRow : null, `model/${mid}_battle_ready`),
    portrait: have(`face/character/portrait_character_crop_${cid}.sct`) || have(`face/character/portrait_character_crop_${mid}.sct`),
    face: have(`face/character/face_character_${mid}.sct`) || have(`face/character/face_character_${cid}.sct`),
    wide: have(`face/character/face_character_wide_${mid}.sct`),
    popup: have(`face/character/face_character_popup_${mid}.sct`),
    ego: EGO_FRAME[row.link_ego_type_id || ''] || 'basic',
    formation: FORMATION_RANK[formation(cat, cid)] ?? 3,
    ignore_cam: settingOf(cat, mid).ignore_cam,
    parts,
    ...cutinInfo(cat, row.cutin_ani),
  };
  cache.set(cid, out);
  return out;
}

function findSrcsIndex(cat) {
  if (cat.extras._srcsByModel) return cat.extras._srcsByModel;
  const m = new Map();
  for (const p of cat.archive.entries.keys()) {
    if (!p.startsWith('model_data/') || !p.endsWith('.srcs')) continue;
    const stem = p.slice('model_data/'.length, -'.srcs'.length);
    const ui = stem.indexOf('_');
    if (ui <= 0) continue;
    const mid = stem.slice(0, ui);
    let arr = m.get(mid); if (!arr) { arr = []; m.set(mid, arr); }
    arr.push(stem);
  }
  for (const arr of m.values()) arr.sort();
  cat.extras._srcsByModel = m;
  return m;
}

function modelArt(cat, mid, grade = '') {
  const model = `model/${mid}`;
  const md = cat.row('model_define@model_define', mid) || {};
  const th = (md.thumbnail && md.thumbnail !== 'none') ? md.thumbnail : `face_mob_${mid}`;
  const face = `face/mob/face/${th}.sct`;
  const cmdsets = [];
  const pre = `model_data/${mid}_`;
  const bucket = findSrcsIndex(cat).get(mid.split('_')[0]) || [];
  for (const stem of bucket) {
    if (`model_data/${stem}`.startsWith(pre)) cmdsets.push(stem);
  }
  const parts = [], alterParts = {};
  for (const p of (cat.json(`model_data/${mid}.srmd`) || {}).parts || []) {
    const nm = p.name || '';
    if (!nm || (cat.row('model_define@model_define', nm) || {}).sub_part === 'YES') continue;
    if (!cat.exists(`model/${nm}.scsp`)) continue;
    const grp = p.group || 'A';
    if (grp === 'A') parts.push({ model: `model/${nm}`, z: p.zorder || 0 });
    else (alterParts[grp] ||= []).push({ model: `model/${nm}`, z: p.zorder || 0, group: grp });
  }
  const out = {
    model: cat.exists(model + '.scsp') ? model : null,
    scale: scaleOf(cat, mid), id: mid,
    face: cat.exists(face) ? face : null,
    portrait: cat.exists(`face/mob/portrait_boss_crop_${mid}.sct`) ? `face/mob/portrait_boss_crop_${mid}.sct` : null,
    grade,
    ...settingOf(cat, mid),
    half_death_act: md.half_death_act === 'YES',
    cmdsets,
    parts,
  };
  const spObj = md.special_object_link_model_define_id || '';
  if (spObj && spObj !== 'none' && cat.exists(`model/${spObj}.scsp`)) {
    out.special_object = `model/${spObj}`;
  }
  if (Object.keys(alterParts).length) out.alter_parts = alterParts;
  return out;
}

export function monsterArt(cat, monsterId) {
  const row = cat.row('monster', monsterId) || {};
  const grade = row.grade || '';
  const mids = phaseModels(cat, monsterId);
  const out = modelArt(cat, mids[0], grade);
  if (mids.length > 1) {
    const alt = {};
    for (const m of mids) alt[m] = modelArt(cat, m, grade);
    out.alt_models = alt;
  }
  return out;
}

export function cardArt(cat, cardId, ownerEgo = 'basic') {
  const r = cat.row('card', cardId) || {};
  const spine = (r.spine_model && r.spine_model !== 'none') ? r.spine_model : null;
  const still = spine || ((r.sct_name && r.sct_name !== 'none') ? r.sct_name : null);
  const img = (still && cat.exists(`card_illustration/${still}.sct`)) ? `card_illustration/${still}.sct` : null;
  const egoType = r.ego_type || 'EGO_OWNER';
  const ego = egoType === 'EGO_OWNER' ? ownerEgo : (EGO_FRAME[egoType.replace('EGO_', '')] || 'basic');
  return {
    img,
    spine: (spine && cat.exists(`card/${spine}.scsp`)) ? `card/${spine}` : null,
    rarity: RARITY_MAP[r.rarity || ''] || 'common',
    cat: CATEGORY_MAP[r.card_category || ''] || 'skill',
    motion: (r.motion_type && r.motion_type !== 'none') ? r.motion_type : null,
    no_motion: r.motion_type === 'none',
    ego,
  };
}

// ============================================================================
// deck_preload.py — works directly on VM view JSON + Catalog
// ============================================================================

export function deckMotionsFromView(cat, view, allCards = null) {
  if (!view) return {};
  const members = view.members || [];
  const owners = new Set(members.map(m => String(m.uid)));
  const uidByChar = new Map(members.map(m => [String(m.char_id || ''), String(m.uid)]));
  const motions = new Map();
  for (const uid of owners) motions.set(uid, new Set());
  const visitedEff = new Set(), visitedCs = new Set(), visitedCards = new Set();

  const addMotion = (uid, mot) => {
    const s = String(mot || '');
    const lo = s.toLowerCase();
    if (!s || lo === 'none' || lo === 'null' || lo === 'motion_timing_only') return;
    let set = motions.get(uid);
    if (!set) { set = new Set(); motions.set(uid, set); }
    set.add(s);
  };

  let csPresetMap = cat.extras._csPresetMap;
  if (!csPresetMap) {
    csPresetMap = new Map();
    for (const row of cat.rows('battle_system_effect')) {
      if (row.object_type !== 'OBJECT_TYPE_CS') continue;
      if (String(row.effect_type || '').toUpperCase() !== 'PRESET') continue;
      const ename = String(row.effect_name || '').trim();
      if (!ename || ename === 'none') continue;
      for (const cid of lst(row.object_multiple_link)) {
        if (!cid || cid === 'none') continue;
        let arr = csPresetMap.get(cid);
        if (!arr) { arr = []; csPresetMap.set(cid, arr); }
        if (!arr.includes(ename)) arr.push(ename);
      }
    }
    cat.extras._csPresetMap = csPresetMap;
  }

  const fallbackOwner = members.length ? String(members[0].uid) : '';
  const visitStatus = (owner, sid) => {
    const own = owners.has(owner) ? owner : fallbackOwner;
    if (!own || !sid) return;
    const k = `${own}|${sid}`;
    if (visitedCs.has(k)) return;
    visitedCs.add(k);
    const row = cat.row('cs', sid) || {};
    if (row.loop_aura_eff && row.loop_aura_eff !== 'none') addMotion(own, row.loop_aura_eff);
    const presets = csPresetMap.get(sid);
    if (presets) for (const p of presets) addMotion(own, p);
    for (const eid of lst(row.link_skill_eff_id)) visitEffect(own, eid);
  };

  const visitEffect = (owner, eid) => {
    if (!owners.has(owner) || !eid) return;
    const k = `${owner}|${eid}`;
    if (visitedEff.has(k)) return;
    visitedEff.add(k);
    const row = cat.row('skill_eff', eid) || {};
    addMotion(owner, row.operation_trigger_motion_type);
    for (const sid of lst(row.link_cs_id)) visitStatus(owner, sid);
    const kind = row.eff || '';
    if (kind === 'SKILL_EFF_PRESET_PLAY') {
      for (const p of lst(row.eff_opt)) addMotion(owner, p);
    } else if (kind === 'SKILL_EFF_CARD_OPTION_SELECT') {
      for (const cid of lst(row.eff_opt_multiple_link)) visitCard(cid, owner);
    } else if ((kind === 'SKILL_EFF_CARD_GET' || kind === 'SKILL_EFF_CARD_GET_IGNORE_COND' || kind === 'SKILL_EFF_CARD_GET_USER') &&
        row.target_card_set !== 'CARD_SET_REWARD_ID') {
      for (const cid of lst(row.target_card_set_opt_multiple_link)) {
        const cr = cat.row('card', cid);
        if (!cr) continue;
        let targets = [];
        if (kind === 'SKILL_EFF_CARD_GET_USER') {
          targets = Array.from(owners);
        } else if (cr.require_owner_flag !== 'YES' || (row.eff_card_target_char || 'NONE') === 'NONE') {
          targets = [];
        } else if (row.eff_card_target_char === 'CARD_TARGET_CHAR_TRIGGERED') {
          targets = Array.from(owners);
        } else {
          const m = /^c_(\d+)_/.exec(String(cid));
          const named = m ? uidByChar.get(m[1]) : null;
          targets = [named || owner];
        }
        for (const to of targets) visitCard(cid, to);
      }
    } else if (kind.includes('CARD_')) {
      for (const cid of lst(row.eff_opt_multiple_link)) {
        if (cat.row('card', cid)) visitCard(cid, owner);
      }
    }
    for (const i of [0, 1]) {
      const sub = row[`during_eff_${i}_link_skill_eff_id`];
      if (sub && String(sub).toLowerCase() !== 'none' && String(sub).toLowerCase() !== 'null') {
        visitEffect(owner, sub);
      }
    }
  };

  const visitCard = (cid, owner) => {
    if (!owners.has(owner) || !cid) return;
    const k = `${owner}|${cid}`;
    if (visitedCards.has(k)) return;
    visitedCards.add(k);
    const row = cat.row('card', cid) || {};
    let mot = row.motion_type;
    if (!mot || String(mot).toLowerCase() === 'none' || String(mot).toLowerCase() === 'null') {
      mot = row.card_category === 'CARD_ATK' ? 'attack' : 'buff';
    }
    addMotion(owner, mot);
    for (const eid of lst(row.link_skill_eff_id)) visitEffect(owner, eid);
    for (const ch of lst(row.child_link_card_id)) {
      if (ch && ch !== 'none' && cat.row('card', ch)) visitCard(ch, owner);
    }
  };

  const cards = allCards || [
    ...(view.deck || []),
    ...(view.hand || []),
    ...(view.piles_detail?.draw || []),
    ...(view.piles_detail?.graveyard || []),
    ...(view.piles_detail?.discard || []),
    ...(view.piles_detail?.exhaust || []),
    ...(view.piles_detail?.used || []),
    ...(view.piles_detail?.cook || []),
  ];
  for (const c of cards) {
    if (!c || typeof c !== 'object') continue;
    const own = String(c.owner || '');
    visitCard(c.card_id || c.id, own);
    for (const f of ['eff_ids', 'spark_eff_ids', 'spark_passive_ids', 'eid_auto']) {
      for (const eid of c[f] || []) visitEffect(own, eid);
    }
    for (const st of c.statuses || []) visitStatus(String(st.caster || own), st.cs_id || st.id);
  }
  const ep = (view.ep && typeof view.ep === 'object') ? view.ep : {};
  const epList = [
    ...(view.ep_deck || []),
    ...(view.ep_slots || []),
    ...(view.ep_extra || []),
    ...(ep.slots || []),
    ...(ep.extra || []),
    ...(ep.used || []),
    ep.temp,
  ].filter(e => e && typeof e === 'object' && !e.empty);
  for (const e of epList) {
    visitCard(e.card_id || e.id, String(e.owner || ''));
  }
  for (const st of view.root_statuses || []) visitStatus(String(st.caster || st.target || ''), st.cs_id || st.id);
  for (const st of view.party?.statuses || []) visitStatus(String(st.caster || ''), st.cs_id || st.id);
  for (const m of members) {
    const cr = m.char_id ? cat.row('char_combatant', String(m.char_id)) : null;
    if (cr && cr.ego_skill_link_card_id && cr.ego_skill_link_card_id !== 'none') {
      visitCard(cr.ego_skill_link_card_id, String(m.uid));
    }
    for (const st of m.statuses || []) visitStatus(String(st.caster || m.uid), st.cs_id || st.id);
  }
  const monList = (Array.isArray(view.all_waves) && view.all_waves.length)
    ? view.all_waves.flat()
    : (view.monsters || []);
  for (const mon of monList) {
    if (!mon || typeof mon !== 'object') continue;
    for (const st of mon.statuses || []) visitStatus(String(st.caster || ''), st.cs_id || st.id);
    const nextCards = [mon.intent?.card_id, mon.intent_card, mon.next_intent_card, mon.next_card, mon.next_next_card];
    for (const cid of nextCards) {
      if (!cid || String(cid).toLowerCase() === 'none' || String(cid).toLowerCase() === 'null') continue;
      const row = cat.row('monster_card', cid) || {};
      addMotion(String(mon.uid), row.motion_type);
    }
  }
  const out = {};
  for (const [uid, set] of motions) out[uid] = Array.from(set).sort();
  return out;
}
