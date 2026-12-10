// VENDORED (@karst/solid-kernel) — @solidjs/web@2.0.5 · solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · dist/server.js
// upstream path: npm:@solidjs/web@2.0.5/dist/server.js · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/web-server-change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { createRenderEffect, getOwner, createMemo, createRoot, $PROXY, runWithOwner, createOwner, onCleanup, createComponent, omit, getNextChildId } from 'solid-js';
export { Errored, For, Hydration, Loading, Match, NoHydration, Repeat, Reveal, Show, Switch, createComponent, dynamicComponent, getOwner, merge as mergeProps, untrack } from 'solid-js';
import { sharedConfig, ssrSanitizeError, beginEdgesRender, reportServerError, viewOf, sourceOwners, ssrHandleError, inServerComponentScope, creationStamp, dynamicCore, getProjectionTrace, shareAsyncIterable } from 'solid-js/internal';
export { ssrScope as scope } from 'solid-js/internal';
import { createStream, Feature, crossSerializeStream, isStream, getCrossReferenceHeader } from 'seroval';
import { AbortSignalPlugin, CustomEventPlugin, DOMExceptionPlugin, EventPlugin, FormDataPlugin, HeadersPlugin, ReadableStreamPlugin, RequestPlugin, ResponsePlugin, URLSearchParamsPlugin, URLPlugin } from 'seroval-plugins/web';

const DOMWithState = {
  INPUT: {
    value: 1,
    defaultValue: 2,
    checked: 1,
    defaultChecked: 2
  },
  SELECT: {
    value: 1
  },
  OPTION: {
    value: 1,
    selected: 1,
    defaultSelected: 2
  },
  TEXTAREA: {
    value: 1,
    defaultValue: 2
  },
  VIDEO: {
    muted: 1,
    defaultMuted: 2
  },
  AUDIO: {
    muted: 1,
    defaultMuted: 2
  }
};
const ChildProperties = /*#__PURE__*/new Set(["innerHTML", "textContent", "innerText", "children"]);
const LinkAttributes = /*#__PURE__*/new Set(["href", "target", "rel", "download", "link", "aria-current"]);
const DelegatedEvents = /*#__PURE__*/new Set(["beforeinput", "click", "dblclick", "contextmenu", "focusin", "focusout", "input", "keydown", "keyup", "mousedown", "mousemove", "mouseout", "mouseover", "mouseup", "pointerdown", "pointermove", "pointerout", "pointerover", "pointerup", "touchend", "touchmove", "touchstart"]);
const SVGElements = /*#__PURE__*/new Set([
"altGlyph", "altGlyphDef", "altGlyphItem", "animate", "animateColor", "animateMotion", "animateTransform", "circle", "clipPath", "color-profile", "cursor", "defs", "desc", "ellipse", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feConvolveMatrix", "feDiffuseLighting", "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR", "feGaussianBlur", "feImage", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight", "feSpecularLighting", "feSpotLight", "feTile", "feTurbulence", "filter", "font", "font-face", "font-face-format", "font-face-name", "font-face-src", "font-face-uri", "foreignObject", "g", "glyph", "glyphRef", "hkern", "image", "line", "linearGradient", "marker", "mask", "metadata", "missing-glyph", "mpath", "path", "pattern", "polygon", "polyline", "radialGradient", "rect",
"set", "stop",
"svg", "switch", "symbol", "text", "textPath",
"tref", "tspan", "use", "view", "vkern"]);
const MathMLElements = /*#__PURE__*/new Set(["annotation", "annotation-xml", "maction", "math", "menclose", "merror", "mfenced", "mfrac", "mi", "mmultiscripts", "mn", "mo", "mover", "mpadded", "mphantom", "mprescripts", "mroot", "mrow", "ms", "mspace", "msqrt", "mstyle", "msub", "msubsup", "msup", "mtable", "mtd", "mtext", "mtr", "munder", "munderover", "semantics"]);
const Namespaces = {
  svg: "http://www.w3.org/2000/svg",
  mathml: "http://www.w3.org/1998/Math/MathML",
  xlink: "http://www.w3.org/1999/xlink",
  xml: "http://www.w3.org/XML/1998/namespace"
};
const VoidElements = /*#__PURE__*/new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RawTextElements = /*#__PURE__*/new Set(["style", "script", "noscript", "template", "textarea", "title"]);
const DOMElements = /*#__PURE__*/new Set(/*#__PURE__*/"a,abbr,acronym,address,applet,area,article,aside,audio,b,base,basefont,bdi,bdo,bgsound,big,blink,blockquote,body,br,button,canvas,caption,center,cite,code,col,colgroup,content,data,datalist,dd,del,details,dfn,dialog,dir,div,dl,dt,em,embed,fieldset,figcaption,figure,font,footer,form,frame,frameset,h1,h2,h3,h4,h5,h6,head,header,hgroup,hr,html,i,iframe,image,img,input,ins,isindex,kbd,keygen,label,legend,li,link,listing,main,map,mark,marquee,math,menu,menuitem,meta,meter,multicol,nav,nextid,nobr,noembed,noframes,noindex,noscript,object,ol,optgroup,option,output,p,param,picture,plaintext,portal,pre,progress,q,rb,rp,rt,rtc,ruby,s,samp,script,search,section,select,shadow,slot,small,source,spacer,span,strike,strong,style,sub,summary,sup,svg,table,tbody,td,template,textarea,tfoot,th,thead,time,title,tr,track,tt,u,ul,var,video,wbr,webview,xmp".split(","));
const COMPOSED_BODY_FRAMING = /*#__PURE__*/new Set(["content-length", "content-encoding", "transfer-encoding"]);
function isHttpNavigationTarget(target) {
  try {
    const protocol = new URL(target, "http://base.invalid").protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
function isEventName(name) {
  let c;
  return name.startsWith("on") && (c = name.charCodeAt(2)) > 64 && c < 91;
}

const transparentOptions = {
  transparent: true,
  sync: true
};
const syncOptions = {
  sync: true
};
function effect(fn, effectFn, options) {
  const nodeOptions = options ? {
    sync: true,
    ...options,
    transparent: !options.scope
  } : transparentOptions;
  createRenderEffect(fn, effectFn, nodeOptions);
}
function memo(fn) {
  return getOwner() ? createMemo(() => fn(), syncOptions) : fn;
}

const REQUEST_ERROR_HOOK = Symbol.for("solid-js/server/request-error-hook");
function hooks() {
  const g = globalThis;
  return g[REQUEST_ERROR_HOOK] || (g[REQUEST_ERROR_HOOK] = new WeakMap());
}
function setRequestErrorHook(event, hook) {
  if (hook !== undefined) hooks().set(event, hook);
}

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;
const ZERO_TRACE = "00000000000000000000000000000000";
const ZERO_SPAN = "0000000000000000";
function parseTraceparent(value) {
  if (!value) return undefined;
  const m = TRACEPARENT.exec(value.trim());
  if (!m) return undefined;
  const [, version, traceId, parentId, flags, rest] = m;
  if (version === "ff") return undefined;
  if (version === "00" && rest !== undefined) return undefined;
  if (traceId === ZERO_TRACE || parentId === ZERO_SPAN) return undefined;
  return {
    traceId,
    parentId,
    sampled: (parseInt(flags, 16) & 1) === 1
  };
}
function randomHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes; i += 4) out += (Math.random() * 0x100000000 >>> 0).toString(16).padStart(8, "0");
  return out.length === bytes * 2 ? out : out.slice(0, bytes * 2);
}
function randomTraceId() {
  let id = randomHex(16);
  while (id === ZERO_TRACE) id = randomHex(16);
  return id;
}
function randomSpanId() {
  let id = randomHex(8);
  while (id === ZERO_SPAN) id = randomHex(8);
  return id;
}
function formatTraceparent(context) {
  return `00-${context.traceId}-${context.spanId}-${context.sampled === true ? "01" : "00"}`;
}
const RECORDS_KEY = Symbol.for("@solidjs/web/trace/records");
function records() {
  const g = globalThis;
  return g[RECORDS_KEY] || (g[RECORDS_KEY] = new WeakMap());
}
function traceFor(key, request) {
  const store = records();
  let record = store.get(key);
  if (record) return record;
  const headers = request ? request.headers : undefined;
  const incoming = headers ? parseTraceparent(headers.get("traceparent")) : undefined;
  const context = {
    traceId: incoming ? incoming.traceId : randomTraceId(),
    spanId: randomSpanId(),
    entries: {}
  };
  if (incoming) {
    context.parentId = incoming.parentId;
    context.sampled = incoming.sampled;
  }
  if (headers) {
    const state = headers.get("tracestate");
    if (state) context.state = state;
    const baggage = headers.get("baggage");
    if (baggage) context.baggage = baggage;
  }
  let answered = false;
  context.entries.traceparent = formatTraceparent(context);
  record = {
    context,
    emit: incoming !== undefined && incoming.sampled || answered,
    timing: []
  };
  store.set(key, record);
  return record;
}
function traceForEvent(event) {
  return traceFor(event.request || event, event.request);
}
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
function splitServerTiming(value) {
  const entries = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) {
      if (c === "\\") i++;else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;else if (c === ",") {
      entries.push(value.slice(start, i));
      start = i + 1;
    }
  }
  entries.push(value.slice(start));
  return entries;
}
function metricName(entry) {
  return entry.split(";")[0].trim().toLowerCase();
}
function namesOnServerTiming(headers) {
  const names = new Set();
  const existing = headers.get("server-timing");
  if (existing) {
    for (const entry of splitServerTiming(existing)) {
      const name = metricName(entry);
      if (name) names.add(name);
    }
  }
  return names;
}
function quoteDesc(value) {
  return value.replace(/[\x00-\x1f\x7f]/g, "").replace(/[^\x20-\x7e]/g, "?").replace(/[\\"]/g, m => "\\" + m);
}
function shellMs(record) {
  return record.render !== undefined ? record.render.shellMs : undefined;
}
function hasServerTiming(record) {
  return record.emit || record.timing.length > 0 || shellMs(record) !== undefined;
}
function appendTraceServerTiming(headers, record) {
  if (record.emit) {
    const entries = record.context.entries;
    let present;
    for (const name in entries) {
      if (!TOKEN.test(name)) continue;
      if (!present) present = namesOnServerTiming(headers);
      if (present.has(name.toLowerCase())) continue;
      headers.append("Server-Timing", `${name};desc="${quoteDesc(entries[name])}"`);
      present.add(name.toLowerCase());
    }
  }
  const shell = shellMs(record);
  if (shell !== undefined) headers.append("Server-Timing", formatMetric("solid-shell", shell));
  for (const work of record.timing) headers.append("Server-Timing", metricOf(work));
}
function metricOf(work) {
  if (work.type === "invocation") return formatMetric("solid-invocation", work.event.durationMs, work.event.id);
  const boundary = work.event;
  return formatMetric("solid-boundary", boundary.durationMs, boundary.ownerPath !== undefined ? boundary.ownerPath.join(" > ") : boundary.id);
}
function formatMetric(name, dur, desc) {
  let out = `${name};dur=${Math.round(dur * 10) / 10}`;
  if (desc) out += `;desc="${quoteDesc(desc)}"`;
  return out;
}
function mergeServerTiming(target, value) {
  const present = namesOnServerTiming(target);
  for (const entry of splitServerTiming(value)) {
    const trimmed = entry.trim();
    const name = metricName(trimmed);
    if (!name || present.has(name)) continue;
    target.append("Server-Timing", trimmed);
  }
}
function escapeAttr(value) {
  return value.replace(/[&"<>]/g, c => c === "&" ? "&amp;" : c === '"' ? "&quot;" : c === "<" ? "&lt;" : "&gt;");
}
function traceMetaMarkup(record) {
  if (!record.emit) return "";
  let markup = "";
  const entries = record.context.entries;
  for (const name in entries) {
    if (!TOKEN.test(name)) continue;
    markup += `<meta name="${name}" content="${escapeAttr(entries[name])}">`;
  }
  return markup;
}
function sharedCacheMayStore(cacheControl, cdnCacheControl) {
  return mayStore(cacheControl, true) || mayStore(cdnCacheControl, false);
}
const DIRECTIVE = /([^\s=,]+)\s*(=\s*(?:"(?:[^"\\]|\\.)*"?|[^,]*))?/g;
function mayStore(value, asks) {
  if (value === null) return false;
  let shared = !asks;
  for (const [, directive, argument] of value.matchAll(DIRECTIVE)) {
    const name = directive.toLowerCase();
    if (name === "no-store" || name === "private" && !argument) return false;
    if (name === "public" || name === "s-maxage") shared = true;
  }
  return shared;
}
function withholdForSharedCache(record, event) {
  const headers = event && event.response && event.response.headers;
  if (record.emit && headers && sharedCacheMayStore(headers.get("Cache-Control"), headers.get("CDN-Cache-Control"))) record.emit = false;
}

const DESCEND = Symbol("descend");
const CYCLE = {};
const TRACK = 16;
function rewriteTree(value, visit, withPath) {
  if (value === null || typeof value !== "object") return value;
  const path = undefined;
  const state = {
    memo: undefined,
    ancestors: undefined
  };
  try {
    return cow(value, visit, path, 0, state);
  } catch (err) {
    if (err !== CYCLE) throw err;
  }
  const memo = state.memo || (state.memo = new Map());
  const marks = {
    at: new Map(),
    stack: [],
    changed: new Set(),
    next: 0
  };
  mark(value, visit, path, memo, marks);
  return clone(value, memo, marks.changed);
}
function shape(value) {
  return Array.isArray(value) ? 1 : Object.getPrototypeOf(value) === Object.prototype ? 2 : 0;
}
function cow(value, visit, path, depth, state) {
  const memo = state.memo;
  if (memo !== undefined && memo.has(value)) return memo.get(value);
  const r = visit(value, path);
  if (r !== DESCEND) {
    if (r !== value) (memo || (state.memo = new Map())).set(value, r);
    return r;
  }
  const s = shape(value);
  if (s === 0) return value;
  let ancestors;
  if (depth >= TRACK) {
    ancestors = state.ancestors || (state.ancestors = new Set());
    if (ancestors.has(value)) throw CYCLE;
    ancestors.add(value);
  }
  let out = value;
  if (s === 1) {
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (c === null || typeof c !== "object") continue;
      const next = cow(c, visit, undefined , depth + 1, state);
      if (next !== c) {
        if (out === value) out = value.slice();
        out[i] = next;
      }
    }
  } else {
    for (const k of Object.keys(value)) {
      const c = value[k];
      if (c === null || typeof c !== "object") continue;
      const next = cow(c, visit, undefined , depth + 1, state);
      if (next !== c) {
        if (out === value) out = {
          ...value
        };
        out[k] = next;
      }
    }
  }
  if (ancestors !== undefined) ancestors.delete(value);
  return out;
}
function mark(value, visit, path, memo, m) {
  const seen = m.at.get(value);
  if (seen !== undefined) return seen;
  if (memo.has(value)) return -1;
  const r = visit(value, path);
  if (r !== DESCEND) {
    memo.set(value, r);
    return -1;
  }
  const s = shape(value);
  if (s === 0) return -1;
  const index = m.next++;
  let low = index;
  let changed = false;
  let open = false;
  const keys = s === 1 ? value : Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = s === 1 ? i : keys[i];
    const c = value[k];
    if (c === null || typeof c !== "object") continue;
    if (!open) {
      open = true;
      m.at.set(value, index);
      m.stack.push(value);
    }
    const l = mark(c, visit, undefined , memo, m);
    if (l >= 0 && l < low) low = l;
    if (memo.has(c) && memo.get(c) !== c || l === Infinity && m.changed.has(c)) changed = true;
  }
  if (!open) return -1;
  if (low === index) {
    m.at.set(value, Infinity);
    if (m.stack[m.stack.length - 1] === value) {
      m.stack.pop();
      if (changed) m.changed.add(value);
      return Infinity;
    }
    const members = m.stack.splice(m.stack.lastIndexOf(value));
    if (!changed) for (const n of members) if (m.changed.has(n)) {
      changed = true;
      break;
    }
    for (const n of members) {
      m.at.set(n, Infinity);
      if (changed) m.changed.add(n);
    }
    return Infinity;
  }
  if (changed) m.changed.add(value);
  return low;
}
function clone(value, memo, changed) {
  if (memo.has(value)) return memo.get(value);
  if (!changed.has(value)) return value;
  const out = Array.isArray(value) ? value.slice() : {
    ...value
  };
  memo.set(value, out);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (c !== null && typeof c === "object") out[i] = clone(c, memo, changed);
    }
  } else {
    for (const k of Object.keys(value)) {
      const c = value[k];
      if (c !== null && typeof c === "object") out[k] = clone(c, memo, changed);
    }
  }
  return out;
}

const STATE = Symbol.for("solid.container-trace-state");
const state = globalThis[STATE] || (globalThis[STATE] = {
  materialized: new WeakMap(),
  materializedValues: new WeakSet()
});
function setContainerTraceResolver(fn) {
  state.resolveTrace = fn;
}
function setAsyncIterableSharer(fn) {
  state.shareIterable = fn;
}
function setContainerTraceStreamMint(fn) {
  state.streamOf = fn;
}
const TRACE = Symbol.for("solid.container-trace");
function toBorderForm(value, envelopeContainers) {
  if (value == null || typeof value !== "object") return value;
  const share = state.shareIterable;
  if (!share) return value;
  return rewriteTree(value, v => {
    if (share && isShareableIterable(v)) return share(v);
    return DESCEND;
  });
}
function isShareableIterable(value) {
  try {
    return typeof value[Symbol.asyncIterator] === "function" && !(typeof ReadableStream !== "undefined" && value instanceof ReadableStream);
  } catch {
    return false;
  }
}
function materialize(marker, claiming) {
  let value = state.materialized.get(marker.$tr);
  if (value === undefined) {
    value = state.materializeTrace(marker, claiming);
    state.materialized.set(marker.$tr, value);
    if (value !== null && typeof value === "object") state.materializedValues.add(value);
  }
  return value;
}
function parseTrace(value, ctx) {
  const trace = value[TRACE];
  const sub = trace.subscribe();
  return {
    a: trace.array ? 1 : 0,
    i: ctx.parse(state.streamOf ? state.streamOf(sub) : sub)
  };
}
const ContainerTracePlugin = {
  tag: "solid/container-trace",
  test(value) {
    return value != null && typeof value === "object" && TRACE in value;
  },
  parse: {
    sync() {
      throw new Error("A reactive container can only be serialized by a streaming serializer.");
    },
    async async(value, ctx) {
      const trace = value[TRACE];
      const sub = trace.subscribe();
      return {
        a: trace.array ? 1 : 0,
        i: await ctx.parse(state.streamOf ? state.streamOf(sub) : sub)
      };
    },
    stream: parseTrace
  },
  serialize(node, ctx) {
    return "{$tr:" + ctx.serialize(node.i) + ",$ta:" + node.a + "}";
  },
  deserialize(node, ctx) {
    const iterable = ctx.deserialize(node.i);
    const marker = {
      $tr: iterable,
      $ta: node.a
    };
    return state.materializeTrace ? materialize(marker) : marker;
  }
};

setContainerTraceStreamMint(iterable => {
  const stream = createStream();
  (async () => {
    try {
      for await (const value of iterable) stream.next(value);
      stream.return(undefined);
    } catch (error) {
      stream.throw(error);
    }
  })();
  return stream;
});
const DEFAULT_WEB_PLUGINS = /* @__PURE__ */Object.freeze([AbortSignalPlugin,
CustomEventPlugin, DOMExceptionPlugin, EventPlugin,
FormDataPlugin, HeadersPlugin, ReadableStreamPlugin, RequestPlugin, ResponsePlugin, URLSearchParamsPlugin, URLPlugin,
ContainerTracePlugin]);
function resolveSerializerPlugins(customPlugins) {
  return customPlugins ? [...customPlugins, ...DEFAULT_WEB_PLUGINS] : [...DEFAULT_WEB_PLUGINS];
}

