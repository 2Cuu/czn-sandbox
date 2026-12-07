// Ignition Bytecode -> Executable JS VM & ES Module Loader for Build 196 gamecore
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

export class GamecoreVM {
  constructor({ loadIR, roTable, roOffset = 0, globals = {}, virtualModules = {} }) {
    this.loadIR = loadIR;
    this.roTable = roTable;
    this.roOffset = Number(roOffset) || 0;
    this.globals = { ...globals };
    this.virtualModules = virtualModules;
    this.modules = new Map();
  }

  resolveRo(c, o) {
    const off = c === 0 ? o + this.roOffset : o;
    const key = `${c}/${off}`;
    if (key in this.roTable) return this.roTable[key];
    if (c === 0 && off >= 16896 && off < 20000 && (off - 16896) % 24 === 0) {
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
        return c.v.map((x) => (x.t === "hole" ? undefined : this.materializeConst(x)));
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
      case "root":
        if (c.name === "EmptyObjectBoilerplateDescription") return {};
        if (c.name === "EmptyArrayBoilerplateDescription") return [];
        if (c.name === "EmptyFixedArray") return [];
        if (c.name === "TheHoleValue" || c.name === "UninitializedValue") return HOLE;
        if (c.name === "UndefinedValue") return undefined;
        if (c.name === "NullValue") return null;
        if (c.name === "TrueValue") return true;
        if (c.name === "FalseValue") return false;
        return c;
      default:
        return c;
    }
  }

  materializeObjBp(bp) {
    const obj = {};
    const v = bp.v || [];
    for (let i = 2; i + 1 < v.length; i += 2) {
      const k = this.materializeConst(v[i]);
      const rawV = v[i + 1];
      const val = (rawV && rawV.t === "arr_bp") ? this.materializeArrBp(rawV) : this.materializeConst(rawV);
      obj[k] = val === HOLE ? undefined : val;
    }
    return obj;
  }

