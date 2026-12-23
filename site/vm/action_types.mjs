/**
 * action_types.mjs — Exhaustive native `BATTLE_ACTION_TYPE` catalog (all 169 entries)
 * and action-block translator (`consumeActionBlocks`).
 *
 * Every `action_*` constant in `gamecore/battle/battle_actiontype.js` is explicitly
 * categorized into one of:
 *   - `"handled"`   — Translated into combat log / FX events and/or unit-ID sync
 *   - `"interrupt"` — Captured into `bridge.lastInterruptBlock` for user choice resolution
 *   - `"visual"`    — Pure presentation / client UI sync / state-already-in-wt.battle notification
 *   - `"unused"`    — Declared in `BATTLE_ACTION_TYPE` enum but never emitted by native `gamecore`
 *
 * `tests/audit_bytecode.mjs` verifies that every `BATTLE_ACTION_TYPE` string in `main.jbin`
 * exists in `BATTLE_ACTION_CATALOG`, and at runtime any unrecognized `action.type` is
 * recorded via `bridge._recordUnknownAction(type, action)`.
 */

const HIDDEN_LOG_SHOW_TYPES = new Set([
  "SHOW_TYPE_NONE",
  "SHOW_TYPE_OUTLINE",
  "SHOW_TYPE_ICON_NOT_LOG",
]);

/** Complete 169-entry native `BATTLE_ACTION_TYPE` classification table. */
export const BATTLE_ACTION_CATALOG = Object.freeze({
  // --- Handled gameplay, state-sync & combat log actions ---
  action_player_card_use: "handled",
  action_card_use_collapse: "handled",
  action_cs_chain_attack: "handled",
  action_coop_chain_attack: "handled",
  action_card_exhibit: "handled",
  action_damage: "handled",
  action_damage_auto: "handled",
  action_fatal_attack: "handled",
  action_fatal_auto_attack: "handled",
  action_shield: "handled",
  action_shield_auto: "handled",
  action_shield_change: "handled",
  action_shield_expire: "handled",
  action_heal: "handled",
  action_maxhp_decrease: "handled",
  action_ego_field: "handled",
  action_ego_field_max: "handled",
  action_kill: "handled",
  action_monster_death: "handled",
  action_monster_summon_death: "handled",
  action_monster_half_death: "handled",
  action_monster_half_death_revive: "handled",
  action_monster_change: "handled",
  action_monster_run: "handled",
  action_monster_card_use: "handled",
  action_monster_wave: "handled",
  action_monster_summon: "handled",
  action_boss_step: "handled",
  action_phase_change: "handled",
  action_cs_new: "handled",
  action_cs_value_change: "handled",
  action_cs_remove: "handled",
  action_card_get: "handled",
  action_card_copy: "handled",
  action_card_change: "handled",
  action_card_move: "handled",
  action_card_remove: "handled",
  action_stress_change: "handled",
  action_stress_change_wait: "handled",
  action_stress_change_none_collapse: "handled",
  action_collapse_on: "handled",
  action_collapse_off: "handled",
  action_link_crash: "handled",
  action_player_turn: "handled",
  action_battle_win: "handled",
  action_battle_lose: "handled",
  action_user_death: "handled",

  // --- Interrupt actions (pause turn until user picks an option) ---
  action_card_select: "interrupt",
  action_card_select_spark: "interrupt",
  action_card_r_spark_select: "interrupt",
  action_card_res_select: "interrupt",
  action_card_option_select: "interrupt",
  action_battle_event: "interrupt",

  // --- Emitted visual / client HUD refresh / already-projected wt.battle sync actions ---
  action_balloon: "visual",
  action_balloon_judas: "visual",
  action_balloon_waltraute: "visual",
  action_battle_continue: "visual",
  action_battle_dice: "visual",
  action_battle_log: "visual",
  action_battle_prelose: "visual",
  action_battle_skip: "visual",
  action_card_banned: "visual",
  action_card_bind: "visual",
  action_card_change_ego: "visual",
  action_card_connect: "visual",
  action_card_cost: "visual",
  action_card_debuff: "visual",
  action_card_hand_full: "visual",
  action_card_highlight: "visual",
  action_card_ignite: "visual",
  action_card_lead: "visual",
  action_card_option_select_auto: "visual",
  action_card_r_spark_select_auto: "visual",
  action_card_res_select_auto: "visual",
  action_card_reserve: "visual",
  action_card_retain: "visual",
  action_card_return: "visual",
  action_card_select_auto: "visual",
  action_card_shuffle: "visual",
  action_card_talent: "visual",
  action_card_talent_count: "visual",
  action_card_talent_olga: "visual",
  action_card_talent_tipera: "visual",
  action_card_text_refresh: "visual",
  action_card_turn_discard: "visual",
  action_card_turn_draw: "visual",
  action_card_usable: "visual",
  action_card_use: "visual",
  action_card_use_power: "visual",
  action_card_yspark: "visual",
  action_cards_refresh: "visual",
  action_char_add: "visual",
  action_char_change: "visual",
  action_char_unique_ui_change: "visual",
  action_collapse_card_change: "visual",
  action_cs_trigger: "visual",
  action_deck_setting: "visual",
  action_dpt_info: "visual",
  action_ego_active: "visual",
  action_energy_change: "visual",
  action_energy_set: "visual",
  action_ep_skill_slots: "visual",
  action_group_end: "visual",
  action_group_start: "visual",
  action_hp_refresh: "visual",
  action_ingame_currency: "visual",
  action_monster_card_use_end: "visual",
  action_monster_clocking: "visual",
  action_monster_hpmark: "visual",
  action_monster_move: "visual",
  action_monster_noti: "visual",
  action_monster_popup: "visual",
  action_monster_turn_count: "visual",
  action_monster_unclocking: "visual",
  action_monster_unlock: "visual",
  action_motion_start: "visual",
  action_npc_enter: "visual",
  action_prop_command: "visual",
  action_prop_create: "visual",
  action_prop_remove: "visual",
  action_relic_active: "visual",
  action_relic_inactive: "visual",
  action_relic_loop: "visual",
  action_relic_loop_end: "visual",
  action_relic_ready: "visual",
  action_relic_ready_off: "visual",
  action_relic_stack: "visual",
  action_score_bonus: "visual",
  action_spot_reward: "visual",
  action_stack: "visual",
  action_stack_reset: "visual",
  action_stack_use: "visual",
  action_stage_card_refresh: "visual",
  action_stage_result: "visual",
  action_story: "visual",
  action_system_effect: "visual",
  action_tactic_gauge: "visual",
  action_temp_ep_skill_remove: "visual",
  action_toast: "visual",
  action_turn_over: "visual",
  action_tutorial: "visual",
  action_tutorial_account_skill: "visual",
  action_tutorial_stress_add: "visual",
  action_video: "visual",
  action_view_return: "visual",

  // --- Declared in BATTLE_ACTION_TYPE enum, never emitted by native gamecore ---
  action_battle_break_in: "unused",
  action_battle_event_auto: "unused",
  action_battle_restart: "unused",
  action_battle_spot_intrude: "unused",
  action_card_refresh: "unused",
  action_card_replace: "unused",
  action_card_rspark: "unused",
  action_chain_gauge: "unused",
  action_char_enter: "unused",
  action_collapse_bless: "unused",
  action_custom_r_spark_select: "unused",
  action_drop_enc_quest_reward: "unused",
  action_drop_reward: "unused",
  action_enemy_turn: "unused",
  action_next_story_contents: "unused",
  action_none: "unused",
  action_preset_play: "unused",
  action_relic_remove: "unused",
  action_stagecs: "unused",
  action_stagecs_active: "unused",
  action_stress_death: "unused",
  action_tactic_cooltime: "unused",
  action_tactic_cost: "unused",
  action_tactic_skill: "unused",
});

