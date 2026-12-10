import { describe, expect, it } from "vitest";
import { createEffect, createRoot, createSignal, flush } from "solid-js";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  emptyRuntimeSignalPlanV1,
  runtimeSignalPlanV1,
  validateAuthoredSiteRoster,
} from "@karst/atlas";
import type {
  AuthoredSiteRef,
  AuthoredSiteRoster,
  AuthoredSiteRosterRow,
  SlotId,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { jsxBackendTransform, transformDeclaration } from "../src";
import {
  clientAuthoredSitesByDeclarationV1,
  clientAuthoredStatementsByDeclarationV1,
} from "../src/compile/client-input";
import { installClientExecution } from "../../client-runtime/src/image/install";
import type {
  AuthoredSiteEmissionInputV1,
  EmittedChainLinkV1,
  NfIdRecord,
  TransformOutput,
} from "../src/compile/contracts";

interface SourceFile {
  readonly path: string;
  readonly source: string;
}

const HEAD = Object.freeze({
  sessionId: "signal-origin-test",
  walEpoch: "signal-origin-test-v1",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
});

function lineColOf(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 0x0a) {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

/**
 * Admit the non-project packages a fixture imports, the way the daemon admits
 * an installed ecosystem. Without this the roster refuses an unresolved
 * component head instead of reporting a foreign receiver.
 */
function deriveOptions(files: readonly SourceFile[]) {
  const imported = new Map<string, Set<string>>();
  const imports = /import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\s+["']([^"']+)["']/g;
  for (const file of files) {
    for (const match of file.source.matchAll(imports)) {
      const specifier = match[2]!;
      if (specifier === "solid-js" || specifier.startsWith(".") || specifier.startsWith("/")) {
        continue;
      }
      const names = imported.get(specifier) ?? new Set<string>();
      for (const item of match[1]!.split(",")) {
        const name = item
          .trim()
          .split(/\s+as\s+/u)[0]
          ?.trim();
        if (name !== undefined && name !== "") names.add(name);
      }
      imported.set(specifier, names);
    }
  }
  const componentPackage = [...imported.entries()].find(([, names]) =>
    [...names].some((name) => /^[A-Z]/u.test(name)),
  );
  return imported.size === 0
    ? undefined
    : {
        authorImportableMembership: new Map(
          [...imported.entries()].map(([specifier, names]) => [specifier, new Set(names)] as const),
        ),
        ...(componentPackage === undefined
          ? {}
          : {
              solidCatalogMembership: {
                packageSpecifier: componentPackage[0],
                componentNames: [...componentPackage[1]],
              },
            }),
      };
}

function modulePathOf(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "declaration"
    ? row.ref.container.declaration.modulePath
    : row.ref.container.modulePath;
}

interface Compiled {
  readonly output: TransformOutput;
  readonly roster: AuthoredSiteRoster;
  readonly source: string;
  /** The exact roster-derived transform inputs, for an untagged control compile. */
  readonly nfIdOf: (line: number, column: number) => NfIdRecord;
  readonly authoredSites: readonly AuthoredSiteEmissionInputV1[];
  /** Exact authored text of the roster row an address names. */
  readonly rowText: (site: { readonly ref: AuthoredSiteRef }) => string;
  readonly rowsOf: (slot: SlotId) => readonly AuthoredSiteRosterRow[];
}

/**
 * Compile one declaration against a real derived roster, the same inputs
 * `clientInputForRevision` builds: element rows in roster order, the slot's
 * statement-level rows, and an `nfIdOf` that answers only at a row's exact
 * printed start.
 */
async function compileDeclaration(
  files: readonly SourceFile[],
  def: SlotId,
  options: {
    /**
     * Model the canonical printer's statement convention: `stmt` marks a
     * statement's start *before* writing its indentation, while `element`
     * writes the pad first, so an indented statement's record starts at
     * column 1 of its line and an element's at its `<`.
     */
    readonly printerStatementStarts?: boolean;
    /** A different accepted head, for the head-independence control. */
    readonly head?: Parameters<typeof deriveAuthenticatedAuthoredSiteRoster>[1];
  } = {},
): Promise<Compiled> {
  const derived = await deriveProject([...files], { routing: undefined, ...deriveOptions(files) });
  const roster = deriveAuthenticatedAuthoredSiteRoster(derived, options.head ?? HEAD);
  const path = def.slice(0, def.indexOf("#"));
  const file = files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`missing fixture file for ${def}`);
  const source = file.source;

  const authoredSites: AuthoredSiteEmissionInputV1[] = [];
  const starts = new Map<string, { record: NfIdRecord; end: number }>();
  for (const row of roster.rows) {
    if (modulePathOf(row) !== path) continue;
    const position = lineColOf(source, row.span.start);
    const column =
      options.printerStatementStarts === true &&
      (row.kind === "declaration" || row.kind === "statement")
        ? 1
        : position.column;
    const key = `${position.line}:${column}`;
    const prior = starts.get(key);
    // `nfIdRecordAt` answers with the tightest node recorded at that start.
    if (prior === undefined || row.span.end < prior.end) {
      starts.set(key, {
        record: { id: row.contentId, startLine: position.line, startColumn: column },
        end: row.span.end,
      });
    }
    if (row.kind === "element") {
      authoredSites.push(
        Object.freeze({
          ref: row.ref,
          contentId: row.contentId,
          head: row.head,
        }),
      );
    }
  }

  const slotIds = new Set<SlotId>();
  for (const row of roster.rows) {
    if (row.kind !== "declaration") continue;
    for (const declaration of row.declarations) {
      if (declaration.scope !== "module") continue;
      slotIds.add(`${declaration.modulePath}#${declaration.localName}` as SlotId);
    }
  }

  const nfIdOf = (line: number, column: number): NfIdRecord =>
    starts.get(`${line}:${column}`)?.record ?? {
      id: `nf:${line}:${column}`,
      startLine: line,
      startColumn: column,
    };
  const frozenSites = Object.freeze(authoredSites);
  const output = transformDeclaration({
    def,
    source,
    slotIds,
    nfIdOf,
    authoredSites: frozenSites,
    authoredStatements:
      clientAuthoredStatementsByDeclarationV1(roster).get(def) ?? Object.freeze([]),
  });

  const rowByRef = new Map(
    roster.rows.map((row) => [
      `${
        row.ref.container.kind === "declaration"
          ? row.ref.container.declaration.localName
          : row.ref.container.modulePath
      }/${row.ref.siteId}`,
      row,
    ]),
  );
  return {
    output,
    roster,
    source,
    nfIdOf,
    authoredSites: frozenSites,
    rowText: (site) => {
      const key = `${
        site.ref.container.kind === "declaration"
          ? site.ref.container.declaration.localName
          : site.ref.container.modulePath
      }/${site.ref.siteId}`;
      const row = rowByRef.get(key);
      if (row === undefined) throw new Error(`address ${key} is not a roster member`);
      const text = source.slice(row.span.start, row.span.end);
      return text.length > 60 ? `${text.slice(0, 60)}…` : text;
    },
    rowsOf: (slot) =>
      roster.rows.filter(
        (row) =>
          row.ref.container.kind === "declaration" &&
          `${row.ref.container.declaration.modulePath}#${row.ref.container.declaration.localName}` ===
            slot,
      ),
  };
}

const MAIN = "app/main.tsx#App" as SlotId;

/** The emitted site token whose recorded span starts at `snippet`. */
function siteIdAt(compiled: Compiled, snippet: string): string {
  const index = compiled.source.indexOf(snippet);
  if (index < 0) throw new Error(`fixture has no ${snippet}`);
  const position = lineColOf(compiled.source, index);
  const entry = Object.entries(compiled.output.sites).find(
    ([, record]) => record.span[0] === position.line && record.span[1] === position.column,
  );
  if (entry === undefined) throw new Error(`no emitted site at ${snippet}`);
  return entry[0];
}

function linkFor(links: readonly EmittedChainLinkV1[], site: string): EmittedChainLinkV1 {
  const link = links.find((candidate) => candidate.site === site);
  if (link === undefined) throw new Error(`no chain link for ${site}`);
  return link;
}

describe("native origin emission", () => {
  const FILES: readonly SourceFile[] = Object.freeze([
    {
      path: "app/main.tsx",
      source: `import { createSignal } from "solid-js";

export default function App() {
  const [draft, setDraft] = createSignal("");
  return <input value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}
`,
    },
  ]);

  it("projects a canonical roster's rows by declaration once for every validated copy", async () => {
    const { roster } = await compileDeclaration(FILES, MAIN);
    const statements = clientAuthoredStatementsByDeclarationV1(roster);
    const sites = clientAuthoredSitesByDeclarationV1(roster);
    expect(statements.get(MAIN)?.length).toBeGreaterThan(0);
    const copy = validateAuthoredSiteRoster(roster);
    expect(copy).not.toBe(roster);
    expect(clientAuthoredStatementsByDeclarationV1(copy)).toBe(statements);
    expect(clientAuthoredSitesByDeclarationV1(copy)).toBe(sites);
    // A roster this process did not canonicalize is projected again, to an equal result.
    const plain = { ...roster };
    expect(clientAuthoredStatementsByDeclarationV1(plain)).not.toBe(statements);
    expect(clientAuthoredStatementsByDeclarationV1(plain)).toEqual(statements);
  });

  it("wraps the unchanged call and reports its roster declaration row", async () => {
    const compiled = await compileDeclaration(FILES, MAIN);
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(""))`,
    );
    const [origin, ...rest] = compiled.output.signalFacts.origins;
    expect(rest).toEqual([]);
    expect(origin!.declarationSlot).toBe(MAIN);
    // The emitted first argument IS the plan row's `declarationSlot`: the runtime keys the live
    // origin by the pair the compiler wrote, so the two can never drift.
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(origin!.declarationSlot)}, ` +
        `${JSON.stringify(origin!.originId)}, `,
    );
    expect(compiled.rowText(origin!.declaration)).toBe(
      'const [draft, setDraft] = createSignal("");',
    );
    expect(origin!.transferable).toBe(true);
    expect(origin!.fingerprint).toMatch(/^b3:[0-9a-f]+$/);
    expect(compiled.output.signalFacts.untagged).toEqual([]);
  });

  it("hands the unstripped call to the signal fingerprint", async () => {
    const fingerprintOf = async (call: string): Promise<string | null> => {
      const compiled = await compileDeclaration(
        [
          {
            path: "app/main.tsx",
            source: `import { createSignal } from "solid-js";

export default function App(props: { initial: number }) {
  const [draft, setDraft] = ${call};
  return <input value={String(draft())} onInput={() => setDraft(draft())} />;
}
`,
          },
        ],
        MAIN,
      );
      return compiled.output.signalFacts.origins[0]!.fingerprint;
    };
    // The type argument is read before the TypeScript preset removes it, so a
    // widened literal and its explicit type agree.
    expect(await fingerprintOf("createSignal<number>(props.initial)")).toBe(
      await fingerprintOf("createSignal(0)"),
    );
    expect(await fingerprintOf("createSignal(props.initial)")).toBeNull();
  });

  it("resolves a renamed import specifier and leaves the token image-local", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal as makeState } from "solid-js";

export default function App() {
  const [draft, setDraft] = makeState("");
  return <input value={draft()} />;
}
`,
        },
      ],
      MAIN,
    );
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", makeState(""))`,
    );
    expect(compiled.output.signalFacts.origins).toHaveLength(1);
  });

  it("leaves a declaration without native creations byte-identical to before", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `export default function App() {
  return <p>static</p>;
}
`,
        },
      ],
      MAIN,
    );
    expect(compiled.output.code).not.toContain("_$origin");
    expect(compiled.output.signalFacts.origins).toEqual([]);
  });

  it("leaves an already-initializer-form module, and its native createSignal call, untouched", () => {
    // A module already in ClientModuleInitializer form (`isClientModuleInitializerModule`)
    // keeps its exact bytes; `tagSignalOrigins` never runs for it.
    const source = `import { createSignal } from "solid-js";
export default (client) => {
  const { _$at, _$define, _$ref, _$route, _$notFound, _$sites, _$import, _$namespace } = client;
  function TaskList() {
    const [draft, setDraft] = createSignal("");
    return <div />;
  }
};
`;
    const output = transformDeclaration({
      def: MAIN,
      source,
      slotIds: new Set([MAIN]),
      nfIdOf: () => undefined,
    });
    expect(output.code).toBe(source);
    expect(output.code).not.toContain("_$origin");
    expect(output.signalFacts.origins).toEqual([]);
  });
});

