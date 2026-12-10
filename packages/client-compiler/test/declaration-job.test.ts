import { readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
  compileDeclarationJob,
  type CompiledDeclarationJobOutputV1,
  type CompileDeclarationJobV1,
} from "../src/compile/declaration-job";

it.each(["dom", "ssr"] as const)(
  "binds initializer component reads through slots (%s)",
  async (target) => {
    const def = "app/main.tsx#routes";
    const job: CompileDeclarationJobV1 = {
      def,
      source: `export default (client) => {
      const { _$define, _$ref } = client;
      const routes = [{
        component: () => <App />,
        info: { App },
        call: () => App(),
        shadow: (App) => App(),
        preload: () => later(),
      }];
      _$define(${JSON.stringify(def)}, routes);
    };`,
      placement: "initializer",
      nfIdTable: [],
      authoredSites: undefined,
      authoredStatements: undefined,
      slotIds: new Set([def, "app/main.tsx#App", "app/main.tsx#later"]),
      fileRemap: undefined,
      wrapRemap: new Map([
        ["App", "App$otherChunk"],
        ["later", "later$otherChunk"],
      ]),
      componentRefs: new Map([["App", "app/main.tsx#App"]]),
      functionRefs: new Map([["later", "app/main.tsx#later"]]),
      moduleScope: undefined,
      nativeRouterQueryStubs: [],
      fileDrops: [],
      urls: new Map([
        [
          "@solidjs/web",
          "data:text/javascript,export const createComponent = (fn, props) => fn(props);",
        ],
      ]),
      authoredImportTableId: undefined,
      target,
    };
    const compiled = compileDeclarationJob(job);
    const module = await import(
      `data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`
    );
    const define = vi.fn();
    const component = () => "rendered";
    const call = () => "called";
    const later = () => "loaded";
    const ref = vi.fn((slot: string, mode?: string) =>
      slot.endsWith("#later") ? later : mode === "call" ? call : component,
    );
    module.default({ _$define: define, _$ref: ref });
    const route = define.mock.calls[0]![1][0];
    expect(route.component()).toBe("rendered");
    expect(route.info.App).toBe(component);
    expect(route.call()).toBe("called");
    expect(route.shadow(() => "local")).toBe("local");
    expect(route.preload()).toBe("loaded");
    expect(ref).toHaveBeenCalledWith("app/main.tsx#App");
    expect(ref).toHaveBeenCalledWith("app/main.tsx#App", "call");
    expect(ref).toHaveBeenCalledWith("app/main.tsx#later", "call");
  },
);

it("preserves generated initialization under an authored module-scope slot", async () => {
  const def = "app/main.ts#<module-scope>";
  // Interpreted emission retains the authored slot, but has already
  // generated the registration wrapper instead of an authored component body.
  const job: CompileDeclarationJobV1 = {
    def,
    source: `export default (client) => {
      const { _$define } = client;
      _$define(${JSON.stringify(def)}, () => ({ answer: 42 }));
    };`,
    placement: "initializer",
    nfIdTable: [],
    authoredSites: undefined,
    authoredStatements: undefined,
    slotIds: new Set([def]),
    fileRemap: undefined,
    wrapRemap: undefined,
    moduleScope: undefined,
    nativeRouterQueryStubs: [],
    fileDrops: [],
    urls: new Map(),
    authoredImportTableId: undefined,
    target: undefined,
  };
  const compiled = compileDeclarationJob(job);
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`
  );
  const define = vi.fn<(slot: string, initialize: () => { answer: number }) => void>();
  module.default({ _$define: define });
  expect(define).toHaveBeenCalledExactlyOnceWith(def, expect.any(Function));
  expect(define.mock.calls[0]![1]()).toEqual({ answer: 42 });
});

it("emits a type-only, optional and definite class field as an own undefined property", async () => {
  const def = "app/main.ts#Box";
  const compiled = compileDeclarationJob({
    def,
    source: `export default () => {
      class Box {
        typed: number;
        optional?: string;
        definite!: boolean;
        declared = 1;
      }
      return Box;
    };`,
    placement: "initializer",
    nfIdTable: [],
    authoredSites: undefined,
    authoredStatements: undefined,
    slotIds: new Set([def]),
    fileRemap: undefined,
    wrapRemap: undefined,
    moduleScope: undefined,
    nativeRouterQueryStubs: [],
    fileDrops: [],
    urls: new Map(),
    authoredImportTableId: undefined,
    target: undefined,
  });
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`
  );
  expect(Object.keys(new (module.default())())).toEqual([
    "typed",
    "optional",
    "definite",
    "declared",
  ]);
});

