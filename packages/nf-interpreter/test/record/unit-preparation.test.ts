/**
 * Per-unit preparation: unit and record bytes depend
 * only on the inputs they consume, so equal inputs give equal ids, an edit elsewhere keeps a
 * unit's bytes, and an ESM-only edit keeps every unit and the record.
 */
import { CANONICAL_DIGEST_HEX_LENGTH, canonicalJsonText } from "@karst/crypto";
import { describe, expect, it } from "vitest";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  RELAXED_PROFILE_ID,
  buildDeclIndex,
  declarationLocalNames,
  encodeNfRecordV1,
  isProjectSpecifier,
  moduleStatements,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type NfDiagnostic,
  type NfExternalTargetRowV1,
  type NfProjectEnvelope,
  type RelaxedNfExecutionProfile,
  type NormNode,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { AuthoredSiteRosterRow, ReleaseImageId } from "@karst/atlas";

import {
  admittedNfClaimOwnerV1,
  assembleNfRecordView,
  deriveNfProjectionsCold,
  relaxedAmbientNames,
  nfResolutionOf,
  nfResolutionOfProject,
  nfUnitHeldSiteRows,
  programInlineServerView,
  prepareNfRecord,
  prepareNfUnit,
  prepareNfUnitsCold,
  updateNfRecord,
  validateNfRecordTables,
  type LinkNfOptions,
  type NfColdPreparationResult,
  type PreparedNfRecord,
  type NfRecordBasis,
  type NfRecordInput,
  type NfRecordResult,
  type NfRecordUpdate,
  type NfProjectionBasis,
  type NfUnitResult,
  type NfProjections,
  type PreparedNfUnit,
} from "@karst/nf-interpreter";
import { canonicalDiagnostics as canonicalDiagnosticsOf } from "../../src/record/link-support";
import { coldAdmit, coldAdmitted, issuerQualify } from "./cold-link";

const PROGRAM_LINK: LinkNfOptions = { jsxTagReferences: true, declarationOwnership: true };
const digest = (fill: string) => `b3:${fill.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

async function projectOf(
  sources: Readonly<Record<string, string>>,
  program: readonly string[] = [],
): Promise<NfProjectEnvelope> {
  const project = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      ...(program.length === 0
        ? {}
        : { programAmbient: { modulePaths: new Set(program), names: relaxedAmbientNames() } }),
    },
  );
  return {
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(project.files),
  };
}

function fileOf(project: NfProjectEnvelope, path: string) {
  return project.files.find((file) => file.path === path)!;
}

/** A module-grain server partition owning every declaration of `paths`. */
function owning(
  project: NfProjectEnvelope,
  paths: readonly string[],
  rows: Partial<
    Pick<
      PartitionManifest,
      "entries" | "externalPartitions" | "partitionDependencyEdges" | "environment"
    >
  > = {},
): PartitionManifest {
  return {
    partitionId: "nf",
    projection: "server",
    ownedModules: paths.map((modulePath) => ({
      modulePath,
      moduleId: fileOf(project, modulePath).module.id,
    })),
    owned: paths.flatMap((modulePath) =>
      moduleStatements(fileOf(project, modulePath).module).flatMap((node) =>
        declarationLocalNames(node).map((localName) => ({
          modulePath,
          localName,
          nodeId: node.id,
          cellKind: node.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
        })),
      ),
    ),
    entries: rows.entries ?? [],
    externalPartitions: rows.externalPartitions ?? [],
    partitionDependencyEdges: rows.partitionDependencyEdges ?? [],
    environment: rows.environment ?? [],
  };
}

function cold(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  options?: LinkNfOptions,
): PreparedNfRecord {
  return coldAdmitted(project, manifest, options).prepared;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const unitText = (prepared: PreparedNfRecord, path: string) =>
  text(prepared.units.get(path)!.bytes);

describe("unit identity", () => {
  const A = {
    "app.tsx": `import { helper } from "./tools";
export function entry(value) { return helper(value) + 1; }`,
    "tools.tsx": "export function helper(value) { return value * 2; }",
    "other.tsx": "export function other() { return 3; }",
  };
  const paths = ["app.tsx", "other.tsx", "tools.tsx"];
  const prepare = async (sources: Readonly<Record<string, string>>) => {
    const project = await projectOf(sources);
    return cold(project, owning(project, paths));
  };

  it("gives equal unit and record ids for equal inputs", async () => {
    const first = await prepare(A);
    const second = await prepare(A);
    expect([...second.units].map(([path, unit]) => [path, unit.id])).toEqual(
      [...first.units].map(([path, unit]) => [path, unit.id]),
    );
    expect(second.id).toBe(first.id);
    expect(text(second.recordBytes)).toBe(text(first.recordBytes));
  });

  it("returns to A's bytes after A -> B -> A", async () => {
    const a = await prepare(A);
    const b = await prepare({ ...A, "app.tsx": A["app.tsx"].replace("+ 1", "+ 2") });
    const again = await prepare(A);
    expect(b.units.get("app.tsx")!.id).not.toBe(a.units.get("app.tsx")!.id);
    expect(b.id).not.toBe(a.id);
    expect(unitText(again, "app.tsx")).toBe(unitText(a, "app.tsx"));
    expect(text(again.recordBytes)).toBe(text(a.recordBytes));
  });

  it("keeps a unit's bytes when an unrelated module or an imported body changes", async () => {
    const a = await prepare(A);
    const unrelated = await prepare({ ...A, "other.tsx": "export function other() { return 4; }" });
    expect(unitText(unrelated, "app.tsx")).toBe(unitText(a, "app.tsx"));
    expect(unitText(unrelated, "tools.tsx")).toBe(unitText(a, "tools.tsx"));
    expect(unitText(unrelated, "other.tsx")).not.toBe(unitText(a, "other.tsx"));
    // A body edit of an imported declaration leaves its importer's unit alone.
    const body = await prepare({
      ...A,
      "tools.tsx": "export function helper(value) { return value * 3; }",
    });
    expect(unitText(body, "app.tsx")).toBe(unitText(a, "app.tsx"));
    expect(unitText(body, "tools.tsx")).not.toBe(unitText(a, "tools.tsx"));
    // Only the changed unit's roster entry moves in the record.
    const changed = body.record.units.filter(
      (row, index) => row.unitId !== a.record.units[index]!.unitId,
    );
    expect(changed.map((row) => row.path)).toEqual(["tools.tsx"]);
  });

  it("keeps every unit and the record when only an ESM module changes", async () => {
    const sources = (body: string) => ({
      "app.tsx": `import { fmt } from "./esm";
export function entry(value) { return fmt(value); }`,
      "esm.tsx": `export function fmt(value) { return ${body}; }`,
    });
    const prepareWith = async (body: string) => {
      const project = await projectOf(sources(body));
      const external: ExternalPartitionDependency = {
        localSlot: "app.tsx#fmt",
        importingModulePath: "app.tsx",
        localName: "fmt",
        target: { kind: "same-image", partitionId: "esm:esm.tsx" },
        exportName: "fmt",
        callAbi: "linked-call/1",
      };
      return cold(
        project,
        owning(project, ["app.tsx"], {
          externalPartitions: [external],
          partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "esm:esm.tsx" }],
        }),
      );
    };
    const before = await prepareWith("String(value)");
    const after = await prepareWith("`${value}!`");
    expect(unitText(after, "app.tsx")).toBe(unitText(before, "app.tsx"));
    expect(text(after.recordBytes)).toBe(text(before.recordBytes));
    expect(after.id).toBe(before.id);
    expect(after.record.externalTargets).toEqual([
      {
        slot: "app.tsx#fmt",
        target: { kind: "same-image", partitionId: "esm:esm.tsx" },
        targetModulePath: "esm.tsx",
        exportName: "fmt",
        bindingKind: "value",
        callAbi: "linked-call/1",
      },
    ]);
    // The view's target is the record's: no ESM artifact digest.
    expect(after.view.bindings).toContainEqual(
      expect.objectContaining({
        kind: "external-export",
        target: { kind: "same-image", partitionId: "esm:esm.tsx" },
      }),
    );
    expect(after.view.project.files.map((file) => file.path)).toEqual(["app.tsx"]);
  });
});

describe("used rows", () => {
  it("keeps the external and environment rows a binding uses", async () => {
    // `Spare` and `Card` are read only as JSX tags: value rows the unit does not bind.
    const project = await projectOf({
      "app.tsx": `import { helper, Spare } from "./tools";
import { currentUser } from "karst/auth";
import { Card } from "ui-kit";
export function entry(value) { const view = <Card><Spare /></Card>; return helper(value) + currentUser(); }`,
      "tools.tsx": `export function helper(value) { return value + 1; }