// Legacy/alias action names kept handled for safety across patches
const LEGACY_ACTION_ALIASES = new Set([
  "action_crit_damage",
  "action_overkill_damage",
  "action_shield_from_party",
  "action_heal_from_party",
  "action_card_new",
  "action_next_wave",
  "action_monster_create",
]);

function roundEgo(v) {
  return Math.round(Number(v) * 10000) / 10000;
}

function fmtEgo(v) {
  const n = roundEgo(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

function buildHitTrace({ srcName, cardName, tgtName, dmg, rawDmg, blocked, evaded, oldHp, newHp, oldSh, newSh, crit, types, actionType, build }) {
  const lines = [];
  lines.push(`Action: ${actionType}`);
  lines.push(`Source: ${cardName ? `${srcName} · ${cardName}` : srcName} → ${tgtName}`);
  lines.push(`Final damage: ${dmg}${crit ? " (CRIT)" : ""}`);
  if (rawDmg !== dmg) lines.push(`Raw pre-evasion: ${rawDmg}`);
  if (blocked > 0) {
    lines.push(`Shield absorbed: ${blocked}${oldSh != null && newSh != null ? ` (Shield ${oldSh} → ${newSh})` : ""}`);
  } else if (oldSh != null && newSh != null && (oldSh > 0 || newSh > 0)) {
    lines.push(`Shield: ${oldSh} → ${newSh}`);
  }
  if (evaded > 0) lines.push(`Evaded / nullified: ${evaded}`);
  if (oldHp != null && newHp != null) {
    const hpDrop = Math.max(0, oldHp - newHp);
    lines.push(`HP: ${oldHp} → ${newHp} (−${hpDrop})`);
  }
  if (types.length) {
    lines.push(`Engine flags: ${types.map((x) => String(x)).join(", ")}`);
  }
  lines.push(`Source: live${build ? ` Build ${build}` : ""} gamecore VM (exact native calculation)`);
  return lines;
}

function emitTenacityChange(bridge, tgtUi, oldEgo, newEgo, deltaEnergy = 0, rawDmg = null, egoType = null, egoByUi = null) {
  if (oldEgo == null || newEgo == null) return;
  const o = roundEgo(oldEgo);
  const n = roundEgo(newEgo);
  if (egoByUi && tgtUi) egoByUi.set(tgtUi, n);
  const drop = rawDmg != null ? roundEgo(rawDmg) : roundEgo(o - n);
  if (o === n && drop === 0) return;
  const name = bridge._unitNameByUi(tgtUi);
  const broke = o > 0 && n <= 0;
  const apBonus = Number(deltaEnergy || 0);
  if (broke) {
    const apTxt = apBonus > 0 ? ` (+${apBonus} AP)` : "";
    bridge._emit("break", `${name} Ravage BREAK! Tenacity ${fmtEgo(o)} → 0${apTxt}`, {
      target: tgtUi,
      old_ego: o,
      new_ego: n,
      damage: drop,
      break: true,
      ...(apBonus > 0 ? { delta_energy: apBonus } : {}),
      ...(egoType ? { ego_type: egoType } : {}),
    });
  } else {
    const dir = n < o ? `−${fmtEgo(o - n)}` : `+${fmtEgo(n - o)}`;
    bridge._emit("tenacity", `${name} Tenacity ${fmtEgo(o)} → ${fmtEgo(n)} (${dir})`, {
      target: tgtUi,
      old_ego: o,
      new_ego: n,
      delta: roundEgo(n - o),
      ...(egoType ? { ego_type: egoType } : {}),
    });
  }
}

/**
 * Translate native `res.battle_info.action_blocks` emitted by `gamecore/` into
 * structured UI log entries, animation metadata, totals, interrupts, and diagnostics.
 *
 * Note on HP damage invariants (verified against `skill_effect_proc.json::procDamageApply`):
 *   `action_damage*.action_list[].action_units` contains mixed sub-entries:
 *     - HP damage (`damage` + `old_hp`/`new_hp` or `old_shield`/`new_shield`)
 *     - Tenacity / Ravage (`{ damage, old_ego, new_ego, [ego_type, delta_energy] }`)
 *     - Leech HP heal (`{ heal, old_hp, new_hp, ... }`, no `damage`)
 *     - Leech / passive shield (`{ shield, old_shield, new_shield, ... }`, no `damage`)
 *   ONLY real HP damage entries call `bridge._recordDamageTotals()` or emit `kind: "damage"`.
 */
export function consumeActionBlocks(bridge, actionBlocks, ctx = {}) {
  const _cardName = (c, fb = "") => (c && typeof bridge._cardDisplayName === "function") ? bridge._cardDisplayName(c) : bridge.db.getCardNameText(c?.res_id || fb);
  let emittedCard = false;
  let partyKilledInBatch = false;
  const blocks = Array.isArray(actionBlocks) ? actionBlocks : [];
  const egoByUi = ctx.preMonEgo instanceof Map ? new Map(ctx.preMonEgo) : new Map();
  const _resolveCollapseChar = (a, bi, ai, isOn) => {
    const direct = bridge.charVmToUi.get(Number(a.source_id));
    if (direct) return direct;
    const wantType = isOn ? "action_cs_new" : "action_cs_remove";
    const scan = (list, start) => {
      for (let j = start; j < list.length; j++) {
        const na = list[j];
        if (!na || na.type !== wantType) continue;
        const cs = na.action_cs || na.cs_info || na;
        const rid = String(cs.cs_res_id || cs.res_id || cs.cs_id || "");
        if (!rid.startsWith("cs_collapse_")) continue;
        const id = na.target_id ?? na.source_id ?? cs.target_id ?? cs.owner_id ?? cs.source_id;
        const ui = bridge.charVmToUi.get(Number(id));
        if (ui) return ui;
      }
      return null;
    };
    const curActs = blocks[bi]?.actions || [];
    const hit0 = scan(curActs, ai + 1);
    if (hit0) return hit0;
    for (let k = bi + 1; k < blocks.length; k++) {
      const hit = scan(blocks[k]?.actions || [], 0);
      if (hit) return hit;
    }
    const hitCur = scan(curActs, 0);
    if (hitCur) return hitCur;
    for (let k = bi - 1; k >= 0; k--) {
      const hit = scan(blocks[k]?.actions || [], 0);
      if (hit) return hit;
    }
    if (!isOn) {
      // Recovery triggered by playing a collapse card: action_card_use immediately follows in the same block.
      for (let j = ai + 1; j < curActs.length; j++) {
        const na = curActs[j];
        if (na && (na.type === "action_card_use" || na.type === "action_player_card_use")) {
          const ui = bridge.charVmToUi.get(Number(na.source_id));
          if (ui) return ui;
        }
      }
      if (ctx.fallbackCard?.owner && bridge._vmUnitToUi) return ctx.fallbackCard.owner;
    }
    return bridge._vmUnitToUi(a.source_id);
  };
  const prevTurnOverride = bridge._turnOverride;
  if (ctx.turnBefore != null && !ctx.initial) {
    bridge._turnOverride = Number(ctx.turnBefore);
  }
  try {
    for (let bi = 0; bi < blocks.length; bi++) {
      const ab = blocks[bi];
      const acts = ab?.actions || [];
      bridge._trigTag = null;
      bridge._trigTimingOnly = false;
      bridge._trigCardName = "";
      let blockSourceName = "";
      for (let ai = 0; ai < acts.length; ai++) {
        const a = acts[ai];
        if (!a || typeof a !== "object") continue;
        bridge.totalActionBlocks += 1;
        const t = String(a.type || "");

        if (t === "action_player_card_use" || t === "action_card_use_collapse") {
          bridge._trigTag = null;
          bridge._trigTimingOnly = false;
          bridge._trigCardName = "";
          blockSourceName = "";
          const cardId = Number(a.card_id ?? ctx.fallbackCard?.uid ?? 0);
          const cardObj = bridge.wt?.battle?.cardMap?.[cardId];
          const cardResId = cardObj?.res_id || ctx.fallbackCard?.card_id || "";
          const ownerUi = bridge.charVmToUi.get(Number(a.source_id)) || ctx.fallbackCard?.owner || "c0";
          let tgtVm = null;
          if (Array.isArray(a.card_use_targets) && a.card_use_targets.length) {
            const first = a.card_use_targets[0];
            const cand = Array.isArray(first) ? (first.length === 1 ? Number(first[0]) : NaN) : Number(first);
            if (Number.isFinite(cand) && (bridge.monVmToUi.has(cand) || bridge.charVmToUi.has(cand))) {
              tgtVm = cand;
            }
          }
          const tgtUi = tgtVm != null
            ? (bridge.monVmToUi.get(tgtVm) || bridge.charVmToUi.get(tgtVm) || ctx.fallbackCard?.target || null)
            : (ctx.fallbackCard?.target || null);
          const who = bridge._unitNameByUi(ownerUi);
          const cname = _cardName(cardObj, cardResId);
          bridge.lastPlayedCardName = cname;
          const isEgo = Boolean(ctx.ego && Number(cardId) === Number(ctx.fallbackCard?.uid));
          const isCollapseCard = !isEgo && (
            t === "action_card_use_collapse"
            || Boolean(cardObj && (cardObj.collapse_char_id || cardObj.beforeCollapseCard || cardObj.collapse_need_count != null))
            || /_col\d*$/.test(String(cardResId || ""))
          );
          // Pure option-select pause (e.g. choice cards / Ego skills): suppress pre-pick animation so
          // only the chosen option card plays its animation/cut-in after the user selects an option.
          let isPreOptionPause = false;
          scanOpt: for (let bj = bi; bj < blocks.length; bj++) {
            const bActs = blocks[bj]?.actions || [];
            for (let aj = (bj === bi ? ai + 1 : 0); aj < bActs.length; aj++) {
              const na = bActs[aj];
              const nt = String(na?.type || "");
              if (!nt || BATTLE_ACTION_CATALOG[nt] === "visual") continue;
              if (nt === "action_card_option_select" && Number(na.card_id ?? -1) === cardId) {
                isPreOptionPause = true;
              }
              break scanOpt;
            }
          }
          const preset = (a.preset && String(a.preset) !== "none") ? String(a.preset) : "";
          const skillKind = ctx.egoKind === "partner" ? "Partner Skill" : "Ego Skill";
          bridge._emit(isEgo ? "ego" : "card", isEgo
            ? `${who} uses ${skillKind} ${cname}${tgtUi ? ` on ${bridge._unitNameByUi(tgtUi)}` : ""}`
            : `${who} plays ${cname}${tgtUi ? ` on ${bridge._unitNameByUi(tgtUi)}` : ""}`, {
            card: cardId, card_id: cardResId, owner: ownerUi, target: tgtUi,
            command: preset || a.command || "", max_hit: a.max_hit || 1,
            ...(preset ? { preset } : {}),
            ...(isCollapseCard ? { collapse: true, no_motion: true } : {}),
            ...(isPreOptionPause ? { no_motion: true } : {}),
            ...(isEgo ? { ego: true, partner: ctx.egoKind === "partner", ep_cost: ctx.epCost } : {}),
          });
          emittedCard = true;
        } else if (t === "action_cs_chain_attack" || t === "action_coop_chain_attack") {
          const isCoop = t === "action_coop_chain_attack";
          const csInfo = a.action_cs || a.cs_info || a;
          const csResId = String(csInfo.cs_res_id || csInfo.res_id || csInfo.cs_id || "");
          const csDispName = csResId && typeof bridge._csDisplayName === "function" ? bridge._csDisplayName(csResId) : "";
          if (csDispName) blockSourceName = csDispName;
          const rawMotion = String(a.motion_type || (isCoop ? "attack" : "")).trim();
          const rawMotLow = rawMotion.toLowerCase();
          if (rawMotion && rawMotLow !== "none" && rawMotLow !== "null" && rawMotLow !== "yes" && rawMotLow !== "no" && rawMotLow !== "true" && rawMotLow !== "false") {
            const byUi = bridge._vmUnitToUi(a.source_id);
            const timingOnly = rawMotion === "motion_timing_only";
            let trigCardRes = "";
            let trigCardName = "";
            for (let aj = ai + 1; aj < acts.length; aj++) {
              const na = acts[aj];
              if (!na || typeof na !== "object") continue;
              const nt = na.type || "";
              if (nt === "action_cs_chain_attack" || nt === "action_coop_chain_attack" || nt === "action_player_card_use" || nt === "action_monster_card_use") break;
              const cUid = nt === "action_card_exhibit"
                ? Number(na.source_id ?? na.card_id ?? -1)
                : ((na.card_id != null && na.card_id !== "") ? Number(na.card_id) : -1);
              if (Number.isFinite(cUid) && cUid >= 0) {
                const cObj = bridge.wt?.battle?.cardMap?.[cUid];
                if (cObj?.res_id) {
                  trigCardRes = String(cObj.res_id);
                  const nm = _cardName(cObj);
                  trigCardName = (nm && nm !== trigCardRes) ? nm : "";
                  break;
                }
              }
            }
            if (!trigCardName && csDispName) trigCardName = csDispName;
            const tag = ++bridge._nextTrigTag;
            bridge._trigTag = tag;
            bridge._trigTimingOnly = timingOnly;
            bridge._trigCardName = trigCardName;
            const effId = trigCardRes || String(a.skill_eff_id || csResId || "");
            const who = bridge._unitNameByUi(byUi);
            bridge._emit(
              "motion",
              `${who} plays ${rawMotion}${trigCardName ? ` (${trigCardName})` : (effId ? ` (${effId})` : "")}${timingOnly ? " -- timing only" : ""}`,
              {
                motion: rawMotion,
                by: byUi,
                eff: effId,
                tag,
                ...(timingOnly ? { timing_only: true } : {}),
                ...(isCoop ? { coop: true } : {}),
              }
            );
          }
        } else if (t === "action_card_exhibit") {
          const cardUid = Number(a.source_id ?? a.card_id ?? 0);
          const cObj = bridge.wt?.battle?.cardMap?.[cardUid];
          const cardResId = String(cObj?.res_id || a.card_res_id || "");
          const cardRow = cardResId ? bridge.db.get("card", cardResId) : null;
          const cname = (cObj || cardResId) ? _cardName(cObj, cardResId) : `#${cardUid}`;
          const ownerUi = (cObj && bridge.charVmToUi.get(Number(cObj.char_id))) || bridge.charVmToUi.get(1) || "c0";
          const placeRaw = a.card_from;
          const placeName = typeof placeRaw === "string"
            ? placeRaw
            : String(bridge.mods?.CARD_PLACE?.[placeRaw] || "CARD_PLACE_NONE");
          const inHand = placeName === "CARD_PLACE_HAND";
          const handIds = bridge.wt?.battle?.deck_info?.hand || [];
          const stillInHand = handIds.some((id) => Number(id) === cardUid);
          const cat = String(cardRow?.card_category || cardRow?.category || "");
          const cfx = inHand
            ? ((cat === "CARD_ABNORM" || cat === "CARD_CURSE")
                ? "ui_card_eff_lunatic_01"
                : "ui_exploration_result_item_card_eff_01")
            : null;
          const hasMotion = bridge._trigTag != null && !bridge._trigTimingOnly;
          const rawSecs = Number(a.value);
          const secs = Math.round((hasMotion ? 1.0 : (rawSecs > 0 ? rawSecs : 1 / 3)) * 10000) / 10000;
          const view = (!inHand || !stillInHand) ? bridge._cardView(cardUid) : null;
          if (!bridge._trigCardName && cname && cname !== cardResId) bridge._trigCardName = cname;
          const whereTxt = inHand ? "hand" : placeName.replace(/^CARD_PLACE_/, "").toLowerCase();
          bridge._emit("exhibit", `${cname} triggered (${whereTxt})`, {
            card: cardUid,
            card_id: cardResId,
            owner: ownerUi,
            card_from: placeName,
            secs,
            in_hand: inHand,
            cfx,
            category: cat,
            eff: cardResId,
            ...(view ? { view } : {}),
          });
        } else if (t === "action_battle_log") {
          // Peek battle-log metadata so non-motion status ticks (e.g. Agony, passives, turn-end effects)
          // attribute damage to their originating status/card rather than the previous card or enemy skill.
          const p0 = a.action_battle_log?.params?.[0];
          if (typeof p0 === "string" && /^cs/i.test(p0) && typeof bridge._csDisplayName === "function") {
            const cn = bridge._csDisplayName(p0);
            if (cn) blockSourceName = cn;
          } else if (p0 != null && p0 !== "" && Number.isFinite(Number(p0)) && Number(p0) >= 0) {
            const cObj = bridge.wt?.battle?.cardMap?.[Number(p0)];
            if (cObj?.res_id) {
              const nm = _cardName(cObj);
              if (nm && nm !== String(cObj.res_id)) blockSourceName = nm;
            }
          }
        } else if (
          t === "action_damage"
          || t === "action_damage_auto"
          || t === "action_crit_damage"
          || t === "action_overkill_damage"
          || t === "action_fatal_attack"
          || t === "action_fatal_auto_attack"
        ) {
          const attackerUi = bridge._vmUnitToUi(a.source_id);
          const srcName = bridge._unitNameByUi(attackerUi);
          let hitCardName = "";
          if (a.card_id != null && a.card_id !== "" && Number(a.card_id) >= 0) {
            const cObj = bridge.wt?.battle?.cardMap?.[a.card_id];
            if (cObj?.res_id) {
              const nm = _cardName(cObj);
              if (nm && nm !== String(cObj.res_id)) hitCardName = nm;
            }
          }
          const isMonAttacker = bridge.monUiToVm.has(attackerUi);
          const cardName = hitCardName
            || bridge._trigCardName
            || blockSourceName
            || (isMonAttacker ? bridge.lastMonsterCardName : (a.byCard === false ? "" : bridge.lastPlayedCardName))
            || "";
          const actProbs = (bridge._critState?.recordProbs && a.id != null) ? bridge._critState.probByActionId?.get(a.id) : null;
          const actList = a.action_list || [];
          for (let itemIdx = 0; itemIdx < actList.length; itemIdx++) {
            const item = actList[itemIdx];
            const itemCritProb = actProbs ? actProbs[itemIdx] : undefined;
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);

              // Sub-entry A: tenacity (ego_field) damage & Ravage Break
              if ((info.old_ego != null || info.new_ego != null) && info.old_hp == null && info.new_hp == null) {
                emitTenacityChange(bridge, tgtUi, info.old_ego, info.new_ego, info.delta_energy, info.damage, info.ego_type, egoByUi);
                continue;
              }
              // Sub-entry B: leech HP heal (no `damage` field)
              if (info.damage == null && info.heal != null) {
                const healAmt = Math.round(Number(info.heal));
                const oldHp = info.old_hp != null ? Math.round(Number(info.old_hp)) : null;
                const newHp = info.new_hp != null ? Math.round(Number(info.new_hp)) : null;
                if (healAmt > 0) {
                  bridge._emit("heal", `${srcName} heals ${bridge._unitNameByUi(tgtUi)} +${healAmt} (leech)`, {
                    target: tgtUi, amount: healAmt, leech: true,
                    ...(oldHp != null ? { old_hp: oldHp } : {}),
                    ...(newHp != null ? { hp_after: newHp } : {}),
                  });
                }
                continue;
              }
              // Sub-entry C: leech / passive shield (no `damage` field)
              if (info.damage == null && info.shield != null) {
                const shAmt = Math.round(Number(info.shield));
                const oldSh = info.old_shield != null ? Math.round(Number(info.old_shield)) : null;
                const newSh = Math.round(Number(info.new_shield ?? shAmt));
                if (shAmt !== 0) {
                  bridge._emit("shield", `${srcName}: ${shAmt > 0 ? "+" : ""}${shAmt} Shield → ${bridge._unitNameByUi(tgtUi)} (${newSh})`, {
                    target: tgtUi, amount: shAmt, new: newSh, leech: true,
                    ...(oldSh != null ? { old_shield: oldSh } : {}),
                  });
                }
                continue;
              }
              if (info.damage == null) continue;
              if (info.old_hp == null && info.new_hp == null && info.old_shield == null && info.new_shield == null) {
                bridge._recordWarning("action_damage.unknown_unit_shape", Object.keys(info).sort().join(","));
                continue;
              }

              const rawDmg = Math.round(Number(info.damage ?? 0));
              const explicitBlocked = info.shield_damage ?? info.absorb;
              const oldSh = info.old_shield != null ? Math.round(Number(info.old_shield)) : null;
              const newSh = info.new_shield != null ? Math.round(Number(info.new_shield)) : null;
              const blocked = explicitBlocked != null
                ? Math.max(0, Math.round(Number(explicitBlocked)))
                : (oldSh != null && newSh != null && oldSh > newSh ? oldSh - newSh : 0);
              const types = Array.isArray(info.type) ? info.type : [];
              const crit = Boolean(info.crit || info.is_crit || types.includes("CRIT") || types.includes(1));
              const sysEff = (info.system_eff && String(info.system_eff) !== "none") ? String(info.system_eff) : "";
              const hasCard = a.byCard === true || (a.card_id != null && a.card_id !== "" && Number(a.card_id) >= 0);
              const isAuto = (t === "action_damage_auto" || t === "action_fatal_auto_attack") && !hasCard;
              const isDot = Boolean(isAuto || (types.includes("DMG_ATTR_DOT_ATTACK") && !hasCard));
              const isExtra = Boolean(info.dmg_additional);
              const oldHp = info.old_hp != null ? Math.round(Number(info.old_hp)) : null;
              const newHp = info.new_hp != null ? Math.round(Number(info.new_hp)) : null;
              const hpLost = (oldHp != null && newHp != null) ? Math.max(0, oldHp - newHp) : null;
              // Detect Evasion / Nullification when unit survives (newHp > 0) with damage unaccounted for by HP+shield
              const evaded = (hpLost != null && newHp > 0 && rawDmg > hpLost + blocked)
                ? (rawDmg - hpLost - blocked)
                : 0;
              const dmg = evaded > 0 ? (hpLost + blocked) : rawDmg;
              if (dmg <= 0 && blocked <= 0 && evaded <= 0) continue;
              if (dmg > 0) bridge._recordDamageTotals(tgtUi, attackerUi, dmg, crit, cardName, blocked);
              const tgtName = bridge._unitNameByUi(tgtUi);
              const tags = [];
              if (blocked > 0) tags.push(`${blocked} blocked`);
              if (evaded > 0) tags.push(`${evaded} evaded`);
              const tagStr = tags.length ? ` (${tags.join(", ")})` : "";
              const trace = buildHitTrace({
                srcName, cardName, tgtName, dmg, rawDmg, blocked, evaded,
                oldHp, newHp, oldSh, newSh, crit, types, actionType: t, build: bridge.build,
              });
              bridge._emit(
                "damage",
                `${cardName ? `${srcName} · ${cardName}` : srcName} → ${tgtName}: ${dmg}${crit ? " CRIT" : ""}${tagStr}` +
                  (oldHp != null && newHp != null ? `, HP ${oldHp} → ${newHp}` : ""),
                {
                  target: tgtUi,
                  amount: dmg,
                  blocked,
                  ...(evaded > 0 ? { evaded, raw_damage: rawDmg } : {}),
                  crit,
                  ...(isDot ? { dot: true } : {}),
                  ...(isExtra ? { extra: true } : {}),
                  ...(sysEff ? { system_effect: sysEff } : {}),
                  ...(itemCritProb != null ? { crit_prob: itemCritProb } : {}),
                  attacker: attackerUi,
                  source: srcName,
                  card: cardName,
                  card_name: cardName,
                  ...(oldHp != null ? { old_hp: oldHp } : {}),
                  ...(newHp != null ? { hp_after: newHp } : {}),
                  ...(oldSh != null ? { old_shield: oldSh } : {}),
                  ...(newSh != null ? { shield_after: newSh } : {}),
                  trace,
                }
              );
            }
          }
        } else if (t === "action_shield" || t === "action_shield_auto" || t === "action_shield_change" || t === "action_shield_from_party") {
          const srcName = bridge._unitNameByUi(bridge._vmUnitToUi(a.source_id));
          for (const item of a.action_list || []) {
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);
              const amt = Math.round(Number(info.shield ?? info.delta ?? info.value ?? 0));
              const oldSh = info.old_shield != null ? Math.round(Number(info.old_shield)) : null;
              const newSh = Math.round(Number(info.new_shield ?? amt));
              if (amt === 0) continue;
              bridge._emit("shield", `${srcName}: ${amt > 0 ? "+" : ""}${amt} Shield → ${bridge._unitNameByUi(tgtUi)} (${newSh})`, {
                target: tgtUi, amount: amt, new: newSh,
                ...(oldSh != null ? { old_shield: oldSh } : {}),
              });
            }
          }
        } else if (t === "action_shield_expire") {
          for (const item of a.action_list || []) {
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);
              const oldSh = Math.round(Number(info.old_shield ?? info.shield ?? 0));
              const newSh = Math.round(Number(info.new_shield ?? 0));
              const lost = oldSh - newSh;
              if (lost > 0) {
                bridge._emit("shield", `${bridge._unitNameByUi(tgtUi)} Shield expired (${oldSh} → ${newSh})`, {
                  target: tgtUi, amount: -lost, new: newSh, old_shield: oldSh, expired: true,
                });
              }
            }
          }
        } else if (t === "action_heal" || t === "action_heal_from_party") {
          const srcName = bridge._unitNameByUi(bridge._vmUnitToUi(a.source_id));
          for (const item of a.action_list || []) {
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);
              const amt = Math.round(Number(info.heal ?? info.value ?? 0));
              const oldHp = info.old_hp != null ? Math.round(Number(info.old_hp)) : null;
              const newHp = info.new_hp != null ? Math.round(Number(info.new_hp)) : null;
              if (amt <= 0) continue;
              bridge._emit("heal", `${srcName} heals ${bridge._unitNameByUi(tgtUi)} +${amt}`, {
                target: tgtUi, amount: amt,
                ...(oldHp != null ? { old_hp: oldHp } : {}),
                ...(newHp != null ? { hp_after: newHp } : {}),
              });
            }
          }
        } else if (t === "action_maxhp_decrease") {
          for (const item of a.action_list || []) {
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);
              const oldMax = info.old_max_hp != null ? Math.round(Number(info.old_max_hp)) : null;
              const newMax = info.max_hp != null ? Math.round(Number(info.max_hp)) : null;
              if (oldMax != null && newMax != null && oldMax !== newMax) {
                bridge._emit("status", `${bridge._unitNameByUi(tgtUi)} Max HP ${oldMax} → ${newMax}`, {
                  holder: tgtUi, old: oldMax, new: newMax, delta: newMax - oldMax, maxhp: true,
                });
              }
            }
          }
        } else if (t === "action_ego_field" || t === "action_ego_field_max") {
          let emitted = false;
          for (const item of a.action_list || []) {
            for (const [tgtVm, info] of item.action_units || []) {
              if (!info || typeof info !== "object") continue;
              const tgtUi = bridge._vmUnitToUi(tgtVm);
              if (info.old_ego != null || info.new_ego != null) {
                emitTenacityChange(bridge, tgtUi, info.old_ego, info.new_ego, info.delta_energy, info.damage, info.ego_type, egoByUi);
                emitted = true;
              }
            }
          }
          if (!emitted && (a.old_ego != null || a.new_ego != null)) {
            const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
            emitTenacityChange(bridge, tgtUi, a.old_ego, a.new_ego, a.delta_energy, a.damage, a.ego_type, egoByUi);
          } else if (!emitted && a.value != null) {
            const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
            const newEgo = Number(a.value);
            if (tgtUi && Number.isFinite(newEgo)) {
              const oldEgo = egoByUi.has(tgtUi) ? egoByUi.get(tgtUi) : null;
              const deltaEnergy = t === "action_ego_field" ? Number(a.value_temp || 0) : 0;
              const egoType = (t === "action_ego_field" && a.msg && a.msg !== "NONE") ? a.msg : null;
              if (oldEgo != null) {
                emitTenacityChange(bridge, tgtUi, oldEgo, newEgo, deltaEnergy, null, egoType, egoByUi);
              } else {
                const n = roundEgo(newEgo);
                egoByUi.set(tgtUi, n);
                if (t === "action_ego_field") {
                  bridge._emit("tenacity", `${bridge._unitNameByUi(tgtUi)} Tenacity → ${fmtEgo(n)}`, {
                    target: tgtUi,
                    new_ego: n,
                    ...(egoType ? { ego_type: egoType } : {}),
                  });
                }
              }
            }
          }
        } else if (t === "action_monster_death" || t === "action_monster_summon_death" || t === "action_kill") {
          const rawTgts = Array.isArray(a.target_id) ? a.target_id : [a.target_id ?? a.source_id];
          for (const rt of rawTgts) {
            const tgtUi = bridge._vmUnitToUi(rt);
            if (tgtUi && tgtUi !== "party") {
              bridge._emit("kill", `${bridge._unitNameByUi(tgtUi)} is defeated`, { target: tgtUi });
            } else if (tgtUi === "party" && t === "action_kill") {
              bridge._emit("kill", "Party is defeated", { target: "party", instant_kill: true });
              const hpKey = bridge.mods?.STAT_TYPE?.S_CURRENT_HP;
              const pHp = hpKey != null ? Number(bridge.wt?.battle?.char?.status?.info?.[hpKey] ?? 0) : 0;
              if (pHp <= 0) partyKilledInBatch = true;
            }
          }
        } else if (t === "action_monster_run") {
          const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
          bridge._syncMonsterUids();
          if (tgtUi && tgtUi !== "party") {
            bridge._emit("kill", `${bridge._unitNameByUi(tgtUi)} fled`, { target: tgtUi, fled: true });
          }
        } else if (t === "action_monster_change") {
          const prevName = bridge._unitNameByUi(bridge._vmUnitToUi(a.target_id ?? a.source_id));
          bridge._syncMonsterUids();
          const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
          const nextName = bridge._unitNameByUi(tgtUi);
          bridge._emit("phase", prevName !== nextName ? `${prevName} transforms into ${nextName}` : `${nextName} changes form`, {
            target: tgtUi, transform: true,
          });
        } else if (t === "action_monster_half_death") {
          const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
          bridge._emit("phase", `${bridge._unitNameByUi(tgtUi)} enters downed state`, { target: tgtUi, half_death: true });
        } else if (t === "action_monster_half_death_revive") {
          const tgtUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
          bridge._emit("phase", `${bridge._unitNameByUi(tgtUi)} revives`, { target: tgtUi, revive: true });
        } else if (t === "action_boss_step" || t === "action_phase_change") {
          const rawVmId = a.target_id ?? a.source_id;
          const tgtUi = bridge._vmUnitToUi(rawVmId);
          const step = a.step ?? a.boss_step ?? a.phase ?? a.pattern_index ?? null;
          const patStr = a.pattern_id ? String(a.pattern_id) : "";
          const label = t === "action_boss_step"
            ? `${bridge._unitNameByUi(tgtUi)} advances boss phase${step != null ? ` (${step})` : ""}`
            : `${bridge._unitNameByUi(tgtUi)} shifts pattern${patStr ? ` (${patStr})` : ""}`;
          bridge._emit("phase", label, {
            target: tgtUi,
            ...(step != null ? { step } : {}),
            ...(patStr ? { pattern_id: patStr } : {}),
          });
          if (t === "action_phase_change" && patStr && rawVmId != null && typeof bridge._monsterVisual === "function") {
            const vmId = Number(rawVmId);
            const monObj = (bridge.wt?.battle?.monsters || []).find((x) => Number(x.id) === vmId) || null;
            const sp = bridge.monSpecByVm?.get(vmId) || {};
            const mr = monObj ? bridge.db?.get("monster", monObj.res_id) : null;
            const prev = bridge._monVisualByVm?.get(vmId) || {
              model_id: sp.model_id || String(mr?.link_model_define_id || ""),
              stance: sp.stance || "normal",
              cmdset: sp.cmdset || sp.model_id || null,
              skin: sp.skin || null,
            };
            const next = bridge._monsterVisual(monObj, sp, mr, patStr);
            bridge._monVisualByVm?.set(vmId, next);
            const modelChanged = Boolean(next.model_id && prev.model_id && next.model_id !== prev.model_id);
            const visualChanged = modelChanged
              || next.stance !== prev.stance
              || next.cmdset !== prev.cmdset
              || (next.skin || "default") !== (prev.skin || "default");
            if (visualChanged) {
              bridge._emit("monster", modelChanged ? `${bridge._unitNameByUi(tgtUi)} transforms` : "", {
                unit: tgtUi,
                phase: next.phase ?? step ?? 0,
                pattern: patStr,
                model_id: next.model_id,
                stance: next.stance,
                cmdset: next.cmdset,
                skin: next.skin || "default",
                log_hidden: true,
                ...(modelChanged ? { model_change: true, model_from: prev.model_id, stance_from: prev.stance } : {}),
              });
            }
          }
        } else if (t === "action_monster_card_use") {
          bridge._trigTag = null;
          bridge._trigTimingOnly = false;
          bridge._trigCardName = "";
          const unitUi = bridge._vmUnitToUi(a.source_id);
          const mcid = String(a.card_res_id || a.card_id || "");
          const mcRow = bridge.db.get("monster_card", mcid);
          const motion = (mcRow?.motion_type && mcRow.motion_type !== "none") ? mcRow.motion_type : "";
          const rawNm = mcRow ? bridge.tText(mcRow.name, "") : "";
          const isNone = !rawNm || rawNm.toLowerCase() === "none" || rawNm === mcid;
          let label = rawNm;
          let isSilentSetup = false;
          if (isNone) {
            const cat = String(mcRow?.monster_noti_category || "").toLowerCase();
            const tc = String(mcRow?.monster_turn_count || "");
            const notiFlag = String(mcRow?.monster_skill_noti_flag || "").toUpperCase();
            if (tc === "[-1]" && notiFlag === "NO") {
              label = "Phase Setup";
              isSilentSetup = true;
            } else if (cat.includes("attack")) label = "Enemy Attack";
            else if (cat.includes("def") || cat.includes("shield")) label = "Guard";
            else if (cat.includes("buff")) label = "Empower";
            else if (cat.includes("debuff")) label = "Afflict";
            else label = "Pattern Action";
          }
          bridge.lastMonsterCardName = label;
          blockSourceName = "";
          bridge._emit("monster", isSilentSetup ? `${bridge._unitNameByUi(unitUi)} activates ${label}` : `${bridge._unitNameByUi(unitUi)} uses ${label}`, {
            unit: unitUi, card: mcid, motion, start: false, unnamed: isNone,
          });
        } else if (t === "action_cs_new" || t === "action_cs_value_change" || t === "action_cs_remove") {
          const csInfo = a.action_cs || a.cs_info || a;
          const csId = String(csInfo.cs_res_id || csInfo.res_id || csInfo.cs_id || "");
          const csObj = csInfo.id != null ? bridge.wt?.battle?.csMap?.[csInfo.id] : null;
          const holderVm = csInfo.action_target_id ?? csInfo.target_id ?? csObj?.action_target_id ?? a.action_target_id ?? a.target_id ?? a.source_id;
          const holderUi = bridge._vmUnitToUi(holderVm);
          const holderKind = holderUi === "party" ? "party" : (bridge.monUiToVm.has(holderUi) ? "monster" : "member");
          if (csId) {
            const row = bridge.db.get("cs", csId);
            const showType = String(row?.show_type || "SHOW_TYPE_ICON").toUpperCase();
            const isHidden = HIDDEN_LOG_SHOW_TYPES.has(showType)
              || ["YES", "TRUE", "1"].includes(String(row?.is_hide ?? row?.hide_flag ?? "").toUpperCase());
            const nm = bridge.tText(row?.name, csId);
            const val = Number(csInfo.value ?? csInfo.stack ?? csInfo.new_value ?? 1);
            const oldVal = csInfo.old_value != null
              ? Number(csInfo.old_value)
              : (csInfo.delta != null
                  ? val - Number(csInfo.delta)
                  : (t === "action_cs_new" ? 0 : val));
            const removed = t === "action_cs_remove" || val <= 0;
            bridge._emit("status", `${bridge._unitNameByUi(holderUi)}: ${nm} ${removed ? "removed" : `→ ${val}`}`, {
              cs_id: csId, holder: holderUi, holder_kind: holderKind,
              old: oldVal, new: removed ? 0 : val, delta: (removed ? 0 : val) - oldVal, removed,
              show_type: showType,
              ...(isHidden ? { log_hidden: true } : {}),
            });
          }
        } else if (t === "action_card_get" || t === "action_card_new" || t === "action_card_copy") {
          const ids = a.action_card?.cards || a.action_card_new?.cards || (a.card_id != null ? [a.card_id] : []);
          const verb = t === "action_card_copy" ? "Copied" : "Created";
          for (const cid of ids) {
            const c = bridge.wt?.battle?.cardMap?.[cid];
            if (!c) continue;
            bridge._emit("create", `${verb} ${_cardName(c)}`, {
              card: Number(cid), card_id: String(c.res_id),
              owner: bridge.charVmToUi.get(Number(c.char_id)) || bridge.charVmToUi.get(1) || "c0",
              ...(t === "action_card_copy" ? { copied: true } : {}),
            });
          }
        } else if (t === "action_card_change") {
          const ids = a.action_card?.cards || (a.card_id != null ? [a.card_id] : []);
          for (const cid of ids) {
            const c = bridge.wt?.battle?.cardMap?.[cid];
            if (!c) continue;
            bridge._emit("create", `Transformed card → ${_cardName(c)}`, {
              card: Number(cid), card_id: String(c.res_id),
              owner: bridge.charVmToUi.get(Number(c.char_id)) || bridge.charVmToUi.get(1) || "c0",
              transformed: true,
            });
          }
        } else if (t === "action_card_remove") {
          const cid = a.card_id;
          const c = cid != null ? bridge.wt?.battle?.cardMap?.[cid] : null;
          if (c?.res_id) {
            bridge._emit("exhaust", `Removed ${_cardName(c)}`, {
              card: Number(cid), card_id: String(c.res_id),
              owner: bridge.charVmToUi.get(Number(c.char_id)) || bridge.charVmToUi.get(1) || "c0",
            });
          }
        } else if (t === "action_stress_change" || t === "action_stress_change_wait" || t === "action_stress_change_none_collapse") {
          const fallbackUi = bridge.charVmToUi.get(1) || "c0";
          for (const s of a.char_stress_info_array || []) {
            const cUi = bridge.charResToUi.get(String(s.char_res_id ?? s.char_id ?? ""))
              || bridge.charVmToUi.get(Number(s.char_id))
              || fallbackUi;
            const delta = Number(s.stress_value ?? ((s.to ?? 0) - (s.from ?? 0)));
            if (delta !== 0) {
              // Include both `char`/`delta` (read by app.html floating combat text) and legacy `unit`/`amount`.
              bridge._emit("stress", `${bridge._unitNameByUi(cUi)} Stress ${s.from ?? 0} → ${s.to ?? 0}`, {
                char: cUi, delta, value: s.to ?? 0,
                unit: cUi, amount: delta,
              });
            }
          }
        } else if (t === "action_card_move") {
          // Emit a concise log line only for CARD_PLACE_MONSTER (place 9) holds/returns (46 @skill_eff rows).
          const ac = a.action_card;
          const pFrom = Number(ac?.place_from ?? -1), pTo = Number(ac?.place_to ?? -1);
          if (ac && (pTo === 9 || pFrom === 9)) {
            const rawIds = (Array.isArray(ac.cards) && ac.cards.length ? ac.cards : ac.hand_cards) || [];
            const cMap = bridge.wt?.battle?.cardMap || {};
            const names = rawIds.map((cid) => {
              const co = (cid && typeof cid === "object") ? cid : cMap[cid];
              return co ? _cardName(co) : `#${cid}`;
            }).filter(Boolean);
            const monUi = ac.caster_id != null ? bridge._vmUnitToUi(ac.caster_id) : null;
            const monName = (monUi && monUi !== "party") ? bridge._unitNameByUi(monUi) : "Enemy";
            if (names.length) {
              const verb = pTo === 9 ? "holds" : "returns";
              bridge._emit("status", `${monName} ${verb} ${names.join(", ")}`, {
                holder: monUi || undefined, place_from: pFrom, place_to: pTo, cards: rawIds.map(Number),
              });
            }
          }
        } else if (t === "action_collapse_on") {
          if (partyKilledInBatch) continue;
          const cUi = _resolveCollapseChar(a, bi, ai, true);
          const who = bridge._unitNameByUi(cUi);
          let extra = "";
          for (const item of a.action_list || []) {
            for (const [, info] of item.action_units || []) {
              if (info && info.old_max_hp != null && info.max_hp != null && info.old_max_hp !== info.max_hp) {
                extra = ` (Max HP ${Math.round(info.old_max_hp)} → ${Math.round(info.max_hp)})`;
              }
            }
          }
          // Text matches app.html floatText regex: /has a Mental Breakdown|recovers from/
          bridge._emit("collapse", `${who} has a Mental Breakdown!${extra}`, { char: cUi, active: true });
        } else if (t === "action_collapse_off") {
          const cUi = _resolveCollapseChar(a, bi, ai, false);
          const who = bridge._unitNameByUi(cUi);
          let extra = "";
          for (const item of a.action_list || []) {
            for (const [, info] of item.action_units || []) {
              if (info && Number(info.heal || 0) > 0) {
                extra = ` (+${Math.round(Number(info.heal))} HP)`;
              }
            }
          }
          bridge._emit("collapse", `${who} recovers from Mental Breakdown${extra}`, { char: cUi, active: false });
        } else if (t === "action_link_crash") {
          if (partyKilledInBatch) continue;
          const cId = a.link_crash_char_id ?? a.source_id;
          const cUi = bridge.charVmToUi.get(Number(cId)) || bridge._vmUnitToUi(cId);
          bridge._emit("collapse", `Link Crash triggered (${bridge._unitNameByUi(cUi)}) — collapse penalty`, {
            char: cUi, link_crash: true,
          });
        } else if (t === "action_player_turn") {
          if (partyKilledInBatch) continue;
          bridge._trigTag = null;
          bridge._trigTimingOnly = false;
          bridge._trigCardName = "";
          if (!ctx.initial) {
            bridge._turnOverride = Number(bridge.wt?.battle?.turn || 1);
            bridge._emit("turn", `Turn ${bridge.wt?.battle?.turn || 1} begins (AP ${bridge.wt?.battle?.energy ?? 3})`);
          }
        } else if (t === "action_battle_win") {
          bridge.result = "win";
          bridge._emit("result", "Victory!", { result: "win" });
        } else if (t === "action_battle_lose" || t === "action_user_death") {
          if (bridge.spec?.fso?.gr) {
            bridge.result = "win";
            bridge._emit("result", "Team down (Great Rift cleared — score counts)", { result: "win", fell: true });
          } else {
            bridge.result = "lose";
            bridge._emit("result", "Defeat", { result: "lose" });
          }
        } else if (
          t === "action_card_select"
          || t === "action_card_select_spark"
          || t === "action_card_r_spark_select"
          || t === "action_card_res_select"
          || t === "action_card_option_select"
          || t === "action_battle_event"
        ) {
          bridge.lastInterruptBlock = a;
        } else if (t === "action_monster_wave" || t === "action_next_wave") {
          bridge._syncMonsterUids();
          const waveNum = a.value != null && Number.isFinite(Number(a.value))
            ? Number(a.value) + 1
            : bridge.waveIdx + 1;
          bridge._emit("wave", `Wave ${waveNum} begins`, { wave: waveNum, battle_id: a.wave_info || "" });
        } else if (t === "action_monster_summon" || t === "action_monster_create") {
          bridge._syncMonsterUids();
          const created = Array.isArray(a.action_monster_new) ? a.action_monster_new : [];
          const newUis = created
            .map((entry) => {
              const nid = entry?.new_id ?? entry?.monster_id ?? entry?.id;
              return nid != null ? bridge._vmUnitToUi(nid) : null;
            })
            .filter((u) => u && u !== "party");
          if (newUis.length) {
            const counts = new Map();
            for (const u of newUis) {
              const nm = bridge._unitNameByUi(u);
              counts.set(nm, (counts.get(nm) || 0) + 1);
            }
            const label = Array.from(counts.entries())
              .map(([nm, n]) => (n > 1 ? `${n}× ${nm}` : nm))
              .join(", ");
            const srcUi = a.source_id != null ? bridge._vmUnitToUi(a.source_id) : null;
            bridge._emit("summon", `Summoned ${label}`, {
              target: newUis[0],
              targets: newUis,
              ...(srcUi && srcUi !== "party" ? { source: srcUi } : {}),
            });
          } else {
            const mUi = bridge._vmUnitToUi(a.target_id ?? a.source_id);
            if (mUi !== "party") {
              bridge._emit("summon", `Summoned ${bridge._unitNameByUi(mUi)}`, { target: mUi });
            }
          }
        } else if (t && !(t in BATTLE_ACTION_CATALOG) && !LEGACY_ACTION_ALIASES.has(t)) {
          bridge._recordUnknownAction(t, a);
        }
      }
    }
    return emittedCard;
  } finally {
    bridge._turnOverride = prevTurnOverride;
    bridge._trigTag = null;
    bridge._trigTimingOnly = false;
    bridge._trigCardName = "";
  }
}
