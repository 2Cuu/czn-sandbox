/**
 * replay.mjs — Deterministic Compare / Replay rotation evaluator for GamecoreBridge.
 *
 * Extracted from `gamecore_bridge.mjs` so the 510-line expected/non-crit/all-crit/evade
 * rotation replay & live crit-probability branch logic lives in a focused standalone module.
 * Invoked via `runReplaySummary.call(bridge, spec, actions, opts)`.
 */

import { round2, round4 } from "./catalog.mjs?v=0.1.0";
import { fastClone } from "./vm.mjs?v=0.1.0";

export async function runReplaySummary(spec, actions, opts = {}) {
    const critMode = String(opts.crit_mode || "expected").toLowerCase();
    const infiniteHp = Boolean(opts.infinite_hp);
    const acts = Array.isArray(actions) ? actions : [];
    const rawHints = opts.baselineHints || null;
    const hintsForMode = (mode) => {
      if (Array.isArray(rawHints)) return rawHints;
      if (rawHints && typeof rawHints === "object") {
        if (mode === "always" && Array.isArray(rawHints.always)) return rawHints.always;
        if (Array.isArray(rawHints.never)) return rawHints.never;
        if (Array.isArray(rawHints.always)) return rawHints.always;
      }
      return null;
    };
    const collectHints = Boolean(opts.collectHints);

    const RETRY_WITH_SNAP = Symbol("RETRY_WITH_SNAP");
    const runSingle = async (mode, recordProbs = false, useStepSnap = false) => {
      const baselineHints = hintsForMode(mode);
      const specCopy = { ...spec, crit_mode: mode };
      const snap = this._snapshotBridgeFields();
      const divergences = [];
      const hints = collectHints ? new Array(acts.length).fill(null) : null;
      let killTurn = null;
      let actionsRun = 0;
      const memberCritAcc = {};
      const stepHits = new Map();
      const memberLiveProbAcc = {};
      const cardLiveProbAcc = {};
      try {
        if (this._critState) {
          this._critState.recordProbs = recordProbs;
          this._critState.probByActionId.clear();
        }
        try {
          await this.startBattle(specCopy);
        } catch (startErr) {
          if (Array.isArray(specCopy.start_picks) && specCopy.start_picks.length) {
            const { start_picks: _sp, ...retrySpec } = specCopy;
            await this.startBattle(retrySpec);
          } else {
            throw startErr;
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
            const cards = [];
            for (const [k, v] of Object.entries(b.monsterCards || {})) {
              if (k.startsWith(idStr)) cards.push([k, v, b.cardMap?.[v] ? fastClone(b.cardMap[v]) : null]);
            }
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
          const pInfo = this.wt.battle.char?.status?.info;
          if (pInfo) {
            const cid = Number(this.wt.battle.char.id ?? 0);
            const maxHp = Math.max(1, Number(this._liveStat(cid, STAT_TYPE.S_HP, pInfo[STAT_TYPE.S_HP] ?? 1)));
            if (Number(pInfo[STAT_TYPE.S_CURRENT_HP] ?? 0) < maxHp) {
              pInfo[STAT_TYPE.S_CURRENT_HP] = maxHp;
            }
          }
          for (const mon of (this.wt.battle.monsters || [])) {
            const mInfo = mon?.status?.info;
            if (!mInfo) continue;
            const mMax = Math.max(1, Number(mInfo[STAT_TYPE.S_HP] ?? mInfo[STAT_TYPE.S_HP_INIT] ?? 1));
            const cur = Number(mInfo[STAT_TYPE.S_CURRENT_HP] ?? 0);
            if (cur < mMax) {
              mInfo[STAT_TYPE.S_CURRENT_HP] = mMax;
            }
            if (mon.state === "death" || mon.state === false) {
              mon.state = true;
              const b0 = this.wt.battle;
              const idStr = String(mon.id);
              const cached = monMetaCache.get(idStr);
              if (cached) {
                if (cached.phase !== undefined && b0.monsterPhase && !(idStr in b0.monsterPhase)) b0.monsterPhase[idStr] = fastClone(cached.phase);
                if (cached.pattern !== undefined && b0.monsterPattern && !(idStr in b0.monsterPattern)) b0.monsterPattern[idStr] = fastClone(cached.pattern);
                if (b0.monsterCards) {
                  for (const [ck, cv, co] of cached.cards) {
                    if (!(ck in b0.monsterCards)) b0.monsterCards[ck] = cv;
                    if (co && b0.cardMap && !(cv in b0.cardMap)) b0.cardMap[cv] = fastClone(co);
                  }
                }
              }
            }
          }
          const b = this.wt.battle;
          if (b.game_end) b.game_end = false;
          if (typeof b.game_result === "string" && b.game_result && b.game_result !== "BATTLE_RESULT_TYPE_NONE") {
            b.game_result = "BATTLE_RESULT_TYPE_NONE";
          } else if (b.game_result && typeof b.game_result === "object") {
            b.game_result.game_end = false;
            if (b.game_result.game_result) b.game_result.game_result = "BATTLE_RESULT_TYPE_NONE";
          }
          const LS = this.mods?.LogicState;
          if (LS && (b.current_state === LS.Win || b.current_state === LS.Lose || b.current_state === LS.proc_death_event || b.current_state === 33)) {
            b.current_state = LS.MainPhaseAutoAvailable;
          }
          if (this.result === "lose" || this.result === "win") this.result = null;
        };
        const defaultAutoPick = (pend) => {
          const isOpt = pend?.kind === "option" || pend?.ui === "option";
          const optsList = Array.isArray(pend?.options) ? pend.options : [];
          const minNeed = Math.max(0, Number(pend?.min ?? pend?.count ?? 0));
          return isOpt
            ? [optsList[0]?.uid ?? optsList[0]?.id ?? 0]
            : optsList.slice(0, minNeed).map((o) => o?.uid ?? o?.id ?? 0);
        };
        const sampleCrits = () => {
          if (!this.wt) return;
          for (const sp of (specCopy.members || [])) {
            const vmId = this.charUiToVm.get(sp.uid);
            if (vmId == null) continue;
            const c = Number(this._liveStat(vmId, STAT_TYPE.S_CRI, sp.cri ?? 0));
            const nm = sp.name || sp.uid;
            if (!memberCritAcc[nm]) memberCritAcc[nm] = { sum: 0, n: 0, last: c };
            memberCritAcc[nm].sum += c;
            memberCritAcc[nm].n += 1;
            memberCritAcc[nm].last = c;
          }
        };
        // Auto-resolve any mandatory start_pick unlocked in variant (e.g. Adelheid E0->E6) so subsequent actions run
        let spGuard = 0;
        while (this._hasPendingInterrupt() && spGuard++ < 4) {
          const autoPick = defaultAutoPick(this._extractPending());
          const nextPicks = [...(this.pendingAction?.picks || []), autoPick];
          try {
            await this.performAction({ ...this.pendingAction, picks: nextPicks }, { _replaying: true, _skipState: true });
          } catch (_) {
            this.pendingAction = null;
            break;
          }
          divergences.push({
            index: -1,
            step: 0,
            action: "start_pick",
            card: "Battle Start",
            reason: `Start-of-battle choice opened (auto-picked ${autoPick.length})`,
          });
        }
        const captureDamageStep = (stepIdx, logStart) => {
          const hitsOut = [];
          for (let li = logStart; li < (this.log || []).length; li++) {
            const e = this.log[li];
            if (!e || e.kind !== "damage" || !e.data) continue;
            if (e.data.target === "party") continue;
            const amt = Math.max(0, Math.round(Number(e.data.amount || 0)));
            if (amt <= 0) continue;
            const attUi = e.data.attacker || "";
            const attName = this._unitNameByUi(attUi);
            const cardName = String(e.data.card || e.data.card_name || "?");
            const turnKey = String(Math.max(1, Number(e.turn || this.wt?.battle?.turn || 1)));
            const rawProb = e.data.crit_prob;
            const prob = (typeof rawProb === "number" && Number.isFinite(rawProb)) ? rawProb : null;
            if (prob != null && attName) {
              const ma = memberLiveProbAcc[attName] || (memberLiveProbAcc[attName] = { wsum: 0, w: 0, sum: 0, n: 0 });
              ma.wsum += prob * amt; ma.w += amt; ma.sum += prob; ma.n += 1;
              const ck = `${attName}\0${cardName}`;
              const ca = cardLiveProbAcc[ck] || (cardLiveProbAcc[ck] = { wsum: 0, w: 0, sum: 0, n: 0 });
              ca.wsum += prob * amt; ca.w += amt; ca.sum += prob; ca.n += 1;
            }
            hitsOut.push({ attacker: attName, card: cardName, turn: turnKey, amount: amt, prob });
          }
          if (hitsOut.length) stepHits.set(stepIdx, hitsOut);
        };
        // Capture any battle-start enemy damage
        captureDamageStep(-1, 0);
        sampleCrits();
        healUnits();

        const remapOnePick = (pend, rawPick, hintPick) => {
          const optsList = Array.isArray(pend?.options) ? pend.options : [];
          const isOptSelect = pend?.kind === "option" || pend?.ui === "option";
          if (isOptSelect || !optsList.length) return rawPick;
          const availByUid = new Map();
          const availCards = [];
          for (const o of optsList) {
            const oUid = Number(o?.uid ?? o?.id ?? NaN);
            if (!Number.isFinite(oUid)) continue;
            const cv = {
              uid: oUid,
              card_id: String(o.card_id || ""),
              owner: String(o.owner || ""),
              name: String(o.name || ""),
              sparks: Array.isArray(o.sparks) ? o.sparks : [],
              playable: true,
            };
            availByUid.set(oUid, cv);
            availCards.push(cv);
          }
          if (!availCards.length) return rawPick;
          const arr = Array.isArray(rawPick) ? rawPick : (rawPick != null ? [rawPick] : []);
          const used = new Set();
          const mapped = [];
          for (let pi = 0; pi < arr.length; pi++) {
            const wantUid = Number(arr[pi]);
            const hp = Array.isArray(hintPick) ? hintPick[pi] : null;
            const direct = availByUid.get(wantUid);
            if (direct && !used.has(wantUid)) {
              const expId = hp?.card_id ? String(hp.card_id) : "";
              if (!expId || direct.card_id === expId || this._baseCardId(direct.card_id) === this._baseCardId(expId)) {
                mapped.push(wantUid);
                used.add(wantUid);
                continue;
              }
            }
            const alt = hp ? this._pickMatchingCard(availCards, hp, { exclude: used }) : null;
            if (alt) {
              mapped.push(alt.uid);
              used.add(alt.uid);
            }
          }
          const minNeed = Math.max(0, Number(pend?.min ?? pend?.count ?? 0));
          for (const cv of availCards) {
            if (mapped.length >= minNeed) break;
            if (!used.has(cv.uid)) {
              mapped.push(cv.uid);
              used.add(cv.uid);
            }
          }
          return mapped;
        };

        for (let i = 0; i < acts.length; i++) {
          if (this.result === "win" && !infiniteHp) {
            if (killTurn == null) killTurn = Number(this.wt?.battle?.turn || 1);
            break;
          }
          if (this.result === "lose" && !infiniteHp) break;
          healUnits();
          const a = acts[i];
          if (!a || typeof a !== "object") continue;
          const actCopy = { ...a };
          if (actCopy.type === "lab_crit") continue;
          const bHint = baselineHints ? baselineHints[i] : null;
          let stepLabel = actCopy.type;
          const stepHint = collectHints ? { type: actCopy.type } : null;

          if (actCopy.type === "play" && actCopy.uid != null) {
            const handIds = (this.wt.battle.deck_info?.hand || []).map(Number);
            const handViews = handIds.map((hid) => this._cardView(hid)).filter(Boolean);
            const wantUid = Number(actCopy.uid);
            const expected = {
              card_id: bHint?.card_id || actCopy.card_id || "",
              owner: bHint?.owner || actCopy.owner || "",
              sparks: bHint?.sparks || null,
              sparksSig: bHint?.sparksSig ?? null,
              name: bHint?.name || "",
            };
            const directView = handViews.find((cv) => Number(cv.uid) === wantUid) || null;
            const prefCost = bHint?.cost != null ? Number(bHint.cost) : null;
            const directMatches = directView && (
              !expected.card_id
              || directView.card_id === expected.card_id
              || this._baseCardId(directView.card_id) === this._baseCardId(expected.card_id)
              || this._noMutCardId(directView.card_id) === this._noMutCardId(expected.card_id)
            );
            let chosen = null;
            if (directMatches && directView.playable) {
              // If random cost reduction shifted to an identical copy in hand, prefer the copy matching baseline cost.
              if (prefCost != null && Number.isFinite(prefCost) && Number(directView.cost) > prefCost) {
                const cheaper = this._pickMatchingCard(handViews, {
                  card_id: directView.card_id, owner: directView.owner,
                  sparksSig: this._sparkSig(directView.sparks),
                }, { requirePlayable: true, preferCost: prefCost });
                chosen = (cheaper && Number(cheaper.cost) < Number(directView.cost)) ? cheaper : directView;
              } else {
                chosen = directView;
              }
            }
            if (!chosen && (expected.card_id || expected.name)) {
              chosen = this._pickMatchingCard(handViews, expected, { requirePlayable: true, preferCost: prefCost });
            }
            if (!chosen && directMatches) {
              chosen = directView;
            }
            if (!chosen && (expected.card_id || expected.name)) {
              chosen = this._pickMatchingCard(handViews, expected, { requirePlayable: false, preferCost: prefCost });
            }
            if (!chosen) {
              const nm = expected.name
                || (expected.card_id ? (this.db?.getCardNameText?.(expected.card_id) || expected.card_id) : `Card #${wantUid}`);
              divergences.push({
                index: i,
                step: i + 1,
                action: actCopy.type,
                card: nm,
                reason: `${nm} not in hand (draw/hand order differed)`,
              });
              continue;
            }
            actCopy.uid = Number(chosen.uid);
            stepLabel = chosen.name || chosen.card_id || `Card #${chosen.uid}`;
            if (!chosen.playable) {
              const curAp = Number(this.wt.battle.energy ?? 0);
              const needAp = Number(chosen.cost ?? 0);
              const why = (Number.isFinite(needAp) && needAp > curAp)
                ? `Not enough AP for ${stepLabel} (need ${needAp}, have ${curAp})`
                : `${stepLabel} is unplayable`;
              divergences.push({ index: i, step: i + 1, action: actCopy.type, card: stepLabel, reason: why });
              continue;
            }
            if (stepHint) {
              stepHint.card_id = chosen.card_id;
              stepHint.owner = chosen.owner;
              stepHint.name = chosen.name;
              stepHint.sparksSig = this._sparkSig(chosen.sparks);
              if (chosen.cost != null && Number.isFinite(Number(chosen.cost))) stepHint.cost = Number(chosen.cost);
            }
          } else if (actCopy.type === "ego") {
            const epDeck = Array.isArray(this.wt.battle.ep_skill_deck) ? this.wt.battle.ep_skill_deck : [];
            const slotEntry = (si) => (si === 3 ? this.wt.battle.temp_ep_skill_slot : (Number.isInteger(si) && si >= 0 && si < 3 ? epDeck[si] : null)) || null;
            const entryOwner = (en) => String(en.owner || this.charVmToUi.get(en.isPartner ? Number(en.char_id) - 3 : Number(en.char_id)) || "");
            const curEntry = slotEntry(Number(actCopy.slot));
            if (bHint && (bHint.ego_card_id || bHint.owner)) {
              const expBase = this._baseCardId(bHint.ego_card_id);
              const matchesEntry = (en) => {
                if (!en) return false;
                const rid = String(en.card_res_id || en.res_id || en.skill?.res_id || "");
                const own = entryOwner(en);
                const knd = String(en.kind || ((en.isPartner || en.card?.is_partner_skill) ? "partner" : "ego"));
                if (expBase && this._baseCardId(rid) === expBase && (!bHint.owner || own === bHint.owner)) return true;
                if (bHint.owner && own === bHint.owner && bHint.ego_kind && knd === bHint.ego_kind) return true;
                return false;
              };
              if (!matchesEntry(curEntry)) {
                const altSlot = [0, 1, 2, 3].find((si) => matchesEntry(slotEntry(si)));
                if (altSlot != null) actCopy.slot = altSlot;
              }
            }
            const usedSlot = Number(actCopy.slot);
            const usedEntry = slotEntry(usedSlot);
            if (usedEntry) {
              const rid = String(usedEntry.card_res_id || usedEntry.res_id || usedEntry.skill?.res_id || "");
              const nm = this.db?.getCardNameText?.(rid) || rid;
              stepLabel = nm || `Ego slot ${usedSlot + 1}`;
              if (stepHint) {
                stepHint.ego_card_id = rid;
                stepHint.owner = entryOwner(usedEntry);
                stepHint.ego_kind = String(usedEntry.kind || ((usedEntry.isPartner || usedEntry.card?.is_partner_skill) ? "partner" : "ego"));
              }
            }
          }

          if (actCopy.target != null && actCopy.target !== "" && (actCopy.type === "play" || actCopy.type === "ego" || actCopy.type === "lab_cs")) {
            const tStr = String(actCopy.target);
            const isNonMonster = tStr === "party" || this.charUiToVm?.has(tStr) || /^c\d+(?:_\d+)?$/.test(tStr);
            if (!isNonMonster) {
              const vmMonId = this.monUiToVm.get(tStr);
              const monObj = vmMonId != null
                ? (this.wt.battle.monsters || []).find((m) => m && Number(m.id) === Number(vmMonId))
                : null;
              if (!monObj || !this._isMonAlive(monObj)) {
                let defVm = -1;
                if (actCopy.type === "play" && actCopy.uid != null) {
                  const cid = Number(actCopy.uid);
                  const cObj = this.wt.battle.cardMap?.[cid];
                  const cRow = cObj ? (this.db?.get?.("card", cObj.res_id) || {}) : {};
                  defVm = this._defaultMonsterTargetVm(this.wt, cid, cRow.target_for_ui);
                } else if (actCopy.type === "ego") {
                  const es = this._epStateView?.().slots?.[Number(actCopy.slot)];
                  const eRow = es?.card_id ? (this.db?.get?.("card", es.card_id) || {}) : {};
                  defVm = this._defaultMonsterTargetVm(this.wt, es?.card_uid ?? null, eRow.target_for_ui);
                }
                if (defVm >= 0) {
                  actCopy.target = this.monVmToUi.get(defVm) || actCopy.target;
                } else {
                  const alive = (this.wt.battle.monsters || []).find((m) => m && this._isMonAlive(m));
                  if (alive) actCopy.target = this.monVmToUi.get(Number(alive.id)) || actCopy.target;
                }
              }
            }
          }

          const origPicks = Array.isArray(actCopy.picks) ? actCopy.picks : null;
          const logStart = (this.log || []).length;
          let preStepSnap = null;
          const needRollback = actCopy.type === "play" || actCopy.type === "ego" || actCopy.type === "end";
          if (useStepSnap && needRollback) {
            try { preStepSnap = this._capturePreviewSnap(); } catch (_) { preStepSnap = null; }
          }
          let stepMutated = false;
          try {
            if (collectHints && origPicks && origPicks.length) {
              // Step through picks one by one so baselineHints captures the semantic card identities
              const { picks: _omit, ...firstAct } = actCopy;
              await this.performAction(firstAct, { _replaying: true, _skipState: true });
              stepMutated = true;
              const pickHints = [];
              let pCursor = 0;
              while (this._hasPendingInterrupt() && pCursor < origPicks.length) {
                const pend = this._extractPending();
                const rawP = origPicks[pCursor++];
                const optsList = Array.isArray(pend?.options) ? pend.options : [];
                if (pend?.kind !== "option" && pend?.ui !== "option" && Array.isArray(rawP)) {
                  pickHints.push(rawP.map((u) => {
                    const o = optsList.find((x) => Number(x?.uid ?? x?.id) === Number(u));
                    return o ? { card_id: String(o.card_id || ""), owner: String(o.owner || ""), name: String(o.name || ""), sparksSig: this._sparkSig(o.sparks) } : null;
                  }));
                } else {
                  pickHints.push(null);
                }
                const nextPicks = [...(this.pendingAction?.picks || []), rawP];
                await this.performAction({ ...this.pendingAction, picks: nextPicks }, { _replaying: true, _skipState: true });
              }
              if (stepHint) stepHint.picks = pickHints;
            } else if (baselineHints && bHint?.picks?.length && origPicks?.length) {
              const { picks: _omit, ...firstAct } = actCopy;
              await this.performAction(firstAct, { _replaying: true, _skipState: true });
              stepMutated = true;
              let pCursor = 0;
              while (this._hasPendingInterrupt() && pCursor < origPicks.length) {
                const pend = this._extractPending();
                const remapped = remapOnePick(pend, origPicks[pCursor], bHint.picks[pCursor]);
                pCursor++;
                const nextPicks = [...(this.pendingAction?.picks || []), remapped];
                await this.performAction({ ...this.pendingAction, picks: nextPicks }, { _replaying: true, _skipState: true });
              }
            } else {
              await this.performAction(actCopy, { _replaying: true, _skipState: true });
              stepMutated = true;
            }
            // If an unexpected/extra interrupt remains open (e.g. variant spawned a new selection), resolve cleanly with min choices so later actions don't cascade-fail
            let extraGuard = 0;
            while (this._hasPendingInterrupt() && extraGuard++ < 4) {
              const autoPick = defaultAutoPick(this._extractPending());
              const nextPicks = [...(this.pendingAction?.picks || []), autoPick];
              await this.performAction({ ...this.pendingAction, picks: nextPicks }, { _replaying: true, _skipState: true });
              divergences.push({
                index: i,
                step: i + 1,
                action: actCopy.type,
                card: stepLabel,
                reason: `${stepLabel} opened an extra choice in variant (auto-picked ${autoPick.length})`,
              });
            }
            if (hints) hints[i] = stepHint;
            actionsRun++;
            captureDamageStep(i, logStart);
            sampleCrits();
            if (this.result === "win" && killTurn == null) {
              killTurn = Number(this.wt?.battle?.turn || 1);
            }
            healUnits();
          } catch (err) {
            // If an error occurred mid-VM without a per-step snapshot, retry this run with full per-step snapshot rollback.
            if (!useStepSnap && needRollback && (stepMutated || !err?._vmUntouched)) {
              throw RETRY_WITH_SNAP;
            }
            // Roll back partial VM mutation (e.g. stuck TIMING_USE_CARD_BEFORE state=10) so later steps still execute cleanly.
            if (preStepSnap) {
              try { this._restorePreviewSnap(preStepSnap, false); } catch (_) {}
            } else {
              captureDamageStep(i, logStart);
              if (this._hasPendingInterrupt()) {
                try {
                  const autoPick = defaultAutoPick(this._extractPending());
                  await this.performAction({ ...this.pendingAction, picks: [...(this.pendingAction?.picks || []), autoPick] }, { _replaying: true, _skipState: true });
                } catch (_) {
                  this.pendingAction = null;
                }
              }
            }
            divergences.push({
              index: i,
              step: i + 1,
              action: actCopy.type,
              card: stepLabel,
              reason: this._formatReplayError(err, stepLabel),
            });
          }
        }
        const st = this.getState();
        const t = st.totals || {};
        const baseCritRates = {};
        const critRates = {};
        for (const [nm, acc] of Object.entries(memberCritAcc)) {
          const statP = acc.n > 0 ? Math.max(0, Math.min(1, (acc.sum / acc.n) / 100)) : 0;
          baseCritRates[nm] = round4(statP);
          const liveAcc = memberLiveProbAcc[nm];
          const liveP = (liveAcc && liveAcc.w > 0)
            ? (liveAcc.wsum / liveAcc.w)
            : ((liveAcc && liveAcc.n > 0) ? (liveAcc.sum / liveAcc.n) : statP);
          critRates[nm] = Math.round(Math.max(0, Math.min(1, liveP)) * 10000) / 10000;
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
          result: this.result || null,
          turn: Number(st.turn || 1),
          actions_run: actionsRun,
          member_crit_rates: critRates,
          member_base_crit_rates: baseCritRates,
          divergences,
          stepHits,
          cardLiveProbAcc,
          hints,
        };
      } catch (outerErr) {
        if (outerErr === RETRY_WITH_SNAP) {
          this._restoreBridgeFields(snap);
          return runSingle(mode, recordProbs, true);
        }
        throw outerErr;
      } finally {
        this._restoreBridgeFields(snap);
      }
    };

    if (critMode !== "expected") {
      const r = await runSingle((critMode === "always" || critMode === "never") ? critMode : "random", true);
      delete r.stepHits;
      delete r.cardLiveProbAcc;
      return r;
    }

    const rNev = await runSingle("never", true);
    const rAlw = await runSingle("always", true);

    const byMember = {};
    const byCard = {};
    const byTurn = {};
    let totalExp = 0;
    let expCrits = 0;

    const fallbackProb = (attName, cardName) => {
      const ck = `${attName}\0${cardName}`;
      const ca = rNev.cardLiveProbAcc[ck] || rAlw.cardLiveProbAcc[ck];
      if (ca && ca.w > 0) return ca.wsum / ca.w;
      if (ca && ca.n > 0) return ca.sum / ca.n;
      if (attName && rNev.member_crit_rates[attName] != null) return rNev.member_crit_rates[attName];
      if (attName && rAlw.member_crit_rates[attName] != null) return rAlw.member_crit_rates[attName];
      return 0;
    };

    const addExp = (attName, cardName, turnKey, val, pUsed) => {
      const mn = attName || "Team";
      const cn = cardName || "?";
      const tk = String(turnKey || "1");
      byMember[mn] = (byMember[mn] || 0) + val;
      byCard[cn] = (byCard[cn] || 0) + val;
      byTurn[tk] = (byTurn[tk] || 0) + val;
      totalExp += val;
      if (pUsed != null) expCrits += pUsed;
    };

    // Exact per-step, per-hit expected value using Build 196 VM's own live crit probability from procDamageCalculate
    const allSteps = new Set([...rNev.stepHits.keys(), ...rAlw.stepHits.keys()]);
    for (const sk of [...allSteps].sort((a, b) => a - b)) {
      const nh = rNev.stepHits.get(sk) || [];
      const ah = rAlw.stepHits.get(sk) || [];
      const exactOrder = nh.length === ah.length && nh.every((n, hi) => n.attacker === ah[hi].attacker && n.card === ah[hi].card);
      if (exactOrder) {
        for (let hi = 0; hi < nh.length; hi++) {
          const n = nh[hi], a = ah[hi];
          const p = n.prob != null ? n.prob : (a.prob != null ? a.prob : fallbackProb(n.attacker, n.card));
          const exp = n.amount * (1 - p) + a.amount * p;
          const canCrit = (n.prob != null || a.prob != null || a.amount !== n.amount);
          addExp(n.attacker, n.card, n.turn, exp, canCrit ? p : 0);
        }
      } else {
        // Pair hits sharing (attacker, card) in order; blend any crit-only/non-crit-only surplus cleanly
        const usedA = new Set();
        for (const n of nh) {
          let matchIdx = -1;
          for (let ai = 0; ai < ah.length; ai++) {
            if (!usedA.has(ai) && ah[ai].attacker === n.attacker && ah[ai].card === n.card) {
              matchIdx = ai; break;
            }
          }
          const a = matchIdx >= 0 ? ah[matchIdx] : null;
          if (matchIdx >= 0) usedA.add(matchIdx);
          const p = n.prob != null ? n.prob : (a?.prob != null ? a.prob : fallbackProb(n.attacker, n.card));
          const exp = a ? (n.amount * (1 - p) + a.amount * p) : (n.amount * (1 - p));
          const canCrit = (n.prob != null || a?.prob != null || (a && a.amount !== n.amount));
          addExp(n.attacker, n.card, n.turn, exp, canCrit ? p : 0);
        }
        for (let ai = 0; ai < ah.length; ai++) {
          if (usedA.has(ai)) continue;
          const a = ah[ai];
          const p = a.prob != null ? a.prob : fallbackProb(a.attacker, a.card);
          addExp(a.attacker, a.card, a.turn, a.amount * p, p);
        }
      }
    }

    const roundMap = (obj) => {
      const out = {};
      for (const [k, v] of Object.entries(obj)) out[k] = round2(v);
      return out;
    };

    const mergedCrit = {};
    for (const nm of new Set([...Object.keys(rNev.member_crit_rates), ...Object.keys(rAlw.member_crit_rates)])) {
      mergedCrit[nm] = rNev.member_crit_rates[nm] ?? rAlw.member_crit_rates[nm] ?? 0;
    }
    const mergedDivs = [
      ...rNev.divergences,
      ...rAlw.divergences.filter((d) => !rNev.divergences.some((x) => x.index === d.index && x.reason === d.reason)),
    ];

    return {
      total_damage: round2(totalExp),
      taken: Math.round((rNev.taken + rAlw.taken) / 2),
      by_member: roundMap(byMember),
      by_card: roundMap(byCard),
      by_turn: roundMap(byTurn),
      hits: Math.round((rNev.hits + rAlw.hits) / 2),
      crits: Math.round(expCrits * 10) / 10,
      kill_turn: rNev.kill_turn ?? rAlw.kill_turn ?? null,
      result: rNev.result || rAlw.result || null,
      turn: Math.max(rNev.turn, rAlw.turn),
      actions_run: Math.min(rNev.actions_run, rAlw.actions_run),
      member_crit_rates: mergedCrit,
      member_base_crit_rates: rNev.member_base_crit_rates,
      non_crit_damage: rNev.total_damage,
      all_crit_damage: rAlw.total_damage,
      divergences: mergedDivs,
      hints: (rNev.hints || rAlw.hints) ? { never: rNev.hints || null, always: rAlw.hints || null } : null,
    };
}
