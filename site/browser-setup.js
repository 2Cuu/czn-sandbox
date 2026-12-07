'use strict';
// When hosted inside the outer static launcher (#chooseBtn present), the outer page owns the pre-mount UI
// and this iframe stays quiet until swapped to the live app; keep the fallback modal if app.html?setup=1 is opened directly.
window.openBrowserSetup=()=>{
  try {
    if(window.parent && window.parent!==window && window.parent.document && window.parent.document.getElementById('chooseBtn')) return;
  } catch(_) {}
  const d=document.getElementById('setup');
  d.innerHTML='<h2>Choose game folder</h2><p>Select your local CZN installation or its gameres folder to get started.</p><p class="mut">Game files stay on your device.</p><p id="browserSetupStatus" class="mut" role="status"></p><div class="row"><button class="primary" id="browserSetupChoose">Choose folder</button></div>';
  const button=document.getElementById('browserSetupChoose');
  const hasParentPicker=(()=>{ try { return Boolean(window.parent && window.parent!==window && typeof window.parent.chooseGameFolder==='function'); } catch(_) { return false; } })();
  if(!hasParentPicker) button.textContent='Open launcher';
  button.onclick=()=>{ if(hasParentPicker) window.parent.chooseGameFolder(); else location.href='./'; };
  window.cznSetupStatus=(message,busy)=>{document.getElementById('browserSetupStatus').textContent=message;button.disabled=!!busy;};
  d.oncancel=e=>e.preventDefault();
  if(!d.open)d.showModal();
};
