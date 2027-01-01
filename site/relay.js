'use strict';
// Each controlled iframe sends its requests to its own parent, keeping tabs isolated.
if ('serviceWorker' in navigator && navigator.serviceWorker) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.kind === 'czn-local-request' && e.ports[0]) {
      parent.postMessage(e.data, location.origin, [e.ports[0]]);
    }
  });
}
// Direct zero-copy MessageChannel fast-path for fetch('api/...') inside the iframe:
// bypasses Service Worker IPC/process hop & avoids copying large binary .scsp/CTEX buffers.
// When sw.js controls the iframe, <img>, CSS background/mask images, and @font-face route
// natively through sw.js. When sw.js is bypassed or unavailable (Ctrl+Shift+R hard reload,
// private browsing, disabled service workers, or Firefox subresource bypass), relay.js
// transparently resolves api/art/* subresources to cached blob: URLs via the same channel.
if (window.parent && window.parent !== window && typeof window.fetch === 'function') {
  const _origFetch = window.fetch.bind(window);
  const _baseUrl = new URL('./', location.href);
  const _apiPrefix = _baseUrl.pathname + 'api/';

  function _decodeEntities(s) {
    return s.indexOf('&') === -1 ? s : s.replace(/&(?:amp|#38|#x26);/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/g, "'");
  }
  function _escAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  }
  function _toApiPath(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s || s.startsWith('blob:') || s.startsWith('data:')) return null;
    let u;
    try { u = new URL(s, location.href); } catch (_) { return null; }
    if (u.origin !== location.origin || !u.pathname.startsWith(_apiPrefix)) return null;
    return '/api/' + u.pathname.slice(_apiPrefix.length) + u.search;
  }
  function _isArtPath(apiPath) {
    return Boolean(apiPath && (apiPath.startsWith('/api/art/img?') || apiPath.startsWith('/api/art/font?')));
  }
  let _reqSeq = 1;
  function _directRequest(path, method, body, signal) {
    if (signal && signal.aborted) {
      return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    const reqId = _reqSeq++;
    const chan = new MessageChannel();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        chan.port1.close();
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const notifyCancel = () => {
        try { parent.postMessage({ kind: 'czn-local-cancel', reqId }, location.origin); } catch (_) {}
      };
      const onAbort = () => { done(); notifyCancel(); reject(signal.reason || new DOMException('Aborted', 'AbortError')); };
      const timeoutMs = path.startsWith('/api/compare_rotation') ? 600000 : 120000;
      const timer = setTimeout(() => { done(); notifyCancel(); reject(Error('Local engine timed out')); }, timeoutMs);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      chan.port1.onmessage = ({ data }) => { done(); resolve(data); };
      parent.postMessage({ kind: 'czn-local-request', reqId, path, method, body }, location.origin, [chan.port2]);
    });
  }

  window.fetch = function cznDirectFetch(input, init) {
    let urlStr = '', method = 'GET', reqObj = null;
    if (typeof input === 'string') {
      urlStr = input;
    } else if (input instanceof URL) {
      urlStr = input.href;
    } else if (input && typeof input.url === 'string') {
      reqObj = input;
      urlStr = input.url;
      method = input.method || 'GET';
    } else {
      return _origFetch(input, init);
    }
    const path = _toApiPath(urlStr);
    if (!path) return _origFetch(input, init);
    const upper = String((init && init.method) || method || 'GET').toUpperCase();
    const signal = (init && init.signal) || (reqObj && reqObj.signal) || null;
    if (signal && signal.aborted) {
      return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    return (async () => {
      let body = '';
      if (upper !== 'GET' && upper !== 'HEAD') {
        if (init && init.body !== undefined && init.body !== null) {
          if (typeof init.body === 'string') body = init.body;
          else body = await new Response(init.body).text();
        } else if (reqObj) {
          body = await reqObj.clone().text();
        }
      }
      const data = await _directRequest(path, upper, body, signal);
      if (!data || data.error) {
        return new Response(String(data?.error || 'Local engine error'), { status: 503 });
      }
      const headers = new Headers(data.headers || {});
      headers.delete('content-length');
      headers.delete('content-encoding');
      const noBody = data.status === 204 || data.status === 205 || data.status === 304;
      return new Response(noBody ? null : data.body, { status: data.status, headers });
    })();
  };

  // --- Subresource blob: URL cache & transparent fallback when Service Worker is bypassed ---
  const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;
  const TAG_ART_RE = /<([a-z][a-z0-9-]*)(\s[^<>]*api\/art\/[^<>]*)>/gi;
  const SRC_ATTR_RE = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;
  const STYLE_ATTR_RE = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;

  const _blobSync = new Map();
  const _blobSizes = new Map(); // non-font apiPath -> byteLength (LRU order mirrors _blobSync)
  const _blobPending = new Map();
  const _pinnedBlobs = new Set(); // font blob URLs pinned for document lifetime
  const MAX_BLOB_BYTES = 192 * 1024 * 1024;
  let _blobBytes = 0;
  let _blobMode = false;

  function _headerType(headers, apiPath) {
    if (headers && typeof headers === 'object') {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'content-type' && headers[k]) return String(headers[k]);
      }
    }
    return apiPath.startsWith('/api/art/font?') ? 'font/ttf' : 'image/png';
  }
  function _touchBlob(apiPath) {
    if (!_blobSizes.has(apiPath)) return;
    const u = _blobSync.get(apiPath);
    const sz = _blobSizes.get(apiPath);
    _blobSync.delete(apiPath); _blobSync.set(apiPath, u);
    _blobSizes.delete(apiPath); _blobSizes.set(apiPath, sz);
  }
  function _collectLiveBlobUrls() {
    const live = new Set();
    try {
      const imgs = document.querySelectorAll('img[src^="blob:"]');
      for (let i = 0; i < imgs.length; i++) live.add(imgs[i].getAttribute('src'));
      const styled = document.querySelectorAll('[style*="blob:"]');
      for (let i = 0; i < styled.length; i++) {
        const st = styled[i].getAttribute('style') || '';
        const ms = st.match(/blob:[^\s"')]+/g);
        if (ms) for (let j = 0; j < ms.length; j++) live.add(ms[j]);
      }
    } catch (_) {}
    return live;
  }
  function _evictBlobsIfNeeded() {
    if (_blobBytes <= MAX_BLOB_BYTES) return;
    const live = _collectLiveBlobUrls();
    const limit = _blobSizes.size;
    let checked = 0;
    while (_blobBytes > MAX_BLOB_BYTES && checked < limit && _blobSizes.size > 0) {
      const oldest = _blobSizes.keys().next().value;
      const sz = _blobSizes.get(oldest);
      const url = _blobSync.get(oldest);
      checked++;
      if (url && live.has(url)) {
        _touchBlob(oldest);
        continue;
      }
      _blobSizes.delete(oldest);
      _blobSync.delete(oldest);
      _blobBytes = Math.max(0, _blobBytes - sz);
      if (url) { try { URL.revokeObjectURL(url); } catch (_) {} }
    }
  }
  function _getBlobUrl(apiPath) {
    if (_blobSync.has(apiPath)) {
      _touchBlob(apiPath);
      return Promise.resolve(_blobSync.get(apiPath));
    }
    const inflight = _blobPending.get(apiPath);
    if (inflight) return inflight;
    const p = _directRequest(apiPath, 'GET', '', null).then(data => {
      _blobPending.delete(apiPath);
      if (!data || data.error || data.status < 200 || data.status >= 300 || !data.body) {
        if (data && !data.error && data.status >= 400 && data.status < 500) _blobSync.set(apiPath, null);
        return null;
      }
      const byteLen = data.body.byteLength || 0;
      const url = URL.createObjectURL(new Blob([data.body], { type: _headerType(data.headers, apiPath) }));
      _blobSync.set(apiPath, url);
      if (apiPath.startsWith('/api/art/font?')) {
        _pinnedBlobs.add(url);
      } else {
        _blobSizes.set(apiPath, byteLen);
        _blobBytes += byteLen;
        _evictBlobsIfNeeded();
      }
      return url;
    }, () => {
      _blobPending.delete(apiPath);
      return null;
    });
    _blobPending.set(apiPath, p);
    return p;
  }
  window.addEventListener('pagehide', e => {
    if (e && e.persisted) return;
    for (const u of _blobSync.values()) { if (u) { try { URL.revokeObjectURL(u); } catch (_) {} } }
    for (const u of _pinnedBlobs) { try { URL.revokeObjectURL(u); } catch (_) {} }
    _pinnedBlobs.clear();
    _blobSizes.clear();
    _blobSync.clear();
    _blobBytes = 0;
  });

  function _findPropOwner(proto, prop) {
    let cur = proto;
    while (cur) {
      const desc = Object.getOwnPropertyDescriptor(cur, prop);
      if (desc && (desc.get || desc.set)) return { owner: cur, desc };
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  }

  function _enableBlobFallback() {
    if (_blobMode) return;
    _blobMode = true;
    window.__cznDirectSubresources = true;

    const imgSrcInfo = _findPropOwner(HTMLImageElement.prototype, 'src');
    const origSetAttr = Element.prototype.setAttribute;
    const origRemoveAttr = Element.prototype.removeAttribute;
    const origImgDecode = HTMLImageElement.prototype.decode;
    const origInnerHtml = _findPropOwner(Element.prototype, 'innerHTML');
    const origInsertAdj = Element.prototype.insertAdjacentHTML;
    const origTextContent = _findPropOwner(Node.prototype, 'textContent');
    const origSetProp = CSSStyleDeclaration.prototype.setProperty;
    const origGetProp = CSSStyleDeclaration.prototype.getPropertyValue;
    const cssTextInfo = _findPropOwner(CSSStyleDeclaration.prototype, 'cssText');
    const sampleStyleProto = (() => {
      try {
        const el = document.documentElement || document.createElement('div');
        if (el && el.style) return Object.getPrototypeOf(el.style);
      } catch (_) {}
      if (typeof CSSStyleProperties !== 'undefined' && CSSStyleProperties.prototype) return CSSStyleProperties.prototype;
      if (typeof CSS2Properties !== 'undefined' && CSS2Properties.prototype) return CSS2Properties.prototype;
      return CSSStyleDeclaration.prototype;
    })();

    const _imgState = new WeakMap(); // img -> { seq, raw, pending }
    const _styleSeq = new WeakMap(); // CSSStyleDeclaration -> Map<prop, { seq, raw }>
    const _styleNodeSeq = new WeakMap(); // HTMLStyleElement -> seq

    function _setNativeImgSrc(el, url) {
      if (imgSrcInfo && imgSrcInfo.desc.set) imgSrcInfo.desc.set.call(el, url);
      else origSetAttr.call(el, 'src', url);
    }
    function _applyImg(el, rawUrl) {
      const clean = _decodeEntities(String(rawUrl || ''));
      const apiPath = _toApiPath(clean);
      if (!_isArtPath(apiPath)) {
        _imgState.delete(el);
        _setNativeImgSrc(el, clean);
        return;
      }
      const prev = _imgState.get(el);
      const seq = (prev ? prev.seq : 0) + 1;
      if (_blobSync.has(apiPath)) {
        const u = _blobSync.get(apiPath);
        _imgState.set(el, { seq, raw: clean, pending: null });
        if (u) {
          _setNativeImgSrc(el, u);
        } else {
          origRemoveAttr.call(el, 'src');
          queueMicrotask(() => {
            if (_imgState.get(el)?.seq === seq) el.dispatchEvent(new Event('error'));
          });
        }
        return;
      }
      origRemoveAttr.call(el, 'src');
      const pending = _getBlobUrl(apiPath).then(u => {
        const cur = _imgState.get(el);
        if (!cur || cur.seq !== seq) return;
        cur.pending = null;
        if (u) {
          _setNativeImgSrc(el, u);
        } else {
          el.dispatchEvent(new Event('error'));
        }
      });
      _imgState.set(el, { seq, raw: clean, pending });
    }

    function _syncRewriteCss(css, quoteChar) {
      const q = quoteChar || '"';
      let pending = false;
      const out = css.replace(CSS_URL_RE, (m, d1, d2, d3) => {
        const raw = _decodeEntities(d1 ?? d2 ?? d3 ?? '');
        const apiPath = _toApiPath(raw);
        if (!_isArtPath(apiPath)) return m;
        if (_blobSync.has(apiPath)) {
          const u = _blobSync.get(apiPath);
          return `url(${q}${u || BLANK_IMG}${q})`;
        }
        pending = true;
        return `url(${q}${BLANK_IMG}${q})`;
      });
      return { out, pending };
    }
    async function _asyncRewriteCss(css) {
      const paths = new Set();
      css.replace(CSS_URL_RE, (m, d1, d2, d3) => {
        const apiPath = _toApiPath(_decodeEntities(d1 ?? d2 ?? d3 ?? ''));
        if (_isArtPath(apiPath)) paths.add(apiPath);
        return m;
      });
      if (!paths.size) return css;
      await Promise.all(Array.from(paths, _getBlobUrl));
      return css.replace(CSS_URL_RE, (m, d1, d2, d3) => {
        const apiPath = _toApiPath(_decodeEntities(d1 ?? d2 ?? d3 ?? ''));
        if (!_isArtPath(apiPath)) return m;
        const u = _blobSync.get(apiPath);
        return `url("${u || BLANK_IMG}")`;
      });
    }

    function _trackStyle(decl, key) {
      let m = _styleSeq.get(decl);
      if (!m) { m = new Map(); _styleSeq.set(decl, m); }
      let st = m.get(key);
      if (!st) { st = { seq: 0, raw: null }; m.set(key, st); }
      return st;
    }
    function _applyStyleProp(decl, cssName, value, priority, nativeSetter) {
      const str = value == null ? '' : String(value);
      if (!str || str.indexOf('api/art/') === -1) {
        const m = _styleSeq.get(decl);
        const st = m && m.get(cssName);
        if (st) { st.seq++; st.raw = null; }
        nativeSetter(str, priority);
        return;
      }
      const st = _trackStyle(decl, cssName);
      if (st.raw === str) return;
      const seq = ++st.seq;
      st.raw = str;
      const { out, pending } = _syncRewriteCss(str, '"');
      nativeSetter(out, priority);
      if (pending) {
        _asyncRewriteCss(str).then(resolved => {
          if (st.seq !== seq) return;
          nativeSetter(resolved, priority);
        });
      }
    }
    function _applyRawStyleAttr(el, rawCss) {
      // Split inline style declarations while respecting quotes/parens (e.g. data:image/gif;base64,...)
      const decls = [];
      let cur = '', q = '', depth = 0;
      for (let i = 0; i < rawCss.length; i++) {
        const ch = rawCss[i];
        if (q) { cur += ch; if (ch === q && rawCss[i - 1] !== '\\') q = ''; }
        else if (ch === '"' || ch === "'") { q = ch; cur += ch; }
        else if (ch === '(') { depth++; cur += ch; }
        else if (ch === ')') { if (depth > 0) depth--; cur += ch; }
        else if (ch === ';' && depth === 0) { if (cur.trim()) decls.push(cur); cur = ''; }
        else cur += ch;
      }
      if (cur.trim()) decls.push(cur);
      for (const d of decls) {
        if (d.indexOf('api/art/') === -1) continue;
        const ci = d.indexOf(':');
        if (ci <= 0) continue;
        const prop = d.slice(0, ci).trim().toLowerCase();
        let val = d.slice(ci + 1).trim();
        let prio = '';
        if (/\s*!important$/i.test(val)) {
          val = val.replace(/\s*!important$/i, '').trim();
          prio = 'important';
        }
        _applyStyleProp(el.style, prop, val, prio, (v, p) => origSetProp.call(el.style, prop, v, p));
      }
    }

    function _rewriteHtml(html) {
      if (typeof html !== 'string' || html.indexOf('api/art/') === -1) return html;
      return html.replace(TAG_ART_RE, (full, tag, attrs) => {
        const upper = tag.toUpperCase();
        let nextAttrs = attrs;
        if (upper === 'IMG') {
          nextAttrs = nextAttrs.replace(SRC_ATTR_RE, (m, lead, d1, d2) => {
            const raw = _decodeEntities(d1 ?? d2 ?? '');
            const apiPath = _toApiPath(raw);
            if (!_isArtPath(apiPath)) return m;
            if (_blobSync.has(apiPath)) {
              const u = _blobSync.get(apiPath);
              if (u) return `${lead}"${u}"`;
              return ` data-czn-src="${_escAttr(raw)}"`;
            }
            return ` data-czn-src="${_escAttr(raw)}"`;
          });
        }
        if (nextAttrs.indexOf('api/art/') !== -1) {
          let extra = '';
          nextAttrs = nextAttrs.replace(STYLE_ATTR_RE, (m, lead, d1, d2) => {
            const outerQ = d1 !== undefined ? '"' : "'";
            const innerQ = outerQ === '"' ? "'" : '"';
            const raw = _decodeEntities(d1 ?? d2 ?? '');
            if (raw.indexOf('api/art/') === -1) return m;
            const { out, pending } = _syncRewriteCss(raw, innerQ);
            if (pending) extra = ` data-czn-style="${_escAttr(raw)}"`;
            return `${lead}${outerQ}${out}${outerQ}`;
          });
          if (extra) nextAttrs = nextAttrs.replace(/\s*\/?$/, m => extra + m);
        }
        return `<${tag}${nextAttrs}>`;
      });
    }

    function _applyStyleTag(styleEl, css) {
      const seq = (_styleNodeSeq.get(styleEl) || 0) + 1;
      _styleNodeSeq.set(styleEl, seq);
      if (typeof css !== 'string' || css.indexOf('api/art/') === -1) {
        if (origTextContent && origTextContent.desc.set) origTextContent.desc.set.call(styleEl, css);
        return;
      }
      _asyncRewriteCss(css).then(resolved => {
        if (_styleNodeSeq.get(styleEl) !== seq) return;
        if (origTextContent && origTextContent.desc.set) origTextContent.desc.set.call(styleEl, resolved);
      });
    }

    function _hydrateEl(el) {
      if (!el || el.nodeType !== 1) return;
      if (el.tagName === 'IMG') {
        const pendingSrc = el.getAttribute('data-czn-src');
        if (pendingSrc !== null) {
          origRemoveAttr.call(el, 'data-czn-src');
          _applyImg(el, pendingSrc);
        } else {
          const curSrc = el.getAttribute('src');
          if (curSrc && curSrc.indexOf('api/art/') !== -1) _applyImg(el, curSrc);
        }
      } else if (el.tagName === 'STYLE') {
        const txt = origTextContent?.desc.get ? origTextContent.desc.get.call(el) : el.textContent;
        if (txt && txt.indexOf('api/art/') !== -1) _applyStyleTag(el, txt);
      }
      const pendingStyle = el.getAttribute('data-czn-style');
      if (pendingStyle !== null) {
        origRemoveAttr.call(el, 'data-czn-style');
        _applyRawStyleAttr(el, pendingStyle);
      } else {
        const rawStyle = el.getAttribute('style');
        if (rawStyle && rawStyle.indexOf('api/art/') !== -1) _applyRawStyleAttr(el, rawStyle);
      }
    }
    function _hydrateSubtree(root) {
      if (!root || root.nodeType !== 1) return;
      _hydrateEl(root);
      const nodes = root.querySelectorAll('img[data-czn-src],img[src*="api/art/"],[data-czn-style],[style*="api/art/"],style');
      for (let i = 0; i < nodes.length; i++) _hydrateEl(nodes[i]);
    }

    // Patch HTMLImageElement.prototype.src & .decode()
    if (imgSrcInfo && imgSrcInfo.desc.set) {
      Object.defineProperty(imgSrcInfo.owner, 'src', {
        configurable: true,
        enumerable: imgSrcInfo.desc.enumerable,
        get() { return imgSrcInfo.desc.get.call(this); },
        set(v) { _applyImg(this, v); },
      });
    }
    if (typeof origImgDecode === 'function') {
      HTMLImageElement.prototype.decode = async function cznDecode() {
        const st = _imgState.get(this);
        if (st && st.pending) await st.pending;
        return origImgDecode.call(this);
      };
    }

    // Patch Element.prototype.setAttribute for IMG src and inline style
    Element.prototype.setAttribute = function cznSetAttribute(name, value) {
      const low = String(name).toLowerCase();
      if (low === 'src' && this.tagName === 'IMG') {
        if (typeof value === 'string' && value.indexOf('api/art/') !== -1) {
          _applyImg(this, value);
          return;
        }
        _imgState.delete(this);
      } else if (low === 'style') {
        const prev = this.style && _styleSeq.get(this.style);
        if (prev) {
          for (const s of prev.values()) { s.seq++; s.raw = null; }
        }
        if (typeof value === 'string' && value.indexOf('api/art/') !== -1) {
          const { out, pending } = _syncRewriteCss(value, '"');
          origSetAttr.call(this, name, out);
          if (pending) _applyRawStyleAttr(this, value);
          return;
        }
      }
      return origSetAttr.call(this, name, value);
    };

    let _hydratedThisTick = new WeakSet();
    let _hydrateResetQueued = false;
    function _markHydrated(node) {
      if (!node || node.nodeType !== 1) return;
      _hydratedThisTick.add(node);
      if (!_hydrateResetQueued) {
        _hydrateResetQueued = true;
        queueMicrotask(() => { _hydratedThisTick = new WeakSet(); _hydrateResetQueued = false; });
      }
    }

    // Patch Element.prototype.innerHTML & insertAdjacentHTML
    if (origInnerHtml && origInnerHtml.desc.set) {
      Object.defineProperty(origInnerHtml.owner, 'innerHTML', {
        configurable: true,
        enumerable: origInnerHtml.desc.enumerable,
        get() { return origInnerHtml.desc.get.call(this); },
        set(v) {
          if (this.tagName === 'STYLE' && typeof v === 'string' && v.indexOf('api/art/') !== -1) {
            _applyStyleTag(this, v);
            return;
          }
          if (typeof v === 'string' && v.indexOf('api/art/') !== -1) {
            origInnerHtml.desc.set.call(this, _rewriteHtml(v));
            _hydrateSubtree(this);
            for (let i = 0; i < this.children.length; i++) _markHydrated(this.children[i]);
            return;
          }
          origInnerHtml.desc.set.call(this, v);
        },
      });
    }
    if (typeof origInsertAdj === 'function') {
      Element.prototype.insertAdjacentHTML = function cznInsertAdj(pos, html) {
        if (typeof html === 'string' && html.indexOf('api/art/') !== -1) {
          origInsertAdj.call(this, pos, _rewriteHtml(html));
          const low = String(pos).toLowerCase();
          const host = (low === 'beforebegin' || low === 'afterend') ? (this.parentElement || this) : this;
          _hydrateSubtree(host);
          _markHydrated(host);
          return;
        }
        return origInsertAdj.call(this, pos, html);
      };
    }

    // Patch Node.prototype.textContent for <style>@font-face{src:url("api/art/font?...")}</style>
    if (origTextContent && origTextContent.desc.set) {
      Object.defineProperty(origTextContent.owner, 'textContent', {
        configurable: true,
        enumerable: origTextContent.desc.enumerable,
        get() { return origTextContent.desc.get.call(this); },
        set(v) {
          if (this.nodeName === 'STYLE' && typeof v === 'string' && v.indexOf('api/art/') !== -1) {
            _applyStyleTag(this, v);
            return;
          }
          origTextContent.desc.set.call(this, v);
        },
      });
    }

    // Patch CSSStyleDeclaration / CSS2Properties image/mask properties & setProperty & cssText
    const _patchedOwners = new WeakMap();
    for (const [jsProp, cssProp] of [
      ['backgroundImage', 'background-image'],
      ['background', 'background'],
      ['borderImage', 'border-image'],
      ['borderImageSource', 'border-image-source'],
      ['maskImage', 'mask-image'],
      ['mask', 'mask'],
      ['maskBorder', 'mask-border'],
      ['maskBorderSource', 'mask-border-source'],
      ['webkitMaskImage', '-webkit-mask-image'],
      ['WebkitMaskImage', '-webkit-mask-image'],
      ['webkitMaskBoxImage', '-webkit-mask-box-image'],
      ['WebkitMaskBoxImage', '-webkit-mask-box-image'],
      ['webkitMaskBoxImageSource', '-webkit-mask-box-image-source'],
      ['WebkitMaskBoxImageSource', '-webkit-mask-box-image-source'],
      ['listStyleImage', 'list-style-image'],
    ]) {
      const info = _findPropOwner(sampleStyleProto, jsProp) || _findPropOwner(CSSStyleDeclaration.prototype, jsProp);
      const owner = info ? info.owner : sampleStyleProto;
      if (info && info.desc.configurable === false) continue;
      let seen = _patchedOwners.get(owner);
      if (!seen) { seen = new Set(); _patchedOwners.set(owner, seen); }
      if (seen.has(jsProp)) continue;
      seen.add(jsProp);
      const nativeGet = (info && info.desc.get) ? (decl => info.desc.get.call(decl)) : (decl => origGetProp.call(decl, cssProp));
      const nativeSet = (info && info.desc.set) ? ((decl, val) => info.desc.set.call(decl, val)) : ((decl, val) => origSetProp.call(decl, cssProp, val, ''));
      try {
        Object.defineProperty(owner, jsProp, {
          configurable: true,
          enumerable: info ? info.desc.enumerable : true,
          get() { return nativeGet(this); },
          set(v) { _applyStyleProp(this, cssProp, v, '', val => nativeSet(this, val)); },
        });
      } catch (_) {}
    }
    CSSStyleDeclaration.prototype.setProperty = function cznSetProperty(prop, value, priority) {
      const low = String(prop).toLowerCase();
      if (typeof value === 'string' && value.indexOf('api/art/') !== -1) {
        _applyStyleProp(this, low, value, priority || '', (v, p) => origSetProp.call(this, low, v, p));
        return;
      }
      const m = _styleSeq.get(this);
      const st = m && m.get(low);
      if (st) { st.seq++; st.raw = null; }
      return origSetProp.call(this, prop, value, priority);
    };
    if (cssTextInfo && cssTextInfo.desc.set) {
      Object.defineProperty(cssTextInfo.owner, 'cssText', {
        configurable: true,
        enumerable: cssTextInfo.desc.enumerable,
        get() { return cssTextInfo.desc.get.call(this); },
        set(v) {
          const prev = _styleSeq.get(this);
          if (prev) {
            for (const s of prev.values()) { s.seq++; s.raw = null; }
          }
          if (typeof v === 'string' && v.indexOf('api/art/') !== -1) {
            const st = _trackStyle(this, 'cssText');
            const seq = ++st.seq;
            const { out, pending } = _syncRewriteCss(v, '"');
            cssTextInfo.desc.set.call(this, out);
            if (pending) {
              _asyncRewriteCss(v).then(resolved => {
                if (st.seq === seq) cssTextInfo.desc.set.call(this, resolved);
              });
            }
            return;
          }
          cssTextInfo.desc.set.call(this, v);
        },
      });
    }

    // Safety-net MutationObserver for any nodes added via other DOM APIs + hydrate existing DOM.
    // Inline style mutations are already intercepted by setAttribute/setProperty/cssText/style property setters,
    // so omit 'style' from attributeFilter to avoid waking on every rAF transform/HUD write.
    if (typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(muts => {
        for (const m of muts) {
          if (m.type === 'attributes') {
            if (m.target && m.target.nodeType === 1) _hydrateEl(m.target);
            continue;
          }
          for (let i = 0; i < m.addedNodes.length; i++) {
            const n = m.addedNodes[i];
            if (n && n.nodeType === 1 && !_hydratedThisTick.has(n) && (!n.parentElement || !_hydratedThisTick.has(n.parentElement))) {
              _hydrateSubtree(n);
            }
          }
        }
      });
      const startObs = () => {
        const target = document.documentElement;
        if (!target) return;
        _hydrateSubtree(target);
        mo.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      };
      if (document.documentElement) startObs();
      else document.addEventListener('DOMContentLoaded', startObs, { once: true });
    }
  }

  const _forceDirect = new URLSearchParams(location.search).get('nosw') === '1';
  const _hasController = Boolean('serviceWorker' in navigator && navigator.serviceWorker && navigator.serviceWorker.controller);
  if (_forceDirect || !_hasController) {
    _enableBlobFallback();
  } else {
    // Self-healing safety net: if the browser reports an active SW controller yet still bypasses
    // sw.js for <img> subresources (e.g. certain Firefox hard-reload / first-load edge cases),
    // probe over MessageChannel and seamlessly switch the iframe to direct blob: routing.
    window.addEventListener('error', e => {
      if (_blobMode) return;
      const el = e.target;
      if (!el || el.tagName !== 'IMG' || el.dataset?.cznBlobTried) return;
      const raw = el.getAttribute('src');
      const apiPath = _toApiPath(raw);
      if (!_isArtPath(apiPath)) return;
      el.dataset.cznBlobTried = '1';
      e.stopImmediatePropagation();
      _getBlobUrl(apiPath).then(u => {
        if (u) {
          _enableBlobFallback();
          el.src = u;
        } else {
          el.dispatchEvent(new Event('error'));
        }
      });
    }, true);
  }
}
