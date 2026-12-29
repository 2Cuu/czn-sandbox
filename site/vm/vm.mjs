// Ignition Bytecode -> Executable JS VM & ES Module Loader for native `gamecore`
// Pure JS (works identically in Node.js and browsers!).
function posixNormalize(p) {
  const parts = p.split("/");
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") { if (out.length) out.pop(); }
    else out.push(part);
  }
  return out.join("/");
}
function posixDirname(p) {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

const HOLE = Symbol("V8_THE_HOLE");
const NOT_CACHED = Symbol("not_cached");
const WIDE_RE = /\.(Wide|ExtraWide)$/;
const WELL_KNOWN_SYMBOLS = {
  "Symbol:async_iterator_symbol": Symbol.asyncIterator,
  "Symbol:has_instance_symbol": Symbol.hasInstance,
  "Symbol:is_concat_spreadable_symbol": Symbol.isConcatSpreadable,
  "Symbol:iterator_symbol": Symbol.iterator,
  "Symbol:match_all_symbol": Symbol.matchAll,
  "Symbol:match_symbol": Symbol.match,
  "Symbol:replace_symbol": Symbol.replace,
  "Symbol:search_symbol": Symbol.search,
  "Symbol:species_symbol": Symbol.species,
  "Symbol:split_symbol": Symbol.split,
  "Symbol:to_primitive_symbol": Symbol.toPrimitive,
  "Symbol:to_string_tag_symbol": Symbol.toStringTag,
  "Symbol:unscopables_symbol": Symbol.unscopables,
};
const _internalSymbols = new Map();
function _resolveRootSymbol(name) {
  if (name in WELL_KNOWN_SYMBOLS) return WELL_KNOWN_SYMBOLS[name];
  let sym = _internalSymbols.get(name);
  if (!sym) {
    sym = Symbol(name.slice(7));
    _internalSymbols.set(name, sym);
  }
  return sym;
}
const _ownDesc = { value: undefined, writable: true, enumerable: true, configurable: true };
function _defineOwn(obj, key, val) {
  _ownDesc.value = val;
  try { Object.defineProperty(obj, key, _ownDesc); }
  finally { _ownDesc.value = undefined; }
}

function _readReg(r, idx, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) {
  if (idx >= 0) return r[idx];
  if (idx === cloIdx) return closureFn;
  if (idx === ctxIdx) return ctx;
  if (idx <= firstParam) {
    const p = firstParam - idx;
    return p === 0 ? thisArg : args[p - 1];
  }
  throw new Error(`Unknown reg ${idx}`);
}
function _writeRegNonCtx(r, idx, val, firstParam, args) {
  if (idx >= 0) { r[idx] = val; return; }
  if (idx <= firstParam) {
    const p = firstParam - idx;
    if (p > 0) args[p - 1] = val;
    return;
  }
  throw new Error(`Cannot write reg ${idx}`);
}
function _walkCtx(c, depth) {
  for (let d = 0; d < depth; d++) c = c.parent;
  return c;
}

const _internalErr = (msg, extra = null) => {
  const err = new Error(msg);
  err.__vmInternal = true;
  if (extra) Object.assign(err, extra);
  return err;
};

const JIT_THRESHOLD = 3;
const JIT_LARGE_INS = 120;
const _ASYNC_OBJ = Object.freeze({ __asyncObj: true });
const _ASYNC_INTRINSICS = new Set([
  "AsyncFunctionEnter",
  "AsyncFunctionAwaitUncaught",
  "AsyncFunctionAwaitCaught",
  "AsyncFunctionResolve",
  "AsyncFunctionReject",
  "GeneratorGetResumeMode",
  "CopyDataProperties",
  "CopyDataPropertiesWithExcludedPropertiesOnStack",
]);
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const UNSAFE_FN_NAMES = new Set([
  "a", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "package",
  "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
  "true", "try", "typeof", "var", "void", "while", "with", "yield", "arguments", "eval",
]);
const _isSafeFnName = (nm) => Boolean(
  nm && IDENT_RE.test(nm) && nm.charCodeAt(0) !== 95 && !UNSAFE_FN_NAMES.has(nm)
  && !SAFE_BUILTINS.has(nm) && !/^[pr]\d+$/.test(nm)
);
const _holeSlotsExpr = (n) => (n <= 16 ? `[${Array(n).fill("_H").join(",")}]` : `new Array(${n}).fill(_H)`);
const _REG_NAMES = Array.from({ length: 256 }, (_, i) => `r${i}`);
const _PARAM_NAMES = Array.from({ length: 32 }, (_, i) => `p${i}`);
const _STAR_ASSIGN = Array.from({ length: 16 }, (_, i) => `r${i}=a;`);
const _STAR_IDX = Object.assign(Object.create(null), {
  Star0: 0, Star1: 1, Star2: 2, Star3: 3, Star4: 4, Star5: 5, Star6: 6, Star7: 7,
  Star8: 8, Star9: 9, Star10: 10, Star11: 11, Star12: 12, Star13: 13, Star14: 14, Star15: 15,
});
function _findInsOff(insList, off, isSorted = true) {
  const n = insList.length;
  if (isSorted) {
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const mo = insList[mid].o;
      if (mo === off) return mid;
      if (mo < off) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }
  for (let i = 0; i < n; i++) if (insList[i].o === off) return i;
  return undefined;
}
const TYPEOF_KINDS = ["number", "string", "symbol", "boolean", "bigint", "undefined", "function", "object"];
const SAFE_BUILTINS = new Set([
  "Object", "Array", "Math", "Number", "String", "Boolean", "Map", "Set", "WeakMap", "WeakSet",
  "JSON", "Symbol", "RegExp", "Date", "Error", "TypeError", "RangeError", "ReferenceError",
  "SyntaxError", "URIError", "EvalError", "AggregateError",
  "Promise", "Reflect", "Proxy", "BigInt", "structuredClone",
  "parseInt", "parseFloat", "isNaN", "isFinite", "NaN", "Infinity", "undefined",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array",
  "Int32Array", "Uint32Array", "BigInt64Array", "BigUint64Array",
  "Float32Array", "Float64Array", "ArrayBuffer", "DataView",
  "encodeURI", "decodeURI", "encodeURIComponent", "decodeURIComponent",
]);
const _hasOwn = Object.prototype.hasOwnProperty;
function _callJit(jit, thisArg, outerCtx, closureFn, arity, args) {
  switch (arity) {
    case 0: return jit.call(thisArg, outerCtx, closureFn);
    case 1: return jit.call(thisArg, outerCtx, closureFn, args[0]);
    case 2: return jit.call(thisArg, outerCtx, closureFn, args[0], args[1]);
    case 3: return jit.call(thisArg, outerCtx, closureFn, args[0], args[1], args[2]);
    case 4: return jit.call(thisArg, outerCtx, closureFn, args[0], args[1], args[2], args[3]);
    default: {
      const a = new Array(arity + 2);
      a[0] = outerCtx;
      a[1] = closureFn;
      for (let i = 0; i < arity; i++) a[i + 2] = args[i];
      return jit.apply(thisArg, a);
    }
  }
}
function _callJitNt(jit, thisArg, outerCtx, closureFn, newTarget, arity, args) {
  switch (arity) {
    case 0: return jit.call(thisArg, outerCtx, closureFn, newTarget);
    case 1: return jit.call(thisArg, outerCtx, closureFn, newTarget, args[0]);
    case 2: return jit.call(thisArg, outerCtx, closureFn, newTarget, args[0], args[1]);
    case 3: return jit.call(thisArg, outerCtx, closureFn, newTarget, args[0], args[1], args[2]);
    case 4: return jit.call(thisArg, outerCtx, closureFn, newTarget, args[0], args[1], args[2], args[3]);
    default: {
      const a = new Array(arity + 3);
      a[0] = outerCtx;
      a[1] = closureFn;
      a[2] = newTarget;
      for (let i = 0; i < arity; i++) a[i + 3] = args[i];
      return jit.apply(thisArg, a);
    }
  }
}
const _objToString = Object.prototype.toString;
const _CLONE_BAIL = Symbol("CLONE_BAIL");
const _plainCloneProtos = new WeakSet();

function _fastClone(v, depth, seen) {
  if (v === null || typeof v !== "object") {
    if (typeof v === "function" || typeof v === "symbol") throw _CLONE_BAIL;
    return v;
  }
  if (seen !== null) {
    const prev = seen.get(v);
    if (prev !== undefined) return prev;
  }
  if (depth > 48) throw _CLONE_BAIL;
  if (Array.isArray(v)) {
    const len = v.length;
    const out = new Array(len);
    if (seen !== null) seen.set(v, out);
    for (let i = 0; i < len; i++) {
      const el = v[i];
      if (el !== undefined || i in v) {
        if (el !== null && typeof el === "object") {
          if (seen === null) { seen = new Map(); seen.set(v, out); }
          out[i] = _fastClone(el, depth + 1, seen);
        } else if (typeof el === "function" || typeof el === "symbol") {
          throw _CLONE_BAIL;
        } else {
          out[i] = el;
        }
      }
    }
    return out;
  }
  const proto = Object.getPrototypeOf(v);
  let out;
  if (proto === Object.prototype || _plainCloneProtos.has(proto)) {
    out = {};
  } else if (proto === null) {
    out = Object.create(null);
  } else if (proto === Map.prototype && v instanceof Map) {
    out = new Map();
    if (seen === null) seen = new Map();
    seen.set(v, out);
    for (const [mk, mv] of v) {
      const ck = (mk !== null && typeof mk === "object")
        ? _fastClone(mk, depth + 1, seen)
        : (typeof mk === "function" || typeof mk === "symbol" ? _throwCloneBail() : mk);
      const cv = (mv !== null && typeof mv === "object")
        ? _fastClone(mv, depth + 1, seen)
        : (typeof mv === "function" || typeof mv === "symbol" ? _throwCloneBail() : mv);
      out.set(ck, cv);
    }
    return out;
  } else if (proto === Set.prototype && v instanceof Set) {
    out = new Set();
    if (seen === null) seen = new Map();
    seen.set(v, out);
    for (const sv of v) {
      const cv = (sv !== null && typeof sv === "object")
        ? _fastClone(sv, depth + 1, seen)
        : (typeof sv === "function" || typeof sv === "symbol" ? _throwCloneBail() : sv);
      out.add(cv);
    }
    return out;
  } else if (_objToString.call(v) === "[object Object]") {
    _plainCloneProtos.add(proto);
    out = {};
  } else {
    const cloned = structuredClone(v);
    if (seen !== null) seen.set(v, cloned);
    return cloned;
  }
  if (seen !== null) seen.set(v, out);
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const el = v[k];
    let cv;
    if (el !== null && typeof el === "object") {
      if (seen === null) { seen = new Map(); seen.set(v, out); }
      cv = _fastClone(el, depth + 1, seen);
    } else if (typeof el === "function" || typeof el === "symbol") {
      throw _CLONE_BAIL;
    } else {
      cv = el;
    }
    if (k === "__proto__") {
      Object.defineProperty(out, k, { value: cv, writable: true, enumerable: true, configurable: true });
    } else {
      out[k] = cv;
    }
  }
  return out;
}
function _throwCloneBail() { throw _CLONE_BAIL; }

/**
 * Fast deep clone matching HTML `structuredClone` (including shared DAG references and cycles)
 * for primitives, arrays, plain objects, and plain user class instances, falling back to native
 * `structuredClone` for Map/Set/Date/RegExp/TypedArrays, exotic host objects, or non-cloneable values.
 */
export function fastClone(v) {
  if (v === null || typeof v !== "object") {
    return (typeof v === "function" || typeof v === "symbol") ? structuredClone(v) : v;
  }
  try {
    return _fastClone(v, 0, null);
  } catch (err) {
    if (err === _CLONE_BAIL) return structuredClone(v);
    throw err;
  }
}

function _argsToArray(a) {
  const n = a.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = a[i];
  return out;
}

function _regexFlags(fb) {
  let flags = "";
  if (fb & 1) flags += "g";
  if (fb & 2) flags += "i";
  if (fb & 4) flags += "m";
  if (fb & 8) flags += "y";
  if (fb & 16) flags += "u";
  if (fb & 32) flags += "s";
  if (fb & 128) flags += "d";
  if (fb & 256) flags += "v";
  return flags;
}

export class GamecoreVM {
  constructor({ loadIR, roTable, roOffset = 0, globals = {}, virtualModules = {}, eagerJit = false }) {
    this.loadIR = loadIR;
    this.roTable = roTable;
    this.roOffset = Number(roOffset) || 0;
    this.globals = { ...globals };
    if (!("globalThis" in this.globals)) this.globals.globalThis = this.globals;
    this.virtualModules = virtualModules;
    this.eagerJit = Boolean(eagerJit);
    this.modules = new Map();
    this._jitDisabled = false;
  }

  resolveRo(c, o) {
    const off = c === 0 ? o + this.roOffset : o;
    const key = `${c}/${off}`;
    if (key in this.roTable) return this.roTable[key];
    if (c === 0 && off >= 16896 && off < 23040 && (off - 16896) % 24 === 0) {
      return String.fromCharCode((off - 16896) / 24);
    }
    throw new Error(`Unresolved RO ref: ${c}/${o}`);
  }

  materializeConst(c) {
    if (c === null || c === undefined) return undefined;
    switch (c.t) {
      case "smi":
      case "num":
      case "str":
      case "bool":
        return c.v;
      case "nan":
        return NaN;
      case "inf":
        return c.neg ? -Infinity : Infinity;
      case "undef":
        return undefined;
      case "null":
        return null;
      case "hole":
      case "uninit":
        return HOLE;
      case "ro":
        return this.resolveRo(c.c, c.o);
      case "arr":
        return c.v.map((x) => this.materializeConst(x));
      case "dbl_arr":
        return c.v.map((x) => (x.t === "hole" ? HOLE : this.materializeConst(x)));
      case "fixed_arr":
        return c.v.map((x) => this.materializeConst(x));
      case "obj_bp":
        return this.materializeObjBp(c);
      case "obj":
        if (c.size === 24 && c.slots && c.slots.length >= 2) {
          const sl2 = c.slots.find((s) => s.i === 2);
          if (sl2) return this.materializeConst(sl2.v);
        }
        return c;
      case "root": {
        if (c.name === "EmptyObjectBoilerplateDescription") return {};
        if (c.name === "EmptyArrayBoilerplateDescription" || c.name === "EmptyFixedArray") return [];
        const rv = this._resolveRootConst(c.name);
        return rv === NOT_CACHED ? c : rv;
      }
      default:
        return c;
    }
  }

  _resolveRootConst(name) {
    switch (name) {
      case "TheHoleValue":
      case "UninitializedValue":
      case "HoleNanValue":
        return HOLE;
      case "UndefinedValue": return undefined;
      case "NullValue": return null;
      case "TrueValue": return true;
      case "FalseValue": return false;
      case "NanValue": return NaN;
      case "MinusZeroValue": return -0;
      case "InfinityValue": return Infinity;
      case "MinusInfinityValue": return -Infinity;
      default:
        if (typeof name === "string" && name.startsWith("Symbol:")) return _resolveRootSymbol(name);
        return NOT_CACHED;
    }
  }

  _materializeBpElem(x) {
    if (x === null || x === undefined) return undefined;
    if (x.t === "arr_bp") return this.materializeArrBp(x);
    if (x.t === "arr" || x.t === "fixed_arr" || x.t === "dbl_arr") return this._materializeArrayElems(x);
    if (x.t === "obj" && x.size === 24 && x.slots && x.slots.length >= 2) {
      const sl2 = x.slots.find((s) => s.i === 2);
      if (sl2) return this._materializeArrayElems(sl2.v);
    }
    return this.materializeConst(x);
  }

  materializeObjBp(bp) {
    const obj = {};
    const v = bp.v || [];
    for (let i = 2; i + 1 < v.length; i += 2) {
      const k = this.materializeConst(v[i]);
      const val = this._materializeBpElem(v[i + 1]);
      const outVal = val === HOLE ? undefined : val;
      if (k === "__proto__") this._defineOwn(obj, k, outVal);
      else obj[k] = outVal;
    }
    return obj;
  }

