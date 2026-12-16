// Minimal, zero-dependency XML plist parser (Apple Property List 1.0 -> plain JS JSON values).
// Handles .cfx and .particle assets inside Web Workers (where DOMParser is unavailable).

const td = new TextDecoder('utf-8');

function unescapeXml(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent[0] === '#') {
      const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : _;
    }
    return _;
  });
}

export function parsePlist(input) {
  let xml = typeof input === 'string' ? input : td.decode(input);
  if (xml.charCodeAt(0) === 0xFEFF) xml = xml.slice(1);
  const len = xml.length;
  let pos = 0;

  const stack = [];
  let pendingKey = null;
  let root = null;

  function emit(val) {
    if (!stack.length) {
      root = val;
      return;
    }
    const top = stack[stack.length - 1];
    if (top.kind === 'dict') {
      if (pendingKey !== null) {
        if (pendingKey === '__proto__') {
          Object.defineProperty(top.obj, '__proto__', { value: val, writable: true, enumerable: true, configurable: true });
        } else {
          top.obj[pendingKey] = val;
        }
        pendingKey = null;
      }
    } else {
      top.arr.push(val);
    }
  }

  function readTextUntilClose(tag) {
    const close = '</' + tag + '>';
    let out = '';
    while (pos < len) {
      const lt = xml.indexOf('<', pos);
      if (lt < 0) { out += unescapeXml(xml.slice(pos)); pos = len; break; }
      if (lt > pos) out += unescapeXml(xml.slice(pos, lt));
      if (xml.startsWith('<![CDATA[', lt)) {
        const end = xml.indexOf(']]>', lt + 9);
        if (end < 0) { pos = len; break; }
        out += xml.slice(lt + 9, end);
        pos = end + 3;
      } else if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt + 4);
        pos = end < 0 ? len : end + 3;
      } else if (xml.startsWith(close, lt)) {
        pos = lt + close.length;
        break;
      } else {
        // Unexpected nested tag or whitespace in closing tag `</tag >`
        const gt = xml.indexOf('>', lt);
        if (gt < 0) { pos = len; break; }
        const inner = xml.slice(lt + 1, gt).trim();
        pos = gt + 1;
        if (inner === '/' + tag) break;
      }
    }
    return out;
  }

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    pos = lt;
    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      pos = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      const end = xml.indexOf('?>', pos + 2);
      pos = end < 0 ? len : end + 2;
      continue;
    }
    if (xml.startsWith('<!', pos)) {
      const end = xml.indexOf('>', pos + 2);
      pos = end < 0 ? len : end + 1;
      continue;
    }
    const gt = xml.indexOf('>', pos + 1);
    if (gt < 0) break;
    let rawTag = xml.slice(pos + 1, gt).trim();
    pos = gt + 1;
    if (!rawTag) continue;

    if (rawTag[0] === '/') {
      const name = rawTag.slice(1).trim();
      if ((name === 'dict' || name === 'array') && stack.length) {
        const popped = stack.pop();
        pendingKey = popped.prevKey;
        emit(popped.kind === 'dict' ? popped.obj : popped.arr);
      }
      continue;
    }

    const selfClose = rawTag[rawTag.length - 1] === '/';
    if (selfClose) rawTag = rawTag.slice(0, -1).trim();
    const sp = rawTag.search(/\s/);
    const name = sp < 0 ? rawTag : rawTag.slice(0, sp);

    if (name === 'plist') continue;
    if (name === 'true') { emit(true); continue; }
    if (name === 'false') { emit(false); continue; }
    if (name === 'dict') {
      if (selfClose) emit({});
      else { stack.push({ kind: 'dict', obj: {}, prevKey: pendingKey }); pendingKey = null; }
      continue;
    }
    if (name === 'array') {
      if (selfClose) emit([]);
      else { stack.push({ kind: 'array', arr: [], prevKey: pendingKey }); pendingKey = null; }
      continue;
    }
    if (name === 'key') {
      pendingKey = selfClose ? '' : readTextUntilClose('key');
      continue;
    }
    if (name === 'string' || name === 'date' || name === 'data') {
      const txt = selfClose ? '' : readTextUntilClose(name);
      emit(name === 'data' ? txt.replace(/\s+/g, '') : txt);
      continue;
    }
    if (name === 'integer') {
      const txt = selfClose ? '0' : readTextUntilClose('integer').trim();
      const v = txt.startsWith('0x') || txt.startsWith('0X') ? parseInt(txt, 16) : parseInt(txt, 10);
      emit(Number.isFinite(v) ? v : 0);
      continue;
    }
    if (name === 'real') {
      const txt = selfClose ? '0' : readTextUntilClose('real').trim();
      const v = parseFloat(txt);
      emit(Number.isFinite(v) ? v : 0);
      continue;
    }
  }
  return root;
}
