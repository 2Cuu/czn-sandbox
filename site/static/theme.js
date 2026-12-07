// theme.js -- Matte Obsidian chrome integration with the game's font & modal dim backdrop.
// Keeps the THEME.init() API intact while preserving crisp PC-first Obsidian + Signal Orange controls.
"use strict";
const THEME = (() => {
  const SKINS = {};
  const S = {};
  let ready = null;

  const CSS_TEXT = `
/* ---- Matte Obsidian game-font integration (theme.js) ---- */
html,body{font-family:"CZNMain",Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.trace,textarea,#setup .bpath,#setup .row input,.mono{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
dialog::backdrop{background:rgba(5,7,11,.74);}
`;
  function init(){
    if(ready) return ready;
    let st = document.getElementById("gtheme");
    if(!st){ st = document.createElement("style"); st.id = "gtheme"; document.head.appendChild(st); }
    st.textContent = CSS_TEXT;
    document.documentElement.classList.add("gtheme");
    ready = Promise.resolve(S);
    return ready;
  }
  return {init, skins: S, SKINS};
})();
