'use strict';
import {GamecoreBridge} from './vm/gamecore_bridge.mjs?v=0.3.1';
import {Catalog, round2} from './vm/catalog.mjs?v=0.3.1';
import {LabApi} from './vm/api.mjs?v=0.3.1';
import {AudioEngine, loadVorbisSetupTable} from './vm/audio.mjs?v=0.3.1';
import {modelId, startModel, phaseModels, modelSetting} from './vm/scene.mjs?v=0.3.1';
import {stageFor, T_BOSS, T_WAVE} from './vm/stages.mjs?v=0.3.1';
import {substatRankRolls} from './vm/setup_spec.mjs?v=0.3.1';

let warmPromise = null, vmPreload = null, initialState = null;
const vmBridge = new GamecoreBridge();
let labApi = null;
let audioEng = null;
let vmActive = false;

const buildTag = new URL(self.location.href).searchParams.get('v') || '';
const qv = buildTag ? '?v=' + encodeURIComponent(buildTag) : '';
const enc = new TextEncoder();

function emitProgress(phase, detail) {
  try { postMessage({progress: true, phase, detail}); } catch (_) {}
}
function send(id, value, error) {
  const b = value && value.body;
  const transfer = ArrayBuffer.isView(b) && b.byteOffset === 0 && b.byteLength === b.buffer.byteLength
    ? [b.buffer]
    : [];
  postMessage({id, value, error}, transfer);
}
function jsonResponse(obj, status = 200) {
  return {
    status,
    headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'},
    body: enc.encode(JSON.stringify(obj)),
  };
}

async function warmup(wasmMod = null) {
  if (!warmPromise) {
    warmPromise = (async () => {
      emitProgress('wasm', 'Loading WebAssembly runtime…');
      const cacheMode = buildTag ? 'default' : 'no-store';
      const hasMod = wasmMod instanceof WebAssembly.Module;
      const [wasmBuf, roTable] = await Promise.all([
        hasMod
          ? Promise.resolve(null)
          : fetch('vm/czn_decoder.wasm' + qv, {cache: cacheMode}).then(r => {
              if (!r.ok) throw Error(`Could not load vm/czn_decoder.wasm: ${r.status}`);
              return r.arrayBuffer();
            }),
        fetch('vm/ro_table.json' + qv, {cache: cacheMode}).then(r => {
          if (!r.ok) throw Error(`Could not load vm/ro_table.json: ${r.status}`);
          return r.json();
        }),
      ]);
      vmPreload = {wasmMod: hasMod ? wasmMod : null, wasmBuf, roTable, buildTag};
      emitProgress('warm_done', 'Native JS + WebAssembly runtime ready');
    })().catch(e => { warmPromise = null; throw e; });
  }
  await warmPromise;
  if (wasmMod instanceof WebAssembly.Module && vmPreload && !vmPreload.wasmMod) {
    vmPreload.wasmMod = wasmMod;
  }
  return vmPreload;
}

function decoratedVmState(logFrom = null, logGen = null) {
  const raw = vmBridge.getState(logFrom, logGen);
  return labApi ? labApi.decorateView(raw) : raw;
}

async function startVmBattleFromSession() {
  const spec = labApi.extractSpec(null, null, {commit: true});
  const raw = await vmBridge.startBattle(spec);
  vmActive = true;
  return labApi ? labApi.decorateView(raw) : raw;
}

async function init(files, wasmMod = null) {
  if (labApi) throw Error('Reload the page before selecting a different folder.');
  await warmup(wasmMod);
  emitProgress('mount', `Opening ${files.length} local files (read-only)…`);
  await vmBridge.init(files, emitProgress, new URL('./vm/', self.location.href).href, vmPreload || {buildTag});
  emitProgress('catalog', 'Indexing catalog tables, cards, stages & scene metadata…');
  const cat = new Catalog(vmBridge.archive, {masterKey: vmBridge.masterKey, textMap: vmBridge.text, rawStore: vmBridge.rawStore});
  const lbTips = vmBridge.getLimitBreakTooltipCsChanges();
  if (lbTips) cat.extras._lbTooltipCsChanges = lbTips;
  labApi = new LabApi(cat);
  audioEng = new AudioEngine(vmBridge.archive, async () => {
    const cacheMode = buildTag ? 'default' : 'no-store';
    const resp = await fetch('vm/vorbis_setup.bin' + qv, {cache: cacheMode});
    if (!resp.ok) throw new Error(`Could not load vm/vorbis_setup.bin: ${resp.status}`);
    const comp = new Uint8Array(await resp.arrayBuffer());
    return loadVorbisSetupTable(vmBridge.wasm.zstdDecompress(comp));
  });
  emitProgress('state', `Starting local Build ${vmBridge.build} battle…`);
  const vmState = await startVmBattleFromSession();
  const res = jsonResponse(vmState);
  initialState = {status: res.status, headers: res.headers, body: res.body.slice()};
  emitProgress('init_done', `Local Build ${vmBridge.build} engine ready`);
  return res;
}

