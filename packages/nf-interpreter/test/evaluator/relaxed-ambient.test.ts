// Relaxed profile: the exact ambient table, its activation values, the
// ordinary-crossing refusal of relaxed-minted values and the relaxed entry.

import { createHash } from "node:crypto";

import { RELAXED_PROFILE_ID, PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import {
  FuelMeter,
  instantiateInterpreter,
  Interpreter,
  isInterpError,
  isInterpreterHostAbort,
  isRelaxedAmbientCallable,
  isRelaxedAmbientConstructible,
  RELAXED_AMBIENT_TABLES,
  relaxedAmbientTable,
  mintInterpreterHostAbort,
  readRelaxedAmbientEnvironment,
  readRelaxedAmbientHostValues,
  type RelaxedAmbientTable,
  type RelaxedInterpreterInstance,
} from "../../src/evaluator/index";
import { prepareRelaxedInstanceUpdate } from "../../src/evaluator/relaxed-entry";
import { nf } from "./helpers";
import {
  caught,
  CLIENT_TABLE,
  SERVER_TABLE,
  frameFixture,
  relaxedHarness,
  relaxedView,
  stubAmbientValues,
} from "./relaxed-harness";

function codeOf(error: unknown): string | undefined {
  return isInterpError(error) ? error.code : undefined;
}

describe("the relaxed/v10 ambient tables", () => {
  // The profile id names these exact rows: saved program revisions carry the
  // profile, so a change that refuses or rebinds an admitted program needs a new profile id.
  type Pin = readonly [name: string, source: string];
  const rows = (source: string, names: readonly string[]): Pin[] =>
    names.map((name) => [name, source] as const);
  const STDLIB = rows("stdlib", ["Infinity", "NaN", "undefined"]);
  const STANDARD_HOST = rows("host", [
    "AbortController",
    "Array",
    "Boolean",
    "Date",
    "Error",
    "EvalError",
    "Intl",
    "JSON",
    "Map",
    "Math",
    "Number",
    "Object",
    "Promise",
    "RangeError",
    "ReferenceError",
    "Set",
    "String",
    "Symbol",
    "SyntaxError",
    "TypeError",
    "URIError",
    "URL",
    "URLSearchParams",
    "console",
    "crypto",
    "decodeURIComponent",
    "encodeURIComponent",
    "fetch",
    "isFinite",
    "isNaN",
    "parseFloat",
    "parseInt",
  ]);
  const SERVER_HOST = rows("host", [
    "AggregateError",
    "ArrayBuffer",
    "BigInt",
    "BigInt64Array",
    "BigUint64Array",
    "Blob",
    "DOMException",
    "DataView",
    "File",
    "Float32Array",
    "Float64Array",
    "FormData",
    "Headers",
    "Int16Array",
    "Int32Array",
    "Int8Array",
    "ReadableStream",
    "Reflect",
    "RegExp",
    "Request",
    "Response",
    "TextDecoder",
    "TextEncoder",
    "Uint16Array",
    "Uint32Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "WeakMap",
    "WeakRef",
    "WeakSet",
    "atob",
    "btoa",
    "decodeURI",
    "encodeURI",
    "structuredClone",
  ]);
  const GLOBAL_THIS = rows("global-this", ["globalThis"]);
  const SERVER_FROZEN = rows("frozen-data", ["import.meta.env", "process"]);
  const CLIENT_FROZEN = rows("frozen-data", ["import.meta.env"]);
  const sorted = (pins: readonly Pin[]) =>
    [...pins].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const pinsOf = (table: RelaxedAmbientTable): Pin[] =>
    table.rows.map((row) => [row.name, row.source] as const);

  test("one closed table per projection, keyed by the current relaxed profile id only", () => {
    expect(Object.keys(RELAXED_AMBIENT_TABLES)).toEqual([RELAXED_PROFILE_ID]);
    expect(RELAXED_PROFILE_ID).toBe("relaxed/v10");
    for (const retired of ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"]) {
      expect(relaxedAmbientTable(`relaxed/${retired}`, "client")).toBeUndefined();
      expect(relaxedAmbientTable(`relaxed/${retired}`, "server")).toBeUndefined();
    }
    const v2 = RELAXED_AMBIENT_TABLES[RELAXED_PROFILE_ID]!;
    // The client sees every browser value global a compiled open-client module sees (its
    // `globalThis` is the realm's global object), the standard rows as host values, and the
    // interpreter rows unchanged.
    const browser = [...PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES];
    expect(browser).toEqual(
      expect.arrayContaining([
        "FormData",
        "HTMLFormElement",
        "SubmitEvent",
        "Event",
        "TextEncoder",
        "structuredClone",
        "globalThis",
        "window",
        "document",
        "Blob",
        "setTimeout",
      ]),
    );
    const clientHost = rows("host", [
      ...new Set([...STANDARD_HOST.map(([name]) => name), ...browser]),
    ]);
    expect(pinsOf(v2.client)).toEqual(sorted([...STDLIB, ...clientHost, ...CLIENT_FROZEN]));
    // The client rows are derived from a generated list, so this digest pins them independently.
    // Removing a row would refuse a saved revision that uses it: that needs a new profile id.
    // Adding a row only needs this digest updated.
    const clientDigest = createHash("sha256")
      .update(
        pinsOf(v2.client)
          .map((pin) => pin.join(" "))
          .join("\n"),
      )
      .digest("hex");
    expect([v2.client.rows.length, clientDigest]).toEqual([
      832,
      "6cb5803b3a947f38c5240bbbc0f7a6fa494fef9e7e2a4edfa25cf9b667cff02b",
    ]);
    // The server has no timers, microtasks or FinalizationRegistry: their callbacks would outlive
    // the invocation frame. It has no Proxy: the in-place update guard cannot see native
    // forwarding between a proxy and its target. Its Fetch rows are what an HTTP handler reads and
    // returns; its other rows are the client's authority-free intrinsics. `process` is frozen
    // data, never the live object.
    const clientNames = new Set(v2.client.rows.map((row) => row.name));
    expect(SERVER_HOST.filter(([name]) => !clientNames.has(name))).toEqual([]);
    expect(pinsOf(v2.server)).toEqual(
      sorted([...STDLIB, ...STANDARD_HOST, ...SERVER_HOST, ...GLOBAL_THIS, ...SERVER_FROZEN]),
    );
    for (const table of [v2.client, v2.server]) {
      expect(Object.isFrozen(table.rows)).toBe(true);
      expect(table.rows.every(Object.isFrozen)).toBe(true);
    }
  });

  test("new and calls are admitted on host rows; interpreter rows are values", () => {
    const row = (name: string) => CLIENT_TABLE.rows.find((candidate) => candidate.name === name)!;
    for (const name of ["Blob", "Date", "Map", "URL", "Promise", "Intl", "String"]) {
      expect(isRelaxedAmbientConstructible(row(name))).toBe(true);
      expect(isRelaxedAmbientCallable(row(name))).toBe(true);
    }
    for (const name of ["NaN", "undefined"]) {
      expect(isRelaxedAmbientConstructible(row(name))).toBe(false);
      expect(isRelaxedAmbientCallable(row(name))).toBe(false);
    }
    for (const name of ["globalThis", "process", "import.meta.env"]) {
      const serverRow = SERVER_TABLE.rows.find((candidate) => candidate.name === name)!;
      expect(isRelaxedAmbientConstructible(serverRow)).toBe(false);
      expect(isRelaxedAmbientCallable(serverRow)).toBe(false);
    }
  });

  test("host values are read by exact name from the adapter's realm", () => {
    const v2 = RELAXED_AMBIENT_TABLES[RELAXED_PROFILE_ID]!;
    const hostNames = v2.server.rows.filter((row) => row.source === "host").map((row) => row.name);
    const suppliedNames = v2.server.rows
      .filter((row) => row.source !== "stdlib" && row.source !== "global-this")
      .map((row) => row.name);
    const realm = Object.fromEntries([...hostNames, "process"].map((name) => [name, { name }]));
    const values = readRelaxedAmbientHostValues(v2.server, realm);
    expect(Object.keys(values)).toEqual(suppliedNames);
    expect(values.console).toBe(realm.console);
    // A server realm without a row is misconfigured.
    const partial = Object.fromEntries(
      Object.entries(realm).filter(([name]) => name !== "console"),
    );
    expect(codeOf(caught(() => readRelaxedAmbientHostValues(v2.server, partial)))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
    // Node's own global object supplies every server row.
    expect(Object.keys(readRelaxedAmbientHostValues(v2.server, globalThis))).toEqual(suppliedNames);
  });

  test("the server process is a frozen copy of the named variables, and import.meta.env the PUBLIC_ subset", () => {
    const env: Record<string, string | undefined> = {
      HOOK_SECRET: "s3cret",
      PUBLIC_DOCS_URL: "https://docs",
      UNSET: undefined,
      HOST_TOKEN: "host-only",
      PUBLIC_HOST: "host",
    };
    const live = { env, getBuiltinModule: () => "fs" };
    const realm = Object.fromEntries(
      SERVER_TABLE.rows.filter((row) => row.source === "host").map((row) => [row.name, {}]),
    );
    // The names the project environment file defines; `MISSING` is named but unset.
    const names = ["HOOK_SECRET", "PUBLIC_DOCS_URL", "UNSET", "MISSING"];
    const values = readRelaxedAmbientHostValues(
      SERVER_TABLE,
      { ...realm, process: live },
      names,
    ) as Record<string, any>;
    expect(values.process).not.toBe(live);
    expect(Object.keys(values.process)).toEqual(["env"]);
    expect(values.process.getBuiltinModule).toBeUndefined();
    // A variable the names do not list (the host's own) is absent.
    expect(values.process.env).toEqual({ HOOK_SECRET: "s3cret", PUBLIC_DOCS_URL: "https://docs" });
    // Every PUBLIC_ variable is public: the browser receives the same subset.
    expect(values["import.meta.env"]).toEqual({
      PUBLIC_DOCS_URL: "https://docs",
      PUBLIC_HOST: "host",
    });
    // Without names, process.env is empty.
    expect(
      (
        readRelaxedAmbientHostValues(SERVER_TABLE, { ...realm, process: live }) as Record<
          string,
          any
        >
      ).process.env,
    ).toEqual({});
    for (const value of [values.process, values.process.env, values["import.meta.env"]])
      expect(Object.isFrozen(value)).toBe(true);
    // A later write to the live environment does not reach a taken copy.
    env.HOOK_SECRET = "rotated";
    expect(values.process.env.HOOK_SECRET).toBe("s3cret");
    // A realm without process.env has no variables.
    const bare = readRelaxedAmbientHostValues(SERVER_TABLE, realm) as Record<string, any>;
    expect([bare.process.env, bare["import.meta.env"]]).toEqual([{}, {}]);
  });

  test("the client import.meta.env is the shell's public environment global, or empty", () => {
    const installed = Object.freeze({ PUBLIC_DOCS_URL: "https://docs" });
    expect(
      readRelaxedAmbientHostValues(CLIENT_TABLE, {
        [Symbol.for("karst.public-env.v1")]: installed,
      })["import.meta.env"],
    ).toBe(installed);
    const absent = readRelaxedAmbientHostValues(CLIENT_TABLE, {})["import.meta.env"];
    expect(absent).toEqual({});
    expect(Object.isFrozen(absent)).toBe(true);
  });

  test("the frozen-data rows alone are read as activation reads them", () => {
    const installed = Object.freeze({ PUBLIC_DOCS_URL: "https://docs" });
    const realm = {
      ...Object.fromEntries(
        SERVER_TABLE.rows.filter((row) => row.source === "host").map((row) => [row.name, {}]),
      ),
      process: { env: { HOOK_SECRET: "s3cret", HOST_TOKEN: "host-only", PUBLIC_HOST: "host" } },
      [Symbol.for("karst.public-env.v1")]: installed,
    };
    for (const [table, names] of [
      [SERVER_TABLE, ["import.meta.env", "process"]],
      [CLIENT_TABLE, ["import.meta.env"]],
    ] as const) {
      const rows = readRelaxedAmbientEnvironment(table, realm, ["HOOK_SECRET"]);
      expect(Object.keys(rows)).toEqual(names);
      const activation = readRelaxedAmbientHostValues(table, realm, ["HOOK_SECRET"]);
      for (const name of names) expect(rows[name]).toEqual(activation[name]);
    }
    const server = readRelaxedAmbientEnvironment(SERVER_TABLE, realm, ["HOOK_SECRET"]) as Record<
      string,
      any
    >;
    expect(server.process).toEqual({ env: { HOOK_SECRET: "s3cret" } });
    expect(server["import.meta.env"]).toEqual({ PUBLIC_HOST: "host" });
    for (const value of [server.process, server.process.env, server["import.meta.env"]])
      expect(Object.isFrozen(value)).toBe(true);
    // The client's row is the installed object itself.
    expect(readRelaxedAmbientEnvironment(CLIENT_TABLE, realm)["import.meta.env"]).toBe(installed);
  });

  test("activation refuses frozen-data values that are not deeply frozen", async () => {
    const env = { HOOK_SECRET: "s3cret" };
    for (const process of [{ env }, Object.freeze({ env })]) {
      const refused = await relaxedHarness(
        "export function read() { return process.env.HOOK_SECRET; }",
        {},
        { ambient: { table: SERVER_TABLE, values: stubAmbientValues({ process }, SERVER_TABLE) } },
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(codeOf(refused)).toBe("KST_INTERPRETER_EVALUATION_INVALID");
      expect((refused as Error).message).toMatch(/process is not deeply frozen data/);
    }
  });

  test("a client row the realm lacks or holds as an accessor is read at each use", () => {
    const clientSupplied = CLIENT_TABLE.rows
      .filter((row) => row.source !== "stdlib")
      .map((row) => row.name);
    const realm = Object.defineProperty({ FormData }, "innerWidth", { get: () => 1 });
    const values = readRelaxedAmbientHostValues(CLIENT_TABLE, realm);
    expect(Object.keys(values)).toEqual(clientSupplied);
    expect(values.FormData).toBe(FormData);
    expect(values.innerWidth).toEqual({ realm, name: "innerWidth" });
    expect(values.HTMLFormElement).toEqual({ realm, name: "HTMLFormElement" });
  });

  test("a realm-read row whose getter throws is a catchable host throw, from typeof too", async () => {
    const blocked = new Error("The operation is insecure.");
    const realm = Object.defineProperty({}, "localStorage", {
      get: () => {
        throw blocked;
      },
    });
    const read = readRelaxedAmbientHostValues(CLIENT_TABLE, realm);
    const harness = await relaxedHarness(
      `
        export function item() { try { return localStorage.getItem("k"); } catch (e) { return e; } }
        export function kind() { try { return typeof localStorage; } catch (e) { return e; } }
        export function uncaught() { return localStorage; }
      `,
      {},
      {
        ambient: {
          table: CLIENT_TABLE,
          values: stubAmbientValues({ localStorage: read.localStorage }),
        },
      },
    );
    expect(harness.invoke("item")).toBe(blocked);
    expect(harness.invoke("kind")).toBe(blocked);
    expect(caught(() => harness.invoke("uncaught"))).toBe(blocked);
    harness.instance.dispose();
  });

  test("a realm-read row is live, throws ReferenceError when absent, and typeof sees undefined", async () => {
    let width = 640;
    const realm = Object.defineProperty({}, "innerWidth", { configurable: true, get: () => width });
    const read = readRelaxedAmbientHostValues(CLIENT_TABLE, realm);
    const values = stubAmbientValues({
      innerWidth: read.innerWidth,
      AudioDecoder: read.AudioDecoder,
    });
    const harness = await relaxedHarness(
      `
        export function width() { return innerWidth; }
        export function kind() { return typeof AudioDecoder; }
        export function construct() { return new AudioDecoder({}); }
        export function guarded() { try { return AudioDecoder; } catch (e) { return e instanceof ReferenceError; } }
        export function assign() { innerWidth = 1; }
      `,
      {},
      { ambient: { table: CLIENT_TABLE, values } },
    );
    expect(harness.invoke("width")).toBe(640);
    width = 800;
    expect(harness.invoke("width")).toBe(800);
    expect(harness.invoke("kind")).toBe("undefined");
    const absent = caught(() => harness.invoke("construct"));
    expect(absent).toBeInstanceOf(ReferenceError);
    expect((absent as Error).message).toBe("AudioDecoder is not defined");
    expect(harness.invoke("guarded")).toBe(true);
    expect(caught(() => harness.invoke("assign"))).toBeInstanceOf(TypeError);
    harness.instance.dispose();
  });
});

describe("ambient lookup", () => {
  test("erases structured interfaces during relaxed module initialization", async () => {
    const harness = await relaxedHarness(
      `
      interface Base<T> { value: T }
      interface Shape extends Base<number> { label: string }
      export function read() {
        const row: Shape = { value: 7, label: "ok" };
        return row.value;
      }
    `,
      {},
    );
    expect(harness.invoke("read")).toBe(7);
    harness.instance.dispose();
  });

  test("client Blob constructs native UTF-8 data and exposes the same constructor through globalThis", async () => {
    const harness = await relaxedHarness(
      `
      export function blob(csv: string) { return new Blob([csv], { type: "text/csv;charset=utf-8" }); }
      export function same() { return Blob === globalThis.Blob; }
    `,
      {},
      { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ Blob, globalThis }) } },
    );
    const csv = "name\r\nZoë\r\n";
    const blob = harness.invoke("blob", csv);
    expect(blob).toBeInstanceOf(Blob);
    if (!(blob instanceof Blob)) throw new Error("expected the native Blob instance");
    expect(blob.size).toBe(new TextEncoder().encode(csv).length);
    expect(blob.type).toBe("text/csv;charset=utf-8");
    expect(await blob.text()).toBe(csv);
    expect(harness.invoke("same")).toBe(true);
    harness.instance.dispose();
  });

  test("lexical and module declarations shadow table names", async () => {
    const console = { log: () => "host" };
    const harness = await relaxedHarness(
      `
        const document = "module";
        export function param(console: string) { return console; }
        export function local() { const fetch = "local"; return fetch; }
        export function moduleLevel() { return document; }
        export function ambient() { return window; }
      `,
      {},
      { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ console }) } },
    );
    expect(harness.invoke("param", "arg")).toBe("arg");
    expect(harness.invoke("local")).toBe("local");
    expect(harness.invoke("moduleLevel")).toBe("module");
    expect(harness.invoke("ambient")).toEqual({ stub: "window" });
  });

  test("the client globalThis is the realm's global object: a property write reaches window", async () => {
    const realm: Record<string, unknown> = {};
    const harness = await relaxedHarness(
      `
        export function mark(value: number) { globalThis.__mark = value; return [window.__mark, globalThis === window]; }
      `,
      {},
      {
        ambient: {
          table: CLIENT_TABLE,
          values: stubAmbientValues({ globalThis: realm, window: realm }),
        },
      },
    );
    expect(harness.invoke("mark", 3)).toEqual([3, true]);
    expect(realm.__mark).toBe(3);
  });

  test("the server globalThis is the table itself, not the process global object", async () => {
    const console = { log: () => undefined };
    const harness = await relaxedHarness(
      `
        export function names() { return Object.keys(globalThis); }
        export function same() {
          return [globalThis.console === console, globalThis.Math === Math, globalThis.globalThis === globalThis];
        }
        export function absent() { try { return globalThis.setImmediate; } catch (e) { return "caught"; } }
        export function absentComputed() { return globalThis["import.meta.env"]; }
        export function environment() { return globalThis.process === process; }
        export function write() { globalThis.injected = 1; }
      `,
      {},
      { ambient: { table: SERVER_TABLE, values: stubAmbientValues({ console }, SERVER_TABLE) } },
    );
    expect(harness.invoke("names")).toEqual(
      SERVER_TABLE.rows.map((row) => row.name).filter((name) => name !== "import.meta.env"),
    );
    expect(harness.invoke("same")).toEqual([true, true, true]);
    // The record is closed: a name outside the table refuses, uncatchably, instead of reading undefined.
    const absent = caught(() => harness.invoke("absent"));
    expect(codeOf(absent)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((absent as Error).message).toMatch(
      /globalThis\.setImmediate is not bound on the program server/,
    );
    expect(codeOf(caught(() => harness.invoke("absentComputed")))).toBe(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    );
    expect(harness.invoke("environment")).toBe(true);
    expect(codeOf(caught(() => harness.invoke("write")))).toBe("KST_FROZEN_VALUE_MUTATED");
  });

  test("server code reads process.env and import.meta.env as frozen data; process has no getBuiltinModule", async () => {
    const values = readRelaxedAmbientHostValues(
      SERVER_TABLE,
      {
        ...Object.fromEntries(
          SERVER_TABLE.rows
            .filter((row) => row.source === "host")
            .map((row) => [row.name, (globalThis as Record<string, unknown>)[row.name]]),
        ),
        process: {
          env: { HOOK_SECRET: "s3cret", HOST_TOKEN: "host-only", PUBLIC_DOCS_URL: "https://docs" },
          getBuiltinModule: () => "fs",
        },
      },
      ["HOOK_SECRET"],
    );
    const harness = await relaxedHarness(
      `
        export function read() {
          const { PUBLIC_DOCS_URL } = import.meta.env;
          return [process.env.HOOK_SECRET, process.env.MISSING, import.meta.env.PUBLIC_DOCS_URL, PUBLIC_DOCS_URL,
            import.meta.env[["HOOK", "SECRET"].join("_")] === undefined, import.meta.env["PUBLIC_" + "DOCS_URL"],
            process.env.HOST_TOKEN, Object.keys(process.env)];
        }
        export function builtin() { try { return typeof process.getBuiltinModule; } catch (e) { return "caught"; } }
        export function keys() { return Object.keys(process); }
        export function callBuiltin() { try { return process.getBuiltinModule("node:fs"); } catch (e) { return "caught"; } }
        export function write() { process.env.HOOK_SECRET = "x"; }
      `,
      {},
      { ambient: { table: SERVER_TABLE, values } },
    );
    // HOST_TOKEN is the host's own variable, which the project environment file does not define.
    expect(harness.invoke("read")).toEqual([
      "s3cret",
      undefined,
      "https://docs",
      "https://docs",
      true,
      "https://docs",
      undefined,
      ["HOOK_SECRET"],
    ]);
    // `process` is closed: a member the narrowing removed refuses at the read, even inside `try`.
    const builtin = caught(() => harness.invoke("builtin"));
    expect(codeOf(builtin)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((builtin as Error).message).toMatch(
      /process\.getBuiltinModule is not bound on the program server/,
    );
    expect(harness.invoke("keys")).toEqual(["env"]);
    // Qualification refuses both statically (`uncallable-ambient`, `ambient-assignment`).
    expect(codeOf(caught(() => harness.invoke("callBuiltin")))).toBe(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    );
    expect(caught(() => harness.invoke("write"))).toBeInstanceOf(TypeError);
    harness.instance.dispose();
  });

  test("an update's replaced rows are bound as activation binds them: frozen, process closed, globalThis the table", async () => {
    const rowsFor = (env: Readonly<Record<string, string>>) =>
      readRelaxedAmbientEnvironment(
        SERVER_TABLE,
        { process: { env, getBuiltinModule: () => "fs" } },
        Object.keys(env).filter((name) => name !== "HOST_TOKEN"),
      );
    const source = `
        export function read() {
          return [process.env.HOOK_SECRET, globalThis.process.env.HOOK_SECRET, process.env.HOST_TOKEN,
            import.meta.env.PUBLIC_DOCS_URL, Object.keys(process), Object.keys(process.env)];
        }
        export function table() {
          return [Object.keys(globalThis), globalThis.process === process, globalThis.globalThis === globalThis,
            globalThis.Math === Math];
        }
        export function builtin() { return process.getBuiltinModule; }
        export function absent() { return globalThis.setImmediate; }
        export function absentComputed() { return globalThis["import.meta.env"]; }
        export function write() { process.env.HOOK_SECRET = "x"; }
        export function writeGlobal() { globalThis.injected = 1; }
      `;
    const harness = await relaxedHarness(
      source,
      {},
      {
        ambient: {
          table: SERVER_TABLE,
          values: stubAmbientValues(
            rowsFor({ HOOK_SECRET: "one", PUBLIC_DOCS_URL: "https://one" }),
            SERVER_TABLE,
          ),
        },
      },
    );
    const prepared = prepareRelaxedInstanceUpdate(
      harness.instance as RelaxedInterpreterInstance,
      harness.view,
      {
        changedAmbientRows: rowsFor({
          HOOK_SECRET: "two",
          HOST_TOKEN: "host-only",
          PUBLIC_DOCS_URL: "https://two",
        }),
      },
    );
    if (!prepared.ok) throw new Error(prepared.detail);
    prepared.update.apply((run) => run(frameFixture()));
    prepared.update.commit();
    // A fresh instance under the new environment binds the same rows.
    const fresh = await relaxedHarness(
      source,
      {},
      {
        ambient: {
          table: SERVER_TABLE,
          values: stubAmbientValues(
            rowsFor({
              HOOK_SECRET: "two",
              HOST_TOKEN: "host-only",
              PUBLIC_DOCS_URL: "https://two",
            }),
            SERVER_TABLE,
          ),
        },
      },
    );
    for (const each of [harness, fresh]) {
      expect(each.invoke("read")).toEqual([
        "two",
        "two",
        undefined,
        "https://two",
        ["env"],
        ["HOOK_SECRET", "PUBLIC_DOCS_URL"],
      ]);
      expect(each.invoke("table")).toEqual([
        SERVER_TABLE.rows.map((row) => row.name).filter((name) => name !== "import.meta.env"),
        true,
        true,
        true,
      ]);
      // Both records stay closed and read-only.
      const builtin = caught(() => each.invoke("builtin"));
      expect(codeOf(builtin)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((builtin as Error).message).toMatch(
        /process\.getBuiltinModule is not bound on the program server/,
      );
      const absent = caught(() => each.invoke("absent"));
      expect(codeOf(absent)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((absent as Error).message).toMatch(
        /globalThis\.setImmediate is not bound on the program server/,
      );
      expect(codeOf(caught(() => each.invoke("absentComputed")))).toBe(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
      );
      expect(caught(() => each.invoke("write"))).toBeInstanceOf(TypeError);
      expect(codeOf(caught(() => each.invoke("writeGlobal")))).toBe("KST_FROZEN_VALUE_MUTATED");
      each.instance.dispose();
    }
  });

  test("client import.meta.env reads the shell's public environment global, or an empty object", async () => {
    const source =
      "export function read() { return [import.meta.env.PUBLIC_DOCS_URL, Object.keys(import.meta.env)]; }";
    const installed = Object.freeze({ PUBLIC_DOCS_URL: "https://docs" });
    for (const [realm, expected] of [
      [{ [Symbol.for("karst.public-env.v1")]: installed }, ["https://docs", ["PUBLIC_DOCS_URL"]]],
      [{}, [undefined, []]],
    ] as const) {
      const env = readRelaxedAmbientHostValues(CLIENT_TABLE, realm)["import.meta.env"];
      const harness = await relaxedHarness(
        source,
        {},
        {
          ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ "import.meta.env": env }) },
        },
      );
      expect(harness.invoke("read")).toEqual(expected);
      harness.instance.dispose();
    }
  });

  test("a name outside the table is unbound: no fallthrough to process globals", async () => {
    const harness = await relaxedHarness(
      `
        export function readProcess() { return process; }
        export function typeofProcess() { return typeof process; }
      `,
      {},
    );
    expect("process" in globalThis).toBe(true);
    expect(codeOf(caught(() => harness.invoke("readProcess")))).toBe(
      "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
    );
    expect(harness.invoke("typeofProcess")).toBe("undefined");
  });

  test("a code-evaluating constructor reached through a host read refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    const harness = await relaxedHarness(
      `
        export function reflective() {
          return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Date), "constructor").value("return typeof process")();
        }
        export function ordinary() {
          return [typeof Date.now(), new Date(0).toISOString(), Math.max(1, 2), new Intl.NumberFormat("en-US").format(1234)];
        }
      `,
      {},
      { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } },
    );
    expect(codeOf(caught(() => harness.invoke("reflective")))).toBe(
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    );
    expect(harness.invoke("ordinary")).toEqual(["number", "1970-01-01T00:00:00.000Z", 2, "1,234"]);
  });

  test("the server's encoding, binary-data, cloning, URI and RegExp rows are the realm's values", async () => {
    const body = `
      const bytes = new TextEncoder().encode("é");
      const buffer = new ArrayBuffer(2);
      new Uint8Array(buffer)[1] = 7;
      const clone = structuredClone({ a: [1, { b: 2 }] });
      const m = new RegExp("([0-9]+)-([0-9]+)").exec("x 12-34 y");
      return [
        Array.from(bytes), new TextDecoder().decode(bytes), buffer.byteLength, Array.from(new Uint8Array(buffer)),
        Uint8Array.from([1, 2], (x) => x * 3).join(), clone, clone.a[1].b,
        btoa("hi"), atob("aGk="), encodeURI("a b/é"), decodeURI("a%20b"),
        [m[1], m[2], m.index, m.input], new RegExp("b", "g").test("abc"),
        bytes instanceof Uint8Array, new RegExp("a") instanceof RegExp,
      ];`;
    const harness = await relaxedHarness(
      `export function read() { ${body} }`,
      {},
      { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } },
    );
    // oxlint-disable-next-line no-new-func -- the reference side of a differential test
    expect(harness.invoke("read")).toEqual(new Function(body)());
  });

  test("undeclared assignment refuses; table rows are read-only bindings", async () => {
    // Normalization refuses a name no global table holds (#1243); `Buffer` is a Node server
    // global that no row of this table binds.
    const harness = await relaxedHarness(
      `
        export function undeclared() { Buffer = 1; }
        export function row() { console = null; }
      `,
      {},
    );
    expect(codeOf(caught(() => harness.invoke("undeclared")))).toBe(
      "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
    );
    // A table row is a read-only binding: assigning it throws the native TypeError a
    // `const` assignment throws (qualification refuses it earlier as `ambient-assignment`).
    const row = caught(() => harness.invoke("row"));
    expect(row).toBeInstanceOf(TypeError);
    expect((row as Error).message).toBe("Assignment to constant variable.");
  });

  test("activation-stable host values are live at module initialization", async () => {
    const document = {
      title: "start",
      query(this: { title: string }) {
        return this.title;
      },
    };
    const harness = await relaxedHarness(
      `
        const doc = document;
        const initial = document.title;
        export function same() { return doc === document; }
        export function identity() { return doc; }
        export function readInitial() { return initial; }
        export function write(title: string) { document.title = title; return document.query(); }
      `,
      {},
      { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ document }) } },
    );
    expect(harness.invoke("same")).toBe(true);
    expect(harness.invoke("identity")).toBe(document);
    expect(harness.invoke("readInitial")).toBe("start");
    expect(harness.invoke("write", "next")).toBe("next");
    expect(document.title).toBe("next");
    expect(Object.isFrozen(document)).toBe(false);
  });

  test("instantiation refuses a host value set that is not exactly the table's host rows", async () => {
    const values = stubAmbientValues();
    const missing = { ...values };
    delete missing.document;
    await expect(
      relaxedHarness(
        "export function f() {}",
        {},
        {
          ambient: { table: CLIENT_TABLE, values: missing },
        },
      ),
    ).rejects.toThrow(/KST_INTERPRETER_EVALUATION_INVALID/);
    await expect(
      relaxedHarness(
        "export function f() {}",
        {},
        {
          ambient: { table: CLIENT_TABLE, values: { ...values, process: {} } },
        },
      ),
    ).rejects.toThrow(/KST_INTERPRETER_EVALUATION_INVALID/);
    await expect(
      relaxedHarness(
        "export function f() {}",
        {},
        {
          ambient: {
            table: CLIENT_TABLE,
            values: Object.defineProperty({ ...values }, "document", { get: () => ({}) }),
          },
        },
      ),
    ).rejects.toThrow(/KST_INTERPRETER_EVALUATION_INVALID/);
  });
});

