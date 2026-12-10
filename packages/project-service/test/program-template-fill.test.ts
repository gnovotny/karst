/**
 * Template fills into durable programs.
 *
 * Real: the shipped library tables, schema specialization from real collection source, the NF
 * executor, program assembly, the memory store and the installed checker for deferred slots. Injected:
 * accepted history, the dependency port and host binding identities (the retained publication
 * they normally come from needs a real project; the bindings are still derived and checked).
 *
 * The covered fast path is asserted by counting calls of the steps it skips: program
 * normalization (`normalizeBoundedForDeriveV1`, one batch per submission normalization or print
 * guard re-normalization; `normalizeProjectSourcesForDerive` for whole-program normalization) and
 * qualification of uncovered modules (two per interpreted successor run that covered no
 * module: one per projection). The wrappers delegate to the real functions.
 */
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  emitProjectDialectDts,
  normalizeSource,
  prepareTemplate,
  TemplateFillRequestError,
  type NormFile,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  forEachChild,
  INTERPRETER_ORIGIN_NF_READER,
  type JsonValue,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { hashCanonicalId } from "@karst/crypto";
import {
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { ComponentDecl, Element } from "@karst/nf-core/nodes";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import type { TemplateExpressionLaunchV1 } from "../src/template-expression-check.js";
import type { ProcessLauncher } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";
import {
  asReleaseImageId,
  bindInterpreterUnitSourceOriginsV1,
  composeInterpreterSourceOriginsFromUnitsV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  nfRecordIdOf,
  programAuthoredSiteRosterV1,
} from "@karst/atlas";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";
import { templateProgramDependencies } from "./helpers/template-program-dependencies.js";

import { issueTrustedNfOperandV1 } from "../../nf-transform/src/nf-operations/trusted.js";
import { generateProjectCollectionTypings } from "@karst/authoring/project-collection-typings";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  libraryCreateFieldsV1,
  type LibraryTemplateRecordV1,
  type LibraryTemplatesV1,
} from "../src/library-templates.js";
import {
  assembleProgram,
  programAppSourceV1,
  programCoveredNfV1,
  programMaterialCodecV1,
  normalizeSavedProgramV1,
  type ProgramHostAuthority,
  type ProgramMaterialV1,
} from "../src/program-assembly.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramServicePorts,
} from "../src/program-service.js";
import { programActivationRecordV1 } from "../src/program-activation-record.js";
import {
  MemoryProgramStore,
  programCatalogRecordResolverV1,
  type ProgramRevisionId,
  type ProjectInstanceId,
} from "../src/program-store.js";
import type {
  ProgramTemplateFillRequestV1,
  ProgramTemplateFillResultV1,
  ProgramTemplateFillSetResultV1,
  ProgramTemplateFillV1,
} from "../src/program-template-fill.js";
import type { TemplateExpressionCheckerV1 } from "../src/template-expression-check.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";
import {
  browserClient,
  cleanupLifecycle,
  eligibleAt as programEligibleAt,
  lifecycleFixture,
  opened,
  returned,
  saved as savedProgram,
  startRuntime,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";

const calls = vi.hoisted(() => ({ normalize: 0, qualify: 0 }));
/**
 * Preparations of one projection: `nf.prepare-cold` and each projection an assembly's
 * interpreted successor prepared units of. `issuerChecked`: units an issuer qualification
 * checked rather than reused (`nf.issuer-unit.checked`).
 */
const preparations = vi.hoisted(() => ({ cold: 0, issuerChecked: 0 }));
/** NF operation runs: printed (`nf.operations.applies`), and forks of a plan's working batch (`nf.operations.forks`). */
const runs = vi.hoisted(() => ({ printed: 0, forks: 0 }));
const workSink = {
  count: (name: string, amount = 1) => {
    if (name === "nf.issuer-unit.checked") preparations.issuerChecked += amount;
    if (name === "nf.operations.applies") runs.printed += amount;
    if (name === "nf.operations.forks") runs.forks += amount;
  },
  mark: () => undefined,
  span: (name: string) => {
    if (name === "nf.prepare-cold") preparations.cold += 1;
  },
};
const previousWorkSink = (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
(globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = workSink;
vi.mock("@karst/authoring/program-admission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/authoring/program-admission")>();
  return {
    ...actual,
    normalizeProjectSourcesForDerive: (
      ...args: Parameters<typeof actual.normalizeProjectSourcesForDerive>
    ) => {
      calls.normalize += 1;
      return actual.normalizeProjectSourcesForDerive(...args);
    },
  };
});
vi.mock("@karst/authoring/semantic-invalidation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/authoring/semantic-invalidation")>();
  return {
    ...actual,
    normalizeBoundedForDeriveV1: (
      ...args: Parameters<typeof actual.normalizeBoundedForDeriveV1>
    ) => {
      calls.normalize += 1;
      return actual.normalizeBoundedForDeriveV1(...args);
    },
    interpretedSuccessorV1: (input: Parameters<typeof actual.interpretedSuccessorV1>[0]) => {
      let covered = false;
      const coverage = input.coverage;
      const result = actual.interpretedSuccessorV1({
        ...input,
        ...(coverage === undefined
          ? {}
          : {
              coverage: (path: string) => {
                const row = coverage(path);
                if (row !== undefined) covered = true;
                return row;
              },
            }),
      });
      if (!covered) calls.qualify += 2;
      if (result.ok)
        preparations.cold += result.reports.filter((row) => row.prepared.length > 0).length;
      return result;
    },
  };
});

/** NF executor calls: a fill set runs its batch once. */
const executions = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/program-nf-authoring.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/program-nf-authoring.js")>();
  return {
    ...actual,
    executeProgramNfOperationsV1: (
      ...args: Parameters<typeof actual.executeProgramNfOperationsV1>
    ) => {
      executions.count += 1;
      return actual.executeProgramNfOperationsV1(...args);
    },
  };
});

const encoder = new TextEncoder();
/** RecordList passes its collection fill directly to `find` so admission sees the exact table. */
const findsCollection = (name: string) => new RegExp(`find\\(\\{ collection: "${name}",`, "u");

const DURABLE = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;