const defaultDisabledFeatures = () => Feature.AggregateError | Feature.BigIntTypedArray;
const serializeOnlyDisabledFeatures = serializeErrorStacks => (process.env.NODE_ENV === "development" ) ? 0 : Feature.ErrorPrototypeStack;
const HYDRATION_GLOBAL = "_$HY.r";
function createKeyedSerializer(serialize, onError, onDone) {
  const cancels = new Set();
  let pendingWrites = 0;
  let flushed = false;
  let done = false;
  let closed = false;
  const maybeDone = () => {
    if (flushed && pendingWrites === 0 && !done) {
      done = true;
      onDone && onDone();
    }
  };
  return {
    write(key, value) {
      if (flushed) return;
      pendingWrites++;
      let settled = false;
      let failed = false;
      let cancel = null;
      const settle = () => {
        if (settled) return;
        settled = true;
        if (cancel) cancels.delete(cancel);
        pendingWrites--;
        maybeDone();
      };
      let stream;
      try {
        stream = serialize(key, value, {
          onError: onError && (err => {
            failed = true;
            onError(err, key);
            if (cancel) {
              cancel();
              settle();
            }
          }),
          onDone: settle
        }, () => !closed);
      } catch (err) {
        settle();
        throw err;
      }
      if (settled) return;
      if (closed || failed) {
        stream();
        settle();
        return;
      }
      cancel = stream;
      cancels.add(cancel);
    },
    flush() {
      flushed = true;
      maybeDone();
    },
    close() {
      closed = flushed = true;
      for (const cancel of cancels) cancel();
      cancels.clear();
      if (!done) {
        done = true;
        onDone && onDone();
      }
    }
  };
}
const KEY_ESCAPES = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\b": "\\b",
  "\t": "\\t",
  "\f": "\\f",
  "<": "\\x3C",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029"
};
const serializeKey = key => ("" + key).replace(/["\\\n\r\b\t\f<\u2028\u2029]/g, c => KEY_ESCAPES[c]);
function createHydrationSerializer({
  onData,
  onDone,
  scopeId,
  onError,
  plugins,
  late
}) {
  const resolvedPlugins = resolveSerializerPlugins(plugins);
  const disabledFeatures = defaultDisabledFeatures() | serializeOnlyDisabledFeatures();
  const refs = new Map();
  const serialize = (key, value, callbacks, live) => crossSerializeStream(value, {
    scopeId,
    refs,
    plugins: resolvedPlugins,
    disabledFeatures,
    onSerialize(data, initial) {
      if (!live()) return;
      onData(initial ? HYDRATION_GLOBAL + '["' + serializeKey(key) + '"]=' + data : data);
    },
    ...callbacks
  });
  return createKeyedSerializer(late ? late(serialize, refs, onData, scopeId) : serialize, onError, onDone);
}
function rejectUnserializedKey(serialize, refs, onData, scopeId, plain) {
  let taken = 0;
  let fresh = [];
  const set = refs.set;
  refs.set = (value, id) => {
    taken++;
    fresh.push(value);
    return set.call(refs, value, id);
  };
  Object.defineProperty(refs, "size", {
    get: () => taken
  });
  return (key, value, callbacks, live) => {
    const sent = [];
    const failed = () => {
      for (const ref of fresh) refs.delete(ref);
      fresh = [];
      const ids = new Set();
      for (const ref of sent) {
        const id = refs.get(ref);
        if (ref instanceof Promise) ids.add(id + 1);else if (isStream(ref) || Object.getPrototypeOf(ref) === Object.prototype && !Object.keys(ref).length) ids.add(id);
      }
      if (!ids.size) return;
      const text = plain && plain(key);
      const body = "for(const i of[" + [...ids] + "]){const v=$R[i];v&&(v.f?" + (text === undefined ? "v.f(e)" : "(v.f(e),v.p.s||(v.p.s=2,v.p.v=e))") + ":v.throw&&v.throw(e))}";
      const message = JSON.stringify(text === undefined ? "Serialization failed: the hydration value for key " + JSON.stringify(key) + " could not be serialized on the server" : text).replace(/[<\u2028\u2029]/g, c => KEY_ESCAPES[c]);
      onData("($R=>{const e=new Error(" + message + ");" + body + "})(" + (scopeId == null ? "$R" : '$R["' + serializeKey(scopeId) + '"]') + ")");
    };
    return serialize(key, value, {
      ...callbacks,
      onError: callbacks.onError && (err => {
        if (live()) failed();
        callbacks.onError(err);
      })
    },
    () => {
      if (!live()) return false;
      sent.push(...fresh);
      fresh = [];
      return true;
    });
  };
}
function getLocalHeaderScript(id) {
  return getCrossReferenceHeader(id) + ";";
}

const ENVELOPE = Symbol.for("solid.ResponseEnvelope");
let EnvelopeClass;
const ResponseEnvelope = function ResponseEnvelope(response, value) {
  if (!EnvelopeClass) {
    EnvelopeClass = class extends Response {
      constructor(response, value) {
        super(response ? response.body : null, response && {
          status: response.status,
          statusText: response.statusText,
          headers: copyHeaders(response.headers)
        });
        this.response = response ? this : undefined;
        this.value = value;
      }
    };
    EnvelopeClass.prototype[ENVELOPE] = true;
  }
  return new EnvelopeClass(response, value);
};
function isResponseEnvelope(value) {
  return !!(value && typeof value === "object" && value[ENVELOPE]);
}
const HREF = Symbol.for("solid.Href");
function isHref(value) {
  return !!(value && (typeof value === "object" || typeof value === "function") && value[HREF]);
}
const SAFE_ERROR = Symbol.for("solid.SafeError");
function markSafeError(error) {
  if (error && (typeof error === "object" || typeof error === "function")) {
    Object.defineProperty(error, SAFE_ERROR, {
      value: true,
      enumerable: false,
      configurable: true
    });
  }
  return error;
}
function isSafeError(value) {
  return !!(value && (typeof value === "object" || typeof value === "function") && value[SAFE_ERROR]);
}
const REVALIDATE_HEADER = "X-Revalidate";
const REVALIDATE_ALL = "*";
const RESPONSE_HEADER_VALUE_LIMIT = 4096;
function copyHeaders(init) {
  const source = init;
  if (!source || !source.getSetCookie) return new Headers(init);
  const headers = new Headers();
  source.forEach((value, key) => {
    if (key !== "set-cookie") headers.append(key, value);
  });
  for (const cookie of source.getSetCookie()) headers.append("Set-Cookie", cookie);
  return headers;
}
function initWithRevalidate(init = {}) {
  const resolved = typeof init === "number" ? {
    status: init
  } : init;
  const {
    revalidate,
    ...responseInit
  } = resolved;
  const headers = copyHeaders(responseInit.headers);
  if (revalidate !== undefined) {
    const list = Array.isArray(revalidate) ? revalidate : [revalidate];
    if (list.length > 1 && list.includes(REVALIDATE_ALL)) {
      throw new TypeError(`revalidate names "${REVALIDATE_ALL}" alongside other keys; "${REVALIDATE_ALL}" already ` + `means every entry and stands alone — pass revalidate: "${REVALIDATE_ALL}" or the named keys.`);
    }
    const keys = list.join(",");
    if (keys.length > RESPONSE_HEADER_VALUE_LIMIT) {
      throw new TypeError(`revalidate names ${keys.length} characters of cache keys; past ` + `${RESPONSE_HEADER_VALUE_LIMIT} the ${REVALIDATE_HEADER} header would overflow ` + `receivers (an 8 KiB proxy buffer holds the whole header block) and the response ` + `dies at the socket after the mutation committed. Split the invalidation across ` + `calls or use coarser keys — a dropped key would be a silently stale cache, so ` + `the runtime refuses rather than trims.`);
    }
    headers.set(REVALIDATE_HEADER, keys.trim() ? keys : ",");
  }
  return {
    responseInit,
    headers
  };
}
function redirect(url, init = 302) {
  if (typeof url !== "string" && !isHref(url)) {
    throw new TypeError("redirect() expects a string URL or an Href-branded value (Symbol.for('solid.Href')).");
  }
  const {
    responseInit,
    headers
  } = initWithRevalidate(init);
  if (responseInit.status === undefined) {
    responseInit.status = 302;
  }
  const target = typeof url === "string" ? url : url[HREF];
  const location = typeof target === "string" ? target : String(url);
  const encoded = location.replace(/[^\x00-\x7f]/gu, encodeURIComponent);
  if (encoded.length > RESPONSE_HEADER_VALUE_LIMIT) {
    throw new TypeError(`redirect() target is ${encoded.length} characters; past ` + `${RESPONSE_HEADER_VALUE_LIMIT} the Location header (and the scripted transport's ` + `redirect header) would overflow receivers and the response dies at the socket. ` + `A target this size is usually unbounded input echoed into the url — carry the ` + `state server-side instead. Refused rather than trimmed: a cut target is a ` + `different address.`);
  }
  headers.set("Location", encoded);
  return new Response(null, {
    ...responseInit,
    headers
  });
}
function reload(init = {}) {
  const {
    responseInit,
    headers
  } = initWithRevalidate(init);
  return new Response(null, {
    ...responseInit,
    headers
  });
}
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
function respond(value, init = {}) {
  const {
    responseInit,
    headers
  } = initWithRevalidate(init);
  for (const header of COMPOSED_BODY_FRAMING) headers.delete(header);
  if (NULL_BODY_STATUSES.has(responseInit.status)) {
    return new ResponseEnvelope(new Response(null, {
      ...responseInit,
      headers
    }), value);
  }
  headers.set("Content-Type", "application/json");
  return new ResponseEnvelope(new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));
      controller.close();
    }
  }), {
    ...responseInit,
    headers
  }), value);
}

const SERVER_FUNCTION_METADATA = Symbol.for("solid.ServerFunctionMetadata");
function getServerFunctionMetadata(fn) {
  if (typeof fn !== "function") return undefined;
  return fn[SERVER_FUNCTION_METADATA] || undefined;
}
function isServerFunction(fn) {
  return typeof fn === "function" && !!fn[SERVER_FUNCTION_METADATA];
}
const SERVER_FUNCTION_RPC = Symbol.for("solid.ServerFunctionRPC");
function getServerFunctionRPC() {
  return globalThis[SERVER_FUNCTION_RPC];
}

function parseCookieHeader(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = decodeSafe(part.slice(0, eq).trim());
    let value = part.slice(eq + 1).trim();
    if (value.length > 1 && value[0] === '"' && value[value.length - 1] === '"') {
      value = value.slice(1, -1);
    }
    cookies[name] = decodeSafe(value);
  }
  return cookies;
}
function decodeSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
function serializeCookie(name, value, options = {}) {
  let cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  cookie += `; Path=${options.path === undefined ? "/" : options.path}`;
  if (options.domain) cookie += `; Domain=${options.domain}`;
  if (options.maxAge !== undefined) cookie += `; Max-Age=${Math.trunc(options.maxAge)}`;
  if (options.expires) cookie += `; Expires=${options.expires.toUTCString()}`;
  if (options.httpOnly) cookie += "; HttpOnly";
  if (options.secure) cookie += "; Secure";
  if (options.partitioned) cookie += "; Partitioned";
  if (options.sameSite) {
    const sameSite = options.sameSite.toLowerCase();
    cookie += `; SameSite=${sameSite === "none" ? "None" : sameSite === "strict" ? "Strict" : "Lax"}`;
  }
  return cookie;
}
const FLASH_COOKIE = "flash";
const FLASH_MATCHER = /(?:^|;\s*)flash=([^;]+)/;
function hasFlashCookie(cookieHeader) {
  return !!cookieHeader && FLASH_MATCHER.test(cookieHeader);
}
function clearFlashCookie() {
  return `${FLASH_COOKIE}=; Max-Age=0; Path=/`;
}

const ERROR_HEADER = "X-Server-Function-Error";
const BODY_FORMAT_HEADER = "X-Server-Function-Format";
const REDIRECT_HEADER = "X-Server-Function-Redirect";
const SINGLE_FLIGHT_HEADER = "X-Single-Flight";

const HEAD_ELIGIBLE_TAGS = new Set(["title", "meta", "link", "style", "script", "base"]);
const HEAD_ATTR_NAME = /^[a-zA-Z_][a-zA-Z0-9_:.-]*$/;
const RESOURCE_LINK_RELS = new Set(["preload", "modulepreload", "prefetch", "preconnect", "dns-prefetch", "stylesheet"]);
const RESOURCE_QUALIFIERS = ["as", "crossorigin", "type", "media", "imagesrcset", "imagesizes"];
const STYLESHEET_FETCH_META = new Set(["crossorigin", "integrity", "referrerpolicy", "fetchpriority"]);
function evalHeadValue(v) {
  return typeof v === "function" ? v() : v;
}
function evalHeadProps(props, presets) {
  const out = {};
  for (const name in props) out[name] = presets && name in presets ? presets[name] : evalHeadValue(props[name]);
  return out;
}
function classifyHeadTag(desc) {
  const tag = desc.tag;
  if (tag === "link") {
    const rel = evalHeadValue(desc.props && desc.props.rel);
    return {
      resource: RESOURCE_LINK_RELS.has(rel),
      rel
    };
  }
  if (tag === "style") return {
    resource: !!(desc.props && "href" in desc.props)
  };
  if (tag === "script") return {
    resource: !!(desc.props && "src" in desc.props)
  };
  return {
    resource: false
  };
}
function qualifierValue(name, value) {
  if (value == null || value === false) return null;
  if (name === "imagesrcset" || name === "imagesizes") return typeof value === "string" && value !== "" ? value : null;
  const v = value === true ? "" : String(value);
  if (name === "as") return asciiLowerCase(v);
  if (name !== "crossorigin") return v;
  return v.length === 15 && v.toLowerCase() === "use-credentials" ? v.toLowerCase() : "anonymous";
}
function asciiLowerCase(value) {
  return value.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 32));
}
const JSON_SCRIPT_TYPE = /^(?:importmap|speculationrules)$|^[\t\n\r ]*(?:application\/json|text\/json|[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]*\+json)[\t\n\r ]*(?:;|$)/i;
function headBodyText(tag, props, text) {
  return tag === "script" && JSON_SCRIPT_TYPE.test(String(props.type)) ? text.replace(/</g, "\\u003C") : text;
}
function resourceIdentity(tag, props) {
  const url = String(props.href || props.src || "");
  let id = "res:" + tag + ":" + (props.rel || "") + ":" + url.length + ":" + url;
  for (let i = 0; i < RESOURCE_QUALIFIERS.length; i++) {
    const q = RESOURCE_QUALIFIERS[i];
    const value = qualifierValue(q, props[q]);
    if (value !== null) id += ":" + q + "=" + value.length + ":" + value;
  }
  return id;
}
function replaceableIdentity(tag, props, key, unique) {
  if (tag === "title") return "title";
  if (tag === "base") return "base";
  if (tag === "meta" && props.charset != null) return "charset";
  if (key != null) return tag + ":key:" + key;
  if (tag === "meta") {
    for (const ns of ["name", "property", "http-equiv"]) if (props[ns] != null) return "meta:" + ns + ":" + props[ns] + (props.media != null ? ":media=" + props.media : "");
    return unique;
  }
  if (tag === "link") {
    const rel = props.rel || "";
    if (rel === "icon" || rel === "apple-touch-icon") return "link:" + rel + (props.sizes != null ? ":sizes=" + props.sizes : "") + (props.type != null ? ":type=" + props.type : "");
    return "link:" + rel + ":" + (props.href || "");
  }
  return unique;
}
function resolveHead(groups) {
  const winners = new Map();
  const sorted = groups.slice().sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < sorted.length; i++) {
    const group = sorted[i];
    const byIdentity = new Map();
    for (let j = 0; j < group.tags.length; j++) {
      const t = group.tags[j];
      let list = byIdentity.get(t.identity);
      if (!list) byIdentity.set(t.identity, list = []);
      list.push(t);
    }
    for (const [identity, tags] of byIdentity) {
      if (identity === "title") {
        winners.set(identity, {
          seq: group.seq,
          tags: [tags[tags.length - 1]]
        });
      } else {
        winners.set(identity, {
          seq: group.seq,
          tags
        });
      }
    }
  }
  return winners;
}

