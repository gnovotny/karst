import * as hashing from "@karst/crypto";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  normalizeProjectModules,
  printTopLevelDeclWithSites,
  type NormProject,
} from "@karst/nf-transform";
import { exactStartNfIdLookup, type SlotId } from "@karst/atlas";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  ClientAmbiguousClientEntryError,
  ClientCompileError,
  ClientDuplicateBindingError,
  ClientHeldExportError,
  ClientMissingClientEntryError,
  ClientUnboundTagError,
  clientInputForRevision,
  type EmitRevisionInput,
} from "../src";
import {
  createClientTransformIdleScansV1,
  decodeClientTransformChunkScanV1,
  decodeClientTransformReply,
  encodeClientTransformError,
  encodeClientTransformRequest,
  handleClientTransformRequest,
  clientTransformPort,
  installClientTransformPort,
  structuredCloneClientTransformPort,
  type ClientTransformPort,
} from "../src/compile/client-transform-port";
import {
  nfIdLookupOfTable,
  nfIdTableOf,
  warmDeclarationCompilers,
} from "../src/compile/declaration-job";
import type { EmittedModule } from "../src/compile/contracts";
import {
  acceptClientLinkedModuleV1,
  clientCompiledOwnerCompileUnitV1,
  clientLinkScanCompileUnitV1,
  compileRevisionChunks,
  emitCompiledChunks,
  emitRevision,
  materializeClientLinkCompositionV1,
  retainedClientLinkMaterializationV1,
  type CompiledRevisionChunks,
} from "../src/compile/emit-revision-core";
import {
  clientChunkScanSessionV1,
  mergeImports,
  createIdleChunkScanReceiverV1,
  promoteClientChunkScansV1,
  resetChunkScanCachesForTests,
} from "../src/compile/import-merge";
import {
  checkMergedModuleJob,
  checkProjectedModuleJob,
  chunkIdentifiersJob,
  chunkOccupancyJob,
  chunkPartsJob,
  chunkScanJob,
  type ChunkScanV1,
} from "../src/compile/merge-job";
import {
  ClientAnalysisRestoreRejectedError,
  clientChunkRenameKeyV1,
  clientChunkScanKeyV1,
  restoredClientChunkScanV1,
  clientCompileJobKeyV1,
  encodeClientCompileUnitV1,
  encodeClientChunkScanUnitV1,
  restoreClientCompileJobsV1,
} from "../src/compile/compile-job-restore";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const LIBRARY: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  url: "/__karst/client-library.js",
  map: new Uint8Array(),
});
const refuseEcosystem = async (): Promise<EmittedModule> => {
  throw new Error("unexpected ecosystem request");
};
const NO_NF_IDS = nfIdLookupOfTable([]);

type Files = ReadonlyArray<{ readonly path: string; readonly source: string }>;