const SCHEMA_PATH = "src/schema.ts";
const SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
  due: { type: "date" },
  meta: { type: "json" },
}, { title: "title" });
export const Notes = collection("notes", {
  body: { type: "text", required: true },
});
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  done: { type: "boolean", default: false },
  project: { type: "relationship", collection: "projects", required: true },
});
`;
/** A project template: an application module the program never imports. */
const BANNER_PATH = "src/banner-template.tsx";
const BANNER = `import { hole } from "karst/templates";
export function Banner() {
  return <p class="banner">{hole<string>("text")}</p>;
}
`;
/** A project template whose slot sits inside an inline `"use server"` site. */
const SAVER_PATH = "src/saver-template.tsx";
const SAVER = `import { hole } from "karst/templates";
export function Saver(props: { rowId: string }) {
  const label = "Save";
  return <button onClick={() => (async (id: string) => {
    "use server";
    return hole<string>("result");
  })(props.rowId)}>{label}</button>;
}
`;
const ECHO_PATH = "src/echo-template.tsx";
const ECHO = `import { hole } from "karst/templates";
export function Echo() {
  const label = "Echo";
  return <button onClick={() => (async () => {
    "use server";
    return hole<string>("who", { kind: "scope-binding" });
  })()}>{label}</button>;
}
`;
/** A project child template whose holes sit inside its own inline server site. */
const INNER_PATH = "src/inner-template.tsx";
const INNER = `import { hole } from "karst/templates";
export function Inner() {
  return <button onClick={() => (async () => {
    "use server";
    return hole<string>("who", { kind: "scope-binding" });
  })()}>Go</button>;
}
`;
/** A project template body the program profile refuses: calling the non-callable ambient NaN. */
const BAD_PATH = "src/bad-template.tsx";
const BAD = `import { hole } from "karst/templates";
export function Bad() {
  const forbidden = NaN();
  return <p>{String(forbidden)}{hole<string>("t")}</p>;
}
`;
/** A project parent of a library action. */
const OUTER_PATH = "src/outer-template.tsx";
const OUTER = `import type { JSX } from "@solidjs/web";
import { hole } from "karst/templates";
export function Outer() {
  const rowId: string = "r1";
  const select: (id: string) => void = (_id) => {};
  const rows: () => readonly Readonly<Record<string, unknown>>[] | undefined = () => [];
  return <div>{hole<JSX.Element>("action")}</div>;
}
`;
/** A hole typed by a project type the checker prelude does not declare. */
const MODE_TYPES_PATH = "src/mode-types.ts";
const MODED_PATH = "src/moded-template.tsx";
const MODED = `import { hole } from "karst/templates";
import type { Mode } from "./mode-types";
export function Moded() {
  const m: Mode = hole<Mode>("mode");
  return <p>{m}</p>;
}
`;
/** An external-reference slot, filled with a project export. */
const LABELS_PATH = "src/labels.ts";
const REF_PATH = "src/ref-template.tsx";
const REF = `import { hole } from "karst/templates";
export function Ref() {
  const value: unknown = hole<unknown>("source", { kind: "external-reference" });
  return <p>{String(value)}</p>;
}
`;
const APP: Readonly<Record<string, string>> = {
  [SCHEMA_PATH]: SCHEMA,
  [BANNER_PATH]: BANNER,
  [SAVER_PATH]: SAVER,
  [ECHO_PATH]: ECHO,
  [INNER_PATH]: INNER,
  [BAD_PATH]: BAD,
  [OUTER_PATH]: OUTER,
  [MODE_TYPES_PATH]: `export type Mode = "a" | "b";\n`,
  [MODED_PATH]: MODED,
  [LABELS_PATH]: `export const GREETING = "hi";\n`,
  [REF_PATH]: REF,
};

const PROGRAM = "demo";
const MAIN = `karst-programs/${PROGRAM}/main.tsx`;
const LIST = `karst-programs/${PROGRAM}/List.tsx`;
const MAIN_SOURCE = `export default function Main() {\n  return <main><h1>Projects</h1></main>;\n}\n`;

/** Host binding identities the retained publication would supply. */
const HOST: ProgramHostAuthority = Object.freeze({
  clientLibraryId: `b3:${"c".repeat(32)}`,
  clientEcosystem: new Map([
    ["karst/catalog", `b3:${"d".repeat(32)}`],
    ["@solidjs/router", `b3:${"e".repeat(32)}`],
    ["karst/reactive-data", `b3:${"f".repeat(32)}`],
  ]),
  serverModules: Object.freeze({
    [serverInterpreterEnvironmentModulePath("karst/db")]:
      "export const find = 1; export const findById = 1; export const count = 1; export const create = 1; export const update = 1; export const updateMany = 1; export const remove = 1;\n",
    [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
    // Every server image publishes the catalog helpers' bridge.
    [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
      "export const filterBarWhere = 1;\n",
  }),
});
// A new project's client packages (`cli/src/create-templates.ts`): the catalog views load through Router queries.
const CLIENT_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
]);

let root: string;
let launch: TemplateExpressionLaunchV1;
const services: ProgramService[] = [];
const historyOf = new WeakMap<ProgramService, ProgramServicePorts["history"]>();

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-program-template-fill-"));
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  const dialect = installedCheckerProjectDialectV1(
    emitProjectDialectDts(createProjectCatalogServing().servingProjection),
  );
  launch = installedTypeCheckerAuthority(
    await testProjectDependencies(root),
    false,
    dialect,
    "tsrs",
  );
}, 120_000);

afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
});

afterAll(async () => {
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = previousWorkSink;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  calls.normalize = 0;
  calls.qualify = 0;
  preparations.cold = 0;
});

function harness(
  options: {
    readonly installedChecker?: boolean;
    readonly host?: ProgramHostAuthority;
    readonly launch?: () => Promise<
      Readonly<{ launch: TemplateExpressionLaunchV1; checker: "tsrs"; launcher?: ProcessLauncher }>
    >;
    readonly checker?: (launch: TemplateExpressionLaunchV1) => TemplateExpressionCheckerV1;
    /** Application sources per durable occurrence; `occurrence(i)` makes the i-th durable. */
    readonly apps?: readonly Readonly<Record<string, string>>[];
    /** The ID registry creates check. */
    readonly ids?: ProgramServicePorts["ids"];
    readonly blueprints?: readonly LibraryBlueprintRecordV1[];
  } = {},
) {
  const store = new MemoryProgramStore({
    projectId: "local-app:templates" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const apps = options.apps ?? [APP];
  const selectors = apps.map((_app, index) =>
    index === 0
      ? DURABLE
      : ({
          acceptedRevisionId: `apr2_b3:${String(index).repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${String(index).repeat(32)}`,
        } as AcceptedProjectRevisionSelectorV2),
  );
  let durable = 0;
  const filesOf = (app: Readonly<Record<string, string>>) =>
    Object.entries(app).map(([path, source]) => ({
      path,
      kind: "module" as const,
      bytes: encoder.encode(source),
    }));
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...selectors[durable]! }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: filesOf(
              apps[selectors.findIndex((row) => row.acceptedRevisionId === at.acceptedRevisionId)]!,
            ),
          },
        },
        work: {},
      }) as never,
  } satisfies ProgramServicePorts["history"];
  const service = createProgramService({
    store,
    history,
    dependencies: async () => templateProgramDependencies(CLIENT_PACKAGES),
    hostAuthority: async () => options.host ?? HOST,
    ids: options.ids ?? permissiveProgramIdsForTest,
    templates: {
      library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      ...(options.installedChecker === false
        ? {}
        : {
            expressionLaunch:
              options.launch ?? (async () => ({ launch, checker: "tsrs" as const })),
          }),
      ...(options.checker === undefined ? {} : { expressionChecker: options.checker }),
      ...(options.blueprints === undefined ? {} : { blueprints: options.blueprints }),
    },
  });
  services.push(service);
  historyOf.set(service, history);
  TABLES = service.libraryTemplates();
  return {
    service,
    history,
    store,
    occurrence: (index: number) => {
      durable = index;
    },
  };
}

async function created(service: ProgramService): Promise<ProgramRevisionId> {
  const result = await service.create({
    programId: PROGRAM,
    files: [{ path: MAIN, source: MAIN_SOURCE }],
  });
  if (result.kind !== "saved")
    throw new Error(`create refused: ${JSON.stringify(result, null, 2)}`);
  // The save retained the head's NF; count only what a fill does from here.
  calls.normalize = 0;
  calls.qualify = 0;
  preparations.cold = 0;
  preparations.issuerChecked = 0;
  return result.revision.revisionId;
}

function saved(result: ProgramTemplateFillResultV1) {
  if (result.kind !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  return result;
}

function refused(result: ProgramTemplateFillResultV1) {
  if (result.kind !== "refused")
    throw new Error(`expected refused, got ${JSON.stringify(result, null, 2)}`);
  return result;
}

function expectDeclaredNames(
  declared: readonly { readonly slot: string; readonly name: string }[],
  expected: readonly (readonly [slot: string, name: string])[],
): ReadonlyMap<string, string> {
  expect(declared.map((member) => member.slot)).toEqual(expected.map(([slot]) => slot));
  const names = new Map<string, string>();
  for (const [index, [slot, expectedName]] of expected.entries()) {
    const name = declared[index]!.name;
    expect(name, slot).toBe(expectedName);
    names.set(slot, name);
  }
  return names;
}

function expectDeclaredReferences(source: string, names: Iterable<string>): void {
  for (const name of names) {
    expect(source).toContain(`function ${name}(`);
    expect(source).toContain(`<${name}`);
  }
}

const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });

/** Grammar-form NF of one expression, as the normalizer reads it inside a plain function. */
async function expression(source: string, free: readonly string[] = []): Promise<NormNode> {
  const module = await normalizeSource(
    `function __case(${free.join(", ")}) {\n  const __fill = ${source};\n}\n`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const declaration = module.children[0]!.children[2]!.children[0]!;
  if (declaration.kind !== "VarDecl") throw new Error(`unexpected wrapper NF for ${source}`);
  return declaration.children[2]!;
}

/** A library row (or toolbar) action; `rowId` binds the list's binding of that name. */
function child(name: string, fills: Record<string, TemplateFillValue>, row = true) {
  return { name, fills: { ...(row ? { rowId: scope("rowId") } : {}), ...fills } };
}

/**
 * The library tables of the service under test, which recognizes library children by table
 * identity. Set by `harness`; tests build fills after creating their service.
 */
let TABLES: LibraryTemplatesV1;

/** Record-list caller fills over `projects`, with named library children. */
function listFills(
  children: Record<string, { name: string; fills: Record<string, TemplateFillValue> }>,
  extra: Record<string, TemplateFillValue> = {},
): Record<string, TemplateFillValue> {
  const tables = TABLES;
  return {
    collection: literal("projects"),
    titleField: field("title"),
    detailField: field("status"),
    sortDescending: literal(false),
    presentation: literal("table"),
    ...Object.fromEntries(
      Object.entries(children).map(([slot, row]) => [
        slot,
        childList({
          table: tables.templates.get(row.name)!.table,
          fills: row.fills,
        }),
      ]),
    ),
    ...extra,
  };
}

const childList = (
  ...items: Extract<TemplateFillValue, { kind: "child-list" }>["items"]
): TemplateFillValue => ({ kind: "child-list", items });

const selectionFills = (): Record<string, TemplateFillValue> => ({
  collection: literal("projects"),
  list: {
    kind: "child-template",
    table: TABLES.templates.get("RecordList")!.table,
    fills: listFills({}),
  },
  detail: {
    kind: "child-template",
    table: TABLES.templates.get("RecordDetail")!.table,
    fills: { id: scope("selectedId") },
  },
});

/** A template fill's outcome; a blueprint create's names an assembly instead. */
function templateOutcome<Outcome extends object>(
  fill: Outcome,
): Exclude<Outcome, { readonly assembly: unknown } | { readonly node: unknown }> {
  if ("assembly" in fill || "node" in fill)
    throw new Error(`expected a template fill, got ${JSON.stringify(fill)}`);
  return fill as Exclude<Outcome, { readonly assembly: unknown } | { readonly node: unknown }>;
}

describe("covered library fills", () => {
  it("fills a blob upload row action on the covered path with grant and attach server sites", async () => {
    const app = {
      ...APP,
      [SCHEMA_PATH]: SCHEMA.replace(
        'meta: { type: "json" },',
        'meta: { type: "json" }, photo: { type: "blob" },',
      ),
    };
    const { service } = harness({
      apps: [app],
      host: {
        ...HOST,
        serverModules: {
          ...HOST.serverModules,
          [serverInterpreterEnvironmentModulePath("karst/storage")]: "export const Storage = 1;\n",
        },
      },
    });
    const head = await created(service);
    const accept = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills(
          {
            rowActions: child("UploadFileAction", {
              field: field("photo"),
              accept: literal(accept),
            }),
          },
          { detailField: field("photo") },
        ),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [], declared: [] });
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    // The covered save prepares each projection once and neither relinks nor qualifies.
    expect(preparations.cold).toBe(2);
    const material = result.revision.material;
    const source = material.modules.find((module) => module.path === LIST)!.source;
    expect(source).toContain("<ConfirmedUpload");
    expect(source).toContain(`Storage.grantUpload({ accept: "${accept}" })`);
    expect(source).toMatch(/data: \{ \["photo"\]: file\d* \} as never/u);
    expect(source).toContain("A file already there is replaced.");
    expect(material.serverEntries).toHaveLength(3);
    expect(
      material.environment
        .filter((row) => row.projection === "server")
        .map((row) => row.importedName)
        .sort(),
    ).toEqual(["Storage", "count", "filterBarWhere", "find", "update"]);
    await expectSavedSourceMatchesRetained(service, result.revision.revisionId, material, app);
  }, 60_000);
  it("EditRecordAction takes a picker entry per link: the omitted list holds the required and the optional one", async () => {
    // Tasks gain an optional relationship next to their required project.
    const app = {
      ...APP,
      [SCHEMA_PATH]: SCHEMA.replace(
        'project: { type: "relationship", collection: "projects", required: true },',
        'project: { type: "relationship", collection: "projects", required: true },\n  owner: { type: "relationship", collection: "notes" },',
      ),
    };
    const { service } = harness({ apps: [app] });
    let head = await created(service);
    const tasks = (edit: Record<string, TemplateFillValue>) =>
      listFills(
        { rowActions: child("EditRecordAction", edit) },
        { collection: literal("tasks"), titleField: field("label"), detailField: field("done") },
      );
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "RecordList" },
      fills: tasks({}),
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    // The links are entries of the one `fields` slot; no slot names a single picker. The only
    // relationship slot is relationshipInputs, derived from fields and never asked.
    expect(read.slots.find((slot) => slot.id === "rowActions[0]/fields")).toMatchObject({
      kind: "literal",
      from: "edit-fields",
      required: false,
    });
    expect(read.slots.filter((slot) => slot.id.startsWith("rowActions[0]/relationship"))).toEqual([
      expect.objectContaining({
        id: "rowActions[0]/relationshipInputs",
        from: "relationship-filters",
        required: false,
      }),
    ]);

    const place = (edit: Record<string, TemplateFillValue>, at: string) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: tasks(edit),
        placement: { kind: "module", path: at, export: "named" },
      });
    const project = {
      name: "projectId",
      label: "Project",
      input: "relationship",
      required: true,
      collection: "projects",
    };
    const owner = {
      name: "ownerId",
      label: "Owner",
      input: "relationship",
      required: false,
      collection: "notes",
    };
    expect(
      refused(
        await place({ fields: literal([project, { ...owner, collection: "projects" }]) }, LIST),
      ).diagnostics,
    ).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: {
          params: {
            slot: "rowActions[0]/fields.ownerId.collection",
            actual: "projects",
            expected: "notes",
          },
        },
      },
    ]);
    expect(
      refused(await place({ fields: literal([{ ...project, name: "label" }]) }, LIST)).diagnostics,
    ).toMatchObject([{ code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" }]);

    // The default list, then a supplied one holding only the optional link.
    for (const [label, edit, entries] of [
      ["Both", {}, [project, owner]],
      ["Owner", { fields: literal([owner]) }, [owner]],
    ] as const) {
      const result = saved(await place(edit, `karst-programs/${PROGRAM}/Edit${label}.tsx`));
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      const source = result.revision.material.modules.find(
        (module) => module.path === `karst-programs/${PROGRAM}/Edit${label}.tsx`,
      )!.source;
      for (const entry of entries) {
        // Only the form holds the entry; the option loader names it at run time.
        expect(
          source.split(
            `{ name: "${entry.name}", label: "${entry.label}", input: "relationship", required: ${String(entry.required)}, collection: "${entry.collection}" }`,
          ),
        ).toHaveLength(2);
      }
      expect(source.includes('name: "projectId"')).toBe(label === "Both");
      // One option loader: the list adds none without its relationship filter.
      expect(source.match(/relationshipOptions\(/gu)).toHaveLength(1);
      expect(source).toMatch(
        /relationshipOptions\(\{ collection: "tasks", field: name\w* as never \}\)/u,
      );
      expect(source).not.toMatch(/optionalMember|hole/u);
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
        app,
      );
      head = result.revision.revisionId;
    }
  }, 120_000);

  it("RecordList titleField defaults to a declared collection title; without one it is required", async () => {
    const { service } = harness();
    const head = await created(service);
    const { titleField: _omitted, ...withoutTitle } = listFills({});
    const titleSlot = async (fills: Record<string, TemplateFillValue>) => {
      const read = await service.readTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills,
      });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      return read.slots.find((slot) => slot.id === "titleField")!;
    };
    expect(await titleSlot({ collection: literal("projects") })).toMatchObject({
      from: "collection-title",
      required: false,
      default: "title",
    });
    const chosen = await titleSlot({
      collection: literal("projects"),
      titleField: field("status"),
    });
    expect(chosen).toMatchObject({ required: true });
    expect(chosen).not.toHaveProperty("default");
    const untitled = await titleSlot({ collection: literal("tasks") });
    expect(untitled).toMatchObject({ required: true });
    expect(untitled).not.toHaveProperty("default");

    const place = (fills: Record<string, TemplateFillValue>) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills,
        placement: { kind: "module", path: LIST, export: "named" },
      });
    expect(
      await place({ ...withoutTitle, collection: literal("tasks"), detailField: field("label") }),
    ).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["titleField"],
    });
    const result = saved(await place(withoutTitle));
    const source = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    expect(source).toContain('titleKey="title"');
  }, 120_000);

  it("reads structured Where field facts only after resolving the collection", async () => {
    const { service } = harness();
    const head = await created(service);
    const read = (fills: Record<string, TemplateFillValue>) =>
      service.readTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "CountCard" },
        fills,
      });
    const waiting = await read({});
    if (waiting.kind !== "read") throw new Error(JSON.stringify(waiting));
    expect(waiting.slots.find((slot) => slot.id === "where")).not.toHaveProperty("whereFields");
    const projects = await read({ collection: literal("projects") });
    if (projects.kind !== "read") throw new Error(JSON.stringify(projects));
    expect(projects.slots.find((slot) => slot.id === "where")!.whereFields).toEqual([
      { name: "id", kind: "relationship", required: true },
      { name: "due", kind: "date", required: false },
      { name: "meta", kind: "json", required: false },
      { name: "priority", kind: "number", required: false },
      { name: "status", kind: "enum", required: true, values: ["active", "archived"] },
      { name: "title", kind: "text", required: true },
    ]);
    const tasks = await read({ collection: literal("tasks") });
    if (tasks.kind !== "read") throw new Error(JSON.stringify(tasks));
    expect(tasks.slots.find((slot) => slot.id === "where")!.whereFields).toEqual([
      { name: "id", kind: "relationship", required: true },
      { name: "done", kind: "boolean", required: false },
      { name: "label", kind: "text", required: true },
      { name: "projectId", kind: "relationship", required: true },
    ]);
  }, 120_000);

  it("leaves a multiple enum out of Where facts and marks it multiple among filter fields", async () => {
    const { service } = harness({
      apps: [
        {
          ...APP,
          [SCHEMA_PATH]: SCHEMA.replace(
            '  meta: { type: "json" },\n',
            '  meta: { type: "json" },\n  tags: { type: "enum", values: ["home", "work"], multiple: true },\n',
          ),
        },
      ],
    });
    const head = await created(service);
    const read = async (library: string) => {
      const result = await service.readTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library },
        fills: { collection: literal("projects") },
      });
      if (result.kind !== "read") throw new Error(JSON.stringify(result));
      return result.slots;
    };
    // Where questions propose equals and in, which a multiple enum does not take.
    const where = (await read("CountCard")).find((slot) => slot.id === "where")!;
    expect(where.whereFields!.map((row) => row.name)).toEqual([
      "id",
      "due",
      "meta",
      "priority",
      "status",
      "title",
    ]);
    const filters = (await read("RecordList")).find((slot) => slot.id === "filterFields")!;
    expect(filters.whereFields!.filter((row) => row.kind === "enum")).toEqual([
      {
        name: "status",
        kind: "enum",
        required: true,
        values: ["active", "archived"],
        colors: expect.any(Array),
      },
      {
        name: "tags",
        kind: "enum",
        required: false,
        values: ["home", "work"],
        colors: expect.any(Array),
        multiple: true,
      },
    ]);
  }, 120_000);

  it("covers generated DataTable rows, columns, sort and search through the actual checker", async () => {
    const { service } = harness();
    const head = await created(service);
    const fills = {
      collection: literal("projects"),
      views: childList({
        table: TABLES.templates.get("DataTableElement")!.table,
        fills: {
          rows: scope("rows"),
          columns: literal([
            { key: "title", header: "Project" },
            { key: "priority", header: "Priority", sortable: true },
          ]),
          initialSort: literal({ key: "priority", descending: true }),
          searchable: literal(true),
        },
      }),
    };
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "DataSource" },
      fills,
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    expect(read.diagnostics).toEqual([]);
    expect(read.slots.find((slot) => slot.id === "views[0]/columns")).toMatchObject({
      from: "row-keys",
      of: "views[0]/rows",
      rowKeys: {
        kind: "array",
        members: [
          { name: "key", type: "string", required: true },
          { name: "header", type: "string", required: true },
          { name: "emptyText", type: "string | undefined", required: false },
          { name: "sortable", type: "boolean | undefined", required: false },
        ],
      },
    });
    expect(
      read.slots
        .find((slot) => slot.id === "views[0]/columns")!
        .candidates!.map((row) => row.value),
    ).toEqual(["id", "title", "status", "priority", "due", "meta"]);
    // Pass-through glue: Conditional forwards DataSource's rows source to the table's columns.
    const passed = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "DataSource" },
      fills: {
        collection: literal("projects"),
        views: childList({
          table: TABLES.templates.get("Conditional")!.table,
          fills: {
            when: scope("rows"),
            content: {
              kind: "child-template",
              ...(fills.views as Extract<TemplateFillValue, { kind: "child-list" }>).items[0]!,
            },
          },
        }),
      },
    });
    if (passed.kind !== "read") throw new Error(JSON.stringify(passed));
    expect(passed.diagnostics).toEqual([]);
    expect(passed.slots.find((slot) => slot.id === "views[0]/content/columns")).toMatchObject({
      from: "row-keys",
      of: "views[0]/content/rows",
    });
    expect(
      passed.slots
        .find((slot) => slot.id === "views[0]/content/columns")!
        .candidates!.map((row) => row.value),
    ).toEqual(["id", "title", "status", "priority", "due", "meta"]);
    const waiting = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "DataSource" },
      fills: {
        collection: literal("projects"),
        views: childList({
          table: TABLES.templates.get("DataTableElement")!.table,
          fills: { rows: scope("loading") },
        }),
      },
    });
    if (waiting.kind !== "read") throw new Error(JSON.stringify(waiting));
    expect(waiting.slots.find((slot) => slot.id === "views[0]/columns")).toMatchObject({
      type: null,
      of: "views[0]/rows",
      waitingFor: ["views[0]/rows"],
    });
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "DataSource" },
        fills,
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({
      name: "ProjectsDataSource",
      covered: true,
      fastPath: true,
      uncovered: [],
      declared: [],
    });
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    const source = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    expect(source).toContain("<DataTable");
    expect(source).toContain('key: "priority", descending: true');
    expect(source).toMatch(/\bsearchable\s/u);
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);

  it("covers a composed bulk enum action and refuses an invalid value without saving", async () => {
    const { service } = harness();
    const head = await created(service);
    const fills = (value: string) =>
      listFills(
        {},
        {
          bulkAction: {
            kind: "child-template",
            table: TABLES.templates.get("BulkSetFieldAction")!.table,
            fills: {
              selectedIds: scope("selectedIds"),
              field: field("status"),
              value: literal(value),
            },
          },
        },
      );
    const base = {
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "RecordList" },
      placement: { kind: "module" as const, path: LIST, export: "named" as const },
    };
    const wrong = refused(await service.fillTemplate({ ...base, fills: fills("deleted") }));
    expect(wrong.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: {
          id: "fix-template-fill",
          params: {
            slot: "bulkAction/value",
            upstream: { field: "status" },
          },
        },
      },
    ]);
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
    const result = saved(await service.fillTemplate({ ...base, fills: fills("archived") }));
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    expect(
      result.revision.material.modules.find((module) => module.path === LIST)!.source,
    ).toContain("updateMany(");
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);

  it("fills Selection with declared list/detail and repeated ordered row actions on the covered path", async () => {
    const { service } = harness();
    const list = listFills(
      {},
      {
        rowActions: childList(
          {
            table: TABLES.templates.get("OpenRecordAction")!.table,
            fills: { rowId: scope("rowId"), select: scope("select") },
          },
          {
            table: TABLES.templates.get("SetFieldAction")!.table,
            fills: child("SetFieldAction", { field: field("status"), value: literal("archived") })
              .fills,
          },
          {
            table: TABLES.templates.get("RemoveRecordAction")!.table,
            fills: child("RemoveRecordAction", {}).fills,
          },
        ),
        toolbarActions: childList(
          {
            table: TABLES.templates.get("CountCard")!.table,
            fills: { label: literal("Projects") },
          },
          {
            table: TABLES.templates.get("CountCard")!.table,
            fills: { label: literal("Also projects") },
          },
        ),
      },
    );
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "Selection" },
        fills: {
          ...selectionFills(),
          list: {
            kind: "child-template",
            table: TABLES.templates.get("RecordList")!.table,
            fills: list,
          },
        },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({
      name: "ProjectsSelection",
      covered: true,
      fastPath: true,
      uncovered: [],
    });
    const listName = result.declared.find((member) => member.slot === "list")!.name;
    const declarations = expectDeclaredNames(result.declared, [
      ["list", "ProjectsSelectionList"],
      ["list/toolbarActions[0]", `${listName}ToolbarActions`],
      ["list/toolbarActions[1]", `${listName}ToolbarActions2`],
      ["detail", "ProjectsSelectionDetail"],
    ]);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    const source = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    expectDeclaredReferences(source, declarations.values());
    expect(source).toMatch(/select=\{select\d*\b/u);
    expect(source).toMatch(/\(props\d*: \{/u);
    expect(source).toContain("Open");
    expect(source).toContain('label="Set ');
    expect(source.indexOf("Open")).toBeLessThan(source.indexOf('label="Set '));
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
    await activateBoth(service, result.revision);
  }, 120_000);

  it("declares a stateful library child on the covered fast path with readable names", async () => {
    const { service } = harness();
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "RecordList" },
        fills: listFills(
          {},
          {
            toolbarActions: childList({
              table: TABLES.templates.get("CountCard")!.table,
              fills: { collection: literal("projects"), label: literal("Projects") },
            }),
          },
        ),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ name: "ProjectsRecordList", covered: true, fastPath: true });
    const declarations = expectDeclaredNames(result.declared, [
      ["toolbarActions[0]", "ProjectsRecordListToolbarActions"],
    ]);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    const source = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    const childName = declarations.get("toolbarActions[0]")!;
    expectDeclaredReferences(source, [childName]);
    expect(source).not.toContain(`export function ${childName}`);
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
    await activateBoth(service, result.revision);
  }, 60_000);

  it("allocates names across same-module fills and refuses unusable explicit names without saving", async () => {
    const { service } = harness();
    const first = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "RecordList" },
        fills: listFills({}),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    const second = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: first.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills({}),
        placement: { kind: "declaration", path: LIST },
      }),
    );
    expect([first.name, second.name]).toEqual(["ProjectsRecordList", "ProjectsRecordList2"]);
    const explicit = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: second.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills({}),
        name: "ProjectOverview",
        placement: { kind: "declaration", path: LIST },
      }),
    );
    expect(explicit.name).toBe("ProjectOverview");
    for (const name of ["projects", "not valid", "ProjectOverview"]) {
      const result = refused(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: explicit.revision.revisionId,
          template: { library: "RecordList" },
          fills: listFills({}),
          name,
          placement: { kind: "declaration", path: LIST },
        }),
      );
      expect(result.diagnostics[0]!.code).toBe(
        name === "ProjectOverview"
          ? "KST_EDIT_OPERATION_REFUSED"
          : "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      );
    }
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(explicit.revision.revisionId);
    await expectSavedSourceMatchesRetained(
      service,
      explicit.revision.revisionId,
      explicit.revision.material,
    );
  }, 60_000);

  it("allocates named project-template fills against application exports on normal and covered paths", async () => {
    const { service } = harness();
    const fill = (expectedHead: ProgramRevisionId, path: string) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead,
        template: { project: { path: BANNER_PATH, export: "Banner" } },
        fills: { text: literal("Welcome") },
        placement: { kind: "module", path, export: "named" },
      });
    const first = saved(await fill(await created(service), LIST));
    const second = saved(
      await fill(first.revision.revisionId, `karst-programs/${PROGRAM}/Second.tsx`),
    );
    expect(first).toMatchObject({ name: "Banner2", slowPath: "template-qualification" });
    expect(second).toMatchObject({ name: "Banner3", fastPath: true, declared: [] });
    await expectSavedSourceMatchesRetained(
      service,
      second.revision.revisionId,
      second.revision.material,
    );
  }, 60_000);

  it("checks Where literals with the checker, keeps the no-verdict normal path and returns nested schema repair", async () => {
    for (const installedChecker of [true, false]) {
      const { service } = harness({ installedChecker });
      let head = await created(service);
      for (const template of ["RecordList", "CountCard"]) {
        const fills =
          template === "RecordList"
            ? listFills({}, { where: literal({ status: { in: ["active", "archived"] } }) })
            : {
                collection: literal("projects"),
                label: literal("Projects"),
                where: literal({ status: { equals: "active" } }),
              };
        const result = saved(
          await service.fillTemplate({
            programId: PROGRAM,
            expectedHead: head,
            template: { library: template },
            fills,
            placement: {
              kind: "module",
              path: `karst-programs/${PROGRAM}/${template}.tsx`,
              export: "named",
            },
          }),
        );
        expect(result.covered).toBe(installedChecker);
        expect(result.fastPath).toBe(installedChecker);
        expect(result.uncovered.map((row) => row.slot)).toEqual(installedChecker ? [] : ["where"]);
        head = result.revision.revisionId;
      }
      const rejected = refused(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: "CountCard" },
          fills: {
            collection: literal("projects"),
            label: literal("Projects"),
            where: literal({ status: { in: ["active", "deleted"] } }),
          },
          placement: { kind: "module", path: LIST, export: "named" },
        }),
      );
      expect(rejected.diagnostics).toMatchObject([
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: {
            id: "fix-template-fill",
            params: {
              slot: "where.status.in.1",
              upstream: { collection: "projects" },
            },
          },
        },
      ]);
    }
  }, 120_000);

  // The type context of RecordKanban and the charts imports `RecordColors` from karst/catalog; every
  // verdict prelude imports it, so the installed declarations must declare it.
  it("covers a Where literal on RecordKanban and CollectionChart with the checker", async () => {
    const { service } = harness();
    let head = await created(service);
    const where = literal({ status: { equals: "active" } });
    for (const [template, fills] of [
      ["RecordKanban", { collection: literal("projects"), statusField: field("status"), where }],
      [
        "CollectionChart",
        {
          collection: literal("projects"),
          groupField: field("status"),
          label: literal("Projects"),
          kind: literal("bar"),
          where,
        },
      ],
    ] as const) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: template },
          fills,
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/${template}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      head = result.revision.revisionId;
    }
  }, 120_000);

  it("refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH when the placement module binds Date: its bindings reach the filler", async () => {
    const { service } = harness();
    const dated = `karst-programs/${PROGRAM}/Dated.tsx`;
    const created = await service.create({
      programId: PROGRAM,
      files: [
        { path: MAIN, source: MAIN_SOURCE },
        {
          path: dated,
          source:
            "const Date = { now: () => 0 };\nexport function Stamp() {\n  return <p>{String(Date.now())}</p>;\n}\n",
        },
      ],
    });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    const fill = (placement: ProgramTemplateFillV1["placement"]) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead: created.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("due"),
            value: literal("2026-03-01T00:00:00Z"),
          }),
        }),
        placement,
      });
    // The set-field value's code reads the global Date, so the refusal names its slot.
    expect(
      refused(
        await fill({
          kind: "jsx",
          path: dated,
          parent: { kind: "component", path: dated, name: "Stamp" },
          placement: { kind: "last" },
        }),
      ).diagnostics.map((row) => [row.code, row.repair.params]),
    ).toEqual([
      ["KST_TEMPLATE_FILL_SCOPE_MISMATCH", { slot: "rowActions[0]/value", binding: "Date" }],
    ]);
    expect((await fill({ kind: "module", path: LIST, export: "named" })).kind).toBe("saved");
  }, 60_000);

  it("covers edit, detail and stat cards without submission qualification and preserves their saved NF", async () => {
    const { service } = harness();
    let head = await created(service);
    const cases: { template: string; fills: Record<string, TemplateFillValue> }[] = [
      { template: "RecordList", fills: listFills({ rowActions: child("EditRecordAction", {}) }) },
      { template: "Selection", fills: selectionFills() },
      {
        template: "CountCard",
        fills: { collection: literal("projects"), label: literal("Projects") },
      },
      {
        template: "AggregateCard",
        fills: {
          collection: literal("projects"),
          valueField: field("priority"),
          label: literal("Total priority"),
        },
      },
      {
        template: "AggregateCard",
        fills: {
          collection: literal("projects"),
          valueField: field("priority"),
          label: literal("Active priority"),
          where: literal({ status: { equals: "active" } }),
        },
      },
      // Date literals: a zoned value at SetField's server site,
      // and a date at a FieldCondition's client site, both lowered to `new Date(...)` on the fast path.
      {
        template: "RecordList",
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("due"),
            value: literal("2026-03-01T00:00:00Z"),
          }),
        }),
      },
      {
        template: "Selection",
        fills: {
          ...selectionFills(),
          detail: {
            kind: "child-template",
            table: TABLES.templates.get("RecordDetail")!.table,
            fills: {
              id: scope("selectedId"),
              sections: childList({
                table: TABLES.templates.get("FieldCondition")!.table,
                fills: {
                  record: scope("record"),
                  field: field("due"),
                  operator: literal("after"),
                  value: literal("2026-03-01"),
                  content: {
                    kind: "child-template",
                    table: TABLES.templates.get("CountCard")!.table,
                    fills: { label: literal("Due later") },
                  },
                },
              }),
            },
          },
        },
      },
      // A literal typed from a bound accessor: the operator and value of StateNumber's value.
      {
        template: "StateNumber",
        fills: {
          initial: literal(1),
          content: childList({
            table: TABLES.templates.get("ValueCondition")!.table,
            fills: {
              subject: scope("value"),
              operator: literal("greater-than"),
              value: literal(2),
              content: {
                kind: "child-template",
                table: TABLES.templates.get("CountCard")!.table,
                fills: { collection: literal("projects"), label: literal("Above two") },
              },
            },
          }),
        },
      },
    ];
    for (const [index, row] of cases.entries()) {
      Object.assign(calls, { normalize: 0, qualify: 0 });
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: row.template },
          fills: row.fills,
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Wave${index}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result, row.template).toMatchObject({
        covered: true,
        fastPath: true,
        slowPath: null,
        uncovered: [],
      });
      expect(calls, row.template).toEqual({ normalize: 0, qualify: 0 });
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      await activateBoth(service, result.revision, row.template);
      head = result.revision.revisionId;
    }
  }, 120_000);

  it("fills a record list with set-field and create actions as one revision on the fast path", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("status"),
            value: literal("archived"),
          }),
          toolbarActions: child(
            "CreateRecordAction",
            {
              collection: literal("projects"),
              fields: literal([
                {
                  name: "status",
                  label: "status",
                  input: "enum",
                  required: true,
                  options: ["active", "archived"],
                  colors: [
                    { value: "active", color: "blue" },
                    { value: "archived", color: "green" },
                  ],
                },
                { name: "title", label: "title", input: "text", required: true },
              ]),
            },
            false,
          ),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [], isHead: true });
    expect(result.revision.baseRevisionId).toBe(head);
    // The three skipped steps.
    expect(calls).toEqual({ normalize: 0, qualify: 0 });

    const material = result.revision.material;
    expect(material.modules.map((module) => module.path)).toEqual([LIST, MAIN]);
    const list = material.modules.find((module) => module.path === LIST)!.source;
    expect(list).toContain(`export function ${result.name}()`);
    expect(list).toContain('update({ collection: "projects"');
    expect(list).toContain('create({ collection: "projects"');
    expect(list).not.toContain("karst/templates");
    // Client and server projections in the one revision.
    expect(new Set(material.owners.map((owner) => owner.projection))).toEqual(
      new Set(["client", "server"]),
    );
    // The list's load, the set-field update and the create. A form with no link field prints no
    // option loader: no server entry, link or import of relationshipOptions is left of it.
    expect(list).not.toContain("relationshipOptions");
    const form = list.slice(list.indexOf("<CreateRecordForm"));
    expect(form.slice(0, form.indexOf("/>"))).not.toContain("loadOptions");
    expect(material.serverEntries.length).toBe(3);
    expect(material.crossHostLinks.length).toBe(3);
    expect(
      material.environment
        .filter((row) => row.projection === "server")
        .map((row) => row.importedName)
        .sort(),
    ).toEqual(["count", "create", "filterBarWhere", "find", "update"]);

    // The saved source re-normalizes to the covered NF the service retained (the print guard's
    // claim, established for covered fills by the template-set tests below).
    await expectSavedSourceMatchesRetained(service, result.revision.revisionId, material);
  }, 60_000);

  it("fills a record list without detailField: title-only default columns and no card description", async () => {
    const { service } = harness();
    const head = await created(service);
    const { detailField: _detail, ...fills } = listFills({});
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills,
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: true, uncovered: [] });
    const list = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    // The omitted slot drops RecordListView's descriptionKey: its default columns keep only the
    // title, and the cards get no description. Only the enum colors, which the host fills from the
    // schema, name status.
    expect(list).toContain("<RecordListView");
    expect(list).not.toMatch(/detailField|descriptionKey|key: "status", header/u);
  }, 60_000);

  it("covers a grammar expression on a checker-only slot and a JSON literal through the project's checker launcher", async () => {
    // Snippet checks must run through the project's launcher; a checker built without it would
    // bypass the project's launch authority, and the fill silently loses its covered fast path.
    let launches = 0;
    const launcher: ProcessLauncher = {
      launch: (input) => {
        launches += 1;
        return nodeProcessLauncher.launch(input);
      },
      signal: (processId, signal) => nodeProcessLauncher.signal(processId, signal),
    };
    const { service } = harness({ launch: async () => ({ launch, checker: "tsrs", launcher }) });
    const head = await created(service);
    // `row.meta` is a JSON column: opaque, so the grammar checker defers the slot to the checker.
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("meta"),
            value: literal({ tags: ["a"], level: 2 }),
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    expect(calls).toMatchObject({ qualify: 0 });
    const list = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    expect(list).toContain('data: { ["meta"]: { tags: ["a"], level: 2 } }');
    // One tsrs backend: its startup `tsrs -p --noEmit` probe, then its LSP process.
    expect(launches).toBe(2);

    // Without a checker verdict the same fill is uncovered and qualifies at submission instead.
    const fallback = harness({ installedChecker: false });
    const fallbackHead = await created(fallback.service);
    const uncovered = saved(
      await fallback.service.fillTemplate({
        programId: PROGRAM,
        expectedHead: fallbackHead,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("meta"),
            value: literal({ tags: ["a"], level: 2 }),
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(uncovered).toMatchObject({ covered: false, fastPath: false });
    expect(uncovered.uncovered.map((row) => row.slot)).toEqual(["rowActions[0]/value"]);
    expect(uncovered.revision.material.modules).toEqual(result.revision.material.modules);
  }, 60_000);

  it("inserts a second fill into the same program without a collision", async () => {
    const { service } = harness();
    const first = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "RecordList" },
        fills: listFills({ rowActions: child("RemoveRecordAction", {}) }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    calls.normalize = 0;
    calls.qualify = 0;
    const second = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: first.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills(
          { rowActions: child("RemoveRecordAction", {}) },
          { collection: literal("notes"), titleField: field("body"), detailField: field("id") },
        ),
        placement: {
          kind: "jsx",
          path: MAIN,
          parent: { kind: "component", path: MAIN, name: "Main" },
          placement: { kind: "last" },
        },
      }),
    );
    expect(second).toMatchObject({ covered: true, fastPath: true });
    expect(second.instanceKey).not.toBe(first.instanceKey);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    const sourceAt = (path: string) =>
      second.revision.material.modules.find((module) => module.path === path)!.source;
    // The JSX-placed instance goes to its own module beside Main, which imports and renders it.
    const own = sourceAt(`karst-programs/${PROGRAM}/notes-record-list.tsx`);
    expect(own).toContain(`export function ${second.name}()`);
    expect(own).toContain('remove({ collection: "notes"');
    expect(sourceAt(MAIN)).toContain(`<${second.name} />`);
    expect(sourceAt(MAIN)).toContain(`import { ${second.name} } from "./notes-record-list";`);
    // Two inline remove sites, distinct by content (collection), and two loaders.
    expect(second.revision.material.serverEntries.length).toBe(4);
    await expectSavedSourceMatchesRetained(
      service,
      second.revision.revisionId,
      second.revision.material,
    );

    // An explicit occupied name refuses with a code instead of changing the requested name.
    const clash = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: second.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills({ rowActions: child("RemoveRecordAction", {}) }),
        placement: { kind: "declaration", path: LIST },
        name: first.name,
      }),
    );
    expect(clash.diagnostics.map((row) => [row.code, row.repair.params?.reason])).toEqual([
      ["KST_EDIT_OPERATION_REFUSED", "name-collision"],
    ]);
  }, 60_000);

  it("fills a query-reading template into a module whose earlier Filter fill binds a private query", async () => {
    const { service } = harness();
    const jsx = {
      kind: "jsx",
      path: MAIN,
      parent: { kind: "component", path: MAIN, name: "Main" },
      placement: { kind: "last" },
    } as const;
    const filter = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "Filter" },
        placement: jsx,
        fills: {
          collection: literal("projects"),
          content: {
            kind: "child-template",
            table: TABLES.templates.get("RecordList")!.table,
            fills: listFills({}, { query: scope("query"), searchField: field("title") }),
          },
        },
      }),
    );
    // The list's loader imports query, so Filter's private query is numbered, though no read in its scope uses it.
    const own = filter.revision.material.modules.find(
      (module) => module.path === `karst-programs/${PROGRAM}/projects-filter.tsx`,
    )!.source;
    expect(own).toContain('import { query, useSearchParams } from "@solidjs/router";');
    expect(own).toContain("const query2: () => string = search;");
    const aggregate = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: filter.revision.revisionId,
        template: { library: "AggregateCard" },
        placement: jsx,
        fills: {
          collection: literal("projects"),
          valueField: field("priority"),
          label: literal("Priority total"),
        },
      }),
    );
    expect(aggregate).toMatchObject({ covered: true, fastPath: true });
  }, 60_000);

  it("qualifies a project template on its first fill; later covered fills take the fast path", async () => {
    const { service } = harness();
    const banner = (expectedHead: ProgramRevisionId, text: string) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead,
        template: { project: { path: BANNER_PATH, export: "Banner" } },
        fills: { text: literal(text) },
        placement: {
          kind: "jsx",
          path: MAIN,
          parent: { kind: "component", path: MAIN, name: "Main" },
          placement: { kind: "first" },
        },
      });
    const first = saved(await banner(await created(service), "Welcome"));
    expect(first).toMatchObject({
      covered: true,
      fastPath: false,
      slowPath: "template-qualification",
    });
    expect(calls).toMatchObject({ qualify: 2 });
    expect(preparations.cold).toBe(2);
    const main = first.revision.material.modules[0]!.source;
    expect(main).toContain('<p class="banner">');
    expect(main).toContain("Welcome");
    expect(main).not.toContain("hole");
    calls.qualify = 0;
    preparations.cold = 0;
    const second = saved(await banner(first.revision.revisionId, "Again"));
    expect(second).toMatchObject({ covered: true, fastPath: true, slowPath: null });
    expect(calls.qualify).toBe(0);
    // The fast path still prepares each projection once.
    expect(preparations.cold).toBe(2);
    await expectSavedSourceMatchesRetained(
      service,
      second.revision.revisionId,
      second.revision.material,
    );
  }, 60_000);

  it("fills instanceKey() with a literal carrying the program id, and reads no slot for it", async () => {
    const keyedPath = "src/keyed-template.tsx";
    const { service } = harness({
      apps: [
        {
          [keyedPath]: `import { hole, instanceKey } from "karst/templates";
export function Keyed() {
  return <p data-key={instanceKey()}>{hole<string>("text")}</p>;
}
`,
        },
      ],
    });
    const head = await created(service);
    const template = { project: { path: keyedPath, export: "Keyed" } };
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template,
      fills: {},
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    expect(read.slots.map((slot) => slot.id)).toEqual(["text"]);
    const fill = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template,
        fills: { text: literal("Hi") },
        placement: {
          kind: "jsx",
          path: MAIN,
          parent: { kind: "component", path: MAIN, name: "Main" },
          placement: { kind: "first" },
        },
      }),
    );
    const own = fill.revision.material.modules.find(
      (module) => module.path === `karst-programs/${PROGRAM}/keyed.tsx`,
    )!.source;
    expect(own).toContain(`Keyed ${PROGRAM}/i:${fill.instanceKey}/root/0;`);
    expect(own).not.toContain("instanceKey");
  }, 60_000);

  it("refuses a project template whose body violates the profile on its first fill, saving nothing", async () => {
    const { service } = harness();
    const head = await created(service);
    const fill = () =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: BAD_PATH, export: "Bad" } },
        fills: { t: literal("x") },
        placement: { kind: "module", path: LIST, export: "named" },
      });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        refused(await fill()).diagnostics.map((row) => [row.code, row.repair.params?.reason]),
      ).toEqual([["KST_EXECUTION_PROFILE_UNSUPPORTED", "unsupported-construct"]]);
    }
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);

  it("round-trips an external reference that becomes a project import", async () => {
    const { service } = harness();
    const ref = (expectedHead: ProgramRevisionId, path: string) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead,
        template: { project: { path: REF_PATH, export: "Ref" } },
        fills: { source: { kind: "external-reference", module: LABELS_PATH, export: "GREETING" } },
        placement: { kind: "module", path, export: "named" },
      });
    const first = saved(await ref(await created(service), LIST));
    expect(first).toMatchObject({ covered: true, slowPath: "template-qualification" });
    const second = saved(
      await ref(first.revision.revisionId, `karst-programs/${PROGRAM}/Second.tsx`),
    );
    expect(second).toMatchObject({ covered: true, fastPath: true });
    const source = second.revision.material.modules.find((module) =>
      module.path.endsWith("Second.tsx"),
    )!.source;
    expect(source).toContain('import { GREETING } from "../../src/labels";');
    expect(second.revision.material.externalLinks).toContainEqual(
      expect.objectContaining({
        targetModulePath: LABELS_PATH,
        exportName: "GREETING",
      }),
    );
    await expectSavedSourceMatchesRetained(
      service,
      second.revision.revisionId,
      second.revision.material,
    );
  }, 60_000);

  it("round-trips the exports of a default-export module placement", async () => {
    const { service } = harness();
    const head = await service.create({
      programId: PROGRAM,
      files: [
        {
          path: MAIN,
          source: "export function Main() {\n  return <main><h1>Projects</h1></main>;\n}\n",
        },
      ],
    });
    if (head.kind !== "saved") throw new Error(JSON.stringify(head));
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head.revision.revisionId,
        template: { library: "RecordList" },
        fills: listFills({ rowActions: child("RemoveRecordAction", {}) }),
        placement: { kind: "module", path: LIST },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true });
    expect(
      result.revision.material.modules.find((module) => module.path === LIST)!.source,
    ).toContain(`export default function ${result.name}()`);
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 60_000);
});

describe("uncovered and refused fills", () => {
  it("refuses an unlisted combination before placement", async () => {
    const { service } = harness();
    const head = await created(service);
    const unlisted = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("status"),
            value: literal("deleted"),
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(unlisted.diagnostics.map((row) => [row.code, row.repair.params?.slot])).toEqual([
      ["KST_TEMPLATE_FILL_COMBINATION_UNLISTED", "rowActions[0]/value"],
    ]);
    expect(calls).toMatchObject({ qualify: 0 });
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
  }, 60_000);

  it("refuses a date literal without Z or an offset at SetField's server site and accepts null", async () => {
    const { service } = harness();
    const head = await created(service);
    const date = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("due"),
            value: literal("2026-10-03T00:00:00.000"),
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(
      date.diagnostics.map((row) => [
        row.code,
        row.repair.params?.slot,
        row.repair.params?.checker,
      ]),
    ).toEqual([["KST_TEMPLATE_FILL_TYPE_MISMATCH", "rowActions[0]/value", "grammar"]]);
    const cleared = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", { field: field("due"), value: literal(null) }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(cleared).toMatchObject({ covered: true, fastPath: true });
  }, 60_000);

  it("holds an instance with a missing required slot", async () => {
    const { service } = harness();
    const head = await created(service);
    const fills = listFills({});
    delete fills.presentation;
    expect(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills,
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    ).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["presentation"],
    });
  }, 60_000);

  it("refuses a family part as a fill's top-level template (KST_TEMPLATE_FILL_COMBINATION_UNLISTED), before any held slot", async () => {
    const { service } = harness();
    const head = await created(service);
    for (const [part, family] of [
      ["FieldCase", "FieldSwitch (slot cases)"],
      ["ValueCase", "FieldSwitch (slot cases)"],
      ["TabPanelElement", "TabbedPanelsElement (slot children)"],
    ] as const) {
      const result = refused(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: part },
          fills: {},
          placement: { kind: "module", path: LIST, export: "named" },
        }),
      );
      expect(result.diagnostics).toMatchObject([
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          message: expect.stringContaining(`${part} is a part of ${family}`),
          repair: { id: "fix-template-fill", params: { slot: "template", upstream: {} } },
        },
      ]);
    }
    expect(calls).toMatchObject({ qualify: 0 });
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
  }, 60_000);

  it("refuses a collection preset on a program, naming the application target it needs", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "Collection" },
        fills: {},
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message:
          "A collection preset creates an application collection, which only an application target holds",
        repair: { params: { reason: "request-shape" } },
      },
    ]);
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
  }, 60_000);

  it("saves nothing when the server part of a fill refuses", async () => {
    const { service } = harness();
    const head = await created(service);
    // Outside the grammar, so qualified at submission: the server profile has no global `require`.
    const result = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: SAVER_PATH, export: "Saver" } },
        fills: {
          result: {
            kind: "expression",
            nf: await expression('globalThis["require"] === undefined ? "a" : "b"'),
          },
        },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result.diagnostics.map((row) => [row.code, row.repair.params?.projection])).toEqual([
      ["KST_EXECUTION_PROFILE_UNSUPPORTED", "server"],
    ]);
    expect(calls.qualify).toBe(2);
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);
});

describe("captures inside inline server sites (KST_SERVER_FUNCTION_INVALID at activation)", () => {
  // The fast path skips normalization, which is where an inline site's capture of a client
  // binding refuses (KST_SERVER_FUNCTION_INVALID). A fill inside a site must therefore never be covered while it
  // reads a component binding: preparation gives inline bodies an empty scope, so such a read
  // refuses as out of scope before anything is placed.
  it("refuses a project fill that reads a component prop or local inside the site", async () => {
    const { service } = harness();
    const head = await created(service);
    for (const [source, free] of [
      ["props.rowId", "props"],
      ["label", "label"],
    ] as const) {
      const result = refused(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { project: { path: SAVER_PATH, export: "Saver" } },
          fills: { result: { kind: "expression", nf: await expression(source, [free]) } },
          placement: { kind: "module", path: LIST, export: "named" },
        }),
      );
      expect(result.diagnostics.map((row) => [row.code, row.repair.params?.slot])).toEqual([
        ["KST_TEMPLATE_FILL_SCOPE_MISMATCH", "result"],
      ]);
    }
    // A scope-binding slot inside the site offers no component binding either.
    const echo = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: ECHO_PATH, export: "Echo" } },
        fills: { who: scope("label") },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(echo.diagnostics.map((row) => [row.code, row.repair.params])).toEqual([
      ["KST_TEMPLATE_FILL_SCOPE_MISMATCH", { slot: "who", binding: "label" }],
    ]);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    // A fill that reads nothing outside the site is covered and admitted.
    const ok = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: SAVER_PATH, export: "Saver" } },
        fills: { result: literal("saved") },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(ok).toMatchObject({ covered: true, slowPath: "template-qualification" });
    expect(ok.revision.material.serverEntries.length).toBe(1);
  }, 60_000);

  // A child template's slot inside the child's own server site must not resolve to the
  // parent's client bindings (the bound field-path case is in nf template-fill.test.ts).
  it("refuses a child template slot inside its server site that names a parent binding", async () => {
    const { service } = harness();
    const head = await created(service);
    const prepared = async (name: string) => {
      const retained = await service.retainedNf({ programId: PROGRAM, revisionId: head });
      if (retained.kind !== "retained") throw new Error("expected retained NF");
      const table = prepareTemplate(
        retained.retained.normalized.files.find((row) => row.path === INNER_PATH)!,
        name,
        { templateOrigin: "project" },
      );
      if (!table.ok) throw new Error(JSON.stringify(table));
      return table.table;
    };
    for (const [name, fills, slot] of [
      ["Inner", { who: scope("rowId") }, "rowActions[0]/who"],
    ] as const) {
      const result = refused(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: "RecordList" },
          fills: listFills({}, { rowActions: childList({ table: await prepared(name), fills }) }),
          placement: { kind: "module", path: LIST, export: "named" },
        }),
      );
      expect(result.diagnostics.map((row) => [row.code, row.repair.params])).toEqual([
        ["KST_TEMPLATE_FILL_SCOPE_MISMATCH", { slot, binding: "rowId" }],
      ]);
    }
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
  }, 60_000);

  it("refuses expression fills of repeated slots", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("title"),
            value: { kind: "expression", nf: await expression("String(Date.now())") },
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        repair: { params: { slot: "rowActions[0]/value" } },
      },
    ]);
  }, 60_000);
});

// Locale helpers format with the viewer's locale: covered in a relaxed module's client code,
// refused (KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED) in a strict module or inside an inline server site.
describe("locale helper fills follow the target module's runtime", () => {
  it("refuses a locale fill inside a server site with KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: SAVER_PATH, export: "Saver" } },
        fills: {
          result: {
            kind: "expression",
            nf: await expression('(0.5).toLocaleString(undefined, { style: "percent" })'),
          },
        },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result.diagnostics.map((row) => [row.code, row.repair])).toEqual([
      [
        "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        {
          id: "fix-template-fill",
          params: { slot: "result", runtime: "server", helper: "toLocaleString" },
        },
      ],
    ]);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);

  // An unsaved module's profile comes from its own directive prologue.
  it('refuses a client locale fill into an unsaved "use strict-profile" module with KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED', async () => {
    const { service } = harness();
    const head = await created(service);
    const nf = await expression('(0.5).toLocaleString(undefined, { style: "percent" })');
    const draft = (directive: string) =>
      service.applyTemplateFillSet({
        programId: PROGRAM,
        expectedHead: head,
        source: [
          { path: MAIN, source: MAIN_SOURCE },
          { path: LIST, source: `${directive}\nexport const listed = true;\n` },
        ],
        fills: [
          {
            template: { project: { path: BANNER_PATH, export: "Banner" } },
            fills: { text: { kind: "expression", nf } },
            placement: { kind: "declaration", path: LIST },
          },
        ],
      });
    const strict = await draft('"use strict-profile";');
    expect(strict.kind).toBe("refused");
    if (strict.kind !== "refused") throw new Error("expected refused");
    expect(strict.diagnostics.map((row) => [row.code, row.repair])).toEqual([
      [
        "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        {
          id: "fix-template-fill",
          params: { slot: "text", runtime: "strict", helper: "toLocaleString" },
        },
      ],
    ]);
    expect((await draft('"use relaxed";')).kind).toBe("applied");
  }, 60_000);
});

describe("review regressions", () => {
  // A library action keeps its source-authored text under a project parent.
  it("retains library source text under a project parent", async () => {
    const { service } = harness();
    const head = await created(service);
    const action = (
      fills: Record<string, TemplateFillValue>,
    ): Record<string, TemplateFillValue> => ({
      action: {
        kind: "child-template",
        table: TABLES.templates.get("SetFieldAction")!.table,
        fills: {
          rowId: scope("rowId"),
          collection: literal("projects"),
          field: field("status"),
          value: literal("archived"),
          ...fills,
        },
      },
    });
    await expect(
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: OUTER_PATH, export: "Outer" } },
        fills: action({ label: literal("Harmless"), confirmation: literal("Nothing will change") }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    ).rejects.toThrow(TemplateFillRequestError);
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { project: { path: OUTER_PATH, export: "Outer" } },
        fills: action({}),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(
      result.revision.material.modules.find((module) => module.path === LIST)!.source,
    ).toContain('confirmation="Set status to &quot;archived&quot; on this record in projects"');
  }, 60_000);

  // A type the prelude does not declare yields no verdict, never a type error.
  it("leaves a slot uncovered when its type names a project type", async () => {
    const { service } = harness();
    let head = await created(service);
    // Without the fix the snippet's "Cannot find name 'Mode'" refused both values KST_TEMPLATE_FILL_TYPE_MISMATCH.
    for (const value of ["a", "zzz"]) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { project: { path: MODED_PATH, export: "Moded" } },
          fills: { mode: literal(value) },
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/${value}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result).toMatchObject({ covered: false, slowPath: "uncovered" });
      expect(result.uncovered.map((row) => row.slot)).toEqual(["mode"]);
      head = result.revision.revisionId;
    }
  }, 60_000);

  // A checker that cannot answer leaves the deferred slots uncovered.
  it("leaves deferred slots uncovered when the checker launch throws or the service closed", async () => {
    const failing = harness({
      launch: async () => {
        throw new Error("no checker here");
      },
    });
    // A JSON value is checker-only.
    const fills = listFills({
      rowActions: child("SetFieldAction", {
        field: field("meta"),
        value: literal({ tags: ["a"], level: 2 }),
      }),
    });
    const result = saved(
      await failing.service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(failing.service),
        template: { library: "RecordList" },
        fills,
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: false, slowPath: "uncovered" });
    expect(result.uncovered.map((row) => row.slot)).toEqual(["rowActions[0]/value"]);

    const closing = harness();
    const head = await created(closing.service);
    await closing.service.close();
    const afterClose = saved(
      await closing.service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills({
          rowActions: child("SetFieldAction", {
            field: field("meta"),
            value: literal({ tags: ["a"], level: 2 }),
          }),
        }),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(afterClose).toMatchObject({ covered: false, slowPath: "uncovered" });
  }, 60_000);

  // A strict program never takes the fast path; strict submission qualification decides.
  it("assembles a covered fill in a strict program with full qualification", async () => {
    const { service } = harness();
    // The program profile is strict; List.tsx overrides it to relaxed, because a strict module
    // cannot hold the template's client component or inline server loader.
    const created = await service.create({
      programId: PROGRAM,
      programProfile: "strict",
      files: [
        {
          path: MAIN,
          source:
            '"use server";\nimport { find } from "karst/db";\nexport function projects() {\n  return find({ collection: "projects" });\n}\n',
        },
        { path: LIST, source: '"use relaxed";\nexport const listed = true;\n' },
      ],
    });
    if (created.kind !== "saved") throw new Error(JSON.stringify(created));
    expect(
      created.revision.material.sharedProfiles.server.hostBindings.map((row) => [
        row.exportName,
        row.profile,
        row.operation,
      ]),
    ).toEqual([["find", "strict", "call"]]);
    Object.assign(calls, { normalize: 0, qualify: 0 });
    preparations.cold = 0;
    const fill = (
      placement: ProgramTemplateFillRequestV1["placement"],
      expectedHead: ProgramRevisionId,
    ) =>
      service.fillTemplate({
        programId: PROGRAM,
        expectedHead,
        template: { library: "RecordList" },
        fills: listFills({}),
        placement,
      });
    const result = saved(
      await fill({ kind: "declaration", path: LIST, export: "named" }, created.revision.revisionId),
    );
    // Not the fast path: normalization and the print guard ran (the printed fill is the submitted
    // text, so the guard re-normalizes nothing), and both projections qualified.
    expect(result).toMatchObject({ covered: true, fastPath: false, slowPath: "assembly" });
    expect(calls).toEqual({ normalize: 1, qualify: 2 });
    expect(preparations.cold).toBe(2);
    expect(result.revision.material.sharedProfiles.server.modules).toEqual([
      { modulePath: LIST, profile: "relaxed" },
      { modulePath: MAIN, profile: "strict" },
    ]);

    // The same template in a strict module refuses with codes and saves nothing (backlog #1028).
    const strict = refused(
      await fill(
        { kind: "module", path: `karst-programs/${PROGRAM}/Strict.tsx`, export: "named" },
        result.revision.revisionId,
      ),
    );
    expect(strict.diagnostics.every((row) => /^KST_[A-Z0-9_]+$/u.test(row.code))).toBe(true);
    // The list's reasons fill the 64-entry cap (PROGRAM_DIAGNOSTICS_MAX) before its server form's.
    expect(strict.diagnostics.map((row) => row.repair.params?.reason)).toEqual(
      expect.arrayContaining(["unsupported-construct", "unsupported-external-binding"]),
    );
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId).sort()).toEqual(
      [created.revision.revisionId, result.revision.revisionId].sort(),
    );
  }, 60_000);
});

// K4 of the catalog helpers plan. Every application server image publishes the
// `karst/catalog/logic` bridge, so a relaxed program's server code imports the helper and runs on
// an application that never imports it, on either server executor.
describe.each(["esm", "interpreter"] as const)(
  "a program's server import of karst/catalog/logic on a %s server",
  (server) => {
    afterAll(async () => {
      await cleanupLifecycle();
    }, 120_000);

    it("saves and runs on an application with no server module", async () => {
      const lane = await startRuntime(
        await lifecycleFixture(
          { "src/app.tsx": "export default function App() { return <main>app</main>; }\n" },
          {
            execution: {
              defaultExecutor: { client: "interpreter", server },
              interpreterProfile: "relaxed",
            },
          },
        ),
      );
      const selector = await waitForServed(lane, 0);
      const programId = "checks";
      const program = await savedProgram(lane, programId, [
        {
          path: `karst-programs/${programId}/Main.tsx`,
          source: `import { filterBarWhere } from "karst/catalog/logic";
export async function checked(filters: Readonly<Record<string, unknown>>): Promise<number> {
  "use server";
  return Object.keys(filterBarWhere(filters)).length;
}
export default function Main() { return <button onClick={() => checked({})}>check</button>; }
`,
        },
      ]);
      await programEligibleAt(lane, programId, selector, program.revision.revisionId);
      const client = await browserClient(lane.runtime.browserUrl);
      const { activationId, entries } = await opened(client, programId);
      expect(
        returned(
          await client.call(activationId, entries[0]!, [{ and: [{ done: { equals: true } }] }]),
        ),
      ).toBe(1);
    }, 180_000);
  },
);

describe("fill sets", () => {
  const PROJECTS = `karst-programs/${PROGRAM}/Projects.tsx`;
  const TASKS = `karst-programs/${PROGRAM}/Tasks.tsx`;
  const projects = (
    placement: ProgramTemplateFillV1["placement"],
    extra: Partial<ProgramTemplateFillV1> = {},
  ): ProgramTemplateFillV1 => ({
    template: { library: "RecordList" },
    fills: listFills({}),
    placement,
    ...extra,
  });
  const tasks = (
    placement: ProgramTemplateFillV1["placement"],
    extra: Record<string, TemplateFillValue> = {},
  ): ProgramTemplateFillV1 => ({
    template: { library: "RecordList" },
    placement,
    fills: listFills(
      {},
      {
        collection: literal("tasks"),
        titleField: field("label"),
        detailField: field("done"),
        ...extra,
      },
    ),
  });
  /** A saved set of template fills: none of its entries is a blueprint create's assembly. */
  const savedSet = (result: ProgramTemplateFillSetResultV1) => {
    if (result.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
    return { ...result, fills: result.fills.map(templateOutcome) };
  };

  it("saves two covered roots as one revision on the fast path", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [
          projects({ kind: "module", path: PROJECTS, export: "named" }),
          tasks({ kind: "module", path: TASKS, export: "named" }),
        ],
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, slowPath: null, isHead: true });
    expect(result.fills.map((row) => [row.covered, row.uncovered])).toEqual([
      [true, []],
      [true, []],
    ]);
    expect(result.fills[0]!.instanceKey).not.toBe(result.fills[1]!.instanceKey);
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    expect(result.revision.baseRevisionId).toBe(head);
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId).sort()).toEqual(
      [head, result.revision.revisionId].sort(),
    );
    const material = result.revision.material;
    expect(material.modules.map((module) => module.path)).toEqual([PROJECTS, TASKS, MAIN]);
    const source = (path: string) =>
      material.modules.find((module) => module.path === path)!.source;
    expect(source(PROJECTS)).toContain(`export function ${result.fills[0]!.name}()`);
    expect(source(PROJECTS)).toMatch(findsCollection("projects"));
    expect(source(TASKS)).toContain(`export function ${result.fills[1]!.name}()`);
    expect(source(TASKS)).toMatch(findsCollection("tasks"));
    await expectSavedSourceMatchesRetained(service, result.revision.revisionId, material);
  }, 60_000);

  it("qualifies the whole set at submission when one fill is uncovered", async () => {
    const { service } = harness({
      launch: async () => {
        throw new Error("no checker here");
      },
    });
    const head = await created(service);
    const result = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [
          // A JSON value is checker-only.
          projects(
            { kind: "module", path: PROJECTS, export: "named" },
            {
              fills: listFills({
                rowActions: child("SetFieldAction", {
                  field: field("meta"),
                  value: literal({ tags: ["a"], level: 2 }),
                }),
              }),
            },
          ),
          tasks({ kind: "module", path: TASKS, export: "named" }),
        ],
      }),
    );
    expect(result).toMatchObject({ covered: false, fastPath: false, slowPath: "uncovered" });
    expect(
      result.fills.map((row) => [row.covered, row.uncovered.map((uncovered) => uncovered.slot)]),
    ).toEqual([
      [false, ["rowActions[0]/value"]],
      [true, []],
    ]);
    // One bounded normalization of the edited modules; the print guard reproduces their text.
    expect(calls).toEqual({ normalize: 1, qualify: 2 });
    expect(preparations.cold).toBe(2);
    expect(result.revision.material.modules.map((module) => module.path)).toEqual([
      PROJECTS,
      TASKS,
      MAIN,
    ]);
  }, 60_000);

  it("allocates numbered readable names for same-template fills in one module", async () => {
    const { service } = harness();
    const head = await created(service);
    const into = { kind: "declaration", path: MAIN, export: "named" } as const;
    // The derived key of a second fill into Main, as the set derives it.
    const probe = await service.prepareTemplateFillSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [projects({ kind: "module", path: PROJECTS, export: "named" }), projects(into)],
    });
    if (probe.kind !== "prepared") throw new Error(JSON.stringify(probe, null, 2));
    const taken = templateOutcome(probe.fills[1]!).instanceKey;
    // The requested key stays with the first fill; the duplicate receives a distinct returned key.
    executions.count = 0;
    const result = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [projects(into, { instanceKey: taken }), projects(into)],
      }),
    );
    expect(executions.count).toBe(1);
    expect(result.fills[0]!.instanceKey).toBe(taken);
    expect(result.fills[1]!.instanceKey).not.toBe(taken);
    expect(result.fills.map((row) => row.name)).toEqual([
      "ProjectsRecordList",
      "ProjectsRecordList2",
    ]);
    const main = result.revision.material.modules.find((module) => module.path === MAIN)!.source;
    for (const row of result.fills) expect(main).toContain(`export function ${row.name}()`);
    expect(result).toMatchObject({ covered: true, fastPath: true });
  }, 60_000);

  it("reserves prior named exports across modules while keeping default and private names local", async () => {
    const { service } = harness();
    const initial = await service.create({
      programId: PROGRAM,
      files: [{ path: MAIN, source: MAIN_SOURCE.replace("export default ", "") }],
    });
    if (initial.kind !== "saved") throw new Error(JSON.stringify(initial));
    let head = initial.revision.revisionId;
    const named = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [
          projects({ kind: "module", path: PROJECTS, export: "named" }),
          projects({ kind: "module", path: TASKS, export: "named" }),
        ],
      }),
    );
    expect(named.fills.map((row) => row.name)).toEqual([
      "ProjectsRecordList",
      "ProjectsRecordList2",
    ]);
    head = named.revision.revisionId;
    const paths = ["Default", "PrivateLeft", "PrivateRight"].map(
      (name) => `karst-programs/${PROGRAM}/${name}.tsx`,
    );
    const result = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: paths.map((path, index) => ({
          template: { library: "Selection" },
          fills: selectionFills(),
          placement: { kind: "module", path, export: index === 0 ? "default" : "none" },
        })),
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true });
    expect(
      result.fills.map((row) => [row.name, row.declared.map((member) => member.slot)]),
    ).toEqual(paths.map(() => ["ProjectsSelection", ["list", "detail"]]));
    for (const [index, path] of paths.entries()) {
      const fill = result.fills[index]!;
      const declarations = expectDeclaredNames(fill.declared, [
        ["list", `${fill.name}List`],
        ["detail", `${fill.name}Detail`],
      ]);
      const source = result.revision.material.modules.find(
        (module) => module.path === path,
      )!.source;
      expect(source).toContain(`function ${fill.name}(`);
      expectDeclaredReferences(source, declarations.values());
    }
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 60_000);

  it("keeps initial readable allocation on the checker verdict pass and reserves declared children", async () => {
    const { service } = harness();
    const head = await created(service);
    const entry: ProgramTemplateFillV1 = {
      template: { library: "Selection" },
      fills: selectionFills(),
      placement: { kind: "declaration", path: MAIN },
    };
    const result = savedSet(
      await service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [entry, entry],
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true });
    expect(result.fills.map((row) => row.name)).toEqual([
      "ProjectsSelection",
      "ProjectsSelection2",
    ]);
    const declarations = result.fills.map((fill) =>
      expectDeclaredNames(fill.declared, [
        ["list", `${fill.name}List`],
        ["detail", `${fill.name}Detail`],
      ]),
    );
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
    const main = result.revision.material.modules.find((module) => module.path === MAIN)!.source;
    for (const members of declarations) expectDeclaredReferences(main, members.values());
    const detailKey = "c:detail";
    const detailName = "PanelDetail";
    const collisionFills = selectionFills();
    const detail = collisionFills.detail;
    if (detail?.kind !== "child-template")
      throw new Error("expected Selection detail child template");
    const collision = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: result.revision.revisionId,
      fills: [
        {
          ...entry,
          fills: { ...collisionFills, detail: { ...detail, key: detailKey } },
          name: "Panel",
        },
        { ...entry, name: detailName },
      ],
    });
    if (collision.kind !== "refused") throw new Error(JSON.stringify(collision));
    expect(collision).toMatchObject({
      fill: 1,
      diagnostics: [{ code: "KST_EDIT_OPERATION_REFUSED" }],
    });
  }, 60_000);

  it("reserves import locals produced by prior entries", async () => {
    const { service } = harness();
    const head = await created(service);
    const into = { kind: "declaration", path: MAIN } as const;
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [projects(into), projects(into, { name: "RecordListView" })],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({
      fill: 1,
      diagnostics: [{ code: "KST_EDIT_OPERATION_REFUSED" }],
    });
  }, 60_000);

  it("refuses a stale head", async () => {
    const { service } = harness();
    const head = await created(service);
    const moved = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        ...projects({ kind: "module", path: LIST, export: "named" }),
      }),
    );
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        projects({ kind: "module", path: PROJECTS, export: "named" }),
        tasks({ kind: "module", path: TASKS, export: "named" }),
      ],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result, null, 2));
    expect(result.diagnostics.map((row) => [row.code, row.repair.params?.reason])).toEqual([
      ["KST_PROGRAM_HEAD_CONFLICT", "stale-head"],
    ]);
    expect(result).toMatchObject({ currentHead: moved.revision.revisionId });
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(moved.revision.revisionId);
  }, 60_000);

  it("refuses a fill placed into the module another fill of the set creates", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        projects({ kind: "module", path: LIST, export: "named" }),
        tasks({ kind: "declaration", path: LIST, export: "named" }),
      ],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result, null, 2));
    expect(
      result.diagnostics.map((row) => [row.code, row.fault, row.repair.id, row.repair.params]),
    ).toEqual([
      [
        "KST_TEMPLATE_FILL_SET_CONFLICT",
        "system",
        "separate-template-fills",
        { fill: 1, creator: 0, path: LIST },
      ],
    ]);
    expect(result).toMatchObject({ fill: 1 });
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);

  it("refuses a fill placed into a declaration another fill of the set creates", async () => {
    const { service } = harness();
    const head = await created(service);
    executions.count = 0;
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        projects({ kind: "declaration", path: MAIN, export: "named" }, { instanceKey: "shared" }),
        tasks({
          kind: "jsx",
          path: MAIN,
          parent: { kind: "component", path: MAIN, name: "ProjectsRecordList" },
          placement: { kind: "last" },
        }),
      ],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result, null, 2));
    expect(result.diagnostics.map((row) => [row.code, row.repair.params])).toEqual([
      ["KST_TEMPLATE_FILL_SET_CONFLICT", { fill: 1, creator: 0, path: MAIN }],
    ]);
    expect(result).toMatchObject({ fill: 1 });
    expect(executions.count).toBe(0);
  }, 60_000);

  it("refuses a placement targeting another fill's declared child", async () => {
    const { service } = harness();
    const head = await created(service);
    const detailKey = "c:detail";
    const detailName = "PanelDetail";
    const fills = selectionFills();
    const detail = fills.detail;
    if (detail?.kind !== "child-template")
      throw new Error("expected Selection detail child template");
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        {
          template: { library: "Selection" },
          fills: { ...fills, detail: { ...detail, key: detailKey } },
          name: "Panel",
          placement: { kind: "declaration", path: MAIN },
        },
        projects({
          kind: "jsx",
          path: MAIN,
          parent: { kind: "component", path: MAIN, name: detailName },
          placement: { kind: "last" },
        }),
      ],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({
      fill: 1,
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_SET_CONFLICT",
          repair: { params: { fill: 1, creator: 0, path: MAIN } },
        },
      ],
    });
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
  }, 60_000);

  it("refuses duplicate explicit names before executing the set", async () => {
    const { service } = harness();
    const head = await created(service);
    const into = { kind: "declaration", path: MAIN, export: "named" } as const;
    executions.count = 0;
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [projects(into, { name: "ProjectsPanel" }), projects(into, { name: "ProjectsPanel" })],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result, null, 2));
    expect(result.diagnostics.map((row) => [row.code, row.repair.params?.reason])).toEqual([
      ["KST_EDIT_OPERATION_REFUSED", "name-collision"],
    ]);
    expect(result).toMatchObject({ fill: 1 });
    expect(executions.count).toBe(0);
  }, 60_000);

  it("names the fill of an executor refusal and its operation within that fill", async () => {
    const { service } = harness();
    const head = await created(service);
    const stale = tasks({
      kind: "jsx",
      path: MAIN,
      parent: { kind: "node", path: MAIN, id: "stale" },
      placement: { kind: "last" },
    });
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [projects({ kind: "module", path: PROJECTS, export: "named" }), stale],
    });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result, null, 2));
    expect(result.diagnostics.map((row) => row.repair.params?.reason)).not.toContain(
      "name-collision",
    );
    // The index is the refused operation's within fill 1's own batch: the same as the fill alone.
    const alone = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [stale],
    });
    if (alone.kind !== "refused" || !("index" in alone))
      throw new Error(JSON.stringify(alone, null, 2));
    expect(result).toMatchObject({ fill: 1, index: alone.index, diagnostics: alone.diagnostics });
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);

  it("names the fill of a request defect", async () => {
    const { service } = harness();
    const head = await created(service);
    await expect(
      service.fillTemplateSet({
        programId: PROGRAM,
        expectedHead: head,
        fills: [
          projects({ kind: "module", path: PROJECTS, export: "named" }),
          {
            ...tasks({ kind: "module", path: TASKS, export: "named" }),
            fills: { ...tasks({ kind: "module", path: TASKS }).fills, nope: literal(1) },
          },
        ],
      }),
    ).rejects.toThrow(/^template fill 1: /u);
  }, 60_000);
});

describe("blueprint creates", () => {
  /** The one blueprint create of a saved set: its assembly and part rows. */
  const createdAssembly = (result: ProgramTemplateFillSetResultV1) => {
    const outcome = result.kind === "saved" ? result.fills[0] : undefined;
    if (outcome === undefined || !("assembly" in outcome))
      throw new Error(`expected a saved assembly, got ${JSON.stringify(result, null, 2)}`);
    return outcome;
  };
  const instanceOf = (outcome: ReturnType<typeof createdAssembly>, part: string) => {
    const row = outcome.parts.find((candidate) => candidate.part === part);
    if (row === undefined || !("instance" in row)) throw new Error(`no created part ${part}`);
    return row.instance;
  };
  const assemblyAt = async (service: ProgramService, at: ProgramRevisionId, id: string) => {
    const catalog = await service.templateCatalog({ programId: PROGRAM, expectedHead: at });
    if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
    const read = catalog.instances({ kind: "assembly-read", id });
    if (read.kind !== "assembly") throw new Error(JSON.stringify(read));
    return read.assembly;
  };
  const MASTER = { collection: "projects", titleField: "title", detailField: "status" };
  const masterDetail = (placements?: Record<string, ProgramTemplateFillV1["placement"]>) => ({
    blueprint: "MasterDetail",
    params: MASTER,
    ...(placements === undefined ? {} : { placements }),
  });
  const refusedSet = (result: ProgramTemplateFillSetResultV1) => {
    if (result.kind !== "refused")
      throw new Error(`expected refused, got ${JSON.stringify(result, null, 2)}`);
    return result;
  };

  it("creates MasterDetail in one covered save: the assembly module with its record, and its part with a backlink", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [masterDetail({ main: { kind: "module", path: LIST, export: "named" } })],
    });
    if (result.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
    expect(result).toMatchObject({ covered: true, fastPath: true, slowPath: null });
    const record = LIBRARY_BLUEPRINT_RECORDS.find((row) => row.name === "MasterDetail")!;
    const params = { ...MASTER, presentation: "table", withRemove: true };
    const ASSEMBLY = `karst-programs/${PROGRAM}/projects.assembly.ts`;
    // The create names the assembly and every part; no part's name or instance stands for the result.
    expect(result.fills).toEqual([
      {
        covered: true,
        uncovered: [],
        assembly: {
          id: expect.stringMatching(/^a:k[0-9a-f]{10}$/u),
          path: ASSEMBLY,
          blueprint: { name: "MasterDetail", version: record.version },
          params,
        },
        parts: [
          {
            part: "main",
            instance: expect.stringMatching(/^i:/u),
            name: "ProjectsSelection",
            declared: expect.any(Array),
          },
        ],
      },
    ]);
    const outcome = createdAssembly(result);
    const id = instanceOf(outcome, "main");
    expect(calls).toEqual({ normalize: 0, qualify: 0 });
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId).sort()).toEqual(
      [head, result.revision.revisionId].sort(),
    );
    const catalog = await service.templateCatalog({
      programId: PROGRAM,
      expectedHead: result.revision.revisionId,
    });
    if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
    const read = catalog.instances({ kind: "read", id });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    expect(read.instance.status.integrity).toBe("clean");
    // The part carries only its backlink; parameters, provenance and the membership map are the record's.
    expect(read.instance.record.assembly).toEqual({ id: outcome.assembly.id, part: "main" });
    expect(read.instance.assembly).toEqual({ id: outcome.assembly.id, part: "main" });
    expect(await assemblyAt(service, result.revision.revisionId, outcome.assembly.id)).toEqual({
      ...outcome.assembly,
      integrity: "clean",
      upgrade: "none",
      borrowed: {},
      parts: {
        main: {
          state: "present",
          instance: id,
          placement: { kind: "module", path: LIST, export: "named" },
        },
      },
    });
    expect(catalog.instances({ kind: "assembly-list" })).toMatchObject({
      kind: "assemblies",
      assemblies: [{ id: outcome.assembly.id }],
    });
    // The blueprint's derived child keys are the instance's child keys.
    expect(JSON.stringify(read.instance.record.fills)).toContain('"key":"c:wrstkj"');
    const source = (path: string) =>
      result.revision.material.modules.find((module) => module.path === path)!.source;
    // The text names each record by digest; the backlink and params are the records', read above.
    expect(source(LIST)).toContain(`/** @template-instance ${id} r:`);
    expect(source(LIST)).not.toContain(outcome.assembly.id);
    expect(source(ASSEMBLY)).toMatch(
      new RegExp(`^/\\*\\* @assembly ${outcome.assembly.id} r:[0-9a-f]{32} \\*/`, "u"),
    );
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);

  it("records one override when a part update copies its read fills with one slot changed", async () => {
    const { service } = harness();
    const head = await created(service);
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [masterDetail({ main: { kind: "module", path: LIST, export: "named" } })],
    });
    if (result.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
    const id = instanceOf(createdAssembly(result), "main");
    const readAt = async (at: ProgramRevisionId) => {
      const catalog = await service.templateCatalog({ programId: PROGRAM, expectedHead: at });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = catalog.instances({ kind: "read", id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      return read.instance;
    };
    // The read fills are completed: provided collections, fill-completed slots, host facts and pins.
    const { fills } = (await readAt(result.revision.revisionId)).record;
    const list = fills.list as { fills: Record<string, JsonValue> };
    const copied = {
      ...fills,
      list: {
        ...list,
        fills: { ...list.fills, presentation: { kind: "literal", value: "cards" } },
      },
    };
    const plan = await service.prepareInstanceUpdate({
      programId: PROGRAM,
      expectedHead: result.revision.revisionId,
      query: { kind: "update", id, fills: copied as never },
    });
    if (plan.kind !== "prepared") throw new Error(JSON.stringify(plan, null, 2));
    const updated = await service.savePrepared(plan.prepared);
    if (updated.kind !== "saved") throw new Error(JSON.stringify(updated, null, 2));
    const after = await readAt(updated.revision.revisionId);
    expect(after.status.integrity).toBe("clean");
    expect(after.record.overrides).toEqual({
      "c:2zjt6m/presentation": {
        base: { kind: "literal", value: "table" },
        value: { kind: "literal", value: "cards" },
      },
    });
    const save = async (at: ProgramRevisionId, query: Record<string, JsonValue>) => {
      const prepared = await service.prepareInstanceUpdate({
        programId: PROGRAM,
        expectedHead: at,
        query: { kind: "update", id, fills: query as never },
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared, null, 2));
      const saved = await service.savePrepared(prepared.prepared);
      if (saved.kind !== "saved") throw new Error(JSON.stringify(saved, null, 2));
      return { at: saved.revision.revisionId, instance: await readAt(saved.revision.revisionId) };
    };
    type Row = { key: string; fills: Record<string, JsonValue> };
    const withRows = (
      record: Record<string, JsonValue>,
      rows: (items: readonly Row[]) => readonly Row[],
    ) => {
      const list = record.list as { fills: Record<string, JsonValue> };
      const actions = list.fills.rowActions as { items: readonly Row[] };
      return {
        ...record,
        list: {
          ...list,
          fills: { ...list.fills, rowActions: { ...actions, items: rows(actions.items) } },
        },
      };
    };
    const presentation = {
      "c:2zjt6m/presentation": {
        base: { kind: "literal", value: "table" },
        value: { kind: "literal", value: "cards" },
      },
    };
    // Dropping the Remove action overrides the whole list. Its value is the copied list without pins,
    // provided collections, host facts, and the edit action's `fields`, which equal their computed default.
    const dropped = await save(
      updated.revision.revisionId,
      withRows(after.record.fills, (items) => items.filter((row) => row.key !== "c:wrstkj")),
    );
    const scope = (name: string) => ({ kind: "scope-binding", name });
    const open = {
      key: "c:bkahtx",
      template: { library: "OpenRecordAction" },
      fills: { select: scope("select"), rowId: scope("rowId") },
    };
    const edit = {
      key: "c:omm4a4",
      template: { library: "EditRecordAction" },
      fills: { rowId: scope("rowId") },
    };
    const remove = {
      key: "c:wrstkj",
      template: { library: "RemoveRecordAction" },
      fills: { rowId: scope("rowId") },
    };
    expect(dropped.instance.record.overrides).toEqual({
      ...presentation,
      "c:2zjt6m/rowActions": {
        base: { kind: "child-list", items: [open, edit, remove] },
        value: { kind: "child-list", items: [open, edit] },
      },
    });
    // Restoring the list to its base removes the override although the copied fields are recorded.
    const restored = await save(
      dropped.at,
      withRows(dropped.instance.record.fills, (items) => [...items, remove as unknown as Row]),
    );
    expect(restored.instance.record.overrides).toEqual(presentation);
    // A narrowed `fields` differs from its computed default and is kept.
    const narrowed = await save(
      restored.at,
      withRows(restored.instance.record.fills, (items) =>
        items.map((row) =>
          row.key !== "c:omm4a4"
            ? row
            : {
                ...row,
                fills: {
                  ...row.fills,
                  fields: {
                    kind: "literal",
                    value: (row.fills.fields as { value: JsonValue[] }).value.slice(0, 2),
                  },
                },
              },
        ),
      ),
    );
    expect(narrowed.instance.status.integrity).toBe("clean");
    expect(Object.keys(narrowed.instance.record.overrides!).sort()).toEqual([
      "c:2zjt6m/presentation",
      "c:omm4a4/fields",
    ]);
    expect(narrowed.instance.record.overrides!["c:omm4a4/fields"]).toEqual({
      value: {
        kind: "literal",
        value: (
          (restored.instance.record.fills.list as { fills: { rowActions: { items: Row[] } } }).fills
            .rowActions.items[1]!.fills.fields as { value: JsonValue[] }
        ).value.slice(0, 2),
      },
    });
  }, 120_000);

  /** Two component parts; `extra` is kept while `withExtra` is on. */
  const listPart = {
    template: "RecordList",
    fills: {
      collection: { kind: "literal", value: "projects" },
      titleField: { kind: "field-path", path: ["title"] },
      detailField: { kind: "field-path", path: ["status"] },
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: "table" },
    },
  } as const;
  const pair: LibraryBlueprintRecordV1 = {
    name: "Pair",
    description: "Two lists.",
    targets: ["project", "program"],
    version: `v:${"1".repeat(32)}`,
    params: { withExtra: { kind: "toggle", default: true } },
    parts: { main: listPart, extra: { ...listPart, when: "withExtra" } },
  };
  const inList = {
    kind: "jsx" as const,
    path: LIST,
    parent: { kind: "component" as const, path: LIST, name: "Detail" },
    placement: { kind: "last" as const },
  };
  const inMain = {
    kind: "jsx" as const,
    path: MAIN,
    parent: { kind: "component" as const, path: MAIN, name: "Main" },
    placement: { kind: "last" as const },
  };

  it("refuses a placement for an off part, naming the toggle that turns it on; an off part records no placement", async () => {
    const { service } = harness({ blueprints: [...LIBRARY_BLUEPRINT_RECORDS, pair] });
    const head = await created(service);
    const refused = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        {
          blueprint: "Pair",
          params: { withExtra: false },
          placements: { main: { kind: "module", path: LIST, export: "named" }, extra: inMain },
        },
      ],
    });
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          message: expect.stringContaining(
            "Blueprint Pair part extra is off, since its parameter withExtra is false, so placements.extra places nothing. To create part extra there, set params.withExtra to true",
          ),
          repair: {
            params: { blueprint: "Pair", part: "extra", reason: "part-off", param: "withExtra" },
          },
        },
      ],
    });
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        {
          blueprint: "Pair",
          params: { withExtra: false },
          placements: { main: { kind: "module", path: LIST, export: "named" } },
        },
      ],
    });
    if (result.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
    const outcome = createdAssembly(result);
    // Only created parts are reported.
    expect(outcome.parts.map((row) => row.part)).toEqual(["main"]);
    expect(
      (await assemblyAt(service, result.revision.revisionId, outcome.assembly.id)).parts.extra,
    ).toEqual({ state: "off" });
  }, 60_000);

  it("turns on a program's part placed in JSX into its own module beside the mount module", async () => {
    const { service } = harness({ blueprints: [...LIBRARY_BLUEPRINT_RECORDS, pair] });
    const result = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: await created(service),
      fills: [
        {
          blueprint: "Pair",
          params: { withExtra: false },
          placements: { main: { kind: "module", path: LIST, export: "named" } },
        },
      ],
    });
    if (result.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
    const before = new Set(result.revision.material.modules.map((module) => module.path));
    const plan = await service.prepareInstanceUpdate({
      programId: PROGRAM,
      expectedHead: result.revision.revisionId,
      query: {
        kind: "assembly-update",
        id: createdAssembly(result).assembly.id,
        params: { withExtra: true },
        placements: { extra: inMain },
      },
    });
    if (plan.kind !== "prepared") throw new Error(JSON.stringify(plan, null, 2));
    const saved = await service.savePrepared(plan.prepared);
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved, null, 2));
    // A program keeps its modules in its own directory, not in a project's `src/components`.
    const added = saved.revision.material.modules.filter((module) => !before.has(module.path));
    expect(added.map((module) => module.path)).toEqual([
      expect.stringMatching(new RegExp(`^karst-programs/${PROGRAM}/[a-z0-9-]+\\.tsx$`, "u")),
    ]);
  }, 60_000);

  it("recreates a deleted part from the newest revision of the chain that holds it", async () => {
    const { service } = harness({ blueprints: [...LIBRARY_BLUEPRINT_RECORDS, pair] });
    const EXTRA = `karst-programs/${PROGRAM}/Extra.tsx`;
    const savedAt = (result: { readonly kind: string }) => {
      if (result.kind !== "saved")
        throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
      return (result as Extract<Awaited<ReturnType<ProgramService["update"]>>, { kind: "saved" }>)
        .revision;
    };
    const readAt = async (at: ProgramRevisionId, id: string) => {
      const catalog = await service.templateCatalog({ programId: PROGRAM, expectedHead: at });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = catalog.instances({ kind: "read", id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      return read.instance;
    };
    const prepared = async (
      at: ProgramRevisionId,
      query: Parameters<ProgramService["prepareInstanceUpdate"]>[0]["query"],
    ) => {
      const plan = await service.prepareInstanceUpdate({
        programId: PROGRAM,
        expectedHead: at,
        query,
      });
      if (plan.kind !== "prepared") throw new Error(JSON.stringify(plan, null, 2));
      return savedAt(await service.savePrepared(plan.prepared));
    };
    const made = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: await created(service),
      fills: [
        {
          blueprint: "Pair",
          params: {},
          placements: {
            main: { kind: "module", path: LIST, export: "named" },
            extra: { kind: "module", path: EXTRA, export: "named" },
          },
        },
      ],
    });
    const first = savedAt(made);
    const assembly = createdAssembly(made).assembly.id;
    const extra = instanceOf(createdAssembly(made), "extra");
    // The second revision overrides the extra part's presentation; the third deletes its module.
    const { fills } = (await readAt(first.revisionId, extra)).record;
    const second = await prepared(first.revisionId, {
      kind: "update",
      id: extra,
      fills: { ...fills, presentation: { kind: "literal", value: "cards" } } as never,
    });
    const cards = {
      "root/presentation": {
        base: { kind: "literal", value: "table" },
        value: { kind: "literal", value: "cards" },
      },
    };
    expect((await readAt(second.revisionId, extra)).record.overrides).toEqual(cards);
    const third = savedAt(
      await service.update({
        programId: PROGRAM,
        expectedHead: second.revisionId,
        files: second.material.modules
          .filter((module) => module.path !== EXTRA)
          .map(({ path, source }) => ({ path, source })),
      }),
    );
    expect((await assemblyAt(service, third.revisionId, assembly)).parts.extra).toMatchObject({
      state: "missing",
      instance: extra,
    });
    // The walk from the head skips the third revision and restores the second's part, not the first's.
    const fourth = await prepared(third.revisionId, {
      kind: "assembly-update",
      id: assembly,
      repair: { kind: "recreate", part: "extra" },
    });
    const back = await readAt(fourth.revisionId, extra);
    expect(back).toMatchObject({
      status: { integrity: "clean" },
      root: { path: EXTRA },
      record: { overrides: cards },
    });
    expect((await assemblyAt(service, fourth.revisionId, assembly)).parts.extra).toMatchObject({
      state: "present",
      instance: extra,
    });
    expect(fourth.material.modules.find((module) => module.path === EXTRA)!.source).toContain(
      '"cards"',
    );
  }, 120_000);

  it("refuses unknown blueprints, page blueprints on program and bad part placements, saving nothing", async () => {
    const { service } = harness({ blueprints: [...LIBRARY_BLUEPRINT_RECORDS, pair] });
    const head = await created(service);
    const fill = async (...entries: Parameters<ProgramService["fillTemplateSet"]>[0]["fills"]) =>
      refusedSet(
        await service.fillTemplateSet({ programId: PROGRAM, expectedHead: head, fills: entries }),
      );
    const pairAt = (
      params: Record<string, JsonValue>,
      placements: Record<string, ProgramTemplateFillV1["placement"]>,
    ) => ({ blueprint: "Pair", params, placements });
    expect((await fill({ blueprint: "Pairs", params: {} })).diagnostics).toMatchObject([
      {
        code: "KST_BLUEPRINT_NOT_FOUND",
        repair: {
          id: "choose-catalog-blueprint",
          params: { blueprint: "Pairs", reason: "blueprint-not-found" },
        },
      },
    ]);
    expect((await fill({ blueprint: "RecordPages", params: MASTER })).diagnostics).toMatchObject([
      {
        code: "KST_BLUEPRINT_PLACEMENT_INVALID",
        repair: {
          id: "fix-assembly-placement",
          params: { blueprint: "RecordPages", reason: "target" },
        },
      },
    ]);
    expect((await fill(masterDetail())).diagnostics).toMatchObject([
      {
        code: "KST_BLUEPRINT_PLACEMENT_INVALID",
        repair: { params: { blueprint: "MasterDetail", part: "main", reason: "missing" } },
      },
    ]);
    expect(
      (
        await fill(
          masterDetail({
            main: { kind: "module", path: LIST },
            side: { kind: "module", path: `${LIST}x` },
          }),
        )
      ).diagnostics,
    ).toMatchObject([
      {
        code: "KST_BLUEPRINT_PLACEMENT_INVALID",
        repair: { params: { blueprint: "MasterDetail", part: "side", reason: "invalid" } },
      },
    ]);
    expect(
      (
        await fill({
          blueprint: "MasterDetail",
          params: { ...MASTER, presentation: "grid" },
          placements: { main: { kind: "module", path: LIST } },
        })
      ).diagnostics,
    ).toMatchObject([
      {
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { id: "supply-blueprint-param", params: { param: "presentation", reason: "kind" } },
      },
    ]);
    // A kept part placed into another part of its assembly; any placement of an off part.
    for (const withExtra of [true, false]) {
      expect(
        (
          await fill(
            pairAt(
              { withExtra },
              { main: { kind: "module", path: LIST, export: "named" }, extra: inList },
            ),
          )
        ).diagnostics,
      ).toMatchObject([
        {
          code: "KST_BLUEPRINT_PLACEMENT_INVALID",
          repair: {
            params: {
              blueprint: "Pair",
              part: "extra",
              reason: withExtra ? "in-assembly" : "part-off",
            },
          },
        },
      ]);
    }
    expect(
      (
        await fill(
          pairAt(
            { withExtra: false },
            {
              main: { kind: "module", path: LIST, export: "named" },
              extra: { kind: "route", path: `${LIST}x` },
            },
          ),
        )
      ).diagnostics,
    ).toMatchObject([
      {
        code: "KST_BLUEPRINT_PLACEMENT_INVALID",
        repair: { params: { blueprint: "Pair", part: "extra", reason: "part-off" } },
      },
    ]);
    // A placement into a part another entry of the set creates is a cross-fill conflict.
    expect(
      await fill(masterDetail({ main: { kind: "module", path: LIST, export: "named" } }), {
        template: { library: "RecordDetail" },
        fills: { id: scope("selectedId") },
        placement: inList,
      }),
    ).toMatchObject({
      fill: 1,
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_SET_CONFLICT",
          repair: { params: { fill: 1, creator: 0, path: LIST } },
        },
      ],
    });
    // A route placement without path on a program refuses for the route, not for the path.
    expect(
      (
        await fill({
          template: { library: "RecordList" },
          fills: listFills({}),
          placement: { kind: "route", routePath: "/list" },
        })
      ).diagnostics,
    ).toMatchObject([
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message: "Route placement requires a project component template",
      },
    ]);
    expect((await service.history(PROGRAM))!.map((row) => row.revisionId)).toEqual([head]);
  }, 60_000);
});

// The classifier's several-targets batch of updates, saved on a program.
describe("host batches on a program (prepareBatch)", () => {
  it("a jsx.move batch saves through prepareSubmission and the matcher keeps the sibling's state (#1269)", async () => {
    const source = `import { createSignal } from "solid-js";
function Counter(props: { name: string }) {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{props.name} {count()}</button>;
}
export default function Main() {
  return (
    <main>
      <div class="counters">
        <Counter name="solo" />
        <p>between</p>
        <Counter name="right" />
      </div>
      <div class="empty">
        <i>slot</i>
      </div>
    </main>
  );
}
`;
    const { service } = harness();
    const head = await service.create({
      programId: PROGRAM,
      files: [{ path: MAIN, source }],
    });
    if (head.kind !== "saved") throw new Error(JSON.stringify(head, null, 2));
    const retained = await service.retainedNf({
      programId: PROGRAM,
      revisionId: head.revision.revisionId,
    });
    if (retained.kind !== "retained") throw new Error("expected retained NF");
    const handle = (test: (node: NormNode) => boolean) => {
      let found: { readonly id: string; readonly occurrence: number[] } | undefined;
      const visit = (node: NormNode, occurrence: readonly number[]): void => {
        if (found === undefined && Element.is(node) && test(node))
          found = { id: node.id, occurrence: [...occurrence] };
        forEachChild(node, (item, index) => visit(item, [...occurrence, index]));
      };
      visit(retained.retained.normalized.files.find((file) => file.path === MAIN)!.nf, []);
      if (found === undefined) throw new Error("no such element");
      return { kind: "node" as const, path: MAIN, ...found };
    };
    const holds = (tag: string, text: string) => (node: NormNode) =>
      Element.tag(node as never) === tag && JSON.stringify(node).includes(`"${text}"`);
    const prepared = await service.prepareBatch({
      programId: PROGRAM,
      expectedHead: head.revision.revisionId,
      batch: {
        entries: [
          {
            kind: "nf-edit",
            nfEdit: {
              operations: [
                {
                  kind: "jsx.move",
                  target: handle(holds("Counter", "solo")),
                  parent: handle(holds("div", "empty")),
                  placement: { kind: "last" },
                },
              ],
            },
          },
        ],
      },
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared, null, 2));
    const result = await service.savePrepared(prepared.prepared);
    if (result.kind !== "saved") throw new Error(JSON.stringify(result, null, 2));
    const moved = result.revision.material.modules.find((row) => row.path === MAIN)!.source;
    expect(moved).not.toBe(source);

    // The program issuer's evidence for a saved successor: no breaks and no operation pairs.
    const originsOf = async (text: string) => {
      const norm = await normalizeProjectSourcesForDerive([{ path: MAIN, source: text }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const roster = programAuthoredSiteRosterV1({
        basis: {
          kind: "program",
          programId: PROGRAM,
          revisionId: null,
          sourceId: hashCanonicalId("b3:", encoder.encode(text)) as `b3:${string}`,
        },
        rows: deriveAuthenticatedAuthoredSiteRows(norm),
      });
      return composeInterpreterSourceOriginsFromUnitsV1({
        rosterId: roster.rosterId,
        units: norm.files.map((file) =>
          bindInterpreterUnitSourceOriginsV1({
            path: file.path,
            module: file.nf,
            sites: roster.rows,
            reader: INTERPRETER_ORIGIN_NF_READER,
          }),
        ),
      });
    };
    const previous = await originsOf(source);
    const next = await originsOf(moved);
    const uses = (material: typeof previous) =>
      material.origins.filter((row) => row.kind === "component" && row.relativePath.length === 0);
    const [from, to] = [source, moved].map((text) => nfRecordIdOf(encoder.encode(text)));
    const proof = deriveInterpreterStateCorrespondenceFromRecordsV1({
      previous: { recordId: from!, origins: previous },
      next: { recordId: to!, origins: next },
      evidence: { previous: from!, next: to!, step: "accepted", breaks: [] },
    });
    // Uses before: solo, right; after: right, solo.
    expect(
      proof.pairs.flatMap((pair) => {
        const at = uses(previous).findIndex((use) => use.originId === pair.previous);
        return at < 0 ? [] : [[at, uses(next).findIndex((use) => use.originId === pair.next)]];
      }),
    ).toEqual([[1, 0]]);
  });

  const MASTER = { collection: "projects", titleField: "title", detailField: "status" };
  const inMain = {
    kind: "jsx" as const,
    path: MAIN,
    parent: { kind: "component" as const, path: MAIN, name: "Main" },
    placement: { kind: "last" as const },
  };
  type Entries = readonly ApplicationOperationV1[];
  type Row = { readonly key: string; readonly fills: Record<string, JsonValue> };
  type Fills = Readonly<Record<string, JsonValue>>;

  it("saves sets of two and of three kinds as one revision each, read back from accepted source; a refusal and a conflict leave the head unchanged", async () => {
    const { service } = harness();
    const head = await created(service);
    // The assembly's part in its own module, and a list outside the assembly in Main.
    const filled = await service.fillTemplateSet({
      programId: PROGRAM,
      expectedHead: head,
      fills: [
        {
          blueprint: "MasterDetail",
          params: MASTER,
          placements: { main: { kind: "module", path: LIST, export: "named" } },
        },
        { template: { library: "RecordList" }, fills: listFills({}), placement: inMain },
      ],
    });
    if (filled.kind !== "saved")
      throw new Error(`expected saved, got ${JSON.stringify(filled, null, 2)}`);
    const catalogAt = async (at: ProgramRevisionId) => {
      const catalog = await service.templateCatalog({ programId: PROGRAM, expectedHead: at });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      return catalog;
    };
    const recordAt = async (at: ProgramRevisionId, id: string) => {
      const read = (await catalogAt(at)).instances({ kind: "read", id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      expect(read.instance.status.integrity, id).toBe("clean");
      return read.instance.record;
    };
    const paramsAt = async (at: ProgramRevisionId, id: string) => {
      const read = (await catalogAt(at)).instances({ kind: "assembly-read", id });
      if (read.kind !== "assembly") throw new Error(JSON.stringify(read));
      expect(read.assembly.integrity).toBe("clean");
      return read.assembly.params;
    };
    const listed = (await catalogAt(filled.revision.revisionId)).instances({ kind: "list" });
    if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
    const main = listed.instances.find((row) => row.assembly?.part === "main")!;
    const list = listed.instances.find((row) => row.assembly === undefined)!;
    const assembly = main.assembly!.id;
    /** The node handle of Main's heading as the revision `at` holds it. */
    const headingAt = async (at: ProgramRevisionId) => {
      const retained = await service.retainedNf({ programId: PROGRAM, revisionId: at });
      if (retained.kind !== "retained") throw new Error("expected retained NF");
      let found: { readonly id: string; readonly occurrence: number[] } | undefined;
      const visit = (node: NormNode, occurrence: readonly number[]): void => {
        if (found === undefined && Element.is(node) && Element.tag(node) === "h1")
          found = { id: node.id, occurrence: [...occurrence] };
        forEachChild(node, (item, index) => visit(item, [...occurrence, index]));
      };
      visit(retained.retained.normalized.files.find((file) => file.path === MAIN)!.nf, []);
      if (found === undefined) throw new Error("no heading in Main");
      return { kind: "node" as const, path: MAIN, ...found };
    };
    const history = async () => (await service.history(PROGRAM))!.length;
    const sorted = (value: boolean, id = list.id) => ({
      kind: "instance.update" as const,
      id,
      changes: { fills: { sortDescending: { kind: "literal" as const, value } } },
    });
    /** The part's recorded fills with its list's presentation and row actions as given. */
    const rowsOf = (fills: Fills) =>
      ((fills.list as { fills: Fills }).fills.rowActions as { items: readonly Row[] }).items;
    const withList = (fills: Fills, rows: readonly Row[], presentation?: string): Fills => {
      const inner = fills.list as { fills: Fills };
      return {
        ...fills,
        list: {
          ...inner,
          fills: {
            ...inner.fills,
            rowActions: { kind: "child-list", items: rows as unknown as JsonValue },
            ...(presentation === undefined
              ? {}
              : { presentation: { kind: "literal", value: presentation } }),
          },
        },
      };
    };
    const saveSet = async (at: ProgramRevisionId, entries: Entries) => {
      const prepared = await service.prepareBatch({
        programId: PROGRAM,
        expectedHead: at,
        batch: { entries: entries },
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared, null, 2));
      const before = await history();
      const result = await service.savePrepared(prepared.prepared);
      if (result.kind !== "saved") throw new Error(JSON.stringify(result, null, 2));
      expect(await history()).toBe(before + 1);
      const source = (path: string) =>
        result.revision.material.modules.find((module) => module.path === path)!.source;
      return {
        prepared,
        at: result.revision.revisionId,
        material: result.revision.material,
        source,
      };
    };
    const original = (await recordAt(filled.revision.revisionId, main.id)).fills;
    const [open, edit, remove] = rowsOf(original);
    expect([open!.key, edit!.key, remove!.key]).toEqual(["c:bkahtx", "c:omm4a4", "c:wrstkj"]);
    /** The override address of the list's row actions. */
    const actions = `${(original.list as unknown as { readonly key: string }).key}/rowActions`;

    // Two template-instance updates, one of them a part of the assembly, are one covered revision.
    // A program's authority applies the batch again, so the plan prints nothing: its forks finish
    // as trees.
    runs.printed = runs.forks = 0;
    const two = await saveSet(filled.revision.revisionId, [
      sorted(true),
      {
        kind: "instance.update",
        id: main.id,
        changes: { fills: withList(original, [open!]) as never },
      },
    ]);
    expect(two.prepared).toMatchObject({
      covered: true,
      entries: [{ changed: true }, { changed: true }],
    });
    expect(runs.printed).toBe(1);
    expect(runs.forks).toBeGreaterThan(0);
    expect((await recordAt(two.at, list.id)).fills.sortDescending).toEqual({
      kind: "literal",
      value: true,
    });
    const overridden = await recordAt(two.at, main.id);
    expect(Object.keys(overridden.overrides!)).toEqual([actions]);
    await expectSavedSourceMatchesRetained(service, two.at, two.material);

    // A refusal of a later entry refuses the set, and so does a keep/take conflict, which names its entry: nothing is saved.
    const count = await history();
    expect(
      await service.prepareBatch({
        programId: PROGRAM,
        expectedHead: two.at,
        batch: { entries: [sorted(false), sorted(true, "i:none")] },
      }),
    ).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
    const noRemove = {
      kind: "assembly.update" as const,
      id: assembly,
      changes: { params: { withRemove: false } },
    };
    expect(
      await service.prepareBatch({
        programId: PROGRAM,
        expectedHead: two.at,
        batch: { entries: [sorted(true), noRemove] },
      }),
    ).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "main", address: actions, options: ["keep", "take"] },
          },
        },
      ],
    });
    expect(
      await service.prepareBatch({
        programId: PROGRAM,
        expectedHead: two.at,
        batch: { entries: [noRemove, sorted(true, main.id)] },
      }),
    ).toMatchObject({
      kind: "refused",
      entries: [0, 1],
      diagnostics: [
        {
          code: "KST_BATCH_CONFLICT",
          repair: {
            id: "fix-batch-conflict",
            params: { reason: "assembly-part", id: assembly, part: "main", instance: main.id },
          },
        },
      ],
    });
    expect(
      await service.prepareBatch({
        programId: PROGRAM,
        expectedHead: two.at,
        batch: {
          entries: [sorted(true), { ...noRemove, changes: { params: { withRemove: true } } }],
        },
      }),
    ).toEqual({ kind: "unchanged" });
    expect(await history()).toBe(count);
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(two.at);
    // The same set with the entry's resolutions: the first entry changes nothing and keeps its index.
    const kept = await saveSet(two.at, [
      sorted(true),
      {
        ...noRemove,
        changes: { ...noRemove.changes, resolutions: { [`main:${actions}`]: "keep" } },
      },
    ]);
    expect(kept.prepared.entries).toEqual([{ changed: false }, { changed: true }]);
    expect(await paramsAt(kept.at, assembly)).toMatchObject({ withRemove: false });
    expect((await recordAt(kept.at, main.id)).overrides![actions]).toMatchObject({
      base: { items: [{ key: open!.key }, { key: edit!.key }] },
      value: { items: [{ key: open!.key }] },
    });

    // Three entries of three kinds are one revision. The assembly entry carries its part's fills: the overridden list, extended, against the new parameters.
    const cards = withList(
      (await recordAt(kept.at, main.id)).fills,
      [open!, edit!, remove!],
      "cards",
    );
    const three = await saveSet(kept.at, [
      {
        kind: "nf-edit",
        nfEdit: {
          operations: [
            {
              kind: "jsx.property.set",
              target: await headingAt(kept.at),
              name: "class",
              valueExpression: '"text-lg"',
            },
          ],
        },
      },
      sorted(false),
      {
        kind: "assembly.update",
        id: assembly,
        changes: {
          params: { presentation: "cards" },
          partFills: { main: { fills: cards as never } },
        },
      },
    ]);
    expect(three.prepared).toMatchObject({
      covered: false,
      entries: [{ changed: true }, { changed: true }, { changed: true }],
    });
    // Read back from accepted source.
    expect(three.source(MAIN)).toContain('<h1 class="text-lg">');
    expect((await recordAt(three.at, list.id)).fills.sortDescending).toEqual({
      kind: "literal",
      value: false,
    });
    expect(await paramsAt(three.at, assembly)).toMatchObject({
      presentation: "cards",
      withRemove: false,
    });
    const extended = await recordAt(three.at, main.id);
    // The presentation follows the parameter; the list alone is the part's override, against the base the parameters now give.
    expect(Object.keys(extended.overrides!)).toEqual([actions]);
    expect(extended.overrides![actions]).toMatchObject({
      base: { items: [{ key: open!.key }, { key: edit!.key }] },
      value: { items: [{ key: open!.key }, { key: edit!.key }, { key: remove!.key }] },
    });
    expect(three.source(LIST)).toContain('"cards"');
    expect(three.source(LIST)).toContain("remove({");

    // The single assembly update takes partFills too: the parameter reaches the overridden list, and the given fills are the part's choice.
    const narrowed = withList(extended.fills, [open!, edit!]);
    const plan = await service.prepareInstanceUpdate({
      programId: PROGRAM,
      expectedHead: three.at,
      query: {
        kind: "assembly-update",
        id: assembly,
        params: { withRemove: true },
        partFills: { main: { fills: narrowed as never } },
      },
    });
    if (plan.kind !== "prepared") throw new Error(JSON.stringify(plan, null, 2));
    const single = await service.savePrepared(plan.prepared);
    if (single.kind !== "saved") throw new Error(JSON.stringify(single, null, 2));
    expect(await paramsAt(single.revision.revisionId, assembly)).toMatchObject({
      presentation: "cards",
      withRemove: true,
    });
    expect((await recordAt(single.revision.revisionId, main.id)).overrides).toMatchObject({
      [actions]: {
        base: { items: [{ key: open!.key }, { key: edit!.key }, { key: remove!.key }] },
        value: { items: [{ key: open!.key }, { key: edit!.key }] },
      },
    });
    expect(
      single.revision.material.modules.find((module) => module.path === LIST)!.source,
    ).not.toContain("remove({");
    expect(await history()).toBe(count + 3);
  }, 240_000);
});

// Project-template caches follow the whole module identity, including its import bindings.
describe("project template caches follow the module's imports", () => {
  const TEMPLATE = "src/t-template.tsx";
  async function fillAt(
    service: ProgramService,
    program: string,
    fills: Record<string, TemplateFillValue>,
    template: ProgramTemplateFillRequestV1["template"] = {
      project: { path: TEMPLATE, export: "T" },
    },
  ) {
    const made = await service.create({
      programId: program,
      files: [{ path: `karst-programs/${program}/Main.tsx`, source: MAIN_SOURCE }],
    });
    if (made.kind !== "saved") throw new Error(JSON.stringify(made));
    return {
      head: made.revision.revisionId,
      result: await service.fillTemplate({
        programId: program,
        expectedHead: made.revision.revisionId,
        template,
        fills,
        placement: { kind: "module", path: `karst-programs/${program}/T.tsx`, export: "named" },
      }),
    };
  }

  it("re-qualifies a template whose import was removed from an identical body", async () => {
    const body =
      'export function T() {\n  const value = NaN();\n  return <p>{String(value)}{hole<string>("t")}</p>;\n}\n';
    const { service, occurrence } = harness({
      apps: [
        {
          ...APP,
          "src/shim.ts": 'export function shim() { return "shim"; }\n',
          [TEMPLATE]: `import { hole } from "karst/templates";\nimport { shim as NaN } from "./shim";\n${body}`,
        },
        { ...APP, [TEMPLATE]: `import { hole } from "karst/templates";\n${body}` },
      ],
    });
    const first = saved((await fillAt(service, "p0", { t: literal("x") })).result);
    expect(first).toMatchObject({ covered: true, slowPath: "template-qualification" });
    occurrence(1);
    // The unchanged body now calls the non-callable ambient NaN, which qualification refuses.
    const { head, result } = await fillAt(service, "p1", { t: literal("y") });
    expect(refused(result).diagnostics.map((row) => row.code)).toContain(
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
    );
    expect((await service.history("p1"))!.map((row) => row.revisionId)).toEqual([head]);
  }, 120_000);

  it("prepares again a template whose import changed, for the program and for a caller's child table", async () => {
    const shims = {
      "src/shim.ts": 'export const val = "shim";\n',
      "src/shim2.ts": 'export const val2 = "shim2";\n',
    };
    const source = (imports: string) => ({
      ...APP,
      ...shims,
      [TEMPLATE]: `import { hole } from "karst/templates";\n${imports}\nexport function T() {\n  return <p>{String(val)}{hole<string>("t")}</p>;\n}\n`,
      "src/c-template.tsx": `${imports}\nexport function C() {\n  return <i>{String(val)}</i>;\n}\n`,
    });
    const { service, occurrence } = harness({
      apps: [
        source('import { val } from "./shim";'),
        source('import { val2 as val } from "./shim2";'),
        {
          ...source('import { val } from "./shim";'),
          "src/c-template.tsx": "export function C() {\n  return <b>changed</b>;\n}\n",
        },
      ],
    });
    const first = saved((await fillAt(service, "p0", { t: literal("x") })).result);
    expect(
      first.revision.material.modules.find((row) => row.path.endsWith("T.tsx"))!.source,
    ).toContain('from "../../src/shim"');
    // A caller-prepared child table from this occurrence.
    const retained = await service.retainedNf({
      programId: "p0",
      revisionId: first.revision.revisionId,
    });
    if (retained.kind !== "retained") throw new Error("expected retained NF");
    const prepared = prepareTemplate(
      retained.retained.normalized.files.find((row) => row.path === "src/c-template.tsx")!,
      "C",
      { templateOrigin: "project" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const childFills = listFills(
      {},
      { rowActions: childList({ table: prepared.table, fills: {} }) },
    );

    occurrence(1);
    const second = saved((await fillAt(service, "p1", { t: literal("y") })).result);
    expect(second).toMatchObject({ covered: true, slowPath: "template-qualification" });
    const printed = second.revision.material.modules.find((row) =>
      row.path.endsWith("T.tsx"),
    )!.source;
    expect(printed).toContain('import { val2 as val } from "../../src/shim2";');
    expect(printed).not.toContain('"../../src/shim"');
    // The caller's stale child table names C; the fill uses C as the current module has it.
    const child = saved(
      (await fillAt(service, "p2", childFills, { library: "RecordList" })).result,
    );
    expect(
      child.revision.material.modules.find((row) => row.path.endsWith("T.tsx"))!.source,
    ).toContain('from "../../src/shim2"');

    occurrence(2);
    // C's declaration changed: the caller's table is not the template any more.
    const stale = refused(
      (await fillAt(service, "p3", childFills, { library: "RecordList" })).result,
    );
    expect(stale.diagnostics.map((row) => [row.code, row.repair.params])).toEqual([
      ["KST_TEMPLATE_NOT_FOUND", { template: "C", reason: "template-not-found" }],
    ]);
  }, 180_000);
});

const IMAGE = asReleaseImageId(`b3:${"9".repeat(32)}`);

/**
 * Activate a saved revision on the durable occurrence's image, both projections: the service's
 * program basis there (the head's, retained) and the activation records derived from it.
 */
async function activateBoth(
  service: ProgramService,
  revision: {
    readonly revisionId: ProgramRevisionId;
    readonly material: ProgramMaterialV1;
  },
  label = "",
): Promise<void> {
  const loaded = await historyOf.get(service)!.loadAcceptedRevision(DURABLE);
  const at = await service.programBasisAt({ revision, occurrence: loaded as never });
  if (!at.ok) throw new Error(`${label}: ${JSON.stringify(at.diagnostics, null, 2)}`);
  for (const projection of ["client", "server"] as const) {
    const activated = await programActivationRecordV1({
      basis: at.basis,
      projection,
      releaseImageId: IMAGE,
      revisionId: revision.revisionId,
    });
    if (!activated.ok)
      throw new Error(`${label} ${projection}: ${JSON.stringify(activated.diagnostics, null, 2)}`);
  }
}

describe("activation still qualifies covered fills", () => {
  // A fast-path save whose activation records qualify its covered units is asserted by the
  // fixture sweep below ("reproduces the executor NF ...").
  it("refuses at activation a defective trusted fill that the fast path saved", async () => {
    const { service, history } = harness();
    const head = await created(service);
    const retained = await service.retainedNf({ programId: PROGRAM, revisionId: head });
    if (retained.kind !== "retained") throw new Error("expected retained NF");
    // A filler defect stand-in: a fragment issued as trusted (test-only access to the
    // package-private issuer) that the program profile refuses: calling the non-callable ambient NaN.
    const bad = (
      await normalizeSource(
        "export function Defect() { const forbidden = NaN(); return <b>{String(forbidden)}</b>; }\n",
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      )
    ).children[0]!;
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: retained.retained.normalized.files,
      operations: [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN },
          placement: { kind: "start" },
          source: issueTrustedNfOperandV1([bad]),
        },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    expect(outcome.verification).toBe("trusted");
    const covered = programCoveredNfV1({
      selector: DURABLE,
      retained: retained.retained.normalized,
      outcome,
    });
    if (covered === undefined || "diagnostic" in covered) throw new Error("expected covered NF");
    const assembled = await assembleProgram(
      {
        programId: PROGRAM,
        selector: DURABLE,
        covered,
        files: [{ path: MAIN, source: outcome.changed[0]!.text }],
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history,
        dependencies: { dependsOn: () => false },
        hostAuthority: async () => HOST,
      },
    );
    if (!assembled.ok) throw new Error(JSON.stringify(assembled.diagnostics, null, 2));
    // The defect is saveable on the fast path ...
    expect(assembled.fastPath).toBe(true);
    expect(calls.qualify).toBe(0);
    // ... and activation refuses it with a code before anything runs: its record qualifies the
    // covered unit without the exemption.
    const activated = await programActivationRecordV1({
      basis: assembled.basis,
      projection: "client",
      releaseImageId: IMAGE,
      revisionId: head,
    });
    expect(activated.ok).toBe(false);
    if (activated.ok) return;
    expect(activated.diagnostics.map((row) => [row.code, row.repair.params?.reason])).toEqual([
      ["KST_EXECUTION_PROFILE_UNSUPPORTED", "unsupported-construct"],
    ]);
    // A forged covered input is refused outright.
    await expect(
      assembleProgram(
        {
          programId: PROGRAM,
          selector: DURABLE,
          covered: { ...covered },
          files: [{ path: MAIN, source: outcome.changed[0]!.text }],
        },
        {
          records: {
            program: { readCatalogRecords: async () => new Map() },
            project: { readCatalogRecords: () => new Map() },
          },
          history,
          dependencies: { dependsOn: () => false },
        },
      ),
    ).rejects.toThrow(TypeError);
    void programAppSourceV1;
  }, 60_000);
});

/**
 * Template-set property for the concrete library fixtures below: across valid fills,
 * the fast path's saved source re-normalizes to exactly the executor's NF (module ids,
 * import manifests, exports). This is what lets a covered fill skip the print guard.
 */
describe("template fixtures: fill, place, print, normalize", () => {
  it("parameterless library components fill as children with covered canonical source", async () => {
    const { service } = harness({
      checker: () => ({
        check: async (request) => ({
          kind: "checked",
          results: request.fills.map(() => ({ ok: true }) as const),
        }),
        close: async () => undefined,
      }),
    });
    let head = await created(service);
    const rows: Record<string, Record<string, TemplateFillValue>> = {
      RecordList: listFills({}),
      RecordDetail: { collection: literal("projects"), id: scope("selectedId") },
      Selection: selectionFills(),
      RowsTable: {
        collection: literal("projects"),
        rows: scope("rows"),
        titleField: field("title"),
        detailField: field("status"),
      },
      RowCount: { collection: literal("projects"), rows: scope("rows"), label: literal("Rows") },
      DataSource: {
        collection: literal("projects"),
        views: childList(
          {
            table: TABLES.templates.get("RowsTable")!.table,
            fills: {
              rows: scope("rows"),
              titleField: field("title"),
              detailField: field("status"),
            },
          },
          {
            table: TABLES.templates.get("RowCount")!.table,
            fills: { rows: scope("rows"), label: literal("Rows") },
          },
        ),
      },
      OpenRecordAction: { rowId: scope("rowId"), select: scope("select") },
      CountCard: { collection: literal("projects"), label: literal("Projects") },
      AggregateCard: {
        collection: literal("projects"),
        valueField: field("priority"),
        label: literal("Total priority"),
      },
      RemoveRecordAction: { collection: literal("projects"), rowId: scope("rowId") },
      SetFieldAction: {
        collection: literal("projects"),
        rowId: scope("rowId"),
        field: field("status"),
        value: literal("active"),
      },
      EditRecordAction: { collection: literal("projects"), rowId: scope("rowId") },
      CreateRecordAction: { collection: literal("projects") },
    };
    // These fixtures cover the declared and inline catalog shapes; later catalog families own
    // their additional property cases rather than changing this group's census.
    const candidates = Object.keys(rows).sort();
    for (const name of candidates) {
      const nf = TABLES.templates.get(name)!.table.nf;
      expect(ComponentDecl.is(nf) && ComponentDecl.params(nf) === undefined, name).toBe(true);
    }
    for (const [index, name] of candidates.entries()) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template:
            name === "RecordDetail"
              ? { library: "Selection" }
              : { project: { path: OUTER_PATH, export: "Outer" } },
          fills:
            name === "RecordDetail"
              ? selectionFills()
              : {
                  action: {
                    kind: "child-template",
                    table: TABLES.templates.get(name)!.table,
                    fills: rows[name]!,
                  },
                },
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Child${index}.tsx`,
            export: "named",
          },
        }),
      );
      expect([name, result.covered, result.uncovered]).toEqual([name, true, []]);
      if (name === "RecordDetail") {
        expectDeclaredNames(result.declared, [
          ["list", `${result.name}List`],
          ["detail", `${result.name}Detail`],
        ]);
      } else if (name === "Selection") {
        const action = result.declared.find((member) => member.slot === "action")!;
        const actionName = expectDeclaredNames([action], [["action", `${result.name}Action`]]).get(
          "action",
        )!;
        expectDeclaredNames(
          result.declared.filter((member) => member.slot !== "action"),
          [
            ["action/list", `${actionName}List`],
            ["action/detail", `${actionName}Detail`],
          ],
        );
      } else if (name === "DataSource") {
        const action = result.declared.find((member) => member.slot === "action")!;
        const actionName = expectDeclaredNames([action], [["action", `${result.name}Action`]]).get(
          "action",
        )!;
        expectDeclaredNames(
          result.declared.filter((member) => member.slot !== "action"),
          [["action/views[0]", `${actionName}Views`]],
        );
      } else if (["RecordList", "CountCard", "AggregateCard", "RowsTable"].includes(name)) {
        expectDeclaredNames(result.declared, [["action", `${result.name}Action`]]);
      } else expect(result.declared).toEqual([]);
      const source = result.revision.material.modules.find(
        (module) => module.path === `karst-programs/${PROGRAM}/Child${index}.tsx`,
      )!.source;
      expectDeclaredReferences(
        source,
        result.declared.map((member) => member.name),
      );
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      await activateBoth(service, result.revision, name);
      head = result.revision.revisionId;
    }
  }, 120_000);

  it("reproduces the executor NF for the library template fixtures over a range of fills", async () => {
    // The subject is canonical form and relink, not the checker: every deferred query is accepted at
    // once (the real checker's verdicts are covered by the checker tests above), so a slow checker
    // start under load cannot leave a case uncovered.
    const { service } = harness({
      checker: () => ({
        check: async (request) => ({
          kind: "checked",
          results: request.fills.map(() => ({ ok: true }) as const),
        }),
        close: async () => undefined,
      }),
    });
    let head = await created(service);
    const schemaFacts = generateProjectCollectionTypings(
      {
        files: [
          {
            path: SCHEMA_PATH,
            nf: await normalizeSource(SCHEMA, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
            imports: [],
          },
        ],
      },
      createProjectCatalogServing().servingProjection,
    ).projection.collectionFacts;
    const createPlan = (collection: string) => {
      const plan = libraryCreateFieldsV1(schemaFacts.collections[collection]!, { links: true });
      if (!plan.ok) throw new Error(JSON.stringify(plan));
      return {
        name: "CreateRecordAction",
        fills: { collection: literal(collection), fields: literal(plan.fields) },
      };
    };
    const setField = (name: string, value: JsonValue) =>
      child("SetFieldAction", { field: field(name), value: literal(value) });
    const cases: { readonly label: string; readonly fills: Record<string, TemplateFillValue> }[] =
      [];
    // One representative per fill shape: each presentation with each sort direction once, and a
    // text, a JSON and a null set-field value.
    for (const [presentation, descending] of [
      ["table", false],
      ["cards", true],
    ] as const) {
      cases.push({
        label: `plain ${presentation} ${descending}`,
        fills: listFills(
          {},
          {
            presentation: literal(presentation),
            sortDescending: literal(descending),
            sortField: field(descending ? "priority" : "title"),
          },
        ),
      });
    }
    for (const [name, value] of [
      ["status", "active"],
      ["meta", { a: [1, "two", null] }],
      ["priority", null],
    ] as const) {
      cases.push({
        label: `set ${name}=${JSON.stringify(value)}`,
        fills: listFills({ rowActions: setField(name, value) }),
      });
    }
    cases.push({
      label: "remove + create",
      fills: listFills({
        rowActions: child("RemoveRecordAction", {}),
        toolbarActions: createPlan("projects"),
      }),
    });
    cases.push({
      label: "tasks: create with a link",
      fills: listFills(
        { toolbarActions: createPlan("tasks") },
        {
          collection: literal("tasks"),
          titleField: field("label"),
          detailField: field("projectId"),
          sortField: field("done"),
          where: literal({ done: { equals: false } }),
        },
      ),
    });
    cases.push({
      label: "tasks: set relationship id",
      fills: listFills(
        { rowActions: setField("projectId", "p-1") },
        {
          collection: literal("tasks"),
          titleField: field("label"),
          detailField: field("done"),
        },
      ),
    });
    cases.push({
      label: "tasks: edit with a link",
      fills: listFills(
        { rowActions: child("EditRecordAction", {}) },
        {
          collection: literal("tasks"),
          titleField: field("label"),
          detailField: field("done"),
        },
      ),
    });

    for (const [index, row] of cases.entries()) {
      const result = await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: row.fills,
        placement: {
          kind: "module",
          path: `karst-programs/${PROGRAM}/Case${index}.tsx`,
          export: "named",
        },
      });
      if (result.kind !== "saved")
        throw new Error(`${row.label}: ${JSON.stringify(result, null, 2)}`);
      expect([row.label, result.covered, result.fastPath, result.uncovered]).toEqual([
        row.label,
        true,
        true,
        [],
      ]);
      await activateBoth(service, result.revision, row.label);
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      head = result.revision.revisionId;
    }
    // Neither the covered saves nor activation ran an exempt-free successor: activation records
    // are derived from each saved basis, reusing its units.
    expect(calls).toMatchObject({ qualify: 0 });
    // Each case prepares both projections on the covered save, and activation prepares none.
    expect(preparations.cold).toBe(2 * cases.length);
    // Activation checked each case's covered client unit without the covered-fill exemption.
    expect(preparations.issuerChecked).toBeGreaterThanOrEqual(cases.length);
  }, 240_000);
});

