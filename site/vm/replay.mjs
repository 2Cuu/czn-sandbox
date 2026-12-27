/**
 * replay.mjs — Deterministic Compare / Replay rotation evaluator for GamecoreBridge.
 *
 * Data-driven, divergence-resilient replay runner (100% legal VM execution, zero
 * deck/RNG mutation, zero hardcoded card/character IDs).
 * Invoked via `runReplaySummary.call(bridge, spec, actions, opts)`.
 */

import { round2, round4 } from "./catalog.mjs?v=0.3.3";
import { fastClone } from "./vm.mjs?v=0.3.3";

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0));
const isMutCard = (id) => /_mut\d*(?=_|$)/i.test(String(id || ""));

function isPartyDead(br) {
  if (br.result === "lose") return true;
  const st = br.mods?.STAT_TYPE;
  const pInfo = br.wt?.battle?.char?.status?.info;
  return Boolean(st && pInfo && Number(pInfo[st.S_CURRENT_HP] ?? 1) <= 0);
}

const isTrueWin = (br) => br.result === "win" && !isPartyDead(br);

function buildRotationProfile(steps) {
  const turns = [];
  const cardStats = new Map();
  const playedIds = new Set();
  const playedBases = new Set();
  const seenPlayable = new Map();
  let cur = null;

  for (let i = 0; i < steps.length; i++) {
    const h = steps[i];
    if (!h) continue;
    const tb = h.turnBefore || 1;
    if (!cur || cur.turn !== tb) {
      cur = { turn: tb, items: [], closer: null, payoffSet: new Set() };
      turns.push(cur);
    }
    const closes = Boolean(h.endedTurn || h.type === "end");
    if (closes && cur.closer == null) cur.closer = i;
    else cur.items.push(i);

    if (h.card_id) {
      playedIds.add(h.card_id);
      if (h.base_id) playedBases.add(h.base_id);
      const st = cardStats.get(h.card_id) || { plays: 0, draws: 0, apDelta: 0, ended: 0 };
      st.plays++;
      st.draws += h.drew || 0;
      st.apDelta += h.apDelta || 0;
      if (h.endedTurn) st.ended++;
      cardStats.set(h.card_id, st);
    }
    for (const cid of (h.heldPlayableIds || [])) {
      seenPlayable.set(cid, (seenPlayable.get(cid) || 0) + 1);
    }
    if (closes) cur = null;
  }

  // Flag late-turn high-damage non-engine actions so setup/draw cards run before nukers on divergence
  for (const seg of turns) {
    const turnDmg = seg.items.reduce((s, oi) => s + Math.max(0, Number(steps[oi]?.dmg || 0)), 0);
    if (turnDmg <= 0 || seg.items.length < 4) continue;
    const thresh = turnDmg * 0.12;
    for (let pos = Math.floor(seg.items.length * 0.35); pos < seg.items.length; pos++) {
      const oi = seg.items[pos], h = steps[oi];
      if (h?.type === "play" && !(h.drew > 0) && !(h.apDelta > 0) && Number(h.dmg || 0) >= thresh) {
        seg.payoffSet.add(oi);
      }
    }
  }

  const alwaysHeld = new Set([...seenPlayable].filter(([cid, n]) => n >= 2 && !playedIds.has(cid)).map(([cid]) => cid));
  const closerCardIds = new Set([...cardStats].filter(([, st]) => st.ended > 0 && st.ended >= st.plays * 0.5).map(([cid]) => cid));
  return { turns, cardStats, playedBases, alwaysHeld, closerCardIds };
}

function hasBaseInZones(br, baseId, owner, zoneKeys = ["hand", "deck", "discard"]) {
  if (!baseId || !br.wt?.battle) return false;
  const di = br.wt.battle.deck_info || {}, cm = br.wt.battle.cardMap || {};
  for (const k of zoneKeys) {
    for (const id of (Array.isArray(di[k]) ? di[k] : [])) {
      const c = cm[id];
      if (c && br._baseCardId(c.res_id) === baseId && (!owner || (br.charVmToUi.get(Number(c.char_id)) || "") === owner)) {
        return true;
      }
    }
  }
  return false;
}

function matchCardInHand(br, handViews, expected, wantUid, prefCost, { tier = "strict", requirePlayable = true, reservedBases = null, isCloser = false } = {}) {
  const pool = handViews.filter((cv) => cv && (!requirePlayable || cv.playable));
  if (!pool.length) return null;

  const expId = String(expected.card_id || "");
  const expBase = br._baseCardId(expId);
  const expOwner = String(expected.owner || "");
  const expSparks = expected.sparksSig != null ? String(expected.sparksSig) : "";
  const expName = String(expected.name || "");
  const hasPref = prefCost != null && Number.isFinite(Number(prefCost));
  const wantCost = hasPref ? Number(prefCost) : null;

  const pickBest = (hits) => {
    if (hits.length <= 1) return hits[0] || null;
    if (wantUid != null) {
      const d = hits.find((cv) => Number(cv.uid) === Number(wantUid));
      if (d && (!hasPref || Number(d.cost) <= wantCost)) return d;
    }
    if (hasPref) {
      return hits.find((cv) => Number(cv.cost) === wantCost)
        || [...hits].sort((a, b) => Number(a.cost ?? 99) - Number(b.cost ?? 99))[0];
    }
    return hits[0];
  };
  const firstMatch = (src, preds) => {
    for (const [ok, fn] of preds) {
      if (!ok) continue;
      const hit = pickBest(src.filter(fn));
      if (hit) return hit;
    }
    return null;
  };

  if (tier === "strict") {
    const direct = wantUid != null ? pool.find((cv) => Number(cv.uid) === Number(wantUid)) : null;
    if (direct && (!expId || direct.card_id === expId || br._baseCardId(direct.card_id) === expBase)) {
      if (hasPref && Number(direct.cost) > wantCost) {
        const cheaper = pool.filter((cv) => cv.card_id === direct.card_id && cv.owner === direct.owner && Number(cv.cost) < Number(direct.cost));
        if (cheaper.length) return pickBest(cheaper);
      }
      return direct;
    }
    return firstMatch(pool, [
      [expId && expOwner && expSparks, (cv) => cv.card_id === expId && cv.owner === expOwner && br._sparkSig(cv.sparks) === expSparks],
      [expId && expOwner, (cv) => cv.card_id === expId && cv.owner === expOwner],
      [expId, (cv) => cv.card_id === expId],
      [expBase && expOwner, (cv) => br._baseCardId(cv.card_id) === expBase && cv.owner === expOwner],
      [expBase, (cv) => br._baseCardId(cv.card_id) === expBase],
    ]);
  }

  // Fuzzy tier: never steal a pending base, or map a non-_mut / turn-closer onto a differently-named card
  const expIsMut = isMutCard(expId);
  const safe = pool.filter((cv) => {
    if (reservedBases?.has(`${cv.owner}|${br._baseCardId(cv.card_id)}`)) return false;
    if (!expIsMut && isMutCard(cv.card_id) && expName && cv.name !== expName) return false;
    if (isCloser && expName && cv.name !== expName) return false;
    return true;
  });
  if (!safe.length) return null;

  const expNoMut = br._noMutCardId(expId);
  const expRoot = br._rootCardId(expId);
  return firstMatch(safe, [
    [expName && expOwner, (cv) => cv.name === expName && cv.owner === expOwner],
    [expNoMut && expNoMut !== expBase && expOwner, (cv) => br._noMutCardId(cv.card_id) === expNoMut && cv.owner === expOwner],
    [expRoot && expRoot !== expNoMut && expOwner && !hasBaseInZones(br, expBase, expOwner), (cv) => br._rootCardId(cv.card_id) === expRoot && cv.owner === expOwner],
  ]);
}