async function projectOf(files: Files): Promise<NormProject> {
  return normalizeProjectModules([...files], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
}

async function revisionOf(files: Files): Promise<{
  project: NormProject;
  input: EmitRevisionInput;
  authoredSiteRoster: ReturnType<typeof deriveAuthenticatedAuthoredSiteRoster>;
}> {
  const project = await projectOf(files);
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "client-transform-port-test",
      walEpoch: "client-transform-port-test-v1",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  return {
    project,
    authoredSiteRoster,
    input: clientInputForRevision({
      routing: undefined,
      project,
      projectId: "port",
      authoredSiteRoster,
    }),
  };
}

/**
 * `input` with the tag `<from />` of `slot` spelled `to`, a name nothing binds. Equal lengths keep
 * every position, so the element still meets its roster row and fails only at tag resolution.
 */
function unboundTag(
  input: EmitRevisionInput,
  slot: string,
  from: string,
  to: string,
): EmitRevisionInput {
  if (from.length !== to.length) throw new Error("unboundTag keeps source positions");
  return {
    ...input,
    declarations: input.declarations.map((row) => {
      if (row.def !== slot) return row;
      if (!row.source.includes(`<${from} />`)) throw new Error(`${slot} has no <${from} />`);
      return { ...row, source: row.source.replace(`<${from} />`, `<${to} />`) };
    }),
  };
}

function handBuilt(
  declarations: EmitRevisionInput["declarations"],
  over: Partial<EmitRevisionInput> = {},
) {
  return {
    projectId: "port",
    declarations,
    entry: declarations[0]!.def,
    foreignSpecifiers: ["solid-js"],
    ...over,
  } satisfies EmitRevisionInput;
}

type Settled =
  | { readonly ok: true; readonly value: CompiledRevisionChunks }
  | { readonly ok: false; readonly error: unknown };

async function settle(input: EmitRevisionInput): Promise<Settled> {
  try {
    return {
      ok: true,
      value: await compileRevisionChunks(input, LIBRARY, refuseEcosystem),
    };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Compile once on the in-process port and once across the structured-clone boundary. */
async function bothPorts(input: EmitRevisionInput) {
  // Each port starts from empty caches, so it runs every job instead of reading the other's output.
  resetChunkScanCachesForTests();
  const inProcess = await settle(input);
  resetChunkScanCachesForTests();
  const restore = installClientTransformPort(structuredCloneClientTransformPort);
  try {
    return { inProcess, cloned: await settle(input) };
  } finally {
    restore();
  }
}

/** Every object's path and frozen bit, walked as a tree. */
function frozenShape(value: unknown, path = "$", out: string[] = []): string[] {
  if (value === null || typeof value !== "object") return out;
  out.push(`${path}:${Object.isFrozen(value) ? "frozen" : "open"}`);
  if (value instanceof Map) {
    for (const [key, item] of value) frozenShape(item, `${path}.get(${String(key)})`, out);
  } else if (!ArrayBuffer.isView(value)) {
    for (const [key, item] of Object.entries(value)) frozenShape(item, `${path}.${key}`, out);
  }
  return out;
}

function compiledView(compiled: CompiledRevisionChunks) {
  return {
    chunks: compiled.chunks,
    sites: [...compiled.sites],
    siteObservations: [...compiled.siteObservations],
  };
}

function errorView(error: unknown) {
  expect(error).toBeInstanceOf(Error);
  const e = error as Error & Partial<ClientCompileError> & { cause?: unknown };
  return {
    constructor: e.constructor,
    name: e.name,
    message: e.message,
    code: e.code,
    fault: e.fault,
    slot: e.slot,
    phase: e.phase,
    params: e.params,
    repair: e.repair,
    cause: e.cause instanceof Error ? { name: e.cause.name, message: e.cause.message } : e.cause,
  };
}

async function expectSameSuccess(input: EmitRevisionInput) {
  const { inProcess, cloned } = await bothPorts(input);
  if (!inProcess.ok) throw inProcess.error;
  if (!cloned.ok) throw cloned.error;
  const expected = compiledView(inProcess.value);
  const actual = compiledView(cloned.value);
  expect(actual).toStrictEqual(expected);
  expect(frozenShape(actual)).toEqual(frozenShape(expected));
  return inProcess.value;
}

async function expectSameFailure(input: EmitRevisionInput) {
  const { inProcess, cloned } = await bothPorts(input);
  expect(inProcess.ok).toBe(false);
  expect(cloned.ok).toBe(false);
  const expected = errorView((inProcess as { error: unknown }).error);
  expect(errorView((cloned as { error: unknown }).error)).toStrictEqual(expected);
  return (inProcess as { error: unknown }).error;
}

const COMPONENT_FILES: Files = [
  {
    path: "app/button.tsx",
    source: `export function Button(props: { label: string }) {
  return <button class="b">{props.label}</button>;
}
`,
  },
  {
    path: "app/panel.tsx",
    source: `import { Button } from "./button";
export function Panel(props: { title: string }) {
  return <section><h2>{props.title}</h2><Button label="go" /></section>;
}
`,
  },
  {
    path: "app/main.tsx",
    source: `import { For, Show, createSignal } from "solid-js";
import { Panel } from "./panel";
const LABEL = "items";
let clicks = 0;
function title(value: string) { return value.toUpperCase(); }
export function App(props: {}) {
  const [items] = createSignal(["a", "b"]);
  return <main>
    <Show when={items().length > 0} fallback={<p>none</p>}>
      <Panel title={title(LABEL)} />
    </Show>
    <For each={items()}>{(item) => <Panel title={item + clicks} />}</For>
  </main>;
}
`,
  },
];

describe("client transform port equivalence", () => {
  it("warms the declaration compilers a pool worker runs before its first job", () => {
    // A worker runs this before `ready`; options its compilers refuse would surface here.
    expect(() => warmDeclarationCompilers()).not.toThrow();
  });

  it("compiles entry, module-scope, and scope declarations identically across the clone boundary", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    expect(input.declarations.some((decl) => decl.def.endsWith("#<module-scope>"))).toBe(true);
    expect(
      input.declarations.some(
        (decl) => decl.placement === "scope" || decl.placement === "initializer",
      ),
    ).toBe(true);
    expect(input.declarations.every((decl) => nfIdTableOf(decl.nfIdOf) !== undefined)).toBe(true);
    const compiled = await expectSameSuccess(input);
    expect([...compiled.sites.keys()]).toContain("app/main.tsx#App");
    expect(compiled.chunks.some((chunk) => chunk.authoredSiteBindings.length > 0)).toBe(true);
    expect(compiled.chunks.some((chunk) => (chunk.siteTree?.length ?? 0) > 0)).toBe(true);
  }, 60_000);

  it("keeps renamed file remaps and a non-referenced dropped name identical", async () => {
    const { input } = await revisionOf([
      {
        path: "app/f16124.tsx",
        source: `const foo = "A-foo";
export function N16124(props: {}) { return <div>{foo}</div>; }
`,
      },
      {
        path: "app/f21501.tsx",
        source: `const foo = "B-foo";
export function N21501(props: {}) { return <div>{foo}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { N16124 } from "./f16124";
import { N21501 } from "./f21501";
export function App(props: {}) { return <div><N16124 /><N21501 /></div>; }
`,
      },
    ]);
    const remapA = input.fileRemaps?.get("app/f16124.tsx")?.get("foo");
    const remapB = input.fileRemaps?.get("app/f21501.tsx")?.get("foo");
    expect(remapA).toBeDefined();
    expect(remapA).not.toBe(remapB);
    expect(input.wrapRemaps?.size ?? 0).toBeGreaterThan(0);
    await expectSameSuccess({
      ...input,
      droppedNames: [...(input.droppedNames ?? []), { name: "UNUSED_NAME", from: "app/main.tsx" }],
    });
  }, 60_000);

  it("rebuilds a user-fault unbound tag with its class and repair", async () => {
    const { input } = await revisionOf([
      {
        path: "app/main.tsx",
        source: `function Box(props: {}) { return <i>box</i>; }
export function App(props: {}) { return <div><Box /></div>; }
`,
      },
    ]);
    const error = await expectSameFailure(unboundTag(input, "app/main.tsx#App", "Box", "Tag"));
    expect(error, (error as Error).message).toBeInstanceOf(ClientUnboundTagError);
    expect(error).toMatchObject({
      fault: "user",
      repair: { id: "bind-or-import-component", params: { tag: "Tag" } },
    });
  });

  it("rebuilds system faults, including a dropped-name refusal and a parse cause", async () => {
    const dropped = await expectSameFailure(
      handBuilt(
        [
          {
            def: "app/main.tsx#TaskList",
            source: "function TaskList() { return <div>{ITEMS[0]}</div>; }\n",
            nfIdOf: NO_NF_IDS,
          },
        ],
        { droppedNames: [{ name: "ITEMS", from: "app/main.tsx" }] },
      ),
    );
    expect(dropped).toMatchObject({
      code: "KST_CLIENT_COMPILE_FAILED",
      fault: "system",
      phase: "closure",
    });
    const parse = await expectSameFailure(
      handBuilt([
        {
          def: "app/main.tsx#App",
          source: "export function App() { return 1; }\n",
          nfIdOf: NO_NF_IDS,
        },
        { def: "app/main.tsx#bad", source: "const = 1;\n", nfIdOf: NO_NF_IDS, placement: "scope" },
      ]),
    );
    expect(parse).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED", phase: "transform" });
    expect((parse as Error).cause).toBeInstanceOf(Error);
    const specifier = await expectSameFailure(
      handBuilt([
        {
          def: "app/main.tsx#App",
          source: `import pad from "left-pad";
export function App() { return pad; }
`,
          nfIdOf: NO_NF_IDS,
        },
      ]),
    );
    expect(specifier).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED", phase: "specifier" });
  });

  it("throws the first failure in declaration order", async () => {
    const error = await expectSameFailure(
      handBuilt([
        {
          def: "app/main.tsx#App",
          source: "export function App() { return 1; }\n",
          nfIdOf: NO_NF_IDS,
        },
        {
          def: "app/main.tsx#first",
          source: "const = 1;\n",
          nfIdOf: NO_NF_IDS,
          placement: "scope",
        },
        {
          def: "app/main.tsx#x",
          source: "let x = 1;\nlet x = 2;\n",
          nfIdOf: NO_NF_IDS,
          placement: "scope",
        },
      ]),
    );
    expect(error).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED", slot: "app/main.tsx#first" });
  });
});

// The projected UI island module's import check (`browser-closure.unused-import`): an import that
// binds nothing, or a name the module never reads, means the projection kept an unselected
// declaration's import. The check reads scope bindings, so a name read only where a local shadows
// it is still unused.
describe("projected island module check", () => {
  const check = (code: string) => checkProjectedModuleJob({ code }).kind;

  it("passes a module whose every import is read", () => {
    expect(
      check(
        'import { a, b as c } from "x";\nimport d from "y";\nexport function f() { return [a, c, d]; }\n',
      ),
    ).toBe("checked");
    expect(
      check('import { For } from "solid-js";\nexport const v = <For each={[]}>{() => 1}</For>;\n'),
    ).toBe("checked");
  });

  it("refuses an unread, a side-effect-only and a shadowed import", () => {
    expect(check('import { a, b } from "x";\nexport const v = a;\n')).toBe("unused-import");
    expect(check('import "server-only";\nexport const v = 1;\n')).toBe("unused-import");
    expect(check('import { a } from "x";\nexport function f(a: number) { return a; }\n')).toBe(
      "unused-import",
    );
  });

  it("answers the same across the clone boundary", async () => {
    const restore = installClientTransformPort(structuredCloneClientTransformPort);
    try {
      await expect(
        clientTransformPort().run("checkProjectedModule", {
          code: 'import { a } from "x";\nexport const v = 1;\n',
        }),
      ).resolves.toEqual({ kind: "unused-import" });
    } finally {
      restore();
    }
  });
});

// The merged-module check with a publication trailer: one parse of the linked text serves every
// check, and each verdict is the one the separate parses of the module and the linked text give.
describe("merged module check", () => {
  const TRAILER = "export const _$pub = Object.freeze({ revision: 2 });\n";
  const run = (
    code: string,
    trailer: string | null,
    rest: Partial<Parameters<typeof checkMergedModuleJob>[0]> = {},
  ) => {
    let parses = 0;
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "client-compiler.merged-module-check.parse") parses += amount;
      },
      span: () => {},
      mark: () => {},
    };
    try {
      const value = checkMergedModuleJob({
        code,
        trailer,
        census: false,
        slot: "app/main.tsx#App",
        droppedNames: [],
        foreignNames: [],
        ...rest,
      });
      return { value, parses };
    } catch (error) {
      return { error: error as Error, parses };
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  };

  it("parses a module with a trailer once", () => {
    expect(run('import { a } from "x";\nexport const v = a;\n', TRAILER)).toEqual({
      value: { kind: "checked" },
      parses: 1,
    });
    expect(run('import { a } from "x";\nexport const v = a;\n', null).parses).toBe(1);
    expect(run('import { a } from "x";\nexport const v = a;\n', "").parses).toBe(1);
  });

  it("takes the census, duplicate var and foreign names from the module alone", () => {
    // The trailer reads the import, yet the module alone never does.
    expect(
      run('import { Object } from "x";\nexport const v = 1;\n', TRAILER, { census: true }),
    ).toEqual({ value: { kind: "unreferenced", locals: ["Object"] }, parses: 1 });
    expect(run("var x = 1;\nvar x = 2;\n", TRAILER).error?.message).toMatch(
      /duplicate var "x" would last-win/,
    );
    // A foreign name the module reads stays free although the trailer reads it too.
    const foreign = run("export const v = 1;\n", "export const w = Shared;\n", {
      foreignNames: ["Shared"],
    });
    expect(foreign).toEqual({ value: { kind: "checked" }, parses: 1 });
    expect(
      run("export const v = Shared;\n", TRAILER, { foreignNames: ["Shared"] }).error?.message,
    ).toMatch(/"Shared", bound by another declaration's chunk/);
  });

  it("checks dropped names on the linked text", () => {
    const dropped = run("export const v = 1;\n", "export const w = ITEMS;\n", {
      droppedNames: [{ name: "ITEMS", from: "app/main.tsx" }],
    });
    expect(dropped.error).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED", phase: "closure" });
    expect(dropped.parses).toBe(1);
  });

  it("parses the module and the linked text apart when the trailer names what the module spells", () => {
    // A trailer binding the module reads: the module alone leaves it free.
    const read = run("export const v = _$pub;\n", TRAILER, { foreignNames: ["_$pub"] });
    expect(read.error?.message).toMatch(/"_\$pub", bound by another declaration's chunk/);
    expect(read.parses).toBe(2);
    // A trailer redeclaring a module binding: the linked text does not parse.
    const twice = run("export const _$pub = 1;\n", TRAILER);
    expect(twice.error).toMatchObject({ slot: "app/main.tsx#App", phase: "imports" });
    expect(twice.parses).toBe(2);
    // A module that does not parse alone fails as the module, before the linked text.
    const open = run("export const v = 1;\n/* open\n", TRAILER);
    expect(open.error?.message).toMatch(/mergeImports: merged module does not parse/);
    expect(open.parses).toBe(2);
  });

  it.each([
    "if (true) { var Shared = 1; }\n",
    "for (var Shared = 0; Shared < 1; Shared++);\n",
    "outer: { var Shared = 1; }\n",
    "try { var Shared = 1; } catch {}\n",
  ])("parses the module alone when the trailer can hoist a nested var: %s", (trailer) => {
    // The trailer's hoisted `var` would bind the module's free foreign name in the linked tree.
    const nested = run("export const v = Shared;\n", trailer, { foreignNames: ["Shared"] });
    expect(nested.error).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED" });
    expect(nested.error?.message).toMatch(/"Shared", bound by another declaration's chunk/);
    expect(nested.parses).toBe(2);
  });
});

describe("client transform codec", () => {
  const expectBoundaryFault = (run: () => unknown, message: RegExp) => {
    let caught: unknown;
    try {
      run();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    expect(caught).toMatchObject({
      code: "KST_CLIENT_COMPILE_FAILED",
      fault: "system",
      repair: { id: "report-system-fault" },
    });
    expect((caught as Error).message).toMatch(message);
  };

  it("decodes a malformed reply to a coded system fault, never a partial result", () => {
    expectBoundaryFault(() => decodeClientTransformReply(undefined), /reply is malformed/);
    expectBoundaryFault(() => decodeClientTransformReply({ ok: "yes" }), /reply is malformed/);
    expectBoundaryFault(
      () => decodeClientTransformReply({ ok: true, output: {}, frozen: [] }),
      /no known op/,
    );
    expectBoundaryFault(
      () => decodeClientTransformReply({ ok: true, op: "nope", output: {}, frozen: [] }),
      /no known op/,
    );
    expectBoundaryFault(
      () => decodeClientTransformReply({ ok: true, op: "checkMergedModule", frozen: [] }),
      /no output/,
    );
    expectBoundaryFault(
      () =>
        decodeClientTransformReply({
          ok: true,
          op: "checkMergedModule",
          output: { a: {} },
          frozen: [7],
        }),
      /frozen-object indexes/,
    );
    expectBoundaryFault(
      () =>
        decodeClientTransformReply(
          { ok: true, op: "checkMergedModule", output: { kind: "checked" }, frozen: [] },
          "chunkParts",
        ),
      /reply for checkMergedModule answers a chunkParts request/,
    );
    expectBoundaryFault(
      () =>
        decodeClientTransformReply({
          ok: false,
          error: { class: "Nope", name: "X", message: "y" },
        }),
      /coded error reply is malformed|names no known class/,
    );
  });

  it("refuses every op's output when its shape is wrong", () => {
    const observation = { source: "", siteTree: [] };
    const parts = { imports: [], scopeSlices: [], body: undefined, events: [] };
    const occupancy = {
      moduleTop: [],
      wrapTop: [],
      moduleAll: new Set(["a"]),
      wrapAll: new Set<string>(),
    };
    const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        { code: 1, map: null, specifiers: [], environmentNames: [], observation },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: {},
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        { code: "x", map: "m", specifiers: [], environmentNames: [], observation },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: ["a"],
          slotReads: ["sapp/a.tsx#A"],
          environmentNames: ["PUBLIC_A"],
          facts: undefined,
          observation,
        },
        { code: "x", map: null, specifiers: "a", environmentNames: [], observation },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        { code: "x", map: null, specifiers: [], facts: undefined, observation },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        {
          code: "x",
          map: null,
          specifiers: [],
          environmentNames: [],
          observation,
          facts: { sites: {}, signalOriginTags: 0 },
        },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        {
          code: "x",
          map: null,
          specifiers: [],
          environmentNames: [],
          observation: { source: "", siteTree: "no" },
        },
      ],
      [
        "compileDeclaration",
        {
          code: "x",
          map: null,
          specifiers: [],
          slotReads: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
        {
          code: "x",
          map: null,
          specifiers: [],
          environmentNames: [],
          facts: undefined,
          observation,
        },
      ],
      ["chunkParts", parts, { ...parts, events: [1] }],
      ["chunkOccupancy", occupancy, { ...occupancy, moduleAll: ["a"] }],
      ["chunkIdentifiers", new Set(["a"]), ["a"]],
      [
        "checkMergedModule",
        { kind: "unreferenced", locals: ["a"] },
        { kind: "unreferenced", locals: "a" },
      ],
      ["checkMergedModule", { kind: "checked" }, { kind: "partial" }],
      ["checkProjectedModule", { kind: "unused-import" }, { kind: "unused" }],
    ];
    // Freeze the valid shapes as their jobs do, so only the shape decides.
    const frozenGraph = (value: unknown): number[] => {
      const out: number[] = [];
      let index = 0;
      const walk = (item: unknown): void => {
        if (item === null || typeof item !== "object") return;
        if (!(item instanceof Set) && !(item instanceof Map)) out.push(index);
        index += 1;
        if (item instanceof Set) return;
        for (const child of Object.values(item)) walk(child);
      };
      walk(value);
      return out;
    };
    for (const [op, valid, invalid] of cases) {
      expect(
        decodeClientTransformReply(
          structuredClone({ ok: true, op, output: valid, frozen: frozenGraph(valid) }),
        ),
      ).toBeDefined();
      expectBoundaryFault(
        () =>
          decodeClientTransformReply(
            structuredClone({ ok: true, op, output: invalid, frozen: [] }),
          ),
        new RegExp(`${op} reply has an unexpected output shape`),
      );
    }
  });

  it("answers an unknown op with a coded system fault", () => {
    const reply = structuredClone(
      handleClientTransformRequest({ op: "nope", input: null, frozen: [] }),
    );
    expect(reply.ok).toBe(false);
    expectBoundaryFault(
      () => decodeClientTransformReply(reply),
      /unknown client transform op "nope"/,
    );
  });

  it("refuses a job whose nfId lookup is a function instead of dropping it", async () => {
    const restore = installClientTransformPort(structuredCloneClientTransformPort);
    try {
      const failure = await compileRevisionChunks(
        handBuilt([
          {
            def: "app/main.tsx#App",
            source: "export function App() { return 1; }\n",
            nfIdOf: () => undefined,
          },
        ]),
        LIBRARY,
        refuseEcosystem,
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ClientCompileError);
      expect(failure).toMatchObject({ code: "KST_CLIENT_COMPILE_FAILED", fault: "system" });
      expect((failure as Error).message).toMatch(
        /not structured-clone data at <root>\.nfIdTable: function/,
      );
    } finally {
      restore();
    }
  });

  it("rebuilds each coded class with the same fields and cause", () => {
    for (const original of [
      new ClientDuplicateBindingError("app/main.tsx", "x"),
      new ClientUnboundTagError("app/main.tsx#App", "Tag"),
      new ClientHeldExportError("app/main.tsx#App" as SlotId, "held", "unused", ["count"]),
      new ClientCompileError("app/main.tsx#a", "jsx", "bad", new SyntaxError("inner")),
    ]) {
      let rebuilt: unknown;
      try {
        decodeClientTransformReply(
          structuredClone({ ok: false, error: encodeClientTransformError(original) }),
        );
      } catch (error) {
        rebuilt = error;
      }
      expect(errorView(rebuilt)).toStrictEqual(errorView(original));
    }
  });

  it("carries a ClientCompileError subclass it cannot rebuild as a boundary fault naming it", () => {
    for (const original of [
      new ClientMissingClientEntryError(),
      new ClientAmbiguousClientEntryError(["a", "b"], 2, "src/App.tsx"),
      new (class ProbeCompileError extends ClientCompileError {})("app/x.tsx#X", "jsx", "probe"),
    ]) {
      const reply = structuredClone({ ok: false, error: encodeClientTransformError(original) });
      expectBoundaryFault(
        () => decodeClientTransformReply(reply),
        new RegExp(`cannot carry ${original.constructor.name} \\(${original.code}\\)`),
      );
    }
  });

  it("rebuilds a generic error by name and message", () => {
    let caught: unknown;
    try {
      decodeClientTransformReply({
        ok: false,
        error: { class: "Error", name: "TypeError", message: "boom" },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(ClientCompileError);
    expect(caught).toMatchObject({ name: "TypeError", message: "boom" });
  });
});

describe("nfId table", () => {
  it("answers every position exactly as the printer's exact-start lookup, import offset included", async () => {
    const { project, input } = await revisionOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function Counter(props: {}) {
  const [count] = createSignal(0);
  return <div class="c"><span>{count()}</span><b>{props.x}</b></div>;
}
`,
      },
    ]);
    const decl = input.declarations.find((row) => row.def === "app/main.tsx#Counter")!;
    const node = project.files[0]!.nf.children.find((child) => child.atoms[0] === "Counter")!;
    const printed = printTopLevelDeclWithSites(node, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(decl.source.endsWith(printed.text)).toBe(true);
    const lineOffset =
      decl.source.slice(0, decl.source.length - printed.text.length).split("\n").length - 1;
    expect(lineOffset).toBeGreaterThan(0);
    const table = nfIdTableOf(decl.nfIdOf)!;
    expect(table).toHaveLength(printed.nfIdRecords.length);
    const worker = exactStartNfIdLookup(structuredClone(table));
    const lines = decl.source.split("\n");
    let hits = 0;
    for (let line = 0; line <= lines.length + 1; line += 1) {
      for (let column = 0; column <= (lines[line - 1]?.length ?? 0) + 2; column += 1) {
        const record =
          line <= lineOffset ? undefined : printed.nfIdRecordAt(line - lineOffset, column);
        const expected =
          record === undefined
            ? undefined
            : { ...record, startLine: record.startLine + lineOffset };
        expect(decl.nfIdOf(line, column)).toEqual(expected);
        expect(worker(line, column)).toEqual(expected);
        if (expected !== undefined) hits += 1;
      }
    }
    expect(hits).toBe(table.length);
  }, 60_000);
});

/** Crosses the clone boundary and records each op it runs. */
function countingClonePort(): { readonly port: ClientTransformPort; readonly ops: string[] } {
  const ops: string[] = [];
  return {
    ops,
    port: {
      run(op, input) {
        ops.push(op);
        return structuredCloneClientTransformPort.run(op, input);
      },
    },
  };
}

type SettledRun<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

async function settleRun<T>(run: () => Promise<T>): Promise<SettledRun<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Run on cold chunk-scan caches in process, then cold across the clone boundary. */
async function linkBothPorts<T>(run: () => Promise<T>) {
  resetChunkScanCachesForTests();
  const inProcess = await settleRun(run);
  resetChunkScanCachesForTests();
  const counting = countingClonePort();
  const restore = installClientTransformPort(counting.port);
  try {
    return { inProcess, cloned: await settleRun(run), ops: counting.ops };
  } finally {
    restore();
  }
}

async function expectSameLink<T>(run: () => Promise<T>) {
  const { inProcess, cloned, ops } = await linkBothPorts(run);
  if (!inProcess.ok) throw inProcess.error;
  if (!cloned.ok) throw cloned.error;
  expect(cloned.value).toStrictEqual(inProcess.value);
  return { value: inProcess.value, ops };
}

async function expectSameLinkFailure(run: () => Promise<unknown>) {
  const { inProcess, cloned, ops } = await linkBothPorts(run);
  expect(inProcess.ok).toBe(false);
  expect(cloned.ok).toBe(false);
  const expected = errorView((inProcess as { error: unknown }).error);
  expect(errorView((cloned as { error: unknown }).error)).toStrictEqual(expected);
  return { error: (inProcess as { error: unknown }).error, ops };
}

const LINK_WRAP = `export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
};
`;

async function compiledChunksOf(input: EmitRevisionInput) {
  return (await compileRevisionChunks(input, LIBRARY, refuseEcosystem)).chunks;
}

describe("link path across the clone boundary", () => {
  it("materializes the module, maps and deltas identically", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const { value, ops } = await expectSameLink(async () => {
      const emitted = await emitRevision(input, LIBRARY, refuseEcosystem);
      const linked = await materializeClientLinkCompositionV1({
        owners: emitted.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      return {
        cold: emitted.cold,
        module: linked.module,
        deltas: [...linked.deltas],
      };
    });
    expect(value.module).toStrictEqual(value.cold);
    expect(value.deltas.length).toBeGreaterThan(1);
    for (const op of ["chunkScan", "checkMergedModule"]) {
      expect(ops).toContain(op);
    }
  }, 60_000);

  it("scans a chunk once with the results of its three separate scans", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const emitted = await emitRevision(input, LIBRARY, refuseEcosystem);
    const texts: string[] = [];
    resetChunkScanCachesForTests();
    const restore = installClientTransformPort({
      run(op, value) {
        if (op === "chunkScan") texts.push((value as { code: string }).code);
        return structuredCloneClientTransformPort.run(op, value);
      },
    });
    try {
      await materializeClientLinkCompositionV1({
        owners: emitted.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
    } finally {
      restore();
    }
    expect(texts.length).toBeGreaterThan(1);
    texts.push(`const foo = 1;\nfor (const _$foo of ["L1"]) { void _$foo; }\n${LINK_WRAP}`);
    for (const code of texts) {
      const job = { code, filename: "chunk-0.js" };
      expect(chunkScanJob(job)).toStrictEqual({
        occupancy: chunkOccupancyJob(job),
        parts: chunkPartsJob(job),
        identifiers: chunkIdentifiersJob(job),
      });
    }
    expect(chunkScanJob({ code: "const = ;\n", filename: "chunk-0.js" })).toStrictEqual({
      occupancy: null,
      parts: null,
      identifiers: null,
    });
  }, 60_000);

  it("allocates renamed chunks identically in either chunk order", async () => {
    const chunkA = `const foo$0a67e8dc = "A-foo";\n${LINK_WRAP}`;
    const chunkB = `const foo$0a67e8dc = "B-foo";\nfor (const _$foo$0a67e8dc of ["L1"]) { void _$foo$0a67e8dc; }\n${LINK_WRAP}`;
    const { value } = await expectSameLink(async () => [
      await mergeImports([chunkA, chunkB]),
      await mergeImports([chunkB, chunkA]),
    ]);
    expect(value[0]!.code).toContain(`const _$foo$0a67e8dc2 = "B-foo"`);
  });

  it("keeps a chunk's rename rewrite while it is allocated the same names", async () => {
    resetChunkScanCachesForTests();
    const counts = new Map<string, number>();
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, value = 1) => {
        counts.set(name, (counts.get(name) ?? 0) + value);
      },
      span: () => {},
      mark: () => {},
    };
    const renames = () => [
      counts.get("client-executor.merge-rename.applied") ?? 0,
      counts.get("client-executor.merge-rename.reused") ?? 0,
    ];
    try {
      const chunkA = `const foo$0a67e8dc = "A-foo";\n${LINK_WRAP}`;
      const chunkB = `const foo$0a67e8dc = "B-foo";\n${LINK_WRAP}`;
      const first = await mergeImports([chunkA, chunkB], undefined, { sourceMaps: false });
      expect(first.code).toContain(`const _$foo$0a67e8dc = "B-foo"`);
      expect(renames()).toEqual([1, 0]);
      expect((await mergeImports([chunkA, chunkB], undefined, { sourceMaps: false })).code).toBe(
        first.code,
      );
      expect(renames()).toEqual([1, 1]);
      // A chunk before it now holds the name it was given, so it is rewritten to another.
      const taken = `const foo$0a67e8dc = "A-foo";\nconst _$foo$0a67e8dc = "A-taken";\n${LINK_WRAP}`;
      const moved = await mergeImports([taken, chunkB], undefined, { sourceMaps: false });
      expect(moved.code).toContain(`const _$foo$0a67e8dc2 = "B-foo"`);
      expect(renames()).toEqual([2, 1]);
      // A rewrite that carries a source map is not kept.
      await mergeImports([chunkA, chunkB]);
      await mergeImports([chunkA, chunkB]);
      expect(renames()).toEqual([4, 1]);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });

  it("links a publication trailer identically", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const chunks = await compiledChunksOf(input);
    const { value } = await expectSameLink(async () => {
      const linked = await emitCompiledChunks(chunks, input.entry, LIBRARY.url, [], [], [], {
        revision: 2,
        routerSlot: input.entry,
      });
      return { module: linked.module };
    });
    expect(new TextDecoder().decode(value.module.bytes)).toMatch(
      /\nexport const \S+ = Object\.freeze\(\{\n  revision: 2,/,
    );
  }, 60_000);

  it("prunes unreferenced imports with one census and one recheck", async () => {
    const { input } = await revisionOf([
      {
        path: "app/main.tsx",
        source: `import { For, Show } from "solid-js";
export function Shown(props: { on: boolean }) { return <Show when={props.on}><i>on</i></Show>; }
export function Listed(props: { items: string[] }) { return <For each={props.items}>{(item) => <b>{item}</b>}</For>; }
export default function App(props: {}) { return <div><Shown on={true} /><Listed items={[]} /></div>; }
`,
      },
    ]);
    const chunks = (await compiledChunksOf(input)).filter(
      (chunk) => chunk.slot === "app/main.tsx#Shown",
    );
    expect(chunks).toHaveLength(1);
    const prune = async (pruneUnreferencedImports: boolean) =>
      new TextDecoder().decode(
        (
          await emitCompiledChunks(
            chunks,
            "app/main.tsx#Shown",
            LIBRARY.url,
            [],
            [],
            [],
            undefined,
            undefined,
            false,
            pruneUnreferencedImports,
          )
        ).module.bytes,
      );
    const { value, ops } = await expectSameLink(async () => [
      await prune(true),
      await prune(false),
    ]);
    expect(value[1]).toMatch(/\bFor\b/);
    expect(value[0]).not.toMatch(/\bFor\b/);
    expect(ops.filter((op) => op === "checkMergedModule")).toHaveLength(3);
  }, 60_000);

  it("rebuilds a dropped-name refusal on the linked module", async () => {
    const input = handBuilt([
      {
        def: "app/main.tsx#TaskList",
        source: "function TaskList() { return <div>{ITEMS[0]}</div>; }\n",
        nfIdOf: NO_NF_IDS,
      },
    ]);
    const chunks = await compiledChunksOf(input);
    const { error } = await expectSameLinkFailure(() =>
      emitCompiledChunks(chunks, "app/main.tsx#TaskList", LIBRARY.url, [
        { name: "ITEMS", from: "app/main.tsx" },
      ]),
    );
    expect(error).toMatchObject({
      code: "KST_CLIENT_COMPILE_FAILED",
      slot: "app/main.tsx#TaskList",
      phase: "closure",
    });
    expect((error as Error).message).toMatch(/dropped name "ITEMS"/);
  }, 60_000);

  it("rebuilds a duplicate module var refusal", async () => {
    const { error } = await expectSameLinkFailure(() =>
      mergeImports([`var x = 1;\nvar x = 2;\n${LINK_WRAP}`]),
    );
    expect(error).toMatchObject({ slot: "<merge>", phase: "imports" });
    expect((error as Error).message).toMatch(/duplicate var "_\$x" would last-win/);
  });

  it("throws the first scan failure in merge order: occupancy before parts", async () => {
    const { error } = await expectSameLinkFailure(() =>
      mergeImports([LINK_WRAP, "export default 1;\n", "const = ;\n"]),
    );
    expect(error).toMatchObject({ slot: "<merge>", phase: "imports" });
    expect((error as Error).message).toMatch(
      /^KST_CLIENT_COMPILE_FAILED: mergeImports: occupancy walk failed: \S*\bchunk-2\.js: /,
    );
  });

  it("reuses a successful check for the identical job only, and re-runs a failing one", async () => {
    resetChunkScanCachesForTests();
    const counting = countingClonePort();
    const restore = installClientTransformPort(counting.port);
    const checks = () => counting.ops.filter((op) => op === "checkMergedModule").length;
    try {
      const chunk = `const a = 1;\n${LINK_WRAP}`;
      await mergeImports([chunk]);
      expect(checks()).toBe(1);
      await mergeImports([chunk]);
      expect(checks()).toBe(1);
      await mergeImports([chunk], undefined, { diagnosticSlot: "app/other.tsx#Other" as SlotId });
      expect(checks()).toBe(2);
      await mergeImports([`const b = 1;\n${LINK_WRAP}`]);
      expect(checks()).toBe(3);
      const duplicate = `var x = 1;\nvar x = 2;\n${LINK_WRAP}`;
      await expect(mergeImports([duplicate])).rejects.toThrow(/duplicate var/);
      await expect(mergeImports([duplicate])).rejects.toThrow(/duplicate var/);
      expect(checks()).toBe(5);
    } finally {
      restore();
    }
  });

  it("stores cloned scans and checks under their inputs, so a second link issues no job", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const emitted = await emitRevision(input, LIBRARY, refuseEcosystem);
    const link = () =>
      materializeClientLinkCompositionV1({
        owners: emitted.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
    resetChunkScanCachesForTests();
    const counting = countingClonePort();
    const restore = installClientTransformPort(counting.port);
    try {
      const first = await link();
      const scans = counting.ops.filter((op) => op !== "checkMergedModule");
      expect(scans.length).toBeGreaterThan(0);
      counting.ops.length = 0;
      const second = await link();
      expect(second.deltas.size).toBeGreaterThan(1);
      expect(counting.ops).toEqual([]);
      expect(second.module).toStrictEqual(first.module);
      expect([...second.deltas]).toStrictEqual([...first.deltas]);
    } finally {
      restore();
    }
  }, 60_000);
});

describe("idle chunk scans", () => {
  // The same slot compiles to other bytes of the same length: a scan kept by anything less than
  // the bytes would serve the old chunk's.
  const EDITED_FILES: Files = COMPONENT_FILES.map((file) =>
    file.path === "app/button.tsx"
      ? { ...file, source: file.source.replace('class="b"', 'class="c"') }
      : file,
  );

  /**
   * The worker's idle scans in process: each request crosses the clone codec through the worker
   * side (`createClientTransformIdleScansV1`) and the pool's receiver. With `arrive`, every queued
   * idle scan reaches the caller right after each compile reply, as the worker would scan it when
   * idle; without, none is delivered.
   */
  const idleScanPort = (arrive: boolean, scan?: (code: string) => ChunkScanV1) => {
    const idle = createClientTransformIdleScansV1(scan === undefined ? {} : { scan });
    const receiver = createIdleChunkScanReceiverV1();
    const ops: string[] = [];
    let nextId = 0;
    let delivered = 0;
    const port: ClientTransformPort = {
      run(op, input) {
        ops.push(op);
        const id = nextId++;
        return new Promise((resolve) => {
          const request = structuredClone(encodeClientTransformRequest(op, input));
          const output = decodeClientTransformReply(structuredClone(idle.handle(request, id)), op);
          receiver.replied(id, op, output);
          while (arrive && idle.pending()) {
            const message = idle.next();
            if (message === undefined) continue;
            receiver.received(structuredClone({ kind: "chunk-scan", ...message }));
            delivered += 1;
          }
          resolve(output as never);
        });
      },
    };
    return { port, ops, pending: idle.pending, delivered: () => delivered };
  };

  /** The base revision, then the edit, emitted and linked in this module instance. */
  const warmEdit = async (arrive: boolean, scan?: (code: string) => ChunkScanV1) => {
    resetChunkScanCachesForTests();
    const idle = idleScanPort(arrive, scan);
    const restore = installClientTransformPort(idle.port);
    try {
      await emitRevision((await revisionOf(COMPONENT_FILES)).input, LIBRARY, refuseEcosystem);
      idle.ops.length = 0;
      const revision = await revisionOf(EDITED_FILES);
      const emitted = await emitRevision(revision.input, LIBRARY, refuseEcosystem);
      const linked = await materializeClientLinkCompositionV1({
        owners: emitted.linkOwners,
        entry: revision.input.entry,
        libraryUrl: LIBRARY.url,
      });
      return { ...idle, revision, emitted, linked };
    } finally {
      restore();
    }
  };

  /**
   * The edit cold: a fresh module instance (no scan, no compile output) whose links scan every
   * chunk, compared by its cold module, linked module, deltas, and the scans and compile outputs
   * each link consumed by complete job key (concurrent delta links record in reply order, so the
   * units' row order is not compared).
   */
  const expectEqualsCold = async (warm: Awaited<ReturnType<typeof warmEdit>>) => {
    vi.resetModules();
    const core = await import("../src/compile/emit-revision-core");
    const port = await import("../src/compile/client-transform-port");
    // The input's nfId lookups belong to the module instance that built them.
    const fresh = await import("../src");
    const input = fresh.clientInputForRevision({
      routing: undefined,
      project: warm.revision.project,
      projectId: "port",
      authoredSiteRoster: warm.revision.authoredSiteRoster,
    });
    const ops: string[] = [];
    const restore = port.installClientTransformPort({
      run(op, job) {
        ops.push(op);
        return port.structuredCloneClientTransformPort.run(op, job);
      },
    });
    try {
      const cold = await core.emitRevision(input, LIBRARY, refuseEcosystem);
      const linked = await core.materializeClientLinkCompositionV1({
        owners: cold.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      expect(ops).toContain("chunkScan");
      const consumed = (encoded: readonly Uint8Array[]) => {
        const restored = restoreClientCompileJobsV1(encoded);
        const byKey = (map: ReadonlyMap<string, unknown>) =>
          [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return { outputs: byKey(restored.outputs), scans: byKey(restored.scans) };
      };
      expect(warm.emitted.cold).toStrictEqual(cold.cold);
      expect(warm.linked.module).toStrictEqual(linked.module);
      expect([...warm.linked.deltas]).toStrictEqual([...linked.deltas]);
      expect(
        consumed([
          ...warm.emitted.linkOwners.map((owner) => clientCompiledOwnerCompileUnitV1(owner)!),
          clientLinkScanCompileUnitV1(warm.emitted.cold)!,
        ]),
      ).toStrictEqual(
        consumed([
          ...cold.linkOwners.map((owner) => core.clientCompiledOwnerCompileUnitV1(owner)!),
          core.clientLinkScanCompileUnitV1(cold.cold)!,
        ]),
      );
    } finally {
      restore();
    }
  };

  it("links an edit from arrived idle scans exactly as a fresh process scanning in its links", async () => {
    const warm = await warmEdit(true);
    expect(warm.ops).toContain("compileDeclaration");
    expect(warm.delivered()).toBeGreaterThan(0);
    expect(warm.ops.filter((op) => op.startsWith("chunk"))).toEqual([]);
    await expectEqualsCold(warm);
  }, 60_000);

  it("scans in the link when no idle scan has arrived, and drops the queued idle scan", async () => {
    const warm = await warmEdit(false);
    expect(warm.ops).toContain("compileDeclaration");
    expect(warm.ops).toContain("chunkScan");
    expect(warm.pending()).toBe(false);
    await expectEqualsCold(warm);
  }, 60_000);

  it("drops an idle scan that throws, and the link scans that chunk itself", async () => {
    const warm = await warmEdit(true, () => {
      throw new Error("idle scan failed");
    });
    expect(warm.ops).toContain("compileDeclaration");
    expect(warm.delivered()).toBe(0);
    expect(warm.ops).toContain("chunkScan");
    expect(warm.pending()).toBe(false);
    await expectEqualsCold(warm);
  }, 60_000);

  it("starts no idle scan while held, so a request sent between two others waits for none", async () => {
    // Two declarations of bytes no other test compiles, so the compile store issues both jobs.
    const files: Files = COMPONENT_FILES.map((file) =>
      file.path === "app/button.tsx"
        ? { ...file, source: file.source.replace('class="b"', 'class="held"') }
        : file.path === "app/panel.tsx"
          ? { ...file, source: file.source.replace("<section>", '<section class="held">') }
          : file,
    );
    const jobs: unknown[] = [];
    const restore = installClientTransformPort({
      run(op, input) {
        if (op === "compileDeclaration") jobs.push(input);
        return structuredCloneClientTransformPort.run(op, input);
      },
    });
    try {
      await compileRevisionChunks((await revisionOf(files)).input, LIBRARY, refuseEcosystem);
    } finally {
      restore();
    }
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    const request = (index: number) =>
      structuredClone(
        encodeClientTransformRequest("compileDeclaration", jobs[index] as never),
      ) as unknown;
    const EMPTY_SCAN: ChunkScanV1 = Object.freeze({
      occupancy: null,
      parts: null,
      identifiers: null,
    });

    /**
     * One compile, the gap a caller leaves before its next request (the worker runs `next` there
     * when `pending`), and the next compile sent 5 ms into the gap. A scan takes 10 ms.
     */
    const gap = (held: boolean) => {
      const counts = new Map<string, number>();
      const holder = globalThis as { __karstWorkSinkV1?: unknown };
      holder.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        let clock = 0;
        const scanned: number[] = [];
        const idle = createClientTransformIdleScansV1({
          now: () => clock,
          scan: () => {
            clock += 10;
            return EMPTY_SCAN;
          },
        });
        const drain = () => {
          while (idle.pending()) {
            const message = idle.next();
            if (message !== undefined) scanned.push(message.id);
          }
        };
        if (held) idle.hold(true);
        expect(idle.handle(request(0), 0, clock)).toMatchObject({ ok: true });
        drain();
        expect(idle.handle(request(1), 1, 5)).toMatchObject({ ok: true });
        const inGap = [...scanned];
        if (held) idle.hold(false);
        drain();
        return {
          inGap,
          scanned,
          delayedJobs: counts.get("client-transform.idle-scan.delayed-jobs") ?? 0,
          delayedMs: counts.get("client-transform.idle-scan.delayed-ms") ?? 0,
        };
      } finally {
        delete holder.__karstWorkSinkV1;
      }
    };

    // Unheld, the worker scans the first chunk in the gap and the second request waits 5 ms.
    expect(gap(false)).toEqual({ inGap: [0], scanned: [0, 1], delayedJobs: 1, delayedMs: 5 });
    // Held, nothing is scanned until the release; then both chunks are, in reply order.
    expect(gap(true)).toEqual({ inGap: [], scanned: [0, 1], delayedJobs: 0, delayedMs: 0 });
  }, 60_000);

  it("refuses a malformed idle scan message", () => {
    expect(() =>
      decodeClientTransformChunkScanV1({ id: 1, scan: { parts: [] }, frozen: [] }),
    ).toThrow(/idle scan has an unexpected shape/);
    expect(() => decodeClientTransformChunkScanV1({ scan: null, frozen: [] })).toThrow(
      /idle scan message is malformed/,
    );
  });
});

describe("restart compile-job restore", () => {
  // Each compile stands for a new process unless `warm`: one process keeps its compile outputs.
  const compileCounting = async (
    input: EmitRevisionInput,
    restored?: ReturnType<typeof restoreClientCompileJobsV1>,
    warm = false,
    library = LIBRARY,
    ecosystem?: EmittedModule,
  ) => {
    if (!warm) resetChunkScanCachesForTests();
    const defs: string[] = [];
    const restore = installClientTransformPort({
      run(op, job) {
        if (op === "compileDeclaration") defs.push((job as { readonly def: string }).def);
        return structuredCloneClientTransformPort.run(op, job);
      },
    });
    try {
      const compiled = await compileRevisionChunks(
        input,
        library,
        refuseEcosystem,
        ecosystem,
        undefined,
        restored,
      );
      return { compiled, jobs: defs.length, defs };
    } finally {
      restore();
    }
  };
  const unitOf = (compiled: CompiledRevisionChunks): Uint8Array => {
    const unit = encodeClientCompileUnitV1([...compiled.compileJobs.values()]);
    if (unit === undefined) throw new Error("compile jobs have no key");
    return unit;
  };

  it("reproduces every compiled chunk from restored outputs without a compile job", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const cold = await compileCounting(input);
    expect(cold.jobs).toBe(input.declarations.length);
    const restored = await compileCounting(
      input,
      restoreClientCompileJobsV1([unitOf(cold.compiled)]),
    );
    expect(restored.jobs).toBe(0);
    expect(compiledView(restored.compiled)).toStrictEqual(compiledView(cold.compiled));
    expect(frozenShape(compiledView(restored.compiled))).toEqual(
      frozenShape(compiledView(cold.compiled)),
    );
  }, 60_000);

  it("compiles exactly the jobs whose input changed", async () => {
    const before = await revisionOf(COMPONENT_FILES);
    const cold = await compileCounting(before.input);
    const after = await revisionOf(
      COMPONENT_FILES.map((file) =>
        file.path !== "app/button.tsx"
          ? file
          : {
              ...file,
              source: file.source.replace('class="b"', 'class="c"'),
            },
      ),
    );
    const expected = await compileCounting(after.input);
    const restored = await compileCounting(
      after.input,
      restoreClientCompileJobsV1([unitOf(cold.compiled)]),
    );
    expect(restored.jobs).toBeGreaterThan(0);
    expect(restored.jobs).toBeLessThan(after.input.declarations.length);
    expect(compiledView(restored.compiled)).toStrictEqual(compiledView(expected.compiled));
  }, 60_000);

  it("reuses an identical job's output within one process, and compiles a job whose context changed", async () => {
    const before = await revisionOf(COMPONENT_FILES);
    const cold = await compileCounting(before.input);
    expect(cold.jobs).toBe(before.input.declarations.length);
    const again = await compileCounting(before.input, undefined, true);
    expect(again.jobs).toBe(0);
    expect(compiledView(again.compiled)).toStrictEqual(compiledView(cold.compiled));
    // An edit of one file compiles that file's changed declarations only.
    const after = await revisionOf(
      COMPONENT_FILES.map((file) =>
        file.path !== "app/button.tsx"
          ? file
          : {
              ...file,
              source: file.source.replace('class="b"', 'class="c"'),
            },
      ),
    );
    const edited = await compileCounting(after.input, undefined, true);
    expect(edited.jobs).toBeGreaterThan(0);
    expect(edited.jobs).toBeLessThan(after.input.declarations.length);
    expect(compiledView(edited.compiled)).toStrictEqual(
      compiledView((await compileCounting(after.input)).compiled),
    );
    // The restart key leaves out the entry slots and specifier URLs. Reuse within a process keys
    // what a job's output asked of the entry slots: a slot no job asks about compiles nothing.
    await compileCounting(before.input);
    const entries = {
      ...before.input,
      resolvedProjectEntrySlots: ["app/other.tsx#Other" as SlotId],
    };
    expect((await compileCounting(entries, undefined, true)).jobs).toBe(0);
    // Without `Button`'s slot, Panel's `<Button />` resolves to no slot: Panel's job compiles anew,
    // as cold compiles it, and the jobs that never asked about `Button` are reused.
    const withoutButton = {
      ...before.input,
      declarations: before.input.declarations.filter(
        (decl) => decl.def !== "app/button.tsx#Button",
      ),
      resolvedProjectEntrySlots: (before.input.resolvedProjectEntrySlots ?? []).filter(
        (slot) => slot !== "app/button.tsx#Button",
      ),
    };
    const narrowed = await compileCounting(withoutButton, undefined, true);
    expect(narrowed.defs).toEqual(["app/panel.tsx#Panel"]);
    const narrowedCold = await compileCounting(withoutButton);
    expect(compiledView(narrowed.compiled)).toStrictEqual(compiledView(narrowedCold.compiled));
    expect(
      narrowedCold.compiled.compileJobs.get("app/panel.tsx#Panel" as SlotId)!.output.code,
    ).not.toBe(cold.compiled.compileJobs.get("app/panel.tsx#Panel" as SlotId)!.output.code);
    await compileCounting(before.input);
    const moved = await compileCounting(
      before.input,
      undefined,
      true,
      Object.freeze({ ...LIBRARY, url: "/m/other-library.js" }),
    );
    expect(moved.jobs).toBe(before.input.declarations.length);
  }, 60_000);

  it("keys a job by the URLs its imports read: a moved library compiles only the jobs that import it", async () => {
    const { input } = await revisionOf([
      {
        path: "app/a.tsx",
        source: 'import { label } from "pkg-a";\nexport function A() { return <p>{label}</p>; }\n',
      },
      {
        path: "app/b.tsx",
        source:
          'import { createSignal } from "solid-js";\n' +
          "export function B() { const [count] = createSignal(1); return <p>{count()}</p>; }\n",
      },
      {
        path: "app/main.tsx",
        source:
          'import { A } from "./a";\nimport { B } from "./b";\nexport function App() { return <main><A /><B /></main>; }\n',
      },
    ]);
    expect(input.foreignSpecifiers).toContain("pkg-a");
    // A link-less ecosystem module serves every installed specifier at its own URL; the Solid
    // specifiers stay at the base runtime URL.
    const at = (url: string): EmittedModule => Object.freeze({ ...LIBRARY, url });
    const cold = await compileCounting(input, undefined, false, LIBRARY, at("/m/pkg-a-1.js"));
    expect(cold.jobs).toBe(input.declarations.length);
    const records = [...cold.compiled.compileJobs];
    const importers = records
      .filter(([, { output }]) => output.specifiers.includes("pkg-a"))
      .map(([slot]) => slot);
    expect(importers).toContain("app/a.tsx#A");
    expect(cold.compiled.compileJobs.get("app/b.tsx#B" as SlotId)!.output.specifiers).toEqual([
      "@solidjs/web",
      "solid-js",
    ]);
    expect(cold.compiled.compileJobs.get("app/main.tsx#App" as SlotId)!.output.specifiers).toEqual([
      "@solidjs/web",
    ]);

    const moved = await compileCounting(input, undefined, true, LIBRARY, at("/m/pkg-a-2.js"));
    expect(moved.defs.sort()).toEqual(importers.sort());
    for (const slot of importers) {
      const code = moved.compiled.compileJobs.get(slot)!.output.code;
      expect(code).toContain('"/m/pkg-a-2.js"');
      expect(code).not.toContain("/m/pkg-a-1.js");
    }
    for (const [slot, { output }] of records) {
      if (!importers.includes(slot))
        expect(moved.compiled.compileJobs.get(slot)!.output).toBe(output);
    }
    // Both URLs stay kept: returning to the first compiles nothing.
    expect((await compileCounting(input, undefined, true, LIBRARY, at("/m/pkg-a-1.js"))).jobs).toBe(
      0,
    );
    expect(compiledView(moved.compiled)).toStrictEqual(
      compiledView(
        (await compileCounting(input, undefined, false, LIBRARY, at("/m/pkg-a-2.js"))).compiled,
      ),
    );
  }, 60_000);

  it("refuses malformed units, a wrong output shape and one key naming two outputs", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const { compiled } = await compileCounting(input);
    const rows = JSON.parse(new TextDecoder().decode(unitOf(compiled))) as [string, unknown][];
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(() => restoreClientCompileJobsV1([new TextEncoder().encode("{")])).toThrow();
    expect(() => restoreClientCompileJobsV1([bytes([["b3:0", rows[0]![1]]])])).toThrow(
      /malformed/u,
    );
    expect(() => restoreClientCompileJobsV1([bytes([[rows[0]![0], ["o!", "code", 1]]])])).toThrow(
      /malformed/u,
    );
    expect(() =>
      restoreClientCompileJobsV1([bytes([rows[0]]), bytes([[rows[0]![0], rows[1]![1]]])]),
    ).toThrow(/two outputs/u);
    expect(restoreClientCompileJobsV1([bytes(rows), bytes(rows)]).outputs.size).toBe(rows.length);
  }, 60_000);

  it("gives a job whose nfId lookup is a function no key, so its owner has no unit", () => {
    const job = {
      def: "app/main.tsx#App",
      source: "export function App() { return <div />; }",
      placement: undefined,
      nfIdTable: () => undefined,
      authoredSites: undefined,
      authoredStatements: undefined,
      slotIds: new Set(["app/main.tsx#App"]),
      fileRemap: undefined,
      wrapRemap: undefined,
      moduleScope: undefined,
      nativeRouterQueryStubs: [],
      fileDrops: [],
      urls: new Map(),
      authoredImportTableId: undefined,
      target: undefined,
    } as Parameters<typeof clientCompileJobKeyV1>[0];
    expect(clientCompileJobKeyV1(job)).toBeUndefined();
    const output = {
      code: "",
      map: null,
      specifiers: [],
      slotReads: [],
      environmentNames: [],
      facts: undefined,
      observation: Object.freeze({ source: "", siteTree: undefined }),
    };
    expect(encodeClientCompileUnitV1([{ job, output }])).toBeUndefined();
    expect(clientCompileJobKeyV1({ ...job, nfIdTable: [] })).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u"),
    );
  });
});

describe("restart client chunk scans", () => {
  const unitsOf = (emitted: Awaited<ReturnType<typeof emitRevision>>) => [
    ...emitted.linkOwners.map((owner) => clientCompiledOwnerCompileUnitV1(owner)!),
    clientLinkScanCompileUnitV1(emitted.cold)!,
  ];
  const view = (emitted: Awaited<ReturnType<typeof emitRevision>>) => ({
    cold: emitted.cold,
    sites: [...emitted.sites],
    authoredSiteBindings: emitted.authoredSiteBindings,
    authoredSiteAttributes: emitted.authoredSiteAttributes,
    signalFacts: emitted.signalFacts,
  });
  const scanOps = (ops: string[]) => ops.filter((op) => op.startsWith("chunk"));

  it("restores consumed scans with no scan jobs and preserves maps, sites and successor reuse", async () => {
    resetChunkScanCachesForTests();
    const { input } = await revisionOf(COMPONENT_FILES);
    const cold = await emitRevision(input, LIBRARY, refuseEcosystem);
    const units = unitsOf(cold);
    // The unit carries keys and scan facts, not another copy of compiled source.
    expect(new TextDecoder().decode(units.at(-1)!)).not.toContain("export default");
    resetChunkScanCachesForTests();
    const counting = countingClonePort();
    const resetPort = installClientTransformPort(counting.port);
    try {
      const restored = await emitRevision(
        input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        restoreClientCompileJobsV1(units),
        { hash: cold.cold.hash },
      );
      expect(scanOps(counting.ops)).toEqual([]);
      expect(counting.ops).not.toContain("compileDeclaration");
      expect(counting.ops).not.toContain("checkMergedModule");
      expect(view(restored)).toStrictEqual(view(cold));
      const composition = { entry: input.entry, libraryUrl: LIBRARY.url };
      const actual = retainedClientLinkMaterializationV1(restored.cold, {
        ...composition,
        owners: restored.linkOwners,
      })!;
      const expectedDeltas = retainedClientLinkMaterializationV1(cold.cold, {
        ...composition,
        owners: cold.linkOwners,
      })!;
      expect([...actual.deltas]).toStrictEqual([...expectedDeltas.deltas]);
      counting.ops.length = 0;
      const successor = await materializeClientLinkCompositionV1({
        owners: restored.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      expect(scanOps(counting.ops)).toEqual([]);
      expect(counting.ops).not.toContain("checkMergedModule");
      expect(successor.module).toStrictEqual(cold.cold);
      const expected = await materializeClientLinkCompositionV1({
        owners: cold.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      expect([...successor.deltas]).toStrictEqual([...expected.deltas]);
    } finally {
      resetPort();
    }
  }, 60_000);

  it("keeps deferred restored scans private until accepted and needs an independent served hash", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const cold = await emitRevision(input, LIBRARY, refuseEcosystem);
    const restored = restoreClientCompileJobsV1(unitsOf(cold));
    resetChunkScanCachesForTests();
    const counting = countingClonePort();
    const resetPort = installClientTransformPort(counting.port);
    try {
      const staged = await emitRevision(input, LIBRARY, refuseEcosystem, undefined, restored, {
        hash: cold.cold.hash,
        deferAcceptance: true,
      });
      expect(scanOps(counting.ops)).toEqual([]);
      expect(counting.ops).not.toContain("checkMergedModule");
      counting.ops.length = 0;
      // A facts rejection discards the stage without accepting it. An ordinary
      // cold link must still scan; staged results have not reached global caches.
      const discarded = await materializeClientLinkCompositionV1({
        owners: staged.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      expect(scanOps(counting.ops).length).toBeGreaterThan(0);
      expect(counting.ops).toContain("checkMergedModule");
      expect(discarded.module).toStrictEqual(cold.cold);
      expect(() => acceptClientLinkedModuleV1(staged.cold, "wrong-accepted-hash")).toThrow(
        ClientAnalysisRestoreRejectedError,
      );
      resetChunkScanCachesForTests();
      counting.ops.length = 0;
      const withoutAcceptedHash = await emitRevision(
        input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        restored,
      );
      expect(scanOps(counting.ops).length).toBeGreaterThan(0);
      expect(view(withoutAcceptedHash)).toStrictEqual(view(cold));
    } finally {
      resetPort();
    }
  }, 60_000);

  describe("merge rename rows", () => {
    const CHUNK_A = `const foo$0a67e8dc = "A-foo";\n${LINK_WRAP}`;
    const CHUNK_B = `const foo$0a67e8dc = "B-foo";\n${LINK_WRAP}`;
    const NO_MAPS = { sourceMaps: false } as const;
    const counting = () => {
      const counts = new Map<string, number>();
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, value = 1) => counts.set(name, (counts.get(name) ?? 0) + value),
        span: () => {},
        mark: () => {},
      };
      return () => ({
        applied: counts.get("client-executor.merge-rename.applied") ?? 0,
        reused: counts.get("client-executor.merge-rename.reused") ?? 0,
        restored: counts.get("client-executor.merge-rename.restored") ?? 0,
      });
    };
    afterEach(() => {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    });
    /** A cold no-maps link's rows, decoded as a restart decodes them, with a clean process cache. */
    const coldRows = async (edit: (row: unknown[]) => void = () => {}) => {
      resetChunkScanCachesForTests();
      const scans = clientChunkScanSessionV1();
      const cold = await mergeImports([CHUNK_A, CHUNK_B], undefined, { ...NO_MAPS, scans });
      const rows = JSON.parse(
        new TextDecoder().decode(encodeClientChunkScanUnitV1(scans.records.values())),
      ) as unknown[][];
      const renameRows = rows.filter(
        (row) => Array.isArray(row[2]) && (row[2] as unknown[]).includes("renames"),
      );
      expect(renameRows).toHaveLength(1);
      edit(renameRows[0]!);
      const restored = restoreClientCompileJobsV1([new TextEncoder().encode(JSON.stringify(rows))]);
      resetChunkScanCachesForTests();
      return { cold, restored };
    };

    it("serves the stored rewrite without Babel and keeps it out of the cache until accepted", async () => {
      const { cold, restored } = await coldRows();
      const renames = counting();
      const session = clientChunkScanSessionV1(restored.scans);
      const link = await mergeImports([CHUNK_A, CHUNK_B], undefined, {
        ...NO_MAPS,
        scans: session,
      });
      expect(link.code).toBe(cold.code);
      expect(renames()).toEqual({ applied: 0, reused: 0, restored: 1 });
      // An unaccepted session left nothing behind: a cold link runs Babel.
      await mergeImports([CHUNK_A, CHUNK_B], undefined, NO_MAPS);
      expect(renames()).toEqual({ applied: 1, reused: 0, restored: 1 });
      // Once the attempt is accepted, its rewrite is reused from a clean cache.
      resetChunkScanCachesForTests();
      promoteClientChunkScansV1(session);
      expect((await mergeImports([CHUNK_A, CHUNK_B], undefined, NO_MAPS)).code).toBe(cold.code);
      expect(renames()).toEqual({ applied: 1, reused: 1, restored: 1 });
    });

    it("promotes nothing of a wrong rewrite an attempt read", async () => {
      const { cold, restored } = await coldRows((row) => {
        const fields = row[2] as unknown[];
        const code = fields.indexOf("code") + 1;
        fields[code] = `${String(fields[code])}\nvoid "restore-poison";`;
      });
      const renames = counting();
      const link = await mergeImports([CHUNK_A, CHUNK_B], undefined, {
        ...NO_MAPS,
        scans: clientChunkScanSessionV1(restored.scans),
      });
      // Only the artifact id comparison can see this: the row is well-formed.
      expect(link.code).toContain("restore-poison");
      expect(renames().restored).toBe(1);
      const retry = await mergeImports([CHUNK_A, CHUNK_B], undefined, NO_MAPS);
      expect(retry.code).toBe(cold.code);
      expect(retry.code).not.toContain("restore-poison");
      expect(renames()).toEqual({ applied: 1, reused: 0, restored: 1 });
    });

    it("rejects a row that is not a rewrite of exactly these names", async () => {
      for (const edit of [
        (row: unknown[]) => {
          const fields = row[2] as unknown[];
          fields[fields.indexOf("renames") + 1] = "[[],[]]";
        },
        (row: unknown[]) => {
          const fields = row[2] as unknown[];
          fields[fields.indexOf("code") + 1] = 1;
        },
        (row: unknown[]) => {
          row[2] = null;
        },
      ]) {
        const { restored } = await coldRows(edit);
        await expect(
          mergeImports([CHUNK_A, CHUNK_B], undefined, {
            ...NO_MAPS,
            scans: clientChunkScanSessionV1(restored.scans),
          }),
        ).rejects.toThrow(ClientAnalysisRestoreRejectedError);
      }
    });

    it("keys a rewrite by the chunk and its names, so other names never read its text", async () => {
      expect(clientChunkRenameKeyV1(CHUNK_B, "[[],[]]")).not.toBe(
        clientChunkRenameKeyV1(CHUNK_B, '[[["a","b"]],[]]'),
      );
      expect(clientChunkRenameKeyV1(CHUNK_A, "[[],[]]")).not.toBe(
        clientChunkRenameKeyV1(CHUNK_B, "[[],[]]"),
      );
      const { restored } = await coldRows();
      const renames = counting();
      // A chunk before it now holds the stored name, so the same text takes another one.
      const taken = `const foo$0a67e8dc = "A-foo";\nconst _$foo$0a67e8dc = "A-taken";\n${LINK_WRAP}`;
      const moved = await mergeImports([taken, CHUNK_B], undefined, {
        ...NO_MAPS,
        scans: clientChunkScanSessionV1(restored.scans),
      });
      expect(moved.code).toContain(`const _$foo$0a67e8dc2 = "B-foo"`);
      expect(renames()).toEqual({ applied: 1, reused: 0, restored: 0 });
      // Babel's result under a restored session waits for acceptance too.
      await mergeImports([taken, CHUNK_B], undefined, NO_MAPS);
      expect(renames()).toEqual({ applied: 2, reused: 0, restored: 0 });
    });

    it("runs Babel with source maps, past stored rows and the kept rewrite", async () => {
      const { restored } = await coldRows();
      const mapped = await mergeImports([CHUNK_A, CHUNK_B]);
      resetChunkScanCachesForTests();
      await mergeImports([CHUNK_A, CHUNK_B], undefined, NO_MAPS);
      const renames = counting();
      const session = clientChunkScanSessionV1(restored.scans);
      const link = await mergeImports([CHUNK_A, CHUNK_B], undefined, { scans: session });
      expect(renames()).toEqual({ applied: 1, reused: 0, restored: 0 });
      expect(link.code).toBe(mapped.code);
      expect(link.allocated).toStrictEqual(mapped.allocated);
      expect(link.allocated[1]!.map).not.toBeNull();
      expect(link.code).toContain(`const _$foo$0a67e8dc = "B-foo"`);
      expect([...session.records.values()].filter((record) => record.op === "renameChunk")).toEqual(
        [],
      );
    });
  });

  it("restores merge checks only for identical code, trailer, census, slot and dropped names", async () => {
    resetChunkScanCachesForTests();
    const chunk = `import { unused } from "pkg";\n${LINK_WRAP}`;
    const options = {
      pruneUnreferencedImports: true,
      trailer: () => "export const probe = MISSING;\n",
      droppedNames: [{ name: "UNUSED", from: "app/main.tsx" }],
    };
    const scans = clientChunkScanSessionV1();
    const cold = await mergeImports([chunk], undefined, { ...options, scans });
    const restored = restoreClientCompileJobsV1([
      encodeClientChunkScanUnitV1(scans.records.values()),
    ]);
    resetChunkScanCachesForTests();
    const counting = countingClonePort();
    const resetPort = installClientTransformPort(counting.port);
    try {
      const run = (code = chunk, overrides: Parameters<typeof mergeImports>[2] = {}) =>
        mergeImports([code], undefined, {
          ...options,
          ...overrides,
          scans: clientChunkScanSessionV1(restored.scans),
        });
      expect(await run()).toStrictEqual(cold);
      expect(counting.ops).toEqual([]);
      for (const [code, overrides] of [
        [chunk + "\nconst different = 1;", {}],
        [chunk, { trailer: () => "export const probe = OTHER;\n" }],
        [chunk, { pruneUnreferencedImports: false }],
        [chunk, { diagnosticSlot: "app/other.tsx#Other" as SlotId }],
        [chunk, { droppedNames: [{ name: "DIFFERENT", from: "app/main.tsx" }] }],
        [chunk, { droppedNames: [{ name: "UNUSED", from: "app/other.tsx" }] }],
      ] satisfies [string, Parameters<typeof mergeImports>[2]][]) {
        counting.ops.length = 0;
        await run(code, overrides);
        expect(counting.ops).toContain("checkMergedModule");
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        counting.ops.length = 0;
        await expect(
          run(chunk, { droppedNames: [{ name: "MISSING", from: "app/main.tsx" }] }),
        ).rejects.toThrow(/dropped name "MISSING"/);
        expect(counting.ops).toContain("checkMergedModule");
      }
    } finally {
      resetPort();
    }
  });

  it("misses changed chunks and complete scan inputs while retaining unchanged jobs", async () => {
    const before = await revisionOf(COMPONENT_FILES);
    const cold = await emitRevision(before.input, LIBRARY, refuseEcosystem);
    const units = unitsOf(cold);
    const after = await revisionOf(
      COMPONENT_FILES.map((file) =>
        file.path !== "app/button.tsx"
          ? file
          : {
              ...file,
              source: file.source.replace('class="b"', 'class="c"'),
            },
      ),
    );
    const expected = await emitRevision(after.input, LIBRARY, refuseEcosystem);
    resetChunkScanCachesForTests();
    const restored = restoreClientCompileJobsV1(units);
    const counting = countingClonePort();
    const resetPort = installClientTransformPort(counting.port);
    try {
      const result = await emitRevision(
        after.input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        restored,
        { hash: expected.cold.hash },
      );
      expect(scanOps(counting.ops).length).toBeGreaterThan(0);
      expect(counting.ops.filter((op) => op === "compileDeclaration").length).toBeLessThan(
        after.input.declarations.length,
      );
      expect(view(result)).toStrictEqual(view(expected));
      const job = { code: LINK_WRAP, filename: "chunk-0.js" };
      const scan = chunkOccupancyJob(job);
      const scans = new Map([[clientChunkScanKeyV1("chunkOccupancy", job), scan]]);
      expect(restoredClientChunkScanV1(scans, "chunkOccupancy", job)).toBe(scan);
      expect(
        restoredClientChunkScanV1(scans, "chunkOccupancy", { ...job, filename: "chunk-1.js" }),
      ).toBeUndefined();
      expect(
        restoredClientChunkScanV1(scans, "chunkOccupancy", { ...job, code: job.code + "\n" }),
      ).toBeUndefined();
    } finally {
      resetPort();
    }
  }, 60_000);

  it("keys a chunk scan by its op, text and filename, also when the key was computed before", () => {
    const job = { code: `${LINK_WRAP}\n// key`, filename: "chunk-0.js" };
    const key = clientChunkScanKeyV1("chunkParts", job);
    expect(
      clientChunkScanKeyV1("chunkParts", {
        code: job.code.split("").join(""),
        filename: "chunk-0.js",
      }),
    ).toBe(key);
    const others = [
      clientChunkScanKeyV1("chunkOccupancy", job),
      clientChunkScanKeyV1("chunkParts", { ...job, filename: "chunk-1.js" }),
      clientChunkScanKeyV1("chunkParts", { ...job, code: `${job.code} ` }),
    ];
    expect(new Set([key, ...others]).size).toBe(4);
    // Computing them again, now remembered, gives the same keys.
    expect(clientChunkScanKeyV1("chunkOccupancy", job)).toBe(others[0]);
    expect(clientChunkScanKeyV1("chunkParts", { ...job, filename: "chunk-1.js" })).toBe(others[1]);
    // Every scan of a new text hashes the text once; each op adds only a digest-sized key.
    const fresh = { code: `${LINK_WRAP}\n// ${"once ".repeat(400)}`, filename: "chunk-0.js" };
    const hashes = vi.spyOn(hashing, "hashCanonicalId");
    try {
      for (const op of ["chunkOccupancy", "chunkParts", "chunkIdentifiers"] as const)
        clientChunkScanKeyV1(op, fresh);
      const sizes = hashes.mock.calls.map(([, bytes]) => bytes.byteLength);
      expect(sizes.filter((size) => size >= fresh.code.length)).toHaveLength(1);
      expect(sizes).toHaveLength(4);
    } finally {
      hashes.mockRestore();
    }
  });

  it("rejects altered linked bytes and malformed scans without poisoning subsequent cold or warm links", async () => {
    const { input } = await revisionOf(COMPONENT_FILES);
    const cold = await emitRevision(input, LIBRARY, refuseEcosystem);
    const units = unitsOf(cold);
    const valid = restoreClientCompileJobsV1(units);
    const parts = [...valid.scans].find(
      ([, output]) => typeof output === "object" && output !== null && "scopeSlices" in output,
    )!;
    expect(parts).toBeDefined();
    const altered = new Map(valid.scans);
    altered.set(
      parts[0],
      Object.freeze({ ...(parts[1] as object), events: Object.freeze(["restore-poison"]) }),
    );
    resetChunkScanCachesForTests();
    await expect(
      emitRevision(
        input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        { ...valid, scans: altered },
        { hash: cold.cold.hash },
      ),
    ).rejects.toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    const counting = countingClonePort();
    const resetPort = installClientTransformPort(counting.port);
    try {
      const fallback = await emitRevision(input, LIBRARY, refuseEcosystem, undefined, undefined, {
        hash: cold.cold.hash,
      });
      expect(scanOps(counting.ops).length).toBeGreaterThan(0);
      expect(view(fallback)).toStrictEqual(view(cold));
      counting.ops.length = 0;
      const successor = await materializeClientLinkCompositionV1({
        owners: fallback.linkOwners,
        entry: input.entry,
        libraryUrl: LIBRARY.url,
      });
      expect(scanOps(counting.ops)).toEqual([]);
      expect(successor.module).toStrictEqual(cold.cold);
    } finally {
      resetPort();
    }
    const malformed = new Map(valid.scans);
    malformed.set(parts[0], null);
    resetChunkScanCachesForTests();
    await expect(
      emitRevision(
        input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        { ...valid, scans: malformed },
        { hash: cold.cold.hash },
      ),
    ).rejects.toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    // A link that fails while consuming restored scans, here a failed scan job, rejects the restore.
    const resetFailing = installClientTransformPort({
      run(op, job) {
        if (op.startsWith("chunk")) throw new Error("scan worker failed");
        return structuredCloneClientTransformPort.run(op, job);
      },
    });
    try {
      resetChunkScanCachesForTests();
      await expect(
        emitRevision(
          input,
          LIBRARY,
          refuseEcosystem,
          undefined,
          { ...valid, scans: new Map() },
          { hash: cold.cold.hash, deferAcceptance: true },
        ),
      ).rejects.toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    } finally {
      resetFailing();
    }
    const check = [...valid.scans].find(
      ([, output]) =>
        typeof output === "object" &&
        output !== null &&
        "kind" in output &&
        output.kind === "checked",
    )!;
    expect(check).toBeDefined();
    const malformedCheck = new Map(valid.scans);
    malformedCheck.set(check[0], { kind: "partial" });
    resetChunkScanCachesForTests();
    await expect(
      emitRevision(
        input,
        LIBRARY,
        refuseEcosystem,
        undefined,
        { ...valid, scans: malformedCheck },
        { hash: cold.cold.hash },
      ),
    ).rejects.toBeInstanceOf(ClientAnalysisRestoreRejectedError);
  }, 60_000);
});

describe("a stopped compile", () => {
  /**
   * A port that holds every compile job until `release` runs it or `fail` rejects it, recording
   * each job's slot.
   */
  const holding = () => {
    const defs: string[] = [];
    const held: Array<(error?: Error) => void> = [];
    const port: ClientTransformPort = {
      run(op, job) {
        if (op !== "compileDeclaration") return structuredCloneClientTransformPort.run(op, job);
        defs.push((job as { readonly def: string }).def);
        return new Promise((resolve, reject) =>
          held.push((error) =>
            error === undefined
              ? resolve(structuredCloneClientTransformPort.run(op, job))
              : reject(error),
          ),
        );
      },
    };
    return {
      port,
      defs,
      release: () => held.splice(0).forEach((settle) => settle()),
      fail: (error: Error) => held.splice(0).forEach((settle) => settle(error)),
    };
  };
  const compile = (input: EmitRevisionInput, signal?: AbortSignal, library = LIBRARY) =>
    compileRevisionChunks(input, library, refuseEcosystem, undefined, undefined, undefined, {
      signal,
    });
  const cancelled = (result: SettledRun<unknown>) =>
    expect((result as { error: Error }).error?.name).toBe("ClientEmissionCancelledError");

  /** Runs `body` on cold caches with `holding()` installed; jobs still held run out after it. */
  const withHeldJobs = async (
    body: (h: ReturnType<typeof holding>, input: EmitRevisionInput) => Promise<void>,
  ) => {
    resetChunkScanCachesForTests();
    const { input } = await revisionOf(COMPONENT_FILES);
    const h = holding();
    const restore = installClientTransformPort(h.port);
    try {
      await body(h, input);
    } finally {
      h.release();
      restore();
    }
  };

  it(
    "aborting a compile stops it at its next reply",
    () =>
      withHeldJobs(async (h, input) => {
        const controller = new AbortController();
        const stopped = settleRun(() => compile(input, controller.signal));
        await expect.poll(() => h.defs.length).toBe(input.declarations.length);
        controller.abort();
        h.release();
        cancelled(await stopped);
      }),
    60_000,
  );

  it(
    "a stopped compile's sent jobs run out and are kept: a later compile sends nothing",
    () =>
      withHeldJobs(async (h, input) => {
        const controller = new AbortController();
        const stopped = settleRun(() => compile(input, controller.signal));
        await expect.poll(() => h.defs.length).toBe(input.declarations.length);
        controller.abort();
        h.release();
        cancelled(await stopped);
        // Every output was kept on arrival, though the stopped compile read only the first.
        const saved = await compile(input);
        expect(h.defs).toHaveLength(input.declarations.length);
        expect(compiledView(await compile(input))).toStrictEqual(compiledView(saved));
      }),
    60_000,
  );
});
