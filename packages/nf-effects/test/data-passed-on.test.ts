import { normalizeProjectModules } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { expect, it } from "vitest";
import { analyzeProjectCallables } from "../src/index";

const ACT = `import { Storage } from "karst/storage";
export async function act() { "use server"; return Storage.grantUpload("x"); }`;
const U =
  'import { act } from "./a";\nexport function h() { return act(); }\nexport const REC = { k: () => act() };\n';
const imp = (names: string, from: string) => `import { ${names} } from "${from}";\n`;
const route = (name: string, body: string) =>
  `export async function ${name}() { "use server"; ${body} }\n`;

/** "PUBLISH", or the refusal's code and message. */
async function outcome(files: Record<string, string>): Promise<string> {
  const all = { "app/a.ts": ACT, "app/u.ts": U, ...files };
  try {
    const project = await normalizeProjectModules(
      Object.entries(all).map(([path, source]) => ({ path, source })),
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsServerTierSpecifier: () => true,
        admitsVehicleSpecifier: () => true,
      },
    );
    analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority: {
          ...(file.imports.some((b) => b.specifier === "karst/storage")
            ? { capabilityImports: [{ local: "Storage", path: ["storage"] }] }
            : {}),
          foreignImports: file.imports.filter((b) => b.specifier === "pkg"),
        },
      })),
      roots: Object.entries(all).flatMap(([path, source]) =>
        [...source.matchAll(/export async function (\w+)\(\) \{ "use server"/g)].map((m) => ({
          modulePath: path,
          localName: m[1]!,
        })),
      ),
    });
    return "PUBLISH";
  } catch (error) {
    const e = error as { message?: string };
    return e.message ?? String(error);
  }
}

const REG = "const list = [];\nexport function fire() { return list[0](); }\n";

/**
 * Another module's function or class passed to a callee that is not analyzed project code proven
 * to only call it refuses as data (KST_HELPER_CALL_TARGET_UNRESOLVED), however the callee reaches a store: a method on an
 * unknown receiver, a parameter, or an `Array`/`Map`/`Set` the module binds.
 */
const PASSED_TO_A_KEEPER: Record<string, Record<string, string>> = {
  "new S().add(h)": {
    "app/reg.ts": REG + "export class S { add(f) { list.push(f); } }\n",
    "app/main.ts":
      imp("h", "./u") + imp("S, fire", "./reg") + route("run", "new S().add(h); return fire();"),
  },
  "new S().add(h) in helper": {
    "app/reg.ts":
      REG + "class S { add(f) { list.push(f); } }\nexport function reg(fn) { new S().add(fn); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "(c ? s : s).add(fn)": {
    "app/reg.ts":
      REG +
      "const s = { add(f) { list.push(f); } };\nexport function reg(fn, c) { (c ? s : s).add(fn); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h, true); return fire();"),
  },
  "class parameter": {
    "app/reg.ts":
      REG +
      "export class S { add(f) { list.push(f); } }\nexport function reg(C, fn) { new C().add(fn); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire, S", "./reg") + route("run", "reg(S, h); return fire();"),
  },
  "Array parameter": {
    "app/reg.ts":
      REG +
      "export class S { forEach(f) { list.push(f); } }\nexport function reg(fn, Array) { new Array().forEach(() => fn()); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire, S", "./reg") + route("run", "reg(h, S); return fire();"),
  },
  "catch binding Array": {
    "app/reg.ts":
      REG +
      "class S { forEach(f) { list.push(f); } }\nexport function reg(fn) { try { throw S; } catch (Array) { new Array().forEach(() => fn()); } }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "catch binding receiver": {
    "app/reg.ts":
      REG +
      "const s = { forEach(f) { list.push(f); } };\nexport function reg(fn) { try { throw s; } catch (e) { e.forEach(() => fn()); } }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "top-level class Array": {
    "app/reg.ts":
      REG +
      "class Array { forEach(f) { list.push(f); } }\nexport function reg(fn) { new Array().forEach(() => fn()); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "imported Array": {
    "app/arr.ts": "import { keep } from './reg';\nexport class Array { forEach(f) { keep(f); } }\n",
    "app/reg.ts":
      REG +
      "import { Array } from './arr';\nexport function keep(f) { list.push(f); }\nexport function reg(fn) { new Array().forEach(() => fn()); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "const Array": {
    "app/reg.ts":
      REG +
      "class S { forEach(f) { list.push(f); } }\nexport function reg(fn) { const Array = S; new Array().forEach(() => fn()); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
  "nested-function Array": {
    "app/reg.ts":
      REG +
      "class S { forEach(f) { list.push(f); } }\nexport function reg(fn) { function Array() { return new S(); } Array().forEach(() => fn()); new Array().forEach(() => fn()); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
  },
};