  _materializeArrayElems(node) {
    if (!node) return [];
    if (node.t === "arr_bp") return this.materializeArrBp(node);
    if (node.t === "arr" || node.t === "fixed_arr" || node.t === "dbl_arr") {
      const v = node.v || [];
      const out = new Array(v.length);
      for (let i = 0; i < v.length; i++) {
        const val = this._materializeBpElem(v[i]);
        if (val !== HOLE) out[i] = val;
      }
      return out;
    }
    const raw = this.materializeConst(node);
    if (!Array.isArray(raw)) return raw;
    let hasHole = false;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === HOLE) { hasHole = true; break; }
    }
    if (!hasHole) return raw;
    const out = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== HOLE) out[i] = raw[i];
    }
    return out;
  }

  materializeArrBp(c) {
    if (!c) return [];
    if (c.t === "obj" && c.slots) {
      const sl2 = c.slots.find((s) => s.i === 2);
      if (sl2) return this._materializeArrayElems(sl2.v);
    }
    if (c.t === "arr_bp" && c.elems) return this._materializeArrayElems(c.elems);
    if (c.t === "arr_bp" && Array.isArray(c.v)) {
      if (c.v.length > 0 && (c.v[0]?.t === "fixed_arr" || c.v[0]?.t === "dbl_arr" || c.v[0]?.t === "arr")) {
        return this._materializeArrayElems(c.v[0]);
      }
      const out = new Array(c.v.length);
      for (let i = 0; i < c.v.length; i++) {
        const val = this._materializeBpElem(c.v[i]);
        if (val !== HOLE) out[i] = val;
      }
      return out;
    }
    return this._materializeArrayElems(c);
  }

  getGlobal(name) {
    if (_hasOwn.call(this.globals, name)) return this.globals[name];
    if (SAFE_BUILTINS.has(name)) return globalThis[name];
    return undefined;
  }

  setGlobal(name, val) {
    this.globals[name] = val;
  }

  parseModuleInfo(topFn) {
    const scopeV = topFn.scope?.v || [];
    const miObj = scopeV.find((x) => x && x.t === "obj" && x.size === 56);
    if (!miObj) {
      return { requests: [], regularExports: [], specialExports: [], namespaceImports: [], regularImports: [] };
    }
    const slotMap = new Map(miObj.slots.map((s) => [s.i, s.v]));
    const reqArr = slotMap.get(2)?.v || [];
    const requests = reqArr.map((r) => {
      const s1 = r.slots?.find((s) => s.i === 1)?.v;
      return s1?.v || "";
    });

    const regExpRaw = slotMap.get(4)?.v || [];
    const regularExports = [];
    for (let i = 0; i + 2 < regExpRaw.length; i += 3) {
      const localName = this.materializeConst(regExpRaw[i]);
      const cellIdx = regExpRaw[i + 1]?.v;
      const exportNames = (regExpRaw[i + 2]?.v || []).map((x) => this.materializeConst(x));
      regularExports.push({ localName, cellIdx, exportNames });
    }

    const parseEntry = (e) => {
      const sm = new Map((e.slots || []).map((s) => [s.i, s.v]));
      const smis = sm.get(4)?.v || [0, 0, 0, 0];
      return {
        exportName: sm.get(1)?.t === "undef" ? null : this.materializeConst(sm.get(1)),
        localName: sm.get(2)?.t === "undef" ? null : this.materializeConst(sm.get(2)),
        importName: sm.get(3)?.t === "undef" ? null : this.materializeConst(sm.get(3)),
        moduleRequest: smis[0],
        cellIndex: smis[1],
      };
    };

    const specialExports = (slotMap.get(3)?.v || []).map(parseEntry);
    const namespaceImports = (slotMap.get(5)?.v || []).map(parseEntry);
    const regularImports = (slotMap.get(6)?.v || []).map(parseEntry);
    return { requests, regularExports, specialExports, namespaceImports, regularImports };
  }

  normModPath(spec, fromMod) {
    let p = spec;
    if (p.startsWith(".")) {
      const dir = posixDirname(fromMod);
      p = posixNormalize(dir ? `${dir}/${p}` : p);
    }
    if (p.endsWith(".ts")) p = p.slice(0, -3) + ".js";
    if (!p.endsWith(".js")) p = p + ".js";
    return p;
  }

  loadModuleRecord(normPath) {
    if (this.modules.has(normPath)) return this.modules.get(normPath);
    if (normPath in this.virtualModules) {
      const exportsObj = this.virtualModules[normPath];
      const exportsByName = new Map();
      for (const [k, v] of Object.entries(exportsObj)) exportsByName.set(k, { v });
      const mod = {
        path: normPath,
        ir: null,
        fnMap: new Map(),
        topFn: null,
        mi: { requests: [], regularExports: [], specialExports: [], namespaceImports: [], regularImports: [] },
        cells: new Map(),
        exportsByName,
        starReexports: [],
        deps: [],
        modCtx: { parent: null, slots: [], mod: null },
        phase1Done: true,
        phase2Done: true,
        ns: null,
      };
      this.modules.set(normPath, mod);
      return mod;
    }
    const ir = this.loadIR(normPath);
    if (!ir) throw new Error(`Module IR not found: ${normPath}`);
    const fnMap = new Map(ir.fns.map((f) => [f.id, f]));
    const topFn = ir.fns.find((f) => f.top);
    const mi = this.parseModuleInfo(topFn);
    if (topFn) topFn.scope = null;

    const mod = {
      path: normPath,
      ir: { layout: ir.layout },
      fnMap,
      topFn,
      mi,
      cells: new Map(),
      exportsByName: new Map(),
      starReexports: [],
      modCtx: { parent: null, slots: new Array(128).fill(HOLE) },
      phase1Done: false,
      phase2Done: false,
      _inTopInit: false,
      _nsKeys: null,
      _nsKeySet: null,
      ns: null,
    };
    this.modules.set(normPath, mod);

    for (const re of mi.regularExports) {
      const box = { v: undefined };
      mod.cells.set(re.cellIdx, box);
      for (const en of re.exportNames) {
        mod.exportsByName.set(en, box);
      }
    }

    mod.deps = mi.requests.map((req) => this.loadModuleRecord(this.normModPath(req, normPath)));

    for (const imp of mi.regularImports) {
      const dep = mod.deps[imp.moduleRequest];
      const box = this.resolveExportBox(dep, imp.importName);
      mod.cells.set(imp.cellIndex, box);
    }
    for (const ns of mi.namespaceImports) {
      const dep = mod.deps[ns.moduleRequest];
      mod.cells.set(ns.cellIndex, { v: this.getNamespace(dep) });
    }
    for (const se of mi.specialExports) {
      const dep = mod.deps[se.moduleRequest];
      if (se.exportName === null && se.importName === null) {
        mod.starReexports.push(dep);
      } else if (se.exportName !== null && se.importName === null) {
        mod.exportsByName.set(se.exportName, { v: this.getNamespace(dep) });
      } else if (se.exportName !== null && se.importName !== null) {
        const box = this.resolveExportBox(dep, se.importName);
        mod.exportsByName.set(se.exportName, box);
      }
    }

    if (!mod.phase1Done) {
      mod.phase1Done = true;
      this.execTopPhase(mod, 1);
    }
    return mod;
  }

  _findExportBox(mod, name, visited = new Set()) {
    if (visited.has(mod.path)) return null;
    visited.add(mod.path);
    if (mod.exportsByName.has(name)) return mod.exportsByName.get(name);
    if (name !== "default") {
      for (const dep of mod.starReexports) {
        const box = this._findExportBox(dep, name, visited);
        if (box) return box;
      }
    }
    return null;
  }

  resolveExportBox(mod, name, visited = new Set()) {
    const found = this._findExportBox(mod, name, visited);
    if (found) return found;
    const box = { v: undefined };
    mod.exportsByName.set(name, box);
    mod._nsKeys = null;
    mod._nsKeySet = null;
    return box;
  }

  getNamespace(mod) {
    if (mod.ns) return mod.ns;
    const vm = this;
    const collectKeys = (m, out = new Set(), seen = new Set(), isStar = false) => {
      if (seen.has(m.path)) return out;
      seen.add(m.path);
      for (const k of m.exportsByName.keys()) {
        if (!isStar || k !== "default") out.add(k);
      }
      for (const dep of m.starReexports) collectKeys(dep, out, seen, true);
      return out;
    };
    const getKeys = () => {
      if (mod.phase2Done && mod._nsKeys) return mod._nsKeys;
      const ks = collectKeys(mod);
      const arr = [...ks];
      if (mod.phase2Done) {
        mod._nsKeySet = ks;
        mod._nsKeys = arr;
      }
      return arr;
    };
    const hasKey = (prop) => {
      if (mod.phase2Done) {
        if (!mod._nsKeySet) getKeys();
        return mod._nsKeySet.has(prop);
      }
      return collectKeys(mod).has(prop);
    };
    mod.ns = new Proxy({}, {
      get(_, prop) {
        if (prop === Symbol.toStringTag) return "Module";
        if (typeof prop !== "string") return undefined;
        const box = vm._findExportBox(mod, prop);
        return box?.v === HOLE ? undefined : box?.v;
      },
      ownKeys() {
        return getKeys().slice();
      },
      getOwnPropertyDescriptor(_, prop) {
        if (typeof prop === "string" && hasKey(prop)) {
          const box = vm._findExportBox(mod, prop);
          return { enumerable: true, configurable: true, value: box?.v === HOLE ? undefined : box?.v };
        }
        return undefined;
      },
      has(_, prop) {
        return typeof prop === "string" && hasKey(prop);
      },
    });
    return mod.ns;
  }

  importModule(normPath) {
    const mod = this.loadModuleRecord(normPath);
    this.evalModule(mod);
    return this.getNamespace(mod);
  }

  evalModule(mod) {
    if (mod.phase2Done) return;
    mod.phase2Done = true;
    for (const dep of mod.deps) {
      this.evalModule(dep);
    }
    this.execTopPhase(mod, 2);
  }

  execTopPhase(mod, phase) {
    const fn = mod.topFn;
    mod._inTopInit = true;
    try {
      if (phase === 1) {
        const genState = { r: new Array(fn.regs + 4).fill(undefined), ctx: mod.modCtx, resumePc: 0 };
        mod._topState = genState;
        this.runBytecode(mod, fn, undefined, [], mod.modCtx, null, 0, genState, 1);
      } else {
        const genState = mod._topState;
        this.runBytecode(mod, fn, undefined, [], genState.ctx, null, genState.resumePc, genState, 2);
        // Top-level module init runs once; release top-level IR, constant pool, handlers, and frame state immediately.
        mod._topState = null;
        if (fn) {
          fn.ins = null;
          fn.cp = null;
          fn._cpCache = null;
          fn.handlers = null;
          fn.scope = null;
        }
      }
    } finally {
      mod._inTopInit = false;
    }
  }

  prepareFn(fn, layout = null) {
    if (fn._prepared) return;
    const insList = fn.ins;
    const insLen = insList.length;
    const cp = fn.cp;
    let isAsync = false;
    let usesArgs = false;
    let maxOwnCtxSlot = 0;
    let childSfis = null;
    const fp = layout ? layout.first_param : -1000000;
    const arity = Math.max(0, (fn.params || 1) - 1);
    const loopRanges = fn.top ? [] : null;
    let isSorted = true;
    let prevOff = -1;
    let hasJumpOrSwitch = false;

    for (let i = 0; i < insLen; i++) {
      const ins = insList[i];
      const off = ins.o;
      if (off <= prevOff) isSorted = false;
      prevOff = off;
      const rawOp = ins.op;
      const op = rawOp.indexOf(".") !== -1 ? rawOp.replace(WIDE_RE, "") : rawOp;
      ins._op = op;
      const a = ins.a;
      if (ins.j !== undefined || ins.sw || op === "SwitchOnSmiNoFeedback" || op === "SwitchOnGeneratorState") {
        hasJumpOrSwitch = true;
      }
      if (op === "InvokeIntrinsic") {
        const raw = a[0][2];
        const intr = raw.charCodeAt(0) === 95 ? raw.slice(1) : raw;
        ins._intr = intr;
        if (intr === "AsyncFunctionEnter") isAsync = true;
      } else if (op === "LdaCurrentContextSlot" || op === "LdaImmutableCurrentContextSlot" || op === "StaCurrentContextSlot") {
        const sl = a[0][1];
        if (sl > maxOwnCtxSlot) maxOwnCtxSlot = sl;
      } else if (op === "LdaContextSlot" || op === "LdaImmutableContextSlot" || op === "StaContextSlot") {
        const sl = a[1][1];
        if (sl > maxOwnCtxSlot) maxOwnCtxSlot = sl;
      } else if (op === "CreateClosure") {
        const sfi = cp[a[0][1]];
        if (sfi && sfi.id !== undefined) {
          if (childSfis === null) childSfis = [];
          childSfis.push(sfi.id);
        }
      }
      if (!usesArgs) {
        if (op === "CreateRestParameter" || op === "CreateUnmappedArguments" ||
            op === "ConstructForwardAllArgs" || op === "FindNonDefaultConstructorOrConstruct") {
          usesArgs = true;
        } else if (layout && a) {
          for (let k = 0; k < a.length; k++) {
            const t = a[k][0];
            if (t === "reg") {
              const idx = a[k][1];
              if (idx <= fp && (fp - idx) > arity) { usesArgs = true; break; }
            } else if (t === "rlist") {
              const first = a[k][1], cnt = a[k][2];
              if (cnt > 0 && first <= fp && (fp - first) > arity) { usesArgs = true; break; }
            }
          }
        }
      }
    }

    if (hasJumpOrSwitch) {
      for (let i = 0; i < insLen; i++) {
        const ins = insList[i];
        if (ins.j !== undefined) {
          const jIdx = _findInsOff(insList, ins.j, isSorted);
          if (jIdx === undefined) throw _internalErr(`Bad jump target @${ins.j} in ${fn.name}`);
          ins._jIdx = jIdx;
          if (loopRanges !== null && jIdx <= i) loopRanges.push([jIdx, i]);
        }
        const op = ins._op;
        if (!ins.sw && (op === "SwitchOnSmiNoFeedback" || op === "SwitchOnGeneratorState")) {
          const isGen = op === "SwitchOnGeneratorState";
          const startIdx = ins.a[isGen ? 1 : 0]?.[1];
          const tableSize = ins.a[isGen ? 2 : 1]?.[1];
          const caseBase = isGen ? 0 : (ins.a[2]?.[1] ?? 0);
          const prefix = ins.op !== op ? 1 : 0;
          const sw = [];
          for (let k = 0; k < tableSize; k++) {
            const entry = cp[startIdx + k];
            if (entry && entry.t === "smi") sw.push([caseBase + k, ins.o + prefix + entry.v]);
          }
          ins.sw = sw;
        }
        if (ins.sw) {
          const swMap = new Map();
          for (let k = 0; k < ins.sw.length; k++) {
            const tIdx = _findInsOff(insList, ins.sw[k][1], isSorted);
            if (tIdx === undefined) throw _internalErr(`Bad switch target @${ins.sw[k][1]} in ${fn.name}`);
            swMap.set(ins.sw[k][0], tIdx);
            if (loopRanges !== null && tIdx <= i) loopRanges.push([tIdx, i]);
          }
          ins._swMap = swMap;
        }
      }
    }

    const handlers = fn.handlers || [];
    for (let i = 0; i < handlers.length; i++) {
      handlers[i]._handlerIp = _findInsOff(insList, handlers[i].handler, isSorted);
    }

    const cpLen = cp.length;
    const cpCache = new Array(cpLen);
    for (let i = 0; i < cpLen; i++) {
      const c = cp[i];
      if (c === null || c === undefined) { cpCache[i] = undefined; continue; }
      switch (c.t) {
        case "smi":
        case "num":
        case "str":
        case "bool":
          cpCache[i] = c.v;
          break;
        case "nan":
          cpCache[i] = NaN;
          break;
        case "inf":
          cpCache[i] = c.neg ? -Infinity : Infinity;
          break;
        case "undef":
          cpCache[i] = undefined;
          break;
        case "null":
          cpCache[i] = null;
          break;
        case "hole":
        case "uninit":
          cpCache[i] = HOLE;
          break;
        case "ro": {
          try {
            const rv = this.resolveRo(c.c, c.o);
            cpCache[i] = (rv === null || (typeof rv !== "object" && typeof rv !== "function")) ? rv : NOT_CACHED;
          } catch {
            cpCache[i] = NOT_CACHED;
          }
          break;
        }
        case "root":
          cpCache[i] = this._resolveRootConst(c.name);
          break;
        default:
          cpCache[i] = NOT_CACHED;
      }
    }

    let loopBlockIps = null;
    if (loopRanges !== null && loopRanges.length > 0) {
      for (let i = 0; i < insLen; i++) {
        if (insList[i]._op !== "CreateBlockContext") continue;
        for (let r = 0; r < loopRanges.length; r++) {
          if (i >= loopRanges[r][0] && i <= loopRanges[r][1]) {
            if (loopBlockIps === null) loopBlockIps = new Set();
            loopBlockIps.add(i);
            break;
          }
        }
      }
    }
    fn._insSorted = isSorted;
    fn._zeroIp = (insLen > 0 && insList[0].o === 0) ? 0 : _findInsOff(insList, 0, isSorted);
    fn._cpCache = cpCache;
    fn._isAsync = isAsync;
    fn._usesArgs = usesArgs;
    fn._arity = arity;
    fn._maxOwnCtxSlot = maxOwnCtxSlot;
    fn._childSfis = childSfis;
    fn._loopBlockIps = loopBlockIps;
    fn._hits = 0;
    fn._allocs = 0;
    fn._jit = null;
    fn._jitFactory = null;
    fn._modDirect = null;
    fn._modDirectCtx = null;
    fn._modDirectUsed = false;
    fn._usesNt = false;
    fn._noJit = false;
    fn._jitThresh = (isAsync || insLen >= JIT_LARGE_INS) ? 1 : JIT_THRESHOLD;
    fn._prepared = true;
  }

  _blockCtxSize(mod, fn) {
    if (fn._blockCtxLen !== undefined) return fn._blockCtxLen;
    let maxSlot = fn._maxOwnCtxSlot || 0;
    const visited = new Set([fn.id]);
    const walk = (cur) => {
      const kids = cur._childSfis;
      if (!kids) return;
      for (let i = 0; i < kids.length; i++) {
        const kidId = kids[i];
        if (visited.has(kidId)) continue;
        visited.add(kidId);
        const kfn = mod.fnMap?.get(kidId);
        if (!kfn) continue;
        if (!kfn._prepared && kfn.ins) this.prepareFn(kfn, mod.ir.layout);
        if ((kfn._maxOwnCtxSlot || 0) > maxSlot) maxSlot = kfn._maxOwnCtxSlot;
        walk(kfn);
      }
    };
    walk(fn);
    const sz = Math.max(8, maxSlot + 2);
    fn._blockCtxLen = sz;
    return sz;
  }

  createClosure(mod, sfiId, outerCtx) {
    const fn = mod.fnMap.get(sfiId);
    if (!fn) throw new Error(`Missing SFI #${sfiId} in ${mod.path}`);
    if (!fn._prepared) this.prepareFn(fn, mod.ir.layout);
    const isTopSingleton = Boolean(
      fn.name && (
        outerCtx === mod.modCtx
        || (mod._inTopInit && outerCtx && outerCtx.isTopBlock === true)
      )
    );
    if (fn._jitFactory === null && !fn._jit && !fn._noJit && this.eagerJit && !this._jitDisabled) {
      this.compileFn(mod, fn, isTopSingleton ? outerCtx : null);
    }
    if (fn._modDirect !== null && outerCtx === fn._modDirectCtx) {
      if (!fn._modDirectUsed) {
        fn._modDirectUsed = true;
        return fn._modDirect;
      }
    }
    const vm = this;
    const jf = fn._jitFactory;
    if (jf !== null) return jf(outerCtx);
    fn._allocs++;
    const arity = fn._arity;
    const usesArgs = fn._usesArgs;
    if (fn._isAsync) {
      const wrapped = function () {
        const j = fn._jit;
        if (j !== null) {
          return usesArgs
            ? j.call(this, outerCtx, wrapped, _argsToArray(arguments))
            : _callJit(j, this, outerCtx, wrapped, arity, arguments);
        }
        return vm._runWarmAsync(mod, fn, this, arguments, outerCtx, wrapped, new.target);
      };
      if (arity > 0) Object.defineProperty(wrapped, "length", { value: arity, configurable: true });
      if (fn.name) Object.defineProperty(wrapped, "name", { value: fn.name, configurable: true });
      return wrapped;
    }
    const wrapped = function () {
      if (new.target) return vm._runCtor(mod, fn, this, arguments, outerCtx, wrapped, new.target);
      const j = fn._jit;
      if (j !== null) {
        if (fn._usesNt) {
          return usesArgs
            ? j.call(this, outerCtx, wrapped, undefined, _argsToArray(arguments))
            : _callJitNt(j, this, outerCtx, wrapped, undefined, arity, arguments);
        }
        return usesArgs
          ? j.call(this, outerCtx, wrapped, _argsToArray(arguments))
          : _callJit(j, this, outerCtx, wrapped, arity, arguments);
      }
      return vm._runWarm(mod, fn, this, arguments, outerCtx, wrapped);
    };
    if (arity > 0) Object.defineProperty(wrapped, "length", { value: arity, configurable: true });
    if (fn.name) Object.defineProperty(wrapped, "name", { value: fn.name, configurable: true });
    return wrapped;
  }

  runAsync(mod, fn, thisArg, args, outerCtx, closureFn, newTarget) {
    const r = new Array(fn.regs + 4).fill(undefined);
    const state = {
      r,
      ctx: outerCtx,
      resumePc: 0,
      resolve: null,
      reject: null,
      promise: null,
      resumeMode: 0,
      resumeVal: undefined,
    };
    state.promise = new Promise((res, rej) => {
      state.resolve = res;
      state.reject = rej;
    });
    const step = (pc, mode, val) => {
      state.resumeMode = mode;
      state.resumeVal = val;
      try {
        const res = this.runBytecode(mod, fn, thisArg, args, state.ctx, closureFn, pc, state, 3, newTarget);
        if (res && res.__asyncAwait) {
          Promise.resolve(res.awaited).then(
            (v) => step(res.resumePc, 0, v),
            (e) => step(res.resumePc, 2, e),
          );
        }
      } catch (err) {
        state.reject(err);
      }
    };
    step(0, 0, undefined);
    return state.promise;
  }

  defineClass(mod, cp, args) {
    const bp = args[0];
    const ctor = args[1];
    const superClass = args[2];
    if (superClass !== HOLE && superClass !== null && superClass !== undefined) {
      Object.setPrototypeOf(ctor.prototype, superClass.prototype);
      Object.setPrototypeOf(ctor, superClass);
    }
    const applyDescArray = (descObj, target, isCtor) => {
      if (!descObj || !descObj.slots) return;
      const slots = descObj.slots;
      const sm = new Map(slots.map((s) => [s.i, s.v]));
      const maxI = Math.max(...slots.map((s) => s.i));
      for (let i = 3; i <= maxI; i += 3) {
        const kNode = sm.get(i);
        const vNode = sm.get(i + 1);
        if (!kNode || !vNode) continue;
        const key = this.materializeConst(kNode);
        if (typeof key !== "string" && typeof key !== "symbol") continue;
        if (isCtor ? (key === "length" || key === "name" || key === "prototype") : key === "constructor") continue;
        let details = 0, argIdx = -1, accObj = null;
        if (vNode.t === "smis" && vNode.v.length >= 2) {
          details = vNode.v[0];
          argIdx = vNode.v[1];
        } else if (vNode.t === "smi") {
          details = vNode.v;
          const v2 = sm.get(i + 2);
          if (v2 && v2.t === "smi") argIdx = v2.v;
          else if (v2 && (v2.t === "obj" || v2.t === "arr_bp")) accObj = v2;
        }
        const kind = details & 1; // V8 PropertyKind: 0 = kData, 1 = kAccessor
        if (kind === 0 && argIdx >= 0 && argIdx < args.length) {
          Object.defineProperty(target, key, {
            value: args[argIdx],
            writable: true,
            enumerable: false,
            configurable: true,
          });
        } else if (kind === 1) {
          let getter = undefined, setter = undefined;
          if (accObj && accObj.t === "arr_bp" && Array.isArray(accObj.v)) {
            // AccessorPair (3-slot obj [map, getter_smi, setter]) mis-parsed as arr_bp of len=getter_smi, v[0]=setter!
            const gIdx = accObj.v.length;
            if (gIdx >= 0 && gIdx < args.length) getter = args[gIdx];
            const sNode = accObj.v[0];
            if (sNode?.t === "smi" && sNode.v >= 0 && sNode.v < args.length) setter = args[sNode.v];
          } else if (accObj && accObj.slots) {
            const gSlot = accObj.slots.find((s) => s.i === 1)?.v;
            const sSlot = accObj.slots.find((s) => s.i === 2)?.v;
            if (gSlot?.t === "smis" && gSlot.v.length >= 1) {
              const gIdx = gSlot.v[0], sIdx = gSlot.v[1];
              if (typeof gIdx === "number" && gIdx >= 0 && gIdx < args.length) getter = args[gIdx];
              if (typeof sIdx === "number" && sIdx >= 0 && sIdx < args.length) setter = args[sIdx];
            } else {
              if (gSlot?.t === "smi" && gSlot.v >= 0 && gSlot.v < args.length) getter = args[gSlot.v];
              if (sSlot?.t === "smi" && sSlot.v >= 0 && sSlot.v < args.length) setter = args[sSlot.v];
            }
          } else if (argIdx >= 0 && argIdx < args.length) {
            getter = args[argIdx];
          }
          Object.defineProperty(target, key, {
            get: getter,
            set: setter,
            enumerable: false,
            configurable: true,
          });
        }
      }
    };
    const bpElems = bp?.v || [];
    if (bpElems[0]) applyDescArray(bpElems[0], ctor, true);
    if (bpElems[3]) applyDescArray(bpElems[3], ctor.prototype, false);
    return ctor;
  }

  runBytecode(mod, fn, thisArg, args, outerCtx, closureFn, startPc = 0, genState = null, genPhase = 0, newTarget = undefined) {
    const insList = fn.ins;
    const cp = fn.cp;
    const handlers = fn.handlers || [];
    const layout = mod.ir.layout;
    const firstParam = layout.first_param;
    const ctxIdx = layout.context_index;
    const cloIdx = layout.closure_index;

    if (!fn._prepared) this.prepareFn(fn, layout);
    const cpCache = fn._cpCache;

    const r = genState ? genState.r : new Array(fn.regs + 4).fill(undefined);
    let ctx = outerCtx;
    let acc = undefined;
    let pendingMsg = HOLE;

    if (startPc === 0 && fn.incoming_reg && fn.incoming_reg < 0 && genPhase === 0) {
      const regIdx = layout.reg_file_start - fn.incoming_reg;
      if (regIdx >= 0 && regIdx < r.length) {
        r[regIdx] = newTarget;
      }
    }

    let ip = startPc === 0 ? fn._zeroIp : _findInsOff(insList, startPc, fn._insSorted !== false);
    if (ip === undefined) throw _internalErr(`Bad startPc ${startPc} in ${mod.path}::${fn.name}`);

    const chunkSize = this.onLoopBudget ? 100000 : 500000;
    let stepBudget = chunkSize;
    let totalSteps = 0;
    let loopState = null;

    while (true) {
      try {
        while (ip < insList.length) {
          const ins = insList[ip];
          if (--stepBudget <= 0) {
            const res = this._checkLoop(mod, fn, totalSteps, chunkSize, ins.o, loopState, acc);
            totalSteps = res[0];
            loopState = res[1];
            stepBudget = res[2];
          }
          const op = ins._op;
          const a = ins.a;
          ip++;

          switch (op) {
            case "LdaZero": acc = 0; break;
            case "LdaSmi": acc = a[0][1]; break;
            case "LdaUndefined": acc = undefined; break;
            case "LdaNull": acc = null; break;
            case "LdaTrue": acc = true; break;
            case "LdaFalse": acc = false; break;
            case "LdaTheHole": acc = HOLE; break;
            case "LdaConstant": acc = (cpCache[a[0][1]] === NOT_CACHED ? this.materializeConst(cp[a[0][1]]) : cpCache[a[0][1]]); break;
            case "Ldar": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args); break;
            case "Star": (((a[0][1]) >= 0) ? (r[a[0][1]] = (acc)) : ((a[0][1]) === ctxIdx ? (ctx = (acc)) : _writeRegNonCtx(r, a[0][1], (acc), firstParam, args))); break;
            case "Star0": r[0] = acc; break;
            case "Star1": r[1] = acc; break;
            case "Star2": r[2] = acc; break;
            case "Star3": r[3] = acc; break;
            case "Star4": r[4] = acc; break;
            case "Star5": r[5] = acc; break;
            case "Star6": r[6] = acc; break;
            case "Star7": r[7] = acc; break;
            case "Star8": r[8] = acc; break;
            case "Star9": r[9] = acc; break;
            case "Star10": r[10] = acc; break;
            case "Star11": r[11] = acc; break;
            case "Star12": r[12] = acc; break;
            case "Star13": r[13] = acc; break;
            case "Star14": r[14] = acc; break;
            case "Star15": r[15] = acc; break;
            case "Mov": (((a[1][1]) >= 0) ? (r[a[1][1]] = (_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args))) : ((a[1][1]) === ctxIdx ? (ctx = (_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args))) : _writeRegNonCtx(r, a[1][1], (_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)), firstParam, args))); break;

            case "LdaGlobal":
            case "LdaGlobalInsideTypeof":
              acc = this.getGlobal((cpCache[a[0][1]] === NOT_CACHED ? this.materializeConst(cp[a[0][1]]) : cpCache[a[0][1]]));
              break;
            case "StaGlobal":
              this.setGlobal((cpCache[a[0][1]] === NOT_CACHED ? this.materializeConst(cp[a[0][1]]) : cpCache[a[0][1]]), acc);
              break;

            case "PushContext":
              (((a[0][1]) >= 0) ? (r[a[0][1]] = (ctx)) : ((a[0][1]) === ctxIdx ? (ctx = (ctx)) : _writeRegNonCtx(r, a[0][1], (ctx), firstParam, args)));
              ctx = acc;
              break;
            case "PopContext":
              ctx = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              break;
            case "CreateFunctionContext":
              acc = { parent: ctx, slots: new Array(a[1][1] + 8).fill(HOLE) };
              break;
            case "CreateBlockContext":
              acc = { parent: ctx, slots: new Array(this._blockCtxSize(mod, fn)).fill(HOLE) };
              if (fn === mod.topFn && (!fn._loopBlockIps || !fn._loopBlockIps.has(ip - 1)) && (ctx === mod.modCtx || ctx?.isTopBlock === true)) {
                acc.isTopBlock = true;
              }
              break;
            case "CreateCatchContext": {
              const exc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              acc = { parent: ctx, slots: [HOLE, HOLE, exc, HOLE, HOLE, HOLE, HOLE, HOLE] };
              break;
            }
            case "LdaCurrentContextSlot":
            case "LdaImmutableCurrentContextSlot":
              acc = ctx.slots[a[0][1]];
              break;
            case "StaCurrentContextSlot":
              ctx.slots[a[0][1]] = acc;
              break;
            case "LdaContextSlot":
            case "LdaImmutableContextSlot":
              acc = _walkCtx(_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), a[2][1]).slots[a[1][1]];
              break;
            case "StaContextSlot":
              _walkCtx(_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), a[2][1]).slots[a[1][1]] = acc;
              break;

            case "LdaModuleVariable": {
              const box = mod.cells.get(a[0][1]);
              acc = box ? box.v : undefined;
              break;
            }
            case "StaModuleVariable": {
              const cellIdx = a[0][1];
              let box = mod.cells.get(cellIdx);
              if (!box) { box = { v: HOLE }; mod.cells.set(cellIdx, box); }
              box.v = acc;
              break;
            }

            case "GetNamedProperty":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[(cpCache[a[1][1]] === NOT_CACHED ? this.materializeConst(cp[a[1][1]]) : cpCache[a[1][1]])];
              break;
            case "GetKeyedProperty":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[acc];
              break;
            case "SetNamedProperty":
              _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[(cpCache[a[1][1]] === NOT_CACHED ? this.materializeConst(cp[a[1][1]]) : cpCache[a[1][1]])] = acc;
              break;
            case "DefineNamedOwnProperty":
              _defineOwn(_readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), (cpCache[a[1][1]] === NOT_CACHED ? this.materializeConst(cp[a[1][1]]) : cpCache[a[1][1]]), acc);
              break;
            case "SetKeyedProperty":
            case "StaInArrayLiteral":
              _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)] = acc;
              break;
            case "DefineKeyedOwnProperty":
            case "DefineKeyedOwnPropertyInLiteral":
              _defineOwn(
                _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args),
                _readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args),
                acc,
              );
              break;
            case "DeletePropertyStrict":
              acc = delete _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[acc];
              break;

            case "CreateEmptyObjectLiteral": acc = {}; break;
            case "CreateEmptyArrayLiteral": acc = []; break;
            case "CreateObjectLiteral": acc = this.materializeObjBp(cp[a[0][1]]); break;
            case "CreateArrayLiteral": acc = this.materializeArrBp(cp[a[0][1]]); break;
            case "CreateRegExpLiteral": {
              const pat = (cpCache[a[0][1]] === NOT_CACHED ? this.materializeConst(cp[a[0][1]]) : cpCache[a[0][1]]);
              acc = new RegExp(pat, _regexFlags(a[2][1]));
              break;
            }
            case "CreateClosure":
              acc = this.createClosure(mod, cp[a[0][1]].id, ctx);
              break;
            case "CloneObject": {
              const src = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              acc = { ...src };
              break;
            }
            case "CreateArrayFromIterable":
              acc = Array.from(acc);
              break;
            case "CreateRestParameter":
              acc = args.slice(Math.max(0, fn.params - 1));
              break;
            case "CreateUnmappedArguments":
              acc = Array.from(args);
              break;

            case "CallProperty0":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              break;
            case "CallProperty1":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), _readReg(r, a[2][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              break;
            case "CallProperty2":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), _readReg(r, a[2][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), _readReg(r, a[3][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              break;
            case "CallProperty":
            case "CallAnyReceiver": {
              const fnVal = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const first = a[1][1], count = a[1][2];
              const recv = _readReg(r, first, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const callArgs = [];
              for (let k = 1; k < count; k++) callArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              acc = fnVal.apply(recv, callArgs);
              break;
            }
            case "CallUndefinedReceiver0":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(undefined);
              break;
            case "CallUndefinedReceiver1":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(undefined, _readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              break;
            case "CallUndefinedReceiver2":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args).call(undefined, _readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args), _readReg(r, a[2][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              break;
            case "CallUndefinedReceiver": {
              const fnVal = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const first = a[1][1], count = a[1][2];
              const callArgs = [];
              for (let k = 0; k < count; k++) callArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              acc = fnVal.apply(undefined, callArgs);
              break;
            }
            case "CallWithSpread": {
              const fnVal = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const first = a[1][1], count = a[1][2];
              const recv = _readReg(r, first, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const callArgs = [];
              for (let k = 1; k < count - 1; k++) callArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              const spread = _readReg(r, first + count - 1, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              callArgs.push(...spread);
              acc = fnVal.apply(recv, callArgs);
              break;
            }
            case "Construct": {
              const ctor = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const first = a[1][1], count = a[1][2];
              const callArgs = [];
              for (let k = 0; k < count; k++) callArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              const nt = typeof acc === "function" ? acc : ctor;
              acc = Reflect.construct(ctor, callArgs, nt);
              break;
            }
            case "ConstructForwardAllArgs": {
              const ctor = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const nt = typeof acc === "function" ? acc : ctor;
              acc = Reflect.construct(ctor, args, nt);
              break;
            }
            case "FindNonDefaultConstructorOrConstruct": {
              const thisFn = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const nt = _readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const superCtor = Object.getPrototypeOf(thisFn);
              const inst = Reflect.construct(superCtor, args, nt || thisFn);
              (((a[2][1]) >= 0) ? (r[a[2][1]] = (true)) : ((a[2][1]) === ctxIdx ? (ctx = (true)) : _writeRegNonCtx(r, a[2][1], (true), firstParam, args)));
              (((a[2][1] + 1) >= 0) ? (r[a[2][1] + 1] = (inst)) : ((a[2][1] + 1) === ctxIdx ? (ctx = (inst)) : _writeRegNonCtx(r, a[2][1] + 1, (inst), firstParam, args)));
              break;
            }
            case "ThrowIfNotSuperConstructor":
              if (typeof _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) !== "function") throw new TypeError("Super constructor is not a constructor");
              break;

            case "Add": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) + acc; break;
            case "Sub": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) - acc; break;
            case "Mul": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) * acc; break;
            case "Div": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) / acc; break;
            case "Mod": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) % acc; break;
            case "AddSmi": acc = acc + a[0][1]; break;
            case "SubSmi": acc = acc - a[0][1]; break;
            case "MulSmi": acc = acc * a[0][1]; break;
            case "DivSmi": acc = acc / a[0][1]; break;
            case "ModSmi": acc = acc % a[0][1]; break;
            case "Exp": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) ** acc; break;
            case "ExpSmi": acc = acc ** a[0][1]; break;
            case "Inc": acc = typeof acc === "bigint" ? acc + 1n : Number(acc) + 1; break;
            case "Dec": acc = typeof acc === "bigint" ? acc - 1n : Number(acc) - 1; break;
            case "Negate": acc = -acc; break;
            case "BitwiseNot": acc = ~acc; break;
            case "BitwiseAnd": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) & acc; break;
            case "BitwiseOr": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) | acc; break;
            case "BitwiseXor": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) ^ acc; break;
            case "ShiftLeft": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) << acc; break;
            case "ShiftRight": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) >> acc; break;
            case "ShiftRightLogical": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) >>> acc; break;
            case "BitwiseAndSmi": acc = acc & a[0][1]; break;
            case "BitwiseOrSmi": acc = acc | a[0][1]; break;
            case "BitwiseXorSmi": acc = acc ^ a[0][1]; break;
            case "ShiftLeftSmi": acc = acc << a[0][1]; break;
            case "ShiftRightSmi": acc = acc >> a[0][1]; break;
            case "ShiftRightLogicalSmi": acc = acc >>> a[0][1]; break;

            case "ToBoolean": acc = Boolean(acc); break;
            case "ToBooleanLogicalNot":
            case "LogicalNot": acc = !acc; break;
            case "ToNumber":
            case "ToNumeric": acc = Number(acc); break;
            case "ToString": acc = String(acc); break;
            case "ToName": acc = typeof acc === "symbol" ? acc : String(acc); break;
            case "ToObject": {
              if (acc == null) throw new TypeError("Cannot convert undefined or null to object");
              (((a[0][1]) >= 0) ? (r[a[0][1]] = (Object(acc))) : ((a[0][1]) === ctxIdx ? (ctx = (Object(acc))) : _writeRegNonCtx(r, a[0][1], (Object(acc)), firstParam, args)));
              break;
            }
            case "TypeOf": acc = typeof acc; break;
            case "TestTypeOf": acc = typeof acc === TYPEOF_KINDS[a[0][1]]; break;
            case "TestEqual": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) == acc; break;
            case "TestEqualStrict": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) === acc; break;
            case "TestLessThan": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) < acc; break;
            case "TestGreaterThan": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) > acc; break;
            case "TestLessThanOrEqual": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) <= acc; break;
            case "TestGreaterThanOrEqual": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) >= acc; break;
            case "TestReferenceEqual": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) === acc; break;
            case "TestUndetectable": acc = acc === null || acc === undefined; break;
            case "TestUndefined": acc = acc === undefined; break;
            case "TestNull": acc = acc === null; break;
            case "TestIn": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) in acc; break;
            case "TestInstanceOf": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) instanceof acc; break;

            case "Jump":
            case "JumpLoop":
            case "JumpConstant":
              ip = ins._jIdx;
              break;
            case "JumpIfTrue":
            case "JumpIfTrueConstant":
              if (acc === true) ip = ins._jIdx;
              break;
            case "JumpIfFalse":
            case "JumpIfFalseConstant":
              if (acc === false) ip = ins._jIdx;
              break;
            case "JumpIfToBooleanTrue":
            case "JumpIfToBooleanTrueConstant":
              if (acc) ip = ins._jIdx;
              break;
            case "JumpIfToBooleanFalse":
            case "JumpIfToBooleanFalseConstant":
              if (!acc) ip = ins._jIdx;
              break;
            case "JumpIfUndefined":
            case "JumpIfUndefinedConstant":
              if (acc === undefined) ip = ins._jIdx;
              break;
            case "JumpIfNotUndefined":
            case "JumpIfNotUndefinedConstant":
              if (acc !== undefined) ip = ins._jIdx;
              break;
            case "JumpIfNull":
            case "JumpIfNullConstant":
              if (acc === null) ip = ins._jIdx;
              break;
            case "JumpIfNotNull":
            case "JumpIfNotNullConstant":
              if (acc !== null) ip = ins._jIdx;
              break;
            case "JumpIfUndefinedOrNull":
            case "JumpIfUndefinedOrNullConstant":
              if (acc === undefined || acc === null) ip = ins._jIdx;
              break;
            case "JumpIfJSReceiver":
            case "JumpIfJSReceiverConstant":
              if (acc !== null && (typeof acc === "object" || typeof acc === "function")) ip = ins._jIdx;
              break;
            case "SwitchOnSmiNoFeedback": {
              if (ins._swMap && typeof acc === "number") {
                const target = ins._swMap.get(acc);
                if (target !== undefined) ip = target;
              }
              break;
            }

            case "GetIterator":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[Symbol.iterator]();
              break;
            case "ForInEnumerate": {
              const obj = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const keys = [];
              if (obj != null) for (const k in obj) keys.push(k);
              acc = keys;
              break;
            }
            case "ForInPrepare": {
              const keys = Array.isArray(acc) ? acc : [];
              const dst = a[0][1];
              (((dst) >= 0) ? (r[dst] = (keys)) : ((dst) === ctxIdx ? (ctx = (keys)) : _writeRegNonCtx(r, dst, (keys), firstParam, args)));
              (((dst + 1) >= 0) ? (r[dst + 1] = (keys)) : ((dst + 1) === ctxIdx ? (ctx = (keys)) : _writeRegNonCtx(r, dst + 1, (keys), firstParam, args)));
              (((dst + 2) >= 0) ? (r[dst + 2] = (keys.length)) : ((dst + 2) === ctxIdx ? (ctx = (keys.length)) : _writeRegNonCtx(r, dst + 2, (keys.length), firstParam, args)));
              break;
            }
            case "ForInContinue":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) < _readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              break;
            case "ForInNext": {
              const _fiObj = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const _fiKey = _readReg(r, a[2][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)];
              acc = (_fiObj != null && _fiKey !== undefined && ((typeof _fiObj === "object" || typeof _fiObj === "function") ? (_fiKey in _fiObj) : (_fiKey in Object(_fiObj)))) ? _fiKey : undefined;
              break;
            }
            case "ForInStep":
              acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) + 1;
              break;

            case "Throw":
            case "ReThrow":
              throw acc;
            case "ThrowReferenceErrorIfHole":
              if (acc === HOLE) throw new ReferenceError(`${(cpCache[a[0][1]] === NOT_CACHED ? this.materializeConst(cp[a[0][1]]) : cpCache[a[0][1]])} is not defined / TDZ`);
              break;
            case "SetPendingMessage": {
              const prev = pendingMsg;
              pendingMsg = acc;
              acc = prev;
              break;
            }

            case "SwitchOnGeneratorState":
              break;
            case "SuspendGenerator": {
              const nextPc = insList[ip].o;
              if (genPhase === 1) {
                genState.ctx = ctx;
                genState.resumePc = nextPc;
                return undefined;
              }
              if (genPhase === 3) {
                genState.ctx = ctx;
                return { __asyncAwait: true, awaited: genState._lastAwaited, resumePc: nextPc };
              }
              break;
            }
            case "ResumeGenerator":
              acc = genPhase === 3 ? genState.resumeVal : undefined;
              break;

            case "CallRuntime": {
              const rtName = a[0][2];
              const first = a[1][1], count = a[1][2];
              const rtArgs = [];
              for (let k = 0; k < count; k++) rtArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              if (rtName === "DeclareModuleExports") {
                const decls = rtArgs[0];
                if (Array.isArray(decls)) {
                  let k = 0;
                  while (k < decls.length) {
                    const item = decls[k];
                    if (item && typeof item === "object" && item.t === "sfi") {
                      // [sfi, feedback_slot, cell_idx]
                      const cellIdx = decls[k + 2];
                      const clo = this.createClosure(mod, item.id, ctx);
                      let box = mod.cells.get(cellIdx);
                      if (!box) { box = { v: HOLE }; mod.cells.set(cellIdx, box); }
                      box.v = clo;
                      k += 3;
                    } else if (typeof item === "number") {
                      // var-declared module export: initialized to undefined during instantiation!
                      let box = mod.cells.get(item);
                      if (!box) { box = { v: undefined }; mod.cells.set(item, box); }
                      else if (box.v === HOLE) box.v = undefined;
                      k += 1;
                    } else {
                      k += 1;
                    }
                  }
                }
                acc = undefined;
              } else {
                acc = this._callRuntime(mod, cp, rtName, rtArgs);
              }
              break;
            }
            case "CallJSRuntime": {
              const jsRtIdx = a[0][1];
              const first = a[1][1], count = a[1][2];
              const jArgs = [];
              for (let k = 0; k < count; k++) jArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              acc = this._callJSRuntime(jsRtIdx, jArgs);
              break;
            }
            case "InvokeIntrinsic": {
              const intr = ins._intr;
              const first = a[1][1], count = a[1][2];
              const iArgs = [];
              for (let k = 0; k < count; k++) iArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              if (intr === "CreateJSGeneratorObject") {
                acc = { __gen: true };
              } else if (intr === "GeneratorGetResumeMode") {
                acc = genPhase === 3 ? genState.resumeMode : 0;
              } else if (intr === "AsyncFunctionEnter") {
                acc = { __asyncObj: true };
              } else if (intr === "AsyncFunctionAwaitUncaught" || intr === "AsyncFunctionAwaitCaught") {
                genState._lastAwaited = iArgs[1];
                acc = genState.promise;
              } else if (intr === "AsyncFunctionResolve") {
                genState.resolve(iArgs[1]);
                acc = genState.promise;
              } else if (intr === "AsyncFunctionReject") {
                genState.reject(iArgs[1]);
                acc = genState.promise;
              } else if (intr === "CopyDataProperties") {
                acc = this._copyData(iArgs[0], iArgs[1]);
              } else if (intr === "CopyDataPropertiesWithExcludedPropertiesOnStack") {
                acc = this._copyDataExcl(iArgs[0], iArgs.slice(1));
              } else {
                throw _internalErr(`Unhandled InvokeIntrinsic: ${intr}`);
              }
              break;
            }

            case "Return":
              return acc;

            default:
              throw _internalErr(`Unhandled opcode: ${op} at @${ins.o} in ${mod.path}::${fn.name}`);
          }
        }
        return acc;
      } catch (err) {
        if (err && (err.__vmInternal || err.isInfiniteLoop)) throw err;
        const curOff = insList[ip - 1]?.o ?? -1;
        let best = null;
        for (const h of handlers) {
          if (curOff >= h.start && curOff < h.end) {
            if (!best || (h.end - h.start) < (best.end - best.start)) best = h;
          }
        }
        if (!best) throw err;
        acc = err;
        if (best.data >= 0 && best.data < r.length && r[best.data] && typeof r[best.data] === "object" && "slots" in r[best.data]) {
          ctx = r[best.data];
        }
        ip = best._handlerIp;
      }
    }
  }

  _runCtor(mod, fn, thisArg, argObj, outerCtx, closureFn, newTarget) {
    let j = fn._jit;
    if (j === null && !fn._noJit && !this._jitDisabled && ++fn._hits >= fn._jitThresh) {
      j = this.compileFn(mod, fn);
    }
    if (j !== null) {
      if (fn._usesNt) {
        return fn._usesArgs
          ? j.call(thisArg, outerCtx, closureFn, newTarget, _argsToArray(argObj))
          : _callJitNt(j, thisArg, outerCtx, closureFn, newTarget, fn._arity, argObj);
      }
      return fn._usesArgs
        ? j.call(thisArg, outerCtx, closureFn, _argsToArray(argObj))
        : _callJit(j, thisArg, outerCtx, closureFn, fn._arity, argObj);
    }
    return this.runBytecode(mod, fn, thisArg, _argsToArray(argObj), outerCtx, closureFn, 0, null, 0, newTarget);
  }

  _runWarm(mod, fn, thisArg, argObj, outerCtx, closureFn) {
    if (!fn._noJit && !this._jitDisabled && ++fn._hits >= fn._jitThresh) {
      const jit = this.compileFn(mod, fn);
      if (jit) {
        if (fn._usesNt) {
          return fn._usesArgs
            ? jit.call(thisArg, outerCtx, closureFn, undefined, _argsToArray(argObj))
            : _callJitNt(jit, thisArg, outerCtx, closureFn, undefined, fn._arity, argObj);
        }
        return fn._usesArgs
          ? jit.call(thisArg, outerCtx, closureFn, _argsToArray(argObj))
          : _callJit(jit, thisArg, outerCtx, closureFn, fn._arity, argObj);
      }
    }
    return this.runBytecode(mod, fn, thisArg, _argsToArray(argObj), outerCtx, closureFn, 0, null, 0, undefined);
  }

  _runWarmAsync(mod, fn, thisArg, argObj, outerCtx, closureFn, newTarget) {
    if (!fn._noJit && !this._jitDisabled && ++fn._hits >= fn._jitThresh) {
      const jit = this.compileFn(mod, fn);
      if (jit) {
        return fn._usesArgs
          ? jit.call(thisArg, outerCtx, closureFn, _argsToArray(argObj))
          : _callJit(jit, thisArg, outerCtx, closureFn, fn._arity, argObj);
      }
    }
    return this.runAsync(mod, fn, thisArg, _argsToArray(argObj), outerCtx, closureFn, newTarget);
  }

  _checkLoop(mod, fn, totalSteps, chunkSize, off, loopState, acc) {
    const nextTotal = totalSteps + chunkSize;
    const insIdx = fn.ins ? _findInsOff(fn.ins, off, fn._insSorted !== false) : undefined;
    const ins = (insIdx !== undefined ? fn.ins[insIdx] : null) || { o: off, op: "JumpLoop" };
    if (this.onLoopBudget) {
      const grant = this.onLoopBudget(mod.path, fn.name, nextTotal, ins, loopState);
      if (grant && grant.ok) return [nextTotal, grant.state, grant.next || chunkSize];
      throw _internalErr(grant?.reason || `Infinite loop guard in ${mod.path}::${fn.name} @${off} (${ins.op}) acc=${String(acc)?.slice(0, 40)}`, { isInfiniteLoop: true });
    }
    throw _internalErr(`Infinite loop guard in ${mod.path}::${fn.name} @${off} (${ins.op}) acc=${String(acc)?.slice(0, 40)}`, { isInfiniteLoop: true });
  }

  _ldMod(mod, cellIdx) {
    const box = mod.cells.get(cellIdx);
    return box ? box.v : undefined;
  }

  _stMod(mod, cellIdx, val) {
    let box = mod.cells.get(cellIdx);
    if (!box) { box = { v: HOLE }; mod.cells.set(cellIdx, box); }
    box.v = val;
  }

  _callSpread(fnVal, recv, headArgs, spread) {
    headArgs.push(...spread);
    return fnVal.apply(recv, headArgs);
  }

  _callRuntime(mod, cp, rtName, rtArgs) {
    if (rtName === "DefineClass") return this.defineClass(mod, cp, rtArgs);
    if (rtName === "ThrowIteratorResultNotAnObject") throw new TypeError("Iterator result is not an object");
    if (rtName === "NewTypeError") return new TypeError(String(rtArgs[0] ?? ""));
    if (rtName === "CreatePrivateNameSymbol" || rtName === "CreatePrivateBrandSymbol") return Symbol(String(rtArgs[0] ?? "private"));
    throw new Error(`Unhandled CallRuntime: ${rtName}`);
  }

  _callJSRuntime(jsRtIdx, jArgs) {
    if (jsRtIdx === 8) return Reflect.apply(jArgs[0], jArgs[1], jArgs[2]);
    if (jsRtIdx === 9) {
      return jArgs.length >= 3
        ? Reflect.construct(jArgs[0], jArgs[1], jArgs[2])
        : Reflect.construct(jArgs[0], jArgs[1]);
    }
    throw new Error(`Unhandled CallJSRuntime: ${jsRtIdx}`);
  }

  _copyData(dst, src) {
    if (src != null) Object.assign(dst, src);
    return dst;
  }

  _copyDataExcl(src, exclList) {
    const excluded = new Set(exclList.map((x) => (typeof x === "symbol" ? x : String(x))));
    const dst = {};
    if (src != null) {
      const obj = Object(src);
      for (const k of Object.keys(obj)) {
        if (!excluded.has(k)) dst[k] = obj[k];
      }
      const syms = Object.getOwnPropertySymbols(obj);
      for (let i = 0; i < syms.length; i++) {
        const s = syms[i];
        if (!excluded.has(s) && Object.prototype.propertyIsEnumerable.call(obj, s)) {
          dst[s] = obj[s];
        }
      }
    }
    return dst;
  }

  _defineOwn(obj, key, val) {
    _defineOwn(obj, key, val);
  }

  _compileLitVal(v, extra) {
    if (v === undefined) return "undefined";
    if (v === null) return "null";
    if (v === true) return "true";
    if (v === false) return "false";
    if (v === HOLE) return "_H";
    const t = typeof v;
    if (t === "number") {
      if (Number.isNaN(v)) return "NaN";
      if (v === Infinity) return "Infinity";
      if (v === -Infinity) return "(-Infinity)";
      if (Object.is(v, -0)) return "(-0)";
      return v < 0 ? `(${v})` : String(v);
    }
    if (t === "string") return JSON.stringify(v);
    if (t === "bigint") return v < 0n ? `(${v}n)` : `${v}n`;
    const idx = extra.length;
    extra.push(v);
    return `_k[${idx}]`;
  }

  _compileBpNode(c, mode, extra, depth = 0) {
    if (depth > 8) return null;
    if (c === null || c === undefined) return "undefined";
    if (mode === "obj_bp") {
      if (c.t !== "obj_bp") return null;
      const v = c.v || [];
      const items = [];
      for (let i = 2; i + 1 < v.length; i += 2) {
        let k;
        try { k = this.materializeConst(v[i]); } catch { return null; }
        if (typeof k !== "string" && typeof k !== "number") return null;
        const ks = String(k);
        if (ks === "__proto__") return null;
        const rawV = v[i + 1];
        const ve = (rawV && rawV.t === "arr_bp")
          ? this._compileBpNode(rawV, "arr_bp", extra, depth + 1)
          : this._compileBpNode(rawV, "val_obj", extra, depth + 1);
        if (ve === null) return null;
        items.push(`${IDENT_RE.test(ks) ? ks : JSON.stringify(ks)}:${ve}`);
      }
      return `{${items.join(",")}}`;
    }
    if (mode === "arr_bp") {
      if (c.t === "obj" && c.slots) {
        const sl2 = c.slots.find((s) => s.i === 2);
        if (sl2) return this._compileBpNode(sl2.v, "arr_elems", extra, depth + 1);
      }
      if (c.t === "arr_bp" && c.elems) return this._compileBpNode(c.elems, "arr_elems", extra, depth + 1);
      if (c.t === "arr_bp" && Array.isArray(c.v)) {
        if (c.v.length > 0 && (c.v[0]?.t === "fixed_arr" || c.v[0]?.t === "dbl_arr" || c.v[0]?.t === "arr")) {
          return this._compileBpNode(c.v[0], "arr_elems", extra, depth + 1);
        }
        return this._compileArrList(c.v, false, extra, depth + 1);
      }
      return this._compileBpNode(c, "arr_elems", extra, depth + 1);
    }
    if (mode === "arr_elems") {
      if (c.t === "arr_bp") return this._compileBpNode(c, "arr_bp", extra, depth + 1);
      if (c.t === "arr" || c.t === "fixed_arr" || c.t === "dbl_arr") return this._compileArrList(c.v, false, extra, depth + 1);
      if (c.t === "root" && (c.name === "EmptyArrayBoilerplateDescription" || c.name === "EmptyFixedArray")) return "[]";
      return null;
    }
    switch (c.t) {
      case "smi":
      case "num":
      case "str":
      case "bool":
        return this._compileLitVal(c.v, extra);
      case "nan": return "NaN";
      case "inf": return c.neg ? "(-Infinity)" : "Infinity";
      case "undef": return "undefined";
      case "null": return "null";
      case "hole":
      case "uninit":
        return mode === "val_obj" ? "undefined" : "_H";
      case "ro": {
        try {
          const rv = this.resolveRo(c.c, c.o);
          if (rv !== null && (typeof rv === "object" || typeof rv === "function")) return null;
          return this._compileLitVal(rv, extra);
        } catch { return null; }
      }
      case "obj_bp": return this._compileBpNode(c, "obj_bp", extra, depth + 1);
      case "arr_bp": return this._compileBpNode(c, "arr_bp", extra, depth + 1);
      case "obj":
        if (c.size === 24 && c.slots && c.slots.length >= 2) {
          const sl2 = c.slots.find((s) => s.i === 2);
          if (sl2) return this._compileBpNode(sl2.v, "arr_elems", extra, depth + 1);
        }
        return null;
      case "arr":
      case "fixed_arr":
      case "dbl_arr": return this._compileArrList(c.v, false, extra, depth + 1);
      case "root": {
        if (c.name === "EmptyObjectBoilerplateDescription") return "{}";
        if (c.name === "EmptyArrayBoilerplateDescription" || c.name === "EmptyFixedArray") return "[]";
        const rv = this._resolveRootConst(c.name);
        if (rv === NOT_CACHED) return null;
        if (rv === HOLE) return mode === "val_obj" ? "undefined" : "_H";
        return this._compileLitVal(rv, extra);
      }
      default: return null;
    }
  }

  _compileArrList(list, dblHoleAsUndef, extra, depth) {
    const items = [];
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      if (x && (x.t === "hole" || x.t === "uninit" || (x.t === "root" && (x.name === "TheHoleValue" || x.name === "UninitializedValue")))) {
        items.push(dblHoleAsUndef ? "undefined" : "");
      } else {
        const ve = this._compileBpNode(x, "val_arr", extra, depth + 1);
        if (ve === null) return null;
        items.push(ve === "_H" ? (dblHoleAsUndef ? "undefined" : "") : ve);
      }
    }
    return (items.length > 0 && items[items.length - 1] === "") ? `[${items.join(",")},]` : `[${items.join(",")}]`;
  }

  /**
   * Lazily compile a hot synchronous or async V8 Ignition function to native JS via `new Function`.
   * Preserves exact register, context, module-cell, exception-handler, async-await, and loop-guard
   * semantics; gracefully falls back to `runBytecode`/`runAsync` on generators, unsupported opcodes,
   * or strict CSP.
   */
  compileFn(mod, fn, modDirectCtx = null) {
    if (this._jitDisabled || fn._noJit) return null;
    if (fn._jit) return fn._jit;
    const layout = mod.ir.layout;
    if (!fn._prepared) this.prepareFn(fn, layout);
    const isAsync = fn._isAsync;
    const insList = fn.ins;
    const cp = fn.cp;
    const cpCache = fn._cpCache;
    const handlers = fn.handlers || [];
    const firstParam = layout.first_param;
    const ctxIdx = layout.context_index;
    const cloIdx = layout.closure_index;
    const zeroIp = fn._zeroIp;
    const arity = fn._arity;
    const usesArgs = fn._usesArgs;

    if (zeroIp === undefined || !insList || insList.length === 0) {
      fn._noJit = true;
      return null;
    }

    const bail = () => { fn._noJit = true; return null; };

    const insLen = insList.length;
    const isLeader = new Uint8Array(insLen);
    isLeader[zeroIp] = 1;
    let hasBackEdge = false;
    let usesPendingMsg = false;
    let hasDefOwn = false;
    let hasGetNamedProp = false;
    const regLimit = fn.regs + 4;
    let usedRegs = new Uint8Array(regLimit);
    let usedRegCount = 0;
    const markReg = (idx) => {
      if (idx >= usedRegs.length) {
        const next = new Uint8Array(Math.max(idx + 4, usedRegs.length * 2));
        next.set(usedRegs);
        usedRegs = next;
      }
      if (!usedRegs[idx]) { usedRegs[idx] = 1; usedRegCount++; }
    };

    let cellMap = null;
    const cellArr = [];
    const bindCell = (cellIdx) => {
      if (cellMap !== null) {
        const hit = cellMap.get(cellIdx);
        if (hit !== undefined) return hit;
      }
      const box = mod.cells.get(cellIdx);
      if (!box) return null;
      const nm = `_m${cellArr.length}`;
      cellArr.push(box);
      if (cellMap === null) cellMap = new Map();
      cellMap.set(cellIdx, nm);
      return nm;
    };

    for (let h = 0; h < handlers.length; h++) {
      const hip = handlers[h]._handlerIp;
      if (hip === undefined) return bail();
      isLeader[hip] = 1;
      const hd = handlers[h].data;
      if (hd >= 0 && hd < regLimit) markReg(hd);
    }

    for (let i = 0; i < insLen; i++) {
      const ins = insList[i];
      const op = ins._op;
      const a = ins.a;
      if (!isAsync && (op === "SuspendGenerator" || op === "ResumeGenerator" || op === "SwitchOnGeneratorState")) return bail();
      if (op === "CallRuntime" && a[0][2] === "DeclareModuleExports") return bail();
      if (op === "InvokeIntrinsic") {
        const intr = ins._intr;
        if (isAsync) {
          if (!_ASYNC_INTRINSICS.has(intr)) return bail();
        } else if (intr !== "CopyDataProperties" && intr !== "CopyDataPropertiesWithExcludedPropertiesOnStack") {
          return bail();
        }
      }
      if (op === "SetPendingMessage") usesPendingMsg = true;
      else if (op === "DefineNamedOwnProperty") hasDefOwn = true;
      else if (op === "GetNamedProperty") hasGetNamedProp = true;
      else if (op === "LdaModuleVariable" || op === "StaModuleVariable") bindCell(a[0][1]);
      if (ins.j !== undefined) {
        const t = ins._jIdx;
        if (t === undefined) return bail();
        isLeader[t] = 1;
        if (t <= i) hasBackEdge = true;
      }
      if (op === "SwitchOnSmiNoFeedback" && ins.sw) {
        for (let k = 0; k < ins.sw.length; k++) {
          const t = ins._swMap.get(ins.sw[k][0]);
          if (t === undefined) return bail();
          isLeader[t] = 1;
          if (t <= i) hasBackEdge = true;
        }
      }
    }

    let handlerAt = null;
    if (handlers.length > 0) {
      handlerAt = new Int32Array(insLen);
      for (let i = 0; i < insLen; i++) {
        const off = insList[i].o;
        let bestIdx = -1, bestSpan = Infinity;
        for (let h = 0; h < handlers.length; h++) {
          const hd = handlers[h];
          if (off >= hd.start && off < hd.end) {
            const span = hd.end - hd.start;
            if (span < bestSpan) { bestSpan = span; bestIdx = h; }
          }
        }
        handlerAt[i] = bestIdx;
      }
    }

    const blockStarts = [];
    const ipToBlock = new Int32Array(insLen);
    for (let i = 0; i < insLen; i++) {
      if (isLeader[i]) {
        ipToBlock[i] = blockStarts.length;
        blockStarts.push(i);
      }
    }
    const straightLine = blockStarts.length === 1 && zeroIp === 0 && !hasBackEdge && handlers.length === 0;

    // Proven fresh, unescaped plain-object-literal DefineNamedOwnProperty sites (forward MUST-analysis).
    // Guaranteed to be extensible plain Object.prototype objects with no accessors, so direct `obj.k = a`
    // matches DefineNamedOwnProperty semantics bit-for-bit without Object.defineProperty overhead.
    let safeDefOwn = null;
    if (hasDefOwn) {
      const nb = blockStarts.length;
      const runBlock = (b, inSet, collect) => {
        const s = new Set(inSet);
        const bStart = blockStarts[b];
        const bEnd = b + 1 < nb ? blockStarts[b + 1] : insList.length;
        let accFresh = false;
        for (let i = bStart; i < bEnd; i++) {
          const ins = insList[i];
          const op = ins._op;
          const a = ins.a;
          if (op === "CreateEmptyObjectLiteral" || op === "CreateObjectLiteral") {
            accFresh = true;
            continue;
          }
          if (op === "Star") {
            const ri = a[0][1];
            if (ri >= 0) { if (accFresh) s.add(ri); else s.delete(ri); }
            accFresh = false;
            continue;
          }
          const sri = _STAR_IDX[op];
          if (sri !== undefined) {
            if (accFresh) s.add(sri); else s.delete(sri);
            accFresh = false;
            continue;
          }
          accFresh = false;
          if (op === "DefineNamedOwnProperty") {
            const ri = a[0][1];
            const cv = cpCache[a[1][1]];
            if (ri >= 0 && s.has(ri)) {
              if (cv !== NOT_CACHED && typeof cv === "string" && cv !== "__proto__") {
                if (collect) collect.add(i);
              } else {
                s.delete(ri);
              }
            }
            continue;
          }
          if (s.size > 0 && a) {
            for (let k = 0; k < a.length; k++) {
              const t = a[k][0];
              if (t === "reg") { if (a[k][1] >= 0) s.delete(a[k][1]); }
              else if (t === "rlist") {
                const f = a[k][1], c = a[k][2];
                for (let j = 0; j < c; j++) if (f + j >= 0) s.delete(f + j);
              }
            }
            if (op === "ForInPrepare") {
              const d = a[0][1];
              s.delete(d); s.delete(d + 1); s.delete(d + 2);
            } else if (op === "FindNonDefaultConstructorOrConstruct") {
              const d = a[2][1];
              s.delete(d); s.delete(d + 1);
            }
          }
        }
        return s;
      };
      safeDefOwn = new Set();
      if (nb === 1) {
        runBlock(0, [], safeDefOwn);
      } else {
        const succs = Array.from({ length: nb }, () => []);
        const preds = Array.from({ length: nb }, () => []);
        const handlerBlocks = new Set();
        for (let h = 0; h < handlers.length; h++) handlerBlocks.add(ipToBlock[handlers[h]._handlerIp]);
        const addEdge = (u, v) => {
          if (v === undefined) return;
          if (!succs[u].includes(v)) { succs[u].push(v); preds[v].push(u); }
        };
        for (let b = 0; b < nb; b++) {
          const bStart = blockStarts[b];
          const bEnd = b + 1 < nb ? blockStarts[b + 1] : insList.length;
          let term = false;
          for (let i = bStart; i < bEnd; i++) {
            const ins = insList[i], op = ins._op;
            if (ins.j !== undefined) addEdge(b, ipToBlock[ins._jIdx]);
            if (op === "SwitchOnSmiNoFeedback" && ins.sw) {
              for (let k = 0; k < ins.sw.length; k++) addEdge(b, ipToBlock[ins._swMap.get(ins.sw[k][0])]);
            }
            if (op === "Jump" || op === "JumpLoop" || op === "JumpConstant" ||
                op === "Throw" || op === "ReThrow" || op === "Return") {
              term = true;
              break;
            }
          }
          if (!term && b + 1 < nb) addEdge(b, b + 1);
        }
        const inSets = new Array(nb).fill(null);
        const outSets = new Array(nb).fill(null);
        const entryBlock = ipToBlock[zeroIp];
        const queue = [entryBlock];
        const inQueue = new Uint8Array(nb);
        inQueue[entryBlock] = 1;
        for (const hb of handlerBlocks) {
          if (!inQueue[hb]) { queue.push(hb); inQueue[hb] = 1; }
        }
        let qi = 0;
        while (qi < queue.length) {
          const b = queue[qi++];
          inQueue[b] = 0;
          let curIn;
          if (b === entryBlock || handlerBlocks.has(b) || preds[b].length === 0) {
            curIn = new Set();
          } else {
            let first = null;
            for (const p of preds[b]) {
              const po = outSets[p];
              if (po === null) continue;
              if (first === null) { first = new Set(po); }
              else {
                for (const r of first) { if (!po.has(r)) first.delete(r); }
              }
            }
            curIn = first || new Set();
          }
          inSets[b] = curIn;
          const nextOut = runBlock(b, curIn, null);
          const prevOut = outSets[b];
          let changed = prevOut === null || prevOut.size !== nextOut.size;
          if (!changed) {
            for (const r of nextOut) { if (!prevOut.has(r)) { changed = true; break; } }
          }
          if (changed) {
            outSets[b] = nextOut;
            for (const s of succs[b]) {
              if (!inQueue[s]) { queue.push(s); inQueue[s] = 1; }
            }
          }
        }
        for (let b = 0; b < nb; b++) {
          if (inSets[b] !== null) runBlock(b, inSets[b], safeDefOwn);
        }
      }
    }

    // Track used local registers dynamically during code emission so none can ever be missed
    let usesClo = false;
    const regName = (idx) => (idx < 256 ? _REG_NAMES[idx] : `r${idx}`);
    const regRead = (idx) => {
      if (idx >= 0) {
        markReg(idx);
        return regName(idx);
      }
      if (idx === cloIdx) { usesClo = true; return "_clo"; }
      if (idx === ctxIdx) return "_ctx";
      if (idx <= firstParam) {
        const p = firstParam - idx;
        if (p === 0) return "this";
        return usesArgs ? `_args[${p - 1}]` : (p <= 32 ? _PARAM_NAMES[p - 1] : `p${p - 1}`);
      }
      return null;
    };
    const regWrite = (idx, expr) => {
      if (idx >= 0) {
        markReg(idx);
        return `${regName(idx)}=${expr};`;
      }
      if (idx === ctxIdx) return `_ctx=${expr};`;
      if (idx <= firstParam) {
        const p = firstParam - idx;
        if (p === 0) return "";
        return usesArgs ? `_args[${p - 1}]=${expr};` : `${p <= 32 ? _PARAM_NAMES[p - 1] : `p${p - 1}`}=${expr};`;
      }
      return null;
    };
    const walkCtxExpr = (base, depth) => {
      if (depth === 0) return base;
      if (depth === 1) return `${base}.parent`;
      if (depth === 2) return `${base}.parent.parent`;
      if (depth === 3) return `${base}.parent.parent.parent`;
      return `_wc(${base},${depth})`;
    };

    const extra = [];
    let needsCp = false;
    const cpSlot = (idx) => {
      const kIdx = extra.length;
      extra.push(cp[idx]);
      return `_k[${kIdx}]`;
    };
    const cpExpr = (idx) => cpCache[idx] !== NOT_CACHED
      ? this._compileLitVal(cpCache[idx], extra)
      : `_vm.materializeConst(${cpSlot(idx)})`;
    const propExpr = (obj, cpIdx) => {
      const cv = cpCache[cpIdx];
      if (cv !== NOT_CACHED && typeof cv === "string") {
        return (IDENT_RE.test(cv) && cv !== "__proto__") ? `${obj}.${cv}` : `${obj}[${JSON.stringify(cv)}]`;
      }
      return `${obj}[${cpExpr(cpIdx)}]`;
    };
    const globalGetExpr = (cpIdx) => {
      const cv = cpCache[cpIdx];
      if (cv !== NOT_CACHED && typeof cv === "string") {
        if (_hasOwn.call(this.globals, cv)) {
          return (IDENT_RE.test(cv) && cv !== "__proto__") ? `_g.${cv}` : `_g[${JSON.stringify(cv)}]`;
        }
        if (SAFE_BUILTINS.has(cv)) return cv;
        return `_vm.getGlobal(${JSON.stringify(cv)})`;
      }
      return `_vm.getGlobal(${cpExpr(cpIdx)})`;
    };
    const smiLit = (n) => (n < 0 ? `(${n})` : String(n));
    const emitBackCheck = (cost, off) =>
      `if((_sb-=${cost})<=0){const _r=_vm._checkLoop(_mod,_fn,_ts,_cs,${off},_ls,a);_ts=_r[0];_ls=_r[1];_sb=_r[2];}`;
    const undefCall = (f, argStr) => (f.indexOf("[") !== -1 ? `(0,${f})(${argStr})` : `${f}(${argStr})`);

    // Peephole-fuse `GetNamedProperty recv, prop -> Star rF -> [pure loads] -> CallProperty* rF, recv, ...`
    // into direct `a=recv.prop(...)` calls, strictly enforcing all 4+ safety guards:
    //  1) rF !== recv and rF is provably dead after the call (so GetNamedProperty + Star rF are elided),
    //  2) accumulator `a` is overwritten before any read between Star rF and call,
    //  3) intervening ops are strictly pure non-throwing loads not touching recv/rF,
    //  4) call arguments don't read rF and all fused ops share the same try/catch handlerAt.
    let skipIns = null;
    let fusedPropCall = null;
    if (hasGetNamedProp && insLen >= 3) {
      const starDstReg = (ins) => {
        const op = ins._op;
        if (op === "Star") return ins.a[0][1];
        const si = _STAR_IDX[op];
        return si !== undefined ? si : null;
      };
      const isRegDeadAfter = (reg, fromIdx, bEnd, isLastBlock) => {
        for (let k = fromIdx; k < bEnd; k++) {
          const ki = insList[k];
          const kop = ki._op;
          const ka = ki.a;
          if (kop === "Return") return true;
          if (kop === "Throw" || kop === "ReThrow") return handlers.length === 0;
          const sd = starDstReg(ki);
          if (sd !== null) { if (sd === reg) return true; continue; }
          if (kop === "Mov") {
            if (ka[0][1] === reg) return false;
            if (ka[1][1] === reg) return true;
            continue;
          }
          if (kop === "PushContext" || kop === "ToObject") {
            if (ka[0][1] === reg) return true;
            continue;
          }
          if (kop === "ForInPrepare") {
            const d = ka[0][1];
            if (reg >= d && reg <= d + 2) return true;
            continue;
          }
          if (ka) {
            for (let ai = 0; ai < ka.length; ai++) {
              const t = ka[ai][0];
              if (t === "reg") { if (ka[ai][1] === reg) return false; }
              else if (t === "rlist") {
                const rf = ka[ai][1], rc = ka[ai][2];
                if (reg >= rf && reg < rf + rc) return false;
              }
            }
          }
          if (ki.j !== undefined || kop === "SwitchOnSmiNoFeedback") return false;
        }
        return isLastBlock;
      };
      for (let b = 0; b < blockStarts.length; b++) {
        const bStart = blockStarts[b];
        const bEnd = b + 1 < blockStarts.length ? blockStarts[b + 1] : insLen;
        const isLastBlock = b === blockStarts.length - 1;
        for (let i = bStart; i + 2 < bEnd; i++) {
          if (skipIns !== null && skipIns.has(i)) continue;
          const gIns = insList[i];
          if (gIns._op !== "GetNamedProperty") continue;
          const propCpIdx = gIns.a[1][1];
          const propVal = cpCache[propCpIdx];
          if (propVal === NOT_CACHED || typeof propVal !== "string") continue;
          const recvIdx = gIns.a[0][1];
          const sIns = insList[i + 1];
          const rF = starDstReg(sIns);
          if (rF === null || rF < 0 || rF === recvIdx) continue;
          const hi0 = handlerAt !== null ? handlerAt[i] : -1;
          if (handlerAt !== null && handlerAt[i + 1] !== hi0) continue;
          let accOverwritten = false;
          const maxScan = Math.min(bEnd, i + 14);
          for (let j = i + 2; j < maxScan; j++) {
            if (handlerAt !== null && handlerAt[j] !== hi0) break;
            const cIns = insList[j];
            const cop = cIns._op;
            const ca = cIns.a;
            if (cop === "CallProperty0" || cop === "CallProperty1" || cop === "CallProperty2" || cop === "CallProperty") {
              let match = ca[0][1] === rF && ca[1][1] === recvIdx;
              if (match && cop === "CallProperty") match = ca[1][2] >= 1;
              if (match) {
                // Verify call args do not read rF
                if (cop === "CallProperty1" && ca[2][1] === rF) match = false;
                else if (cop === "CallProperty2" && (ca[2][1] === rF || ca[3][1] === rF)) match = false;
                else if (cop === "CallProperty") {
                  const f0 = ca[1][1], cnt = ca[1][2];
                  for (let k = 1; k < cnt; k++) if (f0 + k === rF) { match = false; break; }
                }
              }
              if (match && (j === i + 2 || accOverwritten) && isRegDeadAfter(rF, j + 1, bEnd, isLastBlock)) {
                if (skipIns === null) { skipIns = new Set(); fusedPropCall = new Map(); }
                skipIns.add(i);
                skipIns.add(i + 1);
                fusedPropCall.set(j, { recvIdx, propCpIdx });
              }
              break;
            }
            // Strictly pure non-throwing intervening loads that neither touch recv/rF nor read stale acc
            if (cop === "LdaZero" || cop === "LdaSmi" || cop === "LdaUndefined" || cop === "LdaNull" ||
                cop === "LdaTrue" || cop === "LdaFalse" || cop === "LdaTheHole") {
              accOverwritten = true;
              continue;
            }
            if (cop === "LdaConstant" && cpCache[ca[0][1]] !== NOT_CACHED) {
              accOverwritten = true;
              continue;
            }
            if (cop === "Ldar" && ca[0][1] !== rF) {
              accOverwritten = true;
              continue;
            }
            const isd = starDstReg(cIns);
            if (isd !== null) {
              if (!accOverwritten || isd === recvIdx || isd === rF) break;
              continue;
            }
            if (cop === "Mov") {
              if (ca[0][1] === rF || ca[1][1] === recvIdx || ca[1][1] === rF) break;
              continue;
            }
            break;
          }
        }
      }
    }

    const isDag = !straightLine && !hasBackEdge && handlers.length === 0;
    const body = [];
    if (!straightLine && !isDag) {
      body.push("for(;;){");
      if (handlers.length > 0) body.push("try{");
      body.push("_sw:switch(_pc){");
    }

    let straightTerminated = false;
    for (let b = 0; b < blockStarts.length; b++) {
      const bStart = blockStarts[b];
      const bEnd = b + 1 < blockStarts.length ? blockStarts[b + 1] : insList.length;
      const brkLabel = isDag ? `_b${b}` : "_sw";
      if (isDag) body.push(`_b${b}:if(_pc===${b}){`);
      else if (!straightLine) body.push(`case ${b}:`);
      let curHi = -2;
      let blockTerminated = false;
      for (let i = bStart; i < bEnd; i++) {
        if (skipIns !== null && skipIns.has(i)) continue;
        if (handlerAt !== null) {
          const hi = handlerAt[i];
          if (hi !== curHi) { body.push(`_hi=${hi};`); curHi = hi; }
        }
        const ins = insList[i];
        const op = ins._op;
        const a = ins.a;
        const blockCost = Math.max(1, i - bStart + 1);
        switch (op) {
          case "LdaZero": body.push("a=0;"); break;
          case "LdaSmi": body.push(`a=${smiLit(a[0][1])};`); break;
          case "LdaUndefined": body.push("a=undefined;"); break;
          case "LdaNull": body.push("a=null;"); break;
          case "LdaTrue": body.push("a=true;"); break;
          case "LdaFalse": body.push("a=false;"); break;
          case "LdaTheHole": body.push("a=_H;"); break;
          case "LdaConstant": body.push(`a=${cpExpr(a[0][1])};`); break;
          case "Ldar": { const rr = regRead(a[0][1]); if (!rr) return bail(); body.push(`a=${rr};`); break; }
          case "Star": { const rw = regWrite(a[0][1], "a"); if (rw === null) return bail(); if (rw) body.push(rw); break; }
          case "Star0": case "Star1": case "Star2": case "Star3":
          case "Star4": case "Star5": case "Star6": case "Star7":
          case "Star8": case "Star9": case "Star10": case "Star11":
          case "Star12": case "Star13": case "Star14": case "Star15": {
            const ri = _STAR_IDX[op];
            markReg(ri);
            body.push(_STAR_ASSIGN[ri]);
            break;
          }
          case "Mov": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            const dw = regWrite(a[1][1], sr); if (dw === null) return bail();
            if (dw && a[0][1] !== a[1][1]) body.push(dw);
            break;
          }
          case "LdaGlobal":
          case "LdaGlobalInsideTypeof": body.push(`a=${globalGetExpr(a[0][1])};`); break;
          case "StaGlobal": body.push(`_vm.setGlobal(${cpExpr(a[0][1])},a);`); break;
          case "PushContext": {
            const dw = regWrite(a[0][1], "_ctx"); if (dw === null) return bail();
            if (dw) body.push(dw);
            body.push("_ctx=a;");
            break;
          }
          case "PopContext": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`_ctx=${sr};`); break; }
          case "CreateFunctionContext":
            body.push(`a={parent:_ctx,slots:${_holeSlotsExpr(a[1][1] + 8)}};`);
            break;
          case "CreateBlockContext":
            body.push(`a={parent:_ctx,slots:${_holeSlotsExpr(this._blockCtxSize(mod, fn))}};`);
            break;
          case "CreateCatchContext": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            body.push(`a={parent:_ctx,slots:[_H,_H,${sr},_H,_H,_H,_H,_H]};`);
            break;
          }
          case "LdaCurrentContextSlot":
          case "LdaImmutableCurrentContextSlot": body.push(`a=_ctx.slots[${a[0][1]}];`); break;
          case "StaCurrentContextSlot": body.push(`_ctx.slots[${a[0][1]}]=a;`); break;
          case "LdaContextSlot":
          case "LdaImmutableContextSlot": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            body.push(`a=${walkCtxExpr(sr, a[2][1])}.slots[${a[1][1]}];`);
            break;
          }
          case "StaContextSlot": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            body.push(`${walkCtxExpr(sr, a[2][1])}.slots[${a[1][1]}]=a;`);
            break;
          }
          case "LdaModuleVariable": {
            const nm = cellMap !== null ? cellMap.get(a[0][1]) : undefined;
            body.push(nm ? `a=${nm}.v;` : `a=_vm._ldMod(_mod,${a[0][1]});`);
            break;
          }
          case "StaModuleVariable": {
            const nm = cellMap !== null ? cellMap.get(a[0][1]) : undefined;
            body.push(nm ? `${nm}.v=a;` : `_vm._stMod(_mod,${a[0][1]},a);`);
            break;
          }
          case "GetNamedProperty": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${propExpr(sr, a[1][1])};`); break; }
          case "GetKeyedProperty": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}[a];`); break; }
          case "SetNamedProperty": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`${propExpr(sr, a[1][1])}=a;`); break; }
          case "DefineNamedOwnProperty": {
            const sr = regRead(a[0][1]);
            if (!sr) return bail();
            const kIdx = a[1][1];
            if (safeDefOwn && safeDefOwn.has(i)) {
              body.push(`${propExpr(sr, kIdx)}=a;`);
            } else {
              const cv = cpCache[kIdx];
              if (cv !== NOT_CACHED && typeof cv === "string" && cv !== "__proto__") {
                const kl = JSON.stringify(cv);
                body.push(`if(${sr}!==null&&typeof ${sr}==="object"&&!(${kl} in ${sr}))${propExpr(sr, kIdx)}=a;else _vm._defineOwn(${sr},${kl},a);`);
              } else {
                body.push(`_vm._defineOwn(${sr},${cpExpr(kIdx)},a);`);
              }
            }
            break;
          }
          case "SetKeyedProperty":
          case "StaInArrayLiteral": {
            const s0 = regRead(a[0][1]), s1 = regRead(a[1][1]);
            if (!s0 || !s1) return bail();
            body.push(`${s0}[${s1}]=a;`);
            break;
          }
          case "DefineKeyedOwnProperty":
          case "DefineKeyedOwnPropertyInLiteral": {
            const s0 = regRead(a[0][1]), s1 = regRead(a[1][1]);
            if (!s0 || !s1) return bail();
            body.push(`{const _o=${s0},_k=${s1};if(_o!==null&&typeof _o==="object"&&(typeof _k==="number"||(typeof _k==="string"&&_k!=="__proto__"))&&!(_k in _o))_o[_k]=a;else _vm._defineOwn(_o,_k,a);}`);
            break;
          }
          case "DeletePropertyStrict": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=delete ${sr}[a];`); break; }
          case "CreateEmptyObjectLiteral": body.push("a={};"); break;
          case "CreateEmptyArrayLiteral": body.push("a=[];"); break;
          case "CreateObjectLiteral": {
            const bpExpr = this._compileBpNode(cp[a[0][1]], "obj_bp", extra);
            body.push(bpExpr !== null ? `a=${bpExpr};` : `a=_vm.materializeObjBp(${cpSlot(a[0][1])});`);
            break;
          }
          case "CreateArrayLiteral": {
            const bpExpr = this._compileBpNode(cp[a[0][1]], "arr_bp", extra);
            body.push(bpExpr !== null ? `a=${bpExpr};` : `a=_vm.materializeArrBp(${cpSlot(a[0][1])});`);
            break;
          }
          case "CreateRegExpLiteral":
            body.push(`a=new RegExp(${cpExpr(a[0][1])},${JSON.stringify(_regexFlags(a[2][1]))});`);
            break;
          case "CreateClosure": {
            const sfi = cp[a[0][1]];
            if (!sfi || sfi.id === undefined) return bail();
            const innerFn = mod.fnMap.get(sfi.id);
            if (innerFn) {
              const fIdx = extra.length;
              extra.push(innerFn);
              body.push(`a=_k[${fIdx}]._jitFactory?_k[${fIdx}]._jitFactory(_ctx):_vm.createClosure(_mod,${sfi.id},_ctx);`);
            } else {
              body.push(`a=_vm.createClosure(_mod,${sfi.id},_ctx);`);
            }
            break;
          }
          case "CloneObject": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a={...${sr}};`); break; }
          case "CreateArrayFromIterable": body.push("a=Array.from(a);"); break;
          case "CreateRestParameter": body.push(`a=_args.slice(${arity});`); break;
          case "CreateUnmappedArguments": body.push("a=Array.from(_args);"); break;
          case "CallProperty0": {
            const fc = fusedPropCall !== null ? fusedPropCall.get(i) : undefined;
            if (fc) {
              const rv = regRead(fc.recvIdx); if (!rv) return bail();
              body.push(`a=${propExpr(rv, fc.propCpIdx)}();`);
              break;
            }
            const f = regRead(a[0][1]), rv = regRead(a[1][1]);
            if (!f || !rv) return bail();
            body.push(`a=${f}.call(${rv});`);
            break;
          }
          case "CallProperty1": {
            const fc = fusedPropCall !== null ? fusedPropCall.get(i) : undefined;
            if (fc) {
              const rv = regRead(fc.recvIdx), x0 = regRead(a[2][1]);
              if (!rv || !x0) return bail();
              body.push(`a=${propExpr(rv, fc.propCpIdx)}(${x0});`);
              break;
            }
            const f = regRead(a[0][1]), rv = regRead(a[1][1]), x0 = regRead(a[2][1]);
            if (!f || !rv || !x0) return bail();
            body.push(`a=${f}.call(${rv},${x0});`);
            break;
          }
          case "CallProperty2": {
            const fc = fusedPropCall !== null ? fusedPropCall.get(i) : undefined;
            if (fc) {
              const rv = regRead(fc.recvIdx), x0 = regRead(a[2][1]), x1 = regRead(a[3][1]);
              if (!rv || !x0 || !x1) return bail();
              body.push(`a=${propExpr(rv, fc.propCpIdx)}(${x0},${x1});`);
              break;
            }
            const f = regRead(a[0][1]), rv = regRead(a[1][1]), x0 = regRead(a[2][1]), x1 = regRead(a[3][1]);
            if (!f || !rv || !x0 || !x1) return bail();
            body.push(`a=${f}.call(${rv},${x0},${x1});`);
            break;
          }
          case "CallProperty":
          case "CallAnyReceiver": {
            const fc = (op === "CallProperty" && fusedPropCall !== null) ? fusedPropCall.get(i) : null;
            if (fc) {
              const first = a[1][1], count = a[1][2];
              const rv = regRead(fc.recvIdx); if (!rv) return bail();
              const cargs = [];
              for (let k = 1; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); cargs.push(x); }
              body.push(`a=${propExpr(rv, fc.propCpIdx)}(${cargs.join(",")});`);
              break;
            }
            const f = regRead(a[0][1]); if (!f) return bail();
            const first = a[1][1], count = a[1][2];
            const rv = count > 0 ? regRead(first) : "undefined";
            if (!rv) return bail();
            const cargs = [rv];
            for (let k = 1; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); cargs.push(x); }
            body.push(`a=${f}.call(${cargs.join(",")});`);
            break;
          }
          case "CallUndefinedReceiver0": { const f = regRead(a[0][1]); if (!f) return bail(); body.push(`a=${undefCall(f, "")};`); break; }
          case "CallUndefinedReceiver1": {
            const f = regRead(a[0][1]), x0 = regRead(a[1][1]);
            if (!f || !x0) return bail();
            body.push(`a=${undefCall(f, x0)};`);
            break;
          }
          case "CallUndefinedReceiver2": {
            const f = regRead(a[0][1]), x0 = regRead(a[1][1]), x1 = regRead(a[2][1]);
            if (!f || !x0 || !x1) return bail();
            body.push(`a=${undefCall(f, `${x0},${x1}`)};`);
            break;
          }
          case "CallUndefinedReceiver": {
            const f = regRead(a[0][1]); if (!f) return bail();
            const first = a[1][1], count = a[1][2];
            const cargs = [];
            for (let k = 0; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); cargs.push(x); }
            body.push(`a=${undefCall(f, cargs.join(","))};`);
            break;
          }
          case "CallWithSpread": {
            const f = regRead(a[0][1]); if (!f) return bail();
            const first = a[1][1], count = a[1][2];
            if (count < 2) return bail();
            const rv = regRead(first); if (!rv) return bail();
            const mid = [];
            for (let k = 1; k < count - 1; k++) { const x = regRead(first + k); if (!x) return bail(); mid.push(x); }
            const sp = regRead(first + count - 1); if (!sp) return bail();
            body.push(`a=_vm._callSpread(${f},${rv},[${mid.join(",")}],${sp});`);
            break;
          }
          case "Construct": {
            const ct = regRead(a[0][1]); if (!ct) return bail();
            const first = a[1][1], count = a[1][2];
            const cargs = [];
            for (let k = 0; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); cargs.push(x); }
            body.push(`a=Reflect.construct(${ct},[${cargs.join(",")}],typeof a==="function"?a:${ct});`);
            break;
          }
          case "ConstructForwardAllArgs": {
            const ct = regRead(a[0][1]); if (!ct) return bail();
            body.push(`a=Reflect.construct(${ct},_args,typeof a==="function"?a:${ct});`);
            break;
          }
          case "FindNonDefaultConstructorOrConstruct": {
            const tf = regRead(a[0][1]), nt = regRead(a[1][1]);
            if (!tf || !nt) return bail();
            const w0 = regWrite(a[2][1], "true"), w1 = regWrite(a[2][1] + 1, "_in");
            if (w0 === null || w1 === null) return bail();
            body.push(`{const _in=Reflect.construct(Object.getPrototypeOf(${tf}),_args,${nt}||${tf});${w0}${w1}}`);
            break;
          }
          case "ThrowIfNotSuperConstructor": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            body.push(`if(typeof ${sr}!=="function")throw new TypeError("Super constructor is not a constructor");`);
            break;
          }
          case "Add": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}+a;`); break; }
          case "Sub": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}-a;`); break; }
          case "Mul": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}*a;`); break; }
          case "Div": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}/a;`); break; }
          case "Mod": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}%a;`); break; }
          case "AddSmi": body.push(`a=a+${smiLit(a[0][1])};`); break;
          case "SubSmi": body.push(`a=a-${smiLit(a[0][1])};`); break;
          case "MulSmi": body.push(`a=a*${smiLit(a[0][1])};`); break;
          case "DivSmi": body.push(`a=a/${smiLit(a[0][1])};`); break;
          case "ModSmi": body.push(`a=a%${smiLit(a[0][1])};`); break;
          case "Exp": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}**a;`); break; }
          case "ExpSmi": body.push(`a=a**${smiLit(a[0][1])};`); break;
          case "Inc": body.push('a=typeof a==="bigint"?a+1n:Number(a)+1;'); break;
          case "Dec": body.push('a=typeof a==="bigint"?a-1n:Number(a)-1;'); break;
          case "Negate": body.push("a=-a;"); break;
          case "BitwiseNot": body.push("a=~a;"); break;
          case "BitwiseAnd": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}&a;`); break; }
          case "BitwiseOr": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}|a;`); break; }
          case "BitwiseXor": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}^a;`); break; }
          case "ShiftLeft": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}<<a;`); break; }
          case "ShiftRight": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}>>a;`); break; }
          case "ShiftRightLogical": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}>>>a;`); break; }
          case "BitwiseAndSmi": body.push(`a=a&${smiLit(a[0][1])};`); break;
          case "BitwiseOrSmi": body.push(`a=a|${smiLit(a[0][1])};`); break;
          case "BitwiseXorSmi": body.push(`a=a^${smiLit(a[0][1])};`); break;
          case "ShiftLeftSmi": body.push(`a=a<<${smiLit(a[0][1])};`); break;
          case "ShiftRightSmi": body.push(`a=a>>${smiLit(a[0][1])};`); break;
          case "ShiftRightLogicalSmi": body.push(`a=a>>>${smiLit(a[0][1])};`); break;
          case "ToBoolean": body.push("a=Boolean(a);"); break;
          case "ToBooleanLogicalNot":
          case "LogicalNot": body.push("a=!a;"); break;
          case "ToNumber":
          case "ToNumeric": body.push("a=Number(a);"); break;
          case "ToString": body.push("a=String(a);"); break;
          case "ToName": body.push('a=typeof a==="symbol"?a:String(a);'); break;
          case "ToObject": {
            const dw = regWrite(a[0][1], "Object(a)"); if (dw === null) return bail();
            body.push(`if(a==null)throw new TypeError("Cannot convert undefined or null to object");${dw}`);
            break;
          }
          case "TypeOf": body.push("a=typeof a;"); break;
          case "TestTypeOf": { const k = TYPEOF_KINDS[a[0][1]]; body.push(k ? `a=typeof a===${JSON.stringify(k)};` : "a=false;"); break; }
          case "TestEqual": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}==a;`); break; }
          case "TestEqualStrict":
          case "TestReferenceEqual": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}===a;`); break; }
          case "TestLessThan": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}<a;`); break; }
          case "TestGreaterThan": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}>a;`); break; }
          case "TestLessThanOrEqual": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}<=a;`); break; }
          case "TestGreaterThanOrEqual": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}>=a;`); break; }
          case "TestUndetectable": body.push("a=a===null||a===undefined;"); break;
          case "TestUndefined": body.push("a=a===undefined;"); break;
          case "TestNull": body.push("a=a===null;"); break;
          case "TestIn": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr} in a;`); break; }
          case "TestInstanceOf": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr} instanceof a;`); break; }
          case "Jump":
          case "JumpLoop":
          case "JumpConstant": {
            const t = ins._jIdx;
            const tb = ipToBlock[t];
            if (t > i && tb === b + 1 && i === bEnd - 1) {
              if (isDag) body.push(`_pc=${tb};`);
            } else {
              body.push(`${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${tb};break ${brkLabel};`);
            }
            blockTerminated = true;
            break;
          }
          case "JumpIfTrue":
          case "JumpIfTrueConstant": {
            const t = ins._jIdx;
            body.push(`if(a===true){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfFalse":
          case "JumpIfFalseConstant": {
            const t = ins._jIdx;
            body.push(`if(a===false){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfToBooleanTrue":
          case "JumpIfToBooleanTrueConstant": {
            const t = ins._jIdx;
            body.push(`if(a){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfToBooleanFalse":
          case "JumpIfToBooleanFalseConstant": {
            const t = ins._jIdx;
            body.push(`if(!a){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfUndefined":
          case "JumpIfUndefinedConstant": {
            const t = ins._jIdx;
            body.push(`if(a===undefined){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfNotUndefined":
          case "JumpIfNotUndefinedConstant": {
            const t = ins._jIdx;
            body.push(`if(a!==undefined){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfNull":
          case "JumpIfNullConstant": {
            const t = ins._jIdx;
            body.push(`if(a===null){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfNotNull":
          case "JumpIfNotNullConstant": {
            const t = ins._jIdx;
            body.push(`if(a!==null){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfUndefinedOrNull":
          case "JumpIfUndefinedOrNullConstant": {
            const t = ins._jIdx;
            body.push(`if(a===undefined||a===null){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "JumpIfJSReceiver":
          case "JumpIfJSReceiverConstant": {
            const t = ins._jIdx;
            body.push(`if(a!==null&&(typeof a==="object"||typeof a==="function")){${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};}`);
            break;
          }
          case "SwitchOnSmiNoFeedback": {
            if (ins.sw && ins.sw.length > 0) {
              const seen = new Set();
              const cases = [];
              for (let k = 0; k < ins.sw.length; k++) {
                const sv = ins.sw[k][0];
                if (seen.has(sv)) continue;
                seen.add(sv);
                const t = ins._swMap.get(sv);
                cases.push(`case ${sv}:${t <= i ? emitBackCheck(blockCost, ins.o) : ""}_pc=${ipToBlock[t]};break ${brkLabel};`);
              }
              body.push(`if(typeof a==="number")switch(a){${cases.join("")}}`);
            }
            break;
          }
          case "GetIterator": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}[Symbol.iterator]();`); break; }
          case "ForInEnumerate": {
            const sr = regRead(a[0][1]); if (!sr) return bail();
            body.push(`{const _o=${sr},_ks=[];if(_o!=null)for(const _fk in _o)_ks.push(_fk);a=_ks;}`);
            break;
          }
          case "ForInPrepare": {
            const dst = a[0][1];
            const w0 = regWrite(dst, "_ks"), w1 = regWrite(dst + 1, "_ks"), w2 = regWrite(dst + 2, "_ks.length");
            if (w0 === null || w1 === null || w2 === null) return bail();
            body.push(`{const _ks=Array.isArray(a)?a:[];${w0}${w1}${w2}}`);
            break;
          }
          case "ForInContinue": {
            const s0 = regRead(a[0][1]), s1 = regRead(a[1][1]);
            if (!s0 || !s1) return bail();
            body.push(`a=${s0}<${s1};`);
            break;
          }
          case "ForInNext": {
            const s0 = regRead(a[0][1]), s1 = regRead(a[1][1]), s2 = regRead(a[2][1]);
            if (!s0 || !s1 || !s2) return bail();
            body.push(`{const _fo=${s0},_fk=${s2}[${s1}];a=(_fo!=null&&_fk!==undefined&&((typeof _fo==="object"||typeof _fo==="function")?(_fk in _fo):(_fk in Object(_fo))))?_fk:undefined;}`);
            break;
          }
          case "ForInStep": { const sr = regRead(a[0][1]); if (!sr) return bail(); body.push(`a=${sr}+1;`); break; }
          case "Throw":
          case "ReThrow": body.push("throw a;"); blockTerminated = true; break;
          case "ThrowReferenceErrorIfHole": body.push(`if(a===_H)throw new ReferenceError(${cpExpr(a[0][1])}+" is not defined / TDZ");`); break;
          case "SetPendingMessage": body.push("{const _t=_pm;_pm=a;a=_t;}"); break;
          case "SwitchOnGeneratorState": break;
          case "SuspendGenerator":
            body.push("try{_av=await _aw;_am=0;}catch(_ae){_av=_ae;_am=2;}");
            break;
          case "ResumeGenerator":
            body.push("a=_av;");
            break;
          case "CallRuntime": {
            const rtName = a[0][2], first = a[1][1], count = a[1][2], rargs = [];
            for (let k = 0; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); rargs.push(x); }
            if (rtName === "DefineClass") {
              needsCp = true;
              body.push(`a=_vm._callRuntime(_mod,_cp,"DefineClass",[${rargs.join(",")}]);`);
            } else {
              body.push(`a=_vm._callRuntime(_mod,null,${JSON.stringify(rtName)},[${rargs.join(",")}]);`);
            }
            break;
          }
          case "CallJSRuntime": {
            const jsRtIdx = a[0][1], first = a[1][1], count = a[1][2], jargs = [];
            for (let k = 0; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); jargs.push(x); }
            body.push(`a=_vm._callJSRuntime(${jsRtIdx},[${jargs.join(",")}]);`);
            break;
          }
          case "InvokeIntrinsic": {
            const intr = ins._intr, first = a[1][1], count = a[1][2], iargs = [];
            for (let k = 0; k < count; k++) { const x = regRead(first + k); if (!x) return bail(); iargs.push(x); }
            if (intr === "CopyDataProperties") {
              body.push(`a=_vm._copyData(${iargs[0] || "undefined"},${iargs[1] || "undefined"});`);
            } else if (intr === "CopyDataPropertiesWithExcludedPropertiesOnStack") {
              body.push(`a=_vm._copyDataExcl(${iargs[0] || "undefined"},[${iargs.slice(1).join(",")}]);`);
            } else if (intr === "AsyncFunctionEnter") {
              body.push("a=_AO;");
            } else if (intr === "AsyncFunctionAwaitUncaught" || intr === "AsyncFunctionAwaitCaught") {
              body.push(`_aw=${iargs[1] || "undefined"};a=undefined;`);
            } else if (intr === "AsyncFunctionResolve") {
              body.push(`_ar=${iargs[1] || "undefined"};_ad=1;a=undefined;`);
            } else if (intr === "AsyncFunctionReject") {
              body.push(`_ar=${iargs[1] || "undefined"};_ad=2;a=undefined;`);
            } else if (intr === "GeneratorGetResumeMode") {
              body.push("a=_am;");
            } else {
              return bail();
            }
            break;
          }
          case "Return":
            body.push(isAsync ? "if(_ad===2)throw _ar;return _ad===1?_ar:a;" : "return a;");
            blockTerminated = true;
            break;
          default: return bail();
        }
        if (blockTerminated) break;
      }
      if (isDag) {
        if (!blockTerminated && b + 1 < blockStarts.length) body.push(`_pc=${b + 1};`);
        body.push("}");
      }
      if (straightLine) straightTerminated = blockTerminated;
    }

    const retStmt = isAsync ? "if(_ad===2)throw _ar;return _ad===1?_ar:a;" : "return a;";
    if (straightLine) {
      if (!straightTerminated) body.push(retStmt);
    } else if (isDag) {
      body.push(retStmt);
    } else {
      body.push(`default:${retStmt}}`);
      if (handlers.length > 0) {
        body.push("}catch(_e){if(_e&&(_e.__vmInternal||_e.isInfiniteLoop))throw _e;if(_hi<0)throw _e;a=_e;switch(_hi){");
        for (let h = 0; h < handlers.length; h++) {
          const hd = handlers[h], hb = ipToBlock[hd._handlerIp], d = hd.data;
          const restore = (d >= 0 && d < regLimit)
            ? `if(${regName(d)}&&typeof ${regName(d)}==="object"&&"slots" in ${regName(d)})_ctx=${regName(d)};`
            : "";
          body.push(`case ${h}:${restore}_pc=${hb};break;`);
        }
        body.push("default:throw _e;}}");
      }
      body.push("}");
    }

    const rawNtReg = (!isAsync && fn.incoming_reg && fn.incoming_reg < 0 && layout.reg_file_start !== undefined)
      ? (layout.reg_file_start - fn.incoming_reg)
      : -1;
    const usesNt = rawNtReg >= 0 && rawNtReg < usedRegs.length && usedRegs[rawNtReg] === 1;

    const locals = ["a"];
    if (usedRegCount > 0) {
      for (let rIdx = 0; rIdx < usedRegs.length; rIdx++) {
        if (!usedRegs[rIdx]) continue;
        const rn = regName(rIdx);
        locals.push(usesNt && rIdx === rawNtReg ? `${rn}=_nt` : rn);
      }
    }
    if (isAsync) locals.push("_aw", "_av", "_am=0", "_ar", "_ad=0");
    if (usesPendingMsg) locals.push("_pm=_H");
    if (hasBackEdge) locals.push("_cs=_vm.onLoopBudget?100000:500000", "_sb=_cs", "_ts=0", "_ls=null");
    if (handlers.length > 0) locals.push("_hi=-1");
    if (!straightLine) locals.push(`_pc=${ipToBlock[zeroIp]}`);

    try {
      const bodyStr = body.join("");
      const cellHead = ['"use strict";', "const _g=_vm.globals;"];
      if (cellArr.length > 0) {
        const decls = [];
        for (let c = 0; c < cellArr.length; c++) decls.push(`_m${c}=_c[${c}]`);
        cellHead.push(`const ${decls.join(",")};`);
      }
      const cpArg = needsCp ? cp : null;
      let compiled;
      if (modDirectCtx !== null) {
        // 1-level direct native function for module-scope functions & class methods (zero wrapper, zero _callJit, zero 2-level PreParseData bloat)
        const pStr = usesArgs
          ? "..._args"
          : Array.from({ length: arity }, (_, p) => `p${p}`).join(",");
        const ntInit = usesNt ? "const _nt=new.target;" : "";
        const lenDef = (usesArgs && arity > 0)
          ? `Object.defineProperty(_f,"length",{value:${arity},configurable:true});`
          : "";
        const safeNm = _isSafeFnName(fn.name);
        const fnId = safeNm ? fn.name : "_clo";
        const cloAlias = (safeNm && usesClo) ? `const _clo=${fn.name};` : "";
        const nameDef = (fn.name && !safeNm)
          ? `Object.defineProperty(_f,"name",{value:${JSON.stringify(fn.name)},configurable:true});`
          : "";
        const dCode = cellHead.join("\n") +
          `\nconst _f=${isAsync ? "async " : ""}function ${fnId}(${pStr}){\n` +
          `${ntInit}${cloAlias}let _ctx=_octx,${locals.join(",")};\n` +
          bodyStr + `\n};\n${lenDef}${nameDef}return _f;`;
        const factory = new Function("_vm", "_mod", "_fn", "_cp", "_c", "_k", "_H", "_wc", "_AO", "_octx", dCode);
        const directFn = factory(this, mod, fn, cpArg, cellArr, extra, HOLE, _walkCtx, _ASYNC_OBJ, modDirectCtx);
        fn._modDirect = directFn;
        fn._modDirectCtx = modDirectCtx;
        if (usesNt) {
          compiled = usesArgs
            ? function (_ctx, _clo, _nt, argArr) { return _nt !== undefined ? Reflect.construct(directFn, argArr, _nt) : directFn.apply(this, argArr); }
            : function (_ctx, _clo, _nt, ...rest) { return _nt !== undefined ? Reflect.construct(directFn, rest, _nt) : directFn.apply(this, rest); };
        } else {
          compiled = usesArgs
            ? function (_ctx, _clo, argArr) { return directFn.apply(this, argArr); }
            : function (_ctx, _clo, ...rest) { return directFn.apply(this, rest); };
        }
      } else if (!usesArgs && !usesNt) {
        // Direct closure factory for inner callbacks & named local helpers (eliminates createClosure + defineProperty + _callJit)
        const pStr = Array.from({ length: arity }, (_, p) => `p${p}`).join(",");
        let fnExpr;
        if (!fn.name) {
          fnExpr = `return ${isAsync ? "async " : ""}function _clo(${pStr}){\nlet _ctx=_octx,${locals.join(",")};\n${bodyStr}\n};`;
        } else if (_isSafeFnName(fn.name)) {
          const cloAlias = usesClo ? `const _clo=${fn.name};` : "";
          fnExpr = `return ${isAsync ? "async " : ""}function ${fn.name}(${pStr}){\n${cloAlias}let _ctx=_octx,${locals.join(",")};\n${bodyStr}\n};`;
        } else {
          fnExpr = `const _f=${isAsync ? "async " : ""}function _clo(${pStr}){\nlet _ctx=_octx,${locals.join(",")};\n${bodyStr}\n};\nObject.defineProperty(_f,"name",{value:${JSON.stringify(fn.name)},configurable:true});return _f;`;
        }
        const fCode = cellHead.join("\n") + `\nreturn function(_octx){\n${fnExpr}\n};`;
        const outerFactory = new Function("_vm", "_mod", "_fn", "_cp", "_c", "_k", "_H", "_wc", "_AO", fCode);
        const boundFactory = outerFactory(this, mod, fn, cpArg, cellArr, extra, HOLE, _walkCtx, _ASYNC_OBJ);
        fn._jitFactory = boundFactory;
        compiled = function (_ctx, _clo, ...rest) { return boundFactory(_ctx).apply(this, rest); };
      } else {
        // 1-level compiled function for remaining unallocated / cold inner functions
        const sigParams = usesNt ? ["_ctx", "_clo", "_nt"] : ["_ctx", "_clo"];
        if (usesArgs) sigParams.push("_args");
        else for (let p = 0; p < arity; p++) sigParams.push(`p${p}`);
        const code = cellHead.join("\n") +
          `\nreturn ${isAsync ? "async " : ""}function(${sigParams.join(",")}){\n` +
          `let ${locals.join(",")};\n` +
          bodyStr + "\n};";
        const factory = new Function("_vm", "_mod", "_fn", "_cp", "_c", "_k", "_H", "_wc", "_AO", code);
        compiled = factory(this, mod, fn, cpArg, cellArr, extra, HOLE, _walkCtx, _ASYNC_OBJ);
      }
      fn._usesNt = usesNt;
      fn._jit = compiled;
      // Both normal calls, async calls, and constructor calls now execute compiled JS; evict decoded IR arrays & unused CP/handlers.
      fn.ins = null;
      if (!needsCp) {
        fn.cp = null;
        fn._cpCache = null;
        fn.handlers = null;
        fn.scope = null;
      }
      return compiled;
    } catch (e) {
      if (e && (e.name === "EvalError" || /unsafe-eval|Content Security Policy/i.test(String(e.message)))) {
        this._jitDisabled = true;
      }
      fn._noJit = true;
      return null;
    }
  }

  /**
   * Eagerly JIT-compile loaded functions matching `predicate(mod, fn)` (or all loaded functions
   * when omitted) at startup so mid-battle actions don't pay first-use compile spikes.
   */
  precompile(predicate = null) {
    if (this._jitDisabled) return 0;
    let count = 0;
    for (const mod of this.modules.values()) {
      if (!mod.fnMap) continue;
      for (const fn of mod.fnMap.values()) {
        if (!fn.ins || !fn.ins.length || fn._jit || fn._noJit) continue;
        if (!fn._prepared) this.prepareFn(fn, mod.ir.layout);
        if (predicate && !predicate(mod, fn)) continue;
        if (this.compileFn(mod, fn)) count++;
      }
    }
    return count;
  }
}