describe("RegExp legacy statics refuse on both hosts' tables", () => {
  // They hold the realm's last match, so one invocation could read another's input.
  const STATICS = [
    "input",
    "$_",
    "lastMatch",
    "$&",
    "lastParen",
    "$+",
    "leftContext",
    "$`",
    "rightContext",
    "$'",
    ...["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => `$${digit}`),
  ];
  const DOTTED = STATICS.filter((key) => /^[$A-Za-z_][$\w]*$/.test(key));
  const SOURCE = `
    function prime() { new RegExp("s(e)cret").exec("a secret b"); }
    class R extends RegExp { static viaSuper(k) { return super[k]; } }
    class Own extends RegExp { static input = "own"; }
    export function computed(k) { prime(); return RegExp[k]; }
    export function joined(k) { prime(); return RegExp[[k].join("")]; }
    export function subclass(k) { prime(); return R[k]; }
    export function superRead(k) { prime(); return R.viaSuper(k); }
    export function created(k) { prime(); return Object.create(RegExp)[k]; }
    export function guarded(k) { prime(); try { return RegExp[k]; } catch (e) { return "caught"; } }
    export function destructured() { prime(); const { input } = RegExp; return input; }
    ${DOTTED.map((key, index) => `export function dot${index}() { prime(); return RegExp.${key}; }`).join("\n")}
    export function ordinary() {
      const m = new RegExp("s(e)").exec("a secret");
      return [m.input, m[1], new RegExp("a", "g").source, ({ input: 1 }).input, Own.input];
    }
  `;
  const TABLES = [
    ["client", CLIENT_TABLE],
    ["server", SERVER_TABLE],
  ] as const;

  test("natively, each holds the realm's last match", () => {
    /s(e)cret/.exec("a secret b");
    const holder = RegExp as unknown as Record<string, unknown>;
    expect(STATICS.map((key) => typeof holder[key])).toEqual(STATICS.map(() => "string"));
    expect([holder.input, holder.$1]).toEqual(["a secret b", "e"]);
  });

  test.each(TABLES)(
    "%s: every read route refuses KST_INTERPRETED_FORM_UNSUPPORTED, uncatchably",
    async (_name, table) => {
      const harness = await relaxedHarness(
        SOURCE,
        {},
        {
          ambient: { table, values: stubAmbientValues({}, table) },
        },
      );
      const refusal = (run: () => unknown) => {
        const error = caught(run);
        expect(codeOf(error)).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
        return (error as Error).message;
      };
      for (const key of STATICS) {
        expect(refusal(() => harness.invoke("computed", key))).toContain(
          `RegExp.${key} is a legacy static`,
        );
        for (const route of ["joined", "subclass", "superRead", "created", "guarded"])
          refusal(() => harness.invoke(route, key));
      }
      DOTTED.forEach((_key, index) => refusal(() => harness.invoke(`dot${index}`)));
      refusal(() => harness.invoke("destructured"));
      // A match result's own `input`, other RegExp members and an own static still read.
      expect(harness.invoke("ordinary")).toEqual(["a secret", "e", "a", 1, "own"]);
      harness.instance.dispose();
    },
  );

  test("the server globalThis record reaches the same refusal", async () => {
    const harness = await relaxedHarness(
      `export function read() { return globalThis.RegExp.lastMatch; }`,
      {},
      { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } },
    );
    expect(codeOf(caught(() => harness.invoke("read")))).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});

describe("relaxed-minted values never reach ordinary execution", () => {
  test("host objects a program instance touched keep their ordinary crossings", async () => {
    // One shared host store and host function, first used live by a program
    // instance, then handed to ordinary execution.
    const store = { count: 1 };
    const fetch = () => "fetched";
    const program = await relaxedHarness(
      `
        import { store } from "app-state";
        export function bump() { store.count += 1; return [store.count, fetch()]; }
      `,
      { store },
      { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ fetch }) } },
    );
    expect(program.invoke("bump")).toEqual([2, "fetched"]);
    program.instance.dispose();

    const ordinary = new Interpreter();
    const readInput = await nf("x.count");
    expect(ordinary.run(readInput, { budgetKind: "handler", inputs: { x: store } }).value).toBe(2);
    expect(
      ordinary.run(readInput, { budgetKind: "handler", capabilities: { x: store } }).value,
    ).toBe(2);
    expect(
      ordinary.run(await nf("x()"), { budgetKind: "handler", capabilities: { x: fetch } }).value,
    ).toBe("fetched");

    const linked = await relaxedHarness(
      `
        import { store } from "app-state";
        export function read() { return store.count; }
      `,
      { store },
      { relaxed: false },
    );
    expect(linked.invoke("read")).toBe(2);
  });

  test("exposed closure handles and host projections of interpreter errors refuse at ordinary crossings", async () => {
    // A TDZ read raises the interpreter's own ReferenceError; the catch binding
    // sees its one host projection.
    const program = await relaxedHarness(
      `
        export function handler() { return () => 1; }
        const early = (() => { try { return late; } catch (e) { return e; } })();
        let late = 1;
        export function plain() { return early; }
      `,
      {},
    );
    const handle = program.invoke("handler");
    expect(typeof handle).toBe("function");
    const error = program.invoke("plain");
    expect(error).toBeInstanceOf(ReferenceError);

    const ordinary = new Interpreter();
    const readInput = await nf("x");
    for (const minted of [handle, error]) {
      expect(
        codeOf(
          caught(() => ordinary.run(readInput, { budgetKind: "handler", inputs: { x: minted } })),
        ),
      ).toBe("KST_RELAXED_VALUE_AT_STRICT_CROSSING");
      expect(
        codeOf(
          caught(() =>
            ordinary.run(readInput, { budgetKind: "handler", capabilities: { x: minted } }),
          ),
        ),
      ).toBe("KST_RELAXED_VALUE_AT_STRICT_CROSSING");
      expect(
        codeOf(
          caught(() =>
            ordinary.run(readInput, { budgetKind: "handler", inputs: { x: { nested: [minted] } } }),
          ),
        ),
      ).toBe("KST_RELAXED_VALUE_AT_STRICT_CROSSING");
    }

    const linked = await relaxedHarness(
      `
        import { minted } from "app-state";
        export function read() { return minted; }
      `,
      { minted: handle },
      { relaxed: false },
    );
    expect(codeOf(caught(() => linked.invoke("read")))).toBe(
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
    );
  });
});