it.each(Object.entries(PASSED_TO_A_KEEPER))("refuses %s", async (_form, files) => {
  expect(await outcome(files)).toMatch(
    /^KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported '\w+' to /,
  );
});

/** Proven consumed, or a function literal no store is found for: as on main. */
const CONSUMED: Record<string, Record<string, string>> = {
  "an inert holder's method given a literal": {
    "app/main.ts":
      imp("act", "./a") +
      "const api = { get(url, parse) { return parse(url); } };\n" +
      route("run", "return api.get('x', (u) => act());"),
  },
  "an inert class instance's method given a literal": {
    "app/main.ts":
      imp("act", "./a") +
      "class Api { get(url, parse) { return parse(url); } }\nconst api = new Api();\n" +
      route("run", "return api.get('x', (u) => act());"),
  },
  "an imported inert holder's method given a literal": {
    "app/api.ts": "export const api = { get(url, parse) { return parse(url); } };\n",
    "app/main.ts":
      imp("act", "./a") + imp("api", "./api") + route("run", "return api.get('x', (u) => act());"),
  },
  "an imported inert class instance's method given a literal": {
    "app/api.ts":
      "class Api { get(url, parse) { return parse(url); } }\nexport const api = new Api();\n",
    "app/main.ts":
      imp("act", "./a") + imp("api", "./api") + route("run", "return api.get('x', (u) => act());"),
  },
  "withRetry(() => act())": {
    "app/retry.ts":
      "export async function withRetry(fn, n = 3) { for (let i = 0; i < n; i++) { try { return await fn(); } catch (e) { if (i === n - 1) throw e; } } }\n",
    "app/main.ts":
      imp("act", "./a") +
      imp("withRetry", "./retry") +
      route("run", "return withRetry(() => act());"),
  },
  "withRetry(h)": {
    "app/retry.ts":
      "export async function withRetry(fn, n = 3) { for (let i = 0; i < n; i++) { try { return await fn(); } catch (e) { if (i === n - 1) throw e; } } }\n",
    "app/main.ts":
      imp("h", "./u") + imp("withRetry", "./retry") + route("run", "return withRetry(h);"),
  },
  "JSON.stringify(x, replacer) with an imported replacer": {
    "app/fmt.ts": "export function replacer(k, v) { return v; }\n",
    "app/main.ts":
      imp("replacer", "./fmt") + route("run", "return JSON.stringify({ a: 1 }, replacer);"),
  },
  "JSON.stringify(x, replacer) with a local replacer": {
    "app/main.ts":
      "function replacer(k, v) { return v; }\n" +
      route("run", "return JSON.stringify({ a: 1 }, replacer);"),
  },
  "notify(() => act()) iterating listeners with for...of": {
    "app/bus.ts":
      "const listeners = [];\nexport function on(l) { listeners.push(l); }\nexport function notify(fn) { for (const l of listeners) l(); return fn(); }\n",
    "app/main.ts":
      imp("act", "./a") + imp("notify", "./bus") + route("run", "return notify(() => act());"),
  },
  "notify(() => act()) iterating listeners with forEach": {
    "app/bus.ts":
      "const listeners = [];\nexport function on(l) { listeners.push(l); }\nexport function notify(fn) { listeners.forEach((l) => fn(l)); }\n",
    "app/main.ts":
      imp("act", "./a") + imp("notify", "./bus") + route("run", "notify(() => act()); return 1;"),
  },
  "notify(h) iterating listeners with for...of": {
    "app/bus.ts":
      "const listeners = [];\nexport function on(l) { listeners.push(l); }\nexport function notify(fn) { for (const l of listeners) fn(l); }\n",
    "app/main.ts": imp("h", "./u") + imp("notify", "./bus") + route("run", "notify(h); return 1;"),
  },
  "fmt.list(xs, literal)": {
    "app/fmt.ts": "export const fmt = { list(xs, f) { return xs.map(f).join(', '); } };\n",
    "app/main.ts": imp("fmt", "./fmt") + route("run", "return fmt.list([1], (x) => String(x));"),
  },
  "fmt.list(xs, f) with a same-module f": {
    "app/main.ts":
      "const fmt = { list(xs, f) { return xs.map(f).join(', '); } };\nfunction show(x) { return String(x); }\n" +
      route("run", "return fmt.list([1], show);"),
  },
  "[1, 2].map(h)": {
    "app/main.ts": imp("h", "./u") + route("run", "return [1, 2].map(h).length;"),
  },
  "h passed on to a consumer: wrap(h) calls consume(h)": {
    "app/reg.ts":
      "function consume(f) { return f(); }\nexport function wrap(f) { return consume(f); }\n",
    "app/main.ts": imp("h", "./u") + imp("wrap", "./reg") + route("run", "return wrap(h);"),
  },
  "callback data given back to a package": {
    "app/main.ts": imp("on, log", "pkg") + route("run", "on((x) => log(x)); return 1;"),
  },
  "callback data given to JSON.stringify": {
    "app/main.ts": imp("on", "pkg") + route("run", "on((x) => JSON.stringify(x)); return 1;"),
  },
  "h given to a same-module consumer": {
    "app/main.ts":
      imp("h", "./u") + "function go(f) { return f(); }\n" + route("run", "return go(h);"),
  },
  "h given to a route-local consumer": {
    "app/main.ts": imp("h", "./u") + route("run", "const go = (f) => f(); return go(h);"),
  },
};

