import { describe, expect, it } from "vitest";
import type { SourceTargetTemplateFillsV1 } from "@karst/authoring-surface/source-target-contract";
import {
  fillTemplate,
  lowerTemplateExpressionSourceV1,
  normalizeProjectModulesSync,
  placeFilledTemplate,
  prepareTemplate,
  catalogRecordsOfModulesV1,
  printProject,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  templatePlacementSiteV1,
  type FilledTemplatePlacement,
  type TemplateFillValue,
  type NormFile,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import {
  applyNfOperationsV1 as applyNfOperationsRawV1,
  nfFileRoutePageRowsV1,
  nfRouteParentsV1,
  uniqueNfJsxReferenceV1,
} from "@karst/nf-transform/nf-operations";
import {
  declarationLocalNames,
  forEachChild,
  instanceRecordAtomsV1,
  makeNode,
  moduleStatements,
  nodeAtPath,
  withInstanceMetadataV1,
  type JsonValue,
  type NormNode,
} from "@karst/nf-core";
import { catalogRecordMarkersNamingV1 } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import {
  FIXTURE_CATALOG_RECORDS,
  registerFixtureRecord,
  instanceMarker,
  assemblyMarker,
  readFixtureCatalogRecords,
} from "./catalog-record-fixture.js";
import {
  catalogAssemblyRecordV1,
  catalogInstanceSealV1,
  catalogInstanceSealsV1,
  createCatalogInstancesV1 as createCatalogInstancesRawV1,
  markCatalogInstanceFillV1,
  type CatalogBatchRemovalV1,
  type CatalogHistoryPortV1,
  type CatalogPartPlacementRequestV1,
  type CatalogPartPlacementResultV1,
  type CatalogRemovedChildrenV1,
} from "../src/catalog-instance.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { catalogTemplateVersionV1, LIBRARY_SHOWN_TEXT_PROPS_V1 } from "../src/library-templates.js";
import {
  blueprintRequestFillsV1,
  expandBlueprintV1,
  type BlueprintRawFillsV1,
} from "../src/catalog-blueprint.js";
import type { LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";

const source = [
  {
    path: "src/app.tsx",
    source: "// Keep this comment.\nexport default function App() { return <main />; }",
  },
  {
    path: "src/template.tsx",
    source:
      'import { hole } from "karst/templates"; export function Parent() { return <div>{hole<JSX.Element>("child")}{hole<JSX.Element>("child")}</div>; }',
  },
  {
    path: "src/child.tsx",
    source:
      'import { hole } from "karst/templates"; export function Child() { const count: number = 0; return <b>{count}{hole<string>("label")}</b>; }',
  },
];
/**
 * Normalization, template preparation and the fixtures below are pure functions of constant
 * inputs, and nothing mutates their results, so each is computed once per file per distinct input.
 */
function memoNormalizer(options: Parameters<typeof normalizeProjectModulesSync>[1]) {
  const cache = new Map<string, ReturnType<typeof normalizeProjectModulesSync>>();
  return (files: readonly { path: string; source: string }[]) => {
    const key = JSON.stringify(files.map((file) => [file.path, file.source]));
    let result = cache.get(key);
    if (result === undefined) {
      result = normalizeProjectModulesSync(files, options);
      cache.set(key, result);
    }
    return result;
  };
}

/** Make the records of NF a test's producer printed resolvable by the cold parses that follow. */
function holdRecords(nf: Iterable<NormNode>): void {
  for (const record of catalogRecordsOfModulesV1(nf).values()) registerFixtureRecord(record);
}
const applyNfOperationsV1: typeof applyNfOperationsRawV1 = (input) => {
  const outcome = applyNfOperationsRawV1(input);
  if (outcome.kind === "applied") holdRecords(outcome.changed.map((row) => row.file.nf));
  return outcome;
};
type RawCore = ReturnType<typeof createCatalogInstancesRawV1>;
/** A batch plan with its operations applied and printed on the basis, as the executor's authority run applies them. */
type PrintedBatchV1 =
  | Exclude<ReturnType<RawCore["batch"]>, { readonly kind: "planned" }>
  | (Extract<ReturnType<RawCore["batch"]>, { readonly kind: "planned" }> & {
      readonly files: readonly { readonly path: string; readonly source: string }[];
      readonly nf: readonly NormNode[];
      readonly removed?: readonly string[];
    });
/**
 * `createCatalogInstancesV1` whose planned results hold their records (see `holdRecords`). A
 * batch plan holds no printed source, so its operations are applied to the basis with the core's
 * options, as the executor does, and the plan carries the printed files.
 */
const createCatalogInstancesV1 = (
  input: Parameters<typeof createCatalogInstancesRawV1>[0],
): Omit<RawCore, "batch"> & {
  readonly batch: (...args: Parameters<RawCore["batch"]>) => PrintedBatchV1;
} => {
  const core = createCatalogInstancesRawV1(input);
  const context = input.context ?? input.files;
  const printed = (plan: ReturnType<RawCore["batch"]>): PrintedBatchV1 => {
    if (plan.kind !== "planned") return plan;
    const records = catalogRecordsOfModulesV1(context.map((file) => file.nf));
    const outcome = applyNfOperationsV1({
      files: context,
      operations: plan.operations,
      catalogRecords: (digest) => records.get(digest),
      ...(input.routing === undefined ? {} : { routing: input.routing }),
      ...(input.entryPath === undefined ? {} : { entryPath: input.entryPath }),
      ...(input.typeOf === undefined ? {} : { typeOf: input.typeOf }),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    return {
      ...plan,
      files: outcome.changed.map((row) => ({ path: row.path, source: row.text })),
      nf: outcome.changed.map((row) => row.file.nf),
      ...(outcome.removed === undefined || outcome.removed.length === 0
        ? {}
        : { removed: [...outcome.removed] }),
    };
  };
  return Object.fromEntries(
    Object.entries(core).map(([key, member]) => [
      key,
      typeof member !== "function"
        ? member
        : (...args: unknown[]) => {
            const result = (member as (...a: unknown[]) => unknown)(...args);
            const hold = (value: unknown): unknown => {
              const nf = (value as { nf?: readonly NormNode[] } | undefined)?.nf;
              if (Array.isArray(nf)) holdRecords(nf);
              return value;
            };
            if (key === "batch") return printed(result as ReturnType<RawCore["batch"]>);
            return result instanceof Promise ? result.then(hold) : hold(result);
          },
    ]),
  ) as unknown as ReturnType<typeof createCatalogInstancesV1>;
};
/** A hand-built instance record, held for the cold parses of the markers printed from it. */
const heldRecord = <T extends object>(record: T): T => {
  registerFixtureRecord(record);
  return record;
};
const memoCaches = new Map<(...args: never[]) => unknown, Map<string, unknown>>();
/** `build(...args)`, computed once per JSON encoding of `args`. */
function memoized<A extends unknown[], R>(build: (...args: A) => R, args: A): R {
  let cache = memoCaches.get(build);
  if (cache === undefined) memoCaches.set(build, (cache = new Map()));
  const key = JSON.stringify(args);
  if (!cache.has(key)) cache.set(key, build(...args));
  return cache.get(key) as R;
}
const normalize = memoNormalizer({
  catalogRecords: FIXTURE_CATALOG_RECORDS,
  admitsVehicleSpecifier: () => true,
});
/** Normalizes with `AppNav` importable from `karst/catalog`, for navigation templates. */
const normalizeNav = memoNormalizer({
  catalogRecords: FIXTURE_CATALOG_RECORDS,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
});
const preparedTables = new WeakMap<readonly NormFile[], Map<string, TemplateSlotTable>>();
function prepared(path: string, name: string, files = normalize(source).files) {
  let tables = preparedTables.get(files);
  if (tables === undefined) preparedTables.set(files, (tables = new Map()));
  const key = `${path}#${name}`;
  const cached = tables.get(key);
  if (cached !== undefined) return cached;
  const result = prepareTemplate(
    files.find((file) => file.path === path)!,
    name,
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  tables.set(key, result.table);
  return result.table;
}
function buildFixture(
  authored = source,
  childKeys?: readonly string[],
  placement: Parameters<typeof placeFilledTemplate>[1] = {
    kind: "jsx",
    path: "src/app.tsx",
    parent: { kind: "component", path: "src/app.tsx", name: "App" },
    placement: { kind: "last" },
  },
) {
  const files = normalize(authored).files;
  const parent = prepared("src/template.tsx", "Parent", files);
  const child = prepared("src/child.tsx", "Child", files);
  const itemOf = (table: TemplateSlotTable) =>
    `project:${table.template.module}#${table.template.export}`;
  const childFill = (key: string) => ({
    key,
    table: child,
    fills: { label: { kind: "literal" as const, value: "Label" } },
  });
  const filled = fillTemplate(
    parent,
    {
      child:
        childKeys === undefined
          ? { kind: "child-template", ...childFill("c:stable") }
          : { kind: "child-list", items: childKeys.map(childFill) },
    },
    { program: null, instanceKey: "one", name: "Panel", modules: files },
  );
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const marked = markCatalogInstanceFillV1(filled, {
    id: "i:one",
    table: parent,
    files,
    path: placement.path,
    itemOf,
  });
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files,
    operations: placeFilledTemplate(marked, placement),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const saved = [
    ...authored.map((file) => ({
      ...file,
      source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
    })),
    ...outcome.changed
      .filter((row) => !authored.some((file) => file.path === row.path))
      .map((row) => ({ path: row.path, source: row.text })),
  ];
  const resolveItem = (item: string) => {
    const table = [parent, child].find((table) => itemOf(table) === item);
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  const read = (files: readonly NormFile[]) =>
    createCatalogInstancesV1({ program: null, files, resolveItem }).read("i:one");
  return { saved, files: normalize(saved).files, parent, resolveItem, read };
}
function fixture(...args: Parameters<typeof buildFixture>) {
  return memoized(buildFixture, args);
}

describe("catalog source correspondence", () => {
  it("creates a clean keyed instance and keeps it clean through rename, move and reformat", () => {
    const h = fixture();
    expect(h.read(h.files)).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean", item: "resolved", upgrade: "none" },
        members: [
          { key: "root", use: 0 },
          { key: "c:stable", use: 0 },
          { key: "c:stable", use: 1 },
        ],
      },
    });
    const renamed = h.saved.map((file) => ({
      ...file,
      source: file.source
        .replace(/\bPanelChild\b/gu, "RenamedMember")
        .replaceAll("Panel", "RenamedPanel"),
    }));
    expect(h.read(normalize(renamed).files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const module = renamed.find((file) => file.path === "src/app.tsx")!.source;
    const memberStart = module.indexOf("/** @template-instance-member");
    const nextStart = module.indexOf("/** @template-instance-member", memberStart + 1);
    const movedSource = module
      .slice(memberStart, nextStart)
      .replace("function RenamedMember", "export function RenamedMember");
    const moved = renamed.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source:
              'import { RenamedMember as ChildAlias } from "./moved";\n' +
              module.slice(0, memberStart).replaceAll("RenamedMember", "ChildAlias") +
              module.slice(nextStart),
          },
    );
    moved.push({ path: "src/moved.tsx", source: movedSource });
    expect(h.read(normalize(moved).files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const reformatted = printProject(normalize(moved)).map((file) => ({
      path: file.path,
      source: file.text,
    }));
    expect(h.read(normalize(reformatted).files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
  });

  it("creates clean markers for a template with a package namespace import", () => {
    const authored = source.map((file) =>
      file.path === "src/template.tsx"
        ? {
            ...file,
            source:
              'import * as solid from "solid-js"; import { hole } from "karst/templates"; export function Parent() { const [count] = solid.createSignal(0); return <div data-count={count()}>{hole<JSX.Element>("child")}{hole<JSX.Element>("child")}</div>; }',
          }
        : file,
    );
    const h = fixture(authored);
    expect(h.saved.find((file) => file.path === "src/app.tsx")!.source).toContain(
      'import * as solid from "solid-js"',
    );
    expect(h.read(h.files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean", item: "resolved" } },
    });
  });

  it("creates clean correspondence for a destination-local external reference", () => {
    const authored = [
      {
        path: "src/app.tsx",
        source:
          'export function helper(): string { return "Label"; } export default function App() { return <main />; }',
      },
      {
        path: "src/template.tsx",
        source:
          'import { hole } from "karst/templates"; export function Parent() { return <b>{hole<() => string>("label", { kind: "external-reference" })()}</b>; }',
      },
    ];
    const files = normalize(authored).files;
    const table = prepared("src/template.tsx", "Parent", files);
    const filled = fillTemplate(
      table,
      { label: { kind: "external-reference", module: "src/app.tsx", export: "helper" } },
      { program: null, instanceKey: "local", name: "Panel", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:local",
      table,
      files,
      path: "src/app.tsx",
      itemOf: () => "project:src/template.tsx#Parent",
    });
    const result = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const saved = normalize(
      authored.map((file) => ({
        ...file,
        source: result.changed.find((row) => row.path === file.path)?.text ?? file.source,
      })),
    ).files;
    const read = (files: readonly NormFile[]) =>
      createCatalogInstancesV1({
        program: null,
        files,
        resolveItem: () => ({ table, version: catalogTemplateVersionV1(table) }),
      }).read("i:local");
    expect(read(saved)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
  });

  it("keeps external helper identity when a root moves from a local reference to an import", () => {
    const h = fixture();
    const source =
      "export function helper(): number { return 1; } export function Root(): number { return helper(); }";
    const files = normalize([{ path: "src/one.ts", source }]).files;
    const declaration = files[0]!.nf.children[1]!;
    const record = {
      id: "i:move",
      item: "project:src/template.tsx#Parent",
      version: catalogTemplateVersionV1(h.parent),
      fills: {},
      seal: `b3:${"0".repeat(32)}`,
    };
    const seal = catalogInstanceSealV1(
      record,
      [{ key: "root", use: 0, name: "Root", path: "src/one.ts", index: 1, declaration }],
      files,
    );
    const root = printTopLevelDecl(
      withInstanceMetadataV1(
        declaration,
        makeNode("Instance", instanceRecordAtomsV1(heldRecord({ ...record, seal })), []),
      ),
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const read = (files: readonly NormFile[]) =>
      createCatalogInstancesV1({ program: null, files, resolveItem: h.resolveItem }).read("i:move");
    expect(
      read(
        normalize([
          { path: "src/one.ts", source: "export function helper(): number { return 1; }\n" + root },
        ]).files,
      ),
    ).toMatchObject({ kind: "read", instance: { status: { integrity: "clean" } } });
    expect(
      read(
        normalize([
          { path: "src/one.ts", source: "export function helper(): number { return 1; }" },
          {
            path: "src/two.ts",
            source:
              'import { helper as LocalHelper } from "./one";\n' +
              root.replace("return helper()", "return LocalHelper()"),
          },
        ]).files,
      ),
    ).toMatchObject({ kind: "read", instance: { status: { integrity: "clean" } } });
  });

  it("keeps a moved const member at its keyed address", () => {
    const h = fixture();
    const files = normalize([
      {
        path: "src/one.ts",
        source: "const Counter: number = 1; export function Root(): number { return Counter; }",
      },
    ]).files;
    const counter = files[0]!.nf.children[0]!;
    const declaration = files[0]!.nf.children[1]!;
    const record = {
      id: "i:constmove",
      item: "project:src/template.tsx#Parent",
      version: catalogTemplateVersionV1(h.parent),
      fills: {},
      seal: `b3:${"0".repeat(32)}`,
    };
    const seal = catalogInstanceSealV1(
      record,
      [
        { key: "root", use: 0, name: "Root", path: "src/one.ts", index: 1, declaration },
        {
          key: "c:counter",
          use: 0,
          name: "Counter",
          path: "src/one.ts",
          index: 0,
          declaration: counter,
        },
      ],
      files,
    );
    const root = printTopLevelDecl(
      withInstanceMetadataV1(
        declaration,
        makeNode("Instance", instanceRecordAtomsV1(heldRecord({ ...record, seal })), []),
      ),
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const markedCounter = withInstanceMetadataV1(
      counter,
      makeNode("InstanceMember", [record.id, "c:counter", "0"], []),
    );
    const local = normalize([
      {
        path: "src/one.ts",
        source: printTopLevelDecl(markedCounter, SINGLE_SOURCE_PRINT_SPECIFIERS) + "\n" + root,
      },
    ]).files;
    const moved = normalize([
      {
        path: "src/one.ts",
        source:
          'import { Counter as LocalCounter } from "./two";\n' +
          root.replace("return Counter", "return LocalCounter"),
      },
      {
        path: "src/two.ts",
        source: printTopLevelDecl(
          { ...markedCounter, exported: true },
          SINGLE_SOURCE_PRINT_SPECIFIERS,
        ),
      },
    ]).files;
    for (const files of [local, moved])
      expect(
        createCatalogInstancesV1({ program: null, files, resolveItem: h.resolveItem }).read(
          record.id,
        ),
      ).toMatchObject({
        kind: "read",
        instance: {
          status: { integrity: "clean" },
          members: [{ key: "root" }, { key: "c:counter", use: 0 }],
        },
      });
  });

  it("tracks value and type import targets through cached barrel resolution", () => {
    for (const variant of ["value", "type", "property"] as const) {
      const typeOnly = variant === "type";
      const h = fixture();
      const prefix = typeOnly
        ? 'import type { Value } from "./barrel";'
        : 'import { value } from "./barrel";';
      const authored = [
        {
          path: "src/Panel.tsx",
          source:
            prefix +
            (typeOnly
              ? "export function Panel(): number { const count: Value = 0; return count; }"
              : "export function Panel(): number { return value; }"),
        },
        {
          path: "src/barrel.ts",
          source: typeOnly
            ? 'export type { Value } from "./first";'
            : 'export { value } from "./first";',
        },
        {
          path: "src/first.ts",
          source: typeOnly
            ? "export type Value = number;"
            : variant === "property"
              ? "const raw: { value: number } = { value: 1 }; export const value: number = raw.value;"
              : "export const value: number = 0;",
        },
      ];
      const files = normalize(authored).files;
      const declaration = files.find((file) => file.path === "src/Panel.tsx")!.nf.children[1]!;
      const record = {
        id: "i:one",
        item: "project:src/template.tsx#Parent",
        version: catalogTemplateVersionV1(h.parent),
        fills: {},
        seal: `b3:${"0".repeat(32)}`,
      };
      const seal = catalogInstanceSealV1(
        record,
        [{ key: "root", use: 0, name: "Panel", path: "src/Panel.tsx", index: 1, declaration }],
        files,
      );
      const marked = withInstanceMetadataV1(
        declaration,
        makeNode("Instance", instanceRecordAtomsV1(heldRecord({ ...record, seal })), []),
      );
      const saved = authored.map((file) =>
        file.path === "src/Panel.tsx"
          ? {
              ...file,
              source: prefix + "\n" + printTopLevelDecl(marked, SINGLE_SOURCE_PRINT_SPECIFIERS),
            }
          : file,
      );
      const clean = normalize(saved).files;
      expect(h.read(clean)).toMatchObject({
        kind: "read",
        instance: { status: { integrity: "clean" } },
      });
      if (!typeOnly) {
        const prefixed = normalize(
          saved.map((file) =>
            file.path === "src/first.ts"
              ? { ...file, source: "const unused: number = 0;\n" + file.source }
              : file,
          ),
        ).files;
        expect(h.read(prefixed)).toMatchObject({
          kind: "read",
          instance: { status: { integrity: "clean" } },
        });
        const renamed = normalize(
          saved.map((file) => ({
            ...file,
            source:
              file.path === "src/Panel.tsx"
                ? file.source.replace("import { value }", "import { other as value }")
                : file.source.replaceAll("value", "other"),
          })),
        ).files;
        expect(h.read(renamed)).toMatchObject({
          kind: "read",
          instance: { status: { integrity: "diverged" } },
        });
      }
      const retargeted = normalize(
        saved.map((file) =>
          file.path === "src/barrel.ts"
            ? { ...file, source: file.source.replace("./first", "./second") }
            : file.path === "src/first.ts"
              ? { ...file, path: "src/second.ts" }
              : file,
        ),
      ).files;
      expect(h.read(retargeted)).toMatchObject({
        kind: "read",
        instance: { status: { integrity: "diverged" } },
      });
      expect(h.read(clean)).toMatchObject({
        kind: "read",
        instance: { status: { integrity: "clean" } },
      });
    }
  });

  it("accepts a code edit as diverged; detach keeps code and comments", () => {
    const h = fixture();
    const diverged = normalize(
      h.saved.map((file) => ({ ...file, source: file.source.replace("Label\n", "Changed\n") })),
    ).files;
    expect(h.read(diverged)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "diverged" } },
    });
    expect(
      createCatalogInstancesV1({
        program: null,
        files: diverged,
        resolveItem: h.resolveItem,
      }).rebind("i:one", "project:src/template.tsx#Parent"),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_DIVERGED" }] });
    const detached = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).detach("i:one");
    expect(detached.kind).toBe("planned");
    if (detached.kind !== "planned") return;
    const text = detached.files[0]!.source;
    expect(text).toContain("Keep this comment.");
    expect(text).toContain("<PanelChild />");
    expect(text).not.toContain("@template-instance");
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize(
          h.saved.map((file) => detached.files.find((row) => row.path === file.path) ?? file),
        ).files,
        resolveItem: h.resolveItem,
      }).list(),
    ).toEqual({ kind: "listed", instances: [] });
  });

  it("preserves comments attached to the root, member and member body during detach and rebind", () => {
    const h = fixture();
    const commented = h.saved.map((file) => ({
      ...file,
      source: file.source
        .replace("/** @template-instance ", "// Root owner comment.\n/** @template-instance ")
        .replace(
          "/** @template-instance-member i:one c:stable 0",
          "// Child owner comment.\n/** @template-instance-member i:one c:stable 0",
        )
        .replace("function PanelChild() {", "function PanelChild() {\n  // Member body comment."),
    }));
    const alias = "project:src/moved.tsx#Renamed";
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(commented).files,
      resolveItem: (item) =>
        item === alias
          ? { table: h.parent, version: catalogTemplateVersionV1(h.parent) }
          : h.resolveItem(item),
    });
    for (const result of [core.detach("i:one"), core.rebind("i:one", alias)]) {
      expect(result.kind).toBe("planned");
      if (result.kind !== "planned") continue;
      for (const comment of ["Root owner comment.", "Child owner comment.", "Member body comment."])
        expect(result.files.find((file) => file.path === "src/app.tsx")!.source).toContain(comment);
    }
  });

  it("refuses copied roots and stray or duplicate member addresses", () => {
    const h = fixture();
    const file = h.saved.find((file) => file.path === "src/app.tsx")!;
    const rootStart = file.source.indexOf("/** @template-instance");
    const memberStart = file.source.indexOf("/** @template-instance-member");
    const copy = file.source.slice(rootStart, memberStart).replaceAll("Panel", "Copy");
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize([...h.saved, { path: "src/copy.tsx", source: copy }]).files,
        resolveItem: h.resolveItem,
      }).list(),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" }],
    });
    const stray = h.saved.map((row) => ({
      ...row,
      source: row.source.replace(
        "@template-instance-member i:one",
        "@template-instance-member i:other",
      ),
    }));
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize(stray).files,
        resolveItem: h.resolveItem,
      }).list(),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID" }],
    });
    const duplicate = h.saved.map((row) => ({
      ...row,
      source: row.source.replace(
        "@template-instance-member i:one c:stable 1",
        "@template-instance-member i:one c:stable 0",
      ),
    }));
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize(duplicate).files,
        resolveItem: h.resolveItem,
      }).list(),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID" }],
    });
  });

  it("rebinds a moved template only at its pinned semantic version and retains members", () => {
    const h = fixture();
    const moved = prepared(
      "src/new-template.tsx",
      "Renamed",
      normalize([
        { path: "src/new-template.tsx", source: source[1]!.source.replaceAll("Parent", "Renamed") },
      ]).files,
    );
    expect(catalogTemplateVersionV1(moved)).toBe(catalogTemplateVersionV1(h.parent));
    const core = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: (item) =>
        item === "project:src/new-template.tsx#Renamed"
          ? { table: moved, version: catalogTemplateVersionV1(moved) }
          : item.endsWith("#Parent")
            ? undefined
            : h.resolveItem(item),
    });
    expect(core.read("i:one")).toMatchObject({
      kind: "read",
      instance: { status: { item: "missing" } },
    });
    const result = core.rebind("i:one", "project:src/new-template.tsx#Renamed");
    expect(result.kind).toBe("planned");
    if (result.kind !== "planned") return;
    const rebound = createCatalogInstancesV1({
      program: null,
      files: normalize(
        h.saved.map((file) => result.files.find((row) => row.path === file.path) ?? file),
      ).files,
      resolveItem: (item) =>
        item.endsWith("#Renamed")
          ? { table: moved, version: catalogTemplateVersionV1(moved) }
          : h.resolveItem(item),
    });
    expect(rebound.read("i:one")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean", item: "resolved" }, members: [{}, {}, {}] },
    });
    expect(
      createCatalogInstancesV1({
        program: null,
        files: h.files,
        resolveItem: () => ({ table: moved, version: `v:${"f".repeat(32)}` }),
      }).rebind("i:one", "project:src/new-template.tsx#Renamed"),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_REBIND_TARGET_MISSING" }] });
    // A rebind rewrites only the marker: fills or override given with it refuse instead of being dropped.
    const repair = { kind: "rebind", item: "project:src/new-template.tsx#Renamed" } as const;
    for (const [changes, field] of [
      [{ fills: {} }, "fills"],
      [{ fills: {}, override: true }, "fills"],
      [{ override: true }, "override"],
    ] as const) {
      expect(core.query({ kind: "update", id: "i:one", repair, ...changes }), field).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining(`takes no changes.${field}`),
            repair: {
              id: "fix-source-request",
              params: {
                component: "application_write",
                reason: "request-shape",
                field: `operations[0].changes.${field}`,
              },
            },
          },
        ],
      });
    }
  });
});

/**
 * A page instance `i:pg` (`ThingsPage` in `src/Page.tsx`) routed at `/things` under the layout
 * `Shell`, whose menu holds its item. `nav` is where that menu is: `clean`, a navigation instance
 * `i:nav` (`MainNav`) filled with the item; `linked`, that instance placed first, so placing the
 * page updated its items; `diverged`, that instance edited by hand
 * first, so placing the page added the item to its code; `literal`, a hand-written `AppNav`;
 * `fixed`, an instance whose template writes the item itself (`FixedNav`). `Footer` links to the
 * page by hand. With `layout`, the layout template `Frame` also wraps the routes as `i:frame`.
 * With `icons`, the instance's Home item has the icon `house` and, when `clean`, its Things item
 * `folder`. A placement goes through the core's `linkPages`, as a create does.
 */
function buildPageFixture(
  nav: "clean" | "linked" | "diverged" | "literal" | "fixed",
  layout = false,
  routePath = "things",
  others = false,
  icons = false,
) {
  const authored = [
    {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; export function Landing() { return <h1>Landing</h1>; } ' +
        'export function Footer() { return <a href="/things">Things</a>; } const Router = createRouter({ routes: [{ path: "/", component: Landing }, { path: "/", component: Shell, children: [] }] }); ' +
        "export default function App() { return <Router>{(props) => props.children}</Router>; }",
    },
    {
      path: "src/Shell.tsx",
      source:
        nav === "literal"
          ? 'import { AppNav } from "karst/catalog"; function ShellNav() { return <AppNav title="App" items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />; } ' +
            "export function Shell(props: {children?: any}) { return <div><ShellNav /><main>{props.children}</main></div>; }"
          : 'import { AppNav } from "karst/catalog"; export function Shell(props: {children?: any}) { return <div><main>{props.children}</main></div>; }',
    },
    {
      path: "src/nav.tsx",
      source:
        'import { AppNav } from "karst/catalog"; import { hole, type LucideIcon } from "karst/templates"; ' +
        'export function Nav() { return <AppNav title="App" items={hole<readonly { label: string; href: string; icon?: LucideIcon }[]>("items")} currentPath={() => "/"} />; }',
    },
    {
      path: "src/fixed.tsx",
      source:
        'import { AppNav } from "karst/catalog"; import { hole } from "karst/templates"; ' +
        'export function FixedNav() { return <AppNav title={hole<string>("title")} items={[{ label: "Things", href: "/things" }]} currentPath={() => "/"} />; }',
    },
    {
      path: "src/frame.tsx",
      source:
        'import { hole } from "karst/templates";\n/**\n * A frame.\n * @page layout\n */\n' +
        'export function Frame(props: { readonly children?: any }) { return <div title={hole<string>("label")}>{props.children}</div>; }',
    },
    {
      path: "src/pg.tsx",
      source:
        'import { createSignal } from "solid-js"; import { hole } from "karst/templates";\n/**\n * A page.\n * @page collection\n */\n' +
        'export function Pg() { const [n] = createSignal<number>(0); return <section>{n()}{hole<string>("label")}</section>; }',
    },
  ];
  const initial = normalizeNav(authored).files;
  const tables = [
    prepared("src/nav.tsx", "Nav", initial),
    prepared("src/fixed.tsx", "FixedNav", initial),
    prepared("src/pg.tsx", "Pg", initial),
    prepared("src/frame.tsx", "Frame", initial),
  ];
  const tableOf = (name: string) => tables.find((table) => table.template.export === name)!;
  const itemOf = (table: TemplateSlotTable) => `library:${table.template.export}`;
  const resolveItem = (item: string) => {
    const table = tables.find((row) => `library:${row.template.export}` === item);
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  let saved: Sources = authored;
  const core = (sources: Sources) =>
    createCatalogInstancesV1({
      program: null,
      files: normalizeNav(sources).files,
      resolveItem,
      itemOf,
    });
  type Placement = (files: readonly NormFile[]) => Parameters<typeof placeFilledTemplate>[1];
  /** The placement operations of one fill on `files`. */
  const placing = (
    files: readonly NormFile[],
    template: string,
    id: string,
    name: string,
    fills: Readonly<Record<string, TemplateFillValue>>,
    placement: Placement,
  ) => {
    const at = placement(files);
    const filled = fillTemplate(tableOf(template), fills, {
      program: null,
      instanceKey: id.slice(2),
      name,
      modules: files,
    });
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id,
      table: tableOf(template),
      files,
      path: at.path,
      itemOf,
    });
    return placeFilledTemplate(marked, at);
  };
  const place = (
    template: string,
    id: string,
    name: string,
    fills: Readonly<Record<string, TemplateFillValue>>,
    placement: Placement,
  ) => {
    const files = normalizeNav(saved).files;
    const operations = placing(files, template, id, name, fills, placement);
    const linked = core(saved).linkPages(operations);
    if (linked !== undefined && "kind" in linked) throw new Error(JSON.stringify(linked));
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: linked?.operations ?? operations,
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    saved = [
      ...saved.map((file) => ({
        ...file,
        source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
      })),
      ...outcome.changed
        .filter((row) => !saved.some((file) => file.path === row.path))
        .map((row) => ({ path: row.path, source: row.text })),
    ];
  };
  const items = (...pages: readonly (readonly [string, string, string?])[]) => ({
    items: {
      kind: "literal" as const,
      value: pages.map(([label, href, icon]): JsonValue =>
        icons && icon !== undefined ? { label, href, icon } : { label, href },
      ),
    },
  });
  const inShell = () => ({
    kind: "jsx" as const,
    path: "src/Shell.tsx",
    parent: { kind: "component" as const, path: "src/Shell.tsx", name: "Shell" },
    placement: { kind: "first" as const },
  });
  const page = (link: boolean) =>
    place("Pg", "i:pg", "ThingsPage", { label: { kind: "literal", value: "Things" } }, (files) => ({
      kind: "route",
      path: "src/Page.tsx",
      export: "named",
      routePath,
      parent: nfRouteParentsV1(files)[0]!.ref,
      ...(link ? { link: { label: "Things" } } : {}),
    }));
  if (nav === "clean") {
    page(false);
    // A second page with its own item, for two removals that drop items from one navigation instance.
    if (others)
      place(
        "Pg",
        "i:pg2",
        "OthersPage",
        { label: { kind: "literal", value: "Others" } },
        (files) => ({
          kind: "route",
          path: "src/Others.tsx",
          export: "named",
          routePath: "others",
          parent: nfRouteParentsV1(files)[0]!.ref,
        }),
      );
    place(
      "Nav",
      "i:nav",
      "MainNav",
      others
        ? items(["Home", "/", "house"], ["Things", "/things", "folder"], ["Others", "/others"])
        : items(["Home", "/", "house"], ["Things", "/things", "folder"]),
      inShell,
    );
  } else if (nav === "linked" || nav === "diverged") {
    place("Nav", "i:nav", "MainNav", items(["Home", "/", "house"]), inShell);
    if (nav === "diverged")
      saved = saved.map((file) =>
        file.path !== "src/Shell.tsx"
          ? file
          : { ...file, source: file.source.replace('title="App"', 'title="Mine"') },
      );
    page(true);
  } else if (nav === "fixed") {
    page(false);
    place("FixedNav", "i:nav", "MainNav", { title: { kind: "literal", value: "App" } }, inShell);
  } else page(true);
  if (layout)
    place("Frame", "i:frame", "AppFrame", { label: { kind: "literal", value: "Frame" } }, () => ({
      kind: "route",
      path: "src/Frame.tsx",
      export: "named",
      layout: true,
    }));
  /** The operations that place a page `id` routed at `routePath` under `Shell` on `sources`, with its link. */
  const pageOperations = (sources: Sources, id: string, name: string, path: string, at: string) =>
    placing(
      normalizeNav(sources).files,
      "Pg",
      id,
      name,
      { label: { kind: "literal", value: name } },
      (files) => ({
        kind: "route",
        path,
        export: "named",
        routePath: at,
        parent: nfRouteParentsV1(files)[0]!.ref,
        link: {},
      }),
    );
  return { saved, core, normalize: normalizeNav, pageOperations };
}
function pageFixture(...args: Parameters<typeof buildPageFixture>) {
  return memoized(buildPageFixture, args);
}

/**
 * Templates over `src/foo.ts`'s `Foo` (also its default export, as `src/bar.ts`'s `Bar` is), placed
 * into `src/app.tsx` (`D` reads `src/pair.ts`'s destructured `Foo` only in a type): `A` reads `Foo` only in a type,
 * `B` calls it, `P` reads it in a type and its child `C` declares and reads a local `Foo`, and `N` reads the
 * package namespace `solid` only in a type.
 */
function buildModeFixture() {
  const templates = [
    {
      path: "src/foo.ts",
      source: "export function Foo(): number { return 1; }\nexport default Foo;\n",
    },
    {
      path: "src/bar.ts",
      source: 'export function Bar(): string { return "b"; }\nexport default Bar;\n',
    },
    {
      path: "src/pair.ts",
      source: "export const { Zed, Foo } = { Zed: 0, Foo: (): number => 1 };\n",
    },
    {
      path: "src/pair2.ts",
      source: 'export const { Zed, Foo } = { Zed: 0, Foo: (): string => "b" };\n',
    },
    {
      path: "src/d.tsx",
      source:
        'import { hole } from "karst/templates"; import { Foo } from "./pair"; ' +
        'export function D(props: { f?: ReturnType<typeof Foo> }) { return <q title={hole<string>("label")}>{props.f}</q>; }',
    },
    {
      path: "src/a.tsx",
      source:
        'import { hole } from "karst/templates"; import { Foo } from "./foo"; ' +
        'export function A(props: { f?: ReturnType<typeof Foo> }) { return <i title={hole<string>("label")}>{props.f}</i>; }',
    },
    {
      path: "src/b.tsx",
      source:
        'import { hole } from "karst/templates"; import { Foo } from "./foo"; ' +
        'export function B() { return <b title={hole<string>("label")}>{Foo()}</b>; }',
    },
    {
      path: "src/p.tsx",
      source:
        'import { hole } from "karst/templates"; import { Foo } from "./foo"; ' +
        'export function P(props: { f?: ReturnType<typeof Foo> }) { return <div>{hole<JSX.Element>("child")}{props.f}</div>; }',
    },
    {
      path: "src/c.tsx",
      source:
        'import { hole } from "karst/templates"; ' +
        'export function C() { const Foo: number = 2; return <s title={hole<string>("label")}>{Foo}</s>; }',
    },
    {
      path: "src/n.tsx",
      source:
        'import { hole } from "karst/templates"; import * as solid from "solid-js"; ' +
        'export function N(props: { f?: ReturnType<typeof solid.createSignal<number>> }) { return <u title={hole<string>("label")}>{props.f?.[0]()}</u>; }',
    },
  ];
  const basis = normalize(templates).files;
  const tables = new Map(
    [
      ["src/a.tsx", "A"],
      ["src/b.tsx", "B"],
      ["src/p.tsx", "P"],
      ["src/c.tsx", "C"],
      ["src/n.tsx", "N"],
      ["src/d.tsx", "D"],
    ].map(([path, name]) => [name!, prepared(path!, name!, basis)]),
  );
  const itemOf = (table: TemplateSlotTable) =>
    `project:${table.template.module}#${table.template.export}`;
  const resolveItem = (item: string) => {
    const table = [...tables.values()].find((row) => itemOf(row) === item);
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  type Sources = readonly { readonly path: string; readonly source: string }[];
  const withApp = (app: string): Sources => [...templates, { path: "src/app.tsx", source: app }];
  /** The operations that place `template` as instance `i:<key>` last in `App`, on `files`. */
  const placing = (files: readonly NormFile[], template: string, key: string) => {
    const table = tables.get(template)!;
    const label = { label: { kind: "literal" as const, value: key } };
    const fills: Readonly<Record<string, TemplateFillValue>> =
      template === "P"
        ? { child: { kind: "child-template", key: "c:one", table: tables.get("C")!, fills: label } }
        : label;
    const filled = fillTemplate(table, fills, {
      program: null,
      instanceKey: key,
      name: `${template}Panel`,
      modules: files,
    });
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: `i:${key}`,
      table,
      files,
      path: "src/app.tsx",
      itemOf,
    });
    return placeFilledTemplate(marked, {
      kind: "jsx",
      path: "src/app.tsx",
      parent: { kind: "component", path: "src/app.tsx", name: "App" },
      placement: { kind: "last" },
    });
  };
  /** One batch placing each `[template, key]` on `sources`: the printed sources and the warm files. */
  const place = (sources: Sources, ...rows: readonly (readonly [string, string])[]) => {
    const files = normalize(sources).files;
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: rows.flatMap(([template, key]) => placing(files, template, key)),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    const changed = new Map(outcome.changed.map((row) => [row.path, row]));
    return {
      sources: sources.map((file) => ({
        ...file,
        source: changed.get(file.path)?.text ?? file.source,
      })),
      warm: files.map((file) => changed.get(file.path)?.file ?? file),
    };
  };
  const integrity = (files: readonly NormFile[], id: string) => {
    const read = createCatalogInstancesV1({ program: null, files, resolveItem }).read(id);
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    return read.instance.status.integrity;
  };
  /** `sources` with `app.tsx`'s text changed by `edit`, as a hand edit. */
  const editApp = (sources: Sources, edit: (text: string) => string): Sources =>
    sources.map((file) =>
      file.path === "src/app.tsx" ? { ...file, source: edit(file.source) } : file,
    );
  return { withApp, place, integrity, editApp };
}
function modeFixture() {
  return memoized(buildModeFixture, []);
}

describe("a seal's import modes follow the instance's own reads", () => {
  const unused =
    'import { Foo } from "./foo";\nexport default function App() { return <main />; }\n';
  const made =
    'import { Foo } from "./foo";\nexport const made = Foo();\nexport default function App() { return <main />; }\n';

  it("keeps a type-only reader clean when another template or a hand edit reads the binding as a value", () => {
    const m = modeFixture();
    const placed = m.place(m.withApp(unused), ["A", "a"]);
    expect(m.integrity(normalize(placed.sources).files, "i:a")).toBe("clean");
    // Template B's `Foo()` settles the module's binding to `value`; A's code is unchanged.
    const withB = m.place(placed.sources, ["B", "b"]);
    const withBFiles = normalize(withB.sources).files;
    expect(withB.sources.find((file) => file.path === "src/app.tsx")!.source).toContain("Foo()");
    expect(m.integrity(withBFiles, "i:a")).toBe("clean");
    expect(m.integrity(withBFiles, "i:b")).toBe("clean");
    // The same through a hand edit outside every instance.
    const edited = m.editApp(placed.sources, (text) => `${text}export const made = Foo();\n`);
    expect(m.integrity(normalize(edited).files, "i:a")).toBe("clean");
  });

  it("keeps it clean when the module's only other value read goes", () => {
    const m = modeFixture();
    const placed = m.place(m.withApp(made), ["A", "a"]);
    expect(m.integrity(normalize(placed.sources).files, "i:a")).toBe("clean");
    const removed = m.editApp(placed.sources, (text) =>
      text.replace(/export const made = Foo\(\);\n/u, ""),
    );
    expect(removed.find((file) => file.path === "src/app.tsx")!.source).not.toContain("made");
    expect(m.integrity(normalize(removed).files, "i:a")).toBe("clean");
  });

  it("seals two templates of one batch clean, and the warm tree as the cold reopen", () => {
    const m = modeFixture();
    const placed = m.place(m.withApp(unused), ["A", "a"], ["B", "b"]);
    const cold = normalize(placed.sources).files;
    expect(m.integrity(cold, "i:a")).toBe("clean");
    expect(m.integrity(cold, "i:b")).toBe("clean");
    // Warm = cold: the applied run's own trees give the reopened source's seals.
    expect(m.integrity(placed.warm, "i:a")).toBe("clean");
    expect(m.integrity(placed.warm, "i:b")).toBe("clean");
    expect(catalogInstanceSealsV1(placed.warm)).toEqual(catalogInstanceSealsV1(cold));
  });

  it("does not count a shadowing local's value read as a read of the import", () => {
    const m = modeFixture();
    const placed = m.place(m.withApp(unused), ["P", "p"]);
    // Filling renames the child's local `Foo` away from the module's import (renaming it back is
    // a code edit, so a clean instance never shadows): its value read is no read of the import.
    const app = placed.sources.find((file) => file.path === "src/app.tsx")!.source;
    expect(app).toMatch(/const Foo2: number = 2/u);
    expect(m.integrity(normalize(placed.sources).files, "i:p")).toBe("clean");
    const withB = m.place(placed.sources, ["B", "b"]);
    expect(m.integrity(normalize(withB.sources).files, "i:p")).toBe("clean");
  });

  it("seals a namespace read only in a type the same with and without an outside value read", () => {
    const m = modeFixture();
    const app =
      'import * as solid from "solid-js";\nexport const made = solid.createSignal(0);\nexport default function App() { return <main />; }\n';
    const placed = m.place(m.withApp(app), ["N", "n"]);
    const before = normalize(placed.sources).files;
    expect(m.integrity(before, "i:n")).toBe("clean");
    // Normalization settles no namespace binding, so dropping the outside read is spelled with
    // the written `import type * as` it allows; the instance's code reads `solid` the same.
    const dropped = m.editApp(placed.sources, (text) =>
      text
        .replace("import * as solid", "import type * as solid")
        .replace(/export const made = solid\.createSignal\(0\);\n/u, ""),
    );
    expect(dropped.find((file) => file.path === "src/app.tsx")!.source).toContain(
      'import type * as solid from "solid-js";',
    );
    const after = normalize(dropped).files;
    expect(m.integrity(after, "i:n")).toBe("clean");
    expect(catalogInstanceSealsV1(after).get("i:n")!.seal).toBe(
      catalogInstanceSealsV1(before).get("i:n")!.seal,
    );
  });

  it("follows a type read of a destructured export to its declaration, so retargeting the binding diverges", () => {
    const m = modeFixture();
    const placed = m.place(m.withApp("export default function App() { return <main />; }\n"), [
      "D",
      "d",
    ]);
    const text = placed.sources.find((file) => file.path === "src/app.tsx")!.source;
    expect(text).toMatch(/from "\.\/pair";/u);
    expect(m.integrity(normalize(placed.sources).files, "i:d")).toBe("clean");
    const retargeted = m.editApp(placed.sources, (source) =>
      source.replace('from "./pair";', 'from "./pair2";'),
    );
    expect(m.integrity(normalize(retargeted).files, "i:d")).toBe("diverged");
  });

  it("follows a type read through a default binding to its declaration, so retargeting the binding diverges", () => {
    const m = modeFixture();
    const app =
      'import Foo from "./foo";\nexport const made = Foo();\nexport default function App() { return <main />; }\n';
    const placed = m.place(m.withApp(app), ["A", "a"]);
    const text = placed.sources.find((file) => file.path === "src/app.tsx")!.source;
    // The placement reuses the module's default binding for A's `Foo`.
    expect(text).not.toMatch(/import \{[^}]*Foo[^}]*\} from "\.\/foo"/u);
    expect(m.integrity(normalize(placed.sources).files, "i:a")).toBe("clean");
    const retargeted = m.editApp(placed.sources, (source) =>
      source.replace('import Foo from "./foo";', 'import Foo from "./bar";'),
    );
    expect(m.integrity(normalize(retargeted).files, "i:a")).toBe("diverged");
  });
});

describe("page links under a navigation instance", () => {
  const text = (sources: Sources, path: string) =>
    sources.find((file) => file.path === path)?.source;
  const readNav = (p: ReturnType<typeof pageFixture>, sources: Sources) => {
    const read = p.core(sources).read("i:nav");
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    return read.instance;
  };

  it("adds a page's link under a clean navigation instance as an update of its items, which leaves it clean", () => {
    const p = pageFixture("linked");
    expect(readNav(p, p.saved)).toMatchObject({
      status: { integrity: "clean" },
      record: {
        fills: {
          items: {
            value: [
              { label: "Home", href: "/" },
              { label: "Things", href: "/things" },
            ],
          },
        },
      },
    });
    expect(text(p.saved, "src/Shell.tsx")).toMatch(/label: "Things",\s*href: "\/things"/u);
  });

  it("adds every link of one save under one navigation instance in one update, in route order", () => {
    const p = pageFixture("linked");
    const operations = [
      ...p.pageOperations(p.saved, "i:a", "AlphaPage", "src/Alpha.tsx", "alpha"),
      ...p.pageOperations(p.saved, "i:b", "BetaPage", "src/Beta.tsx", "beta"),
    ];
    const linked = p.core(p.saved).linkPages(operations);
    if (linked === undefined || "kind" in linked) throw new Error(JSON.stringify(linked));
    expect(linked.operations.filter((row) => row.kind === "instance.update")).toHaveLength(1);
    const routes = linked.operations.flatMap((row) => (row.kind === "route.create" ? [row] : []));
    expect(routes.map((row) => row.link)).toEqual([undefined, undefined]);
    expect([...linked.linked].map((at) => linked.operations[at]!.kind)).toEqual([
      "route.create",
      "route.create",
    ]);
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: p.normalize(p.saved).files,
      operations: linked.operations,
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    const after = p.saved.map((file) => ({
      ...file,
      source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    expect(
      readNav(p, [
        ...after,
        ...outcome.changed
          .filter((row) => !p.saved.some((file) => file.path === row.path))
          .map((row) => ({ path: row.path, source: row.text })),
      ]),
    ).toMatchObject({
      status: { integrity: "clean" },
      record: {
        fills: {
          items: {
            value: [
              { label: "Home", href: "/" },
              { label: "Things", href: "/things" },
              { label: "Alpha", href: "/alpha" },
              { label: "Beta", href: "/beta" },
            ],
          },
        },
      },
    });
  });

  it("keeps the other items' icons when a page's link is added through the items, and refills them unchanged", () => {
    const p = pageFixture("linked", false, "things", false, true);
    expect(readNav(p, p.saved)).toMatchObject({
      status: { integrity: "clean" },
      record: {
        fills: {
          items: {
            value: [
              { label: "Home", href: "/", icon: "house" },
              { label: "Things", href: "/things" },
            ],
          },
        },
      },
    });
    const shell = text(p.saved, "src/Shell.tsx")!;
    expect(shell).toContain('import HouseIcon from "@lucide/solid/icons/house";');
    expect(shell).toMatch(/label: "Home",\s*href: "\/",\s*icon: HouseIcon/u);
    expect(shell).toMatch(/label: "Things",\s*href: "\/things"\s*\}/u);
    // Refilling the clean instance with its own fills writes the same code.
    const record = readNav(p, p.saved).record;
    const plan = p.core(p.saved).update("i:nav", { fills: record.fills as never });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.files.find((row) => row.path === "src/Shell.tsx")?.source ?? shell).toBe(shell);
  });

  it("keeps the direct edit of a diverged navigation instance's code", () => {
    const p = pageFixture("diverged");
    expect(readNav(p, p.saved)).toMatchObject({
      status: { integrity: "diverged" },
      record: { fills: { items: { value: [{ label: "Home", href: "/" }] } } },
    });
    expect(text(p.saved, "src/Shell.tsx")).toMatch(/label: "Things",\s*href: "\/things"/u);
  });
});

describe("removal", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  type Plan = ReturnType<Core["query"]>;
  const removal = (plan: Plan) => {
    if (plan.kind !== "planned" || plan.removal === undefined)
      throw new Error(JSON.stringify(plan));
    return plan.removal;
  };
  const text = (sources: Sources, path: string) =>
    sources.find((file) => file.path === path)?.source;
  const coreOf = (h: ReturnType<typeof fixture>, sources: Sources = h.saved) =>
    createCatalogInstancesV1({
      program: null,
      files: normalize(sources).files,
      resolveItem: h.resolveItem,
    });

  it("removes a JSX-placed instance: its use and members go, the module and its other comments stay", () => {
    const h = fixture();
    const plan = coreOf(h).remove("i:one", { edges: [] });
    expect(removal(plan)).toMatchObject({
      instances: ["i:one"],
      routes: [],
      collections: [],
      kept: [{ path: "src/app.tsx", reason: "code" }],
      deadLinks: [],
      declarations: [
        { instance: "i:one", path: "src/app.tsx", name: "Panel" },
        { name: "PanelChild" },
        { name: "PanelChild2" },
      ],
    });
    expect(plan).toMatchObject({
      operations: [
        { kind: "jsx.remove", comments: "remove" },
        { kind: "declaration.remove" },
        { kind: "declaration.remove" },
        { kind: "declaration.remove" },
      ],
    });
    const after = applyPlan(h.saved, plan);
    const app = text(after, "src/app.tsx")!;
    expect(app).toContain("Keep this comment.");
    expect(app).not.toMatch(/Panel|@template-instance/u);
    expect(app).toContain("<main />");
    expect(coreOf(h, after).list()).toEqual({ kind: "listed", instances: [] });
  });

  it("removes a declaration-placed instance, which has no use", () => {
    const h = fixture(source, undefined, { kind: "declaration", path: "src/app.tsx" });
    const plan = coreOf(h).remove("i:one", { edges: [] });
    expect(plan).toMatchObject({
      operations: [
        { kind: "declaration.remove" },
        { kind: "declaration.remove" },
        { kind: "declaration.remove" },
      ],
    });
    expect(text(applyPlan(h.saved, plan), "src/app.tsx")).not.toContain("Panel");
  });

  it("removes a diverged instance as it is, with the comments inside its members and none outside", () => {
    const h = fixture();
    const edited = h.saved.map((file) => ({
      ...file,
      source: file.source
        .replace("Label\n", "Changed\n")
        .replace("/** @template-instance ", "// Root owner comment.\n/** @template-instance ")
        .replace("function PanelChild() {", "function PanelChild() {\n  // Member body comment."),
    }));
    expect(coreOf(h, edited).read("i:one")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "diverged" } },
    });
    const app = text(
      applyPlan(edited, coreOf(h, edited).remove("i:one", { edges: [] })),
      "src/app.tsx",
    )!;
    expect(app).toContain("Keep this comment.");
    expect(app).not.toMatch(/Root owner comment|Member body comment|Changed|Panel/u);
  });

  it("removes a member in another module with it, and that module once it holds nothing else", () => {
    const h = fixture();
    const module = text(h.saved, "src/app.tsx")!;
    const start = module.indexOf("/** @template-instance-member");
    const next = module.indexOf("/** @template-instance-member", start + 1);
    const moved = [
      ...h.saved.map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : {
              ...file,
              source:
                'import { PanelChild as ChildAlias } from "./moved";\n' +
                (module.slice(0, start) + module.slice(next)).replace(
                  /\bPanelChild\b/gu,
                  "ChildAlias",
                ),
            },
      ),
      {
        path: "src/moved.tsx",
        source: module
          .slice(start, next)
          .replace("function PanelChild", "export function PanelChild"),
      },
    ];
    expect(coreOf(h, moved).read("i:one")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        members: expect.arrayContaining([
          { key: "c:stable", use: 0, path: "src/moved.tsx", name: "PanelChild" },
        ]),
      },
    });
    const plan = coreOf(h, moved).remove("i:one", { edges: [] });
    expect(plan).toMatchObject({ removed: ["src/moved.tsx"] });
    expect(removal(plan).declarations).toContainEqual({
      instance: "i:one",
      path: "src/moved.tsx",
      name: "PanelChild",
    });
    const after = applyPlan(moved, plan);
    expect(after.map((file) => file.path)).not.toContain("src/moved.tsx");
    expect(text(after, "src/app.tsx")).not.toMatch(/Panel|ChildAlias|moved/u);
  });

  it("removes a module left with only imports, and keeps and reports one with a side-effect import", () => {
    const h = fixture(source, undefined, {
      kind: "module",
      path: "src/panel.tsx",
      export: "named",
    });
    expect(coreOf(h).remove("i:one", { edges: [] })).toMatchObject({
      removed: ["src/panel.tsx"],
      removal: { kept: [] },
    });
    const styled = h.saved.map((file) =>
      file.path !== "src/panel.tsx"
        ? file
        : { ...file, source: `import "./panel.css";\n${file.source}` },
    );
    const plan = coreOf(h, styled).remove("i:one", { edges: [] });
    expect(plan).not.toHaveProperty("removed");
    expect(removal(plan).kept).toEqual([{ path: "src/panel.tsx", reason: "side-effect-import" }]);
    expect(text(applyPlan(styled, plan), "src/panel.tsx")).toMatch(
      /^import "\.\/panel\.css";\s*$/u,
    );
  });

  it("keeps and reports a module that still holds a hand comment, an area record or another assembly's record; an @area tag block goes with it", () => {
    const h = fixture(source, undefined, {
      kind: "module",
      path: "src/panel.tsx",
      export: "named",
    });
    const module = text(h.saved, "src/panel.tsx")!;
    const withText = (next: string) =>
      h.saved.map((file) => (file.path !== "src/panel.tsx" ? file : { ...file, source: next }));
    const outcome = (next: string) => {
      const sources = withText(next);
      const plan = coreOf(h, sources).remove("i:one", { edges: [] });
      return { plan, after: plan.kind === "planned" ? applyPlan(sources, plan) : sources };
    };
    const trailing = outcome(`${module}\n// Hand note at the end.\n`);
    expect(removal(trailing.plan).kept).toEqual([{ path: "src/panel.tsx", reason: "comments" }]);
    expect(text(trailing.after, "src/panel.tsx")).toContain("// Hand note at the end.");
    expect(text(trailing.after, "src/panel.tsx")).not.toContain("Panel");
    const at = module.indexOf(
      "/** @template-instance-member",
      module.indexOf("/** @template-instance-member") + 1,
    );
    const between = outcome(
      `${module.slice(0, at)}\n// Hand note between members.\n\n${module.slice(at)}`,
    );
    expect(removal(between.plan).kept).toEqual([{ path: "src/panel.tsx", reason: "comments" }]);
    expect(text(between.after, "src/panel.tsx")).toContain("// Hand note between members.");
    const tagged = outcome(`/** @area things */\n${module}`);
    expect(tagged.plan).toMatchObject({ removed: ["src/panel.tsx"], removal: { kept: [] } });
    const record = '/**\n * @area-record {"slug":"things","title":"Things"}\n */';
    const recorded = outcome(`${record}\n\n${module}`);
    expect(removal(recorded.plan).kept).toEqual([{ path: "src/panel.tsx", reason: "area-record" }]);
    expect(text(recorded.after, "src/panel.tsx")).toContain("@area-record");
    // One attached to the removed root is that code's, and refuses.
    expect(
      coreOf(h, withText(`${record}\n${module}`)).remove("i:one", { edges: [] }),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_EDIT_OPERATION_REFUSED" }] });
    const other = assemblyModule(
      catalogAssemblyRecordV1({
        id: "a:other",
        blueprint: { name: "Other", version: `v:${"4".repeat(32)}` },
        params: {},
        borrowed: { store: "notes" },
        parts: { store: { state: "borrowed" } },
      }),
    );
    const assembled = outcome(`${module}\n${other}`);
    expect(removal(assembled.plan).kept).toEqual([
      { path: "src/panel.tsx", reason: "assembly-record" },
    ]);
    expect(text(assembled.after, "src/panel.tsx")).toContain("@assembly a:other");
  });

  it("refuses a use whose props hold JSX", () => {
    const h = fixture();
    const props = h.saved.map((file) => ({
      ...file,
      source: file.source.replace("<Panel />", "<Panel extra={<b>hand</b>} />"),
    }));
    expect(coreOf(h, props).remove("i:one", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVAL_LEAVES_DEPENDENTS",
          repair: {
            id: "fix-route-removal",
            params: {
              path: "src/app.tsx",
              reason: "use-children",
              id: "i:one",
              sites: ["src/app.tsx#App"],
            },
          },
        },
      ],
    });
  });

  it("removes a page routed with two parameters, and lists links into it as dead", () => {
    const p = pageFixture("clean", false, "things/:a/:b");
    const plan = p.core(p.saved).remove("i:pg", {
      edges: [{ kind: "links-to", from: "decl:app#Footer", to: "route:/things/:a/:b" }],
    });
    expect(removal(plan)).toMatchObject({
      routes: ["/things/:a/:b"],
      deadLinks: [{ from: "decl:app#Footer", to: "route:/things/:a/:b" }],
    });
    expect(text(applyPlan(p.saved, plan), "src/app.tsx")).not.toContain("ThingsPage");
  });

  it("removes a page with its route and its menu item from a clean navigation instance's fills; links into it are listed dead", () => {
    const p = pageFixture("clean");
    expect(p.core(p.saved).read("i:nav")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const edges = [
      { kind: "links-to", from: "decl:app#Footer", to: "route:/things" },
      { kind: "links-to", from: "decl:Shell#MainNav", to: "route:/things" },
      { kind: "links-to", from: "decl:app#Footer", to: "route:/" },
      { kind: "renders", from: "route:/things", to: "decl:Page#ThingsPage" },
    ];
    const plan = p.core(p.saved).remove("i:pg", { edges });
    expect(plan).toMatchObject({ removed: ["src/Page.tsx"] });
    expect(plan.kind === "planned" && plan.operations!.map((row) => row.kind)).toEqual([
      "module.import.ensure",
      "instance.update",
      "route.remove",
      "declaration.remove",
      "module.remove",
    ]);
    expect(removal(plan)).toMatchObject({
      routes: ["/things"],
      menu: [{ instance: "i:nav", how: "fills" }],
      deadLinks: [{ from: "decl:app#Footer", to: "route:/things" }],
    });
    const after = applyPlan(p.saved, plan);
    expect(text(after, "src/app.tsx")).not.toMatch(/ThingsPage|path: "things"/u);
    expect(text(after, "src/app.tsx")).toContain('<a href="/things">');
    expect(text(after, "src/Shell.tsx")).not.toContain("/things");
    expect(text(after, "src/Shell.tsx")).toMatch(/label: "Home",\s*href: "\/"/u);
    expect(p.core(after).read("i:nav")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { items: { value: [{ label: "Home", href: "/" }] } } },
      },
    });
  });

  it("removes a page's item with its icon import from a clean navigation instance; the other icons stay", () => {
    const p = pageFixture("clean", false, "things", false, true);
    const before = text(p.saved, "src/Shell.tsx")!;
    expect(before).toContain('import FolderIcon from "@lucide/solid/icons/folder";');
    expect(before).toMatch(/href: "\/things",\s*icon: FolderIcon/u);
    const plan = p.core(p.saved).remove("i:pg", { edges: [] });
    const after = applyPlan(p.saved, plan);
    const shell = text(after, "src/Shell.tsx")!;
    expect(shell).not.toContain("Folder");
    expect(shell).not.toContain("/things");
    expect(shell).toContain('import HouseIcon from "@lucide/solid/icons/house";');
    expect(shell).toMatch(/href: "\/",\s*icon: HouseIcon/u);
    expect(p.core(after).read("i:nav")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { items: { value: [{ label: "Home", href: "/", icon: "house" }] } } },
      },
    });
  });

  it("removes a page whose menu item sits in a diverged navigation instance or a hand-written menu: route.remove takes the item with the row", () => {
    for (const nav of ["diverged", "literal"] as const) {
      const p = pageFixture(nav);
      if (nav === "diverged")
        expect(p.core(p.saved).read("i:nav")).toMatchObject({
          kind: "read",
          instance: { status: { integrity: "diverged" } },
        });
      expect(text(p.saved, "src/Shell.tsx")).toContain('href: "/things"');
      const plan = p.core(p.saved).remove("i:pg", {
        edges: [
          {
            kind: "links-to",
            from: nav === "literal" ? "decl:Shell#ShellNav" : "decl:Shell#MainNav",
            to: "route:/things",
          },
        ],
      });
      expect(plan.kind === "planned" && plan.operations!.map((row) => row.kind), nav).toEqual([
        "route.remove",
        "declaration.remove",
        "module.remove",
      ]);
      expect(removal(plan), nav).toMatchObject({
        routes: ["/things"],
        deadLinks: [],
        ...(nav === "diverged" ? { menu: [{ instance: "i:nav", how: "code" }] } : {}),
      });
      if (nav === "literal") expect(removal(plan)).not.toHaveProperty("menu");
      expect(text(applyPlan(p.saved, plan), "src/Shell.tsx"), nav).not.toContain("/things");
    }
    // The declaration that held the menu item still names the route elsewhere: that link is dead.
    const p = pageFixture("literal");
    const extra = p.saved.map((file) =>
      file.path !== "src/Shell.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              "function ShellNav() {",
              'function ShellNav() {\n  const help: string = "/things";',
            ),
          },
    );
    expect(text(extra, "src/Shell.tsx")).toContain('const help: string = "/things"');
    expect(
      removal(
        p.core(extra).remove("i:pg", {
          edges: [{ kind: "links-to", from: "decl:Shell#ShellNav", to: "route:/things" }],
        }),
      ),
    ).toMatchObject({ deadLinks: [{ from: "decl:Shell#ShellNav", to: "route:/things" }] });
  });

  it("refuses a removal that would edit another instance's code it cannot update, naming that instance", () => {
    const p = pageFixture("fixed");
    expect(p.core(p.saved).read("i:nav")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(p.core(p.saved).remove("i:pg", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            id: "fix-instance-callsite",
            params: {
              id: "i:pg",
              reason: "in-instance",
              instance: "i:nav",
              sites: ["src/Shell.tsx#MainNav"],
            },
          },
        },
      ],
    });
  });

  it("refuses a layout instance, whose route row has child routes", () => {
    const p = pageFixture("literal", true);
    expect(p.core(p.saved).remove("i:frame", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVAL_LEAVES_DEPENDENTS",
          repair: { id: "fix-route-removal", params: { reason: "child-routes" } },
        },
      ],
    });
  });

  it("refuses a root with two JSX uses or a use with children, naming the sites", () => {
    const h = fixture();
    const twice = h.saved.map((file) => ({
      ...file,
      source: file.source.replace("<Panel />", "<Panel /><Panel />"),
    }));
    expect(coreOf(h, twice).remove("i:one", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            id: "fix-instance-callsite",
            params: {
              id: "i:one",
              reason: "uses",
              count: 2,
              sites: ["src/app.tsx#App", "src/app.tsx#App"],
            },
          },
        },
      ],
    });
    const parent = h.saved.map((file) => ({
      ...file,
      source: file.source.replace("<Panel />", "<Panel>kept</Panel>"),
    }));
    expect(coreOf(h, parent).remove("i:one", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVAL_LEAVES_DEPENDENTS",
          repair: {
            id: "fix-route-removal",
            params: {
              path: "src/app.tsx",
              reason: "use-children",
              id: "i:one",
              sites: ["src/app.tsx#App"],
            },
          },
        },
      ],
    });
  });

  it("refuses a use inside another instance, and a removed member holding another instance's mount", () => {
    const g = groupFixture();
    const loose = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp"));
    const nested = editIn(editIn(loose, "App", "<Side />", ""), "Board", "<ul>", "<ul><Side />");
    expect(nested[0]!.source).toMatch(/<ul>\s*<Side \/>/u);
    const core = g.core(nested);
    expect(core.remove("i:side", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            params: {
              id: "i:side",
              reason: "in-instance",
              instance: "i:grp",
              sites: ["src/app.tsx#Board"],
            },
          },
        },
      ],
    });
    expect(core.remove("i:grp", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            params: {
              id: "i:grp",
              reason: "holds-mount",
              instance: "i:side",
              sites: ["src/app.tsx#Board"],
            },
          },
        },
      ],
    });
  });

  it('refuses an assembly part and a collection without collections:"remove"', () => {
    const g = groupFixture();
    expect(g.core(g.saved).remove("i:side", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVAL_LEAVES_DEPENDENTS",
          message: expect.stringMatching(/"assembly\.update".*"assembly\.remove"/u),
          repair: {
            id: "remove-assembly",
            params: { reason: "assembly-part", id: "a:grp", part: "side", instance: "i:side" },
          },
        },
      ],
    });
    const store = singleFixture(
      'import { collection } from "karst/db"; import { hole } from "karst/templates"; export const Store = collection(hole<string>("name"), { title: { type: "text", required: true } });',
      { name: { kind: "literal", value: "notes" } },
      undefined,
      true,
    );
    const core = createCatalogInstancesV1({
      program: null,
      files: store.files,
      resolveItem: store.resolveItem,
    });
    // Another assembly that borrows the collection still uses it.
    const borrowing = [
      ...store.saved,
      {
        path: "src/Other.assembly.ts",
        source: assemblyModule(
          catalogAssemblyRecordV1({
            id: "a:other",
            blueprint: { name: "Other", version: `v:${"4".repeat(32)}` },
            params: {},
            borrowed: { store: "notes" },
            parts: { store: { state: "borrowed" } },
          }),
        ),
      },
    ];
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize(borrowing).files,
        resolveItem: store.resolveItem,
      }).remove("i:single", { collections: "remove", edges: [] }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: { params: { id: "i:single", references: ["a:other -> collection:notes"] } },
        },
      ],
    });
    expect(core.remove("i:single", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
          repair: {
            id: "fix-instance-collection",
            params: { id: "i:single", reason: "removal", collections: ["notes"] },
          },
        },
      ],
    });
    expect(core.remove("i:single", { collections: "remove", edges: [] })).toMatchObject({
      kind: "planned",
      removed: ["src/store.ts"],
      removal: { collections: ["notes"], references: "advisory" },
    });
    expect(
      core.remove("i:single", {
        collections: "remove",
        edges: [
          { kind: "reads", from: "decl:app#App", to: "collection:notes" },
          { kind: "relates", from: "collection:notes", to: "collection:other" },
        ],
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: {
            id: "remove-instance-reference",
            params: { id: "i:single", references: ["decl:app#App -> collection:notes"] },
          },
        },
      ],
    });
  });

  it("refuses an outside reference, naming every referencing declaration", () => {
    const h = fixture();
    const referenced = [
      ...h.saved.map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : {
              ...file,
              source: `${file.source.replace("function PanelChild()", "export function PanelChild()")}\nexport const extra = PanelChild2;\n`,
            },
      ),
      {
        path: "src/other.tsx",
        source: 'import { PanelChild } from "./app";\nexport const other = PanelChild;\n',
      },
    ];
    expect(coreOf(h, referenced).remove("i:one", { edges: [] })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: {
            id: "remove-instance-reference",
            params: {
              id: "i:one",
              references: [
                "src/app.tsx -> src/app.tsx#PanelChild2",
                "src/other.tsx -> src/app.tsx#PanelChild",
              ],
            },
          },
        },
      ],
    });
  });

  it('removes an assembly: its collection part stays a template instance by default, and goes with collections:"remove" unless code outside reads it', () => {
    const g = groupUpdateFixture(undefined, { store: true });
    const plan = g.core(g.saved).removeAssembly("a:grp", { edges: [] });
    expect(plan).toMatchObject({
      removed: ["src/Group.assembly.ts"],
      removal: {
        instances: ["i:grp", "i:side"],
        collections: [],
        assembly: {
          id: "a:grp",
          removed: ["main", "side"],
          kept: [{ part: "store", state: "collection" }],
        },
      },
    });
    const after = applyPlan(g.saved, plan);
    expect(text(after, "src/app.tsx")).not.toMatch(/Board|Side/u);
    expect(g.core(after).assemblies()).toEqual({ kind: "assemblies", assemblies: [] });
    expect(g.core(after).list()).toMatchObject({
      kind: "listed",
      instances: [{ id: "i:store", status: { integrity: "clean" } }],
    });
    expect(g.core(after).read("i:store")).toMatchObject({
      kind: "read",
      instance: { record: { id: "i:store" } },
    });
    expect(
      (g.core(after).read("i:store") as { instance: { record: object } }).instance.record,
    ).not.toHaveProperty("assembly");
    const gone = g.core(g.saved).removeAssembly("a:grp", { collections: "remove", edges: [] });
    expect(gone).toMatchObject({
      removal: {
        collections: ["notes"],
        references: "advisory",
        assembly: { removed: ["main", "side", "store"], kept: [] },
      },
    });
    expect(gone.kind === "planned" && [...gone.removed!].sort()).toEqual([
      "src/Group.assembly.ts",
      "src/notes.ts",
    ]);
    expect(
      g.core(g.saved).removeAssembly("a:grp", {
        collections: "remove",
        edges: [{ kind: "writes", from: "decl:app#App", to: "collection:notes" }],
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: { params: { id: "i:store", references: ["decl:app#App -> collection:notes"] } },
        },
      ],
    });
    // An edge from a declaration the planning files no longer hold (a dirty draft's, read at the accepted head) does not count.
    expect(
      g.core(g.saved).removeAssembly("a:grp", {
        collections: "remove",
        edges: [{ kind: "writes", from: "decl:other#save", to: "collection:notes" }],
      }),
    ).toMatchObject({ kind: "planned", removal: { collections: ["notes"] } });
  });

  it("removes an assembly and keeps a borrowed collection and a detached part", () => {
    const b = collectionGroupFixture("borrowed");
    const plan = b.core(b.saved).removeAssembly("a:nb", { collections: "remove", edges: [] });
    expect(plan).toMatchObject({
      removal: {
        collections: [],
        assembly: { removed: ["main"], kept: [{ part: "store", state: "borrowed" }] },
      },
    });
    expect(plan.kind === "planned" && plan.files.map((file) => file.path)).not.toContain(
      "src/notes.ts",
    );
    const g = groupFixture();
    const detached = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const removed = applyPlan(detached, g.core(detached).removeAssembly("a:grp", { edges: [] }));
    expect(g.core(detached).removeAssembly("a:grp", { edges: [] })).toMatchObject({
      removal: { assembly: { removed: ["main"], kept: [{ part: "side", state: "detached" }] } },
    });
    expect(g.core(removed).list()).toMatchObject({ kind: "listed", instances: [{ id: "i:side" }] });
    expect(text(removed, "src/app.tsx")).toMatch(/function Side\(/u);
    expect(text(removed, "src/app.tsx")).not.toContain("Board");
  });

  it("removes an assembly with one part mounted inside another", () => {
    const g = groupUpdateFixture();
    const nested = editIn(
      editIn(g.saved, "App", "<Side />", ""),
      "Board",
      "<ul data-open={open()}>",
      "<ul data-open={open()}><Side />",
    );
    expect(text(nested, "src/app.tsx")).toMatch(/<ul data-open=\{open\(\)\}>\s*<Side \/>/u);
    const after = applyPlan(nested, g.core(nested).removeAssembly("a:grp", { edges: [] }));
    expect(text(after, "src/app.tsx")).not.toMatch(/Board|Side/u);
    expect(after.map((file) => file.path)).not.toContain("src/Group.assembly.ts");
  });
});

function buildSingleFixture(
  template: string,
  fills: Readonly<Record<string, TemplateFillValue>>,
  app = 'export default function App() { const first: string = "One"; const second: string = "Two"; return <main />; }',
  collection = false,
) {
  const authored = [
    { path: "src/app.tsx", source: app },
    { path: "src/single.tsx", source: template },
  ];
  const files = normalize(authored).files;
  const table = prepared("src/single.tsx", collection ? "Store" : "Template", files);
  const placement = collection
    ? { kind: "module" as const, path: "src/store.ts" }
    : {
        kind: "jsx" as const,
        path: "src/app.tsx",
        parent: { kind: "component" as const, path: "src/app.tsx", name: "App" },
        placement: { kind: "last" as const },
      };
  const filled = fillTemplate(table, fills, {
    program: null,
    instanceKey: "single",
    name: collection ? "StoreInstance" : "Panel",
    modules: files,
    ...(collection ? {} : { site: templatePlacementSiteV1(files, placement) }),
  });
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const item = `project:src/single.tsx#${collection ? "Store" : "Template"}`;
  const marked = markCatalogInstanceFillV1(filled, {
    id: "i:single",
    table,
    files,
    path: placement.path,
    itemOf: () => item,
  });
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files,
    operations: placeFilledTemplate(marked, placement),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const saved = [
    ...authored.map((file) => ({
      ...file,
      source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
    })),
    ...outcome.changed
      .filter((row) => !authored.some((file) => file.path === row.path))
      .map((row) => ({ path: row.path, source: row.text })),
  ];
  const resolveItem = (ref: string) =>
    ref === item ? { table, version: catalogTemplateVersionV1(table) } : undefined;
  return { saved, files: normalize(saved).files, table, resolveItem };
}
function singleFixture(...args: Parameters<typeof buildSingleFixture>) {
  return memoized(buildSingleFixture, args);
}

describe("catalog instance updates", () => {
  const nextChild = (label: string) => ({
    child: {
      kind: "child-template" as const,
      key: "c:stable",
      template: { project: { path: "src/child.tsx", export: "Child" } },
      fills: { label: { kind: "literal" as const, value: label } },
    },
  });
  const applyPlan = (
    h: ReturnType<typeof fixture>,
    plan: ReturnType<ReturnType<typeof createCatalogInstancesV1>["update"]>,
  ) => {
    expect(plan.kind).toBe("planned");
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    return normalize(
      h.saved.map((file) => plan.files.find((row) => row.path === file.path) ?? file),
    ).files;
  };
  it("updates all keyed occurrences in one trusted batch and retains the id, names and clean seal", () => {
    const h = fixture();
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).update("i:one", { fills: nextChild("Updated") });
    const files = applyPlan(h, result);
    expect(result).toMatchObject({
      verification: "trusted",
      operations: [{ kind: "instance.update" }],
      sourceRelation: { catalogPairs: expect.any(Array) },
    });
    expect(h.read(files)).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        root: { name: "Panel" },
        members: [
          { key: "root" },
          { key: "c:stable", use: 0, name: "PanelChild" },
          { key: "c:stable", use: 1, name: "PanelChild2" },
        ],
      },
    });
    expect(
      result.kind === "planned" &&
        JSON.stringify([...catalogRecordsOfModulesV1(result.nf).values()]),
    ).toContain('"Updated"');
  });
  it("records a private name a fill renames and keeps it through an update that no longer needs it", () => {
    const authored = [
      {
        path: "src/app.tsx",
        source:
          'export function helper(): string { return "A"; } export function other(): string { return "B"; } export default function App() { return <main />; }',
      },
      {
        path: "src/template.tsx",
        source:
          'import { hole } from "karst/templates"; export function Parent() { const helper: string = "x"; return <b data-h={helper}>{hole<() => string>("label", { kind: "external-reference" })()}</b>; }',
      },
    ];
    const files = normalize(authored).files;
    const table = prepared("src/template.tsx", "Parent", files);
    // The fill reads the module's `helper` where the template's own `helper` is in scope.
    const filled = fillTemplate(
      table,
      { label: { kind: "external-reference", module: "src/app.tsx", export: "helper" } },
      { program: null, instanceKey: "names", name: "Panel", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:names",
      table,
      files,
      path: "src/app.tsx",
      itemOf: () => "project:src/template.tsx#Parent",
    });
    const placed = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
    const saved = authored.map((file) => ({
      ...file,
      source: placed.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    const core = (sources: readonly { path: string; source: string }[]) =>
      createCatalogInstancesV1({
        program: null,
        files: normalize(sources).files,
        resolveItem: () => ({ table, version: catalogTemplateVersionV1(table) }),
      });
    const recorded = {
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { privateNames: { "root/0": { helper: "helper2" } } },
      },
    };
    expect(core(saved).read("i:names")).toMatchObject(recorded);
    expect(saved[0]!.source).toContain('const helper2: string = "x";');
    const plan = core(saved).update("i:names", {
      fills: { label: { kind: "external-reference", module: "src/app.tsx", export: "other" } },
    });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    const updated = saved.map((file) => plan.files.find((row) => row.path === file.path) ?? file);
    // Nothing in the template's scope reads `helper` now; the recorded name stays.
    expect(updated[0]!.source).toContain('const helper2: string = "x";');
    expect(updated[0]!.source).toContain("other()");
    expect(core(updated).read("i:names")).toMatchObject(recorded);
  });
  it("records where each literal string prints by member; an update of another slot and a member rename keep the places", () => {
    const authored = [
      source[0]!,
      {
        path: "src/template.tsx",
        source:
          'import { hole } from "karst/templates"; import { AppNav } from "karst/catalog"; export function Parent() { return <div><h1>{hole<string>("title")}</h1><AppNav title={hole<string>("note")} />{hole<JSX.Element>("child")}</div>; }',
      },
      source[2]!,
    ];
    const files = normalizeNav(authored).files;
    const parent = prepared("src/template.tsx", "Parent", files);
    const child = prepared("src/child.tsx", "Child", files);
    const itemOf = (table: TemplateSlotTable) =>
      `project:${table.template.module}#${table.template.export}`;
    const resolveItem = (item: string) => {
      const table = [parent, child].find((row) => itemOf(row) === item);
      return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
    };
    const filled = fillTemplate(
      parent,
      {
        title: { kind: "literal", value: "Plans" },
        note: { kind: "literal", value: "Draft" },
        child: {
          kind: "child-template",
          key: "c:stable",
          table: child,
          fills: { label: { kind: "literal", value: "Label" } },
        },
      },
      {
        program: null,
        instanceKey: "prints",
        name: "Panel",
        modules: files,
        shownTextProps: LIBRARY_SHOWN_TEXT_PROPS_V1,
      },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:prints",
      table: parent,
      files,
      path: "src/app.tsx",
      itemOf,
    });
    const placed = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
    const saved = authored.map((file) => ({
      ...file,
      source: placed.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    const core = (sources: readonly { path: string; source: string }[]) =>
      createCatalogInstancesV1({ program: null, files: normalizeNav(sources).files, resolveItem });
    /** Each recorded place as `member slot kind node-text`, read at its path in the member's declaration, members in key order. */
    const printed = (sources: readonly { path: string; source: string }[]) => {
      const read = core(sources).read("i:prints");
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      const { record, members } = read.instance;
      return Object.entries(record.prints!.places).flatMap(([address, rows]) => {
        const member = members.find((row) => `${row.key}/${row.use}` === address)!;
        const module = normalizeNav(sources).files.find((file) => file.path === member.path)!;
        const declaration = moduleStatements(module.nf).find(
          (node) => declarationLocalNames(node)[0] === member.name,
        )!;
        return rows.map(
          (row) =>
            `${member.name} ${row.slot} ${row.kind} ${nodeAtPath(declaration, row.path)!.atoms[0]}`,
        );
      });
    };
    expect(printed(saved)).toEqual([
      "PanelChild child/label text Label",
      "Panel title text Plans",
      "Panel note prop Draft",
    ]);
    const plan = core(saved).update("i:prints", {
      fills: { note: { kind: "literal", value: "Final" } },
    });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    const updated = saved.map((file) => plan.files.find((row) => row.path === file.path) ?? file);
    expect(printed(updated)).toEqual([
      "PanelChild child/label text Label",
      "Panel title text Plans",
      "Panel note prop Final",
    ]);
    // Renaming members changes no path: the record, unchanged, still names the same nodes.
    const renamed = updated.map((file) => ({
      ...file,
      source: file.source.replaceAll("Panel", "Renamed"),
    }));
    expect(printed(renamed)).toEqual([
      "RenamedChild child/label text Label",
      "Renamed title text Plans",
      "Renamed note prop Final",
    ]);
  });
  it("fills instanceKey() per member address; update and rename keep it clean, a hand edit diverges", () => {
    const authored = source.map((file) =>
      file.path !== "src/child.tsx"
        ? file
        : {
            ...file,
            source:
              'import { hole, instanceKey } from "karst/templates"; export function Child() { const count: number = 0; return <b data-key={instanceKey()}>{count}{hole<string>("label")}</b>; }',
          },
    );
    const h = fixture(authored);
    const literals = (files: readonly { readonly source: string }[]) =>
      files.flatMap((file) => file.source.match(/Child i:one\/[^"]*;/gu) ?? []).sort();
    expect(literals(h.saved)).toEqual(["Child i:one/c:stable/0;", "Child i:one/c:stable/1;"]);
    expect(h.read(h.files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).update("i:one", { fills: nextChild("Updated") });
    const updated = applyPlan(h, result);
    expect(result.kind === "planned" && literals(result.files)).toEqual([
      "Child i:one/c:stable/0;",
      "Child i:one/c:stable/1;",
    ]);
    expect(h.read(updated)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const renamed = h.saved.map((file) => ({
      ...file,
      source: file.source.replaceAll("Panel", "RenamedPanel"),
    }));
    expect(h.read(normalize(renamed).files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    const edited = h.saved.map((file) => ({
      ...file,
      source: file.source.replace("Child i:one/c:stable/1;", "Child i:one/c:stable/2;"),
    }));
    expect(h.read(normalize(edited).files)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "diverged" } },
    });
  });
  it("retains a renamed member in its current module and preserves mapped comments", () => {
    const h = fixture();
    const app = h.saved.find((file) => file.path === "src/app.tsx")!.source;
    const first = app.indexOf("/** @template-instance-member");
    const second = app.indexOf("/** @template-instance-member", first + 1);
    const moved = app
      .slice(first, second)
      .replace("function PanelChild(", "export function RenamedChild(")
      .replace("const count", "// Count owner.\n  const count");
    const saved = h.saved.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source:
              'import { RenamedChild as ChildAlias } from "./moved";\n' +
              app.slice(0, first).replace(/\bPanelChild\b/gu, "ChildAlias") +
              app.slice(second),
          },
    );
    saved.push({ path: "src/moved.tsx", source: moved });
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(saved).files,
      resolveItem: h.resolveItem,
    });
    const result = core.update("i:one", { fills: nextChild("Updated") });
    expect(result.kind).toBe("planned");
    if (result.kind !== "planned") throw new Error(JSON.stringify(result));
    expect(result.files.find((file) => file.path === "src/moved.tsx")!.source).toContain(
      "Count owner.",
    );
    const files = normalize(
      saved.map((file) => result.files.find((row) => row.path === file.path) ?? file),
    ).files;
    expect(core.read("i:one")).toMatchObject({ instance: { status: { integrity: "clean" } } });
    expect(h.read(files)).toMatchObject({
      instance: {
        status: { integrity: "clean" },
        members: expect.arrayContaining([
          expect.objectContaining({
            key: "c:stable",
            use: 0,
            path: "src/moved.tsx",
            name: "RenamedChild",
          }),
        ]),
      },
    });
  });
  it("pairs signal and generated child mount sites on a normal update", () => {
    const authored = source.map((file) =>
      file.path === "src/child.tsx"
        ? {
            ...file,
            source:
              'import { createSignal } from "solid-js"; ' +
              file.source
                .replace(
                  "const count: number = 0;",
                  "const [count, setCount] = createSignal<number>(0);",
                )
                .replace("{count}", "{count()}"),
          }
        : file,
    );
    const h = fixture(authored);
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).update("i:one", { fills: nextChild("Updated") });
    applyPlan(h, result);
    expect(result.kind === "planned" && result.sourceRelation).toMatchObject({
      catalogPairs: expect.arrayContaining([
        {
          previous: expect.objectContaining({ kind: "createSignal" }),
          next: expect.objectContaining({ kind: "createSignal" }),
        },
        {
          previous: expect.objectContaining({ kind: "component" }),
          next: expect.objectContaining({ kind: "component" }),
        },
      ]),
      catalogResets: { previous: [], next: [] },
    });
    if (result.kind === "planned")
      expect(
        result.sourceRelation!.catalogPairs.filter((pair) => pair.previous.kind === "createSignal"),
      ).toHaveLength(2);
  });
  it("rewrites only the unique root scope props and preserves unrelated mount content", () => {
    const h = singleFixture(
      'import { hole } from "karst/templates"; export function Template() { return <b>{hole<string>("label", { kind: "scope-binding" })}</b>; }',
      { label: { kind: "scope-binding", name: "first" } },
    );
    const saved = h.saved.map((file) => ({
      ...file,
      source: file.source.replace(
        "<Panel first={first} />",
        '<Panel first={first} data-note="keep"><i>Keep child</i></Panel>',
      ),
    }));
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(saved).files,
      resolveItem: h.resolveItem,
    });
    const result = core.update("i:single", {
      fills: { label: { kind: "scope-binding", name: "second" } },
    });
    expect(result.kind).toBe("planned");
    if (result.kind !== "planned") throw new Error(JSON.stringify(result));
    expect(result.verification).toBe("trusted");
    expect(result.files[0]!.source).toContain("second={second}");
    expect(result.files[0]!.source).not.toContain("first={first}");
    expect(result.files[0]!.source).toContain('data-note="keep"');
    expect(result.files[0]!.source).toContain("Keep child");
    expect(result.sourceRelation!.catalogPairs).toEqual(
      expect.arrayContaining([
        {
          previous: expect.objectContaining({ kind: "component" }),
          next: expect.objectContaining({ kind: "component" }),
        },
      ]),
    );
  });
  it("allows multiple mounts when root props stay the same and refuses changing them", () => {
    const h = singleFixture(
      'import { hole } from "karst/templates"; export function Template() { return <b>{hole<string>("label", { kind: "scope-binding" })}{hole<string>("tone")}</b>; }',
      {
        label: { kind: "scope-binding", name: "first" },
        tone: { kind: "literal", value: "Plain" },
      },
    );
    const saved = h.saved.map((file) => ({
      ...file,
      source: file.source.replace(
        "<Panel first={first} />",
        "<Panel first={first} /><Panel first={second} />",
      ),
    }));
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(saved).files,
      resolveItem: h.resolveItem,
    });
    expect(
      core.update("i:single", { fills: { tone: { kind: "literal", value: "Bold" } } }),
    ).toMatchObject({ kind: "planned", verification: "trusted" });
    expect(
      core.update("i:single", { fills: { label: { kind: "scope-binding", name: "second" } } }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE", repair: { params: { count: 2 } } },
      ],
    });
  });
  it.each(["keyed", "ambiguous"] as const)(
    "proves multiple %s root mounts by NF identity and resets every root on upgrade",
    (variant) => {
      const h = fixture(
        source.map((file) =>
          file.path === "src/template.tsx"
            ? {
                ...file,
                source: file.source.replaceAll("hole<JSX.Element>", "hole<JSX.Element[]>"),
              }
            : file,
        ),
        ["c:stable"],
      );
      const saved = h.saved.map((file) => ({
        ...file,
        source: file.source.replace(
          "<Panel />",
          variant === "keyed"
            ? '<Panel key="first" /><Panel key="second" />'
            : "<Panel /><Panel />",
        ),
      }));
      const files = normalize(saved).files;
      const externalMounts = (files: readonly NormFile[]) => {
        const owner = files.find((file) => file.path === "src/app.tsx")!;
        const declarations = moduleStatements(owner.nf);
        const index = declarations.findIndex((node) =>
          declarationLocalNames(node).includes("Panel"),
        );
        const references = uniqueNfJsxReferenceV1({
          files,
          target: {
            kind: "node",
            path: owner.path,
            id: declarations[index]!.id,
            occurrence: [index],
          },
        });
        if (references.kind !== "multiple") throw new Error(JSON.stringify(references));
        return references.targets;
      };
      const before = externalMounts(files);
      const core = createCatalogInstancesV1({
        program: null,
        files,
        resolveItem: h.resolveItem,
      });
      // New member declarations precede App, changing the physical paths of both root mounts.
      const updated = core.update("i:one", {
        fills: {
          child: {
            kind: "child-list",
            items: [
              nextChild("Kept child").child,
              { ...nextChild("New child").child, key: "c:new" },
            ],
          },
        },
      });
      expect(updated.kind).toBe("planned");
      if (updated.kind !== "planned") throw new Error(JSON.stringify(updated));
      const after = externalMounts(
        normalize(saved.map((file) => updated.files.find((row) => row.path === file.path) ?? file))
          .files,
      );
      expect(before.map((target) => target.id)).toEqual(after.map((target) => target.id));
      expect(before.map((target) => target.occurrence)).not.toEqual(
        after.map((target) => target.occurrence),
      );
      const rootSites = (targets: typeof before) =>
        targets.map((target) => ({
          modulePath: target.path,
          occurrence: target.occurrence!,
          kind: "component" as const,
        }));
      const previous = rootSites(before),
        next = rootSites(after);
      const rootPairs = updated.sourceRelation!.catalogPairs.filter((pair) =>
        previous.some((site) => JSON.stringify(site) === JSON.stringify(pair.previous)),
      );
      if (variant === "keyed") {
        expect(rootPairs).toEqual(
          before.map((target) => ({
            previous: rootSites([target])[0],
            next: rootSites([after.find((candidate) => candidate.id === target.id)!])[0],
          })),
        );
        for (const site of previous)
          expect(updated.sourceRelation!.catalogResets.previous).not.toContainEqual(site);
        for (const site of next)
          expect(updated.sourceRelation!.catalogResets.next).not.toContainEqual(site);
      } else {
        expect(rootPairs).toEqual([]);
        expect(updated.sourceRelation!.catalogResets).toMatchObject({
          previous: expect.arrayContaining(previous),
          next: expect.arrayContaining(next),
        });
      }
      const upgraded = core.update("i:one", { repair: { kind: "upgrade", versions: "current" } });
      expect(upgraded.kind).toBe("planned");
      if (upgraded.kind !== "planned") throw new Error(JSON.stringify(upgraded));
      const upgradedMounts = externalMounts(
        normalize(saved.map((file) => upgraded.files.find((row) => row.path === file.path) ?? file))
          .files,
      );
      expect(upgraded.sourceRelation).toMatchObject({
        catalogPairs: [],
        catalogResets: {
          previous: expect.arrayContaining(previous),
          next: expect.arrayContaining(rootSites(upgradedMounts)),
        },
      });
    },
  );
  it("drops a stored child fill its new when excludes; a requested one refuses KST_TEMPLATE_FILL_TYPE_MISMATCH", () => {
    // A child list saved, before its label took `when`, as cards with a label it never rendered.
    const child = (when: string) =>
      `import { hole } from "karst/templates"; export function Child() { return <b title={hole<"table" | "cards">("mode")}>{hole<string>("label", { required: false${when} })}</b>; }`;
    const authored = [
      source[0]!,
      {
        path: "src/template.tsx",
        source:
          'import { hole } from "karst/templates"; export function Parent() { return <div title={hole<string>("note")}>{hole<JSX.Element>("child")}</div>; }',
      },
      { path: "src/child.tsx", source: child("") },
    ];
    const files = normalize(authored).files;
    const parent = prepared("src/template.tsx", "Parent", files);
    const before = prepared("src/child.tsx", "Child", files);
    const after = prepared(
      "src/child.tsx",
      "Child",
      normalize([
        ...authored.slice(0, 2),
        { path: "src/child.tsx", source: child(', when: "mode=table"') },
      ]).files,
    );
    const itemOf = (table: TemplateSlotTable) =>
      `project:${table.template.module}#${table.template.export}`;
    const literal = (value: JsonValue) => ({ kind: "literal" as const, value });
    const filled = fillTemplate(
      parent,
      {
        note: literal("a"),
        child: {
          kind: "child-template",
          key: "c:stable",
          table: before,
          fills: { mode: literal("cards"), label: literal("Unshown") },
        },
      },
      { program: null, instanceKey: "when", name: "Panel", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:when",
      table: parent,
      files,
      path: "src/app.tsx",
      itemOf,
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    const saved = authored.map((file) => ({
      ...file,
      source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(saved).files,
      resolveItem: (item) => {
        const table = [parent, after].find((row) => itemOf(row) === item);
        return table === undefined
          ? undefined
          : { table, version: catalogTemplateVersionV1(table) };
      },
    });
    const upgrade = { kind: "upgrade", versions: "current" } as const;
    const text = (plan: ReturnType<typeof core.update>) => {
      if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
      return plan.files.map((file) => file.source).join("\n");
    };
    expect(saved.map((file) => file.source).join("\n")).toContain("Unshown");
    // The upgrade and an update of another slot carry the child over, without its label.
    expect(text(core.update("i:when", { repair: upgrade }))).not.toContain("Unshown");
    const noted = text(core.update("i:when", { repair: upgrade, fills: { note: literal("b") } }));
    expect(noted).toContain('title="b"');
    expect(noted).not.toContain("Unshown");
    // A child the update sends itself keeps its label, which refuses under cards.
    expect(
      core.update("i:when", {
        repair: upgrade,
        fills: {
          child: {
            kind: "child-template",
            key: "c:stable",
            template: { project: { path: "src/child.tsx", export: "Child" } },
            fills: { mode: literal("cards"), label: literal("Unshown") },
          },
        },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          message: 'label applies only when mode is "table"; this fill\'s mode is "cards"',
          repair: { id: "fix-template-fill", params: { slot: "child/label" } },
        },
      ],
    });
  });
  it("permits collection additions that are optional or required with a default, and refuses rename, removal, a required field without a default, a required relationship or narrowing", () => {
    const initial = { title: { type: "text", required: true } };
    const h = singleFixture(
      'import { collection } from "karst/db"; import { hole } from "karst/templates"; export const Store = collection(hole<string>("name"), hole<Readonly<Record<string, { type: "text" | "number" | "relationship"; required?: boolean; default?: string | number; collection?: string }>>>("fields"));',
      { name: { kind: "literal", value: "notes" }, fields: { kind: "literal", value: initial } },
      undefined,
      true,
    );
    const core = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    });
    const optional = core.update("i:single", {
      fills: { fields: { kind: "literal", value: { ...initial, detail: { type: "text" } } } },
    });
    expect(optional.kind).toBe("planned");
    // The declaration takes the fields in the order given. The record sorts its keys, so the order of
    // existing fields is read from the declaration, not from the recorded fill.
    const appended = core.update("i:single", {
      fills: {
        fields: {
          kind: "literal",
          value: { ...initial, zeta: { type: "text" }, alpha: { type: "number" } },
        },
      },
    });
    if (appended.kind !== "planned") throw new Error(JSON.stringify(appended));
    const store = appended.files.find((file) => /zeta/u.test(file.source))!.source;
    expect(store).toContain(
      'collection("notes", { title: { type: "text", required: true }, zeta: { type: "text" }, alpha: { type: "number" } })',
    );
    const recorded = JSON.stringify([...catalogRecordsOfModulesV1(appended.nf).values()]);
    expect(recorded.indexOf('"alpha"')).toBeLessThan(recorded.indexOf('"title"'));
    // A required field that declares a default is an addition: the default fills the rows already stored.
    const defaulted = core.update("i:single", {
      fills: {
        fields: {
          kind: "literal",
          value: {
            ...initial,
            status: { type: "text", required: true, default: "open" },
            rank: { type: "number", required: true, default: 0 },
          },
        },
      },
    });
    if (defaulted.kind !== "planned") throw new Error(JSON.stringify(defaulted));
    expect(defaulted.files.find((file) => /status/u.test(file.source))!.source).toContain(
      'collection("notes", { title: { type: "text", required: true }, status: { type: "text", required: true, default: "open" }, rank: { type: "number", required: true, default: 0 } })',
    );
    // An optional relationship is an addition; a required one is not, since a link has no default.
    expect(
      core.update("i:single", {
        fills: {
          fields: {
            kind: "literal",
            value: { ...initial, owner: { type: "relationship", collection: "people" } },
          },
        },
      }).kind,
    ).toBe("planned");
    const refusedFills: readonly SourceTargetTemplateFillsV1[] = [
      { name: { kind: "literal" as const, value: "other" } },
      { fields: { kind: "literal" as const, value: {} } },
      {
        fields: {
          kind: "literal" as const,
          value: { ...initial, required: { type: "text", required: true } },
        },
      },
      {
        fields: {
          kind: "literal" as const,
          value: {
            ...initial,
            owner: { type: "relationship", collection: "people", required: true },
          },
        },
      },
      {
        fields: { kind: "literal" as const, value: { title: { type: "number", required: true } } },
      },
      // A default on a recorded field is a change to it, not an addition.
      {
        fields: {
          kind: "literal" as const,
          value: { title: { type: "text", required: true, default: "Untitled" } },
        },
      },
    ];
    for (const fills of refusedFills) {
      expect(core.update("i:single", { fills })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
            repair: { id: "fix-instance-collection", params: { reason: "additions-only" } },
          },
        ],
      });
    }
    const lying = h.saved.map((file) => ({
      ...file,
      source: file.source.replace('"required":true', '"required":false'),
    }));
    expect(
      createCatalogInstancesV1({
        program: null,
        files: normalize(lying).files,
        resolveItem: h.resolveItem,
      }).update("i:single", {
        fills: { fields: { kind: "literal", value: {} } },
        repair: { kind: "replace", discardEdits: true },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE" }],
    });
  });
  it("updates internal child scope bindings with no external mount and with two mounts", () => {
    const authored = source.map((file) =>
      file.path === "src/template.tsx"
        ? {
            ...file,
            source: file.source.replace(
              "return <div>",
              'const title: string = "Local"; return <div>',
            ),
          }
        : file.path === "src/child.tsx"
          ? {
              ...file,
              source: file.source.replace(
                'hole<string>("label")',
                'hole<string>("label", { kind: "scope-binding" })',
              ),
            }
          : file,
    );
    const files = normalize(authored).files;
    const parent = prepared("src/template.tsx", "Parent", files),
      child = prepared("src/child.tsx", "Child", files);
    const filled = fillTemplate(
      parent,
      {
        child: {
          kind: "child-template",
          key: "c:stable",
          table: child,
          fills: { label: { kind: "scope-binding", name: "title" } },
        },
      },
      { program: null, instanceKey: "one", name: "Panel", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const itemOf = (table: TemplateSlotTable) =>
      `project:${table.template.module}#${table.template.export}`;
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:one",
      table: parent,
      files,
      path: "src/app.tsx",
      itemOf,
    });
    const placed = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
    for (const mount of ["", "<Panel /><Panel />"]) {
      const saved = authored.map((file) => ({
        ...file,
        source: (placed.changed.find((row) => row.path === file.path)?.text ?? file.source).replace(
          "<Panel />",
          mount,
        ),
      }));
      const core = createCatalogInstancesV1({
        program: null,
        files: normalize(saved).files,
        resolveItem: (item) => {
          const table = [parent, child].find((table) => itemOf(table) === item);
          return table === undefined
            ? undefined
            : { table, version: catalogTemplateVersionV1(table) };
        },
      });
      expect(core.update("i:one")).toMatchObject({ kind: "planned" });
    }
  });
  it("restates a child list in a new order: the record lists that order, the members and their state pair unchanged", () => {
    const h = fixture(
      source.map((file) =>
        file.path === "src/template.tsx"
          ? { ...file, source: file.source.replaceAll("hole<JSX.Element>", "hole<JSX.Element[]>") }
          : file.path === "src/child.tsx"
            ? {
                ...file,
                source:
                  'import { createSignal } from "solid-js"; ' +
                  file.source
                    .replace(
                      "const count: number = 0;",
                      "const [count, setCount] = createSignal<number>(0);",
                    )
                    .replace("{count}", "{count()}"),
              }
            : file,
      ),
      ["c:a", "c:b"],
    );
    const before = h.read(h.files);
    const child = (key: string) => ({
      key,
      template: { project: { path: "src/child.tsx", export: "Child" } },
      fills: { label: { kind: "literal" as const, value: "Label" } },
    });
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).update("i:one", {
      fills: { child: { kind: "child-list", items: [child("c:b"), child("c:a")] } },
    });
    const after = h.read(applyPlan(h, result));
    if (before.kind !== "read" || after.kind !== "read" || result.kind !== "planned")
      throw new Error(JSON.stringify(after));
    const keys = (read: typeof after) =>
      (read.instance.record.fills.child as { items: readonly { key: string }[] }).items.map(
        (item) => item.key,
      );
    expect(keys(before)).toEqual(["c:a", "c:b"]);
    expect(keys(after)).toEqual(["c:b", "c:a"]);
    expect(after.instance.status.integrity).toBe("clean");
    const members = (read: typeof after) =>
      read.instance.members.map(({ key, use, name, path }) => ({ key, use, name, path }));
    expect(members(before).map(({ key, use }) => `${key}@${use}`)).toEqual([
      "root@0",
      "c:a@0",
      "c:b@0",
      "c:a@1",
      "c:b@1",
    ]);
    expect(members(after)).toEqual(members(before));
    // The children keep their state: every signal pairs, and nothing resets.
    expect(result.sourceRelation!.catalogResets).toEqual({ previous: [], next: [] });
    expect(
      result.sourceRelation!.catalogPairs.filter((pair) => pair.previous.kind === "createSignal"),
    ).toHaveLength(4);
  });
  it("mints a replacement child's key without reusing the removed child's key", () => {
    const h = fixture();
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: h.resolveItem,
    }).update("i:one", {
      fills: {
        child: {
          kind: "child-template",
          template: { project: { path: "src/child.tsx", export: "Child" } },
          fills: { label: { kind: "literal", value: "Inserted" } },
        },
      },
    });
    const files = applyPlan(h, result);
    const read = h.read(files);
    expect(read.kind).toBe("read");
    if (read.kind !== "read") return;
    expect(read.instance.members).toHaveLength(3);
    expect(read.instance.members.slice(1).every((member) => member.key !== "c:stable")).toBe(true);
    expect(
      result.kind === "planned" &&
        result.sourceRelation!.catalogPairs.every((pair) => pair.previous.kind !== "createSignal"),
    ).toBe(true);
  });
  it("refuses an unpaired comment instead of silently dropping it", () => {
    const h = fixture();
    const saved = h.saved.map((file) => ({
      ...file,
      source: file.source.replace(
        /( *)Label\n(?![\s\S]*Label\n)/u,
        "$1{/* Edited label comment */}\n$1Label\n",
      ),
    }));
    expect(saved.some((file) => file.source.includes("Edited label comment"))).toBe(true);
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(saved).files,
      resolveItem: h.resolveItem,
    });
    expect(core.update("i:one", { fills: nextChild("Changed") })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE" }],
    });
    expect(
      core.update("i:one", {
        fills: nextChild("Changed"),
        repair: { kind: "replace", discardEdits: true },
      }),
    ).toMatchObject({ kind: "planned" });
  });
  it("upgrades scope props using the actual old mount without loading the old table", () => {
    const text =
      'import { hole } from "karst/templates"; export function Template() { return <b>{hole<string>("label", { kind: "scope-binding" })}</b>; }';
    const h = singleFixture(text, { label: { kind: "scope-binding", name: "first" } });
    const table = prepared(
      "src/single.tsx",
      "Template",
      normalize([
        {
          path: "src/single.tsx",
          source: text.replace("<b>", "<strong>").replace("</b>", "</strong>"),
        },
      ]).files,
    );
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: () => ({ table, version: catalogTemplateVersionV1(table) }),
    }).update("i:single", {
      fills: { label: { kind: "scope-binding", name: "second" } },
      repair: { kind: "upgrade", versions: "current" },
    });
    expect(result.kind).toBe("planned");
    if (result.kind !== "planned") throw new Error(JSON.stringify(result));
    expect(result.files[0]!.source).toContain("second={second}");
    expect(result.files[0]!.source).not.toContain("first={first}");
    expect(result.sourceRelation!.catalogPairs).toEqual([]);
    expect(result.sourceRelation!.catalogResets.previous).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "component" })]),
    );
  });
  it("refuses a collection narrowing upgrade against real current declarations", () => {
    const text =
      'import { collection } from "karst/db"; import { hole } from "karst/templates"; export const Store = collection(hole<string>("name"), { title: { type: "text", required: true } });';
    const h = singleFixture(text, { name: { kind: "literal", value: "notes" } }, undefined, true);
    const table = prepared(
      "src/single.tsx",
      "Store",
      normalize([
        { path: "src/single.tsx", source: text.replace('type: "text"', 'type: "number"') },
      ]).files,
    );
    expect(
      createCatalogInstancesV1({
        program: null,
        files: h.files,
        resolveItem: () => ({ table, version: catalogTemplateVersionV1(table) }),
      }).update("i:single", {
        repair: { kind: "upgrade", versions: "current" },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE" }],
    });
  });
  it("refuses divergence and permits explicit replacement", () => {
    const h = fixture();
    const files = normalize(
      h.saved.map((file) => ({
        ...file,
        source: file.source.replaceAll("Label\n", "Hand edit\n"),
      })),
    ).files;
    const core = createCatalogInstancesV1({
      program: null,
      files,
      resolveItem: h.resolveItem,
    });
    // Detach (keep the edits) is the repair; the replace alternative discards them. Both uses of the
    // child differ from what the recorded fills generate.
    const member = (use: number) => ({
      key: "c:stable",
      use,
      name: use === 0 ? "PanelChild" : `PanelChild${use + 1}`,
      path: "src/app.tsx",
    });
    expect(core.update("i:one", { fills: nextChild("Updated") })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_DIVERGED",
          repair: {
            id: "detach-catalog-instance",
            params: {
              id: "i:one",
              replace: { kind: "replace", discardEdits: true },
              members: [member(0), member(1)],
            },
          },
        },
      ],
    });
    // A code edit of one use names only that member.
    const last = h.saved.map((file) => ({
      ...file,
      source: file.source.replace(/Label\n(?![\s\S]*Label\n)/u, "Hand edit\n"),
    }));
    const refused = createCatalogInstancesV1({
      program: null,
      files: normalize(last).files,
      resolveItem: h.resolveItem,
    }).update("i:one", { fills: nextChild("Updated") });
    // The update changes the label the hand edit changed: the merge conflicts in that slot.
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_DIVERGED",
          repair: {
            params: {
              members: [member(1)],
              conflicts: [
                {
                  member: "PanelChild2",
                  path: "src/app.tsx",
                  slot: "child/label",
                  reason: "both-changed",
                },
              ],
            },
          },
        },
      ],
    });
    expect(refused.kind === "refused" && refused.diagnostics[0]!.message).toMatch(
      /PanelChild2 in src\/app\.tsx, slot child\/label.*application_write operation \{kind:"instance\.detach"/u,
    );
    const result = core.update("i:one", {
      fills: nextChild("Updated"),
      repair: { kind: "replace", discardEdits: true },
    });
    expect(h.read(applyPlan(h, result))).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(result.kind === "planned" && result.sourceRelation?.catalogPairs).toEqual([]);
  });
  it("merges an update with hand edits it does not touch, and again from the same base", () => {
    const h = fixture();
    type Sources = readonly { readonly path: string; readonly source: string }[];
    const apply = (
      sources: Sources,
      plan: ReturnType<ReturnType<typeof createCatalogInstancesV1>["update"]>,
    ): Sources => {
      if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
      return sources.map((file) => plan.files.find((row) => row.path === file.path) ?? file);
    };
    const update = (
      sources: Sources,
      changes: Parameters<ReturnType<typeof createCatalogInstancesV1>["update"]>[1],
    ) =>
      createCatalogInstancesV1({
        program: null,
        files: normalize(sources).files,
        resolveItem: h.resolveItem,
      }).update("i:one", changes);
    const app = (sources: Sources) => sources.find((file) => file.path === "src/app.tsx")!.source;
    // A hand edit of the child's code outside its label slot, with a comment on the edited line.
    const edited = h.saved.map((file) => ({
      ...file,
      source: file.source.replaceAll(
        "const count: number = 0;",
        "// counted\n  const count: number = 7;",
      ),
    }));
    expect(app(edited)).toContain("= 7;");
    expect(h.read(normalize(edited).files)).toMatchObject({
      instance: { status: { integrity: "diverged" } },
    });
    const result = update(edited, { fills: nextChild("Updated") });
    expect(result).toMatchObject({ kind: "planned", verification: "direct" });
    if (result.kind !== "planned") throw new Error(JSON.stringify(result));
    const saved = apply(edited, result);
    expect(app(saved).match(/const count: number = 7;/gu)).toHaveLength(2);
    expect(app(saved).match(/\/\/ counted/gu)).toHaveLength(2);
    expect(app(saved)).toContain("Updated");
    expect(app(saved)).not.toContain("Label");
    // The record takes the next fills and keeps its seal: the instance still reads diverged. It
    // stores no prints, since no path of the fill names the merged code's nodes.
    const merged = h.read(normalize(saved).files);
    expect(merged).toMatchObject({
      instance: {
        status: { integrity: "diverged" },
        record: { fills: { child: { fills: { label: { value: "Updated" } } } } },
      },
    });
    expect(merged.kind === "read" && merged.instance.record).not.toHaveProperty("prints");
    expect(h.read(h.files)).toMatchObject({
      instance: {
        record: {
          prints: {
            places: {
              "c:stable/0": [{ slot: "child/label", kind: "text" }],
              "c:stable/1": [{ slot: "child/label", kind: "text" }],
            },
          },
        },
      },
    });
    // Every state site resets, as on a replace.
    expect(result.sourceRelation!.catalogPairs).toEqual([]);
    // A second update merges from the recorded fills again; the edit stays.
    const twice = apply(saved, update(saved, { fills: nextChild("Twice") }));
    expect(app(twice).match(/const count: number = 7;/gu)).toHaveLength(2);
    expect(app(twice)).toContain("Twice");
    expect(app(twice)).not.toContain("Updated");
    // A hand edit the update makes too leaves code equal to the fill: the instance reads clean again.
    const same = h.saved.map((file) => ({
      ...file,
      source: file.source.replaceAll("Label\n", "Same\n"),
    }));
    expect(app(same)).toContain("Same\n");
    expect(h.read(normalize(same).files)).toMatchObject({
      instance: { status: { integrity: "diverged" } },
    });
    const resealed = update(same, { fills: nextChild("Same") });
    expect(resealed).toMatchObject({ kind: "planned" });
    expect(resealed).not.toHaveProperty("merged");
    expect(h.read(normalize(apply(same, resealed)).files)).toMatchObject({
      instance: {
        status: { integrity: "clean" },
        record: { prints: { places: { "c:stable/0": [{ slot: "child/label", kind: "text" }] } } },
      },
    });
    // Replace discards every edit and reads clean.
    const restored = apply(
      saved,
      update(saved, { repair: { kind: "replace", discardEdits: true } }),
    );
    expect(app(restored)).not.toContain("= 7;");
    expect(h.read(normalize(restored).files)).toMatchObject({
      instance: { status: { integrity: "clean" } },
    });
  });
  it("diagnoses a missing expected member before divergence and explicit replacement recreates it", () => {
    const h = fixture();
    const authored = h.saved.map((file) => {
      if (file.path !== "src/app.tsx") return file;
      const first = file.source.indexOf("/** @template-instance-member");
      const second = file.source.indexOf("/** @template-instance-member", first + 1);
      return { ...file, source: file.source.slice(0, first) + file.source.slice(second) };
    });
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(authored).files,
      resolveItem: h.resolveItem,
    });
    expect(core.update("i:one")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_MEMBER_MISSING" }],
    });
    // A field add's update (`conflicts: "skip"`) leaves the instance as it is instead of refusing.
    expect(core.batch([{ kind: "update", id: "i:one", fills: {}, conflicts: "skip" }])).toEqual({
      kind: "unchanged",
    });
    const replaced = core.update("i:one", { repair: { kind: "replace", discardEdits: true } });
    expect(replaced).toMatchObject({ kind: "planned", verification: "trusted" });
    const saved = applyPlan(h, replaced);
    expect(h.read(saved)).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    // The recorded member comes back under its recorded name: the instance reads as it did when saved.
    expect(h.read(saved)).toEqual(h.read(normalize(h.saved).files));
  });
  it("emits explicit upgrade resets even when the filled stateful code is unchanged", () => {
    const authored = source.map((file) =>
      file.path === "src/child.tsx"
        ? {
            ...file,
            source:
              'import { createSignal } from "solid-js"; ' +
              file.source
                .replace(
                  "const count: number = 0;",
                  "const [count, setCount] = createSignal<number>(0);",
                )
                .replace("{count}", "{count()}"),
          }
        : file,
    );
    const h = fixture(authored);
    const updated = normalize(
      authored.map((file) =>
        file.path === "src/child.tsx"
          ? {
              ...file,
              source: file.source.replace(
                'hole<string>("label")',
                'hole<string>("label", { required: false })',
              ),
            }
          : file,
      ),
    ).files;
    const tables = [
      prepared("src/template.tsx", "Parent", updated),
      prepared("src/child.tsx", "Child", updated),
    ];
    const result = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: (item) => {
        const table = tables.find(
          (table) => item === `project:${table.template.module}#${table.template.export}`,
        );
        return table === undefined
          ? undefined
          : { table, version: catalogTemplateVersionV1(table) };
      },
    }).update("i:one", { repair: { kind: "upgrade", versions: "current" } });
    expect(result.kind).toBe("planned");
    if (result.kind !== "planned") throw new Error(JSON.stringify(result));
    expect(result.sourceRelation!.catalogPairs).toEqual([]);
    expect(
      result.sourceRelation!.catalogResets.previous.filter((site) => site.kind === "createSignal"),
    ).toHaveLength(2);
    expect(
      result.sourceRelation!.catalogResets.next.filter((site) => site.kind === "createSignal"),
    ).toHaveLength(2);
  });
  it("upgrades after old root and child tables are unavailable, with reset-only state evidence", () => {
    const authored = source.map((file) =>
      file.path === "src/template.tsx"
        ? {
            ...file,
            source:
              'import { createSignal } from "solid-js"; ' +
              file.source.replace(
                "return <div>",
                "const [count, setCount] = createSignal<number>(0); return <div>",
              ),
          }
        : file,
    );
    const h = fixture(authored);
    const changed = normalize(
      authored.map((file) => ({
        ...file,
        source: file.source
          .replace("<div>", "<section>")
          .replace("</div>", "</section>")
          .replace("<b>", "<strong>")
          .replace("</b>", "</strong>"),
      })),
    ).files;
    const tables = [
      prepared("src/template.tsx", "Parent", changed),
      prepared("src/child.tsx", "Child", changed),
    ];
    const core = createCatalogInstancesV1({
      program: null,
      files: h.files,
      resolveItem: (item) => {
        const table = tables.find(
          (table) => item === `project:${table.template.module}#${table.template.export}`,
        );
        return table === undefined
          ? undefined
          : { table, version: catalogTemplateVersionV1(table) };
      },
    });
    expect(core.update("i:one")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_VERSION_UNAVAILABLE" }],
    });
    const result = core.update("i:one", { repair: { kind: "upgrade", versions: "current" } });
    const files = applyPlan(h, result);
    expect(result.kind === "planned" && result.sourceRelation).toMatchObject({
      catalogPairs: [],
      catalogResets: {
        previous: expect.arrayContaining([expect.objectContaining({ kind: "createSignal" })]),
        next: expect.arrayContaining([expect.objectContaining({ kind: "createSignal" })]),
      },
    });
    expect(
      createCatalogInstancesV1({
        program: null,
        files,
        resolveItem: (item) => {
          const table = tables.find(
            (table) => item === `project:${table.template.module}#${table.template.export}`,
          );
          return table === undefined
            ? undefined
            : { table, version: catalogTemplateVersionV1(table) };
        },
      }).read("i:one"),
    ).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean", item: "resolved", upgrade: "none" } },
    });
  });
});

describe("catalog semantic versions", () => {
  const version = (body: string, doc = "Original", path = "src/version.tsx", name = "Example") =>
    catalogTemplateVersionV1(
      prepared(
        path,
        name,
        normalize([
          {
            path,
            source: `import { hole } from "karst/templates"; /** ${doc} */ export function ${name}() {
      const label: string = hole<string>("label", { doc: "${doc}" }); ${body} return <b>{label}</b>; }`,
          },
        ]).files,
      ),
    );
  it("ignores doc-only hole argument addition and removal", () => {
    const table = (spec: string) =>
      prepared(
        "src/docs.tsx",
        "Docs",
        normalize([
          {
            path: "src/docs.tsx",
            source: `import { hole } from "karst/templates"; export function Docs() { return <b>{hole<string>("label"${spec})}</b>; }`,
          },
        ]).files,
      );
    expect(catalogTemplateVersionV1(table(', { doc: "Help" }'))).toBe(
      catalogTemplateVersionV1(table("")),
    );
    // A pointer mark, alone or beside other members, is no change either.
    for (const [marked, plain] of [
      [', { pointer: true, doc: "Help" }', ""],
      [", { required: false, pointer: true }", ", { required: false }"],
    ])
      expect(catalogTemplateVersionV1(table(marked!))).toBe(
        catalogTemplateVersionV1(table(plain!)),
      );
    expect(catalogTemplateVersionV1(table(", { required: false }"))).not.toBe(
      catalogTemplateVersionV1(table("")),
    );
  });
  it("ignores docs, derived ids and root item spelling while retaining business doc data and code", () => {
    expect(
      version('const business = { doc: "Keep" };', "Updated", "src/moved.tsx", "Renamed"),
    ).toBe(version('const business = { doc: "Keep" };'));
    expect(version('const business = { doc: "Change" };')).not.toBe(
      version('const business = { doc: "Keep" };'),
    );
    expect(version("const n = 2;")).not.toBe(version("const n = 1;"));
  });
});

type AssemblyChanges = Omit<
  Extract<
    Parameters<ReturnType<typeof createCatalogInstancesV1>["query"]>[0],
    { readonly kind: "assembly-update" }
  >,
  "kind" | "id"
>;
/** A core with the requests of the one assembly `id`: its update, its `recreate` repair and its read. */
/** `source` with the first `from` inside the declaration `function <name>(` replaced; private names repeat across instances. */
const editDeclaration = (source: string, name: string, from: string, to: string): string => {
  const start = source.indexOf(`function ${name}(`);
  const at = start < 0 ? -1 : source.indexOf(from, start);
  return at < 0 ? source : `${source.slice(0, at)}${to}${source.slice(at + from.length)}`;
};
const editIn = <T extends { readonly source: string }>(
  saved: readonly T[],
  name: string,
  from: string,
  to: string,
): T[] => saved.map((file) => ({ ...file, source: editDeclaration(file.source, name, from, to) }));
/** The text of the declaration `function <name>(` up to the next top-level declaration. */
const declarationText = (source: string, name: string): string => {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) return "";
  const end = source.slice(start + 1).search(/\n(?:export |function |const |\/\*\*)/u);
  return end < 0 ? source.slice(start) : source.slice(start, start + 1 + end);
};

function assemblyCore(core: ReturnType<typeof createCatalogInstancesV1>, id = "a:grp") {
  return {
    ...core,
    group: (changes: AssemblyChanges = {}) =>
      core.query({ kind: "assembly-update", id, ...changes }),
    /** The `recreate` repair, which reads accepted history. */
    recreate: (part: string, options: Pick<AssemblyChanges, "placements" | "resolutions"> = {}) =>
      core.updateAssembly(id, { ...options, repair: { kind: "recreate", part } }),
    held: () => {
      const result = core.assembly(id);
      if (result.kind !== "assembly") throw new Error(JSON.stringify(result));
      return result.assembly;
    },
  };
}
/** Each part's state, by part key. */
const partStates = (core: {
  readonly held: () => { readonly parts: Readonly<Record<string, { readonly state: string }>> };
}) => Object.fromEntries(Object.entries(core.held().parts).map(([part, row]) => [part, row.state]));
/** The module text of an assembly record. */
const assemblyModule = (record: ReturnType<typeof catalogAssemblyRecordV1>) =>
  `${assemblyMarker(record)}\n`;
type Sources = readonly { readonly path: string; readonly source: string }[];
/** `saved` after a plan: changed and new modules written, removed ones gone. */
function applyPlan(
  saved: Sources,
  plan: ReturnType<ReturnType<typeof createCatalogInstancesV1>["query"]>,
): Sources {
  if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
  const removed = new Set(plan.removed ?? []);
  const written = plan.files.filter((row) => !removed.has(row.path));
  return [
    ...saved
      .filter((file) => !removed.has(file.path))
      .map((file) => ({
        ...file,
        source: written.find((row) => row.path === file.path)?.source ?? file.source,
      })),
    ...written
      .filter((row) => !saved.some((file) => file.path === row.path))
      .map((row) => ({ path: row.path, source: row.source })),
  ];
}

/**
 * The assembly `a:grp` of blueprint `Group` in `src/app.tsx`, with its
 * record in `src/Group.assembly.ts`: part `main` is a List with a title parameter and two Item
 * children (`i:grp`), `side` an Item with an expression (`i:side`). `parts` are the parts whose
 * instances the source holds; the record lists `main` present and `side` at `sideState` either
 * way, so an unplaced present part reads as missing. `countOne` makes the blueprint also set the
 * first child's optional expression. Without `record` no module holds the record.
 */
function buildGroupFixture(
  parts: readonly ("main" | "side")[] = ["main", "side"],
  sideState: "present" | "off" = "present",
  countOne = false,
  record = true,
) {
  const authored = [
    { path: "src/app.tsx", source: "export default function App() { return <main />; }" },
    {
      path: "src/list.tsx",
      source:
        'import { hole } from "karst/templates"; export function List() { const heading: string = "Heading"; return <ul><i>{hole<string>("title")}</i>{hole<string>("caption", { kind: "scope-binding", required: false })}{hole<JSX.Element[]>("items")}</ul>; }',
    },
    {
      path: "src/item.tsx",
      source:
        'import { hole } from "karst/templates"; export function Item() { const base: number = 1; return <li>{hole<string>("label")}{hole<number>("count", { kind: "expression", required: false })}</li>; }',
    },
  ];
  const initial = normalize(authored).files;
  const tables = [
    prepared("src/list.tsx", "List", initial),
    prepared("src/item.tsx", "Item", initial),
  ];
  const tableOf = (name: string) => tables.find((table) => table.template.export === name);
  const itemOf = (table: TemplateSlotTable) => `library:${table.template.export}`;
  const resolveItem = (item: string) => {
    const table = item.startsWith("library:") ? tableOf(item.slice(8)) : undefined;
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  const blueprint: LibraryBlueprintRecordV1 = {
    name: "Group",
    description: "A list and a side item.",
    targets: ["project", "program"],
    version: `v:${"1".repeat(32)}`,
    params: { title: { kind: "text", default: "Tasks" } },
    parts: {
      main: {
        template: "List",
        fills: {
          title: { kind: "literal", param: "title" },
          items: {
            kind: "child-list",
            items: [
              {
                key: "c:one",
                template: "Item",
                fills: {
                  label: { kind: "literal", value: "One" },
                  ...(countOne
                    ? { count: { kind: "expression" as const, source: "base + 1" } }
                    : {}),
                },
              },
              {
                key: "c:two",
                template: "Item",
                fills: { label: { kind: "literal", value: "Two" } },
              },
            ],
          },
        },
      },
      side: {
        template: "Item",
        fills: {
          label: { kind: "literal", value: "Side" },
          count: { kind: "expression", source: "base + 2" },
        },
      },
    },
  };
  const expansion = expandBlueprintV1(blueprint, {}, tableOf, []);
  if (!expansion.ok) throw new Error(JSON.stringify(expansion));
  const lowerExpression = (text: string) => {
    const lowered = lowerTemplateExpressionSourceV1(text);
    if (!lowered.ok) throw new Error(lowered.reason);
    return lowered.nf;
  };
  const hydrate = (fills: BlueprintRawFillsV1): Record<string, TemplateFillValue> =>
    Object.fromEntries(
      Object.entries(fills).map(([slot, fill]) => [
        slot,
        fill.kind === "child-template"
          ? {
              kind: fill.kind,
              key: fill.key,
              table: tableOf(fill.template)!,
              fills: hydrate(fill.fills),
            }
          : fill.kind === "child-list"
            ? {
                kind: fill.kind,
                items: fill.items.map((item) => ({
                  key: item.key,
                  table: tableOf(item.template)!,
                  fills: hydrate(item.fills),
                })),
              }
            : fill.kind === "expression"
              ? { kind: fill.kind, nf: lowerExpression(fill.source) }
              : (fill as TemplateFillValue),
      ]),
    );
  let saved: Sources = authored;
  for (const raw of expansion.parts) {
    if (!parts.includes(raw.part as "main" | "side")) continue;
    const files = normalize(saved).files;
    const key = raw.part === "main" ? "grp" : "side";
    const filled = fillTemplate(tableOf(raw.template)!, hydrate(raw.fills), {
      program: null,
      instanceKey: key,
      name: raw.part === "main" ? "Board" : "Side",
      modules: files,
    });
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: `i:${key}`,
      table: tableOf(raw.template)!,
      files,
      path: "src/app.tsx",
      itemOf,
      assembly: { id: "a:grp", part: raw.part },
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: "src/app.tsx",
        parent: { kind: "component", path: "src/app.tsx", name: "App" },
        placement: { kind: "last" },
      }),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    saved = saved.map((file) => ({
      ...file,
      source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
  }
  if (record)
    saved = [
      ...saved,
      {
        path: "src/Group.assembly.ts",
        source: assemblyModule(
          catalogAssemblyRecordV1({
            id: "a:grp",
            blueprint: { name: blueprint.name, version: blueprint.version },
            params: expansion.params,
            borrowed: {},
            parts: {
              main: { state: "present", instance: "i:grp" },
              side:
                sideState === "off" ? { state: "off" } : { state: "present", instance: "i:side" },
            },
          }),
        ),
      },
    ];
  /** `resolved` is the library's current blueprint; null when the library no longer has it. */
  const core = (sources: Sources, resolved: LibraryBlueprintRecordV1 | null = blueprint) =>
    createCatalogInstancesV1({
      program: null,
      files: normalize(sources).files,
      resolveItem,
      itemOf,
      lowerExpression,
      resolveBlueprint: (name) =>
        name === blueprint.name && resolved !== null ? resolved : undefined,
    });
  return { saved, blueprint, core };
}
function groupFixture(...args: Parameters<typeof buildGroupFixture>) {
  return memoized(buildGroupFixture, args);
}

describe("assembly parts", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const assembly = (core: Core) => {
    const result = core.assembly("a:grp");
    if (result.kind !== "assembly") throw new Error(JSON.stringify(result));
    return result.assembly;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string | undefined, label: string) => ({
    ...(key === undefined ? {} : { key }),
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const diverge = (saved: Sources, from: string, to: string) =>
    saved.map((file) => ({ ...file, source: file.source.replaceAll(from, to) }));
  it("records a raw {base, value} on a part update and removes it when the slot returns to its base", () => {
    const g = groupFixture();
    const changed = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Changed") } }),
    );
    const side = read(g.core(changed), "i:side");
    expect(side.status.integrity).toBe("clean");
    expect(side.record.overrides).toEqual({
      "root/label": { base: literal("Side"), value: literal("Changed") },
    });
    // The base is the expansion at the assembly's parameters, read from its record; the part keyed `main` is one more part.
    const titled = apply(
      g.saved,
      g.core(g.saved).update("i:grp", { fills: { title: literal("Projects") } }),
    );
    expect(read(g.core(titled), "i:grp").record.overrides).toEqual({
      "root/title": { base: literal("Tasks"), value: literal("Projects") },
    });
    const reverted = apply(
      changed,
      g.core(changed).update("i:side", { fills: { label: literal("Side") } }),
    );
    expect(read(g.core(reverted), "i:side")).toMatchObject({ status: { integrity: "clean" } });
    expect(read(g.core(reverted), "i:side").record).not.toHaveProperty("overrides");
  });

  it("keeps overrides apart: an ancestor absorbs those beneath it, and edits inside it update it", () => {
    const g = groupFixture();
    const one = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: { kind: "child-list", items: [item("c:one", "Uno"), item("c:two", "Two")] },
        },
      }),
    );
    expect(read(g.core(one), "i:grp").record.overrides).toEqual({
      "c:one/label": { base: literal("One"), value: literal("Uno") },
    });
    const three = apply(
      one,
      g.core(one).update("i:grp", {
        fills: {
          items: {
            kind: "child-list",
            items: [item("c:one", "Uno"), item("c:two", "Two"), item(undefined, "Three")],
          },
        },
      }),
    );
    const listed = read(g.core(three), "i:grp").record;
    const base = { kind: "child-list", items: [item("c:one", "One"), item("c:two", "Two")] };
    expect(Object.keys(listed.overrides!)).toEqual(["root/items"]);
    expect(listed.overrides!["root/items"]).toMatchObject({
      base,
      value: {
        kind: "child-list",
        items: [
          item("c:one", "Uno"),
          item("c:two", "Two"),
          { template: { library: "Item" }, fills: { label: literal("Three") } },
        ],
      },
    });
    // Copy the recorded list (pinned children) and edit one child inside the overridden list.
    const recorded = listed.fills.items as { items: { key: string; fills: { label: unknown } }[] };
    const edited = {
      kind: "child-list",
      items: recorded.items.map((row) =>
        row.key === "c:two" ? { ...row, fills: { label: literal("Dos") } } : row,
      ),
    };
    const dos = apply(
      three,
      g
        .core(three)
        .update("i:grp", { fills: { items: edited } as unknown as SourceTargetTemplateFillsV1 }),
    );
    const record = read(g.core(dos), "i:grp").record;
    expect(Object.keys(record.overrides!)).toEqual(["root/items"]);
    expect(record.overrides!["root/items"]).toMatchObject({
      base,
      value: {
        items: [item("c:one", "Uno"), item("c:two", "Dos"), { fills: { label: literal("Three") } }],
      },
    });
  });

  it("records exactly one override when copied read fills change one slot", () => {
    const g = groupFixture();
    const { fills } = read(g.core(g.saved), "i:grp").record;
    const plan = g.core(g.saved).update("i:grp", {
      fills: { ...fills, title: literal("Projects") } as SourceTargetTemplateFillsV1,
    });
    expect(read(g.core(apply(g.saved, plan)), "i:grp").record.overrides).toEqual({
      "root/title": { base: literal("Tasks"), value: literal("Projects") },
    });
  });

  it("refuses a part update without a usable assembly, and never one for another part's state", () => {
    const g = groupFixture();
    const fills = { label: literal("Changed") };
    expect(
      g
        .core(g.saved, { ...g.blueprint, version: `v:${"2".repeat(32)}` })
        .update("i:side", { fills }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
          repair: { id: "upgrade-assembly", params: { id: "a:grp", versions: "current" } },
        },
      ],
    });
    // Without the blueprint in the library no upgrade can run; only detaching the assembly remains.
    expect(g.core(g.saved, null).update("i:side", { fills })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
          repair: { id: "detach-assembly", params: { id: "a:grp" } },
        },
      ],
    });
    // The bases are the record's: a backlink whose record is gone has none (KST_ASSEMBLY_RECORD_MISSING).
    const unrecorded = groupFixture(undefined, undefined, false, false);
    expect(unrecorded.core(unrecorded.saved).update("i:side", { fills })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          repair: { id: "replace-assembly-record", params: { id: "a:grp" } },
        },
      ],
    });
    // No part stands for the assembly: the part keyed `main` missing or diverged does not stop another part's update or detach.
    const mainless = groupFixture(["side"]);
    expect(
      read(
        mainless.core(
          apply(mainless.saved, mainless.core(mainless.saved).update("i:side", { fills })),
        ),
        "i:side",
      ).record.overrides,
    ).toEqual({ "root/label": { base: literal("Side"), value: literal("Changed") } });
    const edited = diverge(g.saved, "ul>", "ol>");
    expect(read(g.core(edited), "i:grp").status.integrity).toBe("diverged");
    expect(g.core(edited).update("i:side", { fills }).kind).toBe("planned");
    expect(
      assembly(g.core(apply(edited, g.core(edited).detach("i:side")))).parts.side,
    ).toMatchObject({ state: "detached" });
    // A changed slot the blueprint sets cannot be removed by a part update; the refusal names it.
    // Leaving the slot out keeps it, so only `null` removes it.
    const counted = groupFixture(undefined, undefined, true);
    const countOf = (saved: Sources) =>
      (read(counted.core(saved), "i:grp").record.fills as any).items.items[0].fills.count;
    const before = countOf(counted.saved);
    expect(before).toBeDefined();
    expect(
      countOf(
        apply(
          counted.saved,
          counted.core(counted.saved).update("i:grp", {
            fills: {
              items: { kind: "child-list", items: [item("c:one", "One"), item("c:two", "Two")] },
            },
          }),
        ),
      ),
    ).toEqual(before);
    const cleared = counted.core(counted.saved).update("i:grp", {
      fills: {
        items: {
          kind: "child-list",
          items: [
            { ...item("c:one", "One"), fills: { label: literal("One"), count: null } },
            item("c:two", "Two"),
          ],
        },
      },
    } as never);
    expect(cleared).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: {
              id: "i:grp",
              reason: "request-shape",
              field: "operations[0].changes.fills.c:one/count",
            },
          },
        },
      ],
    });
  });

  it("refuses shared configuration on an instance.update as a request shape, for every part, naming the assembly.update", () => {
    const g = groupFixture();
    const core = g.core(g.saved);
    const shape = (field: string) => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: {
              component: "application_write",
              reason: "request-shape",
              field: `operations[0].changes.${field}`,
            },
          },
        },
      ],
    });
    for (const id of ["i:grp", "i:side"]) {
      expect(
        core.query({ kind: "update", id, params: { title: "Projects" } } as never),
      ).toMatchObject(shape("params"));
      expect(
        core.query({
          kind: "update",
          id,
          fills: { title: literal("Projects") },
          params: { title: "Projects" },
        } as never),
      ).toMatchObject(shape("params"));
      expect(core.query({ kind: "update", id, placements: {} } as never)).toMatchObject(
        shape("placements"),
      );
      expect(core.query({ kind: "update", id, resolutions: {} } as never)).toMatchObject(
        shape("resolutions"),
      );
      for (const kind of ["skip", "recreate"])
        expect(
          core.query({ kind: "update", id, repair: { kind, part: "side" } } as never),
        ).toMatchObject(shape("repair"));
    }
    // The message names the operation and the assembly the fields belong to; it redirects to no part.
    const refused = core.query({
      kind: "update",
      id: "i:side",
      params: { title: "Projects" },
    } as never);
    expect(refused.kind === "refused" && refused.diagnostics[0]!.message).toContain(
      "belong to assembly.update of assembly a:grp",
    );
    expect(JSON.stringify(refused)).not.toContain("i:grp");
    // The other way: a part's fills, override or rebind on an assembly update name the instance.update and each part's instance.
    for (const [changes, field] of [
      [{ fills: { label: literal("X") } }, "fills"],
      [{ params: { title: "Projects" }, override: true }, "override"],
      [{ repair: { kind: "rebind", item: "project:src/A.tsx#A" } }, "repair"],
    ] as const) {
      const other = core.query({ kind: "assembly-update", id: "a:grp", ...changes } as never);
      expect(other, field).toMatchObject(shape(field));
      expect(other.kind === "refused" && other.diagnostics[0]!.message, field).toMatch(
        /instance\.update (repair )?of one part \(main i:grp, side i:side\)/u,
      );
    }
  });

  it("refuses in a fixed order when several refusals apply", () => {
    const g = groupFixture();
    const fills = { label: literal("Changed") };
    // A malformed request first, then a missing record, the blueprint version, and the part's own edits last.
    const unrecorded = groupFixture(undefined, undefined, false, false);
    expect(
      unrecorded
        .core(unrecorded.saved)
        .query({ kind: "update", id: "i:side", fills, params: { title: "X" } } as never),
    ).toMatchObject({ diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    expect(
      unrecorded
        .core(unrecorded.saved, { ...g.blueprint, version: `v:${"2".repeat(32)}` })
        .update("i:side", { fills }),
    ).toMatchObject({ diagnostics: [{ code: "KST_ASSEMBLY_RECORD_MISSING" }] });
    const edited = diverge(g.saved, "Side\n", "Hand\n");
    expect(
      g
        .core(edited, { ...g.blueprint, version: `v:${"2".repeat(32)}` })
        .update("i:side", { fills }),
    ).toMatchObject({ diagnostics: [{ code: "KST_TEMPLATE_VERSION_UNAVAILABLE" }] });
    expect(g.core(edited).update("i:side", { fills })).toMatchObject({
      diagnostics: [
        { code: "KST_TEMPLATE_INSTANCE_DIVERGED", repair: { params: { id: "i:side" } } },
      ],
    });
  });

  it("compares an expression override with its base source and strips host scope facts", () => {
    const g = groupFixture();
    const changed = apply(
      g.saved,
      g
        .core(g.saved)
        .update("i:side", { fills: { count: { kind: "expression", source: "base + 3" } } }),
    );
    const overrides = read(g.core(changed), "i:side").record.overrides!;
    expect(Object.keys(overrides)).toEqual(["root/count"]);
    expect(overrides["root/count"]).toMatchObject({
      base: { kind: "expression", source: "base + 2" },
      value: { kind: "expression", nf: expect.any(Object) },
    });
    const reset = apply(
      changed,
      g
        .core(changed)
        .update("i:side", { fills: { count: { kind: "expression", source: "base + 2" } } }),
    );
    expect(read(g.core(reset), "i:side").record).not.toHaveProperty("overrides");
    // A scope binding's `collection` is a host-completed fact, never part of an override value.
    const caption = {
      caption: { kind: "scope-binding", name: "heading", collection: "tasks" },
    } as unknown as SourceTargetTemplateFillsV1;
    const captioned = apply(g.saved, g.core(g.saved).update("i:grp", { fills: caption }));
    expect(read(g.core(captioned), "i:grp").record.overrides).toEqual({
      "root/caption": { value: { kind: "scope-binding", name: "heading" } },
    });
  });

  it("reads an assembly by its own id: provenance, parameters, the membership map and each part's state", () => {
    const g = groupFixture();
    const core = g.core(g.saved);
    const expected = {
      id: "a:grp",
      path: "src/Group.assembly.ts",
      blueprint: { name: "Group", version: g.blueprint.version },
      params: { title: "Tasks" },
      integrity: "clean",
      upgrade: "none",
      borrowed: {},
      parts: {
        main: { state: "present", instance: "i:grp" },
        side: { state: "present", instance: "i:side" },
      },
    };
    expect(core.assembly("a:grp")).toEqual({ kind: "assembly", assembly: expected });
    expect(core.assemblies()).toEqual({ kind: "assemblies", assemblies: [expected] });
    // An id no record carries and no instance names has nothing to restore or release.
    expect(core.query({ kind: "assembly-read", id: "a:other" })).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          fault: "user",
          message: expect.stringContaining("no template instance names it"),
          repair: { id: "reread-catalog-instances", params: { id: "a:other" } },
        },
      ],
    });
    // Each part row names its assembly and part; nothing marks a lead part.
    expect(core.list()).toMatchObject({
      kind: "listed",
      instances: [
        { id: "i:grp", assembly: { id: "a:grp", part: "main" } },
        { id: "i:side", assembly: { id: "a:grp", part: "side" } },
      ],
    });
    expect(read(core, "i:side").assembly).toEqual({ id: "a:grp", part: "side" });
    // A newer library blueprint shows on the assembly.
    expect(
      assembly(g.core(g.saved, { ...g.blueprint, version: `v:${"2".repeat(32)}` })).upgrade,
    ).toBe("available");
  });

  it("reports a present part no instance carries as missing, whichever part it is, and a backlink without a record", () => {
    const sideless = groupFixture(["main"]);
    expect(assembly(sideless.core(sideless.saved)).parts).toEqual({
      main: { state: "present", instance: "i:grp" },
      side: { state: "missing", instance: "i:side" },
    });
    const mainless = groupFixture(["side"]);
    expect(assembly(mainless.core(mainless.saved)).parts).toEqual({
      main: { state: "missing", instance: "i:grp" },
      side: { state: "present", instance: "i:side" },
    });
    expect(read(mainless.core(mainless.saved), "i:side").assembly).toEqual({
      id: "a:grp",
      part: "side",
    });
    const none = groupFixture([]);
    expect(assembly(none.core(none.saved)).parts).toEqual({
      main: { state: "missing", instance: "i:grp" },
      side: { state: "missing", instance: "i:side" },
    });
    const off = groupFixture(["main"], "off");
    expect(assembly(off.core(off.saved)).parts).toEqual({
      main: { state: "present", instance: "i:grp" },
      side: { state: "off" },
    });
    // A backlink whose record is gone is an observation, not a refusal to read.
    const unrecorded = groupFixture(undefined, undefined, false, false);
    const core = unrecorded.core(unrecorded.saved);
    expect(core.assemblies()).toEqual({ kind: "assemblies", assemblies: [] });
    expect(read(core, "i:side").assembly).toEqual({ id: "a:grp", part: "side", record: "missing" });
    expect(core.list()).toMatchObject({
      kind: "listed",
      instances: [{ assembly: { record: "missing" } }, { assembly: { record: "missing" } }],
    });
  });

  it("releases one part from its assembly: the record marks it detached and it stays a template instance, for any part key", () => {
    const g = groupFixture();
    for (const [id, part, other] of [
      ["i:side", "side", "i:grp"],
      ["i:grp", "main", "i:side"],
    ] as const) {
      const detached = apply(g.saved, g.core(g.saved).detachAssembly("a:grp", part));
      expect(assembly(g.core(detached))).toMatchObject({
        integrity: "clean",
        parts: { [part]: { state: "detached", instance: id } },
      });
      const loose = read(g.core(detached), id);
      expect(loose).toMatchObject({ status: { integrity: "clean" } });
      expect(loose.record).not.toHaveProperty("assembly");
      expect(loose).not.toHaveProperty("assembly");
      // The other part keeps its membership, and the assembly module stays.
      expect(read(g.core(detached), other).assembly).toEqual({
        id: "a:grp",
        part: other === "i:grp" ? "main" : "side",
      });
      expect(detached.map((file) => file.path)).toContain("src/Group.assembly.ts");
    }
    // A diverged part keeps its record and id without the backlink, and its old seal keeps its edits visible.
    const edited = diverge(g.saved, "Side\n", "Hand\n");
    const handDetached = apply(edited, g.core(edited).detachAssembly("a:grp", "side"));
    const hand = read(g.core(handDetached), "i:side");
    expect(hand).toMatchObject({
      status: { integrity: "diverged" },
      record: {
        id: "i:side",
        item: "library:Item",
        seal: read(g.core(edited), "i:side").record.seal,
      },
    });
    expect(hand.record).not.toHaveProperty("assembly");
    expect(assembly(g.core(handDetached))).toMatchObject({
      integrity: "clean",
      parts: { side: { state: "detached" } },
    });
  });

  it("detaches a template instance that is a part: its markers go, its code stays, and the record marks the part detached in the same save", () => {
    const g = groupFixture();
    for (const [id, part, other, name] of [
      ["i:side", "side", "i:grp", "Side"],
      ["i:grp", "main", "i:side", "Board"],
    ] as const) {
      const plan = g.core(g.saved).detach(id);
      expect(plan.kind === "planned" && plan.files.map((file) => file.path).sort()).toEqual([
        "src/Group.assembly.ts",
        "src/app.tsx",
      ]);
      const detached = apply(g.saved, plan);
      expect(g.core(detached).read(id)).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
      });
      expect(detached[0]!.source).toContain(`function ${name}(`);
      expect(detached[0]!.source).not.toContain(`"id":"${id}"`);
      expect(assembly(g.core(detached))).toMatchObject({
        integrity: "clean",
        parts: { [part]: { state: "detached", instance: id } },
      });
      expect(read(g.core(detached), other)).toMatchObject({
        status: { integrity: "clean" },
        assembly: { id: "a:grp" },
      });
    }
    // A backlink without a record: only the instance's markers go.
    const unrecorded = groupFixture(["side"], undefined, false, false);
    const loose = apply(unrecorded.saved, unrecorded.core(unrecorded.saved).detach("i:side"));
    expect(unrecorded.core(loose).list()).toEqual({ kind: "listed", instances: [] });
    expect(loose[0]!.source).toContain("function Side(");
  });

  it("releases a part's membership by key when no instance carries it, and refuses a borrowed, detached or unknown part", () => {
    const sideless = groupFixture(["main"]);
    const released = apply(
      sideless.saved,
      sideless.core(sideless.saved).detachAssembly("a:grp", "side"),
    );
    expect(assembly(sideless.core(released)).parts.side).toEqual({
      state: "detached",
      instance: "i:side",
    });
    const off = groupFixture(["main"], "off");
    expect(
      assembly(off.core(apply(off.saved, off.core(off.saved).detachAssembly("a:grp", "side"))))
        .parts.side,
    ).toEqual({ state: "detached" });
    const shape = { kind: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] };
    expect(sideless.core(released).detachAssembly("a:grp", "side")).toMatchObject(shape);
    expect(sideless.core(sideless.saved).detachAssembly("a:grp", "footer")).toMatchObject(shape);
    expect(sideless.core(sideless.saved).detachAssembly("a:other")).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_ASSEMBLY_RECORD_MISSING", repair: { id: "reread-catalog-instances" } },
      ],
    });
  });

  it("detaches the whole assembly: every part loses its backlink, a diverged one keeps its old seal, and the record-only module is removed", () => {
    const g = groupFixture();
    const edited = diverge(g.saved, "Side\n", "Hand\n");
    const before = read(g.core(edited), "i:side");
    expect(before.status.integrity).toBe("diverged");
    const plan = g.core(edited).detachAssembly("a:grp");
    expect(plan).toMatchObject({ kind: "planned", removed: ["src/Group.assembly.ts"] });
    const detached = apply(edited, plan);
    expect(detached.map((file) => file.path)).not.toContain("src/Group.assembly.ts");
    expect(g.core(detached).assemblies()).toEqual({ kind: "assemblies", assemblies: [] });
    expect(g.core(detached).list()).toEqual({
      kind: "listed",
      instances: [
        {
          id: "i:grp",
          item: "library:List",
          name: "Board",
          path: "src/app.tsx",
          status: { integrity: "clean", item: "resolved", upgrade: "none" },
        },
        {
          id: "i:side",
          item: "library:Item",
          name: "Side",
          path: "src/app.tsx",
          status: { integrity: "diverged", item: "resolved", upgrade: "none" },
        },
      ],
    });
    expect(read(g.core(detached), "i:grp").record).not.toHaveProperty("assembly");
    expect(read(g.core(detached), "i:side").record).toEqual(
      (({ assembly: _assembly, ...rest }) => rest)(before.record),
    );
    expect(detached[0]!.source).toContain("Hand");
    // Missing parts do not stop it: the record goes with the backlinks that remain.
    const mainless = groupFixture(["side"]);
    const freed = apply(mainless.saved, mainless.core(mainless.saved).detachAssembly("a:grp"));
    expect(read(mainless.core(freed), "i:side").record).not.toHaveProperty("assembly");
    expect(freed.map((file) => file.path)).not.toContain("src/Group.assembly.ts");
  });

  it("keeps an assembly module's own code and comments when its record leaves", () => {
    const g = groupFixture();
    const coded = g.saved.map((file) =>
      file.path !== "src/Group.assembly.ts"
        ? file
        : { ...file, source: `// Why this exists.\n${file.source}export const KEPT = 1;\n` },
    );
    expect(assembly(g.core(coded))).toMatchObject({
      integrity: "clean",
      path: "src/Group.assembly.ts",
    });
    const plan = g.core(coded).detachAssembly("a:grp");
    expect(plan).not.toHaveProperty("removed");
    const kept = apply(coded, plan).find((file) => file.path === "src/Group.assembly.ts")!.source;
    expect(kept).toContain("export const KEPT = 1;");
    expect(kept).toContain("// Why this exists.");
    expect(kept).not.toContain("@assembly");
  });

  it("refuses a second record with the same assembly id, and an instance the record does not list for its part", () => {
    const g = groupFixture();
    const record = g.saved.find((file) => file.path === "src/Group.assembly.ts")!;
    const copied = g.core([...g.saved, { path: "src/Copy.assembly.ts", source: record.source }]);
    const duplicate = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_DUPLICATE_ASSEMBLY_ID",
          repair: {
            id: "fix-assembly-record",
            params: {
              reason: "duplicate-id",
              id: "a:grp",
              paths: ["src/Copy.assembly.ts", "src/Group.assembly.ts"],
            },
          },
        },
      ],
    };
    expect(copied.list()).toMatchObject(duplicate);
    expect(copied.assemblies()).toMatchObject(duplicate);
    expect(
      copied.query({ kind: "assembly-update", id: "a:grp", params: { title: "Projects" } }),
    ).toMatchObject(duplicate);
    // A copy of a part with a fresh instance id claims a part the record gives to another instance.
    const twinMarker = instanceMarker({ ...read(g.core(g.saved), "i:side").record, id: "i:twin" });
    const twin = g.saved.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: `${file.source}\n${file.source
              .slice(
                file.source.indexOf("/** @template-instance"),
                file.source.indexOf("\n}", file.source.indexOf("function Side")) + 2,
              )
              .replace(/\/\*\* @template-instance i:side r:[0-9a-f]{32} \*\//u, twinMarker)
              .replaceAll("i:side", "i:twin")
              .replaceAll("Side", "Twin")}`,
          },
    );
    expect(g.core(twin).list()).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
          repair: {
            id: "detach-catalog-instance",
            params: { id: "i:twin", assembly: "a:grp", part: "side" },
          },
        },
      ],
    });
  });
});

/**
 * The assembly `a:grp` for assembly updates in `src/app.tsx`, with its
 * record in `src/Group.assembly.ts`. `main` is a List
 * titled by the `title` parameter, with two Item children and a footer Item kept while `withFooter`
 * is on; `side` is an Item labelled by `title` too, kept while `withSide` is on, stored as placed
 * last in App (`side` replaces that stored placement; null stores none). Both templates hold a
 * signal. `Pg` is a page template no part uses; with `store` the collection template `Store` is the
 * part `store` in `src/notes.ts`. With `shared`, `main`'s footer and second item are labelled by
 * `title` too, and its first item and the `store` collection are named by a `collection`
 * parameter. `placePart` stands in for the adapter's placement
 * step, with the core's library: a page without a placement goes to `/<part>` in `src/<Part>.tsx`.
 * `history` is the accepted history `recreate` reads; `library` is the library's current blueprint,
 * null when it has none. The core also takes `group(changes)`, the assembly update of `a:grp`, and
 * `held()`, its read.
 */
function buildGroupUpdateFixture(
  parts: readonly ("main" | "side")[] = ["main", "side"],
  options: { readonly side?: JsonValue | null; readonly store?: true; readonly shared?: true } = {},
) {
  /** A literal fill, or with `shared` the parameter's value. */
  const fed = (value: string, param: string) =>
    options.shared === true
      ? { kind: "literal" as const, param }
      : { kind: "literal" as const, value };
  const authored = [
    {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "export function App() { return <main />; }\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: App }] });\n' +
        "export default function Root() { return <Router>{(props) => props.children}</Router>; }\n",
    },
    {
      path: "src/list.tsx",
      source:
        'import { createSignal } from "solid-js"; import { hole } from "karst/templates"; export function List() { const [open] = createSignal<boolean>(true); return <ul data-open={open()}><i>{hole<string>("title")}</i>{hole<JSX.Element[]>("items")}{hole<JSX.Element>("footer", { required: false })}</ul>; }',
    },
    {
      path: "src/item.tsx",
      source:
        'import { createSignal } from "solid-js"; import { hole } from "karst/templates"; export function Item() { const [count] = createSignal<number>(0); return <li>{count()}{hole<string>("label")}</li>; }',
    },
    {
      path: "src/pg.tsx",
      source:
        'import { createSignal } from "solid-js"; import { hole } from "karst/templates";\n/**\n * A page.\n * @page collection\n */\n' +
        'export function Pg() { const [n] = createSignal<number>(0); return <section>{n()}{hole<string>("label")}</section>; }',
    },
    {
      path: "src/store.tsx",
      source:
        'import { collection } from "karst/db"; import { hole } from "karst/templates"; export const Store = collection(hole<string>("name"), { title: { type: "text", required: true } });',
    },
  ];
  const initial = normalize(authored).files;
  const tables = [
    prepared("src/list.tsx", "List", initial),
    prepared("src/item.tsx", "Item", initial),
    prepared("src/pg.tsx", "Pg", initial),
    prepared("src/store.tsx", "Store", initial),
  ];
  const tableOf = (name: string) => tables.find((table) => table.template.export === name);
  const itemOf = (table: TemplateSlotTable) => `library:${table.template.export}`;
  const resolverOf = (current: readonly TemplateSlotTable[]) => (item: string) => {
    const table = item.startsWith("library:")
      ? current.find((row) => row.template.export === item.slice(8))
      : undefined;
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  const resolveItem = resolverOf(tables);
  /** The library after the Item template's source changes: it serves only the new version. */
  const withItem = (edit: (source: string) => string) =>
    resolverOf(
      tables.map((table) =>
        table.template.export !== "Item"
          ? table
          : prepared(
              "src/item.tsx",
              "Item",
              normalize(
                authored.map((file) =>
                  file.path === "src/item.tsx" ? { ...file, source: edit(file.source) } : file,
                ),
              ).files,
            ),
      ),
    );
  const blueprint: LibraryBlueprintRecordV1 = {
    name: "Group",
    description: "A list and a side item.",
    targets: ["project", "program"],
    version: `v:${"1".repeat(32)}`,
    params: {
      title: { kind: "text", default: "Tasks" },
      withFooter: { kind: "toggle", default: true },
      withSide: { kind: "toggle", default: true },
      withZside: { kind: "toggle", default: false },
      ...(options.shared === undefined
        ? {}
        : { collection: { kind: "text" as const, default: "notes" } }),
    },
    parts: {
      main: {
        template: "List",
        fills: {
          title: { kind: "literal", param: "title" },
          items: {
            kind: "child-list",
            items: [
              { key: "c:one", template: "Item", fills: { label: fed("One", "collection") } },
              { key: "c:two", template: "Item", fills: { label: fed("Two", "title") } },
            ],
          },
          footer: {
            kind: "child-template",
            key: "c:foot",
            template: "Item",
            when: "withFooter",
            fills: { label: fed("Foot", "title") },
          },
        },
      },
      side: {
        template: "Item",
        when: "withSide",
        fills: { label: { kind: "literal", param: "title" } },
      },
      zside: {
        template: "Item",
        when: "withZside",
        fills: { label: { kind: "literal", value: "Z" } },
      },
      ...(options.store === undefined
        ? {}
        : { store: { template: "Store", fills: { name: fed("notes", "collection") } } }),
    },
  };
  const expansion = expandBlueprintV1(blueprint, {}, tableOf, []);
  if (!expansion.ok) throw new Error(JSON.stringify(expansion));
  const inApp =
    options.side === undefined
      ? {
          kind: "jsx",
          parent: { kind: "component", path: "src/app.tsx", name: "App" },
          placement: { kind: "last" },
        }
      : options.side;
  const record = catalogAssemblyRecordV1({
    id: "a:grp",
    blueprint: { name: blueprint.name, version: blueprint.version },
    params: expansion.params,
    borrowed: {},
    parts: {
      main: { state: "present", instance: "i:grp" },
      side: {
        state: "present",
        instance: "i:side",
        ...(inApp === null ? {} : { placement: inApp as Readonly<Record<string, JsonValue>> }),
      },
      zside: { state: "off" },
      ...(options.store === undefined
        ? {}
        : {
            store: {
              state: "present" as const,
              instance: "i:store",
              placement: { kind: "module", path: "src/notes.ts" },
            },
          }),
    },
  });
  type Fills = SourceTargetTemplateFillsV1;
  const hydrate = (fills: Fills, table = tableOf): Record<string, TemplateFillValue> =>
    Object.fromEntries(
      Object.entries(fills).map(([slot, fill]) => {
        const child = (row: { key?: string; template: { library?: string }; fills: Fills }) => ({
          ...(row.key === undefined ? {} : { key: row.key }),
          table: table(row.template.library!)!,
          fills: hydrate(row.fills, table),
        });
        return [
          slot,
          fill.kind === "child-template"
            ? { kind: fill.kind, ...child(fill as never) }
            : fill.kind === "child-list"
              ? { kind: fill.kind, items: fill.items.map((item) => child(item as never)) }
              : (fill as TemplateFillValue),
        ];
      }),
    );
  let saved: Sources = authored;
  for (const raw of expansion.parts) {
    const store = raw.part === "store";
    if (!store && !parts.includes(raw.part as "main" | "side")) continue;
    const files = normalize(saved).files;
    const key = raw.part === "main" ? "grp" : raw.part;
    const filled = fillTemplate(
      tableOf(raw.template)!,
      hydrate(blueprintRequestFillsV1(raw.fills)),
      {
        program: null,
        instanceKey: key,
        name: raw.part === "main" ? "Board" : store ? "NotesStore" : "Side",
        modules: files,
      },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const path = store ? "src/notes.ts" : "src/app.tsx";
    const marked = markCatalogInstanceFillV1(filled, {
      id: `i:${key}`,
      table: tableOf(raw.template)!,
      files,
      path,
      itemOf,
      assembly: { id: "a:grp", part: raw.part },
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(
        marked,
        store
          ? { kind: "module", path, export: "named" }
          : {
              kind: "jsx",
              path,
              parent: { kind: "component", path, name: "App" },
              placement: { kind: "last" },
            },
      ),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    saved = [
      ...saved.map((file) => ({
        ...file,
        source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
      })),
      ...outcome.changed
        .filter((row) => !saved.some((file) => file.path === row.path))
        .map((row) => ({ path: row.path, source: row.text })),
    ];
  }
  const placePart =
    (resolve: typeof resolveItem) =>
    (request: CatalogPartPlacementRequestV1): CatalogPartPlacementResultV1 => {
      const current = (name: string) => resolve(`library:${name}`)?.table;
      const table = current(request.template)!;
      const part = request.assembly.part;
      const name =
        request.name ??
        ({ main: "Board", side: "Side", zside: "Aside" } as Record<string, string>)[part] ??
        `${part[0]!.toUpperCase()}${part.slice(1)}Page`;
      const filled = fillTemplate(table, hydrate(request.fills, current), {
        program: null,
        instanceKey: request.instanceKey,
        name,
        modules: request.files,
        ...(request.memberNames === undefined ? {} : { memberNames: request.memberNames }),
      });
      if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
      // As the adapter places a page: a derived route path unless one is stored, and a menu link.
      const at = request.placement ?? {
        kind: "route" as const,
        path: `src/${part[0]!.toUpperCase()}${part.slice(1)}.tsx`,
        export: "named" as const,
      };
      const placement =
        at.kind !== "route"
          ? at
          : {
              ...at,
              routePath: at.routePath ?? `/${part}`,
              derived: at.routePath === undefined,
              link: {},
            };
      return {
        kind: "placed",
        placement,
        fill: markCatalogInstanceFillV1(filled, {
          id: `i:${request.instanceKey}`,
          table,
          files: request.files,
          path: placement.path,
          itemOf,
          assembly: request.assembly,
        }),
      };
    };
  saved = [...saved, { path: "src/Group.assembly.ts", source: assemblyModule(record) }];
  const core = (
    sources: Sources,
    resolve = resolveItem,
    history?: CatalogHistoryPortV1,
    library: LibraryBlueprintRecordV1 | null = blueprint,
  ) =>
    assemblyCore(
      createCatalogInstancesV1({
        program: null,
        entryPath: "src/app.tsx",
        files: normalize(sources).files,
        resolveItem: resolve,
        itemOf,
        resolveBlueprint: (name) =>
          name === blueprint.name && library !== null ? library : undefined,
        placePart: placePart(resolve),
        ...(history === undefined ? {} : { history }),
      }),
    );
  return { saved, core, withItem, blueprint };
}
function groupUpdateFixture(...args: Parameters<typeof buildGroupUpdateFixture>) {
  return memoized(buildGroupUpdateFixture, args);
}

describe("assembly updates", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  type Plan = ReturnType<Core["query"]>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const updated = (plan: Plan) =>
    plan.kind === "planned"
      ? plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : []))
      : plan;
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string | undefined, label: string) => ({
    ...(key === undefined ? {} : { key }),
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const diverge = (saved: Sources, from: string, to: string) =>
    saved.map((file) => ({ ...file, source: file.source.replace(from, to) }));
  const children = (members: readonly { key: string; use: number; name: string }[]) =>
    members
      .filter((member) => member.key === "c:one" || member.key === "c:two")
      .map(({ key, use, name }) => ({ key, use, name }));

  it("updates only the parts a parameter change reaches, in one plan, keeping child keys and member names", () => {
    const g = groupUpdateFixture();
    const before = read(g.core(g.saved), "i:grp");
    const plan = g.core(g.saved).group({ params: { withFooter: false } });
    expect(updated(plan)).toEqual(["i:grp"]);
    const after = apply(g.saved, plan);
    const main = read(g.core(after), "i:grp");
    expect(main.status.integrity).toBe("clean");
    // The record is the assembly's: its parameters change there, in the same plan, and no part holds them.
    expect(plan.kind === "planned" && plan.files.map((file) => file.path).sort()).toEqual([
      "src/Group.assembly.ts",
      "src/app.tsx",
    ]);
    expect(g.core(after).held()).toMatchObject({
      integrity: "clean",
      params: { title: "Tasks", withFooter: false, withSide: true },
    });
    expect(main.record).not.toHaveProperty("assembly.params");
    expect(children(main.members)).toEqual(children(before.members));
    expect(children(main.members)).toHaveLength(2);
    expect(read(g.core(after), "i:side").record).toEqual(read(g.core(g.saved), "i:side").record);
  });

  it("drops a slot the new expansion leaves out (replace semantics) and restores its derived key", () => {
    const g = groupUpdateFixture();
    expect(read(g.core(g.saved), "i:grp").members.map((member) => member.key)).toContain("c:foot");
    const off = apply(g.saved, g.core(g.saved).group({ params: { withFooter: false } }));
    const main = read(g.core(off), "i:grp");
    expect(main.record.fills).not.toHaveProperty("footer");
    expect(main.members.map((member) => member.key)).not.toContain("c:foot");
    const on = apply(off, g.core(off).group({ params: { withFooter: true } }));
    expect(read(g.core(on), "i:grp")).toMatchObject({
      status: { integrity: "clean" },
      record: { fills: { footer: { key: "c:foot" } } },
    });
  });

  it("updates two parts in one module with exact sites and clean seals", () => {
    const g = groupUpdateFixture();
    const plan = g.core(g.saved).group({ params: { title: "Projects" } });
    expect(updated(plan)).toEqual(["i:grp", "i:side"]);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    const after = apply(g.saved, plan);
    for (const id of ["i:grp", "i:side"])
      expect(read(g.core(after), id).status.integrity).toBe("clean");
    expect(read(g.core(after), "i:grp").record.fills.title).toEqual(literal("Projects"));
    expect(read(g.core(after), "i:side").record.fills.label).toEqual(literal("Projects"));
    // Every pair names the same node before and after: List's and each Item's signal, and both mounts.
    const basis = normalize(g.saved).files,
      final = normalize(after).files;
    const at = (
      files: readonly NormFile[],
      site: { modulePath: string; occurrence: readonly number[] },
    ) => nodeAtPath(files.find((file) => file.path === site.modulePath)!.nf, site.occurrence);
    const pairs = plan.sourceRelation!.catalogPairs;
    expect(pairs.filter((pair) => pair.previous.kind === "createSignal")).toHaveLength(5);
    // Both external mounts and the three generated child mounts inside Board.
    expect(pairs.filter((pair) => pair.previous.kind === "component")).toHaveLength(5);
    for (const pair of pairs) {
      expect(at(final, pair.next)).toBeDefined();
      expect(at(final, pair.next)!.id).toBe(at(basis, pair.previous)!.id);
    }
    expect(plan.sourceRelation!.catalogResets).toEqual({ previous: [], next: [] });
  });

  it("finds no conflict between a list override and a library version change", () => {
    const g = groupUpdateFixture();
    const three = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: {
            kind: "child-list",
            items: [item("c:one", "One"), item("c:two", "Two"), item(undefined, "Three")],
          },
        },
      }),
    );
    const overrides = read(g.core(three), "i:grp").record.overrides!;
    expect(Object.keys(overrides)).toEqual(["root/items"]);
    // The library's Item moves on; an assembly upgrade at the same blueprint version takes the new pins.
    const current = g.withItem((source) =>
      source.replace("createSignal<number>(0)", "createSignal<number>(1)"),
    );
    const upgraded = apply(
      three,
      g.core(three, current).group({ repair: { kind: "upgrade", versions: "current" } }),
    );
    expect(read(g.core(upgraded, current), "i:grp").record.overrides).toEqual(overrides);
    // Bases and expansions carry no pins, so the moved versions do not conflict.
    const after = apply(
      upgraded,
      g.core(upgraded, current).group({ params: { withFooter: false } }),
    );
    const main = read(g.core(after, current), "i:grp");
    expect(main).toMatchObject({ status: { integrity: "clean" }, record: { overrides } });
    expect((main.record.fills.items as { items: unknown[] }).items).toHaveLength(3);
  });

  it("refuses KST_ASSEMBLY_OVERRIDE_CONFLICT per overridden address a parameter change reaches; keep and take both resolve", () => {
    const g = groupUpdateFixture();
    const titled = apply(
      g.saved,
      g.core(g.saved).update("i:grp", { fills: { title: literal("Projects") }, override: true }),
    );
    const labelled = apply(
      titled,
      g.core(titled).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const conflict = (part: string, address: string) => ({
      code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
      fault: "user",
      message: expect.any(String),
      repair: {
        id: "resolve-assembly-override",
        params: { part, address, options: ["keep", "take"] },
      },
    });
    expect(g.core(labelled).group({ params: { title: "Board" } })).toEqual({
      kind: "refused",
      diagnostics: [conflict("main", "root/title"), conflict("side", "root/label")],
    });
    const kept = apply(
      labelled,
      g.core(labelled).group({
        params: { title: "Board" },
        resolutions: { "main:root/title": "keep", "side:root/label": "take" },
      }),
    );
    const main = read(g.core(kept), "i:grp"),
      side = read(g.core(kept), "i:side");
    expect(main).toMatchObject({
      status: { integrity: "clean" },
      record: {
        fills: { title: literal("Projects") },
        overrides: { "root/title": { base: literal("Board"), value: literal("Projects") } },
      },
    });
    expect(side).toMatchObject({
      status: { integrity: "clean" },
      record: { fills: { label: literal("Board") } },
    });
    expect(side.record).not.toHaveProperty("overrides");
    const taken = apply(
      labelled,
      g.core(labelled).group({
        params: { title: "Board" },
        resolutions: { "main:root/title": "take", "side:root/label": "keep" },
      }),
    );
    expect(read(g.core(taken), "i:grp").record).toMatchObject({
      fills: { title: literal("Board") },
    });
    expect(read(g.core(taken), "i:grp").record).not.toHaveProperty("overrides");
    expect(read(g.core(taken), "i:side").record.overrides).toEqual({
      "root/label": { base: literal("Board"), value: literal("Hand") },
    });
    // A resolution naming no conflicting override is a malformed request; keep needs its part clean.
    expect(
      g.core(labelled).group({
        params: { title: "Board" },
        resolutions: {
          "main:root/title": "take",
          "side:root/label": "take",
          "main:root/items": "take",
        },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.resolutions.main:root/items" } },
        },
      ],
    });
    // A diverged part's keep merges: its code keeps the hand edit, its record the override.
    const edited = diverge(labelled, "Hand\n", "Edited\n");
    const merged = apply(
      edited,
      g.core(edited).group({
        params: { title: "Board" },
        resolutions: { "main:root/title": "take", "side:root/label": "keep" },
      }),
    );
    expect(read(g.core(merged), "i:side")).toMatchObject({
      status: { integrity: "diverged" },
      record: { overrides: { "root/label": { base: literal("Board"), value: literal("Hand") } } },
    });
    expect(
      declarationText(merged.find((file) => file.path === "src/app.tsx")!.source, "Side"),
    ).toContain("Edited");
  });

  it("offers only take for an override whose address the new expansion drops", () => {
    const g = groupUpdateFixture();
    const footed = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: { footer: { kind: "child-template", ...item("c:foot", "Bottom") } },
      }),
    );
    expect(read(g.core(footed), "i:grp").record.overrides).toEqual({
      "c:foot/label": { base: literal("Foot"), value: literal("Bottom") },
    });
    const dropped = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "main", address: "c:foot/label", options: ["take"] } },
        },
      ],
    };
    expect(g.core(footed).group({ params: { withFooter: false } })).toMatchObject(dropped);
    expect(
      g
        .core(footed)
        .group({ params: { withFooter: false }, resolutions: { "main:c:foot/label": "keep" } }),
    ).toMatchObject(dropped);
    const taken = apply(
      footed,
      g
        .core(footed)
        .group({ params: { withFooter: false }, resolutions: { "main:c:foot/label": "take" } }),
    );
    expect(read(g.core(taken), "i:grp").record).not.toHaveProperty("overrides");
    expect(read(g.core(taken), "i:grp").record.fills).not.toHaveProperty("footer");
  });

  it("leaves an unchanged diverged part alone, merges a change that reaches it, and refuses a missing part", () => {
    const g = groupUpdateFixture();
    const edited = editIn(g.saved, "Side", "createSignal<number>(0)", "createSignal<number>(5)");
    expect(read(g.core(edited), "i:side").status.integrity).toBe("diverged");
    const plan = g.core(edited).group({ params: { withFooter: false } });
    expect(updated(plan)).toEqual(["i:grp"]);
    expect(read(g.core(apply(edited, plan)), "i:side").status.integrity).toBe("diverged");
    // A change that reaches the diverged part merges with its hand edit, which it does not touch.
    const titled = g.core(edited).group({ params: { title: "Projects" } });
    expect(updated(titled)).toEqual(expect.arrayContaining(["i:side"]));
    const retitled = apply(edited, titled);
    expect(read(g.core(retitled), "i:side").status.integrity).toBe("diverged");
    expect(
      declarationText(retitled.find((file) => file.path === "src/app.tsx")!.source, "Side"),
    ).toContain("createSignal<number>(5)");
    expect(g.core(edited).group({ params: { withSide: false } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_TEMPLATE_INSTANCE_DIVERGED", repair: { params: { id: "i:side" } } },
      ],
    });
    const lone = groupUpdateFixture(["main"]);
    expect(lone.core(lone.saved).group({ params: { withFooter: false } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_MISSING",
          repair: { id: "recreate-assembly-part", params: { id: "a:grp", part: "side" } },
        },
      ],
    });
  });

  it("treats a diverged or missing part keyed main like any other part", () => {
    const g = groupUpdateFixture();
    const edited = editIn(
      g.saved,
      "Board",
      "createSignal<boolean>(true)",
      "createSignal<boolean>(false)",
    );
    const core = g.core(edited);
    expect(read(core, "i:grp").status.integrity).toBe("diverged");
    // A change that reaches it merges with the hand edit; one that does not leaves it alone.
    for (const params of [{ title: "Projects" }, { withFooter: false }] as Record<
      string,
      JsonValue
    >[]) {
      const merged = apply(edited, core.group({ params }));
      expect(read(g.core(merged), "i:grp").status.integrity).toBe("diverged");
      expect(
        declarationText(merged.find((file) => file.path === "src/app.tsx")!.source, "Board"),
      ).toContain("createSignal<boolean>(false)");
    }
    const plan = core.group({ params: { withSide: false } });
    expect(updated(plan)).toEqual([]);
    const off = apply(edited, plan);
    expect(g.core(off).held()).toMatchObject({
      integrity: "clean",
      params: { withSide: false },
      parts: { main: { state: "present" }, side: { state: "off" } },
    });
    expect(read(g.core(off), "i:grp").status.integrity).toBe("diverged");
    // Missing, it blocks an assembly update with its own repairs, as `side` does.
    const mainless = groupUpdateFixture(["side"]);
    expect(mainless.core(mainless.saved).held().parts.main).toEqual({
      state: "missing",
      instance: "i:grp",
    });
    expect(mainless.core(mainless.saved).group({ params: { title: "Projects" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_MISSING",
          repair: { id: "recreate-assembly-part", params: { id: "a:grp", part: "main" } },
        },
      ],
    });
  });

  it("keeps part and assembly updates to their own scopes", () => {
    const g = groupUpdateFixture();
    const record = (sources: Sources) =>
      sources.find((file) => file.path === "src/Group.assembly.ts")!.source;
    // A part update changes that part and records its override there; the assembly record is not written.
    const partPlan = g
      .core(g.saved)
      .update("i:side", { fills: { label: literal("Hand") }, override: true });
    expect(updated(partPlan)).toEqual(["i:side"]);
    const labelled = apply(g.saved, partPlan);
    expect(record(labelled)).toBe(record(g.saved));
    expect(read(g.core(labelled), "i:grp").record).toEqual(read(g.core(g.saved), "i:grp").record);
    // An assembly update takes no fills and names no part: it changes the parts its parameters reach.
    expect(
      g
        .core(labelled)
        .query({ kind: "assembly-update", id: "a:grp", fills: { label: literal("X") } } as never),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.fills" } },
        },
      ],
    });
    const footless = g.core(labelled).group({ params: { withFooter: false } });
    expect(updated(footless)).toEqual(["i:grp"]);
    expect(read(g.core(apply(labelled, footless)), "i:side").record).toEqual(
      read(g.core(labelled), "i:side").record,
    );
    // An id of the other kind finds nothing.
    expect(
      g.core(g.saved).query({ kind: "assembly-update", id: "i:grp", params: { title: "X" } }),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_ASSEMBLY_RECORD_MISSING" }] });
    expect(g.core(g.saved).update("a:grp", { fills: {} })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
  });

  it("turns a component part off and on at its stored placement, and refuses KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE once that placement is gone", () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const offPlan = g.core(labelled).group({ params: { withSide: false } });
    // Its record goes, and with it the override; the result names the dropped address.
    expect(offPlan).toMatchObject({ kind: "planned", dropped: { side: ["root/label"] } });
    const off = apply(labelled, offPlan);
    expect(off[0]!.source).not.toMatch(/function Side|<Side/u);
    expect(g.core(off).read("i:side")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
    const stored = {
      kind: "jsx",
      parent: { kind: "component", path: "src/app.tsx", name: "App" },
      placement: { kind: "last" },
    };
    expect(read(g.core(off), "i:grp").status.integrity).toBe("clean");
    expect(g.core(off).held()).toMatchObject({
      integrity: "clean",
      params: { withSide: false },
      parts: {
        main: { state: "present" },
        side: { state: "off", instance: "i:side", placement: stored },
      },
    });
    const on = apply(off, g.core(off).group({ params: { withSide: true } }));
    const side = read(g.core(on), "i:side");
    expect(side).toMatchObject({
      status: { integrity: "clean" },
      root: { name: "Side" },
      record: { fills: { label: literal("Tasks") } },
    });
    expect(side.record).not.toHaveProperty("overrides");
    expect(partStates(g.core(on))).toEqual({ main: "present", side: "present", zside: "off" });
    // Only a part this update turns on takes a placement.
    expect(
      g.core(on).group({
        params: { title: "X" },
        placements: { side: { kind: "module", path: "src/Side.tsx" } },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.placements.side" } },
        },
      ],
    });
    const renamed = off.map((file) => ({
      ...file,
      source: file.source
        .replace("function App(", "function Shell(")
        .replace("component: App", "component: Shell"),
    }));
    expect(g.core(renamed).group({ params: { withSide: true } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "side", reason: "unresolved" },
          },
        },
      ],
    });
    const shell = {
      kind: "jsx" as const,
      path: "src/app.tsx",
      parent: { kind: "component" as const, path: "src/app.tsx", name: "Shell" },
      placement: { kind: "first" as const },
    };
    const placed = apply(
      renamed,
      g.core(renamed).group({ params: { withSide: true }, placements: { side: shell } }),
    );
    expect(read(g.core(placed), "i:side").status.integrity).toBe("clean");
    expect(g.core(placed).held()).toMatchObject({
      parts: {
        side: {
          state: "present",
          instance: "i:side",
          placement: {
            kind: "jsx",
            parent: { kind: "component", path: "src/app.tsx", name: "Shell" },
            placement: { kind: "first" },
          },
        },
      },
    });
  });

  it("turns a part on at the end of its stored parent, after code added while it was off", () => {
    const g = groupUpdateFixture();
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    expect(off[0]!.source).toMatch(/<main>\s*<Board \/>\s*<\/main>/u);
    const footed = off.map((file) => ({
      ...file,
      source: file.source.replace(/(<Board \/>)(\s*)(<\/main>)/u, "$1$2<footer />$2$3"),
    }));
    const on = apply(footed, g.core(footed).group({ params: { withSide: true } }));
    expect(on[0]!.source).toMatch(/<main>\s*<Board \/>\s*<footer \/>\s*<Side \/>\s*<\/main>/u);
  });

  it("refuses KST_BLUEPRINT_PLACEMENT_INVALID for a supplied or stored placement into another part of the assembly", () => {
    const g = groupUpdateFixture();
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    const inGroup = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "side", reason: "in-assembly" },
          },
        },
      ],
    };
    const jsx = (name: string) => ({
      kind: "jsx" as const,
      path: "src/app.tsx",
      parent: { kind: "component" as const, path: "src/app.tsx", name },
      placement: { kind: "last" as const },
    });
    // Another part's root and one of its child members.
    expect(
      g.core(off).group({ params: { withSide: true }, placements: { side: jsx("Board") } }),
    ).toMatchObject(inGroup);
    expect(
      g.core(off).group({ params: { withSide: true }, placements: { side: jsx("BoardItems") } }),
    ).toMatchObject(inGroup);
    const board = read(g.core(off), "i:grp").members.find((member) => member.key === "root")!;
    expect(
      g.core(off).group({
        params: { withSide: true },
        placements: {
          side: {
            kind: "declaration",
            path: "src/app.tsx",
            export: "none",
            placement: {
              kind: "after",
              target: {
                kind: "declaration",
                scope: "module",
                path: "src/app.tsx",
                name: board.name,
              },
            },
          },
        },
      }),
    ).toMatchObject(inGroup);
    const stored = groupUpdateFixture(["main", "side"], {
      side: {
        kind: "jsx",
        parent: { kind: "component", path: "src/app.tsx", name: "Board" },
        placement: { kind: "last" },
      },
    });
    const storedOff = apply(
      stored.saved,
      stored.core(stored.saved).group({ params: { withSide: false } }),
    );
    expect(stored.core(storedOff).group({ params: { withSide: true } })).toMatchObject(inGroup);
    // Outside the assembly's parts it is placed.
    expect(
      stored
        .core(storedOff)
        .group({ params: { withSide: true }, placements: { side: jsx("App") } }),
    ).toMatchObject({ kind: "planned" });
  });

  it("refuses KST_BLUEPRINT_PLACEMENT_INVALID for a placement into a part created earlier in the same update", () => {
    const g = groupUpdateFixture();
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    const into = (name: string, path = "src/app.tsx") => ({
      kind: "jsx" as const,
      path,
      parent: { kind: "component" as const, path, name },
      placement: { kind: "last" as const },
    });
    // The side part, turned on in the same update, goes to its own module.
    expect(
      g.core(off).group({
        params: { withSide: true, withZside: true },
        placements: { zside: into("Side", "src/components/side.tsx") },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: { params: { blueprint: "Group", part: "zside", reason: "in-assembly" } },
        },
      ],
    });
    const both = apply(
      off,
      g
        .core(off)
        .group({ params: { withSide: true, withZside: true }, placements: { zside: into("App") } }),
    );
    expect(partStates(g.core(both))).toEqual({
      main: "present",
      side: "present",
      zside: "present",
    });
    expect(both[0]!.source).toMatch(/<Board \/>\s*<Side \/>\s*<Aside \/>/u);
  });

  it("refuses KST_BLUEPRINT_PLACEMENT_INVALID for an update placement of the wrong kind or an unknown part", () => {
    const g = groupUpdateFixture();
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    const invalid = (part: string) => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part, reason: "invalid" },
          },
        },
      ],
    });
    expect(
      g.core(off).group({
        params: { withSide: true },
        placements: { side: { kind: "route", path: "src/Side.tsx", export: "named" } },
      }),
    ).toMatchObject(invalid("side"));
    expect(
      g.core(off).group({
        params: { withSide: true },
        placements: { other: { kind: "module", path: "src/Side.tsx" } },
      }),
    ).toMatchObject(invalid("other"));
  });

  it("refuses KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE missing for a component part placed positionally, which stores no placement", () => {
    const g = groupUpdateFixture(["main", "side"], { side: null });
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    expect(g.core(off).held()).toMatchObject({
      parts: { side: { state: "off", instance: "i:side" } },
    });
    expect(g.core(off).group({ params: { withSide: true } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "side", reason: "missing" },
          },
        },
      ],
    });
    const on = apply(
      off,
      g.core(off).group({
        params: { withSide: true },
        placements: {
          side: {
            kind: "jsx",
            path: "src/app.tsx",
            parent: { kind: "component", path: "src/app.tsx", name: "App" },
            placement: { kind: "first" },
          },
        },
      }),
    );
    expect(read(g.core(on), "i:side").status.integrity).toBe("clean");
  });

  it("removes a component part's own new module on off, lists its sites as resets, and recreates it on on", () => {
    const g = groupUpdateFixture();
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    const module = { kind: "module" as const, path: "src/Side.tsx", export: "named" as const };
    const created = apply(
      off,
      g.core(off).group({ params: { withSide: true }, placements: { side: module } }),
    );
    // Mount it once by hand, so turning it off has a call site to remove.
    const mounted = created.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: `import { Side } from "./Side";\n${file.source.replace(/(<Board \/>)/u, "$1<Side />")}`,
          },
    );
    expect(read(g.core(mounted), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      root: { path: "src/Side.tsx" },
    });
    const twice = mounted.map((file) => ({
      ...file,
      source: file.source.replace("<Side />", "<Side /><Side />"),
    }));
    expect(g.core(twice).group({ params: { withSide: false } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            id: "fix-instance-callsite",
            params: { id: "i:side", count: 2, sites: ["src/app.tsx#App", "src/app.tsx#App"] },
          },
        },
      ],
    });
    const removal = g.core(mounted).group({ params: { withSide: false } });
    expect(removal).toMatchObject({ kind: "planned", removed: ["src/Side.tsx"] });
    if (removal.kind !== "planned") throw new Error(JSON.stringify(removal));
    // Its signal and its mount reset; nothing pairs them.
    expect(
      removal.sourceRelation!.catalogResets.previous.map((site) => [site.modulePath, site.kind]),
    ).toEqual([
      ["src/Side.tsx", "createSignal"],
      ["src/app.tsx", "component"],
    ]);
    expect(
      removal.sourceRelation!.catalogPairs.filter(
        (pair) => pair.previous.modulePath === "src/Side.tsx",
      ),
    ).toEqual([]);
    const removed = apply(mounted, removal);
    expect(removed.map((file) => file.path)).not.toContain("src/Side.tsx");
    expect(removed.find((file) => file.path === "src/app.tsx")!.source).not.toMatch(
      /<Side|from "\.\/Side"/u,
    );
    const again = g.core(removed).group({ params: { withSide: true } });
    expect(again).toMatchObject({
      kind: "planned",
      sourceRelation: {
        catalogResets: {
          previous: [],
          next: [{ modulePath: "src/Side.tsx", kind: "createSignal" }],
        },
      },
    });
  });

  it("stores where a page part turned on without a stored placement went, without its derived route path", () => {
    const g = groupUpdateFixture();
    // The same blueprint version with the off part `zside` as a page.
    const paged = JSON.parse(
      JSON.stringify(g.blueprint).replace('"zside":{"template":"Item"', '"zside":{"template":"Pg"'),
    ) as LibraryBlueprintRecordV1;
    expect(paged.parts.zside!.template).toBe("Pg");
    const on = apply(
      g.saved,
      g.core(g.saved, undefined, undefined, paged).group({ params: { withZside: true } }),
    );
    const zside = g.core(on, undefined, undefined, paged).held().parts.zside!;
    expect(zside).toEqual({
      state: "present",
      instance: expect.stringMatching(/^i:k/u),
      placement: { kind: "route", path: "src/Zside.tsx" },
    });
    expect(read(g.core(on, undefined, undefined, paged), zside.instance!)).toMatchObject({
      status: { integrity: "clean" },
      root: { path: "src/Zside.tsx", name: "Aside" },
    });
    expect(on.find((file) => file.path === "src/app.tsx")!.source).toMatch(
      /path: "\/zside",\s*component: Aside/u,
    );
  });
});

type GroupSources = Sources;
/** A part's members and its one mount deleted by hand, as an ordinary source edit would. */
function deleted(
  core: ReturnType<typeof createCatalogInstancesV1>,
  saved: GroupSources,
  id: string,
): GroupSources {
  const files = normalize(saved).files;
  const found = core.read(id);
  if (found.kind !== "read") throw new Error(JSON.stringify(found));
  const handles = found.instance.members.map((member) => {
    const statements = moduleStatements(files.find((file) => file.path === member.path)!.nf);
    const index = statements.findIndex((node) => declarationLocalNames(node)[0] === member.name);
    return {
      kind: "node" as const,
      path: member.path,
      id: statements[index]!.id,
      occurrence: [index],
    };
  });
  const mount = uniqueNfJsxReferenceV1({ files, target: handles[0]!, exclude: handles });
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files,
    operations: [
      ...(mount.kind === "unique" ? [{ kind: "jsx.remove" as const, target: mount.target }] : []),
      ...handles.map((target) => ({ kind: "declaration.remove" as const, target })),
    ],
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  return saved.map((file) => ({
    ...file,
    source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
  }));
}
/**
 * Accepted history newest first; like the adapter, a revision is normalized only when a module
 * has a marker naming the id whose record is missing or passes the search. `normalized` lists those
 * that were.
 */
function historyOn(
  normalizer: typeof normalize,
  revisions: readonly GroupSources[],
): CatalogHistoryPortV1 & { readonly normalized: GroupSources[] } {
  const normalized: GroupSources[] = [];
  return {
    normalized,
    find: async ({ id, record, holds }) => {
      for (const revision of revisions) {
        const digests = revision.flatMap((file) =>
          catalogRecordMarkersNamingV1(file.source, id).map((marker) => marker.digest),
        );
        const stored = readFixtureCatalogRecords(digests);
        if (
          digests.length === 0 ||
          !digests.some((digest) => !stored.has(digest) || record(stored.get(digest)!))
        )
          continue;
        normalized.push(revision);
        const files = normalizer(revision).files;
        if (holds(files)) return { kind: "found", files };
      }
      return { kind: "none" };
    },
  };
}

describe("assembly missing parts: skip and recreate", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const inApp = {
    kind: "jsx" as const,
    path: "src/app.tsx",
    parent: { kind: "component" as const, path: "src/app.tsx", name: "App" },
    placement: { kind: "last" as const },
  };
  const history = (...revisions: Sources[]) => historyOn(normalize, revisions);
  // A recreated part placed in App goes to its own module, `src/components/<kebab name>.tsx`.
  const moved = <T extends { readonly path: string }>(rows: readonly T[], path: string) =>
    rows.map((row) => ({ ...row, path }));
  const sourceAt = (files: Sources, path: string) =>
    files.find((file) => file.path === path)!.source;

  it("recreates a deleted part with its record, names and overrides", async () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const before = read(g.core(labelled), "i:side");
    const gone = deleted(g.core(labelled), labelled, "i:side");
    expect(g.core(gone).held().parts.side).toMatchObject({ state: "missing", instance: "i:side" });
    const past = history(gone, labelled, g.saved);
    const plan = await g.core(gone, undefined, past).recreate("side");
    // The assembly record still names the part's instance, but no root marker does.
    expect(gone.some((file) => /@template-instance i:side /u.test(file.source))).toBe(false);
    expect(past.normalized).toEqual([labelled]);
    const back = apply(gone, plan);
    const side = read(g.core(back), "i:side");
    expect(side).toMatchObject({
      status: { integrity: "clean" },
      root: { ...before.root, path: "src/components/side.tsx" },
      record: {
        fills: { label: literal("Hand") },
        overrides: { "root/label": { base: literal("Tasks"), value: literal("Hand") } },
        assembly: { id: "a:grp", part: "side" },
      },
    });
    expect(side.members).toEqual(moved(before.members, "src/components/side.tsx"));
    expect(back[0]!.source).toMatch(/<Board \/>\s*<Side \/>/u);
    expect(back[0]!.source).toContain('import { Side } from "./components/side";');
    // Turning the part off takes its module, its import and its use.
    const off = g.core(back).group({ params: { withSide: false } });
    expect(off).toMatchObject({ kind: "planned", removed: ["src/components/side.tsx"] });
    expect(apply(back, off)[0]!.source).not.toMatch(/Side/u);
    // The assembly record already listed the part as present, and no other part is touched.
    expect(g.core(back).held()).toEqual({
      ...g.core(gone).held(),
      parts: { ...g.core(gone).held().parts, side: g.core(labelled).held().parts.side },
    });
    expect(read(g.core(back), "i:grp").record).toEqual(read(g.core(gone), "i:grp").record);
    expect(partStates(g.core(back))).toEqual({ main: "present", side: "present", zside: "off" });
    // Its state sites are new: nothing pairs them.
    expect(plan).toMatchObject({
      kind: "planned",
      sourceRelation: {
        catalogPairs: [],
        catalogResets: { previous: [], next: [{ kind: "createSignal" }, { kind: "component" }] },
      },
    });
  });

  it("skips a missing part, leaves it out of assembly updates, and recreates it at the current parameters", async () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const gone = deleted(g.core(labelled), labelled, "i:side");
    const skipped = apply(gone, g.core(gone).group({ repair: { kind: "skip", part: "side" } }));
    expect(g.core(skipped).held()).toMatchObject({
      integrity: "clean",
      parts: { side: { state: "skipped", instance: "i:side" } },
    });
    const update = g.core(skipped).group({ params: { title: "Projects" } });
    expect(
      update.kind === "planned" &&
        update.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:grp"]);
    const titled = apply(skipped, update);
    expect(read(g.core(titled), "i:grp")).toMatchObject({
      record: { fills: { title: literal("Projects") } },
    });
    expect(g.core(titled).held()).toMatchObject({
      params: { title: "Projects" },
      parts: { side: { state: "skipped" } },
    });
    expect(titled[0]!.source).not.toMatch(/function Side/u);
    // Recreate plans the part as an assembly update would: its override's base moved with the title.
    const past = history(titled, skipped, gone, labelled, g.saved);
    expect(await g.core(titled, undefined, past).recreate("side")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "side", address: "root/label", options: ["keep", "take"] },
          },
        },
      ],
    });
    const taken = apply(
      titled,
      await g
        .core(titled, undefined, past)
        .recreate("side", { resolutions: { "side:root/label": "take" } }),
    );
    expect(read(g.core(taken), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { fills: { label: literal("Projects") } },
    });
    expect(read(g.core(taken), "i:side").record).not.toHaveProperty("overrides");
    expect(g.core(taken).held()).toMatchObject({
      integrity: "clean",
      parts: {
        side: {
          state: "present",
          instance: "i:side",
          placement: { kind: "jsx", parent: inApp.parent, placement: inApp.placement },
        },
      },
    });
    const kept = apply(
      titled,
      await g
        .core(titled, undefined, past)
        .recreate("side", { resolutions: { "side:root/label": "keep" } }),
    );
    expect(read(g.core(kept), "i:side").record).toMatchObject({
      fills: { label: literal("Hand") },
      overrides: { "root/label": { base: literal("Projects"), value: literal("Hand") } },
    });
  });

  it("writes only the assembly record on skip, so skip and recreate work after a part's pins left the library", async () => {
    const g = groupUpdateFixture();
    const gone = deleted(g.core(g.saved), g.saved, "i:side");
    const current = g.withItem((source) =>
      source.replace("createSignal<number>(0)", "createSignal<number>(1)"),
    );
    const main = read(g.core(gone, current), "i:grp");
    expect(main.status).toEqual({
      integrity: "clean",
      item: "version-unavailable",
      upgrade: "available",
    });
    const plan = g.core(gone, current).group({ repair: { kind: "skip", part: "side" } });
    // No part is filled or rewritten: no state site changes.
    expect(plan.kind === "planned" && plan.files.map((file) => file.path)).toEqual([
      "src/Group.assembly.ts",
    ]);
    expect(plan).toMatchObject({
      kind: "planned",
      sourceRelation: { catalogResets: { previous: [], next: [] } },
    });
    const skipped = apply(gone, plan);
    expect(skipped[0]!.source).toBe(gone[0]!.source);
    expect(read(g.core(skipped, current), "i:grp")).toEqual(main);
    expect(g.core(skipped, current).held()).toMatchObject({
      integrity: "clean",
      parts: { side: { state: "skipped" } },
    });
    // Recreating the skipped part writes the record again, and the part comes back upgraded.
    const back = apply(
      skipped,
      await g.core(skipped, current, history(skipped, gone, g.saved)).recreate("side"),
    );
    expect(read(g.core(back, current), "i:grp")).toEqual(main);
    expect(partStates(g.core(back, current)).side).toBe("present");
    expect(read(g.core(back, current), "i:side").status).toEqual({
      integrity: "clean",
      item: "resolved",
      upgrade: "none",
    });
    expect(read(g.core(back, current), "i:side").record.version).toBe(
      current("library:Item")!.version,
    );
    expect(declarationText(sourceAt(back, "src/components/side.tsx"), "Side")).toContain(
      "createSignal<number>(1)",
    );
  });

  it("restores a part that had diverged as it was, still diverged", async () => {
    const g = groupUpdateFixture();
    const edited = g.saved.map((file) => ({
      ...file,
      source: editDeclaration(
        file.source,
        "Side",
        "createSignal<number>(0)",
        "createSignal<number>(5)",
      ),
    }));
    const before = read(g.core(edited), "i:side");
    expect(before.status.integrity).toBe("diverged");
    const gone = deleted(g.core(edited), edited, "i:side");
    const back = apply(gone, await g.core(gone, undefined, history(gone, edited)).recreate("side"));
    const side = read(g.core(back), "i:side");
    expect(side).toMatchObject({
      status: { integrity: "diverged" },
      root: { ...before.root, path: "src/components/side.tsx" },
      members: moved(before.members, "src/components/side.tsx"),
    });
    expect(side.record).toEqual(before.record);
    expect(sourceAt(back, "src/components/side.tsx")).toContain("createSignal<number>(5)");
    expect(back[0]!.source).toMatch(/<Board \/>\s*<Side \/>/u);
  });

  it("restores a diverged page part at its route, in its surviving module, with its menu item", async () => {
    const authored = [
      {
        path: "src/app.tsx",
        source:
          'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; export function Landing() { return <h1>Landing</h1>; } ' +
          'const Router = createRouter({ routes: [{ path: "/", component: Landing }, { path: "/", component: Shell, children: [] }] }); ' +
          "export default function App() { return <Router>{(props) => props.children}</Router>; }",
      },
      {
        path: "src/Shell.tsx",
        source:
          'import { AppNav } from "karst/catalog"; function ShellNav() { return <AppNav title="App" items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />; } ' +
          "export function Shell(props: {children?: any}) { return <div><ShellNav /><main>{props.children}</main></div>; }",
      },
      {
        path: "src/item.tsx",
        source:
          'import { hole } from "karst/templates"; export function Item() { return <li>{hole<string>("label")}</li>; }',
      },
      {
        path: "src/pg.tsx",
        source:
          'import { createSignal } from "solid-js"; import { hole } from "karst/templates";\n/**\n * A page.\n * @page collection\n */\n' +
          'export function Pg() { const [n] = createSignal<number>(0); return <section>{n()}{hole<string>("label")}</section>; }',
      },
    ];
    // The layout's menu imports AppNav.
    const initial = normalizeNav(authored).files;
    const tables = [
      prepared("src/item.tsx", "Item", initial),
      prepared("src/pg.tsx", "Pg", initial),
    ];
    expect(tables[1]!.page).toEqual({ kind: "collection" });
    const tableOf = (name: string) => tables.find((table) => table.template.export === name);
    const itemOf = (table: TemplateSlotTable) => `library:${table.template.export}`;
    const resolveItem = (item: string) => {
      const table = tableOf(item.slice("library:".length));
      return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
    };
    const blueprint: LibraryBlueprintRecordV1 = {
      name: "Site",
      description: "An item and a page.",
      targets: ["project"],
      version: `v:${"2".repeat(32)}`,
      params: {},
      parts: {
        main: { template: "Item", fills: { label: { kind: "literal", value: "Main" } } },
        page: { template: "Pg", fills: { label: { kind: "literal", value: "P" } } },
      },
    };
    const parent = { kind: "route" as const, path: "src/app.tsx", fullPath: "/" };
    const record = catalogAssemblyRecordV1({
      id: "a:site",
      blueprint: { name: blueprint.name, version: blueprint.version },
      params: {},
      borrowed: {},
      parts: {
        main: { state: "present", instance: "i:site" },
        page: {
          state: "present",
          instance: "i:pg",
          placement: { kind: "route", path: "src/Page.tsx", parent },
        },
      },
    });
    let saved: Sources = authored;
    for (const [part, template, name, key] of [
      ["main", "Item", "Main", "site"],
      ["page", "Pg", "ThingsPage", "pg"],
    ] as const) {
      const files = normalizeNav(saved).files;
      const filled = fillTemplate(
        tableOf(template)!,
        { label: { kind: "literal", value: part } },
        { program: null, instanceKey: key, name, modules: files },
      );
      if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
      const path = part === "main" ? "src/app.tsx" : "src/Page.tsx";
      const marked = markCatalogInstanceFillV1(filled, {
        id: `i:${key}`,
        table: tableOf(template)!,
        files,
        path,
        itemOf,
        assembly: { id: "a:site", part },
      });
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: placeFilledTemplate(
          marked,
          part === "main"
            ? {
                kind: "jsx",
                path,
                parent: { kind: "component", path, name: "App" },
                placement: { kind: "last" },
              }
            : {
                kind: "route",
                path,
                export: "named",
                routePath: "things",
                parent: nfRouteParentsV1(files)[0]!.ref,
                link: { label: "Things" },
              },
        ),
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      saved = [
        ...saved.map((file) => ({
          ...file,
          source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
        })),
        ...outcome.changed
          .filter((row) => !saved.some((file) => file.path === row.path))
          .map((row) => ({ path: row.path, source: row.text })),
      ];
    }
    saved = [...saved, { path: "src/Site.assembly.ts", source: assemblyModule(record) }];
    const core = (sources: Sources, past?: CatalogHistoryPortV1) =>
      assemblyCore(
        createCatalogInstancesV1({
          program: null,
          files: normalizeNav(sources).files,
          resolveItem,
          itemOf,
          resolveBlueprint: (name) => (name === blueprint.name ? blueprint : undefined),
          ...(past === undefined ? {} : { history: past }),
        }),
        "a:site",
      );
    // The menu label is edited outside the assembly; the page part itself diverges.
    const edited = saved.map((file) => ({
      ...file,
      source: editDeclaration(
        file.source.replace('label: "Things"', 'label: "My things"'),
        "ThingsPage",
        "createSignal<number>(0)",
        "createSignal<number>(5)",
      ),
    }));
    const before = read(core(edited), "i:pg");
    expect(before.status.integrity).toBe("diverged");
    expect(edited.find((file) => file.path === "src/Shell.tsx")!.source).toContain(
      'label: "My things"',
    );
    // Deleting the page removes its route, its menu item and its declarations; its module stays.
    const files = normalizeNav(edited).files;
    const statements = moduleStatements(files.find((file) => file.path === "src/Page.tsx")!.nf);
    const index = statements.findIndex((node) => declarationLocalNames(node)[0] === "ThingsPage");
    const removed = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: [
        {
          kind: "route.remove",
          component: { kind: "component", path: "src/Page.tsx", name: "ThingsPage" },
        },
        {
          kind: "declaration.remove",
          target: {
            kind: "node",
            path: "src/Page.tsx",
            id: statements[index]!.id,
            occurrence: [index],
          },
        },
      ],
    });
    if (removed.kind !== "applied") throw new Error(JSON.stringify(removed));
    const gone = edited.map((file) => ({
      ...file,
      source: removed.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    expect(gone.find((file) => file.path === "src/Shell.tsx")!.source).not.toContain("My things");
    expect(gone.find((file) => file.path === "src/Page.tsx")!.source).not.toContain("ThingsPage");
    expect(core(gone).held().parts.page!.state).toBe("missing");
    const plan = await core(gone, historyOn(normalizeNav, [gone, edited])).recreate("page");
    expect(plan.kind === "planned" && plan.files.map((file) => file.path).sort()).toEqual([
      "src/Page.tsx",
      "src/Shell.tsx",
      "src/app.tsx",
    ]);
    const back = apply(gone, plan);
    const page = read(core(back), "i:pg");
    expect(page).toMatchObject({
      status: { integrity: "diverged" },
      root: before.root,
      members: before.members,
    });
    expect(page.record).toEqual(before.record);
    const text = (path: string) => back.find((file) => file.path === path)!.source;
    expect(declarationText(text("src/Page.tsx"), "ThingsPage")).toContain(
      "createSignal<number>(5)",
    );
    expect(text("src/app.tsx")).toMatch(/path: "things",\s*component: ThingsPage/u);
    expect(text("src/Shell.tsx")).toMatch(/label: "My things",\s*href: "\/things"/u);

    // History's menu item with an icon cannot be written back: the restore refuses rather than
    // drop the icon.
    const iconed = edited.map((file) =>
      file.path !== "src/Shell.tsx"
        ? file
        : {
            ...file,
            source:
              'import InboxIcon from "@lucide/solid/icons/inbox"; ' +
              file.source.replace(
                /(label: "My things",\s*href: "\/things")/u,
                "$1, icon: InboxIcon",
              ),
          },
    );
    expect(iconed.find((file) => file.path === "src/Shell.tsx")!.source).toContain(
      "icon: InboxIcon",
    );
    const iconedFiles = normalizeNav(iconed).files;
    const unlinked = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: iconedFiles,
      operations: [
        {
          kind: "route.remove",
          component: { kind: "component", path: "src/Page.tsx", name: "ThingsPage" },
        },
        {
          kind: "declaration.remove",
          target: {
            kind: "node",
            path: "src/Page.tsx",
            id: statements[index]!.id,
            occurrence: [index],
          },
        },
      ],
    });
    if (unlinked.kind !== "applied") throw new Error(JSON.stringify(unlinked));
    const iconGone = iconed.map((file) => ({
      ...file,
      source: unlinked.changed.find((row) => row.path === file.path)?.text ?? file.source,
    }));
    expect(iconGone.find((file) => file.path === "src/Shell.tsx")!.source).not.toContain(
      "InboxIcon",
    );
    expect(
      await core(iconGone, historyOn(normalizeNav, [iconGone, iconed])).recreate("page"),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message:
            "Assembly part page cannot be recreated: its menu item in accepted history is not a " +
            "plain label and href; skip it and fill the page again, or detach it",
        },
      ],
    });
  });

  it("recreates a missing part keyed main like any other, with no part left and another released meanwhile", async () => {
    const g = groupUpdateFixture();
    const both = apply(
      g.saved,
      g.core(g.saved).group({ params: { withZside: true }, placements: { zside: inApp } }),
    );
    const zside = g.core(both).held().parts.zside!.instance!;
    const before = read(g.core(both), "i:grp");
    const gone = deleted(g.core(both), both, "i:grp");
    expect(read(g.core(gone), zside).assembly).toEqual({ id: "a:grp", part: "zside" });
    expect(partStates(g.core(gone))).toEqual({
      main: "missing",
      side: "present",
      zside: "present",
    });
    const loose = apply(gone, g.core(gone).detachAssembly("a:grp", "side"));
    const past = history(loose, gone, both, g.saved);
    // Only a missing part is recreated.
    expect(await g.core(both, undefined, past).recreate("main")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.repair.part" } },
        },
      ],
    });
    const back = apply(
      loose,
      await g.core(loose, undefined, past).recreate("main", { placements: { main: inApp } }),
    );
    const main = read(g.core(back), "i:grp");
    expect(main).toMatchObject({
      status: { integrity: "clean" },
      root: { ...before.root, path: "src/components/board.tsx" },
      members: moved(before.members, "src/components/board.tsx"),
      record: { fills: before.record.fills, assembly: { id: "a:grp", part: "main" } },
    });
    // The supplied placement is stored for it, as for any other recreated part.
    expect(g.core(back).held()).toMatchObject({
      integrity: "clean",
      params: { withZside: true },
      parts: {
        main: {
          state: "present",
          instance: "i:grp",
          placement: { kind: "jsx", parent: inApp.parent, placement: inApp.placement },
        },
        side: { state: "detached", instance: "i:side" },
        zside: { state: "present", instance: zside },
      },
    });
    // With every part deleted the record still recreates each of them: no surviving part is needed.
    const empty = deleted(
      g.core(deleted(g.core(g.saved), g.saved, "i:grp")),
      deleted(g.core(g.saved), g.saved, "i:grp"),
      "i:side",
    );
    expect(g.core(empty).list()).toEqual({ kind: "listed", instances: [] });
    expect(partStates(g.core(empty))).toEqual({ main: "missing", side: "missing", zside: "off" });
    const mainBack = apply(
      empty,
      await g
        .core(empty, undefined, history(empty, g.saved))
        .recreate("main", { placements: { main: inApp } }),
    );
    const allBack = apply(
      mainBack,
      await g.core(mainBack, undefined, history(mainBack, empty, g.saved)).recreate("side"),
    );
    expect(partStates(g.core(allBack))).toEqual({ main: "present", side: "present", zside: "off" });
    for (const id of ["i:grp", "i:side"])
      expect(read(g.core(allBack), id)).toMatchObject({
        status: { integrity: "clean" },
        record: read(g.core(g.saved), id).record,
      });
  });

  it("refuses: KST_ASSEMBLY_PART_NOT_RECREATABLE without a holding revision or when the restored code no longer places; skip and recreate shapes", async () => {
    const g = groupUpdateFixture();
    const gone = deleted(g.core(g.saved), g.saved, "i:side");
    const unplaceable = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          repair: { id: "detach-assembly", params: { id: "a:grp", part: "side" } },
        },
      ],
    };
    expect(await g.core(gone, undefined, history(gone)).recreate("side")).toMatchObject(
      unplaceable,
    );
    // Its name is taken meanwhile.
    const taken = gone.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : { ...file, source: `${file.source}\nexport function Side() { return null; }\n` },
    );
    expect(await g.core(taken, undefined, history(taken, g.saved)).recreate("side")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message: expect.stringContaining("Side"),
          repair: { id: "detach-assembly", params: { id: "a:grp", part: "side" } },
        },
      ],
    });
    // A part restored as it was reads an import whose target is gone.
    const helped = [
      ...g.saved.map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : {
              ...file,
              source: `import { extra } from "./helper";\n${editDeclaration(file.source, "Side", "createSignal<number>(0)", "createSignal<number>(extra)")}`,
            },
      ),
      { path: "src/helper.ts", source: "export const extra = 2;\n" },
    ];
    expect(read(g.core(helped), "i:side").status.integrity).toBe("diverged");
    const unhelped = deleted(g.core(helped), helped, "i:side")
      .filter((file) => file.path !== "src/helper.ts")
      .map((file) => ({
        ...file,
        source: file.source.replace(/import \{ extra \} from "\.\/helper";\n/u, ""),
      }));
    expect(
      await g.core(unhelped, undefined, history(unhelped, helped)).recreate("side"),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message: expect.stringContaining("src/helper.ts is absent"),
          repair: { id: "detach-assembly" },
        },
      ],
    });
    // The first revision on the way that cannot be read refuses; no older revision is tried.
    const held = {
      kind: "unreadable" as const,
      revision: `apr2_b3:${"c".repeat(32)}`,
      diagnostics: [
        {
          code: "KST_AUTHORING_COORDINATION_FAILED",
          fault: "system" as const,
          message: "Accepted revision held",
          repair: { id: "report-system-fault", params: {} },
        },
      ],
    };
    expect(await g.core(gone, undefined, { find: async () => held }).recreate("side")).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          fault: "user",
          message: expect.stringContaining(`accepted revision ${held.revision} cannot be read`),
          repair: { id: "detach-assembly", params: { id: "a:grp", part: "side" } },
        },
        held.diagnostics[0],
      ],
    });
    // A part restored as it was reads a declaration of its old module, which must still be there unchanged.
    const based = g.saved.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: `const base = 2;\n${editDeclaration(file.source, "Side", "createSignal<number>(0)", "createSignal<number>(base)")}`,
          },
    );
    expect(read(g.core(based), "i:side").status.integrity).toBe("diverged");
    const baseGone = deleted(g.core(based), based, "i:side");
    expect(
      read(
        g.core(
          apply(
            baseGone,
            await g.core(baseGone, undefined, history(baseGone, based)).recreate("side"),
          ),
        ),
        "i:side",
      ).status.integrity,
    ).toBe("diverged");
    for (const helper of ["", "const base = 3;\n"]) {
      const changed = baseGone.map((file) => ({
        ...file,
        source: file.source.replace(/const base = 2;\n/u, helper),
      }));
      expect(
        await g.core(changed, undefined, history(changed, based)).recreate("side"),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
            message: expect.stringContaining(
              "it reads base, which src/app.tsx does not declare as accepted history does",
            ),
          },
        ],
      });
    }
    // A placement goes with the recreated part only, and must suit it.
    const past = history(gone, g.saved);
    expect(
      await g.core(gone, undefined, past).recreate("side", { placements: { zside: inApp } }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.placements.zside" } },
        },
      ],
    });
    expect(
      await g.core(gone, undefined, past).recreate("side", {
        placements: { side: { kind: "route", path: "src/Side.tsx", export: "named" } },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: { params: { part: "side", reason: "invalid" } },
        },
      ],
    });
    // Another part's edits do not stop the record being written: no part holds it.
    const diverged = gone.map((file) => ({
      ...file,
      source: editDeclaration(
        file.source,
        "Board",
        "createSignal<boolean>(true)",
        "createSignal<boolean>(false)",
      ),
    }));
    expect(read(g.core(diverged), "i:grp").status.integrity).toBe("diverged");
    expect(g.core(diverged).group({ repair: { kind: "skip", part: "side" } }).kind).toBe("planned");
    const restored = apply(
      diverged,
      await g.core(diverged, undefined, history(diverged, g.saved)).recreate("side"),
    );
    expect(read(g.core(restored), "i:side").status.integrity).toBe("clean");
    expect(read(g.core(restored), "i:grp").status.integrity).toBe("diverged");
    // Only a missing part is skipped, with nothing else, and through the assembly's own request.
    expect(g.core(g.saved).group({ repair: { kind: "skip", part: "side" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.repair.part" } },
        },
      ],
    });
    expect(
      g
        .core(gone)
        .query({ kind: "update", id: "i:grp", repair: { kind: "skip", part: "side" } } as never),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.repair" } },
        },
      ],
    });
    expect(
      g.core(gone).group({ repair: { kind: "skip", part: "side" }, resolutions: {} }),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
  });
});

describe("assembly upgrades", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  type Plan = ReturnType<Core["query"]>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const updated = (plan: Plan) =>
    plan.kind === "planned"
      ? plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : []))
      : plan;
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string, label: string) => ({
    key,
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const upgrade = { repair: { kind: "upgrade", versions: "current" } } as const;
  const inApp = {
    kind: "jsx" as const,
    path: "src/app.tsx",
    parent: { kind: "component" as const, path: "src/app.tsx", name: "App" },
    placement: { kind: "last" as const },
  };
  const V2 = `v:${"2".repeat(32)}`;
  /** The library's next version of the fixture's blueprint, edited as its JSON. */
  const version2 = (
    blueprint: LibraryBlueprintRecordV1,
    edit: (json: string) => string = (json) => json,
  ): LibraryBlueprintRecordV1 =>
    JSON.parse(edit(JSON.stringify({ ...blueprint, version: V2 }))) as LibraryBlueprintRecordV1;
  const toUpgrade = {
    kind: "refused",
    diagnostics: [
      {
        code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
        repair: { id: "upgrade-assembly", params: { id: "a:grp", versions: "current" } },
      },
    ],
  };

  it("refuses assembly updates KST_TEMPLATE_VERSION_UNAVAILABLE with the assembly upgrade after a blueprint version change, and detach once the blueprint is gone", () => {
    const g = groupUpdateFixture();
    const v2 = version2(g.blueprint);
    for (const params of [{ title: "Projects" }, { withSide: false }] as Readonly<
      Record<string, JsonValue>
    >[])
      expect(g.core(g.saved, undefined, undefined, v2).group({ params })).toMatchObject(toUpgrade);
    const detach = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
          repair: { id: "detach-assembly", params: { id: "a:grp" } },
        },
      ],
    };
    expect(
      g.core(g.saved, undefined, undefined, null).group({ params: { title: "Projects" } }),
    ).toMatchObject(detach);
    expect(g.core(g.saved, undefined, undefined, null).group(upgrade)).toMatchObject(detach);
    // An assembly upgrade takes params, placements and resolutions, not fills.
    expect(
      g.core(g.saved, undefined, undefined, v2).query({
        kind: "assembly-update",
        id: "a:grp",
        ...upgrade,
        fills: { title: literal("X") },
      } as never),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
  });

  it("repairs a part update refused KST_TEMPLATE_VERSION_UNAVAILABLE with the assembly upgrade it names", () => {
    const g = groupUpdateFixture();
    const v2 = version2(g.blueprint);
    const core = g.core(g.saved, undefined, undefined, v2);
    const refused = core.update("i:side", { fills: { label: literal("Hand") } });
    expect(refused).toMatchObject(toUpgrade);
    if (refused.kind !== "refused") throw new Error(JSON.stringify(refused));
    const { id, versions } = refused.diagnostics[0]!.repair.params as {
      id: string;
      versions: "current";
    };
    // The repair names the assembly: the upgrade is its own request, on its own id.
    expect(id).toBe("a:grp");
    const upgraded = apply(
      g.saved,
      core.query({ kind: "assembly-update", id, repair: { kind: "upgrade", versions } }),
    );
    const after = g.core(upgraded, undefined, undefined, v2);
    expect(read(after, "i:grp").status.integrity).toBe("clean");
    expect(after.held()).toMatchObject({
      integrity: "clean",
      upgrade: "none",
      blueprint: { name: "Group", version: V2 },
    });
    const edited = apply(
      upgraded,
      after.update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    expect(read(g.core(edited, undefined, undefined, v2), "i:side").record).toMatchObject({
      assembly: { id: "a:grp", part: "side" },
      overrides: { "root/label": { base: literal("Tasks"), value: literal("Hand") } },
    });
  });

  it("moves the blueprint and every template pin to current, keeps a non-conflicting override, and resets every part's state sites", () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const current = g.withItem((source) =>
      source.replace("createSignal<number>(0)", "createSignal<number>(1)"),
    );
    const v2 = version2(g.blueprint);
    const core = g.core(labelled, current, undefined, v2);
    expect(read(core, "i:grp").status.item).toBe("version-unavailable");
    const plan = core.group(upgrade);
    expect(updated(plan)).toEqual(["i:grp", "i:side"]);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    // An upgrade carries no state: nothing pairs; each part's List and Item signals and every mount reset (KST_CLIENT_STATE_RESET).
    const { catalogPairs, catalogResets } = plan.sourceRelation!;
    expect(catalogPairs).toEqual([]);
    for (const sites of [catalogResets.previous, catalogResets.next]) {
      expect(sites.filter((site) => site.kind === "createSignal")).toHaveLength(5);
      expect(sites.filter((site) => site.kind === "component")).toHaveLength(5);
    }
    const after = apply(labelled, plan);
    const next = g.core(after, current, undefined, v2);
    for (const id of ["i:grp", "i:side"])
      expect(read(next, id).status).toEqual({
        integrity: "clean",
        item: "resolved",
        upgrade: "none",
      });
    expect(core.held()).toMatchObject({
      upgrade: "available",
      blueprint: { version: g.blueprint.version },
    });
    expect(next.held()).toMatchObject({
      integrity: "clean",
      upgrade: "none",
      blueprint: { name: "Group", version: V2 },
      params: { title: "Tasks", withFooter: true, withSide: true, withZside: false },
    });
    expect(read(next, "i:side").record).toMatchObject({
      assembly: { id: "a:grp", part: "side" },
      version: current("library:Item")!.version,
      fills: { label: literal("Hand") },
      overrides: { "root/label": { base: literal("Tasks"), value: literal("Hand") } },
    });
    expect(declarationText(after[0]!.source, "Side")).toContain("createSignal<number>(1)");
  });

  it("adds a toggled child the new version introduces to an existing list, as CRUD gains its Open action", () => {
    const g = groupUpdateFixture();
    const edited = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: { kind: "child-list", items: [item("c:one", "First"), item("c:two", "Two")] },
        },
      }),
    );
    const v2 = version2(g.blueprint, (json) =>
      json.replace(
        '"items":[{"key":"c:one"',
        '"items":[{"key":"c:open","template":"Item","when":"withFooter","fills":{"label":{"kind":"literal","value":"Open"}}},{"key":"c:one"',
      ),
    );
    expect(JSON.stringify(v2)).toContain('"key":"c:open"');
    const plan = g.core(edited, undefined, undefined, v2).group(upgrade);
    const after = apply(edited, plan);
    const text = after.find((file) => file.path === "src/app.tsx")!.source;
    expect(text).toContain("Open");
    // The edit stays; the new child is the list's first item.
    expect(text).toContain("First");
    expect(text.indexOf("Open")).toBeLessThan(text.indexOf("First"));
    const next = read(g.core(after, undefined, undefined, v2), "i:grp");
    expect(next.status).toEqual({ integrity: "clean", item: "resolved", upgrade: "none" });
    expect(
      (next.record.fills.items as { items: { key?: string }[] }).items.map((row) => row.key),
    ).toEqual(["c:open", "c:one", "c:two"]);
  });

  it("refuses KST_ASSEMBLY_OVERRIDE_CONFLICT for an override the new version sets differently; keep and take resolve it", () => {
    const g = groupUpdateFixture();
    const first = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: { kind: "child-list", items: [item("c:one", "First"), item("c:two", "Two")] },
        },
      }),
    );
    expect(read(g.core(first), "i:grp").record.overrides).toEqual({
      "c:one/label": { base: literal("One"), value: literal("First") },
    });
    const v2 = version2(g.blueprint, (json) => json.replace('"value":"One"', '"value":"Uno"'));
    const core = g.core(first, undefined, undefined, v2);
    expect(core.group(upgrade)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "main", address: "c:one/label", options: ["keep", "take"] },
          },
        },
      ],
    });
    const kept = read(
      g.core(
        apply(first, core.group({ ...upgrade, resolutions: { "main:c:one/label": "keep" } })),
        undefined,
        undefined,
        v2,
      ),
      "i:grp",
    );
    expect(kept).toMatchObject({
      status: { integrity: "clean" },
      record: {
        assembly: { id: "a:grp", part: "main" },
        overrides: { "c:one/label": { base: literal("Uno"), value: literal("First") } },
      },
    });
    expect((kept.record.fills.items as { items: { fills: unknown }[] }).items[0]!.fills).toEqual({
      label: literal("First"),
    });
    const taken = read(
      g.core(
        apply(first, core.group({ ...upgrade, resolutions: { "main:c:one/label": "take" } })),
        undefined,
        undefined,
        v2,
      ),
      "i:grp",
    );
    expect(taken.record).not.toHaveProperty("overrides");
    expect((taken.record.fills.items as { items: { fills: unknown }[] }).items[0]!.fills).toEqual({
      label: literal("Uno"),
    });
  });

  it("adds a page part at its default route and a component part at its placement, removes a dropped part, and moves parameters", () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    // The next version drops `side` and `zside` with their toggles, adds the page `things` labelled by a new parameter and the component `extra`.
    const v2 = version2(g.blueprint, (json) => {
      const record = JSON.parse(json) as {
        params: Record<string, unknown>;
        parts: Record<string, unknown>;
      };
      const { side: _side, zside: _zside, ...parts } = record.parts;
      const { withSide: _withSide, withZside: _withZside, ...params } = record.params;
      return JSON.stringify({
        ...record,
        params: { ...params, heading: { kind: "text", default: "Things" } },
        parts: {
          ...parts,
          things: { template: "Pg", fills: { label: { kind: "literal", param: "heading" } } },
          extra: { template: "Item", fills: { label: { kind: "literal", value: "Extra" } } },
        },
      });
    });
    const core = g.core(labelled, undefined, undefined, v2);
    expect(core.group(upgrade)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "extra", reason: "missing" },
          },
        },
      ],
    });
    const plan = core.group({ ...upgrade, placements: { extra: inApp } });
    // The dropped part's record went with its code, and with it its override.
    expect(plan).toMatchObject({ kind: "planned", dropped: { side: ["root/label"] } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    // KST_CLIENT_STATE_RESET: nothing pairs; the removed part's sites are only previous, the added parts' only next.
    const { catalogPairs, catalogResets } = plan.sourceRelation!;
    expect(catalogPairs).toEqual([]);
    const signals = (sites: typeof catalogResets.next) =>
      sites.filter((site) => site.kind === "createSignal").map((site) => site.modulePath);
    expect(signals(catalogResets.previous)).toEqual(Array(5).fill("src/app.tsx"));
    // The added component part placed in App goes to its own module.
    expect(signals(catalogResets.next).sort()).toEqual([
      "src/Things.tsx",
      ...Array(4).fill("src/app.tsx"),
      "src/components/extra-page.tsx",
    ]);
    expect(catalogResets.previous.filter((site) => site.kind === "component")).toHaveLength(5);
    expect(catalogResets.next.filter((site) => site.kind === "component")).toHaveLength(5);
    const after = apply(labelled, plan);
    const next = g.core(after, undefined, undefined, v2);
    expect(read(next, "i:grp").status.integrity).toBe("clean");
    expect(partStates(next)).toEqual({ main: "present", things: "present", extra: "present" });
    const field = next.held() as { params: unknown; parts: Record<string, { instance: string }> };
    // Removed parameters are dropped; a new one takes its default.
    expect(field.params).toEqual({ title: "Tasks", withFooter: true, heading: "Things" });
    expect(Object.keys(field.parts).sort()).toEqual(["extra", "main", "things"]);
    // A derived route path is not stored: it is derived again when the page is placed again.
    expect(field.parts.things).toEqual({
      state: "present",
      instance: expect.stringMatching(/^i:k/u),
      placement: { kind: "route", path: "src/Things.tsx" },
    });
    expect(field.parts.extra).toEqual({
      state: "present",
      instance: expect.stringMatching(/^i:k/u),
      placement: { kind: "jsx", parent: inApp.parent, placement: inApp.placement },
    });
    expect(read(next, field.parts.things.instance)).toMatchObject({
      status: { integrity: "clean" },
      root: { path: "src/Things.tsx", name: "ThingsPage" },
      record: {
        item: "library:Pg",
        fills: { label: literal("Things") },
        assembly: { id: "a:grp", part: "things" },
      },
    });
    expect(read(next, field.parts.extra.instance).status.integrity).toBe("clean");
    const app = after.find((file) => file.path === "src/app.tsx")!.source;
    expect(app).not.toMatch(/function Side|<Side/u);
    expect(app).toMatch(/path: "\/things",\s*component: ThingsPage/u);
    expect(app).toMatch(/<Board \/>\s*<ExtraPage \/>/u);
    expect(g.core(after, undefined, undefined, v2).read("i:side")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
    // A placement for a part the new version does not have is refused.
    expect(core.group({ ...upgrade, placements: { extra: inApp, side: inApp } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: { params: { part: "side", reason: "invalid" } },
        },
      ],
    });
  });

  it("refuses a placement for a part the new version adds but its params leave off, naming the toggle", () => {
    const g = groupUpdateFixture();
    // The next version adds the component part `extra`, kept only with the new toggle `withExtra`.
    const v2 = version2(g.blueprint, (json) => {
      const record = JSON.parse(json) as {
        params: Record<string, unknown>;
        parts: Record<string, unknown>;
      };
      return JSON.stringify({
        ...record,
        params: { ...record.params, withExtra: { kind: "toggle", default: false } },
        parts: {
          ...record.parts,
          extra: {
            template: "Item",
            when: "withExtra",
            fills: { label: { kind: "literal", value: "Extra" } },
          },
        },
      });
    });
    const core = g.core(g.saved, undefined, undefined, v2);
    const refused = core.group({ ...upgrade, placements: { extra: inApp } });
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "extra", reason: "part-off", param: "withExtra" },
          },
        },
      ],
    });
    expect(
      (refused as { diagnostics: readonly { message: string }[] }).diagnostics[0]!.message,
    ).toBe(
      "Blueprint Group part extra is off, since its parameter withExtra is false, so changes.placements.extra places nothing. " +
        "To create part extra there, set changes.params.withExtra to true and send the write again; otherwise remove changes.placements.extra. " +
        'Check: the status is "saved" and the entry\'s assembly.parts lists every part you placed.',
    );
    // Without the placement the upgrade records the part off, with no placement.
    const after = apply(g.saved, core.group(upgrade));
    expect(g.core(after, undefined, undefined, v2).held().parts.extra).toEqual({ state: "off" });
    // Turned on, the part takes the placement.
    expect(
      core.group({ ...upgrade, params: { withExtra: true }, placements: { extra: inApp } }),
    ).toMatchObject({ kind: "planned" });
  });

  it("replaces a part whose root template the new version changes, keeping its instance id", () => {
    const g = groupUpdateFixture();
    const v2 = version2(g.blueprint, (json) =>
      json.replace('"side":{"template":"Item"', '"side":{"template":"Pg"'),
    );
    expect(v2.parts.side!.template).toBe("Pg");
    const after = apply(g.saved, g.core(g.saved, undefined, undefined, v2).group(upgrade));
    const next = g.core(after, undefined, undefined, v2);
    // The stored JSX placement does not suit a page, which goes to its default route.
    expect(read(next, "i:side")).toMatchObject({
      status: { integrity: "clean" },
      root: { path: "src/Side.tsx", name: "Side" },
      record: {
        item: "library:Pg",
        fills: { label: literal("Tasks") },
        assembly: { id: "a:grp", part: "side" },
      },
    });
    expect(next.held().parts.side).toEqual({
      state: "present",
      instance: "i:side",
      placement: { kind: "route", path: "src/Side.tsx" },
    });
    const app = after.find((file) => file.path === "src/app.tsx")!.source;
    expect(app).not.toContain("<Side />");
    expect(app).toMatch(/path: "\/side",\s*component: Side/u);
  });

  it("upgrades one template instance's own pins only, whichever part it is", () => {
    const g = groupUpdateFixture();
    const current = g.withItem((source) =>
      source.replace("createSignal<number>(0)", "createSignal<number>(1)"),
    );
    const core = g.core(g.saved, current);
    for (const [id, other] of [
      ["i:side", "i:grp"],
      ["i:grp", "i:side"],
    ] as const) {
      const plan = core.update(id, upgrade);
      expect(updated(plan)).toEqual([id]);
      const after = g.core(apply(g.saved, plan), current);
      expect(read(after, id)).toMatchObject({
        status: { integrity: "clean", item: "resolved", upgrade: "none" },
        record: { assembly: read(core, id).record.assembly },
      });
      expect(read(after, other)).toEqual(read(core, other));
      // The assembly's blueprint pin and parameters are not this request's.
      expect(after.held()).toEqual({ ...core.held(), upgrade: "available" });
    }
    expect(core.held().upgrade).toBe("available");
  });

  it("refuses an upgrade with a missing part KST_ASSEMBLY_PART_MISSING with skip; skip works without the pinned blueprint version, and recreate follows the upgrade", async () => {
    const g = groupUpdateFixture();
    const v2 = version2(g.blueprint);
    const gone = deleted(g.core(g.saved), g.saved, "i:side");
    expect(g.core(gone, undefined, undefined, v2).group(upgrade)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_MISSING",
          repair: { id: "skip-assembly-part", params: { id: "a:grp", part: "side" } },
        },
      ],
    });
    // Recreate would restore the part at the pinned version, which the library no longer has.
    expect(
      await g.core(gone, undefined, historyOn(normalize, [gone, g.saved]), v2).recreate("side"),
    ).toMatchObject(toUpgrade);
    // At the pinned version the part can be recreated before upgrading.
    expect(g.core(gone).group(upgrade)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_MISSING",
          repair: { id: "recreate-assembly-part", params: { id: "a:grp", part: "side" } },
        },
      ],
    });
    const skipped = apply(
      gone,
      g.core(gone, undefined, undefined, v2).group({ repair: { kind: "skip", part: "side" } }),
    );
    const upgraded = apply(skipped, g.core(skipped, undefined, undefined, v2).group(upgrade));
    expect(read(g.core(upgraded, undefined, undefined, v2), "i:grp").status.integrity).toBe(
      "clean",
    );
    expect(g.core(upgraded, undefined, undefined, v2).held()).toMatchObject({
      blueprint: { version: V2 },
      parts: { side: { state: "skipped", instance: "i:side" } },
    });
    const past = historyOn(normalize, [upgraded, skipped, gone, g.saved]);
    const back = apply(upgraded, await g.core(upgraded, undefined, past, v2).recreate("side"));
    expect(read(g.core(back, undefined, undefined, v2), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { assembly: { id: "a:grp", part: "side" } },
    });
    expect(partStates(g.core(back, undefined, undefined, v2)).side).toBe("present");
  });

  it("keeps a replaced part's override on a surviving slot, and offers only take for one on a slot its new template lacks", () => {
    const g = groupUpdateFixture();
    const labelled = apply(
      g.saved,
      g.core(g.saved).update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    const override = { "root/label": { base: literal("Tasks"), value: literal("Hand") } };
    const toPage = version2(g.blueprint, (json) =>
      json.replace('"side":{"template":"Item"', '"side":{"template":"Pg"'),
    );
    const paged = g.core(
      apply(labelled, g.core(labelled, undefined, undefined, toPage).group(upgrade)),
      undefined,
      undefined,
      toPage,
    );
    expect(read(paged, "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { item: "library:Pg", fills: { label: literal("Hand") }, overrides: override },
    });
    const toList = version2(g.blueprint, (json) =>
      json.replace(
        '"side":{"template":"Item","when":"withSide","fills":{"label":{"kind":"literal","param":"title"}}}',
        '"side":{"template":"List","when":"withSide","fills":{"title":{"kind":"literal","param":"title"},"items":{"kind":"child-list","items":[{"key":"c:solo","template":"Item","fills":{"label":{"kind":"literal","value":"Solo"}}}]}}}',
      ),
    );
    expect(toList.parts.side!.template).toBe("List");
    const core = g.core(labelled, undefined, undefined, toList);
    const vanished = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "side", address: "root/label", options: ["take"] } },
        },
      ],
    };
    expect(core.group(upgrade)).toMatchObject(vanished);
    expect(core.group({ ...upgrade, resolutions: { "side:root/label": "keep" } })).toMatchObject(
      vanished,
    );
    const taken = g.core(
      apply(labelled, core.group({ ...upgrade, resolutions: { "side:root/label": "take" } })),
      undefined,
      undefined,
      toList,
    );
    expect(read(taken, "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { item: "library:List", fills: { title: literal("Tasks") } },
    });
    expect(read(taken, "i:side").record).not.toHaveProperty("overrides");
  });

  it("restores a part that had diverged into the upgraded assembly, still diverged, until replace", async () => {
    const g = groupUpdateFixture();
    const v2 = version2(g.blueprint);
    const edited = g.saved.map((file) => ({
      ...file,
      source: editDeclaration(
        file.source,
        "Side",
        "createSignal<number>(0)",
        "createSignal<number>(5)",
      ),
    }));
    const before = read(g.core(edited), "i:side");
    expect(before.status.integrity).toBe("diverged");
    const gone = deleted(g.core(edited), edited, "i:side");
    const skipped = apply(
      gone,
      g.core(gone, undefined, undefined, v2).group({ repair: { kind: "skip", part: "side" } }),
    );
    const upgraded = apply(skipped, g.core(skipped, undefined, undefined, v2).group(upgrade));
    const back = apply(
      upgraded,
      await g
        .core(upgraded, undefined, historyOn(normalize, [upgraded, skipped, gone, edited]), v2)
        .recreate("side"),
    );
    const core = g.core(back, undefined, undefined, v2);
    // The blueprint version is the record's alone; the old seal keeps the part diverged.
    expect(read(core, "i:side")).toMatchObject({
      status: { integrity: "diverged" },
      record: { seal: before.record.seal, assembly: { id: "a:grp", part: "side" } },
    });
    expect(core.held().blueprint.version).toBe(V2);
    expect(
      declarationText(back.find((file) => file.path === "src/components/side.tsx")!.source, "Side"),
    ).toContain("createSignal<number>(5)");
    // An assembly update that reaches it merges with its hand edit, which stays.
    const titled = apply(back, core.group({ params: { title: "Projects" } }));
    expect(read(g.core(titled, undefined, undefined, v2), "i:side").status.integrity).toBe(
      "diverged",
    );
    expect(
      declarationText(
        titled.find((file) => file.path === "src/components/side.tsx")!.source,
        "Side",
      ),
    ).toContain("createSignal<number>(5)");
    const replaced = apply(
      back,
      core.update("i:side", { repair: { kind: "replace", discardEdits: true } }),
    );
    expect(read(g.core(replaced, undefined, undefined, v2), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { assembly: { id: "a:grp", part: "side" } },
    });
  });

  it("detaches a dropped collection part and keeps its detached row through later assembly updates", () => {
    const g = groupUpdateFixture(undefined, { store: true });
    expect(read(g.core(g.saved), "i:store")).toMatchObject({
      status: { integrity: "clean" },
      root: { path: "src/notes.ts" },
      record: { assembly: { id: "a:grp", part: "store" } },
    });
    const v2 = version2(g.blueprint, (json) => {
      const record = JSON.parse(json) as { parts: Record<string, unknown> };
      const { store: _store, ...parts } = record.parts;
      return JSON.stringify({ ...record, parts });
    });
    const upgraded = apply(g.saved, g.core(g.saved, undefined, undefined, v2).group(upgrade));
    const next = g.core(upgraded, undefined, undefined, v2);
    const store = read(next, "i:store");
    expect(store.status.integrity).toBe("clean");
    expect(store.record).not.toHaveProperty("assembly");
    const row = {
      state: "detached",
      instance: "i:store",
      placement: { kind: "module", path: "src/notes.ts" },
    };
    expect(next.held().parts.store).toEqual(row);
    expect(upgraded.find((file) => file.path === "src/notes.ts")!.source).toContain("NotesStore");
    // The blueprint lacks the key, but a detached row is the assembly's history and stays.
    const titled = g.core(
      apply(upgraded, next.group({ params: { title: "Projects" } })),
      undefined,
      undefined,
      v2,
    );
    expect(read(titled, "i:grp")).toMatchObject({
      record: { fills: { title: literal("Projects") } },
    });
    expect(titled.held().parts.store).toEqual(row);
  });

  it("refuses KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE for a stored placement that no longer suits a part whose template the new version changes", async () => {
    const g = groupUpdateFixture();
    const toPage = version2(g.blueprint, (json) =>
      json.replace('"side":{"template":"Item"', '"side":{"template":"Pg"'),
    );
    const wrongKind = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
          repair: {
            id: "fix-assembly-placement",
            params: { blueprint: "Group", part: "side", reason: "unresolved" },
          },
        },
      ],
    };
    // An off part keeps its stored JSX placement through the upgrade; turning the page on needs a route.
    const off = apply(g.saved, g.core(g.saved).group({ params: { withSide: false } }));
    const offUpgraded = apply(off, g.core(off, undefined, undefined, toPage).group(upgrade));
    const core = g.core(offUpgraded, undefined, undefined, toPage);
    expect(core.group({ params: { withSide: true } })).toMatchObject(wrongKind);
    const on = apply(
      offUpgraded,
      core.group({
        params: { withSide: true },
        placements: { side: { kind: "route", path: "src/Side.tsx", export: "named" } },
      }),
    );
    expect(read(g.core(on, undefined, undefined, toPage), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { item: "library:Pg" },
    });
    // A skipped part recreated after the upgrade is placed the same way.
    const gone = deleted(g.core(g.saved), g.saved, "i:side");
    const skipped = apply(
      gone,
      g.core(gone, undefined, undefined, toPage).group({ repair: { kind: "skip", part: "side" } }),
    );
    const upgraded = apply(skipped, g.core(skipped, undefined, undefined, toPage).group(upgrade));
    expect(
      await g
        .core(upgraded, undefined, historyOn(normalize, [upgraded, skipped, gone, g.saved]), toPage)
        .recreate("side"),
    ).toMatchObject(wrongKind);
  });
});

/** A `param.fields` value from a field object, in its key order. */
const fieldList = (fields: Readonly<Record<string, JsonValue>>) =>
  Object.entries(fields).map(([name, declaration]) => ({
    name,
    ...(declaration as Readonly<Record<string, JsonValue>>),
  }));

/**
 * The assembly `a:nb`, recorded in `src/Notebook.assembly.ts`, with a page-like part `main` and a
 * collection part fed by `collection` and `fields`: the collection part
 * `present` (created with the assembly), or `borrowed` over a hand-written collection module. With `columns`, the part `main` also has a
 * `columns` slot filled from `columnsOf(fields, titleField)` (`computed`) or by a fixed literal
 * (`literal`, a version before the library computed it).
 * `titled`: `titleField` also fills the collection part's `title`, as CRUD's does.
 */
function buildCollectionGroupFixture(
  store: "present" | "borrowed",
  columns?: "computed" | "literal",
  initial: Readonly<Record<string, JsonValue>> = { title: { type: "text", required: true } },
  titled = false,
) {
  const head =
    columns === undefined
      ? 'export function Head() { return <h1>{hole<string>("title")}</h1>; }'
      : 'export function Head() { const columns = hole<readonly { readonly key: string; readonly header: string }[]>("columns"); ' +
        'return <h1 title={columns.map((column) => column.header).join(", ")}>{hole<string>("title")}</h1>; }';
  const authored = [
    { path: "src/app.tsx", source: "export default function App() { return <main />; }" },
    { path: "src/head.tsx", source: `import { hole } from "karst/templates"; ${head}` },
    ...(store === "present"
      ? []
      : [
          {
            path: "src/notes.ts",
            source:
              'import { collection } from "karst/db";\nexport const Notes = collection("notes", { title: { type: "text" }, extra: { type: "number" } });\n',
          },
        ]),
  ];
  const files = normalize(authored).files;
  const tables = [
    prepared("src/head.tsx", "Head", files),
    libraryTemplateRecords().find((record) => record.export === "Collection")!
      .table as TemplateSlotTable,
  ];
  const tableOf = (name: string) => tables.find((table) => table.template.export === name);
  const itemOf = (table: TemplateSlotTable) => `library:${table.template.export}`;
  const resolveItem = (item: string) => {
    const table = item.startsWith("library:") ? tableOf(item.slice(8)) : undefined;
    return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
  };
  const blueprint: LibraryBlueprintRecordV1 = {
    name: "Notebook",
    description: "A heading over a collection.",
    targets: ["project"],
    version: `v:${"3".repeat(32)}`,
    params: {
      heading: { kind: "text", default: "Notes" },
      collection: { kind: "collection", default: "notes" },
      fields: { kind: "fields", default: fieldList(initial) as never },
      ...(columns === undefined && !titled
        ? {}
        : { titleField: { kind: "field", of: "collection" } }),
    },
    parts: {
      main: {
        template: "Head",
        fills: {
          title: { kind: "literal", param: "heading" },
          ...(columns === "computed"
            ? {
                columns: {
                  kind: "literal",
                  compute: "columns-of",
                  params: ["fields", "titleField"],
                },
              }
            : columns === "literal"
              ? { columns: { kind: "literal", value: [{ key: "title", header: "title" }] } }
              : {}),
        },
      },
      store: {
        template: "Collection",
        fills: {
          name: { kind: "literal", param: "collection" },
          fields: { kind: "literal", param: "fields" },
          ...(titled ? { title: { kind: "literal", param: "titleField" } } : {}),
        },
      },
    },
  };
  const expansion = expandBlueprintV1(
    blueprint,
    columns === undefined && !titled ? {} : { titleField: "title" },
    tableOf,
    files,
  );
  if (!expansion.ok) throw new Error(JSON.stringify(expansion));
  const record = catalogAssemblyRecordV1({
    id: "a:nb",
    blueprint: { name: blueprint.name, version: blueprint.version },
    params: expansion.params,
    borrowed: store === "borrowed" ? { store: "notes" } : {},
    parts: {
      main: { state: "present", instance: "i:nb" },
      store:
        store === "borrowed"
          ? { state: "borrowed" }
          : {
              state: "present",
              instance: "i:store",
              placement: { kind: "module", path: "src/notes.ts" },
            },
    },
  });
  let saved: Sources = authored;
  for (const raw of expansion.parts) {
    if (raw.part === "store" && store === "borrowed") continue;
    const main = raw.part === "main";
    const current = normalize(saved).files;
    const filled = fillTemplate(
      tableOf(raw.template)!,
      raw.fills as Record<string, TemplateFillValue>,
      {
        program: null,
        instanceKey: main ? "nb" : "store",
        name: main ? "NotesHead" : "Notes",
        modules: current,
      },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const path = main ? "src/app.tsx" : "src/notes.ts";
    const marked = markCatalogInstanceFillV1(filled, {
      id: main ? "i:nb" : "i:store",
      table: tableOf(raw.template)!,
      files: current,
      path,
      itemOf,
      assembly: { id: "a:nb", part: raw.part },
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: current,
      operations: placeFilledTemplate(
        marked,
        main
          ? {
              kind: "jsx",
              path,
              parent: { kind: "component", path, name: "App" },
              placement: { kind: "last" },
            }
          : { kind: "module", path, export: "named" },
      ),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    saved = [
      ...saved.map((file) => ({
        ...file,
        source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
      })),
      ...outcome.changed
        .filter((row) => !saved.some((file) => file.path === row.path))
        .map((row) => ({ path: row.path, source: row.text })),
    ];
  }
  saved = [...saved, { path: "src/Notebook.assembly.ts", source: assemblyModule(record) }];
  /** `library` is the library's current version of the blueprint (another one makes an assembly upgrade available). */
  const core = (sources: Sources, library: LibraryBlueprintRecordV1 = blueprint) =>
    assemblyCore(
      createCatalogInstancesV1({
        program: null,
        files: normalize(sources).files,
        resolveItem,
        itemOf,
        resolveBlueprint: (name) => (name === blueprint.name ? library : undefined),
      }),
      "a:nb",
    );
  return { saved, core, initial, blueprint };
}
function collectionGroupFixture(...args: Parameters<typeof buildCollectionGroupFixture>) {
  return memoized(buildCollectionGroupFixture, args);
}

describe("assembly collection parts", () => {
  const apply = applyPlan;
  const collectionRefusal = (id: string, reason: string, part?: string) => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
        repair: {
          id: "fix-instance-collection",
          params: { id, reason, ...(part === undefined ? {} : { part }) },
        },
      },
    ],
  });

  it("leaves a borrowed collection untouched by an assembly update and refuses changing its collection or fields", () => {
    const g = collectionGroupFixture("borrowed");
    const core = g.core(g.saved);
    expect(core.held()).toMatchObject({
      parts: { main: { state: "present", instance: "i:nb" }, store: { state: "borrowed" } },
      borrowed: { store: "notes" },
    });
    const plan = core.group({ params: { heading: "Journal" } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:nb"]);
    expect(plan.files.map((file) => file.path).sort()).toEqual([
      "src/Notebook.assembly.ts",
      "src/app.tsx",
    ]);
    const after = g.core(apply(g.saved, plan));
    expect(after.read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(after.held()).toMatchObject({
      integrity: "clean",
      params: { heading: "Journal" },
      parts: { store: { state: "borrowed" } },
      borrowed: { store: "notes" },
    });
    expect(
      core.group({ params: { fields: fieldList({ ...g.initial, body: { type: "text" } }) } }),
    ).toMatchObject(collectionRefusal("a:nb", "borrowed-fields", "store"));
    expect(core.group({ params: { collection: "journal" } })).toMatchObject(
      collectionRefusal("a:nb", "collection-parameter", "store"),
    );
  });

  it("adds an optional field to a created collection part and refuses removing a field or changing its collection", () => {
    const g = collectionGroupFixture("present");
    const core = g.core(g.saved);
    const plan = core.group({
      params: { fields: fieldList({ ...g.initial, body: { type: "text" } }) },
    });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    // Only the collection part reads `fields` here; the heading is not rewritten, since no part holds the parameters.
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:store"]);
    expect(plan.files.map((file) => file.path).sort()).toEqual([
      "src/Notebook.assembly.ts",
      "src/notes.ts",
    ]);
    const after = apply(g.saved, plan);
    expect(after.find((file) => file.path === "src/notes.ts")!.source).toMatch(
      /"?body"?: \{\s*"?type"?: "text"/u,
    );
    expect(g.core(after).read("i:store")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: {
          fills: { fields: { kind: "literal", value: { ...g.initial, body: { type: "text" } } } },
        },
      },
    });
    // Removing a field, or making the assembly's collection another one, refuses.
    expect(g.core(after).group({ params: { fields: fieldList(g.initial) } })).toMatchObject(
      collectionRefusal("i:store", "additions-only"),
    );
    expect(core.group({ params: { fields: fieldList({ body: { type: "text" } }) } })).toMatchObject(
      collectionRefusal("i:store", "additions-only"),
    );
    expect(core.group({ params: { collection: "journal" } })).toMatchObject(
      collectionRefusal("a:nb", "collection-parameter", "store"),
    );
  });

  it("adds a required field with a default to a created collection part and refuses a required field without one or a required relationship", () => {
    const g = collectionGroupFixture("present");
    const core = g.core(g.saved);
    const fields = {
      ...g.initial,
      status: { type: "enum", values: ["open", "done"], required: true, default: "open" },
      due: { type: "date", required: true, default: 0 },
    };
    const plan = core.group({ params: { fields: fieldList(fields) } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:store"]);
    const after = apply(g.saved, plan);
    expect(after.find((file) => file.path === "src/notes.ts")!.source).toContain(
      'status: { type: "enum", values: ["open", "done"], required: true, default: "open" }, due: { type: "date", required: true, default: 0 }',
    );
    expect(g.core(after).read("i:store")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { fields: { kind: "literal", value: fields } } },
      },
    });
    expect(g.core(after).held()).toMatchObject({
      integrity: "clean",
      params: { fields: fieldList(fields) },
    });
    expect(
      core.group({
        params: { fields: fieldList({ ...g.initial, body: { type: "text", required: true } }) },
      }),
    ).toMatchObject(collectionRefusal("i:store", "additions-only"));
    expect(
      core.group({
        params: {
          fields: fieldList({
            ...g.initial,
            parent: { type: "relationship", collection: "notes", required: true },
          }),
        },
      }),
    ).toMatchObject(collectionRefusal("i:store", "additions-only"));
  });

  // Sweep10 default.plant-stock: an assembly.update made potLitres required and dropped potSize, and
  // the refusal spoke of enum values and named no field.
  describe("an additions-only refusal names each field that is not added", () => {
    const initial = {
      title: { type: "text", required: true },
      size: { type: "text" },
      litres: { type: "number" },
      status: { type: "enum", values: ["open", "done"] },
    };
    const refusal = (fields: Readonly<Record<string, JsonValue>>) => {
      const g = collectionGroupFixture("present", undefined, initial);
      const result = g.core(g.saved).group({ params: { fields: fieldList(fields) } });
      expect(result).toMatchObject(collectionRefusal("i:store", "additions-only"));
      return (result as { diagnostics: readonly { message: string }[] }).diagnostics[0]!.message;
    };
    const header =
      "An update may only add fields to collection notes, each optional or with a default:";
    const { size: _size, ...withoutSize } = initial;

    it("a removed field and one made required, as plant-stock sent them; no enum sentence", () => {
      expect(refusal({ ...withoutSize, litres: { type: "number", required: true } })).toBe(
        [
          header,
          "- size: removed. Send the update with it, then remove it by editing the collection's declaration in source.",
          "- litres: made required. Keep it optional in this update; to require it, fill each row with data_update, then edit the declaration in source to set required: true.",
        ].join("\n"),
      );
    });

    it("a changed type points to a new field and data_update", () => {
      expect(refusal({ ...initial, size: { type: "number" } })).toBe(
        [
          header,
          "- size: type changed from text to number. Keep it as recorded; for number values, add a new optional field and copy each value into it with data_update.",
        ].join("\n"),
      );
    });

    it("an enum made multiple points to the field add whose refusal prints the steps (design D1)", () => {
      expect(
        refusal({ ...initial, status: { type: "enum", values: ["open", "done"], multiple: true } }),
      ).toBe(
        [
          header,
          "- status: made a multiple enum; it is declared a single enum, and a stored value keeps its form. Keep it as recorded; a collection.field.add of status with its values and multiple: true prints the steps that move its values to a new field.",
        ].join("\n"),
      );
    });

    it("an enum losing many values names eight of them and counts the rest, inside its line", () => {
      const values = Array.from({ length: 30 }, (_, index) => `value${String(index)}`);
      const g = collectionGroupFixture("present", undefined, {
        ...initial,
        status: { type: "enum", values },
      });
      const result = g.core(g.saved).group({
        params: {
          fields: fieldList({ ...initial, status: { type: "enum", values: ["value0"] } }),
        },
      });
      const { message } = (result as { diagnostics: readonly { message: string }[] })
        .diagnostics[0]!;
      const listed = values.slice(1, 9).map((value) => JSON.stringify(value));
      expect(message).toBe(
        [
          header,
          `- status: enum values ${listed.join(", ")}, … and 21 more removed. To rename or remove enum values, send a collection.field.add of status with rename or remove.`,
        ].join("\n"),
      );
    });

    it("a removed enum value keeps the collection.field.add sentence", () => {
      expect(refusal({ ...initial, status: { type: "enum", values: ["open"] } })).toBe(
        [
          header,
          '- status: enum value "done" removed. To rename or remove enum values, send a collection.field.add of status with rename or remove.',
        ].join("\n"),
      );
    });

    it("a made-optional field, a changed default and a new required field without a default", () => {
      expect(
        refusal({
          ...initial,
          title: { type: "text" },
          litres: { type: "number", default: 1 },
          due: { type: "date", required: true },
        }),
      ).toBe(
        [
          header,
          "- title: made optional. Keep it required in this update; to make it optional, edit the declaration in source.",
          "- litres: default changed. Keep its default in this update; to change it, edit the declaration in source.",
          "- due: added as required without a default. Add it optional, or give it a default.",
        ].join("\n"),
      );
    });

    it("a new required relationship", () => {
      expect(
        refusal({
          ...initial,
          parent: { type: "relationship", collection: "notes", required: true },
        }),
      ).toBe([header, "- parent: added as a required relationship. Add it optional."].join("\n"));
    });

    it("lists the changes that fit a diagnostic message and counts the rest", () => {
      const many = Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [`field${String(index)}`, { type: "text" }]),
      );
      const g = collectionGroupFixture("present", undefined, { ...initial, ...many });
      const result = g.core(g.saved).group({ params: { fields: fieldList(initial) } });
      const { message } = (result as { diagnostics: readonly { message: string }[] })
        .diagnostics[0]!;
      expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(512);
      const lines = message.split("\n");
      expect(lines[0]).toBe(header);
      expect(lines[1]).toBe(
        "- field0: removed. Send the update with it, then remove it by editing the collection's declaration in source.",
      );
      expect(lines.at(-1)).toBe(`- and ${String(9 - (lines.length - 2))} more.`);
    });
  });

  const upgrade = { kind: "upgrade", versions: "current" } as const;
  /** The blueprint at a new version, its store part as `store` gives it. */
  const version2 = (
    blueprint: LibraryBlueprintRecordV1,
    store?: LibraryBlueprintRecordV1["parts"][string],
  ): LibraryBlueprintRecordV1 => ({
    ...blueprint,
    version: `v:${"5".repeat(32)}`,
    ...(store === undefined
      ? {}
      : {
          params: { heading: blueprint.params.heading!, collection: blueprint.params.collection! },
          parts: { ...blueprint.parts, store },
        }),
  });

  it("refuses changing the collection parameter in an assembly upgrade, for a created and a borrowed part", () => {
    for (const state of ["present", "borrowed"] as const) {
      const g = collectionGroupFixture(state);
      expect(
        g
          .core(g.saved, version2(g.blueprint))
          .group({ repair: upgrade, params: { collection: "journal" } }),
      ).toMatchObject(collectionRefusal("a:nb", "collection-parameter", "store"));
    }
  });

  it("checks a borrowed part again in an assembly upgrade against the collection the source declares", () => {
    const g = collectionGroupFixture("borrowed");
    const borrowRefusal = (fields: readonly string[]) => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
          repair: {
            id: "fix-blueprint-collection",
            params: { blueprint: "Notebook", part: "store", fields },
          },
        },
      ],
    });
    // Still fitting: the upgrade moves the assembly's version and keeps the part borrowed.
    const fits = version2(g.blueprint);
    const upgraded = apply(g.saved, g.core(g.saved, fits).group({ repair: upgrade }));
    expect(g.core(upgraded, fits).read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(g.core(upgraded, fits).held()).toMatchObject({
      blueprint: { version: fits.version },
      parts: { store: { state: "borrowed" } },
      borrowed: { store: "notes" },
    });
    expect(upgraded.find((file) => file.path === "src/notes.ts")!.source).toBe(
      g.saved.find((file) => file.path === "src/notes.ts")!.source,
    );
    // The new version declares a field the collection lacks.
    const body = version2(g.blueprint, {
      template: "Collection",
      fills: {
        name: { kind: "literal", param: "collection" },
        fields: { kind: "literal", value: { ...g.initial, body: { type: "text" } } },
      },
    });
    const unfit = g.core(g.saved, body).group({ repair: upgrade });
    expect(unfit).toMatchObject(borrowRefusal(["body"]));
    // An upgrade changes neither the collection nor the fields parameter: the collection is changed by hand.
    expect((unfit as { diagnostics: readonly { message: string }[] }).diagnostics[0]!.message).toBe(
      "Blueprint Notebook part store cannot use the existing collection notes. " +
        "The new version's part declares the field body, and the collection notes has no field body. " +
        "To upgrade, first change the fields of notes by hand so they fit, then send the request again.",
    );
    // The new version's part is no longer a collection.
    const head = version2(g.blueprint, {
      template: "Head",
      fills: { title: { kind: "literal", param: "collection" } },
    });
    expect(g.core(g.saved, head).group({ repair: upgrade })).toMatchObject(borrowRefusal([]));
  });
});

describe("computed blueprint columns", () => {
  const apply = applyPlan;
  const columns = (value: JsonValue) => ({ kind: "literal", value });
  const body = { type: "text" };

  it("a fields change re-expands the columns of the screen in the same save", () => {
    const g = collectionGroupFixture("present", "computed");
    const core = g.core(g.saved);
    expect(core.read("i:nb")).toMatchObject({
      kind: "read",
      instance: { record: { fills: { columns: columns([{ key: "title", header: "Title" }]) } } },
    });
    const plan = core.group({ params: { fields: fieldList({ ...g.initial, dueDate: body }) } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:store", "i:nb"]);
    const after = apply(g.saved, plan);
    expect(after.find((file) => file.path === "src/app.tsx")!.source).toContain(
      'header: "Due date"',
    );
    expect(g.core(after).read("i:nb")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: {
          fills: {
            columns: columns([
              { key: "title", header: "Title" },
              { key: "dueDate", header: "Due date" },
            ]),
          },
        },
      },
    });
  });

  it("an overridden columns slot conflicts with a fields change (KST_ASSEMBLY_OVERRIDE_CONFLICT); keep and take resolve it", () => {
    const g = collectionGroupFixture("present", "computed");
    const own = [{ key: "title", header: "Name" }];
    const edited = apply(
      g.saved,
      g
        .core(g.saved)
        .update("i:nb", { fills: { columns: columns(own) } as SourceTargetTemplateFillsV1 }),
    );
    const core = g.core(edited);
    expect(core.read("i:nb")).toMatchObject({
      kind: "read",
      instance: {
        record: {
          overrides: {
            "root/columns": {
              base: columns([{ key: "title", header: "Title" }]),
              value: columns(own),
            },
          },
        },
      },
    });
    const change = { params: { fields: fieldList({ ...g.initial, body }) } };
    expect(core.group(change)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "main", address: "root/columns", options: ["keep", "take"] },
          },
        },
      ],
    });
    const kept = apply(
      edited,
      core.group({ ...change, resolutions: { "main:root/columns": "keep" } }),
    );
    expect(g.core(kept).read("i:nb")).toMatchObject({
      kind: "read",
      instance: {
        record: {
          fills: { columns: columns(own) },
          overrides: {
            "root/columns": {
              base: columns([
                { key: "title", header: "Title" },
                { key: "body", header: "Body" },
              ]),
              value: columns(own),
            },
          },
        },
      },
    });
    const taken = apply(
      edited,
      core.group({ ...change, resolutions: { "main:root/columns": "take" } }),
    );
    const read = g.core(taken).read("i:nb");
    expect(read).toMatchObject({
      kind: "read",
      instance: {
        record: {
          fills: {
            columns: columns([
              { key: "title", header: "Title" },
              { key: "body", header: "Body" },
            ]),
          },
        },
      },
    });
    expect(read.kind === "read" ? read.instance.record.overrides : undefined).toBeUndefined();
  });

  it("keeps the declared column order across create, an assembly update and an upgrade, though recorded fields are sorted", () => {
    const g = collectionGroupFixture("present", "computed", {
      title: { type: "text", required: true },
      zeta: { type: "text" },
      alpha: { type: "number" },
    });
    const ordered = columns([
      { key: "title", header: "Title" },
      { key: "zeta", header: "Zeta" },
      { key: "alpha", header: "Alpha" },
    ]);
    const core = g.core(g.saved);
    expect(core.read("i:nb")).toMatchObject({
      kind: "read",
      instance: { record: { fills: { columns: ordered } } },
    });
    const updated = apply(g.saved, core.group({ params: { heading: "Journal" } }));
    expect(g.core(updated).read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" }, record: { fills: { columns: ordered } } },
    });
    expect(g.core(updated).held().params.heading).toBe("Journal");
    const later: LibraryBlueprintRecordV1 = { ...g.blueprint, version: `v:${"5".repeat(32)}` };
    const upgraded = apply(
      updated,
      g.core(updated, later).group({ repair: { kind: "upgrade", versions: "current" } }),
    );
    expect(g.core(upgraded, later).read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" }, record: { fills: { columns: ordered } } },
    });
    expect(g.core(upgraded, later).held().blueprint.version).toBe(later.version);
  });

  it("an assembly upgrade moves an existing instance from fixed to computed columns", () => {
    const g = collectionGroupFixture("present", "literal");
    const computed: LibraryBlueprintRecordV1 = {
      ...g.blueprint,
      version: `v:${"5".repeat(32)}`,
      parts: {
        ...g.blueprint.parts,
        main: {
          template: "Head",
          fills: {
            ...g.blueprint.parts.main!.fills,
            columns: { kind: "literal", compute: "columns-of", params: ["fields", "titleField"] },
          },
        },
      },
    };
    const upgraded = apply(
      g.saved,
      g.core(g.saved, computed).group({ repair: { kind: "upgrade", versions: "current" } }),
    );
    expect(g.core(upgraded, computed).read("i:nb")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { columns: columns([{ key: "title", header: "Title" }]) } },
      },
    });
    expect(g.core(upgraded, computed).held().blueprint.version).toBe(computed.version);
  });
});

describe("collection titles in blueprints and presets", () => {
  const apply = applyPlan;
  const fields = { title: { type: "text", required: true }, name: { type: "text" } };
  const notes = (sources: Sources) => sources.find((file) => file.path === "src/notes.ts")!.source;
  const upgrade = { kind: "upgrade", versions: "current" } as const;

  it("a titleField change retitles a created collection and reorders the columns", () => {
    const g = collectionGroupFixture("present", "computed", fields, true);
    expect(notes(g.saved)).toContain('}, { title: "title" });');
    const plan = g.core(g.saved).group({ params: { titleField: "name" } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:store", "i:nb"]);
    const after = apply(g.saved, plan);
    expect(notes(after)).toContain('}, { title: "name" });');
    const core = g.core(after);
    expect(core.read("i:store")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { title: { kind: "literal", value: "name" } } },
      },
    });
    expect(core.read("i:nb")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: {
          fills: {
            columns: {
              kind: "literal",
              value: [
                { key: "name", header: "Name" },
                { key: "title", header: "Title" },
              ],
            },
          },
        },
      },
    });
    expect(core.held().params.titleField).toBe("name");
  });

  it("a titleField change over a borrowed collection succeeds and leaves the collection untouched", () => {
    const g = collectionGroupFixture(
      "borrowed",
      "computed",
      { title: { type: "text", required: true } },
      true,
    );
    const plan = g.core(g.saved).group({ params: { titleField: "extra" } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.files.map((file) => file.path).sort()).toEqual([
      "src/Notebook.assembly.ts",
      "src/app.tsx",
    ]);
    const after = apply(g.saved, plan);
    expect(notes(after)).toBe(notes(g.saved));
    expect(notes(after)).not.toContain('title: "');
    expect(g.core(after).read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(g.core(after).held()).toMatchObject({
      params: { titleField: "extra" },
      parts: { store: { state: "borrowed" } },
    });
    // Only the title is ignored: another collection still refuses.
    expect(g.core(g.saved).group({ params: { collection: "journal" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
          repair: {
            id: "fix-instance-collection",
            params: { id: "a:nb", part: "store", reason: "collection-parameter" },
          },
        },
      ],
    });
  });

  it("an assembly upgrade whose new version titles a borrowed part leaves the collection untouched", () => {
    const g = collectionGroupFixture("borrowed", "computed");
    const titled: LibraryBlueprintRecordV1 = {
      ...g.blueprint,
      version: `v:${"5".repeat(32)}`,
      parts: {
        ...g.blueprint.parts,
        store: {
          template: "Collection",
          fills: {
            ...g.blueprint.parts.store!.fills,
            title: { kind: "literal", param: "titleField" },
          },
        },
      },
    };
    const plan = g.core(g.saved, titled).group({ repair: upgrade });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    const upgraded = apply(g.saved, plan);
    expect(notes(upgraded)).toBe(notes(g.saved));
    expect(g.core(upgraded, titled).read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean" } },
    });
    expect(g.core(upgraded, titled).held()).toMatchObject({
      blueprint: { version: titled.version },
      parts: { store: { state: "borrowed" } },
    });
  });

  it("a part update whose title the declaration refuses reports KST_COLLECTION_DECLARATIONS_INVALID with its registry params", () => {
    const g = collectionGroupFixture("present", undefined, {
      title: { type: "text", required: true },
      owner: { type: "relationship", collection: "notes" },
    });
    const refused = g
      .core(g.saved)
      .update("i:store", { fills: { title: { kind: "literal", value: "owner" } }, override: true });
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          repair: {
            id: "fix-collection-decl",
            params: { reason: "non-scalar-title", collection: "notes", field: "owner" },
          },
        },
      ],
    });
    if (refused.kind !== "refused") throw new Error("expected a refusal");
    expect(refused.diagnostics[0]!.repair.params).not.toHaveProperty("slot");
  });

  it("an assembly upgrade titles the collection a created part declares", () => {
    const g = collectionGroupFixture("present", "computed", fields);
    expect(notes(g.saved)).not.toContain('title: "');
    const titled: LibraryBlueprintRecordV1 = {
      ...g.blueprint,
      version: `v:${"5".repeat(32)}`,
      parts: {
        ...g.blueprint.parts,
        store: {
          template: "Collection",
          fills: {
            ...g.blueprint.parts.store!.fills,
            title: { kind: "literal", param: "titleField" },
          },
        },
      },
    };
    const upgraded = apply(g.saved, g.core(g.saved, titled).group({ repair: upgrade }));
    expect(notes(upgraded)).toContain('}, { title: "title" });');
    const core = g.core(upgraded, titled);
    expect(core.read("i:nb")).toMatchObject({
      kind: "read",
      instance: { status: { integrity: "clean", upgrade: "none" } },
    });
    expect(core.held()).toMatchObject({ upgrade: "none", blueprint: { version: titled.version } });
    expect(core.read("i:store")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { title: { kind: "literal", value: "title" } } },
      },
    });
  });
});

describe("assembly records that no module holds (KST_ASSEMBLY_RECORD_MISSING)", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const RECORD = "src/Group.assembly.ts";
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const history = (...revisions: Sources[]) => historyOn(normalize, revisions);
  const replace = { repair: { kind: "replace" } } as const;
  const refusal = (code: string, id: string, params: Readonly<Record<string, JsonValue>>) => ({
    kind: "refused",
    diagnostics: [{ code, fault: "user", repair: { id, params } }],
  });
  const unrecorded = (saved: Sources): Sources => saved.filter((file) => file.path !== RECORD);

  it("refuses what needs a record no module holds, releases membership without one, and restores it only from accepted history", async () => {
    const g = groupUpdateFixture();
    const gone = unrecorded(g.saved);
    const core = g.core(gone, undefined, history(gone, g.saved));
    const missing = refusal("KST_ASSEMBLY_RECORD_MISSING", "replace-assembly-record", {
      id: "a:grp",
    });
    for (const plan of [
      core.assembly("a:grp"),
      core.group({ params: { title: "Projects" } }),
      core.group({ repair: { kind: "skip", part: "side" } }),
      await core.recreate("side"),
      core.update("i:side", { fills: { label: literal("Own") }, override: true }),
      core.removeAssembly("a:grp", { edges: [] }),
    ]) {
      expect(plan).toMatchObject(missing);
    }
    expect(core.assemblies()).toEqual({ kind: "assemblies", assemblies: [] });
    expect(read(core, "i:side").assembly).toEqual({ id: "a:grp", part: "side", record: "missing" });
    // An instance's own replace, upgrade and detach need no record.
    expect(core.update("i:side", { repair: { kind: "replace", discardEdits: true } }).kind).toBe(
      "planned",
    );
    expect(core.update("i:side", { repair: { kind: "upgrade", versions: "current" } }).kind).toBe(
      "planned",
    );
    const detached = g.core(apply(gone, core.detach("i:side")));
    expect(detached.read("i:side")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
    expect(read(detached, "i:grp").assembly).toEqual({
      id: "a:grp",
      part: "main",
      record: "missing",
    });
    // Releasing the assembly removes every surviving backlink; one part's release removes that one. No record is written.
    const released = apply(gone, core.detachAssembly("a:grp"));
    expect(released.some((file) => file.path === RECORD)).toBe(false);
    for (const id of ["i:grp", "i:side"]) {
      expect(read(g.core(released), id).status.integrity).toBe("clean");
      expect(read(g.core(released), id)).not.toHaveProperty("assembly");
    }
    const one = apply(gone, core.detachAssembly("a:grp", "side"));
    expect(one.some((file) => file.path === RECORD)).toBe(false);
    expect(read(g.core(one), "i:side")).not.toHaveProperty("assembly");
    expect(read(g.core(one), "i:grp").assembly).toEqual({
      id: "a:grp",
      part: "main",
      record: "missing",
    });
    expect(core.detachAssembly("a:grp", "zside")).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "operations[0].part" } } },
      ],
    });
    // Once nothing names the id, there is nothing to release.
    expect(g.core(released).detachAssembly("a:grp")).toMatchObject(
      refusal("KST_ASSEMBLY_RECORD_MISSING", "reread-catalog-instances", { id: "a:grp" }),
    );

    // `replace` creates the record's module again as accepted history holds the record.
    const plan = await core.updateAssembly("a:grp", replace);
    expect(plan).toMatchObject({
      kind: "planned",
      files: [{ path: RECORD }],
      operations: [{ kind: "module.create", path: RECORD }, { kind: "module.assembly.set" }],
    });
    const restored = apply(gone, plan);
    expect(g.core(restored).held()).toEqual(g.core(g.saved).held());
    expect(read(g.core(restored), "i:side").assembly).toEqual({ id: "a:grp", part: "side" });
    expect(g.core(restored).group({ params: { title: "Projects" } }).kind).toBe("planned");
    // No accepted record: nothing is inferred from the surviving parts, and only the detach remains.
    expect(await g.core(gone, undefined, history(gone)).updateAssembly("a:grp", replace)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          fault: "user",
          message: expect.stringContaining("no accepted revision holds it"),
          repair: { id: "detach-assembly", params: { id: "a:grp" } },
        },
      ],
    });
    // Its module holds another assembly's record now: the restore does not replace that one.
    const other = [
      ...gone,
      {
        path: RECORD,
        source: assemblyModule(
          catalogAssemblyRecordV1({
            id: "a:other",
            blueprint: { name: "Group", version: g.blueprint.version },
            params: {},
            parts: {},
            borrowed: {},
          }),
        ),
      },
    ];
    expect(
      await g.core(other, undefined, history(other, g.saved)).updateAssembly("a:grp", replace),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          message: expect.stringContaining("now holds assembly a:other"),
          repair: { id: "detach-assembly" },
        },
      ],
    });
    // A record a module holds has nothing to restore, and the repair takes nothing else.
    expect(
      await g.core(g.saved, undefined, history(g.saved)).updateAssembly("a:grp", replace),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.repair" } },
        },
      ],
    });
    for (const changes of [
      { ...replace, params: { title: "Projects" } },
      { repair: { kind: "replace", discardEdits: true } },
    ])
      expect(await core.updateAssembly("a:grp", changes as never)).toMatchObject({
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
      });
  });
});

describe("an assembly record restore the source's instances disagree with (KST_ASSEMBLY_RECORD_MISSING)", () => {
  const RECORD = "src/Group.assembly.ts";
  const history = (...revisions: Sources[]) => historyOn(normalize, revisions);
  const replace = { repair: { kind: "replace" } } as const;

  it("does not restore a record that lists a current part instance otherwise: the save would refuse it with no repair but the detach", async () => {
    const g = groupUpdateFixture();
    // The source has `i:side` as part `side`.
    const held = g.core(g.saved).held();
    const accepted = (
      side: { readonly state: "off" } | { readonly state: "present"; readonly instance: string },
    ): Sources =>
      g.saved.map((file) =>
        file.path !== RECORD
          ? file
          : {
              ...file,
              source: assemblyModule(
                catalogAssemblyRecordV1({
                  id: held.id,
                  blueprint: held.blueprint,
                  params: held.params,
                  borrowed: {},
                  parts: {
                    main: { state: "present", instance: "i:grp" },
                    side,
                    zside: { state: "off" },
                  },
                }),
              ),
            },
      );
    const sideless = accepted({ state: "off" });
    // The source's record is gone; the accepted one lists `side` off, or another instance as the part.
    const gone = g.saved.filter((file) => file.path !== RECORD);
    expect(
      await g.core(gone, undefined, history(gone, sideless)).updateAssembly("a:grp", replace),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          message: expect.stringContaining("does not list i:side as part side"),
          repair: { id: "detach-assembly", params: { id: "a:grp" } },
        },
      ],
    });
    expect(
      await g
        .core(gone, undefined, history(gone, accepted({ state: "present", instance: "i:else" })))
        .updateAssembly("a:grp", replace),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          message: expect.stringContaining("does not list i:side as part side"),
          repair: { id: "detach-assembly" },
        },
      ],
    });
  });

  it("does not bring back the record of a detached assembly; a record removed with all its parts restores", async () => {
    const g = groupUpdateFixture();
    const detached = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp"));
    // No instance names the assembly, and the instances the accepted record lists are still there.
    expect(
      await g
        .core(detached, undefined, history(detached, g.saved))
        .updateAssembly("a:grp", replace),
    ).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          fault: "user",
          message: expect.stringContaining(
            "i:grp, i:side are no longer parts of it: the assembly was detached",
          ),
          repair: { id: "reread-catalog-instances", params: { id: "a:grp" } },
        },
      ],
    });
    // The record and every part removed together: the record comes back, and each part reads missing.
    const bare = g.saved
      .filter((file) => file.path !== RECORD)
      .map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : { ...file, source: "export default function App() { return <main />; }" },
      );
    const restored = applyPlan(
      bare,
      await g.core(bare, undefined, history(bare, g.saved)).updateAssembly("a:grp", replace),
    );
    expect(g.core(restored).held()).toMatchObject({
      ...g.core(g.saved).held(),
      parts: expect.anything(),
    });
    expect(g.core(restored).held()).toMatchObject({
      integrity: "clean",
      parts: {
        main: { state: "missing", instance: "i:grp" },
        side: { state: "missing", instance: "i:side" },
      },
    });
  });

  it("does not restore a record that lists a released instance as present; a part the record lists detached restores", async () => {
    const g = groupUpdateFixture();
    const gone = g.saved.filter((file) => file.path !== RECORD);
    // Without a record, `side` is released: `i:side` lives on without its backlink while `main` still names the assembly.
    const released = applyPlan(gone, g.core(gone).detachAssembly("a:grp", "side"));
    expect(
      await g
        .core(released, undefined, history(released, gone, g.saved))
        .updateAssembly("a:grp", replace),
    ).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          fault: "user",
          message: expect.stringContaining(
            "cannot be restored: i:side is no longer a part of it: it was released from the assembly",
          ),
          repair: { id: "detach-assembly", params: { id: "a:grp" } },
        },
      ],
    });
    // Released while the record held it: the accepted record lists the part detached, and claims no instance.
    const detached = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const unrecorded = detached.filter((file) => file.path !== RECORD);
    const restored = applyPlan(
      unrecorded,
      await g
        .core(unrecorded, undefined, history(unrecorded, detached, g.saved))
        .updateAssembly("a:grp", replace),
    );
    expect(g.core(restored).held()).toEqual(g.core(detached).held());
    expect(g.core(restored).held()).toMatchObject({
      integrity: "clean",
      parts: { main: { state: "present" }, side: { state: "detached" } },
    });
  });
});

describe("a part update of a slot a shared assembly parameter feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT)", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string, label: string) => ({
    key,
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const shared = (instance: string, part: string, slot: string, readers: readonly string[]) => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
        fault: "user",
        message: expect.stringContaining(
          'application_write operation {kind:"assembly.update",id:"a:grp",changes:{params:{title: …}}}',
        ),
        repair: {
          id: "update-assembly-params",
          params: {
            id: "a:grp",
            params: ["title"],
            instance,
            part,
            slots: [slot],
            parts: readers,
            override: true,
          },
        },
      },
    ],
  });

  it("refuses the change and names the parameter and the assembly; override: true records it for this part alone", () => {
    // Both `main`'s title and `side`'s label are filled from the title parameter.
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    expect(core.update("i:side", { fills: { label: literal("Own") } })).toEqual(
      shared("i:side", "side", "root/label", ["main"]),
    );
    expect(core.update("i:grp", { fills: { title: literal("Own") } })).toEqual(
      shared("i:grp", "main", "root/title", ["side"]),
    );
    const overridden = apply(
      g.saved,
      core.update("i:side", { fills: { label: literal("Own") }, override: true }),
    );
    expect(read(g.core(overridden), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { overrides: { "root/label": { base: literal("Tasks"), value: literal("Own") } } },
    });
    expect(read(g.core(overridden), "i:grp").record).toEqual(read(core, "i:grp").record);
    expect(g.core(overridden).held()).toEqual(core.held());
    // Its current value again, or the parameter's value back, changes nothing another part reads.
    expect(g.core(overridden).update("i:side", { fills: { label: literal("Own") } }).kind).toBe(
      "planned",
    );
    const back = apply(
      overridden,
      g.core(overridden).update("i:side", { fills: { label: literal("Tasks") } }),
    );
    expect(read(g.core(back), "i:side").record).not.toHaveProperty("overrides");
    expect(g.core(overridden).update("i:side", { fills: { label: literal("Third") } })).toEqual(
      shared("i:side", "side", "root/label", ["main"]),
    );
    // `override` belongs to fills.
    expect(core.update("i:side", { override: true })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: "operations[0].changes.override" } },
        },
      ],
    });
  });

  it("does not refuse a slot no shared parameter feeds, a parameter no other kept part reads, or an instance outside the assembly", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    // The list's items are the blueprint's own literal children, not a parameter.
    expect(
      core.update("i:grp", {
        fills: {
          items: { kind: "child-list", items: [item("c:one", "Uno"), item("c:two", "Two")] },
        },
      }).kind,
    ).toBe("planned");
    // Resending a whole recorded fill set changes no shared slot.
    expect(
      core.update("i:grp", {
        fills: read(core, "i:grp").record.fills as SourceTargetTemplateFillsV1,
      }).kind,
    ).toBe("planned");
    // With `side` off at the assembly's parameters, no other part reads the title.
    const sideless = apply(g.saved, core.group({ params: { withSide: false } }));
    expect(g.core(sideless).update("i:grp", { fills: { title: literal("Own") } }).kind).toBe(
      "planned",
    );
    // A part the record lists `detached` is not a reader, and its instance is no longer a member.
    const released = apply(g.saved, core.detachAssembly("a:grp", "side"));
    expect(g.core(released).update("i:grp", { fills: { title: literal("Own") } }).kind).toBe(
      "planned",
    );
    const loose = apply(
      released,
      g.core(released).update("i:side", { fills: { label: literal("Own") } }),
    );
    expect(read(g.core(loose), "i:side").record).not.toHaveProperty("overrides");
  });

  it("refuses a shared slot of a child however the request replaces the child: its value, another key, no key, another template, or the child left out", () => {
    // The footer's and the second item's labels are filled from the title parameter, which `side` reads too.
    const g = groupUpdateFixture(undefined, { shared: true });
    const core = g.core(g.saved);
    const footer = (child: Readonly<Record<string, unknown>>) =>
      ({ fills: { footer: { kind: "child-template", ...child } } }) as never;
    const items = (...rows: readonly unknown[]) =>
      ({ fills: { items: { kind: "child-list", items: rows } } }) as never;
    const foot = shared("i:grp", "main", "c:foot/label", ["side"]),
      two = shared("i:grp", "main", "c:two/label", ["side"]);
    // A child template: the same key with another value, another key, and no key (the fill assigns a fresh one).
    expect(core.update("i:grp", footer(item("c:foot", "Own")))).toEqual(foot);
    expect(core.update("i:grp", footer(item("c:mine", "Own")))).toEqual(foot);
    expect(
      core.update(
        "i:grp",
        footer({ template: { library: "Item" }, fills: { label: literal("Own") } }),
      ),
    ).toEqual(foot);
    // The same key under a template without the slot, and the parameter's value under another key: the parameter no longer feeds the slot.
    expect(
      core.update(
        "i:grp",
        footer({
          key: "c:foot",
          template: { library: "List" },
          fills: { title: literal("Tasks"), items: { kind: "child-list", items: [] } },
        }),
      ),
    ).toEqual(foot);
    expect(core.update("i:grp", footer(item("c:mine", "Tasks")))).toEqual(foot);
    // A child list: the same key with another value, another key in its place, and the child left out.
    expect(core.update("i:grp", items(item("c:one", "notes"), item("c:two", "Own")))).toEqual(two);
    expect(core.update("i:grp", items(item("c:one", "notes"), item("c:mine", "Own")))).toEqual(two);
    expect(core.update("i:grp", items(item("c:one", "notes")))).toEqual(two);
    // A child under its key and recorded template keeps a slot it leaves out, so no parameter is named. `null` changes the
    // shared slot, and with override: true that passes to the slot being required.
    const given = (fills: object) => ({ key: "c:foot", template: { library: "Item" }, fills });
    for (const request of [
      footer,
      (child: Readonly<Record<string, unknown>>) =>
        items(item("c:one", "notes"), { ...child, key: "c:two" }),
    ]) {
      for (const override of [{}, { override: true }]) {
        const update = (fills: object) =>
          core.update("i:grp", { ...(request(given(fills)) as object), ...override } as never);
        expect(update({}).kind).toBe("planned");
        expect(update({ label: null })).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code:
                "override" in override
                  ? "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED"
                  : "KST_ASSEMBLY_SHARED_PARAM_SLOT",
            },
          ],
        });
      }
    }
    // The children as recorded, a sibling's own slot, and a root slot that holds neither child change no shared slot.
    expect(core.update("i:grp", footer(item("c:foot", "Tasks"))).kind).toBe("planned");
    expect(
      core.update(
        "i:grp",
        items(item("c:one", "Uno"), item("c:two", "Tasks"), item("c:three", "Three")),
      ).kind,
    ).toBe("planned");
    // With override: true the re-keyed child saves as this part's override of the slot that holds it.
    const rekeyed = apply(
      g.saved,
      core.update("i:grp", {
        ...(footer(item("c:mine", "Own")) as object),
        override: true,
      } as never),
    );
    expect(Object.keys(read(g.core(rekeyed), "i:grp").record.overrides ?? {})).toEqual([
      "root/footer",
    ]);
    expect(read(g.core(rekeyed), "i:side").record).toEqual(read(core, "i:side").record);
    // The blueprint's child is gone from the part: the slot under the new key is the part's own.
    expect(g.core(rekeyed).update("i:grp", footer(item("c:mine", "Third"))).kind).toBe("planned");
  });

  it("does not offer the assembly update for a parameter that names the assembly's collection (KST_COLLECTION_UPDATE_NOT_ADDITIVE)", () => {
    // The first item's label and the collection part's name are filled from the collection parameter.
    const g = groupUpdateFixture(undefined, { shared: true, store: true });
    const core = g.core(g.saved);
    // The assembly update the refusal would otherwise name always refuses.
    expect(core.group({ params: { collection: "tasks" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
          repair: { params: { reason: "collection-parameter" } },
        },
      ],
    });
    const renamed = {
      fills: {
        items: { kind: "child-list", items: [item("c:one", "tasks"), item("c:two", "Tasks")] },
      },
    } as never;
    const refused = core.update("i:grp", renamed);
    expect(refused).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
          fault: "user",
          message: expect.any(String),
          repair: {
            id: "override-assembly-part",
            params: {
              id: "a:grp",
              instance: "i:grp",
              part: "main",
              slots: ["c:one/label"],
              parts: ["store"],
              unchangeable: ["collection"],
              override: true,
            },
          },
        },
      ],
    });
    expect(JSON.stringify(refused)).not.toContain("assembly.update");
    expect(core.update("i:grp", { ...(renamed as object), override: true } as never).kind).toBe(
      "planned",
    );
    // The collection part's own name is no update's to change, with or without override: its own rule answers, with no KST_ASSEMBLY_SHARED_PARAM_SLOT in between.
    for (const override of [{}, { override: true }]) {
      expect(
        core.update("i:store", { fills: { name: literal("tasks") }, ...override }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
            repair: { id: "fix-instance-collection", params: { id: "i:store" } },
          },
        ],
      });
    }
    // With a parameter the assembly can change beside it, the assembly update names only that one.
    expect(
      core.update("i:grp", {
        fills: {
          title: literal("Own"),
          items: { kind: "child-list", items: [item("c:one", "tasks"), item("c:two", "Tasks")] },
        },
      }),
    ).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
          fault: "user",
          message: expect.any(String),
          repair: {
            id: "update-assembly-params",
            params: {
              id: "a:grp",
              params: ["title"],
              instance: "i:grp",
              part: "main",
              slots: ["root/title", "c:one/label"],
              parts: ["side", "store"],
              unchangeable: ["collection"],
              override: true,
            },
          },
        },
      ],
    });
  });
});

// The classifier saves its several-targets round as one such batch.
describe("batches of updates and assembly part fills", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string, label: string) => ({
    key,
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const list = (...items: readonly ReturnType<typeof item>[]) => ({
    kind: "child-list" as const,
    items,
  });
  const byPath = (sources: Sources) =>
    Object.fromEntries(sources.map((file) => [file.path, file.source]));
  /** The handle of the first `tag` element of `path` in `sources`, as the accepted source holds it. */
  const element = (sources: Sources, path: string, tag: string) => {
    let found: { readonly id: string; readonly occurrence: readonly number[] } | undefined;
    const visit = (node: NormNode, occurrence: readonly number[]): void => {
      if (found === undefined && Element.is(node) && Element.tag(node) === tag)
        found = { id: node.id, occurrence };
      forEachChild(node, (child, index) => visit(child, [...occurrence, index]));
    };
    visit(normalize(sources).files.find((file) => file.path === path)!.nf, []);
    if (found === undefined) throw new Error(`no ${tag} in ${path}`);
    return { kind: "node" as const, path, id: found.id, occurrence: [...found.occurrence] };
  };
  const classed = (sources: Sources, value: string) => ({
    kind: "nf-edit" as const,
    operations: [
      {
        kind: "jsx.property.set" as const,
        target: element(sources, "src/app.tsx", "main"),
        name: "class",
        valueExpression: JSON.stringify(value),
      },
    ],
  });
  const refusal = (reason: string, params: Readonly<Record<string, unknown>>) => ({
    kind: "refused",
    entries: [0, 1],
    diagnostics: [
      {
        code: "KST_BATCH_CONFLICT",
        fault: "user",
        message: expect.stringContaining("Entries 0 and 1 "),
        repair: { id: "fix-batch-conflict", params: { reason, entries: [0, 1], ...params } },
      },
    ],
  });

  it("plans two template-instance updates as one batch, equal to saving them one after the other", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const main = {
      kind: "update" as const,
      id: "i:grp",
      fills: { items: list(item("c:one", "Uno"), item("c:two", "Two")) },
    };
    const side = {
      kind: "update" as const,
      id: "i:side",
      fills: { label: literal("Own") },
      override: true,
    };
    const plan = core.batch([main, side]);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.entries).toEqual([
      { changed: true, at: 0 },
      { changed: true, at: expect.any(Number) },
    ]);
    // Each changed entry's `at` is its own first operation in the one batch.
    expect(
      plan.entries.map(
        (row) =>
          row.changed &&
          plan.operations!.slice(row.at).find((operation) => operation.kind === "instance.update"),
      ),
    ).toMatchObject([{ id: "i:grp" }, { id: "i:side" }]);
    const after = apply(g.saved, plan);
    const first = apply(g.saved, core.query(main));
    expect(byPath(after)).toEqual(byPath(apply(first, g.core(first).query(side))));
    expect(read(g.core(after), "i:grp")).toMatchObject({
      status: { integrity: "clean" },
      record: { overrides: { "c:one/label": { base: literal("One"), value: literal("Uno") } } },
    });
    expect(read(g.core(after), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { overrides: { "root/label": { base: literal("Tasks"), value: literal("Own") } } },
    });
    // Every pair of the two updates names the same node before and after.
    const basis = normalize(g.saved).files,
      final = normalize(after).files;
    const at = (
      files: readonly NormFile[],
      site: { modulePath: string; occurrence: readonly number[] },
    ) => nodeAtPath(files.find((file) => file.path === site.modulePath)!.nf, site.occurrence);
    expect(plan.sourceRelation!.catalogPairs.length).toBeGreaterThan(0);
    for (const pair of plan.sourceRelation!.catalogPairs)
      expect(at(final, pair.next)!.id).toBe(at(basis, pair.previous)!.id);
  });

  it("plans an assembly update, an update of an instance outside it and an element edit in one batch", () => {
    const g = groupUpdateFixture();
    // `side` released from the assembly is a template instance of its own.
    const saved = apply(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const core = g.core(saved);
    const entries = [
      { kind: "assembly-update" as const, id: "a:grp", params: { withFooter: false } },
      { kind: "update" as const, id: "i:side", fills: { label: literal("Own") } },
      classed(saved, "wide"),
    ];
    const plan = core.batch(entries);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.entries.map((row) => row.changed)).toEqual([true, true, true]);
    expect(plan.operations![plan.entries[2]!.changed ? plan.entries[2]!.at : -1]).toMatchObject({
      kind: "jsx.property.set",
    });
    const after = apply(saved, plan);
    expect(after.find((file) => file.path === "src/app.tsx")!.source).toContain(
      '<main class="wide">',
    );
    expect(read(g.core(after), "i:grp")).toMatchObject({ status: { integrity: "clean" } });
    expect(read(g.core(after), "i:grp").record.fills).not.toHaveProperty("footer");
    expect(g.core(after).held()).toMatchObject({
      integrity: "clean",
      params: { withFooter: false },
    });
    expect(read(g.core(after), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { fills: { label: literal("Own") } },
    });
    // The entries name nodes of the accepted source, so any order gives the same source.
    const reversed = core.batch([...entries].reverse());
    expect(byPath(apply(saved, reversed as never))).toEqual(byPath(after));
  });

  it("puts an area entry's operations before every other entry's, so its tag on an instance root survives the instance's update", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const { root } = read(core, "i:side");
    const statements = moduleStatements(
      normalize(g.saved).files.find((file) => file.path === root.path)!.nf,
    );
    const index = statements.findIndex((node) =>
      declarationLocalNames(node as never).includes(root.name),
    );
    const tag = {
      kind: "area" as const,
      operations: [
        {
          kind: "jsdoc.tag.set" as const,
          target: {
            kind: "node" as const,
            path: root.path,
            id: statements[index]!.id,
            occurrence: [index],
          },
          tag: "area" as const,
          value: "billing",
        },
      ],
    };
    const side = {
      kind: "update" as const,
      id: "i:side",
      fills: { label: literal("Own") },
      override: true,
    };
    for (const entries of [
      [side, tag],
      [tag, side],
    ]) {
      const plan = core.batch(entries);
      if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
      expect(plan.operations![0]).toMatchObject({ kind: "jsdoc.tag.set" });
      expect(plan.entries[entries.indexOf(tag)]).toEqual({ changed: true, at: 0 });
      expect(plan.entries[entries.indexOf(side)]).toEqual({ changed: true, at: 1 });
      const after = apply(g.saved, plan);
      expect(after.find((file) => file.path === root.path)!.source).toContain("@area billing");
      expect(read(g.core(after), "i:side")).toMatchObject({
        status: { integrity: "clean" },
        record: { overrides: { "root/label": { value: literal("Own") } } },
      });
    }
    // An area entry that lowered to nothing changes nothing.
    expect(core.batch([{ kind: "area", operations: [] }, side])).toMatchObject({
      kind: "planned",
      entries: [{ changed: false }, { changed: true, at: 0 }],
    });
  });

  it("leaves an entry that changes no module out of the batch and keeps every index as submitted", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const same = { kind: "update" as const, id: "i:side", fills: { label: literal("Tasks") } };
    const main = {
      kind: "update" as const,
      id: "i:grp",
      fills: { items: list(item("c:one", "Uno"), item("c:two", "Two")) },
    };
    const plan = core.batch([same, main]);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.entries).toEqual([{ changed: false }, { changed: true, at: 0 }]);
    expect(byPath(apply(g.saved, plan))).toEqual(byPath(apply(g.saved, core.query(main))));
    expect(
      core.batch([same, { kind: "update", id: "i:grp", fills: { title: literal("Tasks") } }]),
    ).toEqual({ kind: "unchanged" });
    const loose = apply(g.saved, core.detachAssembly("a:grp", "side"));
    expect(
      g
        .core(loose)
        .batch([{ kind: "assembly-update", id: "a:grp", params: { title: "Tasks" } }, same]),
    ).toEqual({ kind: "unchanged" });
    // A refusal of a later entry names it, and one after a dropped entry keeps its submitted index.
    expect(core.batch([main, { ...same, fills: { label: literal("Own") } }])).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [{ code: "KST_ASSEMBLY_SHARED_PARAM_SLOT" }],
    });
    expect(core.batch([same, { kind: "update", id: "i:none", fills: {} }])).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
  });

  it("plans updates of one instance in order, each on the instance the one before leaves, as saving them one after the other", () => {
    const g = groupUpdateFixture();
    const saved = apply(g.saved, g.core(g.saved).detachAssembly("a:grp"));
    const core = g.core(saved);
    type Entry = Parameters<Core["batch"]>[0][number];
    const sequential = (sources: Sources, entries: readonly Entry[]) =>
      entries.reduce((files, entry) => apply(files, g.core(files).query(entry as never)), sources);
    const labels = (sources: Sources) =>
      (
        read(g.core(sources), "i:grp").record.fills.items as unknown as {
          readonly items: readonly { readonly fills: { readonly label: { value: string } } }[];
        }
      ).items.map((row) => row.fills.label.value);
    const items = {
      kind: "update" as const,
      id: "i:grp",
      fills: { items: list(item("c:one", "Uno"), item("c:two", "Two")) },
    };
    const title = { kind: "update" as const, id: "i:grp", fills: { title: literal("Board") } };
    const again = {
      kind: "update" as const,
      id: "i:grp",
      fills: { items: list(item("c:one", "Una"), item("c:two", "Dos")) },
    };
    const three = {
      kind: "update" as const,
      id: "i:grp",
      append: {
        template: { library: "List" },
        slot: "items",
        children: [{ template: { library: "Item" }, fills: { label: literal("Three") } }],
      },
    };
    const basis = normalize(saved).files;
    const at = (
      files: readonly NormFile[],
      site: { modulePath: string; occurrence: readonly number[] },
    ) => nodeAtPath(files.find((file) => file.path === site.modulePath)!.nf, site.occurrence);
    for (const [entries, expected, removed] of [
      // Two slots; one slot twice, the second winning; an append that reads the list the first wrote.
      [[items, title], ["Uno", "Two"], []],
      [[items, again], ["Una", "Dos"], []],
      [[items, three], ["Uno", "Two", "Three"], []],
      // The last list leaves out the child the append added, so it names that child removed.
      [[title, three, again], ["Una", "Dos"], ["Three"]],
    ] as const) {
      const plan = core.batch(entries);
      if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
      const split = plan.entries.map(
        (entry) =>
          entry as typeof entry & { removedChildren?: readonly CatalogRemovedChildrenV1[] },
      );
      expect(split.map(({ removedChildren: _removed, ...entry }) => entry)).toEqual(
        entries.map(() => ({ changed: true, at: expect.any(Number) })),
      );
      expect(
        split.flatMap((entry) =>
          (entry.removedChildren ?? []).flatMap((row) =>
            row.children.map((child) => (child.fills.label as { value: string }).value),
          ),
        ),
      ).toEqual(removed);
      const after = apply(saved, plan);
      expect(byPath(after)).toEqual(byPath(sequential(saved, entries)));
      expect(labels(after)).toEqual(expected);
      expect(read(g.core(after), "i:grp").status.integrity).toBe("clean");
      // Every pair names the same node before and after, the instance's state carried across both.
      const final = normalize(after).files;
      expect(plan.sourceRelation!.catalogPairs.length).toBeGreaterThan(0);
      for (const pair of plan.sourceRelation!.catalogPairs)
        expect(at(final, pair.next)!.id).toBe(at(basis, pair.previous)!.id);
    }
    expect(read(g.core(apply(saved, core.batch([items, title]) as never)), "i:grp")).toMatchObject({
      record: { fills: { title: literal("Board") } },
    });
    // An update with a repair reads the basis instance: beside another update of it, it still refuses.
    const replace = {
      kind: "update",
      id: "i:grp",
      repair: { kind: "replace", discardEdits: true },
    };
    for (const pair of [
      [items, replace],
      [replace, items],
    ])
      expect(core.batch(pair as never)).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [
          { code: "KST_BATCH_CONFLICT", repair: { params: { reason: "same-instance" } } },
        ],
      });
    // A refusal of either entry refuses the batch and names that entry.
    const bad = {
      kind: "update" as const,
      id: "i:grp",
      fills: { title: { kind: "literal", value: 5 } },
    };
    expect(core.batch([items, bad as never])).toMatchObject({ kind: "refused", entries: [1] });
    expect(core.batch([bad as never, items])).toMatchObject({ kind: "refused", entries: [0] });
    // A diverged instance merges its hand edits in each entry, and each reports what it kept.
    const edited = saved.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              "createSignal<boolean>(true)",
              "createSignal<boolean>(false)",
            ),
          },
    );
    expect(read(g.core(edited), "i:grp").status.integrity).toBe("diverged");
    const merged = g.core(edited).batch([items, three]);
    if (merged.kind !== "planned") throw new Error(JSON.stringify(merged));
    expect(merged.entries).toEqual([
      { changed: true, at: expect.any(Number), merged: [expect.objectContaining({ id: "i:grp" })] },
      { changed: true, at: expect.any(Number), merged: [expect.objectContaining({ id: "i:grp" })] },
    ]);
    const kept = apply(edited, merged);
    expect(byPath(kept)).toEqual(byPath(sequential(edited, [items, three])));
    expect(kept.find((file) => file.path === "src/app.tsx")!.source).toContain(
      "createSignal<boolean>(false)",
    );
    expect(labels(kept)).toEqual(["Uno", "Two", "Three"]);
    expect(read(g.core(kept), "i:grp").status.integrity).toBe("diverged");
  });

  it("refuses two entries that change one object: an assembly, an element, or an assembly and its part (KST_BATCH_CONFLICT)", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const side = {
      kind: "update" as const,
      id: "i:side",
      fills: { label: literal("Own") },
      override: true,
    };
    const group = { kind: "assembly-update" as const, id: "a:grp", params: { withFooter: false } };
    expect(core.batch([group, { ...group, params: { title: "Board" } }])).toEqual(
      refusal("same-assembly", { id: "a:grp" }),
    );
    expect(core.batch([classed(g.saved, "wide"), classed(g.saved, "tall")])).toEqual(
      refusal("same-element", { path: "src/app.tsx" }),
    );
    // In either order: the part's fills belong in the assembly entry's partFills.
    for (const entries of [
      [group, side],
      [side, group],
    ]) {
      expect(core.batch(entries)).toEqual({
        ...refusal("assembly-part", { id: "a:grp", part: "side", instance: "i:side" }),
        diagnostics: [
          expect.objectContaining({
            message: expect.stringContaining("change the part in a later write"),
          }),
        ],
      });
    }
    // Two parts of one assembly without an assembly entry are two instances.
    expect(
      core.batch([
        side,
        {
          kind: "update",
          id: "i:grp",
          fills: { items: list(item("c:one", "Uno"), item("c:two", "Two")) },
        },
      ]).kind,
    ).toBe("planned");
  });

  it("refuses a part placed into a template instance another entry updates, in either order (KST_BATCH_CONFLICT part-placement)", () => {
    const g = groupUpdateFixture();
    // `side` released from the assembly is a template instance of its own.
    const saved = apply(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const core = g.core(saved);
    const into = (name: string) => ({
      kind: "jsx" as const,
      path: "src/app.tsx",
      parent: { kind: "component" as const, path: "src/app.tsx", name },
      placement: { kind: "last" as const },
    });
    const on = (name: string) => ({
      kind: "assembly-update" as const,
      id: "a:grp",
      params: { withZside: true },
      placements: { zside: into(name) },
    });
    const side = { kind: "update" as const, id: "i:side", fills: { label: literal("Own") } };
    // The update rewrites `Side` from the accepted source and seals it: the part's mount would be lost, or sealed into the instance.
    for (const entries of [
      [on("Side"), side],
      [side, on("Side")],
    ]) {
      expect(core.batch(entries)).toEqual({
        ...refusal("part-placement", { id: "a:grp", part: "zside", instance: "i:side" }),
        diagnostics: [
          expect.objectContaining({
            message: expect.stringContaining("into template instance i:side"),
          }),
        ],
      });
    }
    // As single operations the placement leaves the instance diverged, and its update then merges:
    // the mount stays and the instance stays diverged.
    const alone = apply(saved, core.query(on("Side")));
    expect(alone[0]!.source).toContain("<Aside />");
    expect(read(g.core(alone), "i:side").status.integrity).toBe("diverged");
    const relabelled = apply(alone, g.core(alone).query(side));
    expect(declarationText(relabelled[0]!.source, "Side")).toContain("<Aside />");
    expect(declarationText(relabelled[0]!.source, "Side")).toContain("Own");
    expect(read(g.core(relabelled), "i:side").status.integrity).toBe("diverged");
    // Placed outside the instance, the two entries are one batch in either order.
    for (const entries of [
      [on("App"), side],
      [side, on("App")],
    ]) {
      const after = apply(saved, core.batch(entries) as never);
      expect(after[0]!.source).toMatch(/<Side \/>\s*<Aside \/>/u);
      expect(partStates(g.core(after))).toMatchObject({ main: "present", zside: "present" });
      expect(g.core(after).held().integrity).toBe("clean");
      expect(read(g.core(after), "i:side")).toMatchObject({
        status: { integrity: "clean" },
        record: { fills: { label: literal("Own") } },
      });
    }
  });

  it("returns a keep/take conflict with its entry's index, and the entry's resolutions settle it", () => {
    const g = groupUpdateFixture();
    const titled = apply(
      g.saved,
      g.core(g.saved).update("i:grp", { fills: { title: literal("Projects") }, override: true }),
    );
    const core = g.core(titled);
    const group = { kind: "assembly-update" as const, id: "a:grp", params: { title: "Board" } };
    expect(core.batch([classed(titled, "wide"), group])).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "main", address: "root/title", options: ["keep", "take"] },
          },
        },
      ],
    });
    const kept = apply(
      titled,
      core.batch([
        classed(titled, "wide"),
        { ...group, resolutions: { "main:root/title": "keep" } },
      ]) as never,
    );
    expect(read(g.core(kept), "i:grp").record).toMatchObject({
      fills: { title: literal("Projects") },
      overrides: { "root/title": { base: literal("Board"), value: literal("Projects") } },
    });
    expect(read(g.core(kept), "i:side").record.fills.label).toEqual(literal("Board"));
    expect(kept.find((file) => file.path === "src/app.tsx")!.source).toContain(
      '<main class="wide">',
    );
  });

  it("applies an assembly update's partFills as the part's overrides against the new parameters, in one mutation of the part", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const three = list(item("c:one", "One"), item("c:two", "Two"), item("c:three", "Three"));
    const changes = {
      params: { withFooter: false },
      partFills: { main: { fills: { items: three } } },
    };
    const plan = core.group(changes);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    // One mutation: the part is planned once, with the parameters and its own fills.
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:grp"]);
    const after = apply(g.saved, plan);
    const main = read(g.core(after), "i:grp");
    expect(main.status.integrity).toBe("clean");
    expect(main.record.fills).not.toHaveProperty("footer");
    expect(Object.keys(main.record.overrides!)).toEqual(["root/items"]);
    expect(main.record.overrides!["root/items"]).toMatchObject({
      base: list(item("c:one", "One"), item("c:two", "Two")),
      value: { items: [{ key: "c:one" }, { key: "c:two" }, { key: "c:three" }] },
    });
    expect(g.core(after).held()).toMatchObject({
      integrity: "clean",
      params: { withFooter: false },
    });
    // The same source as the assembly update followed by the part's own update.
    const off = apply(g.saved, core.group({ params: { withFooter: false } }));
    expect(byPath(after)).toEqual(
      byPath(apply(off, g.core(off).update("i:grp", { fills: { items: three } }))),
    );
    // As a batch entry it is the same change of the part.
    const set = core.batch([
      classed(g.saved, "wide"),
      { kind: "assembly-update", id: "a:grp", ...changes },
    ]);
    expect(set).toMatchObject({
      kind: "planned",
      entries: [
        { changed: true, at: 0 },
        { changed: true, at: 1 },
      ],
    });
    const both = apply(g.saved, set as never);
    expect(read(g.core(both), "i:grp").record).toEqual(main.record);
    expect(both.find((file) => file.path === "src/app.tsx")!.source).toContain(
      '<main class="wide">',
    );
    // Fills alone, with no parameter, are the part's own update.
    const own = apply(g.saved, core.group({ partFills: { main: { fills: { items: three } } } }));
    expect(byPath(own)).toEqual(
      byPath(apply(g.saved, core.update("i:grp", { fills: { items: three } }))),
    );
  });

  it("extends an overridden list a parameter change reaches without a keep/take conflict: the given fills are the part's choice", () => {
    // The second item's label is filled from the title parameter.
    const g = groupUpdateFixture(undefined, { shared: true });
    const three = list(item("c:one", "notes"), item("c:two", "Tasks"), item("c:three", "Three"));
    const saved = apply(g.saved, g.core(g.saved).update("i:grp", { fills: { items: three } }));
    const core = g.core(saved);
    expect(Object.keys(read(core, "i:grp").record.overrides!)).toEqual(["root/items"]);
    expect(core.group({ params: { title: "Board" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "main", address: "root/items" } },
        },
      ],
    });
    const four = list(
      item("c:one", "notes"),
      item("c:two", "Board"),
      item("c:three", "Three"),
      item("c:four", "Four"),
    );
    const after = apply(
      saved,
      core.group({ params: { title: "Board" }, partFills: { main: { fills: { items: four } } } }),
    );
    const main = read(g.core(after), "i:grp");
    expect(main.status.integrity).toBe("clean");
    expect(main.record.fills.title).toEqual(literal("Board"));
    expect(Object.keys(main.record.overrides!)).toEqual(["root/items"]);
    expect(main.record.overrides!["root/items"]).toMatchObject({
      base: list(item("c:one", "notes"), item("c:two", "Board")),
      value: {
        items: [
          { key: "c:one" },
          { key: "c:two", fills: { label: literal("Board") } },
          { key: "c:three" },
          { key: "c:four" },
        ],
      },
    });
    expect(read(g.core(after), "i:side").record.fills.label).toEqual(literal("Board"));
    // Another overridden address the parameter reaches still conflicts.
    const footed = apply(
      saved,
      core.update("i:side", { fills: { label: literal("Hand") }, override: true }),
    );
    expect(
      g
        .core(footed)
        .group({ params: { title: "Board" }, partFills: { main: { fills: { items: four } } } }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "side", address: "root/label" } },
        },
      ],
    });
  });

  it("holds partFills to the rules of the part's own update, and to a present part the update keeps", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    // A slot the title parameter feeds to another part: the part's own update refuses it the same way.
    const own = { side: { fills: { label: literal("Own") } } };
    expect(core.group({ partFills: own })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
          repair: {
            params: {
              id: "a:grp",
              instance: "i:side",
              part: "side",
              slots: ["root/label"],
              parts: ["main"],
              override: true,
            },
          },
        },
      ],
    });
    // Against the bases of the new parameters: the title the same update sets is no change of the slot.
    const titled = apply(
      g.saved,
      core.group({
        params: { title: "Board" },
        partFills: { side: { fills: { label: literal("Board") } } },
      }),
    );
    expect(read(g.core(titled), "i:side").record).not.toHaveProperty("overrides");
    const alone = apply(
      g.saved,
      core.group({
        params: { title: "Board" },
        partFills: { side: { fills: { label: literal("Own") }, override: true } },
      }),
    );
    expect(read(g.core(alone), "i:side")).toMatchObject({
      status: { integrity: "clean" },
      record: { overrides: { "root/label": { base: literal("Board"), value: literal("Own") } } },
    });
    expect(read(g.core(alone), "i:grp").record.fills.title).toEqual(literal("Board"));
    // A part that is off, one the update turns off, an unknown one, and any repair.
    const shape = (field: string) => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { field: `operations[0].changes.${field}` } },
        },
      ],
    });
    expect(core.group({ partFills: { zside: own.side } })).toMatchObject(shape("partFills.zside"));
    expect(core.group({ params: { withSide: false }, partFills: own })).toMatchObject(
      shape("partFills.side"),
    );
    expect(core.group({ partFills: { nope: own.side } })).toMatchObject(shape("partFills.nope"));
    expect(
      core.group({ repair: { kind: "upgrade", versions: "current" }, partFills: own }),
    ).toMatchObject(shape("partFills"));
    // A diverged part refuses as its own update does.
    const edited = g.saved.map((file) => ({
      ...file,
      source: file.source.replace("One\n", "Edited\n"),
    }));
    expect(
      g.core(edited).group({
        partFills: {
          main: { fills: { items: list(item("c:one", "Uno"), item("c:two", "Two")) } },
        },
      }),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_DIVERGED" }] });
  });
});

describe("assembly part fills at one address", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const item = (key: string, label: string) => ({
    key,
    template: { library: "Item" },
    fills: { label: literal(label) },
  });
  const list = (...items: readonly ReturnType<typeof item>[]) => ({
    kind: "child-list" as const,
    items,
  });
  const byPath = (sources: Sources) =>
    Object.fromEntries(sources.map((file) => [file.path, file.source]));
  const labels = (record: { readonly fills: Readonly<Record<string, JsonValue>> }) =>
    (
      record.fills.items as unknown as {
        readonly items: readonly {
          readonly key: string;
          readonly fills: { readonly label: { readonly value: string } };
        }[];
      }
    ).items.map((row) => [row.key, row.fills.label.value]);
  const at = (address: string, value: string) => ({ main: { at: { [address]: literal(value) } } });
  const shape = (field: string) => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        fault: "user",
        repair: {
          id: "fix-source-request",
          params: {
            component: "application_write",
            reason: "request-shape",
            field: `operations[0].changes.${field}`,
          },
        },
      },
    ],
  });

  it("writes the value into the part as the new parameters leave it: the slots it does not name follow the parameters and record nothing", () => {
    // The first item's label is filled from the collection parameter; the second's and the footer's from the title.
    const g = groupUpdateFixture(undefined, { shared: true });
    const saved = apply(
      g.saved,
      g
        .core(g.saved)
        .update("i:grp", { fills: { items: list(item("c:one", "Uno"), item("c:two", "Tasks")) } }),
    );
    const core = g.core(saved);
    expect(read(core, "i:grp").record.overrides).toEqual({
      "c:one/label": { base: literal("notes"), value: literal("Uno") },
    });
    const changes = { params: { title: "Board" }, partFills: at("c:one/label", "Eins") };
    const plan = core.group(changes);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    // One mutation of each part the update reaches.
    expect(
      plan.operations!.flatMap((row) => (row.kind === "instance.update" ? [row.id] : [])),
    ).toEqual(["i:grp", "i:side"]);
    const after = apply(saved, plan);
    const main = read(g.core(after), "i:grp");
    expect(main.status.integrity).toBe("clean");
    expect(main.record.fills).toMatchObject({
      title: literal("Board"),
      footer: { fills: { label: literal("Board") } },
    });
    expect(labels(main.record)).toEqual([
      ["c:one", "Eins"],
      ["c:two", "Board"],
    ]);
    // No override exists that did not exist before.
    expect(main.record.overrides).toEqual({
      "c:one/label": { base: literal("notes"), value: literal("Eins") },
    });
    expect(read(g.core(after), "i:side").record.fills.label).toEqual(literal("Board"));
    // The same source as the assembly update followed by the part's own update of that slot.
    const titled = apply(saved, core.group({ params: { title: "Board" } }));
    expect(byPath(after)).toEqual(
      byPath(
        apply(
          titled,
          g.core(titled).update("i:grp", {
            fills: { items: list(item("c:one", "Eins"), item("c:two", "Board")) },
          }),
        ),
      ),
    );
    // As a batch entry it is the same change of the part.
    const set = core.batch([{ kind: "assembly-update", id: "a:grp", ...changes }]);
    expect(set).toMatchObject({ kind: "planned", entries: [{ changed: true, at: 0 }] });
    expect(byPath(apply(saved, set as never))).toEqual(byPath(after));
    // The whole-slot form can only send the list as recorded before the save, whose second label the title no longer gives.
    expect(
      core.group({
        params: { title: "Board" },
        partFills: {
          main: { fills: { items: list(item("c:one", "Eins"), item("c:two", "Tasks")) } },
        },
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
          repair: { params: { part: "main", slots: ["c:two/label"] } },
        },
      ],
    });
  });

  it("folds a value beneath an earlier override of an enclosing slot into that override", () => {
    const g = groupUpdateFixture();
    const saved = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: list(item("c:one", "One"), item("c:two", "Two"), item("c:three", "Three")),
        },
      }),
    );
    const core = g.core(saved);
    expect(Object.keys(read(core, "i:grp").record.overrides!)).toEqual(["root/items"]);
    // A node of the blueprint, and one only the override holds.
    for (const [address, expected] of [
      ["c:two/label", ["One", "Dos", "Three"]],
      ["c:three/label", ["One", "Two", "Dos"]],
    ] as const) {
      const after = apply(
        saved,
        core.group({ params: { title: "Board" }, partFills: at(address, "Dos") }),
      );
      const main = read(g.core(after), "i:grp");
      expect(main.status.integrity, address).toBe("clean");
      expect(main.record.fills.title, address).toEqual(literal("Board"));
      expect(
        labels(main.record).map(([, label]) => label),
        address,
      ).toEqual(expected);
      expect(main.record.overrides, address).toEqual({
        "root/items": {
          base: list(item("c:one", "One"), item("c:two", "Two")),
          value: list(
            item("c:one", expected[0]),
            item("c:two", expected[1]),
            item("c:three", expected[2]),
          ),
        },
      });
    }
  });

  it("leaves an enclosing override's conflict to its resolution: kept, the value is written into the kept slot; taken, its node may be gone", () => {
    // The second item's label is filled from the title parameter, so a title change reaches the overridden list.
    const g = groupUpdateFixture(undefined, { shared: true });
    const saved = apply(
      g.saved,
      g.core(g.saved).update("i:grp", {
        fills: {
          items: list(item("c:one", "notes"), item("c:two", "Tasks"), item("c:three", "Three")),
        },
      }),
    );
    const core = g.core(saved);
    const changes = { params: { title: "Board" }, partFills: at("c:three/label", "Drei") };
    // The address is beneath the override, not the override's: the conflict stands.
    expect(core.group(changes)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "main", address: "root/items", options: ["keep", "take"] } },
        },
      ],
    });
    const kept = apply(
      saved,
      core.group({ ...changes, resolutions: { "main:root/items": "keep" } }),
    );
    const main = read(g.core(kept), "i:grp");
    expect(main.status.integrity).toBe("clean");
    // The kept list keeps the label the title gave it before; the slots outside the override follow the parameter.
    expect(labels(main.record)).toEqual([
      ["c:one", "notes"],
      ["c:two", "Tasks"],
      ["c:three", "Drei"],
    ]);
    expect(main.record.fills).toMatchObject({
      title: literal("Board"),
      footer: { fills: { label: literal("Board") } },
    });
    expect(main.record.overrides).toEqual({
      "root/items": {
        base: list(item("c:one", "notes"), item("c:two", "Board")),
        value: list(item("c:one", "notes"), item("c:two", "Tasks"), item("c:three", "Drei")),
      },
    });
    // Taken, the override's third item goes with it, and the address names no node.
    expect(core.group({ ...changes, resolutions: { "main:root/items": "take" } })).toMatchObject(
      shape("partFills.main.at.c:three/label"),
    );
    const taken = apply(
      saved,
      core.group({
        params: { title: "Board" },
        resolutions: { "main:root/items": "take" },
        partFills: at("c:one/label", "Eins"),
      }),
    );
    expect(labels(read(g.core(taken), "i:grp").record)).toEqual([
      ["c:one", "Eins"],
      ["c:two", "Board"],
    ]);
    expect(read(g.core(taken), "i:grp").record.overrides).toEqual({
      "c:one/label": { base: literal("notes"), value: literal("Eins") },
    });
  });

  it("refuses an address whose node the part does not hold, and writes a slot left unset on a node it holds", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    expect(core.group({ partFills: at("c:nine/label", "Nine") })).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message: expect.stringContaining(
            "part main holds no c:nine at this update's parameters outside the slots this update gives whole; its nodes there are root, c:foot, c:one, c:two",
          ),
          repair: {
            id: "fix-source-request",
            params: {
              component: "application_write",
              reason: "request-shape",
              field: "operations[0].changes.partFills.main.at.c:nine/label",
            },
          },
        },
      ],
    });
    // A slot the node's template does not have is the fill's own refusal, which names no address.
    const unslotted = core.group({ partFills: at("c:one/nope", "x") });
    expect(unslotted).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_write", reason: "request-shape" },
          },
        },
      ],
    });
    expect(
      unslotted.kind === "refused" ? unslotted.diagnostics[0]!.repair.params : undefined,
    ).not.toHaveProperty("field");
    // The footer is a node while the update keeps it, and none once the same update turns it off.
    const footed = apply(g.saved, core.group({ partFills: at("c:foot/label", "Bottom") }));
    expect(read(g.core(footed), "i:grp").record.overrides).toEqual({
      "c:foot/label": { base: literal("Foot"), value: literal("Bottom") },
    });
    expect(
      core.group({ params: { withFooter: false }, partFills: at("c:foot/label", "Bottom") }),
    ).toMatchObject(shape("partFills.main.at.c:foot/label"));
    // The root is a node, and the update leaves its footer slot unset: the value is written, with no base.
    const own = { kind: "child-template" as const, ...item("c:own", "Own") };
    const after = apply(
      g.saved,
      core.group({
        params: { withFooter: false },
        partFills: { main: { at: { "root/footer": own } } },
      }),
    );
    const main = read(g.core(after), "i:grp");
    expect(main).toMatchObject({
      status: { integrity: "clean" },
      record: { fills: { footer: { key: "c:own", fills: { label: literal("Own") } } } },
    });
    expect(main.record.overrides).toEqual({ "root/footer": { value: own } });
    // A value given whole is taken as given: an address inside it, or inside the slot it replaces, refuses in either order.
    expect(
      core.group({
        params: { withFooter: false },
        partFills: { main: { at: { "root/footer": own, "c:own/label": literal("Mine") } } },
      }),
    ).toMatchObject(shape("partFills.main.at.c:own/label"));
    for (const given of [
      {
        "root/items": list(item("c:one", "notes"), item("c:two", "Own")),
        "c:two/label": literal("Tasks"),
      },
      {
        "c:two/label": literal("Tasks"),
        "root/items": list(item("c:one", "notes"), item("c:two", "Own")),
      },
    ]) {
      expect(core.group({ partFills: { main: { at: given } } })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining(
              "holds no c:two at this update's parameters outside the slots this update gives whole; its nodes there are root, c:foot",
            ),
            repair: { params: { field: "operations[0].changes.partFills.main.at.c:two/label" } },
          },
        ],
      });
    }
  });

  it("supersedes a recorded override at the address, and records none for a value equal to the base", () => {
    // The first item's label is filled from the collection parameter, which no other part reads.
    const g = groupUpdateFixture(undefined, { shared: true });
    const saved = apply(
      g.saved,
      g
        .core(g.saved)
        .update("i:grp", { fills: { items: list(item("c:one", "Uno"), item("c:two", "Tasks")) } }),
    );
    const core = g.core(saved);
    const overridesAfter = (changes: AssemblyChanges) =>
      read(g.core(apply(saved, core.group(changes))), "i:grp").record.overrides;
    expect(overridesAfter({ partFills: at("c:one/label", "Eins") })).toEqual({
      "c:one/label": { base: literal("notes"), value: literal("Eins") },
    });
    expect(overridesAfter({ partFills: at("c:one/label", "notes") })).toBeUndefined();
    // The parameter that feeds the slot changes: the override alone conflicts, and a value given at its address replaces it.
    expect(core.group({ params: { collection: "memos" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: { params: { part: "main", address: "c:one/label" } },
        },
      ],
    });
    expect(
      overridesAfter({ params: { collection: "memos" }, partFills: at("c:one/label", "Eins") }),
    ).toEqual({ "c:one/label": { base: literal("memos"), value: literal("Eins") } });
    const based = apply(
      saved,
      core.group({ params: { collection: "memos" }, partFills: at("c:one/label", "memos") }),
    );
    expect(read(g.core(based), "i:grp").record).not.toHaveProperty("overrides");
    expect(labels(read(g.core(based), "i:grp").record)).toEqual([
      ["c:one", "memos"],
      ["c:two", "Tasks"],
    ]);
    // On a slot with no override, the base value changes nothing in the part.
    const keep = {
      params: { collection: "memos" },
      resolutions: { "main:c:one/label": "keep" as const },
    };
    expect(
      byPath(apply(saved, core.group({ ...keep, partFills: at("c:two/label", "Tasks") }))),
    ).toEqual(byPath(apply(saved, core.group(keep))));
  });

  it("holds an address to the shared-slot rule", () => {
    const g = groupUpdateFixture(undefined, { shared: true });
    const core = g.core(g.saved);
    // Slots the title parameter feeds, which the side part also reads: on the root and on a child.
    for (const address of ["root/title", "c:two/label"]) {
      expect(core.group({ partFills: at(address, "Own") }), address).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
            repair: {
              params: {
                id: "a:grp",
                instance: "i:grp",
                part: "main",
                slots: [address],
                parts: ["side"],
              },
            },
          },
        ],
      });
    }
    // Against the bases of the new parameters: the title the same update sets is no change of the slot.
    const titled = apply(
      g.saved,
      core.group({ params: { title: "Board" }, partFills: at("root/title", "Board") }),
    );
    expect(read(g.core(titled), "i:grp").record).not.toHaveProperty("overrides");
  });
});

describe("append", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const apply = applyPlan;
  const read = (core: Core, id: string) => {
    const result = core.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const byPath = (sources: Sources) =>
    Object.fromEntries(sources.map((file) => [file.path, file.source]));
  const labels = (record: { readonly fills: Readonly<Record<string, JsonValue>> }) =>
    (
      record.fills.items as unknown as {
        readonly items: readonly {
          readonly key: string;
          readonly fills: { readonly label: { readonly value: string } };
        }[];
      }
    ).items.map((row) => [row.key, row.fills.label.value]);
  const three = { template: { library: "Item" }, fills: { label: literal("Three") } };
  const append = { template: { library: "List" }, slot: "items", children: [three] };
  const refused = (reason: string, params: Readonly<Record<string, JsonValue>> = {}) => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_APPEND_TARGET_NOT_UNIQUE",
        fault: "user",
        repair: { id: "revise-append", params: { reason, ...params } },
      },
    ],
  });

  it("appends to an assembly part at the node's override address, as the part's own update does, and a later assembly update keeps the children", () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    const saved = apply(g.saved, core.group({ append }));
    const main = read(g.core(saved), "i:grp");
    const [, , added] = labels(main.record);
    expect(labels(main.record)).toEqual([
      ["c:one", "One"],
      ["c:two", "Two"],
      [expect.stringMatching(/^c:[a-z0-9]+$/u), "Three"],
    ]);
    expect(main.status.integrity).toBe("clean");
    expect(Object.keys(main.record.overrides ?? {})).toEqual(["root/items"]);
    // The same change as the whole list at that address, or as the part's own update.
    const whole = {
      kind: "child-list" as const,
      items: [
        { key: "c:one", template: { library: "Item" }, fills: { label: literal("One") } },
        { key: "c:two", template: { library: "Item" }, fills: { label: literal("Two") } },
        three,
      ],
    };
    expect(
      byPath(apply(g.saved, core.group({ partFills: { main: { at: { "root/items": whole } } } }))),
    ).toEqual(byPath(saved));
    expect(byPath(apply(g.saved, core.update("i:grp", { append })))).toEqual(byPath(saved));
    // A parameter change re-plans the part: the appended child keeps its key and its place.
    const after = apply(saved, g.core(saved).group({ params: { title: "Board" } }));
    const kept = read(g.core(after), "i:grp");
    expect(labels(kept.record)).toEqual([
      ["c:one", "One"],
      ["c:two", "Two"],
      [added![0], "Three"],
    ]);
    expect(kept.record.fills.title).toEqual(literal("Board"));
    expect(Object.keys(kept.record.overrides ?? {})).toEqual(["root/items"]);
    // A second append reads the list the first left.
    const again = apply(
      after,
      g.core(after).group({
        append: { ...append, children: [{ ...three, fills: { label: literal("Four") } }] },
      }),
    );
    expect(labels(read(g.core(again), "i:grp").record).map(([, label]) => label)).toEqual([
      "One",
      "Two",
      "Three",
      "Four",
    ]);
  });

  it("appends to the root slot of a standalone instance, in a batch beside another entry", () => {
    const g = groupUpdateFixture();
    const saved = apply(g.saved, g.core(g.saved).detachAssembly("a:grp"));
    const core = g.core(saved);
    const alone = apply(saved, core.update("i:grp", { append }));
    expect(labels(read(g.core(alone), "i:grp").record).map(([, label]) => label)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
    expect(read(g.core(alone), "i:grp").status.integrity).toBe("clean");
    const plan = core.batch([
      { kind: "update", id: "i:side", fills: { label: literal("Own") } },
      { kind: "update", id: "i:grp", append },
    ]);
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    expect(plan.entries.map((row) => row.changed)).toEqual([true, true]);
    const both = g.core(apply(saved, plan));
    expect(labels(read(both, "i:grp").record).map(([, label]) => label)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
    expect(read(both, "i:side").record.fills.label).toEqual(literal("Own"));
    expect([read(both, "i:grp").status.integrity, read(both, "i:side").status.integrity]).toEqual([
      "clean",
      "clean",
    ]);
    // A refusal names its entry.
    expect(
      core.batch([
        { kind: "update", id: "i:side", fills: { label: literal("Own") } },
        { kind: "update", id: "i:side", append },
      ]),
    ).toMatchObject({ ...refused("none"), entries: [1] });
  });

  it("refuses an append without one target, at a slot that is not a child list, or with other changes (KST_APPEND_TARGET_NOT_UNIQUE)", async () => {
    const g = groupUpdateFixture();
    const core = g.core(g.saved);
    expect(core.update("i:side", { append })).toMatchObject(
      refused("none", { id: "i:side", template: "library:List", slot: "items" }),
    );
    // A template naming the child, not the holder, is told what the instance holds.
    expect(JSON.stringify(core.update("i:side", { append }))).toContain(
      "append.template names the node that holds slot items, and the new child's template goes in children. This holds library:Item",
    );
    expect(core.group({ append: { ...append, template: { library: "Pg" } } })).toMatchObject(
      refused("none", { id: "a:grp", template: "library:Pg" }),
    );
    // One node holds a child-list slot of that name: the message prints the append to it.
    const message = (result: unknown) =>
      (result as { diagnostics: readonly { message: string }[] }).diagnostics[0]!.message;
    expect(
      message(core.group({ append: { ...append, template: { library: "Pg" } } })).split("\n"),
    ).toEqual([
      "Assembly a:grp's present parts hold no library:Pg node to append to: append.template names the node that holds slot items, and the new child's template goes in children. Its library:List node holds slot items; send this operation in one application_write instead:",
      JSON.stringify({ kind: "assembly.update", id: "a:grp", changes: { append } }),
      'Check: the result\'s status is "saved".',
    ]);
    // Every Item node of every present part: the main part's children, its footer, and the side part's root.
    expect(core.group({ append: { ...append, template: { library: "Item" } } })).toMatchObject(
      refused("several", {
        id: "a:grp",
        template: "library:Item",
        nodes: ["main:c:foot/items", "main:c:one/items", "main:c:two/items", "side:root/items"],
      }),
    );
    expect(
      core.update("i:grp", { append: { ...append, template: { library: "Item" } } }),
    ).toMatchObject(refused("several", { nodes: ["c:foot/items", "c:one/items", "c:two/items"] }));
    for (const slot of ["title", "nope"])
      expect(core.group({ append: { ...append, slot } })).toMatchObject(refused("slot", { slot }));
    expect(core.group({ params: { title: "Board" }, append })).toMatchObject(refused("combined"));
    expect(core.update("i:grp", { fills: { title: literal("Board") }, append })).toMatchObject(
      refused("combined"),
    );
    await expect(
      core.updateAssembly("a:grp", { repair: { kind: "replace" }, append }),
    ).resolves.toMatchObject(refused("combined"));
    // A host's literal items go only to a literal list: a child list or a string slot refuses.
    for (const slot of ["items", "title"])
      expect(
        core.update("i:grp", {
          append: { template: { library: "List" }, slot, items: [{ label: "Three" }] },
        }),
      ).toMatchObject(refused("slot", { slot }));
  });

  it("appends a host's items after a literal list's recorded items, leaving the instance clean", () => {
    const p = pageFixture("clean");
    const core = p.core(p.saved);
    const plan = core.update("i:nav", {
      append: {
        template: { library: "Nav" },
        slot: "items",
        items: [{ label: "Extra", href: "/extra" }],
      },
    });
    const after = apply(p.saved, plan);
    const nav = read(p.core(after), "i:nav");
    expect(nav.status.integrity).toBe("clean");
    expect(nav.record.fills.items).toEqual({
      kind: "literal",
      value: [
        { label: "Home", href: "/" },
        { label: "Things", href: "/things" },
        { label: "Extra", href: "/extra" },
      ],
    });
    // Only the navigation's module changed.
    expect(
      Object.entries(byPath(after))
        .filter(([path, source]) => byPath(p.saved)[path] !== source)
        .map(([path]) => path),
    ).toEqual(["src/Shell.tsx"]);
  });

  // Sweep6 20261128T131436991Z-3d32ef ask-first.recipe-box.1 frame 2034: children sent to
  // RecordDetail's aggregateFields, a literal list, were told only the template's child-list slots.
  it("prints the items append for children sent to a literal list slot", () => {
    const p = pageFixture("clean");
    const core = p.core(p.saved);
    const sent = (fills: Record<string, unknown>) =>
      core.update("i:nav", {
        append: {
          template: { library: "Nav" },
          slot: "items",
          children: [{ key: "c:extra", template: { library: "Nav" }, fills: fills as never }],
        },
      });
    const result = sent({
      label: { kind: "literal", value: "Extra" },
      href: { kind: "literal", value: "/extra" },
    }) as {
      readonly diagnostics: readonly {
        readonly message: string;
        readonly repair: { readonly params: object };
      }[];
    };
    expect(result.diagnostics[0]!.repair.params).toMatchObject({ reason: "slot", slot: "items" });
    const items = {
      template: { library: "Nav" },
      slot: "items",
      items: [{ label: "Extra", href: "/extra" }],
    };
    expect(result.diagnostics[0]!.message.split("\n")).toEqual([
      "library:Nav has no child-list slot items; items is a literal list, and append takes items (plain entries) in place of children. Send this operation in one application_write instead:",
      JSON.stringify({ kind: "instance.update", id: "i:nav", changes: { append: items } }),
      'Check: the result\'s status is "saved".',
    ]);
    // The printed append saves.
    expect(core.update("i:nav", { append: items })).toMatchObject({ kind: "planned" });
    // A child with a fill that is not a literal, or an item the list would refuse (no href),
    // names the form only.
    for (const fills of [
      { label: { kind: "field-path", path: ["title"] } },
      { label: { kind: "literal", value: "Extra" } },
    ])
      expect(
        (sent(fills) as { readonly diagnostics: readonly { readonly message: string }[] })
          .diagnostics[0]!.message,
      ).toBe(
        "library:Nav has no child-list slot items; items is a literal list, and append takes items (plain entries) in place of children. Send {template, slot, items}",
      );
    // After an earlier update of the instance in the same batch the append is not planned here:
    // the form only.
    const chained = core.batch([
      {
        kind: "update",
        id: "i:nav",
        fills: { items: { kind: "literal", value: [{ label: "Start", href: "/" }] } },
      },
      {
        kind: "update",
        id: "i:nav",
        append: {
          template: { library: "Nav" },
          slot: "items",
          children: [
            {
              key: "c:extra",
              template: { library: "Nav" },
              fills: {
                label: { kind: "literal", value: "Extra" },
                href: { kind: "literal", value: "/extra" },
              } as never,
            },
          ],
        },
      },
    ]) as { readonly diagnostics?: readonly { readonly message: string }[] };
    expect(chained.diagnostics?.[0]?.message).toBe(
      "library:Nav has no child-list slot items; items is a literal list, and append takes items (plain entries) in place of children. Send {template, slot, items}",
    );
  });
});

describe("batch removals", () => {
  type Plan = ReturnType<ReturnType<typeof createCatalogInstancesV1>["batch"]>;
  const removing = (
    instances: readonly string[],
    assemblies: readonly string[] = [],
    more: Partial<CatalogBatchRemovalV1> = {},
  ) => ({ kind: "removal" as const, instances, assemblies, edges: [], ...more });
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const text = (sources: Sources, path: string) =>
    sources.find((file) => file.path === path)?.source;
  const byPath = (sources: Sources) =>
    Object.fromEntries(sources.map((file) => [file.path, file.source]));
  const planned = (plan: Plan) => {
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    return plan;
  };
  const apply = (saved: Sources, plan: Plan) => applyPlan(saved, planned(plan));
  /** The basis handle of the module statement declaring `name`. */
  const statement = (sources: Sources, path: string, name: string) => {
    const nodes = moduleStatements(normalize(sources).files.find((file) => file.path === path)!.nf);
    const index = nodes.findIndex((node) => declarationLocalNames(node as never).includes(name));
    return { kind: "node" as const, path, id: nodes[index]!.id, occurrence: [index] };
  };
  /** The handle of the first `tag` element of `path`. */
  const element = (
    sources: Sources,
    path: string,
    tag: string,
    files: readonly NormFile[] = normalize(sources).files,
  ) => {
    let found: { readonly id: string; readonly occurrence: readonly number[] } | undefined;
    const visit = (node: NormNode, occurrence: readonly number[]): void => {
      if (found === undefined && Element.is(node) && Element.tag(node) === tag)
        found = { id: node.id, occurrence };
      forEachChild(node, (child, index) => visit(child, [...occurrence, index]));
    };
    visit(files.find((file) => file.path === path)!.nf, []);
    if (found === undefined) throw new Error(`no ${tag} in ${path}`);
    return { kind: "node" as const, path, id: found.id, occurrence: [...found.occurrence] };
  };
  const classed = (target: ReturnType<typeof element>) => ({
    kind: "nf-edit" as const,
    operations: [
      { kind: "jsx.property.set" as const, target, name: "class", valueExpression: '"x"' },
    ],
  });
  const tagged = (
    target: ReturnType<typeof statement> | { readonly kind: "module"; readonly path: string },
  ) => ({
    kind: "area" as const,
    operations: [{ kind: "jsdoc.tag.set" as const, target, tag: "area" as const, value: "things" }],
  });
  const conflict = (reason: string, params: Readonly<Record<string, unknown>>) => ({
    kind: "refused",
    entries: [0, 1],
    diagnostics: [
      {
        code: "KST_BATCH_CONFLICT",
        repair: { id: "fix-batch-conflict", params: { reason, entries: [0, 1], ...params } },
      },
    ],
  });
  const coreOf = (h: ReturnType<typeof fixture>) =>
    createCatalogInstancesV1({ program: null, files: h.files, resolveItem: h.resolveItem });

  it("plans a removal entry as the removal tool plans it, and reports its rows", () => {
    const h = fixture();
    const core = coreOf(h);
    const alone = core.remove("i:one", { edges: [] });
    if (alone.kind !== "planned") throw new Error(JSON.stringify(alone));
    const plan = planned(core.batch([removing(["i:one"])]));
    expect(plan.operations).toEqual(alone.operations);
    expect(plan.files).toEqual(alone.files);
    expect(plan.entries).toEqual([{ changed: true, at: 0, removal: alone.removal }]);
  });

  it("refuses a removed hand-written declaration that holds another instance's mount, and removes it with the instance it mounts", () => {
    const h = fixture();
    const core = coreOf(h);
    const app = statement(h.saved, "src/app.tsx", "App");
    expect(core.batch([removing([], [], { declarations: [app] })])).toMatchObject({
      kind: "refused",
      entries: [0],
      diagnostics: [
        {
          code: "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
          repair: {
            params: {
              id: "decl:app#App",
              reason: "holds-mount",
              instance: "i:one",
              sites: ["src/app.tsx#App"],
            },
          },
        },
      ],
    });
    // Mounts inside one removal are no concern. The module goes with its last code and the comment App owns.
    const plan = planned(core.batch([removing(["i:one"], [], { declarations: [app] })]));
    expect(plan).toMatchObject({
      removed: ["src/app.tsx"],
      entries: [{ changed: true, removal: { instances: ["i:one"], kept: [] } }],
    });
    expect(applyPlan(h.saved, plan).map((file) => file.path)).not.toContain("src/app.tsx");
  });

  it("drops a collection edge out of a declaration an earlier entry rewrote, and only an earlier one", () => {
    const store = singleFixture(
      'import { collection } from "karst/db"; import { hole } from "karst/templates"; export const Store = collection(hole<string>("name"), { title: { type: "text", required: true } });',
      { name: { kind: "literal", value: "notes" } },
      'export const listed: string = "notes"; export default function App() { return <main />; }',
      true,
    );
    const core = createCatalogInstancesV1({
      program: null,
      files: store.files,
      resolveItem: store.resolveItem,
    });
    const remove = removing(["i:single"], [], {
      collections: "remove",
      edges: [{ kind: "reads", from: "decl:app#listed", to: "collection:notes" }],
    });
    const rewrite = {
      kind: "nf-edit" as const,
      operations: [
        {
          kind: "declaration.replace" as const,
          target: statement(store.saved, "src/app.tsx", "listed"),
          source: 'export const listed: string = "other";',
        },
      ],
    };
    expect(planned(core.batch([rewrite, remove])).entries).toMatchObject([
      { changed: true },
      { changed: true, removal: { collections: ["notes"] } },
    ]);
    const used = {
      kind: "refused",
      entries: [0],
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: {
            params: { id: "i:single", references: ["decl:app#listed -> collection:notes"] },
          },
        },
      ],
    };
    expect(core.batch([remove])).toMatchObject(used);
    expect(core.batch([remove, rewrite])).toMatchObject(used);
  });

  it("keeps a collection read out of a declaration an earlier entry rewrote or moved while it still names the collection", () => {
    const notes =
      'import { collection } from "karst/db"; export const Notes = collection("notes", { title: { type: "text", required: true } });';
    // An update that relabels the reading instance rewrites its root's statement, record included.
    const single = singleFixture(
      'import { hole } from "karst/templates"; export function Template() { const c: string = "notes"; return <div title={c}>{hole<string>("label")}</div>; }',
      { label: literal("One") },
      `${notes} export default function App() { return <main />; }`,
    );
    const core = createCatalogInstancesV1({
      program: null,
      files: single.files,
      resolveItem: single.resolveItem,
    });
    const remove = removing([], [], {
      declarations: [statement(single.saved, "src/app.tsx", "Notes")],
      edges: [{ kind: "reads", from: "decl:app#Panel", to: "collection:notes" }],
    });
    const relabel = { kind: "update" as const, id: "i:single", fills: { label: literal("Two") } };
    const used = (entry: number, from = "decl:app#Panel") => ({
      kind: "refused",
      entries: [entry],
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: { params: { id: "decl:app#Notes", references: [`${from} -> collection:notes`] } },
        },
      ],
    });
    expect(core.batch([relabel, remove])).toMatchObject(used(1));
    expect(core.batch([remove, relabel])).toMatchObject(used(0));
    // A move to another module carries the reading declaration along: its node id names the old module.
    const authored = [
      {
        path: "src/app.tsx",
        source: `${notes}\nfunction Card() { const c: string = "notes"; return <b title={c}>card</b>; }\nexport default function App() { return <main><Card /></main>; }\n`,
      },
      {
        path: "src/other.tsx",
        source: "export function Other() { return <section></section>; }\n",
      },
    ];
    const moving = createCatalogInstancesV1({
      program: null,
      files: normalize(authored).files,
      resolveItem: () => undefined,
    });
    const move = {
      kind: "nf-edit" as const,
      operations: [
        {
          kind: "jsx.move" as const,
          target: element(authored, "src/app.tsx", "Card"),
          parent: element(authored, "src/other.tsx", "section"),
          placement: { kind: "last" as const },
        },
      ],
    };
    expect(text(apply(authored, moving.batch([move])), "src/other.tsx")).toContain(
      "function Card()",
    );
    expect(
      moving.batch([
        move,
        removing([], [], {
          declarations: [statement(authored, "src/app.tsx", "Notes")],
          edges: [{ kind: "reads", from: "decl:app#Card", to: "collection:notes" }],
        }),
      ]),
    ).toMatchObject(used(1, "decl:app#Card"));
  });

  it("lists a link out of code an earlier entry rewrote as dead while it still names the removed route", () => {
    const p = pageFixture("clean");
    const core = p.core(p.saved);
    const remove = removing(["i:pg"], [], {
      edges: [{ kind: "links-to", from: "decl:app#Footer", to: "route:/things" }],
    });
    const link = element(p.saved, "src/app.tsx", "a", p.normalize(p.saved).files);
    const restyled = {
      kind: "nf-edit" as const,
      operations: [
        { kind: "jsx.property.set" as const, target: link, name: "class", valueExpression: '"x"' },
      ],
    };
    const retargeted = {
      kind: "nf-edit" as const,
      operations: [
        { kind: "jsx.property.set" as const, target: link, name: "href", valueExpression: '"/"' },
      ],
    };
    expect(planned(core.batch([restyled, remove])).entries[1]).toMatchObject({
      removal: { deadLinks: [{ from: "decl:app#Footer", to: "route:/things" }] },
    });
    expect(planned(core.batch([retargeted, remove])).entries[1]).toMatchObject({
      removal: { deadLinks: [] },
    });
  });

  it("updates one tree and removes another in one batch, as two saves would; correspondence pairs the basis with the final candidate", () => {
    const g = groupUpdateFixture();
    const saved = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const core = g.core(saved);
    const side = { kind: "update" as const, id: "i:side", fills: { label: literal("Own") } };
    const plan = planned(core.batch([side, removing([], ["a:grp"])]));
    expect(plan.entries).toMatchObject([
      { changed: true, at: 0 },
      {
        changed: true,
        removal: {
          instances: ["i:grp"],
          assembly: { id: "a:grp", removed: ["main"], kept: [{ part: "side", state: "detached" }] },
        },
      },
    ]);
    const after = applyPlan(saved, plan);
    const first = applyPlan(saved, core.query(side));
    expect(byPath(after)).toEqual(
      byPath(applyPlan(first, g.core(first).removeAssembly("a:grp", { edges: [] }))),
    );
    expect(g.core(after).list()).toMatchObject({
      kind: "listed",
      instances: [{ id: "i:side", status: { integrity: "clean" } }],
    });
    expect(after.map((file) => file.path)).not.toContain("src/Group.assembly.ts");
    const basis = normalize(saved).files,
      final = normalize(after).files;
    const at = (
      files: readonly NormFile[],
      site: { modulePath: string; occurrence: readonly number[] },
    ) => nodeAtPath(files.find((file) => file.path === site.modulePath)!.nf, site.occurrence);
    expect(plan.sourceRelation!.catalogPairs.length).toBeGreaterThan(0);
    for (const pair of plan.sourceRelation!.catalogPairs)
      expect(at(final, pair.next)!.id).toBe(at(basis, pair.previous)!.id);
    // The removed instance's state sites have no successor.
    expect(plan.sourceRelation!.catalogResets.previous.length).toBeGreaterThan(0);
    for (const site of plan.sourceRelation!.catalogResets.previous)
      expect(at(basis, site)).toBeDefined();
  });

  it("refuses an update and a removal of one instance or assembly, or two removals of one (KST_BATCH_CONFLICT same-instance, same-assembly)", () => {
    const g = groupUpdateFixture();
    const saved = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const core = g.core(saved);
    const side = { kind: "update" as const, id: "i:side", fills: { label: literal("Own") } };
    for (const entries of [
      [side, removing(["i:side"])],
      [removing(["i:side"]), side],
    ]) {
      expect(core.batch(entries)).toMatchObject({
        ...conflict("same-instance", { id: "i:side" }),
        diagnostics: [
          {
            message: expect.stringContaining(
              "update template instance i:side, which the removal removes",
            ),
          },
        ],
      });
    }
    expect(core.batch([removing(["i:side"]), removing(["i:side"])])).toMatchObject(
      conflict("same-instance", { id: "i:side" }),
    );
    const group = { kind: "assembly-update" as const, id: "a:grp", params: { title: "Board" } };
    for (const entries of [
      [group, removing([], ["a:grp"])],
      [removing([], ["a:grp"]), group],
    ]) {
      expect(core.batch(entries)).toMatchObject(conflict("same-assembly", { id: "a:grp" }));
    }
    // A part an assembly removal removes is that removal's object too.
    expect(
      g.core(g.saved).batch([{ ...side, override: true }, removing([], ["a:grp"])]),
    ).toMatchObject(conflict("same-instance", { id: "i:side" }));
  });

  it("refuses an update of a navigation instance a removal drops a menu item from, in either order (KST_BATCH_CONFLICT nav-update)", () => {
    const p = pageFixture("clean");
    const core = p.core(p.saved);
    const nav = {
      kind: "update" as const,
      id: "i:nav",
      fills: {
        items: {
          kind: "literal" as const,
          value: [
            { label: "Home", href: "/" },
            { label: "Things", href: "/things" },
            { label: "More", href: "/more" },
          ],
        },
      },
    };
    for (const entries of [
      [nav, removing(["i:pg"])],
      [removing(["i:pg"]), nav],
    ])
      expect(core.batch(entries)).toMatchObject(conflict("nav-update", { instance: "i:nav" }));
    expect(planned(core.batch([removing(["i:pg"])])).entries).toMatchObject([
      { changed: true, removal: { menu: [{ instance: "i:nav", how: "fills" }] } },
    ]);
  });

  it("drops two removals' menu items from one clean navigation instance in one update", () => {
    const p = pageFixture("clean", false, "things", true);
    const core = p.core(p.saved);
    const plan = planned(core.batch([removing(["i:pg"]), removing(["i:pg2"])]));
    const menu = { menu: [{ instance: "i:nav", how: "fills" }] };
    expect(plan.entries).toMatchObject([
      { changed: true, removal: { routes: ["/things"], ...menu } },
      { changed: true, removal: { routes: ["/others"], ...menu } },
    ]);
    expect(plan.operations!.filter((row) => row.kind === "instance.update")).toHaveLength(1);
    const after = applyPlan(p.saved, plan);
    expect(byPath(after)).toEqual(
      byPath(apply(p.saved, core.batch([removing(["i:pg", "i:pg2"])]))),
    );
    expect(text(after, "src/Shell.tsx")).not.toMatch(/\/things|\/others/u);
    expect(p.core(after).read("i:nav")).toMatchObject({
      kind: "read",
      instance: {
        status: { integrity: "clean" },
        record: { fills: { items: { value: [{ label: "Home", href: "/" }] } } },
      },
    });
  });

  it("refuses an entry that edits, tags or places into code a removal removes, in either order (KST_BATCH_CONFLICT removed-target)", () => {
    const h = fixture();
    const core = coreOf(h);
    // An element of a removed member, the root's tag, and the JSX use the removal takes away.
    for (const other of [
      classed(element(h.saved, "src/app.tsx", "b")),
      tagged(statement(h.saved, "src/app.tsx", "Panel")),
      classed(element(h.saved, "src/app.tsx", "Panel")),
    ]) {
      for (const entries of [
        [other, removing(["i:one"])],
        [removing(["i:one"]), other],
      ]) {
        expect(core.batch(entries), other.kind).toMatchObject(
          conflict("removed-target", { id: "i:one", path: "src/app.tsx" }),
        );
      }
    }
    // The element holding the use stays.
    expect(
      text(
        apply(
          h.saved,
          core.batch([classed(element(h.saved, "src/app.tsx", "main")), removing(["i:one"])]),
        ),
        "src/app.tsx",
      ),
    ).toMatch(/<main class="x"\s*\/>/u);
    const g = groupUpdateFixture();
    const saved = applyPlan(g.saved, g.core(g.saved).detachAssembly("a:grp", "side"));
    const into = {
      kind: "assembly-update" as const,
      id: "a:grp",
      params: { withZside: true },
      placements: {
        zside: {
          kind: "jsx" as const,
          path: "src/app.tsx",
          parent: { kind: "component" as const, path: "src/app.tsx", name: "Side" },
          placement: { kind: "last" as const },
        },
      },
    };
    for (const entries of [
      [into, removing(["i:side"])],
      [removing(["i:side"]), into],
    ]) {
      expect(g.core(saved).batch(entries)).toMatchObject(
        conflict("removed-target", { id: "i:side", part: "zside", path: "src/app.tsx" }),
      );
    }
  });

  it("reads the module rule on the final candidate: code another entry adds keeps the module, and a tag on a module it removes refuses", () => {
    const h = fixture(source, undefined, {
      kind: "module",
      path: "src/panel.tsx",
      export: "named",
    });
    const core = coreOf(h);
    expect(core.batch([removing(["i:one"])])).toMatchObject({
      kind: "planned",
      removed: ["src/panel.tsx"],
      entries: [{ removal: { kept: [] } }],
    });
    const add = {
      kind: "nf-edit" as const,
      operations: [
        {
          kind: "declaration.create" as const,
          owner: { kind: "module" as const, path: "src/panel.tsx" },
          placement: { kind: "start" as const },
          source: "export const kept: number = 1;",
        },
      ],
    };
    for (const entries of [
      [removing(["i:one"]), add],
      [add, removing(["i:one"])],
    ]) {
      const plan = planned(core.batch(entries));
      expect(plan).not.toHaveProperty("removed");
      expect(plan.entries[entries[0] === add ? 1 : 0]).toMatchObject({
        removal: { kept: [{ path: "src/panel.tsx", reason: "code" }] },
      });
      const after = text(applyPlan(h.saved, plan), "src/panel.tsx")!;
      expect(after).toContain("export const kept");
      expect(after).not.toContain("Panel");
    }
    for (const entries of [
      [tagged({ kind: "module", path: "src/panel.tsx" }), removing(["i:one"])],
      [removing(["i:one"]), tagged({ kind: "module", path: "src/panel.tsx" })],
    ]) {
      expect(core.batch(entries)).toMatchObject(
        conflict("removed-target", { id: "i:one", path: "src/panel.tsx" }),
      );
    }
  });

  it("removes a module after the last entry that changes it, when two entries leave it empty together", () => {
    const h = fixture(
      [...source, { path: "src/panel.tsx", source: "export const extra: number = 1;\n" }],
      undefined,
      { kind: "declaration", path: "src/panel.tsx", export: "named" },
    );
    const core = coreOf(h);
    const extra = statement(h.saved, "src/panel.tsx", "extra");
    const handWritten = removing([], [], { declarations: [extra] });
    const deleted = {
      kind: "nf-edit" as const,
      operations: [{ kind: "declaration.remove" as const, target: extra }],
    };
    for (const entries of [
      [removing(["i:one"]), handWritten],
      [handWritten, removing(["i:one"])],
      [removing(["i:one"]), deleted],
    ]) {
      const plan = planned(core.batch(entries));
      expect(plan.removed).toEqual(["src/panel.tsx"]);
      // The module goes with the second entry's operations, which follow the first's.
      const at = plan.operations!.findIndex((row) => row.kind === "module.remove");
      expect(plan.entries[1]).toMatchObject({ changed: true });
      expect(at).toBeGreaterThanOrEqual((plan.entries[1] as { readonly at: number }).at);
      expect(applyPlan(h.saved, plan).map((file) => file.path)).not.toContain("src/panel.tsx");
    }
  });

  it("names both entries when code takes away the declaration an area entry tags, and an executor refusal's index names its entry", () => {
    const authored = [
      {
        path: "src/app.tsx",
        source:
          "function Card() { return <b>card</b>; }\nexport default function App() { return <main><Card /></main>; }\n",
      },
      {
        path: "src/other.tsx",
        source: "export function Other() { return <section></section>; }\n",
      },
    ];
    const core = createCatalogInstancesV1({
      program: null,
      files: normalize(authored).files,
      resolveItem: () => undefined,
    });
    const tag = tagged(statement(authored, "src/app.tsx", "Card"));
    const move = {
      kind: "nf-edit" as const,
      operations: [
        {
          kind: "jsx.move" as const,
          target: element(authored, "src/app.tsx", "Card"),
          parent: element(authored, "src/other.tsx", "section"),
          placement: { kind: "last" as const },
        },
      ],
    };
    for (const entries of [
      [tag, move],
      [move, tag],
    ])
      expect(core.batch(entries)).toMatchObject(conflict("removed-target", {}));
    // The area entry's operations run first: the refused operation is the batch's second, and entry 0's.
    const held = {
      kind: "nf-edit" as const,
      operations: [
        { kind: "jsx.remove" as const, target: element(authored, "src/app.tsx", "main") },
      ],
    };
    expect(core.batch([held, tagged(statement(authored, "src/app.tsx", "App"))])).toMatchObject({
      kind: "refused",
      entries: [0],
      diagnostics: [
        { code: "KST_SOURCE_OPERATION_INAPPLICABLE", repair: { params: { index: 0 } } },
      ],
    });
    // An assembly update that turns off a part whose root an area entry tags.
    const g = groupUpdateFixture();
    const root = statement(g.saved, "src/app.tsx", "Side");
    const off = { kind: "assembly-update" as const, id: "a:grp", params: { withSide: false } };
    for (const entries of [
      [tagged(root), off],
      [off, tagged(root)],
    ])
      expect(g.core(g.saved).batch(entries)).toMatchObject(conflict("removed-target", {}));
  });
});

describe("filled page files under file pages", () => {
  type Core = ReturnType<typeof createCatalogInstancesV1>;
  const routing = { directory: "src/routes", pages: "files" } as const;
  const BOOKS = "src/routes/books/index.tsx";
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const authored: Sources = [
    {
      path: "src/router.ts",
      source:
        'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
        'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
    },
    {
      path: "src/routes/index.tsx",
      source: "export default function Home() { return <main>Home</main>; }",
    },
    {
      path: "src/pg.tsx",
      source:
        'import { createSignal } from "solid-js"; import { hole } from "karst/templates";\n/**\n * A list page.\n * @page collection\n */\n' +
        'export function ListPg() { const [n] = createSignal<number>(0); return <section>{n()}{hole<string>("collection")}</section>; }',
    },
  ];
  const table = prepared("src/pg.tsx", "ListPg", normalize(authored).files);
  // A navigation whose items the page links join, as AppShellNav's do.
  const NAV = {
    path: "src/nav.tsx",
    source:
      'import { For } from "solid-js"; import { hole } from "karst/templates"; ' +
      'export function AppShellNav() { return <nav><For each={hole<readonly { label: string; href: string }[]>("items")}>{(item) => <a href={item.href}>{item.label}</a>}</For></nav>; }',
  };
  const navTable = prepared("src/nav.tsx", "AppShellNav", normalize([...authored, NAV]).files);
  const itemOf = (row: TemplateSlotTable) => `library:${row.template.export}`;
  const resolveItem = (item: string) =>
    item === "library:ListPg"
      ? { table, version: catalogTemplateVersionV1(table) }
      : item === "library:AppShellNav"
        ? { table: navTable, version: catalogTemplateVersionV1(navTable) }
        : undefined;
  const blueprint: LibraryBlueprintRecordV1 = {
    name: "Shelf",
    description: "A list page.",
    targets: ["project"],
    version: `v:${"3".repeat(32)}`,
    params: { withPage: { kind: "toggle", default: true } },
    parts: {
      page: { template: "ListPg", when: "withPage", fills: { collection: literal("books") } },
    },
  };
  /** As the adapter places a page under file pages: a default-export module at its route file, with `route.info`. */
  const pageFill = (
    files: readonly NormFile[],
    key: string,
    name: string,
    collection: string,
    path: string,
    assembly?: { readonly id: string; readonly part: string },
  ) => {
    const filled = fillTemplate(
      table,
      { collection: literal(collection) },
      { program: null, instanceKey: key, name, modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    return {
      fill: markCatalogInstanceFillV1(filled, {
        id: `i:${key}`,
        table,
        files,
        path,
        itemOf,
        ...(assembly === undefined ? {} : { assembly }),
      }),
      placement: {
        kind: "module" as const,
        path,
        export: "default" as const,
        info: { list: collection },
      },
    };
  };
  const placed = (
    saved: Sources,
    key: string,
    name: string,
    collection: string,
    path: string,
    assembly?: { readonly id: string; readonly part: string },
  ): Sources => {
    const files = normalize(saved).files;
    const { fill, placement } = pageFill(files, key, name, collection, path, assembly);
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(fill, placement),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    return [...saved, ...outcome.changed.map((row) => ({ path: row.path, source: row.text }))];
  };
  /** The placements the adapter was asked for. */
  const asked: (FilledTemplatePlacement | undefined)[] = [];
  const core = (sources: Sources, history?: CatalogHistoryPortV1) =>
    assemblyCore(
      createCatalogInstancesV1({
        program: null,
        files: normalize(sources).files,
        resolveItem,
        itemOf,
        routing,
        resolveBlueprint: (name) => (name === blueprint.name ? blueprint : undefined),
        placePart: (request) => {
          asked.push(request.placement);
          const at = request.placement as Extract<FilledTemplatePlacement, { kind: "route" }>;
          const collection = request.fills.collection as { readonly value: string };
          const { fill, placement } = pageFill(
            request.files,
            request.instanceKey,
            request.name ?? "BooksPage",
            collection.value,
            at.path,
            request.assembly,
          );
          return { kind: "placed", fill, placement };
        },
        ...(history === undefined ? {} : { history }),
      }),
      "a:shelf",
    );
  const read = (of: Core, id: string) => {
    const result = of.read(id);
    if (result.kind !== "read") throw new Error(JSON.stringify(result));
    return result.instance;
  };
  const text = (sources: Sources, path: string) =>
    sources.find((file) => file.path === path)?.source;
  const standalone = placed(authored, "list", "NotesPage", "notes", "src/routes/notes/index.tsx");
  const record = catalogAssemblyRecordV1({
    id: "a:shelf",
    blueprint: { name: blueprint.name, version: blueprint.version },
    params: { withPage: true },
    borrowed: {},
    parts: {
      page: { state: "present", instance: "i:pg", placement: { kind: "route", path: BOOKS } },
    },
  });
  const assembled: Sources = [
    ...placed(authored, "pg", "BooksPage", "books", BOOKS, { id: "a:shelf", part: "page" }),
    { path: "src/Shelf.assembly.ts", source: assemblyModule(record) },
  ];

  it("rewrites the page file's route.info when the page's collection changes", () => {
    expect(text(standalone, "src/routes/notes/index.tsx")).toMatch(
      /export const route = \{\s*info: \{\s*list: "notes"\s*\}\s*\}/u,
    );
    const plan = core(standalone).update("i:list", { fills: { collection: literal("tasks") } });
    expect(plan.kind === "planned" && plan.operations!.map((row) => row.kind)).toEqual([
      "module.import.ensure",
      "instance.update",
      "expression.replace",
    ]);
    const updated = applyPlan(standalone, plan);
    expect(text(updated, "src/routes/notes/index.tsx")).toMatch(
      /export const route = \{\s*info: \{\s*list: "tasks"\s*\}\s*\}/u,
    );
    expect(read(core(updated), "i:list").status.integrity).toBe("clean");
  });

  it("removes a page instance with its page file and lists its route", () => {
    const plan = core(standalone).remove("i:list", { edges: [] });
    expect(plan).toMatchObject({
      kind: "planned",
      removed: ["src/routes/notes/index.tsx"],
      removal: { instances: ["i:list"], routes: ["/notes"], kept: [] },
    });
    const removed = applyPlan(standalone, plan);
    expect(text(removed, "src/routes/notes/index.tsx")).toBeUndefined();
    expect(text(removed, "src/routes/index.tsx")).toBeDefined();
  });

  it("recreates a diverged page part from history into its page file, with its route.info", async () => {
    const edited = editIn(
      assembled,
      "BooksPage",
      "createSignal<number>(0)",
      "createSignal<number>(5)",
    );
    const before = read(core(edited), "i:pg");
    expect(before.status.integrity).toBe("diverged");
    // The page file is deleted by hand.
    const gone = edited.filter((file) => file.path !== BOOKS);
    expect(core(gone).held().parts.page!.state).toBe("missing");
    const plan = await core(gone, historyOn(normalize, [gone, edited])).recreate("page");
    const back = applyPlan(gone, plan);
    const page = text(back, BOOKS)!;
    expect(page).toMatch(/export const route = \{\s*info: \{\s*list: "books"\s*\}\s*\}/u);
    expect(page).toContain("export default function BooksPage()");
    expect(page).toContain("createSignal<number>(5)");
    const restored = read(core(back), "i:pg");
    expect(restored).toMatchObject({ status: { integrity: "diverged" }, members: before.members });
    expect(restored.record).toEqual(before.record);
  });

  it("turns a page part off, which removes its page file, and on again at its stored page file", () => {
    const off = core(assembled).group({ params: { withPage: false } });
    expect(off).toMatchObject({ kind: "planned", removed: [BOOKS] });
    const without = applyPlan(assembled, off);
    expect(text(without, BOOKS)).toBeUndefined();
    expect(core(without).held().parts.page).toMatchObject({
      state: "off",
      placement: { kind: "route", path: BOOKS },
    });
    asked.length = 0;
    const on = core(without).group({ params: { withPage: true } });
    // The page goes back to its stored file: the adapter writes it as its default export.
    expect(asked).toEqual([{ kind: "route", path: BOOKS }]);
    const back = applyPlan(without, on);
    expect(text(back, BOOKS)).toMatch(
      /export const route = \{\s*info: \{\s*list: "books"\s*\}\s*\}/u,
    );
    expect(text(back, BOOKS)).toContain("export default function BooksPage()");
    expect(core(back).held().parts.page).toMatchObject({
      state: "present",
      placement: { kind: "route", path: BOOKS },
    });
    expect(read(core(back), core(back).held().parts.page!.instance!).status.integrity).toBe(
      "clean",
    );
  });

  /** `saved` with the navigation template and a clean instance of it, `i:nav`, listing `links`. */
  const withNav = (saved: Sources, links: readonly { label: string; href: string }[]): Sources => {
    const sources = [...saved, NAV];
    const files = normalize(sources).files;
    const path = "src/components/app-nav.tsx";
    const filled = fillTemplate(
      navTable,
      { items: { kind: "literal", value: links as JsonValue } },
      { program: null, instanceKey: "nav", name: "AppShellNav", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const fill = markCatalogInstanceFillV1(filled, {
      id: "i:nav",
      table: navTable,
      files,
      path,
      itemOf,
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files,
      operations: placeFilledTemplate(fill, { kind: "module", path, export: "named" }),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    return [...sources, ...outcome.changed.map((row) => ({ path: row.path, source: row.text }))];
  };
  const navItems = (sources: Sources) => {
    const nav = read(core(sources), "i:nav");
    expect(nav.status.integrity).toBe("clean");
    return (nav.record.fills.items as { readonly value: unknown }).value;
  };
  const HOME = { label: "Home", href: "/" };

  it("drops a removed page's item from a clean navigation instance", () => {
    const listed = withNav(standalone, [HOME, { label: "Notes", href: "/notes" }]);
    const removed = applyPlan(listed, core(listed).remove("i:list", { edges: [] }));
    expect(text(removed, "src/routes/notes/index.tsx")).toBeUndefined();
    expect(navItems(removed)).toEqual([HOME]);
  });

  it("drops a page part's item when the part goes off, and links it again when it comes back on", () => {
    const listed = withNav(assembled, [HOME, { label: "Books", href: "/books" }]);
    const without = applyPlan(listed, core(listed).group({ params: { withPage: false } }));
    expect(text(without, BOOKS)).toBeUndefined();
    expect(navItems(without)).toEqual([HOME]);
    const back = applyPlan(without, core(without).group({ params: { withPage: true } }));
    expect(text(back, BOOKS)).toContain("export default function BooksPage()");
    expect(navItems(back)).toEqual([HOME, { label: "Books", href: "/books" }]);
  });

  /** `standalone` with the page file's route export rewritten by `edit`. */
  const routeExport = (edit: (route: string) => string): Sources =>
    standalone.map((file) =>
      file.path !== "src/routes/notes/index.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(/export const route = (\{.*\});/u, (_, object) =>
              edit(object as string),
            ),
          },
    );

  it("rewrites info inside defineFileRoute, and refuses KST_ROUTE_RECORD_MISMATCH for an info it cannot read", () => {
    const defined = routeExport(
      (object) =>
        `import { defineFileRoute } from "@solidjs/router/fs";\nexport const route = defineFileRoute("/notes", ${object});`,
    );
    expect(text(defined, "src/routes/notes/index.tsx")).toContain('defineFileRoute("/notes", {');
    const updated = applyPlan(
      defined,
      core(defined).update("i:list", { fills: { collection: literal("tasks") } }),
    );
    expect(text(updated, "src/routes/notes/index.tsx")).toMatch(
      /export const route = defineFileRoute\("\/notes", \{\s*info: \{\s*list: "tasks"\s*\}\s*\}\);/u,
    );
    // A list a name holds is no string literal: the update refuses rather than leave it stale.
    const named = routeExport(
      () => 'const NOTES = "notes";\nexport const route = { info: { list: NOTES } };',
    );
    expect(core(named).update("i:list", { fills: { collection: literal("tasks") } })).toMatchObject(
      {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ROUTE_RECORD_MISMATCH",
            repair: {
              id: "fix-route-record",
              params: { path: "/notes", file: "src/routes/notes/index.tsx", collection: "tasks" },
            },
          },
        ],
      },
    );
  });

  it("refuses turning off a page part whose file became a layout, and a comment on its route export", () => {
    // The part's page at `src/routes/books.tsx`, which a page under `src/routes/books/` makes a layout.
    const SHELF = "src/routes/books.tsx";
    const atShelf = catalogAssemblyRecordV1({
      id: "a:shelf",
      blueprint: { name: blueprint.name, version: blueprint.version },
      params: { withPage: true },
      borrowed: {},
      parts: {
        page: { state: "present", instance: "i:pg", placement: { kind: "route", path: SHELF } },
      },
    });
    const layout: Sources = [
      ...placed(authored, "pg", "BooksPage", "books", SHELF, { id: "a:shelf", part: "page" }),
      { path: "src/Shelf.assembly.ts", source: assemblyModule(atShelf) },
      {
        path: "src/routes/books/[id].tsx",
        source: "export default function Book() { return <p>book</p>; }",
      },
    ];
    expect(
      nfFileRoutePageRowsV1(normalize(layout).files, routing).find((row) => row.file === SHELF)
        ?.role,
    ).toBe("layout");
    expect(core(layout).group({ params: { withPage: false } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVAL_LEAVES_DEPENDENTS",
          repair: { params: { reason: "file-page", path: SHELF, id: "i:pg" } },
        },
      ],
    });
    const commented = assembled.map((file) =>
      file.path !== BOOKS
        ? file
        : {
            ...file,
            source: file.source.replace(
              "export const route",
              "// The shelf's list.\nexport const route",
            ),
          },
    );
    expect(text(commented, BOOKS)).toContain("// The shelf's list.");
    // As a comment on a member does.
    expect(core(commented).group({ params: { withPage: false } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE", repair: { params: { path: BOOKS } } },
      ],
    });
  });

  it("restores a diverged page part only at the page file its placement's URL takes", async () => {
    const edited = editIn(
      assembled,
      "BooksPage",
      "createSignal<number>(0)",
      "createSignal<number>(5)",
    );
    const gone = edited.filter((file) => file.path !== BOOKS);
    const restore = (placement: FilledTemplatePlacement) =>
      core(gone, historyOn(normalize, [gone, edited])).recreate("page", {
        placements: { page: placement },
      });
    expect(await restore({ kind: "route", path: "src/routes/shelf.tsx" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message:
            "Assembly part page cannot be recreated: the page at /shelf is src/routes/shelf/index.tsx, " +
            "not src/routes/shelf.tsx; place it at src/routes/shelf/index.tsx",
        },
      ],
    });
    // `/` is the home page's.
    expect(await restore({ kind: "route", path: "src/routes/index.tsx" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message: expect.stringContaining("taken by src/routes/index.tsx"),
        },
      ],
    });
    const plan = await restore({ kind: "route", path: "src/routes/shelf/index.tsx" });
    expect(text(applyPlan(gone, plan), "src/routes/shelf/index.tsx")).toContain(
      "export default function BooksPage()",
    );
  });

  it("refuses KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE to turn a page part on when another file took its stored page file", () => {
    const without = applyPlan(assembled, core(assembled).group({ params: { withPage: false } }));
    const taken: Sources = [
      ...without,
      { path: BOOKS, source: "export default function Mine() { return <p>mine</p>; }" },
    ];
    expect(core(taken).group({ params: { withPage: true } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
          repair: { params: { part: "page", reason: "unresolved" } },
        },
      ],
    });
  });
});