describe("Interpreter host aborts", () => {
  const abort = mintInterpreterHostAbort({
    code: "KST_TEST_HOST_ABORT",
    fault: "system",
    repair: { id: "reload-client-image", params: { reason: "image-superseded" } },
    detail: "client image superseded",
  });
  const CATCHING = `
    import { call, store, resolved } from "app-state";
    export function viaCall() { try { return call(); } catch (e) { return "caught"; } }
    export function viaGetter() { try { return store.value; } catch (e) { return "caught"; } }
    export function viaResolution() { try { return resolved.value; } catch (e) { return "caught"; } }
    export function viaAmbient() { try { return document.title; } catch (e) { return "caught"; } }
  `;

  test("interpreted try/catch cannot catch an abort from a live call, getter or binding resolution", async () => {
    const values = {
      call: () => {
        throw abort;
      },
      store: Object.defineProperty({}, "value", {
        get: () => {
          throw abort;
        },
      }),
    };
    Object.defineProperty(values, "resolved", {
      enumerable: true,
      get: () => {
        throw abort;
      },
    });
    const document = Object.defineProperty({}, "title", {
      get: () => {
        throw abort;
      },
    });
    const harness = await relaxedHarness(CATCHING, values, {
      ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ document }) },
    });
    for (const entry of ["viaCall", "viaGetter", "viaResolution", "viaAmbient"]) {
      expect(caught(() => harness.invoke(entry))).toBe(abort);
    }
    expect(abort).toMatchObject({
      code: "KST_TEST_HOST_ABORT",
      fault: "system",
      repair: { id: "reload-client-image", params: { reason: "image-superseded" } },
    });
    expect(Object.isFrozen(abort)).toBe(true);
    expect(isInterpreterHostAbort(abort)).toBe(true);
  });

  test("identity authorizes the pass-through: a structural twin is an ordinary catchable throw", async () => {
    const twin = { code: "KST_TEST_HOST_ABORT", fault: "system", name: "InterpreterHostAbort" };
    const harness = await relaxedHarness(CATCHING, {
      call: () => {
        throw twin;
      },
      store: {},
      resolved: {},
    });
    expect(harness.invoke("viaCall")).toBe("caught");
    expect(isInterpreterHostAbort(twin)).toBe(false);
  });

  test("minting refuses interpreter-owned codes and non-JSON repairs", () => {
    expect(
      codeOf(caught(() => mintInterpreterHostAbort({ code: "KST_FUEL_EXHAUSTED", fault: "user" }))),
    ).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(
      codeOf(
        caught(() =>
          mintInterpreterHostAbort({
            code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
            fault: "system",
          }),
        ),
      ),
    ).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(codeOf(caught(() => mintInterpreterHostAbort({ code: "nope", fault: "user" })))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(
      codeOf(
        caught(() =>
          mintInterpreterHostAbort({
            code: "KST_TEST_HOST_ABORT",
            fault: "user",
            repair: { id: "x", params: cyclic },
          }),
        ),
      ),
    ).toBe("KST_INTERPRETER_EVALUATION_INVALID");
  });
});

describe("relaxed crossings are selectable only through the relaxed entry", () => {
  test("the public constructor refuses a relaxed runtime it did not mint", () => {
    const forged = {
      profile: { crossing: "relaxed" },
      lifetime: { active: true },
      exposeClosure: () => undefined,
      ambient: { table: CLIENT_TABLE, hostValues: new Map() },
    };
    expect(codeOf(caught(() => new Interpreter(forged as never)))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
  });

  test("ordinary instantiation ignores relaxed options and keeps copy/freeze", async () => {
    const view = await relaxedView(`
      import { store } from "app-state";
      export function read() { return store; }
    `);
    const target = { count: 1 };
    const instance = (
      instantiateInterpreter as (...args: unknown[]) => ReturnType<typeof instantiateInterpreter>
    )(
      view,
      {
        resolveEnvironment: () => undefined,
        resolveExternal: () => target,
        exposeClosure: () => undefined,
        importCallable: (callable: Function) => callable,
      },
      { meter: new FuelMeter(1_000_000), cancelled: () => false },
      { relaxed: { crossing: "relaxed" } },
    );
    const snapshot = instance.invoke("read", [], frameFixture()).value;
    expect(snapshot).not.toBe(target);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });
});