export function Spare() { return <b />; }`,
    });
    const target = { kind: "same-image" as const, partitionId: "base" };
    const externals: ExternalPartitionDependency[] = ["helper", "Spare"].map((name) => ({
      localSlot: `base-${name}`,
      importingModulePath: "app.tsx",
      localName: name,
      target,
      exportName: name,
      callAbi: "linked-call/1",
    }));
    const environment: EnvironmentBindingRequirement[] = [
      {
        localSlot: "auth-currentUser",
        importingModulePath: "app.tsx",
        localName: "currentUser",
        specifier: "karst/auth",
        importedName: "currentUser",
        bindingClass: "capability",
      },
      {
        localSlot: "kit-Card",
        importingModulePath: "app.tsx",
        localName: "Card",
        specifier: "ui-kit",
        importedName: "Card",
        bindingClass: "library",
      },
    ];
    const manifest = owning(project, ["app.tsx"], {
      externalPartitions: externals,
      environment,
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    });

    const unit = cold(project, manifest);
    const bound = new Set(
      unit.view.bindings.map((binding) => `${binding.from.modulePath}#${binding.from.localName}`),
    );
    const selected = <
      T extends { readonly importingModulePath: string; readonly localName: string },
    >(
      rows: readonly T[],
    ) => rows.filter((row) => bound.has(`${row.importingModulePath}#${row.localName}`));
    expect(unit.manifest.externalPartitions).toEqual(selected(externals));
    expect(unit.manifest.environment).toEqual(selected(environment));
    expect(unit.manifest.externalPartitions.map((row) => row.localName)).toEqual(["helper"]);
    expect(unit.manifest.environment.map((row) => row.localName)).toEqual(["currentUser"]);
    expect(unit.units.get("app.tsx")!.unit.environment).toEqual([
      {
        localSlot: "auth-currentUser",
        localName: "currentUser",
        specifier: "karst/auth",
        importedName: "currentUser",
        bindingClass: "capability",
      },
    ]);
  });
});

const PROGRAM_PATH = "program.tsx";
const APP_IMAGE = Object.freeze({
  kind: "external-image" as const,
  releaseImageId: digest("a") as ReleaseImageId,
  partitionId: "app",
});

function programExecutionProfile(projection: "client" | "server"): RelaxedNfExecutionProfile {
  const posture = {
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic" as const,
  };
  return {
    id: RELAXED_PROFILE_ID,
    projection,
    interpreterAbi: "interpreter/1",
    crossing: "relaxed",
    externalCallAbi: "linked-call/1",
    liveValueAbi: "live-value/1",
    activationResources: posture,
    invocationResources: posture,
  };
}

/** One projection of a single-module program; application imports are external-image links. */
function projectionManifest(
  project: NfProjectEnvelope,
  projections: NfProjections,
  projection: "client" | "server",
  live: readonly string[] = [],
): PartitionManifest {
  const file = fileOf(project, PROGRAM_PATH);
  const crossHost = new Set(projections.crossHostLinks.map((link) => link.localName));
  const external = file.imports.filter(
    (binding) => isProjectSpecifier(binding.specifier) && !crossHost.has(binding.local),
  );
  const partitionId = `program-${projection}`;
  return {
    partitionId,
    projection,
    ownedModules: [{ modulePath: PROGRAM_PATH, moduleId: file.module.id }],
    owned: projections.owners
      .filter((owner) => owner.projection === projection)
      .map(({ modulePath, localName, nodeId, cellKind }) => ({
        modulePath,
        localName,
        nodeId,
        cellKind,
      })),
    entries:
      projection === "server"
        ? projections.serverEntries.map((entry) => ({
            entryId: entry.entryId,
            modulePath: entry.modulePath,
            exportName: entry.localName,
            callAbi: "linked-call/1" as const,
          }))
        : [],
    externalPartitions: external.map((binding): ExternalPartitionDependency => ({
      localSlot: `external:${binding.local}`,
      importingModulePath: PROGRAM_PATH,
      localName: binding.local,
      target: APP_IMAGE,
      exportName: binding.imported,
      callAbi: live.includes(binding.imported) ? "live-value/1" : "linked-call/1",
    })),
    partitionDependencyEdges:
      external.length === 0
        ? []
        : [{ fromPartitionId: partitionId, toPartitionId: APP_IMAGE.partitionId }],
    environment: file.imports
      .filter((binding) => !isProjectSpecifier(binding.specifier))
      .map((binding) => ({
        localSlot: `environment:${binding.local}`,
        importingModulePath: PROGRAM_PATH,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: "capability" as const,
      })),
    crossHostLinks: projection === "client" ? projections.crossHostLinks : [],
  };
}

const APP_MODULE = `export function Row(props: { label: string }) { return <b>{props.label}</b>; }
export function fmt(value: string) { return value.toUpperCase(); }
`;

async function programProject(source: string, view = false) {
  const authored = await projectOf({ [PROGRAM_PATH]: source, "app.tsx": APP_MODULE }, [
    PROGRAM_PATH,
  ]);
  let project = authored;
  if (view) {
    const viewed = programInlineServerView(authored.files, [PROGRAM_PATH]);
    if (!viewed.ok) throw new Error(JSON.stringify(viewed.diagnostics));
    project = { ...authored, files: viewed.files };
  }
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: [PROGRAM_PATH],
    serverPartitionId: "program-server",
  });
  if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
  return { project, projections: derived.projections };
}

function bodyNames(prepared: PreparedNfRecord, node: NormNode): readonly string[] {
  const unit = prepared.units.get(PROGRAM_PATH)!.unit;
  const statements = moduleStatements(node);
  return unit.body.map(
    (index) => declarationLocalNames(statements[index]!).join(",") || statements[index]!.kind,
  );
}

