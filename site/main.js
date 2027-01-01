'use strict';
const $=id=>document.getElementById(id);
const metaBuild=document.querySelector?.('meta[name="czn-build"]')?.content || '';
let worker, next=1, started=false, pickerOpen=false, warmReg=null, warmEngine=null, warmDone=false, swBypassed=false, bootT0=0, lastPct=0, appReveal=null, revealTimer=null, bootLite=false;
const LITE_KEY='czn_lite';
function isLiteMode(){
  try{ return localStorage.getItem(LITE_KEY)==='1'; }catch(_){ return false; }
}
function setLiteMode(on){
  const v=!!on;
  try{ localStorage.setItem(LITE_KEY, v ? '1' : '0'); }catch(_){}
  const fb=$('modeFullBtn'), lb=$('modeLiteBtn');
  if(fb){ fb.classList.toggle('is-on', !v); fb.setAttribute('aria-pressed', v ? 'false' : 'true'); }
  if(lb){ lb.classList.toggle('is-on', v); lb.setAttribute('aria-pressed', v ? 'true' : 'false'); }
  const sl3=$('stepLabel3');
  if(sl3) sl3.textContent=v ? 'Load Lite stage & static portraits' : 'Load stage, units & field animations';
}
if($('modeFullBtn')) $('modeFullBtn').onclick=()=>setLiteMode(false);
if($('modeLiteBtn')) $('modeLiteBtn').onclick=()=>setLiteMode(true);
setLiteMode(isLiteMode());
const waiting=new Map(), slowActions=new Set(), reqWorkerIds=new Map();
const ACTION_NOTICE_MS=15000;
const ASSET_REQ_TIMEOUT_MS=120000;
const APP_READY_FALLBACK_MS=90000;

function setHidden(el, hide){ if(el) el.hidden=!!hide; }
function setClass(el, cls, on){ if(el && el.classList) el.classList.toggle(cls, !!on); }
function setText(id, text){ const el=$(id); if(el) el.textContent=text; }

function clearSlow(p,id){
  if(p.timer)clearTimeout(p.timer);
  slowActions.delete(id);
  if(!slowActions.size)setHidden($('slowNotice'),true);
}
if($('slowWait')) $('slowWait').onclick=()=>{setHidden($('slowNotice'),true);};
if($('slowReload')){
  let slowArm=0;
  $('slowReload').onclick=()=>{
    const b=$('slowReload');
    if(!slowArm){
      b.textContent='Confirm reload?';
      slowArm=setTimeout(()=>{ slowArm=0; b.textContent='Reload'; }, 3500);
      return;
    }
    clearTimeout(slowArm); slowArm=0; location.reload();
  };
}

function bootLog(msg){
  const el=$('bootLog');
  if(!el) return;
  const elapsed=bootT0 ? ((Date.now()-bootT0)/1000).toFixed(1) : '0.0';
  el.textContent+=(el.textContent?'\n':'')+`[${elapsed}s] ${msg}`;
  if(typeof el.scrollTop==='number') el.scrollTop=el.scrollHeight;
}

function setStep(idx, state, statText){
  const row=$('stepRow'+idx), stat=$('stepStat'+idx), dot=$('railDot'+idx);
  setClass(row,'active',state==='active');
  setClass(row,'done',state==='done');
  setClass(row,'err',state==='err');
  if(stat && statText!==undefined) stat.textContent=statText;
  setClass(dot,'active',state==='active');
  setClass(dot,'done',state==='done');
  setClass(dot,'err',state==='err');
}

function setBootProgress(pct, kicker, title, sub){
  lastPct=Math.max(lastPct, Math.min(100, pct));
  setText('bootPct', lastPct+'%');
  const bar=$('bootBar');
  if(bar && bar.style) bar.style.width=lastPct+'%';
  if(kicker) setText('bootKicker', kicker);
  if(title) setText('bootTitle', title);
  if(sub) setText('bootSub', sub);
}

function resetBootUI(){
  bootT0=Date.now();
  lastPct=0;
  appReveal=null;
  const log=$('bootLog');
  if(log) log.textContent='';
  for(let i=0;i<4;i++) setStep(i,'pending','pending');
  setBootProgress(0,'STEP 01 / 04','Preparing local environment','Starting local routing…');
}

function showLoadingMode(on){
  setHidden($('setup'),false);
  setHidden($('premountView'),on);
  setHidden($('loadingView'),!on);
}

function showStatus(text, busy=false) {
  setHidden($('setup'),false);
  if(busy){
    showLoadingMode(true);
    setText('bootTitle', text);
    setText('bootSub', text);
    bootLog(text);
  } else {
    showLoadingMode(false);
    const st=$('status');
    if(st){
      st.textContent=text;
      st.hidden=!text;
      setClass(st,'is-error',/unable to start|stopped|unavailable|failed/i.test(text));
    }
  }
  const btn=$('chooseBtn');
  if(btn) btn.disabled=!!busy || location.protocol==='file:';
  const frame=$('lab');
  try { if(frame && frame.contentWindow && typeof frame.contentWindow.cznSetupStatus==='function') { frame.contentWindow.cznSetupStatus(text,busy); } } catch(_) {}
}