/** Every saved module re-normalizes with the application source to the retained (covered) NF, ids and imports. */
async function expectSavedSourceMatchesRetained(
  service: ProgramService,
  revisionId: ProgramRevisionId,
  material: ProgramMaterialV1,
  application: Readonly<Record<string, string>> = APP,
): Promise<void> {
  const retained = await service.retainedNf({ programId: PROGRAM, revisionId });
  if (retained.kind !== "retained") throw new Error("expected retained NF");
  const appSource = Object.entries(application).map(([path, source]) => ({ path, source }));
  // The saved text names the records the fill stored in the program's store.
  const records = await programCatalogRecordResolverV1(
    service.catalogRecordReads(PROGRAM),
    material.modules.map((module) => module.source),
  );
  const normalized = await normalizeSavedProgramV1(appSource, material.modules, records);
  if (!normalized.ok) throw new Error(JSON.stringify(normalized.diagnostics, null, 2));
  const view = (files: readonly NormFile[]) =>
    files.map((file) => ({ path: file.path, id: file.nf.id, imports: file.imports }));
  expect(view(normalized.normalized.files)).toEqual(view(retained.retained.normalized.files));
}

describe("child-list host resolution and discovery", () => {
  const parentPath = "src/list-parent.tsx";
  const parent = `import { hole } from "karst/templates";
export function Parent() {
  const rowId: string = "project-1";
  return <section data-collection={hole<string>("collection")}>{hole<JSX.Element[]>("actions", { provides: "collection" })}</section>;
}`;

  it("resolves references, completes each item, and holds/refuses at indexed slot addresses", async () => {
    const { service } = harness({ apps: [{ ...APP, [parentPath]: parent }] });
    const head = await created(service);
    const base = {
      programId: PROGRAM,
      expectedHead: head,
      template: { project: { path: parentPath, export: "Parent" } },
      placement: { kind: "module" as const, path: LIST, export: "named" as const },
    };
    const second = {
      template: { library: "SetFieldAction" },
      fills: { rowId: scope("rowId"), value: literal("active") },
    };
    const first = { template: { library: "RemoveRecordAction" }, fills: { rowId: scope("rowId") } };
    expect(
      await service.fillTemplate({
        ...base,
        fills: { collection: literal("projects"), actions: { kind: "child-list", items: [] } },
      }),
    ).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["actions"],
    });
    expect(
      await service.fillTemplate({
        ...base,
        fills: {
          collection: literal("projects"),
          actions: { kind: "child-list", items: [first, second] },
        },
      }),
    ).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["actions[1]/field"],
    });
    const wrong = refused(
      await service.fillTemplate({
        ...base,
        fills: {
          collection: literal("projects"),
          actions: {
            kind: "child-list",
            items: [
              first,
              {
                ...second,
                fills: { ...second.fills, collection: literal("notes"), field: field("body") },
              },
            ],
          },
        },
      }),
    );
    expect(wrong.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: { params: { slot: "actions[1]/collection", upstream: { collection: "projects" } } },
      },
    ]);
    const fills = {
      collection: literal("projects"),
      actions: {
        kind: "child-list" as const,
        items: [first, { ...second, fills: { ...second.fills, field: field("status") } }],
      },
    };
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: base.template,
      fills,
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    expect(read.slots.map((slot) => slot.id)).toEqual([
      "collection",
      "actions",
      "actions[0]/label",
      "actions[0]/rowId",
      "actions[0]/after",
      "actions[1]/label",
      "actions[1]/confirm",
      "actions[1]/field",
      "actions[1]/value",
      "actions[1]/rowId",
    ]);
    expect(read.slots.find((slot) => slot.id === "actions")).toMatchObject({
      kind: "child-list",
      type: "JSX.Element[]",
    });
    const result = saved(await service.fillTemplate({ ...base, fills }));
    expect(result).toMatchObject({ covered: true, declared: [] });
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
      { ...APP, [parentPath]: parent },
    );
  }, 60_000);

  it("lists no plain value for an accessor slot and no accessor for a plain slot", async () => {
    const path = "src/binding-kinds.tsx";
    const { service } = harness({
      apps: [
        {
          ...APP,
          [path]: `import { hole } from "karst/templates";
export function BindingKinds() {
  const title: string = "t";
  const read: () => string = () => "r";
  return <p>{hole<() => string>("query", { kind: "scope-binding" })()}{hole<string>("text", { kind: "scope-binding" })}</p>;
}`,
        },
      ],
    });
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: await created(service),
      template: { project: { path, export: "BindingKinds" } },
      fills: {},
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    const listed = (id: string) =>
      read.slots.find((slot) => slot.id === id)!.candidates!.map((row) => row.value);
    expect(listed("query")).toEqual(["read"]);
    expect(listed("text")).toEqual(["title"]);
  }, 60_000);

  it("offers exact target child refs only when the parent supplies required scope and the shape can be filled", async () => {
    const candidatePath = "src/candidate-parent.tsx";
    const candidates = {
      ...APP,
      [candidatePath]: `import { hole } from "karst/templates";
export function CandidateParent() { const heading: string = "title"; return <section>{hole<JSX.Element[]>("items", { required: false })}{hole<JSX.Element>("single", { required: false })}</section>; }`,
      "src/heading-child.tsx": `import { hole } from "karst/templates";
export function HeadingChild() { return <h2>{hole<string>("text", { kind: "scope-binding" })}</h2>; }`,
      "src/number-child.tsx": `import { hole } from "karst/templates";
export function NumberChild() { return <p>{hole<number>("number", { kind: "scope-binding" })}</p>; }`,
      "src/shadow-child.tsx": `import { hole } from "karst/templates";
export function ShadowChild() { const heading = 1; return <p>{hole<string>("text", { kind: "scope-binding" })}{heading}</p>; }`,
    };
    const { service } = harness({ apps: [candidates] });
    const head = await created(service);
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: { project: { path: candidatePath, export: "CandidateParent" } },
      fills: {},
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    for (const id of ["items", "single"]) {
      const values = read.slots
        .find((slot) => slot.id === id)!
        .candidates!.map((candidate) => candidate.value);
      expect(values).toContainEqual({
        project: { path: "src/heading-child.tsx", export: "HeadingChild" },
      });
      expect(values).toContainEqual({ project: { path: BANNER_PATH, export: "Banner" } });
      expect(values).not.toContainEqual({
        project: { path: "src/number-child.tsx", export: "NumberChild" },
      });
      expect(values).not.toContainEqual({ project: { path: SAVER_PATH, export: "Saver" } });
      expect(values).not.toContainEqual({ project: { path: INNER_PATH, export: "Inner" } });
      expect(values).not.toContainEqual({
        project: { path: "src/shadow-child.tsx", export: "ShadowChild" },
      });
    }
    const listed = await service.listTemplates({ programId: PROGRAM, expectedHead: head });
    if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
    expect(
      listed.templates.find(
        (row) => "project" in row.template && row.template.project.path === candidatePath,
      )!.slots,
    ).toMatchObject([
      { id: "items", kind: "child-list", required: false },
      { id: "single", kind: "child-template", required: false },
    ]);
  }, 60_000);
});