describe("Program declaration-grain units", () => {
  it("keeps each projection's own statements and links client calls to the server entry", async () => {
    const { project, projections } = await programProject(`import { Row } from "./app";
export async function save(id: string) { "use server"; return id; }
export function Panel() { return <button onClick={() => save("x")}><Row label="a" /></button>; }
`);
    const module = fileOf(project, PROGRAM_PATH).module;
    const client = cold(project, projectionManifest(project, projections, "client"), PROGRAM_LINK);
    const server = cold(project, projectionManifest(project, projections, "server"), PROGRAM_LINK);
    expect(bodyNames(client, module)).toEqual(["Panel"]);
    expect(bodyNames(server, module)).toEqual(["save"]);

    const clientUnit = client.units.get(PROGRAM_PATH)!.unit;
    const serverUnit = server.units.get(PROGRAM_PATH)!.unit;
    expect(clientUnit.linkingAbi).toBe("nf-declaration-grain/2");
    expect(clientUnit.crossHost).toEqual([
      expect.objectContaining({
        localName: "save",
        serverModulePath: PROGRAM_PATH,
        serverLocalName: "save",
        entryId: projections.serverEntries[0]!.entryId,
        call: { kind: "program" },
      }),
    ]);
    expect(clientUnit.server).toBeNull();
    expect(clientUnit.summary.exports).toEqual([
      { name: "Panel", bindingKind: "component", callAbi: "linked-call/1" },
    ]);
    expect(client.record.externalTargets).toEqual([
      expect.objectContaining({
        slot: "external:Row",
        targetModulePath: "app.tsx",
        bindingKind: "component",
        target: {
          kind: "external-image",
          partitionId: "app",
          releaseImageId: APP_IMAGE.releaseImageId,
        },
      }),
    ]);
    expect(serverUnit.crossHost).toEqual([]);
    expect(serverUnit.server).toEqual({
      entries: [{ entryId: projections.serverEntries[0]!.entryId, exportName: "save" }],
      routes: [],
      queries: [],
    });
    // `save` is an async `"use server"` function: a server value that reaches it is refused, so
    // its importers' checks read the flag from the summary.
    expect(serverUnit.summary.exports).toEqual([
      {
        name: "save",
        bindingKind: "callable",
        callAbi: "linked-call/1",
        asyncServerRoot: true,
      },
    ]);
    expect(serverUnit.summary.effects).toEqual([]);
    expect(clientUnit.summary.profile).toBe("relaxed");
    // The view also carries each row's call, decoded from its unit.
    expect(client.view.partition.crossHostLinks).toEqual(
      projections.crossHostLinks.map((link) => ({ ...link, call: { kind: "program" } })),
    );
  });

  it("withholds server statements from the client unit at their positions", async () => {
    const { project, projections } = await programProject(`import { Row } from "./app";
export async function save(id: string) { "use server"; return "SERVER-BODY-XYZ" + id; }
export function Panel() { return <button onClick={() => save("x")}><Row label="a" /></button>; }
`);
    const module = fileOf(project, PROGRAM_PATH).module;
    const admitted = coldAdmitted(
      project,
      projectionManifest(project, projections, "client"),
      PROGRAM_LINK,
    );
    const client = admitted.prepared;
    const server = cold(project, projectionManifest(project, projections, "server"), PROGRAM_LINK);
    expect(unitText(client, PROGRAM_PATH)).not.toContain("SERVER-BODY-XYZ");
    expect(unitText(server, PROGRAM_PATH)).toContain("SERVER-BODY-XYZ");

    const prepared = client.units.get(PROGRAM_PATH)!;
    const authored = moduleStatements(module);
    const held = moduleStatements(prepared.node);
    expect(held.map((node) => node.kind)).toEqual(["ImportDecl", "Block", "ComponentDecl"]);
    expect(held[2]).toBe(authored[2]);
    expect(prepared.unit.body).toEqual([2]);
    expect(prepared.unit.moduleId).toBe(prepared.node.id);
    expect(prepared.sourceModuleId).toBe(module.id);
    // Unchanged inputs give the same held module, so a retained unit stays reusable.
    expect(
      cold(project, projectionManifest(project, projections, "client"), PROGRAM_LINK).units.get(
        PROGRAM_PATH,
      )!.node,
    ).toBe(prepared.node);
    expect(server.units.get(PROGRAM_PATH)!.unit.moduleId).toBe(module.id);
    expect(issuerQualify(admitted, [PROGRAM_PATH])).toMatchObject({ ok: true });

    // The unit carries only the site rows of held statements; the module row and imports stay.
    const row = (...path: number[]) =>
      ({ occurrencePath: path.map((index) => ({ index })) }) as unknown as AuthoredSiteRosterRow;
    const sites = [row(), row(0), row(1), row(1, 0), row(2, 1)];
    expect(nfUnitHeldSiteRows(sites, prepared.node)).toEqual([sites[0], sites[1], sites[4]]);
    expect(nfUnitHeldSiteRows(sites, module)).toEqual(sites);
  });

  it("prepares an inline server view module: the reserved root is a server statement", async () => {
    const { project, projections } = await programProject(
      `import { remove } from "karst/db";
export function Panel(props: { rowId: string }) {
  return <button onClick={() => (async (id: string) => { "use server"; await remove({ collection: "projects", id }); return id; })(props.rowId)}>x</button>;
}
`,
      true,
    );
    const module = fileOf(project, PROGRAM_PATH).module;
    const reserved = declarationLocalNames(moduleStatements(module).at(-1)!)[0]!;
    expect(reserved).toMatch(/^\$karstInline_[0-9a-f]{32}$/u);
    const client = cold(project, projectionManifest(project, projections, "client"), PROGRAM_LINK);
    const server = cold(project, projectionManifest(project, projections, "server"), PROGRAM_LINK);
    expect(bodyNames(client, module)).toEqual(["Panel"]);
    expect(bodyNames(server, module)).toEqual([reserved]);
    expect(client.units.get(PROGRAM_PATH)!.unit.crossHost.map((row) => row.localName)).toEqual([
      reserved,
    ]);
    expect(server.units.get(PROGRAM_PATH)!.unit.environment.map((row) => row.localName)).toEqual([
      "remove",
    ]);
    // The unit carries the view module itself, so a host decodes the appended root.
    expect(server.units.get(PROGRAM_PATH)!.unit.moduleId).toBe(module.id);
  });

  it("a client unit binds no name only an inline server body reads, with or without the view", async () => {
    // A collection screen template: `currentUser` is read only inside the `"use server"` loader,
    // so the client host-binding table never needs `karst/auth`. Without the view (application
    // projects) qualification refuses the site itself; the view's server root binds the name.
    const source = `import { currentUser } from "karst/auth";
import { createMemo } from "solid-js";
export function Panel() {
  const load = async () => { "use server"; return currentUser(); };
  const rows = createMemo(() => load());
  return <p>{String(rows())}</p>;
}
`;
    for (const view of [false, true]) {
      const { project, projections } = await programProject(source, view);
      const client = cold(
        project,
        projectionManifest(project, projections, "client"),
        PROGRAM_LINK,
      );
      expect(
        client.manifest.environment.map((row) => row.localName),
        `view: ${view}`,
      ).toEqual(["createMemo"]);
      expect(client.units.get(PROGRAM_PATH)!.unit.bindings.map((row) => row.local)).not.toContain(
        "currentUser",
      );
    }
    const { project, projections } = await programProject(source, true);
    const server = cold(project, projectionManifest(project, projections, "server"), PROGRAM_LINK);
    expect(server.units.get(PROGRAM_PATH)!.unit.environment.map((row) => row.localName)).toEqual([
      "currentUser",
    ]);
  });

  it("qualifies each projection's view at the issuer against the whole project's projections", async () => {
    const { project, projections } = await programProject(`import { Row, fmt } from "./app";
export async function save(id: string) { "use server"; return fmt(id); }
export function Panel() { return <button onClick={() => save(fmt("x"))}><Row label="a" /></button>; }
`);
    for (const projection of ["client", "server"] as const) {
      const manifest = projectionManifest(project, projections, projection);
      const admitted = coldAdmitted(project, manifest, PROGRAM_LINK);
      const view = admittedNfClaimOwnerV1(admitted.record)!.view;
      expect(view.project.files.map((file) => file.path)).toEqual([PROGRAM_PATH]);
      expect(issuerQualify(admitted, [PROGRAM_PATH]), projection).toMatchObject({ ok: true });
    }
  });
});

/**
 * The assembled view's ordering over a two-module program, against rows constructed by
 * hand from the canonical-order rules (`compareOwned`, `compareBindings`, `compareExternal`,
 * `compareEnvironment`, `compareCrossHost`: module path first, bytewise, so uppercase `B.tsx`
 * precedes `a.tsx`; then local name) and the evaluation-order rule (a depth-first post-order over
 * top-level initialization dependencies, roots in path order). The former linker's output is gone
 * for declaration grain, so this is the oracle for it.
 */
