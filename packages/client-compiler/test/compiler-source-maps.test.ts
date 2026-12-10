import { transformSync } from "@babel/core";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { describe, expect, it } from "vitest";

import {
  compileDeclarationJob,
  type CompileDeclarationJobV1,
} from "../src/compile/declaration-job";
import { applyNameRemapWithMap } from "../src/compile/module-closure";
import { normalizeClientWrapperWithMap, rewriteSpecifiers } from "../src/compile/specifier-rewrite";
import { canonicalSourceKeyV1, mergeSourceMapFragmentsV1 } from "../src/compile/source-map";
import { mergeImports } from "../src/compile/import-merge";
import {
  installClientTransformPort,
  structuredCloneClientTransformPort,
  type ClientTransformOp,
} from "../src/compile/client-transform-port";
import { materializeClientLinkCompositionV1 } from "../src/compile/emit-revision-core";
import {
  AUTHORED_MAP_SOURCES,
  authoredMapInput,
  emitAuthoredMapFixture,
} from "./authored-source-map-fixture";

function location(code: string, marker: string) {
  const offset = code.indexOf(marker);
  expect(offset, marker).toBeGreaterThanOrEqual(0);
  const before = code.slice(0, offset).split("\n");
  return { line: before.length, column: before.at(-1)!.length };
}

function at(code: string, map: unknown, marker: string) {
  return originalPositionFor(
    new TraceMap(map as ConstructorParameters<typeof TraceMap>[0]),
    location(code, marker),
  );
}

function mapped(source: string, sourceFileName: string) {
  const result = transformSync(source, {
    babelrc: false,
    configFile: false,
    sourceMaps: true,
    filename: "fixture.tsx",
    sourceFileName,
    parserOpts: { sourceType: "module", plugins: ["typescript", "jsx"] },
  });
  return { code: result!.code!, map: result!.map! };
}