function setEngineBadge(ready, failed=false){
  const el=$('engineState');
  if(!el) return;
  el.textContent=ready ? 'ENGINE: READY' : failed ? 'ENGINE: STANDBY' : 'ENGINE: WARMING';
  setClass(el,'ready',ready);
}

function handleWorkerProgress(phase, detail){
  if(phase==='warm_done'){
    warmDone=true;
    setEngineBadge(true);
  }
  if(!started) return;
  if(detail) bootLog(detail);
  if(phase==='wasm'){
    setStep(0,'done','ok');
    setStep(1,'active','wasm…');
    setBootProgress(30,'STEP 02 / 04','Loading WebAssembly decoders',detail);
  } else if(phase==='warm_done'){
    setStep(1,'done','ok');
    setBootProgress(45,'STEP 02 / 04','WebAssembly runtime ready',detail);
  } else if(phase==='mount'){
    setStep(1,'done','ok');
    setStep(2,'active','mounting…');
    setBootProgress(52,'STEP 03 / 04','Mounting local game files',detail);
  } else if(phase==='catalog'){
    setStep(2,'active','indexing…');
    setBootProgress(60,'STEP 03 / 04','Indexing game catalog',detail);
  } else if(phase && phase.startsWith('gamecore_')){
    setStep(2,'active','loading…');
    setBootProgress(64,'STEP 03 / 04','Loading simulation engine',detail);
  } else if(phase==='state'){
    setStep(2,'active','state…');
    setBootProgress(66,'STEP 03 / 04','Preparing battle engine',detail);
  } else if(phase==='slow_io'){
    warmAssetPoolSlowIo();
  } else if(phase==='init_done'){
    setStep(2,'done','ok');
    setBootProgress(70,'STEP 04 / 04','Loading battle stage',detail);
  }
}

function resetRevealWatchdog(){
  clearRevealTimer();
  if(appReveal) revealTimer=setTimeout(()=>{ if(appReveal) appReveal(); }, APP_READY_FALLBACK_MS);
}

function handleAppBootProgress(phase, detail, ratio){
  if(!started) return;
  resetRevealWatchdog();
  if(detail && (phase!=='motions' || ratio==null || ratio===0 || ratio>=1)) bootLog(detail);
  if(phase==='art'){
    setStep(3,'active',bootLite ? 'stage…' : 'renderer…');
    setBootProgress(76,'STEP 04 / 04',bootLite ? 'Initializing Lite stage & HUD' : 'Initializing WebGL & HUD',detail);
  } else if(phase==='scene'){
    setStep(3,'active','stage…');
    setBootProgress(79,'STEP 04 / 04',bootLite ? 'Loading Lite stage & portraits' : 'Loading battle arena',detail);
  } else if(phase==='units'){
    setStep(3,'active','rigs…');
    setBootProgress(82,'STEP 04 / 04','Loading combatant & enemy rigs',detail);
  } else if(phase==='motions'){
    const r = (typeof ratio === 'number' && ratio >= 0 && ratio <= 1) ? ratio : 0.5;
    const pct = Math.round(83 + r * 11);
    const stat = (typeof ratio === 'number' && ratio >= 0 && ratio <= 1) ? Math.round(r * 100) + '%' : 'animations…';
    setStep(3,'active',stat);
    setBootProgress(pct,'STEP 04 / 04','Preloading all field animations',detail);
  } else if(phase==='standby'){
    setStep(3,'active','effects…');
    setBootProgress(95,'STEP 04 / 04','Preloading standby, cut-ins & effects',detail);
  } else if(phase==='meta'){
    setStep(3,'active','roster…');
    setBootProgress(98,'STEP 04 / 04','Finalizing roster & HUD',detail);
  } else if(phase==='ready'){
    if(appReveal) appReveal();
  } else if(phase==='error'){
    const msg=detail || 'Failed to initialize battle view.';
    resetWorkerSession(msg);
    setEngineBadge(false, true);
    setStep(3,'err','failed');
    showStatus(msg);
  }
}

if($('toggleLogBtn')){
  $('toggleLogBtn').onclick=()=>{
    const log=$('bootLog');
    if(!log) return;
    const nextHidden=!log.hidden;
    log.hidden=nextHidden;
    $('toggleLogBtn').textContent=nextHidden ? 'Show log' : 'Hide log';
  };
}