describe("Program declaration-grain view order", () => {
  const sources = {
    "a.tsx": `import { remove } from "karst/db";
export const greeting = "hi";
export async function purge(id: string) { "use server"; await remove({ collection: "x", id }); return id; }
`,
    "B.tsx": `import { Row, fmt } from "./app";
import { greeting, purge } from "./a";
const title = greeting + "!";
export async function ping() { "use server"; return purge(fmt("p")); }
export function Panel() { return <button onClick={() => purge(title)}><Row label={title} /></button>; }
`,
    "app.tsx": APP_MODULE,
  };
  const program = ["a.tsx", "B.tsx"];

  function manifestOf(
    project: NfProjectEnvelope,
    projections: NfProjections,
    projection: "client" | "server",
  ): PartitionManifest {
    const partitionId = `program-${projection}`;
    const files = program.map((path) => fileOf(project, path));
    const crossHost = new Set(
      projections.crossHostLinks.map((link) => `${link.importingModulePath}#${link.localName}`),
    );
    // Every application and bare import is a candidate row; preparation keeps the ones used.
    const externals = files.flatMap((file) =>
      file.imports
        .filter(
          (binding) =>
            binding.specifier === "./app.tsx" && !crossHost.has(`${file.path}#${binding.local}`),
        )
        .map((binding): ExternalPartitionDependency => ({
          localSlot: `external:${file.path}#${binding.local}`,
          importingModulePath: file.path,
          localName: binding.local,
          target: APP_IMAGE,
          exportName: binding.imported,
          callAbi: "linked-call/1",
        })),
    );
    return {
      partitionId,
      projection,
      ownedModules: files.map((file) => ({ modulePath: file.path, moduleId: file.module.id })),
      owned: projections.owners
        .filter((owner) => owner.projection === projection)
        .map(({ modulePath, localName, nodeId, cellKind }) => ({
          modulePath,
          localName,
          nodeId,
          cellKind,
        })),
      entries:
        projection === "server"
          ? projections.serverEntries.map((entry) => ({
              entryId: entry.entryId,
              modulePath: entry.modulePath,
              exportName: entry.localName,
              callAbi: "linked-call/1" as const,
            }))
          : [],
      externalPartitions: externals,
      partitionDependencyEdges: [
        { fromPartitionId: partitionId, toPartitionId: APP_IMAGE.partitionId },
      ],
      environment: files.flatMap((file) =>
        file.imports
          .filter((binding) => !isProjectSpecifier(binding.specifier))
          .map((binding) => ({
            localSlot: `environment:${file.path}#${binding.local}`,
            importingModulePath: file.path,
            localName: binding.local,
            specifier: binding.specifier,
            importedName: binding.imported,
            bindingClass: "capability" as const,
          })),
      ),
      crossHostLinks: projection === "client" ? projections.crossHostLinks : [],
    };
  }

  it("orders owned rows, bindings, cross-host rows and initialization as the canonical rules say", async () => {
    const authored = await projectOf(sources, program);
    const derived = deriveNfProjectionsCold({
      project: authored,
      interpretedModulePaths: program,
      serverPartitionId: "program-server",
    });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    const { projections } = derived;
    const nodeId = (modulePath: string, localName: string) =>
      projections.owners.find(
        (owner) => owner.modulePath === modulePath && owner.localName === localName,
      )!.nodeId;
    const entryId = (localName: string) =>
      projections.serverEntries.find((entry) => entry.localName === localName)!.entryId;
    const ref = (modulePath: string, localName: string) => ({ modulePath, localName });
    const app = {
      kind: "external-image",
      releaseImageId: APP_IMAGE.releaseImageId,
      partitionId: "app",
    };
    const view = (projection: "client" | "server") => {
      const prepared = cold(authored, manifestOf(authored, projections, projection), PROGRAM_LINK);
      return assembleNfRecordView(prepared.record, prepared.units);
    };

    // Client: B.tsx (`title`, `Panel`) and a.tsx (`greeting`). `purge` is a cross-host call, `fmt`
    // and `remove` are used by server statements only, so their candidate rows are dropped.
    const client = view("client");
    expect(client.partition.ownedModules.map((row) => row.modulePath)).toEqual(["B.tsx", "a.tsx"]);
    expect(client.partition.owned).toEqual([
      {
        modulePath: "B.tsx",
        localName: "Panel",
        nodeId: nodeId("B.tsx", "Panel"),
        cellKind: "definition",
      },
      {
        modulePath: "B.tsx",
        localName: "title",
        nodeId: nodeId("B.tsx", "title"),
        cellKind: "state",
      },
      {
        modulePath: "a.tsx",
        localName: "greeting",
        nodeId: nodeId("a.tsx", "greeting"),
        cellKind: "state",
      },
    ]);
    expect(
      client.modules.map((module) => [
        module.path,
        module.body.map((node) => declarationLocalNames(node)[0]),
        module.exports.map((row) => row.exportName),
      ]),
    ).toEqual([
      ["B.tsx", ["title", "Panel"], ["Panel"]],
      ["a.tsx", ["greeting"], ["greeting"]],
    ]);
    expect(client.bindings).toEqual([
      {
        kind: "external-export",
        from: ref("B.tsx", "Row"),
        target: app,
        targetModulePath: "app.tsx",
        exportName: "Row",
        callAbi: "linked-call/1",
      },
      { kind: "internal-cell", from: ref("B.tsx", "greeting"), to: ref("a.tsx", "greeting") },
      { kind: "internal-cell", from: ref("B.tsx", "title"), to: ref("B.tsx", "title") },
    ]);
    expect(
      client.partition.externalPartitions.map((row) => [
        row.localSlot,
        row.importingModulePath,
        row.localName,
      ]),
    ).toEqual([["external:B.tsx#Row", "B.tsx", "Row"]]);
    expect(client.partition.environment).toEqual([]);
    expect(client.partition.crossHostLinks).toEqual([
      {
        localSlot: "cross-host:B.tsx#purge",
        importingModulePath: "B.tsx",
        localName: "purge",
        serverPartitionId: "program-server",
        serverModulePath: "a.tsx",
        serverLocalName: "purge",
        entryId: entryId("purge"),
        call: { kind: "program" },
      },
    ]);
    expect(client.entries).toEqual([]);
    // `Panel` is a `function` component, so it is hoisted. B.tsx imports the client-owned
    // `greeting` from a.tsx, so a.tsx evaluates first although it sorts after B.tsx. The import of
    // the server-owned `purge` adds no edge on the client (a cross-host link, not an evaluation).
    expect(client.initialization).toEqual([
      { kind: "allocate", modulePath: "B.tsx" },
      { kind: "allocate", modulePath: "a.tsx" },
      { kind: "hoist", modulePath: "B.tsx", localName: "Panel" },
      ...client.bindings.map((binding) => ({ kind: "alias", binding })),
      { kind: "evaluate", modulePath: "a.tsx" },
      { kind: "evaluate", modulePath: "B.tsx" },
    ]);

    // Server: B.tsx `ping` and a.tsx `purge`; `ping` binds `purge` as an internal cell across modules.
    const server = view("server");
    expect(server.partition.owned).toEqual([
      {
        modulePath: "B.tsx",
        localName: "ping",
        nodeId: nodeId("B.tsx", "ping"),
        cellKind: "definition",
      },
      {
        modulePath: "a.tsx",
        localName: "purge",
        nodeId: nodeId("a.tsx", "purge"),
        cellKind: "definition",
      },
    ]);
    expect(
      server.modules.map((module) => [
        module.path,
        module.body.map((node) => declarationLocalNames(node)[0]),
      ]),
    ).toEqual([
      ["B.tsx", ["ping"]],
      ["a.tsx", ["purge"]],
    ]);
    expect(server.bindings).toEqual([
      {
        kind: "external-export",
        from: ref("B.tsx", "fmt"),
        target: app,
        targetModulePath: "app.tsx",
        exportName: "fmt",
        callAbi: "linked-call/1",
      },
      { kind: "internal-cell", from: ref("B.tsx", "purge"), to: ref("a.tsx", "purge") },
      {
        kind: "environment",
        from: ref("a.tsx", "remove"),
        slot: "environment:a.tsx#remove",
        bindingClass: "capability",
      },
    ]);
    expect(server.partition.environment).toEqual([
      {
        localSlot: "environment:a.tsx#remove",
        importingModulePath: "a.tsx",
        localName: "remove",
        specifier: "karst/db",
        importedName: "remove",
        bindingClass: "capability",
      },
    ]);
    expect(server.partition.crossHostLinks).toEqual([]);
    // Entries order by entry id: `server:B.tsx#...` precedes `server:a.tsx#...`.
    expect(server.entries.map((entry) => [entry.entryId, entry.target])).toEqual([
      [entryId("ping"), ref("B.tsx", "ping")],
      [entryId("purge"), ref("a.tsx", "purge")],
    ]);
    // B.tsx imports the server-owned `purge` from a.tsx (the client-owned `greeting` adds no edge
    // here), so a.tsx evaluates first.
    expect(server.initialization).toEqual([
      { kind: "allocate", modulePath: "B.tsx" },
      { kind: "allocate", modulePath: "a.tsx" },
      { kind: "hoist", modulePath: "B.tsx", localName: "ping" },
      { kind: "hoist", modulePath: "a.tsx", localName: "purge" },
      ...server.bindings.map((binding) => ({ kind: "alias", binding })),
      { kind: "evaluate", modulePath: "a.tsx" },
      { kind: "evaluate", modulePath: "B.tsx" },
    ]);
  });

  it("rebuilds a retained unit's external binding when its record row names another module", async () => {
    const authored = await projectOf(sources, program);
    const derived = deriveNfProjectionsCold({
      project: authored,
      interpretedModulePaths: program,
      serverPartitionId: "program-server",
    });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    const prepared = cold(
      authored,
      manifestOf(authored, derived.projections, "client"),
      PROGRAM_LINK,
    );
    const targetOf = (record: PreparedNfRecord["record"]) =>
      assembleNfRecordView(record, prepared.units).bindings.flatMap((binding) =>
        binding.kind === "external-export" ? [binding.targetModulePath] : [],
      );
    expect(targetOf(prepared.record)).toEqual(["app.tsx"]);
    // The same unit objects under a record whose row names another module exporting `Row`.
    const moved = {
      ...prepared.record,
      externalTargets: prepared.record.externalTargets.map((row) => ({
        ...row,
        targetModulePath: "other.tsx",
      })),
    };
    expect(targetOf(moved)).toEqual(["other.tsx"]);
    expect(targetOf(prepared.record)).toEqual(["app.tsx"]);
  });
});

// ── Summaries, the warm resolution index and record update by changed keys ─────────

/**
 * A small module-grain server record. `esm.tsx` is an ESM module (an external target); every other
 * module is interpreted. The parameters are the change dimensions the record update covers.
 */
interface RecordState {
  readonly bOp: "+" | "-";
  readonly cBody: boolean;
  readonly esmBody: boolean;
  readonly d: boolean;
  readonly aImportsC: boolean;
  readonly bName: "bump" | "bump2";
  readonly cycle: boolean;
  readonly entries: 0 | 1 | 2;
  readonly strictA: boolean;
  readonly strictC: boolean;
  readonly library: 1 | 2;
  /** Whether `c` calls the ESM `fmt` (an external slot) and `memo` the library `createMemo` (an environment slot). */
  readonly cUsesFmt: boolean;
  readonly aUsesMemo: boolean;
}

const BASE_STATE: RecordState = {
  bOp: "+",
  cBody: false,
  esmBody: false,
  d: false,
  aImportsC: false,
  bName: "bump",
  cycle: false,
  entries: 1,
  strictA: false,
  strictC: false,
  library: 1,
  cUsesFmt: true,
  aUsesMemo: true,
};

function sourcesOf(state: RecordState): Record<string, string> {
  const sources: Record<string, string> = {
    "a.tsx": `import { b } from "./b";
${state.aImportsC ? 'import { c } from "./c";\n' : ""}import { createMemo } from "solid-js";
export const a = b + ${state.aImportsC ? "c(1)" : "1"};
export function memo() { return ${state.aUsesMemo ? "createMemo(() => a)" : "a"}; }`,
    "b.tsx": `${state.cycle ? 'import { a } from "./a";\n' : ""}export const b = 2;
export function ${state.bName}(value) { return value ${state.bOp} ${state.cycle ? "a" : "b"}; }`,
    "c.tsx": `import { ${state.bName} } from "./b";
import { fmt } from "./esm";
export function c(value) { return ${state.cUsesFmt ? "fmt" : "String"}(${state.bName}(value${state.cBody ? " + 1" : ""})); }`,
    "esm.tsx": `export function fmt(value) { return ${state.esmBody ? "`${value}!`" : "String(value)"}; }`,
  };
  if (state.d) sources["d.tsx"] = `import { a } from "./a";\nexport const d = a * 2;`;
  return sources;
}

const ESM = "esm.tsx";
const PROJECTS = new Map<string, Promise<NfProjectEnvelope>>();
function stateProject(state: RecordState): Promise<NfProjectEnvelope> {
  const sources = sourcesOf(state);
  const key = JSON.stringify(sources);
  let project = PROJECTS.get(key);
  if (project === undefined) {
    project = projectOf(sources);
    PROJECTS.set(key, project);
  }
  return project;
}

interface StatePieces {
  readonly project: NfProjectEnvelope;
  readonly manifest: PartitionManifest;
  readonly profileOf: (path: string) => "relaxed" | "strict";
  readonly externalTarget: (row: ExternalPartitionDependency) => NfExternalTargetRowV1;
  readonly hostBinding: (row: EnvironmentBindingRequirement) => SharedHostBinding;
  readonly profile: SharedNfExecutionProfile;
}