describe("create checks", () => {
  it("refuses a covered create fill that reuses an ended ephemeral ID and saves nothing", async () => {
    const durable = {
      open: async () => null,
      list: async () => [],
      detachName: async () => undefined,
    };
    const ids = createProgramIds({
      lifetimes: createProgramLifetimes({ durable }),
      durable,
      generation: {
        open: async () => undefined,
        mark: async () => {
          throw new Error("no mark here");
        },
      },
    });
    // The next process after a restart: the registry rebuilt from the program's generation record.
    ids.recover([
      {
        kind: "record",
        record: {
          programId: PROGRAM,
          reservation: null,
          conversation: null,
          creatingConversation: null,
          run: null,
          marker: { persistence: "ephemeral", invocation: "req-1" },
          version: 1,
        },
      },
    ]);
    const { service } = harness({ ids });
    const prepared = await service.prepareTemplateFillSet({
      programId: PROGRAM,
      expectedHead: null,
      source: [{ path: MAIN, source: MAIN_SOURCE }],
      fills: [
        {
          template: { library: "RecordList" },
          fills: listFills({}),
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Projects.tsx`,
            export: "named",
          },
        },
      ],
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared, null, 2));
    expect(await service.savePrepared(prepared.prepared)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "restart", programId: PROGRAM } },
        },
      ],
    });
    expect(await service.open(PROGRAM)).toBeNull();
  }, 60_000);
});

describe("aggregate fills", () => {
  it("covers count-only charts and defaults a numeric chart to sum without missing aggregate", async () => {
    const { service } = harness();
    let head = await created(service);
    const base = {
      collection: literal("projects"),
      groupField: field("status"),
      label: literal("Projects"),
      kind: literal("bar"),
    };
    for (const [index, fills] of [base, { ...base, valueField: field("priority") }].entries()) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: "CollectionChart" },
          fills,
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Chart${index}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      const source = result.revision.material.modules.find((module) =>
        module.path.endsWith(`Chart${index}.tsx`),
      )!.source;
      // Left out, valueField folds away with the branches it decides; filled, it selects its field.
      const valueField = source.match(/const valueField\d* = "priority";/u);
      expect(valueField === null).toBe(index === 0);
      expect(/\.\.\.\{ \[valueField\d*\]: true \}/u.test(source)).toBe(index === 1);
      // The authored fallback is sum, cast to its declared type; without valueField no code reads
      // it, so it folds away.
      expect(
        /const aggregate\d* = "sum" as "sum" \| "average" \| "min" \| "max";/u.test(source),
      ).toBe(index === 1);
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      head = result.revision.revisionId;
    }
  }, 120_000);

  it("fills AggregateCard with server where and retains its empty-value display", async () => {
    const { service } = harness();
    const result = saved(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: await created(service),
        template: { library: "AggregateCard" },
        fills: {
          collection: literal("projects"),
          valueField: field("priority"),
          aggregate: literal("average"),
          label: literal("Average priority"),
          where: literal({ status: { equals: "archived" } }),
        },
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    const source = result.revision.material.modules.find((module) => module.path === LIST)!.source;
    expect(source).toContain('status: { equals: "archived" }');
    const valueField = source.match(/const (field\d*) = "priority";/u);
    expect(valueField).not.toBeNull();
    const operation = source.match(/const (operation\d*) = "average" as /u);
    expect(operation).not.toBeNull();
    expect(source).toContain(`measures: { value: { [${operation![1]}]: ${valueField![1]} } }`);
    expect(source).not.toMatch(/\bfind\(/u);
    expect(source).toContain('"—"');
    expect(source).not.toContain("filter_");
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);
});

describe("grouping fills", () => {
  it("saves ungrouped, enum, boolean and date lists without asking for schema-derived order", async () => {
    const { service } = harness();
    let head = await created(service);
    const cases: Record<string, TemplateFillValue>[] = [
      {},
      { groupField: field("status") },
      {
        collection: literal("tasks"),
        titleField: field("label"),
        detailField: field("done"),
        groupField: field("done"),
      },
      { groupField: field("due"), bucket: literal("week") },
    ];
    for (const [index, extra] of cases.entries()) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: "RecordList" },
          fills: listFills({}, extra),
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Grouped${index}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      const source = result.revision.material.modules.find((module) =>
        module.path.endsWith(`Grouped${index}.tsx`),
      )!.source;
      // RecordListView groups by its groupKey attribute, which an ungrouped list leaves out.
      const grouped = [undefined, "status", "done", "due"][index];
      if (grouped === undefined) expect(source).not.toContain("groupKey");
      else expect(source).toContain(`groupKey="${grouped}"`);
      if (index === 1) expect(source).toContain('["active", "archived"]');
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      head = result.revision.revisionId;
    }
  }, 120_000);
});

describe("tone and embedded chart fills", () => {
  it("offers schema values and covers optional tones on authored lists", async () => {
    const { service } = harness();
    let head = await created(service);
    for (const [collection, expected] of [
      [
        "projects",
        [{ name: "status", kind: "enum", required: true, values: ["active", "archived"] }],
      ],
      ["tasks", [{ name: "done", kind: "boolean", required: false, values: ["true", "false"] }]],
    ] as const) {
      const read = await service.readTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: { collection: literal(collection) },
      });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      expect(read.slots.find((slot) => slot.id === "tones")).toMatchObject({
        required: false,
        from: "field-tones",
        whereFields: expected,
        rowKeys: {
          kind: "array",
          members: [
            { name: "key", type: "string", required: true },
            { name: "value", type: "string", required: true },
            {
              name: "tone",
              required: true,
              values: ["default", "secondary", "outline", "success", "warning", "error"],
            },
          ],
        },
      });
    }
    for (const [index, tones] of [
      undefined,
      [{ key: "status", value: "active", tone: "success" }],
    ].entries()) {
      const result = saved(
        await service.fillTemplate({
          programId: PROGRAM,
          expectedHead: head,
          template: { library: "RecordList" },
          fills: listFills({}, tones === undefined ? {} : { tones: literal(tones) }),
          placement: {
            kind: "module",
            path: `karst-programs/${PROGRAM}/Tones${index}.tsx`,
            export: "named",
          },
        }),
      );
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      await expectSavedSourceMatchesRetained(
        service,
        result.revision.revisionId,
        result.revision.material,
      );
      head = result.revision.revisionId;
    }
    const bad = refused(
      await service.fillTemplate({
        programId: PROGRAM,
        expectedHead: head,
        template: { library: "RecordList" },
        fills: listFills(
          {},
          { tones: literal([{ key: "status", value: "missing", tone: "success" }]) },
        ),
        placement: { kind: "module", path: LIST, export: "named" },
      }),
    );
    expect(bad.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: { params: { slot: "tones.0.value", upstream: { collection: "projects" } } },
      },
    ]);
    expect((await service.open(PROGRAM))!.head.revisionId).toBe(head);
  }, 120_000);

  it("covers derived grouping by label and refuses an unsupported supplied order", async () => {
    const { service } = harness();
    const head = await created(service);
    const fills = (groupBy: JsonValue) => ({
      collection: literal("projects"),
      views: childList({
        table: TABLES.templates.get("DataTableElement")!.table,
        fills: {
          rows: scope("rows"),
          columns: literal([{ key: "status", header: "Status" }]),
          groupBy: literal(groupBy),
        },
      }),
    });
    const base = {
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "DataSource" },
      placement: { kind: "module" as const, path: LIST, export: "named" as const },
    };
    const bad = refused(
      await service.fillTemplate({
        ...base,
        fills: fills({ key: "status", order: ["active", "archived"] }),
      }),
    );
    expect(bad.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: { params: { slot: "views[0]/groupBy.order" } },
      },
    ]);
    const result = saved(await service.fillTemplate({ ...base, fills: fills({ key: "status" }) }));
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);

  it("requires embedded chart data and covers valid charts without a collection", async () => {
    const { service } = harness();
    const head = await created(service);
    const base = {
      programId: PROGRAM,
      expectedHead: head,
      template: { library: "DataChart" },
      placement: { kind: "module" as const, path: LIST, export: "named" as const },
    };
    const read = await service.readTemplate({
      programId: PROGRAM,
      expectedHead: head,
      template: base.template,
      fills: {},
    });
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    expect(read.slots.find((slot) => slot.id === "data")).toMatchObject({
      kind: "literal",
      from: "chart-data",
      required: true,
    });
    expect(await service.fillTemplate({ ...base, fills: { kind: literal("bar") } })).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["data"],
    });
    const wrong = refused(
      await service.fillTemplate({
        ...base,
        fills: {
          kind: literal("bar"),
          data: literal({ labels: ["A"], datasets: [{ label: "D", data: [] }] }),
        },
      }),
    );
    expect(wrong.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        // No upstream values: the message prints none (never `for {}`).
        message: "Template fill data.datasets.0.data is not listed",
        repair: { params: { slot: "data.datasets.0.data", upstream: {} } },
      },
    ]);
    const result = saved(
      await service.fillTemplate({
        ...base,
        fills: {
          kind: literal("bar"),
          title: literal("Embedded"),
          data: literal({ labels: ["A", "B"], datasets: [{ label: "D", data: [1, null] }] }),
        },
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    expect(result.revision.material.serverEntries).toEqual([]);
    await expectSavedSourceMatchesRetained(
      service,
      result.revision.revisionId,
      result.revision.material,
    );
  }, 120_000);
});
