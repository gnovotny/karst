import { beforeAll, describe, expect, test, vi } from "vitest";
import type { ServerCallableContract } from "@karst/server-operation";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  decodeUiArtifactV1,
  ecosystemLibraryIdsFromBytes,
  libraryLinkLimitsLine,
} from "@karst/atlas";
import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { admittedNfClaimOwnerV1 } from "@karst/nf-interpreter";
import {
  NO_ROUTE_DIRECTORY_V1,
  entityStatementFromNorm,
  nativeRouteProjectionV1,
  projectExportRowsV1,
  projectIdOf,
} from "@karst/nf-transform";
import {
  buildDeclIndex,
  decodeNfUnitV1,
  moduleStatements,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  issuedServerRecordOf,
  serverInterpreterEnvironmentModulePath,
} from "@karst/app-host/publication";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { clientModuleRosterSpecifiersV1 } from "@karst/client-compiler/session-compile";
import {
  admitSelectedArtifactForServing,
  entityContentIdsFromArtifact,
  releaseImageIdOfArtifact,
} from "@karst/app-host";

import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { resetChunkScanCachesForTests } from "../../client-compiler/src/compile/import-merge.js";
import { ClientInstalledPackageError } from "../../client-compiler/src/compile/contracts.js";
import { uiEcosystemBuilder } from "../../client-compiler/test/ui-render-fixture.js";
import {
  createProjectOwnerProviderV1,
  type ProjectOwnerWorkEventV1,
} from "../src/project-owner-provider.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import {
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
} from "../src/project-revision-preparer-join.js";
import { projectAdmissionServerCallableAnalysisV1 } from "../src/project-admission-policy-facts.js";
import {
  deriveColdProjectFacts,
  nativeFactsViewOfV1,
  retainedCurrentOwnerFactsV1,
  retainedServerOnlyModulesV1,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { normalizedSourceFileForDerivedV1 } from "../src/project-derive.js";
import { retainedInterpretedReportsV1 } from "../src/interpreted-successor-application.js";
import type { InvalidationWorkItemV1 } from "../src/semantic-invalidation-basis.js";
import { projectExecutableProjectionV1 } from "../src/project-executable-projection.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import {
  clientRevisionApplicationClientV1,
  clientRevisionAttachmentHooksV1,
  clientRevisionRuntimeTrackingV1,
  clientRevisionAttachmentSupportV1,
  clientRevisionCarrierPartitionKeyV1,
  clientRevisionClaimPartitionV1,
  clientRevisionEntryCarrierV1,
  clientRevisionLibraryLinkV1,
  clientRevisionPartitionAuthorityV1,
  clientRevisionRequestedEcosystemSpecifiersV1,
  clientRevisionSourceMapUpdateV1,
  clientRevisionSourceModuleIdV1,
  materializeClientRevisionPublicationOwnerV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";
import { deriveRuntimeSignalPlanV1 } from "../src/runtime-signal-plan-derivation.js";
import {
  encodeServerOperationClaimOwnerV1,
  retainServerOperationContributorProjectionV1,
  serverOperationClaimOwnerMatchesColdFactsV1,
} from "../src/server-operation-artifact.js";
import {
  projectServerContributorProjectionOriginV1,
  projectServerContributorProjectionV1,
} from "../src/project-server-contributor-projection.js";

/** Compiler preparation followed by emission of exactly those prepared inputs. */
async function emitted(
  provider: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
  observe?: (event: ProjectOwnerWorkEventV1) => void,
): Promise<ColdPreparationOwnerAttemptV1> {
  const attempt = await pending;
  if (attempt.kind !== "prepared") return attempt;
  return provider.emit(
    attempt.prepared.facts,
    attempt.prepared,
    new AbortController().signal,
    observe,
  );
}

const E = new TextEncoder();

// Hex keeps byte equality exact; toEqual walks the encoding (up to ~0.5 MB) element by element.
function encodedOwnerHex(owner: Parameters<typeof encodeServerOperationClaimOwnerV1>[0]): string {
  return Buffer.from(encodeServerOperationClaimOwnerV1(owner)).toString("hex");
}
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

function context(
  ssr = true,
  attachmentHooks = false,
  runtimeTracking = true,
  routing?: RoutingConfigurationV1,
  defaultExecutor?: {
    readonly client: "esm" | "interpreter";
    readonly server: "esm" | "interpreter";
  },
  commit?: "autocommit",
  effectsAnalysis?: false,
): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1,
          name: `${kind}-project-owner-provider`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr,
      ...(attachmentHooks ? { attachmentHooks } : {}),
      ...(runtimeTracking ? {} : { runtimeTracking: false as const }),
      ...(routing === undefined ? {} : { routing }),
      ...(defaultExecutor === undefined ? {} : { defaultExecutor }),
      ...(commit === undefined ? {} : { commit }),
      ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
    },
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

function source(value: number, installed = true, linked = false) {
  const files = [
    Object.freeze({
      path: "app/main.tsx",
      kind: "module" as const,
      bytes: E.encode(
        'import { createSignal } from "solid-js";\n' +
          "export function App(){ const [n, setN] = createSignal(1); setN; return <div>{n()}</div>; }\n",
      ),
    }),
    Object.freeze({
      path: "app/other.tsx",
      kind: "module" as const,
      bytes: E.encode(
        (installed ? 'import { Button } from "@kobalte/core";\n' : "") +
          `export function Other(){ ${installed ? "Button; " : ""}return <span>${value}</span>; }\n`,
      ),
    }),
    ...(linked
      ? [
          Object.freeze({
            path: "app/route.ts",
            kind: "module" as const,
            bytes: E.encode(
              '"use server"; "use interpreter";\n' +
                "export async function read(): Promise<number> { return 7; }\n",
            ),
          }),
        ]
      : []),
  ];
  return Object.freeze({ revision: 1 as const, files: Object.freeze(files) });
}

async function facts(
  value: number,
  installed = true,
  linked = false,
  ssr = true,
): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(value, installed, linked),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(ssr),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function linkedStyleFacts(css: string): Promise<ColdFactSnapshot> {
  const project = source(3, true, true);
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            ...project.files,
            Object.freeze({
              path: "app/theme.css",
              kind: "stylesheet" as const,
              bytes: E.encode(css),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function rosterBoundActionFacts(): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                [
                  'import { action } from "solid-js";',
                  "function Child(){ return <span>ready</span>; }",
                  "export function App(){ const run=action(function*(){ yield 1; }); return <main><Child /><button onClick={()=>run()}>go</button></main>; }",
                  "",
                ].join("\n"),
              ),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function packageComponentFacts(): Promise<ColdFactSnapshot> {
  const project = source(1, false, false);
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            project.files.map((file) =>
              file.path !== "app/other.tsx"
                ? file
                : Object.freeze({
                    path: file.path,
                    kind: file.kind,
                    bytes: E.encode(
                      'import { Button } from "@kobalte/core/button";\n' +
                        "export function Other(){ return <Button>go</Button>; }\n",
                    ),
                  }),
            ),
          ),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function platformComponentFacts(): Promise<ColdFactSnapshot> {
  const project = source(1, false, false);
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            project.files.map((file) =>
              file.path !== "app/other.tsx"
                ? file
                : Object.freeze({
                    path: file.path,
                    kind: file.kind,
                    bytes: E.encode(
                      'import { Dynamic, Portal } from "@solidjs/web";\n' +
                        'export function Other(){ return <Portal><Dynamic component="b">ported</Dynamic></Portal>; }\n',
                    ),
                  }),
            ),
          ),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function serverReferenceFacts(
  withUse: boolean,
  unrelatedValue = 1,
  withEntity = false,
): Promise<ColdFactSnapshot> {
  const project = source(1, false, false);
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            ...project.files.map((file) =>
              file.path === "app/main.tsx"
                ? Object.freeze({
                    path: file.path,
                    kind: file.kind,
                    bytes: E.encode(
                      'import { createSignal } from "solid-js";\n' +
                        'import { GET } from "@solidjs/web/server-functions";\n' +
                        'export const load = GET(async (value: number): Promise<number> => { "use server"; return value; });\n' +
                        "export function App(){ const [n, setN] = createSignal(1); setN; return <div>{n()}</div>; }\n",
                    ),
                  })
                : file.path === "app/other.tsx"
                  ? Object.freeze({
                      path: file.path,
                      kind: file.kind,
                      bytes: E.encode(
                        withUse
                          ? 'import { query } from "@solidjs/router";\n' +
                              'import { load } from "./main";\n' +
                              'export const item = query(load, "item");\n' +
                              "export function Other(){ return <span>plain</span>; }\n"
                          : "export function Other(){ return <span>plain</span>; }\n",
                      ),
                    })
                  : file,
            ),
            Object.freeze({
              path: "app/plain.tsx",
              kind: "module" as const,
              bytes: E.encode(
                (withEntity
                  ? 'import { collection } from "karst/db";\n' +
                    'export const Task = collection("task", { title: { type: "text" } });\n'
                  : "") + `export function Plain(){ return <span>${unrelatedValue}</span>; }\n`,
              ),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function serverValueUseFacts(
  callerCalls: boolean,
  keeperUses: boolean,
): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/main.tsx",
              [
                'export async function save(value: number): Promise<number> { "use server"; return value; }',
                'export async function ping(): Promise<number> { "use server"; return 1; }',
                "export function App(){ return <button onClick={() => ping()}>ready</button>; }",
                "",
              ].join("\n"),
            ),
            module(
              "app/caller.tsx",
              callerCalls
                ? 'import { save } from "./main";\nexport function Caller(){ return <button onClick={() => save(1)}>c</button>; }\n'
                : "export function Caller(){ return <span>c</span>; }\n",
            ),
            module(
              "app/keeper.tsx",
              keeperUses
                ? 'import { save } from "./main";\nexport const keep = save;\n'
                : "export const keep = 1;\n",
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function reservedCapabilityMembershipFacts(
  importsDb: boolean,
  clientUsesKobalte: boolean,
): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                [
                  'import { query } from "@solidjs/router";',
                  ...(importsDb ? ['import { drizzle } from "karst/db";'] : []),
                  ...(clientUsesKobalte ? ['import { Button } from "@kobalte/core";'] : []),
                  'export async function load(value: number): Promise<number> { "use server"; return value; }',
                  'export const item = query(load, "item");',
                  `export function App(){ ${clientUsesKobalte ? "Button; " : ""}return <main>ready</main>; }`,
                  "",
                ].join("\n"),
              ),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function entityMembershipFacts(
  withEntity: boolean,
  standalone = false,
): Promise<ColdFactSnapshot> {
  const project = source(1, false, false);
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            project.files.map((file) =>
              file.path !== "app/other.tsx"
                ? file
                : Object.freeze({
                    path: file.path,
                    kind: file.kind,
                    bytes: E.encode(
                      withEntity
                        ? 'import { collection } from "karst/db";\n' +
                            `${standalone ? "" : "export const Task = "}collection("task", { title: { type: "text" } });\n` +
                            `${standalone ? "" : "export const Note = "}collection("note", { body: { type: "text" } });\n`
                        : "export function Other(){ return <span>plain</span>; }\n",
                    ),
                  }),
            ),
          ),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function entrySwitchFacts(includePreferredEntry: boolean): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            ...(includePreferredEntry
              ? [
                  Object.freeze({
                    path: "app/main.tsx",
                    kind: "module" as const,
                    bytes: E.encode("export function App(){ return <main>preferred</main>; }\n"),
                  }),
                ]
              : []),
            Object.freeze({
              path: "app/other.tsx",
              kind: "module" as const,
              bytes: E.encode("export function Other(){ return <aside>successor</aside>; }\n"),
            }),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function crossFileComponentAdditionFacts(
  withImportedComponent: boolean,
): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({
      path,
      kind: "module" as const,
      bytes: E.encode(text),
    });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            withImportedComponent
              ? [
                  module(
                    "app/main.tsx",
                    [
                      'import { Marker } from "./marker";',
                      "export function App(){ return <main><Marker /></main>; }",
                      "",
                    ].join("\n"),
                  ),
                  module("app/marker.tsx", "export function Marker(){ return <span />; }\n"),
                ]
              : [
                  module("app/main.tsx", "export function App(){ return <main />; }\n"),
                  Object.freeze({
                    path: "app/main.css",
                    kind: "stylesheet" as const,
                    bytes: E.encode("main {}\n"),
                  }),
                ],
          ),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function contributorOperationFacts(
  unrelatedValue: number,
  bridgeFactor = 2,
): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({
      path,
      kind: "module" as const,
      bytes: E.encode(text),
    });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/bare.tsx",
              "export function bareHelper(value: number): number { return value + 1; }\n",
            ),
            module(
              "app/bridge.tsx",
              [
                `export function bridge(value: number): number { return value * ${bridgeFactor}; }`,
                "",
              ].join("\n"),
            ),
            module(
              "app/main.tsx",
              [
                'import { query } from "@solidjs/router";',
                'import { bridge as importedBridge } from "./bridge";',
                'import { unrelated } from "./unrelated";',
                "function localHelper(value: number): number { return value - 1; }",
                'export async function load(value: number): Promise<number> { "use server"; return localHelper(importedBridge(bareHelper(value))); }',
                'export const item = query(load, "item");',
                "export function App(){ unrelated; return <div>ready</div>; }",
                "",
              ].join("\n"),
            ),
            module(
              "app/unrelated.tsx",
              `export function unrelated() { return ${unrelatedValue}; }\n`,
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
        // `bareHelper` is a bare cross-file export supplied by the opt-in import repair.
        autoRepair: true,
      },
      new AbortController().signal,
    )
  ).facts;
}

async function crossFileNativeActionFacts(helperOffset: number): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({
      path,
      kind: "module" as const,
      bytes: E.encode(text),
    });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/actions.ts",
              [
                'import { action } from "@solidjs/router";',
                'import { execute } from "./operations";',
                'export const save = action(execute, "save");',
                "",
              ].join("\n"),
            ),
            module(
              "app/helper.ts",
              [
                `export function increment(value: number): number { return value + ${helperOffset}; }`,
                "",
              ].join("\n"),
            ),
            module(
              "app/main.tsx",
              [
                'import { save } from "./actions";',
                "export function App(){ save; return <main>ready</main>; }",
                "",
              ].join("\n"),
            ),
            module(
              "app/operations.ts",
              [
                'import { increment } from "./helper";',
                'export async function execute(value: number): Promise<number> { "use server"; return increment(value); }',
                "",
              ].join("\n"),
            ),
            module(
              "app/unrelated.tsx",
              "export function Unrelated(){ return <aside>alone</aside>; }\n",
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

async function emittedServerGraphFacts(
  setupValue: number,
  unrelatedValue: number,
): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({
      path,
      kind: "module" as const,
      bytes: E.encode(text),
    });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/main.tsx",
              [
                'import { createSignal } from "solid-js";',
                "export function App(){ const [value, setValue] = createSignal(1); setValue; return <main>{value()}</main>; }",
                "",
              ].join("\n"),
            ),
            module(
              "app/route.ts",
              [
                'import { setupValue } from "./setup";',
                "const loaded = setupValue;",
                'export async function route(): number { "use server"; return 1; }',
                "",
              ].join("\n"),
            ),
            module("app/setup.ts", `export const setupValue = ${setupValue};\n`),
            module(
              "app/unrelated.tsx",
              `export function Unrelated(){ return <aside>${unrelatedValue}</aside>; }\n`,
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

/**
 * A routed project whose HTTP handler calls a handler-only helper (`stamp` is its value) and a
 * helper the page also renders. `handlerSuffix` edits the handler body; `pageImports` adds a
 * page import of the handler-only helper (`helper`) or of the route file itself (`route`);
 * `interpretedHelper` selects the interpreter for the handler-only helper.
 */
async function httpRouteFacts(
  stamp: number,
  {
    handlerSuffix = "",
    handlerBody = "",
    helperBody = "",
    commit,
    pageImports,
    interpretedHelper = false,
    interpretedRoute = false,
    interpretedPage = false,
    split = false,
    esmRoute = false,
    serverFunction,
  }: {
    /** Leading statements of a server function the page names through `action` or `query`. */
    readonly serverFunction?: { readonly body: string; readonly vehicle: "action" | "query" };
    readonly handlerSuffix?: string;
    /** Leading statements of the route handler's body. */
    readonly handlerBody?: string;
    /** Leading statements of the shared helper's body, not a handler. */
    readonly helperBody?: string;
    /** `data.database.commit`, as the admission configuration records it. */
    readonly commit?: "autocommit";
    /** The route file selects `"use esm"`. */
    readonly esmRoute?: boolean;
    /** The split default `{ client: "interpreter", server: "esm" }` (SSR off). */
    readonly split?: boolean;
    readonly pageImports?: "helper" | "route";
    readonly interpretedHelper?: boolean;
    readonly interpretedRoute?: boolean;
    /** A relaxed page and shared helper: the client has an NF record (CSR). */
    readonly interpretedPage?: boolean;
  } = {},
): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
  const pageImport =
    pageImports === "helper"
      ? 'import { stamp } from "./lib/stamp";'
      : pageImports === "route"
        ? 'import { GET } from "./routes/api/stamp";'
        : "";
  const pageUse =
    pageImports === "helper" ? "{stamp()}" : pageImports === "route" ? "{String(GET)}" : "";
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/lib/shared.ts",
              `${interpretedPage ? '"use interpreter";\n' : ""}export function label(): string { return "shared-label"; }\n`,
            ),
            module(
              "app/lib/stamp.ts",
              `${interpretedHelper ? '"use interpreter";\n' : ""}export function stamp(): string { ${helperBody}return "stamp-v${stamp}"; }\n`,
            ),
            ...(serverFunction === undefined
              ? []
              : [
                  module(
                    "app/lib/ops.ts",
                    serverFunction.vehicle === "query"
                      ? 'import { GET } from "@solidjs/web/server-functions";\n' +
                          `export const op = GET(async () => { "use server"; ${serverFunction.body}return 1; });\n`
                      : `export async function op() { "use server"; ${serverFunction.body}return 1; }\n`,
                  ),
                ]),
            module(
              "app/main.tsx",
              [
                ...(interpretedPage ? ['"use interpreter";'] : []),
                ...(serverFunction === undefined
                  ? []
                  : [
                      `import { ${serverFunction.vehicle} } from "@solidjs/router";`,
                      'import { op } from "./lib/ops";',
                      `export const opVehicle = ${serverFunction.vehicle}(op, "op");`,
                    ]),
                'import { createSignal } from "solid-js";',
                'import { label } from "./lib/shared";',
                // A type-only import of the route file names no runtime module.
                'import type { Stamp } from "./routes/api/stamp";',
                pageImport,
                `export function App(){ const [value, setValue] = createSignal(1); setValue; const shown: Stamp = label(); return <main>{value()}{shown}${pageUse}</main>; }`,
                "",
              ].join("\n"),
            ),
            module(
              "app/routes/api/stamp.ts",
              [
                ...(interpretedRoute ? ['"use interpreter";'] : esmRoute ? ['"use esm";'] : []),
                'import { label } from "../../lib/shared";',
                'import { stamp } from "../../lib/stamp";',
                "export type Stamp = string;",
                `export function GET(): Stamp { ${handlerBody}return stamp() + label() + "${handlerSuffix}"; }`,
                "",
              ].join("\n"),
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(
          !interpretedPage && !split,
          false,
          true,
          { directory: "app/routes", pages: "explicit" },
          split ? SPLIT_EXECUTOR : undefined,
          commit,
        ),
      },
      new AbortController().signal,
    )
  ).facts;
}

/**
 * Upstream's `fullstack` data layer: `app/lib/users.ts` holds a `query` whose `"use server"` body
 * calls `app/server/db.ts` (`marked`: it starts with `import "server-only"`); the page reads the
 * query. `clientImport` adds a page import of `db.ts` itself.
 */
async function serverOnlyFacts({
  marked = true,
  clientImport = false,
  ssr = true,
  interpreted = false,
  heading = "users",
  dynamicImport = false,
}: {
  readonly marked?: boolean;
  readonly clientImport?: boolean;
  /**
   * The query's `"use server"` body loads the marked module with `import()`; `"constant"` names it
   * through a module `const`.
   */
  readonly dynamicImport?: boolean | "constant";
  readonly ssr?: boolean;
  readonly interpreted?: boolean;
  /** The page's static text. */
  readonly heading?: string;
} = {}): Promise<ColdFactSnapshot> {
  const module = (path: string, text: string) =>
    Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze([
            module(
              "app/server/db.ts",
              [
                ...(marked ? ['import "server-only";'] : []),
                'const users: string[] = ["DB-ROW-SECRET"];',
                "export function listUsers(): string[] { return users; }",
                "",
              ].join("\n"),
            ),
            module(
              "app/lib/users.ts",
              [
                'import { query } from "@solidjs/router";',
                ...(dynamicImport === "constant"
                  ? [
                      'const DB = "../server/db";',
                      'export const getUsers = query(async (): Promise<string[]> => { "use server"; const db = await import(DB); return db.listUsers(); }, "users");',
                    ]
                  : dynamicImport
                    ? [
                        'export const getUsers = query(async (): Promise<string[]> => { "use server"; const db = await import("../server/db"); return db.listUsers(); }, "users");',
                      ]
                    : [
                        'import { listUsers } from "../server/db";',
                        'export const getUsers = query(async (): Promise<string[]> => { "use server"; return listUsers(); }, "users");',
                      ]),
                "",
              ].join("\n"),
            ),
            module(
              "app/main.tsx",
              [
                'import { createSignal } from "solid-js";',
                'import { getUsers } from "./lib/users";',
                ...(clientImport ? ['import { listUsers } from "./server/db";'] : []),
                `export function App(){ const [count, setCount] = createSignal(0); return <main><h1>${heading}</h1><button onClick={() => void getUsers().then((rows) => setCount(rows.length))}>{count()}</button>${clientImport ? "{listUsers().length}" : ""}</main>; }`,
                "",
              ].join("\n"),
            ),
          ]),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(
          ssr,
          false,
          true,
          undefined,
          interpreted ? { client: "interpreter", server: "interpreter" } : undefined,
        ),
      },
      new AbortController().signal,
    )
  ).facts;
}

const SPLIT_EXECUTOR = Object.freeze({ client: "interpreter", server: "esm" } as const);

/** The ESM server image's modules of the interpreted `live-edit` shape: no interpreted module. */
const IMAGE_MODULES: readonly string[] = [
  "__karst/capabilities/auth.js",
  "__karst/capabilities/storage.js",
  "__karst/db-schema.js",
  serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
];

/**
 * Every byte the browser receives from a client owner: the emitted modules and the interpreted
 * client NF record's units (their module NF) and record.
 */
async function browserBytesText(
  client: Parameters<typeof materializeClientRevisionPublicationOwnerV1>[0],
): Promise<string> {
  const publication = await materializeClientRevisionPublicationOwnerV1(client);
  const decoder = new TextDecoder();
  const prepared = publication.interpreted?.prepared;
  return [
    ...[
      publication.cold,
      ...(publication.uiBrowserModules ?? []),
      ...publication.dynamicModules,
    ].flatMap((module) => (module === undefined ? [] : [decoder.decode(module.bytes)])),
    ...(prepared === undefined
      ? []
      : [
          decoder.decode(prepared.recordBytes),
          ...[...prepared.units.values()].map((unit) => decoder.decode(unit.bytes)),
        ]),
  ].join("\n");
}

/** The browser bytes of an `httpRouteFacts` owner lack the handler-only helper and keep the shared one. */
async function expectHandlerFreeClient(
  client: Parameters<typeof clientRevisionPartitionAuthorityV1>[0],
  stamp: string,
  { interpretedPage = false }: { readonly interpretedPage?: boolean } = {},
): Promise<void> {
  expect(clientRevisionPartitionAuthorityV1(client, "app/routes/api/stamp.ts")).toBeUndefined();
  expect(clientRevisionPartitionAuthorityV1(client, "app/lib/stamp.ts")).toBeUndefined();
  // A relaxed shared helper is a unit of the client NF record, not a compiled partition.
  if (!interpretedPage)
    expect(clientRevisionPartitionAuthorityV1(client, "app/lib/shared.ts")).toBeDefined();
  // The route file keeps its source identity; only its partition is absent.
  expect(clientRevisionSourceModuleIdV1(client, "app/routes/api/stamp.ts")).toBeDefined();
  const browser = await browserBytesText(client);
  expect(browser).toContain("shared-label");
  expect(browser).not.toContain(`"stamp-${stamp}"`);
}

type EcosystemModule = Awaited<ReturnType<EcosystemBundleBuilder>>;

/** `adapt`: replaces the fixture's link builder, given it and the root module every link loads. */
async function ecosystemBuilder(
  adapt?: (base: EcosystemBundleBuilder, root: EcosystemModule) => EcosystemBundleBuilder,
): Promise<EcosystemBundleBuilder> {
  const original = await clientEcosystemBuilderFixture();
  const library = original.library!;
  const root = await original({
    specifiers: [],
    libraryHash: library.hash,
    libraryUrl: library.url,
    dev: false,
  });
  const fixture = uiEcosystemBuilder(library, root);
  const base = adapt === undefined ? fixture : adapt(fixture, root);
  const candidates = new WeakMap<object, EcosystemCandidateIdentityV1>();
  const installedGraphIdentity = hashCanonicalId(
    "b3:",
    E.encode("project-owner-provider-installed-graph"),
  );
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      candidates.set(
        module,
        Object.freeze({
          revision: 1 as const,
          ecosystemCandidateDigest: hashCanonicalId(
            "b3:",
            E.encode(
              JSON.stringify({
                installedGraphIdentity,
                sortedRequestedSpecifiers,
                library: options.libraryHash,
                module: module.hash,
              }),
            ),
          ),
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash as `b3:${string}`,
          ecosystemModuleHash: module.hash as `b3:${string}`,
          ecosystemModuleUrl: module.url,
        }),
      );
      return module;
    },
    {
      library: base.library,
      libraryModulesOf: base.libraryModulesOf,
      installedGraphIdentity,
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(module),
    },
  );
}

describe("project owner producers", () => {
  let provider: ReturnType<typeof createProjectOwnerProviderV1>;
  let csrProvider: ReturnType<typeof createProjectOwnerProviderV1>;
  let beforeFacts: ColdFactSnapshot;
  let options: Parameters<typeof createProjectOwnerProviderV1>[0];

  beforeAll(async () => {
    options = {
      projectId: "project-owner-provider",
      tenantId: "project-owner-provider",
      activationId: hashCanonicalId("b3:", E.encode("project-owner-provider-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      clientPorts: Object.freeze({
        publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
          Object.freeze({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
            ),
          }),
      }),
      preferredModule: "app/main.tsx",
      sourceRosterHead: (projectId) =>
        Object.freeze({
          sessionId: "project-owner-provider",
          walEpoch: "project-owner-provider-v1",
          seq: 0,
          projectId,
        }),
      clientEcosystemBuilder: await ecosystemBuilder(),
    };
    provider = createProjectOwnerProviderV1(options);
    csrProvider = createProjectOwnerProviderV1(options);
    beforeFacts = await facts(1);
  }, 60_000);

  test("CSR omits the UI carrier and keeps an unrelated edit on affected-owner preparation", async () => {
    const beforeFacts = await facts(1, true, false, false);
    const opening = await emitted(
      csrProvider,
      csrProvider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("CSR opening production failed");
    expect(opening.owners.server.artifact.uiArtifact).toBeUndefined();
    const prospective = await facts(2, true, false, false);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      csrProvider,
      csrProvider.prepareAffected!(
        {
          beforeFacts,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/other.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/other.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    if (successor.kind !== "prepared") throw new Error("CSR successor production failed");
    expect(successor.owners.server.artifact.uiArtifact).toBeUndefined();
    expect(successor.owners.server).toBe(opening.owners.server);
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
  }, 30_000);

  test("keeps an ESM-only project's interpreted stage warm across two edits", async () => {
    // The opening owner pass retains an empty interpreted basis: no edit is `retained-basis-missing`.
    const stages = new Map<string, number>();
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const counting = async <T>(run: () => Promise<T>): Promise<T> => {
      const previous = slot.__karstWorkSinkV1;
      slot.__karstWorkSinkV1 = {
        span: () => undefined,
        mark: () => undefined,
        count: (name: string, amount = 1) => {
          if (name.startsWith("service.interpreted.stage."))
            stages.set(name, (stages.get(name) ?? 0) + amount);
        },
      };
      try {
        return await run();
      } finally {
        slot.__karstWorkSinkV1 = previous;
      }
    };
    let beforeFacts = await facts(1, true, false, false);
    const opening = await emitted(
      csrProvider,
      csrProvider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("ESM-only opening production failed");
    let owners = opening.owners;
    for (const value of [2, 3]) {
      stages.clear();
      const prospective = await facts(value, true, false, false);
      const successor = await counting(() =>
        emitted(
          csrProvider,
          csrProvider.prepareAffected!(
            {
              beforeFacts,
              before: owners,
              prospective,
              affectedPaths: Object.freeze(["app/other.tsx"]),
              workItems: Object.freeze([
                {
                  owner: "app/other.tsx",
                  reasons: [{ kind: "source-content" as const, owner: "app/other.tsx" }],
                },
              ]),
              currentEntryChanged: false,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                ["app/other.tsx"],
                owners.client.entry,
                () => {},
              ),
              observe: () => {},
            },
            new AbortController().signal,
          ),
        ),
      );
      if (successor.kind !== "prepared")
        throw new Error(`ESM-only successor ${value} production failed`);
      expect(successor.owners.nf).toBeNull();
      expect([...stages.keys()]).toEqual(["service.interpreted.stage.warm"]);
      beforeFacts = prospective;
      owners = successor.owners;
    }
  }, 60_000);

  test("reseals both UI projections from affected owners for an ordinary client edit", async () => {
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    expect(opening.kind).toBe("prepared");
    if (opening.kind !== "prepared") throw new Error("opening owner production failed");
    expect(opening.owners.nf).toBeNull();
    expect(opening.owners.effects).toBeNull();
    expect(opening.owners.server.artifact.canonicalProject).toBeUndefined();
    expect(opening.owners.server.carrierPath).toBe(opening.owners.client.entryPath);
    expect(serverOperationClaimOwnerMatchesColdFactsV1(opening.owners.server, beforeFacts)).toBe(
      true,
    );
    expect(opening.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@kobalte/core",
      "@solidjs/router",
    ]);

    const prospective = await facts(2);
    const events: ProjectOwnerWorkEventV1[] = [];
    const currentCompilerFacts = currentOwnerCompilerFactsV1(
      prospective,
      ["app/other.tsx"],
      opening.owners.client.entry,
      () => {},
    );
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/other.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts,
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    expect(successor.kind).toBe("prepared");
    if (successor.kind !== "prepared") throw new Error("warm owner production failed");
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (cold.kind !== "prepared") throw new Error("cold owner production failed");
    expect(successor.owners.server).not.toBe(opening.owners.server);
    expect(opening.owners.server.rows).toEqual([]);
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    expect(successor.owners.client).not.toBe(opening.owners.client);
    expect(successor.owners.server.artifact.uiArtifact).toEqual(
      cold.owners.server.artifact.uiArtifact,
    );
    // Only the edited owner is analyzed and compiled, on both sides.
    const paths = (kind: ProjectOwnerWorkEventV1["kind"]) =>
      events.filter((event) => event.kind === kind).map((event) => event.path);
    expect(paths("producer-compile")).toEqual(["app/other.tsx"]);
    expect(paths("producer-ui-compile")).toEqual(["app/other.tsx"]);
    expect(paths("producer-ui-analysis")).toEqual(["app/other.tsx"]);
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
  }, 120_000);

  test("matches cold client authority when one edit adds an imported component", async () => {
    const before = await crossFileComponentAdditionFacts(false);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("component opening production failed");
    const prospective = await crossFileComponentAdditionFacts(true);
    const affectedPaths = Object.freeze(["app/main.css", "app/main.tsx", "app/marker.tsx"]);
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: () => {},
        },
        new AbortController().signal,
      ),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("component successor production failed");
    }
    expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/main.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(cold.owners.client, "app/main.tsx"),
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.client.manifest.authorityId).toBe(
      cold.owners.client.manifest.authorityId,
    );
  }, 30_000);

  test("rebuilds the server carrier when the preferred client entry is removed", async () => {
    const before = await entrySwitchFacts(true);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("entry opening production failed");
    expect(opening.owners.server.carrierPath).toBe("app/main.tsx");
    const prospective = await entrySwitchFacts(false);
    const entry = currentClientEntrySelectionV1(
      before,
      prospective,
      ["app/main.tsx"],
      opening.owners.client,
      () => {},
    );
    expect(entry.changed).toBe(true);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: entry.affectedPaths,
          currentEntryChanged: entry.changed,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            entry.affectedPaths,
            entry.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("entry successor production failed");
    }
    expect(successor.owners.server.carrierPath).toBe("app/other.tsx");
    expect(successor.owners.server.carrierPath).toBe(cold.owners.server.carrierPath);
    expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(
      events.filter((event) => event.kind === "complete-roster").map((event) => event.roster),
    ).toEqual(["source", "nf"]);
  }, 30_000);

  test("rebuilds complete current outputs when installed membership changes", async () => {
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("opening owner production failed");
    const prospective = await facts(2, false);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/other.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/other.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    expect(successor.kind).toBe("prepared");
    if (successor.kind !== "prepared") throw new Error("global owner production failed");
    expect(successor.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@solidjs/router",
    ]);
    expect(successor.owners.client.ecosystem?.identity.ecosystemModuleHash).not.toBe(
      opening.owners.client.ecosystem?.identity.ecosystemModuleHash,
    );
    expect(serverOperationClaimOwnerMatchesColdFactsV1(successor.owners.server, prospective)).toBe(
      true,
    );
    expect(
      events.filter((event) => event.kind === "complete-roster").map((event) => event.roster),
    ).toEqual(["source", "nf"]);
    expect(events.filter((event) => event.kind === "producer-compile")).toHaveLength(2);
  }, 30_000);

  test("links an interpreted successor whose added barrel name binds an unserved root by change, equal to cold", async () => {
    // `Button` and `TextField` are defined by their own roots; `Dialog` stays on the entry.
    const barrels = new Map([
      [
        "@kobalte/core",
        new Map<string, readonly [string, string]>([
          ["Button", ["@kobalte/core/button", "Button"]],
          ["TextField", ["@kobalte/core/text-field", "TextField"]],
        ]),
      ],
    ]);
    const barrelProvider = createProjectOwnerProviderV1({
      ...options,
      clientEcosystemBuilder: Object.assign(await ecosystemBuilder(), { barrels }),
    });
    const barrelFacts = async (names: string) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: Object.freeze({
              revision: 1 as const,
              files: Object.freeze([
                Object.freeze({
                  path: "app/main.tsx",
                  kind: "module" as const,
                  bytes: E.encode(
                    `"use interpreter";\nimport { ${names} } from "@kobalte/core";\n` +
                      `export function App(){ return <main>{[${names}].map(String).join()}</main>; }\n`,
                  ),
                }),
              ]),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(false, false, true, undefined, SPLIT_EXECUTOR),
          },
          new AbortController().signal,
        )
      ).facts;
    const before = await barrelFacts("Button, Dialog");
    const opening = await emitted(
      barrelProvider,
      barrelProvider.prepare(before, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("barrel opening production failed");
    expect(opening.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@kobalte/core",
      "@kobalte/core/button",
      "@solidjs/router",
    ]);
    // `@kobalte/core` is served, but `TextField` binds `@kobalte/core/text-field`, which is not.
    const prospective = await barrelFacts("Button, Dialog, TextField");
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      barrelProvider,
      barrelProvider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/main.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/main.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    if (successor.kind !== "prepared") throw new Error("barrel successor production failed");
    expect(successor.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@kobalte/core",
      "@kobalte/core/button",
      "@kobalte/core/text-field",
      "@solidjs/router",
    ]);
    // The grown roster links by change (`clientRevisionGrownLinkV1`), as cold links it.
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    const cold = await emitted(
      barrelProvider,
      barrelProvider.prepare(prospective, new AbortController().signal),
    );
    if (cold.kind !== "prepared") throw new Error("barrel cold production failed");
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.client.ecosystem?.identity).toEqual(
      cold.owners.client.ecosystem?.identity,
    );
  }, 60_000);

  /**
   * The client library roster by change (`installedRosterChangeV1`): each shape runs the edit warm
   * and cold and compares the client artifact and manifest authority, the link bytes, the
   * requested roster, the server artifact and the diagnostics. `@lucide/solid` is a barrel whose
   * every name binds its own root, as Lucide's does.
   */
  describe("installed library roster by change", () => {
    const LUCIDE_BARRELS = new Map([
      [
        "@lucide/solid",
        new Map<string, readonly [string, string]>(
          ["Plus", "Minus", "Check", "Star"].map((name) => [
            name,
            [`@lucide/solid/icons/${name.toLowerCase()}`, "default"],
          ]),
        ),
      ],
    ]);
    let rosterProvider: ReturnType<typeof createProjectOwnerProviderV1>;
    beforeAll(async () => {
      rosterProvider = createProjectOwnerProviderV1({
        ...options,
        clientEcosystemBuilder: Object.assign(await ecosystemBuilder(), {
          barrels: LUCIDE_BARRELS,
        }),
      });
    }, 60_000);
    /** A roster provider whose link builder is `adapt`'s (`ecosystemBuilder`). */
    const adaptedRosterProvider = async (adapt: Parameters<typeof ecosystemBuilder>[0]) =>
      createProjectOwnerProviderV1({
        ...options,
        clientEcosystemBuilder: Object.assign(await ecosystemBuilder(adapt), {
          barrels: LUCIDE_BARRELS,
        }),
      });
    const CHECK_ROOT = "@lucide/solid/icons/check";

    const rosterFacts = async (
      files: Readonly<Record<string, string>>,
      executor: "esm" | "interpreter",
    ) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: Object.freeze({
              revision: 1 as const,
              files: Object.freeze(
                Object.entries(files).map(([path, text]) =>
                  Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
                ),
              ),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(false, false, true, undefined, {
              client: executor,
              server: executor,
            }),
          },
          new AbortController().signal,
        )
      ).facts;

    /** A page that names `names` from `specifier` (one statement per entry) and reads them. */
    const page = (component: string, imports: readonly (readonly [string, string])[]) =>
      imports.map(([names, specifier]) => `import { ${names} } from "${specifier}";\n`).join("") +
      `export function ${component}(){ return <main>{[${imports
        .map(([names]) => names.replace(/\w+ as /gu, ""))
        .join(", ")}].map(String).join()}</main>; }\n`;

    type Outcome =
      | Readonly<{ kind: "prepared"; owners: PreparedOwners }>
      | Readonly<{ kind: "refused"; diagnostics: unknown }>;
    const outcome = async (
      attempt: () => Promise<ColdPreparationOwnerAttemptV1>,
    ): Promise<Outcome> => {
      try {
        const result = await attempt();
        if (result.kind === "prepared") return { kind: "prepared", owners: result.owners };
        if (result.kind === "refused") return { kind: "refused", diagnostics: result.diagnostics };
        throw new Error(`owner production was ${result.kind}`);
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error)) throw error;
        return { kind: "refused", diagnostics: { code: (error as { code: unknown }).code } };
      }
    };

    /** `run`'s value and the compile jobs it issued. */
    async function countingCompileJobs<T>(
      run: () => Promise<T>,
    ): Promise<{ value: T; issued: number }> {
      const slot = globalThis as { __karstWorkSinkV1?: unknown };
      const previous = slot.__karstWorkSinkV1;
      let issued = 0;
      slot.__karstWorkSinkV1 = {
        span: () => undefined,
        mark: () => undefined,
        count: (name: string, amount = 1) => {
          if (name === "client-executor.compile-jobs.issued") issued += amount;
        },
      };
      try {
        return { value: await run(), issued };
      } finally {
        slot.__karstWorkSinkV1 = previous;
      }
    }

    /** Warm successor of `opening` and cold preparation of `after`, compared; the warm outcome. */
    async function rosterStep(
      before: ColdFactSnapshot,
      opening: PreparedOwners,
      after: Readonly<Record<string, string>>,
      affectedPaths: readonly string[],
      executor: "esm" | "interpreter",
      /** False: the warm outcome alone, with no cold preparation run or compared. */
      compare = true,
      provider = rosterProvider,
    ) {
      const prospective = await rosterFacts(after, executor);
      let completeReason: string | undefined;
      let completeRoster = false;
      const paths = Object.freeze([...affectedPaths].sort());
      const { value: warm, issued } = await countingCompileJobs(() =>
        outcome(() =>
          emitted(
            provider,
            provider.prepareAffected!(
              {
                beforeFacts: before,
                before: opening,
                prospective,
                affectedPaths: paths,
                currentEntryChanged: false,
                currentCompilerFacts: currentOwnerCompilerFactsV1(
                  prospective,
                  paths,
                  opening.client.entry,
                  () => {},
                ),
                observe: (event) => {
                  if (event.kind === "complete-roster") completeRoster = true;
                },
              },
              new AbortController().signal,
            ).then((attempt) => {
              if (attempt.kind === "prepared") completeReason = attempt.prepared.completeReason;
              return attempt;
            }),
          ),
        ),
      );
      if (!compare) return { prospective, warm, completeReason, completeRoster, issued };
      const cold = await outcome(() =>
        emitted(provider, provider.prepare(prospective, new AbortController().signal)),
      );
      if (warm.kind !== "prepared" || cold.kind !== "prepared") {
        expect(warm).toEqual(cold);
        return { prospective, warm, completeReason, completeRoster, issued };
      }
      const [w, c] = [warm.owners, cold.owners];
      expect(w.client.artifactAuthorityId).toBe(c.client.artifactAuthorityId);
      expect(w.client.manifest.authorityId).toBe(c.client.manifest.authorityId);
      expect(clientRevisionRequestedEcosystemSpecifiersV1(w.client)).toEqual(
        clientRevisionRequestedEcosystemSpecifiersV1(c.client),
      );
      expect(w.client.ecosystem?.identity).toEqual(c.client.ecosystem?.identity);
      const linkHex = (owners: PreparedOwners) => {
        const module = clientRevisionLibraryLinkV1(owners.client)?.module;
        return module === undefined ? undefined : Buffer.from(module.bytes).toString("hex");
      };
      expect(linkHex(warm.owners)).toBe(linkHex(cold.owners));
      expect(w.server.artifactAuthorityId).toBe(c.server.artifactAuthorityId);
      return { prospective, warm, completeReason, completeRoster, issued };
    }

    async function rosterOpening(
      files: Readonly<Record<string, string>>,
      executor: "esm" | "interpreter",
      provider = rosterProvider,
    ) {
      const facts = await rosterFacts(files, executor);
      const opening = await emitted(
        provider,
        provider.prepare(facts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("roster opening production failed");
      return { facts, owners: opening.owners };
    }

    const BASE = Object.freeze({
      "app/main.tsx": page("App", [["Plus, Minus", "@lucide/solid"]]),
      "app/other.tsx": page("Other", [["Minus", "@lucide/solid"]]),
    });

    for (const executor of ["esm", "interpreter"] as const) {
      test(`(${executor}) a second barrel statement whose names are all served keeps the roster, by change`, async () => {
        const opening = await rosterOpening(BASE, executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toEqual([
          "@lucide/solid/icons/minus",
          "@lucide/solid/icons/plus",
          "@solidjs/router",
        ]);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          {
            ...BASE,
            "app/other.tsx": page("Other", [
              ["Minus", "@lucide/solid"],
              ["Plus", "@lucide/solid"],
            ]),
          },
          ["app/other.tsx"],
          executor,
        );
        expect(step.warm.kind).toBe("prepared");
        expect(step.completeReason).toBeUndefined();
      }, 60_000);

      test(`(${executor}) dropping an icon another module still imports keeps the roster, by change`, async () => {
        const opening = await rosterOpening(BASE, executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": page("App", [["Plus", "@lucide/solid"]]) },
          ["app/main.tsx"],
          executor,
        );
        expect(step.warm.kind).toBe("prepared");
        expect(step.completeReason).toBeUndefined();
      }, 60_000);

      test(`(${executor}) dropping the last importer of a root takes the complete pass`, async () => {
        const opening = await rosterOpening(BASE, executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": page("App", [["Minus", "@lucide/solid"]]) },
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeReason).toBe("global-rebuild");
        if (step.warm.kind !== "prepared") throw new Error("root removal was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toEqual([
          "@lucide/solid/icons/minus",
          "@solidjs/router",
        ]);
      }, 60_000);

      test(`(${executor}) dropping the last @solidjs/router import keeps the roster, by change`, async () => {
        // The native Router tree puts `@solidjs/router` in the roster whatever the modules import.
        const opening = await rosterOpening(
          {
            ...BASE,
            "app/main.tsx": page("App", [
              ["Plus, Minus", "@lucide/solid"],
              ["useLocation", "@solidjs/router"],
            ]),
          },
          executor,
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          BASE,
          ["app/main.tsx"],
          executor,
        );
        expect(step.warm.kind).toBe("prepared");
        expect(step.completeReason).toBeUndefined();
        if (step.warm.kind !== "prepared") return;
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toEqual([
          "@lucide/solid/icons/minus",
          "@lucide/solid/icons/plus",
          "@solidjs/router",
        ]);
      }, 60_000);

      test(`(${executor}) dropping a library only a server function still names takes the complete pass`, async () => {
        // Cold counts no import of a module whose declarations are all server stubs.
        const files = (meta: boolean) =>
          Object.freeze({
            "app/main.tsx":
              (meta ? 'import { Title } from "@solidjs/meta";\n' : "") +
              'import { Plus } from "@lucide/solid";\nimport { save } from "./actions";\n' +
              `export function App(){ return <main onClick={() => save()}>{[Plus${meta ? ", Title" : ""}].map(String).join()}</main>; }\n`,
            "app/actions.ts":
              'import { Title } from "@solidjs/meta";\n' +
              'export async function save(): Promise<string> { "use server"; return String(Title); }\n',
          });
        const opening = await rosterOpening(files(true), executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toEqual([
          "@lucide/solid/icons/plus",
          "@solidjs/meta",
          "@solidjs/router",
        ]);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files(false),
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeReason).toBe("global-rebuild");
        if (step.warm.kind !== "prepared") throw new Error("library removal was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toEqual([
          "@lucide/solid/icons/plus",
          "@solidjs/router",
        ]);
      }, 60_000);

      test(`(${executor}) a page that adds a barrel name with an unserved root grows the roster`, async () => {
        const opening = await rosterOpening(BASE, executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": page("App", [["Plus, Minus, Check", "@lucide/solid"]]) },
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeReason).toBeUndefined();
        if (step.warm.kind !== "prepared") throw new Error("root addition was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toEqual([
          "@lucide/solid/icons/check",
          "@lucide/solid/icons/minus",
          "@lucide/solid/icons/plus",
          "@solidjs/router",
        ]);
      }, 60_000);

      test(`(${executor}) a component module that imports query adds an unserved root, by change`, async () => {
        // A component declaration is always projected, whatever the module's other imports.
        const withQuery = (names: string) =>
          page("App", [
            [names, "@lucide/solid"],
            ["query", "@solidjs/router"],
          ]);
        const opening = await rosterOpening(
          { ...BASE, "app/main.tsx": withQuery("Plus, Minus") },
          executor,
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": withQuery("Plus, Minus, Check") },
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeRoster).toBe(false);
        if (step.warm.kind !== "prepared") throw new Error("root addition was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          "@lucide/solid/icons/check",
        );
      }, 60_000);

      test(`(${executor}) a new module that adds a non-barrel root grows the roster, by change`, async () => {
        const opening = await rosterOpening(BASE, executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          {
            ...BASE,
            "app/live.ts":
              'import { withLiveRefresh } from "karst/reactive-data";\n' +
              "export const live = String(withLiveRefresh);\n",
            "app/main.tsx":
              'import { Plus, Minus } from "@lucide/solid";\nimport { live } from "./live";\n' +
              "export function App(){ return <main>{[Plus, Minus, live].map(String).join()}</main>; }\n",
          },
          ["app/live.ts", "app/main.tsx"],
          executor,
        );
        expect(step.completeRoster).toBe(false);
        if (step.warm.kind !== "prepared") throw new Error("new module was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          "karst/reactive-data",
        );
      }, 60_000);

      test(`(${executor}) two chained edits, each adding a root, grow the roster by change`, async () => {
        const opening = await rosterOpening(BASE, executor);
        const first = {
          ...BASE,
          "app/main.tsx": page("App", [["Plus, Minus, Check", "@lucide/solid"]]),
        };
        const one = await rosterStep(
          opening.facts,
          opening.owners,
          first,
          ["app/main.tsx"],
          executor,
        );
        expect(one.completeRoster).toBe(false);
        if (one.warm.kind !== "prepared") throw new Error("first edit was refused");
        const two = await rosterStep(
          one.prospective,
          one.warm.owners,
          { ...first, "app/other.tsx": page("Other", [["Minus, Star", "@lucide/solid"]]) },
          ["app/other.tsx"],
          executor,
        );
        expect(two.completeRoster).toBe(false);
        if (two.warm.kind !== "prepared") throw new Error("second edit was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(two.warm.owners.client)).toEqual([
          "@lucide/solid/icons/check",
          "@lucide/solid/icons/minus",
          "@lucide/solid/icons/plus",
          "@lucide/solid/icons/star",
          "@solidjs/router",
        ]);
      }, 60_000);

      test(`(${executor}) an edit that adds a root and is refused in server analysis refuses by change as cold does`, async () => {
        // Its last direct call gone, `keep`'s value use of `save` refuses
        // (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE).
        const files = (check: boolean) =>
          Object.freeze({
            "app/actions.ts":
              'export async function save(): Promise<string> { "use server"; return "ok"; }\n',
            "app/keeper.tsx": 'import { save } from "./actions";\nexport const keep = save;\n',
            "app/main.tsx": check
              ? 'import { Plus, Check } from "@lucide/solid";\nimport { keep } from "./keeper";\n' +
                "export function App(){ return <main onClick={() => keep}>{[Plus, Check].map(String).join()}</main>; }\n"
              : 'import { Plus } from "@lucide/solid";\nimport { save } from "./actions";\nimport { keep } from "./keeper";\n' +
                "export function App(){ return <main onClick={() => { void save(); return keep; }}>{[Plus].map(String).join()}</main>; }\n",
          });
        const opening = await rosterOpening(files(false), executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files(true),
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeRoster).toBe(false);
        expect(step.warm).toMatchObject({ kind: "refused" });
        expect(JSON.stringify(step.warm)).toContain("KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE");
      }, 60_000);

      test(`(${executor}) a grown link that moves a root the predecessor served takes the complete pass`, async () => {
        // Retained chunks import each root by the URL the predecessor's link served. A builder may
        // rename existing outputs when the roster grows (a split bundle's hashed chunk names); this
        // one serves every root from a copy of the root module once the roster holds the check icon.
        const provider = await adaptedRosterProvider((base, root) => {
          const bytes = Uint8Array.from([...root.bytes, ...E.encode("\n// moved\n")]);
          const hash = hashCanonicalId("b3:", bytes);
          const moved = { ...root, bytes, hash, url: clientModuleUrl(hash) };
          return Object.assign(
            async (options: Parameters<EcosystemBundleBuilder>[0]) => {
              const module = await base(options);
              if (!options.specifiers.includes(CHECK_ROOT)) return module;
              const linked = E.encode(
                new TextDecoder()
                  .decode(module.bytes)
                  .replaceAll(root.url, moved.url)
                  .replaceAll(root.hash, moved.hash),
              );
              const linkedHash = hashCanonicalId("b3:", linked);
              return {
                bytes: linked,
                hash: linkedHash,
                url: clientModuleUrl(linkedHash),
                map: new Uint8Array(),
              };
            },
            { library: base.library, libraryModulesOf: async () => [root, moved] },
          );
        });
        const opening = await rosterOpening(BASE, executor, provider);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": page("App", [["Plus, Minus, Check", "@lucide/solid"]]) },
          ["app/main.tsx"],
          executor,
          true,
          provider,
        );
        expect(step.completeReason).toBe("global-rebuild");
        if (step.warm.kind !== "prepared") throw new Error("root addition was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          CHECK_ROOT,
        );
      }, 60_000);

      test(`(${executor}) a name a held root does not keep refuses by change, as cold does`, async () => {
        // The library partition holds `@kobalte/core` only for other installed packages: its root
        // keeps `Button`. Swapping the import for `TextField` keeps the roster, so the edit takes
        // the addressed path, which must check the held root's export limit as cold does.
        const HELD = "@kobalte/core";
        const provider = await adaptedRosterProvider((base, root) => {
          const bytes = Uint8Array.from([...root.bytes, ...E.encode("\n// held\n")]);
          const hash = hashCanonicalId("b3:", bytes);
          const held = { ...root, bytes, hash, url: clientModuleUrl(hash) };
          return Object.assign(
            async (options: Parameters<EcosystemBundleBuilder>[0]) => {
              const module = await base(options);
              const at = Object.keys(ecosystemLibraryIdsFromBytes(module.bytes))
                .sort()
                .indexOf(HELD);
              if (at < 0) return module;
              let index = -1;
              const lines = new TextDecoder()
                .decode(module.bytes)
                .split("\n")
                .map((line) =>
                  line.startsWith("export * from ") && ++index === at
                    ? `export * from ${JSON.stringify(held.url)};`
                    : line,
                );
              lines.splice(3, 0, libraryLinkLimitsLine(new Map([[held.url, ["Button"]]])).trim());
              const linked = E.encode(lines.join("\n"));
              const linkedHash = hashCanonicalId("b3:", linked);
              return {
                bytes: linked,
                hash: linkedHash,
                url: clientModuleUrl(linkedHash),
                map: new Uint8Array(),
              };
            },
            { library: base.library, libraryModulesOf: async () => [root, held] },
          );
        });
        const opening = await rosterOpening(
          { ...BASE, "app/main.tsx": page("App", [["Button", HELD]]) },
          executor,
          provider,
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": page("App", [["TextField", HELD]]) },
          ["app/main.tsx"],
          executor,
          true,
          provider,
        );
        expect(step.completeRoster).toBe(false);
        expect(step.warm).toMatchObject({ kind: "refused" });
        expect(JSON.stringify(step.warm)).toContain("KST_HELD_LIBRARY_EXPORT_UNAVAILABLE");
      }, 60_000);

      for (const serverRefusal of [false, true]) {
        test(`(${executor}) a root the browser cannot load, ${serverRefusal ? "beside" : "without"} a server refusal, refuses as cold does`, async () => {
          // Cold analyzes the server before it links the roster: with both faults it reports the
          // server's. The builder refuses the check icon as a package needing a Node builtin.
          const provider = await adaptedRosterProvider((base) =>
            Object.assign(
              async (options: Parameters<EcosystemBundleBuilder>[0]) => {
                if (options.specifiers.includes(CHECK_ROOT))
                  throw new ClientInstalledPackageError(CHECK_ROOT, "builtin", "node:fs");
                return base(options);
              },
              { library: base.library, libraryModulesOf: base.libraryModulesOf },
            ),
          );
          const files = (check: boolean) =>
            Object.freeze({
              "app/actions.ts":
                'export async function save(): Promise<string> { "use server"; return "ok"; }\n',
              "app/keeper.tsx": 'import { save } from "./actions";\nexport const keep = save;\n',
              "app/main.tsx":
                `import { Plus${check ? ", Check" : ""} } from "@lucide/solid";\n` +
                (check && serverRefusal ? "" : 'import { save } from "./actions";\n') +
                'import { keep } from "./keeper";\n' +
                `export function App(){ return <main onClick={() => { ${
                  check && serverRefusal ? "" : "void save(); "
                }return keep; }}>{[Plus${check ? ", Check" : ""}].map(String).join()}</main>; }\n`,
            });
          const opening = await rosterOpening(files(false), executor, provider);
          const step = await rosterStep(
            opening.facts,
            opening.owners,
            files(true),
            ["app/main.tsx"],
            executor,
            true,
            provider,
          );
          expect(step.warm).toMatchObject({ kind: "refused" });
          expect(JSON.stringify(step.warm)).toContain(
            serverRefusal
              ? "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE"
              : "KST_DEPENDENCY_NODE_BUILTIN",
          );
        }, 60_000);
      }

      // Each kind of statement beside a server function, the module importing `@solidjs/meta`:
      // the roster part's projection must say what cold counts.
      const server =
        'export async function x(): Promise<string> { "use server"; return String(Title); }\n';
      const PROJECTION_KINDS: readonly (readonly [string, string, "projected" | "none"])[] = [
        ["a server function", server, "none"],
        [
          "two server functions",
          `${server}export async function z(): Promise<string> { "use server"; return "z"; }\n`,
          "none",
        ],
        [
          "a GET export",
          'import { GET } from "@solidjs/web/server-functions";\nexport const x = GET(async () => { "use server"; return String(Title); });\n',
          "none",
        ],
        [
          'a "use server" module',
          '"use server";\nimport { Title } from "@solidjs/meta";\nexport async function x(): Promise<string> { return String(Title); }\n',
          "none",
        ],
        [
          'a "use server" module exporting an arrow',
          '"use server";\nimport { Title } from "@solidjs/meta";\nexport const x = async (): Promise<string> => String(Title);\n',
          "none",
        ],
        [
          "a server function and an uncalled GET export",
          `${server}import { GET } from "@solidjs/web/server-functions";\nexport const g = GET(async () => { "use server"; return "g"; });\n`,
          "none",
        ],
        ["a server function and a side-effect import", `import "./side";\n${server}`, "none"],
        ["a server function and a re-export", `${server}export { y } from "./side";\n`, "none"],
        ["a server function and a const", `${server}export const y = 1;\n`, "projected"],
        ["a server function and a statement", `${server}console.log("k");\n`, "projected"],
        [
          "a server function and a local function",
          `function helper(): string { return "h"; }\n${server}`,
          "projected",
        ],
        ["a server function and a type", `${server}export type T = string;\n`, "projected"],
        [
          "a server function and an interface",
          `${server}export interface I { a: 1 }\n`,
          "projected",
        ],
        ["a server function and a class", `${server}export class C { a = 1; }\n`, "projected"],
        ["a server function and an enum", `${server}export enum E { A = 1 }\n`, "projected"],
        [
          "a server function and a collection",
          `import { collection } from "karst/db";\n${server}export const Task = collection("task", { title: { type: "text" } });\n`,
          "none",
        ],
        [
          "a server function and declare global",
          `${server}declare global { interface KarstProbe { a: 1 } }\n`,
          "projected",
        ],
        [
          "a server function, a collection and a const",
          `import { collection } from "karst/db";\n${server}export const Task = collection("task", { title: { type: "text" } });\nexport const y = 1;\n`,
          "projected",
        ],
        // A server callable projects with its source replaced by the stub, called or not.
        [
          "a GET export and an uncalled server callable",
          'import { GET } from "@solidjs/web/server-functions";\nexport const x = GET(async () => { "use server"; return String(Title); });\nexport const z = async () => { "use server"; return 1; };\n',
          "projected",
        ],
        [
          "a called server callable",
          'export const x = async () => { "use server"; return String(Title); };\n',
          "projected",
        ],
        [
          "a query",
          'import { query } from "@solidjs/router";\nimport { load } from "./side";\nexport const q = query(load, "q");\nexport async function x(): Promise<string> { "use server"; return String(Title); }\n',
          "projected",
        ],
        [
          "an action",
          'import { action } from "@solidjs/router";\nexport const a = action(async () => { "use server"; return String(Title); });\n' +
            server,
          "projected",
        ],
      ];
      // The interpreter refuses a server module's evaluated export.
      test.each(
        PROJECTION_KINDS.filter(
          ([label]) => executor === "esm" || !label.endsWith("exporting an arrow"),
        ),
      )(
        `(${executor}) %s: the part's projection is what cold counts`,
        async (_label, text, projection) => {
          const files = {
            "app/main.tsx":
              'import { x } from "./k";\nexport function App(){ return <main onClick={() => x()}>app</main>; }\n',
            "app/k.ts": text.startsWith('"use server"')
              ? text
              : `import { Title } from "@solidjs/meta";\n${text}`,
            "app/side.ts":
              'import { GET } from "@solidjs/web/server-functions";\nexport const y = 2;\nexport const load = GET(async (key: string) => { "use server"; return key; });\n',
          };
          const opening = await rosterOpening(files, executor);
          const file = retainedCurrentOwnerFactsV1(opening.facts, "app/k.ts")!.normalizedFile!;
          expect(clientModuleRosterSpecifiersV1(file, undefined, LUCIDE_BARRELS).projection).toBe(
            projection,
          );
          expect(
            clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)!.includes(
              "@solidjs/meta",
            ),
          ).toBe(projection === "projected");
        },
        60_000,
      );

      // `app/actions.ts` holds a server function, so whether cold counts its imports turns on
      // whether another statement projects: its import statements read the same either way.
      const uncertainFiles = (label: boolean) =>
        Object.freeze({
          "app/main.tsx":
            'import { Plus } from "@lucide/solid";\nimport { save } from "./actions";\n' +
            "export function App(){ return <main onClick={() => save()}>{[Plus].map(String).join()}</main>; }\n",
          "app/actions.ts":
            'import { Title } from "@solidjs/meta";\n' +
            'export async function save(): Promise<string> { "use server"; return String(Title); }\n' +
            (label ? 'export const label = (): string => "label";\n' : ""),
        });

      test(`(${executor}) a module that stops projecting, its imports unchanged, takes the complete pass`, async () => {
        const opening = await rosterOpening(uncertainFiles(true), executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toContain(
          "@solidjs/meta",
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          uncertainFiles(false),
          ["app/actions.ts"],
          executor,
        );
        expect(step.completeReason).toBe("global-rebuild");
        if (step.warm.kind !== "prepared") throw new Error("label removal was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).not.toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      test(`(${executor}) a module that starts projecting, its imports unchanged, grows the roster, by change`, async () => {
        const opening = await rosterOpening(uncertainFiles(false), executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).not.toContain(
          "@solidjs/meta",
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          uncertainFiles(true),
          ["app/actions.ts"],
          executor,
        );
        expect(step.completeReason).toBeUndefined();
        if (step.warm.kind !== "prepared") throw new Error("label add was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      test(`(${executor}) a query module edited beside a library only it names stays by change`, async () => {
        const files = (key: string) =>
          Object.freeze({
            "app/main.tsx":
              'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
              "export function App(){ const v = createAsync(() => q()); return <main>{String(v())}</main>; }\n",
            "app/data.ts":
              'import { query } from "@solidjs/router";\nimport { Title } from "@solidjs/meta";\n' +
              `import { load } from "./ops";\nexport const q = query(load, "${key}");\nexport type T = typeof Title;\n`,
            "app/ops.ts":
              'import { GET } from "@solidjs/web/server-functions";\n' +
              'export const load = GET(async () => { "use server"; return "x"; });\n',
          });
        const opening = await rosterOpening(files("a"), executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toContain(
          "@solidjs/meta",
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files("b"),
          ["app/data.ts", "app/main.tsx"],
          executor,
        );
        expect(step.warm.kind).toBe("prepared");
        expect(step.completeReason).toBeUndefined();
      }, 60_000);

      test(`(${executor}) a server callable module edited without a new library stays by change`, async () => {
        // A server callable projects with its source replaced by the stub: the module counts.
        const files = (value: string) =>
          Object.freeze({
            "app/main.tsx":
              'import { Plus } from "@lucide/solid";\nimport { x } from "./k";\n' +
              "export function App(){ return <main onClick={() => x()}>{String(Plus)}</main>; }\n",
            "app/k.ts":
              'import { Title } from "@solidjs/meta";\n' +
              `export const x = async () => { "use server"; return String(Title) + "${value}"; };\n`,
          });
        const opening = await rosterOpening(files("a"), executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files("b"),
          ["app/k.ts"],
          executor,
        );
        expect(step.completeReason).toBeUndefined();
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      test(`(${executor}) a collection module that adds a library only its server function reads stays by change`, async () => {
        // Collection declarations and server functions project nothing: cold never counts the
        // module's imports, so the roster does not grow.
        const files = (meta: boolean) =>
          Object.freeze({
            "app/main.tsx":
              'import { Plus } from "@lucide/solid";\nimport { x } from "./k";\n' +
              "export function App(){ return <main onClick={() => x()}>{String(Plus)}</main>; }\n",
            "app/k.ts":
              'import { collection } from "karst/db";\n' +
              (meta ? 'import { Title } from "@solidjs/meta";\n' : "") +
              'export const Task = collection("task", { title: { type: "text" } });\n' +
              `export async function x(): Promise<string> { "use server"; return ${meta ? "String(Title)" : '"x"'}; }\n`,
          });
        const opening = await rosterOpening(files(false), executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files(true),
          ["app/k.ts"],
          executor,
        );
        if (step.warm.kind !== "prepared") throw new Error("the import was refused");
        expect(step.completeReason).toBeUndefined();
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).not.toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      test(`(${executor}) an unedited server callable module beside an edit that stops calling it`, async () => {
        // `app/k.ts` is unedited: its callable projects called or not, so its part stays.
        const files = (call: boolean) =>
          Object.freeze({
            "app/main.tsx":
              'import { Plus } from "@lucide/solid";\nimport { x } from "./k";\n' +
              (call
                ? "export function App(){ return <main onClick={() => x()}>{String(Plus)}</main>; }\n"
                : "export function App(){ return <main>{String(Plus)}</main>; }\nexport type X = typeof x;\n"),
            "app/k.ts":
              'import { Title } from "@solidjs/meta";\n' +
              'export const x = async () => { "use server"; return String(Title); };\n',
          });
        const opening = await rosterOpening(files(true), executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          files(false),
          ["app/main.tsx"],
          executor,
        );
        if (step.warm.kind !== "prepared") throw new Error("the call's removal was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      test(`(${executor}) the opening and a by-change successor both carry the native witness the Router term reads`, async () => {
        // The rule reads the Router term from the predecessor's witness; every prepared client
        // carries one, so a successor never gains a term its predecessor lacks (were one to, the
        // edit takes the complete pass: `gate.affected.roster.witness`).
        const opening = await rosterOpening(BASE, executor);
        expect(opening.owners.client.nativeSolidDataProjection).toBeDefined();
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).toContain(
          "@solidjs/router",
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/other.tsx": page("Other", [["Minus, Plus", "@lucide/solid"]]) },
          ["app/other.tsx"],
          executor,
        );
        expect(step.completeReason).toBeUndefined();
        if (step.warm.kind !== "prepared") throw new Error("barrel add was refused");
        expect(step.warm.owners.client.nativeSolidDataProjection).toBeDefined();
      }, 60_000);

      // The interpreted executor compiles no declaration of these modules.
      test.runIf(executor === "esm")(
        `(${executor}) a complete pass after an edit that adds a component compiles only the edited module`,
        async () => {
          // The added component changes the complete emission's entry slot set. A compile output is
          // kept by the questions it asked of the set, so the complete pass reuses what the opening
          // and the by-change partition compiled for the unedited modules. No cold preparation of
          // the middle revision runs, so no output of the later set is kept before the pass.
          resetChunkScanCachesForTests();
          const opening = await rosterOpening(BASE, executor);
          const withBadge = {
            ...BASE,
            "app/other.tsx": `${BASE["app/other.tsx"]}export function Badge(){ return <b>new</b>; }\n`,
          };
          const grown = await rosterStep(
            opening.facts,
            opening.owners,
            withBadge,
            ["app/other.tsx"],
            executor,
            false,
          );
          expect(grown.completeReason).toBeUndefined();
          if (grown.warm.kind !== "prepared") throw new Error("component add was refused");
          const after = { ...withBadge, "app/main.tsx": page("App", [["Minus", "@lucide/solid"]]) };
          const shrink = await rosterStep(
            grown.prospective,
            grown.warm.owners,
            after,
            ["app/main.tsx"],
            executor,
          );
          expect(shrink.completeReason).toBe("global-rebuild");
          if (shrink.warm.kind !== "prepared") throw new Error("root removal was refused");
          // Cold with nothing kept compiles every job; the warm pass compiles the edited page only.
          resetChunkScanCachesForTests();
          const cold = await countingCompileJobs(() =>
            emitted(
              rosterProvider,
              rosterProvider.prepare(shrink.prospective, new AbortController().signal),
            ),
          );
          if (cold.value.kind !== "prepared") throw new Error("cold root removal was refused");
          expect(shrink.warm.owners.client.artifactAuthorityId).toBe(
            cold.value.owners.client.artifactAuthorityId,
          );
          expect(shrink.issued).toBe(1);
          expect(cold.issued).toBeGreaterThan(2);
        },
        60_000,
      );

      test(`(${executor}) a type-only import made a value grows the roster, by change`, async () => {
        const main = (value: boolean) =>
          (value
            ? 'import { MetaProvider } from "@solidjs/meta";\n'
            : 'import type { MetaProvider } from "@solidjs/meta";\n') +
          'import { Plus, Minus } from "@lucide/solid";\n' +
          `export function App(){ return <main>{[Plus, Minus${value ? ", MetaProvider" : ""}].map(String).join()}</main>; }\n` +
          (value ? "" : "export type Provider = typeof MetaProvider;\n");
        const opening = await rosterOpening({ ...BASE, "app/main.tsx": main(false) }, executor);
        expect(clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client)).not.toContain(
          "@solidjs/meta",
        );
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": main(true) },
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeRoster).toBe(false);
        if (step.warm.kind !== "prepared") throw new Error("value import was refused");
        expect(clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client)).toContain(
          "@solidjs/meta",
        );
      }, 60_000);

      // Cold counts `karst/db` when a projected declaration reads its binding: here a helper only a
      // server function calls, which still projects.
      const dbFiles = (reads: boolean) =>
        Object.freeze({
          "app/main.tsx":
            'import { read } from "./ops";\nexport function App(){ return <button onClick={() => read()}>Go</button>; }\n',
          "app/ops.ts":
            '"use server";\nimport { listTasks } from "./tasks";\nexport async function read() { return listTasks(); }\n',
          "app/tasks.ts": reads
            ? 'import { find } from "karst/db";\nexport function listTasks() { return find({ collection: "tasks" }); }\n'
            : 'import { find } from "karst/db";\nexport function listTasks() { return []; }\n',
        });
      for (const reads of [false, true]) {
        test(`(${executor}) a projected helper that ${reads ? "starts" : "stops"} reading karst/db ${reads ? "grows" : "shrinks"} the roster as cold does`, async () => {
          const opening = await rosterOpening(dbFiles(!reads), executor);
          expect(
            (clientRevisionRequestedEcosystemSpecifiersV1(opening.owners.client) ?? []).includes(
              "karst/db",
            ),
          ).toBe(!reads);
          const step = await rosterStep(
            opening.facts,
            opening.owners,
            dbFiles(reads),
            ["app/tasks.ts"],
            executor,
          );
          if (step.warm.kind !== "prepared") throw new Error("helper edit was refused");
          expect(
            (clientRevisionRequestedEcosystemSpecifiersV1(step.warm.owners.client) ?? []).includes(
              "karst/db",
            ),
          ).toBe(reads);
          if (!reads) expect(step.completeReason).toBe("global-rebuild");
        }, 60_000);
      }

      test(`(${executor}) a root only a literal import() adds takes the complete pass`, async () => {
        // Cold counts an `import()` only in a client-projected declaration, which no part states.
        const main =
          'import { Plus, Minus } from "@lucide/solid";\n' +
          'export function App(){ void import("@solidjs/meta"); return <main>{[Plus, Minus].map(String).join()}</main>; }\n';
        const opening = await rosterOpening(BASE, executor);
        const step = await rosterStep(
          opening.facts,
          opening.owners,
          { ...BASE, "app/main.tsx": main },
          ["app/main.tsx"],
          executor,
        );
        expect(step.completeReason).toBe("global-rebuild");
      }, 60_000);
    }
  });

  test("keeps an unused capability import out of equal cold and warm client authority", async () => {
    const before = await reservedCapabilityMembershipFacts(false, false);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("capability opening production failed");
    expect(opening.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@solidjs/router",
    ]);

    const prospective = await reservedCapabilityMembershipFacts(true, false);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/main.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/main.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("capability successor production failed");
    }
    expect(successor.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@solidjs/router",
    ]);
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.client.manifest.authorityId).toBe(
      cold.owners.client.manifest.authorityId,
    );
    expect(successor.owners.client.ecosystem?.identity).toEqual(
      cold.owners.client.ecosystem?.identity,
    );
    expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);

    const clientPackage = await reservedCapabilityMembershipFacts(true, true);
    const globalEvents: ProjectOwnerWorkEventV1[] = [];
    const clientSuccessor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: prospective,
          before: successor.owners,
          prospective: clientPackage,
          affectedPaths: Object.freeze(["app/main.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            clientPackage,
            ["app/main.tsx"],
            successor.owners.client.entry,
            () => {},
          ),
          observe: (event) => globalEvents.push(event),
        },
        new AbortController().signal,
      ),
      (event) => globalEvents.push(event),
    );
    expect(clientSuccessor.kind).toBe("prepared");
    if (clientSuccessor.kind !== "prepared") {
      throw new Error("client package successor production failed");
    }
    expect(clientSuccessor.owners.client.ecosystem?.identity.sortedRequestedSpecifiers).toEqual([
      "@kobalte/core",
      "@solidjs/router",
    ]);
    // The client package grows the library roster by change, as cold links it.
    expect(globalEvents.some((event) => event.kind === "complete-roster")).toBe(false);
    const clientCold = await emitted(
      provider,
      provider.prepare(clientPackage, new AbortController().signal),
    );
    if (clientCold.kind !== "prepared") throw new Error("client package cold production failed");
    expect(clientSuccessor.owners.client.artifactAuthorityId).toBe(
      clientCold.owners.client.artifactAuthorityId,
    );
  }, 30_000);

  test("uses the partitioned publisher's matching linked and effect owners", async () => {
    const linkedFacts = await facts(3, true, true);
    const result = await emitted(
      provider,
      provider.prepare(linkedFacts, new AbortController().signal),
    );
    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared" || result.owners.nf === null) {
      throw new Error("linked owner production failed");
    }
    expect(result.owners.effects).not.toBeNull();
    expect(
      admittedNfClaimOwnerV1(result.owners.nf.admitted)?.view.modules.map((module) => module.path),
    ).toEqual(["app/route.ts"]);
    expect(result.owners.server.artifact.serverRecordId).toBeDefined();
  }, 30_000);

  test("reseals UI while preserving execution authority for a stylesheet-only change", async () => {
    const before = await linkedStyleFacts("main { color: navy; }");
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared" || opening.owners.nf === null) {
      throw new Error("linked opening owner production failed");
    }
    const prospective = await linkedStyleFacts("main { color: teal; }");
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/theme.css"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/theme.css"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    expect(successor.kind).toBe("prepared");
    if (successor.kind !== "prepared") throw new Error("stylesheet owner production failed");
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (cold.kind !== "prepared") throw new Error("stylesheet cold owner production failed");
    expect(successor.owners.client.artifactAuthorityId).toBe(
      opening.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.server).not.toBe(opening.owners.server);
    expect(successor.owners.nf?.admitted).toEqual(opening.owners.nf?.admitted);
    expect(successor.owners.effects).toEqual(opening.owners.effects);
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    // Interpreted code makes every edit rebuild the server through the addressed path:
    // only its carrier is compiled again; no other owner is compiled or analyzed.
    expect(
      [
        ...new Set(
          events
            .filter(
              (event) =>
                event.kind === "producer-compile" ||
                event.kind === "producer-ui-compile" ||
                event.kind === "producer-ui-analysis",
            )
            .map((event) => `${event.kind} ${"path" in event ? event.path : ""}`),
        ),
      ].sort(),
    ).toEqual(["producer-compile app/main.tsx", "producer-ui-compile app/main.tsx"]);
    expect(events.filter((event) => event.kind === "producer-index-read").length).toBeGreaterThan(
      0,
    );
  }, 30_000);

  test("prepares an interpreted server edit in a mixed project through the addressed path, equal to cold", async () => {
    const mixed = async (value: number | "refused") =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: Object.freeze({
              revision: 1 as const,
              files: Object.freeze([
                ...source(3, true, false).files,
                Object.freeze({
                  path: "app/route.ts",
                  kind: "module" as const,
                  bytes: E.encode(
                    '"use server"; "use interpreter";\nimport { base } from "./helper";\n' +
                      (value === "refused"
                        ? // The `arguments` object: refused KST_UNRESOLVED_IDENTIFIER on every executor.
                          "export async function read(): Promise<number> { return base() + arguments.length; }\n"
                        : `export async function read(): Promise<number> { return base() + ${value}; }\n`),
                  ),
                }),
                Object.freeze({
                  path: "app/helper.ts",
                  kind: "module" as const,
                  bytes: E.encode(
                    '"use interpreter";\nexport function base(): number { return 7; }\n',
                  ),
                }),
              ]),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts;
    const before = await mixed(1);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared" || opening.owners.nf === null)
      throw new Error("mixed opening production failed");
    const events: ProjectOwnerWorkEventV1[] = [];
    const affected = (prospective: ColdFactSnapshot) =>
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/route.ts"]),
          workItems: Object.freeze([
            {
              owner: "app/route.ts",
              reasons: [{ kind: "source-content" as const, owner: "app/route.ts" }],
            },
          ]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/route.ts"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      );
    // An invalid successor stays refused on the warm path, with cold's diagnostic.
    const invalid = await mixed("refused");
    const refusal = (attempt: Promise<unknown>) =>
      attempt.then(
        (value) => {
          throw new Error(
            `invalid successor was not refused: ${JSON.stringify(value).slice(0, 200)}`,
          );
        },
        (error: { readonly name?: string; readonly code?: string; readonly message?: string }) => [
          error.name,
          error.code,
          error.message,
        ],
      );
    const refusedWarm = await refusal(emitted(provider, affected(invalid)));
    expect(refusedWarm.slice(0, 2)).toEqual(["EffectsRejectError", "KST_UNRESOLVED_IDENTIFIER"]);
    expect(refusedWarm).toEqual(
      await refusal(emitted(provider, provider.prepare(invalid, new AbortController().signal))),
    );
    const prospective = await mixed(2);
    const prepared = await affected(prospective);
    if (prepared.kind !== "prepared")
      throw new Error(`mixed successor preparation ${prepared.kind}`);
    // Interpreted code no longer selects the complete owner pass; the server is addressed.
    expect(prepared.prepared.scope).toBe("affected");
    expect(prepared.prepared.executable).not.toBeNull();
    const successor = await emitted(provider, Promise.resolve(prepared), (event) =>
      events.push(event),
    );
    if (successor.kind !== "prepared" || successor.owners.nf === null)
      throw new Error("mixed successor production failed");
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    expect(
      retainedInterpretedReportsV1(prospective)?.map((report) => [
        report.projection,
        report.mode,
        report.prepared,
      ]),
    ).toEqual([
      ["client", { kind: "none" }, []],
      ["server", { kind: "warm", closure: "local" }, ["app/route.ts"]],
    ]);
    // The unchanged helper keeps its unit object; the record names the edited unit's new id.
    const unitsOf = (owners: typeof successor.owners) => owners.nf!.prepared!.units;
    expect(unitsOf(successor.owners).get("app/helper.ts")).toBe(
      unitsOf(opening.owners).get("app/helper.ts"),
    );
    expect(unitsOf(successor.owners).get("app/route.ts")!.id).not.toBe(
      unitsOf(opening.owners).get("app/route.ts")!.id,
    );
    // The issuer holds each unit's prepared bytes and no other copy, so both issued records share
    // the unchanged helper's.
    const helper = unitsOf(opening.owners).get("app/helper.ts")!;
    for (const owners of [opening.owners, successor.owners])
      expect(
        issuedServerRecordOf(owners.server.artifact.serverRecordId!)!.units.get(helper.id),
      ).toBe(helper.bytes);
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (cold.kind !== "prepared" || cold.owners.nf === null)
      throw new Error("mixed cold production failed");
    expect(successor.owners.server.artifact.serverRecordId).toBe(
      cold.owners.server.artifact.serverRecordId,
    );
    const executionIdOf = (owners: typeof successor.owners) =>
      (owners.nf!.execution as { readonly executionId?: string }).executionId;
    expect(executionIdOf(successor.owners)).toBeDefined();
    expect(executionIdOf(successor.owners)).toBe(executionIdOf(cold.owners));
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(JSON.stringify(successor.owners.effects)).toBe(JSON.stringify(cold.owners.effects));
    // Claim identity: the unchanged unit's claim-owner unit id holds; the record moves.
    const claimOwner = (owners: typeof successor.owners) =>
      admittedNfClaimOwnerV1(owners.nf!.admitted)!;
    expect(claimOwner(successor.owners).unitIds.get("app/helper.ts")).toBe(
      claimOwner(opening.owners).unitIds.get("app/helper.ts"),
    );
    expect(claimOwner(successor.owners).unitIds.get("app/route.ts")).not.toBe(
      claimOwner(opening.owners).unitIds.get("app/route.ts"),
    );
    expect(claimOwner(successor.owners).id).toBe(claimOwner(cold.owners).id);
  }, 60_000);

  test("links application inline server occurrences from the lowered module, warm equal to cold", async () => {
    // The NF record executes the occurrence-lowered view, so its module id differs from the
    // authored one and its server entries name generated declarations absent from authored source.
    const page = (label: string) =>
      '"use interpreter";\nimport { currentUser } from "karst/auth";\n' +
      "export function Page() {\n" +
      '  const first = async (): Promise<string> => { "use server"; return currentUser().id; };\n' +
      '  const second = async (): Promise<string> => { "use server"; return currentUser().id; };\n' +
      `  return <button onClick={() => first().then(second)}>${label}</button>;\n}\n`;
    const inline = async (label: string) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: Object.freeze({
              revision: 1 as const,
              files: Object.freeze([
                ...source(3, true, false).files,
                Object.freeze({
                  path: "app/page.tsx",
                  kind: "module" as const,
                  bytes: E.encode(page(label)),
                }),
              ]),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(false),
          },
          new AbortController().signal,
        )
      ).facts;
    const before = await inline("Run");
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared" || opening.owners.nf === null)
      throw new Error("inline opening production failed");
    const linked = admittedNfClaimOwnerV1(opening.owners.nf.admitted)!.view;
    const authored = before.derived.files.find((file) => file.path === "app/page.tsx")!.module.nf;
    expect(linked.project.files.find((file) => file.path === "app/page.tsx")!.module.id).not.toBe(
      authored.id,
    );
    const prospective = await inline("Changed");
    const affectedPaths = Object.freeze(["app/page.tsx"]);
    const prepared = await provider.prepareAffected!(
      {
        beforeFacts: before,
        before: opening.owners,
        prospective,
        affectedPaths,
        workItems: Object.freeze([
          {
            owner: "app/page.tsx",
            reasons: [{ kind: "source-content" as const, owner: "app/page.tsx" }],
          },
        ]),
        currentEntryChanged: false,
        currentCompilerFacts: currentOwnerCompilerFactsV1(
          prospective,
          affectedPaths,
          opening.owners.client.entry,
          () => {},
        ),
        observe: () => {},
      },
      new AbortController().signal,
    );
    const successor = await emitted(provider, Promise.resolve(prepared));
    if (successor.kind !== "prepared" || successor.owners.nf === null)
      throw new Error("inline successor production failed");
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (cold.kind !== "prepared") throw new Error("inline cold production failed");
    const linkedOwner = (owners: typeof cold.owners) =>
      owners.nf === null ? null : admittedNfClaimOwnerV1(owners.nf.admitted)!.id;
    expect(linkedOwner(successor.owners)).toBe(linkedOwner(cold.owners));
  }, 120_000);

  test("reconstructs an accepted action roster with the same client owner at a later head", async () => {
    let rosterSeq = 0;
    const rosterRequests: number[] = [];
    const newRecoveryProvider = async () =>
      createProjectOwnerProviderV1({
        projectId: "project-owner-recovery",
        tenantId: "project-owner-recovery",
        activationId: hashCanonicalId("b3:", E.encode("project-owner-recovery-activation")),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        clientPorts: Object.freeze({
          publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
            Object.freeze({
              imageId: asReleaseImageId(
                hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
              ),
            }),
        }),
        preferredModule: "app/main.tsx",
        sourceRosterHead: (projectId) => {
          rosterRequests.push(rosterSeq);
          return Object.freeze({
            sessionId: "project-owner-recovery",
            walEpoch: "project-owner-recovery-v1",
            seq: rosterSeq,
            projectId,
          });
        },
        clientEcosystemBuilder: await ecosystemBuilder(),
      });
    const recoveryProvider = await newRecoveryProvider();
    const before = await rosterBoundActionFacts();
    const opening = await emitted(
      recoveryProvider,
      recoveryProvider.prepare(before, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("action opening production failed");

    const prospective = before;
    rosterSeq = 1;
    const affectedPaths = Object.freeze([]);
    const successor = await emitted(
      recoveryProvider,
      recoveryProvider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: () => {},
        },
        new AbortController().signal,
      ),
    );
    if (successor.kind !== "prepared") throw new Error("action successor production failed");

    const acceptedHead = Object.freeze({
      sessionId: "project-owner-recovery",
      walEpoch: "project-owner-recovery-v1",
      seq: 1,
      projectId: prospective.normalized.revision.normalizedProjectRevisionId,
    });
    rosterSeq = 2;
    const recovered = await emitted(
      recoveryProvider,
      recoveryProvider.prepareAccepted(prospective, acceptedHead, new AbortController().signal),
    );
    const nextProvider = await newRecoveryProvider();
    const nextSuccessor = await emitted(
      nextProvider,
      nextProvider.prepare(prospective, new AbortController().signal),
    );
    if (recovered.kind !== "prepared" || nextSuccessor.kind !== "prepared") {
      throw new Error("action cold owner production failed");
    }
    expect(recovered.owners.client.artifactAuthorityId).toBe(
      successor.owners.client.artifactAuthorityId,
    );
    expect(recovered.owners.client.manifest.authorityId).toBe(
      successor.owners.client.manifest.authorityId,
    );
    expect(clientRevisionPartitionAuthorityV1(recovered.owners.client, "app/main.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(successor.owners.client, "app/main.tsx"),
    );
    expect(clientRevisionPartitionAuthorityV1(nextSuccessor.owners.client, "app/main.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(successor.owners.client, "app/main.tsx"),
    );
    expect(nextSuccessor.owners.client.artifactAuthorityId).toBe(
      successor.owners.client.artifactAuthorityId,
    );
    expect(nextSuccessor.owners.client.manifest.authorityId).toBe(
      successor.owners.client.manifest.authorityId,
    );
    expect(rosterRequests).toEqual([0, 1, 2]);
    const nextHead = Object.freeze({ ...acceptedHead, seq: 2 });
    expect(deriveAuthenticatedAuthoredSiteRoster(prospective.derived, nextHead).rosterId).not.toBe(
      deriveAuthenticatedAuthoredSiteRoster(prospective.derived, acceptedHead).rosterId,
    );
  }, 30_000);

  test("resolves Portal and Dynamic heads imported from @solidjs/web", async () => {
    const prepared = await emitted(
      provider,
      provider.prepare(await platformComponentFacts(), new AbortController().signal),
    );
    expect(prepared.kind).toBe("prepared");
  }, 30_000);

  test("resolves an installed package component head in the declaration roster", async () => {
    const prepared = await emitted(
      provider,
      provider.prepare(await packageComponentFacts(), new AbortController().signal),
    );
    expect(prepared.kind).toBe("prepared");
  }, 30_000);

  // KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE reads the whole project's bindings and value uses: an addressed successor refuses
  // or admits exactly as the complete derivation of the same prospective project does.
  test.each([
    [
      "removing the last direct call darkens an unchanged value use",
      [true, true],
      [false, true],
      "app/caller.tsx",
    ],
    [
      "a value use added beside an unchanged direct call",
      [true, false],
      [true, true],
      "app/keeper.tsx",
    ],
  ] as const)(
    "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE parity: %s",
    async (_label, [callerBefore, keeperBefore], [callerAfter, keeperAfter], affected) => {
      const outcome = async (attempt: () => Promise<ColdPreparationOwnerAttemptV1>) => {
        try {
          const result = await attempt();
          return result.kind === "prepared" ? "prepared" : result.kind;
        } catch (error) {
          const { code, params } = error as { code?: string; params?: unknown };
          return code === undefined ? String(error) : { code, params };
        }
      };
      const before = await serverValueUseFacts(callerBefore, keeperBefore);
      const opening = await emitted(
        provider,
        provider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared")
        throw new Error("server value-use opening production failed");
      const prospective = await serverValueUseFacts(callerAfter, keeperAfter);
      const events: ProjectOwnerWorkEventV1[] = [];
      const successor = await outcome(() =>
        emitted(
          provider,
          provider.prepareAffected!(
            {
              beforeFacts: before,
              before: opening.owners,
              prospective,
              affectedPaths: Object.freeze([affected]),
              currentEntryChanged: false,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                [affected],
                opening.owners.client.entry,
                () => {},
              ),
              observe: (event) => events.push(event),
            },
            new AbortController().signal,
          ),
          (event) => events.push(event),
        ),
      );
      const cold = await outcome(() =>
        emitted(provider, provider.prepare(prospective, new AbortController().signal)),
      );
      const start = 'import { save } from "./main";\nexport const keep = '.length;
      expect(cold).toEqual(
        callerAfter
          ? "prepared"
          : {
              code: "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
              params: {
                reason: "function-value",
                name: "save",
                declaringPath: "app/main.tsx",
                path: "app/keeper.tsx",
                start,
                end: start + 4,
              },
            },
      );
      expect(successor).toEqual(cold);
      // The successor ran on the addressed owner subset, not a complete rebuild.
      expect(events.filter((event) => event.kind === "complete-roster")).toEqual([]);
    },
    60_000,
  );

  test("a source that removes its last server reference is prepared by change, equal to cold", async () => {
    const before = await serverReferenceFacts(true);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("server-reference opening production failed");
    const prospective = await serverReferenceFacts(false);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/other.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/other.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("server-reference successor production failed");
    }
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(successor.owners.client.admittedServerReferences).toEqual(
      cold.owners.client.admittedServerReferences,
    );
    // Its dropped `@solidjs/router` import leaves the roster as is: the Router tree keeps it.
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
  }, 30_000);

  test("reseals the UI plan and preserves operation authority for an unrelated module edit", async () => {
    const before = await contributorOperationFacts(1);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("server-projection opening production failed");
    expect(opening.owners.server.rows.length).toBeGreaterThan(0);
    expect(
      opening.owners.server.artifact.canonicalProject?.files.map((file) => file.path),
    ).not.toContain("app/unrelated.tsx");
    expect(
      opening.owners.server.artifact.canonicalProject?.files
        .find((file) => file.path === "app/main.tsx")
        ?.imports.map((binding) => binding.local),
    ).not.toContain("unrelated");
    const prospective = await contributorOperationFacts(2);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths: Object.freeze(["app/unrelated.tsx"]),
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["app/unrelated.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("server-projection successor production failed");
    }
    expect(successor.owners.server).not.toBe(opening.owners.server);
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    const artifact = successor.owners.server.artifact;
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: successor.owners.server.derivation.pins,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect(selected.operationCatalog.size).toBeGreaterThan(0);
    const emittedRow = artifact.serverOperations?.[0];
    if (emittedRow === undefined) throw new Error("server projection emitted no operation row");
    expect(selected.operationCatalog.get(emittedRow.callableId)).toMatchObject({
      operationVersion: emittedRow.operationVersion,
      contract: emittedRow.contract,
    });
  }, 30_000);

  test.each(["{two()}", ""])(
    "recompiles unchanged source scopes when calls become %j",
    async (calls) => {
      const files = (calls: string) => ({
        "app/api.ts":
          'export async function one(): Promise<string> { "use server"; return "one"; }\n' +
          'export async function two(): Promise<string> { "use server"; return "two"; }\n',
        "app/main.tsx":
          'import { one, two } from "./api";\n' +
          `export function App(){ return <main>${calls}</main>; }\n`,
        "app/unrelated.tsx": "export function Unrelated(){ return <aside>alone</aside>; }\n",
      });
      const before = await uiFacts(files("{one()}{two()}"), false);
      const opening = await emitted(
        csrProvider,
        csrProvider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("server export opening production failed");
      const prospective = await uiFacts(files(calls), false);
      expect(
        prospective.derived.files.find((file) => file.path === "app/api.ts")?.module.nf.id,
      ).toBe(before.derived.files.find((file) => file.path === "app/api.ts")?.module.nf.id);
      const affectedPaths = Object.freeze(["app/main.tsx"]);
      const events: ProjectOwnerWorkEventV1[] = [];
      const successor = await emitted(
        csrProvider,
        csrProvider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths,
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              opening.owners.client.entry,
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        ),
        (event) => events.push(event),
      );
      const cold = await emitted(
        csrProvider,
        csrProvider.prepare(prospective, new AbortController().signal),
      );
      if (successor.kind !== "prepared" || cold.kind !== "prepared")
        throw new Error("server export successor production failed");
      expect(
        successor.owners.client.admittedServerReferences?.references.map((row) => row.exportName),
      ).toEqual(calls === "" ? [] : ["two"]);
      expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/api.ts")).not.toBe(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/api.ts"),
      );
      expect(successor.owners.client.artifactAuthorityId).toBe(
        cold.owners.client.artifactAuthorityId,
      );
      expect(successor.owners.client.manifest.authorityId).toBe(
        cold.owners.client.manifest.authorityId,
      );
      const [warmPublication, coldPublication] = await Promise.all([
        materializeClientRevisionPublicationOwnerV1(successor.owners.client),
        materializeClientRevisionPublicationOwnerV1(cold.owners.client),
      ]);
      expect(warmPublication.cold?.bytes).toEqual(coldPublication.cold?.bytes);
      expect(successor.owners.server.artifact.canonicalProject).toEqual(
        cold.owners.server.artifact.canonicalProject,
      );
      expect(successor.owners.server.artifactBytes).toEqual(cold.owners.server.artifactBytes);
      expect(clientRevisionClaimPartitionV1(successor.owners.client, "app/unrelated.tsx")).toBe(
        clientRevisionClaimPartitionV1(opening.owners.client, "app/unrelated.tsx"),
      );
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      expect(
        events.some((event) => event.kind === "producer-compile" && event.path === "app/api.ts"),
      ).toBe(true);
      expect(
        events.some(
          (event) => event.kind === "producer-compile" && event.path === "app/unrelated.tsx",
        ),
      ).toBe(false);
    },
    30_000,
  );

  test("rebuilds every client partition against the successor roster", async () => {
    const before = await contributorOperationFacts(1, 2);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("operation opening production failed");
    const prospective = await contributorOperationFacts(1, 3);
    const affectedPaths = Object.freeze(["app/bridge.tsx", "app/main.tsx"]);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("operation successor production failed");
    }
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    expect(successor.owners.server.artifactAuthorityId).not.toBe(
      opening.owners.server.artifactAuthorityId,
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/unrelated.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(cold.owners.client, "app/unrelated.tsx"),
    );
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    expect(
      events.some(
        (event) =>
          "path" in event &&
          event.path === "app/unrelated.tsx" &&
          (event.kind === "producer-compile" ||
            event.kind === "producer-ui-compile" ||
            event.kind === "producer-ui-analysis"),
      ),
    ).toBe(false);
    expect(
      events.some(
        (event) =>
          "path" in event && event.path === "app/unrelated.tsx" && event.kind === "producer-emit",
      ),
    ).toBe(false);
  }, 30_000);

  test("a server function's commit mode reaches its contract, and a query source refuses it", async () => {
    const commits = async (facts: Parameters<typeof provider.prepare>[0]) => {
      const opened = await emitted(provider, provider.prepare(facts, new AbortController().signal));
      if (opened.kind !== "prepared") throw new Error("server function route failed");
      return (opened.owners.server.artifact.serverOperations ?? []).map(
        (row) => (row.contract as ServerCallableContract).execution.commit ?? null,
      );
    };
    const facts = (body: string, commit?: "autocommit") =>
      httpRouteFacts(1, {
        serverFunction: { body, vehicle: "action" },
        ...(commit === undefined ? {} : { commit }),
      });
    await expect(commits(await facts(""))).resolves.toEqual([null]);
    await expect(commits(await facts('"use autocommit"; '))).resolves.toEqual(["autocommit"]);
    await expect(commits(await facts("", "autocommit"))).resolves.toEqual(["autocommit"]);
    await expect(commits(await facts('"use transaction"; ', "autocommit"))).resolves.toEqual([
      null,
    ]);
    await expect(
      provider.prepare(
        await httpRouteFacts(1, {
          serverFunction: { body: '"use autocommit"; ', vehicle: "query" },
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "KST_COMMIT_DIRECTIVE_INVALID",
      fault: "user",
      repair: { id: "fix-commit-directive", params: expect.objectContaining({ reason: "query" }) },
    });
  }, 30_000);

  test("commit directives refuse off an HTTP handler and bind on one", async () => {
    const modes = async (facts: Parameters<typeof provider.prepare>[0]) => {
      const opened = await emitted(provider, provider.prepare(facts, new AbortController().signal));
      if (opened.kind !== "prepared") throw new Error("immediate HTTP route failed");
      return opened.owners.server.artifact.httpEntries!.entries.map(
        (entry) => entry.binding.commit ?? null,
      );
    };
    // A cold prepare with the directive reaches the binding, as does the setting.
    await expect(modes(await httpRouteFacts(1))).resolves.toEqual([null]);
    await expect(
      modes(await httpRouteFacts(1, { handlerBody: '"use autocommit"; ' })),
    ).resolves.toEqual(["autocommit"]);
    await expect(modes(await httpRouteFacts(1, { commit: "autocommit" }))).resolves.toEqual([
      "autocommit",
    ]);
    await expect(
      modes(await httpRouteFacts(1, { commit: "autocommit", handlerBody: '"use transaction"; ' })),
    ).resolves.toEqual([null]);
    for (const [helperBody, reason] of [
      ['"use autocommit"; ', "not-handler"],
      ['"use transaction"; ', "not-handler"],
      ['function inner() { "use autocommit"; return 1; } inner(); ', "not-handler"],
    ] as const) {
      await expect(
        provider.prepare(await httpRouteFacts(1, { helperBody }), new AbortController().signal),
      ).resolves.toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_COMMIT_DIRECTIVE_INVALID",
            repair: { id: "fix-commit-directive", params: expect.objectContaining({ reason }) },
          }),
        ],
      });
    }
  }, 60_000);

  test("the gate-produced server image carries the HTTP method table cold and after a warm helper edit", async () => {
    const before = await httpRouteFacts(1);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("HTTP opening production failed");
    const table = opening.owners.server.artifact.httpEntries!;
    expect(
      table.entries.map((row) => [
        row.method,
        row.path,
        row.file,
        row.binding.module,
        row.binding.export,
      ]),
    ).toEqual([["GET", "/api/stamp", "app/routes/api/stamp.ts", "app/routes/api/stamp.js", "GET"]]);
    expect(opening.owners.server.artifact.serverModules?.["app/routes/api/stamp.js"]).toBeDefined();
    await expectHandlerFreeClient(opening.owners.client, "v1");

    const prospective = await httpRouteFacts(2);
    const successor = await warmHttpSuccessor(before, opening.owners, prospective, [
      "app/lib/stamp.ts",
    ]);
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared")
      throw new Error("HTTP successor production failed");
    const warm = successor.owners.server.artifact.httpEntries!;
    // The helper edit is addressed: it rebinds the handler and keeps the structure.
    expect(warm).toEqual(cold.owners.server.artifact.httpEntries);
    expect(warm.structureVersion).toBe(table.structureVersion);
    expect(warm.entries.map((row) => row.entryId)).toEqual(table.entries.map((row) => row.entryId));
    expect(warm.entries[0]!.binding.version).not.toBe(table.entries[0]!.binding.version);
    expect(successor.owners.server.artifact.serverModules?.["app/lib/stamp.js"]).toContain(
      '"stamp-v2"',
    );
    await expectHandlerFreeClient(successor.owners.client, "v2");
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
  }, 60_000);

  test.each([
    {
      name: "an unused import",
      importLine: 'import { other } from "../../lib/other";',
      executes: false,
    },
    { name: "a side-effect import", importLine: 'import "../../lib/other";', executes: true },
  ])(
    "an edit to a module the route file reaches through $name gives warm and cold the same image",
    async ({ importLine, executes }) => {
      // A route file whose handler calls a helper, beside an import of `app/lib/other.ts`.
      const facts = async (value: number) => {
        const module = (path: string, text: string) =>
          Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) });
        return (
          await deriveColdProjectFacts(
            {
              recordStore: { readCatalogRecords: () => new Map() },
              source: Object.freeze({
                revision: 1 as const,
                files: Object.freeze([
                  module("app/lib/other.ts", `export const other = ${value};\n`),
                  module(
                    "app/lib/stamp.ts",
                    'export function stamp(): string { return "stamp"; }\n',
                  ),
                  module("app/main.tsx", "export function App(){ return <main>page</main>; }\n"),
                  module(
                    "app/routes/api/stamp.ts",
                    [
                      importLine,
                      'import { stamp } from "../../lib/stamp";',
                      "export function GET(): string { return stamp(); }",
                      "",
                    ].join("\n"),
                  ),
                ]),
              }),
              assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
              derivationContext: context(true, false, true, {
                directory: "app/routes",
                pages: "explicit",
              }),
            },
            new AbortController().signal,
          )
        ).facts;
      };
      const before = await facts(1);
      const opening = await emitted(
        provider,
        provider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("HTTP opening production failed");
      const prospective = await facts(2);
      const affectedPaths = Object.freeze(["app/lib/other.ts"]);
      const events: ProjectOwnerWorkEventV1[] = [];
      const successor = await emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths,
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              opening.owners.client.entry,
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        ),
        (event) => events.push(event),
      );
      const cold = await emitted(
        provider,
        provider.prepare(prospective, new AbortController().signal),
      );
      if (successor.kind !== "prepared" || cold.kind !== "prepared")
        throw new Error("HTTP successor production failed");
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      const [warmArtifact, coldArtifact] = [
        successor.owners.server.artifact,
        cold.owners.server.artifact,
      ];
      expect(warmArtifact.httpEntries).toEqual(coldArtifact.httpEntries);
      expect(await releaseImageIdOfArtifact(warmArtifact)).toBe(
        await releaseImageIdOfArtifact(coldArtifact),
      );
      // The version changes exactly when the edited module executes with the handler.
      expect(coldArtifact.serverModules?.["app/lib/other.js"] !== undefined).toBe(executes);
      expect(
        coldArtifact.httpEntries!.entries[0]!.binding.version ===
          opening.owners.server.artifact.httpEntries!.entries[0]!.binding.version,
      ).toBe(!executes);
    },
    60_000,
  );

  test("browser output omits handler code: a handler edit and a page import of the helper agree with cold", async () => {
    const before = await httpRouteFacts(1);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("HTTP opening production failed");

    // A handler body edit changes no client partition.
    const edited = await httpRouteFacts(1, { handlerSuffix: "!" });
    const handler = await warmHttpSuccessor(before, opening.owners, edited, [
      "app/routes/api/stamp.ts",
    ]);
    const handlerCold = await emitted(
      provider,
      provider.prepare(edited, new AbortController().signal),
    );
    if (handler.kind !== "prepared" || handlerCold.kind !== "prepared")
      throw new Error("HTTP handler edit failed");
    await expectHandlerFreeClient(handler.owners.client, "v1");
    expect(handler.owners.client.artifactAuthorityId).toBe(
      handlerCold.owners.client.artifactAuthorityId,
    );
    expect(handler.owners.client.artifactAuthorityId).toBe(
      opening.owners.client.artifactAuthorityId,
    );

    // A page import moves the unedited helper into the client graph; the route file stays out.
    const imported = await httpRouteFacts(1, { pageImports: "helper" });
    const page = await warmHttpSuccessor(before, opening.owners, imported, ["app/main.tsx"]);
    const pageCold = await emitted(
      provider,
      provider.prepare(imported, new AbortController().signal),
    );
    if (page.kind !== "prepared" || pageCold.kind !== "prepared")
      throw new Error("HTTP page import failed");
    expect(
      clientRevisionPartitionAuthorityV1(page.owners.client, "app/lib/stamp.ts"),
    ).toBeDefined();
    expect(
      clientRevisionPartitionAuthorityV1(page.owners.client, "app/routes/api/stamp.ts"),
    ).toBeUndefined();
    expect(page.owners.client.artifactAuthorityId).toBe(pageCold.owners.client.artifactAuthorityId);

    // A client import of the route file itself is refused, cold and addressed.
    const routeImport = await httpRouteFacts(1, { pageImports: "route" });
    const refusal = {
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_ROUTE_EXPORTS_INVALID",
          repair: {
            id: "route-export-invalid",
            params: {
              file: "app/routes/api/stamp.ts",
              reason: "client-import",
              exports: ["GET"],
              importers: ["app/main.tsx"],
            },
          },
        }),
      ],
    };
    expect(await provider.prepare(routeImport, new AbortController().signal)).toMatchObject(
      refusal,
    );
    // The client NF record cannot omit an interpreted module only handlers reach.
    expect(
      await provider.prepare(
        await httpRouteFacts(1, { interpretedHelper: true }),
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          repair: {
            id: "http-profile-unsupported",
            params: {
              file: "app/lib/stamp.ts",
              reason: "handler-dependency",
              methods: ["GET"],
              routeFiles: ["app/routes/api/stamp.ts"],
            },
          },
        }),
      ],
    });
    expect(
      await provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective: routeImport,
          affectedPaths: ["app/main.tsx"],
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            routeImport,
            ["app/main.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe: () => {},
        },
        new AbortController().signal,
      ),
    ).toMatchObject(refusal);
  }, 120_000);

  test("a page that stops importing the shared helper drops it from the client, warm equal to cold, and back", async () => {
    const before = await httpRouteFacts(1, { pageImports: "helper" });
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("HTTP opening production failed");
    expect(
      clientRevisionPartitionAuthorityV1(opening.owners.client, "app/lib/stamp.ts"),
    ).toBeDefined();

    const dropped = await httpRouteFacts(1);
    const successor = await warmHttpSuccessor(before, opening.owners, dropped, ["app/main.tsx"]);
    const cold = await emitted(provider, provider.prepare(dropped, new AbortController().signal));
    if (successor.kind !== "prepared" || cold.kind !== "prepared")
      throw new Error("HTTP import removal failed");
    await expectHandlerFreeClient(successor.owners.client, "v1");
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );

    const restored = await warmHttpSuccessor(dropped, successor.owners, before, ["app/main.tsx"]);
    if (restored.kind !== "prepared") throw new Error("HTTP import restore failed");
    expect(restored.owners.client.artifactAuthorityId).toBe(
      opening.owners.client.artifactAuthorityId,
    );
  }, 120_000);

  test.each([true, false])(
    "a barrel's re-export only a handler binds stays out of the browser (ssr %s)",
    async (ssr) => {
      const facts = await routedFacts(
        {
          "app/lib/a.ts": 'export function a(): string { return "A-SHARED"; }\n',
          "app/lib/b.ts": 'export function b(): string { return "B-HANDLER-ONLY"; }\n',
          "app/lib/index.ts": 'export { a } from "./a";\nexport { b } from "./b";\n',
          "app/main.tsx": [
            'import { createSignal } from "solid-js";',
            'import { a } from "./lib/index";',
            "export function App(){ const [v, setV] = createSignal(a()); return <main onClick={() => setV(a())}>{v()}</main>; }",
            "",
          ].join("\n"),
          "app/routes/api/x.ts":
            'import { b } from "../../lib/index";\nexport function GET(): string { return b(); }\n',
        },
        ssr,
      );
      const opening = await emitted(
        provider,
        provider.prepare(facts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("HTTP barrel production failed");
      expect(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/lib/a.ts"),
      ).toBeDefined();
      expect(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/lib/b.ts"),
      ).toBeUndefined();
      const browser = await browserText(opening.owners.client);
      expect(browser).toContain("A-SHARED");
      expect(browser).not.toContain("B-HANDLER-ONLY");
    },
    120_000,
  );

  test('a relaxed page\'s inline "use server" function body stays out of the client NF record', async () => {
    const facts = await routedFacts(
      {
        "app/main.tsx": [
          '"use interpreter";',
          'import { createSignal } from "solid-js";',
          'export async function save(): Promise<string> { "use server"; return "SERVER-BODY-XYZ"; }',
          'export function App(){ const [v, setV] = createSignal("CLIENT-BODY"); return <main onClick={() => { void save().then(setV); }}>{v()}</main>; }',
          "",
        ].join("\n"),
      },
      false,
    );
    const opening = await emitted(provider, provider.prepare(facts, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("relaxed page production failed");
    const browser = await browserText(opening.owners.client);
    expect(browser).toContain("CLIENT-BODY");
    expect(browser).not.toContain("SERVER-BODY-XYZ");
  }, 120_000);

  test("SSR places no component of a handler-only module, cold and after the page stops rendering it", async () => {
    const files = (pageRenders: boolean) =>
      routedFacts({
        "app/lib/email.tsx": [
          'import { createSignal } from "solid-js";',
          "export function Email(){ const [n, setN] = createSignal(0); return <div onClick={() => setN(n() + 1)}>EMAIL-COMPONENT {n()}</div>; }",
          'export function mailSubject(): string { return "EMAIL-SUBJECT"; }',
          "",
        ].join("\n"),
        "app/main.tsx": pageRenders
          ? 'import { Email } from "./lib/email";\nexport function App(){ return <main><Email /></main>; }\n'
          : 'import { createSignal } from "solid-js";\nexport function App(){ const [v] = createSignal(1); return <main>page{v()}</main>; }\n',
        "app/routes/api/x.ts":
          'import { mailSubject } from "../../lib/email";\nexport function GET(): string { return mailSubject(); }\n',
      });
    const before = await files(true);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("HTTP SSR opening failed");
    expect(await browserText(opening.owners.client)).toContain("EMAIL-COMPONENT");

    const prospective = await files(false);
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    // The page's last render of `Email` is a UI transition; the addressed path may reseal completely.
    const successor = await warmHttpSuccessor(
      before,
      opening.owners,
      prospective,
      ["app/main.tsx"],
      { complete: true },
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared")
      throw new Error("HTTP SSR successor failed");
    for (const owners of [successor.owners, cold.owners]) {
      expect(
        clientRevisionPartitionAuthorityV1(owners.client, "app/lib/email.tsx"),
      ).toBeUndefined();
      expect(await browserText(owners.client)).not.toMatch(/EMAIL-(COMPONENT|SUBJECT)/u);
    }
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
  }, 120_000);

  test("a directive edit that makes a compiled handler's server function interpreted refuses ownership-overlap, warm as cold", async () => {
    // The compiled route imports `read`; once `read.ts` runs in the server NF record the
    // ESM image emits no `read.js`, so the import would fail at load.
    const facts = (directive: string) =>
      routedFacts({
        "app/lib/read.ts": `"use server"; ${directive}\nexport async function read(): Promise<string> { return "read"; }\n`,
        "app/main.tsx": [
          'import { createSignal } from "solid-js";',
          'import { read } from "./lib/read";',
          'export function App(){ const [v, setV] = createSignal(""); return <main onClick={async () => setV(await read())}>{v()}</main>; }',
          "",
        ].join("\n"),
        "app/routes/api/x.ts":
          'import { read } from "../../lib/read";\nexport async function GET(): Promise<string> { return await read(); }\n',
      });
    const before = await facts("");
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("compiled opening failed");
    expect(opening.owners.server.artifact.serverModules?.["app/lib/read.js"]).toBeDefined();
    const prospective = await facts('"use interpreter";');
    const refusal = {
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "ownership-overlap",
          modulePath: "app/lib/read.ts",
          repair: {
            params: {
              reason: "ownership-overlap",
              binding: "app/lib/read.ts",
              users: ["app/routes/api/x.ts"],
            },
          },
        },
      ],
    };
    await expect(
      warmHttpSuccessor(before, opening.owners, prospective, ["app/lib/read.ts"], {
        complete: true,
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      emitted(provider, provider.prepare(prospective, new AbortController().signal)),
    ).rejects.toMatchObject(refusal);
  }, 120_000);

  test.each([
    { interpretedHelper: false, interpretedPage: false },
    { interpretedHelper: true, interpretedPage: false },
    { interpretedHelper: true, interpretedPage: true },
  ])(
    "a relaxed handler binds the NF record, warm equal to cold, and its edits rebind it (%o)",
    async ({ interpretedHelper, interpretedPage }) => {
      const variant = { interpretedRoute: true, interpretedHelper, interpretedPage };
      const before = await httpRouteFacts(1, variant);
      const opening = await emitted(
        provider,
        provider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared")
        throw new Error(`relaxed HTTP opening failed: ${JSON.stringify(opening)}`);
      const table = opening.owners.server.artifact.httpEntries!;
      expect(
        table.entries.map((row) => [
          row.method,
          row.path,
          row.file,
          row.binding.executor,
          row.binding.module,
          row.binding.export,
        ]),
      ).toEqual([
        [
          "GET",
          "/api/stamp",
          "app/routes/api/stamp.ts",
          "interpreter",
          "app/routes/api/stamp.ts",
          "GET",
        ],
      ]);
      // The handler is an entry of the server NF record under its HTTP entry id.
      expect(
        opening.owners.server.artifact.serverModules?.["app/routes/api/stamp.js"],
      ).toBeUndefined();
      await expectHandlerFreeClient(opening.owners.client, "v1", { interpretedPage });
      // With a relaxed page the browser receives a client NF record, which carries
      // neither the route file nor the handler-only helper.
      const prepared = (await materializeClientRevisionPublicationOwnerV1(opening.owners.client))
        .interpreted?.prepared;
      expect(prepared === undefined).toBe(!interpretedPage);
      if (prepared !== undefined) {
        expect([...prepared.units.keys()].sort()).toEqual(["app/lib/shared.ts", "app/main.tsx"]);
      }

      // A handler edit and a helper edit each rebind it; warm equals cold.
      for (const [prospective, affected] of [
        [await httpRouteFacts(1, { ...variant, handlerSuffix: "!" }), "app/routes/api/stamp.ts"],
        [await httpRouteFacts(2, variant), "app/lib/stamp.ts"],
      ] as const) {
        const successor = await warmHttpSuccessor(before, opening.owners, prospective, [affected], {
          complete: true,
        });
        const cold = await emitted(
          provider,
          provider.prepare(prospective, new AbortController().signal),
        );
        if (successor.kind !== "prepared" || cold.kind !== "prepared")
          throw new Error(`relaxed HTTP edit of ${affected} failed`);
        const warm = successor.owners.server.artifact.httpEntries!;
        expect(warm).toEqual(cold.owners.server.artifact.httpEntries);
        expect(successor.owners.server.artifactBytes).toEqual(cold.owners.server.artifactBytes);
        expect(warm.structureVersion).toBe(table.structureVersion);
        expect(warm.entries[0]!.binding.version).not.toBe(table.entries[0]!.binding.version);
        await expectHandlerFreeClient(
          successor.owners.client,
          affected === "app/lib/stamp.ts" ? "v2" : "v1",
          { interpretedPage },
        );
        expect(successor.owners.client.artifactAuthorityId).toBe(
          cold.owners.client.artifactAuthorityId,
        );
      }
    },
    120_000,
  );

  test("a relaxed route file runs wholly on the server: none of its statements reach the client NF record", async () => {
    const facts = await routedFacts(
      {
        "app/main.tsx":
          '"use interpreter";\nimport { createSignal } from "solid-js";\nexport function App(){ const [v] = createSignal("PAGE-TEXT"); return <main>{v()}</main>; }\n',
        "app/lib/h.ts":
          '"use interpreter";\nexport function helper(): string { return "HELPER-ONLY-XYZ"; }\nexport function unusedHelper(): string { return "UNUSED-HELPER-XYZ"; }\n',
        "app/routes/api/x.ts": [
          '"use interpreter";',
          'import { helper } from "../../lib/h";',
          'const routeSecret = "ROUTE-SECRET-XYZ";',
          'function unused(): string { return "UNUSED-ROUTE-XYZ"; }',
          'let trace = "";',
          "function mark(tag: string): void { trace = trace + tag; }",
          'mark("ROUTE-INIT-XYZ");',
          "export function GET(): string { return helper() + trace; }",
          'export async function POST(): Promise<string> { return routeSecret + "HANDLER-BODY-XYZ"; }',
          "",
        ].join("\n"),
      },
      false,
    );
    const opening = await emitted(provider, provider.prepare(facts, new AbortController().signal));
    if (opening.kind !== "prepared")
      throw new Error(`route statements opening failed: ${JSON.stringify(opening)}`);
    const prepared = (await materializeClientRevisionPublicationOwnerV1(opening.owners.client))
      .interpreted?.prepared;
    expect([...prepared!.units.keys()]).toEqual(["app/main.tsx"]);
    const browser = await browserText(opening.owners.client);
    expect(browser).toContain("PAGE-TEXT");
    for (const text of [
      "ROUTE-SECRET-XYZ",
      "UNUSED-ROUTE-XYZ",
      "ROUTE-INIT-XYZ",
      "HANDLER-BODY-XYZ",
      "HELPER-ONLY-XYZ",
      "UNUSED-HELPER-XYZ",
    ]) {
      expect(browser).not.toContain(text);
    }
    // The server units run the route file's and the helper's whole top level, the nameless
    // `mark(...)` call included.
    const issued = issuedServerRecordOf(opening.owners.server.artifact.serverRecordId!)!;
    const unitOf = (path: string) =>
      issued.units.get(issued.record.units.find((row) => row.path === path)!.unitId)!;
    for (const path of ["app/routes/api/x.ts", "app/lib/h.ts"]) {
      const { unit, node } = decodeNfUnitV1(unitOf(path), { verify: "stored" });
      const statements = moduleStatements(node);
      expect(unit.body).toEqual(
        statements.flatMap((node, index) =>
          node.kind === "ImportDecl" || node.kind === "Assembly" ? [] : [index],
        ),
      );
    }
  }, 120_000);

  test("a strict handler is refused at admission", async () => {
    const facts = await routedFacts({
      "app/main.tsx": "export function App(){ return <main>page</main>; }\n",
      "app/routes/api/x.ts":
        '"use interpreter";\n"use strict-profile";\nexport function GET(): string { return "x"; }\n',
    });
    expect(await provider.prepare(facts, new AbortController().signal)).toMatchObject({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          repair: {
            id: "http-profile-unsupported",
            params: {
              file: "app/routes/api/x.ts",
              reason: "strict-interpreted",
              methods: ["GET"],
              routeFiles: ["app/routes/api/x.ts"],
            },
          },
        }),
      ],
    });
  }, 60_000);

  /** A routed SSR (by default) project of `files`, all modules. */
  async function routedFacts(
    files: Record<string, string>,
    ssr = true,
    pages: "explicit" | "files" = "explicit",
    defaultExecutor?: Parameters<typeof context>[4],
    commit?: Parameters<typeof context>[5],
    effectsAnalysis?: Parameters<typeof context>[6],
  ): Promise<ColdFactSnapshot> {
    return (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: Object.freeze({
            revision: 1 as const,
            files: Object.freeze(
              Object.entries(files).map(([path, text]) =>
                Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
              ),
            ),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext: context(
            ssr,
            false,
            true,
            { directory: "app/routes", pages },
            defaultExecutor,
            commit,
            effectsAnalysis,
          ),
        },
        new AbortController().signal,
      )
    ).facts;
  }

  /**
   * A file-pages project whose `about.tsx` page also exports GET: the
   * handler reads a server-only helper and a helper the page shares. `handler` and `page` are
   * the two bodies' markers; `clientImport` makes the entry import the page's GET.
   */
  function mixedPageFacts(
    options: Parameters<typeof mixedPageSources>[0] & { readonly ssr?: boolean } = {},
    extra: Readonly<Record<string, string>> = {},
  ) {
    return routedFacts({ ...mixedPageSources(options), ...extra }, options.ssr ?? true, "files");
  }

  function mixedPageSources({
    handler = "GET-BODY-1",
    page = "PAGE-BODY-1",
    clientImport = false,
  }: {
    readonly handler?: string;
    readonly page?: string;
    readonly clientImport?: boolean;
  } = {}): Record<string, string> {
    return {
      "app/main.tsx": [
        'import { Router } from "./router";',
        ...(clientImport ? ['import { GET } from "./routes/about";'] : []),
        `export function App(){ return <main>${clientImport ? "{String(GET)}" : ""}<Router /></main>; }`,
        "",
      ].join("\n"),
      "app/router.ts":
        'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
        'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
      "app/lib/secret.ts": 'export function secret(): string { return "SERVER-ONLY-SECRET"; }\n',
      "app/lib/shared.ts": 'export function shared(): string { return "SHARED-LABEL"; }\n',
      "app/routes/index.tsx": "export default function Home() { return <h1>HOME-PAGE</h1>; }\n",
      "app/routes/about.tsx": [
        'import { createSignal } from "solid-js";',
        'import { secret } from "../lib/secret";',
        'import { shared } from "../lib/shared";',
        `function handlerOnly(): string { return secret() + shared() + "${handler}"; }`,
        "export function GET(): string { return handlerOnly(); }",
        `export default function About() { const [n, setN] = createSignal(0); return <h1 onClick={() => setN(n() + 1)}>${page} {shared()} {n()}</h1>; }`,
        "",
      ].join("\n"),
    };
  }

  describe("under the split default (client interpreted, server ESM)", () => {
    // The handler walk reads the server executor, which runs the handlers.
    test.each([false, true])(
      "a compiled handler reaching a split helper serves it compiled (use-esm route %s)",
      async (esmRoute) => {
        const opening = await emitted(
          provider,
          provider.prepare(
            await httpRouteFacts(1, { split: true, esmRoute }),
            new AbortController().signal,
          ),
        );
        if (opening.kind !== "prepared")
          throw new Error(`split HTTP opening failed: ${JSON.stringify(opening).slice(0, 1500)}`);
        expect(
          opening.owners.server.artifact.httpEntries!.entries.map((row) => [
            row.file,
            row.binding.executor,
          ]),
        ).toEqual([["app/routes/api/stamp.ts", "esm"]]);
        expect(opening.owners.server.artifact.serverModules?.["app/lib/stamp.js"]).toContain(
          "stamp-v1",
        );
      },
      120_000,
    );

    test("a compiled handler reaching a use-interpreter helper refuses handler-dependency", async () => {
      expect(
        await provider.prepare(
          await httpRouteFacts(1, { split: true, interpretedHelper: true }),
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
            repair: {
              id: "http-profile-unsupported",
              params: {
                file: "app/lib/stamp.ts",
                reason: "handler-dependency",
                methods: ["GET"],
                routeFiles: ["app/routes/api/stamp.ts"],
              },
            },
          }),
        ],
      });
    }, 120_000);

    test("a file page with a handler refuses interpreted-page: the interpreted client unit would hold the handler", async () => {
      const facts = await routedFacts(mixedPageSources(), false, "files", SPLIT_EXECUTOR);
      expect(await provider.prepare(facts, new AbortController().signal)).toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
            repair: {
              id: "http-profile-unsupported",
              params: {
                file: "app/routes/about.tsx",
                reason: "interpreted-page",
                methods: ["GET"],
                routeFiles: ["app/routes/about.tsx"],
              },
            },
          }),
        ],
      });
    }, 120_000);
  });

  test.each([true, false])(
    "a mixed file page serves its page without handler code and its GET server-side (ssr %s)",
    async (ssr) => {
      const opening = await emitted(
        provider,
        provider.prepare(await mixedPageFacts({ ssr }), new AbortController().signal),
      );
      if (opening.kind !== "prepared")
        throw new Error(`mixed page opening failed: ${JSON.stringify(opening).slice(0, 1500)}`);
      const table = opening.owners.server.artifact.httpEntries!;
      expect(
        table.entries.map((row) => [row.method, row.path, row.file, row.page, row.binding.module]),
      ).toEqual([["GET", "/about", "app/routes/about.tsx", true, "app/routes/about.js"]]);
      const server = opening.owners.server.artifact.serverModules!;
      expect(server["app/routes/about.js"]).toContain("GET-BODY-1");
      expect(server["app/lib/secret.js"]).toContain("SERVER-ONLY-SECRET");
      // The page module is a client partition; the module only its handler reaches is not.
      expect(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/routes/about.tsx"),
      ).toBeDefined();
      expect(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/lib/shared.ts"),
      ).toBeDefined();
      expect(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/lib/secret.ts"),
      ).toBeUndefined();
      const browser = await browserText(opening.owners.client);
      expect(browser).toContain("PAGE-BODY-1");
      expect(browser).toContain("SHARED-LABEL");
      expect(browser).not.toMatch(/GET-BODY-1|SERVER-ONLY-SECRET|handlerOnly/u);
    },
    120_000,
  );

  test("a mixed file's handler edit keeps the page partition and the method table; a client import of its GET refuses", async () => {
    const before = await mixedPageFacts();
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("mixed page opening failed");
    const edited = await mixedPageFacts({ handler: "GET-BODY-2" });
    const handler = await warmHttpSuccessor(before, opening.owners, edited, [
      "app/routes/about.tsx",
    ]);
    const handlerCold = await emitted(
      provider,
      provider.prepare(edited, new AbortController().signal),
    );
    if (handler.kind !== "prepared" || handlerCold.kind !== "prepared")
      throw new Error("mixed handler edit failed");
    expect(await browserText(handler.owners.client)).not.toMatch(
      /GET-BODY-[12]|SERVER-ONLY-SECRET/u,
    );
    // Warm equals cold, the Router root's single-flight publication table included.
    expect(await browserText(handler.owners.client)).toBe(
      await browserText(handlerCold.owners.client),
    );
    expect(handler.owners.client.artifactAuthorityId).toBe(
      handlerCold.owners.client.artifactAuthorityId,
    );
    expect(encodedOwnerHex(handler.owners.server)).toBe(encodedOwnerHex(handlerCold.owners.server));
    expect(
      clientRevisionPartitionAuthorityV1(handler.owners.client, "app/lib/secret.ts"),
    ).toBeUndefined();
    expect(handler.owners.server.artifact.httpEntries).toEqual(
      handlerCold.owners.server.artifact.httpEntries,
    );
    expect(handler.owners.server.artifact.httpEntries!.structureVersion).toBe(
      opening.owners.server.artifact.httpEntries!.structureVersion,
    );
    expect(handler.owners.server.artifact.serverModules!["app/routes/about.js"]).toContain(
      "GET-BODY-2",
    );
    // A client import of the page's method export refuses, cold and addressed.
    const routeImport = await mixedPageFacts({ handler: "GET-BODY-2", clientImport: true });
    const refusal = {
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_ROUTE_EXPORTS_INVALID",
          repair: {
            id: "route-export-invalid",
            params: {
              file: "app/routes/about.tsx",
              reason: "client-import",
              exports: ["GET"],
              importers: ["app/main.tsx"],
            },
          },
        }),
      ],
    };
    expect(await provider.prepare(routeImport, new AbortController().signal)).toMatchObject(
      refusal,
    );
    expect(
      await warmHttpSuccessor(edited, handler.owners, routeImport, ["app/main.tsx"], {
        complete: true,
      }),
    ).toMatchObject(refusal);
    // So does page code that reads its own file's handler: upstream would keep the handler in the browser.
    const pageReads = await mixedPageFacts({ page: "PAGE-BODY-1 {String(GET)}" });
    expect(await provider.prepare(pageReads, new AbortController().signal)).toMatchObject({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_ROUTE_EXPORTS_INVALID",
          repair: {
            id: "route-export-invalid",
            params: { file: "app/routes/about.tsx", reason: "page-reference", exports: ["GET"] },
          },
        }),
      ],
    });
  }, 180_000);

  test("a client default import of a mixed page binds its page: no KST_ROUTE_EXPORTS_INVALID, and the page is not the entry", async () => {
    const facts = await mixedPageFacts(
      {},
      {
        "app/main.tsx":
          'import { Router } from "./router";\nimport About from "./routes/about";\n' +
          "export function App(){ return <main><About /><Router /></main>; }\n",
      },
    );
    const opening = await emitted(provider, provider.prepare(facts, new AbortController().signal));
    if (opening.kind !== "prepared")
      throw new Error(`default page import failed: ${JSON.stringify(opening).slice(0, 1500)}`);
    expect(opening.owners.client.entry).toBe("app/main.tsx#App");
    const browser = await browserText(opening.owners.client);
    expect(browser).toContain("PAGE-BODY-1");
    expect(browser).not.toMatch(/GET-BODY-1|SERVER-ONLY-SECRET|handlerOnly/u);
  }, 120_000);

  test('a "use server" query reads an `import "server-only"` module the browser never receives; a client import refuses KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE', async () => {
    // Compiled with server rendering, and the product default: interpreted on both hosts, no SSR.
    for (const { ssr, interpreted } of [
      { ssr: true, interpreted: false },
      { ssr: false, interpreted: true },
    ]) {
      const label = interpreted ? "interpreted" : "compiled";
      const facts = await serverOnlyFacts({ ssr, interpreted });
      expect(retainedServerOnlyModulesV1(facts)).toEqual(["app/server/db.ts"]);
      const opening = await emitted(
        provider,
        provider.prepare(facts, new AbortController().signal),
      );
      if (opening.kind !== "prepared")
        throw new Error(`${label} server-only opening: ${JSON.stringify(opening).slice(0, 1500)}`);
      const client = opening.owners.client;
      expect(clientRevisionPartitionAuthorityV1(client, "app/server/db.ts"), label).toBeUndefined();
      expect(clientRevisionSourceModuleIdV1(client, "app/server/db.ts"), label).toBeDefined();
      const publication = await materializeClientRevisionPublicationOwnerV1(client);
      expect(publication.interpreted?.prepared.units.has("app/server/db.ts") ?? false).toBe(false);
      const browser = [
        await browserText(client),
        ...[...publication.deltas.values()].map((module) => new TextDecoder().decode(module.bytes)),
      ].join("\n");
      expect(browser, label).toContain("users");
      expect(browser, label).not.toContain("DB-ROW-SECRET");

      const refused = await provider.prepare(
        await serverOnlyFacts({ ssr, interpreted, clientImport: true }),
        new AbortController().signal,
      );
      expect(refused, label).toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE",
            repair: {
              id: "server-only-client-import",
              params: { file: "app/server/db.ts", importers: ["app/main.tsx"] },
            },
          }),
        ],
      });
    }
    // Without the marker the module stays a client module, as HRD-434 records.
    const unmarkedFacts = await serverOnlyFacts({ marked: false });
    const unmarked = await emitted(
      provider,
      provider.prepare(unmarkedFacts, new AbortController().signal),
    );
    if (unmarked.kind !== "prepared") throw new Error("unmarked opening failed");
    // Marking it is an edit of that module alone; its unedited client importer projects that
    // import anew (the complete pass), as cold preparation's does.
    const markedFacts = await serverOnlyFacts();
    const marking = await warmHttpSuccessor(
      unmarkedFacts,
      unmarked.owners,
      markedFacts,
      ["app/server/db.ts"],
      { complete: true },
    );
    const markedCold = await emitted(
      provider,
      provider.prepare(markedFacts, new AbortController().signal),
    );
    if (marking.kind !== "prepared" || markedCold.kind !== "prepared")
      throw new Error("server-only marking failed");
    expect(
      clientRevisionPartitionAuthorityV1(marking.owners.client, "app/server/db.ts"),
    ).toBeUndefined();
    expect(marking.owners.client.artifactAuthorityId).toBe(
      markedCold.owners.client.artifactAuthorityId,
    );
    // A page edit is addressed and keeps the marked module out, as cold preparation does.
    const pageFacts = await serverOnlyFacts({ heading: "people" });
    const page = await warmHttpSuccessor(markedFacts, markedCold.owners, pageFacts, [
      "app/main.tsx",
    ]);
    const pageCold = await emitted(
      provider,
      provider.prepare(pageFacts, new AbortController().signal),
    );
    if (page.kind !== "prepared" || pageCold.kind !== "prepared")
      throw new Error("server-only page edit failed");
    expect(
      clientRevisionPartitionAuthorityV1(page.owners.client, "app/server/db.ts"),
    ).toBeUndefined();
    expect(page.owners.client.artifactAuthorityId).toBe(pageCold.owners.client.artifactAuthorityId);
    expect(
      clientRevisionPartitionAuthorityV1(unmarked.owners.client, "app/server/db.ts"),
    ).toBeDefined();
    const deltas = (await materializeClientRevisionPublicationOwnerV1(unmarked.owners.client))
      .deltas;
    expect(
      [...deltas.values()].some((module) =>
        new TextDecoder().decode(module.bytes).includes("DB-ROW-SECRET"),
      ),
    ).toBe(true);
  }, 180_000);

  test('KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE refuses an `import()` of a marked module, inside a "use server" body too, and a marked file page', async () => {
    // The client compile resolves every `import()` of a module, so one in a server body links it;
    // a constant specifier is its literal.
    for (const dynamicImport of [true, "constant"] as const) {
      const dynamic = await provider.prepare(
        await serverOnlyFacts({ dynamicImport }),
        new AbortController().signal,
      );
      expect(dynamic, String(dynamicImport)).toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE",
            message: expect.stringContaining("or an import() anywhere"),
            repair: {
              id: "server-only-client-import",
              params: { file: "app/server/db.ts", importers: ["app/lib/users.ts"] },
            },
          }),
        ],
      });
    }
    // The route manifest loads every file page (a layout too) in the browser.
    for (const executor of [undefined, SPLIT_EXECUTOR]) {
      const page = await provider.prepare(
        await routedFacts(
          {
            "app/main.tsx":
              'import { Router } from "./router";\nexport function App(){ return <main><Router /></main>; }\n',
            "app/router.ts":
              'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
              'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
            "app/routes/index.tsx":
              'import "server-only";\nexport default function Home() { return <h1>HOME-PAGE</h1>; }\n',
          },
          true,
          "files",
          executor,
        ),
        new AbortController().signal,
      );
      expect(page, String(executor?.client)).toMatchObject({
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE",
            message: expect.stringContaining("it is a file page the route manifest loads"),
            repair: {
              id: "server-only-client-import",
              params: { file: "app/routes/index.tsx", importers: [] },
            },
          }),
        ],
      });
    }
  }, 120_000);

  const browserText = browserBytesText;

  /**
   * The addressed successor of `before` for an edit of `affectedPaths`; it never rebuilds every
   * owner unless `complete` allows it.
   */
  async function warmHttpSuccessor(
    beforeFacts: ColdFactSnapshot,
    before: Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"],
    prospective: ColdFactSnapshot,
    affectedPaths: readonly string[],
    { complete = false }: { readonly complete?: boolean } = {},
  ) {
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts,
          before,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            before.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    if (!complete) expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    return successor;
  }

  // Cold derivation retains an unresolved project import (`retainUnresolvedProjectImports`), so
  // normalization does not refuse it. A client-only interpreted importer of the edited module is an
  // unchanged importer and the edit skips the server attempt, so the refusal comes from the
  // client side: the importer's compiler facts (`currentOwnerCompilerFactsV1`, which the revision
  // preparer derives for every affected path and the rekey pass here for an importer it lacks)
  // refuse KST_UNRESOLVED_IMPORT with the server attempt's repair. The client lane's own import-target
  // refusals (KST_CLIENT_COMPILE_FAILED) are never what the edit meets.
  test("an export removed under an unchanged interpreted importer refuses KST_UNRESOLVED_IMPORT without the server attempt", async () => {
    const files = (api: string) => ({
      "app/main.tsx":
        'import { Shown } from "./shown";\nexport function App(){ return <main><Shown /></main>; }\n',
      "app/shown.tsx":
        '"use interpreter";\nimport { value } from "./lib/api";\n' +
        "export function Shown(){ return <p>{value}</p>; }\n",
      "app/lib/api.ts": api,
    });
    const before = await routedFacts(files("export const value = 1;\n"), false);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("unresolved-import opening failed");
    const prospective = await routedFacts(files("export const other = 1;\n"), false);
    const edited = "app/lib/api.ts";
    const counted: string[] = [];
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = slot.__karstWorkSinkV1;
    slot.__karstWorkSinkV1 = {
      span: () => undefined,
      mark: () => undefined,
      count: (name: string) => void counted.push(name),
    };
    const refused = expect(
      emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths: Object.freeze([edited, "app/main.tsx", "app/shown.tsx"]),
            workItems: Object.freeze(
              [edited, "app/main.tsx", "app/shown.tsx"].map((owner) => ({
                owner,
                reasons: [
                  owner === edited
                    ? { kind: "source-content" as const, owner }
                    : {
                        kind: "dependency" as const,
                        owner,
                        dependency: edited,
                        dependencyKind: "module" as const,
                      },
                ],
              })),
            ),
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              [edited],
              opening.owners.client.entry,
              () => {},
            ),
            observe: () => {},
          },
          new AbortController().signal,
        ),
      ),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: { id: "fix-import", params: { candidateFile: "app/shown.tsx" } },
    });
    try {
      await refused;
    } finally {
      slot.__karstWorkSinkV1 = previous;
    }
    expect(counted.filter((name) => name.startsWith("gate.affected.server-attempt."))).toEqual([]);
  }, 120_000);

  type InterpretedOwners = Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"];

  /** Each edited path's transitive importers among `files` (static imports and re-exports). */
  function transitiveImportersOf(
    files: Readonly<Record<string, string>>,
    edited: readonly string[],
  ): readonly string[] {
    const importers = new Map<string, Set<string>>();
    for (const [path, text] of Object.entries(files)) {
      const directory = path.slice(0, path.lastIndexOf("/"));
      for (const match of text.matchAll(/(?:from|import)\s+"(\.{1,2}\/[^"]+)"/gu)) {
        const parts = [...directory.split("/")];
        for (const part of match[1]!.split("/")) {
          if (part === "..") parts.pop();
          else if (part !== ".") parts.push(part);
        }
        const base = parts.join("/");
        const target = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => candidate in files);
        if (target === undefined) continue;
        const rows = importers.get(target) ?? new Set<string>();
        rows.add(path);
        importers.set(target, rows);
      }
    }
    const reached = new Set<string>();
    const pending = [...edited];
    while (pending.length > 0)
      for (const importer of importers.get(pending.pop()!) ?? []) {
        if (reached.has(importer) || edited.includes(importer)) continue;
        reached.add(importer);
        pending.push(importer);
      }
    return [...reached].sort();
  }

  /**
   * One interpreted edit through `prepareAffected`, as the revision preparer supplies it: a source
   * item per edited path, a `dependency` item per transitive importer (`scheduleInvalidationV1`),
   * and compiler facts for every affected path. Records the server-attempt conditions the edit
   * counted, its successor stage, its transport checks, its claim partition outcomes and its
   * observed work.
   */
  async function interpretedEditV1(
    producer: ReturnType<typeof createProjectOwnerProviderV1>,
    beforeFacts: ColdFactSnapshot,
    before: InterpretedOwners,
    prospective: ColdFactSnapshot,
    files: Readonly<Record<string, string>>,
    edited: readonly string[],
    extra: readonly InvalidationWorkItemV1[] = [],
  ) {
    const importers = transitiveImportersOf(files, edited);
    const affectedPaths = [...new Set([...edited, ...importers])].sort();
    const workItems: InvalidationWorkItemV1[] = [
      ...edited.map((owner) => ({
        owner,
        reasons: [{ kind: "source-content" as const, owner }],
      })),
      ...importers.map((owner) => ({
        owner,
        reasons: [
          {
            kind: "dependency" as const,
            owner,
            dependency: edited[0]!,
            dependencyKind: "module" as const,
          },
        ],
      })),
      ...extra,
    ];
    const counts: Record<string, number> = {};
    const spans = new Set<string>();
    const events: ProjectOwnerWorkEventV1[] = [];
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = slot.__karstWorkSinkV1;
    slot.__karstWorkSinkV1 = {
      span: (name: string) => void spans.add(name),
      mark: () => undefined,
      count: (name: string, amount = 1) => {
        if (
          name.startsWith("gate.affected.server-attempt.") ||
          name.startsWith("gate.complete-owners.") ||
          name.startsWith("service.interpreted.stage.") ||
          name.startsWith("client-revision.claim-partition.") ||
          name.startsWith("service.server-analysis.action-census.") ||
          name.startsWith("service.server-analysis.query-census.") ||
          name.startsWith("service.server-analysis.cutoff") ||
          name.startsWith("gate.affected.server-owner.") ||
          name === "client-revision.interpreted-transport.checked" ||
          name === "service.native-solid-data-operations.assembled" ||
          name.endsWith(".carried")
        )
          counts[name] = (counts[name] ?? 0) + amount;
      },
    };
    let successor: ColdPreparationOwnerAttemptV1;
    try {
      successor = await emitted(
        producer,
        producer.prepareAffected!(
          {
            beforeFacts,
            before,
            prospective,
            affectedPaths: Object.freeze(affectedPaths),
            workItems: Object.freeze(workItems),
            currentEntryChanged: false,
            // The authored entry, as the preparer names it (`currentClientEntrySelectionV1`).
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              clientRevisionEntryCarrierV1(before.client),
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        ),
        (event) => events.push(event),
      );
    } finally {
      slot.__karstWorkSinkV1 = previous;
    }
    if (successor.kind !== "prepared")
      throw new Error(`interpreted edit of ${edited.join(", ")} failed`);
    // A carried server owner is the predecessor's object, and no artifact was built for it.
    if ((counts["gate.affected.server-owner.carried"] ?? 0) > 0) {
      expect(successor.owners.server, edited.join(", ")).toBe(before.server);
      expect(spans.has("gate.affected.server-artifact"), edited.join(", ")).toBe(false);
    }
    const attempt = Object.keys(counts)
      .filter((name) => name.startsWith("gate.affected.server-attempt."))
      .map((name) => name.slice("gate.affected.server-attempt.".length))
      .sort();
    return {
      owners: successor.owners,
      affectedPaths,
      attempt,
      // The server attempt: its analysis (derived or reused by the cutoff) and its artifact.
      analyzed: spans.has("gate.affected.server-analysis"),
      built: spans.has("gate.affected.server-artifact"),
      compiled: [
        ...new Set(
          events.filter((event) => event.kind === "producer-compile").map((event) => event.path!),
        ),
      ].sort(),
      stages: Object.keys(counts).filter((name) => name.startsWith("service.interpreted.stage.")),
      // The reason of a complete pass (`gate.complete-owners.<reason>`); empty for an addressed one.
      complete: Object.keys(counts)
        .filter((name) => name.startsWith("gate.complete-owners."))
        .map((name) => name.slice("gate.complete-owners.".length))
        .join(","),
      checked: counts["client-revision.interpreted-transport.checked"] ?? 0,
      // Assemblies of the native data-operations artifact (`assembleNativeSolidDataOperations`).
      dataOperationsAssembled: counts["service.native-solid-data-operations.assembled"] ?? 0,
      // Claim partition outcomes by kind (`client-revision.claim-partition.<kind>`).
      partitions: Object.fromEntries(
        Object.entries(counts).flatMap(([name, count]) =>
          name.startsWith("client-revision.claim-partition.")
            ? [[name.slice("client-revision.claim-partition.".length), count] as const]
            : [],
        ),
      ),
      reports: retainedInterpretedReportsV1(prospective)?.map((row) => [
        row.projection,
        row.prepared,
      ]),
      // Census modules whose per-module part the analysis re-derived (stage 1 of the
      // server-attempt plan); 0 when every part held or the census was rebound whole.
      actionCensusRederived: counts["service.server-analysis.action-census.modules.rederived"] ?? 0,
      queryCensusRederived: counts["service.server-analysis.query-census.modules.rederived"] ?? 0,
      // A row cutoff hit, and a server owner carried over from the predecessor.
      cutoff: (counts["service.server-analysis.cutoff"] ?? 0) > 0,
      // The first failed condition of a cutoff miss (`service.server-analysis.cutoff.miss.*`).
      cutoffMiss: Object.keys(counts)
        .filter((name) => name.startsWith("service.server-analysis.cutoff.miss."))
        .map((name) => name.slice("service.server-analysis.cutoff.miss.".length))
        .join(","),
      // Position-free rows the row cutoff read from its basis instead of deriving them again.
      rowsKept: counts["service.server-analysis.cutoff.rows.kept"] ?? 0,
      carried: (counts["gate.affected.server-owner.carried"] ?? 0) > 0,
      // The steps after the analysis taken from the predecessor attempt (`nativeDataAuthorityV1`,
      // `nativeRouterConstructionClosureV1`): `tree`, `data`, `closure`, or `-` for none.
      taken:
        [
          ["tree", "service.native-router-tree.carried"],
          ["data", "service.native-solid-data-operations.carried"],
          ["closure", "service.native-router-construction-closure.carried"],
        ]
          .flatMap(([step, name]) => ((counts[name!] ?? 0) > 0 ? [step] : []))
          .join(",") || "-",
      // Why an attempt built the server artifact (`gate.affected.server-owner.built.*`).
      ownerBuilt: Object.keys(counts)
        .filter((name) => name.startsWith("gate.affected.server-owner.built."))
        .map((name) => name.slice("gate.affected.server-owner.built.".length))
        .join(","),
    };
  }

  /**
   * The successor's outputs equal a cold preparation's: NF records, artifacts, effects, and every
   * compile witness row with its source positions. A carried witness keeps its predecessor's
   * `project`, whose comment tables an NF-preserving edit changes; no reader takes positions or
   * comments from it, so it is left out.
   */
  function expectInterpretedCold(owners: InterpretedOwners, cold: InterpretedOwners, at: string) {
    expect(owners.client.artifactAuthorityId, at).toBe(cold.client.artifactAuthorityId);
    expect(owners.server.artifact.serverRecordId, at).toBe(cold.server.artifact.serverRecordId);
    expect(owners.server.artifactAuthorityId, at).toBe(cold.server.artifactAuthorityId);
    expect(JSON.stringify(owners.effects), at).toBe(JSON.stringify(cold.effects));
    const claimOwner = (of: InterpretedOwners) =>
      of.nf === null ? null : admittedNfClaimOwnerV1(of.nf.admitted)?.id;
    expect(claimOwner(owners), at).toBe(claimOwner(cold));
    const witnessRows = (of: InterpretedOwners) => {
      const witness = of.client.nativeSolidDataProjection;
      if (witness === undefined) return undefined;
      const { project: _project, ...rows } = witness;
      return JSON.stringify(rows);
    };
    expect(witnessRows(owners), at).toBe(witnessRows(cold));
  }

  // The `live-edit` CSR shape, interpreted on both hosts: per page a server module, its action, a
  // client island, a client helper and the page; the carrier holds the route tree. The server runs
  // nothing of a client-only module, so it has no server unit. A helper edit reaches the page that
  // declares a query and the carrier only as unchanged importers, changes no input of any server
  // unit and no module the witness read, so it skips the server attempt: the served server owner,
  // NF record and witness stay the predecessor's objects, the session carries the server basis and
  // the next edit stays warm. The transport plans from the predecessor's authority and passes the
  // lane differential check. Every interpreted module stays out of the ESM image's roots. A
  // client-only module with a reserved capability import keeps its server unit: it is that
  // import's receiver (`checkOwnerOutputsV1`).
  test("a client-only interpreted helper edit skips the server attempt and keeps the next edit warm", async () => {
    const page = (i: number, word: string, server: string) => ({
      [`app/ops${i}.ts`]:
        'import { GET } from "@solidjs/web/server-functions";\n' +
        `export async function save${i}(id: string): Promise<boolean> { "use server"; return id.length > ${i}; }\n` +
        `export const load${i} = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${i}${i === 0 ? server : ""}"; });\n`,
      [`app/action${i}.ts`]:
        `import { action } from "@solidjs/router";\nimport { save${i} } from "./ops${i}";\n` +
        `export const act${i} = action(save${i}, "act${i}");\n`,
      [`app/button${i}.tsx`]:
        `import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\nimport { act${i} } from "./action${i}";\n` +
        `export function Button${i}() { const run = useAction(act${i}); const [n, setN] = createSignal(0);\n` +
        `  return <button onClick={() => { setN(n() + 1); void run("a"); }}>{"button ${i} " + n()}</button>; }\n`,
      [`app/format${i}.ts`]: `export function heading${i}(label: string): string { return "title " + label + "${i === 0 ? word : ""}"; }\n`,
      [`app/page${i}.tsx`]:
        `import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { load${i} } from "./ops${i}";\n` +
        `import { heading${i} } from "./format${i}";\nimport { Button${i} } from "./button${i}";\n` +
        (i === 0 ? 'import { Who } from "./who";\n' : "") +
        `const q${i} = query(load${i}, "q${i}");\n` +
        `export function Page${i}() { const value = createMemo(() => q${i}("k"));\n` +
        `  return <article><h1>{heading${i}("${i}")}</h1><p>{value()}</p>${i === 0 ? "<Who />" : ""}<Button${i} /></article>; }\n`,
    });
    const files = (word: string, server = "") => ({
      ...page(0, word, server),
      ...page(1, word, server),
      "app/who.tsx":
        'import { currentUser } from "karst/auth";\nexport function Who() { return <span>who</span>; }\n',
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page0 } from "./page0";\nimport { Page1 } from "./page1";\n' +
        'const Router = createRouter({ routes: [{ path: "/p0", component: Page0 }, { path: "/p1", component: Page1 }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (word: string, server?: string) =>
      routedFacts(files(word, server), false, "explicit", {
        client: "interpreter",
        server: "interpreter",
      });
    const roster = (owners: InterpretedOwners) =>
      admittedNfClaimOwnerV1(owners.nf!.admitted)!.view.modules.map((module) => module.path);
    const imageModules = (owners: InterpretedOwners) =>
      Object.keys(owners.server.artifact.serverModules ?? {}).sort();
    const clientUnits = (owners: InterpretedOwners) =>
      clientRevisionApplicationClientV1(owners.client)!.units;
    // The cold oracle runs on its own provider and snapshot, so the warm chain keeps its bases.
    const oracle = createProjectOwnerProviderV1({ ...options });
    const coldOf = async (word: string, server?: string) => {
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(word, server), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("interpreted cold preparation failed");
      return cold.owners;
    };
    let beforeFacts = await factsOf("");
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared" || opening.owners.nf === null)
      throw new Error("interpreted live-edit opening failed");
    expect(roster(opening.owners)).toEqual(["app/ops0.ts", "app/ops1.ts", "app/who.tsx"]);
    expect(imageModules(opening.owners)).toEqual(IMAGE_MODULES);

    // Two helper edits in a row, each skipped against the previous one's carried basis.
    let before: InterpretedOwners = opening.owners;
    for (const word of [" helper1", " helper2"]) {
      const prospective = await factsOf(word);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(word),
        ["app/format0.ts"],
      );
      expect(step.affectedPaths).toEqual(["app/format0.ts", "app/main.tsx", "app/page0.tsx"]);
      expect(step.attempt).toEqual([]);
      expect([step.analyzed, step.built]).toEqual([false, false]);
      expect(step.stages).toEqual(["service.interpreted.stage.warm"]);
      expect(step.checked).toBe(1);
      // The client unit of the helper alone is prepared; the server projection is carried.
      expect(step.reports).toEqual([["client", ["app/format0.ts"]]]);
      expect(step.owners.server).toBe(before.server);
      expect(step.owners.nf).toBe(before.nf);
      expect(step.owners.effects).toBe(before.effects);
      expect(step.owners.client.nativeSolidDataProjection).toBe(
        before.client.nativeSolidDataProjection,
      );
      // The unchanged carrier and query page keep their client units and partitions.
      for (const path of ["app/main.tsx", "app/page0.tsx"])
        expect(clientUnits(step.owners).get(path)).toBe(clientUnits(before).get(path));
      expect(step.compiled).not.toContain("app/main.tsx");
      expect(step.compiled).not.toContain("app/page0.tsx");
      expectInterpretedCold(step.owners, await coldOf(word), word);
      expect(roster(step.owners)).toEqual(roster(opening.owners));
      beforeFacts = prospective;
      before = step.owners;
    }

    // A server function edit after the skips takes the attempt, warm against the carried basis:
    // its server projection prepares only the edited unit, equal to cold.
    const prospective = await factsOf(" helper2", " server");
    const server = await interpretedEditV1(
      provider,
      beforeFacts,
      before,
      prospective,
      files(" helper2", " server"),
      ["app/ops0.ts"],
    );
    expect(server.attempt).toContain("server-unit");
    expect(server.stages).toEqual(["service.interpreted.stage.warm"]);
    expect(server.reports?.find(([projection]) => projection === "server")).toEqual([
      "server",
      ["app/ops0.ts"],
    ]);
    expectInterpretedCold(server.owners, await coldOf(" helper2", " server"), "server");
    expect(imageModules(server.owners)).toEqual(IMAGE_MODULES);
  }, 300_000);

  // The server-attempt rule of an interpreted CSR app, one edit per condition, each warm against
  // the previous one and equal to cold. The importer closure of each edit is the revision
  // preparer's (`interpretedEditV1`). `attempt` lists the conditions that fired: `owner-criteria`
  // is rule A (it holds F, render edges), the others `interpretedServerAttemptReasonsV1`'s.
  test("an interpreted edit takes the server attempt for each condition that can change the server side, equal to cold", async () => {
    interface Walk {
      readonly util: string;
      readonly opsSide: boolean;
      readonly fmt: "fmt1" | "fmt2";
      readonly consts: string;
      readonly buttonRead: boolean;
      readonly buttonSpace: string;
      readonly panelReader: boolean;
      readonly panelTag: boolean;
      readonly barrel: "plain" | "queries";
      readonly title: "title1" | "title2";
      readonly format: string;
      readonly who: string;
      readonly extra: Readonly<Record<string, string>>;
    }
    const base: Walk = {
      util: "toUpperCase",
      opsSide: false,
      fmt: "fmt1",
      consts: 'export const KEY = "q";\n',
      buttonRead: false,
      buttonSpace: "",
      panelReader: false,
      panelTag: true,
      barrel: "plain",
      title: "title1",
      format: 'export function heading(label: string): string { return "title " + label; }\n',
      who: "who",
      extra: {},
    };
    const files = (v: Walk): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\nimport { shout } from "./util";\nimport { fmt } from "./fmt";\n' +
        (v.opsSide ? 'import { side } from "./side";\n' : "") +
        'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n' +
        `export const load = GET(async (key: string): Promise<string> => { "use server"; return shout(key) + fmt()${v.opsSide ? " + side()" : ""}; });\n` +
        'export const loadThing = GET(async (key: string): Promise<string> => { "use server"; return key; });\n',
      "app/util.ts": `export function shout(text: string): string { return text.${v.util}(); }\n`,
      "app/fmt.ts": `export { fmt } from "./${v.fmt}";\n`,
      "app/fmt1.ts": 'export function fmt(): string { return "one"; }\n',
      "app/fmt2.ts": 'export function fmt(): string { return "two"; }\n',
      // A client-only module nothing imports until a server function calls it.
      "app/side.ts": 'export function side(): string { return "side"; }\n',
      "app/consts.ts": v.consts,
      // A server unit only through its reserved capability import (D2): no server function, no
      // contributor of the server owner, so rule A never names it.
      "app/who.tsx": `import { currentUser } from "karst/auth";\nexport function Who() { return <span>${v.who}</span>; }\n`,
      "app/queries.ts":
        'import { query } from "@solidjs/router";\nimport { load, loadThing } from "./ops";\nimport { KEY } from "./consts";\n' +
        'export const q = query(load, KEY);\nexport const thing = query(loadThing, "thing");\n',
      "app/plain.ts": "export function thing(key: string): string { return key; }\n",
      "app/barrel.ts": `export { thing } from "./${v.barrel}";\n`,
      "app/x.tsx":
        'import { createMemo } from "solid-js";\nimport { thing } from "./barrel";\n' +
        'export function X() { const value = createMemo(() => thing("x")); return <i>{String(value())}</i>; }\n',
      "app/action.ts":
        'import { action } from "@solidjs/router";\nimport { save } from "./ops";\nexport const act = action(save, "act");\n',
      "app/button.tsx":
        'import { useAction } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { act } from "./action";\n' +
        (v.buttonRead ? 'import { q } from "./queries";\n' : "") +
        `export function Button() { const run = useAction(act);${v.buttonRead ? ' const b = createMemo(() => q("b"));' : ""}\n` +
        `  return <button onClick={() => void run("a")}${v.buttonSpace}>go${v.buttonRead ? "{String(b())}" : ""}</button>; }\n`,
      "app/format.ts": v.format,
      "app/reader.tsx":
        'import { createMemo } from "solid-js";\nimport { q } from "./queries";\n' +
        'export function Reader() { const value = createMemo(() => q("r")); return <p>{value()}</p>; }\n',
      "app/tag.ts": 'export function tag(): string { return "tag"; }\n',
      "app/routes/api/ping.ts":
        'import { tag } from "../../tag";\nexport function GET(): string { return tag(); }\n',
      "app/panel.tsx":
        'import { Reader } from "./reader";\n' +
        (v.panelTag ? 'import "./tag";\n' : "") +
        `export function Panel() { return <section>panel${v.panelReader ? "<Reader />" : ""}</section>; }\n`,
      "app/page.tsx":
        'import { createMemo } from "solid-js";\nimport { q } from "./queries";\nimport { heading } from "./format";\n' +
        'import { Button } from "./button";\nimport { Panel } from "./panel";\nimport { X } from "./x";\n' +
        'export function Page() { const value = createMemo(() => q("k"));\n' +
        '  return <article><h1>{heading("p")}</h1><p>{value()}</p><Button /><Panel /><X /></article>; }\n',
      "app/titles.ts": `export { TITLE } from "./${v.title}";\n`,
      "app/title1.ts": 'export const TITLE = "one";\n',
      "app/title2.ts": 'export const TITLE = "two";\n',
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\nimport { TITLE } from "./titles";\n' +
        'const Router = createRouter({ routes: [{ path: "/p", component: Page }] });\n' +
        "export default function App() { return <div>{TITLE}<Router>{(props) => props.children}</Router></div>; }\n",
      ...v.extra,
    });
    type Config = Readonly<{
      commit?: "autocommit";
      effectsAnalysis?: false;
      executor?: "interpreter" | "esm";
    }>;
    const factsOf = (v: Walk, config: Config = {}) =>
      routedFacts(
        files(v),
        false,
        "explicit",
        { client: config.executor ?? "interpreter", server: config.executor ?? "interpreter" },
        config.commit,
        config.effectsAnalysis,
      );
    const oracle = createProjectOwnerProviderV1({ ...options });
    const coldOf = async (v: Walk, config?: Config) => {
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(v, config), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("interpreted cold preparation failed");
      return cold.owners;
    };
    let variant = base;
    let config: Config = {};
    let beforeFacts = await factsOf(variant);
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("interpreted condition opening failed");
    let before: InterpretedOwners = opening.owners;
    const step = async (
      label: string,
      change: Partial<Walk>,
      edited: readonly string[],
      expected: string,
      nextConfig: Config = config,
      /** The conditions that fire, when the step isolates its own (`expected` alone). */
      only?: readonly string[],
      /** Whether the attempt builds the server artifact; false when it carries the server owner. */
      built = true,
    ) => {
      variant = { ...variant, ...change };
      config = nextConfig;
      const prospective = await factsOf(variant, config);
      const result = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(variant),
        edited,
      );
      if (only !== undefined) expect(result.attempt, label).toEqual(only);
      else
        expect(result.attempt, label)[expected === "skip" ? "toEqual" : "toContain"](
          expected === "skip" ? [] : expected,
        );
      expect([result.analyzed, result.built], label).toEqual(
        expected === "skip" ? [false, false] : [true, built],
      );
      expectInterpretedCold(result.owners, await coldOf(variant, config), label);
      beforeFacts = prospective;
      before = result.owners;
      return result;
    };

    // A client-only helper: the baseline skip.
    await step(
      "skip",
      { format: 'export function heading(label: string): string { return "head " + label; }\n' },
      ["app/format.ts"],
      "skip",
    );
    // E alone: a module that is a server unit only through its capability import. Skipped, the
    // served record would keep the unit's old NF (warm unequal to cold).
    await step("E unit", { who: "who2" }, ["app/who.tsx"], "server-unit", config, ["server-unit"]);
    // E: a helper a server function calls has a server unit (A fires too: it is a contributor).
    await step("E", { util: "toLowerCase" }, ["app/util.ts"], "server-unit");
    // E: a unit-less barrel retargets a server unit's import; the unit is a work-item owner.
    const retarget = await step("E barrel", { fmt: "fmt2" }, ["app/fmt.ts"], "server-unit");
    expect(retarget.affectedPaths).toContain("app/ops.ts");
    // D: a server function starts calling a client-only helper, which gains a server owner. D
    // cannot fire alone: a module whose server ownership changes is in a server closure, so it or
    // an importer with a unit is a work item (E), and A names closure modules.
    await step("D", { opsSide: true }, ["app/ops.ts"], "server-ownership");
    // G alone: the query-key module the witness read changes its NF but not the key, so no row A
    // compares changes. Skipped, the admission of the predecessor witness refuses KST_COMPILE_WITNESS_INVALID.
    await step(
      "G",
      { consts: 'export const KEY = "q";\nexport const OTHER = 1;\n' },
      ["app/consts.ts"],
      "witness-read",
      config,
      ["witness-read"],
    );
    // G is the admission's own comparison: a comment edit of the same read module keeps its NF id
    // and imports, so the carried witness admits and the edit skips.
    await step(
      "G comment",
      { consts: '// keys\nexport const KEY = "q";\nexport const OTHER = 1;\n' },
      ["app/consts.ts"],
      "skip",
    );
    // A whitespace edit in JSX after an action use keeps the NF id but moves the use's lexical
    // owner end. Every module that holds a witness position has native execution, so A fires and
    // the witness is derived again with the new positions, never carried with the old ones; the
    // server owner is carried.
    await step(
      "A whitespace",
      { buttonSpace: "  " },
      ["app/button.tsx"],
      "owner-criteria",
      config,
      undefined,
      false,
    );
    // A: the query module, an unchanged importer, reads the changed imported query key.
    await step(
      "A key",
      { consts: 'export const KEY = "r";\n' },
      ["app/consts.ts"],
      "owner-criteria",
    );
    // A: an edit adding a query read.
    await step("A read", { buttonRead: true }, ["app/button.tsx"], "owner-criteria");
    // F (in A): a component starts rendering a query reader.
    await step("F", { panelReader: true }, ["app/panel.tsx"], "owner-criteria");
    // A: an unchanged importer becomes a query reader because the unread barrel it imports
    // retargets to a query; its compared calls fire, and the census equals cold.
    await step("A barrel", { barrel: "queries" }, ["app/barrel.ts"], "owner-criteria");
    // The carrier's partition needs the attempt's generated verification project, and its
    // interpreted slots are its client-owned components, which change only with its own source or
    // a server-side change (rule E or D). So the carrier is compiled on no skip: a re-export that
    // moves the carrier's import target is a module the witness read through the carrier (G);
    // behind it, the carrier's changed claim-partition key would test it as an edited path (A's
    // carrier clause). The attempt compiles the carrier with its current generated owners.
    const carrier = await step("carrier", { title: "title2" }, ["app/titles.ts"], "witness-read");
    expect(carrier.affectedPaths).toContain("app/main.tsx");
    expect(carrier.compiled).toContain("app/main.tsx");
    // C: the panel drops its import of the tag module, which only the HTTP handler then reaches.
    // C cannot fire alone where it matters: a module entering or leaving the server-only set gains
    // or loses its whole-module unit and is a work item (E); one with no runtime statement has no
    // unit either way, and skipping it is correct.
    await step("C", { panelTag: false }, ["app/panel.tsx"], "server-only");
    // B: an added interpreted module; the re-export moves the page's import target, and the
    // page's client unit is prepared again.
    const added = await step(
      "B added",
      {
        format: 'export { heading } from "./format-impl";\n',
        extra: {
          "app/format-impl.ts":
            'export function heading(label: string): string { return "impl " + label; }\n',
        },
      },
      ["app/format-impl.ts", "app/format.ts"],
      "membership",
    );
    expect(added.reports?.find(([projection]) => projection === "client")?.[1]).toContain(
      "app/page.tsx",
    );
    // B: a client-only module leaves the interpreter for an ESM server and client. Membership
    // cannot fire alone where it matters: a module with a unit that joins, leaves or switches host
    // is a work item with a unit before or after (E); this client-only one would skip correctly.
    await step(
      "B esm",
      {
        extra: {
          "app/format-impl.ts":
            '"use esm";\nexport function heading(label: string): string { return "impl " + label; }\n',
        },
      },
      ["app/format-impl.ts"],
      "membership",
    );
    // B: a server unit leaves the interpreter for an ESM server and client (E fires too).
    await step(
      "B unit esm",
      {
        extra: {
          ...variant.extra,
          "app/util.ts":
            '"use esm";\nexport function shout(text: string): string { return text.toLowerCase(); }\n',
        },
      },
      ["app/util.ts"],
      "membership",
    );
    // B on configuration. The revision preparer prepares a changed derivation context cold, so the
    // owner phase meets one only from a direct caller; with no affected path the condition fires
    // alone, and skipped, the served record would keep the old commit mode.
    await step("commit", {}, [], "configuration", { commit: "autocommit" }, ["configuration"]);
    // `admission.effectsAnalysis` with no affected path: the session's configuration key covers it,
    // so the stage is cold and every unit's effect rows are prepared again.
    await step("effects", {}, [], "configuration", {
      commit: "autocommit",
      effectsAnalysis: false,
    });
    // B: interpretation turned off.
    const all = Object.keys(files(variant));
    await step("off", {}, all, "interpretation-off", { executor: "esm" });
  }, 600_000);

  // SSR keeps today's path: unchanged importers are CSR only, so every edit of a project with
  // interpreted code takes the server attempt (`ssr`), a client component edit included.
  test("an SSR edit walk of a project with interpreted server code takes the server attempt, equal to cold", async () => {
    const files = (label: string, base: number): Readonly<Record<string, string>> => ({
      "app/main.tsx":
        'import { Other } from "./other";\nexport function App(){ return <main><Other /></main>; }\n',
      "app/other.tsx": `export function Other(){ return <span>${label}{${label === "four" ? '"y"' : '"x"'}}</span>; }\n`,
      "app/route.ts":
        '"use server"; "use interpreter";\nimport { base } from "./helper";\n' +
        "export async function read(): Promise<number> { return base() + 1; }\n",
      "app/helper.ts": `"use interpreter";\nexport function base(): number { return ${base}; }\n`,
    });
    const factsOf = (label: string, base: number) => routedFacts(files(label, base), true);
    const oracle = createProjectOwnerProviderV1({ ...options });
    let beforeFacts = await factsOf("one", 7);
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared" || opening.owners.nf === null)
      throw new Error("SSR interpreted opening failed");
    let before: InterpretedOwners = opening.owners;
    for (const [label, base, edited, reasons] of [
      ["two", 7, "app/other.tsx", ["ssr"]],
      ["two", 8, "app/helper.ts", ["server-unit", "ssr"]],
      ["three", 8, "app/other.tsx", ["ssr"]],
      // An expression inside JSX: the row tier.
      ["four", 8, "app/other.tsx", ["ssr"]],
    ] as const) {
      const prospective = await factsOf(label, base);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(label, base),
        [edited],
      );
      for (const reason of reasons) expect(step.attempt, edited).toContain(reason);
      expect([step.analyzed, step.built], edited).toEqual([true, true]);
      // The server owner carry is CSR only: the last two edits' analyses are cutoff hits over
      // their predecessors' (text, then rows), and their artifacts are still built.
      expect(step.carried, edited).toBe(false);
      if (label === "three" || label === "four")
        expect([step.cutoff, step.ownerBuilt], label).toEqual([true, "ssr"]);
      // Carrier partition reuse is CSR only: the carrier is compiled on every attempt edit.
      expect(step.partitions.retained, edited).toBeUndefined();
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(label, base), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("SSR interpreted cold preparation failed");
      expectInterpretedCold(step.owners, cold.owners, edited);
      beforeFacts = prospective;
      before = step.owners;
    }
  }, 300_000);

  // Client lane refusals that project source reaches carry a user code and a repair the authoring
  // model can act on, not KST_CLIENT_COMPILE_FAILED: an import of an internal library root (both executors), a local
  // spelled as a module-scope binding's emitted name (both executors), and two Router queries over
  // one imported server function in an interpreted module (ESM admits it).
  test("source-reachable client lane refusals carry user codes", async () => {
    const refusal = async (files: Record<string, string>) => {
      const facts = await routedFacts(files, false);
      return emitted(provider, provider.prepare(facts, new AbortController().signal)).then(
        (result) => ({ prepared: result.kind }),
        (err: { code?: string; fault?: string; repair?: unknown }) => ({
          code: err.code,
          fault: err.fault,
          repair: err.repair,
        }),
      );
    };
    const { moduleScopeBindingName } = await import("@karst/atlas");
    const emittedName = moduleScopeBindingName("app/main.tsx", "value");
    const ops =
      'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n';
    const queries = (imports: string, second: string) =>
      '"use interpreter";\nimport { query, createAsync } from "@solidjs/router";\n' +
      `${imports}\nconst a = query(load, "a");\nconst b = query(${second}, "b");\n` +
      'export function App(){ const x = createAsync(() => a("k")); const y = createAsync(() => b("k")); return <main>{x()}{y()}</main>; }\n';
    for (const directive of ['"use interpreter";\n', ""]) {
      expect(
        await refusal({
          "app/main.tsx":
            directive +
            'import * as core from "@lucide/solid/#host-core";\nexport function App(){ return <main>{String(Object.keys(core).length)}</main>; }\n',
        }),
      ).toEqual({
        code: "KST_UNLOADABLE_IMPORT_SPECIFIER",
        fault: "user",
        repair: { id: "remove-import", params: { specifier: "@lucide/solid/#host-core" } },
      });
      expect(
        await refusal({
          "app/main.tsx":
            directive +
            `export const value = 1;\nexport function App(){ const ${emittedName} = 2; return <main>{value + ${emittedName}}</main>; }\n`,
        }),
      ).toEqual({
        code: "KST_RESERVED_BINDING_NAME",
        fault: "user",
        repair: { id: "rename-declaration", params: { name: emittedName } },
      });
    }
    expect(
      await refusal({
        "app/ops.ts": ops,
        "app/main.tsx": queries('import { load } from "./ops";', "load"),
      }),
    ).toEqual({
      code: "KST_SERVER_FUNCTION_SHARED_BY_QUERIES",
      fault: "user",
      repair: {
        id: "import-server-function-per-query",
        params: { local: "load", path: "app/main.tsx" },
      },
    });
    expect(
      await refusal({
        "app/ops.ts": ops,
        "app/main.tsx": queries('import { load, load as loadB } from "./ops";', "loadB"),
      }),
    ).toEqual({ prepared: "prepared" });
  }, 300_000);

  // An interpreted module's query, action and server function stubs are compiled nowhere: its unit
  // binds them, and its importers read its module-scope slot. So an interpreted owner other than
  // the Router initializer's has no claim partition: a page edit compiles only the carrier's.
  // Split default: under an interpreted server, `"use esm"` on the data module refuses KST_EXECUTION_PROFILE_UNSUPPORTED.
  test("an interpreted page edit compiles only the carrier partition; an executor switch of a stub owner, warm equal to cold", async () => {
    const files = (label: string, dataDirective = "") => ({
      "app/server.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (): Promise<string> => { "use server"; return "rows"; });\n' +
        'export async function save(title: string): Promise<string> { "use server"; return title; }\n' +
        'export async function ping(): Promise<number> { "use server"; return 1; }\n',
      "app/data.ts":
        `${dataDirective}import { query, action } from "@solidjs/router";\nimport { load, save } from "./server";\n` +
        'export const todos = query(load, "todos");\nexport const add = action(save, "add");\n',
      "app/esm.tsx":
        '"use esm";\nimport { createAsync, useAction } from "@solidjs/router";\nimport { todos, add } from "./data";\nimport { ping } from "./server";\n' +
        "export function EsmView() { const rows = createAsync(() => todos()); const run = useAction(add);\n" +
        '  return <button onClick={() => { void run("x"); void ping(); }}>{String(rows())}</button>; }\n',
      // The page declares its own query and action: their stubs are its own declarations.
      "app/page.tsx":
        'import { action, createAsync, query, useAction } from "@solidjs/router";\nimport { todos, add } from "./data";\n' +
        'import { load, save } from "./server";\nimport { EsmView } from "./esm";\n' +
        'const local = query(load, "local");\nconst localAdd = action(save, "local-add");\n' +
        "export function Home() { const rows = createAsync(() => todos()); const mine = createAsync(() => local());\n" +
        "  const run = useAction(add); const runLocal = useAction(localAdd);\n" +
        `  return <main><p>${label}{String(rows())}{String(mine())}</p><button onClick={() => { void run("a"); void runLocal("b"); }}>go</button><EsmView /></main>; }\n`,
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { todos } from "./data";\nimport { Home } from "./page";\n' +
        'const Router = createRouter({ routes: [{ path: "/", component: Home, preload: () => { void todos(); } }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (label: string, dataDirective?: string) =>
      routedFacts(files(label, dataDirective), false, "explicit", SPLIT_EXECUTOR);
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const step = async (
      beforeFacts: ColdFactSnapshot,
      before: Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"],
      prospective: ColdFactSnapshot,
      path: string,
    ) => {
      const counts = new Map<string, number>();
      const events: ProjectOwnerWorkEventV1[] = [];
      const previous = slot.__karstWorkSinkV1;
      slot.__karstWorkSinkV1 = {
        span: () => undefined,
        mark: () => undefined,
        count: (name: string, amount = 1) => {
          if (name.startsWith("client-revision.claim-partition."))
            counts.set(name, (counts.get(name) ?? 0) + amount);
        },
      };
      let successor: ColdPreparationOwnerAttemptV1;
      try {
        successor = await emitted(
          provider,
          provider.prepareAffected!(
            {
              beforeFacts,
              before,
              prospective,
              affectedPaths: Object.freeze([path]),
              workItems: Object.freeze([
                { owner: path, reasons: [{ kind: "source-content" as const, owner: path }] },
              ]),
              currentEntryChanged: false,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                [path],
                before.client.entry,
                () => {},
              ),
              observe: (event) => events.push(event),
            },
            new AbortController().signal,
          ),
          (event) => events.push(event),
        );
      } finally {
        slot.__karstWorkSinkV1 = previous;
      }
      if (successor.kind !== "prepared") throw new Error(`warm edit of ${path} failed`);
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      const cold = await emitted(
        provider,
        provider.prepare(prospective, new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error(`cold preparation after ${path} failed`);
      expect(successor.owners.client.artifactAuthorityId).toBe(
        cold.owners.client.artifactAuthorityId,
      );
      return { owners: successor.owners, partitions: Object.fromEntries(counts) };
    };
    const opening0 = await factsOf("v1");
    const opening = await emitted(
      provider,
      provider.prepare(opening0, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("interpreted stub opening failed");
    // A page edit: the page has no partition (before, its stubs gave it one); the carrier keeps
    // the opening's partition and generated owners, as the opening keyed it. So does the next.
    const page = await factsOf("v2");
    const firstEdit = await step(opening0, opening.owners, page, "app/page.tsx");
    expect(firstEdit.partitions).toEqual({
      "client-revision.claim-partition.interpreted": 1,
      "client-revision.claim-partition.retained": 1,
    });
    const pageAgain = await factsOf("v3");
    const edited = await step(page, firstEdit.owners, pageAgain, "app/page.tsx");
    expect(edited.partitions).toEqual({
      "client-revision.claim-partition.interpreted": 1,
      "client-revision.claim-partition.retained": 1,
    });
    // The data module leaves the interpreter (its stubs compile in its own partition), then
    // returns: its retained partition is removed, as cold has none. The carrier imports its query,
    // but its key holds: the import's target slot and placement are unchanged.
    const esm = await factsOf("v3", '"use esm";\n');
    const toEsm = await step(pageAgain, edited.owners, esm, "app/data.ts");
    expect(toEsm.partitions).toEqual({
      "client-revision.claim-partition.prepared": 1,
      "client-revision.claim-partition.retained": 1,
    });
    const back = await factsOf("v3");
    const toInterpreted = await step(esm, toEsm.owners, back, "app/data.ts");
    expect(toInterpreted.partitions).toEqual({
      "client-revision.claim-partition.interpreted": 1,
      "client-revision.claim-partition.retained": 1,
    });
  }, 300_000);

  // Warm = cold for the carrier key (successor by change S4): the key the warm walk stores for the
  // carrier equals the key a cold opening of the same source derives (its deferred key, read now).
  // The warm key reads components handed on by reference (the census a frame keeps, the Router
  // tree, the data operations) and the read plans kept on the census and artifact; the cold
  // opening derives every component afresh.
  const expectCarrierKeyCold = async (
    warm: InterpretedOwners,
    cold: InterpretedOwners,
    label: string,
    carrier = "app/main.tsx",
  ): Promise<void> => {
    const keyOf = async (owners: InterpretedOwners) => {
      const key = clientRevisionCarrierPartitionKeyV1(owners.client, carrier);
      return typeof key === "function" ? await key() : key;
    };
    expect(await keyOf(warm), `${label}: carrier key`).toEqual(await keyOf(cold));
  };

  // Carrier partition reuse, CSR. An edit that takes the server attempt compiles the carrier
  // (here the entry, which owns the Router and the generated owners) only when its key changed
  // (`clientClaimPartitionCarrierKeyV1`): the carrier's NF id and compilation facts, its slots and
  // the native rows its lane input reads through `claimPartitionNativeInputsV1`. The `live-edit`
  // shape on both executors: the opening (a complete pass) keys the carrier as an attempt edit's
  // emission would. Each edit changes only rows the lane checks (witness correspondences, other
  // modules' action uses, census use positions, server operation versions), so from the first
  // attempt edit on the carrier's leaf, generated owners and entry stay the predecessor's (the
  // opening's), and the client artifact equals cold. Counted on `client-revision.claim-partition.*`, not `compiled`,
  // which also lists the server graph's compile events.
  const carrierLiveEditFiles = (v: {
    readonly button: string;
    readonly buttonStatement: boolean;
    readonly note: string;
    readonly pageFunction: boolean;
    readonly server: string;
    /** `format0`'s text: a client-only helper, whose edit skips the server attempt. */
    readonly helper: string;
    /** A comment above the carrier's imports: its source changes, its NF does not. */
    readonly carrierComment: boolean;
    /** A statement above `action0`'s declaration: the action root's positions shift. */
    readonly actionStatement?: boolean;
    /** A comment above `page0`'s query declaration: its source, not its NF, changes. */
    readonly banner?: string;
  }): Readonly<Record<string, string>> => {
    const page = (i: number) => ({
      [`app/ops${i}.ts`]:
        'import { GET } from "@solidjs/web/server-functions";\n' +
        `export async function save${i}(id: string): Promise<boolean> { "use server"; return id.length > ${i}; }\n` +
        `export const load${i} = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${i}${i === 0 ? v.server : ""}"; });\n`,
      [`app/action${i}.ts`]:
        `import { action } from "@solidjs/router";\nimport { save${i} } from "./ops${i}";\n` +
        (i === 0 && v.actionStatement === true ? "void 0;\n" : "") +
        `export const act${i} = action(save${i}, "act${i}");\n`,
      [`app/button${i}.tsx`]:
        `import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\nimport { act${i} } from "./action${i}";\n` +
        `export function Button${i}() { ${i === 0 && v.buttonStatement ? 'const tag = "t"; ' : ""}const run = useAction(act${i}); const [n, setN] = createSignal(0);\n` +
        `  return <button onClick={() => { setN(n() + 1); void run("a"); }}>{"${i === 0 ? v.button : "button 1"} " + n()}</button>; }\n`,
      [`app/format${i}.ts`]: `export function heading${i}(label: string): string { return "${i === 0 ? v.helper : "title "}" + label; }\n`,
      [`app/page${i}.tsx`]:
        `import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { load${i} } from "./ops${i}";\n` +
        `import { heading${i} } from "./format${i}";\nimport { Button${i} } from "./button${i}";\n` +
        (i === 0 ? 'import { Who } from "./who";\n' : "") +
        (i === 0 && v.banner !== undefined ? `// ${v.banner}\n` : "") +
        (i === 0 && v.pageFunction
          ? "function shout(text: string): string { return text; }\n"
          : "") +
        `const q${i} = query(load${i}, "q${i}");\n` +
        `export function Page${i}() { const value = createMemo(() => q${i}("k"));\n` +
        `  return <article><h1>{heading${i}("${i}")}</h1><p>{value()}</p><p>${i === 0 ? v.note : "note"}</p>${i === 0 ? "<Who />" : ""}<Button${i} /></article>; }\n`,
    });
    return {
      ...page(0),
      ...page(1),
      "app/who.tsx":
        'import { currentUser } from "karst/auth";\nexport function Who() { return <span>who</span>; }\n',
      "app/main.tsx":
        (v.carrierComment ? "// The application shell.\n" : "") +
        'import { createRouter } from "@solidjs/router";\nimport { Page0 } from "./page0";\nimport { Page1 } from "./page1";\n' +
        'const Router = createRouter({ routes: [{ path: "/p0", component: Page0 }, { path: "/p1", component: Page1 }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    };
  };
  type CarrierLiveEditShape = Parameters<typeof carrierLiveEditFiles>[0];
  const CARRIER_LIVE_EDIT_OPENING: CarrierLiveEditShape = Object.freeze({
    button: "button 0",
    buttonStatement: false,
    note: "note 0",
    pageFunction: false,
    server: "",
    helper: "title ",
    carrierComment: false,
  });

  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): attempt edits keep the carrier while its key holds, equal to cold`, async () => {
      type Shape = CarrierLiveEditShape;
      const factsOf = (v: Shape) =>
        routedFacts({ ...carrierLiveEditFiles(v) }, false, "explicit", {
          client: executor,
          server: executor,
        });
      const oracle = createProjectOwnerProviderV1({ ...options });
      const coldOf = async (v: Shape) => {
        const cold = await emitted(
          oracle,
          oracle.prepare(await factsOf(v), new AbortController().signal),
        );
        if (cold.kind !== "prepared") throw new Error("carrier reuse cold preparation failed");
        return cold.owners;
      };
      let variant: Shape = CARRIER_LIVE_EDIT_OPENING;
      let beforeFacts = await factsOf(variant);
      const opening = await emitted(
        provider,
        provider.prepare(beforeFacts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("carrier reuse opening failed");
      let before: InterpretedOwners = opening.owners;
      expect(typeof clientRevisionCarrierPartitionKeyV1(before.client, "app/main.tsx")).toBe(
        "function",
      );
      const observed: (readonly [string, number, number, string, string, string])[] = [];
      for (const [label, change, edited] of [
        // JSX text of a different length: witness correspondences and action uses change.
        ["client", { button: "button AB" }, "app/button0.tsx"],
        ["client, same length", { button: "button CD" }, "app/button0.tsx"],
        ["client, longer", { button: "button CDEF" }, "app/button0.tsx"],
        ["page", { note: "note 1" }, "app/page0.tsx"],
        ["page again", { note: "note 2" }, "app/page0.tsx"],
        // Comment text above the query declaration and its use: spans move, NF does not.
        ["page banner", { banner: "banner" }, "app/page0.tsx"],
        ["page banner length", { banner: "a longer banner" }, "app/page0.tsx"],
        // Shifts: census use positions and bindings, action uses and the action emission move.
        ["page shift", { pageFunction: true }, "app/page0.tsx"],
        ["client shift", { buttonStatement: true }, "app/button0.tsx"],
        // An action root: its declaration's positions are in the kept outputs (Router actions),
        // so the safety net misses the cutoff and the artifact builds.
        ["action root shift", { actionStatement: true }, "app/action0.ts"],
        // Server references, operations, source authorities and census rows change.
        ["server body", { server: " server" }, "app/ops0.ts"],
      ] as const) {
        variant = { ...variant, ...change };
        const prospective = await factsOf(variant);
        const step = await interpretedEditV1(
          provider,
          beforeFacts,
          before,
          prospective,
          carrierLiveEditFiles(variant),
          [edited],
        );
        // Every edit takes the attempt; a carried server owner builds no artifact and is the
        // predecessor's object, and the next edit's interpreted stage stays warm.
        expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
        if (step.carried) expect(step.owners.server, label).toBe(before.server);
        if (executor === "interpreter" && label !== "client")
          expect(step.stages, label).toEqual(["service.interpreted.stage.warm"]);
        const key = clientRevisionCarrierPartitionKeyV1(step.owners.client, "app/main.tsx");
        const priorKey = clientRevisionCarrierPartitionKeyV1(before.client, "app/main.tsx");
        expect(key, label).toBeDefined();
        expect(step.partitions.retained, label).toBe(1);
        expect(step.compiled, label).not.toContain("app/main.tsx");
        // The predecessor's carrier emission stays: its key object and its leaf.
        expect(key, label).toBe(priorKey);
        expect(clientRevisionClaimPartitionV1(step.owners.client, "app/main.tsx"), label).toBe(
          clientRevisionClaimPartitionV1(before.client, "app/main.tsx"),
        );
        const cold = await coldOf(variant);
        expectInterpretedCold(step.owners, cold, label);
        await expectCarrierKeyCold(step.owners, cold, label);
        observed.push([
          label,
          step.actionCensusRederived,
          step.queryCensusRederived,
          // The first edit's basis is whatever the shared provider analyzed last.
          step.cutoff ? "cutoff" : label === "client" ? "miss" : step.cutoffMiss,
          step.carried ? "carry" : step.ownerBuilt,
          step.taken,
        ]);
        beforeFacts = prospective;
        before = step.owners;
      }
      // Census modules re-derived per edit (action, query). An island edit re-derives its own
      // action part, a page edit none. A query part re-derives for the edited module and for a
      // module whose resolved rows read it (the page importing the island, the carrier
      // importing the page). A server body edit re-derives the action parts reading the server
      // module (its action and island), and every query part: the query's version changed.
      // The last column is the row cutoff's outcome, or the first condition it missed on: a
      // function added above the query changes the page's declarations (`rows`); a statement
      // added above `useAction` moves the island's lifted handler keys (`residue`). Under ESM the
      // server emits the page's query declaration, so the page is a server contributor.
      // The last column: a cutoff hit carries the server owner (`serverOwnerBuildReasonV1`); a
      // derived analysis builds. The first edit has no basis (the opening was a complete pass).
      const page = executor === "interpreter" ? "cutoff" : "server-code";
      const pageOwner = executor === "interpreter" ? "carry" : "derived";
      // The last column: the steps after the analysis a cutoff hit took from its predecessor
      // (`nativeDataAuthorityV1`); a comment above the query moves the census positions the tree
      // joins, so it derives them.
      const pageTaken = executor === "interpreter" ? "tree,data,closure" : "-";
      expect(observed).toEqual([
        ["client", 1, 2, "miss", "derived", "-"],
        ["client, same length", 1, 2, "cutoff", "carry", "tree,data,closure"],
        ["client, longer", 1, 2, "cutoff", "carry", "tree,data,closure"],
        ["page", 0, 2, page, pageOwner, pageTaken],
        ["page again", 0, 2, page, pageOwner, pageTaken],
        ["page banner", 0, 1, page, pageOwner, "-"],
        ["page banner length", 0, 1, page, pageOwner, "-"],
        ["page shift", 0, 2, executor === "interpreter" ? "rows" : "server-code", "derived", "-"],
        ["client shift", 1, 2, "residue", "derived", "-"],
        ["action root shift", 2, 2, "kept-outputs", "derived", "-"],
        ["server body", 3, 12, "server-code", "derived", "-"],
      ]);

      // A client edit takes the attempt; two helper edits after it skip it. The skipped edits'
      // data operations are a function of the predecessor's witness and producer rows, so each
      // reuses the artifact the witness last had (the attempt's, then its own) and assembles none.
      for (const [label, change, edited] of [
        ["client before helpers", { button: "button EF" }, "app/button0.tsx"],
        ["helper", { helper: "title helper1 " }, "app/format0.ts"],
        ["helper again", { helper: "title helper2 " }, "app/format0.ts"],
      ] as const) {
        variant = { ...variant, ...change };
        const prospective = await factsOf(variant);
        const step = await interpretedEditV1(
          provider,
          beforeFacts,
          before,
          prospective,
          carrierLiveEditFiles(variant),
          [edited],
        );
        const helper = edited === "app/format0.ts";
        expect(step.analyzed, label).toBe(!helper);
        if (helper) {
          expect(step.dataOperationsAssembled, label).toBe(0);
          expect(step.owners.client.nativeSolidDataProjection, label).toBe(
            before.client.nativeSolidDataProjection,
          );
          // The interpreted transport, planned from the reused operations, passes the lane check.
          if (executor === "interpreter") expect(step.checked, label).toBe(1);
        }
        const cold = await coldOf(variant);
        expectInterpretedCold(step.owners, cold, label);
        await expectCarrierKeyCold(step.owners, cold, label);
        beforeFacts = prospective;
        before = step.owners;
      }
    }, 600_000);

  // Row cutoff near misses (interpreter, CSR): a page module holding query declarations and uses
  // edits rows only position-like values distinguish, and each edit must derive. Each step takes
  // the attempt and equals cold. A discarded successor's analysis becomes the provider's cutoff
  // basis: the next edit hits it but builds (`basis`), and the edit after carries. The last column
  // counts the row strings read from the ones the basis kept (the page's and the carrier's, which
  // reads it): kept when the edit before changed the same modules, whether this edit then hits or
  // misses, and derived again after an edit of another module. `key back` restores the rows of the
  // basis before last, so it misses only against rows kept for the last basis. A server body edit
  // and an import change miss before any row is compared.
  test("server analysis row cutoff (interpreter): near misses derive, equal to cold", async () => {
    interface Shape {
      readonly text: string;
      readonly key: string;
      readonly swap: boolean;
      readonly constant: string;
      readonly name: string;
      readonly server: string;
      readonly signal: boolean;
    }
    const files = (v: Shape): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\n' +
        `export const loadA = GET(async (key: string): Promise<string> => { "use server"; return key + "a${v.server}"; });\n` +
        'export const loadB = GET(async (key: string): Promise<string> => { "use server"; return key + "b"; });\n' +
        'export const loadK = GET(async (key: string): Promise<string> => { "use server"; return key + "k"; });\n' +
        'export const loadC = GET(async (key: string): Promise<string> => { "use server"; return key + "c"; });\n' +
        'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n',
      "app/keys.ts": `export const KEY = "${v.constant}";\n`,
      "app/action.ts":
        'import { action } from "@solidjs/router";\nimport { save } from "./ops";\n' +
        `export const act = action(save, "${v.name}");\n`,
      "app/button.tsx":
        'import { useAction } from "@solidjs/router";\nimport { act } from "./action";\n' +
        'export function Button() { const run = useAction(act); return <button onClick={() => void run("a")}>go</button>; }\n',
      "app/page.tsx":
        `import { query } from "@solidjs/router";\nimport { createMemo${v.signal ? ", createSignal" : ""} } from "solid-js";\n` +
        'import { loadA, loadB, loadC, loadK } from "./ops";\nimport { KEY } from "./keys";\nimport { Button } from "./button";\n' +
        (v.swap
          ? 'const qb = query(loadA, "a");\nconst qa = query(loadB, "b");\n'
          : 'const qa = query(loadA, "a");\nconst qb = query(loadB, "b");\n') +
        `const qk = query(loadK, "${v.key}");\nconst qc = query(loadC, KEY);\n` +
        'export function Page() { const a = createMemo(() => qa("x")); const b = createMemo(() => qb("y"));\n' +
        `  const k = createMemo(() => qk("z")); const c = createMemo(() => qc("w"));${v.signal ? " const [n] = createSignal(0);" : ""}\n` +
        `  return <section><h2>${v.text}</h2>{a()}{b()}{k()}{c()}${v.signal ? "{n()}" : ""}<Button /></section>; }\n`,
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
        'const Router = createRouter({ routes: [{ path: "/", component: Page }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (v: Shape) =>
      routedFacts({ ...files(v) }, false, "explicit", {
        client: "interpreter",
        server: "interpreter",
      });
    const oracle = createProjectOwnerProviderV1({ ...options });
    let variant: Shape = {
      text: "t0",
      key: "k",
      swap: false,
      constant: "c0",
      name: "act",
      server: "",
      signal: false,
    };
    let beforeFacts = await factsOf(variant);
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("row cutoff opening failed");
    let before: InterpretedOwners = opening.owners;
    const observed: (readonly [string, string, string, number, string])[] = [];
    for (const [label, change, edited, kept] of [
      // Seeds the basis: the opening was a complete pass.
      ["seed", { text: "t1" }, "app/page.tsx", true],
      ["text", { text: "t2" }, "app/page.tsx", true],
      ["key root", { key: "root" }, "app/page.tsx", true],
      ["key back", { key: "k" }, "app/page.tsx", true],
      // A query key spelled like an occurrence path is a key, not a position.
      ["key root.1", { key: "root.1" }, "app/page.tsx", true],
      // Which loader each declaration names lives only in the statement each declares.
      ["swap declarations", { swap: true }, "app/page.tsx", true],
      // The page reads the constant: its query key row changes, though the page did not.
      ["imported key", { constant: "c1" }, "app/keys.ts", true],
      ["action name", { name: "act2" }, "app/action.ts", true],
      // Prepared and dropped: its analysis is the next edit's basis.
      ["discarded", { text: "t3" }, "app/page.tsx", false],
      ["after discarded", { text: "t4" }, "app/page.tsx", true],
      ["carries again", { text: "t5" }, "app/page.tsx", true],
      ["server body", { server: "!" }, "app/ops.ts", true],
      ["import change", { signal: true }, "app/page.tsx", true],
      ["text after", { text: "t6" }, "app/page.tsx", true],
      ["text again", { text: "t7" }, "app/page.tsx", true],
    ] as const) {
      const next = { ...variant, ...change };
      const prospective = await factsOf(next);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(next),
        [edited],
      );
      expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
      expectInterpretedCold(step.owners, await coldOf(next), label);
      observed.push([
        label,
        step.cutoff ? "cutoff" : label === "seed" ? "miss" : step.cutoffMiss,
        step.carried ? "carry" : step.ownerBuilt,
        step.rowsKept,
        step.taken,
      ]);
      if (!kept) continue;
      variant = next;
      beforeFacts = prospective;
      before = step.owners;
    }
    // The last column: the steps after the analysis a cutoff hit took from its predecessor
    // attempt, the discarded one's included.
    const all = "tree,data,closure";
    expect(observed).toEqual([
      ["seed", "miss", "derived", 0, "-"],
      ["text", "cutoff", "carry", 0, all],
      ["key root", "rows", "derived", 2, "-"],
      ["key back", "rows", "derived", 2, "-"],
      ["key root.1", "rows", "derived", 2, "-"],
      ["swap declarations", "rows", "derived", 2, "-"],
      ["imported key", "rows", "derived", 0, "-"],
      ["action name", "kept-outputs", "derived", 0, "-"],
      ["discarded", "cutoff", "carry", 0, all],
      ["after discarded", "cutoff", "basis", 2, all],
      ["carries again", "cutoff", "carry", 2, all],
      ["server body", "server-code", "derived", 0, "-"],
      ["import change", "residue", "derived", 0, "-"],
      ["text after", "cutoff", "carry", 0, all],
      ["text again", "cutoff", "carry", 2, all],
    ]);

    // The cold oracle above shares this process's memo tables (query ids and versions,
    // correspondences, `targetAt`, program ids), so a memo key missing an input can pass it (a
    // query id keyed without its Router key does). The last warm owners must equal a cold
    // preparation in a fresh module graph. A second provider of another activation prepares the
    // same sources after this walk filled the memos, and must equal its own fresh cold preparation.
    expectFreshCold(before, await freshColdOf(variant, options.activationId), "fresh oracle");
    const activationId = hashCanonicalId("b3:", E.encode("row-cutoff-other-activation"));
    const otherProvider = createProjectOwnerProviderV1({ ...options, activationId });
    const other = await emitted(
      otherProvider,
      otherProvider.prepare(await factsOf(variant), new AbortController().signal),
    );
    if (other.kind !== "prepared") throw new Error("other activation preparation failed");
    expectFreshCold(
      other.owners,
      await freshColdOf(variant, activationId),
      "fresh oracle, other activation",
    );

    /** Serialized values only: no object of the fresh graph is compared by identity. */
    function expectFreshCold(owners: InterpretedOwners, cold: FreshCold, at: string) {
      expect(owners.client.artifactAuthorityId, at).toBe(cold.clientAuthority);
      expect(owners.server.artifact.serverRecordId, at).toBe(cold.serverRecordId);
      expect(owners.server.artifactAuthorityId, at).toBe(cold.serverAuthority);
      expect(JSON.stringify(owners.effects), at).toBe(cold.effects);
      expect(owners.nf === null ? null : admittedNfClaimOwnerV1(owners.nf.admitted)?.id, at).toBe(
        cold.claimOwner,
      );
      const witness = owners.client.nativeSolidDataProjection;
      expect(JSON.stringify(witness?.census), at).toBe(cold.census);
      expect(witness?.canonicalProjectCorrespondence, at).toBe(cold.canonical);
      expect(witness?.compileProjectCorrespondence, at).toBe(cold.compile);
    }

    interface FreshCold {
      readonly clientAuthority: string;
      readonly serverRecordId: string | undefined;
      readonly serverAuthority: string;
      readonly effects: string;
      readonly claimOwner: string | null | undefined;
      readonly census: string;
      readonly canonical: string | undefined;
      readonly compile: string | undefined;
    }

    /** `v` prepared cold by fresh instances of the modules: none of this process's memos. */
    async function freshColdOf(v: Shape, activation: string): Promise<FreshCold> {
      vi.resetModules();
      const preparer = await import("../src/project-revision-preparer.js");
      const ownerProvider = await import("../src/project-owner-provider.js");
      const interpreter = await import("@karst/nf-interpreter");
      const facts = (
        await preparer.deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: Object.freeze({
              revision: 1 as const,
              files: Object.freeze(
                Object.entries(files(v)).map(([path, text]) =>
                  Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
                ),
              ),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(
              false,
              false,
              true,
              { directory: "app/routes", pages: "explicit" },
              { client: "interpreter", server: "interpreter" },
            ),
          },
          new AbortController().signal,
        )
      ).facts;
      const fresh = ownerProvider.createProjectOwnerProviderV1({
        ...options,
        activationId: activation,
      });
      const attempt = await fresh.prepare(facts, new AbortController().signal);
      if (attempt.kind !== "prepared") throw new Error("fresh cold preparation failed");
      const cold = await fresh.emit(
        attempt.prepared.facts,
        attempt.prepared,
        new AbortController().signal,
      );
      if (cold.kind !== "prepared") throw new Error("fresh cold emission failed");
      const owners = cold.owners as InterpretedOwners;
      const witness = owners.client.nativeSolidDataProjection;
      return {
        clientAuthority: owners.client.artifactAuthorityId,
        serverRecordId: owners.server.artifact.serverRecordId,
        serverAuthority: owners.server.artifactAuthorityId,
        effects: JSON.stringify(owners.effects),
        claimOwner:
          owners.nf === null ? null : interpreter.admittedNfClaimOwnerV1(owners.nf.admitted)?.id,
        census: JSON.stringify(witness?.census),
        canonical: witness?.canonicalProjectCorrespondence,
        compile: witness?.compileProjectCorrespondence,
      };
    }

    async function coldOf(v: Shape) {
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(v), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("row cutoff cold preparation failed");
      return cold.owners;
    }
  }, 600_000);

  // A module imports `{ Gone }` from one that does not export it yet (refused: KST_UNRESOLVED_IMPORT),
  // then the target gains `Gone`; neither module holds server code. The successor of the accepted
  // revision before the import equals cold. A prepared basis holds no unresolved import (the
  // executable projection refuses one), so the importer's changed residue misses before any row is
  // compared.
  test("server analysis row cutoff (interpreter): an import its target gains equals cold", async () => {
    const files = (
      gone: "absent" | "imported" | "exported",
      text = "w0",
    ): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\n' +
        'export const loadA = GET(async (key: string): Promise<string> => { "use server"; return key + "a"; });\n',
      "app/widget.tsx":
        "export function Widget() { return <p>w</p>; }\n" +
        (gone === "exported" ? 'export function Gone() { return "g"; }\n' : ""),
      "app/view.tsx":
        (gone === "absent"
          ? 'import { Widget } from "./widget";\n'
          : 'import { Widget, Gone } from "./widget";\n') +
        `export function View() { return <div${gone === "absent" ? "" : " onClick={() => Gone()}"}><Widget /></div>; }\n`,
      "app/page.tsx":
        'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n' +
        'import { loadA } from "./ops";\nimport { View } from "./view";\n' +
        'const qa = query(loadA, "a");\n' +
        `export function Page() { const a = createMemo(() => qa("x")); return <section><h2>${text}</h2>{a()}<View /></section>; }\n`,
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
        'const Router = createRouter({ routes: [{ path: "/", component: Page }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (gone: Parameters<typeof files>[0], text?: string) =>
      routedFacts({ ...files(gone, text) }, false, "explicit", {
        client: "interpreter",
        server: "interpreter",
      });
    const oracle = createProjectOwnerProviderV1({ ...options });
    const coldOf = async (gone: Parameters<typeof files>[0], text: string) => {
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(gone, text), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("gained import cold preparation failed");
      return cold.owners as InterpretedOwners;
    };
    const beforeFacts = await factsOf("absent");
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("gained import opening failed");
    let beforeOwners = opening.owners as InterpretedOwners;
    let before = beforeFacts;
    const observed: (readonly string[])[] = [];
    const edit = async (label: string, gone: "absent" | "exported", text: string) => {
      const prospective = await factsOf(gone, text);
      const step = await interpretedEditV1(
        provider,
        before,
        beforeOwners,
        prospective,
        files(gone, text),
        gone === "absent" ? ["app/page.tsx"] : ["app/view.tsx", "app/widget.tsx"],
      );
      expectInterpretedCold(step.owners, await coldOf(gone, text), label);
      observed.push([label, step.cutoff ? "cutoff" : step.cutoffMiss]);
      before = prospective;
      beforeOwners = step.owners;
    };
    // The opening was a complete pass: the first edit seeds the basis, the second hits it.
    await edit("seed", "absent", "w1");
    await edit("text", "absent", "w2");
    // The revision between is refused: the gate reads this diagnostic and prepares no owner.
    expect((await factsOf("imported", "w2")).diagnostics.map((row) => row.code)).toContain(
      "KST_UNRESOLVED_IMPORT",
    );
    await edit("gained", "exported", "w2");
    expect(observed.slice(1)).toEqual([
      ["text", "cutoff"],
      ["gained", "residue"],
    ]);
  }, 600_000);

  // After a server-analysis cutoff hit, the attempt takes its predecessor's Router tree, data
  // operations and construction closure where their inputs are equal (`nativeDataAuthorityV1`,
  // `nativeRouterConstructionClosureV1`), and each step equals cold (the Vitest lanes derive every
  // taken step beside it, `KARST_REUSE_ASSERT`). The last column names the steps taken. JSX text,
  // a client body edit of either length and an argument inside the action use's owner take all
  // three. A comment above the query moves census positions the tree joins, and a statement above
  // a query-free route component moves the owner the tree read: both derive the tree and the data
  // operations, and the closure, which takes only its own tree, derives too. The Router's `base`
  // names a declaration of `config.ts`, which the closure reads: editing it derives the closure
  // alone. A query key, an action name, a dropped action call and an added action use site miss
  // the cutoff and derive everything; the edit after a miss takes all again.
  test("server attempt (interpreter): a cutoff hit takes the tree, data operations and closure where their inputs hold, equal to cold", async () => {
    interface Shape {
      readonly text: string;
      readonly button: string;
      readonly argument: string;
      readonly banner: boolean;
      readonly plainShift: boolean;
      readonly badgeShift: boolean;
      readonly base: string;
      readonly key: string;
      readonly name: string;
      readonly call: boolean;
      readonly secondUse: boolean;
    }
    const files = (v: Shape): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\n' +
        'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
        'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n',
      "app/config.ts": `export const BASE = "${v.base}";\n`,
      "app/action.ts":
        'import { action } from "@solidjs/router";\nimport { save } from "./ops";\n' +
        `export const act = action(save, "${v.name}");\n`,
      "app/button.tsx":
        'import { useAction } from "@solidjs/router";\nimport { act } from "./action";\n' +
        `export function Button() { const run = useAction(act);${v.secondUse ? " const again = useAction(act);" : ""}\n` +
        `  return <button onClick={() => { ${v.call ? `void run("${v.argument}");` : ""}${v.secondUse ? ' void again("b");' : ""} }}>{"${v.button}"}</button>; }\n`,
      "app/page.tsx":
        'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n' +
        'import { load } from "./ops";\nimport { Button } from "./button";\nimport { Badge } from "./badge";\n' +
        (v.banner ? "// The page's query.\n" : "") +
        `const q = query(load, "${v.key}");\n` +
        'export function Page() { const value = createMemo(() => q("k"));\n' +
        `  return <section><h2>${v.text}</h2>{value()}<Badge /><Button /></section>; }\n`,
      "app/badge.tsx":
        'import { useAction } from "@solidjs/router";\nimport { act } from "./action";\n' +
        (v.badgeShift ? "void 0;\n" : "") +
        'export function Badge() { const run = useAction(act); return <b>{run ? "badge" : ""}</b>; }\n',
      "app/plain.tsx":
        (v.plainShift ? "void 0;\n" : "") + "export function Plain() { return <p>plain</p>; }\n",
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { BASE } from "./config";\n' +
        'import { Page } from "./page";\nimport { Plain } from "./plain";\n' +
        'const Router = createRouter({ base: BASE, routes: [{ path: "/", component: Page }, { path: "/plain", component: Plain }] });\n' +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (v: Shape) =>
      routedFacts({ ...files(v) }, false, "explicit", {
        client: "interpreter",
        server: "interpreter",
      });
    const oracle = createProjectOwnerProviderV1({ ...options });
    const coldOf = async (v: Shape) => {
      const cold = await emitted(
        oracle,
        oracle.prepare(await factsOf(v), new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("authority carry cold preparation failed");
      return cold.owners;
    };
    let variant: Shape = {
      text: "t0",
      button: "go",
      argument: "a",
      banner: false,
      plainShift: false,
      badgeShift: false,
      base: "/",
      key: "q",
      name: "act",
      call: true,
      secondUse: false,
    };
    let beforeFacts = await factsOf(variant);
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("authority carry opening failed");
    let before: InterpretedOwners = opening.owners;
    const observed: (readonly [string, string, string])[] = [];
    for (const [label, change, edited] of [
      // Seeds the basis: the opening was a complete pass.
      ["seed", { text: "t1" }, "app/page.tsx"],
      ["jsx text", { text: "t2" }, "app/page.tsx"],
      ["client, same length", { button: "on" }, "app/button.tsx"],
      ["client, longer", { button: "on and off" }, "app/button.tsx"],
      ["action owner body", { argument: "abc" }, "app/button.tsx"],
      ["comment above query", { banner: true }, "app/page.tsx"],
      ["route component shift", { plainShift: true }, "app/plain.tsx"],
      ["rendered component shift", { badgeShift: true }, "app/badge.tsx"],
      ["closure read", { base: "/app" }, "app/config.ts"],
      ["query key", { key: "q2" }, "app/page.tsx"],
      ["action contract", { name: "act2" }, "app/action.ts"],
      ["dropped server-function use", { call: false }, "app/button.tsx"],
      ["added action use site", { secondUse: true }, "app/button.tsx"],
      ["text after", { text: "t3" }, "app/page.tsx"],
    ] as const) {
      variant = { ...variant, ...change };
      const prospective = await factsOf(variant);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(variant),
        [edited],
      );
      expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
      expectInterpretedCold(step.owners, await coldOf(variant), label);
      observed.push([
        label,
        step.cutoff ? "cutoff" : label === "seed" ? "miss" : step.cutoffMiss,
        step.taken,
      ]);
      beforeFacts = prospective;
      before = step.owners;
    }
    expect(observed).toEqual([
      ["seed", "miss", "-"],
      ["jsx text", "cutoff", "tree,data,closure"],
      ["client, same length", "cutoff", "tree,data,closure"],
      ["client, longer", "cutoff", "tree,data,closure"],
      ["action owner body", "cutoff", "tree,data,closure"],
      ["comment above query", "cutoff", "-"],
      ["route component shift", "cutoff", "-"],
      ["rendered component shift", "cutoff", "-"],
      ["closure read", "cutoff", "tree,data"],
      ["query key", "rows", "-"],
      ["action contract", "kept-outputs", "-"],
      ["dropped server-function use", "rows", "-"],
      ["added action use site", "residue", "-"],
      ["text after", "cutoff", "tree,data,closure"],
    ]);
  }, 600_000);

  // Misses and near misses. The carrier is the entry and owns the Router table; its second route
  // component comes through a re-export. Each edit below takes the server attempt and equals cold.
  // An edit that changes a row the carrier's key reads compiles the carrier; `native` is the hash
  // of `claimPartitionNativeInputsV1`, `rows` of the other keyed rows. An edit that changes only
  // rows the carrier's lane checks (another module's reads, the publication's per-release roster,
  // another module's action) keeps it.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): an edit that changes a keyed input compiles the carrier, equal to cold`, async () => {
      interface Shape {
        readonly note: string;
        readonly swap: boolean;
        readonly cReads: boolean;
        readonly islandAction: boolean;
        readonly entity: boolean;
        readonly esm: boolean;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
          'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n',
        "app/data.ts":
          'import { action, query } from "@solidjs/router";\nimport { load, save } from "./ops";\n' +
          'export const q = query(load, "q");\nexport const add = action(save, "add");\n',
        "app/island.tsx": v.islandAction
          ? 'import { useAction } from "@solidjs/router";\nimport { add } from "./data";\n' +
            'export function Island() { const run = useAction(add); return <button onClick={() => void run("x")}>island</button>; }\n'
          : "export function Island() { return <button>island</button>; }\n",
        "app/page-a.tsx":
          'import { createMemo } from "solid-js";\nimport { q } from "./data";\nimport { Island } from "./island";\n' +
          `export function PageA() { const value = createMemo(() => q("a")); return <article><p>${v.note}</p><p>{value()}</p><Island /></article>; }\n`,
        "app/page-b.tsx": "export function Second() { return <p>b</p>; }\n",
        // The query import stays, so a starting read changes no import.
        "app/page-c.tsx":
          'import { createMemo } from "solid-js";\nimport { q } from "./data";\n' +
          `export function Second() { const value = createMemo(() => ${v.cReads ? 'q("c")' : '"c"'}); return <p>c{value()}</p>; }\n`,
        "app/pages.ts": `export { Second } from "./${v.swap ? "page-c" : "page-b"}";\n`,
        ...(v.entity
          ? {
              "app/model.ts":
                'import { collection } from "karst/db";\n' +
                'export const Task = collection("task", { title: { type: "text" } });\n',
            }
          : {}),
        "app/main.tsx":
          (v.esm ? '"use esm";\n' : "") +
          'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { Second } from "./pages";\n' +
          'const Router = createRouter({ routes: [{ path: "/a", component: PageA }, { path: "/b", component: Second }] });\n' +
          "export default function Main() { return <main><Router>{(props) => props.children}</Router></main>; }\n",
      });
      const factsOf = (v: Shape) =>
        routedFacts({ ...files(v) }, false, "explicit", { client: executor, server: executor });
      const oracle = createProjectOwnerProviderV1({ ...options });
      const coldOf = async (v: Shape) => {
        const cold = await emitted(
          oracle,
          oracle.prepare(await factsOf(v), new AbortController().signal),
        );
        if (cold.kind !== "prepared") throw new Error("carrier miss cold preparation failed");
        return cold.owners;
      };
      let variant: Shape = {
        note: "note 0",
        swap: false,
        cReads: false,
        islandAction: false,
        entity: false,
        esm: false,
      };
      let beforeFacts = await factsOf(variant);
      const opening = await emitted(
        provider,
        provider.prepare(beforeFacts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("carrier miss opening failed");
      let before: InterpretedOwners = opening.owners;
      type Expected = "retained" | Readonly<{ native: boolean; rows: boolean }>;
      const steps: readonly (readonly [string, Partial<Shape>, string, Expected])[] = [
        ["after the opening", { note: "note 1" }, "app/page-a.tsx", "retained"],
        ["hit", { note: "note 2" }, "app/page-a.tsx", "retained"],
        // A route component swapped through the re-export the carrier imports: its resolved
        // import's target slot and the tree's component column change.
        ["target slot", { swap: true }, "app/pages.ts", { native: true, rows: true }],
        // The swapped-in route component starts reading a query: the tree's reads, the project's
        // active-key delivery and the single-flight roster gain a row. The carrier prints none of
        // them (it reads no query; the publication names its Router slot only).
        ["publication", { cReads: true }, "app/page-c.tsx", "retained"],
        // A route component's island gains a Router action: the managed action rows of another
        // module.
        ["action", { islandAction: true }, "app/island.tsx", "retained"],
        // An added entity: the admitted entity names.
        ["entity", { entity: true }, "app/model.ts", { native: false, rows: true }],
        // The carrier's own `"use esm"`: its source and NF, and its interpreted slots. A changed
        // source is compiled whatever the key; the emission stores the new key.
        ["esm", { esm: true }, "app/main.tsx", { native: true, rows: true }],
        ["after esm", { note: "note 3" }, "app/page-a.tsx", "retained"],
      ];
      for (const [label, change, edited, expected] of steps) {
        variant = { ...variant, ...change };
        const prospective = await factsOf(variant);
        const result = await interpretedEditV1(
          provider,
          beforeFacts,
          before,
          prospective,
          files(variant),
          [edited],
        );
        const prior = clientRevisionCarrierPartitionKeyV1(before.client, "app/main.tsx");
        const key = clientRevisionCarrierPartitionKeyV1(result.owners.client, "app/main.tsx");
        expect([result.analyzed, result.built], label).toEqual([true, !result.carried]);
        expect(key, label).toBeDefined();
        if (expected === "retained") {
          expect(result.partitions.retained, label).toBe(1);
          expect(key, label).toBe(prior);
        } else {
          expect(result.partitions.retained, label).toBeUndefined();
          expect(result.compiled, label).toContain("app/main.tsx");
          if (typeof key === "function" || typeof prior === "function") throw new Error(label);
          expect(key!.native !== prior!.native, `${label}: native`).toBe(expected.native);
          expect(key!.rows !== prior!.rows, `${label}: rows`).toBe(expected.rows);
        }
        const cold = await coldOf(variant);
        expectInterpretedCold(result.owners, cold, label);
        await expectCarrierKeyCold(result.owners, cold, label);
        beforeFacts = prospective;
        before = result.owners;
      }
    }, 600_000);

  // A restart recovery, a complete pass from the restored analysis, keys its carrier on first read
  // as the opening does: the attempt edits after it keep the carrier, equal to cold.
  test("carrier partition reuse: after a restart recovery the first attempt edit keeps the carrier", async () => {
    type Shape = CarrierLiveEditShape;
    const factsOf = (v: Shape) =>
      routedFacts({ ...carrierLiveEditFiles(v) }, false, "explicit", {
        client: "interpreter",
        server: "interpreter",
      });
    const signal = new AbortController().signal;
    let beforeFacts = await factsOf(CARRIER_LIVE_EDIT_OPENING);
    const recovered = await emitted(
      provider,
      provider.prepareAccepted(
        beforeFacts,
        Object.freeze({
          sessionId: "carrier-recovery",
          walEpoch: "carrier-recovery-v1",
          seq: 0,
          projectId: beforeFacts.normalized.revision.normalizedProjectRevisionId,
        }),
        signal,
      ),
    );
    if (recovered.kind !== "prepared") throw new Error("carrier recovery failed");
    let before: InterpretedOwners = recovered.owners;
    expect(typeof clientRevisionCarrierPartitionKeyV1(before.client, "app/main.tsx")).toBe(
      "function",
    );
    const oracle = createProjectOwnerProviderV1({ ...options });
    for (const [label, variant] of [
      ["after recovery", { ...CARRIER_LIVE_EDIT_OPENING, button: "button AB" }],
      ["next", { ...CARRIER_LIVE_EDIT_OPENING, button: "button CD" }],
    ] as const) {
      const prospective = await factsOf(variant);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        carrierLiveEditFiles(variant),
        ["app/button0.tsx"],
      );
      expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
      expect(step.partitions.retained, label).toBe(1);
      expect(step.compiled, label).not.toContain("app/main.tsx");
      const cold = await emitted(oracle, oracle.prepare(prospective, signal));
      if (cold.kind !== "prepared") throw new Error("carrier recovery cold preparation failed");
      expectInterpretedCold(step.owners, cold.owners, label);
      beforeFacts = prospective;
      before = step.owners;
    }
  }, 600_000);

  // A carrier walk (CSR): an opening, then edits whose expected carrier outcome is one of
  // - `retained`: the attempt ran and the stored key held; the key object and leaf stay. After a
  //   complete pass (the opening included) the key is the one that pass derives on first read;
  // - `{ native, rows }`: the attempt ran and the key changed in the named hashes; compiled;
  // - `removed`: the attempt ran and the carrier has no compiled partition, so no key;
  // - `skip`: the edit skipped the attempt and the stored key object survives;
  // - `complete`: a complete pass; its key is not derived until an attempt edit reads it.
  // An addressed pass never compiles the carrier without the attempt: an edit of the carrier, or
  // an unchanged importer whose key changed, is the server's carrier path
  // (`globalOwnerRebuildRequiredV1`).
  // Every step equals cold, and with `sourceMaps` the compiled modules' source-map bindings and the
  // published maps equal cold's.
  type CarrierStepExpectedV1 =
    | "retained"
    | "removed"
    | "skip"
    | "complete"
    | Readonly<{ native: boolean; rows: boolean }>;
  async function carrierFactsV1(
    files: Readonly<Record<string, string>>,
    executor: "interpreter" | "esm",
    pages: "explicit" | "files",
    sourceMaps: boolean,
  ): Promise<ColdFactSnapshot> {
    const base = context(
      false,
      false,
      true,
      { directory: "app/routes", pages },
      { client: executor, server: executor },
    );
    const { id: _id, ...rest } = base;
    const derivationContext = sourceMaps
      ? resolvedDerivationContextV1({
          ...rest,
          admissionConfiguration: { ...base.admissionConfiguration, authoredSourceMaps: true },
        })
      : base;
    return (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: Object.freeze({
            revision: 1 as const,
            files: Object.freeze(
              Object.entries(files).map(([path, text]) =>
                Object.freeze({ path, kind: "module" as const, bytes: E.encode(text) }),
              ),
            ),
          }),
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
        },
        new AbortController().signal,
      )
    ).facts;
  }
  /**
   * The owner's source-map bindings of every module with a compiled client partition, read
   * through a source-map update for `via`, a module with no client origins, so no binding is
   * rebound. An absent warnings list reads as empty (a rebound binding always carries one).
   *
   * Only a compiled module's map reads a binding: interpreter source maps do not exist
   * (client-delivery.md, Limits). A complete compile binds the origins of every declaration of
   * its lane input, interpreted ones included; an interpreted edit builds no lane input, so warm
   * drops the edited interpreted modules' bindings, which no published map reads.
   */
  function compiledSourceOriginsV1(
    owners: InterpretedOwners,
    facts: ColdFactSnapshot,
    via: string,
  ) {
    const file = retainedCurrentOwnerFactsV1(facts, via)?.normalizedFile;
    if (file === undefined || file === null) throw new Error(`no normalized file for ${via}`);
    const origins = clientRevisionSourceMapUpdateV1(owners.client, file).sourceOrigins;
    return Object.fromEntries(
      [...origins]
        .filter(
          ([, origin]) =>
            clientRevisionPartitionAuthorityV1(owners.client, origin.source.path) !== undefined,
        )
        .map(([slot, origin]) => [slot, { ...origin, warnings: origin.warnings ?? [] }]),
    );
  }
  /** Each published module's source map, debug artifacts and source-map warnings. */
  async function publishedSourceMapsV1(owners: InterpretedOwners) {
    const publication = await materializeClientRevisionPublicationOwnerV1(owners.client);
    const maps = (module: (typeof publication)["cold"]) =>
      module === undefined
        ? null
        : {
            url: module.url,
            map: hashCanonicalId("b3:", module.map),
            debug: (module.debugArtifacts ?? []).map((artifact) => [artifact.url, artifact.hash]),
            warnings: module.sourceMapWarnings ?? [],
          };
    return {
      cold: maps(publication.cold),
      warnings: publication.sourceMapWarnings ?? [],
      deltas: [...publication.deltas].map(([slot, module]) => [slot, maps(module)]),
      islands: (publication.uiBrowserModules ?? []).map(maps),
    };
  }
  async function carrierWalkV1<V extends object>(input: {
    readonly name: string;
    readonly executor: "interpreter" | "esm";
    readonly files: (v: V) => Readonly<Record<string, string>>;
    readonly opening: V;
    readonly steps: readonly (readonly [
      string,
      Partial<V>,
      readonly string[],
      CarrierStepExpectedV1,
    ])[];
    readonly pages?: "explicit" | "files";
    /** Compare source maps with cold; bindings are read through this module (no client origins). */
    readonly sourceMaps?: string;
    readonly carrier?: string;
  }) {
    const carrier = input.carrier ?? "app/main.tsx";
    const factsOf = (v: V) =>
      carrierFactsV1(
        input.files(v),
        input.executor,
        input.pages ?? "explicit",
        input.sourceMaps !== undefined,
      );
    const oracle = createProjectOwnerProviderV1({ ...options });
    let variant = input.opening;
    let beforeFacts = await factsOf(variant);
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error(`${input.name} opening ${opening.kind}`);
    let before: InterpretedOwners = opening.owners;
    // The opening's key is derived on first read; a carrier with no compiled partition has none.
    expect(typeof clientRevisionCarrierPartitionKeyV1(before.client, carrier), input.name).toBe(
      input.steps[0]?.[3] === "removed" ? "undefined" : "function",
    );
    for (const [step, change, edited, expected] of input.steps) {
      const label = `${input.name} (${input.executor}) ${step}`;
      variant = { ...variant, ...change };
      const prospective = await factsOf(variant);
      const result = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        input.files(variant),
        edited,
      );
      const prior = clientRevisionCarrierPartitionKeyV1(before.client, carrier);
      const key = clientRevisionCarrierPartitionKeyV1(result.owners.client, carrier);
      if (expected !== "complete") {
        const attempt = expected !== "skip";
        expect([result.analyzed, result.built], label).toEqual([
          attempt,
          attempt && !result.carried,
        ]);
      }
      if (expected === "retained") {
        expect(result.partitions.retained, label).toBe(1);
        expect(result.compiled, label).not.toContain(carrier);
        expect(key, label).toBeDefined();
        expect(key, label).toBe(prior);
        expect(clientRevisionClaimPartitionV1(result.owners.client, carrier), label).toBe(
          clientRevisionClaimPartitionV1(before.client, carrier),
        );
      } else if (expected === "removed") {
        expect(result.partitions.retained, label).toBeUndefined();
        expect(result.partitions.interpreted, label).toBeGreaterThan(0);
        expect([prior, key], label).toEqual([undefined, undefined]);
      } else if (expected === "skip") {
        expect(result.partitions.retained, label).toBeUndefined();
        expect(key, label).toBeDefined();
        expect(key, label).toBe(prior);
      } else if (expected === "complete") {
        // The walks' complete pass (an installed membership change) is a global rebuild, as a
        // streamed CRUD call's first prefix is.
        expect(result.complete, label).toBe("global-rebuild");
        expect(result.partitions, label).toEqual({});
        expect(prior, label).toBeDefined();
        expect(typeof key, label).toBe("function");
      } else {
        expect(result.partitions.retained, label).toBeUndefined();
        expect(result.compiled, label).toContain(carrier);
        expect(prior, label).toBeDefined();
        expect(key, label).toBeDefined();
        if (typeof key === "function" || typeof prior === "function") throw new Error(label);
        expect(key!.native !== prior!.native, `${label}: native`).toBe(expected.native);
        expect(key!.rows !== prior!.rows, `${label}: rows`).toBe(expected.rows);
      }
      const cold = await emitted(oracle, oracle.prepare(prospective, new AbortController().signal));
      if (cold.kind !== "prepared") throw new Error(`${label} cold ${cold.kind}`);
      expectInterpretedCold(result.owners, cold.owners, label);
      await expectCarrierKeyCold(result.owners, cold.owners, label, carrier);
      if (input.sourceMaps !== undefined) {
        const warmOrigins = compiledSourceOriginsV1(result.owners, prospective, input.sourceMaps);
        expect(
          Object.values(warmOrigins).some(
            (origin) => origin.source.path === carrier && origin.spans.length > 0,
          ),
          `${label}: the carrier has mapped spans`,
        ).toBe(true);
        expect(warmOrigins, `${label}: the compiled modules' source-map bindings`).toEqual(
          compiledSourceOriginsV1(cold.owners, prospective, input.sourceMaps),
        );
        const warmMaps = await publishedSourceMapsV1(result.owners);
        expect(warmMaps.cold?.debug.length, `${label}: published debug artifacts`).toBeGreaterThan(
          0,
        );
        expect(warmMaps, `${label}: the published source maps`).toEqual(
          await publishedSourceMapsV1(cold.owners),
        );
      }
      beforeFacts = prospective;
      before = result.owners;
    }
  }

  // The stored key outlives an edit that skips the server attempt (a client-only helper) and a
  // carrier comment edit, which changes the carrier's source but not its NF; the next attempt
  // edit keeps the carrier, and the source maps equal cold's. The opening's key, not yet derived,
  // is carried the same way.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): the key outlives edits that skip the server attempt`, async () => {
      await carrierWalkV1({
        name: "skips",
        executor,
        files: carrierLiveEditFiles,
        opening: CARRIER_LIVE_EDIT_OPENING,
        sourceMaps: "app/ops0.ts",
        steps: [
          ["helper first", { helper: "head " }, ["app/format0.ts"], "skip"],
          ["client", { button: "button AB" }, ["app/button0.tsx"], "retained"],
          ["helper", { helper: "tail " }, ["app/format0.ts"], "skip"],
          ["client again", { button: "button CD" }, ["app/button0.tsx"], "retained"],
          // The attempt runs (the carrier is a module the witness read); its source changed, so
          // it is compiled under an equal key, and its bindings move with the comment.
          [
            "carrier comment",
            { carrierComment: true },
            ["app/main.tsx"],
            { native: false, rows: false },
          ],
          ["page", { note: "note 1" }, ["app/page0.tsx"], "retained"],
        ],
      });
    }, 600_000);

  // The route table lives outside the entry: the carrier (the entry) renders the Router imported
  // from `routes.tsx`. Under ESM the carrier compiles the Router's tree: adding or removing a
  // route preload changes the tree's routes (`preloadSiteId`) and misses on `native`; other edits
  // keep it. Under the interpreter every declaration of the carrier is interpreted and the Router
  // initializer is `routes.tsx`'s, so the carrier has no compiled partition on any attempt edit
  // and stores no key.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): a preload in a route table outside the carrier`, async () => {
      interface Shape {
        readonly note: string;
        readonly preload: boolean;
        readonly server: string;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
          `export const count = GET(async (n: number): Promise<number> => { "use server"; return n + 1${v.server}; });\n`,
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load, count } from "./ops";\n' +
          'export const q = query(load, "q");\nexport const q2 = query(count, "q2");\n',
        "app/page-a.tsx":
          'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
          `export function PageA() { const a = createAsync(() => q("x")); return <p>${v.note}{a()}</p>; }\n`,
        "app/home.tsx": "export function Home() { return <main>app</main>; }\n",
        "app/routes.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { Home } from "./home";\nimport { q } from "./data";\n' +
          `export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/a", ${v.preload ? 'preload: () => q("x"), ' : ""}component: PageA }] });\n`,
        "app/main.tsx":
          'import { Router } from "./routes";\nexport default function App() { return <Router>{(props) => props.children}</Router>; }\n',
      });
      const esm = executor === "esm";
      const miss = { native: true, rows: false } as const;
      await carrierWalkV1<Shape>({
        name: "outside",
        executor,
        files,
        opening: { note: "n0", preload: false, server: "" },
        steps: [
          ["first", { note: "n1" }, ["app/page-a.tsx"], esm ? "retained" : "removed"],
          ["hit", { note: "n2" }, ["app/page-a.tsx"], esm ? "retained" : "removed"],
          ["preload added", { preload: true }, ["app/routes.tsx"], esm ? miss : "removed"],
          ["hit again", { note: "n3" }, ["app/page-a.tsx"], esm ? "retained" : "removed"],
          ["server body", { server: " + 0" }, ["app/ops.ts"], esm ? "retained" : "removed"],
          ["preload removed", { preload: false }, ["app/routes.tsx"], esm ? miss : "removed"],
          ["hit last", { note: "n4" }, ["app/page-a.tsx"], esm ? "retained" : "removed"],
        ],
      });
    }, 600_000);

  // The carrier reads a query itself. Another module's position shift keeps it; a server body
  // edit changes the carrier's read plan (`queryVersion`) and misses on `native`.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): a carrier that reads a query`, async () => {
      interface Shape {
        readonly note: string;
        readonly shift: boolean;
        readonly server: string;
        readonly installed: boolean;
        readonly carrierComment: boolean;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\n' +
          `export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!${v.server}"; });\n`,
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const q = query(load, "q");\n',
        "app/page-a.tsx":
          'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
          (v.installed ? 'import { Button } from "@kobalte/core";\nvoid Button;\n' : "") +
          (v.shift ? "function pad(t: string): string { return t; }\n" : "") +
          `export function PageA() { const a = createAsync(() => q("x")); return <p>${v.note}{a()}</p>; }\n`,
        "app/main.tsx":
          'import { createRouter, createAsync } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { q } from "./data";\n' +
          'const Router = createRouter({ routes: [{ path: "/a", component: PageA }] });\n' +
          (v.carrierComment ? "// the carrier's read moves down a line\n" : "") +
          'export default function Main() { const top = createAsync(() => q("top")); return <main>{top()}<Router>{(props) => props.children}</Router></main>; }\n',
      });
      await carrierWalkV1<Shape>({
        name: "reads",
        executor,
        files,
        opening: { note: "n0", shift: false, server: "", installed: false, carrierComment: false },
        sourceMaps: "app/ops.ts",
        steps: [
          ["first", { note: "n1" }, ["app/page-a.tsx"], "retained"],
          ["hit", { note: "n2" }, ["app/page-a.tsx"], "retained"],
          ["page shift", { shift: true }, ["app/page-a.tsx"], "retained"],
          ["server body", { server: "?" }, ["app/ops.ts"], { native: true, rows: false }],
          ["hit again", { note: "n3" }, ["app/page-a.tsx"], "retained"],
          // A comment moves the carrier's own read: its read plan's positions change and `native`
          // misses (this walk rebuilds the data operations artifact on every attempt).
          [
            "carrier comment",
            { carrierComment: true },
            ["app/main.tsx"],
            { native: true, rows: false },
          ],
          ["after comment", { note: "n3b" }, ["app/page-a.tsx"], "retained"],
          // A newly installed package grows the library roster by change: the carrier binds root
          // URLs, not the link, so it keeps its partition and key.
          ["installed", { installed: true }, ["app/page-a.tsx"], "retained"],
          ["after installed", { note: "n4" }, ["app/page-a.tsx"], "retained"],
          ["hit last", { note: "n5" }, ["app/page-a.tsx"], "retained"],
        ],
      });
      // The first attempt edit after the opening changes the key: the carrier is compiled against
      // the key the complete pass derives; the installed package keeps it.
      await carrierWalkV1<Shape>({
        name: "reads, miss first",
        executor,
        files,
        opening: { note: "n0", shift: false, server: "", installed: false, carrierComment: false },
        steps: [
          ["server body", { server: "?" }, ["app/ops.ts"], { native: true, rows: false }],
          ["installed", { installed: true }, ["app/page-a.tsx"], "retained"],
          ["server again", { server: "!" }, ["app/ops.ts"], { native: true, rows: false }],
          ["hit", { note: "n1" }, ["app/page-a.tsx"], "retained"],
        ],
      });
    }, 600_000);

  // A JSX component the carrier renders, swapped through a re-export: the carrier's resolved
  // import target and its plan input change (both hashes).
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): a JSX component swapped through a re-export`, async () => {
      interface Shape {
        readonly note: string;
        readonly swap: boolean;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const q = query(load, "q");\n',
        "app/page-a.tsx":
          'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
          `export function PageA() { const a = createAsync(() => q("x")); return <p>${v.note}{a()}</p>; }\n`,
        "app/shell-a.tsx":
          "export function Shell(props: { children?: unknown }) { return <section>{props.children as never}</section>; }\n",
        "app/shell-b.tsx":
          "export function Shell(props: { children?: unknown }) { return <aside>{props.children as never}</aside>; }\n",
        "app/layout.ts": `export { Shell } from "./${v.swap ? "shell-b" : "shell-a"}";\n`,
        "app/main.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { Shell } from "./layout";\n' +
          'const Router = createRouter({ routes: [{ path: "/a", component: PageA }] });\n' +
          "export default function Main() { return <Shell><Router>{(props) => props.children}</Router></Shell>; }\n",
      });
      await carrierWalkV1<Shape>({
        name: "jsx swap",
        executor,
        files,
        opening: { note: "n0", swap: false },
        steps: [
          ["first", { note: "n1" }, ["app/page-a.tsx"], "retained"],
          ["hit", { note: "n2" }, ["app/page-a.tsx"], "retained"],
          ["swap", { swap: true }, ["app/layout.ts"], { native: true, rows: true }],
          ["hit again", { note: "n3" }, ["app/page-a.tsx"], "retained"],
        ],
      });
    }, 600_000);

  // File routes: the entry renders the Router whose routes are the page files; a page's edits
  // and a server body edit keep the carrier.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): file routes`, async () => {
      interface Shape {
        readonly note: string;
        readonly server: string;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\n' +
          `export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!${v.server}"; });\n`,
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const q = query(load, "q");\n',
        "app/main.tsx":
          'import { Router } from "./router";\nexport function App() { return <main><Router /></main>; }\n',
        "app/router.ts":
          'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
          'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
        "app/routes/index.tsx": "export default function Home() { return <h1>home</h1>; }\n",
        "app/routes/about.tsx":
          'import { createAsync } from "@solidjs/router";\nimport { q } from "../data";\n' +
          `export default function About() { const a = createAsync(() => q("x")); return <h1>${v.note}{a()}</h1>; }\n`,
      });
      const esm = executor === "esm";
      await carrierWalkV1<Shape>({
        name: "file routes",
        executor,
        files,
        pages: "files",
        opening: { note: "n0", server: "" },
        steps: [
          ["first", { note: "n1" }, ["app/routes/about.tsx"], esm ? "retained" : "removed"],
          ["hit", { note: "n2" }, ["app/routes/about.tsx"], esm ? "retained" : "removed"],
          ["server body", { server: "?" }, ["app/ops.ts"], esm ? "retained" : "removed"],
        ],
      });
    }, 600_000);

  // A generated root: no authored Router; the generated catch-all root renders the entry, whose
  // panel reads a query.
  for (const executor of ["interpreter", "esm"] as const)
    test(`carrier partition reuse (${executor}): a generated root`, async () => {
      interface Shape {
        readonly note: string;
        readonly server: string;
        readonly title: string;
      }
      const files = (v: Shape): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\n' +
          `export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!${v.server}"; });\n`,
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const q = query(load, "q");\n',
        "app/panel.tsx":
          'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
          `export function Panel() { const a = createAsync(() => q("x")); return <p>${v.note}{a()}</p>; }\n`,
        "app/main.tsx":
          'import { Panel } from "./panel";\n' +
          `export default function App() { return <main><h1>${v.title}</h1><Panel /></main>; }\n`,
      });
      await carrierWalkV1<Shape>({
        name: "generated root",
        executor,
        files,
        opening: { note: "n0", server: "", title: "t0" },
        steps: [
          ["first", { note: "n1" }, ["app/panel.tsx"], "retained"],
          ["hit", { note: "n2" }, ["app/panel.tsx"], "retained"],
          ["server body", { server: "?" }, ["app/ops.ts"], "retained"],
          // The carrier's own edit always takes the attempt (it is the server's carrier path).
          ["carrier text", { title: "t1" }, ["app/main.tsx"], { native: true, rows: true }],
          ["after", { note: "n3" }, ["app/panel.tsx"], "retained"],
        ],
      });
    }, 600_000);

  // L23 (the preload owner check) does not run for a retained carrier. Its preload calls are
  // derived by the attempt from the carrier's source; an imported callee that becomes a query
  // changes the carrier's resolved import (`rows`), so the carrier is compiled and the check runs.
  // Interpreter only: under ESM this sequence keeps a client partition for `app/ops.ts` that cold
  // lacks, a known defect outside the carrier.
  test("carrier partition reuse (interpreter): a route preload's callee becomes a query", async () => {
    interface Shape {
      readonly note: string;
      readonly query: boolean;
    }
    const files = (v: Shape): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
      "app/data.ts": v.query
        ? 'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const getX = query(load, "x");\n'
        : "export function getX(key: string): string { return key; }\n",
      "app/page-a.tsx": `export function PageA() { return <p>${v.note}</p>; }\n`,
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { getX } from "./data";\n' +
        'const Router = createRouter({ routes: [{ path: "/a", preload: () => getX("k"), component: PageA }] });\n' +
        "export default function Main() { return <main><Router>{(props) => props.children}</Router></main>; }\n",
    });
    await carrierWalkV1<Shape>({
      name: "callee",
      executor: "interpreter",
      files,
      opening: { note: "n0", query: false },
      steps: [
        ["first", { note: "n1" }, ["app/page-a.tsx"], "retained"],
        ["becomes query", { query: true }, ["app/data.ts"], { native: false, rows: true }],
        ["hit", { note: "n2" }, ["app/page-a.tsx"], "retained"],
      ],
    });
  }, 600_000);

  // A query reader no route renders, under ESM: `page-b` reads query `q`, and a re-export swap the
  // carrier imports makes the Router stop rendering it (BUGS #1431); `page-d` (the `orphan` shape)
  // is imported by no module from the opening. Cold derivation reads every module that holds a
  // native row, so each keeps its census use, its read row (`ordinary-revalidation`) and its
  // delivery. The warm server attempt addresses the predecessor witness's read modules, though no
  // edge reaches them, so its witness, artifact and the delivery-changed owner's compile agree
  // with cold.
  for (const orphan of [false, true])
    test(`a query reader no route renders keeps its read (esm${orphan ? ", orphan" : ""}), warm equal to cold`, async () => {
      const files = (swap: boolean, note: string): Readonly<Record<string, string>> => ({
        "app/ops.ts":
          'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
        "app/data.ts":
          'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
          'export const q = query(load, "q");\n',
        "app/page-a.tsx": `export function PageA() { return <article><p>${note}</p></article>; }\n`,
        "app/page-b.tsx":
          'import { createMemo } from "solid-js";\nimport { q } from "./data";\n' +
          'export function Second() { const value = createMemo(() => q("b")); return <p>b{value()}</p>; }\n',
        "app/page-c.tsx": "export function Second() { return <p>c</p>; }\n",
        ...(orphan
          ? {
              "app/page-d.tsx":
                'import { createMemo } from "solid-js";\nimport { q } from "./data";\n' +
                'export function Fourth() { const value = createMemo(() => q("d")); return <p>d{value()}</p>; }\n',
            }
          : {}),
        "app/pages.ts": `export { Second } from "./${swap ? "page-c" : "page-b"}";\n`,
        "app/main.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { Second } from "./pages";\n' +
          'const Router = createRouter({ routes: [{ path: "/a", component: PageA }, { path: "/b", component: Second }] });\n' +
          "export default function Main() { return <main><Router>{(props) => props.children}</Router></main>; }\n",
      });
      const factsOf = (swap: boolean, note: string) =>
        routedFacts({ ...files(swap, note) }, false, "explicit", { client: "esm", server: "esm" });
      const oracle = createProjectOwnerProviderV1({ ...options });
      const coldOf = async (swap: boolean, note: string) => {
        const cold = await emitted(
          oracle,
          oracle.prepare(await factsOf(swap, note), new AbortController().signal),
        );
        if (cold.kind !== "prepared") throw new Error("unrendered reader cold preparation failed");
        return cold.owners;
      };
      let beforeFacts = await factsOf(false, "note 0");
      const opening = await emitted(
        provider,
        provider.prepare(beforeFacts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("unrendered reader opening failed");
      let before: InterpretedOwners = opening.owners;
      for (const [label, swap, note, edited] of [
        ["page", false, "note 1", "app/page-a.tsx"],
        ["swap", true, "note 1", "app/pages.ts"],
        ["after swap", true, "note 2", "app/page-a.tsx"],
      ] as const) {
        const prospective = await factsOf(swap, note);
        const step = await interpretedEditV1(
          provider,
          beforeFacts,
          before,
          prospective,
          files(swap, note),
          [edited],
        );
        if (label === "swap")
          expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
        expectInterpretedCold(step.owners, await coldOf(swap, note), label);
        // The unrendered readers keep their census uses.
        expect(
          step.owners.client.nativeSolidDataProjection?.census.uses.map(
            (use) => use.sourceUse.path,
          ),
          label,
        ).toEqual(orphan ? ["app/page-b.tsx", "app/page-d.tsx"] : ["app/page-b.tsx"]);
        beforeFacts = prospective;
        before = step.owners;
      }
    }, 300_000);

  // CSR under ESM: the carrier's route preload calls `getX`, which `app/data.ts` changes from a
  // plain function to `query(load, "x")`, moves to `ops-b`'s source and back, then to a plain call
  // of `load` and back (BUGS #1432). A query's source never enters the client, so a source module
  // loses its partition while it holds the source and regains it after, though only its importer
  // was edited. Each step's client artifact and partitions equal a cold preparation's.
  test("a server function that becomes a query source and back changes its module's partition, warm equal to cold (esm)", async () => {
    type Data = "plain" | "query" | "other" | "call";
    const data: Record<Data, string> = {
      plain: "export function getX(key: string): string { return key; }\n",
      query:
        'import { query } from "@solidjs/router";\nimport { load } from "./ops";\nexport const getX = query(load, "x");\n',
      other:
        'import { query } from "@solidjs/router";\nimport { fetchX } from "./ops-b";\nexport const getX = query(fetchX, "x");\n',
      call: 'import { load } from "./ops";\nexport function getX(key: string) { return load(key); }\n',
    };
    const files = (mode: Data, note: string): Readonly<Record<string, string>> => ({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
      "app/ops-b.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const fetchX = GET(async (key: string): Promise<string> => { "use server"; return key + "?"; });\n',
      "app/data.ts": data[mode],
      "app/page-a.tsx": `export function PageA() { return <p>${note}</p>; }\n`,
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { PageA } from "./page-a";\nimport { getX } from "./data";\n' +
        'const Router = createRouter({ routes: [{ path: "/a", preload: () => getX("k"), component: PageA }] });\n' +
        "export default function Main() { return <main><Router>{(props) => props.children}</Router></main>; }\n",
    });
    const factsOf = (mode: Data, note: string) =>
      routedFacts({ ...files(mode, note) }, false, "explicit", { client: "esm", server: "esm" });
    const oracle = createProjectOwnerProviderV1({ ...options });
    let beforeFacts = await factsOf("plain", "n0");
    const opening = await emitted(
      provider,
      provider.prepare(beforeFacts, new AbortController().signal),
    );
    if (opening.kind !== "prepared") throw new Error("query source opening failed");
    let before: InterpretedOwners = opening.owners;
    for (const [label, mode, note, edited] of [
      ["page", "plain", "n1", "app/page-a.tsx"],
      ["becomes query", "query", "n1", "app/data.ts"],
      ["page after query", "query", "n2", "app/page-a.tsx"],
      ["other source", "other", "n2", "app/data.ts"],
      ["source back", "query", "n2", "app/data.ts"],
      ["becomes call", "call", "n2", "app/data.ts"],
      ["back", "plain", "n2", "app/data.ts"],
    ] as const) {
      const prospective = await factsOf(mode, note);
      const step = await interpretedEditV1(
        provider,
        beforeFacts,
        before,
        prospective,
        files(mode, note),
        [edited],
      );
      // The source moves take the addressed server attempt, not a complete pass.
      if (label === "other source" || label === "source back")
        expect([step.analyzed, step.built], label).toEqual([true, !step.carried]);
      const cold = await emitted(oracle, oracle.prepare(prospective, new AbortController().signal));
      if (cold.kind !== "prepared") throw new Error(`query source cold ${label} failed`);
      for (const path of [
        "app/ops.ts",
        "app/ops-b.ts",
        "app/data.ts",
        "app/main.tsx",
        "app/page-a.tsx",
      ])
        expect(
          clientRevisionPartitionAuthorityV1(step.owners.client, path),
          `${label} ${path}`,
        ).toBe(clientRevisionPartitionAuthorityV1(cold.owners.client, path));
      expectInterpretedCold(step.owners, cold.owners, label);
      beforeFacts = prospective;
      before = step.owners;
    }
  }, 300_000);

  // The edit's interpreted client transport comes from the server attempt's admitted rows planned
  // per module: no complete lane input outside claim partitions. Under Vitest every edit also
  // builds the lane's transport beside it and refuses a difference (`interpretedTransportCheck`);
  // this walks every edit kind through that check, then refuses an internal library root warm.
  test("an interpreted edit's client transport needs no lane input and equals the lane's over an edit walk", async () => {
    interface Variant {
      readonly page: string;
      readonly widget: string;
      readonly helper: string;
      readonly server: string;
      readonly queryKey: string;
      readonly actionKey: string;
      readonly pageDeclaration: string;
      readonly pageCall: boolean;
      readonly route: string;
      readonly about: boolean;
      readonly pageImport: string;
    }
    const base: Variant = {
      page: "PAGE-1",
      widget: "WIDGET-1",
      helper: "toUpperCase",
      server: "rows",
      queryKey: "todos",
      actionKey: "add",
      pageDeclaration: "",
      pageCall: false,
      route: "/",
      about: false,
      pageImport: "",
    };
    const files = (v: Variant) => ({
      "app/server.ts":
        `import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (): Promise<string> => { "use server"; return "${v.server}"; });\n` +
        'export async function save(title: string): Promise<string> { "use server"; return title; }\n' +
        'export async function ping(): Promise<number> { "use server"; return 1; }\n',
      "app/data.ts":
        'import { query, action } from "@solidjs/router";\nimport { load, save } from "./server";\n' +
        `export const todos = query(load, "${v.queryKey}");\nexport const add = action(save, "${v.actionKey}");\n`,
      "app/format.ts": `export function label(text: string): string { return text.${v.helper}(); }\n`,
      "app/widget.tsx":
        'import { createSignal } from "solid-js";\nimport { label } from "./format";\n' +
        "export function Widget(props: { name: string }) { const [n, setN] = createSignal(0);\n" +
        `  return <button onClick={() => setN(n() + 1)}>${v.widget}{label(props.name)}{n()}</button>; }\n`,
      "app/page.tsx":
        `${v.pageImport}import { createAsync, useAction } from "@solidjs/router";\nimport { todos, add } from "./data";\n` +
        'import { ping } from "./server";\nimport { Widget } from "./widget";\nimport { label } from "./format";\n' +
        v.pageDeclaration +
        "export function Home() { const rows = createAsync(() => todos()); const run = useAction(add);\n" +
        `  return <main><p>${v.page}{label("a")}{String(rows())}</p><button onClick={() => { void run("a");${v.pageCall ? " void ping();" : ""} }}>go</button><Widget name="w" /></main>; }\n` +
        "export function About() { return <p>about</p>; }\n",
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { todos } from "./data";\nimport { About, Home } from "./page";\n' +
        `const Router = createRouter({ routes: [{ path: "${v.route}", component: Home, preload: () => { void todos(); } }${v.about ? ', { path: "/about", component: About }' : ""}] });\n` +
        "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }\n",
    });
    const factsOf = (v: Variant) => routedFacts(files(v), false, "explicit", SPLIT_EXECUTOR);
    const unchecked = createProjectOwnerProviderV1({
      ...options,
      interpretedTransportCheck: false,
      serverAnalysisCutoffCheck: false,
    });
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    type Owners = Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"];
    const COUNTED = [
      "client-input.revision",
      "client-revision.partition-lane-input",
      "client-revision.interpreted-transport",
      "client-revision.interpreted-transport.checked",
      "client-revision.interpreted-transport.contribution.derived",
      "client-revision.interpreted-transport.contribution.reused",
      "service.interpreted.read-row-changes",
    ];
    const warm = async (
      producer: ReturnType<typeof createProjectOwnerProviderV1>,
      beforeFacts: ColdFactSnapshot,
      before: Owners,
      prospective: ColdFactSnapshot,
      path: string,
    ) => {
      const counts = Object.fromEntries(COUNTED.map((name) => [name, 0]));
      const events: ProjectOwnerWorkEventV1[] = [];
      const previous = slot.__karstWorkSinkV1;
      slot.__karstWorkSinkV1 = {
        span: () => undefined,
        mark: () => undefined,
        count: (name: string, amount = 1) => {
          if (name in counts) counts[name]! += amount;
        },
      };
      try {
        const successor = await emitted(
          producer,
          producer.prepareAffected!(
            {
              beforeFacts,
              before,
              prospective,
              affectedPaths: Object.freeze([path]),
              workItems: Object.freeze([
                { owner: path, reasons: [{ kind: "source-content" as const, owner: path }] },
              ]),
              currentEntryChanged: false,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                [path],
                before.client.entry,
                () => {},
              ),
              observe: (event) => events.push(event),
            },
            new AbortController().signal,
          ),
          (event) => events.push(event),
        );
        if (successor.kind !== "prepared") throw new Error(`warm edit of ${path} failed`);
        expect(
          events.some((event) => event.kind === "complete-roster"),
          path,
        ).toBe(false);
        return { owners: successor.owners, counts };
      } finally {
        slot.__karstWorkSinkV1 = previous;
      }
    };
    const open = async (
      producer: ReturnType<typeof createProjectOwnerProviderV1>,
      facts: ColdFactSnapshot,
    ) => {
      const opening = await emitted(
        producer,
        producer.prepare(facts, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("interpreted transport opening failed");
      return opening.owners;
    };

    // Page, client component and helper edits: the transport is built once, and every complete
    // lane input (`client-input.revision`) is a claim partition's. The opening hands its lane
    // input's module plans to the contributions, so the first edit after it derives only the
    // edited module's contribution, as each later one does, and reuses the rest.
    const MODULES = 6;
    // `checked`: the differential check also builds the lane input (`client-input.revision`).
    const counted = (step: { counts: Record<string, number> }, checked: 0 | 1 = 0) => ({
      "client-input.revision": step.counts["client-revision.partition-lane-input"]! + checked,
      "client-revision.partition-lane-input": step.counts["client-revision.partition-lane-input"],
      "client-revision.interpreted-transport": 1,
      "client-revision.interpreted-transport.checked": checked,
      "client-revision.interpreted-transport.contribution.derived": 1,
      "client-revision.interpreted-transport.contribution.reused": MODULES - 1,
      // Home's read rows hold through edits that change neither its query nor its routes.
      "service.interpreted.read-row-changes": 0,
    });
    let edited = base;
    let facts = await factsOf(edited);
    let owners = await open(unchecked, facts);
    const last = { before: facts, prospective: facts, owners };
    for (const [path, edit] of [
      ["app/page.tsx", { page: "PAGE-2" }],
      ["app/widget.tsx", { widget: "WIDGET-2" }],
      ["app/format.ts", { helper: "toLowerCase" }],
    ] as const) {
      edited = { ...edited, ...edit };
      const prospective = await factsOf(edited);
      const step = await warm(unchecked, facts, owners, prospective, path);
      expect(step.counts, path).toEqual(counted(step));
      Object.assign(last, { before: facts, prospective, owners: step.owners });
      facts = prospective;
      owners = step.owners;
    }
    // Warm = cold: a restart (a fresh provider opening the helper edit's predecessor) then the
    // same edit reuses the opening's plans, passes the lane differential check and serves the
    // client the warm provider's edit served.
    const restarted = createProjectOwnerProviderV1({
      ...options,
      interpretedTransportCheck: true,
      serverAnalysisCutoffCheck: false,
    });
    const afterRestart = await warm(
      restarted,
      last.before,
      await open(restarted, last.before),
      last.prospective,
      "app/format.ts",
    );
    expect(afterRestart.counts, "after a restart").toEqual(counted(afterRestart, 1));
    expect(afterRestart.owners.client.artifactAuthorityId).toBe(
      last.owners.client.artifactAuthorityId,
    );
    // A module importing a barrel name: the lane's record rewrites that import to its root, and the
    // transport plans the same compiled project, so the module's record still equals the lane's.
    const barrelled = createProjectOwnerProviderV1({
      ...options,
      interpretedTransportCheck: true,
      serverAnalysisCutoffCheck: false,
      clientEcosystemBuilder: Object.assign(await ecosystemBuilder(), {
        barrels: new Map([
          [
            "@kobalte/core",
            new Map<string, readonly [string, string]>([
              ["Button", ["@kobalte/core/button", "Button"]],
            ]),
          ],
        ]),
      }),
    });
    const barrelImport = {
      pageImport: 'import { Button } from "@kobalte/core";\nvoid Button;\n',
    } as const;
    const barrelFacts = await factsOf({ ...base, ...barrelImport });
    const barrelStep = await warm(
      barrelled,
      barrelFacts,
      await open(barrelled, barrelFacts),
      await factsOf({ ...base, ...barrelImport, widget: "WIDGET-2" }),
      "app/widget.tsx",
    );
    expect(barrelStep.counts, "barrel import").toEqual(counted(barrelStep, 1));

    // Every edit kind, checked against the lane's transport and then against cold. The cold
    // openings run on their own provider (own options, own contributions), so each edit after the
    // first reuses the contributions its predecessor edit kept.
    const coldProvider = createProjectOwnerProviderV1({ ...options });
    let variant = base;
    facts = await factsOf(variant);
    owners = await open(provider, facts);
    for (const [kind, path, edit] of [
      ["body", "app/page.tsx", { page: "PAGE-3" }],
      ["new declaration", "app/page.tsx", { pageDeclaration: 'const extra = "x";\n' }],
      ["new server call", "app/page.tsx", { pageCall: true }],
      ["server function", "app/server.ts", { server: "rows-2" }],
      ["query", "app/data.ts", { queryKey: "todos-2" }],
      ["action", "app/data.ts", { actionKey: "add-2" }],
      ["page", "app/main.tsx", { about: true }],
      ["route", "app/main.tsx", { route: "/home" }],
    ] as const) {
      variant = { ...variant, ...edit };
      const prospective = await factsOf(variant);
      const step = await warm(provider, facts, owners, prospective, path);
      expect(step.counts["client-revision.interpreted-transport"], kind).toBe(1);
      expect(step.counts["client-revision.interpreted-transport.checked"], kind).toBe(1);
      expect(
        step.counts["client-revision.interpreted-transport.contribution.reused"],
        kind,
      ).toBeGreaterThan(0);
      // A server function's body edit changes every reference id it has, and no caller's record.
      if (kind === "server function")
        expect(step.counts["client-revision.interpreted-transport.contribution.derived"]).toBe(1);
      // A query or route edit in another module changes Home's read rows (its query identity,
      // its active leaf), so Home's unit is prepared again although its module did not change.
      if (kind === "query" || kind === "route")
        expect(step.counts["service.interpreted.read-row-changes"], kind).toBe(1);
      const cold = await open(coldProvider, prospective);
      expect(step.owners.client.artifactAuthorityId, kind).toBe(cold.client.artifactAuthorityId);
      facts = prospective;
      owners = step.owners;
    }

    // L5: an edit importing an internal library root refuses as cold does (KST_UNLOADABLE_IMPORT_SPECIFIER).
    const internal = await factsOf({
      ...variant,
      pageImport: 'import * as core from "@lucide/solid/#host-core";\nvoid core;\n',
    });
    await expect(warm(provider, facts, owners, internal, "app/page.tsx")).rejects.toMatchObject({
      code: "KST_UNLOADABLE_IMPORT_SPECIFIER",
      repair: { id: "remove-import", params: { specifier: "@lucide/solid/#host-core" } },
    });
  }, 600_000);

  test("rebuilds cross-file native action authority for a transitive helper edit", async () => {
    const before = await crossFileNativeActionFacts(1);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("native action opening production failed");
    const prospective = await crossFileNativeActionFacts(2);
    const affectedPaths = Object.freeze([
      "app/actions.ts",
      "app/helper.ts",
      "app/main.tsx",
      "app/operations.ts",
    ]);
    const events: ProjectOwnerWorkEventV1[] = [];
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("native action successor production failed");
    }
    expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    expect(
      Object.fromEntries(
        affectedPaths.map((path) => [
          path,
          clientRevisionPartitionAuthorityV1(successor.owners.client, path),
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        affectedPaths.map((path) => [
          path,
          clientRevisionPartitionAuthorityV1(cold.owners.client, path),
        ]),
      ),
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/unrelated.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(cold.owners.client, "app/unrelated.tsx"),
    );
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    expect(
      events.some(
        (event) =>
          "path" in event &&
          event.path === "app/unrelated.tsx" &&
          (event.kind === "producer-compile" ||
            event.kind === "producer-emit" ||
            event.kind === "producer-ui-compile" ||
            event.kind === "producer-ui-analysis"),
      ),
    ).toBe(false);
  }, 30_000);

  test("reseals UI and the emitted server graph for a side-effect dependency edit", async () => {
    const before = await emittedServerGraphFacts(1, 10);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("server graph opening production failed");
    expect(opening.owners.server.contributorPaths).toEqual(["app/route.ts", "app/setup.ts"]);
    const prospective = await emittedServerGraphFacts(2, 10);
    const events: ProjectOwnerWorkEventV1[] = [];
    const affectedPaths = Object.freeze(["app/route.ts", "app/setup.ts"]);
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      ),
      (event) => events.push(event),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("server graph successor production failed");
    }
    expect(successor.owners.server.artifact.canonicalProject).toEqual(
      cold.owners.server.artifact.canonicalProject,
    );
    expect(successor.owners.server.artifactBytes).toEqual(cold.owners.server.artifactBytes);
    expect(successor.owners.server.artifactAuthorityId).toBe(
      cold.owners.server.artifactAuthorityId,
    );
    expect(successor.owners.server.artifactAuthorityId).not.toBe(
      opening.owners.server.artifactAuthorityId,
    );
    expect(successor.owners.client.artifactAuthorityId).toBe(
      cold.owners.client.artifactAuthorityId,
    );
    expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/unrelated.tsx")).toBe(
      clientRevisionPartitionAuthorityV1(cold.owners.client, "app/unrelated.tsx"),
    );
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    // The addressed server graph and its carrier owner compile; no component
    // render analysis reads the edited server modules.
    expect(
      events.filter((event) => event.kind === "producer-ui-compile").map((event) => event.path),
    ).toEqual(["app/main.tsx", "app/route.ts", "app/setup.ts"]);
    expect(events.some((event) => event.kind === "producer-ui-analysis")).toBe(false);
    expect(
      events.some(
        (event) =>
          "path" in event &&
          event.path === "app/unrelated.tsx" &&
          (event.kind === "producer-compile" ||
            event.kind === "producer-ui-compile" ||
            event.kind === "producer-ui-analysis"),
      ),
    ).toBe(false);
  }, 30_000);

  test("keeps an untouched module's client owner while binding its origins to the successor roster", async () => {
    // Only `app/unrelated.tsx` changes. `app/main.tsx` holds the project's one
    // native `createSignal`, so its partition proves both halves at once:
    // the owner identity must not move with the head, and the addresses the
    // partition delivers must be the successor roster's, not the predecessor's.
    const before = await emittedServerGraphFacts(1, 2);
    const opening = await emitted(provider, provider.prepare(before, new AbortController().signal));
    if (opening.kind !== "prepared") throw new Error("signal roster opening production failed");
    const prospective = await emittedServerGraphFacts(1, 3);
    const affectedPaths = Object.freeze(["app/unrelated.tsx"]);
    const successor = await emitted(
      provider,
      provider.prepareAffected!(
        {
          beforeFacts: before,
          before: opening.owners,
          prospective,
          affectedPaths,
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            affectedPaths,
            opening.owners.client.entry,
            () => {},
          ),
          observe: () => {},
        },
        new AbortController().signal,
      ),
    );
    const cold = await emitted(
      provider,
      provider.prepare(prospective, new AbortController().signal),
    );
    if (successor.kind !== "prepared" || cold.kind !== "prepared") {
      throw new Error("signal roster successor production failed");
    }

    // Identity: an edit that does not touch `app/main.tsx` leaves its partition
    // authority exactly where the opening put it, and equal to a cold rebuild.
    const mainAuthority = clientRevisionPartitionAuthorityV1(opening.owners.client, "app/main.tsx");
    expect(mainAuthority).toBeDefined();
    expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/main.tsx")).toBe(
      mainAuthority,
    );
    expect(clientRevisionPartitionAuthorityV1(cold.owners.client, "app/main.tsx")).toBe(
      mainAuthority,
    );
    expect(clientRevisionClaimPartitionV1(successor.owners.client, "app/main.tsx")).toEqual(
      clientRevisionClaimPartitionV1(opening.owners.client, "app/main.tsx"),
    );

    // The compiler reports head-independent refs and content ids; the join
    // stamps them against the successor roster after owner reuse.
    const [openingPublication, successorPublication, coldPublication] = await Promise.all([
      materializeClientRevisionPublicationOwnerV1(opening.owners.client),
      materializeClientRevisionPublicationOwnerV1(successor.owners.client),
      materializeClientRevisionPublicationOwnerV1(cold.owners.client),
    ]);
    const declarationsOf = (publication: typeof coldPublication) =>
      publication.signalFacts.origins.map((row) => row.declaration);
    expect(successorPublication.signalFacts.origins.map((row) => row.declarationSlot)).toEqual([
      "app/main.tsx#App",
    ]);
    expect(declarationsOf(successorPublication)).toEqual(declarationsOf(coldPublication));
    expect(declarationsOf(successorPublication)).toEqual(declarationsOf(openingPublication));

    const successorRoster = deriveAuthenticatedAuthoredSiteRoster(
      { files: prospective.derived.files },
      Object.freeze({
        sessionId: "project-owner-provider",
        walEpoch: "project-owner-provider-v1",
        seq: 0,
        projectId: prospective.normalized.revision.normalizedProjectRevisionId,
      }),
    );
    expect(
      successorRoster.rows.some(
        (row) =>
          row.contentId === successorPublication.signalFacts.origins[0]?.declaration.contentId,
      ),
    ).toBe(true);
    const plan = deriveRuntimeSignalPlanV1({
      sourceTarget: certifiedSourceTargetV1({
        revision: 1,
        head: successorRoster.head,
        acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        rosterId: successorRoster.rosterId,
      }),
      imageId: asReleaseImageId(`b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
      predecessorImageId: null,
      current: successorPublication,
      currentRoster: successorRoster,
    });
    expect(plan.origins.map((row) => row.declarationSlot)).toEqual(["app/main.tsx#App"]);
  }, 30_000);

  test.each([
    ["addition", false, true, false],
    ["removal", true, false, false],
    ["standalone addition", false, true, true],
    ["standalone removal", true, false, true],
  ] as const)(
    "rebuilds the server entity projection for membership %s",
    async (_label, beforeHasEntity, currentHasEntity, standalone) => {
      const before = await entityMembershipFacts(beforeHasEntity, standalone);
      const opening = await emitted(
        provider,
        provider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("entity opening production failed");
      const prospective = await entityMembershipFacts(currentHasEntity, standalone);
      const events: ProjectOwnerWorkEventV1[] = [];
      const successor = await emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths: Object.freeze(["app/other.tsx"]),
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              ["app/other.tsx"],
              opening.owners.client.entry,
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        ),
        (event) => events.push(event),
      );
      const cold = await emitted(
        provider,
        provider.prepare(prospective, new AbortController().signal),
      );
      if (successor.kind !== "prepared" || cold.kind !== "prepared") {
        throw new Error("entity successor production failed");
      }
      expect(successor.owners.server.artifactAuthorityId).toBe(
        cold.owners.server.artifactAuthorityId,
      );
      expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
      // Both rebuild the addressed server graph: `karst/db` is server-only, outside the library
      // roster, so dropping its import changes no client library.
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/main.tsx")).toBe(
        clientRevisionPartitionAuthorityV1(opening.owners.client, "app/main.tsx"),
      );
      expect(clientRevisionPartitionAuthorityV1(successor.owners.client, "app/other.tsx")).toBe(
        currentHasEntity
          ? undefined
          : clientRevisionPartitionAuthorityV1(cold.owners.client, "app/other.tsx"),
      );
      expect(successor.owners.client.manifest.authorityId).toBe(
        cold.owners.client.manifest.authorityId,
      );
      expect(clientRevisionSourceModuleIdV1(successor.owners.client, "app/other.tsx")).toBe(
        prospective.derived.files.find((file) => file.path === "app/other.tsx")?.module.nf.id,
      );
      const entityIds = entityContentIdsFromArtifact(successor.owners.server.artifact);
      if (currentHasEntity) {
        const entityNode = prospective.derived.files
          .find((file) => file.path === "app/other.tsx")
          ?.module.nf.children.find((node) => entityStatementFromNorm(node)?.name === "task");
        expect(entityIds.get("task")).toBe(entityNode?.id);
      } else {
        expect(entityIds.has("task")).toBe(false);
      }
    },
    30_000,
  );

  test.each([
    ["bound", "export const Invoice = "],
    ["standalone", ""],
  ] as const)(
    "a rule edit on a %s collection re-derives the envelope of a route that never imports it",
    async (_label, binding) => {
      const facts = async (read: string) =>
        (
          await deriveColdProjectFacts(
            {
              recordStore: { readCatalogRecords: () => new Map() },
              source: Object.freeze({
                revision: 1 as const,
                files: Object.freeze(
                  [
                    ["app/main.tsx", "export function App(){ return <div>app</div>; }\n"],
                    [
                      "app/api.ts",
                      '"use server";\nimport { find } from "karst/db";\n' +
                        'export async function load(): Promise<unknown> { return find({ collection: "invoice" }); }\n',
                    ],
                    [
                      "app/schema.ts",
                      'import { collection } from "karst/db";\n' +
                        `${binding}collection("team", { name: { type: "text" } });\n` +
                        `${binding.replace("Invoice", "Bill")}collection("invoice", { team: { type: "relationship", collection: "team" } }, { access: { read: ${read} } });\n`,
                    ],
                  ].map(([path, text]) =>
                    Object.freeze({ path: path!, kind: "module" as const, bytes: E.encode(text!) }),
                  ),
                ),
              }),
              assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
              derivationContext: context(),
            },
            new AbortController().signal,
          )
        ).facts;
      const reads = (owner: { readonly artifact: { readonly routes: readonly unknown[] } }) =>
        (
          owner.artifact.routes as readonly {
            envelope?: { effects: readonly { kind: string; subject: string }[] };
          }[]
        )
          .flatMap((route) => route.envelope?.effects ?? [])
          .filter((effect) => effect.kind === "reads")
          .map((effect) => effect.subject);
      const before = await facts('"public"');
      const opening = await emitted(
        provider,
        provider.prepare(before, new AbortController().signal),
      );
      if (opening.kind !== "prepared") throw new Error("rule opening production failed");
      expect(reads(opening.owners.server)).not.toContain("team");

      const prospective = await facts('{ path: "team.name", contains: "acme" }');
      const successor = await emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts: before,
            before: opening.owners,
            prospective,
            affectedPaths: Object.freeze(["app/schema.ts"]),
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              ["app/schema.ts"],
              opening.owners.client.entry,
              () => {},
            ),
            observe: () => {},
          },
          new AbortController().signal,
        ),
      );
      if (successor.kind !== "prepared") throw new Error("rule successor production failed");
      expect(reads(successor.owners.server)).toContain("team");
      const cold = await emitted(
        provider,
        provider.prepare(prospective, new AbortController().signal),
      );
      if (cold.kind !== "prepared") throw new Error("rule cold production failed");
      expect(encodedOwnerHex(successor.owners.server)).toBe(encodedOwnerHex(cold.owners.server));
    },
    30_000,
  );

  test("binds server contributor authority to exact rows, entities, and linked project", async () => {
    const nativeFacts = await serverReferenceFacts(true);
    const native = await emitted(
      provider,
      provider.prepare(nativeFacts, new AbortController().signal),
    );
    const linked = await emitted(
      provider,
      provider.prepare(await facts(1, true, true), new AbortController().signal),
    );
    if (native.kind !== "prepared" || linked.kind !== "prepared") {
      throw new Error("server projection provenance fixtures failed");
    }
    const canonicalProject = native.owners.server.artifact.canonicalProject;
    const linkedRecordId = linked.owners.server.artifact.serverRecordId;
    if (canonicalProject === undefined || linkedRecordId === undefined) {
      throw new Error("server projection provenance fixtures lacked expected project forms");
    }
    const origin = projectServerContributorProjectionOriginV1(canonicalProject);
    if (origin === undefined) throw new Error("native artifact lost contributor provenance");
    expect(projectAdmissionServerCallableAnalysisV1(native.owners.server)).toBe(
      origin.callableAnalysis,
    );
    expect(() =>
      projectAdmissionServerCallableAnalysisV1(
        Object.freeze({
          ...native.owners.server,
          artifact: Object.freeze({
            ...native.owners.server.artifact,
            canonicalProject: Object.freeze({
              files: canonicalProject.files,
              exports: canonicalProject.exports,
            }),
          }),
        }),
      ),
    ).toThrow("server callable analysis lookup requires authenticated emitted output");
    const projection = projectServerContributorProjectionV1({
      rows: origin.rows,
      entities: origin.entities,
      callableAnalysis: origin.callableAnalysis,
      serverModules: origin.serverModules,
    });
    if (projection === null) throw new Error("operation projection was unexpectedly empty");
    const files = origin.derivation.project.files.map((file) =>
      Object.freeze({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      }),
    );
    const exports = projectExportRowsV1(
      origin.derivation.project.files.map((file) => ({ path: file.path, nf: file.module.nf })),
    );
    expect(files.length).toBeGreaterThan(1);
    expect(exports.length).toBeGreaterThan(1);
    const { canonicalProject: _canonical, ...nativeArtifact } = native.owners.server.artifact;
    // An interpreted image's analysis project must be the complete derivation project.
    const artifactWithProject = (project: typeof canonicalProject) =>
      Object.freeze({
        ...nativeArtifact,
        serverRecordId: linkedRecordId,
        canonicalProject: project,
      });
    expect(() =>
      retainServerOperationContributorProjectionV1(
        artifactWithProject(
          Object.freeze({
            files: Object.freeze([...files.slice(0, -1), files[0]!]),
            exports: Object.freeze(exports),
          }),
        ),
        projection,
      ),
    ).toThrow("server contributor projection does not own the artifact project");
    expect(() =>
      retainServerOperationContributorProjectionV1(
        artifactWithProject(
          Object.freeze({
            files: Object.freeze(files),
            exports: Object.freeze([...exports.slice(0, -1), exports[0]!]),
          }),
        ),
        projection,
      ),
    ).toThrow("server contributor projection does not own the artifact project");

    const normalized = Object.freeze({
      files: Object.freeze(origin.derivation.project.files.map(normalizedSourceFileForDerivedV1)),
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: Object.freeze([]),
    });
    expect(await projectIdOf(normalized)).toBe(origin.derivation.project.id);
    const executable = await projectExecutableProjectionV1({
      sources: Object.freeze(
        nativeFacts.source.source.files.map((file) =>
          Object.freeze({
            path: file.path,
            source: new TextDecoder().decode(file.bytes),
          }),
        ),
      ),
      normalizedProject: normalized,
      derivedProject: origin.derivation.project,
      view: nativeFactsViewOfV1(nativeFacts),
      declarationIndex: buildDeclIndex(
        normalized.files.map((file) => ({
          path: file.path,
          module: file.nf,
        })),
      ),
      pins: origin.derivation.pins,
      routing: NO_ROUTE_DIRECTORY_V1,
      routes: nativeRouteProjectionV1({
        view: nativeFactsViewOfV1(nativeFacts),
        paths: normalized.files.map((file) => file.path),
        ...NO_ROUTE_DIRECTORY_V1,
      }),
    });
    expect(executable.nativeRouterQueryCallables.length).toBeGreaterThan(0);
    expect(executable.nativeRouterQueryCallables).not.toBe(executable.serverOperations);
    const carrier = origin.derivation.project.files.find((file) => file.path === "app/main.tsx");
    if (carrier === undefined) throw new Error("server projection carrier was absent");
    const executableProject = Object.freeze({ ...origin.derivation.project, ...executable });
    const mergedArtifact = await buildPartitionedVersionArtifact({
      project: executableProject,
      tenantId: "project-owner-provider",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: Object.freeze({
        modulePath: carrier.path,
        imports: carrier.imports,
        publication: Object.freeze({
          versionId: carrier.module.nf.id,
          carrierPath: carrier.path,
        }),
        serverOperations: executable.serverOperations,
      }),
    });
    const alternateRoster = projectServerContributorProjectionV1({
      rows: executable.nativeRouterQueryCallables,
      entities: Object.freeze([]),
      callableAnalysis: executable.serverCallableAnalysis,
      serverModules: undefined,
    });
    if (alternateRoster === null) throw new Error("alternate query projection was empty");
    const mergedOrigin =
      mergedArtifact.canonicalProject === undefined
        ? undefined
        : projectServerContributorProjectionOriginV1(mergedArtifact.canonicalProject);
    const alternateOrigin = projectServerContributorProjectionOriginV1(alternateRoster);
    if (mergedOrigin === undefined || alternateOrigin === undefined) {
      throw new Error("same-derivation roster projections lost provenance");
    }
    expect(alternateOrigin.derivation).toBe(mergedOrigin.derivation);
    const { canonicalProject: _mergedCanonical, ...mergedArtifactBase } = mergedArtifact;
    expect(() =>
      retainServerOperationContributorProjectionV1(
        Object.freeze({
          ...mergedArtifactBase,
          canonicalProject: alternateRoster.canonicalProject,
        }),
        alternateRoster,
      ),
    ).toThrow("server contributor projection does not own the final artifact roster");

    const entity = await emitted(
      provider,
      provider.prepare(await entityMembershipFacts(true), new AbortController().signal),
    );
    if (entity.kind !== "prepared") throw new Error("entity projection fixture failed");
    const entityProject = entity.owners.server.artifact.canonicalProject;
    const finalEntities = entity.owners.server.artifact.entities;
    if (entityProject === undefined || finalEntities === undefined || finalEntities.length !== 2) {
      throw new Error("entity artifact lost its contributor roster");
    }
    const entityOrigin = projectServerContributorProjectionOriginV1(entityProject);
    if (entityOrigin === undefined) throw new Error("entity artifact lost contributor provenance");
    expect(() =>
      projectAdmissionServerCallableAnalysisV1(
        Object.freeze({
          ...native.owners.server,
          artifact: Object.freeze({
            ...native.owners.server.artifact,
            canonicalProject: entityProject,
          }),
        }),
      ),
    ).toThrow("server callable analysis lookup requires authenticated emitted output");
    const entitySubset = projectServerContributorProjectionV1({
      rows: entityOrigin.rows,
      entities: Object.freeze([entityOrigin.entities[0]!]),
      callableAnalysis: entityOrigin.callableAnalysis,
      serverModules: entityOrigin.serverModules,
    });
    if (entitySubset === null) throw new Error("entity subset projection was empty");
    const { canonicalProject: _entityCanonical, ...entityArtifact } = entity.owners.server.artifact;
    expect(() =>
      retainServerOperationContributorProjectionV1(
        Object.freeze({
          ...entityArtifact,
          canonicalProject: entitySubset.canonicalProject,
          entities: finalEntities,
        }),
        entitySubset,
      ),
    ).toThrow("server contributor projection does not own the final artifact roster");
  }, 30_000);
});

/** A UI project: `App` renders `Page` and `unrelated` independent component modules. */
function uiProjectFiles(
  unrelated: number,
  overrides: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  const names = Array.from({ length: unrelated }, (_, index) => `U${index}`);
  return Object.freeze({
    "app/main.tsx": [
      'import { Page } from "./page";',
      ...names.map((name, index) => `import { ${name} } from "./u${index}";`),
      `export function App(){ return <main><Page />${names.map((name) => `<${name} />`).join("")}</main>; }`,
      "",
    ].join("\n"),
    "app/page.tsx": "export function Page(){ return <p>page 1</p>; }\n",
    ...Object.fromEntries(
      names.map((name, index) => [
        `app/u${index}.tsx`,
        `export function ${name}(){ return <section>unrelated ${index}</section>; }\n`,
      ]),
    ),
    ...overrides,
  });
}

async function uiFacts(
  files: Readonly<Record<string, string>>,
  ssr = true,
  attachmentHooks = false,
  runtimeTracking = true,
  effectsAnalysis = true,
): Promise<ColdFactSnapshot> {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: Object.freeze({
          revision: 1 as const,
          files: Object.freeze(
            Object.entries(files).map(([path, text]) =>
              Object.freeze({
                path,
                kind: "module" as const,
                bytes: E.encode(text),
              }),
            ),
          ),
        }),
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(
          ssr,
          attachmentHooks,
          runtimeTracking,
          undefined,
          undefined,
          undefined,
          effectsAnalysis ? undefined : false,
        ),
      },
      new AbortController().signal,
    )
  ).facts;
}

const UI_WORK_KINDS = Object.freeze([
  "producer-compile",
  "producer-ui-compile",
  "producer-ui-analysis",
] as const);

/** Deterministic work per kind, as sorted observed paths. */
function uiWork(events: readonly ProjectOwnerWorkEventV1[]): Record<string, string[]> {
  return Object.fromEntries(
    UI_WORK_KINDS.map((kind) => [
      kind,
      events
        .filter((event) => event.kind === kind)
        .map((event) => event.path!)
        .sort(),
    ]),
  );
}

type PreparedOwners = Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"];

/**
 * Publish one server owner, which already carries its UI plan's browser modules
 * as assets, then admit it from a fresh store.
 */
async function publishedUiPlan(
  owners: PreparedOwners,
): Promise<Readonly<{ imageId: string; plan: unknown }>> {
  const artifact = owners.server.artifact;
  const directory = await mkdtemp(join(tmpdir(), "karst-ui-affected-"));
  try {
    const imageId = await new FsArtifactStore(directory).publish(artifact);
    const restored = await new FsArtifactStore(directory).getImage(artifact.tenantId, artifact.v);
    expect(restored.releaseImageId).toBe(imageId);
    const selected = await admitSelectedArtifactForServing({
      artifact: restored.artifact,
      authority: {
        releaseImageId: imageId,
        artifactPins: owners.server.derivation.pins,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
      enableUiPlanBinding: true,
    });
    if (selected.uiPlan === undefined) throw new Error("recovered image lost its UI plan");
    expect(selected.uiPlan.imageId).toBe(imageId);
    return Object.freeze({ imageId, plan: selected.uiPlan.plan });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function siteOf(owners: PreparedOwners, name: string) {
  const artifact = owners.server.artifact.uiArtifact;
  if (artifact === undefined) return undefined;
  return decodeUiArtifactV1(artifact).plan.sites.find((row) =>
    (row.client ?? row.server)?.declarationSlot.endsWith(`#${name}`),
  );
}

function placementOf(owners: PreparedOwners, name: string) {
  const site = siteOf(owners, name);
  return site === undefined ? undefined : { placement: site.placement, initial: site.initial };
}

function moduleWalks(events: readonly ProjectOwnerWorkEventV1[]): number {
  return events.filter((event) => event.kind === "producer-ui-module-walk").length;
}

describe("UI-bearing affected-owner preparation", () => {
  let provider: ReturnType<typeof createProjectOwnerProviderV1>;
  let csrProvider: ReturnType<typeof createProjectOwnerProviderV1>;

  beforeAll(async () => {
    const options: Parameters<typeof createProjectOwnerProviderV1>[0] = {
      projectId: "ui-affected-owner-provider",
      tenantId: "ui-affected-owner-provider",
      activationId: hashCanonicalId("b3:", E.encode("ui-affected-owner-provider-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      clientPorts: Object.freeze({
        publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
          Object.freeze({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
            ),
          }),
      }),
      preferredModule: "app/main.tsx",
      sourceRosterHead: (projectId) =>
        Object.freeze({
          sessionId: "ui-affected-owner-provider",
          walEpoch: "ui-affected-owner-provider-v1",
          seq: 0,
          projectId,
        }),
      clientEcosystemBuilder: await ecosystemBuilder(),
    };
    provider = createProjectOwnerProviderV1(options);
    csrProvider = createProjectOwnerProviderV1(options);
  }, 60_000);

  const prepared = (attempt: ColdPreparationOwnerAttemptV1): PreparedOwners => {
    if (attempt.kind !== "prepared") throw new Error(`owner production was ${attempt.kind}`);
    return attempt.owners;
  };

  /**
   * Cold opening, affected successor and cold successor for one edit. The
   * successor must equal cold preparation in admitted plan bytes, artifact
   * and client authority, and recover the same plan from a fresh store.
   */
  async function edit(input: {
    readonly before: Readonly<Record<string, string>>;
    readonly after: Readonly<Record<string, string>>;
    readonly affectedPaths: readonly string[];
    readonly ssr?: boolean;
    /** The predecessor's SSR setting (default true); `false` opens with `successorProvider`. */
    readonly ssrBefore?: boolean;
    /** `execution.attachmentHooks` before and after the edit. */
    readonly attachmentHooks?: readonly [boolean, boolean];
    /** `execution.runtimeTracking` before and after the edit. */
    readonly runtimeTracking?: readonly [boolean, boolean];
    /** `admission.effectsAnalysis` before and after the edit. */
    readonly effectsAnalysis?: readonly [boolean, boolean];
    readonly successorProvider?: ReturnType<typeof createProjectOwnerProviderV1>;
  }) {
    const beforeFacts = await uiFacts(
      input.before,
      input.ssrBefore ?? true,
      input.attachmentHooks?.[0] ?? false,
      input.runtimeTracking?.[0] ?? true,
      input.effectsAnalysis?.[0] ?? true,
    );
    const coldEvents: ProjectOwnerWorkEventV1[] = [];
    const openingProvider =
      input.ssrBefore === false ? (input.successorProvider ?? provider) : provider;
    const opening = prepared(
      await emitted(
        openingProvider,
        openingProvider.prepare(beforeFacts, new AbortController().signal, (event) =>
          coldEvents.push(event),
        ),
      ),
    );
    const prospective = await uiFacts(
      input.after,
      input.ssr ?? true,
      input.attachmentHooks?.[1] ?? false,
      input.runtimeTracking?.[1] ?? true,
      input.effectsAnalysis?.[1] ?? true,
    );
    const successorProvider = input.successorProvider ?? provider;
    const events: ProjectOwnerWorkEventV1[] = [];
    const affectedPaths = Object.freeze([...input.affectedPaths].sort());
    let completeReason: string | undefined;
    /** The successor's work counters. */
    const counts = new Map<string, number>();
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = slot.__karstWorkSinkV1;
    slot.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    const successor = prepared(
      await emitted(
        successorProvider,
        successorProvider.prepareAffected!(
          {
            beforeFacts,
            before: opening,
            prospective,
            affectedPaths,
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              opening.client.entry,
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        ).then((attempt) => {
          if (attempt.kind === "prepared") completeReason = attempt.prepared.completeReason;
          return attempt;
        }),
        (event) => events.push(event),
      ).finally(() => {
        slot.__karstWorkSinkV1 = previousSink;
      }),
    );
    const cold = prepared(
      await emitted(
        successorProvider,
        successorProvider.prepare(prospective, new AbortController().signal),
      ),
    );
    expect(successor.server.artifact.uiArtifact).toEqual(cold.server.artifact.uiArtifact);
    expect(successor.server.artifactAuthorityId).toBe(cold.server.artifactAuthorityId);
    expect(encodedOwnerHex(successor.server)).toBe(encodedOwnerHex(cold.server));
    expect(successor.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
    expect(successor.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
    if (cold.server.artifact.uiArtifact !== undefined) {
      const [successorImage, coldImage] = await Promise.all([
        publishedUiPlan(successor),
        publishedUiPlan(cold),
      ]);
      expect(successorImage).toEqual(coldImage);
    }
    return {
      opening,
      successor,
      cold,
      events,
      coldEvents,
      work: uiWork(events),
      completeReason,
      closures: [
        counts.get("service.server-analysis.closures.reused") ?? 0,
        counts.get("service.server-analysis.closures.analyzed") ?? 0,
      ] as const,
      /** Server modules the successor's emission frame reused and emitted. */
      emissions: [
        counts.get("service.server-emission.modules.reused") ?? 0,
        (counts.get("service.server-emission.modules.rederived") ?? 0) +
          (counts.get("service.server-emission.modules.cold") ?? 0),
      ] as const,
    };
  }

  /**
   * Cold opening of `before`, then `after` both as an affected successor and cold: each refuses
   * (an attempt or a thrown coded error) with the same diagnostic. Returns the cold refusal.
   */
  async function refusedEdit(input: {
    readonly before: Readonly<Record<string, string>>;
    readonly after: Readonly<Record<string, string>>;
    readonly affectedPaths: readonly string[];
  }) {
    const refusal = async (attempt: () => Promise<ColdPreparationOwnerAttemptV1>) => {
      try {
        const result = await attempt();
        if (result.kind === "prepared") throw new Error("the edit was prepared");
        return result;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error)) throw error;
        const { name, message, code } = error as Error & { code: unknown; repair?: unknown };
        return { thrown: { name, message, code, repair: (error as { repair?: unknown }).repair } };
      }
    };
    const beforeFacts = await uiFacts(input.before);
    const opening = prepared(
      await emitted(provider, provider.prepare(beforeFacts, new AbortController().signal)),
    );
    const prospective = await uiFacts(input.after);
    const affectedPaths = Object.freeze([...input.affectedPaths].sort());
    const successor = await refusal(() =>
      emitted(
        provider,
        provider.prepareAffected!(
          {
            beforeFacts,
            before: opening,
            prospective,
            affectedPaths,
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              affectedPaths,
              opening.client.entry,
              () => {},
            ),
            observe: () => {},
          },
          new AbortController().signal,
        ),
      ),
    );
    const cold = await refusal(() =>
      emitted(provider, provider.prepare(prospective, new AbortController().signal)),
    );
    expect(successor).toEqual(cold);
    return cold;
  }

  test.each([2, 12])(
    "an edit to one component does no unrelated work with %i unrelated modules",
    async (unrelated) => {
      const { events, coldEvents, work } = await edit({
        before: uiProjectFiles(unrelated),
        after: uiProjectFiles(unrelated, {
          "app/page.tsx": "export function Page(){ return <p>page 2</p>; }\n",
        }),
        affectedPaths: ["app/page.tsx"],
      });
      // Cold opening analyzes every component module.
      expect(uiWork(coldEvents)["producer-ui-analysis"]).toHaveLength(unrelated + 2);
      // Re-analyzing the importer walks every module initializer it reaches
      // over NF: App reaches all N + 2 modules, Page reaches one.
      expect(moduleWalks(events)).toBe(unrelated + 3);
      // The successor compiles the edited owner on both sides and re-analyzes the
      // edited component and its importer.
      expect(work).toEqual({
        "producer-compile": ["app/page.tsx"],
        "producer-ui-compile": ["app/page.tsx"],
        "producer-ui-analysis": ["app/main.tsx", "app/page.tsx"],
      });
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    },
    180_000,
  );

  test.each([
    [
      "a new event handler adds a client slot",
      {
        "app/page.tsx":
          'export function Page(){ return <button onClick={() => console.log("hit")}>page</button>; }\n',
      },
      { placement: "client", initial: "ssr" },
    ],
    [
      "a browser-only render selects clientOnly",
      {
        "app/page.tsx": "export function Page(){ return <p>{window.innerWidth}</p>; }\n",
      },
      { placement: "client", initial: "client-only" },
    ],
    [
      "a module constant changes",
      {
        "app/page.tsx":
          'const LABEL = "second";\nexport function Page(){ return <p>{LABEL}</p>; }\n',
      },
      { placement: "server", initial: "ssr" },
    ],
  ] as const)(
    "reuses unaffected owners when %s",
    async (_label, override, expected) => {
      const { successor, work } = await edit({
        before: uiProjectFiles(3, {
          "app/page.tsx":
            'const LABEL = "first";\nexport function Page(){ return <p>{LABEL}</p>; }\n',
        }),
        after: uiProjectFiles(3, override),
        affectedPaths: ["app/page.tsx"],
      });
      expect(placementOf(successor, "Page")).toEqual(expected);
      expect(work["producer-compile"]).toEqual(["app/page.tsx"]);
      expect(work["producer-ui-compile"]).toEqual(["app/page.tsx"]);
      expect(work["producer-ui-analysis"]).toEqual(["app/main.tsx", "app/page.tsx"]);
      // A new event handler moves Page into a hydrated server->client slot crossing; the sealed
      // plan gains exactly one slot (mirrors "removing the only client slot restores a server-owned
      // page", which independently confirms this exact interactive-page fixture seals to 1 slot).
      if (expected.placement === "client" && expected.initial === "ssr") {
        const plan = decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan;
        expect(plan.slots).toHaveLength(1);
      }
    },
    180_000,
  );

  test("removing the only client slot restores a server-owned page", async () => {
    const interactive =
      'export function Page(){ return <button onClick={() => console.log("hit")}>page</button>; }\n';
    const { opening, successor, work } = await edit({
      before: uiProjectFiles(3, { "app/page.tsx": interactive }),
      after: uiProjectFiles(3),
      affectedPaths: ["app/page.tsx"],
    });
    expect(decodeUiArtifactV1(opening.server.artifact.uiArtifact!).plan.slots).toHaveLength(1);
    expect(decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan.slots).toHaveLength(0);
    expect(work["producer-ui-compile"]).toEqual(["app/page.tsx"]);
  }, 180_000);

  test("a caller edit re-derives an unchanged child's placement without touching the child", async () => {
    const { opening, successor, work } = await edit({
      before: uiProjectFiles(3),
      after: uiProjectFiles(3, {
        "app/main.tsx": [
          'import { Page } from "./page";',
          'import { U0 } from "./u0";',
          'import { U1 } from "./u1";',
          'import { U2 } from "./u2";',
          'export function App(){ return <main onClick={() => console.log("hit")}><Page /><U0 /><U1 /><U2 /></main>; }',
          "",
        ].join("\n"),
      }),
      affectedPaths: ["app/main.tsx"],
    });
    expect(placementOf(opening, "Page")).toEqual({ placement: "server", initial: "ssr" });
    expect(placementOf(successor, "Page")).toEqual({ placement: "client", initial: "ssr" });
    // The entry edit also runs the existing addressed server analysis, which
    // reports its own compile over the same carrier path.
    expect(work).toEqual({
      "producer-compile": ["app/main.tsx", "app/main.tsx"],
      "producer-ui-compile": ["app/main.tsx"],
      "producer-ui-analysis": ["app/main.tsx"],
    });
  }, 180_000);

  // Over-approximation, not propagation: importing `theme` evaluates its
  // module-level `createContext`, which is context evidence for the importer.
  test("importing a module that creates a context coarsens the importer", async () => {
    const theme =
      'import { createContext } from "solid-js";\nexport const Theme = createContext("light");\n';
    // Keep the installed import set unchanged; a new installed import is a
    // separate complete-rebuild rule. Importing `theme` evaluates its
    // module-level `createContext`, which is itself context evidence.
    const imports = 'import { useContext } from "solid-js";\n';
    const { opening, successor, work } = await edit({
      before: uiProjectFiles(2, {
        "app/theme.tsx": theme,
        "app/page.tsx":
          imports +
          "export function readTheme(){ return typeof useContext; }\nexport function Page(){ return <p>page</p>; }\n",
      }),
      after: uiProjectFiles(2, {
        "app/theme.tsx": theme,
        "app/page.tsx":
          imports +
          'import { Theme } from "./theme";\n' +
          "export function Page(){ return <p>{useContext(Theme)}</p>; }\n",
      }),
      affectedPaths: ["app/page.tsx"],
    });
    expect(placementOf(opening, "App")).toEqual({ placement: "server", initial: "ssr" });
    expect(placementOf(successor, "App")).toEqual({ placement: "client", initial: "ssr" });
    expect(work["producer-compile"]).toEqual(["app/page.tsx"]);
    expect(work["producer-ui-compile"]).toEqual(["app/page.tsx"]);
  }, 180_000);

  test("a caller getter coarsens an unchanged child that contains a client subtree", async () => {
    const page =
      'export function Leaf(){ return <button onClick={() => console.log("hit")}>leaf</button>; }\n' +
      "export function Page(props: { title?: () => string }){ return <section><Leaf /></section>; }\n";
    const main = (page: string) =>
      [
        'import { Page } from "./page";',
        'import { U0 } from "./u0";',
        'import { U1 } from "./u1";',
        `export function App(){ return <main>${page}<U0 /><U1 /></main>; }`,
        "",
      ].join("\n");
    const { opening, successor, work } = await edit({
      before: uiProjectFiles(2, { "app/page.tsx": page, "app/main.tsx": main("<Page />") }),
      after: uiProjectFiles(2, {
        "app/page.tsx": page,
        "app/main.tsx": main('<Page title={() => "live"} />'),
      }),
      affectedPaths: ["app/main.tsx"],
    });
    expect(placementOf(opening, "Page")).toEqual({ placement: "server", initial: "ssr" });
    expect(placementOf(opening, "Leaf")).toEqual({ placement: "client", initial: "ssr" });
    expect(placementOf(successor, "Page")).toEqual({ placement: "client", initial: "ssr" });
    expect(siteOf(successor, "Page")?.reasons).toContain("shared-input");
    // Page and Leaf are neither recompiled nor re-analyzed.
    expect(work["producer-ui-compile"]).toEqual(["app/main.tsx"]);
    expect(work["producer-ui-analysis"]).toEqual(["app/main.tsx"]);
  }, 180_000);

  test("a context created inside a child component coarsens its unchanged caller", async () => {
    const page = (body: string) =>
      'import { createContext } from "solid-js";\n' +
      'export function makeTheme(){ return createContext("light"); }\n' +
      `export function Page(){ ${body}return <p>page</p>; }\n`;
    const { opening, successor, work } = await edit({
      before: uiProjectFiles(2, { "app/page.tsx": page("") }),
      after: uiProjectFiles(2, { "app/page.tsx": page('createContext("dark"); ') }),
      affectedPaths: ["app/page.tsx"],
    });
    expect(placementOf(opening, "App")).toEqual({ placement: "server", initial: "ssr" });
    expect(placementOf(successor, "App")).toEqual({ placement: "client", initial: "ssr" });
    // App has no context evidence of its own; the connected scope reaches it.
    expect(siteOf(successor, "App")?.reasons).toContain("context-scope");
    expect(siteOf(successor, "U0")?.reasons).toContain("context-scope");
    expect(work["producer-ui-compile"]).toEqual(["app/page.tsx"]);
  }, 180_000);

  test("a shared dependency edit invalidates exactly its importing closure", async () => {
    const labels = (value: string) => `export const LABEL = "${value}";\n`;
    const page =
      'import { LABEL } from "./labels";\nexport function Page(){ return <p>{LABEL}</p>; }\n';
    const { work } = await edit({
      before: uiProjectFiles(3, { "app/labels.ts": labels("first"), "app/page.tsx": page }),
      after: uiProjectFiles(3, { "app/labels.ts": labels("second"), "app/page.tsx": page }),
      affectedPaths: ["app/labels.ts", "app/page.tsx"],
    });
    expect(work["producer-compile"]).toEqual(["app/labels.ts", "app/page.tsx"]);
    expect(work["producer-ui-compile"]).toEqual(["app/labels.ts", "app/page.tsx"]);
    // `labels.ts` has no component; `Page` and `App` read it during module initialization.
    expect(work["producer-ui-analysis"]).toEqual(["app/main.tsx", "app/page.tsx"]);
  }, 180_000);

  test("a query edit reseals the plan with current native data", async () => {
    const { successor, work } = await edit({
      before: uiProjectFiles(2),
      after: uiProjectFiles(2, {
        "app/page.tsx":
          'import { query } from "@solidjs/router";\n' +
          'export async function load(): Promise<string> { "use server"; return "summary"; }\n' +
          'export const summary = query(load, "summary");\n' +
          "export function Page(){ return <p>{summary()}</p>; }\n",
      }),
      affectedPaths: ["app/page.tsx"],
    });
    const plan = decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan;
    expect(plan.queryUseSiteIds).toHaveLength(1);
    expect(
      plan.sites.find((site) => (site.client ?? site.server)?.declarationSlot.endsWith("#Page"))
        ?.queryUseSiteIds,
    ).toEqual(plan.queryUseSiteIds);
    expect(work["producer-ui-compile"]).not.toContain("app/u0.tsx");
  }, 180_000);

  test.each([
    ["the query module", "app/data.ts", ["app/data.ts", "app/main.tsx", "app/page.tsx"]],
    ["a reader", "app/page.tsx", ["app/main.tsx", "app/page.tsx"]],
  ] as const)(
    "an edit to %s of a route-less query stays addressed",
    async (_label, edited, affectedPaths) => {
      const data = (key: string) =>
        'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
        `export const q = query(load, "${key}");\n`;
      const page = (label: string) =>
        'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
        `export function Page(){ const v = createAsync(() => q("x")); return <p>${label} {v()}</p>; }\n`;
      const files = (key: string, label: string) =>
        uiProjectFiles(2, {
          "app/ops.ts":
            'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key; });\n',
          "app/data.ts": data(key),
          "app/page.tsx": page(label),
        });
      const { events, work } = await edit({
        before: files("q", "one"),
        after: edited === "app/data.ts" ? files("q2", "one") : files("q", "two"),
        affectedPaths,
      });
      // The route-less declaring module compiles from its own query-reference rows.
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      expect(work["producer-ui-compile"]).not.toContain("app/u0.tsx");
    },
    180_000,
  );

  test("a route edit reseals the plan with the current route roster", async () => {
    const withRoutes = (routes: string) =>
      uiProjectFiles(2, {
        "app/main.tsx": [
          'import { createRouter } from "@solidjs/router";',
          'import { Page } from "./page";',
          'import { U0 } from "./u0";',
          'import { U1 } from "./u1";',
          "export function App(){ return <main><Page /><U0 /><U1 /></main>; }",
          `const Router = createRouter({ routes: [${routes}] });`,
          "export default function Root(){ return <Router>{(props) => props.children}</Router>; }",
          "",
        ].join("\n"),
      });
    const { opening, successor, work } = await edit({
      before: withRoutes('{ path: "/", component: App }'),
      after: withRoutes('{ path: "/", component: App }, { path: "/page", component: Page }'),
      affectedPaths: ["app/main.tsx"],
    });
    expect(
      decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan.routeIds.length,
    ).toBeGreaterThan(decodeUiArtifactV1(opening.server.artifact.uiArtifact!).plan.routeIds.length);
    // Only the edited entry module recompiles/re-analyzes, consistent with the other single-file
    // edit cases in this describe (e.g. "a query edit reseals the plan with current native data").
    expect(work["producer-ui-compile"]).toEqual(["app/main.tsx"]);
  }, 180_000);

  /** One routed module: a `Counter` island, `home` declaring `Home`, and the route table `routes`. */
  const routed = (
    home: string,
    routes = '{ path: "/", component: Home }, { path: "/about", component: About }',
  ) => ({
    "app/main.tsx": [
      'import { createRouter } from "@solidjs/router";',
      'import { createSignal } from "solid-js";',
      "export function Counter(){ const [count, setCount] = createSignal(0);",
      "  return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }",
      home,
      "export function About(){ return <main><h1>about</h1></main>; }",
      `const Router = createRouter({ routes: [${routes}] });`,
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }",
      "",
    ].join("\n"),
  });
  const interactiveHome =
    "export function Home(){ const [count, setCount] = createSignal(0);\n" +
    "  return <main><button onClick={() => setCount(count() + 1)}>{count()}</button></main>; }";
  const serverHome = "export function Home(){ return <main><Counter /></main>; }";
  const planOf = async (files: Readonly<Record<string, string>>) =>
    decodeUiArtifactV1(
      prepared(
        await emitted(
          provider,
          provider.prepare(await uiFacts(files), new AbortController().signal),
        ),
      ).server.artifact.uiArtifact!,
    ).plan;
  const placements = (plan: Awaited<ReturnType<typeof planOf>>) =>
    Object.fromEntries(
      plan.sites.map((site) => [
        (site.client ?? site.server)!.declarationSlot.split("#")[1],
        [site.placement, site.reasons],
      ]),
    );

  test("an inline arrow route component seals a whole-page document", async () => {
    // The Router renders a route body from its route table: no Frame slot can address it, so the
    // whole document hydrates as one client root instead of leaving `Home` unhydrated HTML.
    const plan = await planOf(
      routed(
        interactiveHome,
        '{ path: "/", component: () => <Home /> }, { path: "/about", component: About }',
      ),
    );
    expect(plan.entry.client?.declarationSlot).toBe("app/main.tsx#App");
    expect(plan.slots).toEqual([]);
    // The arrow's `<Home />` is a module-scope element with a component head, so every component
    // of this module is already a client component when the route coarsening runs.
    expect(placements(plan).About).toEqual(["client", ["unresolved-component"]]);
  }, 180_000);

  test("refuses the interpreted rendering owner selected by the actual route tree", async () => {
    const files = routed(serverHome);
    const interpreted = await uiFacts({
      ...files,
      "app/main.tsx": '"use interpreter";\n' + files["app/main.tsx"],
    });
    await expect(provider.prepare(interpreted, new AbortController().signal)).rejects.toMatchObject(
      {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            reason: "unsupported-projection",
            modulePath: "app/main.tsx",
          }),
        ]),
      },
    );
  });

  test("an edit that makes a route body interactive flips islands to whole-page and back", async () => {
    const toClient = await edit({
      before: routed(serverHome),
      after: routed(interactiveHome),
      affectedPaths: ["app/main.tsx"],
    });
    expect(
      decodeUiArtifactV1(toClient.opening.server.artifact.uiArtifact!).plan.entry.client,
    ).toBeNull();
    const whole = decodeUiArtifactV1(toClient.successor.server.artifact.uiArtifact!).plan;
    expect(whole.entry.client?.declarationSlot).toBe("app/main.tsx#App");
    expect(whole.slots).toEqual([]);
    expect(placements(whole).About).toEqual(["client", ["client-route"]]);
    const toServer = await edit({
      before: routed(interactiveHome),
      after: routed(serverHome),
      affectedPaths: ["app/main.tsx"],
    });
    const back = decodeUiArtifactV1(toServer.successor.server.artifact.uiArtifact!).plan;
    expect(back.entry.client).toBeNull();
    expect(back.slots).toHaveLength(1);
    expect(placements(back)).toMatchObject({ Home: ["server", []], About: ["server", []] });
    expect(placements(back).Counter?.[0]).toBe("client");
  }, 360_000);

  /** Server `Shell` -> client `Guarded` layout -> server `Leaf` (a levelled chain). */
  const levelledRoutes = (leafExtra = "") => ({
    "app/main.tsx": [
      'import { createRouter } from "@solidjs/router";',
      'import { createSignal } from "solid-js";',
      "export function Shell(props: { children?: unknown }){ return <main><h1>shell</h1>{props.children}</main>; }",
      "export function Guarded(props: { children?: unknown }){ const [open, setOpen] = createSignal(true);",
      "  return <section><button onClick={() => setOpen(!open())}>toggle</button>{open() ? props.children : null}</section>; }",
      "export function Leaf(){ return <p>leaf</p>; }",
      'const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [',
      `  { path: "/g", component: Guarded, children: [{ path: "/:id", component: Leaf${leafExtra} }] }] }] });`,
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }",
      "",
    ].join("\n"),
  });
  const renders = (plan: Awaited<ReturnType<typeof planOf>>) =>
    plan.routes!.map((route) => route.render);

  test("a client layout between server levels stays a levelled document", async () => {
    const plan = await planOf(levelledRoutes());
    expect(plan.entry.client).toBeNull();
    expect(renders(plan)).toEqual(["server", "client", "server"]);
    expect(placements(plan)).toMatchObject({ Shell: ["server", []], Leaf: ["server", []] });
    expect(placements(plan).Guarded?.[0]).toBe("client");
    expect(plan.sites.some((site) => site.reasons.includes("client-route"))).toBe(false);
  }, 180_000);

  test("an all-client routed app seals a whole-page document", async () => {
    const plan = await planOf(
      routed(
        interactiveHome,
        '{ path: "/", component: Home }, { path: "/about", component: Counter }',
      ),
    );
    expect(plan.entry.client?.declarationSlot).toBe("app/main.tsx#App");
    expect(plan.slots).toEqual([]);
    expect(plan.sites.every((site) => site.placement === "client")).toBe(true);
    expect(renders(plan)).not.toContain("server");
  }, 180_000);

  test("an edit that adds matchFilters flips a levelled document to whole-page", async () => {
    const { opening, successor } = await edit({
      before: levelledRoutes(),
      after: levelledRoutes(', matchFilters: { id: ["a", "b"] }'),
      affectedPaths: ["app/main.tsx"],
    });
    expect(decodeUiArtifactV1(opening.server.artifact.uiArtifact!).plan.entry.client).toBeNull();
    const after = decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan;
    // Routes that are not streamable cannot keep a server level: the whole document hydrates.
    expect(after.entry.client?.declarationSlot).toBe("app/main.tsx#App");
    expect(after.slots).toEqual([]);
    expect(after.sites.every((site) => site.placement === "client")).toBe(true);
    expect(renders(after)).not.toContain("server");
    expect(placements(after).Shell).toEqual(["client", ["client-route"]]);
  }, 360_000);

  test.each([
    [false, true],
    [true, false],
  ] as const)(
    "changing attachment hooks from %s to %s prepares every owner completely",
    async (before, after) => {
      const { opening, successor, events, work } = await edit({
        before: uiProjectFiles(2),
        // `<b>` has a supported static position, so hooks emit a registration.
        after: uiProjectFiles(2, {
          "app/page.tsx": "export function Page(){ return <p><b>page</b> 2</p>; }\n",
        }),
        affectedPaths: ["app/page.tsx"],
        attachmentHooks: [before, after],
      });
      expect(clientRevisionAttachmentHooksV1(opening.client)).toBe(before);
      expect(clientRevisionAttachmentHooksV1(successor.client)).toBe(after);
      // One edited file, yet every owner recompiles under the new setting.
      expect(events.some((event) => event.kind === "complete-roster")).toBe(true);
      expect(work["producer-compile"].length).toBeGreaterThan(1);
      const support = clientRevisionAttachmentSupportV1(successor.client);
      expect(
        [...support.values()].some((table) => table.anchors.some((anchor) => anchor.host !== null)),
      ).toBe(after);
    },
    360_000,
  );

  test.each([
    [true, false],
    [false, true],
  ] as const)(
    "changing runtime tracking from %s to %s prepares every owner completely, independent of attachment hooks",
    async (before, after) => {
      const { opening, successor, events, work, completeReason } = await edit({
        before: uiProjectFiles(2),
        after: uiProjectFiles(2, {
          "app/page.tsx": "export function Page(){ return <p><b>page</b> 2</p>; }\n",
        }),
        affectedPaths: ["app/page.tsx"],
        runtimeTracking: [before, after],
      });
      expect(completeReason).toBe("runtime-tracking");
      expect(clientRevisionRuntimeTrackingV1(opening.client)).toBe(before);
      expect(clientRevisionRuntimeTrackingV1(successor.client)).toBe(after);
      expect(clientRevisionAttachmentHooksV1(successor.client)).toBe(false);
      expect(events.some((event) => event.kind === "complete-roster")).toBe(true);
      expect(work["producer-compile"].length).toBeGreaterThan(1);
    },
    360_000,
  );

  test("recovery compiles with the recorded runtime tracking value; the changed startup setting then takes a complete pass", async () => {
    const files = uiProjectFiles(2);
    // The accepted record holds tracking off; this start's configuration turned it back on.
    const recorded = await uiFacts(files, true, false, false);
    const startup = await uiFacts(files, true, false, true);
    expect(recorded.admissionConfiguration.runtimeTracking).toBe(false);
    expect(startup.admissionConfiguration.runtimeTracking).toBeUndefined();
    const signal = new AbortController().signal;
    const recovery = await provider.prepareAccepted(
      recorded,
      Object.freeze({
        sessionId: "recovery",
        walEpoch: "recovery-v1",
        seq: 0,
        projectId: recorded.normalized.revision.normalizedProjectRevisionId,
      }),
      signal,
    );
    if (recovery.kind !== "prepared") throw new Error(`recovery was ${recovery.kind}`);
    expect(recovery.prepared.completeReason).toBe("recovery");
    const recovered = prepared(
      await provider.emit(recovery.prepared.facts, recovery.prepared, signal),
    );
    expect(clientRevisionRuntimeTrackingV1(recovered.client)).toBe(false);

    const successor = await provider.prepareAffected!(
      {
        beforeFacts: recorded,
        before: recovered,
        prospective: startup,
        affectedPaths: Object.freeze([]),
        currentEntryChanged: false,
        currentCompilerFacts: currentOwnerCompilerFactsV1(
          startup,
          [],
          recovered.client.entry,
          () => {},
        ),
        observe: () => {},
      },
      signal,
    );
    if (successor.kind !== "prepared") throw new Error(`startup successor was ${successor.kind}`);
    expect(successor.prepared.completeReason).toBe("runtime-tracking");
    const applied = prepared(
      await provider.emit(successor.prepared.facts, successor.prepared, signal),
    );
    expect(clientRevisionRuntimeTrackingV1(applied.client)).toBe(true);
  }, 360_000);

  /**
   * The Router tree places each query read by the render graph: a read's owner routes and settlement
   * follow which route components render the reading component. Under CSR a nested component with no
   * Router or server call is not in the server image, yet starting or stopping to render a reader
   * re-places that read, so the successor's server artifact must equal cold (`edit`).
   */
  const READER_FILES = (rendersReader: boolean, note: string) =>
    Object.freeze({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
      "app/data.ts":
        'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
        'export const q = query(load, "q");\n',
      "app/reader.tsx":
        'import { createMemo } from "solid-js";\nimport { q } from "./data";\n' +
        'export function Reader(){ const value = createMemo(() => q("k")); return <p>{value()}</p>; }\n',
      "app/section.tsx":
        'import { Reader } from "./reader";\n' +
        `export function Section(){ return <section><p>${note}</p>${rendersReader ? "<Reader />" : ""}</section>; }\n`,
      "app/page.tsx":
        'import { Section } from "./section";\nexport function Page(){ return <article><Section /></article>; }\n',
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
        "export function App(){ return <main>app</main>; }\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: App },\n' +
        '  { path: "/p", component: Page }] });\n' +
        "export default function Root(){ return <Router>{(props) => props.children}</Router>; }\n",
    });
  for (const [name, from, to] of [
    ["starts", false, true],
    ["stops", true, false],
  ] as const) {
    test(`CSR: a nested component that ${name} rendering a query reader re-places the read, equal to cold`, async () => {
      await edit({
        before: READER_FILES(from, "one"),
        after: READER_FILES(to, "two"),
        affectedPaths: ["app/section.tsx"],
        successorProvider: csrProvider,
        ssr: false,
      });
    }, 180_000);
  }

  /**
   * Unchanged importers (CSR ESM): an affected path whose NF and claim-partition key are unchanged
   * is tested by comparing the server rows it holds, and on a skipped server attempt keeps its
   * retained partition. A helper body edit under a query page and the route carrier then compiles
   * the helper alone; an importer whose key changes, or whose rows read a changed import, is
   * prepared as before (`edit` checks warm equal to cold).
   */
  const importerFiles = (
    options: { helper?: string; consts?: string; pageKey?: string; mainPath?: string } = {},
  ) =>
    Object.freeze({
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
      "app/consts.ts": options.consts ?? 'export const KEY = "q";\nexport const PATH = "/o";\n',
      "app/format.ts":
        options.helper ??
        'export function format(value: string): string { return "one " + value; }\n',
      "app/page.tsx":
        'import { query, createAsync } from "@solidjs/router";\nimport { load } from "./ops";\n' +
        'import { format } from "./format";\nimport { KEY } from "./consts";\n' +
        `const q = query(load, ${options.pageKey ?? '"q"'});\n` +
        'export function Page(){ const v = createAsync(() => q("k")); return <p>{format(v() ?? "")}</p>; }\n',
      "app/other.tsx": "export function Other(){ return <p>other</p>; }\n",
      "app/main.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
        'import { Other } from "./other";\nimport { PATH } from "./consts";\n' +
        "export function App(){ return <main>app</main>; }\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: App },\n' +
        `  { path: "/p", component: Page },\n  { path: ${options.mainPath ?? '"/o"'}, component: Other }] });\n` +
        "export default function Root(){ return <Router>{(props) => props.children}</Router>; }\n",
    });
  /** Server analysis ran: it reuses or analyzes the closure of `load`. */
  const serverAttempted = (closures: readonly [number, number]) => closures[0] + closures[1] > 0;

  // `edit` checks the server artifact against a cold preparation: with every path unchanged, the
  // setting reaches it only if no path is skipped as an unchanged importer.
  test("CSR: an effects-analysis change with no source change prepares the server as cold does", async () => {
    const files = importerFiles();
    await edit({
      before: files,
      after: files,
      affectedPaths: Object.keys(files),
      successorProvider: csrProvider,
      ssr: false,
      ssrBefore: false,
      effectsAnalysis: [true, false],
    });
  }, 180_000);

  test("CSR: a helper body edit under a query page and the carrier skips the server attempt", async () => {
    const { events, closures } = await edit({
      before: importerFiles(),
      after: importerFiles({
        helper: 'export function format(value: string): string { return "two " + value; }\n',
      }),
      affectedPaths: ["app/format.ts", "app/main.tsx", "app/page.tsx"],
      successorProvider: csrProvider,
      ssr: false,
      ssrBefore: false,
    });
    expect(serverAttempted(closures)).toBe(false);
    expect(uiWork(events)["producer-compile"]).toEqual(["app/format.ts"]);
  }, 180_000);

  // A re-export moves the import's resolved target to another module: the page's key changes.
  test("CSR: an unchanged importer whose import target moves is prepared", async () => {
    const { events } = await edit({
      before: importerFiles(),
      after: {
        ...importerFiles({ helper: 'export { format } from "./format-impl";\n' }),
        "app/format-impl.ts":
          'export function format(value: string): string { return "two " + value; }\n',
      },
      affectedPaths: ["app/format-impl.ts", "app/format.ts", "app/main.tsx", "app/page.tsx"],
      successorProvider: csrProvider,
      ssr: false,
      ssrBefore: false,
    });
    expect(uiWork(events)["producer-compile"]).toContain("app/page.tsx");
  }, 180_000);

  // Only the partition key catches this: the importer holds no server rows and the project reads
  // no query, so no row compare runs, but its import's resolved target moves to another module.
  test("CSR: a component importer whose import target moves is compiled on a skip", async () => {
    const files = (button: string) =>
      Object.freeze({
        "app/ops.ts":
          '"use server";\nexport async function load(key: string): Promise<string> { return key + "!"; }\n',
        "app/button.tsx": button,
        "app/panel.tsx":
          'import { Btn } from "./button";\nexport function Panel(){ return <section><Btn /></section>; }\n',
        "app/main.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { Panel } from "./panel";\nimport { load } from "./ops";\n' +
          'export function App(){ return <main onClick={() => void load("k")}>app</main>; }\n' +
          'const Router = createRouter({ routes: [{ path: "/", component: App },\n  { path: "/p", component: Panel }] });\n' +
          "export default function Root(){ return <Router>{(props) => props.children}</Router>; }\n",
      });
    const { events, closures } = await edit({
      before: files("export function Btn(){ return <button>one</button>; }\n"),
      after: {
        ...files('export { Btn } from "./button-impl";\n'),
        "app/button-impl.tsx": "export function Btn(){ return <button>two</button>; }\n",
      },
      affectedPaths: ["app/button-impl.tsx", "app/button.tsx", "app/main.tsx", "app/panel.tsx"],
      successorProvider: csrProvider,
      ssr: false,
      ssrBefore: false,
    });
    expect(serverAttempted(closures)).toBe(false);
    expect(uiWork(events)["producer-compile"]).toContain("app/panel.tsx");
    expect(uiWork(events)["producer-compile"]).not.toContain("app/main.tsx");
  }, 180_000);

  // An imported route path is refused (KST_DATA_OPERATION_ARTIFACT_INVALID: a route path is one static string), so a query
  // key is the imported value that reaches an unchanged importer's server rows.
  test("CSR: an imported query key changed under an unchanged importer takes the server attempt", async () => {
    const { closures } = await edit({
      before: importerFiles({ pageKey: "KEY" }),
      after: importerFiles({
        pageKey: "KEY",
        consts: 'export const KEY = "r";\nexport const PATH = "/o";\n',
      }),
      affectedPaths: ["app/consts.ts", "app/main.tsx", "app/page.tsx"],
      successorProvider: csrProvider,
      ssr: false,
      ssrBefore: false,
    });
    expect(serverAttempted(closures)).toBe(true);
  }, 180_000);

  test("SSR: a helper body edit keeps today's server attempt", async () => {
    const { closures } = await edit({
      before: importerFiles(),
      after: importerFiles({
        helper: 'export function format(value: string): string { return "two " + value; }\n',
      }),
      affectedPaths: ["app/format.ts", "app/main.tsx", "app/page.tsx"],
    });
    expect(serverAttempted(closures)).toBe(true);
  }, 180_000);

  test("disabling UI delivery drops a retained carrier without a complete rebuild", async () => {
    const { successor, events } = await edit({
      before: uiProjectFiles(3),
      after: uiProjectFiles(3, {
        "app/page.tsx": "export function Page(){ return <p>page 2</p>; }\n",
      }),
      affectedPaths: ["app/page.tsx"],
      successorProvider: csrProvider,
      ssr: false,
    });
    expect(successor.server.artifact.uiArtifact).toBeUndefined();
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
    expect(uiWork(events)["producer-compile"]).toEqual(["app/page.tsx"]);
    expect(uiWork(events)["producer-ui-compile"]).toEqual([]);
  }, 180_000);

  /**
   * A catalog-style write: a new module (an instance, which imports a package the client does not
   * serve yet) mounted by App. The installed membership change takes the complete pass; it reuses
   * each closure whose read key holds and analyzes the new one, equal to cold (`edit`).
   */
  const CATALOG_BASE = Object.freeze({
    "app/main.tsx":
      'import { Page } from "./page";\nimport { load } from "./data";\nexport function App(){ return <main><Page /><button onClick={() => void load()}>go</button></main>; }\n',
    "app/page.tsx":
      'import { more } from "./more";\nexport function Page(){ return <p onClick={() => void more()}>page 1</p>; }\n',
    "app/data.ts": 'export async function load(): Promise<number> { "use server"; return 1; }\n',
    "app/more.ts": 'export async function more(): Promise<number> { "use server"; return 2; }\n',
  });
  const mounted = (files: Readonly<Record<string, string>>, name: string, path: string) =>
    Object.freeze({
      ...files,
      "app/main.tsx": files["app/main.tsx"]!.replace(
        "export function App(){ return <main>",
        `import { ${name} } from "./${path.slice(4, -4)}";\nexport function App(){ return <main><${name} />`,
      ),
    });

  test("a catalog-style write adding a library is prepared by change, reusing the closures whose read key holds, equal to cold", async () => {
    const after = mounted(
      {
        ...CATALOG_BASE,
        "app/inst.tsx":
          'import { Button } from "@kobalte/core";\nexport async function instLoad(): Promise<number> { "use server"; return 3; }\nexport function Inst(){ Button; return <button onClick={() => void instLoad()}>i</button>; }\n',
      },
      "Inst",
      "app/inst.tsx",
    );
    const { completeReason, closures } = await edit({
      before: CATALOG_BASE,
      after,
      affectedPaths: ["app/inst.tsx", "app/main.tsx"],
    });
    expect(completeReason).toBeUndefined();
    expect(closures).toEqual([2, 1]);
  }, 180_000);

  // `import type` is erased from the module's JavaScript: no emitted client module binds the
  // package, so the installed membership change needs no complete pass (`edit` compares the
  // addressed outputs with cold preparation).
  test("a write adding a module whose installed import the client never serves takes the addressed pass", async () => {
    const after = mounted(
      {
        ...CATALOG_BASE,
        "app/inst.tsx":
          'import type { Button } from "@kobalte/core";\nexport type InstButton = typeof Button;\nexport async function instLoad(): Promise<number> { "use server"; return 3; }\nexport function Inst(){ return <button onClick={() => void instLoad()}>i</button>; }\n',
      },
      "Inst",
      "app/inst.tsx",
    );
    const { completeReason } = await edit({
      before: CATALOG_BASE,
      after,
      affectedPaths: ["app/inst.tsx", "app/main.tsx"],
    });
    expect(completeReason).toBeUndefined();
  }, 180_000);

  // Solid core is served by the runtime in every revision, never by the ecosystem bundle, so a new
  // value import of it binds nothing the predecessor lacks.
  test("a write adding a module whose `solid-js` value import the runtime serves takes the addressed pass", async () => {
    const after = mounted(
      {
        ...CATALOG_BASE,
        "app/inst.tsx":
          'import { createMemo } from "solid-js";\nexport async function instLoad(): Promise<number> { "use server"; return 3; }\nexport function Inst(){ const label = createMemo(() => "i"); return <button onClick={() => void instLoad()}>{label()}</button>; }\n',
      },
      "Inst",
      "app/inst.tsx",
    );
    const { completeReason } = await edit({
      before: CATALOG_BASE,
      after,
      affectedPaths: ["app/inst.tsx", "app/main.tsx"],
    });
    expect(completeReason).toBeUndefined();
  }, 180_000);

  /** CATALOG_BASE with a `notes` collection that `load` finds. */
  const NOTES_BASE = Object.freeze({
    ...CATALOG_BASE,
    "app/schema.ts":
      'import { collection } from "karst/db";\nexport const Notes = collection("notes", { title: { type: "text" } });\n',
    "app/data.ts":
      'import { find } from "karst/db";\nexport async function load() { "use server"; return find({ collection: "notes" }); }\n',
  });
  /** NOTES_BASE after an assembly-like write: a `tasks` collection and a mounted page that finds it. */
  const TASKS_ASSEMBLED = mounted(
    {
      ...NOTES_BASE,
      "app/tasks.ts":
        'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      "app/tasks-page.tsx":
        'import { Button } from "@kobalte/core";\nimport { find } from "karst/db";\nexport async function tasks() { "use server"; return find({ collection: "tasks" }); }\nexport function TasksPage(){ Button; return <button onClick={() => void tasks()}>t</button>; }\n',
    },
    "TasksPage",
    "app/tasks-page.tsx",
  );
  /** The server artifact parts a roster change can alter: equal to cold beyond the encoding. */
  const expectServerRosterEqual = (successor: PreparedOwners, cold: PreparedOwners) => {
    expect(successor.server.artifact.serverModules).toEqual(cold.server.artifact.serverModules);
    expect(successor.server.artifact.serverTableEntities).toEqual(
      cold.server.artifact.serverTableEntities,
    );
    expect(successor.server.artifact.entities).toEqual(cold.server.artifact.entities);
  };

  test("an assembly-like write adding a collection is prepared by change, reusing the closures and emissions that do not read it, equal to cold", async () => {
    const { completeReason, closures, emissions, successor, cold } = await edit({
      before: NOTES_BASE,
      after: TASKS_ASSEMBLED,
      affectedPaths: ["app/main.tsx", "app/tasks-page.tsx", "app/tasks.ts"],
    });
    expect(completeReason).toBeUndefined();
    // `load` looked up `notes` alone and `more` no collection: both hold. Only the new route is
    // analyzed (the `edit` helper compares the successor with cold preparation byte for byte).
    expect(closures).toEqual([2, 1]);
    // An emission reads only its own module's collections: `load` and `more` are reused, the new
    // page's server module emitted (App and the collection modules hold no server code).
    expect(emissions).toEqual([2, 1]);
    expectServerRosterEqual(successor, cold);
    expect(successor.server.artifact.serverTableEntities).toHaveProperty("public.tasks", "tasks");
  }, 180_000);

  test("removing an assembled collection reuses the other emissions and leaves no table behind, equal to cold", async () => {
    const { completeReason, emissions, successor, cold } = await edit({
      before: TASKS_ASSEMBLED,
      after: NOTES_BASE,
      affectedPaths: ["app/main.tsx", "app/tasks-page.tsx", "app/tasks.ts"],
    });
    expect(completeReason).toBe("global-rebuild");
    expect(emissions).toEqual([2, 0]);
    expectServerRosterEqual(successor, cold);
    expect(Object.values(successor.server.artifact.serverTableEntities ?? {})).toEqual(["notes"]);
    expect(successor.server.artifact.entities?.map((entity) => entity.name)).toEqual(["notes"]);
    expect(
      Object.values(successor.server.artifact.serverModules ?? {}).some((source) =>
        source.includes('"tasks"'),
      ),
    ).toBe(false);
  }, 180_000);

  test("a collection's own fields change re-emits its module, which also holds server code, equal to cold", async () => {
    const declaring = (fields: string) =>
      mounted(
        {
          ...TASKS_ASSEMBLED,
          "app/tasks.ts": `import { collection, find } from "karst/db";\nexport const Tasks = collection("tasks", { ${fields} });\nexport async function open() { "use server"; return find({ collection: "tasks" }); }\n`,
          "app/open.tsx":
            'import { open } from "./tasks";\nexport function Open(){ return <button onClick={() => void open()}>o</button>; }\n',
        },
        "Open",
        "app/open.tsx",
      );
    const { emissions, successor, cold } = await edit({
      before: declaring('title: { type: "text" }'),
      after: declaring('title: { type: "text" }, done: { type: "boolean" }'),
      affectedPaths: ["app/tasks.ts"],
    });
    // The declaring module is emitted again; the page that finds `tasks` and the others are reused.
    expect(emissions).toEqual([3, 1]);
    expectServerRosterEqual(successor, cold);
    expect(
      successor.server.artifact.entities?.find((entity) => entity.name === "tasks")?.fields,
    ).toHaveProperty("done");
  }, 180_000);

  test("a relation target's change reuses its source module's emission, equal to cold", async () => {
    const related = (tagFields: string) =>
      Object.freeze({
        ...NOTES_BASE,
        "app/schema.ts": `import { collection } from "karst/db";\nexport const Notes = collection("notes", { title: { type: "text" }, tag: { type: "relationship", collection: "tags" } });\nexport async function notes() { "use server"; return 1; }\n`,
        "app/tags.ts": `import { collection } from "karst/db";\nexport const Tags = collection("tags", { ${tagFields} });\n`,
        "app/data.ts":
          'import { find } from "karst/db";\nimport { notes } from "./schema";\nexport async function load() { "use server"; await notes(); return find({ collection: "notes" }); }\n',
      });
    const { emissions, successor, cold } = await edit({
      before: related('name: { type: "text" }'),
      after: related('name: { type: "text" }, color: { type: "text" }'),
      affectedPaths: ["app/tags.ts"],
    });
    // The target's module holds no server code; the relation's module is reused: its descriptor
    // names the target alone.
    expect(emissions).toEqual([3, 0]);
    expectServerRosterEqual(successor, cold);
  }, 180_000);

  test("removing a relation target refuses as cold does", async () => {
    const base = Object.freeze({
      ...NOTES_BASE,
      "app/schema.ts":
        'import { collection } from "karst/db";\nexport const Notes = collection("notes", { title: { type: "text" }, tag: { type: "relationship", collection: "tags" } });\n',
      "app/tags.ts":
        'import { collection } from "karst/db";\nexport const Tags = collection("tags", { name: { type: "text" } });\n',
    });
    await refusedEdit({
      before: base,
      after: Object.freeze({
        ...base,
        "app/tags.ts":
          'import { collection } from "karst/db";\nexport const Labels = collection("labels", { name: { type: "text" } });\n',
      }),
      affectedPaths: ["app/tags.ts"],
    });
  }, 180_000);

  test("removing an imported collection refuses as cold does", async () => {
    const base = Object.freeze({
      ...NOTES_BASE,
      "app/data.ts":
        'import { find } from "karst/db";\nimport { Notes } from "./schema";\nexport async function load() { "use server"; return find({ collection: Notes.name }); }\n',
    });
    await refusedEdit({
      before: base,
      after: Object.freeze({
        ...base,
        "app/schema.ts":
          'import { collection } from "karst/db";\nexport const Pages = collection("pages", { title: { type: "text" } });\n',
      }),
      affectedPaths: ["app/schema.ts"],
    });
  }, 180_000);

  test("a collection whose name collides with another's table refuses as cold does, in a complete pass", async () => {
    const refusal = await refusedEdit({
      before: NOTES_BASE,
      after: mounted(
        {
          ...NOTES_BASE,
          "app/shout.ts":
            'import { collection } from "karst/db";\nexport const Shouting = collection("NOTES", { title: { type: "text" } });\n',
          "app/shout-page.tsx":
            'import { Button } from "@kobalte/core";\nexport function ShoutPage(){ Button; return <b>s</b>; }\n',
        },
        "ShoutPage",
        "app/shout-page.tsx",
      ),
      affectedPaths: ["app/main.tsx", "app/shout-page.tsx", "app/shout.ts"],
    });
    expect(refusal).toMatchObject({ thrown: { code: "KST_DATABASE_IDENTIFIER_INVALID" } });
  }, 180_000);

  test.each([
    ["attachment-hooks", { attachmentHooks: [false, true] as const }],
    ["runtime-tracking", { runtimeTracking: [true, false] as const }],
  ])(
    "a %s complete pass emits the server modules equal to cold",
    async (reason, setting) => {
      const { completeReason, emissions } = await edit({
        before: NOTES_BASE,
        after: Object.freeze({
          ...NOTES_BASE,
          "app/page.tsx": NOTES_BASE["app/page.tsx"].replace("page 1", "page 2"),
        }),
        affectedPaths: ["app/page.tsx"],
        ...setting,
      });
      expect(completeReason).toBe(reason);
      // The setting is part of the derivation context, the emission frame's context: every server
      // module is emitted again.
      expect(emissions).toEqual([0, 2]);
    },
    180_000,
  );

  test("a namespace karst/db/schema importer reuses its emission when a collection is added, equal to cold", async () => {
    const base = Object.freeze({
      ...NOTES_BASE,
      "app/more.ts":
        'import { drizzle } from "karst/db";\nimport * as schema from "karst/db/schema";\nexport async function more() { "use server"; return (await drizzle.select().from(schema.notes)).length; }\n',
    });
    const { emissions, successor, cold } = await edit({
      before: base,
      after: Object.freeze({
        ...base,
        "app/tasks.ts":
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      }),
      affectedPaths: ["app/tasks.ts"],
    });
    // The namespace importer's emission names the generated schema module, not its exports.
    expect(emissions).toEqual([2, 0]);
    expectServerRosterEqual(successor, cold);
  }, 180_000);
});