function piecesOf(state: RecordState, project: NfProjectEnvelope): StatePieces {
  const paths = project.files
    .map((file) => file.path)
    .filter((path) => path !== ESM)
    .sort();
  const exportPath = new Map(project.exports.map((row) => [row.name, row.modulePath]));
  const externals = paths.flatMap((path) =>
    fileOf(project, path)
      .imports.filter(
        (row) => isProjectSpecifier(row.specifier) && exportPath.get(row.imported) === ESM,
      )
      .map((row): ExternalPartitionDependency => ({
        localSlot: `${path}#${row.local}`,
        importingModulePath: path,
        localName: row.local,
        target: { kind: "same-image", partitionId: "esm" },
        exportName: row.imported,
        callAbi: "linked-call/1",
      })),
  );
  const environment = paths.flatMap((path) =>
    fileOf(project, path)
      .imports.filter((row) => !isProjectSpecifier(row.specifier))
      .map((row): EnvironmentBindingRequirement => ({
        localSlot: `${path}#${row.local}`,
        importingModulePath: path,
        localName: row.local,
        specifier: row.specifier,
        importedName: row.imported,
        bindingClass: "library",
      })),
  );
  const entries = [
    ...(state.entries >= 1
      ? [
          {
            entryId: "c.tsx#c",
            modulePath: "c.tsx",
            exportName: "c",
            callAbi: "linked-call/1" as const,
          },
        ]
      : []),
    ...(state.entries >= 2
      ? [
          {
            entryId: "a.tsx#memo",
            modulePath: "a.tsx",
            exportName: "memo",
            callAbi: "linked-call/1" as const,
          },
        ]
      : []),
  ];
  const manifest = owning(project, paths, {
    entries,
    externalPartitions: externals,
    environment,
    // As production derives them: an edge only where a value binding crosses partitions.
    partitionDependencyEdges:
      externals.length === 0 ? [] : [{ fromPartitionId: "nf", toPartitionId: "esm" }],
  });
  const profileOf = (path: string) =>
    (path === "a.tsx" && state.strictA) || (path === "c.tsx" && state.strictC)
      ? ("strict" as const)
      : ("relaxed" as const);
  const posture = { fuel: 1, allocation: 1, deadlineMs: 1, nfMetering: "deterministic" as const };
  return {
    project,
    manifest,
    profileOf,
    externalTarget: (row) => ({
      slot: row.localSlot,
      target: { kind: "same-image", partitionId: row.target.partitionId },
      targetModulePath: exportPath.get(row.exportName)!,
      exportName: row.exportName,
      bindingKind: "value",
      callAbi: row.callAbi,
    }),
    hostBinding: (row) => ({
      slot: row.localSlot,
      installedLibraryId: `lib:${row.specifier}@${state.library}`,
      specifier: row.specifier,
      exportName: row.importedName,
      profile: profileOf(row.importingModulePath),
      operation: "call",
      adapter:
        profileOf(row.importingModulePath) === "strict" ? "strict-data/v1" : "relaxed-live/v1",
    }),
    profile: {
      id: "unified-interpreter/v1",
      projection: "server",
      sourceOwner: "project",
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      programProfile: null,
      modules: paths.map((modulePath) => ({ modulePath, profile: profileOf(modulePath) })),
      relaxed: {
        ...programExecutionProfile("server"),
        activationResources: posture,
        invocationResources: posture,
      },
      strict: {
        id: "bounded-nf/server-v1",
        projection: "server",
        interpreterAbi: "interpreter/1",
        workerEnvironmentAbi: "worker-environment/1",
        externalCallAbi: "linked-call/1",
        interpreterAmbientAuthority: "none",
        externalTargetTrust: "permissive-server-module",
        capabilityPolicyId: "policy/default",
        activationResources: { ...posture, externalMetering: "worker-ops-ceilings-only" },
        invocationResources: { ...posture, externalMetering: "worker-ops-ceilings-only" },
      },
      hostBindings: [],
      callGrants: [],
    },
  };
}

/** Strict-to-relaxed calls of declared functions: the grants a record must commit. */
function grantsOf(units: ReadonlyMap<string, PreparedNfUnit>): readonly SharedCallGrant[] {
  return [...units].flatMap(([path, { unit }]) =>
    unit.profile !== "strict"
      ? []
      : unit.bindings.flatMap((binding) => {
          if (
            binding.kind !== "internal-cell" ||
            units.get(binding.to.modulePath)?.unit.profile !== "relaxed"
          )
            return [];
          const node = moduleStatements(units.get(binding.to.modulePath)!.node).find((statement) =>
            declarationLocalNames(statement).includes(binding.to.localName),
          )!;
          return node.kind === "FuncDecl"
            ? [
                {
                  from: { modulePath: path, localName: binding.local },
                  to: binding.to,
                  targetNodeId: node.id,
                  operation: "call" as const,
                  adapter: "strict-data/v1" as const,
                },
              ]
            : [];
        }),
  );
}

interface ColdState {
  readonly pieces: StatePieces;
  readonly units: ReadonlyMap<string, PreparedNfUnit>;
  readonly grants: readonly SharedCallGrant[];
  readonly result: NfColdPreparationResult;
}

async function coldState(state: RecordState): Promise<ColdState> {
  return coldOfPieces(piecesOf(state, await stateProject(state)));
}

function coldOfPieces(pieces: StatePieces): ColdState {
  const prepared = prepareNfUnitsCold({
    project: pieces.project,
    manifest: pieces.manifest,
    profile: pieces.profile,
    externalTarget: pieces.externalTarget,
    hostBindings: (used) => used.map(pieces.hostBinding),
  });
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
  const grants = grantsOf(prepared.units.units);
  return {
    pieces,
    units: prepared.units.units,
    grants,
    result: prepared.units.complete({ callGrants: grants }),
  };
}

/** The successor basis a warm caller builds: ownership from the manifest, resolution per module. */
function warmBasis(pieces: StatePieces): NfProjectionBasis {
  const owned = new Set(pieces.manifest.owned.map((row) => `${row.modulePath}#${row.localName}`));
  return {
    projection: "server",
    partitionId: "nf",
    linkingAbi: "nf-application/2",
    jsxTagReferences: false,
    ownedModulePaths: new Set(pieces.manifest.ownedModules.map((row) => row.modulePath)),
    owns: (modulePath, localName) => owned.has(`${modulePath}#${localName}`),
    resolution: nfResolutionOfProject(pieces.project),
  };
}

/** One module's unit input, as a warm caller assembles it from that module's manifest rows only. */
function warmUnit(pieces: StatePieces, path: string): NfUnitResult {
  const { manifest } = pieces;
  return prepareNfUnit(warmBasis(pieces), {
    file: fileOf(pieces.project, path),
    moduleId: manifest.ownedModules.find((row) => row.modulePath === path)!.moduleId,
    profile: pieces.profileOf(path),
    owned: manifest.owned.filter((row) => row.modulePath === path),
    externalCandidates: manifest.externalPartitions.filter(
      (row) => row.importingModulePath === path,
    ),
    environmentCandidates: manifest.environment.filter((row) => row.importingModulePath === path),
    crossHost: [],
    operations: [],
    queries: [],
    server: {
      entries: manifest.entries
        .filter((row) => row.modulePath === path)
        .map((row) => ({ entryId: row.entryId, exportName: row.exportName })),
      routes: [],
      queries: [],
    },
    sites: [],
  });
}

function recordBasisOf(cold: ColdState): NfRecordBasis {
  if (!cold.result.ok) throw new Error(JSON.stringify(cold.result.diagnostics));
  return {
    record: cold.result.prepared.record,
    units: cold.result.prepared.units,
    slots: cold.result.prepared.slots,
  };
}