function dmgDelta(baseVal, varVal) {
  const b = Number(baseVal || 0);
  const raw = Number(varVal || 0) - b;
  return {delta: round2(raw), delta_pct: b > 0 ? round2((raw / b) * 100) : 0};
}
function inheritedStartPicks(baseOverride) {
  return !baseOverride && Array.isArray(vmBridge.spec?.start_picks) && vmBridge.spec.start_picks.length
    ? vmBridge.spec.start_picks : null;
}
function applyStartPicks(spec, picks) {
  if (picks && (!Array.isArray(spec.start_picks) || !spec.start_picks.length)) spec.start_picks = picks;
}

function parseQuery(urlStr) {
  try {
    const u = new URL(urlStr, 'http://local');
    return {path: u.pathname, params: u.searchParams};
  } catch (_) {
    return {path: urlStr.split('?')[0], params: new URLSearchParams()};
  }
}

async function request(url, method = 'GET', body = '') {
  const upper = (method || 'GET').toUpperCase();
  const {path, params} = parseQuery(url);

  if (upper === 'GET' && path === '/api/vm/status') {
    const info = vmBridge.info();
    info.runtime = 'native-js';
    return jsonResponse(info);
  }

  if (upper === 'GET' && initialState && path === '/api/state' && !params.has('log_from')) {
    const hit = initialState;
    initialState = null;
    return hit;
  }
  if (upper !== 'GET') initialState = null;

  if (!labApi) {
    if (upper === 'GET' && path === '/api/setup') {
      return jsonResponse({ready: false, error: null, build: null, data_id: null, art_ok: false, art_error: 'not initialized'});
    }
    return jsonResponse({error: 'engine not initialized'}, 503);
  }

  // Live gamecore/ VM routes
  if (vmActive) {
    if (upper === 'GET' && path === '/api/state') {
      const lf = params.has('log_from') ? Number(params.get('log_from')) : null;
      const lg = params.has('log_gen') ? Number(params.get('log_gen')) : null;
      return jsonResponse(decoratedVmState(lf, lg));
    }

    const parseObjBody = raw => {
      if (!raw) return {};
      const v = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected JSON object');
      return v;
    };

    if (upper === 'POST' && path === '/api/new') {
      const priorCfg = structuredClone(labApi.config);
      const priorMeta = labApi.meta;
      const priorSpec = labApi.lastSpec;
      const priorCsMods = labApi._csMods;
      const priorCsModsKey = labApi._csModsKey;
      const priorViewCache = labApi._viewCache;
      const priorVm = vmActive ? vmBridge._snapshotBridgeFields() : null;
      let parsed = {};
      try { parsed = parseObjBody(body); }
      catch (e) { return jsonResponse({error: `invalid JSON: ${e?.message || e}`}, 400); }
      try {
        labApi.setConfig(parsed);
        const vmState = await startVmBattleFromSession();
        return jsonResponse(vmState);
      } catch (e) {
        console.warn('[gamecore_bridge] /api/new VM error:', e);
        labApi.config = priorCfg;
        labApi.meta = priorMeta;
        labApi.lastSpec = priorSpec;
        labApi._csMods = priorCsMods;
        labApi._csModsKey = priorCsModsKey;
        labApi._viewCache = priorViewCache;
        if (priorVm) vmBridge._restoreBridgeFields(priorVm);
        labApi.error = `could not build battle: ${e?.message || e}`;
        return jsonResponse({error: `battle engine start failed: ${e?.message || e}`}, 500);
      }
    }

    if (upper === 'POST' && path === '/api/action') {
      let act = {};
      try { act = parseObjBody(body); }
      catch (e) { return jsonResponse({error: `invalid JSON: ${e?.message || e}`}, 400); }
      const lf = params.has('log_from') ? Number(params.get('log_from')) : null;
      const lg = params.has('log_gen') ? Number(params.get('log_gen')) : null;
      try {
        await vmBridge.performAction(act);
        return jsonResponse(decoratedVmState(lf, lg));
      } catch (e) {
        console.warn('[gamecore_bridge] /api/action VM error:', e);
        const st = decoratedVmState(lf, lg);
        st.error = `battle engine: ${e?.message || e}`;
        return jsonResponse(st);
      }
    }

    if (upper === 'POST' && path === '/api/undo') {
      try {
        await vmBridge.undo();
        return jsonResponse(decoratedVmState());
      } catch (e) {
        console.warn('[gamecore_bridge] /api/undo VM error:', e);
        const st = decoratedVmState();
        st.error = `battle engine undo: ${e?.message || e}`;
        return jsonResponse(st);
      }
    }

    if (upper === 'POST' && path === '/api/redo') {
      try {
        await vmBridge.redo();
        return jsonResponse(decoratedVmState());
      } catch (e) {
        console.warn('[gamecore_bridge] /api/redo VM error:', e);
        const st = decoratedVmState();
        st.error = `battle engine redo: ${e?.message || e}`;
        return jsonResponse(st);
      }
    }

    if (upper === 'POST' && path === '/api/replay/import') {
      let parsed;
      try { parsed = body ? JSON.parse(body) : {}; }
      catch (e) { return jsonResponse({error: `invalid replay JSON: ${e?.message || e}`}, 400); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.config || typeof parsed.config !== 'object' || Array.isArray(parsed.config)) {
        return jsonResponse({detail: 'replay JSON must include a config object', error: 'replay JSON must include a config object'}, 400);
      }
      const acts = parsed.actions || [];
      if (!Array.isArray(acts)) {
        return jsonResponse({detail: 'actions must be a list', error: 'actions must be a list'}, 400);
      }
      const priorCfg = structuredClone(labApi.config);
      const priorMeta = labApi.meta;
      const priorSpec = labApi.lastSpec;
      const priorCsMods = labApi._csMods;
      const priorCsModsKey = labApi._csModsKey;
      const priorViewCache = labApi._viewCache;
      const priorErr = labApi.error;
      const priorVm = vmActive ? vmBridge._snapshotBridgeFields() : null;
      try {
        labApi.setConfig(parsed.config);
        await startVmBattleFromSession();
        for (const a of acts) {
          if (a && typeof a === 'object' && !Array.isArray(a)) await vmBridge.performAction(a, {_replaying: true, _skipState: true});
        }
        return jsonResponse(decoratedVmState());
      } catch (e) {
        if (priorCfg) labApi.config = priorCfg;
        labApi.meta = priorMeta;
        labApi.lastSpec = priorSpec;
        labApi._csMods = priorCsMods;
        labApi._csModsKey = priorCsModsKey;
        labApi._viewCache = priorViewCache;
        labApi.error = priorErr;
        if (priorVm) vmBridge._restoreBridgeFields(priorVm);
        console.warn('[gamecore_bridge] /api/replay/import VM error:', e);
        const st = decoratedVmState();
        st.error = `battle engine replay: ${e?.message || e}`;
        return jsonResponse(st);
      }
    }

    const pileMatch = upper === 'GET' && path.match(/^\/api\/pile\/([a-z_]+)$/);
    if (pileMatch) {
      const name = pileMatch[1];
      const rawCards = vmBridge.getPile(name);
      return jsonResponse({pile: name, cards: labApi.decoratePile(rawCards)});
    }

    if (upper === 'GET' && path === '/api/stats') {
      try {
        return jsonResponse(labApi.liveStatSheet(vmBridge.getLiveStats() || {}));
      } catch (e) {
        console.warn('[gamecore_bridge] /api/stats error:', e);
        return jsonResponse({error: `stats failed: ${e?.message || e}`}, 500);
      }
    }

    if (upper === 'GET' && path === '/api/statuses') {
      try {
        return jsonResponse(labApi.listStatuses(vmBridge.listStatuses() || []));
      } catch (e) {
        console.warn('[gamecore_bridge] /api/statuses enrich error:', e);
        return jsonResponse(vmBridge.listStatuses() || []);
      }
    }

    if (upper === 'POST' && path === '/api/compare_rotation') {
      let req;
      try { req = parseObjBody(body); }
      catch (e) { return jsonResponse({detail: `invalid JSON: ${e?.message || e}`, error: `invalid JSON: ${e?.message || e}`}, 400); }
      try {
        const critMode = String(req.crit_mode || 'expected').toLowerCase();
        const infiniteHp = Boolean(req.infinite_hp);
        const actions = Array.isArray(req.actions) ? req.actions : [...(vmBridge.actionHistory || [])];
        const baseOverride = req.base_config && typeof req.base_config === 'object' ? req.base_config : null;
        const baseSpec = labApi.extractSpec(baseOverride, null, {commit: false});
        const varOverride = req.variant_config && typeof req.variant_config === 'object' ? req.variant_config : {};
        const varSpec = labApi.extractSpec(varOverride, null, {commit: false});
        const activeStartPicks = inheritedStartPicks(baseOverride);
        applyStartPicks(baseSpec, activeStartPicks);
        applyStartPicks(varSpec, activeStartPicks);
        const base = await vmBridge.replaySummary(baseSpec, actions, {crit_mode: critMode, infinite_hp: infiniteHp, collectHints: true});
        const baseHints = base.hints || null;
        delete base.hints;
        const variant = await vmBridge.replaySummary(varSpec, actions, {crit_mode: critMode, infinite_hp: infiniteHp, baselineHints: baseHints});
        delete variant.hints;
        const {delta, delta_pct: deltaPct} = dmgDelta(base.total_damage, variant.total_damage);
        const diffMap = (bo, vo) => {
          const out = {};
          for (const k of new Set([...Object.keys(bo || {}), ...Object.keys(vo || {})])) {
            const bv = Number(bo?.[k] || 0);
            const vv = Number(vo?.[k] || 0);
            out[k] = {base: bv, baseline: bv, variant: vv, ...dmgDelta(bv, vv)};
          }
          return out;
        };
        const memberDiff = diffMap(base.by_member, variant.by_member);
        const cardDiff = diffMap(base.by_card, variant.by_card);
        return jsonResponse({
          source: 'vm', crit_mode: critMode, infinite_hp: infiniteHp, actions_count: actions.length,
          baseline: base, variant, delta, delta_pct: deltaPct,
          by_member_diff: memberDiff, by_card_diff: cardDiff,
          divergences: variant.divergences || [],
          baseline_divergences: base.divergences || [],
        });
      } catch (e) {
        console.warn('[gamecore_bridge] /api/compare_rotation error:', e);
        return jsonResponse({detail: String(e?.message || e)}, 500);
      }
    }

    if (upper === 'POST' && path === '/api/compare_rotation/substats') {
      let req;
      try { req = parseObjBody(body); }
      catch (e) { return jsonResponse({detail: `invalid JSON: ${e?.message || e}`, error: `invalid JSON: ${e?.message || e}`}, 400); }
      try {
        const slotIndex = Number(req.slot_index ?? 0);
        const critMode = String(req.crit_mode || 'expected').toLowerCase();
        const infiniteHp = Boolean(req.infinite_hp);
        const actions = Array.isArray(req.actions) ? req.actions : [...(vmBridge.actionHistory || [])];
        const baseOverride = req.base_config && typeof req.base_config === 'object' ? req.base_config : null;
        const baseSpec = labApi.extractSpec(baseOverride, null, {commit: false});
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= (baseSpec.members?.length || 0)) {
          return jsonResponse({detail: `invalid slot_index ${req.slot_index}`, error: `invalid slot_index ${req.slot_index}`}, 400);
        }
        const activeStartPicks = inheritedStartPicks(baseOverride);
        applyStartPicks(baseSpec, activeStartPicks);
        const memName = baseSpec.members?.[slotIndex]?.name || `Slot ${slotIndex + 1}`;
        const base = await vmBridge.replaySummary(baseSpec, actions, {crit_mode: critMode, infinite_hp: infiniteHp, collectHints: true});
        const baseHints = base.hints || null;
        delete base.hints;
        const bTot = Number(base.total_damage || 0);
        const rarity = ['common', 'uncommon', 'rare', 'legend'].includes(req.rarity) ? req.rarity : 'legend';
        const rolls = substatRankRolls(labApi.cat, {rarity});
        const ranked = [];
        const specDmgCache = new Map([[JSON.stringify(baseSpec), bTot]]);
        for (const rDef of rolls) {
          const vSpec = labApi.extractSpec(baseOverride, {slot_index: slotIndex, kind: rDef.kind, value: rDef.value}, {commit: false});
          applyStartPicks(vSpec, activeStartPicks);
          const specKey = JSON.stringify(vSpec);
          let vTot = specDmgCache.get(specKey);
          if (vTot === undefined) {
            const res = await vmBridge.replaySummary(vSpec, actions, {crit_mode: critMode, infinite_hp: infiniteHp, baselineHints: baseHints});
            delete res.hints;
            vTot = Number(res.total_damage || 0);
            specDmgCache.set(specKey, vTot);
          }
          ranked.push({
            stat: rDef.stat, label: rDef.label, value: rDef.value, is_pct: rDef.is_pct,
            total_damage: vTot, ...dmgDelta(bTot, vTot),
          });
        }
        ranked.sort((a, b) => b.delta - a.delta);
        return jsonResponse({
          source: 'vm', slot_index: slotIndex, member_name: memName,
          crit_mode: critMode, infinite_hp: infiniteHp, actions_count: actions.length,
          roll_rarity: rarity, roll_mode: 'max',
          baseline_damage: bTot, ranked,
        });
      } catch (e) {
        console.warn('[gamecore_bridge] /api/compare_rotation/substats error:', e);
        return jsonResponse({detail: String(e?.message || e)}, 500);
      }
    }

    if (upper === 'GET' && path === '/api/preview') {
      try {
        const qUid = params.get('uid');
        const qSlot = params.get('slot');
        const res = await vmBridge.preview({
          uid: qUid != null && qUid !== '' ? Number(qUid) : null,
          target: params.get('target') || null,
          slot: qSlot != null && qSlot !== '' ? Number(qSlot) : null,
          turn_end: params.get('turn_end') === 'true',
          with_turn_end: params.get('with_turn_end') === 'true',
        });
        return jsonResponse(res || {});
      } catch (e) {
        return jsonResponse({error: String(e?.message || e)}, 500);
      }
    }
    if (upper === 'POST' && path === '/api/preview/batch') {
      try {
        const data = body ? JSON.parse(body) : {};
        const items = Array.isArray(data?.items) ? data.items : [];
        return jsonResponse(await vmBridge.previewBatch(items));
      } catch (e) {
        return jsonResponse({results: {}, error: String(e?.message || e)}, 500);
      }
    }
    if (upper === 'GET' && path === '/api/art/scene') {
      const r = labApi.handleRoute(upper, path, params, body);
      if (r.status === 200 && r.obj?.monsters) {
        try {
          const liveMons = vmBridge.getState()?.monsters || [];
          for (const lm of liveMons) {
            const mid = lm?.monster_id;
            if (mid && !(mid in r.obj.monsters)) {
              const mr = labApi.handleRoute('GET', '/api/art/monster', new URLSearchParams({id: mid}), '');
              if (mr.status === 200) r.obj.monsters[mid] = mr.obj;
            }
          }
        } catch (_) {}
      }
      return jsonResponse(r.obj, r.status);
    }
  }

  if (upper === 'GET' && path.startsWith('/api/audio/')) {
    if (!audioEng) return jsonResponse({error: 'audio unavailable'}, 503);
    try {
      if (path === '/api/audio/scene') {
        const meta = labApi.meta || {};
        const members = (meta.members || []).map(m => ({uid: m.uid, char_id: m.char_id}));
        const mons = [];
        for (const w of (meta.allWaves || [])) for (const m of (w || [])) mons.push(m);
        try {
          for (const lm of (vmBridge.getState()?.monsters || [])) mons.push(lm);
        } catch (_) {}
        const node = labApi.config?.node || meta.node || '';
        const payload = await audioEng.scenePayload(labApi.cat, {
          node, members, monsters: mons,
          modelIdFn: modelId, startModelFn: startModel, phaseModelsFn: phaseModels, modelSettingFn: modelSetting,
          stageForFn: stageFor, T_BOSS, T_WAVE,
        });
        return jsonResponse(payload);
      }
      if (path === '/api/audio/jukebox') {
        return jsonResponse(await audioEng.jukeboxPayload(labApi.cat));
      }
      if (path === '/api/audio/event') {
        const evPath = params.get('path') || '';
        if (!evPath || evPath.includes('..') || evPath.includes('\\') || evPath.startsWith('/')) {
          return jsonResponse({error: 'bad path'}, 400);
        }
        const phase = Math.max(0, Number(params.get('phase') || 0) | 0);
        let bgmParams = null;
        const pRaw = params.get('params');
        if (pRaw && pRaw.length <= 512) {
          try {
            const parsed = JSON.parse(pRaw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              const clean = Object.create(null);
              for (const [k, v] of Object.entries(parsed)) {
                const n = Number(v);
                if (/^[A-Za-z0-9_.-]{1,64}$/.test(k) && Number.isFinite(n)) clean[k] = n;
              }
              if (Object.keys(clean).length) bgmParams = clean;
            }
          } catch (_) {}
        }
        const ev = await audioEng.eventPayload(evPath, labApi.cat.build, { phase, params: bgmParams });
        if (!ev) return jsonResponse({error: `no event ${evPath}`}, 404);
        return {
          status: 200,
          headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache'},
          body: enc.encode(JSON.stringify(ev)),
        };
      }
      if (path === '/api/audio/voice') {
        const model = params.get('model') || '';
        const line = params.get('line') || '';
        const lang = params.get('lang') || '';
        if (!model || !line || /[\/\\]|\.\./.test(model) || (lang && /[\/\\]|\.\./.test(lang))) {
          return jsonResponse({error: 'bad voice query'}, 400);
        }
        const hit = await audioEng.voice(model, line, lang ? [lang] : null);
        if (!hit) return jsonResponse({error: 'voice line not installed'}, 404);
        return jsonResponse({url: audioEng.sampleUrl(hit.bank, hit.index, labApi.cat.build)});
      }
      if (path === '/api/audio/sample') {
        const bank = params.get('bank') || '';
        const idx = parseInt(params.get('i') ?? '', 10);
        if (!bank || !Number.isFinite(idx) || idx < 0 || bank.includes('/') || bank.includes('\\') || bank.includes('..')) {
          return jsonResponse({error: 'bad bank or index'}, 400);
        }
        const rec = await audioEng.sampleAudio(bank, idx);
        if (!rec) return jsonResponse({error: 'no such sample'}, 404);
        const cc = params.get('b') === String(labApi.cat.build)
          ? 'public, max-age=31536000, immutable'
          : 'max-age=86400';
        // Clone so send()'s ArrayBuffer transfer never detaches the LRU cache entry
        return {
          status: 200,
          headers: {'content-type': rec.mime, 'cache-control': cc},
          body: rec.body.slice(),
        };
      }
      return jsonResponse({error: 'unknown audio route'}, 404);
    } catch (e) {
      console.warn('[audio] route error', path, e);
      return jsonResponse({error: String(e?.message || e)}, 500);
    }
  }

  const res = labApi.handleRoute(upper, path, params, body);
  return jsonResponse(res.obj, res.status);
}