describe("T5C store origin emission", () => {
  it.each(["solid-js", "solid-js/store"])("tags createStore from %s", async (specifier) => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createStore as makeStore } from "${specifier}";
export default function App() {
  const [state, setState] = makeStore({ items: [] });
  return <p>{state.items.length}</p>;
}`,
        },
      ],
      MAIN,
    );
    expect(compiled.output.code).toContain(`_$origin(${JSON.stringify(MAIN)}, "o0", makeStore({`);
    expect(compiled.output.signalFacts.origins).toHaveLength(1);
    expect(compiled.output.signalFacts.origins[0]!.transferable).toBe(true);
    expect(compiled.output.signalFacts.untagged).toEqual([]);
  });

  it("keeps primitive kind and initial shape in the fingerprint", async () => {
    const compile = async (primitive: "createSignal" | "createStore", initial: string) =>
      (
        await compileDeclaration(
          [
            {
              path: "app/main.tsx",
              source: `import { ${primitive} } from "solid-js";
export default function App() {
  const [state] = ${primitive}(${initial});
  return <p>{String(state)}</p>;
}`,
            },
          ],
          MAIN,
        )
      ).output.signalFacts.origins[0]!.fingerprint;
    const store = await compile("createStore", "{ items: [] }");
    expect(store).not.toBeNull();
    expect(store).not.toBe(await compile("createSignal", "{ items: [] }"));
    expect(store).not.toBe(await compile("createStore", "{ items: [], added: 0 }"));
  });

  it("reports an alias as untagged and refuses helper-created store transfer", async () => {
    const aliased = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createStore } from "solid-js";
export default function App() {
  const make = createStore;
  const [state] = make({ items: [] });
  return <p>{state.items.length}</p>;
}`,
        },
      ],
      MAIN,
    );
    expect(aliased.output.signalFacts.origins).toEqual([]);
    expect(aliased.output.signalFacts.untagged).toHaveLength(1);
    const helper = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createStore } from "solid-js";
export default function App() {
  function make() { return createStore({ items: [] }); }
  const [state] = make();
  return <p>{state.items.length}</p>;
}`,
        },
      ],
      MAIN,
    );
    expect(helper.output.signalFacts.origins[0]!.transferable).toBe(false);
  });
});

describe("origin transferability", () => {
  const withInitializer = async (initializer: string): Promise<boolean> => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App(props: { initial: string }) {
  const [draft, setDraft] = createSignal(${initializer});
  return <input value={String(draft())} onInput={() => setDraft(draft())} />;
}
`,
        },
      ],
      MAIN,
    );
    const origin = compiled.output.signalFacts.origins[0];
    if (origin === undefined) throw new Error("no tagged origin");
    return origin.transferable;
  };

  it("marks a function-argument signal non-transferable", async () => {
    expect(await withInitializer("() => props.initial")).toBe(false);
    expect(await withInitializer("function () { return 1; }")).toBe(false);
  });

  it("fails closed on anything the syntax does not settle", async () => {
    expect(await withInitializer("props.initial")).toBe(false);
    expect(await withInitializer("String(props.initial)")).toBe(false);
    expect(await withInitializer("props.initial || (() => 1)")).toBe(false);
  });

  it("marks a syntactic non-function value transferable", async () => {
    expect(await withInitializer("")).toBe(true);
    expect(await withInitializer('""')).toBe(true);
    expect(await withInitializer("0")).toBe(true);
    expect(await withInitializer("[1, 2]")).toBe(true);
    expect(await withInitializer("{ a: 1 }")).toBe(true);
    expect(await withInitializer("1 + 2")).toBe(true);
  });

  it("marks a helper-returned signal non-transferable, unlike a direct slot-body creation", async () => {
    // A creation reachable only through a helper call may run more than once
    // per component instance, so only the slot body's own creations transfer.
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const make = () => createSignal(0);
  const [a] = make();
  const [n] = createSignal(0);
  return <p>{String(a()) + String(n())}</p>;
}
`,
        },
      ],
      MAIN,
    );
    const { origins } = compiled.output.signalFacts;
    expect(origins).toHaveLength(2);
    const helperOrigin = origins.find(
      (row) => compiled.rowText(row.declaration) === "const make = () => createSignal(0);",
    );
    const directOrigin = origins.find(
      (row) => compiled.rowText(row.declaration) === "const [n] = createSignal(0);",
    );
    expect(helperOrigin).toBeDefined();
    expect(directOrigin).toBeDefined();
    expect(helperOrigin!.transferable).toBe(false);
    expect(directOrigin!.transferable).toBe(true);
  });
});

describe("origin declaration addressing", () => {
  const appSource = (rows: readonly string[]): SourceFile =>
    Object.freeze({
      path: "app/main.tsx",
      source: `import { createSignal } from "solid-js";

export default function App() {
${rows.map((row) => `  ${row}`).join("\n")}
  return <p>rows</p>;
}
`,
    });

  const BASE = Object.freeze([
    "const [count, setCount] = createSignal(0);",
    'const [name, setName] = createSignal("x");',
  ]);

  it("reports the statement that contains the call, not the binder name", async () => {
    const base = await compileDeclaration([appSource(BASE)], MAIN);
    const renamed = await compileDeclaration(
      [
        appSource([
          "const [tally, setTally] = createSignal(0);",
          'const [name, setName] = createSignal("x");',
        ]),
      ],
      MAIN,
    );

    expect(base.output.signalFacts.origins.map((row) => base.rowText(row.declaration))).toEqual([
      "const [count, setCount] = createSignal(0);",
      'const [name, setName] = createSignal("x");',
    ]);
    expect(
      renamed.output.signalFacts.origins.map((row) => renamed.rowText(row.declaration)),
    ).toEqual([
      "const [tally, setTally] = createSignal(0);",
      'const [name, setName] = createSignal("x");',
    ]);
    // Same roster position, different content: the address is positional.
    expect(renamed.output.signalFacts.origins.map((row) => row.declaration.ref.siteId)).toEqual(
      base.output.signalFacts.origins.map((row) => row.declaration.ref.siteId),
    );
  });

  it("resolves a statement the printer records at its line start", async () => {
    // `printTopLevelDeclWithSites` records an indented statement from before
    // its indentation, so the token column misses and column 1 answers. Both
    // conventions must reach the same row, or the address silently degrades to
    // the enclosing component.
    const printed = await compileDeclaration([appSource(BASE)], MAIN, {
      printerStatementStarts: true,
    });
    expect(
      printed.output.signalFacts.origins.map((row) => [
        row.declaration.ref.container.kind,
        printed.rowText(row.declaration),
      ]),
    ).toEqual([
      ["declaration", "const [count, setCount] = createSignal(0);"],
      ["declaration", 'const [name, setName] = createSignal("x");'],
    ]);
    expect(printed.output.signalFacts.untagged).toEqual([]);
  });

  it("follows a reorder instead of the creation ordinal", async () => {
    const reordered = await compileDeclaration(
      [
        appSource([
          'const [name, setName] = createSignal("x");',
          "const [count, setCount] = createSignal(0);",
        ]),
      ],
      MAIN,
    );
    expect(
      reordered.output.signalFacts.origins.map((row) => reordered.rowText(row.declaration)),
    ).toEqual([
      'const [name, setName] = createSignal("x");',
      "const [count, setCount] = createSignal(0);",
    ]);
  });

  it("skips a statement inserted above rather than counting creations", async () => {
    const inserted = await compileDeclaration(
      [
        appSource([
          "const label = 'a';",
          "const [count, setCount] = createSignal(0);",
          "const step = 2;",
          'const [name, setName] = createSignal("x");',
        ]),
      ],
      MAIN,
    );
    const origins = inserted.output.signalFacts.origins;
    expect(origins.map((row) => inserted.rowText(row.declaration))).toEqual([
      "const [count, setCount] = createSignal(0);",
      'const [name, setName] = createSignal("x");',
    ]);
    // The creation-order reading — the nth declaration row of the slot — is a
    // different answer, so a mutation that keys by creation order fails here.
    const declarationRows = inserted.rowsOf(MAIN).filter((row) => row.kind === "declaration");
    expect(origins.map((row) => row.declaration.ref.siteId)).not.toEqual(
      declarationRows.slice(0, origins.length).map((row) => row.ref.siteId),
    );
  });

  it("addresses a creation nested inside a callback by its own statement", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal, createEffect } from "solid-js";

export default function App() {
  const [count, setCount] = createSignal(0);
  createEffect(
    () => count(),
    () => {
      const [tick, setTick] = createSignal(2);
      setTick(tick() + 1);
    }
  );
  return <p>{String(count())}</p>;
}
`,
        },
      ],
      MAIN,
    );
    expect(
      compiled.output.signalFacts.origins.map((row) => compiled.rowText(row.declaration)),
    ).toEqual([
      "const [count, setCount] = createSignal(0);",
      "const [tick, setTick] = createSignal(2);",
    ]);
  });

  it("reports the same declaration address for two creations in one statement", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const pair = [createSignal(0), createSignal(1)];
  return <p>{String(pair.length)}</p>;
}
`,
        },
      ],
      MAIN,
    );
    const { origins } = compiled.output.signalFacts;
    expect(origins).toHaveLength(2);
    // Distinct tokens, but the daemon's one-origin-per-row refusal depends on
    // both reporting the same statement address.
    expect(origins[0]!.originId).not.toBe(origins[1]!.originId);
    expect(origins[0]!.declaration).toEqual(origins[1]!.declaration);
    expect(compiled.rowText(origins[0]!.declaration)).toBe(
      "const pair = [createSignal(0), createSignal(1)];",
    );
  });
});

describe("untagged creations", () => {
  it("records an alias and a spread call, and leaves a foreign creation alone", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";
import { createSignal as foreignSignal } from "other-lib";

export default function App() {
  const make = createSignal;
  const [spread, setSpread] = createSignal(...[1]);
  const [foreign, setForeign] = foreignSignal(3);
  const [ok, setOk] = createSignal(0);
  return <p>{String(ok()) + String(spread()) + String(foreign()) + String(make)}</p>;
}
`,
        },
      ],
      MAIN,
    );
    const { origins, untagged } = compiled.output.signalFacts;
    expect(origins).toHaveLength(1);
    expect(compiled.rowText(origins[0]!.declaration)).toBe("const [ok, setOk] = createSignal(0);");
    expect(compiled.output.code).not.toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(...[1]))`,
    );
    expect(compiled.output.code).toContain("foreignSignal(3)");
    expect(untagged).toHaveLength(2);
    expect(untagged.map((row) => row.declarationSlot)).toEqual([MAIN, MAIN]);
    expect(untagged.map((row) => compiled.rowText(row.site!))).toEqual([
      "const make = createSignal;",
      "const [spread, setSpread] = createSignal(...[1]);",
    ]);
  });

  it("reports no site when the roster has no statement row for the call", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const [ok, setOk] = createSignal(0);
  return <p>{String(ok())}</p>;
}
`,
        },
      ],
      MAIN,
    );
    // Re-run with the statement roster withheld: the creation is still wrapped,
    // because import provenance alone decides the wrap. Only the
    // fact changes: no row addresses the call, so it reports untagged and its
    // token is simply absent from the plan's origins.
    const withheld = transformDeclaration({
      def: MAIN,
      source: compiled.source,
      slotIds: new Set([MAIN]),
      nfIdOf: () => undefined,
      authoredStatements: Object.freeze([]),
    });
    expect(withheld.signalFacts.origins).toEqual([]);
    expect(withheld.signalFacts.untagged).toEqual([{ declarationSlot: MAIN, site: null }]);
    expect(withheld.code).toContain(`_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(0))`);
    expect(withheld.signalOriginTags).toBe(1);
  });

  it("emits the same bytes with and without a statement roster, and at a second head", async () => {
    // The roster is minted per accepted head. If it reached emitted bytes, the
    // same source would take a different executable owner identity on a cold
    // compile, a retained partition and a recovery rebuild, and recovery would
    // refuse its own accepted root.
    const FILE: SourceFile = Object.freeze({
      path: "app/main.tsx",
      source: `import { createSignal } from "solid-js";

export default function App() {
  const [ok, setOk] = createSignal(0);
  const [draft, setDraft] = createSignal("");
  return <p>{String(ok()) + draft() + String(typeof setOk) + String(typeof setDraft)}</p>;
}
`,
    });
    const compiled = await compileDeclaration([FILE], MAIN);
    const withheld = transformDeclaration({
      def: MAIN,
      source: compiled.source,
      slotIds: new Set([MAIN]),
      nfIdOf: () => undefined,
      authoredStatements: Object.freeze([]),
    });
    expect(withheld.code).toBe(compiled.output.code);
    expect(withheld.signalOriginTags).toBe(compiled.output.signalOriginTags);
    expect(compiled.output.signalOriginTags).toBe(2);
    // The facts, unlike the bytes, do depend on the roster.
    expect(compiled.output.signalFacts.origins).toHaveLength(2);
    expect(withheld.signalFacts.origins).toEqual([]);

    // A DIFFERENT accepted head over the same source: a different roster id and
    // different addresses, and the identical bytes. The slot the origin wrap now
    // binds is part of those bytes, so this is what keeps it head-independent —
    // it is source-decided (`<modulePath>#<localName>`), exactly like the
    // `_$define` and `_$sites` slot literals beside it.
    const second = await compileDeclaration([FILE], MAIN, {
      head: { ...HEAD, sessionId: "signal-origin-test-2", seq: 1 },
    });
    expect(second.roster.rosterId).not.toBe(compiled.roster.rosterId);
    expect(second.output.code).toBe(compiled.output.code);
    expect(second.output.signalOriginTags).toBe(compiled.output.signalOriginTags);
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(0))`,
    );
  });

  it("dedupes two content-identical statements into one untagged row, and proves the codec accepts only the dedupe", async () => {
    // Both statements print identical text, so the NF content id is
    // ambiguous between them: neither is tagged, and the manifest codec
    // refuses a duplicate `(declarationSlot, site)` key, so the compiler
    // must report exactly one row with `site: null`.
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App(props: { a: boolean; b: boolean }) {
  let v = 0;
  if (props.a) { const [n, setN] = createSignal(0); v = n(); }
  if (props.b) { const [n, setN] = createSignal(0); v = n(); }
  return <p>{String(v)}</p>;
}
`,
        },
      ],
      MAIN,
    );
    expect(compiled.output.signalFacts.origins).toEqual([]);
    const { untagged } = compiled.output.signalFacts;
    expect(untagged).toEqual([{ declarationSlot: MAIN, site: null }]);
    // Both calls are still wrapped: provenance decides the wrap, and an
    // ambiguous address only withholds the origin row.
    expect(compiled.output.signalOriginTags).toBe(2);
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(0))`,
    );
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o1", createSignal(0))`,
    );

    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: {
        sessionId: "signal-origin-untagged-codec",
        walEpoch: "v1",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      },
      acceptedRevisionId: `apr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      acceptedTransitionId: `apt3_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      rosterId: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const imageId = asReleaseImageId(`b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
    const empty = emptyRuntimeSignalPlanV1(sourceTarget, imageId, null);

    // The compiler's actual (deduped) output is codec-safe.
    const stamped = untagged.map((row) => ({
      ...row,
      site: row.site === null ? null : { rosterId: sourceTarget.rosterId, ref: row.site.ref },
    }));
    const plan = runtimeSignalPlanV1({ ...empty, untagged: stamped });
    expect(plan.untagged).toEqual(stamped);

    // The raw, pre-dedup pair the compiler saw (one row per occurrence) is
    // exactly what the codec refuses, which is why the compiler dedupes it.
    expect(() => runtimeSignalPlanV1({ ...empty, untagged: [...stamped, ...stamped] })).toThrow(
      /duplicated/,
    );
  });

  it("collapses two alias references in one statement into one untagged row", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const a = createSignal, b = createSignal;
  return <p>{String(typeof a) + String(typeof b)}</p>;
}
`,
        },
      ],
      MAIN,
    );
    const { untagged } = compiled.output.signalFacts;
    // The roster addresses each declarator on its own, so the whole
    // `const a = ..., b = ...;` statement matches no row. Only the nearest
    // statement may answer, so both report `site: null` and collapse.
    expect(untagged).toHaveLength(1);
    expect(untagged[0]!.declarationSlot).toBe(MAIN);
    expect(untagged[0]!.site).toBeNull();
  });

  it("never lets a creation in a multi-declarator statement claim its component's row", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const label = "n", [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{label + String(count())}</button>;
}
`,
        },
      ],
      MAIN,
    );
    // An origin addressed at the enclosing `App` row would sit alone there in
    // both revisions, and the daemon would pair it with any other lone signal.
    expect(compiled.output.signalFacts.origins).toEqual([]);
    expect(compiled.output.signalFacts.untagged).toEqual([{ declarationSlot: MAIN, site: null }]);
    // Wrapped all the same: the wrap is source-determined, and withholding the
    // origin row is what keeps the daemon from pairing it.
    expect(compiled.output.code).toContain(
      `_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(0))`,
    );
    expect(compiled.output.signalOriginTags).toBe(1);
  });

  it("reports a namespace-import call at its own statement, not tagged and not sited nowhere", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import * as Solid from "solid-js";

export default function App() {
  const [a, setA] = Solid.createSignal(0);
  return <p>{String(a()) + String(typeof setA)}</p>;
}
`,
        },
      ],
      MAIN,
    );
    expect(compiled.output.code).not.toContain("_$origin");
    expect(compiled.output.signalFacts.origins).toEqual([]);
    const { untagged } = compiled.output.signalFacts;
    expect(untagged).toHaveLength(1);
    expect(untagged[0]!.site).not.toBeNull();
    expect(compiled.rowText(untagged[0]!.site!)).toBe("const [a, setA] = Solid.createSignal(0);");
  });
});