/** Record work counter calls (`@karst/crypto/work`) made by `run`, and their summed amounts. */
function counting<T>(run: () => T): {
  readonly value: T;
  readonly calls: (name: string) => number;
  readonly amount: (name: string) => number;
} {
  const calls = new Map<string, number>();
  const amounts = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  const saved = host.__karstWorkSinkV1;
  host.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
      amounts.set(name, (amounts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return {
      value: run(),
      calls: (name) => calls.get(name) ?? 0,
      amount: (name) => amounts.get(name) ?? 0,
    };
  } finally {
    host.__karstWorkSinkV1 = saved;
  }
}
const INIT_ORDER = "nf.initialization-order.modules";

/**
 * The changed set a warm caller passes: removed and added modules, units whose bytes moved, and
 * units whose table rows (external targets, host bindings) moved although their bytes did not.
 * `extra` names unchanged units as changed too, which must not change the result.
 */
function changedUnits(
  previous: NfRecordBasis,
  final: ColdState,
  extra: (path: string) => boolean,
): Map<string, PreparedNfUnit | null> {
  const changed = new Map<string, PreparedNfUnit | null>();
  const rowText = (value: unknown) => JSON.stringify(value);
  const oldBindings = new Map(previous.record.hostBindings.map((row) => [row.slot, rowText(row)]));
  const oldTargets = new Map(
    previous.record.externalTargets.map((row) => [row.slot, rowText(row)]),
  );
  for (const path of previous.units.keys()) if (!final.units.has(path)) changed.set(path, null);
  for (const [path, unit] of final.units) {
    const old = previous.units.get(path);
    const tablesMoved =
      unit.usedEnvironment.some(
        (row) => oldBindings.get(row.localSlot) !== rowText(final.pieces.hostBinding(row)),
      ) ||
      unit.usedExternals.some(
        (row) => oldTargets.get(row.localSlot) !== rowText(final.pieces.externalTarget(row)),
      );
    if (old === undefined || old.id !== unit.id || tablesMoved || extra(path))
      changed.set(path, unit);
  }
  return changed;
}

function updateTo(
  previous: NfRecordBasis,
  final: ColdState,
  options: { readonly extra?: (path: string) => boolean; readonly passTables?: boolean } = {},
) {
  const units = changedUnits(previous, final, options.extra ?? (() => false));
  const text = (value: unknown) => JSON.stringify(value);
  const entriesOf = (
    rows: readonly { entryId: string; modulePath: string; exportName: string; callAbi: string }[],
  ) =>
    text([...rows].map((row) => [row.entryId, row.modulePath, row.exportName, row.callAbi]).sort());
  const entriesChanged =
    entriesOf(final.pieces.manifest.entries) !== entriesOf(previous.record.entries);
  const grantKey = (grant: SharedCallGrant) => `${grant.from.modulePath}#${grant.from.localName}`;
  const grantsChanged =
    text([...final.grants].sort((l, r) => compareStrings(grantKey(l), grantKey(r)))) !==
    text(previous.record.callGrants);
  // As production passes them: when they change.
  const edgesChanged =
    text(final.pieces.manifest.partitionDependencyEdges) !==
    text(previous.record.partitionDependencyEdges);
  const pass = options.passTables === true;
  return counting(() =>
    updateNfRecord({
      basis: warmBasis(final.pieces),
      previous,
      units,
      ...(entriesChanged || pass ? { entries: final.pieces.manifest.entries } : {}),
      ...(edgesChanged || pass
        ? { partitionDependencyEdges: final.pieces.manifest.partitionDependencyEdges }
        : {}),
      externalTarget: final.pieces.externalTarget,
      hostBindings: (used) => used.map(final.pieces.hostBinding),
      ...(grantsChanged || pass ? { callGrants: final.grants } : {}),
      siteRosterId: null,
    }),
  );
}

const compareStrings = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** Deterministic PRNG (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MUTATIONS: readonly ((state: RecordState) => RecordState)[] = [
  (state) => ({ ...state, bOp: state.bOp === "+" ? "-" : "+" }), // body edit
  (state) => ({ ...state, cBody: !state.cBody }), // body edit
  (state) => ({ ...state, esmBody: !state.esmBody }), // ESM-only edit
  (state) => ({ ...state, d: !state.d }), // add / remove a module
  (state) => ({ ...state, aImportsC: !state.aImportsC }), // import edge change
  (state) => ({ ...state, bName: state.bName === "bump" ? "bump2" : "bump" }), // export rename
  (state) => ({ ...state, cycle: !state.cycle }), // introduces / removes a cycle
  (state) => ({ ...state, entries: ((state.entries + 1) % 3) as 0 | 1 | 2 }), // entry roster
  (state) => ({ ...state, strictA: !state.strictA }), // profile: host binding key
  (state) => ({ ...state, strictC: !state.strictC }), // profile: grant table
  (state) => ({ ...state, library: state.library === 1 ? 2 : 1 }), // installed library only
  (state) => ({ ...state, cUsesFmt: !state.cUsesFmt }), // external slot used / unused
  (state) => ({ ...state, aUsesMemo: !state.aUsesMemo }), // environment slot used / unused
];

describe("interface summary", () => {
  it("is unchanged by a body-only edit and changed by an export rename or a binding-kind change", async () => {
    const summary = (cold: ColdState, path: string) =>
      canonicalJsonText(cold.units.get(path)!.unit.summary);
    const base = await coldState(BASE_STATE);
    const body = await coldState({ ...BASE_STATE, bOp: "-" });
    expect(body.units.get("b.tsx")!.id).not.toBe(base.units.get("b.tsx")!.id);
    expect(summary(body, "b.tsx")).toBe(summary(base, "b.tsx"));
    const renamed = await coldState({ ...BASE_STATE, bName: "bump2" });
    expect(summary(renamed, "b.tsx")).not.toBe(summary(base, "b.tsx"));
    // A strict module's profile is part of what importers observe (grant validity).
    const strict = await coldState({ ...BASE_STATE, strictC: true });
    expect(strict.units.get("c.tsx")!.unit.summary.profile).toBe("strict");
    expect(summary(strict, "c.tsx")).not.toBe(summary(base, "c.tsx"));
    expect(base.units.get("a.tsx")!.unit.summary).toEqual({
      exports: [
        { name: "a", bindingKind: "value", callAbi: "live-value/1" },
        { name: "memo", bindingKind: "callable", callAbi: "linked-call/1" },
      ],
      owned: [
        { localName: "a", cellKind: "state" },
        { localName: "memo", cellKind: "definition" },
      ],
      profile: "relaxed",
      effects: [],
    });

    // A value that becomes a function changes its binding kind and call ABI.
    const kindOf = async (source: string) => {
      const project = await projectOf({ "x.tsx": source });
      return cold(project, owning(project, ["x.tsx"])).units.get("x.tsx")!.unit.summary.exports;
    };
    expect(await kindOf("export const total = 1;")).toEqual([
      { name: "total", bindingKind: "value", callAbi: "live-value/1" },
    ]);
    expect(await kindOf("export function total() { return 1; }")).toEqual([
      { name: "total", bindingKind: "callable", callAbi: "linked-call/1" },
    ]);
  });

  it("carries the effective signatures a server producer supplies, by export name", async () => {
    const project = await projectOf({
      "x.tsx": "export function save() { return 1; }\nexport function load() { return 2; }",
    });
    const result = coldAdmit(project, owning(project, ["x.tsx"]), {
      perModule: () => ({
        effects: ({ exports }) =>
          exports
            .map((row) => ({ name: row.exportName, signature: { reads: [row.localName] } }))
            .reverse(),
      }),
    });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.prepared.units.get("x.tsx")!.unit.summary.effects).toEqual([
      { name: "load", signature: { reads: ["load"] } },
      { name: "save", signature: { reads: ["save"] } },
    ]);
    // A client unit has no effective signatures: one given any is refused, never silently dropped.
    const clientProject = await projectOf({ "x.tsx": "export function save() { return 1; }" });
    const refused = coldAdmit(
      clientProject,
      { ...owning(clientProject, ["x.tsx"]), projection: "client" },
      {
        perModule: () => ({ effects: () => [{ name: "save", signature: {} }] }),
      },
    );
    expect(refused).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ code: "KST_ADMISSION_ARTIFACT_MISMATCH", modulePath: "x.tsx" }),
      ],
    });
  });

  it("prepares effect-producing units callee-first and keeps the results in path order", async () => {
    const project = await projectOf({
      "a.tsx": 'import { b } from "./b";\nexport function a() { return b(); }',
      "b.tsx": 'import { c } from "./c";\nexport function b() { return c(); }',
      "c.tsx": "export function c() { return 1; }",
    });
    const order: string[] = [];
    const result = coldAdmit(project, owning(project, ["a.tsx", "b.tsx", "c.tsx"]), {
      perModule: () => ({
        effects: ({ path }) => {
          order.push(path);
          return [];
        },
      }),
    });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(order).toEqual(["c.tsx", "b.tsx", "a.tsx"]);
    expect([...result.prepared.units.keys()]).toEqual(["a.tsx", "b.tsx", "c.tsx"]);
  });
});

describe("warm resolution index", () => {
  it("answers every query the cold index answers, with the same declaration records", async () => {
    for (const state of [
      BASE_STATE,
      { ...BASE_STATE, d: true, aImportsC: true, bName: "bump2" as const },
    ]) {
      const project = await stateProject(state);
      const coldIndex = nfResolutionOf(
        buildDeclIndex(
          project.files.map((file) => ({
            path: file.path,
            module: file.module,
            imports: file.imports,
          })),
        ),
        (path) => project.files.find((file) => file.path === path)?.module,
      );
      const warm = nfResolutionOfProject(project);
      const paths = [...project.files.map((file) => file.path), "missing.tsx"];
      let queries = 0;
      const same = <T>(left: T, right: T) => {
        queries += 1;
        expect(left).toBe(right);
      };
      for (const path of paths) {
        same(warm.hasModule(path), coldIndex.hasModule(path));
        const file = project.files.find((candidate) => candidate.path === path);
        const names =
          file === undefined
            ? ["a"]
            : [
                ...moduleStatements(file.module).flatMap((node) => declarationLocalNames(node)),
                "missing",
              ];
        for (const name of names) {
          const key = coldIndex.local(path, name);
          expect(warm.local(path, name)).toEqual(key);
          same(
            warm.declaration({ modulePath: path, localName: name }),
            coldIndex.declaration({ modulePath: path, localName: name }),
          );
        }
        for (const local of [...(file?.imports ?? []).map((row) => row.local), "missing"]) {
          expect(warm.imported(path, local)).toEqual(coldIndex.imported(path, local));
          queries += 1;
        }
      }
      for (const path of paths) {
        for (const name of [...project.exports.map((row) => row.name), "missing"]) {
          expect(warm.exportOwner(path, name)).toEqual(coldIndex.exportOwner(path, name));
          queries += 1;
        }
      }
      expect(queries).toBeGreaterThan(25);
    }
  });

  it("prepares the same unit bytes as cold preparation, one module at a time", async () => {
    for (const state of [
      BASE_STATE,
      { ...BASE_STATE, d: true, aImportsC: true, strictC: true, entries: 2 as const },
    ]) {
      const final = await coldState(state);
      for (const [path, unit] of final.units) {
        const warm = warmUnit(final.pieces, path);
        if (!warm.ok) throw new Error(JSON.stringify(warm.diagnostics));
        expect(text(warm.bytes)).toBe(text(unit.bytes));
        expect(warm.usedExternals).toEqual(unit.usedExternals);
        expect(warm.usedEnvironment).toEqual(unit.usedEnvironment);
      }
    }
  });
});