const hiQueue = [], midQueue = [], loQueue = [];
let draining = false;
function queuePriority(msg) {
  if (msg.type === 'warmup' || msg.type === 'init') return 0;
  const u = msg.type === 'request' ? (msg.url || '') : '';
  if (/(?:^|\/)api\/(?:action|new|undo|redo|state|replay\/import)(?:\/|\?|$)/.test(u)) return 0;
  if (/(?:^|\/)api\/art\/scene(?:\?|$)/.test(u)) return 0;
  if (/(?:^|\/)api\/(?:preview|art\/status|meta|stats|statuses|pile|cards|vm\/status)(?:\/|\?|$)/.test(u)) return 1;
  return 2;
}
const yieldTask = (() => {
  if (typeof MessageChannel === 'function') {
    const ch = new MessageChannel();
    let wake = null;
    ch.port1.onmessage = () => { const fn = wake; wake = null; if (fn) fn(); };
    return () => new Promise(r => { wake = r; ch.port2.postMessage(0); });
  }
  return () => new Promise(r => setTimeout(r, 0));
})();

async function drainQueues() {
  if (draining) return;
  draining = true;
  try {
    while (hiQueue.length || midQueue.length || loQueue.length) {
      const fromHi = hiQueue.length > 0;
      const {id, type, files, wasmMod, url, method, body} = fromHi
        ? hiQueue.shift()
        : (midQueue.length > 0 ? midQueue.shift() : loQueue.shift());
      try {
        const val = type === 'warmup'
          ? (await warmup(wasmMod), {ok: true})
          : type === 'init'
            ? await init(files, wasmMod)
            : await request(url, method, body);
        send(id, val);
      } catch (e) {
        console.error('[worker]', type, url || '', e);
        send(id, null, String(e?.message || e));
      }
      if (!fromHi && (midQueue.length || loQueue.length)) {
        await yieldTask();
      }
    }
  } finally {
    draining = false;
    if (hiQueue.length || midQueue.length || loQueue.length) drainQueues();
  }
}
onmessage = ({data}) => {
  const pri = queuePriority(data);
  (pri === 0 ? hiQueue : pri === 1 ? midQueue : loQueue).push(data);
  drainQueues();
};