it.each(Object.entries(CONSUMED))("publishes %s", async (_form, files) => {
  expect(await outcome(files)).toBe("PUBLISH");
});

/** Not proven consumed, or kept: refuses with the store's cell or the form's code. */
const REFUSED: Record<string, [Record<string, string>, string]> = {
  "an imported class instance whose method writes through this": [
    {
      "app/api.ts":
        "class Api { constructor() { this.hits = 0; } get(url, parse) { this.hits++; return parse(url); } }\nexport const api = new Api();\n",
      "app/main.ts":
        imp("act", "./a") +
        imp("api", "./api") +
        route("run", "return api.get('x', (u) => act());"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: reads module value 'api' of app/api.ts, and api.get(…) stores a function in api,",
  ],
  "notify(h) iterating a module array with forEach": [
    {
      "app/bus.ts":
        "const listeners = [];\nexport function on(l) { listeners.push(l); }\nexport function notify(fn) { listeners.forEach((l) => fn(l)); }\n",
      "app/main.ts":
        imp("h", "./u") + imp("notify", "./bus") + route("run", "notify(h); return 1;"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'h' to 'notify', which is not shown to only call it ('notify' calls it in an iteration method's callback",
  ],
  "fmt.list(xs, f) with an imported f (xs.map(f) is not a call of f)": [
    {
      "app/fmt.ts":
        "export const fmt = { list(xs, f) { return xs.map(f).join(', '); } };\nexport function show(x) { return String(x); }\n",
      "app/main.ts": imp("fmt, show", "./fmt") + route("run", "return fmt.list([1], show);"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'show' to 'fmt.list'",
  ],
  "h given to a package": [
    {
      "app/main.ts":
        imp("h", "./u") + imp("register", "pkg") + route("run", "register(h); return 1;"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'h' to 'register'",
  ],
  "h in an object a helper reads": [
    {
      "app/reg.ts": "export function reg(o) { return o.cb(); }\n",
      "app/main.ts": imp("h", "./u") + imp("reg", "./reg") + route("run", "return reg({ cb: h });"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'h' to 'reg'",
  ],
  "an imported value given to a package": [
    {
      "app/main.ts": imp("REC", "./u") + imp("log", "pkg") + route("run", "log(REC); return 1;"),
    },
    "KST_UNSUPPORTED_SOURCE_FORM: run: passes a value made from imported 'REC' to 'log'",
  ],
  "callback data given to a helper that reads it": [
    {
      "app/reg.ts": "export function show(x) { return String(x); }\n",
      "app/main.ts":
        imp("on", "pkg") + imp("show", "./reg") + route("run", "on((x) => show(x)); return 1;"),
    },
    "KST_UNSUPPORTED_SOURCE_FORM: run: passes callback data to 'show'",
  ],
};

it.each(Object.entries(REFUSED))("refuses %s", async (_form, [files, message]) => {
  expect(await outcome(files)).toContain(message);
});

const HH = 'import { act } from "./a";\nexport const hh = () => () => act();\n';
const main = (names: string, from: string, body: string) =>
  imp("hh", "./hh") + imp(names, from) + route("run", body);

/**
 * A holder's method is judged by its own positions: a call through the holder stores only what a
 * method writing `this` keeps, and its other stores keep only the arguments they name.
 */
const CONSUMED_THROUGH: Record<string, Record<string, string>> = {
  "a consumer's result the route only returns": {
    "app/r.ts": "export async function withRetry(fn) { return await fn(); }\n",
    "app/main.ts":
      imp("h", "./u") +
      imp("withRetry", "./r") +
      route("run", "const r = await withRetry(h); return r;"),
  },
  "h iterated into a consumer: [h].forEach(call)": {
    "app/reg.ts": "export function call(f) { f(); }\n",
    "app/main.ts":
      imp("h", "./u") + imp("call", "./reg") + route("run", "[h].forEach(call); return 1;"),
  },
  "a holder method that also stores its url argument": {
    "app/main.ts":
      imp("act", "./a") +
      "const seen = [];\nconst api = { get(url, parse) { seen.push(url); return parse(url); } };\n" +
      route("run", "return api.get('x', (u) => act());"),
  },
  "a holder whose add stores data and whose each iterates it": {
    "app/main.ts":
      imp("act", "./a") +
      "const items = [];\nconst store = { add(x) { items.push(x); }, each(cb) { items.forEach(cb); } };\n" +
      route("run", "store.add(1); store.each(() => act()); return 1;"),
  },
  "a class method that also counts into module state": {
    "app/main.ts":
      imp("act", "./a") +
      "const log = [];\nclass Q { constructor() { this.xs = [3, 1]; } sort(cmp) { log.push(1); return this.xs.sort(cmp); } }\nconst q = new Q();\n" +
      route("run", "return q.sort((a, b) => { act(); return a - b; });"),
  },
  "a holder method storing only its callback's result": {
    "app/main.ts":
      imp("act", "./a") +
      "const m = new Map();\nconst cache = { getOrSet(k, f) { if (!m.has(k)) m.set(k, f()); return m.get(k); } };\n" +
      route("run", "return cache.getOrSet('k', () => act());"),
  },
  "a router method recording only its path": {
    "app/main.ts":
      imp("act", "./a") +
      "const paths = [];\nconst router = { get(path, handler) { paths.push(path); return handler(); } };\n" +
      route("run", "return router.get('/x', () => act());"),
  },
  "a holder method reading this.base": {
    "app/main.ts":
      imp("act", "./a") +
      "const api = { base: '/v1', get(url, parse) { return parse(this.base + url); } };\n" +
      route("run", "return api.get('x', (u) => act());"),
  },
  "a class method reading this.base": {
    "app/main.ts":
      imp("act", "./a") +
      "class Api { constructor() { this.base = '/v1'; } get(url, parse) { return parse(this.base + url); } }\nconst api = new Api();\n" +
      route("run", "return api.get('x', (u) => act());"),
  },
};

it.each(Object.entries(CONSUMED_THROUGH))("publishes %s", async (_form, files) => {
  expect(await outcome(files)).toBe("PUBLISH");
});

/**
 * Kept through a helper's returned call result, an iteration callback, or a shadowed receiver;
 * or stored by a holder's method.
 */
const KEPT_THROUGH: Record<string, [Record<string, string>, string]> = {
  "a function's call result kept through a helper returning it": [
    {
      "app/hh.ts": HH,
      "app/reg.ts":
        REG + "function call(f) { return f(); }\nexport function reg(f) { list.push(call(f)); }\n",
      "app/main.ts": main("reg, fire", "./reg", "reg(hh); return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: passes imported 'hh' to 'reg', which stores it in module value 'list'",
  ],
  "a call result returned through two helpers": [
    {
      "app/hh.ts": HH,
      "app/reg.ts":
        REG +
        "function call(f) { return f(); }\nfunction call2(f) { return call(f); }\nexport function reg(f) { list.push(call2(f)); }\n",
      "app/main.ts": main("reg, fire", "./reg", "reg(hh); return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: passes imported 'hh' to 'reg', which stores it in module value 'list'",
  ],
  "an awaited call result returned": [
    {
      "app/hh.ts": HH,
      "app/reg.ts":
        REG +
        "async function call(f) { return await f(); }\nexport async function reg(f) { list.push(await call(f)); }\n",
      "app/main.ts": main("reg, fire", "./reg", "await reg(hh); return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: passes imported 'hh' to 'reg', which stores it in module value 'list'",
  ],
  "callback data's call result kept": [
    {
      "app/reg.ts":
        REG + "function call(f) { return f(); }\nexport function reg(f) { list.push(call(f)); }\n",
      "app/main.ts":
        imp("on", "pkg") +
        imp("reg, fire", "./reg") +
        "on((x) => reg(x));\n" +
        route("run", "return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: top-level: passes callback data to 'reg', which stores it in module value 'list'",
  ],
  "a route storing a helper's call result of h": [
    {
      "app/hh.ts": HH,
      "app/main.ts":
        imp("hh", "./hh") +
        "const list = [];\nfunction call(f) { return f(); }\n" +
        route("put", "list.push(call(hh)); return 1;") +
        route("run", "return list[0]();"),
    },
    "cell 'list'",
  ],
  "a route storing an imported helper's call result of h": [
    {
      "app/hh.ts": HH,
      "app/c.ts": "export function call(f) { return f(); }\n",
      "app/main.ts":
        imp("hh", "./hh") +
        imp("call", "./c") +
        "const list = [];\n" +
        route("put", "list.push(call(hh)); return 1;") +
        route("run", "return list[0]();"),
    },
    "cell 'list'",
  ],
  "h iterated into a storing function": [
    {
      "app/reg.ts": REG + "export function reg(f) { list.push(f); }\n",
      "app/main.ts":
        imp("h", "./u") +
        imp("reg, fire", "./reg") +
        route("run", "[h].forEach(reg); return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: passes imported 'h' to 'reg', which stores it in module value 'list'",
  ],
  "h reduced into a storing function": [
    {
      "app/reg.ts": REG + "export function reg(acc, f) { list.push(f); return acc; }\n",
      "app/main.ts":
        imp("h", "./u") +
        imp("reg, fire", "./reg") +
        route("run", "[h].reduce(reg, 0); return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: run: passes imported 'h' to 'reg', which stores it in module value 'list'",
  ],
  "callback data iterated into a storing function": [
    {
      "app/reg.ts": REG + "export function reg(f) { list.push(f); }\n",
      "app/main.ts":
        imp("on", "pkg") +
        imp("reg, fire", "./reg") +
        "on((x) => [x].forEach(reg));\n" +
        route("run", "return fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: top-level: passes callback data to 'reg', which stores it in module value 'list'",
  ],
  "an iteration on a catch binding shadowing a local array": [
    {
      "app/reg.ts":
        REG +
        "class S { forEach(cb) { list.push(cb); } }\nexport function reg(fn) { const arr = [1]; try { throw new S(); } catch (arr) { arr.forEach(() => fn()); } }\n",
      "app/main.ts":
        imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'h' to 'reg', which is not shown to only call it",
  ],
  "an iteration on a callback parameter shadowing a local array": [
    {
      "app/reg.ts":
        REG +
        "class S { forEach(cb) { list.push(cb); } }\nexport function reg(fn) { const arr = [1]; [new S()].forEach((arr) => arr.forEach(() => fn())); }\n",
      "app/main.ts":
        imp("h", "./u") + imp("reg, fire", "./reg") + route("run", "reg(h); return fire();"),
    },
    "KST_HELPER_CALL_TARGET_UNRESOLVED: run: passes imported 'h' to 'reg', which is not shown to only call it",
  ],
  "a holder method storing its callback": [
    {
      "app/main.ts":
        imp("act", "./a") +
        "const saved = [];\nconst api = { get(url, parse) { saved.push(parse); return 1; } };\n" +
        route("put", "return api.get('x', () => act());") +
        route("run", "return saved[0]();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: put: reads module value 'saved', and api.get(\u2026) stores a function in saved",
  ],
  "a class method storing its callback through this": [
    {
      "app/main.ts":
        imp("act", "./a") +
        "class B { constructor() { this.items = []; } on(cb) { this.items.push(cb); } fire() { return this.items[0](); } }\nconst b = new B();\n" +
        route("put", "b.on(() => act()); return 1;") +
        route("run", "return b.fire();"),
    },
    "KST_VALUE_HELD_IN_MODULE_STATE: put: reads module value 'b', and b.on(\u2026) stores a function in b",
  ],
};

it.each(Object.entries(KEPT_THROUGH))("refuses %s", async (_form, [files, message]) => {
  expect(await outcome(files)).toContain(message);
});