async function clearBrowserCaches(all=false) {
  try {
    if (typeof caches !== 'undefined') {
      const keep=metaBuild ? 'czn-static-'+metaBuild : '';
      const keys=await caches.keys();
      await Promise.all(keys.filter(k=>k.startsWith('czn-') && (all || !keep || k!==keep)).map(k=>caches.delete(k)));
    }
  } catch(_) {}
}
try { sessionStorage.removeItem('czn.sw_reload'); } catch(_) {}
const updateReady=(async()=>{
  if(location.protocol==='file:') return false;
  let remote='';
  try {
    const ac=typeof AbortController!=='undefined' ? new AbortController() : null;
    const vt=ac ? setTimeout(()=>ac.abort(), 3500) : null;
    const [, r]=await Promise.all([
      clearBrowserCaches(false),
      fetch('version.json?_='+Date.now(),{cache:'no-store',signal:ac?.signal}).catch(()=>null).finally(()=>{ if(vt) clearTimeout(vt); }),
    ]);
    if(r && r.ok) {
      const info=await r.json();
      remote=String(info?.version || '');
    }
  } catch(_) {}
  if(remote && metaBuild && remote!==metaBuild) {
    if(pickerOpen || started) {
      setHidden($('updateNotice'), false);
      return false;
    }
    let seen='';
    try { seen=sessionStorage.getItem('czn.reloaded') || ''; } catch(_) {}
    if(seen!==remote) {
      try { sessionStorage.setItem('czn.reloaded', remote); } catch(_) {}
      showStatus('Updating to newest version…', true);
      await clearBrowserCaches(true);
      try {
        if('serviceWorker' in navigator) {
          const reg=await navigator.serviceWorker.getRegistration('./');
          if(reg) await reg.unregister();
        }
      } catch(_) {}
      if(pickerOpen || started) {
        setHidden($('updateNotice'), false);
        return false;
      }
      const stale=['','index.html','app.html','sw.js'];
      await Promise.allSettled(stale.map(u=>fetch(u,{cache:'reload'})));
      if(pickerOpen || started) {
        setHidden($('updateNotice'), false);
        return false;
      }
      location.reload();
      return true;
    }
  }
  try {
    const prev=localStorage.getItem('czn.build') || '';
    if(metaBuild && prev && prev!==metaBuild) {
      if('serviceWorker' in navigator) {
        const regs=await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r=>r.update().catch(()=>{})));
      }
      // Outer launcher covers the screen until folder selection; avoid loading app.html?setup=1 twice.
    }
    if(metaBuild) localStorage.setItem('czn.build', metaBuild);
    sessionStorage.removeItem('czn.reloaded');
  } catch(_) {}
  return false;
})();
if(location.protocol==='file:') showStatus('Open CZN Sandbox through HTTPS, not directly from a file.');
if($('folder')) $('folder').addEventListener('cancel',()=>{ pickerOpen=false; });
window.addEventListener('focus',()=>{ setTimeout(()=>{ if(!started) pickerOpen=false; }, 1000); });
window.chooseGameFolder=()=>{
  if(location.protocol==='file:') { showStatus('Open CZN Sandbox through HTTPS, not directly from a file.'); return; }
  startWorkerPrewarm();
  if(!started && $('folder')) {
    pickerOpen=true;
    $('folder').value='';
    $('folder').click();
  }
};
if($('chooseBtn')) $('chooseBtn').onclick=()=>window.chooseGameFolder();

function readSavedSetup(){
  try{
    const raw=localStorage.getItem('czn.setup');
    if(!raw) return null;
    let o=JSON.parse(raw);
    if(Array.isArray(o)) o={team:o};
    if(o && o.config && Array.isArray(o.config.team)) o={...o.config};
    if(!o || !Array.isArray(o.team) || !o.team.length) return null;
    if(o.team.some(m=>!m || !m.char_id)) return null;
    return o;
  }catch(_){ return null; }
}