const renderConfig = sharedConfig;
function joinAssetPath(base, file) {
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(file)) return file;
  if (typeof base !== "string" || !base) base = "/";
  if (base[base.length - 1] !== "/") base += "/";
  return base + (file[0] === "/" ? file.slice(1) : file);
}
function resolveAssets(moduleUrl, manifest) {
  if (!manifest) return null;
  const base = manifest._base;
  const entry = manifest[moduleUrl];
  if (!entry || typeof entry !== "object") return null;
  const css = [];
  const js = [];
  let preloads;
  const visited = new Set();
  const walk = key => {
    if (visited.has(key)) return;
    visited.add(key);
    const e = manifest[key];
    if (!e || typeof e !== "object") return;
    js.push(joinAssetPath(base, e.file));
    if (e.css) for (let i = 0; i < e.css.length; i++) css.push(joinAssetPath(base, e.css[i]));
    if (e.preloads) {
      for (let i = 0; i < e.preloads.length; i++) {
        const link = e.preloads[i];
        const href = link && typeof link.href === "string" && link.href;
        const srcset = link && typeof link.imagesrcset === "string" && link.imagesrcset;
        if (!href && !srcset) continue;
        if (!preloads) preloads = [];
        if (href) preloads.push({
          ...link,
          href: joinAssetPath(base, href)
        });else {
          const {
            href: bad,
            ...rest
          } = link;
          preloads.push(rest);
        }
      }
    }
    if (e.imports) for (let i = 0; i < e.imports.length; i++) walk(e.imports[i]);
  };
  walk(moduleUrl);
  const assets = {
    js,
    css
  };
  if (preloads) assets.preloads = preloads;
  return assets;
}
function registerEntryAssets(manifest, noScripts) {
  if (!manifest || typeof manifest === "function" || typeof manifest.resolve === "function") return;
  const ctx = sharedConfig.context;
  if (!ctx?.registerAsset) return;
  for (const key in manifest) {
    const entry = manifest[key];
    if (entry && entry.isEntry) {
      const assets = resolveAssets(key, manifest);
      if (assets) {
        if (assets.preloads) for (let i = 0; i < assets.preloads.length; i++) ctx.registerAsset("preload", assets.preloads[i]);
        for (let i = 0; i < assets.css.length; i++) ctx.registerAsset("style", assets.css[i]);
        for (let i = 1; i < assets.js.length; i++) ctx.registerAsset("module", assets.js[i], true);
        appendEntryLinkHeader(assets, noScripts);
      }
      return;
    }
  }
}
function linkTarget(url) {
  return `<${url.replace(/[^!-~]|[<>]/gu, encodeLinkChar)}>`;
}
function encodeLinkChar(c) {
  try {
    return encodeURIComponent(c);
  } catch {
    return "%EF%BF%BD";
  }
}
function appendEntryLinkHeader(assets, noScripts) {
  const response = peekRequestEvent()?.response;
  if (!response || response.committed || !response.headers) return;
  const headers = response.headers;
  const existing = headers.get("link") || "";
  const links = [];
  const add = (url, params) => {
    const target = linkTarget(url);
    if (!existing.includes(target)) links.push(`${target}; ${params}`);
  };
  for (let i = 0; i < assets.css.length; i++) add(assets.css[i], "rel=preload; as=style");
  if (!noScripts) for (let i = 0; i < assets.js.length; i++) add(assets.js[i], "rel=preload; as=script; crossorigin");
  if (links.length) headers.append("link", links.join(", "));
}
function createAssetTracking(lowPriorityPreloads) {
  const boundaryModules = new Map();
  const boundaryStyles = new Map();
  const emittedAssets = new Set();
  const inlineStyles = new Map();
  let currentBoundaryId = null;
  return {
    boundaryModules,
    boundaryStyles,
    emittedAssets,
    inlineStyles,
    preloadLinks: null,
    lowModules: lowPriorityPreloads !== false ? new Set() : null,
    registerInlineStyle(desc) {
      let entry = inlineStyles.get(desc.id);
      if (!entry) {
        entry = {
          id: desc.id,
          content: desc.content || "",
          attrs: desc.attrs,
          emitted: false
        };
        inlineStyles.set(desc.id, entry);
      }
      if (currentBoundaryId) {
        let styles = boundaryStyles.get(currentBoundaryId);
        if (!styles) {
          styles = new Set();
          boundaryStyles.set(currentBoundaryId, styles);
        }
        styles.add(entry);
      }
      return entry;
    },
    get currentBoundaryId() {
      return currentBoundaryId;
    },
    set currentBoundaryId(v) {
      currentBoundaryId = v;
    },
    registerModule(key, entryUrl) {
      const id = currentBoundaryId || "";
      let map = boundaryModules.get(id);
      if (!map) {
        map = {};
        boundaryModules.set(id, map);
      }
      map[key] = entryUrl;
    },
    getBoundaryModules(id) {
      return boundaryModules.get(id) || null;
    },
    getBoundaryStyles(id) {
      return boundaryStyles.get(id) || null;
    }
  };
}
function warnUnresolvedModuleAssets(moduleUrl, warned) {
  if (warned.has(moduleUrl)) return;
  warned.add(moduleUrl);
  console.error(`Asset manifest returned no client assets for module "${moduleUrl}". ` + "If this module is a server-rendered lazy() component, its entry will be missing from " + "the serialized hydration asset map, the client will be unable to preload it, and " + "hydration will fail with 'lazy() module \"…\" was not preloaded before hydration'. " + "This means the integration's asset resolver (dev manifest bridge or build client " + "manifest) failed to answer for this module — check the integration's server logs, " + "restart the dev server, or verify the module is included in the client build.");
}
function guardResolvedAssets(moduleUrl, result, warned) {
  if (result && typeof result.then === "function") {
    return result.then(assets => {
      if (!assets || !assets.js || !assets.js.length) warnUnresolvedModuleAssets(moduleUrl, warned);
      return assets;
    });
  }
  if (!result || !result.js || !result.js.length) warnUnresolvedModuleAssets(moduleUrl, warned);
  return result;
}
function applyAssetTracking(context, tracking, manifest, noScripts) {
  const warned = new Set();
  const guard = noScripts ? resolve => resolve : resolve => moduleUrl => guardResolvedAssets(moduleUrl, resolve(moduleUrl), warned);
  Object.defineProperty(context, "_currentBoundaryId", {
    get() {
      return tracking.currentBoundaryId;
    },
    set(v) {
      tracking.currentBoundaryId = v;
    },
    configurable: true,
    enumerable: true
  });
  context.registerModule = tracking.registerModule;
  context.getBoundaryModules = tracking.getBoundaryModules;
  context._lazyAssets = new Map();
  if (typeof manifest === "function") {
    context.resolveAssets = guard(manifest);
  } else if (manifest && typeof manifest.resolve === "function") {
    context.resolveAssets = guard(key => manifest.resolve(key));
    if (typeof manifest.resolveSync === "function") {
      context.resolveAssetsSync = key => manifest.resolveSync(key);
    }
  } else if (manifest) {
    const resolve = moduleUrl => resolveAssets(moduleUrl, manifest);
    context.resolveAssets = guard(resolve);
    context.resolveAssetsSync = resolve;
  }
}
function isCssUrl(url) {
  const q = url.search(/[?#]/);
  return (q === -1 ? url : url.slice(0, q)).endsWith(".css");
}
const RESPONSIVE_ATTRIBUTES = ["imagesrcset", "imagesizes"];
function isSetAttr(value) {
  return value != null && value !== false && value !== "";
}
const PRELOAD_LINK_ATTRIBUTES = ["type", "crossorigin", "integrity", "referrerpolicy", "fetchpriority", "media", "imagesrcset", "imagesizes"];
const SSR_NODE = /*#__PURE__*/Symbol.for("solid.ssrNode");
function registerPreloadLink(tracking, headRegistry, link, nonce) {
  if (!link || typeof link !== "object") {
    return null;
  }
  if (typeof link.as !== "string") {
    return null;
  }
  const as = asciiLowerCase(link.as);
  let destination = null;
  switch (as) {
    case "script":
    case "style":
      destination = as;
      break;
    case "fetch":
    case "font":
    case "image":
    case "track":
      break;
    default:
      return null;
  }
  const responsive = as === "image";
  let srcset = null;
  let sizes = null;
  if (responsive) {
    for (const name of RESPONSIVE_ATTRIBUTES) {
      const value = link[name];
      if (!isSetAttr(value)) continue;
      if (typeof value !== "string") {
        continue;
      }
      if (name === "imagesrcset") srcset = value;else sizes = value;
    }
  }
  const href = typeof link.href === "string" && link.href ? link.href : null;
  if (!href && !srcset) {
    return null;
  }
  const props = {
    rel: "preload"
  };
  if (href) props.href = href;
  props.as = as;
  for (let i = 0; i < PRELOAD_LINK_ATTRIBUTES.length; i++) {
    const name = PRELOAD_LINK_ATTRIBUTES[i];
    if (RESPONSIVE_ATTRIBUTES.indexOf(name) !== -1) {
      const value = name === "imagesrcset" ? srcset : sizes;
      if (value !== null) props[name] = value;
      continue;
    }
    const value = link[name];
    if (value == null || value === false) continue;
    props[name] = value === true ? "" : String(value);
  }
  const identity = resourceIdentity("link", props);
  if (headRegistry.resources.has(identity)) return null;
  const attrs = headAttrRecord(props);
  const nonceValue = destination && nonce && nonce[destination];
  if (typeof nonceValue === "string" && nonceValue) attrs.nonce = nonceValue;
  const entry = {
    href: props.href,
    attrs,
    attrHtml: renderHeadAttrHtml(props) + nonceAttr(nonce, destination)
  };
  headRegistry.resources.add(identity);
  let links = tracking.preloadLinks;
  if (!links) tracking.preloadLinks = links = [];
  links.push(entry);
  return entry;
}
function createHeadRegistry() {
  return {
    pending: [],
    committed: [],
    seq: 0,
    uniq: 0,
    resources: new Set(),
    eagerHtml: "",
    flushed: null,
    shellFlushed: false,
    parkedResources: []
  };
}
function registerHeadTags(registry, context, tracking, emitResource, nonce, tags) {
  const boundary = context._currentBoundaryId || "";
  const owner = getOwner();
  const scope = owner ? owner.id : undefined;
  if (typeof tags === "function") {
    registry.pending.push({
      boundary,
      scope,
      list: tags,
      resource: (desc, rel) => emitHeadResource(registry, context, tracking, emitResource, nonce, desc, rel)
    });
    return;
  }
  if (!Array.isArray(tags)) tags = [tags];
  const probe = sharedConfig.context && sharedConfig.context._loadingPhase;
  let replaceable = null;
  for (let i = 0; i < tags.length; i++) {
    const desc = tags[i];
    if (!desc || !HEAD_ELIGIBLE_TAGS.has(desc.tag)) {
      continue;
    }
    const cls = classifyHeadTag(desc);
    if (probe && !cls.resource) {
      try {
        evalHeadProps(desc.props || {}, cls.rel !== undefined ? {
          rel: cls.rel
        } : undefined);
        evalHeadValue(desc.key);
      } catch (err) {
        if (ssrHandleError(err)) throw err;
      }
    }
    if (cls.resource) {
      emitHeadResource(registry, context, tracking, emitResource, nonce, desc, cls.rel);
    } else {
      (replaceable || (replaceable = [])).push(cls.rel !== undefined ? {
        tag: desc.tag,
        props: desc.props,
        key: desc.key,
        rel: cls.rel
      } : desc);
    }
  }
  if (replaceable) registry.pending.push({
    boundary,
    scope,
    tags: replaceable
  });
}
function headShellReady(registry, block) {
  let ready = true;
  const pends = err => {
    const source = ssrHandleError(err, true);
    if (!source) return false;
    block(source);
    ready = false;
    return true;
  };
  const parked = registry.parkedResources;
  for (let i = parked.length - 1; i >= 0; i--) {
    const {
      desc,
      rel,
      emit
    } = parked[i];
    try {
      evalHeadProps(desc.props || {}, rel !== undefined ? {
        rel
      } : undefined);
    } catch (err) {
      if (pends(err)) continue;
      parked.splice(i, 1);
      continue;
    }
    parked.splice(i, 1);
    emit();
  }
  for (let i = 0; i < registry.pending.length; i++) {
    const reg = registry.pending[i];
    if (reg.boundary !== "" || reg.list) continue;
    for (let j = 0; j < reg.tags.length; j++) {
      const desc = reg.tags[j];
      try {
        evalHeadProps(desc.props || {}, desc.rel !== undefined ? {
          rel: desc.rel
        } : undefined);
        evalHeadValue(desc.key);
      } catch (err) {
        pends(err);
      }
    }
  }
  return ready;
}
function emitHeadResource(registry, context, tracking, emitResource, nonce, desc, rel) {
  let props;
  try {
    props = evalHeadProps(desc.props || {}, rel !== undefined ? {
      rel
    } : undefined);
  } catch (err) {
    const loadingPhase = sharedConfig.context && sharedConfig.context._loadingPhase;
    if (loadingPhase && ssrHandleError(err)) throw err;
    if (!loadingPhase && !context._currentBoundaryId && !registry.shellFlushed && typeof context.block === "function" && ssrHandleError(err, true)) {
      registry.parkedResources.push({
        desc,
        rel,
        emit: () => emitHeadResource(registry, context, tracking, emitResource, nonce, desc, rel)
      });
      return;
    }
    return;
  }
  const identity = resourceIdentity(desc.tag, props);
  if (registry.resources.has(identity)) return;
  registry.resources.add(identity);
  if (desc.tag === "link" && (rel === "stylesheet" || rel === "modulepreload")) {
    let plain = true;
    let gateable = rel === "stylesheet";
    for (const name in props) {
      if (name === "rel" || name === "href") continue;
      plain = false;
      if (!STYLESHEET_FETCH_META.has(name)) gateable = false;
    }
    if (plain && props.href != null) {
      const isCss = isCssUrl(props.href);
      if (rel === "stylesheet" ? isCss : !isCss) {
        context.registerAsset(rel === "stylesheet" ? "style" : "module", props.href, true);
        return;
      }
    }
    if (gateable && props.href != null) {
      const attrHtml = renderHeadAttrHtml(props);
      const entry = {
        href: props.href,
        attrHtml,
        attrs: headAttrRecord(props)
      };
      if (tracking.currentBoundaryId) {
        let styles = tracking.boundaryStyles.get(tracking.currentBoundaryId);
        if (!styles) tracking.boundaryStyles.set(tracking.currentBoundaryId, styles = new Set());
        styles.add(entry);
      }
      const markup = `<link${attrHtml}${nonceAttr(nonce, "style")}>`;
      if (emitResource) emitResource(markup, entry);else {
        registry.eagerHtml += markup;
        entry.emitted = true;
      }
      return;
    }
  }
  if (desc.tag === "link" && tracking.emittedAssets.has(props.href)) return;
  const markup = renderHeadTagMarkup(desc.tag, props, null, nonce);
  if (emitResource) emitResource(markup);else registry.eagerHtml += markup;
}
function commitHeadBoundary(registry, boundary, isPendingFragment) {
  const keep = [];
  const groups = [];
  for (let i = 0; i < registry.pending.length; i++) {
    const reg = registry.pending[i];
    const mine = boundary === "" ? !(isPendingFragment && reg.boundary !== "" && isPendingFragment(reg.boundary)) : reg.boundary === boundary;
    if (!mine) {
      keep.push(reg);
      continue;
    }
    let descs = reg.tags;
    if (reg.list) {
      let resolved;
      try {
        resolved = reg.list();
      } catch (err) {
        continue;
      }
      if (!Array.isArray(resolved)) resolved = [resolved];
      descs = [];
      for (let j = 0; j < resolved.length; j++) {
        const desc = resolved[j];
        if (!desc || !HEAD_ELIGIBLE_TAGS.has(desc.tag)) {
          continue;
        }
        const cls = classifyHeadTag(desc);
        if (cls.resource) {
          reg.resource(desc, cls.rel);
        } else {
          descs.push(cls.rel !== undefined ? {
            tag: desc.tag,
            props: desc.props,
            key: desc.key,
            rel: cls.rel
          } : desc);
        }
      }
    }
    const tags = [];
    for (let j = 0; j < descs.length; j++) {
      const desc = descs[j];
      let props, key;
      try {
        props = evalHeadProps(desc.props || {}, desc.rel !== undefined ? {
          rel: desc.rel
        } : undefined);
        key = evalHeadValue(desc.key);
      } catch (err) {
        continue;
      }
      const identity = replaceableIdentity(desc.tag, props, key, "u:" + registry.uniq++);
      if ((identity === "base" || identity === "charset") && registry.shellFlushed) {
        continue;
      }
      tags.push({
        tag: desc.tag,
        props,
        identity
      });
    }
    if (tags.length) groups.push({
      seq: registry.seq++,
      tags
    });
  }
  registry.pending = keep;
  for (let i = 0; i < groups.length; i++) registry.committed.push(groups[i]);
  return groups;
}
function adoptHeadBoundary(registry, childKey, parentKey) {
  for (let i = 0; i < registry.pending.length; i++) {
    if (registry.pending[i].boundary === childKey) registry.pending[i].boundary = parentKey;
  }
}
function dropHeadBoundary(registry, boundary) {
  registry.pending = registry.pending.filter(reg => reg.boundary !== boundary);
}
function headGroupSignature(winner) {
  let sig = "" + winner.seq;
  for (let i = 0; i < winner.tags.length; i++) {
    const t = winner.tags[i];
    sig += "|" + t.tag + JSON.stringify(t.props);
  }
  return sig;
}
function renderShellHead(registry, nonce, isPendingFragment, noScripts, traceMetas = "") {
  commitHeadBoundary(registry, "", isPendingFragment);
  registry.shellFlushed = true;
  const winners = resolveHead(registry.committed);
  registry.flushed = new Map();
  let prelude = "";
  let links = "";
  let metas = "";
  let others = "";
  let scripts = "";
  let title = null;
  for (const [identity, winner] of winners) {
    registry.flushed.set(identity, headGroupSignature(winner));
    if (identity === "title") {
      const children = winner.tags[0].props.children;
      title = children == null ? "" : String(children);
      continue;
    }
    for (let i = 0; i < winner.tags.length; i++) {
      const t = winner.tags[i];
      const markup = renderHeadTagMarkup(t.tag, t.props, identity, nonce);
      if (identity === "charset" || identity === "base") prelude += markup;else if (t.tag === "link" || t.tag === "style") links += markup;else if (t.tag === "meta") metas += markup;else if (t.tag === "script") scripts += markup;else others += markup;
    }
  }
  return {
    prelude,
    html: registry.eagerHtml + links + metas + traceMetas + others + scripts,
    title,
    noScripts
  };
}
let headBodyHook;
function flushHeadFragment(registry, boundary, nonce) {
  const groups = commitHeadBoundary(registry, boundary);
  if (!groups.length) return null;
  const winners = resolveHead(registry.committed);
  const affected = new Set();
  for (let i = 0; i < groups.length; i++) for (let j = 0; j < groups[i].tags.length; j++) affected.add(groups[i].tags[j].identity);
  const ops = [];
  for (const identity of affected) {
    const winner = winners.get(identity);
    const sig = headGroupSignature(winner);
    if (registry.flushed.get(identity) === sig) continue;
    const existed = registry.flushed.has(identity);
    registry.flushed.set(identity, sig);
    if (identity === "title") {
      const children = winner.tags[0].props.children;
      ops.push(["t", children == null ? "" : String(children)]);
      continue;
    }
    if (existed) ops.push(["r", identity]);
    for (let i = 0; i < winner.tags.length; i++) {
      const t = winner.tags[i];
      const attrs = {};
      for (const name in t.props) {
        if (name === "children" || name === "ref" || isEventName(name)) continue;
        if (!HEAD_ATTR_NAME.test(name)) {
          continue;
        }
        const v = t.props[name];
        if (v == null || v === false) continue;
        attrs[name] = v === true ? "" : String(v);
      }
      if (nonce && !hasNonceProp(t.props)) {
        const destination = nonceDestination(t.tag, t.props);
        const value = destination && nonce[destination];
        if (value) attrs.nonce = String(value);
      }
      const children = t.props.children;
      ops.push(["a", identity, t.tag, attrs, children == null ? null : headBodyHook ? headBodyHook(t.tag, t.props, String(children)) : String(children)]);
    }
  }
  return ops.length ? ops : null;
}
function normalizeNonce(nonce) {
  if (nonce == null) return undefined;
  if (typeof nonce === "string") {
    const attr = nonce ? ` nonce="${escape(nonce, true)}"` : "";
    return {
      script: nonce,
      style: nonce,
      scriptAttr: attr,
      styleAttr: attr
    };
  }
  const script = nonce.script;
  const style = nonce.style;
  if (!script && !style) return undefined;
  return {
    script,
    style,
    scriptAttr: typeof script === "string" && script ? ` nonce="${escape(script, true)}"` : "",
    styleAttr: typeof style === "string" && style ? ` nonce="${escape(style, true)}"` : ""
  };
}
function destinationNonce(nonce, destination) {
  if (nonce == null) return undefined;
  const value = typeof nonce === "string" ? nonce : nonce[destination];
  return typeof value === "string" && value ? value : undefined;
}
function hasNonceProp(props) {
  for (const name in props) if (name.length === 5 && asciiLowerCase(name) === "nonce" && props[name] != null) return true;
  return false;
}
function nonceDestination(tag, props) {
  if (tag === "script") return "script";
  if (tag === "style") return "style";
  if (tag !== "link") return null;
  const rel = props.rel;
  if (typeof rel !== "string") return null;
  const rels = asciiLowerCase(rel).split(/[\t\n\f\r ]+/);
  if (rels.includes("stylesheet")) return "style";
  const isModulePreload = rels.includes("modulepreload");
  if (!isModulePreload && !rels.includes("preload")) return null;
  const as = typeof props.as === "string" ? asciiLowerCase(props.as) : "";
  if (as === "style") return "style";
  if (as === "script") return "script";
  if (!isModulePreload) return null;
  switch (as) {
    case "fetch":
    case "font":
    case "image":
    case "json":
    case "text":
    case "track":
      return null;
    default:
      return "script";
  }
}
function modulePreloadLink(url, scriptAttr, lowModules) {
  const priority = lowModules && !lowModules.has(url) ? ' fetchpriority="low"' : "";
  return `<link rel="modulepreload" href="${url}"${priority}${scriptAttr}>`;
}
function nonceAttr(nonce, destination) {
  if (!nonce || !destination) return "";
  return destination === "script" ? nonce.scriptAttr : nonce.styleAttr;
}
function renderHeadAttrHtml(props) {
  let attrs = "";
  for (const name in props) {
    if (name === "children" || name === "ref" || isEventName(name)) continue;
    if (!HEAD_ATTR_NAME.test(name)) {
      continue;
    }
    const v = props[name];
    if (v == null || v === false) continue;
    attrs += v === true ? ` ${name}` : ` ${name}="${escape(String(v), true)}"`;
  }
  return attrs;
}
function headAttrRecord(props, skipRelHref) {
  let attrs = null;
  for (const name in props) {
    if (name === "children" || name === "ref" || isEventName(name)) continue;
    if ((name === "rel" || name === "href")) continue;
    if (!HEAD_ATTR_NAME.test(name)) continue;
    const v = props[name];
    if (v == null || v === false) continue;
    (attrs || (attrs = {}))[name] = v === true ? "" : String(v);
  }
  return attrs;
}
function renderHeadTagMarkup(tag, props, identity, nonce) {
  let attrs = renderHeadAttrHtml(props);
  if (identity != null) attrs += ` data-dh="${escape(identity, true)}"`;
  if (nonce && !hasNonceProp(props)) attrs += nonceAttr(nonce, nonceDestination(tag, props));
  if (tag === "meta" || tag === "link" || tag === "base") return `<${tag}${attrs}>`;
  let body = props.children == null ? "" : String(props.children);
  if (headBodyHook) body = headBodyHook(tag, props, body);
  if (tag === "script") body = body.replace(/<\/(script)/gi, "<\\/$1");else if (tag === "style") body = escapeStyleContent(body);else body = escape(body);
  return `<${tag}${attrs}>${body}</${tag}>`;
}
function useHead(tags) {
  const ctx = sharedConfig.context;
  if (!ctx || !ctx.registerHeadTags) {
    return;
  }
  headBodyHook = headBodyText;
  ctx.registerHeadTags(tags);
}
const VOID_ELEMENTS = /^(?:area|base|br|col|embed|hr|img|input|keygen|link|menuitem|meta|param|source|track|wbr)$/i;
const NOT_NAME = /[\0-\x20\x7F-\x9F"'<>/=]/;
const TAG_START = /^[a-zA-Z]/;
const tagInfos = /*#__PURE__*/new Map();
function tagInfo(tag) {
  let info = tagInfos.get(tag);
  if (info === undefined) {
    if (!TAG_START.test(tag) || NOT_NAME.test(tag)) throw new Error(`"${tag}" is not a valid tag name`);
    let formDefaults, formAttributes;
    if (tag === "input" || tag === "option" || tag === "audio" || tag === "video") {
      formDefaults = Object.create(null);
      formAttributes = Object.create(null);
      const state = DOMWithState[tag.toUpperCase()];
      for (const prop in state) {
        if (state[prop] === 2) {
          const attr = prop.slice(7).toLowerCase();
          formDefaults[attr] = prop;
          formAttributes[prop] = attr;
        }
      }
    }
    info = {
      open: "<" + tag,
      close: "</" + tag + ">",
      isVoid: VOID_ELEMENTS.test(tag),
      textarea: tag === "textarea",
      raw: tag === "script" || tag === "style",
      formDefaults,
      formAttributes,
      sel: tag === "select" ? 1 : tag === "option" ? 2 : 0
    };
    if (tagInfos.size < 512) tagInfos.set(tag, info);
  }
  return info;
}
const safeAttrNames = /*#__PURE__*/new Set();
function isAttrName(prop) {
  if (safeAttrNames.has(prop)) return true;
  if (prop === "" || NOT_NAME.test(prop)) return false;
  if (safeAttrNames.size < 512) safeAttrNames.add(prop);
  return true;
}
const REPLACE_SCRIPT = `function $df(e){return _$HY.f?_$HY.f(e):$dfr(e)}function $dfr(e,n,o,t){if(!(n=document.getElementById(e)))return 0;if(!(o=document.getElementById("pl-"+e)))return(_$HY.dq=_$HY.dq||{})[e]=1,0;for(;o&&(8!==o.nodeType||o.nodeValue!=="pl-"+e);)t=o.nextSibling,o.remove(),o=t;t=o.parentNode,(_$HY.v=_$HY.v||{})[e]=n.hasAttribute("e")?[...n.content.childNodes]:1,o.replaceWith(n.content),n.remove(),_$HY.fe(e,t),_$HY.hp&&_$HY.hp[e]&&($dh(_$HY.hp[e]),delete _$HY.hp[e]),$dfd();return 1}function $dfl(e,o,n){if(!(o=document.getElementById("pl-"+e)))return(_$HY.dlq=_$HY.dlq||{})[e]=1,0;if(o._$fl)return 1;for(n=o.nextSibling;n;){if(8===n.nodeType&&n.nodeValue==="pl-"+e){o.parentNode&&o.parentNode.insertBefore(o.content.cloneNode(!0),n),o._$fl=1,$dfd();return 1}n=n.nextSibling}return 0}function $dflj(e,i){for(i=0;i<e.length;i++)$dfl(e[i])}function $dfd(e,i){if(e=_$HY.dq){_$HY.dq=0;for(i in e)$df(i)}if(e=_$HY.dlq){_$HY.dlq=0;for(i in e)$dfl(i)}}function $dfs(e,c,d){(_$HY.sc=_$HY.sc||{})[e]=c,d&&((_$HY.sd=_$HY.sd||{})[e]=1)}function $dfg(e,g,i,k){if(!(g=_$HY.sg&&_$HY.sg[e]))return;for(i=0;i<g.length;i++)if(_$HY.sc&&_$HY.sc[g[i]]>0)return;for(i=0;i<g.length;i++)k=g[i],delete _$HY.sg[k],$df(k)}function $dfc(e){if(--_$HY.sc[e]<=0){delete _$HY.sc[e],_$HY.sg&&_$HY.sg[e]?$dfg(e):!(_$HY.sd&&_$HY.sd[e])&&$df(e);_$HY.sd&&delete _$HY.sd[e]}}function $dfj(e,i,n){for(i=0;i<e.length;i++)if(_$HY.sc&&_$HY.sc[e[i]]>0){for(n=0;n<e.length;n++)(_$HY.sg=_$HY.sg||{})[e[n]]=e;return}for(i=0;i<e.length;i++)$df(e[i])}function $dfe(e,t,k){(t=e.target)&&t.getAttribute&&!t._$dc&&(k=t.getAttribute("data-dfc"))&&(t._$dc=1,$dfc(k))}document.addEventListener("load",$dfe,!0);document.addEventListener("error",$dfe,!0)`;
const HEAD_SCRIPT = `function $dha(o,i,e,n){for(i=0;i<o.length;i++)e=o[i],"t"==e[0]?((n=document.querySelector("title"))?n.hasAttribute("data-dh")||n.setAttribute("data-dhf",n.textContent):(n=document.createElement("title"),document.head.appendChild(n)),n.textContent=e[1],n.setAttribute("data-dh","title")):"r"==e[0]?$dhr(e[1]):(n=document.createElement(e[2]),Object.keys(e[3]).forEach(function(a){n.setAttribute(a,e[3][a])}),null!=e[4]&&(n.textContent=e[4]),n.setAttribute("data-dh",e[1]),document.head.appendChild(n))}function $dhr(v,l,i){for(l=document.head.querySelectorAll("[data-dh]"),i=0;i<l.length;i++)l[i].getAttribute("data-dh")==v&&l[i].remove()}function $dh(o){_$HY.h?_$HY.h(o):$dha(o)}`;
function renderToString(code, options = {}) {
  const {
    renderId = "",
    noScripts,
    manifest,
    onHead
  } = options;
  const nonce = normalizeNonce(options.nonce);
  const requestEvent = peekRequestEvent();
  const errorScope = requestEvent || {};
  let scripts = "";
  const serializer = createHydrationSerializer({
    scopeId: renderId,
    plugins: options.plugins,
    onData(script) {
      if (noScripts) return;
      if (!scripts) {
        scripts = getLocalHeaderScript(renderId);
      }
      scripts += script + ";";
    },
    onError: serializerErrorHook(options.onError)
  });
  const tracking = createAssetTracking(options.lowPriorityPreloads);
  const headRegistry = createHeadRegistry();
  let closed = false;
  sharedConfig.context = {
    nonce: options.nonce,
    escape: escape,
    resolve: resolveSSRNode,
    ssr: ssr,
    errorPolicy: options.onError,
    _errorScope: errorScope,
    registerHeadTags(tags) {
      registerHeadTags(headRegistry, sharedConfig.context, tracking, null, nonce, tags);
    },
    serialize(id, p) {
      if (closed) return;
      if (p != null && typeof p === "object" && (typeof p.then === "function" || typeof p[Symbol.asyncIterator] === "function")) {
        throw new Error("Cannot serialize async value in renderToString (id: " + id + "). " + "Use renderToStream for async data.");
      }
      serializer.write(id, p);
    },
    registerAsset(type, value, defaultPriority) {
      if (type === "preload") {
        registerPreloadLink(tracking, headRegistry, value, nonce);
        return;
      }
      if (type === "inline-style") {
        tracking.registerInlineStyle(value);
        return;
      }
      if (tracking.currentBoundaryId && type === "style") {
        let styles = tracking.boundaryStyles.get(tracking.currentBoundaryId);
        if (!styles) {
          styles = new Set();
          tracking.boundaryStyles.set(tracking.currentBoundaryId, styles);
        }
        styles.add(value);
      }
      if (defaultPriority && tracking.lowModules) tracking.lowModules.add(value);
      tracking.emittedAssets.add(value);
    }
  };
  applyAssetTracking(sharedConfig.context, tracking, manifest, noScripts);
  registerEntryAssets(manifest, noScripts);
  const context = sharedConfig.context;
  context.writer = createHydrationWriter(context, () => !closed);
  if (requestEvent) setRequestErrorHook(requestEvent, options.onError);
  context.trace = requestEvent ? traceForEvent(requestEvent) : traceFor(context, undefined);
  const render = timeDocument(context, context.trace);
  let dispose;
  let rootOwner;
  let rendered = false;
  try {
    const html = createRoot(d => {
      dispose = d;
      rootOwner = claimRenderRoot(context);
      if (requestEvent) claimEventRender(requestEvent, context);
      return resolveSSRSync(escape(code()));
    }, {
      id: renderId
    });
    serializeFragmentAssets("", tracking.boundaryModules, sharedConfig.context, renderId);
    closed = true;
    serializer.close();
    withholdForSharedCache(context.trace, requestEvent);
    const head = renderShellHead(headRegistry, nonce, null, noScripts, traceMetaMarkup(context.trace));
    const document = withShellEnd(assembleDocument(html, tracking.emittedAssets, tracking.preloadLinks, tracking.inlineStyles, scripts.length ? scripts : "", nonce, head, onHead, tracking.lowModules), context, renderId, nonce, noScripts);
    if (render) render.shell();
    if (requestEvent && requestEvent.response) {
      commitResponseStub(requestEvent.response, {
        event: requestEvent
      });
    }
    rendered = true;
    return document;
  } catch (err) {
    reportServerError(err, {
      kind: "render",
      handling: "failed"
    }, null, options.onError, errorScope);
    throw err;
  } finally {
    if (render) settleRender(render, rootOwner, rendered ? "complete" : "error");
    context.trace = undefined;
    if (dispose) dispose();
  }
}
const SHELL_ABANDONED = Symbol();
const ABANDON_RENDER = Symbol();
function renderToStream(code, options = {}) {
  let {
    onCompleteShell,
    onCompleteAll,
    renderId = "",
    noScripts,
    manifest,
    onHead
  } = options;
  const nonce = normalizeNonce(options.nonce);
  const requestEvent = peekRequestEvent();
  if (requestEvent) setRequestErrorHook(requestEvent, options.onError);
  const errorScope = requestEvent || {};
  const reportFailure = (err, handling) => {
    reportServerError(err, {
      kind: "render",
      handling
    }, null, options.onError, errorScope);
    if (!options.onError && ambientServerErrorHook() === undefined) console.error(err);
  };
  let dispose;
  let dead = false;
  let render;
  let rootOwner;
  let serializer;
  let disconnected = false;
  let onFailed;
  const defuse = p => {
    if (p && typeof p.then === "function") p.then(undefined, () => {});
  };
  const abandonedSerializer = {
    write(_, value) {
      defuse(value);
    },
    flush() {},
    close() {}
  };
  const onFailure = complete => {
    if (dead) return complete(undefined, disconnected || undefined);
    const prev = onFailed;
    onFailed = prev ? (sink, gone) => {
      prev(sink, gone);
      complete(sink, gone);
    } : complete;
  };
  const abandon = (disconnect, quiet) => {
    if (dead) return;
    dead = true;
    completed = true;
    if (disconnect) disconnected = disconnect;
    if (render) settleRender(render, rootOwner, disconnect ? "abandoned" : "error");
    const sink = writable;
    buffer = {
      write() {},
      flush() {}
    };
    writable = {
      end() {}
    };
    if (dispose) {
      const d = dispose;
      dispose = () => {};
      d();
    }
    if (serializer && typeof serializer.close === "function") {
      try {
        serializer.close();
      } catch (err) {
        reportServerError(err, {
          kind: "render",
          handling: "serialize"
        }, null, options.onError, errorScope);
      }
    }
    serializer = abandonedSerializer;
    if (stubBatch) {
      for (const p of stubBatch.values()) defuse(p);
      stubBatch = null;
    }
    onFailed && onFailed(sink, disconnect);
  };
  const failRender = err => {
    reportFailure(err, "failed");
    if (options.sink && options.sink.failed) options.sink.failed(err);
    abandon();
  };
  const failRootRender = err => {
    failRender(err);
  };
  const coalesceWrites = (writeRaw, endRaw) => {
    let buf = "";
    let scheduled = false;
    const flush = () => {
      scheduled = false;
      if (!buf) return;
      const out = buf;
      buf = "";
      writeRaw(out);
    };
    return {
      write(payload) {
        buf += payload;
        if (buf.length >= 16384) return flush();
        if (!scheduled) {
          scheduled = true;
          deferFlush(flush);
        }
      },
      flush,
      end() {
        flush();
        endRaw();
      }
    };
  };
  const guardSink = w => ({
    write(payload) {
      if (disconnected) return;
      try {
        w.write(payload);
      } catch (_) {
        abandon("sink");
      }
    },
    end() {
      if (disconnected) return;
      try {
        w.end();
      } catch (_) {
        abandon("sink");
      }
    }
  });
  const blockingPromises = new Set();
  const canBatchStubs = !options.serializer && !options.sink;
  let stubBatch = null;
  let stableOrder = false;
  let parkedWrites = null;
  const byKey = (a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  let stranded = false;
  let writingRecord = false;
  let recordFailed = false;
  const plainRecords = new WeakMap();
  const caught = new Set();
  let unclaimed = null;
  const rejected = new Map();
  const plainMessage = (id, value) => value != null && typeof value.message === "string" ? value.message : `The error record for key ${JSON.stringify(id)} could not be serialized on the server`;
  const plainFor = (id, value) => {
    const keyed = value !== null && typeof value === "object";
    let plain = keyed && plainRecords.get(value);
    if (!plain) {
      plain = new Error(plainMessage(id, value));
      if (keyed) plainRecords.set(value, plain);
    }
    return plain;
  };
  const claim = () => {
    if (unclaimed) {
      for (const reason of unclaimed) if (!caught.has(reason)) stranded = true;
      unclaimed = null;
    }
    return stranded;
  };
  const claimLater = reason => {
    if (firstFlushed || stranded || caught.has(reason)) return;
    if (!unclaimed) {
      unclaimed = new Set();
      deferFlush(() => {
        if (!rootHoles && claim()) abandon();
      });
    }
    unclaimed.add(reason);
  };
  const handOver = (id, value, error) => {
    if (!error || options.serializer) return serializer.write(id, value);
    let plain = value !== null && typeof value === "object" && plainRecords.get(value);
    if (!plain) {
      recordFailed = false;
      writingRecord = true;
      try {
        serializer.write(id, value);
      } finally {
        writingRecord = false;
      }
      if (!recordFailed) return;
      plain = plainFor(id, value);
    }
    serializer.write(id, plain);
  };
  const write = (id, value, error) => {
    if (stableOrder && !dead) (parkedWrites ||= []).push([id, value, error]);else handOver(id, value, error);
  };
  const flushParkedWrites = () => {
    if (!parkedWrites) return;
    const writes = parkedWrites.sort(byKey);
    parkedWrites = null;
    for (let i = 0; i < writes.length; i++) handOver(writes[i][0], writes[i][1], writes[i][2]);
  };
  const flushStubBatch = () => {
    if (!stubBatch) return;
    const entries = [...stubBatch];
    stubBatch = null;
    if (stableOrder) entries.sort(byKey);
    for (let i = 0; i < entries.length; i++) handOver(entries[i][0], entries[i][1]);
  };
  let headerEmitted = false;
  const pushTask = task => {
    if (noScripts) return;
    if (!headerEmitted) {
      headerEmitted = true;
      tasks += getLocalHeaderScript(renderId);
    }
    tasks += task + ";";
    if (!timer && firstFlushed) {
      timer = true;
      queue(() => queue(writeTasks));
    }
  };
  const onDone = () => {
    if (dead) return;
    writeTasks();
    if (claim()) return abandon();
    lastBlockingSize = blockingPromises.size;
    doShell();
    onCompleteAll && onCompleteAll({
      write(v) {
        !completed && buffer.write(v);
      }
    });
    writable && writable.end();
    completed = true;
    if (render) settleRender(render, rootOwner, "complete");
    if (firstFlushed) dispose();
  };
  const sink = {
    data(payload) {
      pushTask(payload);
    },
    fragment(key, value, meta) {
      const deferActivation = !!meta.revealGroup;
      const styles = meta.styles;
      // Karst fork: no `meta.blank` path (upstream #5223). A fragment that failed with no Errored
      // streams `<template id e>` plus `$df`, which swaps the Loading fallback out; removing only
      // the `pl-` marker left the fallback in the page for a late-booting client to refuse as
      // unclaimed server nodes.
      const tpl = `<template id="${key}"${meta.error ? " e" : ""}>${value}</template>`;
      for (let i = 0; i < styles.inline.length; i++) {
        buffer.write(renderInlineStyle(styles.inline[i], nonce));
      }
      if (styles.links.length) {
        const styleAttr = nonceAttr(nonce, "style");
        emitTask(`$dfs("${key}",${styles.links.length},${deferActivation ? 1 : 0})`);
        writeTasks();
        buffer.write(tpl);
        for (const entry of styles.links) {
          buffer.write(typeof entry === "string" ? `<link rel="stylesheet" href="${entry}"${styleAttr} data-dfc="${key}">` : `<link${entry.attrHtml}${styleAttr} data-dfc="${key}">`);
        }
      } else {
        buffer.write(tpl);
        if (!deferActivation) {
          emitTask(`$df("${key}")`);
        }
      }
    },
    reveal(keys, meta) {
      emitTask(`${meta.fallback ? "$dflj" : "$dfj"}(${JSON.stringify(keys)})`);
    },
    asset(type, value) {
      if (type === "module") {
        buffer.write(modulePreloadLink(value, nonceAttr(nonce, "script"), tracking.lowModules));
      } else if (type === "preload") {
        buffer.write(`<link${value.attrHtml}>`);
      } else if (type === "inline-style") {
        buffer.write(renderInlineStyle(value, nonce));
      } else if (type === "head-tag") {
        buffer.write(value);
      }
    },
    shell(shellHtml, meta) {
      buffer.write(withShellEnd(assembleDocument(shellHtml, meta.preloads, meta.preloadLinks, meta.inlineStyles, meta.tasks.length ? meta.tasks : "", nonce, meta.head, onHead, tracking.lowModules), context, renderId, nonce, noScripts));
    },
    ...options.sink
  };
  serializer = (options.serializer || createHydrationSerializer)({
    scopeId: options.renderId,
    plugins: options.plugins,
    onData: payload => sink.data(payload),
    onDone,
    onError: (err, key) => {
      const rejection = !options.serializer && !writingRecord && rejected.has(key);
      const reason = rejection && rejected.get(key);
      if (!rejection || reason === null || typeof reason !== "object" || !plainRecords.has(reason)) reportFailure(err, "serialize");
      if (writingRecord) recordFailed = true;else if (rejection) {
        plainFor(key, reason);
        claimLater(reason);
      } else if (!options.serializer && !firstFlushed && !stranded) {
        stranded = true;
        deferFlush(() => abandon());
      }
    },
    late: (serialize, refs, onData, scopeId) => rejectUnserializedKey(serialize, refs, onData, scopeId, key => !firstFlushed && rejected.has(key) ? plainMessage(key, rejected.get(key)) : undefined)
  });
  let rootAssetsSerialized = false;
  const serializeRootAssets = () => {
    if (rootAssetsSerialized) return;
    rootAssetsSerialized = true;
    serializeFragmentAssets("", tracking.boundaryModules, context, renderId);
  };
  let holds = 0;
  const flushEnd = () => {
    if (!registry.size && !holds && !rootHoles) {
      serializeRootAssets();
      queue(() => queue(() => {
        if (context.live.end) {
          const end = context.live.end;
          context.live.end = null;
          end();
        }
        flushStubBatch();
        flushParkedWrites();
        serializer.flush();
      }));
    }
  };
  const registry = new Map();
  const pendingSerialized = new Map();
  const guardedChannels = new WeakMap();
  const verdictNow = error => {
    throw ssrSanitizeError(error, null, undefined, undefined, errorScope);
  };
  const borderForm = value => toBorderForm(value);
  const guardIterable = iterable => ({
    [Symbol.asyncIterator]() {
      const iterator = iterable[Symbol.asyncIterator]();
      return {
        next: value => iterator.next(value).then(undefined, verdictNow),
        return: value => iterator.return ? iterator.return(value) : Promise.resolve({
          done: true,
          value
        }),
        throw: error => iterator.throw ? iterator.throw(error) : Promise.reject(error)
      };
    }
  });
  const guardStream = source => {
    const reader = source.getReader();
    return new ReadableStream({
      pull: c => reader.read().then(r => r.done ? c.close() : c.enqueue(r.value), e => {
        try {
          verdictNow(e);
        } catch (sanitized) {
          c.error(sanitized);
        }
      }),
      cancel: reason => reader.cancel(reason)
    });
  };
  const guardChannel = p => {
    if (!p || typeof p !== "object" || "__SEROVAL_STREAM__" in p) return p;
    let guarded = guardedChannels.get(p);
    if (guarded !== undefined) return guarded;
    if (typeof p.then === "function") {
      guarded = p.then(borderForm, verdictNow);
    } else if (typeof ReadableStream === "function" && p instanceof ReadableStream) {
      guarded = guardStream(p);
    } else {
      const border = borderForm(p);
      guarded = typeof border[Symbol.asyncIterator] === "function" ? guardIterable(border) : border;
      if (guarded === p) return p;
    }
    guardedChannels.set(p, guarded);
    return guarded;
  };
  const trackSerialized = (id, p) => {
    let settle;
    const raced = Promise.race([p, new Promise(r => settle = r)]);
    raced.catch(() => {});
    pendingSerialized.set(id, settle);
    const drop = () => pendingSerialized.delete(id);
    p.then(drop, reason => {
      drop();
      rejected.set(id, reason);
    });
    return raced;
  };
  const releaseSubtree = (key, self) => {
    let fragments = 0;
    let serialized = 0;
    for (const [k, entry] of registry) {
      if (k != null && (self || k.length > key.length) && k.startsWith(key)) {
        registry.delete(k);
        entry.resolve();
        fragments++;
      }
    }
    const unregister = [];
    for (const [id, settle] of pendingSerialized) {
      if (id.startsWith(key)) {
        pendingSerialized.delete(id);
        settle();
        serialized++;
        if (!stubBatch?.delete(id)) unregister.push(`delete _$HY.r[${JSON.stringify(id)}]`);
      }
    }
    if (unregister.length && !options.sink) pushTask(unregister.join(";"));
    return {
      fragments,
      serialized
    };
  };
  const abandonSubtree = (key, error) => {
    if (key == null) return;
    releaseSubtree(key, false);
  };
  const dropSubtree = (scope, rerun) => {
    if (!scope) return;
    if (!rerun) releaseSubtree(scope, true);
    const under = key => typeof key === "string" && key.startsWith(scope);
    headRegistry.pending = headRegistry.pending.filter(reg => !under(reg.boundary) && !under(reg.scope));
  };
  const writeTasks = () => {
    if (tasks.length && !completed && firstFlushed) {
      buffer.write(`<script${nonceAttr(nonce, "script")}>${tasks}</script>`);
      tasks = "";
    }
    timer = null;
  };
  let context;
  let writable;
  let tmp = "";
  let tasks = "";
  let firstFlushed = false;
  let completed = false;
  let shellCompleted = false;
  let scriptFlushed = false;
  let headStyles;
  const revealGroups = new Map();
  let timer = null;
  const emitTask = task => {
    pushTask(`${task}${!scriptFlushed ? ";" + REPLACE_SCRIPT : ""}`);
    scriptFlushed = true;
  };
  function resolveRevealKeys(groupOrKeys, release, consume) {
    if (Array.isArray(groupOrKeys)) return groupOrKeys.slice();
    let group = revealGroups.get(groupOrKeys);
    if (!group) {
      if (!release) return;
      group = {
        order: [],
        keys: new Set(),
        released: true
      };
      revealGroups.set(groupOrKeys, group);
    } else if (release) group.released = true;
    if (!group.order.length) return;
    const keys = group.order.slice();
    if (consume) revealGroups.delete(groupOrKeys);
    return keys;
  }
  let rootHoles = null;
  let nextHoleId = 0;
  let parkedInlines = null;
  function inlineFragment(key, value, splices) {
    if (rootHoles && !html.includes(`<template id="pl-${key}">`)) {
      (parkedInlines ||= new Map()).set(key, {
        value,
        splices
      });
    } else {
      if (splices) shellEdits.push(...splices);
      shellEdit(s => replacePlaceholder(s, key, value));
    }
  }
  const shellEdits = [];
  function shellEdit(edit) {
    shellEdits.push(edit);
    html = edit(html);
  }
  function shellText(markup) {
    for (let i = 0; i < shellEdits.length; i++) markup = shellEdits[i](markup);
    return markup;
  }
  function shellFind(markup) {
    if (typeof html !== "string") return;
    const now = shellText(markup);
    if (!now.includes(" _hk=") && !now.includes('<template id="pl-')) return;
    const at = html.indexOf(now);
    if (at >= 0 && html.indexOf(now, at + 1) < 0) return now;
  }
  let buffer = {
    write(payload) {
      tmp += payload;
    }
  };
  const tracking = createAssetTracking(options.lowPriorityPreloads);
  const headRegistry = createHeadRegistry();
  let headScriptFlushed = false;
  const emitHeadOps = (key, ops) => {
    const payload = JSON.stringify(ops).replace(/</g, "\\u003C");
    emitTask(`${!headScriptFlushed ? HEAD_SCRIPT : ""}(_$HY.hp=_$HY.hp||{})[${JSON.stringify(key)}]=${payload}`);
    headScriptFlushed = true;
  };
  sharedConfig.context = context = {
    async: true,
    nonce: options.nonce,
    document: !options.sink,
    edges: !!options.plugins && options.plugins.some(p => p.tag === "solid/server-component"),
    live: {},
    registerHeadTags(tags) {
      registerHeadTags(headRegistry, context, tracking,
      (markup, gateEntry) => {
        if (!firstFlushed) {
          headRegistry.eagerHtml += markup;
          if (gateEntry) gateEntry.emitted = true;
        } else if (!gateEntry || !tracking.currentBoundaryId) {
          sink.asset("head-tag", markup);
        }
      }, nonce, tags);
    },
    registerAsset(type, value, defaultPriority) {
      if (type === "preload") {
        const entry = registerPreloadLink(tracking, headRegistry, value, nonce);
        if (entry && firstFlushed) sink.asset("preload", entry);
        return;
      }
      if (type === "inline-style") {
        const entry = tracking.registerInlineStyle(value);
        if (firstFlushed && !tracking.currentBoundaryId && !entry.emitted) {
          entry.emitted = true;
          sink.asset("inline-style", entry);
        }
        return;
      }
      if (tracking.currentBoundaryId && type === "style") {
        let styles = tracking.boundaryStyles.get(tracking.currentBoundaryId);
        if (!styles) {
          styles = new Set();
          tracking.boundaryStyles.set(tracking.currentBoundaryId, styles);
        }
        styles.add(value);
      }
      if (defaultPriority && tracking.lowModules) tracking.lowModules.add(value);
      if (!tracking.emittedAssets.has(value)) {
        tracking.emittedAssets.add(value);
        if (firstFlushed) sink.asset(type, value);
      }
    },
    block(p) {
      if (!firstFlushed) blockingPromises.add(p);
    },
    hold() {
      holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        if (!holds) queue(flushEnd);
      };
    },
    replace(id, payloadFn) {
      if (firstFlushed) return;
      const placeholder = `<!--!$${id}-->`;
      const first = html.indexOf(placeholder);
      if (first === -1) return;
      const last = html.indexOf(`<!--!$/${id}-->`, first + placeholder.length);
      html = html.slice(0, first) + resolveSSRSync(escape(payloadFn())) + html.slice(last + placeholder.length + 1);
    },
    serialize(id, p, deferStream, errorRecord) {
      p = guardChannel(p);
      if (p && typeof p === "object" && typeof p.then === "function") {
        if (!firstFlushed && deferStream) {
          blockingPromises.add(p);
          p.then(d => write(id, d)).catch(e => {
            rejected.set(id, e);
            const r = Promise.reject(e);
            r.catch(() => {});
            write(id, r);
          });
          return;
        }
        p = trackSerialized(id, p);
        if (!firstFlushed && canBatchStubs && !shellCompleted && !dead) {
          (stubBatch ||= new Map()).set(id, p);
          return;
        }
      }
      write(id, p, errorRecord);
    },
    escape: escape,
    resolve: resolveSSRNode,
    ssr: ssr,
    registerFragment(key, options) {
      const revealGroup = options && options.revealGroup;
      if (revealGroup) {
        let group = revealGroups.get(revealGroup);
        if (!group) {
          group = {
            order: [],
            keys: new Set(),
            released: false
          };
          revealGroups.set(revealGroup, group);
        }
        if (!group.keys.has(key)) {
          group.keys.add(key);
          group.order.push(key);
        }
        if (group.released) {
          throw new Error("registerFragment() for reveal group '" + revealGroup + "' was called after revealFragments(). Ensure template payload is emitted before grouped reveal.");
        }
      }
      if (!registry.has(key)) {
        let resolve, reject;
        const p = new Promise((r, rej) => (resolve = r, reject = rej));
        defuse(p);
        registry.set(key, {
          resolve: err => queue(() => queue(() => {
            err ? reject(ssrSanitizeError(err, null, undefined, undefined, errorScope)) : resolve(true);
            queue(flushEnd);
          }))
        });
        if (canBatchStubs && !shellCompleted && !dead) (stubBatch ||= new Map()).set(key + "_fr", p);else write(key + "_fr", p);
      }
      return (value, error, escaped) => {
        if (registry.has(key)) {
          const item = registry.get(key);
          registry.delete(key);
          if (error) abandonSubtree(key);
          if (error && escaped) {
            const wire = ssrSanitizeError(error, null, undefined, undefined, errorScope);
            const message = wire instanceof Error ? wire.message : String(wire);
            if (sink.error) sink.error("", message);else if (context.live && context.live.error) context.live.error(escaped.frame, message);
          }
          let splices = item.splices;
          if (item.children && !error) {
            for (const k in item.children) {
              const child = item.children[k];
              const splice = s => replacePlaceholder(s, k, child);
              value = splice(value);
              (splices ||= []).push(splice);
            }
          }
          const parentKey = waitForFragments(registry, key);
          if (parentKey) {
            const parent = registry.get(parentKey);
            parent.children ||= {};
            parent.children[key] = value !== undefined ? value : "";
            if (splices && !error) (parent.splices ||= []).push(...splices);
            serializeFragmentAssets(key, tracking.boundaryModules, context);
            propagateBoundaryStyles(key, parentKey, tracking);
            adoptHeadBoundary(headRegistry, key, parentKey);
            item.resolve();
            return;
          }
          if (!completed) {
            if (error) dropHeadBoundary(headRegistry, key);
            if (!firstFlushed) {
              queue(() => inlineFragment(key, value !== undefined ? value : "", error ? undefined : splices));
              serializeFragmentAssets(key, tracking.boundaryModules, context);
              item.resolve(error);
            } else {
              serializeFragmentAssets(key, tracking.boundaryModules, context);
              const styles = collectStreamStyles(key, tracking, headStyles);
              const headOps = error ? null : flushHeadFragment(headRegistry, key, nonce);
              if (headOps) emitHeadOps(key, headOps);
              sink.fragment(key, value !== undefined ? value : error ? "" : " ", {
                styles,
                revealGroup,
                error: error ? ssrSanitizeError(error, null, undefined, undefined, errorScope) : error
              });
              item.resolve(error);
            }
          }
        }
        return firstFlushed;
      };
    },
    revealFragments(groupOrKeys) {
      const keys = resolveRevealKeys(groupOrKeys, true, true);
      if (!keys) return;
      sink.reveal(keys, {
        fallback: false
      });
    },
    revealFallbacks(groupOrKeys) {
      const keys = resolveRevealKeys(groupOrKeys, false, false);
      if (!keys) return;
      sink.reveal(keys, {
        fallback: true
      });
    }
  };
  applyAssetTracking(context, tracking, manifest, noScripts);
  context.failRender = failRender;
  context.errorPolicy = options.onError;
  context._errorScope = errorScope;
  let contained = 0;
  context.contained = (error, wire) => {
    contained++;
    caught.add(error);
    caught.add(wire);
  };
  context.flushed = () => firstFlushed;
  context.shell = {
    get open() {
      return !shellCompleted && !dead;
    },
    get contained() {
      return contained;
    },
    has: from => shellFind(from) !== undefined,
    region(from, to, scope) {
      const now = shellFind(from);
      if (now === undefined) return;
      shellEdit(s => s.replace(now, () => to));
      dropSubtree(scope);
    },
    drop: dropSubtree
  };
  context.trace = requestEvent ? traceForEvent(requestEvent) : traceFor(context, undefined);
  render = timeDocument(context, context.trace);
  registerEntryAssets(manifest, noScripts);
  context.writer = createHydrationWriter(context, () => !completed);
  const signal = options.signal;
  let cancelled = false;
  const onAbort = signal ? () => {
    if (dead) return;
    cancelled = true;
    abandon("signal", !!(signal.reason && signal.reason.quiet === true));
  } : undefined;
  // Karst fork: the render's root owner. Solid flushes the shell from a queued callback with no
  // owner on the stack; running it under this owner lets a host that scopes `sharedConfig.context`
  // by owner answer this render's context there.
  const underRoot = fn => rootOwner ? runWithOwner(rootOwner, fn) : fn();
  const endEdges = context.edges ? beginEdgesRender() : undefined;
  let html;
  try {
    html = createRoot(d => {
      dispose = () => {
        context.trace = undefined;
        if (onAbort) signal.removeEventListener("abort", onAbort);
        if (endEdges) endEdges();
        try {
          d();
        } catch (err) {
          reportFailure(err, "failed");
        }
      };
      rootOwner = claimRenderRoot(context);
      if (requestEvent) claimEventRender(requestEvent, context);
      let res;
      try {
        res = resolveSSRNode(escape(code()));
      } catch (err) {
        reportServerError(err, {
          kind: "render",
          handling: "failed"
        }, null, options.onError, errorScope);
        throw err;
      }
      if (!res.h.length) return res.t[0];
      rootHoles = [];
      let out = res.t[0];
      for (let i = 0; i < res.h.length; i++) {
        const id = nextHoleId++;
        rootHoles.push({
          id,
          fn: res.h[i]
        });
        out += `<!--rh${id}-->` + res.t[i + 1];
      }
      for (const p of res.p) blockingPromises.add(p);
      return out;
    }, {
      id: renderId
    });
  } catch (err) {
    if (endEdges) endEdges();
    throw err;
  }
  if (onAbort) {
    if (signal.aborted) onAbort();else signal.addEventListener("abort", onAbort, {
      once: true
    });
  }
  function resolveRootHoles() {
    if (!rootHoles) return true;
    const pending = [];
    for (const {
      id,
      fn
    } of rootHoles) {
      const marker = `<!--rh${id}-->`;
      const res = resolveSSRNode(fn);
      if (!res.h.length) {
        html = html.replace(marker, () => res.t[0]);
      } else {
        let out = res.t[0];
        for (let j = 0; j < res.h.length; j++) {
          const newId = nextHoleId++;
          pending.push({
            id: newId,
            fn: res.h[j]
          });
          out += `<!--rh${newId}-->` + res.t[j + 1];
        }
        html = html.replace(marker, () => out);
        for (const p of res.p) blockingPromises.add(p);
      }
    }
    if (parkedInlines) {
      for (const [key, {
        value,
        splices
      }] of parkedInlines) {
        if (!html.includes(`<template id="pl-${key}">`)) continue;
        if (splices) shellEdits.push(...splices);
        shellEdit(s => replacePlaceholder(s, key, value));
        parkedInlines.delete(key);
      }
    }
    if (pending.length) {
      rootHoles = pending;
      return false;
    }
    rootHoles = null;
    return true;
  }
  function doShell() {
    underRoot(doShellUnderRoot);
  }
  function doShellUnderRoot() {
    if (shellCompleted) return;
    sharedConfig.context = context;
    if (blockingPromises.size !== lastBlockingSize) return;
    if (!resolveRootHoles()) return;
    if (blockingPromises.size !== lastBlockingSize) return;
    if (!headShellReady(headRegistry, p => blockingPromises.add(p))) return;
    headStyles = new Set();
    for (const url of tracking.emittedAssets) {
      if (isCssUrl(url)) headStyles.add(url);
    }
    serializeRootAssets();
    flushStubBatch();
    withholdForSharedCache(context.trace, requestEvent);
    const head = renderShellHead(headRegistry, nonce, k => registry.has(k), noScripts, traceMetaMarkup(context.trace));
    if (render) render.shell();
    sink.shell(html, {
      preloads: tracking.emittedAssets,
      preloadLinks: tracking.preloadLinks,
      inlineStyles: tracking.inlineStyles,
      tasks,
      head
    });
    tasks = "";
    onCompleteShell && onCompleteShell({
      write(v) {
        !completed && buffer.write(v);
      }
    });
    shellCompleted = true;
    shellEdits.length = 0;
  }
  const MIN_DRAIN_TURNS = 8;
  let lastBlockingSize = -1;
  let lastRegistrySize = -1;
  let drainTurn = 0;
  let graced = false;
  const scheduleFlush = (fn, awaited) => {
    const attempt = () => {
      if (!stableOrder) flushStubBatch();
      if (registry.size !== lastRegistrySize || drainTurn++ < MIN_DRAIN_TURNS) {
        if (registry.size !== lastRegistrySize) drainTurn = 0;
        lastRegistrySize = registry.size;
        queue(attempt);
        return;
      }
      if (!graced && registry.size) {
        graced = true;
        lastRegistrySize = -1;
        drainTurn = 0;
        deferFlush(attempt);
        return;
      }
      fn();
    };
    const progressed = awaited !== lastBlockingSize;
    lastBlockingSize = awaited;
    lastRegistrySize = -1;
    drainTurn = 0;
    graced = false;
    progressed ? queue(attempt) : setTimeout(attempt);
  };
  let cachedReadable;
  let consumer;
  const claimConsumer = name => {
    if (consumer && consumer !== name) {
      throw new Error(`renderToStream result was already consumed via \`${consumer}\`; cannot also consume it via \`${name}\`. Use exactly one of \`pipe\`, \`pipeTo\`, or \`readable\`.`);
    }
    consumer = name;
  };
  const pipeToImpl = w => {
    let resolve;
    const p = new Promise(r => resolve = r);
    let closeOnAbort = () => w.close().catch(() => {});
    onFailure((sink, gone) => {
      try {
        if (!gone) {
          if (sink) sink.end();else w.close().catch(() => {});
        } else if (gone === "signal") closeOnAbort();
      } catch (_) {}
      resolve();
    });
    function flush() {
      allSettled(blockingPromises).then(awaited => {
        scheduleFlush(() => {
          if (dead) return resolve();
          try {
            doShell();
          } catch (err) {
            failRootRender(err);
            return;
          }
          if (!shellCompleted) return flush();
          if (claim()) return abandon();
          const encoder = new TextEncoder();
          const writer = w.getWriter();
          let pendingWrites = Promise.resolve();
          let ended = false;
          const failed = () => {
            if (!ended) {
              abandon("consumer");
              resolve();
            }
          };
          writer.closed && writer.closed.catch(failed);
          closeOnAbort = () => {
            ended = true;
            pendingWrites.then(() => writer.close()).catch(() => {});
          };
          buffer = writable = coalesceWrites(payload => {
            pendingWrites = pendingWrites.then(() => writer.write(encoder.encode(payload))).catch(failed);
          }, () => {
            pendingWrites.then(() => {
              ended = true;
              writer.releaseLock();
              w.close().catch(() => {});
              resolve();
            });
          });
          buffer.write(tmp);
          buffer.flush();
          firstFlushed = true;
          if (completed) {
            dispose();
            writable.end();
          } else flushEnd();
        }, awaited);
      });
    }
    flush();
    return p;
  };
  return {
    then(onFulfilled, onRejected) {
      if (canBatchStubs) stableOrder = true;
      const freezeHead = () => {
        if (requestEvent && requestEvent.response) commitResponseStub(requestEvent.response, {
          event: requestEvent
        });
      };
      const p = new Promise((resolve, reject) => {
        function complete() {
          freezeHead();
          dispose();
          resolve(tmp);
        }
        if (onCompleteAll) {
          let ogComplete = onCompleteAll;
          onCompleteAll = options => {
            ogComplete(options);
            complete();
          };
        } else onCompleteAll = complete;
        onFailure(() => cancelled ? reject(signal.reason) : resolve(tmp));
        function flush() {
          allSettled(blockingPromises).then(awaited => {
            scheduleFlush(() => {
              if (dead) return;
              sharedConfig.context = context;
              try {
                if (underRoot(() => blockingPromises.size !== lastBlockingSize || !resolveRootHoles() || blockingPromises.size !== lastBlockingSize || !headShellReady(headRegistry, p => blockingPromises.add(p)))) return flush();
              } catch (err) {
                failRootRender(err);
                return;
              }
              queue(flushEnd);
            }, awaited);
          });
        }
        flush();
      });
      return p.then(onFulfilled, onRejected);
    },
    pipe(w) {
      claimConsumer("pipe");
      const abandoned = w[SHELL_ABANDONED];
      onFailure((sink, gone) => {
        try {
          if (!gone) sink ? sink.end() : abandoned ? abandoned() : w.end();else if (!sink && abandoned) abandoned();else if (gone === "signal") w.end();
        } catch (_) {}
      });
      if (abandoned) w[ABANDON_RENDER] = abandon;
      function flush() {
        allSettled(blockingPromises).then(awaited => {
          scheduleFlush(() => {
            if (dead) return;
            try {
              doShell();
            } catch (err) {
              failRootRender(err);
              return;
            }
            if (!shellCompleted) return flush();
            if (claim()) return abandon();
            const sink = guardSink(w);
            buffer = writable = coalesceWrites(sink.write, sink.end);
            buffer.write(tmp);
            buffer.flush();
            firstFlushed = true;
            if (completed) {
              dispose();
              writable.end();
            } else flushEnd();
          }, awaited);
        });
      }
      flush();
    },
    pipeTo(w) {
      claimConsumer("pipeTo");
      return pipeToImpl(w);
    },
    get readable() {
      claimConsumer("readable");
      if (!cachedReadable) {
        const t = new TransformStream();
        pipeToImpl(t.writable);
        cachedReadable = t.readable;
      }
      return cachedReadable;
    }
  };
}
function HydrationScript(props) {
  if (sharedConfig.context) sharedConfig.context.bootstrap = true;
  const {
    eventNames,
    nonce
  } = {
    nonce: sharedConfig.context && sharedConfig.context.nonce,
    ...props
  };
  return ssr(hydrationBootstrap(eventNames, destinationNonce(nonce, "script"), true));
}
function ssrGroup(fn, n) {
  fn.$g = n;
  return fn;
}
function buildAsyncWrap(err, node) {
  const p = ssrHandleError(err);
  if (!p) return null;
  if (node.$rw) return {
    fn: node,
    p
  };
  const owner = getOwner();
  const live = sharedConfig.context && sharedConfig.context.liveHoles;
  const suppress = node.$lhSuppress || live && (live.suppressed || live.sweeping);
  if (!owner) {
    if (suppress) node.$lhSuppress = true;
    return {
      fn: node,
      p
    };
  }
  const fn = () => runWithOwner(owner, node);
  fn.$rw = true;
  if (suppress) fn.$lhSuppress = true;
  if (node.$lhSkip) fn.$lhSkip = true;
  if (node.$lhInTag) fn.$lhInTag = true;
  if (node.$lhAttr) fn.$lhAttr = node.$lhAttr;
  if (node.$lhBinding) fn.$lhBinding = node.$lhBinding;
  return {
    fn,
    p
  };
}
function ssrFirstGroupHit(hole) {
  try {
    return hole();
  } catch (err) {
    return buildAsyncWrap(err, hole);
  }
}
function tryResolveFunctionHole(hole) {
  let value;
  try {
    value = hole();
  } catch (err) {
    return buildAsyncWrap(err, hole) || "";
  }
  const t = typeof value;
  if (t === "string") return value;
  if (t === "number") return "" + value;
  if (value == null || t === "boolean") return "";
  return tryResolveString(value);
}
function mergeTemplateInto(result, node) {
  result.t[result.t.length - 1] += node.t[0];
  if (node.t.length > 1) {
    result.t.push(...node.t.slice(1));
    result.h.push(...node.h);
    result.p.push(...node.p);
  }
}
function appendResolvedNode(result, node) {
  if (node.fn !== undefined) {
    result.h.push(node.fn);
    result.p.push(node.p);
    result.t.push("");
  } else if (node.merge !== undefined) mergeTemplateInto(result, node.merge);else resolveSSRNode(node.bail, result);
}
let _lastGroupFn = null;
let _lastGroupArr = null;
let _lastGroupErr = null;
function ssrGroupSlot(fn, idx) {
  return () => {
    if (idx > 0 && _lastGroupFn === fn) {
      if (_lastGroupArr !== null) return _lastGroupArr[idx];
      throw _lastGroupErr;
    }
    _lastGroupFn = fn;
    _lastGroupArr = null;
    _lastGroupErr = null;
    try {
      _lastGroupArr = fn();
      return _lastGroupArr[idx];
    } catch (err) {
      _lastGroupErr = err;
      throw err;
    }
  };
}
function wireErrorMessage(err, scope) {
  const wire = ssrSanitizeError(err, null, undefined, undefined, scope);
  return String(wire && wire.message || wire);
}
const holePositionCache = new WeakMap();
function holeContentPositions(t) {
  let cached = holePositionCache.get(t);
  if (cached) return cached;
  const pos = [];
  const openOff = [];
  const closeOff = [];
  let inTag = false;
  let quote = "";
  let curOpen = null;
  let scanningName = false;
  for (let i = 0; i < t.length; i++) {
    const seg = t[i];
    let close = -1;
    const openAtStart = inTag;
    let reopened = false;
    for (let j = 0; j < seg.length; j++) {
      const ch = seg[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (inTag) {
        if (scanningName && (ch === " " || ch === "\t" || ch === "\n" || ch === ">" || ch === "/")) {
          scanningName = false;
          curOpen = {
            seg: i,
            off: j
          };
        }
        if (ch === '"' || ch === "'") quote = ch;else if (ch === ">") {
          inTag = false;
          if (openAtStart && !reopened && close === -1) close = j;
          curOpen = null;
        }
      } else if (ch === "<") {
        inTag = true;
        scanningName = true;
        reopened = true;
        curOpen = null;
      }
    }
    if (inTag && scanningName) {
      scanningName = false;
      curOpen = {
        seg: i,
        off: seg.length
      };
    }
    closeOff.push(close);
    openOff.push(inTag && curOpen && curOpen.seg === i ? curOpen.off : -1);
    if (i < t.length - 1) pos.push(!inTag);
  }
  cached = {
    pos,
    openOff,
    closeOff
  };
  holePositionCache.set(t, cached);
  return cached;
}
function createLiveHoles(sink, scoped, settled, errorScope) {
  let nextId = 0;
  const stamp = typeof creationStamp === "function" ? creationStamp : () => 0;
  const inScope = scoped && typeof inServerComponentScope === "function" ? inServerComponentScope : null;
  const stripMarkers = html => html.replace(/<!--lh:\/?\d+-->| data-lha="\d+"/g, "");
  // Karst fork: the swap and its restore run under the hole's owner, so a host that scopes
  // `sharedConfig.context` by owner sees `ctx` while `fn` runs.
  const swept = (owner, ctx, fn) => {
    let dispose;
    let before;
    const run = () => {
      const prev = sharedConfig.context;
      sharedConfig.context = ctx;
      try {
        return createRoot(d => {
          dispose = d;
          before = stamp();
          return fn();
        }, {
          transparent: true
        });
      } finally {
        sharedConfig.context = prev;
        engine.sweptOwners = before !== undefined && stamp() !== before;
        if (dispose) dispose();
      }
    };
    return owner ? runWithOwner(owner, run) : run();
  };
  const stripRow = html => html.replace(/<!--lh:\/?\d+-->| data-lha="\d+"|<!--lr-->/g, "");
  const rowsOf = v => Array.isArray(v) && v.$rows ? v : null;
  function holeValue(hole) {
    const b = hole.$lhBinding;
    if (b) {
      const v = hole();
      return b.fn && rowsOf(b.fn()) || v;
    }
    if (!hole.$fn) return hole();
    const v = hole.$fn();
    return rowsOf(v) || escape(v);
  }
  function resolveValue(value, res) {
    if (!Array.isArray(value) || !value.$rows) {
      resolveSSRNode(value, res);
      return null;
    }
    let rows = [];
    for (const row of value) {
      const r = resolveSSRNode(escape(row));
      res.t[res.t.length - 1] += "<!--lr-->" + r.t[0];
      if (r.h.length) {
        res.t.push(...r.t.slice(1));
        res.h.push(...r.h);
        res.p.push(...r.p);
        rows = null;
      } else if (rows) rows.push(engine.sweeping ? r.t[0] : stripRow(r.t[0]));
    }
    return rows;
  }
  function rowOps(last, rows) {
    const ops = [];
    const html = [];
    for (let i = 0; i < rows.length; i++) if (i >= last.length || rows[i] !== last[i]) {
      const patch = i < last.length ? rowPatch(last[i], rows[i]) : null;
      ops.push(patch ? [i, patch.p] : [i, rows[i]]);
      html.push(rows[i]);
    }
    if (ops.length >= rows.length) return null;
    return Object.defineProperty({
      n: rows.length,
      r: ops
    }, ROW_HTML, {
      value: html
    });
  }
  function resolveHoleValue(hole) {
    const result = {
      t: [""],
      h: [],
      p: [],
      rows: null,
      $: SSR_NODE
    };
    try {
      result.rows = resolveValue(holeValue(hole), result);
    } catch (err) {
      const wrap = buildAsyncWrap(err, hole);
      if (!wrap) throw err;
      result.h.push(wrap.fn);
      result.p.push(wrap.p);
      result.t.push("");
    }
    return result;
  }
  function closeChildren(b) {
    for (const c of b.children) {
      c.closed = true;
      if (c.key) sink.closeBinding(c.key);
      closeChildren(c);
    }
    b.children.length = 0;
  }
  let tops = 0;
  const ids = new Map();
  const scopeFor = hole => {
    const p = engine.scope;
    return {
      id: undefined,
      p,
      i: p ? p.c++ : tops++,
      n: null,
      c: 0,
      h: hole
    };
  };
  const scopeId = s => s.id !== undefined ? s.id : s.id = s.p ? scopeId(s.p) + "." + s.i : String(s.i);
  const collect = (v, id, forget) => (v.occ || (v.occ = new Map())).set(id, forget);
  function rescope(b, hole, fn) {
    const prevScope = engine.scope;
    const prevVisit = engine.visit;
    engine.scope = {
      id: scopeId(b.scope),
      p: null,
      i: 0,
      n: null,
      c: 0,
      h: hole
    };
    const visit = engine.visit = {
      occ: null
    };
    try {
      return fn();
    } finally {
      engine.scope = prevScope;
      engine.visit = prevVisit;
      b.next = visit.occ;
    }
  }
  function settleOccurrences(b) {
    const occ = b.next;
    b.next = null;
    if (b.occ) for (const [id, forget] of b.occ) if (!occ || !occ.has(id)) forget();
    b.occ = occ;
    if (occ) for (let a = b.up; a; a = a.up) for (const [id, forget] of occ) collect(a, id, forget);
  }
  function leave(b, parent, scope, visit) {
    engine.parent = parent;
    engine.scope = scope;
    engine.visit = visit;
    if (visit && b.occ) for (const [id, forget] of b.occ) collect(visit, id, forget);
  }
  const engine = {
    suppressed: 0,
    sweeping: false,
    parent: null,
    gateHit: false,
    sweptOwners: false,
    scope: null,
    visit: null,
    dry: false,
    slotId(prop, given) {
      const s = engine.scope;
      if (!s) return given;
      const n = s.n || (s.n = Object.create(null));
      const i = n[prop] || 0;
      n[prop] = i + 1;
      const sid = scopeId(s);
      const at = sid + "." + i + "\0" + prop;
      if (given !== undefined) {
        ids.set(at, given);
        return given;
      }
      return ids.get(at) || `${prop}#~${sid}.${i}`;
    },
    seen(id, forget) {
      if (engine.visit) collect(engine.visit, id, forget);
    },
    nest(hole) {
      const s = engine.scope;
      if (!s || s.h === hole || hole.$lhSkip || hole.$lhInTag || inScope && !inScope()) return undefined;
      engine.scope = scopeFor(hole);
      return s;
    },
    content(hole) {
      if (hole.$lhInTag) {
        const cap = hole.$lhAttr;
        if (!cap || cap.adopted || engine.suppressed || engine.sweeping) return null;
        const r = tryResolveFunctionHole(hole);
        if (typeof r !== "string") {
          const res = {
            t: [""],
            h: [],
            p: [],
            $: SSR_NODE
          };
          appendResolvedNode(res, r);
          return res;
        }
        if (--cap.waiting === 0 && !cap.closed) {
          try {
            cap.base = attrPartsText(cap.parts);
          } catch (err) {
            cap.base = null;
          }
          if (cap.base !== null) engine.attr(cap);
        }
        return r;
      }
      if (hole.$lhSuppress) {
        const r = {
          t: [""],
          h: [],
          p: [],
          $: SSR_NODE
        };
        let rows = null;
        const b = hole.$lhBinding;
        const run = () => {
          engine.suppressed++;
          try {
            rows = resolveValue(holeValue(hole), r);
          } catch (err) {
            const wrap = buildAsyncWrap(err, hole);
            if (wrap) {
              r.h.push(wrap.fn);
              r.p.push(wrap.p);
              r.t.push("");
            }
          } finally {
            engine.suppressed--;
          }
        };
        b && !engine.sweeping ? rescope(b, hole, run) : run();
        if (b && !b.closed && !r.h.length && !engine.sweeping) {
          b.last = stripMarkers(r.t[0]);
          b.rows = rows;
          settleOccurrences(b);
        }
        return r.h.length ? r : r.t[0];
      }
      if (engine.suppressed || engine.sweeping) return null;
      if (hole.$lhSkip) return null;
      if (inScope && !inScope()) return null;
      const ownersBefore = stamp();
      const owner = getOwner();
      const holeCtx = sharedConfig.context;
      const b = {
        key: null,
        children: [],
        last: null,
        rows: null,
        fn: hole.$fn,
        closed: false,
        scope: undefined,
        occ: null,
        next: null,
        up: engine.parent,
        sweep() {
          if (b.closed) return;
          const prevSweeping = engine.sweeping;
          engine.sweeping = true;
          engine.dry = b.last === null;
          let res;
          try {
            res = rescope(b, hole, () => swept(owner, holeCtx, () => resolveHoleValue(hole)));
          } catch (err) {
            b.closed = true;
            sink.closeBinding(b.key);
            sink.error(b.key, wireErrorMessage(err, errorScope));
            return;
          } finally {
            engine.sweeping = prevSweeping;
            engine.dry = false;
          }
          if (engine.sweptOwners && res.h.length) {
            b.closed = true;
            sink.closeBinding(b.key);
            return;
          }
          if (res.h.length) return;
          const html = res.t[0];
          if (b.last === null || html === b.last) return;
          const ops = b.rows && res.rows && rowOps(b.rows, res.rows);
          b.last = html;
          if (ops && !ops.r.length && ops.n === b.rows.length) return;
          b.rows = res.rows;
          closeChildren(b);
          settleOccurrences(b);
          sink.hole(b.key, html, ops && !html.includes("<!--slot:") ? ops : null);
        }
      };
      if (engine.parent) engine.parent.children.push(b);
      const prevParent = engine.parent;
      const prevScope = engine.scope;
      const prevVisit = engine.visit;
      const scope = b.scope = scopeFor(hole);
      engine.parent = b;
      engine.scope = scope;
      engine.visit = b;
      let value;
      let escalated = null;
      try {
        value = holeValue(hole);
      } catch (err) {
        const wrap = buildAsyncWrap(err, hole);
        if (!wrap) {
          leave(b, prevParent, prevScope, prevVisit);
          closeChildren(b);
          return "";
        }
        escalated = wrap;
      }
      if (!escalated && (typeof value === "function" && value.$lhSkip || value !== null && typeof value === "object" && value.$slot)) {
        leave(b, prevParent, prevScope, prevVisit);
        const r = {
          t: [""],
          h: [],
          p: [],
          $: SSR_NODE
        };
        engine.suppressed++;
        try {
          resolveSSRNode(value, r);
        } finally {
          engine.suppressed--;
        }
        return r.h.length ? r : r.t[0];
      }
      let res;
      let rows = null;
      if (escalated) {
        closeChildren(b);
        escalated.fn.$lhSuppress = true;
        escalated.fn.$lhBinding = b;
        res = {
          t: ["", ""],
          h: [escalated.fn],
          p: [escalated.p],
          $: SSR_NODE
        };
      } else {
        res = {
          t: [""],
          h: [],
          p: [],
          $: SSR_NODE
        };
        try {
          rows = resolveValue(value, res);
        } catch (_) {
          leave(b, prevParent, prevScope, prevVisit);
          closeChildren(b);
          return "";
        }
      }
      leave(b, prevParent, prevScope, prevVisit);
      if (stamp() !== ownersBefore) {
        return res.h.length ? res : res.t[0];
      }
      if (!res.h.length && settled && settled()) return res.t[0];
      const id = nextId++;
      const key = b.key = "lh:" + id;
      const open = `<!--lh:${id}-->`;
      const close = `<!--lh:/${id}-->`;
      if (!res.h.length) {
        b.last = stripMarkers(res.t[0]);
        b.rows = rows;
        sink.openBinding(key, b);
        return open + res.t[0] + close;
      }
      const t = res.t.slice();
      t[0] = open + t[0];
      t[t.length - 1] += close;
      sink.openBinding(key, b);
      return {
        t: t,
        h: res.h,
        p: res.p,
        $: SSR_NODE
      };
    },
    mint() {
      return nextId++;
    },
    open(text, off, hole) {
      const pending = hole && hole.$lhAttr;
      let inject;
      let id;
      if (pending && !pending.adopted && text.startsWith(pending.inject, off)) {
        pending.adopted = true;
        ({
          id,
          inject
        } = pending);
      } else {
        id = nextId++;
        inject = ` data-lha="${id}"`;
        text = text.slice(0, off) + inject + text.slice(off);
      }
      const prefix = text.slice(off + inject.length);
      return {
        id,
        parts: [prefix],
        base: prefix,
        inject,
        waiting: 0,
        text
      };
    },
    retry(fn, cap) {
      if (typeof fn !== "function") return;
      fn.$lhInTag = true;
      if (cap) {
        fn.$lhAttr = cap;
        cap.waiting++;
      }
    },
    active() {
      return (!inScope || inScope()) && !(settled && settled());
    },
    attr(cap) {
      if (cap.waiting) {
        cap.owner = getOwner();
        cap.ctx = sharedConfig.context;
        return;
      }
      const owner = cap.owner !== undefined ? cap.owner : getOwner();
      const holeCtx = cap.ctx !== undefined ? cap.ctx : sharedConfig.context;
      const b = {
        key: "lha:" + cap.id,
        children: [],
        last: cap.base,
        closed: false,
        sweep() {
          if (b.closed) return;
          const prevSweeping = engine.sweeping;
          const prevScope = engine.scope;
          engine.sweeping = true;
          engine.scope = null;
          engine.gateHit = false;
          let html = "";
          try {
            swept(owner, holeCtx, () => html = attrPartsText(cap.parts));
          } catch (err) {
            if (ssrHandleError(err, true)) {
              if (!engine.sweptOwners) return;
              b.closed = true;
              sink.closeBinding(b.key);
              return;
            }
            b.closed = true;
            sink.closeBinding(b.key);
            sink.error("lha:" + cap.id, wireErrorMessage(err, errorScope));
            return;
          } finally {
            engine.sweeping = prevSweeping;
            engine.scope = prevScope;
          }
          if (engine.gateHit) {
            b.closed = true;
            sink.closeBinding(b.key);
            return;
          }
          if (html === b.last) return;
          const before = attrNames(b.last);
          const after = attrNames(html);
          const removed = before.filter(n => !after.includes(n));
          b.last = html;
          sink.attr(String(cap.id), html, removed);
        }
      };
      if (sink.attrBaseline) sink.attrBaseline(b.key, cap.base);
      sink.openBinding(b.key, b);
    }
  };
  return engine;
}
function attrNames(text) {
  const names = [];
  const re = /(?:^|\s)([^\s=/>"']+)(?:="[^"]*")?/g;
  let m;
  while (m = re.exec(text)) names.push(m[1]);
  return names;
}
const ROW_HTML = Symbol.for("solid.rowHtml");
const ROW_TOKEN = /<(\/?)([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!--([\s\S]*?)-->/g;
const ROW_VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const ROW_FOREIGN = /^(?:svg|math)$/i;
const ROW_RAW = /^(?:script|style|textarea|title|template)$/i;
const ROW_KEY = /\s_key(?:="[^"]*")?(?![^\s/])/;
const rowKey = attrs => (ROW_KEY.exec(attrs) || [""])[0];
const ROW_ENTITY = /&(?:amp|lt|gt|quot|#39);/g;
const ROW_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'"
};
function rowText(text) {
  if (!text.includes("&")) return text;
  if (text.replace(ROW_ENTITY, "").includes("&")) return null;
  return text.replace(ROW_ENTITY, e => ROW_ENTITIES[e]);
}
const ROW_HASH_SEED = 0x811c9dc5;
function rowPatch(a, b) {
  const ra = new RegExp(ROW_TOKEN);
  const rb = new RegExp(ROW_TOKEN);
  const p = [];
  const stack = [[-1, 0, false]];
  let el = -1;
  let h = ROW_HASH_SEED;
  let ia = 0;
  let ib = 0;
  for (;;) {
    const ma = ra.exec(a);
    const mb = rb.exec(b);
    const ta = a.slice(ia, ma ? ma.index : a.length);
    const tb = b.slice(ib, mb ? mb.index : b.length);
    const top = stack[stack.length - 1];
    if (ta !== tb) {
      const text = rowText(tb);
      if (text === null) return null;
      p.push([top[0], top[1], text]);
    }
    if (!ma || !mb) return !ma && !mb ? {
      p,
      h: h >>> 0
    } : null;
    ia = ra.lastIndex;
    ib = rb.lastIndex;
    if (ma[4] !== undefined || mb[4] !== undefined) {
      if (ma[4] !== mb[4]) return null;
      top[1]++;
    } else if (ma[1] !== mb[1] || ma[2] !== mb[2]) return null;else if (ROW_RAW.test(ma[2])) return null;else if (ma[1]) {
      if (stack.length === 1) return null;
      stack.pop();
    } else {
      el++;
      top[1]++;
      const foreign = top[2] || ROW_FOREIGN.test(ma[2]);
      if (ma[3] !== mb[3]) {
        if (foreign || rowKey(ma[3]) !== rowKey(mb[3])) return null;
        p.push([el, mb[3].replace(/\/$/, "")]);
      }
      if (!ROW_VOID.test(ma[2]) && !ma[3].endsWith("/")) stack.push([el, 0, foreign]);
    }
  }
}
function attrPartsText(parts) {
  let html = "";
  let group = null;
  let groupVal = null;
  for (const part of parts) {
    if (typeof part === "string") {
      html += part;
      continue;
    }
    let v;
    if (part.g) {
      if (group !== part.g) {
        group = part.g;
        groupVal = part.g();
      }
      v = groupVal[part.i];
    } else {
      v = part.f();
    }
    const vt = typeof v;
    if (vt === "string" || vt === "number") html += v;
  }
  return html;
}
function ssr(t) {
  const len = arguments.length;
  if (len === 1) return {
    t: t,
    $: SSR_NODE
  };
  let s = t[0];
  let result = null;
  let lastGroup = null;
  let lastGroupVal = null;
  let lastGroupIdx = 0;
  const live = sharedConfig.context && sharedConfig.context.liveHoles;
  const hp = live ? holeContentPositions(t) : null;
  let lastOpen = null;
  let cap = null;
  if (live && hp.openOff[0] >= 0) lastOpen = {
    r: null,
    seg: -1,
    off: hp.openOff[0]
  };
  const captureStart = hole => {
    if (cap) return true;
    if (!lastOpen || live.suppressed || live.sweeping || !live.active()) return false;
    if (lastOpen.r === null && result !== null && result.t.length === 1) {
      lastOpen.r = result;
      lastOpen.seg = 0;
    }
    if (lastOpen.r !== result || result !== null && lastOpen.seg !== result.t.length - 1) {
      return false;
    }
    cap = live.open(result === null ? s : result.t[lastOpen.seg], lastOpen.off, hole);
    if (result === null) s = cap.text;else result.t[lastOpen.seg] = cap.text;
    return true;
  };
  for (let i = 1; i < len; i++) {
    const hole = arguments[i];
    const ht = typeof hole;
    if (ht === "string") {
      if (result === null) s += hole;else result.t[result.t.length - 1] += hole;
      if (cap) {
        cap.parts.push(hole);
        cap.base += hole;
      }
    } else if (ht === "number") {
      if (result === null) s += hole;else result.t[result.t.length - 1] += hole;
      if (cap) {
        cap.parts.push("" + hole);
        cap.base += hole;
      }
    } else if (hole == null || ht === "boolean") ; else if (ht === "function" && hole.$g) {
      let value;
      let hasValue = false;
      if (lastGroup !== hole) {
        const r = ssrFirstGroupHit(hole);
        if (r !== null) {
          lastGroup = hole;
          lastGroupVal = r;
          lastGroupIdx = 0;
          if (!Array.isArray(r) && result === null) {
            result = {
              t: [s],
              h: [],
              p: [],
              $: SSR_NODE
            };
            s = "";
          }
        }
      }
      if (lastGroup === hole) {
        if (Array.isArray(lastGroupVal)) {
          value = lastGroupVal[lastGroupIdx++];
          hasValue = true;
          if (live && !hp.pos[i - 1] && captureStart(hole)) {
            cap.parts.push({
              g: hole,
              i: lastGroupIdx - 1
            });
          }
        } else {
          const slot = ssrGroupSlot(lastGroupVal.fn, lastGroupIdx++);
          if (live && !hp.pos[i - 1]) {
            const capturing = captureStart(hole);
            if (capturing) cap.parts.push({
              g: hole,
              i: lastGroupIdx - 1
            });
            live.retry(slot, capturing && cap);
          }
          result.h.push(slot);
          result.p.push(lastGroupVal.p);
          result.t.push("");
        }
      }
      if (hasValue) {
        const vt = typeof value;
        if (vt === "string" || vt === "number") {
          if (result === null) s += value;else result.t[result.t.length - 1] += value;
          if (cap && !hp.pos[i - 1]) cap.base += value;
        } else if (value == null || vt === "boolean") ; else if (result !== null) {
          resolveSSRNode(value, result);
        } else {
          const rs = tryResolveString(value);
          if (typeof rs === "string") {
            s += rs;
          } else {
            result = {
              t: [s],
              h: [],
              p: [],
              $: SSR_NODE
            };
            s = "";
            if (rs.merge !== undefined) mergeTemplateInto(result, rs.merge);else resolveSSRNode(rs.bail, result);
          }
        }
      }
    } else if (ht === "function") {
      let liveNode = null;
      if (live && hp.pos[i - 1] && (liveNode = live.content(hole)) !== null) {
        if (typeof liveNode === "string") {
          if (result === null) s += liveNode;else result.t[result.t.length - 1] += liveNode;
        } else {
          if (result === null) {
            result = {
              t: [s],
              h: [],
              p: [],
              $: SSR_NODE
            };
            s = "";
          }
          resolveSSRNode(liveNode, result);
        }
      } else if (result !== null) {
        const inTag = live && !hp.pos[i - 1];
        const capturing = inTag && captureStart(hole);
        const li = capturing ? result.t.length - 1 : 0;
        const before = capturing ? result.t[li].length : 0;
        const pushed = result.h.length;
        if (live) live.suppressed++;
        try {
          resolveSSRNode(hole, result);
        } finally {
          if (live) live.suppressed--;
        }
        if (inTag) {
          for (let k = pushed; k < result.h.length; k++) live.retry(result.h[k], capturing && cap);
        }
        if (capturing) {
          if (result.t.length - 1 === li) cap.base += result.t[li].slice(before);
          cap.parts.push({
            f: hole
          });
        }
      } else {
        const capturing = live && !hp.pos[i - 1] && captureStart(hole);
        const scope = live && hp.pos[i - 1] && live.nest(hole);
        const r = tryResolveFunctionHole(hole);
        if (scope) live.scope = scope;
        if (typeof r === "string") {
          s += r;
          if (capturing) {
            cap.base += r;
            cap.parts.push({
              f: hole
            });
          }
        } else {
          result = {
            t: [s],
            h: [],
            p: [],
            $: SSR_NODE
          };
          s = "";
          appendResolvedNode(result, r);
          if (capturing) cap.parts.push({
            f: hole
          });
          if (live && !hp.pos[i - 1]) for (const h of result.h) live.retry(h, capturing && cap);
        }
      }
    } else if (result !== null) {
      resolveSSRNode(hole, result);
    } else {
      const r = tryResolveString(hole);
      if (typeof r === "string") {
        s += r;
      } else {
        result = {
          t: [s],
          h: [],
          p: [],
          $: SSR_NODE
        };
        s = "";
        appendResolvedNode(result, r);
      }
    }
    const next = t[i];
    if (live) {
      if (cap) {
        const co = hp.closeOff[i];
        if (co >= 0) {
          const tail = next.slice(0, co);
          cap.parts.push(tail);
          cap.base += tail;
          live.attr(cap);
          cap = null;
        } else {
          cap.parts.push(next);
          cap.base += next;
        }
      }
      if (hp.openOff[i] >= 0) {
        lastOpen = result === null ? {
          r: null,
          seg: -1,
          off: s.length + hp.openOff[i]
        } : {
          r: result,
          seg: result.t.length - 1,
          off: result.t[result.t.length - 1].length + hp.openOff[i]
        };
      }
    }
    if (result === null) s += next;else result.t[result.t.length - 1] += next;
  }
  if (result === null) return {
    t: s,
    $: SSR_NODE
  };
  return result;
}
function ssrClassName(value) {
  if (typeof value === "number") return "" + value;
  if (!value) return "";
  if (typeof value === "string") return escape(value, true);
  value = classListToObject(value);
  let classKeys = Object.keys(value),
    result = "";
  for (let i = 0, len = classKeys.length; i < len; i++) {
    const key = classKeys[i];
    const classValue = value[key];
    if (!key || key === "undefined" || !classValue) continue;
    result && (result += " ");
    result += escape(key, true);
  }
  return result;
}
function ssrStyle(value) {
  if (!value) return "";
  if (typeof value === "string") return escape(value, true);
  let result = "";
  const k = Object.keys(value);
  for (let i = 0; i < k.length; i++) {
    const s = escape(k[i], true);
    const v = value[k[i]];
    if (v != undefined) {
      const r = escape(v, true);
      if (r != undefined && r !== "undefined") {
        if (result) result += ";";
        result += `${s}:${r}`;
      }
    }
  }
  return result;
}
function ssrStyleProperty(name, value) {
  return value != null ? name + value : "";
}
function ssrStyleProperties(...entries) {
  let result = "";
  for (let i = 0; i < entries.length; i += 2) {
    const entry = ssrStyleProperty(entries[i], entries[i + 1]);
    if (entry) result = result ? result + ";" + entry : entry;
  }
  return result;
}
function ssrElement(tag, props, children, needsId, skip, attrs) {
  const hk = needsId ? ssrHydrationKey() : "";
  if (typeof props === "function") props = props();
  let sources = null;
  let proxy = false;
  let viewKeys = null;
  let owners = null;
  const ctx = renderConfig.context;
  const link = tag === "a" && ctx !== undefined && ctx.linkClaim !== undefined ? {} : null;
  if (Array.isArray(props)) {
    let i = 0;
    for (; i < props.length; i++) {
      const s = props[i];
      if (!s || typeof s === "function" || $PROXY in s) break;
    }
    if (i === props.length) sources = props;else {
      viewKeys = [];
      owners = [];
      collectSpreadSources(props, viewKeys, owners);
    }
  } else if (!props) {
    props = {};
  } else if ($PROXY in props) {
    if (viewOf(props) !== undefined) {
      viewKeys = [];
      owners = [];
      sourceOwners(props, viewKeys, owners);
    } else proxy = true;
  }
  const info = tagInfo(tag);
  const skipChildren = info.isVoid;
  let sel, optValue, optOwn;
  let result = info.open + hk;
  let childOwner = null;
  const last = sources === null ? 0 : sources.length - 1;
  let keysOf = null;
  if (sources !== null) {
    keysOf = new Array(last + 1);
    for (let s = 0; s <= last; s++) keysOf[s] = Object.keys(sources[s]);
  }
  for (let s = 0; s <= last; s++) {
    const keys = owners !== null ? viewKeys : keysOf !== null ? keysOf[s] : proxy ? Reflect.ownKeys(props) : Object.keys(props);
    if (sources !== null) props = sources[s];
    nextKey: for (let i = 0; i < keys.length; i++) {
      let prop = keys[i];
      if (typeof prop !== "string" || skip !== undefined && skip(prop)) continue;
      if (owners !== null) props = owners[i];
      for (let j = s + 1; j <= last; j++) {
        if (keysOf[j].includes(prop)) continue nextKey;
      }
      if (info.sel === 1 && prop === "value") {
        const value = props[prop];
        sel = ssrSelect(value);
        continue;
      }
      if (info.textarea && (prop === "value" || prop === "defaultValue")) {
        const value = props[prop];
        if (value !== null) children = escape(value);
        continue;
      }
      if (ChildProperties.has(prop)) {
        if (children === undefined && childOwner === null && !skipChildren) {
          if (prop === "children") childOwner = props;else children = info.raw || prop === "innerHTML" ? props[prop] : escape(props[prop]);
        }
        continue;
      }
      const key = prop;
      if (info.formAttributes !== undefined) {
        prop = spreadFormAttribute(prop, info, keys, keysOf, skip);
        if (prop === undefined) continue;
      }
      const value = props[key];
      if (value == undefined || prop.startsWith("prop:") || prop === "ref" || isEventName(prop)) continue;
      if (link !== null && LinkAttributes.has(prop)) link[prop] = value;
      if (info.sel === 2) {
        if (prop === "value") optValue = value;else if (prop === "selected" && value) optOwn = true;
      }
      if (prop === "style") {
        result += ` style="${ssrStyle(value)}"`;
      } else if (prop === "class") {
        result += ` class="${ssrClassName(value)}"`;
      } else if (typeof value === "boolean") {
        if (value && isAttrName(prop)) result += ` ${prop}`;
      } else if (isAttrName(prop)) {
        result += value === "" ? ` ${prop}` : ` ${prop}="${escape(value, true)}"`;
      }
    }
  }
  if (attrs !== undefined) result += typeof attrs === "function" ? attrs() : attrs;
  if (link !== null && link.href !== undefined) result += ssrLinkClaim(link);
  if (skipChildren) return {
    t: result + " />",
    $: SSR_NODE
  };
  if (sel !== undefined) children = ssrIn(sel, () => spreadChildren(info, childOwner, children));else children = spreadChildren(info, childOwner, children);
  if (info.sel === 2) result += ssrOption(optValue !== undefined || typeof children !== "string" ? optValue : children.replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim(), undefined, optOwn);
  let thunk = null;
  if (typeof children === "function" && (ctx === undefined || !ctx.liveHoles)) {
    thunk = children;
    ssrTextTail = false;
    try {
      children = thunk();
    } catch (err) {
      const res = {
        t: [""],
        h: [],
        p: [],
        $: SSR_NODE
      };
      pushSSRAsyncHole(res, err, thunk);
      return ssr([result + ">", info.close], res);
    }
  }
  const ct = typeof children;
  if (ct === "string" || ct === "number") return {
    t: result + ">" + children + info.close,
    $: SSR_NODE
  };
  if (children == null || ct === "boolean") return {
    t: result + ">" + info.close,
    $: SSR_NODE
  };
  if (ct === "object" && children.$ === SSR_NODE && !children.h && typeof children.t === "string") return {
    t: result + ">" + children.t + info.close,
    $: SSR_NODE
  };
  if (thunk === null) return ssr([result + ">", info.close], resolveSSRNode(children, undefined, true));
  const res = {
    t: [""],
    h: [],
    p: [],
    $: SSR_NODE
  };
  try {
    resolveSSRNode(children, res, false, true);
  } catch (err) {
    pushSSRAsyncHole(res, err, thunk);
  }
  return ssr([result + ">", info.close], res);
}
function spreadChildren(info, childOwner, children) {
  if (childOwner !== null) children = info.raw ? childOwner.children : escape(childOwner.children);
  return typeof children === "function" ? children() : children;
}
function collectSpreadSources(props, viewKeys, owners) {
  for (let i = 0; i < props.length; i++) {
    let s = props[i];
    if (typeof s === "function") s = s();
    if (s) sourceOwners(s, viewKeys, owners);
  }
}
function spreadFormAttribute(prop, info, keys, keysOf, skip) {
  const defaultProp = info.formDefaults[prop];
  if (defaultProp !== undefined && (skip === undefined || !skip(defaultProp))) {
    if (keysOf !== null) {
      for (let j = 0; j < keysOf.length; j++) {
        if (keysOf[j].includes(defaultProp)) return;
      }
    } else if (keys.includes(defaultProp)) return;
  }
  const attr = info.formAttributes[prop];
  if (attr !== undefined && skip !== undefined && skip(attr)) return;
  return attr === undefined ? prop : attr;
}
function ssrElementAttribute(key, value) {
  if (value == undefined) return "";
  if (key === "style" || key === "class") return ` ${key}="${key === "class" ? ssrClassName(value) : ssrStyle(value)}"`;
  if (typeof value === "boolean") return value ? ` ${key}` : "";
  return value === "" ? ` ${key}` : ` ${key}="${escape(value, true)}"`;
}
function ssrAttribute(key, value) {
  if (typeof value === "string") return ` ${key}="${value}"`;
  if (value == null || value === false) return "";
  if (typeof value === "object") return ` ${key}="${escape(String(value), true)}"`;
  if (typeof value === "function") return ` ${key}="${escape(String(value), true)}"`;
  return value === true ? ` ${key}` : ` ${key}="${value}"`;
}
function ssrHydrationKey() {
  const hk = getHydrationKey();
  return hk ? ` _hk=${hk}` : "";
}
function ssrLinkClaim(attrs) {
  const ctx = renderConfig.context;
  if (ctx === undefined || ctx.linkClaim === undefined || attrs["aria-current"] != null) return "";
  return ctx.linkClaim(attrs);
}
const SELECT = Symbol();
function ssrSelect(value) {
  const owner = createOwner({
    transparent: true
  });
  const state = {
    v: value,
    d: false,
    o: owner
  };
  owner._context = {
    ...owner._context,
    [SELECT]: state
  };
  return state;
}
function ssrIn(state, fn) {
  const r = runWithOwner(state.o, fn);
  if (typeof r !== "function") return r;
  const w = Object.assign(() => ssrIn(state, r), r);
  if (r.$fn) {
    const inner = r.$fn;
    w.$fn = Object.defineProperty(() => ssrIn(state, inner), "name", {
      value: inner.name
    });
  }
  return w;
}
function ssrOption(value, state, own) {
  if (state === undefined) {
    const o = getOwner();
    if (!o || !(state = o._context[SELECT])) return "";
  }
  if (own) return state.d = true, "";
  if (state.d) return "";
  if (typeof value === "function") value = value();
  if (value == null) return "";
  value = String(value);
  const v = state.v;
  return v != null && (v.map ? v.some(x => x != null && String(x) === value) : String(v) === value) ? " selected" : "";
}
function escape(s, attr) {
  const t = typeof s;
  if (t !== "string") {
    if (!attr && Array.isArray(s)) {
      const joined = tryJoinPlainSSRArray(s);
      if (joined !== undefined) return joined;
      const src = s;
      s = s.slice();
      for (let i = 0; i < s.length; i++) s[i] = escape(s[i]);
      if (src.$slot) s.$slot = true;
      return s;
    }
    if (!attr && t === "function") return escapeLate(s);
    if (attr) {
      if (s == null || t === "boolean" || t === "number") return s;
      return escape(String(s), attr);
    }
    return s;
  }
  const i = s.search(attr ? ESCAPE_ATTR : ESCAPE_CONTENT);
  if (i < 0) return s;
  return escapeSlow(s, attr, i);
}
function escapeLate(fn) {
  if (fn.$esc) return fn;
  const w = () => escape(fn());
  w.$esc = true;
  w.$fn = fn;
  if (fn.$lhSkip) w.$lhSkip = true;
  if (fn.$lhSuppress) w.$lhSuppress = true;
  if (fn.$lhBinding) w.$lhBinding = fn.$lhBinding;
  return w;
}
const ESCAPE_CONTENT = /[&<]/;
const ESCAPE_ATTR = /[&"<]/;
function escapeSlow(s, attr, start) {
  if (attr) return escapeAttrSlow(s, start);
  const c0 = s.charCodeAt(start);
  let iDelim = c0 === 60 ? start : s.indexOf("<", start);
  let iAmp = c0 === 38 ? start : s.indexOf("&", start);
  let left = 0,
    out = "";
  while (iDelim >= 0 && iAmp >= 0) {
    if (iDelim < iAmp) {
      if (left < iDelim) out += s.substring(left, iDelim);
      out += "&lt;";
      left = iDelim + 1;
      iDelim = s.indexOf("<", left);
    } else {
      if (left < iAmp) out += s.substring(left, iAmp);
      out += "&amp;";
      left = iAmp + 1;
      iAmp = s.indexOf("&", left);
    }
  }
  if (iDelim >= 0) {
    do {
      if (left < iDelim) out += s.substring(left, iDelim);
      out += "&lt;";
      left = iDelim + 1;
      iDelim = s.indexOf("<", left);
    } while (iDelim >= 0);
  } else while (iAmp >= 0) {
    if (left < iAmp) out += s.substring(left, iAmp);
    out += "&amp;";
    left = iAmp + 1;
    iAmp = s.indexOf("&", left);
  }
  return left < s.length ? out + s.substring(left) : out;
}
function escapeAttrSlow(s, start) {
  const c0 = s.charCodeAt(start);
  let iQuot = c0 === 34 ? start : s.indexOf('"', start);
  let iAmp = c0 === 38 ? start : s.indexOf("&", start);
  let iLt = c0 === 60 ? start : s.indexOf("<", start);
  let left = 0,
    out = "";
  for (;;) {
    let i = -1,
      ent;
    if (iQuot >= 0) {
      i = iQuot;
      ent = "&quot;";
    }
    if (iAmp >= 0 && (i < 0 || iAmp < i)) {
      i = iAmp;
      ent = "&amp;";
    }
    if (iLt >= 0 && (i < 0 || iLt < i)) {
      i = iLt;
      ent = "&lt;";
    }
    if (i < 0) break;
    if (left < i) out += s.substring(left, i);
    out += ent;
    left = i + 1;
    if (i === iQuot) iQuot = s.indexOf('"', left);else if (i === iAmp) iAmp = s.indexOf("&", left);else iLt = s.indexOf("<", left);
  }
  return left < s.length ? out + s.substring(left) : out;
}
function tryJoinPlainSSRArray(nodes) {
  if (nodes.length === 0) return undefined;
  let out = "";
  for (let i = 0, len = nodes.length; i < len; i++) {
    const node = nodes[i];
    if (node == null || typeof node !== "object" || node.$ !== SSR_NODE || node.h || typeof node.t !== "string") {
      return undefined;
    }
    out += node.t;
  }
  return out;
}
function getHydrationKey() {
  const hydrate = sharedConfig.context;
  return hydrate && sharedConfig.getNextContextId();
}
function applyRef(r, element) {
  Array.isArray(r) ? r.flat(Infinity).forEach(f => f && f(element)) : r(element);
}
function generateHydrationScript({
  eventNames,
  nonce
} = {}) {
  return hydrationBootstrap(eventNames, destinationNonce(nonce, "script"), false);
}
function hydrationBootstrap(eventNames = ["click", "input"], nonce, ledger) {
  return `<script${nonce ? ` nonce="${escape(String(nonce), true)}"` : ""}>window._$HY||(e=>{let t=e=>e&&e.hasAttribute&&(e.hasAttribute("_hk")?e:t(e.host&&e.host.nodeType?e.host:e.parentNode));["${eventNames.join('","')}"].forEach((o=>document.addEventListener(o,(o=>{if(!e.events)return;let n=o.composedPath&&o.composedPath()[0]||o.target,s=t(n);s&&!e.completed.has(s)&&e.events.push([s,o,n])}))))})(_$HY={events:[],completed:new WeakSet,r:new Proxy({},{set:(r,k,v)=>(v instanceof Promise&&v.catch(()=>{}),r[k]=v,!0)}),${ledger ? "s:{}," : ""}fe(){}});</script><!--xs-->`;
}
function queue(fn) {
  return Promise.resolve().then(fn);
}
const deferFlush = typeof setImmediate === "function" ? setImmediate : fn => setTimeout(fn, 0);
function allSettled(promises) {
  let size = promises.size;
  return Promise.allSettled(promises).then(() => {
    if (promises.size !== size) return allSettled(promises);
    return size;
  });
}
function withShellEnd(html, context, renderId, nonce, noScripts) {
  if (noScripts || !context || !context.bootstrap) return html;
  const id = JSON.stringify(renderId).replace(/</g, "\\u003C");
  const marker = `<script${nonceAttr(nonce, "script")}>_$HY.s[${id}]=1,_$HY.sw&&_$HY.sw(${id})</script>`;
  const at = html.indexOf("</body>", html.length - 512);
  return at < 0 ? html + marker : html.slice(0, at) + marker + html.slice(at);
}
function assembleDocument(html, emittedAssets, preloadLinks, inlineStyles, scripts, nonce, headTags, onHead, lowModules) {
  const scriptTag = scripts ? `<script${nonceAttr(nonce, "script")}>${scripts}</script>` : "";
  const title = headTags ? headTags.title : null;
  let headTagsHtml = headTags ? headTags.html : "";
  const headPrelude = headTags ? headTags.prelude : "";
  if (!onHead && title == null && !headTagsHtml && !headPrelude && !(emittedAssets && emittedAssets.size) && !preloadLinks && !(inlineStyles && inlineStyles.size)) {
    if (!scriptTag) return html;
    const xs = html.indexOf("<!--xs-->");
    return xs === -1 ? html + scriptTag : html.slice(0, xs) + scriptTag + html.slice(xs);
  }
  if (headPrelude) {
    const open = html.match(/<head(?:\s[^>]*)?>/);
    if (open) {
      const at = open.index + open[0].length;
      html = html.slice(0, at) + headPrelude + html.slice(at);
    }
  }
  let headIdx = html.indexOf("</head>");
  if (headIdx === -1) {
    if (onHead) {
      let titleHtml = "";
      if (title != null) {
        titleHtml = headTags.noScripts ? `<title data-dh="title">${escape(title)}</title>` : `<script${nonceAttr(nonce, "script")}>(function(x,t){(t=document.querySelector("title"))?(t.hasAttribute("data-dh")||t.setAttribute("data-dhf",t.textContent),t.textContent=x):(document.title=x,t=document.querySelector("title"));t&&t.setAttribute("data-dh","title")})(${JSON.stringify(title).replace(/</g, "\\u003C")})</script>`;
      }
      onHead(headPrelude + headTagsHtml + titleHtml + renderHeadAssets(emittedAssets, preloadLinks, inlineStyles, nonce, lowModules));
    }
    if (!scriptTag) return html;
    const xs = html.indexOf("<!--xs-->");
    return xs === -1 ? html + scriptTag : html.slice(0, xs) + scriptTag + html.slice(xs);
  }
  if (title != null) {
    const winner = escape(title);
    const open = html.match(/<head(?:\s[^>]*)?>/);
    const from = open ? open.index + open[0].length : 0;
    const m = /<title(\s[^>]*)?>([\s\S]*?)<\/title>/.exec(html.slice(from, headIdx));
    if (m) {
      const at = from + m.index;
      const stash = m[2].replace(/"/g, "&quot;");
      html = html.slice(0, at) + `<title${m[1] || ""} data-dh="title" data-dhf="${stash}">${winner}</title>` + html.slice(at + m[0].length);
      headIdx = html.indexOf("</head>");
    } else {
      headTagsHtml = `<title data-dh="title">${winner}</title>` + headTagsHtml;
    }
  }
  const head = headTagsHtml + renderHeadAssets(emittedAssets, preloadLinks, inlineStyles, nonce, lowModules);
  if (!scriptTag) return html.slice(0, headIdx) + head + html.slice(headIdx);
  const xsIdx = html.indexOf("<!--xs-->");
  if (xsIdx === -1) return html.slice(0, headIdx) + head + html.slice(headIdx) + scriptTag;
  return xsIdx < headIdx ? html.slice(0, xsIdx) + scriptTag + html.slice(xsIdx, headIdx) + head + html.slice(headIdx) : html.slice(0, headIdx) + head + html.slice(headIdx, xsIdx) + scriptTag + html.slice(xsIdx);
}
function renderHeadAssets(emittedAssets, preloadLinks, inlineStyles, nonce, lowModules) {
  let head = "";
  const styleAttr = nonceAttr(nonce, "style");
  const scriptAttr = nonceAttr(nonce, "script");
  if (emittedAssets && emittedAssets.size) {
    for (const url of emittedAssets) {
      head += isCssUrl(url) ? `<link rel="stylesheet" href="${url}"${styleAttr}>` : modulePreloadLink(url, scriptAttr, lowModules);
    }
  }
  if (preloadLinks) {
    for (const entry of preloadLinks) head += `<link${entry.attrHtml}>`;
  }
  if (inlineStyles && inlineStyles.size) {
    for (const entry of inlineStyles.values()) {
      if (entry.emitted) continue;
      entry.emitted = true;
      head += renderInlineStyle(entry, nonce);
    }
  }
  return head;
}
function serializeFragmentAssets(key, boundaryModules, context, name = key) {
  const map = boundaryModules.get(key);
  if (!map || !Object.keys(map).length) return;
  context.serialize(name + "_assets", {
    ...map
  });
}
function propagateBoundaryStyles(childKey, parentKey, tracking) {
  const childStyles = tracking.getBoundaryStyles(childKey);
  if (!childStyles) return;
  let parentStyles = tracking.boundaryStyles.get(parentKey);
  if (!parentStyles) {
    parentStyles = new Set();
    tracking.boundaryStyles.set(parentKey, parentStyles);
  }
  for (const url of childStyles) {
    parentStyles.add(url);
  }
}
function collectStreamStyles(key, tracking, headStyles) {
  const styles = tracking.getBoundaryStyles(key);
  const links = [];
  const inline = [];
  if (!styles) return {
    links,
    inline
  };
  for (const entry of styles) {
    if (typeof entry === "string") {
      if (!headStyles || !headStyles.has(entry)) links.push(entry);
    } else if (entry.emitted) {
      continue;
    } else if (entry.attrHtml !== undefined) {
      entry.emitted = true;
      links.push(entry);
    } else {
      entry.emitted = true;
      inline.push(entry);
    }
  }
  return {
    links,
    inline
  };
}
function escapeStyleContent(content) {
  return content.replace(/<\/(style)/gi, "<\\/$1");
}
function renderInlineStyle(entry, nonce) {
  let attrs = "";
  let hasNonce = false;
  if (entry.attrs) {
    for (const name in entry.attrs) {
      if (name.length === 5 && asciiLowerCase(name) === "nonce") hasNonce = true;
      attrs += ` ${name}="${escape(String(entry.attrs[name]), true)}"`;
    }
  }
  const nonceHtml = hasNonce ? "" : nonceAttr(nonce, "style");
  return `<style${nonceHtml} data-asset="${escape(entry.id, true)}"${attrs}>${escapeStyleContent(entry.content)}</style>`;
}
function waitForFragments(registry, key) {
  for (const k of [...registry.keys()].reverse()) {
    if (key.startsWith(k)) return k;
  }
  return false;
}
function replacePlaceholder(html, key, value) {
  const marker = `<template id="pl-${key}">`;
  const close = `<!--pl-${key}-->`;
  const first = html.indexOf(marker);
  if (first === -1) return html;
  const last = html.indexOf(close, first + marker.length);
  return html.slice(0, first) + value + html.slice(last + close.length);
}
function classListToObject(classList) {
  if (Array.isArray(classList)) {
    const result = {};
    flattenClassList(classList, result);
    return result;
  }
  return classList;
}
function flattenClassList(list, result) {
  for (let i = 0, len = list.length; i < len; i++) {
    const item = list[i];
    if (Array.isArray(item)) flattenClassList(item, result);else if (typeof item === "object" && item != null) Object.assign(result, item);
    else if (typeof item !== "boolean" && (item || item === 0)) result[item] = true;
  }
}
let ssrTextTail = false;
function tryResolveString(node, nested) {
  if (!nested) ssrTextTail = false;
  const t = typeof node;
  if (t === "string" || t === "number") {
    const s = ssrTextTail ? "<!--!$-->" + node : "" + node;
    ssrTextTail = true;
    return s;
  }
  if (node == null || t === "boolean") return "";
  if (t === "object") {
    if (Array.isArray(node)) {
      const joined = tryJoinPlainSSRArray(node);
      if (joined !== undefined) {
        ssrTextTail = false;
        return joined;
      }
      let s = "";
      for (let i = 0, len = node.length; i < len; i++) {
        const r = tryResolveString(node[i], true);
        if (typeof r !== "string") return {
          bail: node
        };
        s += r;
      }
      return s;
    }
    if (node.$ !== SSR_NODE) {
      return "";
    }
    if (node.h && node.h.length > 0) return {
      merge: node
    };
    ssrTextTail = false;
    return Array.isArray(node.t) ? node.t[0] : node.t;
  }
  if (t === "function") {
    let v;
    try {
      v = node();
    } catch (err) {
      const wrap = buildAsyncWrap(err, node);
      if (wrap) ssrTextTail = true;
      return wrap || "";
    }
    return tryResolveString(v, true);
  }
  return "";
}
function resolveSSRNode(node, result = {
  t: [""],
  h: [],
  p: [],
  $: SSR_NODE
}, top, nested) {
  if (!nested) ssrTextTail = false;
  const t = typeof node;
  if (t === "string" || t === "number") {
    result.t[result.t.length - 1] += ssrTextTail ? "<!--!$-->" + node : node;
    ssrTextTail = true;
  } else if (node == null || t === "boolean") ; else if (Array.isArray(node)) {
    const slotLive = node.$slot && sharedConfig.context && sharedConfig.context.liveHoles;
    if (slotLive) slotLive.suppressed++;
    try {
      for (let i = 0, len = node.length; i < len; i++) {
        if (top) ssrTextTail = false;
        resolveSSRNode(node[i], result, false, true);
      }
    } finally {
      if (slotLive) slotLive.suppressed--;
    }
  } else if (t === "object") {
    if (node.$ !== SSR_NODE) ; else if (node.h) {
      result.t[result.t.length - 1] += node.t[0];
      if (node.t.length > 1) {
        result.t.push(...node.t.slice(1));
        result.h.push(...node.h);
        result.p.push(...node.p);
      }
      ssrTextTail = false;
    } else {
      result.t[result.t.length - 1] += node.t;
      ssrTextTail = false;
    }
  } else if (t === "function") {
    const live = sharedConfig.context && sharedConfig.context.liveHoles;
    let liveNode = null;
    if (live && (liveNode = live.content(node)) !== null) {
      if (typeof liveNode === "string") {
        result.t[result.t.length - 1] += ssrTextTail ? "<!--!$-->" + liveNode : liveNode;
        ssrTextTail = true;
      } else resolveSSRNode(liveNode, result, false, true);
    } else {
      const scope = live && live.nest(node);
      try {
        resolveSSRNode(node(), result, false, true);
      } catch (err) {
        pushSSRAsyncHole(result, err, node);
      } finally {
        if (scope) live.scope = scope;
      }
    }
  }
  return result;
}
function pushSSRAsyncHole(result, err, node) {
  const wrap = buildAsyncWrap(err, node);
  if (wrap) {
    if (ssrTextTail) result.t[result.t.length - 1] += "<!--!$-->";
    result.h.push(wrap.fn);
    result.p.push(wrap.p);
    result.t.push("");
    ssrTextTail = true;
  }
}
function resolveSSRSync(node) {
  const res = resolveSSRNode(node);
  if (!res.h.length) return res.t[0];
  throw new Error("This value cannot be rendered synchronously. Are you missing a boundary?");
}
const RequestContext = Symbol.for("solid.RequestContext");
const ServerErrors = Symbol.for("solid-js/server/errors");
function serializerErrorHook(hook) {
  return hook === undefined ? undefined : err => {
    reportServerError(err, {
      kind: "render",
      handling: "serialize"
    }, null, hook);
  };
}
function ambientServerErrorHook() {
  const slot = globalThis[ServerErrors];
  return slot === undefined ? undefined : slot.hook;
}
function configureServerErrors(config) {
  const g = globalThis;
  if (config && config.onError !== undefined && typeof config.onError !== "function") {
    throw new TypeError(`Invalid onError: expected a function, received ${typeof config.onError}.`);
  }
  (g[ServerErrors] ||= {}).hook = config ? config.onError : undefined;
}
function reportRequestFailure(error, event) {
  reportServerError(error, {
    kind: "request",
    handling: "failed",
    event
  }, null);
  if (ambientServerErrorHook() === undefined) console.error(error);
}
function getRequestEvent() {
  const store = globalThis[RequestContext];
  if (!store) return undefined;
  const event = store.getStore();
  if (event) return event;
  const ctx = renderContextOf(getOwner());
  return ctx && ctx.event || console.warn("RequestEvent is missing. This is most likely due to accessing `getRequestEvent` non-managed async scope in a partially polyfilled environment. Try moving it above all `await` calls.");
}
const RENDER_ROOTS = Symbol.for("@solidjs/web/render-roots");
function renderRoots() {
  const g = globalThis;
  return g[RENDER_ROOTS] || (g[RENDER_ROOTS] = new WeakMap());
}
function claimRenderRoot(context) {
  const owner = getOwner();
  const roots = renderRoots();
  roots.set(owner, context);
  onCleanup(() => roots.delete(owner));
  return owner;
}
function settleRender(render, root, outcome) {
  runWithOwner(root || null, () => render.settle(outcome));
}
const eventRenders = new WeakMap();
function claimEventRender(event, context) {
  let renders = eventRenders.get(event);
  if (!renders) eventRenders.set(event, renders = new Set());
  renders.add(context);
  onCleanup(() => renders.delete(context));
}
function createHydrationWriter(context, isOpen) {
  const keys = new Set();
  return {
    async: !!context.async,
    write(key, value, options) {
      if (!isOpen() || keys.has(key)) return false;
      context.serialize(key, value, options && options.deferStream);
      keys.add(key);
      return true;
    }
  };
}
function getHydrationWriter() {
  const ctx = currentRenderContext();
  return ctx && ctx.writer;
}
function currentRenderContext() {
  let ctx = renderContextOf(getOwner());
  if (!ctx) {
    const event = peekRequestEvent();
    const renders = event && eventRenders.get(event);
    if (renders && renders.size === 1) for (const c of renders) ctx = c;
  }
  return ctx;
}
const LINK_STATE_RECORD = "links";
function setLinkClaim(handler) {
  const ctx = currentRenderContext();
  if (!ctx) {
    return false;
  }
  ctx.linkClaim = handler;
  if (handler !== undefined) ctx.writer.write(LINK_STATE_RECORD, 1);
  return true;
}
function hasServerLinkState() {
  return false;
}
function takeHydrationValue(_key) {
  return undefined;
}
function renderContextOf(owner) {
  const roots = globalThis[RENDER_ROOTS];
  if (!roots) return undefined;
  for (; owner; owner = owner._parent) {
    const context = roots.get(owner);
    if (context) return context;
  }
}
function peekRequestEvent() {
  const store = globalThis[RequestContext];
  return store ? store.getStore() : undefined;
}
function timeDocument(context, trace, mode, requestEvent) {
  return undefined;
}
function getTraceContext() {
  const event = peekRequestEvent();
  if (event) return traceForEvent(event).context;
  const ctx = renderContextOf(getOwner());
  return ctx && ctx.trace ? ctx.trace.context : undefined;
}
function traceForStub(stub, event) {
  if (!event) {
    event = peekRequestEvent();
    if (!event || event.response !== stub) return undefined;
  }
  return traceForEvent(event);
}
function createResponseStub() {
  return {
    status: undefined,
    statusText: undefined,
    headers: new Headers(),
    committed: false
  };
}
function createRequestEvent(request, init) {
  return {
    request,
    locals: {},
    response: createResponseStub(),
    ...init
  };
}
function reportLostHeaderWrite(method, name) {
  const message = `[LATE_HEADER_WRITE] Response header write dropped: headers.${method}(${JSON.stringify(String(name))}) ` + "ran after the response head was sent. Write headers before the shell flushes " + "(or before the handler returns).";
  console.error(message);
}
function commitResponseStub(stub, {
  allowLateLocation = false,
  event
} = {}) {
  if (!stub || stub.committed) return stub;
  const headers = stub.headers;
  if (headers && typeof headers.append === "function") {
    const trace = traceForStub(stub, event);
    if (trace) appendTraceServerTiming(headers, trace);
  }
  stub.committed = true;
  if (!headers || typeof headers.set !== "function") return stub;
  for (const method of ["set", "append", "delete"]) {
    const original = headers[method].bind(headers);
    headers[method] = function (name, ...rest) {
      if (allowLateLocation && method === "set" && String(name).toLowerCase() === "location") {
        return original(name, ...rest);
      }
      reportLostHeaderWrite(method, name);
    };
  }
  return stub;
}
const validRedirectStatuses = /*#__PURE__*/new Set([301, 302, 303, 307, 308]);
function getExpectedRedirectStatus(response) {
  if (response.status && validRedirectStatuses.has(response.status)) return response.status;
  return 302;
}
function mergeStubHeaders(target, stub) {
  if (!stub) return target;
  stub.headers.forEach((value, key) => {
    if (key === "server-timing") mergeServerTiming(target, value);else if (key === "link") target.append(key, value);else if (key !== "set-cookie") target.set(key, value);
  });
  const setCookies = stub.headers.getSetCookie ? stub.headers.getSetCookie() : [];
  for (const cookie of setCookies) target.append("set-cookie", cookie);
  return target;
}
function copyInitHeaders(init) {
  if (!init || !init.getSetCookie) return new Headers(init);
  const headers = new Headers();
  init.forEach((value, key) => {
    if (key !== "set-cookie") headers.append(key, value);
  });
  for (const cookie of init.getSetCookie()) headers.append("Set-Cookie", cookie);
  return headers;
}
let stubGapFillExcluded;
function isStubGapFillExcluded(key) {
  return (stubGapFillExcluded ||= new Set([ERROR_HEADER, BODY_FORMAT_HEADER, SINGLE_FLIGHT_HEADER, REVALIDATE_HEADER, REDIRECT_HEADER, "Location",
  ...COMPOSED_BODY_FRAMING].map(header => header.toLowerCase()))).has(key);
}
function fillsStubGap(key, headers, response) {
  if (key === "set-cookie" || isStubGapFillExcluded(key)) return false;
  if (response.body === null && (key === "content-type" || key === "content-length")) return false;
  return !headers.has(key);
}
function commitEventResponse(response, event = getRequestEvent()) {
  const stub = event && event.response;
  const method = event && event.request && event.request.method;
  if ((method === "GET" || method === "HEAD") && !(stub && stub.committed)) {
    const leaving = name => response.headers.get(name) ?? (stub && stub.headers ? stub.headers.get(name) : null);
    if (sharedCacheMayStore(leaving("Cache-Control"), leaving("CDN-Cache-Control"))) traceForEvent(event).emit = false;
  }
  if (!stub || !stub.headers || stub.committed) {
    if (!event || stub) return response;
    const trace = traceForEvent(event);
    if (!hasServerTiming(trace)) return response;
    const headers = copyInitHeaders(response.headers);
    appendTraceServerTiming(headers, trace);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
  const cookies = stub.headers.getSetCookie ? stub.headers.getSetCookie() : [];
  commitResponseStub(stub, {
    event
  });
  let hasGaps = false;
  stub.headers.forEach((value, key) => {
    if (fillsStubGap(key, response.headers, response)) hasGaps = true;
  });
  const timing = stub.headers.get("server-timing");
  const mergesTiming = timing !== null && response.headers.has("server-timing");
  if (!cookies.length && !hasGaps && !mergesTiming) return response;
  const headers = copyInitHeaders(response.headers);
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  stub.headers.forEach((value, key) => {
    if (fillsStubGap(key, headers, response)) headers.set(key, value);
  });
  if (mergesTiming) mergeServerTiming(headers, timing);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
function deriveHead(stub, responseInit = {}) {
  const headers = mergeStubHeaders(copyInitHeaders(responseInit.headers), stub);
  for (const header of COMPOSED_BODY_FRAMING) headers.delete(header);
  const status = stub && stub.status || responseInit.status || 200;
  const statusText = stub && stub.statusText || responseInit.statusText || undefined;
  return {
    status,
    statusText,
    headers
  };
}
function createSSRResponse(result, event, options = {}) {
  const stub = event && event.response;
  const {
    responseInit,
    transformChunk
  } = options;
  const nonce = normalizeNonce(options.nonce);
  if (typeof result === "string") {
    if (stub) commitResponseStub(stub, {
      event
    });
    const head = deriveHead(stub, responseInit);
    if (stub && stub.headers.get("Location")) {
      return new Response(null, {
        status: getExpectedRedirectStatus(stub),
        headers: head.headers
      });
    }
    if (!head.headers.has("content-type")) {
      head.headers.set("content-type", "text/html; charset=utf-8");
    }
    return new Response(transformChunk ? transformChunk(result) : result, {
      status: head.status,
      statusText: head.statusText,
      headers: head.headers
    });
  }
  const encoder = new TextEncoder();
  return new Promise(resolve => {
    let controller;
    let closed = false;
    let flushed = false;
    const enqueue = value => {
      if (closed || !controller) return;
      try {
        controller.enqueue(encoder.encode(value));
      } catch {
        closed = true;
      }
    };
    const sink = {
      write(chunk) {
        if (!flushed) {
          flushed = true;
          if (stub) commitResponseStub(stub, {
            allowLateLocation: true,
            event
          });
          const head = deriveHead(stub, responseInit);
          if (stub && stub.headers.get("Location")) {
            closed = true;
            resolve(new Response(null, {
              status: getExpectedRedirectStatus(stub),
              headers: head.headers
            }));
            sink[ABANDON_RENDER]("redirect", true);
            return;
          }
          if (!head.headers.has("content-type")) {
            head.headers.set("content-type", "text/html; charset=utf-8");
          }
          resolve(new Response(new ReadableStream({
            start(c) {
              controller = c;
            },
            cancel() {
              if (closed) return;
              closed = true;
              sink[ABANDON_RENDER]("consumer");
            }
          }), {
            status: head.status,
            statusText: head.statusText,
            headers: head.headers
          }));
        }
        enqueue(transformChunk ? transformChunk(chunk) : chunk);
      },
      end() {
        if (!flushed) sink.write("");
        if (closed || !controller) return;
        const location = stub && stub.headers.get("Location");
        if (location && isHttpNavigationTarget(location)) {
          const attr = nonceAttr(nonce, "script");
          enqueue(`<script${attr}>window.location=${JSON.stringify(location).replace(/</g, "\\u003c")}</script>`);
        }
        closed = true;
        try {
          controller.close();
        } catch {}
      },
      [SHELL_ABANDONED]() {
        if (flushed) return;
        flushed = closed = true;
        if (stub) commitResponseStub(stub, {
          event
        });
        const head = deriveHead(stub, responseInit);
        const status = stub && stub.headers.get("Location") ? getExpectedRedirectStatus(stub) : 500;
        resolve(new Response(null, {
          status,
          headers: head.headers
        }));
      },
      [ABANDON_RENDER]() {}
    };
    result.pipe(sink);
  });
}
function composeMiddleware(middlewares) {
  return function run(request, next) {
    let index = -1;
    function dispatch(i, req) {
      if (i <= index) return Promise.reject(new Error("next() called multiple times"));
      index = i;
      if (i === middlewares.length) return Promise.resolve(next(req));
      return Promise.resolve(middlewares[i](req, override => dispatch(i + 1, override || req)));
    }
    return dispatch(0, request);
  };
}
function registerElementClaim() {
  return noopCleanup;
}
function noopCleanup() {}
function setTrustedTypesPolicy() {}
function trustedHTML(html) {
  return html;
}
function claimElement(node) {
  return node;
}
function claimElementTree(root) {
  return root;
}
function dispatchAsInteraction(_e, fn) {
  return fn();
}
function notSup() {
  throw new Error("Client-only API called on the server side. Run client-only code in onSettled, or conditionally run client-only component with <Show>.");
}

setContainerTraceResolver(getProjectionTrace);
setAsyncIterableSharer(shareAsyncIterable);
const isServer = true;
const isDev = false;
const ssrTag = (tag, props) => ssrElement(tag, props, undefined, true);
function dynamic(source, options) {
  return dynamicCore(source, options, ssrTag);
}
function Dynamic(props) {
  const Comp = dynamic(() => props.component);
  return createComponent(Comp, omit(props, "component"));
}
function Portal(props) {
  const o = getOwner();
  if (o?.id != null) getNextChildId(o);
  return undefined;
}
function registerClientOnlyPreload(moduleUrl) {
  const ctx = sharedConfig.context;
  if (!ctx?.registerAsset || !ctx.resolveAssets) return;
  const registerAsset = ctx.registerAsset;
  const resolve = ctx.resolveAssets;
  const apply = assets => {
    if (!assets) return;
    for (let i = 0; i < assets.css.length; i++) {
      const css = assets.css[i];
      if (typeof css === "string") registerAsset("style", css);else registerAsset("inline-style", css);
    }
    if (assets.preloads) {
      for (let i = 0; i < assets.preloads.length; i++) {
        registerAsset("preload", assets.preloads[i]);
      }
    }
    for (let i = 0; i < assets.js.length; i++) registerAsset("module", assets.js[i]);
  };
  const assets = resolve(moduleUrl);
  if (assets && typeof assets.then === "function") {
    const boundary = ctx._currentBoundaryId;
    assets.then(resolved => {
      const current = ctx._currentBoundaryId;
      ctx._currentBoundaryId = boundary;
      try {
        apply(resolved);
      } finally {
        ctx._currentBoundaryId = current;
      }
    },
    () => {});
  } else {
    apply(assets);
  }
}
function clientOnly(_fn, _options = {}, moduleUrl) {
  return props => {
    if (moduleUrl) registerClientOnlyPreload(moduleUrl);
    return createMemo(() => props.fallback);
  };
}
const statusLedgers = /* @__PURE__ */new WeakMap();
const headerLedgers = /* @__PURE__ */new WeakMap();
function httpStatus(code, text) {
  const event = getRequestEvent();
  const response = event && event.response;
  if (response && !response.committed) {
    let ledger = statusLedgers.get(response);
    if (!ledger) {
      ledger = {
        base: {
          status: response.status,
          statusText: response.statusText
        },
        live: []
      };
      statusLedgers.set(response, ledger);
    }
    const declaration = {
      status: code,
      statusText: text
    };
    ledger.live.push(declaration);
    response.status = code;
    response.statusText = text;
    onCleanup(() => {
      if (response.committed) return;
      const index = ledger.live.indexOf(declaration);
      if (index < 0) return;
      ledger.live.splice(index, 1);
      const effective = ledger.live.length ? ledger.live[ledger.live.length - 1] : ledger.base;
      response.status = effective.status;
      response.statusText = effective.statusText;
      if (!ledger.live.length) statusLedgers.delete(response);
    });
  }
}
function httpHeader(name, value, options) {
  const event = getRequestEvent();
  const response = event && event.response;
  if (response && !response.committed) {
    const headers = response.headers;
    const key = name.toLowerCase();
    const setCookie = key === "set-cookie";
    let ledgers = headerLedgers.get(response);
    if (!ledgers) headerLedgers.set(response, ledgers = new Map());
    let ledger = ledgers.get(key);
    if (!ledger) {
      ledger = {
        base: setCookie ? headers.getSetCookie() : headers.get(name),
        live: []
      };
      ledgers.set(key, ledger);
    }
    const declaration = {
      value,
      append: !!(options && options.append)
    };
    ledger.live.push(declaration);
    if (declaration.append) headers.append(name, value);else headers.set(name, value);
    onCleanup(() => {
      if (response.committed) return;
      const index = ledger.live.indexOf(declaration);
      if (index < 0) return;
      ledger.live.splice(index, 1);
      headers.delete(name);
      if (setCookie) {
        for (const cookie of ledger.base) headers.append(name, cookie);
      } else if (ledger.base !== null) {
        headers.set(name, ledger.base);
      }
      for (const d of ledger.live) {
        if (d.append) headers.append(name, d.value);else headers.set(name, d.value);
      }
      if (!ledger.live.length) ledgers.delete(key);
    });
  }
}

export { ChildProperties, DOMElements, DOMWithState, DelegatedEvents, Dynamic, HREF, HydrationScript, MathMLElements, NULL_BODY_STATUSES, Namespaces, Portal, RESPONSE_HEADER_VALUE_LIMIT, REVALIDATE_ALL, REVALIDATE_HEADER, RawTextElements, RequestContext, ResponseEnvelope, SAFE_ERROR, SVGElements, VoidElements, notSup as acquireAsset, notSup as addEvent, applyRef, notSup as assign, claimElement, claimElementTree, notSup as className, clearFlashCookie, clientOnly, commitEventResponse, commitResponseStub, composeMiddleware, configureServerErrors, createLiveHoles, createRequestEvent, createResponseStub, createSSRResponse, notSup as delegateEvents, dispatchAsInteraction, dynamic, notSup as dynamicProperty, effect, escape, generateHydrationScript, notSup as getDelegatedRoot, getExpectedRedirectStatus, getHydrationKey, getHydrationWriter, notSup as getNextElement, notSup as getNextMarker, notSup as getNextMatch, getRequestEvent, getServerFunctionMetadata, getServerFunctionRPC, getTraceContext, hasFlashCookie, hasServerLinkState, notSup as heldRead, httpHeader, httpStatus, notSup as hydrate, notSup as insert, isDev, isHref, isResponseEnvelope, isSafeError, isServer, isServerFunction, markSafeError, memo, parseCookieHeader, notSup as readShallow, redirect, notSup as ref, notSup as registerDelegatedContainer, notSup as registerDelegatedRoot, registerElementClaim, reload, notSup as render, renderToStream, renderToString, reportRequestFailure, resolveSSRNode, respond, notSup as runHydrationEvents, serializeCookie, notSup as setAttribute, notSup as setAttributeNS, setLinkClaim, notSup as setProperty, notSup as setStatefulProperty, notSup as setStyleProperty, setTrustedTypesPolicy, notSup as spread, ssr, ssrAttribute, ssrClassName, ssrElement, ssrElementAttribute, ssrGroup, ssrHydrationKey, ssrIn, ssrLinkClaim, ssrOption, ssrSelect, ssrStyle, ssrStyleProperties, ssrStyleProperty, notSup as strictHandler, notSup as style, takeHydrationValue, notSup as template, trustedHTML, notSup as unregisterDelegatedContainer, notSup as unregisterDelegatedRoot, useHead };