  _materializeArrayElems(node) {
    const raw = (node && node.t === "arr_bp") ? this.materializeArrBp(node) : this.materializeConst(node);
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
        const val = this.materializeConst(c.v[i]);
        if (val !== HOLE) out[i] = val;
      }
      return out;
    }
    return this._materializeArrayElems(c);
  }

  getGlobal(name) {
    if (name in this.globals) return this.globals[name];
    if (name in globalThis) return globalThis[name];
    return undefined;
  }

  setGlobal(name, val) {
    if (name in this.globals) {
      this.globals[name] = val;
    } else {
      globalThis[name] = val;
    }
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

    const mod = {
      path: normPath,
      ir,
      fnMap,
      topFn,
      mi,
      cells: new Map(),
      exportsByName: new Map(),
      starReexports: [],
      modCtx: { parent: null, slots: new Array(128).fill(HOLE), mod: null },
      phase1Done: false,
      phase2Done: false,
      ns: null,
    };
    mod.modCtx.mod = mod;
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

  resolveExportBox(mod, name, visited = new Set()) {
    if (visited.has(mod.path)) return null;
    visited.add(mod.path);
    if (mod.exportsByName.has(name)) return mod.exportsByName.get(name);
    for (const dep of mod.starReexports) {
      const box = this.resolveExportBox(dep, name, visited);
      if (box) return box;
    }
    const box = { v: undefined };
    mod.exportsByName.set(name, box);
    return box;
  }

  getNamespace(mod) {
    if (mod.ns) return mod.ns;
    const vm = this;
    const collectKeys = (m, out = new Set(), seen = new Set()) => {
      if (seen.has(m.path)) return out;
      seen.add(m.path);
      for (const k of m.exportsByName.keys()) out.add(k);
      for (const dep of m.starReexports) collectKeys(dep, out, seen);
      return out;
    };
    mod.ns = new Proxy({}, {
      get(_, prop) {
        if (prop === Symbol.toStringTag) return "Module";
        if (typeof prop !== "string") return undefined;
        const box = vm.resolveExportBox(mod, prop);
        return box?.v === HOLE ? undefined : box?.v;
      },
      ownKeys() {
        return [...collectKeys(mod)];
      },
      getOwnPropertyDescriptor(_, prop) {
        if (typeof prop === "string" && collectKeys(mod).has(prop)) {
          const box = vm.resolveExportBox(mod, prop);
          return { enumerable: true, configurable: true, value: box?.v === HOLE ? undefined : box?.v };
        }
        return undefined;
      },
      has(_, prop) {
        return typeof prop === "string" && collectKeys(mod).has(prop);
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
    if (phase === 1) {
      const genState = { r: new Array(fn.regs + 4).fill(undefined), ctx: mod.modCtx, resumePc: 0 };
      mod._topState = genState;
      this.runBytecode(mod, fn, undefined, [], mod.modCtx, null, 0, genState, 1);
    } else {
      const genState = mod._topState;
      this.runBytecode(mod, fn, undefined, [], genState.ctx, null, genState.resumePc, genState, 2);
    }
  }

  prepareFn(fn) {
    if (fn._prepared) return;
    const insList = fn.ins;
    const offMap = new Map();
    let isAsync = false;
    for (let i = 0; i < insList.length; i++) {
      const ins = insList[i];
      offMap.set(ins.o, i);
      const op = ins.op.indexOf(".") !== -1 ? ins.op.replace(WIDE_RE, "") : ins.op;
      ins._op = op;
      if (op === "InvokeIntrinsic") {
        const raw = ins.a[0][2];
        const intr = raw.charCodeAt(0) === 95 ? raw.slice(1) : raw;
        ins._intr = intr;
        if (intr === "AsyncFunctionEnter") isAsync = true;
      }
    }
    for (let i = 0; i < insList.length; i++) {
      const ins = insList[i];
      if (ins.j !== undefined) ins._jIdx = offMap.get(ins.j);
      if (ins.sw) {
        const swMap = new Map();
        for (let k = 0; k < ins.sw.length; k++) {
          swMap.set(ins.sw[k][0], offMap.get(ins.sw[k][1]));
        }
        ins._swMap = swMap;
      }
    }
    const handlers = fn.handlers || [];
    for (let i = 0; i < handlers.length; i++) {
      handlers[i]._handlerIp = offMap.get(handlers[i].handler);
    }
    const cp = fn.cp;
    const cpCache = new Array(cp.length);
    for (let i = 0; i < cp.length; i++) {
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
          if (c.name === "TheHoleValue" || c.name === "UninitializedValue") cpCache[i] = HOLE;
          else if (c.name === "UndefinedValue") cpCache[i] = undefined;
          else if (c.name === "NullValue") cpCache[i] = null;
          else if (c.name === "TrueValue") cpCache[i] = true;
          else if (c.name === "FalseValue") cpCache[i] = false;
          else cpCache[i] = NOT_CACHED;
          break;
        default:
          cpCache[i] = NOT_CACHED;
      }
    }
    fn._offMap = offMap;
    fn._zeroIp = offMap.get(0);
    fn._cpCache = cpCache;
    fn._isAsync = isAsync;
    fn._prepared = true;
  }

  createClosure(mod, sfiId, outerCtx) {
    const fn = mod.fnMap.get(sfiId);
    if (!fn) throw new Error(`Missing SFI #${sfiId} in ${mod.path}`);
    if (!fn._prepared) this.prepareFn(fn);
    const vm = this;
    const isAsync = fn._isAsync;
    const wrapped = isAsync
      ? function (...args) {
          return vm.runAsync(mod, fn, this, args, outerCtx, wrapped, new.target);
        }
      : function (...args) {
          return vm.runBytecode(mod, fn, this, args, outerCtx, wrapped, 0, null, 0, new.target);
        };
    if (fn.name) Object.defineProperty(wrapped, "name", { value: fn.name, configurable: true });
    const arity = fn.params - 1;
    if (arity > 0) Object.defineProperty(wrapped, "length", { value: arity, configurable: true });
    wrapped.__sfi = fn;
    wrapped.__mod = mod;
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
    const applyDescArray = (descObj, target) => {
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
        if (key === "constructor" || key === "length" || key === "name" || key === "prototype") continue;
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
    if (bpElems[0]) applyDescArray(bpElems[0], ctor);
    if (bpElems[3]) applyDescArray(bpElems[3], ctor.prototype);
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

    if (!fn._prepared) this.prepareFn(fn);
    const offMap = fn._offMap;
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

    let ip = startPc === 0 ? fn._zeroIp : offMap.get(startPc);
    if (ip === undefined) throw new Error(`Bad startPc ${startPc} in ${mod.path}::${fn.name}`);

    while (true) {
      try {
        const chunkSize = this.onLoopBudget ? 100000 : 500000;
        let stepBudget = chunkSize;
        let totalSteps = 0;
        let loopState = null;
        while (ip < insList.length) {
          const ins = insList[ip];
          if (--stepBudget <= 0) {
            totalSteps += chunkSize;
            if (this.onLoopBudget) {
              const grant = this.onLoopBudget(mod.path, fn.name, totalSteps, ins, loopState);
              if (grant && grant.ok) {
                loopState = grant.state;
                stepBudget = grant.next || chunkSize;
              } else {
                const err = new Error(grant?.reason || `Infinite loop guard in ${mod.path}::${fn.name} @${ins.o} (${ins.op}) acc=${String(acc)?.slice(0,40)}`);
                err.isInfiniteLoop = true;
                throw err;
              }
            } else {
              const err = new Error(`Infinite loop guard in ${mod.path}::${fn.name} @${ins.o} (${ins.op}) acc=${String(acc)?.slice(0,40)}`);
              err.isInfiniteLoop = true;
              throw err;
            }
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
              acc = { parent: ctx, slots: new Array(a[1][1] + 8).fill(HOLE), mod: ctx?.mod || mod };
              break;
            case "CreateBlockContext":
              acc = { parent: ctx, slots: new Array(128).fill(HOLE), mod: ctx?.mod || mod };
              break;
            case "CreateCatchContext": {
              const exc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              const slots = new Array(8).fill(HOLE);
              slots[2] = exc;
              acc = { parent: ctx, slots, mod: ctx?.mod || mod };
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
            case "DefineNamedOwnProperty":
              _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[(cpCache[a[1][1]] === NOT_CACHED ? this.materializeConst(cp[a[1][1]]) : cpCache[a[1][1]])] = acc;
              break;
            case "SetKeyedProperty":
            case "DefineKeyedOwnProperty":
            case "DefineKeyedOwnPropertyInLiteral":
              _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)] = acc;
              break;
            case "StaInArrayLiteral":
              _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)[_readReg(r, a[1][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args)] = acc;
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
              const fb = a[2][1];
              let flags = "";
              if (fb & 1) flags += "g";
              if (fb & 2) flags += "i";
              if (fb & 4) flags += "m";
              if (fb & 8) flags += "y";
              if (fb & 16) flags += "u";
              if (fb & 32) flags += "s";
              if (fb & 128) flags += "d";
              if (fb & 256) flags += "v";
              acc = new RegExp(pat, flags);
              break;
            }
            case "CreateClosure":
              acc = this.createClosure(mod, cp[a[0][1]].id, ctx);
              break;
            case "CloneObject": {
              const src = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args);
              acc = src == null ? {} : Object.assign({}, src);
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
              if (spread != null) callArgs.push(...spread);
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
            case "Inc": acc = typeof acc === "bigint" ? acc + 1n : Number(acc) + 1; break;
            case "Dec": acc = acc - 1; break;
            case "Negate": acc = -acc; break;
            case "BitwiseAnd": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) & acc; break;
            case "BitwiseOr": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) | acc; break;
            case "BitwiseXor": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) ^ acc; break;
            case "ShiftLeft": acc = _readReg(r, a[0][1], cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args) << acc; break;
            case "BitwiseAndSmi": acc = acc & a[0][1]; break;
            case "BitwiseOrSmi": acc = acc | a[0][1]; break;
            case "ShiftLeftSmi": acc = acc << a[0][1]; break;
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
            case "TestTypeOf": {
              const kinds = ["number", "string", "symbol", "boolean", "bigint", "undefined", "function", "object"];
              acc = typeof acc === kinds[a[0][1]];
              break;
            }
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
              if (acc !== undefined) ip = ins._jIdx;
              break;
            case "JumpIfNull":
              if (acc === null) ip = ins._jIdx;
              break;
            case "JumpIfNotNull":
              if (acc !== null) ip = ins._jIdx;
              break;
            case "JumpIfUndefinedOrNull":
            case "JumpIfUndefinedOrNullConstant":
              if (acc === undefined || acc === null) ip = ins._jIdx;
              break;
            case "JumpIfJSReceiver":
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
              } else if (rtName === "DefineClass") {
                acc = this.defineClass(mod, cp, rtArgs);
              } else if (rtName === "ThrowIteratorResultNotAnObject") {
                throw new TypeError("Iterator result is not an object");
              } else if (rtName === "NewTypeError") {
                acc = new TypeError(String(rtArgs[0] ?? ""));
              } else if (rtName === "CreatePrivateNameSymbol" || rtName === "CreatePrivateBrandSymbol") {
                acc = Symbol(String(rtArgs[0] ?? "private"));
              } else {
                throw new Error(`Unhandled CallRuntime: ${rtName}`);
              }
              break;
            }
            case "CallJSRuntime": {
              const jsRtIdx = a[0][1];
              const first = a[1][1], count = a[1][2];
              const jArgs = [];
              for (let k = 0; k < count; k++) jArgs.push(_readReg(r, first + k, cloIdx, closureFn, ctxIdx, ctx, firstParam, thisArg, args));
              if (jsRtIdx === 8) {
                // V8 12.4 REFLECT_APPLY_INDEX: Reflect.apply(target, thisArgument, argumentsList)
                acc = Reflect.apply(jArgs[0], jArgs[1], jArgs[2]);
              } else if (jsRtIdx === 9) {
                // V8 12.4 REFLECT_CONSTRUCT_INDEX: Reflect.construct(target, argumentsList[, newTarget])
                acc = jArgs.length >= 3
                  ? Reflect.construct(jArgs[0], jArgs[1], jArgs[2])
                  : Reflect.construct(jArgs[0], jArgs[1]);
              } else {
                throw new Error(`Unhandled CallJSRuntime: ${JSON.stringify(a)}`);
              }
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
                const dst = iArgs[0], src = iArgs[1];
                if (src != null) Object.assign(dst, src);
                acc = dst;
              } else if (intr === "CopyDataPropertiesWithExcludedPropertiesOnStack") {
                const src = iArgs[0];
                const excluded = new Set(iArgs.slice(1).map((x) => (typeof x === "symbol" ? x : String(x))));
                const dst = {};
                if (src != null) {
                  for (const k of Object.keys(src)) {
                    if (!excluded.has(k)) dst[k] = src[k];
                  }
                }
                acc = dst;
              } else {
                throw new Error(`Unhandled InvokeIntrinsic: ${intr}`);
              }
              break;
            }

            case "Return":
              return acc;

            default:
              throw new Error(`Unhandled opcode: ${op} at @${ins.o} in ${mod.path}::${fn.name}`);
          }
        }
        return acc;
      } catch (err) {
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
}