function call(type,extra={},reqId=null) {
  return new Promise((resolve,reject)=>{
    const id=next++, p={resolve,reject,reqId}; waiting.set(id,p);
    if(reqId!=null) reqWorkerIds.set(reqId, id);
    // A warning for battle and preview calculations, not a timeout: the simulation is never interrupted without the user choosing reload.
    if(type==='request' && /(?:^|\/)api\/(?:action|new|undo|redo|preview)(?:\?|$)/.test(extra.url || ''))
      p.timer=setTimeout(()=>{if(waiting.has(id)){slowActions.add(id);setHidden($('slowNotice'),false);}},ACTION_NOTICE_MS);
    try { worker.postMessage({id,type,...extra}); } catch(e) { waiting.delete(id);if(reqId!=null) reqWorkerIds.delete(reqId);clearSlow(p,id);reject(e); }
  });
}
const assetPool=[];
let assetSeq=1, assetPoolGen=0, assetPoolStartP=null, wasmModPromise=null, slowIoWarmSlot=null, assetRespawns=0;
function isSlowIoWarmedReq(url, body){
  if(url.startsWith('/api/art/data-batch')){
    return typeof body==='string' && /"(?:wnd\/[^"]*\.csb|model_data\/[^"]*\.(?:srmd|srcs))"/i.test(body);
  }
  return /[?&]path=(?:wnd(?:%2F|\/)[^&]*\.csb|(?:notice|tp_skill|rarity)(?:%2F|\/)[^&]*\.sct|model_data(?:%2F|\/)[^&]*\.(?:srmd|srcs))(?:&|$)/i.test(url);
}
function getWasmModule(){
  if(!wasmModPromise){
    const qs=metaBuild ? '?v='+encodeURIComponent(metaBuild) : '';
    const cacheMode=metaBuild ? 'default' : 'no-store';
    wasmModPromise=(async()=>{
      const resp=await fetch('vm/czn_decoder.wasm'+qs,{cache:cacheMode});
      if(!resp.ok) throw Error(`Could not load vm/czn_decoder.wasm: ${resp.status}`);
      if(typeof WebAssembly.compileStreaming==='function'){
        const fallback=resp.clone();
        try{
          const mod=await WebAssembly.compileStreaming(resp);
          try{ fallback.body?.cancel?.(); }catch(_){}
          return mod;
        }catch(_){
          return WebAssembly.compile(await fallback.arrayBuffer());
        }
      }
      return WebAssembly.compile(await resp.arrayBuffer());
    })().catch(e=>{ wasmModPromise=null; throw e; });
  }
  return wasmModPromise;
}
function canUseAssetPool(method, url){
  const m=(method||'GET').toUpperCase();
  if(m==='GET') return url.startsWith('/api/art/img?') || url.startsWith('/api/art/spine?') || url.startsWith('/api/art/data?') || url.startsWith('/api/art/shader?') || url.startsWith('/api/art/font?');
  if(m==='POST') return url.startsWith('/api/art/data-batch');
  return false;
}
function callAssetPool(method, url, body){
  if(!assetPool.length) return Promise.resolve({fallback:true});
  // Route slow-I/O warmed prefixes to the single warmed worker; load-balance everything else.
  let best=(slowIoWarmSlot && assetPool.includes(slowIoWarmSlot) && isSlowIoWarmedReq(url, body))
    ? slowIoWarmSlot
    : assetPool[0];
  if(best!==slowIoWarmSlot){
    for(let i=1;i<assetPool.length;i++) if(assetPool[i].inflight<best.inflight) best=assetPool[i];
  }
  const id=assetSeq++;
  best.inflight++;
  return new Promise(resolve=>{
    const done=val=>{
      if(!best.wait.has(id)) return;
      clearTimeout(timer);
      best.wait.delete(id);
      best.inflight=Math.max(0, best.inflight-1);
      resolve(val);
    };
    const timer=setTimeout(()=>done({fallback:true}), ASSET_REQ_TIMEOUT_MS);
    best.wait.set(id, done);
    try{ best.w.postMessage({id, type:'request', method, url, body}); }
    catch(_){ done({fallback:true}); }
  });
}
function stopAssetPool(){
  assetPoolGen++;
  assetPoolStartP=null;
  slowIoWarmSlot=null;
  assetRespawns=0;
  for(const slot of assetPool){
    try{ slot.w.terminate(); }catch(_){}
    for(const fn of [...slot.wait.values()]) fn({fallback:true});
    slot.wait.clear();
    slot.inflight=0;
  }
  assetPool.length=0;
}
function clearRevealTimer(){
  if(revealTimer){ clearTimeout(revealTimer); revealTimer=null; }
}
function warmAssetPoolSlowIo(){
  const gen=assetPoolGen;
  const run=()=>{
    if(gen!==assetPoolGen || !assetPool.length) return;
    const target=assetPool[0];
    slowIoWarmSlot=assetPool.length>1 ? target : null;
    try{ target.w.postMessage({id:0, type:'warm_slow_io', lite:bootLite}); }catch(_){}
  };
  if(assetPoolStartP) assetPoolStartP.then(run, ()=>{});
  else run();
}
function resetWorkerSession(reason='Worker reset'){
  if(worker){ try{ worker.terminate(); }catch(_){} worker=null; }
  for(const [id,p] of waiting){ clearSlow(p,id); p.reject(Error(reason)); }
  waiting.clear();
  reqWorkerIds.clear();
  warmEngine=null; warmDone=false; started=false; appReveal=null;
  clearRevealTimer();
  stopAssetPool();
  for(let i=0;i<4;i++) setStep(i,'pending','pending');
}
async function spawnAssetWorker(gen, qs, manifestBytes, chunkFiles, wasmMod){
  if(gen!==assetPoolGen) return false;
  const w=new Worker('asset_worker.js'+qs,{type:'module'});
  const slot={w, inflight:0, wait:new Map()};
  w.onmessage=({data})=>{
    const fn=slot.wait.get(data?.id);
    if(!fn) return;
    fn(data.value || {fallback:true});
  };
  w.onerror=()=>{
    const idx=assetPool.indexOf(slot);
    if(idx>=0) assetPool.splice(idx,1);
    if(slowIoWarmSlot===slot) slowIoWarmSlot=null;
    try{ w.terminate(); }catch(_){}
    for(const fn of [...slot.wait.values()]) fn({fallback:true});
    slot.wait.clear();
    slot.inflight=0;
    if(gen===assetPoolGen && assetRespawns<2 && lastSelectedFiles){
      assetRespawns++;
      respawnAssetWorker(gen);
    }
  };
  const initId=assetSeq++;
  const ok=await new Promise(resolve=>{
    slot.wait.set(initId, v=>{ slot.wait.delete(initId); resolve(Boolean(v&&v.ok)); });
    try{ w.postMessage({id:initId, type:'init', manifestBytes, chunkFiles, wasmMod}); }
    catch(_){ slot.wait.delete(initId); resolve(false); }
  });
  if(ok && gen===assetPoolGen){
    assetPool.push(slot);
    if(window.__cznAssetPoolStats) window.__cznAssetPoolStats.workers=assetPool.length;
    return true;
  }
  try{ w.terminate(); }catch(_){}
  return false;
}
async function respawnAssetWorker(gen){
  try{
    if(gen!==assetPoolGen || !lastSelectedFiles) return;
    const mf=lastSelectedFiles.find(f=>String(f.name||'').toLowerCase()==='manifest.ssra');
    if(!mf) return;
    const qs=metaBuild ? '?v='+encodeURIComponent(metaBuild) : '';
    const [manifestBuf, wasmMod]=await Promise.all([mf.data.arrayBuffer(), getWasmModule()]);
    if(gen!==assetPoolGen || !wasmMod) return;
    const chunkFiles=[];
    for(const f of lastSelectedFiles){
      if(f.name.startsWith('chunks/') && /\.ssrc$/i.test(f.name)) chunkFiles.push([f.name.slice(7), f.data]);
    }
    await spawnAssetWorker(gen, qs, new Uint8Array(manifestBuf), chunkFiles, wasmMod);
  }catch(_){}
}
function startAssetPool(selected, wasmP=null, lite=false){
  stopAssetPool();
  const gen=assetPoolGen;
  const p=(async()=>{
    try{
      const mf=selected.find(f=>String(f.name||'').toLowerCase()==='manifest.ssra');
      if(!mf) return;
      const qs=metaBuild ? '?v='+encodeURIComponent(metaBuild) : '';
      const [manifestBuf, wasmMod]=await Promise.all([
        mf.data.arrayBuffer(),
        wasmP || getWasmModule(),
      ]);
      if(gen!==assetPoolGen || !wasmMod) return;
      const manifestBytes=new Uint8Array(manifestBuf);
      const chunkFiles=[];
      for(const f of selected){
        if(f.name.startsWith('chunks/') && /\.ssrc$/i.test(f.name)){
          chunkFiles.push([f.name.slice(7), f.data]);
        }
      }
      const count=lite ? 1 : 2;
      await Promise.all(Array.from({length:count}, ()=>spawnAssetWorker(gen, qs, manifestBytes, chunkFiles, wasmMod)));
      if(gen!==assetPoolGen) return;
      window.__cznAssetPoolStats={workers:assetPool.length,hits:0,fallbacks:0};
      if(assetPool.length) bootLog(`Started ${assetPool.length} parallel WASM/SSRA asset workers`);
    }catch(err){
      console.warn('[assetPool] disabled, using primary worker:', err);
    }finally{
      if(assetPoolStartP===p) assetPoolStartP=null;
    }
  })();
  assetPoolStartP=p;
  return p;
}
function connectWorker() {
  if(worker) return;
  const qs=metaBuild ? '?v='+encodeURIComponent(metaBuild) : '';
  worker=new Worker('worker.js'+qs,{type:'module'});
  worker.onmessage=({data})=>{
    if(data && data.progress){ handleWorkerProgress(data.phase, data.detail); return; }
    const p=waiting.get(data.id);if(!p)return;waiting.delete(data.id);if(p.reqId!=null) reqWorkerIds.delete(p.reqId);clearSlow(p,data.id);
    data.error?p.reject(Error(data.error)):p.resolve(data.value);
  };
  worker.onerror=e=>{
    const msg=e?.message || 'Worker terminated unexpectedly';
    const wasStarted=started;
    resetWorkerSession(msg);
    setEngineBadge(false, true);
    if(wasStarted){
      if($('crashMsg')) $('crashMsg').textContent=`The browser engine stopped (${msg}). Restart the VM engine or reload the page.`;
      setHidden($('crashNotice'), false);
      showStatus(`The browser engine stopped (${msg}). Use Restart VM below or select your folder again.`);
    }
  };
}
function startWorkerPrewarm(){
  if(location.protocol==='file:' || typeof Worker==='undefined' || typeof fetch!=='function' || worker || warmEngine) return;
  setEngineBadge(false, false);
  connectWorker();
  warmEngine=getWasmModule()
    .then(wasmMod=>call('warmup',{wasmMod}))
    .catch(()=>call('warmup'))
    .then(()=>{ warmDone=true; setEngineBadge(true); })
    .catch(err=>{
      resetWorkerSession(err?.message || 'Runtime warmup failed');
      setEngineBadge(false, true);
    });
}
function startPrewarm(){
  // Avoid downloading the WASM/runtime bundle for passive landing bounces on GitHub Pages.
  // Warm lazily when the user interacts with the folder picker or drags a folder.
  if($('chooseBtn')){
    const kick=()=>startWorkerPrewarm();
    $('chooseBtn').addEventListener('pointerdown',kick,{once:true,passive:true});
    $('chooseBtn').addEventListener('focus',kick,{once:true,passive:true});
  }
  window.addEventListener('dragenter',()=>startWorkerPrewarm(),{once:true,passive:true});
  if(location.protocol==='file:' || typeof Worker==='undefined') return;
  if('serviceWorker' in navigator && typeof navigator.serviceWorker.register==='function' && !warmReg){
    warmReg=(async ()=>{
      try{
        const existing=await navigator.serviceWorker.getRegistration('./').catch(()=>null);
        if(existing && existing.active && !navigator.serviceWorker.controller) swBypassed=true;
        const reg=await navigator.serviceWorker.register('sw.js',{scope:'./',updateViaCache:'none'});
        reg.addEventListener('updatefound',()=>{
          const nw=reg.installing;
          if(!nw) return;
          nw.addEventListener('statechange',()=>{
            if(nw.state==='installed' && navigator.serviceWorker.controller && started){
              setHidden($('updateNotice'), false);
            }
          });
        });
        reg.update().catch(()=>{});
        return reg;
      }catch(_){ warmReg=null; return null; }
    })();
  }
}
updateReady.then(reloading=>{ if(!reloading) startPrewarm(); });
window.addEventListener('message',async e=>{
  const lab=$('lab');
  if(e.origin!==location.origin || !lab || e.source!==lab.contentWindow)return;
  if(e.data?.kind==='czn-boot-progress'){
    handleAppBootProgress(e.data.phase, e.data.detail, e.data.ratio);
    return;
  }
  if(e.data?.kind==='czn-change-folder'){
    const dlg=$('reloadConfirmDlg');
    if(dlg && typeof dlg.showModal==='function'){ if(!dlg.open) dlg.showModal(); }
    else location.reload();
    return;
  }
  if(e.data?.kind==='czn-local-cancel'){
    const wid=reqWorkerIds.get(e.data.reqId);
    if(wid!=null){
      reqWorkerIds.delete(e.data.reqId);
      const p=waiting.get(wid);
      if(p) clearSlow(p, wid);
      try{ worker?.postMessage({type:'cancel', targetId:wid}); }catch(_){}
    }
    return;
  }
  if(e.data?.kind!=='czn-local-request'||!e.ports[0])return;
  const port=e.ports[0];
  let reqUrl=e.data.path;
  try{
    let r=null;
    const isAssetReq=canUseAssetPool(e.data.method, reqUrl);
    if(isAssetReq){
      if(!assetPool.length && lastSelectedFiles){
        await (assetPoolStartP || startAssetPool(lastSelectedFiles, wasmModPromise, bootLite));
      }
      if(assetPool.length){
        r=await callAssetPool(e.data.method, reqUrl, e.data.body);
        if(r && r.fallback){
          if(window.__cznAssetPoolStats) window.__cznAssetPoolStats.fallbacks++;
          // Retry once on another surviving asset worker instead of bouncing to worker.js (which does not serve binary art routes)
          r=assetPool.length ? await callAssetPool(e.data.method, reqUrl, e.data.body) : null;
          if(r && r.fallback) r=null;
        } else if(r && window.__cznAssetPoolStats){
          window.__cznAssetPoolStats.hits++;
        }
      }
      if(!r){
        r={status:503,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'},body:new TextEncoder().encode('{"detail":"asset worker unavailable"}')};
      }
    } else {
      r=await call('request',{url:reqUrl,method:e.data.method,body:e.data.body},e.data.reqId ?? null);
    }
    const rb=r && r.body;
    const xfer=ArrayBuffer.isView(rb) && rb.byteOffset===0 && rb.byteLength===rb.buffer.byteLength ? [rb.buffer] : [];
    port.postMessage(r,xfer);
  }
  catch(err){port.postMessage({error:String(err)});}finally{port.close();}
});
$('folder').onchange=async()=>{
  pickerOpen=false;
  const files=Array.from($('folder').files);
  if(!files.length)return;
  const manifests=files.filter(f=>/(^|\/)manifest\.ssra$/i.test(f.webkitRelativePath));
  if(manifests.length>1){
    const dirs=manifests.slice(0,3).map(f=>f.webkitRelativePath.replace(/\/manifest\.ssra$/i,'')).join(', ');
    showStatus(`Found ${manifests.length} manifest.ssra files (${dirs}). Please select the specific gameres folder directly.`);
    $('folder').value=''; return;
  }
  if(manifests.length===0){
    const hasSsrc=files.some(f=>/\.ssrc$/i.test(f.name || f.webkitRelativePath));
    const hint=hasSsrc
      ? 'You selected the chunks/ subfolder. Go one level up and select its parent gameres/ folder (which contains manifest.ssra).'
      : `No manifest.ssra found in the selected folder (${files.length} files scanned). Select your local CZN install folder or its gameres folder.`;
    showStatus(hint);
    $('folder').value=''; return;
  }
  const prefix=manifests[0].webkitRelativePath.replace(/manifest\.ssra$/i,'');
  const selected=files.filter(f=>f.webkitRelativePath.startsWith(prefix)).map(f=>({name:f.webkitRelativePath.slice(prefix.length),data:f}));
  const chunkCount=selected.filter(f=>f.name.startsWith('chunks/') && /\.ssrc$/i.test(f.name)).length;
  if(chunkCount===0){
    showStatus('Found manifest.ssra, but its chunks/ folder contains no .ssrc archive files. Make sure the full gameres folder is present and try again.');
    $('folder').value=''; return;
  }
  lastSelectedFiles=selected;
  bootLite=isLiteMode();
  setLiteMode(bootLite);
  started=true;
  resetBootUI();
  showLoadingMode(true);
  setStep(0,'active','starting…');
  setBootProgress(10,'STEP 01 / 04','Starting local routing',`Selected ${selected.length} files from local folder${bootLite ? ' (Lite mode)' : ''}`);
  bootLog(`Verified manifest.ssra + chunks/ (${selected.length} files${bootLite ? ', Lite mode: no Spine/audio' : ''})`);
  try {
    // Overlap optional SW activation, parallel WASM asset worker pool startup, and primary worker init.
    // If the service worker is bypassed (e.g. Ctrl+Shift+R hard reload, private browsing, or disabled SW),
    // relay.js routes <img>, CSS background/mask images, and @font-face directly over MessageChannel blob URLs
    // without blocking or reloading the page.
    connectWorker();
    const wasmP=getWasmModule().catch(()=>null);
    const assetPoolP=startAssetPool(selected, wasmP, bootLite);
    const initialConfig=readSavedSetup();
    const initP=wasmP.then(wasmMod=>call('init', wasmMod ? {files:selected, wasmMod, lite:bootLite, initialConfig} : {files:selected, lite:bootLite, initialConfig}));
    let useSw=false;
    if('serviceWorker' in navigator && typeof navigator.serviceWorker.register==='function'){
      try{
        const hadWarmReg=Boolean(warmReg);
        const reg=hadWarmReg
          ? await Promise.race([warmReg, new Promise(r=>setTimeout(()=>r(null),1500))])
          : await Promise.race([navigator.serviceWorker.register('sw.js',{scope:'./',updateViaCache:'none'}).catch(()=>null), new Promise(r=>setTimeout(()=>r(null),1500))]);
        if(reg && !hadWarmReg) reg.update().catch(()=>{});
        if(navigator.serviceWorker.controller && !swBypassed){
          useSw=true;
        } else if(reg && !swBypassed && (reg.installing || reg.waiting)){
          await new Promise(resolve=>{
            const t=setTimeout(resolve,1500);
            navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(t);resolve();},{once:true});
          });
          useSw=Boolean(navigator.serviceWorker.controller && !swBypassed);
        }
      }catch(_){ useSw=false; }
    }
    setStep(0,'done','ok');
    bootLog(useSw ? 'Local service worker routing active' : 'Direct browser channel routing active');
    if(warmDone){
      setStep(1,'done','ok');
      setBootProgress(48,'STEP 03 / 04','Mounting local game files','Preparing read-only archive handle…');
      bootLog('WebAssembly runtime already warm');
    } else {
      setStep(1,'active','loading…');
      setBootProgress(22,'STEP 02 / 04','Starting WebAssembly runtime','Warming runtime & parallel asset pool…');
    }
    setStep(2,'active','mounting…');
    const [result]=await Promise.all([initP, assetPoolP]);
    if(result.status!==200)throw Error(new TextDecoder().decode(result.body));
    setStep(2,'done','ok');
    setStep(3,'active','frame…');
    setBootProgress(72,'STEP 04 / 04',bootLite ? 'Loading Lite stage' : 'Loading battle stage',bootLite ? 'Starting Lite stage & HUD…' : 'Starting WebGL renderer & scene…');
    bootLog(bootLite ? 'Mounting battle UI frame (Lite mode — static portraits, no audio)' : 'Mounting battle UI frame (waiting for stage & Turn-1 animations)');
    const old=$('lab'),fresh=document.createElement('iframe');
    const qParts=[];
    if(metaBuild) qParts.push('v='+encodeURIComponent(metaBuild));
    if(!useSw) qParts.push('nosw=1');
    qParts.push(bootLite ? 'lite=1' : 'lite=0');
    fresh.id='lab';fresh.title='CZN Sandbox';fresh.allow='fullscreen';fresh.allowFullscreen=true;fresh.src='app.html'+(qParts.length?'?'+qParts.join('&'):'');
    let revealed=false;
    appReveal=()=>{
      if(revealed) return;
      revealed=true;
      appReveal=null;
      clearRevealTimer();
      setStep(3,'done','ok');
      setBootProgress(100,'READY','Workspace ready','Entering battle sandbox…');
      setHidden($('setup'),true);
      const notifyRevealed=()=>{
        try {
          const f=$('lab');
          if(f && f.contentWindow) f.contentWindow.postMessage({kind:'czn-boot-revealed'}, location.origin);
        } catch(_) {}
      };
      if(typeof requestAnimationFrame==='function') requestAnimationFrame(()=>requestAnimationFrame(notifyRevealed));
      else setTimeout(notifyRevealed, 50);
    };
    resetRevealWatchdog();
    fresh.onload=()=>{
      if(!revealed){
        setStep(3,'active','renderer…');
        setBootProgress(76,'STEP 04 / 04','Loading battle stage','Initializing graphics & battle scene…');
      }
    };
    old.replaceWith(fresh);
  } catch(e) {
    resetWorkerSession(e?.message || 'Initialization failed');
    $('folder').value='';
    setEngineBadge(false, true);
    showStatus('Unable to start: '+e.message);
  }
};

