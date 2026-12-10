import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  forEachChild,
  INTERPRETER_ORIGIN_NF_READER as reader,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  normalizeProjectSourcesForDerive,
  deriveAuthenticatedAuthoredSiteRows,
} from "@karst/authoring/program-admission";
import {
  programAuthoredSiteRosterV1,
  interpreterSourceOriginForCallV1,
  bindInterpreterUnitSourceOriginsV1,
  composeInterpreterSourceOriginsFromUnitsV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  verifyInterpreterStateCorrespondenceV1,
  authoredSiteOperationPairsV1,
  authoredSiteRefKey,
  nfRecordIdOf,
  ownCatalogSourceRelationV1,
  type AuthoredSiteOperationPairV1,
  type AuthoredSiteRosterRow,
  type CatalogSourceSiteV1,
  type InterpreterRecordCorrespondenceV1,
  type InterpreterSourceOriginsV1,
  type InterpreterUnitSourceOriginsV1,
} from "@karst/atlas";

/** Two installed UI packages a program may import components from. */
const KITS = new Map([
  ["ui-kit", new Set(["Badge", "Button"])],
  ["other-kit", new Set(["Button"])],
]);

async function origins(source: string) {
  const files = [{ path: "karst-programs/demo/Main.tsx", source }];
  const norm = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: KITS,
  });
  const roster = programAuthoredSiteRosterV1({
    basis: {
      kind: "program",
      programId: "demo",
      revisionId: null,
      sourceId: hashCanonicalId("b3:", new TextEncoder().encode(source)) as `b3:${string}`,
    },
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  return {
    norm,
    roster,
    material: bindOrigins(
      roster,
      norm.files.map((file) => ({ path: file.path, module: file.nf })),
    ),
  };
}

/** A host's origin set: each module's own rows bound from its NF, under the roster's id. */
function bindOrigins(
  roster: { readonly rosterId: `b3:${string}`; readonly rows: readonly AuthoredSiteRosterRow[] },
  modules: readonly { readonly path: string; readonly module: NormNode }[],
) {
  return composeInterpreterSourceOriginsFromUnitsV1({
    rosterId: roster.rosterId,
    units: modules.map(({ path, module }) =>
      bindInterpreterUnitSourceOriginsV1({
        path,
        module,
        sites: roster.rows.filter((row) => rowPath(row) === path),
        reader,
      }),
    ),
  });
}

/** The record-keyed correspondence between two origin sets, each record named by its roster id. */
function correspond(
  previous: InterpreterSourceOriginsV1,
  next: InterpreterSourceOriginsV1,
  evidence: Partial<
    Pick<
      InterpreterRecordCorrespondenceV1,
      "breaks" | "catalogPairs" | "catalogResets" | "sitePairs" | "batchRows"
    >
  > = {},
) {
  const before = recordId(`previous ${previous.roster.rosterId}`);
  const after = recordId(`next ${next.roster.rosterId}`);
  return deriveInterpreterStateCorrespondenceFromRecordsV1({
    previous: { recordId: before, origins: previous },
    next: { recordId: after, origins: next },
    evidence: { previous: before, next: after, step: "accepted", breaks: [], ...evidence },
  });
}

function catalogSite(
  material: InterpreterSourceOriginsV1,
  kind: CatalogSourceSiteV1["kind"] = "createSignal",
): CatalogSourceSiteV1 {
  const origin = material.origins.find(
    (row) => row.kind === (kind === "component" ? "component" : "host-call"),
  )!;
  const row = material.roster.rows.find(
    (row) => authoredSiteRefKey(row.ref) === authoredSiteRefKey(origin.site),
  )!;
  return {
    modulePath: origin.modulePath,
    occurrence: [...row.occurrencePath.map((step) => step.index), ...origin.relativePath],
    kind,
  };
}

function catalogTransition(previous: InterpreterSourceOriginsV1, next: InterpreterSourceOriginsV1) {
  return {
    catalogPairs: [{ previous: catalogSite(previous), next: catalogSite(next) }],
    catalogResets: { previous: [], next: [] },
  };
}

const rowPath = (row: AuthoredSiteRosterRow): string =>
  row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
/** What a host holds: each interpreted unit's module and its own site rows, under the issuer's roster id. */
async function unitOrigins(files: readonly { path: string; source: string }[]) {
  const norm = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const roster = programAuthoredSiteRosterV1({
    basis: {
      kind: "program",
      programId: "demo",
      revisionId: null,
      sourceId: hashCanonicalId(
        "b3:",
        new TextEncoder().encode(JSON.stringify(files)),
      ) as `b3:${string}`,
    },
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const modules = norm.files.map((file) => ({
    path: file.path,
    module: file.nf,
    sites: roster.rows.filter((row) => rowPath(row) === file.path),
  }));
  return { norm, roster, modules, units: bindOrigins(roster, [...modules].reverse()) };
}
const recordId = (label: string) => nfRecordIdOf(new TextEncoder().encode(label));

describe("interpreted source origins from received units", () => {
  const files = (title: string) => [
    {
      path: "karst-programs/demo/Main.tsx",
      source: `import { createSignal } from "solid-js"; import { Child } from "./Child"; export function Card() { const [count] = createSignal(0); return <p title="${title}"><Child />{count()}</p>; }`,
    },
    {
      path: "karst-programs/demo/Child.tsx",
      source:
        "function state(value: number) { return value; } export function Child() { const n = state(1); return <b>{n}</b>; }",
    },
  ];

  it("composes a successor's origins from an unchanged unit's retained binding, equal to binding every unit", async () => {
    const before = await unitOrigins(files("before"));
    const after = await unitOrigins(files("after"));
    expect(after.roster.rosterId).not.toBe(before.roster.rosterId);
    const childPath = before.modules.find((row) => row.path.endsWith("Child.tsx"))!.path;
    const retained = bindInterpreterUnitSourceOriginsV1({
      ...before.modules.find((row) => row.path === childPath)!,
      reader,
    });
    const main = after.modules.find((row) => row.path !== childPath)!;
    const composed = composeInterpreterSourceOriginsFromUnitsV1({
      rosterId: after.roster.rosterId,
      units: [bindInterpreterUnitSourceOriginsV1({ ...main, reader }), retained],
    });
    // Origin ids omit the roster id: the unchanged module keeps its ids, and the composition equals
    // binding every unit of the successor.
    expect(composed.origins).toEqual(after.units.origins);
    const ids = (material: InterpreterSourceOriginsV1) =>
      material.origins.filter((row) => row.modulePath === childPath).map((row) => row.originId);
    expect(ids(after.units).length).toBeGreaterThan(0);
    expect(ids(after.units)).toEqual(ids(before.units));
    expect(composed.roster.rosterId).toBe(after.roster.rosterId);
    for (const origin of composed.origins) {
      expect(
        interpreterSourceOriginForCallV1(
          composed,
          origin.modulePath,
          origin.nodeId,
          origin.owner,
          origin.binding,
        ),
      ).toEqual(
        interpreterSourceOriginForCallV1(
          after.units,
          origin.modulePath,
          origin.nodeId,
          origin.owner,
          origin.binding,
        ),
      );
    }
    // One retained binding composes into several records, and a unit appears once per record.
    expect(
      composeInterpreterSourceOriginsFromUnitsV1({
        rosterId: before.roster.rosterId,
        units: [retained],
      }).origins,
    ).toEqual(before.units.origins.filter((row) => row.modulePath === childPath));
    expect(() =>
      composeInterpreterSourceOriginsFromUnitsV1({
        rosterId: after.roster.rosterId,
        units: [retained, retained],
      }),
    ).toThrow("duplicate interpreter origin module");
    expect(() =>
      composeInterpreterSourceOriginsFromUnitsV1({
        rosterId: after.roster.rosterId,
        units: [{ ...retained }],
      }),
    ).toThrow("retained evidence");
  });

  it("keeps the NF occurrence checks and refuses rows filed under another module", async () => {
    const before = await unitOrigins(files("before"));
    const after = await unitOrigins(files("after"));
    const main = before.modules.find((row) => row.path.endsWith("Main.tsx"));
    const child = before.modules.find((row) => row.path.endsWith("Child.tsx"));
    const nextMain = after.modules.find((row) => row.path === main!.path)!;
    expect(() =>
      bindInterpreterUnitSourceOriginsV1({ ...main!, module: nextMain.module, reader }),
    ).toThrow("content disagrees");
    expect(() =>
      bindInterpreterUnitSourceOriginsV1({
        ...main!,
        sites: [...main!.sites, ...child!.sites],
        reader,
      }),
    ).toThrow("names another module");
    expect(() =>
      composeInterpreterSourceOriginsFromUnitsV1({
        rosterId: "b3:short" as `b3:${string}`,
        units: [bindInterpreterUnitSourceOriginsV1({ ...main!, reader })],
      }),
    ).toThrow("not canonical");
  });

  it("derives state correspondence from evidence keyed by record ids with an explicit step", async () => {
    const before = await unitOrigins(files("before"));
    const after = await unitOrigins(files("after"));
    const expected = correspond(before.units, after.units).pairs;
    expect(expected.length).toBeGreaterThan(0);
    const previous = { recordId: recordId("record-a"), origins: before.units };
    const next = { recordId: recordId("record-b"), origins: after.units };
    for (const step of ["accepted", "candidate"] as const) {
      const evidence = { previous: previous.recordId, next: next.recordId, step, breaks: [] };
      const proof = deriveInterpreterStateCorrespondenceFromRecordsV1({ previous, next, evidence });
      expect(proof.pairs).toEqual(expected);
      expect(verifyInterpreterStateCorrespondenceV1(proof, before.units, after.units)).toBe(proof);
      expect(() =>
        verifyInterpreterStateCorrespondenceV1(
          proof,
          bindOrigins(before.roster, before.modules),
          after.units,
        ),
      ).toThrow("different endpoints");
      expect(() =>
        deriveInterpreterStateCorrespondenceFromRecordsV1({
          previous,
          next,
          evidence: { ...evidence, previous: recordId("record-c") },
        }),
      ).toThrow("different NF records");
    }
    // An explicit break and catalog evidence ride in the same record-keyed value.
    const call = before.units.origins.find(
      (row) => row.modulePath.endsWith("Child.tsx") && row.kind === "host-call",
    )!;
    const broken = deriveInterpreterStateCorrespondenceFromRecordsV1({
      previous,
      next,
      evidence: {
        previous: previous.recordId,
        next: next.recordId,
        step: "accepted",
        breaks: [{ scope: "component", path: call.modulePath, component: "Child", name: "n" }],
      },
    });
    expect(broken.pairs.some((pair) => pair.previous === call.originId)).toBe(false);
    expect(() =>
      deriveInterpreterStateCorrespondenceFromRecordsV1({
        previous,
        next,
        evidence: {
          previous: previous.recordId,
          next: next.recordId,
          step: "accepted",
          breaks: [],
          catalogPairs: [],
        },
      }),
    ).toThrow("pairs and reset exclusions");
  });
});

describe("state correspondence over changed modules", () => {
  const MAIN = "karst-programs/demo/Main.tsx";
  const CHILD = "karst-programs/demo/Child.tsx";
  const BADGE = "karst-programs/demo/Badge.tsx";
  const main = (head = 'import { Child } from "./Child";', body = "<Child /><Child />") =>
    `import { createSignal } from "solid-js"; ${head} export function Card() { const [count] = createSignal(0); return <main>${body}{count()}</main>; }`;
  const child = (tag = "<b>") =>
    `import { createSignal } from "solid-js"; export function Child() { const [n] = createSignal(1); return ${tag}{n()}</b>; }`;
  const badge =
    'import { createSignal } from "solid-js"; export function Badge() { const [m] = createSignal(2); return <i>{m()}</i>; }';
  type Files = Readonly<Record<string, string>>;
  /**
   * A host that keeps an unchanged unit's bound origins, as the browser does, beside the same
   * record with every unit bound afresh (whose derivation is the full one).
   */
  const host = () => {
    const kept = new Map<string, { key: string; unit: InterpreterUnitSourceOriginsV1 }>();
    return async (files: Files) => {
      const { roster, modules } = await unitOrigins(
        Object.entries(files).map(([path, source]) => ({ path, source })),
      );
      const units = modules.map((module) => {
        const key = JSON.stringify([module.module.id, module.sites]);
        const prior = kept.get(module.path);
        if (prior?.key === key) return prior.unit;
        const unit = bindInterpreterUnitSourceOriginsV1({ ...module, reader });
        kept.set(module.path, { key, unit });
        return unit;
      });
      return {
        kept: composeInterpreterSourceOriginsFromUnitsV1({ rosterId: roster.rosterId, units }),
        fresh: bindOrigins(roster, modules),
      };
    };
  };
  const site = (material: InterpreterSourceOriginsV1, path: string): CatalogSourceSiteV1 => {
    const origin = material.origins.find(
      (row) => row.modulePath === path && row.kind === "host-call",
    )!;
    const row = material.roster.rows.find(
      (row) => authoredSiteRefKey(row.ref) === authoredSiteRefKey(origin.site),
    )!;
    return {
      modulePath: path,
      occurrence: [...row.occurrencePath.map((step) => step.index), ...origin.relativePath],
      kind: "createSignal",
    };
  };
  const sorted = (proof: { readonly pairs: readonly { previous: string; next: string }[] }) =>
    proof.pairs.map((pair) => `${pair.previous}>${pair.next}`).sort();

  it("derives each step over its changed and named modules, equal to the full derivation", async () => {
    const bind = host();
    const scopes: number[][] = [];
    let counted: number[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "atlas.state-correspondence.modules") counted.push(amount);
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      let files: Files = { [MAIN]: main(), [CHILD]: child() };
      let previous = await bind(files);
      const step = async (
        next: Files,
        evidence: (
          previous: InterpreterSourceOriginsV1,
          next: InterpreterSourceOriginsV1,
        ) => Parameters<typeof correspond>[2] = () => ({}),
      ) => {
        const after = await bind(next);
        counted = [];
        const scoped = correspond(previous.kept, after.kept, evidence(previous.kept, after.kept));
        scopes.push([...counted]);
        const full = correspond(previous.fresh, after.fresh, evidence(previous.fresh, after.fresh));
        expect(sorted(scoped)).toEqual(sorted(full));
        files = next;
        previous = after;
        return scoped;
      };
      // A body edit of the child: its uses in Main keep their pairs through the context row.
      const edited = await step({ ...files, [CHILD]: child('<b title="x">') });
      expect(edited.pairs.length).toBeGreaterThan(4);
      // An added module, and the module that renders it.
      await step({
        ...files,
        [MAIN]: main(undefined, "<Child /><Child /><Badge />").replace(
          "import { Child }",
          'import { Badge } from "./Badge"; import { Child }',
        ),
        [BADGE]: badge,
      });
      // An explicit break of the child's declaration: Main's uses no longer continue, so Main joins.
      await step(files, () => ({ breaks: [{ scope: "module", path: CHILD, name: "Child" }] }));
      // A catalog pair, then a catalog reset, name the child.
      await step(files, (before, after) => ({
        catalogPairs: [{ previous: site(before, CHILD), next: site(after, CHILD) }],
        catalogResets: { previous: [], next: [] },
      }));
      await step(files, (before, after) => ({
        catalogPairs: [],
        catalogResets: { previous: [site(before, CHILD)], next: [site(after, CHILD)] },
      }));
      // A renamed import alias in Main.
      await step({
        ...files,
        [MAIN]: files[MAIN]!.replace("import { Child }", "import { Child as Kid }").replaceAll(
          "<Child />",
          "<Kid />",
        ),
      });
      // A removed module, and the module that rendered it.
      await step({
        [MAIN]: main('import { Child as Kid } from "./Child";', "<Kid /><Kid />"),
        [CHILD]: files[CHILD]!,
      });
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(scopes).toEqual([[1], [2], [1, 2], [1], [1], [1], [2]]);
  });
});

describe("interpreted source origins from actual source preparation", () => {
  it("uses admitted catalog sites when both call content and its relative path change", async () => {
    const source =
      'import { createSignal } from "solid-js"; export function Card() { const [count] = createSignal(0); return <p>{count()}</p>; }';
    const previous = (await origins(source)).material;
    const next = (await origins(source.replace("= createSignal(0)", "= [createSignal(9)][0]")))
      .material;
    const before = previous.origins[0]!,
      after = next.origins[0]!;
    expect(before.nodeId).not.toBe(after.nodeId);
    expect(before.relativePath).not.toEqual(after.relativePath);
    expect(correspond(previous, next).pairs).not.toContainEqual({
      previous: before.originId,
      next: after.originId,
    });
    const proof = correspond(previous, next, catalogTransition(previous, next));
    expect(proof.pairs).toContainEqual({ previous: before.originId, next: after.originId });
    expect(verifyInterpreterStateCorrespondenceV1(proof, previous, next)).toBe(proof);
  });

  it("resets every claimed endpoint of repeated catalog pairs instead of falling back to equal source", async () => {
    const source =
      'import { createSignal } from "solid-js"; export function Card() { const [count] = createSignal(0); return <p>{count()}</p>; }';
    const previous = (await origins(source)).material,
      next = (await origins(source)).material;
    const transition = catalogTransition(previous, next);
    const proof = correspond(previous, next, {
      ...transition,
      catalogPairs: [...transition.catalogPairs, ...transition.catalogPairs],
    });
    expect(proof.pairs.some((pair) => pair.previous === previous.origins[0]!.originId)).toBe(false);
  });

  it("refuses catalog carry between different state primitives", async () => {
    const previous = (
      await origins(
        'import { createSignal } from "solid-js"; export function Card() { const state = createSignal(0); return <p />; }',
      )
    ).material;
    const next = (
      await origins(
        'import { createStore } from "solid-js/store"; export function Card() { const state = createStore({n: 0}); return <p />; }',
      )
    ).material;
    const proof = correspond(previous, next, {
      ...catalogTransition(previous, next),
      catalogPairs: [{ previous: catalogSite(previous), next: catalogSite(next, "createStore") }],
    });
    expect(proof.pairs).toEqual([]);
  });

  it("an upgrade exclusion resets unchanged code and overrides a catalog pair", async () => {
    const source =
      'import { createSignal } from "solid-js"; export function Card() { const [count] = createSignal(0); return <p>{count()}</p>; }';
    const previous = (await origins(source)).material,
      next = (await origins(source)).material;
    for (const catalogPairs of [[], catalogTransition(previous, next).catalogPairs]) {
      const proof = correspond(previous, next, {
        catalogPairs,
        catalogResets: { previous: [catalogSite(previous)], next: [catalogSite(next)] },
      });
      expect(proof.pairs.some((pair) => pair.previous === previous.origins[0]!.originId)).toBe(
        false,
      );
    }
  });

  it("an explicit declaration break still vetoes catalog carry", async () => {
    const source =
      'import { createSignal } from "solid-js"; export function Card() { const [count] = createSignal(0); return <p>{count()}</p>; }';
    const previous = (await origins(source)).material,
      next = (await origins(source)).material;
    const proof = correspond(previous, next, {
      ...catalogTransition(previous, next),
      breaks: [{ scope: "module", path: "karst-programs/demo/Main.tsx", name: "Card" }],
    });
    expect(proof.pairs.some((pair) => pair.previous === previous.origins[0]!.originId)).toBe(false);
  });

  it("owns catalog transport data without turning malformed data into correspondence", () => {
    const site: CatalogSourceSiteV1 = {
      modulePath: "src/Card.tsx",
      occurrence: [0, 2, 1],
      kind: "createSignal",
    };
    const input = {
      previousSourceId: `b3:${"1".repeat(32)}`,
      nextSourceId: `b3:${"2".repeat(32)}`,
      catalogPairs: [{ previous: site, next: site }],
      catalogResets: { previous: [], next: [] },
    };
    const owned = ownCatalogSourceRelationV1(input);
    input.catalogPairs.length = 0;
    expect(owned.catalogPairs).toHaveLength(1);
    expect(Object.isFrozen(owned.catalogPairs[0]!.next.occurrence)).toBe(true);
    expect(() => ownCatalogSourceRelationV1({ ...input, previousSourceId: "unbound" })).toThrow(
      "not canonical",
    );
    expect(() => ownCatalogSourceRelationV1({ ...input, extra: true })).toThrow("extra key");
    expect(() =>
      ownCatalogSourceRelationV1({
        ...input,
        catalogPairs: [{ previous: { ...site, occurrence: [-1] }, next: site }],
      }),
    ).toThrow("occurrence index");
  });

  it("binds the actual call occurrence below its exact authenticated declaration row", async () => {
    const { material } = await origins(
      "function state(value: number) { return value; } export function Card() { const count = state(0); return <p>{count}</p>; }",
    );
    const call = material.origins.find((row) => row.kind === "host-call")!;
    expect(call).toBeDefined();
    const site = material.roster.rows.find(
      (row) =>
        row.ref.siteId === call.site.siteId &&
        JSON.stringify(row.ref.container) === JSON.stringify(call.site.container),
    )!;
    expect(site.kind).toBe("declaration");
    expect(site).toMatchObject({ nfKind: "VarDecl" });
    expect(call.relativePath.length).toBeGreaterThan(0);
    expect(interpreterSourceOriginForCallV1(material, call.modulePath, call.nodeId)).toBe(call);
  });

  it("does not turn repeated interned calls into one source identity", async () => {
    const { material } = await origins(
      "function state(value: number) { return value; } export function Card() { const a = state(0); const b = state(0); return <p>{a + b}</p>; }",
    );
    const calls = material.origins.filter((row) => row.kind === "host-call");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.nodeId).toBe(calls[1]!.nodeId);
    expect(calls[0]!.originId).not.toBe(calls[1]!.originId);
    expect(
      interpreterSourceOriginForCallV1(material, calls[0]!.modulePath, calls[0]!.nodeId),
    ).toBeNull();
  });

  it("separates equal interned calls by their lexical module declaration and proves both across an added sibling (#1033)", async () => {
    const card = (name: string) =>
      `export function ${name}() { const [n] = createSignal(0); return <p>{n()}</p>; }`;
    const source = `import { createSignal } from "solid-js"; function make() { return createSignal(0); } ${card("A")} ${card("B")}`;
    const { material } = await origins(source);
    const calls = material.origins.filter(
      (row) =>
        row.kind === "host-call" &&
        row.nodeId ===
          material.origins.find((origin) => origin.owner === "make" && origin.kind === "host-call")!
            .nodeId,
    );
    expect(calls.map((row) => row.owner)).toEqual(["make", "A", "B"]);
    const [make, a, b] = calls;
    expect(interpreterSourceOriginForCallV1(material, a!.modulePath, a!.nodeId)).toBeNull();
    expect(interpreterSourceOriginForCallV1(material, a!.modulePath, a!.nodeId, "A")).toBe(a);
    expect(interpreterSourceOriginForCallV1(material, a!.modulePath, a!.nodeId, "B")).toBe(b);
    expect(interpreterSourceOriginForCallV1(material, a!.modulePath, a!.nodeId, "make")).toBe(make);
    expect(
      interpreterSourceOriginForCallV1(material, a!.modulePath, a!.nodeId, "Missing"),
    ).toBeNull();
    // Repeats inside one declaration are separated by the declaration each call initializes (#1035).
    const twiceSource = `import { createSignal } from "solid-js"; export function A() { const [x, setX] = createSignal(0); const [y] = createSignal(0); const z = [createSignal(0)]; return <p>{x() + y() + z.length}</p>; }`;
    const twice = (await origins(twiceSource)).material;
    const signal = twice.origins.find((row) => row.binding === "setX,x")!;
    const repeated = twice.origins.filter(
      (row) => row.kind === "host-call" && row.nodeId === signal.nodeId,
    );
    expect(repeated.map((row) => row.binding)).toEqual(["setX,x", "y", null]);
    const [x, y] = repeated;
    expect(interpreterSourceOriginForCallV1(twice, x!.modulePath, x!.nodeId, "A")).toBeNull();
    expect(interpreterSourceOriginForCallV1(twice, x!.modulePath, x!.nodeId, "A", "x,setX")).toBe(
      x,
    );
    expect(interpreterSourceOriginForCallV1(twice, x!.modulePath, x!.nodeId, "A", "y")).toBe(y);
    expect(interpreterSourceOriginForCallV1(twice, x!.modulePath, x!.nodeId, "A", "x")).toBeNull();
    expect(interpreterSourceOriginForCallV1(twice, x!.modulePath, x!.nodeId, "B", "y")).toBeNull();
    // A shadowing nested declaration reports the same executor binding; its row names none, so both refuse.
    const shadowed = (
      await origins(
        `import { createSignal } from "solid-js"; export function A() { const [x, setX] = createSignal(0); if (x() > 1) { const [x, setX] = createSignal(0); setX(x()); } return <p>{x()}</p>; }`,
      )
    ).material;
    const shadows = shadowed.origins.filter(
      (row) => row.kind === "host-call" && row.nodeId === signal.nodeId,
    );
    expect(shadows.map((row) => row.binding)).toEqual(["setX,x", "*"]);
    expect(
      interpreterSourceOriginForCallV1(shadowed, signal.modulePath, signal.nodeId, "A", "x,setX"),
    ).toBeNull();
    const twiceProof = correspond(
      twice,
      (await origins(twiceSource.replace("<p>", `<p title="next">`))).material,
    );
    expect(
      twiceProof.pairs.filter(
        (pair) => pair.previous === x!.originId || pair.previous === y!.originId,
      ),
    ).toHaveLength(2);

    const before = (await origins(`import { createSignal } from "solid-js"; ${card("A")}`))
      .material;
    const proof = correspond(before, material);
    const oldA = before.origins.find((row) => row.owner === "A" && row.nodeId === a!.nodeId)!;
    expect(proof.pairs).toContainEqual({ previous: oldA.originId, next: a!.originId });
    expect(proof.pairs.some((pair) => pair.next === b!.originId)).toBe(false);
  });

  it("refuses roster/NF disagreement and lookalike retained evidence", async () => {
    const previous = await origins("export function Card() { return <p>Before</p>; }");
    const next = await origins("export function Card() { return <p>After</p>; }");
    expect(() =>
      bindOrigins(
        previous.roster,
        next.norm.files.map((file) => ({ path: file.path, module: file.nf })),
      ),
    ).toThrow("content disagrees");
    expect(() => interpreterSourceOriginForCallV1({ ...previous.material }, "x", "x")).toThrow(
      "retained evidence",
    );
  });

  it("proves the actual unchanged state call after a label edit and resets a same-name replacement", async () => {
    const source =
      'function state(value: number) { return value; } export function Card() { const count = state(0); return <p title="old">{count}</p>; }';
    const previous = (await origins(source)).material;
    const label = (await origins(source.replace('title="old"', 'title="new"'))).material;
    const proof = correspond(previous, label);
    const oldCall = previous.origins.find((row) => row.kind === "host-call")!;
    const newCall = label.origins.find((row) => row.kind === "host-call")!;
    expect(proof.pairs).toContainEqual({ previous: oldCall.originId, next: newCall.originId });
    expect(verifyInterpreterStateCorrespondenceV1(proof, previous, label)).toBe(proof);
    const replacement = (await origins(source.replace("state(0)", "state(9)"))).material;
    expect(correspond(previous, replacement).pairs).toEqual([]);
    expect(() => verifyInterpreterStateCorrespondenceV1({ ...proof }, previous, label)).toThrow(
      "forged",
    );
    expect(() => verifyInterpreterStateCorrespondenceV1(proof, previous, replacement)).toThrow(
      "different endpoints",
    );
  });

  it("resets an explicitly broken declaration even when its source bytes look unchanged", async () => {
    const source =
      "function state(value: number) { return value; } export function Card() { const count = state(0); return <p>{count}</p>; }";
    const previous = (await origins(source)).material;
    const next = (await origins(source)).material;
    const proof = correspond(previous, next, {
      breaks: [
        {
          scope: "component",
          path: "karst-programs/demo/Main.tsx",
          component: "Card",
          name: "count",
        },
      ],
    });
    expect(proof.pairs).toEqual([]);
  });

  it("pairs identical sibling uses in order under a preserved parent, and none when broken or recounted", async () => {
    const source =
      'function Child() { return <p>c</p>; } export function Card() { return <main title="old"><Child /><Child /></main>; }';
    const previous = (await origins(source)).material;
    const next = (await origins(source.replace('title="old"', 'title="new"'))).material;
    const uses = (material: InterpreterSourceOriginsV1) =>
      material.origins.filter((row) => row.kind === "component");
    const [a, b] = uses(previous),
      [c, d] = uses(next);
    expect(uses(previous)).toHaveLength(2);
    expect(correspond(previous, next).pairs).toEqual(
      expect.arrayContaining([
        { previous: a!.originId, next: c!.originId },
        { previous: b!.originId, next: d!.originId },
      ]),
    );
    const paired = (proof: { readonly pairs: readonly { readonly previous: string }[] }) =>
      proof.pairs.filter((pair) => pair.previous === a!.originId || pair.previous === b!.originId);
    // A broken component declaration does not continue its uses.
    expect(
      paired(
        correspond(previous, next, {
          breaks: [{ scope: "module", path: "karst-programs/demo/Main.tsx", name: "Child" }],
        }),
      ),
    ).toEqual([]);
    const three = (
      await origins(source.replace("<Child /><Child />", "<Child /><Child /><Child />"))
    ).material;
    expect(paired(correspond(previous, three))).toEqual([]);
  });

  describe("a component use headed by a package import binding", () => {
    // Each import binding is identified by its package and the name it imports, as the accepted
    // declaration inventory identifies it: a re-pointed binding is another head.
    const card = (imports: string, tag = "Button") =>
      `${imports}\nexport function Card() { const n = () => 1; return <main><${tag}>{n()}</${tag}></main>; }`;
    const BUTTON = `import { Button } from "ui-kit";`;
    /** Whether the previous source's one component use pairs with the next one's, and how its binding pairs. */
    async function useCarries(previousSource: string, nextSource: string) {
      const previous = (await origins(previousSource)).material;
      const next = (await origins(nextSource)).material;
      const use = (material: InterpreterSourceOriginsV1) =>
        material.origins.find((row) => row.kind === "component")!;
      return correspond(previous, next).pairs.some(
        (pair) => pair.previous === use(previous).originId && pair.next === use(next).originId,
      );
    }

    it("carries an unchanged import and one that gains a sibling binding", async () => {
      expect(await useCarries(card(BUTTON), card(BUTTON))).toBe(true);
      expect(await useCarries(card(BUTTON), card(`import { Badge, Button } from "ui-kit";`))).toBe(
        true,
      );
    });

    it("carries a renamed local alias, as the accepted relation pairs it structurally", async () => {
      expect(
        await useCarries(
          card(BUTTON),
          card(`import { Button as Action } from "ui-kit";`, "Action"),
        ),
      ).toBe(true);
    });

    it("breaks only the import binding an authoring break names", async () => {
      const source = card(`import { Badge, Button } from "ui-kit";`);
      const previous = (await origins(source)).material;
      const next = (await origins(source.replace("{n()}", "{n() + 1}"))).material;
      const use = (material: InterpreterSourceOriginsV1) =>
        material.origins.find((row) => row.kind === "component")!;
      const carried = (name: string) =>
        correspond(previous, next, {
          breaks: [{ scope: "module", path: "karst-programs/demo/Main.tsx", name }],
        }).pairs.some(
          (pair) => pair.previous === use(previous).originId && pair.next === use(next).originId,
        );
      expect(carried("Badge")).toBe(true);
      expect(carried("Button")).toBe(false);
    });

    it.each([
      ["another imported name", `import { Badge as Button } from "ui-kit";`],
      ["another package", `import { Button } from "other-kit";`],
      ["a default import", `import Button from "ui-kit";`],
      ["a namespace import", `import * as Button from "ui-kit";`],
    ])("does not carry a binding re-pointed to %s", async (_, imports) => {
      expect(await useCarries(card(BUTTON), card(imports))).toBe(false);
    });
  });

  // #1269: a text edit carries no operation pairs, so the matcher alone decides these.
  describe("a text edit that moves a child between same-tag siblings (#1269)", () => {
    const source = (body: string) =>
      `function createSignal(v: number) { return [() => v, (n: number) => n] as const; }
function Counter(props: { name?: string }) {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{props.name} {count()}</button>;
}
function Card() {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{count()}</button>;
}
export function App() {
  return <main>${body}</main>;
}
`;
    /** The paired uses as [previous index, next index], uses in source order. */
    const usePairs = async (before: string, after: string) => {
      const previous = (await origins(source(before))).material;
      const next = (await origins(source(after))).material;
      const uses = (material: InterpreterSourceOriginsV1) =>
        material.origins.filter((row) => row.kind === "component" && row.relativePath.length === 0);
      const proof = correspond(previous, next);
      return proof.pairs.flatMap((pair) => {
        const from = uses(previous).findIndex((use) => use.originId === pair.previous);
        return from < 0 ? [] : [[from, uses(next).findIndex((use) => use.originId === pair.next)]];
      });
    };

    it("keeps the unmoved sibling's state and starts the moved one fresh", async () => {
      // Uses before: solo, right; after: right, solo.
      expect(
        await usePairs(
          '<div class="counters"><Counter name="solo" /><p>x</p><Counter name="right" /></div><div class="empty"><i>y</i></div>',
          '<div class="counters"><p>x</p><Counter name="right" /></div><div class="empty"><i>y</i><Counter name="solo" /></div>',
        ),
      ).toEqual([[1, 0]]);
    });

    it("pairs each column by its class when a card moves, and no state crosses", async () => {
      // Uses before: t, card, card, d, card; after: t, card, d, card, card. Each heading stays in
      // its column, which crossed columns would break. The cards tie within a column and reset.
      expect(
        await usePairs(
          '<div class="todo"><Counter name="t" /><Card /><Card /></div><div class="done"><Counter name="d" /><Card /></div>',
          '<div class="todo"><Counter name="t" /><Card /></div><div class="done"><Counter name="d" /><Card /><Card /></div>',
        ),
      ).toEqual([
        [0, 0],
        [3, 2],
      ]);
    });

    it("ties and resets the same move without attributes", async () => {
      expect(
        await usePairs(
          "<div><Counter /><Card /><Card /></div><div><Counter /><Card /></div>",
          "<div><Counter /><Card /></div><div><Counter /><Card /><Card /></div>",
        ),
      ).toEqual([]);
    });

    it("keeps unchanged columns told apart only by duplicate counts", async () => {
      const columns = "<div><Counter /><Card /><Card /></div><div><Counter /><Card /></div>";
      const pairs = await usePairs(columns, `${columns}<footer />`);
      expect(pairs.sort(([left], [right]) => left! - right!)).toEqual([
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
        [4, 4],
      ]);
    });
  });

  it("gives element rows their literal attributes and marks every other value non-literal", async () => {
    const { roster } = await origins(`export function App(props: { title: string; extra: object }) {
  let ref: unknown;
  return (
    <main>
      <div title="t" hidden tabIndex={3} data-a={true} data-b={null} class={"c"} />
      <div title={props.title} class="c" />
      <div {...props.extra} class="c" />
      <div ref={ref} />
      <>
        <p />
      </>
    </main>
  );
}
`);
    const elements = roster.rows.flatMap((row) => (row.kind === "element" ? [row] : []));
    expect(
      elements.map((row) => [
        row.head.kind === "intrinsic" ? row.head.tag : row.head.kind,
        row.attributes.literal.map((attribute) => attribute.name),
        row.attributes.nonLiteral,
      ]),
    ).toEqual([
      ["main", [], false],
      ["div", ["class", "data-a", "data-b", "hidden", "tabIndex", "title"], false],
      ["div", ["class"], true],
      ["div", ["class"], true],
      ["div", [], true],
      ["fragment", [], false],
      ["p", [], false],
    ]);
    // A value id names the literal: different values differ, and equal text in two rows is equal.
    const idOf = (at: number, name: string) =>
      elements[at]!.attributes.literal.find((attribute) => attribute.name === name)!.valueId;
    expect(idOf(1, "title")).not.toBe(idOf(1, "class"));
    expect(idOf(2, "class")).toBe(idOf(1, "class"));
  });

  // #1269 (D-1): moving `solo` out of `div.counters` into its sibling `div.empty` changes both
  // same-tag `div`s' children; the matcher pairs them by class, and a batch adds its kept nodes.
  describe("operation pairs from a jsx.move (#1269)", () => {
    const path = "karst-programs/demo/Main.tsx";
    const program = (
      counters: string,
    ) => `function createSignal(v: number) { return [() => v, (n: number) => n] as const; }
function Counter(props: { name: string }) {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{props.name} {count()}</button>;
}
export function App() {
  return (
    <main>
      <div class="counters">
${counters}
      </div>
      <div class="empty">
        <i>slot</i>
      </div>
    </main>
  );
}
`;
    const flat = program(
      '        <Counter name="solo" />\n        <p>between</p>\n        <Counter name="right" />',
    );
    type Material = InterpreterSourceOriginsV1;
    /** Moves the element `target` picks to the end of the `div` whose class is `into`. */
    const move = async (source: string, target: (node: NormNode) => boolean, into: string) => {
      const before = await origins(source);
      const find = (test: (node: NormNode) => boolean): string => {
        let found: NormNode | undefined;
        const visit = (node: NormNode): void => {
          // The last match in source order: the innermost element whose subtree holds the name.
          if (node.kind === "Element" && test(node)) found = node;
          forEachChild(node, visit);
        };
        visit(before.norm.files[0]!.nf);
        return found!.id;
      };
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: before.norm.files,
        operations: [
          {
            kind: "jsx.move",
            target: { kind: "node", path, id: find(target) },
            parent: {
              kind: "node",
              path,
              id: find((node) => node.atoms[0] === "div" && text(node).includes(`"${into}"`)),
            },
            placement: { kind: "last" },
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      const changed = outcome.changed[0]!;
      const after = await origins(changed.text);
      const previous = before.material;
      const next = after.material;
      // Operation pairs read the canonical rosters' occurrence index.
      const rosters = { previousRoster: before.roster, nextRoster: after.roster };
      const sitePairs = authoredSiteOperationPairsV1({
        ...rosters,
        modules: [{ path, kept: changed.kept! }],
      });
      return { text: changed.text, kept: changed.kept!, previous, next, rosters, sitePairs };
    };
    const text = (node: NormNode) => JSON.stringify(node);
    const named = (name: string) => (node: NormNode) =>
      node.atoms[0] === "Counter" && text(node).includes(`"${name}"`);
    const uses = (material: Material) =>
      material.origins.filter((row) => row.kind === "component" && row.relativePath.length === 0);
    /** Each paired use as [previous index, next index], uses in source order. */
    const usePairs = (
      previous: Material,
      next: Material,
      proof: { readonly pairs: readonly { readonly previous: string; readonly next: string }[] },
    ) =>
      proof.pairs.flatMap((pair) => {
        const at = uses(previous).findIndex((use) => use.originId === pair.previous);
        return at < 0 ? [] : [[at, uses(next).findIndex((use) => use.originId === pair.next)]];
      });
    const related = (
      moved: Awaited<ReturnType<typeof move>>,
      sitePairs: readonly AuthoredSiteOperationPairV1[] | null = moved.sitePairs,
    ) =>
      usePairs(
        moved.previous,
        moved.next,
        correspond(moved.previous, moved.next, sitePairs === null ? {} : { sitePairs }),
      );

    it("keeps the siblings' state across a move to another parent, also for the same bytes by hand", async () => {
      const moved = await move(flat, named("solo"), "empty");
      // A hand edit writing the same bytes reads the same rosters.
      expect(moved.text).toBe(
        flat
          .replace('        <Counter name="solo" />\n', "")
          .replace(
            "        <i>slot</i>\n",
            '        <i>slot</i>\n        <Counter name="solo" />\n',
          ),
      );
      // Both `div`s, `main`, the `p`, the `i` and both uses pair; a declaration row never does.
      expect(moved.sitePairs.length).toBeGreaterThanOrEqual(7);
      // Uses before: solo, right; after: right, solo. `right` keeps its state; the moved `solo`
      // starts fresh at its new parent.
      expect(related(moved)).toEqual([[1, 0]]);
      // The same transition without the move's pairs, as a hand edit has: the columns pair by
      // their classes and `right` by its name, so the matcher gives the same answer.
      expect(related(moved, null)).toEqual([[1, 0]]);
      // A pair the matcher cannot use is dropped, not refused: crossed endpoints of different
      // kinds, an unknown row and a repeated endpoint.
      const statement = moved.next.roster.rows.find((row) => row.kind === "statement")!.ref;
      expect(
        related(moved, [
          { previous: moved.sitePairs[0]!.previous, next: statement },
          {
            previous: { ...moved.sitePairs[1]!.previous, siteId: "s99999" },
            next: moved.sitePairs[1]!.next,
          },
          ...moved.sitePairs,
          moved.sitePairs[0]!,
        ]),
      ).toEqual([[1, 0]]);
    });

    it("starts a moved subtree fresh, though its root's own parent pairs", async () => {
      const wrapped = program(
        '        <div class="wrap">\n          <Counter name="solo" />\n        </div>\n        <p>between</p>\n        <Counter name="right" />',
      );
      const moved = await move(
        wrapped,
        (node) => node.atoms[0] === "div" && text(node).includes('"wrap"'),
        "empty",
      );
      expect(related(moved)).toEqual([[1, 0]]);
      // Within its parent the subtree keeps its state: `wrap` moved after `right`.
      const reordered = await move(
        wrapped,
        (node) => node.atoms[0] === "div" && text(node).includes('"wrap"'),
        "counters",
      );
      expect(related(reordered)).toEqual([
        [0, 1],
        [1, 0],
      ]);
    });

    it("keeps both uses' state, each its own, when a move reorders them within one parent", async () => {
      const moved = await move(flat, named("solo"), "counters");
      // Before: solo, right; after: right, solo. A swap would read [[0, 0], [1, 1]].
      expect(related(moved)).toEqual([
        [0, 1],
        [1, 0],
      ]);
    });

    it("never moves a use's state into one the batch made in place of a removed one", async () => {
      // The batch removes `solo` and inserts another `solo` use: equal attributes, a new use.
      const before = await origins(flat);
      const ids: { node: NormNode; occurrence: number[] }[] = [];
      const visit = (node: NormNode, occurrence: number[]): void => {
        if (node.kind === "Element") ids.push({ node, occurrence });
        forEachChild(node, (child, at) => visit(child, [...occurrence, at]));
      };
      visit(before.norm.files[0]!.nf, []);
      const handle = (test: (node: NormNode) => boolean) => {
        const { node, occurrence } = ids.find((row) => test(row.node))!;
        return { kind: "node" as const, path, id: node.id, occurrence };
      };
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: before.norm.files,
        operations: [
          { kind: "jsx.remove", target: handle(named("solo")) },
          {
            kind: "jsx.insert",
            parent: handle((node) => node.atoms[0] === "div" && text(node).includes('"counters"')),
            placement: { kind: "last" },
            source: '<Counter name="solo" />',
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      const changed = outcome.changed[0]!;
      const after = await origins(changed.text);
      const sitePairs = authoredSiteOperationPairsV1({
        previousRoster: before.roster,
        nextRoster: after.roster,
        modules: [{ path, kept: changed.kept! }],
      });
      // Uses before: solo, right; after: right, the new solo. The batch removed the first and
      // made the last (`remove`/`add` rows with `operation` evidence in its accepted
      // correspondence).
      const batchRows = {
        removed: [uses(before.material)[0]!.site],
        made: [uses(after.material)[1]!.site],
      };
      const pairs = (evidence: Parameters<typeof correspond>[2]) =>
        usePairs(
          before.material,
          after.material,
          correspond(before.material, after.material, evidence),
        );
      // Without the removed and made rows, the removed `solo`'s state moves into the new one.
      expect(pairs({ sitePairs })).toEqual([
        [0, 1],
        [1, 0],
      ]);
      expect(pairs({ sitePairs, batchRows })).toEqual([[1, 0]]);
    });

    it("gives no pair for a kept node whose row has another content id or kind", async () => {
      const moved = await move(flat, named("solo"), "empty");
      const pairsOf = (kept: typeof moved.kept) =>
        authoredSiteOperationPairsV1({ ...moved.rosters, modules: [{ path, kept }] });
      expect(pairsOf(moved.kept)).toEqual(moved.sitePairs);
      const node = moved.kept.find((row) => pairsOf([row]).length === 1)!;
      expect(pairsOf([{ ...node, observedId: `${node.observedId}x` }])).toEqual([]);
      expect(pairsOf([{ ...node, id: `${node.id}x` }])).toEqual([]);
      // Another module's rows are not this module's.
      expect(
        authoredSiteOperationPairsV1({
          ...moved.rosters,
          modules: [{ path: "karst-programs/demo/Other.tsx", kept: [node] }],
        }),
      ).toEqual([]);
      // A node whose observed row is an element and whose final row is a statement, each with
      // the content id the node reports: no pair.
      const element = moved.previous.roster.rows.find((row) => row.kind === "element")!;
      const statement = moved.next.roster.rows.find((row) => row.kind === "statement")!;
      expect(
        pairsOf([
          {
            observed: element.occurrencePath.map((step) => step.index),
            observedId: element.contentId,
            occurrence: statement.occurrencePath.map((step) => step.index),
            id: statement.contentId,
          },
        ]),
      ).toEqual([]);
    });

    // BACKLOG #1444: the batch keeps the unnamed `const cell = …` row in a function body, and its
    // pair keeps the use under it. Record matching already pairs it without the batch.
    it("keeps a use's state under a block-scoped const across a text set inside it, with or without the batch's pairs", async () => {
      const source = `function createSignal(v: number) { return [() => v, (n: number) => n] as const; }
function Counter(props: { name: string }) {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{props.name} {count()}</button>;
}
export function App() {
  const cell = () => <div><p>A</p><Counter name="inner" /></div>;
  return <main>{cell()}</main>;
}
`;
      const before = await origins(source);
      let target: string | undefined;
      const visit = (node: NormNode): void => {
        if (node.kind === "Element" && node.atoms[0] === "p") target = node.id;
        forEachChild(node, visit);
      };
      visit(before.norm.files[0]!.nf);
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: before.norm.files,
        operations: [
          {
            kind: "jsx.content.set",
            target: { kind: "node", path, id: target! },
            content: { kind: "text", text: "B" },
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      const after = await origins(outcome.changed[0]!.text);
      const sitePairs = authoredSiteOperationPairsV1({
        previousRoster: before.roster,
        nextRoster: after.roster,
        modules: [{ path, kept: outcome.changed[0]!.kept! }],
      });
      expect(
        usePairs(
          before.material,
          after.material,
          correspond(before.material, after.material, { sitePairs }),
        ),
      ).toEqual([[0, 0]]);
      expect(
        usePairs(before.material, after.material, correspond(before.material, after.material)),
      ).toEqual([[0, 0]]);
    });
  });
});