describe("chain-link placement", () => {
  const ROW: SourceFile = Object.freeze({
    path: "app/row.tsx",
    source: `export function Row(props: { label: string }) {
  return <li>{props.label}</li>;
}
`,
  });
  const CARD: SourceFile = Object.freeze({
    path: "app/card.tsx",
    source: `export function Card(props: { children?: Children }) {
  return <div>{props.children}</div>;
}
`,
  });
  const BOX: SourceFile = Object.freeze({
    path: "app/box.tsx",
    source: `export function Box(props: { children?: Children }) {
  return <section>{props.children}</section>;
}
`,
  });

  it("proves body, wrapper, nested-receiver and For/Show placements", async () => {
    const compiled = await compileDeclaration(
      [
        ROW,
        CARD,
        BOX,
        {
          path: "app/main.tsx",
          source: `import { createSignal, Show, For } from "solid-js";
import { Row } from "./row";
import { Card } from "./card";
import { Box } from "./box";

export default function App() {
  const [count, setCount] = createSignal(0);
  return (
    <div>
      <Row label="plain" />
      <Box><Card><Row label="nested" /></Card></Box>
      <Show when={count() > 0} fallback={<Row label="none" />}>
        <For each={[1, 2]} keyed={(n) => n}>
          {(n) => <Row label={String(n)} />}
        </For>
      </Show>
    </div>
  );
}
`,
        },
      ],
      MAIN,
    );
    const links = compiled.output.signalFacts.links;
    const placementAt = (snippet: string): EmittedChainLinkV1 =>
      linkFor(links, siteIdAt(compiled, snippet));

    // Body: the site sits directly under an intrinsic element.
    expect(placementAt('<Row label="plain" />')).toMatchObject({
      kind: "site",
      placement: { kind: "body" },
    });
    // Wrapper and nested receivers: receivers are listed outermost first.
    expect(placementAt("<Box>")).toMatchObject({ kind: "site", placement: { kind: "body" } });
    expect(placementAt("<Card>").placement).toEqual({
      kind: "passed-children",
      receivers: ["app/box.tsx#Box"],
    });
    expect(placementAt('<Row label="nested" />').placement).toEqual({
      kind: "passed-children",
      receivers: ["app/box.tsx#Box", "app/card.tsx#Card"],
    });
    // For and Show: the `For` site and its row body, plus the `Show` branch above it.
    expect(placementAt("<Show when=")).toMatchObject({
      kind: "show",
      placement: { kind: "body" },
    });
    expect(placementAt("<For each=")).toMatchObject({
      kind: "for",
      placement: { kind: "body" },
    });
    expect(placementAt("<Row label={String(n)} />").placement).toEqual({ kind: "body" });
    // A non-children prop is a render prop, never a proved branch.
    expect(placementAt('<Row label="none" />').placement).toEqual({
      kind: "unproved",
      why: "render-prop",
    });
    expect(links).toHaveLength(Object.keys(compiled.output.sites).length);
  });

  it("leaves a helper-function, a callback and a foreign receiver unproved", async () => {
    const compiled = await compileDeclaration(
      [
        ROW,
        {
          path: "app/main.tsx",
          source: `import { Row } from "./row";
import { Panel } from "other-lib";

export default function App() {
  const helper = () => <Row label="helper" />;
  return (
    <div>
      {helper()}
      {[1, 2].map((n) => <Row label={String(n)} />)}
      <Panel><Row label="foreign" /></Panel>
    </div>
  );
}
`,
        },
      ],
      MAIN,
    );
    const reasons = compiled.output.signalFacts.links
      .filter((link) => link.placement.kind === "unproved")
      .map((link) => (link.placement as { why: string }).why)
      .sort();
    expect(reasons).toEqual(["callback", "foreign-receiver", "helper-function"]);
  });

  it("never reads a Repeat row as the slot body", async () => {
    const compiled = await compileDeclaration(
      [
        ROW,
        {
          path: "app/main.tsx",
          source: `import { Repeat } from "solid-js";
import { Row } from "./row";

export default function App() {
  return (
    <div>
      <Repeat count={2}>{(n) => <Row label={String(n)} />}</Repeat>
    </div>
  );
}
`,
        },
      ],
      MAIN,
    );
    // `Repeat` sits in the slot body; its per-position row may not.
    const placements = compiled.output.signalFacts.links
      .map((link) =>
        link.placement.kind === "unproved" ? link.placement.why : link.placement.kind,
      )
      .sort();
    expect(placements).toEqual(["body", "render-prop"]);
  });

  it("reports an index kind for a non-keyed For, never single-shot", async () => {
    const compiled = await compileDeclaration(
      [
        ROW,
        {
          path: "app/main.tsx",
          source: `import { For } from "solid-js";
import { Row } from "./row";

export default function App() {
  return (
    <div>
      <For each={[1, 2]} keyed={false}>
        {(n) => <Row label={String(n)} />}
      </For>
    </div>
  );
}
`,
        },
      ],
      MAIN,
    );
    const forLink = compiled.output.signalFacts.links.find(
      (link) => link.kind === "for" || link.kind === "index",
    );
    expect(forLink).toBeDefined();
    expect(forLink!.kind).toBe("index");
  });
});