describe("record update by changed keys", () => {
  it("equals cold preparation byte for byte over randomized change sets", async () => {
    const next = random(0x5eed);
    let state = BASE_STATE;
    let current = await coldState(state);
    let previous = recordBasisOf(current);
    let previousParts: ReadonlyMap<string, Uint8Array> = current.result.ok
      ? current.result.prepared.recordParts
      : new Map();
    let updates = 0;
    let refusals = 0;
    let retained = 0;
    let partsTaken = 0;
    for (let step = 0; step < 48; step += 1) {
      let candidate = state;
      const count = 1 + Math.floor(next() * 3);
      for (let at = 0; at < count; at += 1)
        candidate = MUTATIONS[Math.floor(next() * MUTATIONS.length)]!(candidate);
      const final = await coldState(candidate);
      // Units prepared one module at a time with the warm index are the cold units.
      for (const [path, unit] of final.units) {
        const warm = warmUnit(final.pieces, path);
        expect(warm.ok && text(warm.bytes)).toBe(text(unit.bytes));
      }
      const extraRate = next();
      const { value: updated, calls } = updateTo(previous, final, {
        extra: () => next() < extraRate / 3,
        passTables: next() < 0.25,
      });
      const membership =
        final.units.size !== previous.units.size ||
        [...final.units.keys()].some((path) => !previous.units.has(path));
      const structural =
        membership ||
        [...final.units].some(
          ([path, unit]) =>
            JSON.stringify(previous.units.get(path)?.unit.initDependencies) !==
            JSON.stringify(unit.unit.initDependencies),
        );
      expect(calls(INIT_ORDER), `step ${step}`).toBe(structural ? 1 : 0);
      if (!structural) retained += 1;
      if (!final.result.ok) {
        // The same refusal, canonical.
        expect(updated).toEqual({ ok: false, diagnostics: final.result.diagnostics });
        refusals += 1;
        continue;
      }
      if (!updated.ok) throw new Error(`step ${step}: ${JSON.stringify(updated.diagnostics)}`);
      expect(text(updated.bytes), `step ${step}`).toBe(text(final.result.prepared.recordBytes));
      expect([...updated.parts], `step ${step}`).toEqual([...final.result.prepared.recordParts]);
      // A part the predecessor holds is taken from it, not encoded again.
      for (const [id, bytes] of updated.parts) {
        if (!previousParts.has(id)) continue;
        expect(bytes, `step ${step}`).toBe(previousParts.get(id));
        partsTaken += 1;
      }
      previousParts = updated.parts;
      expect(updated.id).toBe(final.result.prepared.id);
      expect([...updated.slots].sort()).toEqual([...final.result.prepared.slots].sort());
      expect([...updated.units].map(([path, unit]) => [path, unit.id]).sort()).toEqual(
        [...final.result.prepared.units].map(([path, unit]) => [path, unit.id]).sort(),
      );
      state = candidate;
      current = final;
      // Chain: the next update builds on this update's own output.
      previous = { record: updated.record, units: updated.units, slots: updated.slots };
      updates += 1;
    }
    // The walk covers successes, refusals and steps that keep the initialization order.
    expect(updates).toBeGreaterThan(20);
    expect(refusals).toBeGreaterThan(0);
    expect(retained).toBeGreaterThan(0);
    expect(partsTaken).toBeGreaterThan(0);
    expect(current.result.ok).toBe(true);
  });

  it("encodes only the changed units' rows: bytes per edit do not grow with the record", async () => {
    // `size` modules, each binding a library (one host-binding part each) and exporting an entry;
    // module 0's body is `body`.
    const wide = async (size: number, body: number) => {
      const path = (at: number) => `m${String(at).padStart(3, "0")}.tsx`;
      const sources = Object.fromEntries(
        Array.from({ length: size }, (_, at) => [
          path(at),
          `import { createMemo } from "solid-js";\nexport function f${at}() { return createMemo(() => ${at === 0 ? body : at}); }`,
        ]),
      );
      const pieces = piecesOf({ ...BASE_STATE, entries: 0 }, await projectOf(sources));
      const entries = Array.from({ length: size }, (_, at) => ({
        entryId: `${path(at)}#f${at}`,
        modulePath: path(at),
        exportName: `f${at}`,
        callAbi: "linked-call/1" as const,
      }));
      return coldOfPieces({ ...pieces, manifest: { ...pieces.manifest, entries } });
    };
    const ENCODED = "nf.record-encode.bytes";
    const edit = async (size: number) => {
      const before = await wide(size, 0);
      const after = await wide(size, -1);
      const warm = updateTo(recordBasisOf(before), after);
      if (!warm.value.ok || !after.result.ok) throw new Error("refused");
      // Complete tables passed again (as when an entry elsewhere changed) keep their equal rows.
      const passed = updateTo(recordBasisOf(before), after, { passTables: true });
      expect(passed.value.ok && text(passed.value.bytes)).toBe(text(warm.value.bytes));
      expect(passed.amount(ENCODED)).toBe(warm.amount(ENCODED));
      // Warm equals cold byte for byte, and only the edited unit is named.
      expect(text(warm.value.bytes)).toBe(text(after.result.prepared.recordBytes));
      expect(warm.value.id).toBe(after.result.prepared.id);
      expect(warm.amount("nf.record-update.changed-units")).toBe(1);
      const cold = counting(() =>
        prepareNfRecord({
          basis: warmBasis(after.pieces),
          profile: recordBasisOf(after).record.profile,
          entries: after.pieces.manifest.entries,
          partitionDependencyEdges: after.pieces.manifest.partitionDependencyEdges,
          units: after.units,
          externalTarget: after.pieces.externalTarget,
          hostBindings: (used) => used.map(after.pieces.hostBinding),
          callGrants: after.grants,
          siteRosterId: null,
        }),
      );
      return { warm: warm.amount(ENCODED), cold: cold.amount(ENCODED) };
    };
    const small = await edit(8);
    const large = await edit(64);
    // Cold encoding grows with the record; a one-unit edit encodes about one unit row.
    expect(large.cold).toBeGreaterThan(small.cold * 6);
    expect(large.warm).toBeGreaterThan(0);
    expect(large.warm).toBeLessThan(small.warm * 1.5);
    expect(large.warm * 20).toBeLessThan(large.cold);
  });

  it("a derived record does not keep its predecessors alive", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const states: RecordState[] = [
      BASE_STATE,
      { ...BASE_STATE, bOp: "-" },
      { ...BASE_STATE, bOp: "-", cBody: true },
      { ...BASE_STATE, cBody: true },
    ];
    const colds = await Promise.all(states.map((state) => coldState(state)));
    // A chain of three updates, each from the last one's own output; only the last is held.
    const chain = () => {
      let basis = recordBasisOf(colds[0]!);
      const earlier: WeakRef<object>[] = [];
      for (const cold of colds.slice(1)) {
        earlier.push(new WeakRef(basis.record));
        const { value } = updateTo(basis, cold);
        if (!value.ok) throw new Error(JSON.stringify(value.diagnostics));
        basis = { record: value.record, units: value.units, slots: value.slots };
      }
      // The derived predecessors (not the cold first record, which `colds` holds).
      return { last: basis.record, earlier: earlier.slice(1) };
    };
    const { last, earlier } = chain();
    // A WeakRef keeps its target until the job that made or read it ends.
    for (let turn = 0; turn < 4; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      gc();
    }
    expect(earlier.map((ref) => ref.deref() === undefined)).toEqual([true, true]);
    expect(last.abi).toBeDefined();
  });

  it("writes a host-binding part only for a module whose bindings change", async () => {
    const base = await coldState(BASE_STATE);
    const basis = recordBasisOf(base);
    const baseParts = base.result.ok ? base.result.prepared.recordParts : new Map();
    expect(baseParts.size).toBe(1);
    const partsAfter = async (state: RecordState) => {
      const { value } = updateTo(basis, await coldState(state));
      if (!value.ok) throw new Error(JSON.stringify(value.diagnostics));
      return value.parts;
    };
    const fresh = (parts: ReadonlyMap<string, Uint8Array>) =>
      [...parts.keys()].filter((id) => !baseParts.has(id as `b3:${string}`));
    // A text edit of a module (here b's operator) writes no part.
    const edited = await partsAfter({ ...BASE_STATE, bOp: "-", cBody: true });
    expect([...edited]).toEqual([...baseParts]);
    // Another installed library for a's import rewrites a's one part.
    const library = await partsAfter({ ...BASE_STATE, library: 2 });
    expect(library.size).toBe(1);
    expect(fresh(library)).toHaveLength(1);
    // a no longer binding the library has no part; binding it again writes the one part back.
    expect((await partsAfter({ ...BASE_STATE, aUsesMemo: false })).size).toBe(0);
    const unused = recordBasisOf(await coldState({ ...BASE_STATE, aUsesMemo: false }));
    const { value: rebound } = updateTo(unused, base);
    expect(rebound.ok && [...rebound.parts]).toEqual([...baseParts]);
  });

  it("recomputes the initialization order only for a structural change", async () => {
    const base = recordBasisOf(await coldState(BASE_STATE));
    const body = updateTo(base, await coldState({ ...BASE_STATE, bOp: "-", cBody: true }));
    expect(body.calls(INIT_ORDER)).toBe(0);
    expect(body.value).toMatchObject({ ok: true });
    // An unchanged record (an ESM-only edit) rewrites nothing.
    const esm = updateTo(base, await coldState({ ...BASE_STATE, esmBody: true }));
    expect(esm.calls(INIT_ORDER)).toBe(0);
    expect(esm.value.ok && text(esm.value.bytes)).toBe(text(encodeNfRecordV1(base.record)));
    // An import edge or a module added changes it.
    const imported = updateTo(base, await coldState({ ...BASE_STATE, aImportsC: true }));
    expect(imported.calls(INIT_ORDER)).toBe(1);
    expect(imported.value.ok && imported.value.record.initialization).toEqual([
      "b.tsx",
      "c.tsx",
      "a.tsx",
    ]);
    const added = updateTo(base, await coldState({ ...BASE_STATE, d: true }));
    expect(added.calls(INIT_ORDER)).toBe(1);
  });

  it("refuses a dependency cycle exactly as cold preparation does", async () => {
    const base = recordBasisOf(await coldState(BASE_STATE));
    const cyclic = await coldState({ ...BASE_STATE, cycle: true });
    expect(cyclic.result).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ reason: "dependency-cycle", modulePath: "a.tsx" })],
    });
    const updated = updateTo(base, cyclic);
    expect(updated.value).toEqual({
      ok: false,
      diagnostics: (cyclic.result as { diagnostics: unknown }).diagnostics,
    });
  });

  it("freezes its own copies of the caller's rows it places in the record", async () => {
    const final = await coldState({ ...BASE_STATE, strictC: true });
    const profile = { ...recordBasisOf(final).record.profile };
    const callGrants = final.grants.map((row) => ({ ...row }));
    const hostBindings: SharedHostBinding[] = [];
    const prepared = prepareNfRecord({
      basis: warmBasis(final.pieces),
      profile,
      entries: final.pieces.manifest.entries,
      partitionDependencyEdges: final.pieces.manifest.partitionDependencyEdges,
      units: final.units,
      externalTarget: final.pieces.externalTarget,
      hostBindings: (used) => {
        const rows = used.map((row) => ({ ...final.pieces.hostBinding(row) }));
        hostBindings.push(...rows);
        return rows;
      },
      callGrants,
      siteRosterId: null,
    });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    expect(callGrants.length).toBeGreaterThan(0);
    expect(hostBindings.length).toBeGreaterThan(0);
    for (const row of [profile, ...callGrants, ...hostBindings])
      expect(Object.isFrozen(row)).toBe(false);
    expect(prepared.record.profile).toEqual(profile);
    for (const row of [
      prepared.record.profile,
      ...prepared.record.callGrants,
      ...prepared.record.hostBindings,
    ])
      expect(Object.isFrozen(row)).toBe(true);
  });

  it("checks slots, host bindings, grants and entries of changed keys as cold preparation does", async () => {
    const final = await coldState({ ...BASE_STATE, strictC: true });
    const previous = recordBasisOf(await coldState(BASE_STATE));
    const basis = warmBasis(final.pieces);
    const recordInput = (
      units: ReadonlyMap<string, PreparedNfUnit>,
      overrides: Partial<NfRecordInput> = {},
    ) =>
      prepareNfRecord({
        basis,
        profile: previous.record.profile,
        entries: final.pieces.manifest.entries,
        partitionDependencyEdges: final.pieces.manifest.partitionDependencyEdges,
        units,
        externalTarget: final.pieces.externalTarget,
        hostBindings: (used) => used.map(final.pieces.hostBinding),
        callGrants: final.grants,
        siteRosterId: null,
        ...overrides,
      });
    const update = (
      units: ReadonlyMap<string, PreparedNfUnit | null>,
      overrides: Partial<NfRecordUpdate> = {},
    ) =>
      updateNfRecord({
        basis,
        previous,
        units,
        externalTarget: final.pieces.externalTarget,
        hostBindings: (used) => used.map(final.pieces.hostBinding),
        callGrants: final.grants,
        siteRosterId: null,
        ...overrides,
      });
    const withUnit = (path: string, unit: PreparedNfUnit) =>
      new Map([...final.units, [path, unit]]);
    const cold = (result: NfRecordResult) =>
      result.ok ? result : { ok: false, diagnostics: canonicalDiagnosticsOf(result.diagnostics) };
    const c = final.units.get("c.tsx")!;
    const a = final.units.get("a.tsx")!;

    // A changed unit's slot that an earlier unchanged unit holds: reported at the changed unit.
    const takesA = {
      ...c,
      usedExternals: [{ ...c.usedExternals[0]!, localSlot: "a.tsx#createMemo" }],
    };
    const late = update(new Map([["c.tsx", takesA]]));
    expect(late).toEqual(cold(recordInput(withUnit("c.tsx", takesA))));
    expect(late).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          reason: "duplicate-binding",
          modulePath: "c.tsx",
          localName: "fmt",
        }),
      ]),
    });
    // ... and one a later unchanged unit holds: reported at the later unit, where cold meets it second.
    const takesC = {
      ...a,
      usedEnvironment: [{ ...a.usedEnvironment[0]!, localSlot: "c.tsx#fmt" }],
    };
    const early = update(
      new Map([
        ["a.tsx", takesC],
        ["c.tsx", c],
      ]),
    );
    expect(early).toEqual(cold(recordInput(withUnit("a.tsx", takesC))));
    expect(early).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          reason: "duplicate-binding",
          modulePath: "c.tsx",
          localName: "fmt",
        }),
      ]),
    });

    // A host-binding row that does not serve its changed unit's environment row.
    const wrongBinding = (used: readonly EnvironmentBindingRequirement[]) =>
      used.map((row) => ({ ...final.pieces.hostBinding(row), exportName: "other" }));
    const strictA = await coldState({ ...BASE_STATE, strictA: true, strictC: true });
    const aStrict = strictA.units.get("a.tsx")!;
    expect(
      update(
        new Map([
          ["a.tsx", aStrict],
          ["c.tsx", c],
        ]),
        { hostBindings: wrongBinding },
      ),
    ).toEqual(cold(recordInput(withUnit("a.tsx", aStrict), { hostBindings: wrongBinding })));
    // A changed unit's environment row with no binding row.
    expect(
      update(
        new Map([
          ["a.tsx", aStrict],
          ["c.tsx", c],
        ]),
        { hostBindings: () => [] },
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ modulePath: "a.tsx", localName: "createMemo" })],
    });

    // A grant whose source is no longer strict: its source unit changed, so it is checked.
    const relaxedC = (await coldState(BASE_STATE)).units.get("c.tsx")!;
    expect(final.grants).toHaveLength(1);
    expect(update(new Map([["c.tsx", relaxedC]]))).toEqual(
      cold(recordInput(withUnit("c.tsx", relaxedC))),
    );
    expect(update(new Map([["c.tsx", relaxedC]]))).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ modulePath: "c.tsx", localName: "bump" })],
    });
    // A duplicate grant row of an unchanged unit is still refused.
    expect(
      update(new Map([["c.tsx", c]]), { callGrants: [...final.grants, ...final.grants] }),
    ).toEqual(cold(recordInput(final.units, { callGrants: [...final.grants, ...final.grants] })));

    // An entry naming a declaration its module does not export (cold: `validateNfRecordTables`).
    const entries = [
      {
        entryId: "b.tsx#b",
        modulePath: "b.tsx",
        exportName: "missing",
        callAbi: "linked-call/1" as const,
      },
    ];
    const diagnostics: NfDiagnostic[] = [];
    validateNfRecordTables(
      basis,
      {
        entries,
        externalCandidates: final.pieces.manifest.externalPartitions,
        partitionDependencyEdges: final.pieces.manifest.partitionDependencyEdges,
      },
      diagnostics,
    );
    expect(update(new Map([["c.tsx", c]]), { entries })).toEqual({
      ok: false,
      diagnostics: canonicalDiagnosticsOf(diagnostics),
    });
    // Removing every edge refuses each retained and changed external target.
    expect(update(new Map([["c.tsx", c]]), { partitionDependencyEdges: [] })).toEqual(
      cold(recordInput(final.units, { partitionDependencyEdges: [] })),
    );
  });
});