function job(
  source: string,
  placement: "entry" | "scope" | "initializer",
): CompileDeclarationJobV1 {
  return {
    def: "src/test.tsx#View",
    source,
    placement,
    nfIdTable: [],
    authoredSites: undefined,
    authoredStatements: undefined,
    slotIds: new Set(["src/test.tsx#View"]),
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

const DESTRUCTURE = "const { _$at, _$define, _$ref, _$sites, _$import, _$namespace } = client;";

describe("declaration map preservation", () => {
  for (const placement of ["entry", "scope", "initializer"] as const) {
    it(`keeps type-stripped and length-renamed executable anchors in ${placement}`, async () => {
      const source =
        placement === "entry"
          ? "function View() { const short: number = 1; throw new Error(String(short)); }"
          : placement === "scope"
            ? "const short: number = 1; function helper(): never { throw new Error(String(short)); }"
            : `export default (client) => { ${DESTRUCTURE} const short: number = 1; _$define("src/test.tsx#View", () => { throw new Error(String(short)); }); };`;
      const input = {
        ...job(source, placement),
        fileRemap: new Map([["short", "muchLongerAllocatedName"]]),
      };
      const output = compileDeclarationJob(input);
      const original = at(output.code, output.map, "new Error");
      expect(original.source).toBe(canonicalSourceKeyV1(input.def));
      expect({ line: original.line, column: original.column }).toEqual(
        location(source, "new Error"),
      );
      const clone = await structuredCloneClientTransformPort.run("compileDeclaration", input);
      expect(clone.map).toEqual(output.map);
      expect(clone.code).toBe(output.code);
    });
  }

  it("does not collide declarations whose diagnostic filenames sanitize equally", () => {
    const first = compileDeclarationJob({
      ...job("const value = 1;", "scope"),
      def: "a/b.ts#value",
    });
    const second = compileDeclarationJob({
      ...job("const value = 2;", "scope"),
      def: "a_b.ts#value",
    });
    expect(at(first.code, first.map, "value").source).toBe(canonicalSourceKeyV1("a/b.ts#value"));
    expect(at(second.code, second.map, "value").source).toBe(canonicalSourceKeyV1("a_b.ts#value"));
    expect(canonicalSourceKeyV1("a/b.ts#value")).not.toBe(canonicalSourceKeyV1("a_b.ts#value"));
  });

  it("preserves same-line positions after an expanded shorthand binding", () => {
    const source = "const short = 1; const result = { short }; throw new Error('after');";
    const before = mapped(source, "canonical");
    const result = applyNameRemapWithMap(
      before.code,
      before.map,
      new Map([["short", "muchLongerAllocatedName"]]),
      "slot",
    );
    expect(result.code).toContain("short: muchLongerAllocatedName");
    const original = at(result.code, result.map, "new Error");
    expect({ line: original.line, column: original.column }).toEqual(location(source, "new Error"));
  });

  it("keeps dynamic argument origins and clears generated table parameters", () => {
    const source = "const load = () => import(selectTarget());";
    const before = mapped(source, "canonical");
    const rewritten = rewriteSpecifiers(before.code, new Map(), "slot", "table-id", before.map);
    const original = at(rewritten.code, rewritten.map, "selectTarget");
    expect({ line: original.line, column: original.column }).toEqual(
      location(source, "selectTarget"),
    );
    expect(at(rewritten.code, rewritten.map, "tableId").source).toBeNull();
  });

  it("adjusts maps for inserted initializer parentheses", () => {
    const source = "export default client => { throw new Error('inside'); };";
    const before = mapped(source, "canonical");
    const result = normalizeClientWrapperWithMap(before.code, before.map);
    expect(result.code).toContain("export default (client) =>");
    const original = at(result.code, result.map, "new Error");
    expect({ line: original.line, column: original.column }).toEqual(location(source, "new Error"));
  });
});

describe("module merge map preservation", () => {
  it("preserves the expression starts of live module-scope reads and writes", async () => {
    const source = `let count = 8;
export function App() {
  const read = () => count;
  const change = () => { count += 1; };
  return <main onClick={change}>{read()}</main>;
}`;
    const { emitted } = await emitAuthoredMapFixture([{ path: "src/App.tsx", source }]);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    const map = new TraceMap(JSON.parse(new TextDecoder().decode(emitted.cold.map)));
    const atOffset = (text: string, offset: number) => {
      const before = text.slice(0, offset).split("\n");
      return { line: before.length, column: before.at(-1)!.length };
    };
    const generated = [...code.matchAll(/__SCOPE[\w$]*\.count\$\w+/gu)];
    expect(generated).toHaveLength(2);
    const authored = [...source.matchAll(/\bcount\b/gu)].slice(1);
    expect(generated.map((match) => originalPositionFor(map, atOffset(code, match.index)))).toEqual(
      authored.map((match) => expect.objectContaining(atOffset(source, match.index))),
    );
  });

  it("keeps duplicate array, object and call spread starts distinct", async () => {
    const source = `function consume(value) { return value; }
function expand(values) {
  const packed = [0, ...values, ...values];
  const merged = {...values, ...values};
  consume(...values, ...values);
  consume?.(...values, ...values);
  return packed;
}
export function App() { expand([1]); return <main />; }`;
    const { emitted } = await emitAuthoredMapFixture([{ path: "src/App.tsx", source }]);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    const map = new TraceMap(JSON.parse(new TextDecoder().decode(emitted.cold.map)));
    const positions = (text: string) =>
      [...text.matchAll(/\.\.\.values/gu)].map((match) => {
        const before = text.slice(0, match.index).split("\n");
        return { line: before.length, column: before.at(-1)!.length };
      });
    expect(positions(code)).toHaveLength(8);
    expect(positions(code).map((position) => originalPositionFor(map, position))).toEqual(
      positions(source).map((position) => expect.objectContaining(position)),
    );
  });

  it("leaves injected component preludes and signal wrappers unmapped while preserving authored children", async () => {
    const source = `import { createSignal, Show } from "solid-js";
const start = 5;
let other = 8;
export function App() {
  const [value, setValue] = createSignal(start);
  throw new Error('retained-origin');
  return <main><Show when={value()}><span>{other}</span></Show></main>;
}`;
    const { emitted } = await emitAuthoredMapFixture([{ path: "src/App.tsx", source }]);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    const map = JSON.parse(new TextDecoder().decode(emitted.cold.map));
    for (const marker of ["_$at(", "_$ref(", "_$origin("]) {
      expect(at(code, map, marker).source, marker).toBeNull();
    }
    for (const marker of ["createSignal(", "new Error(", "value()", "other$", "5;"]) {
      const original = at(code, map, marker);
      const authoredMarker = marker === "other$" ? "let other" : marker === "5;" ? "5;" : marker;
      expect({ line: original.line, column: original.column }, marker).toEqual(
        location(source, authoredMarker),
      );
      expect(original.source).toContain("/src/App.tsx");
    }
    expect(emitted.cold.sourceMapWarnings).toEqual([]);
  });

  it("binds retained compiler owners to a source-only successor without transform or scan jobs", async () => {
    const before = await emitAuthoredMapFixture();
    const originalBytes = Uint8Array.from(before.emitted.cold.bytes);
    const changedSources = AUTHORED_MAP_SOURCES.map((source) => ({
      ...source,
      source: source.source.replace("// exact Card source", "// changed formatting snapshot\r\n"),
    }));
    const successor = await authoredMapInput(changedSources);
    expect(successor.sourceOrigins?.size).toBeGreaterThan(0);
    const jobs: ClientTransformOp[] = [];
    const restore = installClientTransformPort({
      run(op, input) {
        jobs.push(op);
        return structuredCloneClientTransformPort.run(op, input);
      },
    });
    let linked;
    try {
      linked = await materializeClientLinkCompositionV1({
        authoredSourceMaps: true,
        owners: before.emitted.linkOwners,
        entry: successor.entry,
        libraryUrl: before.emitted.library.url,
        sourceOrigins: successor.sourceOrigins,
        projectId: successor.projectId,
      });
    } finally {
      restore();
    }
    expect(jobs).toEqual([]);
    expect(linked.module.sourceMapWarnings).toEqual([]);
    expect(linked.module.hash).not.toBe(before.emitted.cold.hash);
    expect(before.emitted.cold.bytes).toEqual(originalBytes);
    const sources = linked.module.debugArtifacts!.filter((artifact) => artifact.kind === "source");
    expect(
      sources.some((artifact) =>
        new TextDecoder().decode(artifact.bytes).includes("changed formatting snapshot"),
      ),
    ).toBe(true);
    const coldSuccessor = await emitAuthoredMapFixture(changedSources);
    expect(linked.module.hash).toBe(coldSuccessor.emitted.cold.hash);
    expect([...linked.deltas].map(([slot, module]) => [slot, module.hash])).toEqual(
      [...coldSuccessor.materialized.deltas].map(([slot, module]) => [slot, module.hash]),
    );
  });

  it("omits final-link allocation maps while preserving collision-renamed executable text", async () => {
    const first = mapped(
      `const repeated = 1; export default client => { ${DESTRUCTURE} console.log(repeated); };`,
      "first",
    );
    const second = mapped(
      `const repeated = 2; export default client => { ${DESTRUCTURE} console.error(repeated); };`,
      "second",
    );
    const enabled = await mergeImports([first.code, second.code], undefined, {
      maps: [first.map, second.map],
    });
    const disabled = await mergeImports([first.code, second.code], undefined, {
      maps: [first.map, second.map],
      sourceMaps: false,
    });
    expect(disabled.code).toBe(enabled.code);
    expect(disabled.placements).toEqual(enabled.placements);
    expect(disabled.allocated.map((chunk) => chunk.code)).toEqual(
      enabled.allocated.map((chunk) => chunk.code),
    );
    expect(disabled.allocated.every((chunk) => chunk.map === null)).toBe(true);
    expect(disabled.code).toContain("console.error(_$repeated)");
    expect(disabled.code).not.toContain("export default client =>");
    const final = mergeSourceMapFragmentsV1(
      enabled.code,
      enabled.allocated.map((chunk, chunkIndex) => ({
        ...chunk,
        placements: enabled.placements.filter((placement) => placement.chunkIndex === chunkIndex),
      })),
    );
    expect(at(enabled.code, final, "console.log").source).toBe("first");
    expect(at(enabled.code, final, "console.error").source).toBe("second");
    expect(at(enabled.code, final, "function _$register").source).toBeNull();
  });
});