let lastSelectedFiles=null;
if($('updateReload')) $('updateReload').onclick=()=>location.reload();
if($('updateLater')) $('updateLater').onclick=()=>setHidden($('updateNotice'), true);
if($('crashReload')) $('crashReload').onclick=()=>location.reload();
if($('crashRestart')) $('crashRestart').onclick=()=>{
  setHidden($('crashNotice'), true);
  resetWorkerSession('Engine restarted');
  setHidden($('setup'), false);
  showLoadingMode(false);
  startWorkerPrewarm();
  if(lastSelectedFiles){
    showStatus('VM engine restarted. Select your game folder to start a fresh battle session.', false);
  }
};
if($('chooseBtn') && $('folder') && !('webkitdirectory' in $('folder'))){
  showStatus('Your browser does not support folder selection (webkitdirectory). Please use a recent Chromium, Firefox, or Safari desktop browser.');
}
(function(){
  const rd=$('reloadConfirmDlg');
  if(rd){
    const close=()=>rd.close();
    if($('reloadCancelBtn')) $('reloadCancelBtn').onclick=close;
    if($('reloadKeepBtn')) $('reloadKeepBtn').onclick=close;
    if($('reloadOkBtn')) $('reloadOkBtn').onclick=()=>location.reload();
    rd.onclick=(e)=>{ if(e.target===rd) rd.close(); };
  }
  const dlg=$('landingFeedbackDlg'), openBtn=$('landingFeedbackBtn'), closeBtn=$('landingFeedbackClose');
  if(!dlg || !openBtn) return;
  openBtn.onclick=()=>{ if(!dlg.open) dlg.showModal(); };
  if(closeBtn) closeBtn.onclick=()=>dlg.close();
  dlg.onclick=(e)=>{ if(e.target===dlg) dlg.close(); };
  dlg.querySelectorAll('button[data-copy]').forEach(btn=>{
    btn.onclick=async()=>{
      const val=btn.getAttribute('data-copy')||'';
      if(!val) return;
      const old=btn.textContent;
      let ok=false;
      try{ if(navigator.clipboard && navigator.clipboard.writeText){ await navigator.clipboard.writeText(val); ok=true; } }catch(_){}
      if(!ok){
        try{
          const ta=document.createElement('textarea');
          ta.value=val; ta.setAttribute('readonly',''); ta.style.cssText='position:fixed;left:-9999px';
          document.body.appendChild(ta); ta.select(); ok=document.execCommand('copy'); ta.remove();
        }catch(_){}
      }
      btn.textContent=ok?'Copied':'Failed';
      setTimeout(()=>{ btn.textContent=old; }, 1800);
    };
  });
})();