function pickFillerCard(br, handViews, profile, { mode = "stall", excludeUids = null, reserveAp = 0, preferOwner = "" } = {}) {
  const curAp = Number(br.wt?.battle?.energy ?? 0);
  const cands = [];
  for (const cv of handViews) {
    if (!cv?.playable || excludeUids?.has(Number(cv.uid))) continue;
    const cid = String(cv.card_id || "");
    if (profile.closerCardIds.has(cid)) continue;

    const st = profile.cardStats.get(cid);
    const inRot = Boolean(st) || profile.playedBases.has(br._baseCardId(cid));
    const isGen = Number(cv.uid) >= 1000;
    const cost = Number(cv.cost ?? 0);
    const avgDraw = st ? st.draws / st.plays : 0;
    const avgAp = st ? st.apDelta / st.plays : 0;
    if (cost > 0 && avgAp < 0 && curAp - cost < reserveAp) continue;

    if (mode === "stall") {
      if (profile.alwaysHeld.has(cid) || (!inRot && !(isGen && cost === 0))) continue;
      if (st && avgDraw <= 0 && avgAp <= 0 && cost > 0) continue;
      cands.push({ cv, cost, score: avgDraw * 120 + avgAp * 50 + (cost === 0 ? 15 : -cost * 10) });
    } else {
      const sameOwner = preferOwner && cv.owner === preferOwner ? 1 : 0;
      if (!inRot && !isGen && !sameOwner) continue;
      const heldPen = profile.alwaysHeld.has(cid) ? -200 : 0;
      cands.push({ cv, cost, score: heldPen + avgDraw * 100 + avgAp * 40 + sameOwner * 65 + (isGen && cost === 0 ? 50 : 0) + (cost === 0 ? 25 : -cost * 15) });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.cost - b.cost);
  return cands[0]?.cv || null;
}

function classifyAlignment(total, matched, deferred, fillers, synthEnds) {
  const ratio = total > 0 ? matched / total : 1;
  const mode = (matched === total && deferred === 0 && fillers === 0 && synthEnds === 0) ? "exact"
    : (ratio >= 0.94 && fillers <= 2 && synthEnds === 0) ? "reordered"
    : (ratio >= 0.78 ? "adapted" : "partial");
  return { mode, confidence: ratio >= 0.94 ? "high" : (ratio >= 0.78 ? "medium" : "low"), match_ratio: round4(ratio) };
}

export async function runReplaySummary(spec, actions, opts = {}) {
  const critMode = String(opts.crit_mode || "expected").toLowerCase();
  const infiniteHp = Boolean(opts.infinite_hp);
  const acts = Array.isArray(actions) ? actions : [];
  const rawHints = opts.baselineHints || null;
  const collectHints = Boolean(opts.collectHints);
  const origTotal = acts.filter((a) => a && typeof a === "object" && a.type !== "lab_crit").length;

  const countValid = (arr) => (Array.isArray(arr) ? arr.reduce((n, x) => n + (x ? 1 : 0), 0) : 0);
  const hintsForMode = (mode, overrideHints) => {
    const src = overrideHints !== undefined ? overrideHints : rawHints;
    if (Array.isArray(src)) return src;
    if (!src || typeof src !== "object") return null;
    const pref = mode === "always" ? src.always : src.never;
    const alt = mode === "always" ? src.never : src.always;
    if (Array.isArray(pref) && Array.isArray(alt)) return countValid(alt) > countValid(pref) ? alt : pref;
    return Array.isArray(pref) ? pref : (Array.isArray(alt) ? alt : null);
  };

  const RETRY_WITH_SNAP = Symbol("RETRY_WITH_SNAP");
  const outerSnap = this._snapshotBridgeFields();
  let sharedStartSnap = null;

  const runSingle = async (mode, recordProbs = false, useStepSnap = false, overrideHints = undefined) => {
    const collecting = collectHints && overrideHints === undefined;
    const baselineHints = collecting ? null : hintsForMode(mode, overrideHints);
    const baseProfile = baselineHints ? buildRotationProfile(baselineHints) : null;
    const specCopy = { ...spec, crit_mode: mode };
    const divergences = [];
    const hints = collecting ? new Array(acts.length).fill(null) : null;
    let killTurn = null, actionsRun = 0, origMatched = 0, deferredCount = 0, fillerPlays = 0, synthEnds = 0;
    const memberCritAcc = {}, stepHits = new Map(), memberLiveProbAcc = {}, cardLiveProbAcc = {};

    if (this._critState) {
      this._critState.recordProbs = recordProbs;
      this._critState.probByActionId.clear();
      this._critState.depth = 0;
      this._critState.suppressed = 0;
      this._critState.applied = 0;
      this._critState.calcStack.length = 0;
    }
    if (sharedStartSnap) {
      this._restorePreviewSnap(sharedStartSnap, true, { restoreWarnings: true });
      this.spec = specCopy;
      this.critMode = mode;
      this._undoStack = [];
      this.redoStack = [];
      this._previewCache.clear();
      if (this._critState) {
        this._critState.mode = mode;
        this._critState.recordProbs = recordProbs;
        this._critState.probByActionId.clear();
        this._critState.depth = 0;
        this._critState.suppressed = 0;
        this._critState.applied = 0;
        this._critState.calcStack.length = 0;
      }
    } else {
      try {
        await this.startBattle(specCopy, { _replaying: true, _skipState: true });
      } catch (startErr) {
        if (Array.isArray(specCopy.start_picks) && specCopy.start_picks.length) {
          const { start_picks: _sp, ...retrySpec } = specCopy;
          await this.startBattle(retrySpec, { _replaying: true, _skipState: true });
        } else throw startErr;
      }
      // Reuse Turn-1 post-startBattle state across expected-mode passes whenever startBattle
      // was completely independent of crit_mode (zero crit checks, zero start damage, zero start interrupts).
      if (
        critMode === "expected"
        && (this._critState?.applied ?? 1) === 0
        && !this._hasPendingInterrupt()
        && !(this.log || []).some((e) => e?.kind === "damage")
      ) {
        try {
          sharedStartSnap = this._capturePreviewSnap({ includeRedo: false });
        } catch (_) {
          sharedStartSnap = null;
        }
      }
    }

      const { STAT_TYPE } = this.mods;
      const monMetaCache = new Map();
      const cacheAliveMons = () => {
        if (!infiniteHp || !this.wt?.battle) return;
        const b = this.wt.battle;
        for (const mon of (b.monsters || [])) {
          if (!mon || mon.state === "death" || mon.state === false) continue;
          const idStr = String(mon.id);
          if (monMetaCache.has(idStr)) continue;
          const cards = Object.entries(b.monsterCards || {})
            .filter(([k]) => k.startsWith(idStr))
            .map(([k, v]) => [k, v, b.cardMap?.[v] ? fastClone(b.cardMap[v]) : null]);
          monMetaCache.set(idStr, {
            phase: b.monsterPhase?.[idStr] !== undefined ? fastClone(b.monsterPhase[idStr]) : undefined,
            pattern: b.monsterPattern?.[idStr] !== undefined ? fastClone(b.monsterPattern[idStr]) : undefined,
            cards,
          });
        }
      };
      cacheAliveMons();

      const healUnits = () => {
        if (!infiniteHp || !this.wt?.battle) return;
        cacheAliveMons();
        const b = this.wt.battle;
        const pInfo = b.char?.status?.info;
        if (pInfo) {
          const maxHp = Math.max(1, Number(this._liveStat(Number(b.char.id ?? 0), STAT_TYPE.S_HP, pInfo[STAT_TYPE.S_HP] ?? 1)));
          if (Number(pInfo[STAT_TYPE.S_CURRENT_HP] ?? 0) < maxHp) pInfo[STAT_TYPE.S_CURRENT_HP] = maxHp;
        }
        for (const mon of (b.monsters || [])) {
          const mInfo = mon?.status?.info;
          if (!mInfo) continue;
          const mMax = Math.max(1, Number(mInfo[STAT_TYPE.S_HP] ?? mInfo[STAT_TYPE.S_HP_INIT] ?? 1));
          if (Number(mInfo[STAT_TYPE.S_CURRENT_HP] ?? 0) < mMax) mInfo[STAT_TYPE.S_CURRENT_HP] = mMax;
          if (mon.state === "death" || mon.state === false) {
            mon.state = true;
            const idStr = String(mon.id), cached = monMetaCache.get(idStr);
            if (!cached) continue;
            if (cached.phase !== undefined && b.monsterPhase && !(idStr in b.monsterPhase)) b.monsterPhase[idStr] = fastClone(cached.phase);
            if (cached.pattern !== undefined && b.monsterPattern && !(idStr in b.monsterPattern)) b.monsterPattern[idStr] = fastClone(cached.pattern);
            for (const [ck, cv, co] of (b.monsterCards ? cached.cards : [])) {
              if (!(ck in b.monsterCards)) b.monsterCards[ck] = cv;
              if (co && b.cardMap && !(cv in b.cardMap)) b.cardMap[cv] = fastClone(co);
            }
          }
        }
        if (b.game_end) b.game_end = false;
        if (typeof b.game_result === "string" && b.game_result && b.game_result !== "BATTLE_RESULT_TYPE_NONE") {
          b.game_result = "BATTLE_RESULT_TYPE_NONE";
        } else if (b.game_result && typeof b.game_result === "object") {
          b.game_result.game_end = false;
          if (b.game_result.game_result) b.game_result.game_result = "BATTLE_RESULT_TYPE_NONE";
        }
        const LS = this.mods?.LogicState;
        if (LS && (b.current_state === LS.Win || b.current_state === LS.Lose || b.current_state === LS.proc_death_event)) {
          b.current_state = LS.MainPhaseAutoAvailable;
        }
        if (this.result === "lose" || this.result === "win") this.result = null;
      };

      const defaultAutoPick = (pend) => {
        const optsList = Array.isArray(pend?.options) ? pend.options : [];
        if (pend?.kind === "option" || pend?.ui === "option") return [optsList[0]?.uid ?? optsList[0]?.id ?? 0];
        return optsList.slice(0, Math.max(0, Number(pend?.min ?? pend?.count ?? 0))).map((o) => o?.uid ?? o?.id ?? 0);
      };

      const sampleCrits = () => {
        if (!this.wt) return;
        for (const sp of (specCopy.members || [])) {
          const vmId = this.charUiToVm.get(sp.uid);
          if (vmId == null) continue;
          const c = Number(this._liveStat(vmId, STAT_TYPE.S_CRI, sp.cri ?? 0));
          const acc = memberCritAcc[sp.name || sp.uid] || (memberCritAcc[sp.name || sp.uid] = { sum: 0, n: 0 });
          acc.sum += c; acc.n += 1;
        }
      };

      const remapOnePick = (pend, rawPick, hintPick) => {
        const optsList = Array.isArray(pend?.options) ? pend.options : [];
        if (pend?.kind === "option" || pend?.ui === "option" || !optsList.length) return rawPick;
        const availByUid = new Map(), availCards = [];
        for (const o of optsList) {
          const oUid = Number(o?.uid ?? o?.id ?? NaN);
          if (!Number.isFinite(oUid)) continue;
          const cv = { uid: oUid, card_id: String(o.card_id || ""), owner: String(o.owner || ""), name: String(o.name || ""), sparks: Array.isArray(o.sparks) ? o.sparks : [], playable: true };
          availByUid.set(oUid, cv);
          availCards.push(cv);
        }
        if (!availCards.length) return rawPick;
        const arr = Array.isArray(rawPick) ? rawPick : (rawPick != null ? [rawPick] : []);
        const used = new Set(), mapped = [];
        for (let pi = 0; pi < arr.length; pi++) {
          const wantUid = Number(arr[pi]), hp = Array.isArray(hintPick) ? hintPick[pi] : null, direct = availByUid.get(wantUid);
          if (direct && !used.has(wantUid)) {
            const expId = hp?.card_id ? String(hp.card_id) : "";
            if (!expId || direct.card_id === expId || this._baseCardId(direct.card_id) === this._baseCardId(expId)) {
              mapped.push(wantUid); used.add(wantUid); continue;
            }
          }
          const alt = hp ? this._pickMatchingCard(availCards, hp, { exclude: used }) : null;
          if (alt) { mapped.push(alt.uid); used.add(alt.uid); }
        }
        const minNeed = Math.max(0, Number(pend?.min ?? pend?.count ?? 0));
        for (const cv of availCards) {
          if (mapped.length >= minNeed) break;
          if (!used.has(cv.uid)) { mapped.push(cv.uid); used.add(cv.uid); }
        }
        return mapped;
      };

      const fixTarget = (actCopy) => {
        if (actCopy.target == null || actCopy.target === "" || !["play", "ego", "lab_cs"].includes(actCopy.type)) return;
        const tStr = String(actCopy.target);
        if (tStr === "party" || this.charUiToVm?.has(tStr) || /^c\d+(?:_\d+)?$/.test(tStr)) return;
        const vmMonId = this.monUiToVm.get(tStr);
        const monObj = vmMonId != null ? (this.wt.battle.monsters || []).find((m) => m && Number(m.id) === Number(vmMonId)) : null;
        if (monObj && this._isMonAlive(monObj)) return;
        let defVm = -1;
        if (actCopy.type === "play" && actCopy.uid != null) {
          const cid = Number(actCopy.uid), cObj = this.wt.battle.cardMap?.[cid];
          defVm = this._defaultMonsterTargetVm(this.wt, cid, (cObj ? this.db?.get?.("card", cObj.res_id) : null)?.target_for_ui);
        } else if (actCopy.type === "ego") {
          const es = this._replayEgoSlotCheck
            ? this._replayEgoSlotCheck(Number(actCopy.slot))
            : this._epStateView?.().slots?.[Number(actCopy.slot)];
          defVm = this._defaultMonsterTargetVm(this.wt, es?.card_uid ?? null, (es?.card_id ? this.db?.get?.("card", es.card_id) : null)?.target_for_ui);
        }
        if (defVm >= 0) actCopy.target = this.monVmToUi.get(defVm) || actCopy.target;
        else {
          const alive = (this.wt.battle.monsters || []).find((m) => m && this._isMonAlive(m));
          if (alive) actCopy.target = this.monVmToUi.get(Number(alive.id)) || actCopy.target;
        }
      };

      const captureDamageStep = (stepKey, logStart) => {
        const hitsOut = [];
        let sumDmg = 0;
        for (let li = logStart; li < (this.log || []).length; li++) {
          const e = this.log[li];
          if (e?.kind !== "damage" || !e.data || e.data.target === "party") continue;
          const amt = Math.max(0, Math.round(Number(e.data.amount || 0)));
          if (amt <= 0) continue;
          sumDmg += amt;
          const attName = this._unitNameByUi(e.data.attacker || "");
          const cardName = String(e.data.card || e.data.card_name || "?");
          const turnKey = String(Math.max(1, Number(e.turn || this.wt?.battle?.turn || 1)));
          const prob = (typeof e.data.crit_prob === "number" && Number.isFinite(e.data.crit_prob)) ? e.data.crit_prob : null;
          if (prob != null && attName) {
            for (const [map, k] of [[memberLiveProbAcc, attName], [cardLiveProbAcc, `${attName}\0${cardName}`]]) {
              const a = map[k] || (map[k] = { wsum: 0, w: 0, sum: 0, n: 0 });
              a.wsum += prob * amt; a.w += amt; a.sum += prob; a.n += 1;
            }
          }
          hitsOut.push({ attacker: attName, card: cardName, turn: turnKey, amount: amt, prob });
        }
        if (hitsOut.length) {
          const prev = stepHits.get(stepKey);
          if (prev) prev.push(...hitsOut); else stepHits.set(stepKey, hitsOut);
        }
        return sumDmg;
      };

      const getHandViews = () => {
        const h = this.wt.battle.deck_info?.hand || [];
        const out = [];
        for (let hi = 0; hi < h.length; hi++) {
          const cv = this._replayCardView ? this._replayCardView(Number(h[hi]), true) : this._cardView(Number(h[hi]));
          if (cv) out.push(cv);
        }
        return out;
      };
      const expectedFor = (act, bh) => ({
        card_id: bh?.card_id || act?.card_id || "",
        owner: bh?.owner || act?.owner || "",
        sparksSig: bh?.sparksSig ?? null,
        name: bh?.name || "",
      });
      const findPlayCard = (handViews, act, bh, matchOpts) => {
        const exp = expectedFor(act, bh);
        const prefCost = bh?.cost != null ? Number(bh.cost) : null;
        return matchCardInHand(this, handViews, exp, Number(act.uid), prefCost, matchOpts);
      };

      const resolveEgo = (actCopy, bHint) => {
        const epDeck = Array.isArray(this.wt.battle.ep_skill_deck) ? this.wt.battle.ep_skill_deck : [];
        const slotEntry = (si) => (si === 3 ? this.wt.battle.temp_ep_skill_slot : (Number.isInteger(si) && si >= 0 && si < 3 ? epDeck[si] : null)) || null;
        const entryOwner = (en) => String(en.owner || this.charVmToUi.get(en.isPartner ? Number(en.char_id) - 3 : Number(en.char_id)) || "");
        let slot = Number(actCopy.slot);
        if (bHint && (bHint.ego_card_id || bHint.owner)) {
          const expBase = this._baseCardId(bHint.ego_card_id);
          const matches = (en) => {
            if (!en) return false;
            const rid = String(en.card_res_id || en.res_id || en.skill?.res_id || "");
            const own = entryOwner(en);
            const knd = String(en.kind || ((en.isPartner || en.card?.is_partner_skill) ? "partner" : "ego"));
            return (expBase && this._baseCardId(rid) === expBase && (!bHint.owner || own === bHint.owner))
              || Boolean(bHint.owner && own === bHint.owner && bHint.ego_kind && knd === bHint.ego_kind);
          };
          if (!matches(slotEntry(slot))) {
            const alt = [0, 1, 2, 3].find((si) => matches(slotEntry(si)));
            if (alt != null) slot = alt;
          }
        }
        const used = slotEntry(slot);
        const rid = used ? String(used.card_res_id || used.res_id || used.skill?.res_id || "") : "";
        const sv = this._replayEgoSlotCheck ? this._replayEgoSlotCheck(slot) : this._epStateView?.()?.slots?.[slot];
        const canUse = Boolean(used) && (sv ? (!sv.empty && !sv.blocked) : Number(this.wt?.battle?.ep ?? 0) >= 0);
        return {
          slot, rid, canUse,
          label: rid ? (this.db?.getCardNameText?.(rid) || rid) : `Ego slot ${slot + 1}`,
          owner: used ? entryOwner(used) : "",
          kind: used ? String(used.kind || ((used.isPartner || used.card?.is_partner_skill) ? "partner" : "ego")) : "ego",
        };
      };

      const pushPick = (p) => this.performAction({ ...this.pendingAction, picks: [...(this.pendingAction?.picks || []), p] }, { _replaying: true, _skipState: true });

      // Auto-resolve any mandatory start_pick unlocked in variant (e.g. Adelheid E0->E6)
      for (let g = 0; this._hasPendingInterrupt() && g < 4; g++) {
        const autoPick = defaultAutoPick(this._extractPending());
        try { await pushPick(autoPick); }
        catch (_) { this.pendingAction = null; break; }
        divergences.push({ index: -1, step: 0, action: "start_pick", card: "Battle Start", reason: `Start-of-battle choice opened (auto-picked ${autoPick.length})` });
      }
      captureDamageStep("start", 0);
      sampleCrits();
      healUnits();

      const execOne = async (actCopy, stepKey, { origIdx = -1, bHint = null, stepLabel = "", avoidDeath = false, isFiller = false, chosenView = null, egoInfo = null, handViews = null } = {}) => {
        fixTarget(actCopy);
        const turnBefore = Number(this.wt?.battle?.turn || 1);
        const apBefore = Number(this.wt?.battle?.energy ?? 0);
        const deckBefore = collecting ? new Set(this.wt?.battle?.deck_info?.deck || []) : null;
        const heldPlayableIds = collecting ? (handViews || getHandViews()).filter((c) => c.playable && Number(c.uid) !== Number(actCopy.uid)).map((c) => c.card_id) : null;
        const logStart = (this.log || []).length;
        const needRollback = actCopy.type === "play" || actCopy.type === "ego" || actCopy.type === "end";
        let preSnap = null;
        if ((useStepSnap || isFiller) && needRollback) {
          try { preSnap = this._capturePreviewSnap(); } catch (_) {}
        }

        const stepHint = collecting ? { type: actCopy.type, turnBefore } : null;
        if (stepHint && chosenView) {
          Object.assign(stepHint, {
            card_id: chosenView.card_id, base_id: this._baseCardId(chosenView.card_id),
            owner: chosenView.owner, name: chosenView.name, sparksSig: this._sparkSig(chosenView.sparks),
          });
          if (chosenView.cost != null && Number.isFinite(Number(chosenView.cost))) stepHint.cost = Number(chosenView.cost);
        } else if (stepHint && egoInfo?.rid) {
          Object.assign(stepHint, { ego_card_id: egoInfo.rid, owner: egoInfo.owner, ego_kind: egoInfo.kind });
        }

        const origPicks = Array.isArray(actCopy.picks) && actCopy.picks.length ? actCopy.picks : null;
        let stepMutated = false;
        try {
          if (origPicks && (collecting || bHint?.picks?.length)) {
            const { picks: _omit, ...firstAct } = actCopy;
            await this.performAction(firstAct, { _replaying: true, _skipState: true });
            stepMutated = true;
            const pickHints = collecting ? [] : null;
            for (let pc = 0; this._hasPendingInterrupt() && pc < origPicks.length; pc++) {
              const pend = this._extractPending(), rawP = origPicks[pc];
              if (collecting) {
                const optsList = Array.isArray(pend?.options) ? pend.options : [];
                pickHints.push((pend?.kind !== "option" && pend?.ui !== "option" && Array.isArray(rawP))
                  ? rawP.map((u) => {
                      const o = optsList.find((x) => Number(x?.uid ?? x?.id) === Number(u));
                      return o ? { card_id: String(o.card_id || ""), owner: String(o.owner || ""), name: String(o.name || ""), sparksSig: this._sparkSig(o.sparks) } : null;
                    })
                  : null);
                await pushPick(rawP);
              } else {
                await pushPick(remapOnePick(pend, rawP, bHint.picks[pc]));
              }
            }
            if (stepHint && pickHints) stepHint.picks = pickHints;
          } else {
            await this.performAction(actCopy, { _replaying: true, _skipState: true });
            stepMutated = true;
          }

          for (let g = 0; this._hasPendingInterrupt() && g < 4; g++) {
            const autoPick = defaultAutoPick(this._extractPending());
            await pushPick(autoPick);
            divergences.push({ index: origIdx, step: origIdx + 1, action: actCopy.type, card: stepLabel, reason: `${stepLabel} opened an extra choice in variant (auto-picked ${autoPick.length})` });
          }

          // Party-wipe guard (covers Great Rift too, where HP <= 0 sets result="win")
          if (avoidDeath && !infiniteHp && isPartyDead(this)) {
            if (!preSnap && !useStepSnap && needRollback) throw RETRY_WITH_SNAP;
            if (preSnap) { this._restorePreviewSnap(preSnap, false); return { ok: false, fatal: true }; }
          }

          const turnAfter = Number(this.wt?.battle?.turn || 1);
          if (isFiller && turnAfter > turnBefore && preSnap) {
            this._restorePreviewSnap(preSnap, false);
            return { ok: false, endedEarly: true };
          }

          const dmg = captureDamageStep(stepKey, logStart);
          sampleCrits();
          if (isTrueWin(this) && killTurn == null) killTurn = turnAfter;

          if (stepHint) {
            const afterSet = turnAfter === turnBefore && deckBefore ? new Set(this.wt?.battle?.deck_info?.deck || []) : null;
            let drew = 0;
            if (afterSet) for (const id of deckBefore) if (!afterSet.has(id)) drew++;
            Object.assign(stepHint, {
              turnAfter, endedTurn: turnAfter > turnBefore,
              apDelta: Number(this.wt?.battle?.energy ?? 0) - apBefore,
              dmg, drew, heldPlayableIds,
            });
            hints[origIdx] = stepHint;
          }

          healUnits();
          actionsRun++;
          return { ok: true, endedTurn: turnAfter > turnBefore };
        } catch (err) {
          if (err === RETRY_WITH_SNAP) throw err;
          if (!useStepSnap && !isFiller && needRollback && (stepMutated || !err?._vmUntouched)) throw RETRY_WITH_SNAP;
          if (preSnap) {
            try { this._restorePreviewSnap(preSnap, false); } catch (_) {}
          } else {
            captureDamageStep(stepKey, logStart);
            if (this._hasPendingInterrupt()) {
              try { await pushPick(defaultAutoPick(this._extractPending())); } catch (_) { this.pendingAction = null; }
            }
          }
          return { ok: false, err };
        }
      };

      const battleStopped = () => !infiniteHp && (isTrueWin(this) || isPartyDead(this));

      if (!baseProfile) {
        for (let i = 0; i < acts.length; i++) {
          if (battleStopped()) break;
          healUnits();
          const a = acts[i];
          if (!a || typeof a !== "object" || a.type === "lab_crit") continue;
          const actCopy = { ...a };
          let stepLabel = actCopy.type, chosenView = null, egoInfo = null, handViews = null;

          if (actCopy.type === "play" && actCopy.uid != null) {
            handViews = getHandViews();
            chosenView = findPlayCard(handViews, actCopy, null, { tier: "strict" }) || findPlayCard(handViews, actCopy, null, { tier: "fuzzy" });
            if (!chosenView) {
              const unp = findPlayCard(handViews, actCopy, null, { tier: "strict", requirePlayable: false });
              const nm = unp?.name || (actCopy.card_id ? (this.db?.getCardNameText?.(actCopy.card_id) || actCopy.card_id) : `Card #${actCopy.uid}`);
              const curAp = Number(this.wt.battle.energy ?? 0), needAp = Number(unp?.cost ?? 0);
              const reason = unp ? (Number.isFinite(needAp) && needAp > curAp ? `Not enough AP for ${nm} (need ${needAp}, have ${curAp})` : `${nm} is unplayable`) : `${nm} not in hand (draw/hand order differed)`;
              divergences.push({ index: i, step: i + 1, action: "play", card: nm, reason });
              continue;
            }
            actCopy.uid = Number(chosenView.uid);
            stepLabel = chosenView.name || chosenView.card_id || `Card #${chosenView.uid}`;
          } else if (actCopy.type === "ego") {
            egoInfo = resolveEgo(actCopy, null);
            actCopy.slot = egoInfo.slot;
            stepLabel = egoInfo.label;
          }

          const r = await execOne(actCopy, i, { origIdx: i, stepLabel, chosenView, egoInfo, handViews });
          if (r.ok) origMatched++;
          else divergences.push({ index: i, step: i + 1, action: actCopy.type, card: stepLabel, reason: this._formatReplayError(r.err, stepLabel) });
        }
      } else {
        let fillSeq = 0;
        for (let ti = 0; ti < baseProfile.turns.length; ti++) {
          if (battleStopped()) break;
          healUnits();
          const seg = baseProfile.turns[ti];
          const curVmTurn = Number(this.wt?.battle?.turn || 1);
          const pending = [...seg.items];
          const fatalDeferred = new Set(), badFillerUids = new Set();
          const closerAct = seg.closer != null ? acts[seg.closer] : null;
          const closerHint = seg.closer != null ? baselineHints[seg.closer] : null;
          const closerIsPlay = closerAct?.type === "play";
          const closerCost = closerHint?.cost != null ? Number(closerHint.cost) : 0;
          const closerOwner = closerHint?.owner || closerAct?.owner || "";
          const findCloser = (hv) => !closerIsPlay ? null
            : (findPlayCard(hv, closerAct, closerHint, { tier: "strict", isCloser: true })
              || findPlayCard(hv, closerAct, closerHint, { tier: "fuzzy", isCloser: true }));
          let lastPlayedOrig = -1, fillerGuard = 0, unlockGuard = 0, turnEndedEarly = false;

          const tryPlayAt = async (pi, tier, handViews, reservedBases) => {
            const oi = pending[pi];
            if (fatalDeferred.has(oi)) return false;
            const a = acts[oi];
            if (!a || typeof a !== "object" || a.type === "lab_crit") { pending.splice(pi, 1); return true; }
            const bh = baselineHints[oi], actCopy = { ...a };
            let stepLabel = actCopy.type, chosenView = null;

            if (actCopy.type === "play" && actCopy.uid != null) {
              chosenView = findPlayCard(handViews, actCopy, bh, { tier, reservedBases, isCloser: Boolean(bh?.endedTurn) });
              if (!chosenView) return false;
              actCopy.uid = Number(chosenView.uid);
              stepLabel = chosenView.name || chosenView.card_id || `Card #${chosenView.uid}`;
            } else if (actCopy.type === "ego") {
              if (tier === "fuzzy") return false;
              const eg = resolveEgo(actCopy, bh);
              if (!eg.canUse) return false;
              actCopy.slot = eg.slot;
              stepLabel = eg.label;
            } else if (tier === "fuzzy") return false;

            const r = await execOne(actCopy, oi, { origIdx: oi, bHint: bh, stepLabel, chosenView, avoidDeath: true });
            if (r.ok) {
              if (pi > 0 || oi < lastPlayedOrig) deferredCount++;
              if (oi > lastPlayedOrig) lastPlayedOrig = oi;
              origMatched++;
              pending.splice(pi, 1);
              fatalDeferred.clear(); badFillerUids.clear();
              return true;
            }
            if (r.fatal) { fatalDeferred.add(oi); return false; }
            divergences.push({ index: oi, step: oi + 1, action: actCopy.type, card: stepLabel, reason: this._formatReplayError(r.err, stepLabel) });
            pending.splice(pi, 1);
            return true;
          };

          const tryScan = async (tier, handViews, skipPayoffs = false) => {
            const reserved = tier === "fuzzy"
              ? new Set(pending.map((oi) => {
                  const cid = baselineHints[oi]?.card_id || acts[oi]?.card_id || "";
                  return cid ? `${baselineHints[oi]?.owner || acts[oi]?.owner || ""}|${this._baseCardId(cid)}` : "";
                }).filter(Boolean))
              : null;
            for (let pi = 0; pi < pending.length; pi++) {
              if (skipPayoffs && seg.payoffSet.has(pending[pi])) continue;
              if (await tryPlayAt(pi, tier, handViews, reserved)) return true;
            }
            return false;
          };

          const tryFiller = async (handViews, mode, preferOwner = "") => {
            const fc = pickFillerCard(this, handViews, baseProfile, { mode, excludeUids: badFillerUids, reserveAp: closerCost, preferOwner });
            if (!fc) return false;
            const defVm = this._defaultMonsterTargetVm(this.wt, Number(fc.uid), (this.db?.get?.("card", fc.card_id) || {}).target_for_ui);
            const target = defVm >= 0 ? this.monVmToUi.get(defVm) : undefined;
            const fAct = { type: "play", uid: Number(fc.uid), card_id: fc.card_id, owner: fc.owner, ...(target ? { target } : {}) };
            const r = await execOne(fAct, `fill_${seg.turn}_${fillSeq++}`, { stepLabel: fc.name || fc.card_id, avoidDeath: true, isFiller: true });
            if (r.ok) { fillerPlays++; fatalDeferred.clear(); badFillerUids.clear(); return true; }
            badFillerUids.add(Number(fc.uid));
            return false;
          };

          const hasBuried = (onlySetup) => pending.some((oi) => {
            if (fatalDeferred.has(oi) || (onlySetup && seg.payoffSet.has(oi))) return false;
            const cid = baselineHints[oi]?.card_id || acts[oi]?.card_id || "";
            return cid && hasBaseInZones(this, this._baseCardId(cid), baselineHints[oi]?.owner || acts[oi]?.owner || "", ["deck"]);
          });

          for (let safety = 0; safety < 90; safety++) {
            if (battleStopped()) break;
            if (Number(this.wt?.battle?.turn || 1) > curVmTurn) { turnEndedEarly = true; break; }
            healUnits();
            const hv = getHandViews();

            if (pending.length > 0 && await tryPlayAt(0, "strict", hv, null)) continue;
            if (seg.payoffSet.size > 0) {
              if (await tryScan("strict", hv, true) || await tryScan("fuzzy", hv, true)) continue;
              if (fillerGuard < 6 && hasBuried(true) && await tryFiller(hv, "stall")) { fillerGuard++; continue; }
            }
            if (await tryScan("strict", hv) || await tryScan("fuzzy", hv)) continue;
            if (fillerGuard < 6 && hasBuried(false) && await tryFiller(hv, "stall")) { fillerGuard++; continue; }
            if (closerIsPlay && unlockGuard < 3 && !findCloser(hv) && await tryFiller(hv, "unlock_closer", closerOwner)) { unlockGuard++; continue; }
            break;
          }

          for (const oi of pending) {
            const a = acts[oi], bh = baselineHints[oi], cid = bh?.card_id || a?.card_id || "";
            const nm = bh?.name || (cid ? (this.db?.getCardNameText?.(cid) || cid) : a?.type || `#${oi + 1}`);
            const reason = fatalDeferred.has(oi) ? `${nm} skipped (would wipe party on T${seg.turn})`
              : (turnEndedEarly ? `${nm} skipped (T${seg.turn} ended early)` : `${nm} unavailable on T${seg.turn}`);
            divergences.push({ index: oi, step: oi + 1, action: a?.type || "play", card: nm, reason });
          }

          if (seg.closer != null && !turnEndedEarly && !battleStopped()) {
            const ci = seg.closer;
            let closed = false;
            if (closerAct?.type === "end") {
              const r = await execOne({ ...closerAct }, ci, { origIdx: ci, bHint: closerHint, stepLabel: "End Turn" });
              if (r.ok) { origMatched++; closed = r.endedTurn || Number(this.wt?.battle?.turn || 1) > curVmTurn; }
              else divergences.push({ index: ci, step: ci + 1, action: "end", card: "End Turn", reason: this._formatReplayError(r.err, "End Turn") });
            } else if (closerIsPlay) {
              const cv = findCloser(getHandViews());
              if (cv) {
                const r = await execOne({ ...closerAct, uid: Number(cv.uid) }, ci, { origIdx: ci, bHint: closerHint, stepLabel: cv.name || cv.card_id, chosenView: cv });
                if (r.ok) { origMatched++; closed = r.endedTurn || Number(this.wt?.battle?.turn || 1) > curVmTurn; }
                else divergences.push({ index: ci, step: ci + 1, action: "play", card: cv.name || cv.card_id, reason: this._formatReplayError(r.err, cv.name || cv.card_id) });
              } else {
                const nm = closerHint?.name || (closerHint?.card_id ? (this.db?.getCardNameText?.(closerHint.card_id) || closerHint.card_id) : `Card #${closerAct.uid}`);
                divergences.push({ index: ci, step: ci + 1, action: "play", card: nm, reason: `${nm} (turn-ender) not playable on T${seg.turn}` });
              }
            }
            if (!closed && !battleStopped() && Number(this.wt?.battle?.turn || 1) === curVmTurn && ti < baseProfile.turns.length - 1) {
              const er = await execOne({ type: "end" }, `end_${seg.turn}`, { stepLabel: "End Turn (sync)" });
              if (er.ok) synthEnds++;
            }
          }
        }
      }

      const t = this.totals || {};
      const baseCritRates = {}, critRates = {};
      for (const [nm, acc] of Object.entries(memberCritAcc)) {
        const statP = acc.n > 0 ? clamp01((acc.sum / acc.n) / 100) : 0;
        baseCritRates[nm] = round4(statP);
        const la = memberLiveProbAcc[nm];
        const liveP = la?.w > 0 ? la.wsum / la.w : (la?.n > 0 ? la.sum / la.n : statP);
        critRates[nm] = Math.round(clamp01(liveP) * 10000) / 10000;
      }

      return {
        total_damage: Number(t.dealt || 0),
        taken: Number(t.taken || 0),
        by_member: { ...(t.by_member || {}) },
        by_card: { ...(t.by_card || {}) },
        by_turn: { ...(t.by_turn || {}) },
        hits: Number(t.hits || 0),
        crits: Number(t.crits || 0),
        kill_turn: killTurn,
        result: isPartyDead(this) ? "lose" : (this.result || null),
        turn: Number(this.wt?.battle?.turn || 1),
        actions_run: actionsRun,
        orig_total: origTotal,
        orig_matched: origMatched,
        deferred: deferredCount,
        filler_plays: fillerPlays,
        synth_ends: synthEnds,
        alignment: classifyAlignment(origTotal, origMatched, deferredCount, fillerPlays, synthEnds),
        member_crit_rates: critRates,
        member_base_crit_rates: baseCritRates,
        divergences,
        stepHits,
        cardLiveProbAcc,
        hints,
      };
  };
  const runWithRetry = async (mode, recordProbs = false, overrideHints = undefined) => {
    try { return await runSingle(mode, recordProbs, false, overrideHints); }
    catch (err) {
      if (err === RETRY_WITH_SNAP) return await runSingle(mode, recordProbs, true, overrideHints);
      throw err;
    }
  };

  try {
    if (critMode !== "expected") {
      const r = await runWithRetry((critMode === "always" || critMode === "never") ? critMode : "random", true);
      delete r.stepHits; delete r.cardLiveProbAcc;
      return r;
    }

    let rNev = await runWithRetry("never", true);
    let rAlw;
    if (rNev.crit_applied === 0 && rNev.crits === 0 && hintsForMode("never") === hintsForMode("always")) {
      rAlw = rNev;
    } else {
      rAlw = await runWithRetry("always", true);
      if (collectHints && rNev.orig_matched < rAlw.orig_matched && rAlw.hints) {
        const guided = await runWithRetry("never", true, rAlw.hints);
        if (guided.orig_matched > rNev.orig_matched) rNev = guided;
      } else if (collectHints && rAlw.orig_matched < rNev.orig_matched && rNev.hints) {
        const guided = await runWithRetry("always", true, rNev.hints);
        if (guided.orig_matched > rAlw.orig_matched) rAlw = guided;
      }
    }

    const byMember = {}, byCard = {}, byTurn = {};
    let totalExp = 0, expCrits = 0;

    const fallbackProb = (att, card) => {
      const ca = rNev.cardLiveProbAcc[`${att}\0${card}`] || rAlw.cardLiveProbAcc[`${att}\0${card}`];
      if (ca?.w > 0) return ca.wsum / ca.w;
      if (ca?.n > 0) return ca.sum / ca.n;
      return rNev.member_crit_rates[att] ?? rAlw.member_crit_rates[att] ?? 0;
    };

    const allSteps = [...new Set([...rNev.stepHits.keys(), ...rAlw.stepHits.keys()])].sort((a, b) => {
      if (a === b) return 0;
      if (a === "start") return -1;
      if (b === "start") return 1;
      const na = typeof a === "number", nb = typeof b === "number";
      return (na && nb) ? a - b : (na ? -1 : (nb ? 1 : String(a).localeCompare(String(b))));
    });

    // Empirical crit multipliers from paired steps (fallback only when one crit branch ended markedly shorter)
    const ratioCard = new Map(), ratioAtt = new Map();
    for (const sk of allSteps) {
      const nh = rNev.stepHits.get(sk), ah = rAlw.stepHits.get(sk);
      if (!nh || !ah || nh.length !== ah.length) continue;
      for (let i = 0; i < nh.length; i++) {
        if (nh[i].attacker === ah[i].attacker && nh[i].card === ah[i].card && nh[i].amount > 0 && ah[i].amount >= nh[i].amount) {
          for (const [m, k] of [[ratioCard, `${nh[i].attacker}\0${nh[i].card}`], [ratioAtt, nh[i].attacker]]) {
            const r = m.get(k) || { n: 0, a: 0 }; r.n += nh[i].amount; r.a += ah[i].amount; m.set(k, r);
          }
        }
      }
    }
    const critMultOf = (att, card) => {
      const rc = ratioCard.get(`${att}\0${card}`);
      if (rc?.n > 0) return rc.a / rc.n;
      const ra = ratioAtt.get(att);
      return ra?.n > 0 ? ra.a / ra.n : 1;
    };

    const addExp = (att, card, turn, val, pUsed) => {
      byMember[att || "Team"] = (byMember[att || "Team"] || 0) + val;
      byCard[card || "?"] = (byCard[card || "?"] || 0) + val;
      byTurn[String(turn || "1")] = (byTurn[String(turn || "1")] || 0) + val;
      totalExp += val;
      if (pUsed != null) expCrits += pUsed;
    };

    const alwFuller = rAlw.orig_matched >= rNev.orig_matched + 3 && rAlw.total_damage > 0;
    const nevFuller = rNev.orig_matched >= rAlw.orig_matched + 3 && rNev.total_damage > 0;

    for (const sk of allSteps) {
      const nh = rNev.stepHits.get(sk) || [], ah = rAlw.stepHits.get(sk) || [];
      if (nh.length && ah.length && nh.length === ah.length && nh.every((n, hi) => n.attacker === ah[hi].attacker && n.card === ah[hi].card)) {
        for (let hi = 0; hi < nh.length; hi++) {
          const n = nh[hi], a = ah[hi], p = n.prob ?? a.prob ?? fallbackProb(n.attacker, n.card);
          addExp(n.attacker, n.card, n.turn, n.amount * (1 - p) + a.amount * p, (n.prob != null || a.prob != null || a.amount !== n.amount) ? p : 0);
        }
      } else if (!nh.length && ah.length && alwFuller) {
        for (const a of ah) {
          const p = a.prob ?? fallbackProb(a.attacker, a.card), cm = critMultOf(a.attacker, a.card);
          addExp(a.attacker, a.card, a.turn, (cm > 0 ? a.amount / cm : a.amount) * (1 - p) + a.amount * p, p);
        }
      } else if (!ah.length && nh.length && nevFuller) {
        for (const n of nh) {
          const p = n.prob ?? fallbackProb(n.attacker, n.card), cm = critMultOf(n.attacker, n.card);
          addExp(n.attacker, n.card, n.turn, n.amount * (1 - p) + (n.amount * cm) * p, p);
        }
      } else {
        const usedA = new Set();
        for (const n of nh) {
          const ai = ah.findIndex((x, idx) => !usedA.has(idx) && x.attacker === n.attacker && x.card === n.card);
          const a = ai >= 0 ? ah[ai] : null;
          if (ai >= 0) usedA.add(ai);
          const p = n.prob ?? a?.prob ?? fallbackProb(n.attacker, n.card);
          addExp(n.attacker, n.card, n.turn, a ? (n.amount * (1 - p) + a.amount * p) : (n.amount * (1 - p)), (n.prob != null || a?.prob != null || (a && a.amount !== n.amount)) ? p : 0);
        }
        for (let ai = 0; ai < ah.length; ai++) {
          if (usedA.has(ai)) continue;
          const a = ah[ai], p = a.prob ?? fallbackProb(a.attacker, a.card);
          addExp(a.attacker, a.card, a.turn, a.amount * p, p);
        }
      }
    }

    const roundMap = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, round2(v)]));
    const mergedCrit = Object.fromEntries(
      [...new Set([...Object.keys(rNev.member_crit_rates), ...Object.keys(rAlw.member_crit_rates)])]
        .map((nm) => [nm, rAlw.member_crit_rates[nm] ?? rNev.member_crit_rates[nm] ?? 0])
    );
    const best = rAlw.orig_matched >= rNev.orig_matched ? rAlw : rNev;

    return {
      total_damage: round2(totalExp),
      taken: Math.round((rNev.taken + rAlw.taken) / 2),
      by_member: roundMap(byMember),
      by_card: roundMap(byCard),
      by_turn: roundMap(byTurn),
      hits: Math.round((rNev.hits + rAlw.hits) / 2),
      crits: Math.round(expCrits * 10) / 10,
      kill_turn: rNev.kill_turn ?? rAlw.kill_turn ?? null,
      result: best.result,
      turn: Math.max(rNev.turn, rAlw.turn),
      actions_run: best.actions_run,
      orig_total: origTotal,
      orig_matched: best.orig_matched,
      deferred: best.deferred,
      filler_plays: best.filler_plays,
      synth_ends: best.synth_ends,
      alignment: best.alignment,
      member_crit_rates: mergedCrit,
      member_base_crit_rates: best.member_base_crit_rates,
      non_crit_damage: rNev.total_damage,
      all_crit_damage: rAlw.total_damage,
      divergences: best.divergences,
      hints: (rNev.hints || rAlw.hints) ? { never: rNev.hints || null, always: rAlw.hints || null } : null,
    };
  } finally {
    this._restoreBridgeFields(outerSnap);
  }
}