describe("identity-port differential", () => {
  const COUNTER_SLOT = "app/main.tsx#Counter" as SlotId;
  const COUNTER = `import { createSignal, createEffect } from "solid-js";

export default function Counter(props: { report: (value: number) => void }) {
  const [count, setCount] = createSignal(0);
  createEffect(() => count(), (value) => {
    props.report(value);
  });
  return { count, setCount };
}
`;

  interface CounterApi {
    readonly count: () => number;
    readonly setCount: (next: number | ((prior: number) => number)) => void;
  }

  /** Same script against both bodies: initial read, plain write, updater write. */
  function exercise(make: (props: { report: (value: number) => void }) => CounterApi): {
    readonly reported: number[];
    readonly read: number[];
  } {
    const reported: number[] = [];
    const read: number[] = [];
    let api!: CounterApi;
    const dispose = createRoot((disposeRoot) => {
      api = make({
        report: (value) => {
          reported.push(value);
        },
      });
      return disposeRoot;
    });
    // Writes stay outside the owned scope; the kernel refuses an owned write.
    flush();
    read.push(api.count());
    api.setCount(1);
    flush();
    read.push(api.count());
    api.setCount((prior) => prior + 41);
    flush();
    read.push(api.count());
    dispose();
    return { reported, read };
  }

  it("runs the tagged body exactly as stock Solid outside a patch attempt", () => {
    const declarationStart = lineColOf(COUNTER, COUNTER.indexOf("const [count"));
    const contentId = `b3:${"c".repeat(32)}` as const;
    const ref = Object.freeze({
      container: Object.freeze({
        kind: "declaration" as const,
        declaration: Object.freeze({
          scope: "module" as const,
          modulePath: "app/main.tsx",
          localName: "Counter",
        }),
      }),
      siteId: "s1",
    });
    const output = transformDeclaration({
      def: COUNTER_SLOT,
      source: COUNTER,
      slotIds: new Set([COUNTER_SLOT]),
      nfIdOf: (line, column) =>
        line === declarationStart.line && column === declarationStart.column
          ? { id: contentId, startLine: line, startColumn: column }
          : undefined,
      authoredStatements: Object.freeze([
        Object.freeze({ ref, contentId, kind: "declaration" as const }),
      ]),
    });
    expect(output.signalFacts.origins).toHaveLength(1);
    expect(output.code).toContain(
      `_$origin(${JSON.stringify(COUNTER_SLOT)}, "o0", createSignal(0))`,
    );

    const store = installClientExecution();
    try {
      const passthrough: { slot: SlotId; received: unknown; returned: unknown }[] = [];
      let emittedBody: ((props: never) => CounterApi) | undefined;
      const initializer = new Function(
        "createSignal",
        "createEffect",
        output.code.replace(/^import[^\n]*\n/gm, "").replace("export default", "return"),
      )(createSignal, createEffect) as (client: unknown) => void;
      initializer({
        ...store,
        _$define: (_slot: SlotId, value: unknown) => {
          emittedBody = value as (props: never) => CounterApi;
        },
        _$origin: (declarationSlot: SlotId, originId: string, pair: unknown) => {
          const returned = store._$origin(declarationSlot, originId, pair);
          passthrough.push({ slot: declarationSlot, received: pair, returned });
          return returned;
        },
      });
      if (emittedBody === undefined) throw new Error("the emitted module defined no body");

      const stock = (props: { report: (value: number) => void }): CounterApi => {
        const [count, setCount] = createSignal(0);
        createEffect(
          () => count(),
          (value: number) => {
            props.report(value);
          },
        );
        return { count, setCount };
      };

      const emittedRun = exercise(emittedBody as unknown as typeof stock);
      const stockRun = exercise(stock);
      expect(emittedRun).toEqual(stockRun);
      expect(emittedRun.read).toEqual([0, 1, 42]);
      // The port returns the pair Solid created — never a copy, never another pair.
      expect(passthrough).toHaveLength(1);
      // The emitted call names the AUTHORING declaration, not whatever body is executing.
      expect(passthrough[0]!.slot).toBe(COUNTER_SLOT);
      expect(passthrough[0]!.returned).toBe(passthrough[0]!.received);
      expect(Array.isArray(passthrough[0]!.received)).toBe(true);
    } finally {
      store.dispose();
    }
  });
});