function scopeJob(source: string): CompileDeclarationJobV1 {
  const def = "app/main.ts#value";
  return {
    def,
    source,
    placement: "scope",
    nfIdTable: [],
    authoredSites: undefined,
    authoredStatements: undefined,
    slotIds: new Set([def]),
    fileRemap: undefined,
    wrapRemap: undefined,
    moduleScope: undefined,
    nativeRouterQueryStubs: [],
    fileDrops: [],
    urls: new Map(),
    authoredImportTableId: undefined,
    target: undefined,
  };
}

it("refuses a second declaration of a name with the rename repair", () => {
  expect(() => compileDeclarationJob(scopeJob("const value = 1;\nconst value = 2;\n"))).toThrow(
    expect.objectContaining({
      code: "KST_DUPLICATE_LOCAL_BINDING",
      fault: "user",
      repair: { id: "rename-duplicate-binding", params: { name: "value", path: "app/main.ts" } },
    }),
  );
});

it("states a compile failure without the compiling process's directory", () => {
  let message = "";
  try {
    compileDeclarationJob(scopeJob("const value = ;\n"));
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toMatch(/^KST_[A-Z0-9_]+: Unexpected token \(1:14\)/);
  expect(message).not.toContain(process.cwd());
});

interface CorpusCase {
  readonly id: string;
  readonly label: string;
  readonly job?: CompileDeclarationJobV1;
  readonly variant?: {
    readonly of: string;
    readonly target?: "ssr";
    readonly runtimeTracking?: false;
  };
  readonly expected: CompiledDeclarationJobOutputV1;
}

const FIXTURE = new URL("./fixtures/declaration-chunk-corpus.json", import.meta.url);

/**
 * The fixture holds captured compile jobs (a 64-page live-edit opening and client-compiler tests),
 * SSR and tracking-off variants of some, and synthetic JSX jobs for the scope and initializer
 * placements, each with its recorded output. It guards regressions from that recorded state.
 * When recorded, the code and every mapped position equalled the separate strip, JSX backend and
 * tag pass calls of main at 03c754234.
 * `KARST_REGENERATE_DECLARATION_CHUNK_CORPUS=1` rewrites each expected output from the current
 * compiler; review the diff before committing it.
 */
function stored(): readonly CorpusCase[] {
  return (
    JSON.parse(readFileSync(FIXTURE, "utf8"), (_key, value: unknown) =>
      value !== null && typeof value === "object" && "$map" in value
        ? new Map(value.$map as [unknown, unknown][])
        : value !== null && typeof value === "object" && "$set" in value
          ? new Set(value.$set as unknown[])
          : value,
    ) as { cases: CorpusCase[] }
  ).cases;
}

let corpus = stored();

function jobOf(row: CorpusCase): CompileDeclarationJobV1 {
  if (row.job !== undefined) return row.job;
  const { of, ...variant } = row.variant!;
  return { ...corpus.find((other) => other.id === of)!.job!, ...variant };
}

if (process.env.KARST_REGENERATE_DECLARATION_CHUNK_CORPUS === "1") {
  const encode = (_key: string, value: unknown) =>
    value instanceof Map
      ? { $map: [...value] }
      : value instanceof Set
        ? { $set: [...value] }
        : value;
  const rows = corpus.map((row) =>
    JSON.stringify({ ...row, expected: compileDeclarationJob(jobOf(row)) }, encode),
  );
  writeFileSync(FIXTURE, `{"cases":[\n${rows.join(",\n")}\n]}\n`);
  corpus = stored();
}

it.each(corpus)("keeps the recorded output of $id ($label)", (row) => {
  expect(compileDeclarationJob(jobOf(row))).toEqual(row.expected);
});
