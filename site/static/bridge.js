// U170 / F13 (D037): the page's link to Python in the desktop app (and in the dev server, so both run the same way).
// - POST + JSON body -> GET ?__body=<base64url of the body>&__n=<counter>: WebKitGTK cannot hand a request body
//   to the app's own czn:// scheme; server/mini.py turns it back into the POST.
// - Battle / builder calls (api/..., except art and audio files) are never taken from a cache: the window engine
//   could otherwise answer a repeated GET with an old copy.
(() => {
  const realFetch = window.fetch.bind(window);
  let n = 0;
  let tabSid = "";
  try {
    tabSid = sessionStorage.getItem("czn_tab_sid") || "";
    if (!tabSid) {
      tabSid = "tab-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem("czn_tab_sid", tabSid);
    }
  } catch (_) { tabSid = ""; }
  const b64url = s => {
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const local = u => typeof u === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(u);
  window.fetch = (input, init) => {
    if (!local(input)) return realFetch(input, init);
    init = Object.assign({}, init || {});
    const method = (init.method || "GET").toUpperCase();
    let url = input.replace(/^\/api\//, "api/");
    const needGetBridge = location.protocol === "czn:" || !!window.__CZN_STATIC__;
    if (needGetBridge && method === "POST" && (typeof init.body === "string" || init.body === undefined)) {
      url += (url.includes("?") ? "&" : "?") + "__body=" + b64url(init.body || "") + "&__n=" + (++n) + "-" + Date.now();
      init.method = "GET";
      delete init.body;
      init.headers = Object.assign({}, init.headers || {});
      delete init.headers["Content-Type"];
      init.headers["X-CZN-Bridge"] = "1";
    }
    const path = url.replace(/^\//, "");
    if (path.startsWith("api/") && !path.startsWith("api/art/") && !path.startsWith("api/audio/sample")) {
      if (!init.cache) init.cache = "no-store";
      if (tabSid) {
        init.headers = Object.assign({}, init.headers || {});
        if (!init.headers["X-Session-Id"] && !init.headers["x-session-id"])
          init.headers["X-Session-Id"] = tabSid;
      }
    }
    return realFetch(url, init);
  };
})();