describe("emission pinned against the stock compile", () => {
  const CONTROL_FLOW: SourceFile = Object.freeze({
    path: "app/main.tsx",
    source: `import { createSignal, Show, For } from "solid-js";

export default function App() {
  const [draft, setDraft] = createSignal("");
  const [items, setItems] = createSignal([]);
  return (
    <section>
      <input value={draft()} onInput={(e) => setDraft(e.target.value)} />
      <Show when={items().length > 0} fallback={<p>No tasks</p>}>
        <ul>
          <For each={items()} keyed={(item) => item.id}>
            {(item) => <li>{item.title}</li>}
          </For>
        </ul>
      </Show>
    </section>
  );
}
`,
  });

  it("changes nothing but the origin wrapper, keeping lazy children and deferred props", async () => {
    const tagged = await compileDeclaration([CONTROL_FLOW], MAIN);
    // The same declaration with the statement roster withheld. The roster is
    // minted per accepted head, so it must not reach the bytes: the emission is
    // byte-identical and only the reported facts differ.
    const withheld = transformDeclaration({
      def: MAIN,
      source: CONTROL_FLOW.source,
      slotIds: new Set([MAIN]),
      nfIdOf: tagged.nfIdOf,
      authoredSites: tagged.authoredSites,
    });
    expect(tagged.output.signalFacts.origins).toHaveLength(2);
    expect(withheld.signalFacts.origins).toEqual([]);
    expect(withheld.code).toBe(tagged.output.code);

    // The tag costs exactly two things: the wrapper and the destructure key.
    // The stock control is the tagged emission with those two removed, so the
    // backend comparison below is about the wrapper alone.
    const strip = (code: string): string =>
      code
        .replace(/_\$origin\("[^"]+", "o\d+", (createSignal\([^)]*\))\)/g, "$1")
        .replace(/,\n\s*_\$origin\n/, "\n");
    const stock = strip(tagged.output.code);
    expect(stock).not.toContain("_$origin");

    const backend = await jsxBackendTransform(tagged.output.code, "app/main.tsx");
    const stockBackend = await jsxBackendTransform(stock, "app/main.tsx");
    expect(strip(backend)).toBe(stockBackend);
    // Lazy child getters and deferred props survive the tag.
    expect(backend).toMatch(/get children\s*\(/);
    expect(backend).toMatch(/get when\s*\(/);
    expect(backend).toMatch(/get fallback\s*\(/);
    expect(backend).toMatch(/get each\s*\(/);
    expect(backend).toMatch(/keyed:\s*item\s*=>\s*item\.id/);
    expect(backend).not.toMatch(/\.\.\.\s*props\b/);
    expect(backend).not.toMatch(/children:\s*props\.children/);
    expect(backend).toContain(`_$origin(${JSON.stringify(MAIN)}, "o0", createSignal(""))`);
    expect(backend).toContain(`_$origin(${JSON.stringify(MAIN)}, "o1", createSignal([]))`);
  });
});

describe("canonical order", () => {
  it("sorts origins by declaration slot then token and links by slot then site", async () => {
    const compiled = await compileDeclaration(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";

export default function App() {
  const [a, setA] = createSignal(0);
  const [b, setB] = createSignal(1);
  const [c, setC] = createSignal(2);
  return <p>{String(a()) + String(b()) + String(c())}</p>;
}
`,
        },
      ],
      MAIN,
    );
    const { origins, links } = compiled.output.signalFacts;
    expect(origins.map((row) => row.originId)).toEqual(["o0", "o1", "o2"]);
    expect(
      [...origins].sort((left, right) =>
        left.originId < right.originId ? -1 : left.originId > right.originId ? 1 : 0,
      ),
    ).toEqual([...origins]);
    expect(links).toEqual([]);
  });
});
